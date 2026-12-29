import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as wait} from 'node:timers/promises';
import {openChannel} from './channel.mjs';
import {createChannelServer,requestOperation} from './http.mjs';
import {defaultPolicy} from './notifications.mjs';
import {askHost} from '../adapters/conversation/provider.mjs';

test('iLink preserves approval rejection diagnostics without leaking response bodies',async()=>{
 const {createILinkTransport}=await import('./ilink.mjs');
 for(const [reply,code,state] of [
  [()=>new Response('private',{status:503}),'HTTP_503','unknown'],
  [()=>Response.json({ret:0,errcode:-14}),'-14','expired'],
  [()=>Response.json({ret:0,errcode:-2}),'0_-2','failed'],
  [()=>{throw new TypeError('network',{cause:{code:'ECONNREFUSED'}})},'ECONNREFUSED','failed']
 ]){
  const client=createILinkTransport({baseUrl:'https://ilinkai.weixin.qq.com',token:'test'},async()=>reply());
  let actual;
  const result=await client.send({id:'test',peer:'fixture',token:'test',body:'test',onRejected:(v,c)=>actual=c||v}).catch(()=>'unknown');
  assert.equal(actual,code);
  assert.equal(result,state);
 }
});
async function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'wxbr-perm-')),file=join(dir,'channel.sqlite');
 const host={id:'local',secret:'a'.repeat(40),accounts:['a','b'],origins:[]};
 const grants=new Map([['local',host]]);
 const channel=openChannel(file),db=new DatabaseSync(file);
 const shutdown=new AbortController();
 const server=createChannelServer(channel,grants,shutdown.signal).listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{shutdown.abort();server.close();server.closeAllConnections();channel.close();db.close();rmSync(dir,{recursive:true,force:true})});
 const policy=p=>db.prepare("INSERT OR REPLACE INTO notification_accounts VALUES(?,'custom',?)").run(channel.account('a').epoch,JSON.stringify({...defaultPolicy,...p}));
 let n=0;
 function input(text,id='a'){
  const row=channel.account(id),key=String(++n);
  channel.commitBatch(id,row.cursor,key,[{id:key,peer:id,token:'token',text,time:Date.now()}]);
  return db.prepare('select id from events where upstream_id=?').get(key).id;
 }
 for(const a of host.accounts)channel.bind(a,'bot'+a,a);
 policy({});
 const args={label:'个人开发',event:input('查看状态'),command:'git status',account:'a',conversation:channel.account('a').conversation};
 const ask=(data={},signal=shutdown.signal)=>channel.requestOperation(host,{...args,...data},signal);
 const sent=[];
 const drain=async()=>channel.drain('a',{send:async x=>{sent.push(x.body);return 'accepted'}},grants);
 const remote=(command,signal)=>requestOperation({port:String(server.address().port),secret:host.secret},{...args,command},signal);
 return {dir,input,args,policy,ask,drain,sent,db,remote,channel,server,host};
}
const code=text=>text.match(/(?:编号|同意) ([0-9]{6})/)[1];
test('ten concurrent permissions, out-of-order decisions, wrong sender, duplicate and list',async t=>{
 const {ask,drain,input,sent,db}=await fixture(t);
 const jobs=Array.from({length:10},()=>ask());
 await drain();const codes=sent.map(code);
 assert.equal(new Set(codes).size,10);
 input('待授权');input('同意 '+codes[0],'b');input('拒绝 000000');input('拒绝 '+codes[9]);input('同意 '+codes[9]);
 for(let i=8;i>=0;i--)input((i%2?'拒绝 ':'同意 ')+codes[i]);
 assert.deepEqual(await Promise.all(jobs),codes.map((_,i)=>i%2===0));
 assert.equal(db.prepare("select count(*) n from operation_approvals where state='approved'").get().n,5);
});
test('disabled, quiet, delegated or stale requests are denied and disconnect aborts',async t=>{
 const {ask,drain,input,sent,policy,args,db}=await fixture(t);
 policy({approval:false});assert.equal(ask(),false);
 policy({quiet:true,start:new Date().toTimeString().slice(0,5),end:new Date(Date.now()+3600000).toTimeString().slice(0,5)});assert.equal(ask(),false);
 policy({});assert.equal(ask({command:'echo secret'}),false);
 assert.equal(ask({conversation:'wrong'}),false);
 const abort=new AbortController(),job=ask({},abort.signal);
 await drain();abort.abort();input('同意 '+code(sent[0]));assert.equal(await job,false);
 db.prepare("update events set content=? where id=?").run(JSON.stringify({room_id:'group'}),args.event);
 assert.equal(ask(),false);
});
test('Codex auto_review: only an explicit human RPC prompts, and only once',async t=>{
 const {remote,dir,input,sent,drain}=await fixture(t);
 const script=join(dir,'direct.mjs');
 writeFileSync(script,`
 import {createInterface} from 'node:readline';
 const send=x=>console.log(JSON.stringify(x)),threadId='session',turnId='turn';
 const finish=text=>{
  send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',text}}});
  send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
 };
 for await(const l of createInterface({input:process.stdin})){
  const {id,method,params,result}=JSON.parse(l);
  if(method==='initialize')send({id,result:{}});
  if(method==='thread/resume')send({id,result:{thread:{id:threadId,cwd:process.cwd()},approvalsReviewer:'auto_review'}});
  if(method==='turn/start'){
   if('approvalsReviewer' in params||'approvalPolicy' in params)throw Error('unexpected override');
   send({id,result:{turn:{id:turnId}}});
   setTimeout(()=>{
    const kind=process.argv[2];
    for(const status of ['approved','denied'])send({method:'item/autoApprovalReview/completed',params:{threadId,turnId,review:{status}}});
    if(kind==='silent')return finish('silent');
    send({id:42,method:'item/commandExecution/requestApproval',params:{threadId,turnId,itemId:'cmd',kind,command:'git status',cwd:process.cwd()}});
   },40);
  }
  if(id===42)finish(result.decision);
 }
 `);
 const run=kind=>askHost({kind:'codex',workspace:dir,sessionId:'session',args:[script,kind],command:process.execPath,wechatApprovals:true},'status',{approve:remote});
 assert.equal(await run('silent'),'silent');
 assert.equal(await run('writeStdin'),'decline');
 await drain();assert.equal(sent.length,0);
 for(const [reply,expected] of [['允许一次','accept'],['拒绝','decline']]){
  const n=sent.length,job=run('humanCommand');
  for(let i=0;i<80&&sent.length===n;i++){await wait(25);await drain()}
  assert.equal(sent.length,n+1);assert.match(sent.at(-1),/git status/);
  input(reply);assert.equal(await job,expected);await drain();
 }
});
for(const kind of ['acp','codex'])test(kind+' JSON-RPC waits for human and resumes exact request via private channel',async t=>{
 const {remote,dir,input,sent,drain}=await fixture(t);
 const script=join(dir,'fixture.mjs');
 writeFileSync(script,`
 import {createInterface} from 'node:readline';
 const line=createInterface({input:process.stdin});
 const send=m=>console.log(JSON.stringify(m));
 const result=(id,value)=>send({id,result:value});
 let prompt;
 for await(const raw of line){
  const {method,id,result:r}=JSON.parse(raw);
  if(method==='initialize')result(id,{protocolVersion:1,agentCapabilities:{loadSession:true}});
  if(method==='session/load')result(id,{});
  if(method==='thread/resume')result(id,{thread:{id:'session',cwd:process.cwd()}});
  if(method==='session/prompt'){
   prompt=id;send({id:99,method:'session/request_permission',params:{sessionId:'session',toolCall:{toolCallId:'tool',kind:'execute',rawInput:{command:'git status'}},options:[{optionId:'forever',kind:'allow_always'},{optionId:'once',kind:'allow_once'}]}});
  }
  if(method==='turn/start'){
   result(id,{turn:{id:'turn'}});
   setTimeout(()=>send({id:99,method:'item/commandExecution/requestApproval',params:{threadId:'session',turnId:'turn',itemId:'cmd',cwd:process.cwd(),command:'git status'}}),50);
  }
  if(id===99&&prompt){
   send({method:'session/update',params:{sessionId:'session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:r.outcome.optionId||'denied'}}}});
   result(prompt,{stopReason:'end_turn'});
  }else if(id===99){
   send({method:'item/completed',params:{threadId:'session',turnId:'turn',item:{type:'agentMessage',text:r.decision}}});
   send({method:'turn/completed',params:{threadId:'session',turn:{id:'turn',status:'completed'}}});
  }
 }
 `);
 const target={kind,workspace:dir,sessionId:'session',args:[script],command:process.execPath,wechatApprovals:true};
 const turn=askHost(target,'status',{approve:remote});
 for(let i=0;i<80&&!sent.length;i++){await wait(50);await drain()}
 assert.ok(sent.length>0);input('同意 '+code(sent[0]));
 assert.equal(await turn,kind==='acp'?'once':'accept');
 assert.equal(await askHost({...target,wechatApprovals:false},'status',{approve:remote}),kind==='acp'?'denied':'decline');
});
test('revoked and expired requests cannot be delivered or approved',async t=>{
 const {ask,policy,drain,sent,db,input}=await fixture(t);
 const job=ask();policy({approval:false});await drain();
 assert.equal(await job,false);assert.deepEqual(sent,[]);
 policy({});const next=ask();await drain();const value=code(sent[0]);
 const original=Date.now;
 try{Date.now=()=>original()+100000;input('同意 '+value);await drain()}
 finally{Date.now=original}
 assert.equal(await next,false);
 assert.equal(db.prepare("select count(*) n from operation_approvals where state='approved'").get().n,0);
});
test('a personal turn waits for each host decision and a normal turn sends no approval',async t=>{
 const {createConversationBridge}=await import('../adapters/conversation/bridge.mjs');
 const {openStore}=await import('../adapters/store.mjs');
 const store=openStore(':memory:');
 const decisions=[],messages=[];
 const bridge=createConversationBridge({store,account:'user',conversation:'chat',initialTarget:'开发',
  targets:[{name:'开发',kind:'acp',sessionId:'demo',workspace:process.cwd(),command:process.execPath,wechatApprovals:true}],
  async channel(name,args){messages.push(args.content.text);return {state:'accepted',delivery_id:args.request_id}},
  async requestApproval(args){decisions.push(args);return decisions.length===1},
  async ask(target,input,{approve,eventId}){
   if(eventId==='first'){
    const signal=new AbortController().signal;
    assert.equal(await approve('git status',signal),true);
    assert.equal(await approve('git diff --stat',signal),false);
   }
   return '已结束';
  }});
 t.after(()=>{bridge.stopNotices();store.close()});
 for(const event_id of ['first','next']){
  bridge.receive({account_id:'user',conversation_id:'chat',event_id,can_reply:true,content:{type:'text',text:'检查状态'}});
  await bridge.tick();await bridge.idle();await bridge.tick();
 }
 assert.deepEqual(decisions.map(x=>[x.account,x.conversation,x.event,x.label]),Array(2).fill(['user','chat','first','开发']));
 assert.equal(messages.length,2);assert.ok(messages.every(x=>x.includes('已结束')));
});
test('Queue approvals are local, personal, scoped to the selected route and revocable',async t=>{
 const {ask,drain,input,sent,db,channel,args}=await fixture(t);
 const {queueScope,queueAuthorized}=await import('./operation-approval.mjs');
 const {registerQueue}=await import('../adapters/conversation/desktop-queue.mjs');
 const row=channel.account('a'),key='test-personal';
 registerQueue(db,row,{sessionId:key,name:'Test'});
 const data={[queueScope]:key};
 db.prepare("UPDATE events SET content=json_set(content,'$.route_key',?) WHERE id=?").run(key,args.event);
 assert.equal(ask(data),false);
 db.prepare('INSERT INTO queue_approval_routes VALUES (?,?,?)').run(row.epoch,key,Date.now()+60000);
 assert.equal(queueAuthorized(db,row.epoch,key),true);
 db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(row.epoch,key,'Test',Date.now());
 assert.equal(ask({route:key}),false);
 const first=ask(data);await drain();input('同意 '+code(sent.at(-1)));assert.equal(await first,true);
 const second=ask(data);await drain();input('拒绝 '+code(sent.at(-1)));assert.equal(await second,false);
 const third=ask(data);await drain();db.prepare('DELETE FROM active_windows').run();
 input('同意 '+code(sent.at(-1)));assert.equal(await third,false);
});
test('native queue approval requires the current on-request user turn and exact in-flight message',async t=>{
 const {permissionTurn,queueSource}=await import('./queue-permission.mjs');
 const {createHash}=await import('node:crypto');
 const hash=s=>createHash('sha256').update(s).digest('hex');
 const {dir}=await fixture(t);
 const file=join(dir,'queue-turn.jsonl'),id='personal-event',route='route',epoch='account';
 const text='hello\n【WXBR '+hash(id).slice(0,12)+'】';
 function log(mode='on-request',source='queue',reviewer='user',message=text,end=false){
  const items=[{type:'event_msg',payload:{type:'task_started',turn_id:'one',turn_attribution:{turn_trigger:source}}},
    {type:'turn_context',payload:{turn_id:'one',approval_policy:mode,approvals_reviewer:reviewer}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:message}]}}];
  if(end)items.push({type:'event_msg',payload:{type:'task_complete',turn_id:'one'}});
  writeFileSync(file,items.map(o=>JSON.stringify(o)).join('\n'));
  return permissionTurn(file,'one');
 }
 assert.equal(log('never'),undefined);
 const granular={rules:false,sandbox_approval:false,request_permissions:true,mcp_elicitations:true,skill_approval:false};
 assert.equal(log({granular}),undefined);
 assert.equal(permissionTurn(file,'one',true),undefined);
 assert.equal(log({granular:{...granular,rules:true}}).source,'queue');
 assert.equal(permissionTurn(file,'one',true),undefined);
 assert.equal(log({granular:{...granular,sandbox_approval:true}}),undefined);
 assert.equal(permissionTurn(file,'one',true).source,'queue');
 assert.equal(log({granular:{...granular,rules:'true'}}),undefined);
 assert.equal(log({granular:{...granular,rules:true}},'queue','guardian_subagent'),undefined);
 assert.equal(log('on-request','queue','guardian_subagent'),undefined);
 assert.equal(log('on-request','queue','auto_review'),undefined);
 assert.equal(log('on-request','composer','auto_review'),undefined);
 assert.equal(log('on-request','automation_heartbeat_scheduled'),undefined);
 assert.equal(log('on-request','composer').source,'composer');
 assert.equal(log(undefined,undefined,undefined,'no-receipt'),undefined);
 assert.equal(log(undefined,undefined,undefined,text,true),undefined);
 const q=new DatabaseSync(join(dir,'queue-'+hash(JSON.stringify([epoch,route]))+'.sqlite'));
 try{
  q.exec('create table records(id,category,data)');
  q.prepare("insert into records values(?,'message',?)").run(id,JSON.stringify({state:'running',queueDigest:hash(text)}));
  const proof=log();
  assert.equal(permissionTurn(file,'two'),undefined);
  assert.equal(queueSource(dir,epoch,route,proof),id);
  assert.equal(queueSource(dir,'revoked',route,proof),undefined);
  assert.equal(queueSource(dir,epoch,route,log(undefined,undefined,undefined,'other'+text)),undefined);
  q.exec("update records set data=json_set(data,'$.state','sent')");
  assert.equal(queueSource(dir,epoch,route,proof),undefined);
 }finally{q.close()}
});
test('desktop worker routes both numbered replies to their own pending operations', {timeout:20000}, async t=>{
 const {registerQueue,watchDesktopQueues}=await import('../adapters/conversation/desktop-queue.mjs');
 const dir=mkdtempSync(join(tmpdir(),'wxbr-queue-auth-')),path=join(dir,'channel.sqlite');
 const channel=openChannel(path,{currentChat:true}),db=new DatabaseSync(path);
 const grant={id:'local',accounts:['a'],origins:[]},grants=new Map([['local',grant]]);
 channel.bind('a','bot','peer');channel.setStatus('a','online');
 const target={kind:'codex-queue',sessionId:'test-window',name:'Test',workspace:dir};
 const row=channel.account('a'),stop=new AbortController(),sent=[],decisions=[];
 registerQueue(db,row,target);
 db.prepare('INSERT INTO queue_approval_routes VALUES(?,?,?)').run(row.epoch,target.sessionId,Date.now()+60000);
 const running=watchDesktopQueues({channel,directory:dir,grant,signal:stop.signal,resolveTarget:async()=>target,
  titleReader:()=>async()=>'',ask:async(_to,text,{approve})=>{
    const ok=await approve('Write-Output WXBR-TEST',stop.signal);
    decisions.push(ok);return ok?'ALLOWED':'DENIED'
  }});
 t.after(async()=>{stop.abort();await running;channel.close();db.close();rmSync(dir,{recursive:true,force:true})});
 let n=0;
 const send=text=>channel.commitBatch('a',channel.account('a').cursor,String(++n),[{id:String(n),peer:'peer',time:Date.now(),text,token:'token'}]);
 async function until(fn){
  for(let i=0;i<100;i++){
   await channel.drain('a',{send:async x=>{sent.push(x.body);return 'accepted'}},grants);
   if(fn())return;
   await wait(50);
  }
  assert.fail(JSON.stringify({sent,decisions}));
 }
 await until(()=>db.prepare('SELECT 1 FROM chat_routes WHERE route_key=?').get(target.sessionId));
 for(const [i,decision] of ['同意','拒绝'].entries()){
  send('申请操作 '+i);
  const notices=()=>sent.filter(m=>m.includes('仅本次执行'));
  await until(()=>notices().length===i+1);
  send(decision+' '+code(notices().at(-1)));
  await until(()=>sent.some(m=>m.includes(i?'DENIED':'ALLOWED')));
 }
 assert.deepEqual(decisions,[true,false]);
});
test('desktop approval stays private on another route, revokes and persists beyond 30 minutes',async t=>{
 const {channel,db,input,sent,dir,drain}=await fixture(t);
 const {queueAuthorized}=await import('./operation-approval.mjs');
 const {registerQueue}=await import('../adapters/conversation/desktop-queue.mjs');
 const {permissionTurn}=await import('./queue-permission.mjs');
 const {hookAnswer}=await import('./desktop-approval.mjs');
 const row=channel.account('a'),route='desktop-test',host={id:'local',accounts:['a']};
 registerQueue(db,row,{sessionId:route,name:'Desktop'});
 db.prepare('INSERT INTO queue_approval_routes VALUES(?,?,?)').run(row.epoch,route,0);
 assert.equal(queueAuthorized(db,row.epoch,route,Date.now()+31*60000),true);
 db.prepare('INSERT OR REPLACE INTO active_windows VALUES(?,?,?,?)').run(row.epoch,'other','Other',Date.now());
 const ask=(identity='xyz')=>channel.requestDesktopOperation(host,{route,identity,command:'Write-Output WXBR-TEST'},new AbortController().signal);
 assert.equal(ask(),null);
 db.prepare('INSERT INTO desktop_approval_routes VALUES(?,?,?)').run(row.epoch,route,'xyz');
 assert.equal(ask('wrong'),null);
 for(const what of ['同意','拒绝','撤权']){
  const pending=ask();await drain();
  const id=code(sent.at(-1));
  if(what==='撤权')db.exec('DELETE FROM desktop_approval_routes');
  input((what==='拒绝'?'拒绝 ':'同意 ')+id);
  assert.equal(hookAnswer(await pending).hookSpecificOutput.decision.behavior,what==='同意'?'allow':'deny');
 }
 assert.deepEqual(hookAnswer(null),{});
 const file=join(dir,'log');
 for(const source of ['composer','composer_queue_run_now','remote_ios','remote_android','remote_unknown','queue','automation_heartbeat_scheduled']){
  writeFileSync(file,JSON.stringify({type:'event_msg',payload:{type:'task_started',turn_id:'t',turn_attribution:{turn_trigger:source}}})+'\n'+JSON.stringify({type:'turn_context',payload:{turn_id:'t',approval_policy:'on-request'}}));
  assert.equal(permissionTurn(file,'t')?.source==='composer',['composer','composer_queue_run_now','remote_ios','remote_android'].includes(source));
  assert.equal(permissionTurn(file,'another'),undefined);
  if(source==='composer'){
   const {appendFileSync}=await import('node:fs');
   appendFileSync(file,'\n'+JSON.stringify({type:'response_item',payload:{type:'image',data:'x'.repeat(13*1024*1024)}}));
   assert.equal(permissionTurn(file,'t')?.source,'composer');
   appendFileSync(file,'\n'+JSON.stringify({type:'event_msg',payload:{type:'task_complete'}}));
   assert.equal(permissionTurn(file,'t'),undefined);
  }
 }
});

test('desktop permission input accepts explicit escalation but rejects scope changes',async()=>{
 const {validDesktopTool}=await import('./desktop-approval.mjs');
 const x={command:'Write-Output WXBR-TEST',description:'test',sandbox_permissions:'require_escalated'};
 assert.equal(validDesktopTool(x),true);
 for(const extra of [{prefix_rule:['node']},{sandbox_permissions:'unknown'},{command:'echo x; echo y'},{cwd:'elsewhere'}])
   assert.equal(validDesktopTool({...x,...extra}),false);
});

test('short decisions only apply to one delivered request for this account',async t=>{
 const {ask,input,drain,sent,db}=await fixture(t);
 const waiting=()=>db.prepare("select count(*) n from operation_approvals where state='waiting'").get().n;
 const a=ask(); input('同意');assert.equal(waiting(),1);await drain();
 assert.match(sent[0],/直接回复/);input('拒绝','b');input('待授权');assert.equal(waiting(),1);
 input('同意');assert.equal(await a,true);
 const b=ask(),c=ask();await drain();input('同意');input('拒绝');await drain();
 assert.equal(waiting(),2);assert.match(sent.at(-1),/待授权 2 项/);
 input('拒绝 '+code(sent.filter(x=>x.includes('仅本次执行')).at(-1)));assert.equal(await c,false);
 input('拒绝');assert.equal(await b,false);
 const d=ask();await drain();input('/approve');assert.equal(await d,true);
 const e=ask();await drain();input('允许一次');assert.equal(await e,true);
 const f=ask(),g=ask();await drain();input('允许一次');assert.equal(waiting(),2);
 input('允许一次 '+code(sent.filter(x=>x.includes('仅本次执行')).at(-1)));assert.equal(await g,true);
 input('拒绝');assert.equal(await f,false);
});

test('Queue PermissionRequest hook uses the private event, never the desktop grant',async t=>{
 const {dir,input,args,drain,sent,db,channel,server,host}=await fixture(t);
 const {mkdirSync}=await import('node:fs');
 const {createHash,randomUUID}=await import('node:crypto');
 const {registerQueue}=await import('../adapters/conversation/desktop-queue.mjs');
 const {desktopDecision}=await import('./desktop-approval.mjs');
 const hash=x=>createHash('sha256').update(x).digest('hex');
 const saved={USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA};
 t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v});
 process.env.USERPROFILE=process.env.LOCALAPPDATA=dir;
 const key=randomUUID(),row=channel.account('a'),home=join(dir,'.codex');
 mkdirSync(join(home,'sessions'),{recursive:true});
 const file=join(home,'sessions',key+'.jsonl');
 const state=new DatabaseSync(join(home,'state_5.sqlite'));
 state.exec('CREATE TABLE threads(id TEXT, archived INTEGER, rollout_path TEXT,cwd TEXT)');
 state.prepare('INSERT INTO threads VALUES(?,0,?,?)').run(key,file,dir);
 state.close();
 writeFileSync(join(dir,'channel.env'),['WX_MCP_CONFIG='+join(dir,'channel.json'),'WX_MCP_DATA_DIR='+dir,
  'WX_MCP_PORT='+server.address().port,'WX_MCP_TOKEN='+host.secret].join('\n')+'\n');
 registerQueue(db,row,{sessionId:key,name:'Test'});
 db.prepare("UPDATE events SET content=json_set(content,'$.route_key',?) WHERE id=?").run(key,args.event);
 writeFileSync(file,'');
 const {sources,taskAction,applyRouteDefaults}=await import('./task-settings.mjs');
 // Exercise a pre-upgrade ticket separately.
 db.prepare('DELETE FROM personal_route_defaults_pending WHERE route_key=?').run(key);
 db.prepare('INSERT INTO approval_setup VALUES(?,?,?)').run(key,row.epoch,'old-ticket');
 const setup=sources(db,row,[host]).find(x=>x.route===key);
 assert.ok(setup.approvalTicket);
 assert.equal(setup.queueApproval,0);
 assert.equal(setup.desktopApproval,'off');
 assert.equal(setup.initialApprovals,true);
 assert.equal(setup.initialNotify,true);
 const configure=opts=>taskAction(db,row,[host],'confirm-approvals',{route:key,ticket:setup.approvalTicket,computer:true,wechat:true,reminders:true,...opts},true);
 await assert.rejects(configure({ticket:'wrong'}));
 await assert.rejects(configure({reminders:false}));
 assert.equal(db.prepare('SELECT count(*) n FROM desktop_approval_routes').get().n,0);
 await assert.rejects(configure({notify:true}),/线路尚未就绪/);
 db.prepare('insert into chat_routes values(?,?,?,?,?,?)').run('local',row.epoch,key,'Test',Date.now(),Date.now()+60000);
 await assert.rejects(configure({notify:true,files:true}));
 assert.equal(sources(db,row,[host]).find(x=>x.route===key).watch,undefined);
 await configure({notify:true});
 const firstWatch=sources(db,row,[host]).find(x=>x.route===key).watch;
 assert.ok(firstWatch);
 await taskAction(db,row,[host],'notify-stop',{route:key,watch:firstWatch},true);
 registerQueue(db,row,{sessionId:key,name:'Test'});
 assert.equal(sources(db,row,[host]).find(x=>x.route===key).watch,undefined);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM desktop_approval_routes').get().n,1);
 await assert.rejects(configure());
 const {desktopReveals,autoReviewOrigin}=await import('./desktop-reveals.mjs');
 channel.setReviewOrigin('https://example.org');
 for(const trigger of ['composer','composer_queue_run_now','remote_ios','remote_android']){
  const record=(reviewer,text)=>writeFileSync(file,[
   {timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'mobile-test',turn_attribution:{turn_trigger:trigger}}},
   {type:'turn_context',payload:{turn_id:'mobile-test',approval_policy:'on-request',approvals_reviewer:reviewer}},
   {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}}
  ].map(x=>JSON.stringify(x)).join('\n'));
  const action={session_id:key,turn_id:'mobile-test',cwd:dir,transcript_path:file,hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{command:'git status'}};
  record('auto_review','test');
  assert.equal(await desktopDecision(action,dir),null);
  if(trigger!=='composer'){
  record('user','test\n【WXBR 123456abcdef】');
  assert.equal(await desktopDecision(action,dir),null);
  assert.equal(autoReviewOrigin(file,Date.now()),undefined);
  }
  record('user','test');
  assert.equal(autoReviewOrigin(file,Date.now())?.source,'composer');
  for(const yes of [true,false]){
   const mark=sent.length;
   const pending=desktopDecision(action,dir,AbortSignal.timeout(8000));
   for(let i=0;i<100&&sent.length===mark;i++){await wait(10);await drain()}
   assert.equal(sent.length,mark+1);
   const token=sent.at(-1).match(/approval=([a-f0-9]{48})/)?.[1];
   assert.ok(token,sent.at(-1));
   assert.equal(channel.reviewDetail('b',row.epoch,token),undefined);
   const list=channel.reviewDetail('a',row.epoch,'pending');
   assert.equal(list.items.length,1);
   assert.ok(list.items[0].path.endsWith(token));
   assert.equal(channel.reviewDetail('b',row.epoch,'pending'),undefined);
   const request=db.prepare("select request from operation_approvals where state='waiting' order by rowid desc limit 1").get().request;
   const setState=state=>db.prepare('UPDATE deliveries SET state=? WHERE request_id=?').run(state,request);
   setState('sending');
   assert.equal(channel.reviewDetail('b',row.epoch,token,true),undefined);
   const early=channel.reviewDetail('a',row.epoch,token,true);
   assert.equal(typeof early.decide,'function');
   assert.equal(channel.reviewDetail('a',row.epoch,'pending').items[0].retrying,true);
   assert.equal(channel.reviewDetail('a',row.epoch,'pending').items[0].path.endsWith(token),true);
   setState('accepted');
   const page=channel.reviewDetail('a',row.epoch,token,true);
   assert.equal(db.prepare('SELECT first_status FROM approval_views WHERE request=?').get(request).first_status,'workspace');
   assert.equal(page.detail.body,'git status');
   const render=(await import('../adapters/conversation/approval-page.mjs')).reviewPage;
   const long={...page,reason:'核对测试',detail:{...page.detail,body:'x'.repeat(150)+'</details><script>'}};
   assert.match(render(long),/<details style=.*核对操作详情/);
   assert.match(render(long),/&lt;script&gt;/);
   assert.match(render({...long,reason:''}),/<details open/);
   assert.equal(page.decide(yes?'allow':'deny'),true);
   assert.equal(page.decide(yes?'deny':'allow'),false);
   assert.equal(await pending,yes);
   await drain();
  }
 }
 const archive=channel.reviewDetail('a',row.epoch,'pending');
 assert.equal(archive.items.length,0);
 assert.ok(archive.history.some(x=>x.state==='approved'));
 assert.ok(archive.history.some(x=>x.state==='denied'));
 assert.ok(archive.history.some(x=>x.label!=='操作审批'));
 assert.doesNotMatch(JSON.stringify(archive),/git status|approval=/);
 const past='history-'+archive.history[0].key;
 const entry=channel.reviewDetail('a',row.epoch,past);
 assert.equal(entry.body,undefined);
 assert.equal(entry.cwd,undefined);
 assert.equal(JSON.parse(db.prepare('SELECT content FROM approval_details WHERE request=?').get('permission-'+entry.key).content).body,'git status');
 assert.equal(entry.decide,undefined);
 assert.equal(channel.reviewDetail('b',row.epoch,past),undefined);
 assert.equal(channel.reviewDetail('a','other',past),undefined);
 const {historyPage}=await import('../adapters/conversation/approval-page.mjs');
 assert.match(historyPage(entry),/来源对话/);
 assert.doesNotMatch(historyPage({...entry,body:'<script>bad'}),/<script>|<form|<button/);
 assert.doesNotMatch(historyPage({...entry,body:'git status',cwd:'private-folder'}),/操作原文|git status|private-folder|工具|执行范围|申请编号|投递记录/);
 sent.length=0;
 channel.setReviewOrigin(null);
 const now=Date.now(),d=new Date(now),day=join(dir,String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));
 mkdirSync(day,{recursive:true});
 const event=(ms,id,method='item/commandExecution/requestApproval')=>new Date(ms).toISOString()+' info [electron-message-handler] [windows-review-request] reveal requested conversationId='+key+' hostId=local method='+method+' requestId='+id+' wasMinimized=false\n';
 writeFileSync(file,[{timestamp:new Date(now-2000).toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'test',turn_attribution:{turn_trigger:'composer'}}},{type:'turn_context',payload:{turn_id:'test',approvals_reviewer:'auto_review'}}].map(x=>JSON.stringify(x)).join('\n'));
 writeFileSync(join(day,'codex-desktop-test.log'),event(now-10000,1)+event(now,2)+event(now,2)+event(now,3,'item/autoApprovalReview/completed'));
 const poll=desktopReveals(dir,now-1000);
 const emit=(...a)=>channel.desktopReveal(host,...a);
 poll(emit,now);poll(emit,now);await drain();
 assert.equal(sent.length,1);assert.match(sent[0],/电脑审批提醒/);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM operation_approvals').get().n,8);
 db.prepare('DELETE FROM desktop_approval_routes').run();
 emit(key,'commandExecution',now);await drain();assert.equal(sent.length,1);
 sent.length=0;
 registerQueue(db,row,{sessionId:key,name:'Test'});
 assert.equal(sources(db,row,[host]).find(x=>x.route===key).approvalTicket,undefined);
 db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(row.epoch,key,'Test',Date.now());
 const text='测试\n【WXBR '+hash(args.event).slice(0,12)+'】';
 const q=new DatabaseSync(join(dir,'queue-'+hash(JSON.stringify([row.epoch,key]))+'.sqlite'));
 q.exec('CREATE TABLE records(id TEXT, category TEXT,data TEXT)');
 q.prepare("INSERT INTO records VALUES(?,'message',?)").run(args.event,JSON.stringify({state:'running',queueDigest:hash(text)}));
 q.close();
 writeFileSync(file,[{timestamp:new Date(now-1000).toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'auto',turn_attribution:{turn_trigger:'queue'}}},
   {type:'turn_context',payload:{turn_id:'auto',approvals_reviewer:'auto_review'}},
   {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}}].map(x=>JSON.stringify(x)).join('\n'));
 writeFileSync(join(day,'codex-desktop-queue.log'),event(now,4,'mcpServer/elicitation/request')+event(now,5,'item/fileChange/requestApproval'));
 poll(emit,now);poll(emit,now);await drain();
 assert.equal(sent.length,2);assert.match(sent[0],/MCP 工具/);assert.match(sent[1],/文件修改/);
 sent.length=0;
 db.prepare("UPDATE active_windows SET route_key='other' WHERE epoch=?").run(row.epoch);
 writeFileSync(join(day,'codex-desktop-browser.log'),event(now,'req-upload','item/browserUpload/requestApproval')+
  event(now,'req-download','item/browserDownload/requestApproval')+
  event(now,'no','item/autoApprovalReview/completed')+
  new Date(now).toISOString()+' info [host-app-server-manager] Sending server response id=161 method=mcpServer/elicitation/request\\n');
 poll(emit,now);poll(emit,now);
 await drain();
 assert.equal(sent.length,2);assert.match(sent[0],/浏览器上传/);assert.match(sent[1],/浏览器下载/);
 db.prepare("UPDATE active_windows SET route_key=? WHERE epoch=?").run(key,row.epoch);
 sent.length=0;
 channel.setReviewOrigin('https://example.org');
 function lastPage(){
  const token=sent.at(-1).match(/approval=([a-f0-9]{48})/)?.[1];
  assert.ok(token,sent.at(-1));
  return channel.reviewDetail('a',row.epoch,token);
 }
 const hook={session_id:key,turn_id:'turn',cwd:dir,transcript_path:file,hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{command:'git status'}};
 const base={rules:false,sandbox_approval:false,mcp_elicitations:true,request_permissions:true};
 const prompt={granular:{...base,sandbox_approval:true}};
 for(const [policy,answer,escalate] of [['never',null],['on-request',true],['on-request',false],
   [{granular:base},null,true],[prompt,true,true],[prompt,false,true],[{granular:{...base,rules:true}},false],['on-request',true]]){
  hook.tool_input=escalate?{command:'git status',sandbox_permissions:'require_escalated'}:{command:'git status'};
  writeFileSync(file,[{type:'event_msg',payload:{type:'task_started',turn_id:'turn',turn_attribution:{turn_trigger:'queue'}}},
    {type:'turn_context',payload:{turn_id:'turn',approval_policy:policy,approvals_reviewer:'user'}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}}].map(x=>JSON.stringify(x)).join('\n'));
  await drain();
  const before=sent.length;
  const decision=desktopDecision(hook,dir,AbortSignal.timeout(10000));
  if(answer!==null){
   for(let i=0;i<100&&sent.length===before;i++){await wait(10);await drain()}
   assert.equal(sent.length,before+1);
   assert.ok(lastPage().decide(answer?'allow':'deny'));
  }
  assert.equal(await decision,answer);
 }
 await drain();
 const {nativeCommand}=await import('./operation-approval.mjs');
 const command='git diff --check; if($LASTEXITCODE){exit 1}\nnode --test core/operation-approval.test.mjs';
 for(const bad of ['git diff; echo hidden','git diff https://example.org','node --test .env','git diff --password=abc','git diff\n同意','git diff\u202ex','git diff\rwhoami','git diff '+ 'a '.repeat(701)])assert.equal(nativeCommand(bad),false,bad);
 assert.ok(nativeCommand(command));
 for(const answer of [true,false]){
  hook.tool_input={command,description:'检查差异并运行回归测试'};
  const n=sent.length;
  const pending=desktopDecision(hook,dir,AbortSignal.timeout(10000));
  for(let i=0;i<100&&sent.length===n;i++){await wait(10);await drain()}
  assert.equal(sent.length,n+1);
  assert.equal(lastPage().detail.body,command);
  assert.ok(sent.at(-1).includes('检查差异并运行回归测试'));
  assert.ok(lastPage().decide(answer?'allow':'deny'));
  assert.equal(await pending,answer);
  await drain();
 }
 // Exercise the real hook -> HTTP -> channel -> hook response. No second turn.
 const {hookAnswer}=await import('./desktop-approval.mjs');
 // Exercise the real native hook HTTP round trip, with only the Weixin transport simulated.
 for(const scenario of ['offline-ok','offline-fail','refresh','refresh-auto','refresh-twice','refresh-expired','refresh-allow','refresh-deny','unknown','other']){
  const calls=[],clock=Date.now;
  let delta=0;
  const transport={send:async packet=>{
   calls.push(packet);
   if(scenario==='unknown')throw Error('connection lost after write');
   if(scenario==='other'){packet.onRejected('403');return 'failed'}
   if(calls.length===1||scenario==='offline-fail'||scenario==='refresh-twice'){
    if(scenario.startsWith('refresh'))packet.onRejected('0_-2');
    else packet.onRejected('offline','ECONNREFUSED');
    return 'failed';
   }
   return 'accepted';
  }};
  const pump=()=>channel.drain('a',transport,new Map([[host.id,host]]));
  const pending=desktopDecision(hook,dir,AbortSignal.timeout(10000));
  for(let i=0;i<150&&!calls.length;i++){await wait(10);await pump()}
  assert.equal(calls.length,1,scenario);
  const latest=()=>db.prepare('SELECT * FROM operation_approvals ORDER BY rowid DESC LIMIT 1').get();
  const initial=latest();
  try{
   Date.now=()=>clock()+delta;
   await pump();
   assert.equal(calls.length,1);
   if(scenario.startsWith('refresh')){
    const inbox=()=>channel.reviewDetail('a',row.epoch,'pending');
    const entry=inbox().items[0];
    assert.equal(inbox().items.length,1);
    assert.equal(entry.retrying,true);
    const token=entry.path.split('=')[1];
    assert.equal(channel.reviewDetail('b',row.epoch,token),undefined);
    assert.equal(channel.reviewDetail('a','stale',token),undefined);
    const page=channel.reviewDetail('a',row.epoch,token);
    if(scenario==='refresh-allow'||scenario==='refresh-deny'){
     const yes=scenario==='refresh-allow';
     assert.equal(page.decide(yes?'allow':'deny'),true);
     assert.equal(await pending,yes);
     assert.equal(page.decide('allow'),false);
     assert.equal(inbox().items.length,0);
     assert.equal(inbox().history.find(x=>'permission-'+x.key===initial.request)?.deliveryError,'0_-2');
     assert.equal(inbox().history.find(x=>'permission-'+x.key===initial.request)?.state,yes?'approved':'denied');
     assert.equal(db.prepare('SELECT state FROM deliveries WHERE request_id=?').get(initial.request).state,'expired');
     await pump();
     assert.equal(calls.length,1);
     continue;
    }
    if(scenario==='refresh-expired'){
     delta=91000;
     assert.equal(inbox().items.length,0);
     assert.equal(page.decide('allow'),false);
     assert.equal(channel.reviewDetail('a',row.epoch,token,true).status,'expired');
    }
   }
   if(scenario==='refresh-auto'||scenario==='refresh-twice'){
    delta=3100;
    await pump();
    assert.equal(calls.length,2);
    assert.equal(calls[0].token,calls[1].token);
    assert.equal(calls[0].id,calls[1].id);
    if(scenario==='refresh-twice'){
     delta=10000;
     await pump();
     assert.equal(calls.length,2);
     assert.equal(channel.reviewDetail('a',row.epoch,'pending').items.length,1);
     const k=calls[0].body.split('approval=')[1].slice(0,48);
     assert.equal(channel.reviewDetail('a',row.epoch,k).decide('deny'),true);
     assert.equal(await pending,false);
     assert.equal(db.prepare('select count(*) n from approval_attempts where request=?').get(initial.request).n,2);
     continue;
    }
   }else if(scenario.startsWith('offline')){
    delta=3100;await pump();
   }else if(scenario.startsWith('refresh')){
    delta=scenario==='refresh'?1000:91000;
    await pump();
    assert.equal(calls.length,1);
    if(scenario==='refresh'){
     delta=4100;
     db.prepare("INSERT INTO events(id,epoch,upstream_id,content,token) VALUES('newer',?,'newer','{}','fresh')").run(row.epoch);
     await pump();
     assert.equal(calls[1].token,'fresh');
     assert.equal(latest().event,initial.event);
    }
   }
   if(['offline-ok','refresh','offline-fail'].includes(scenario)){
    assert.equal(calls.length,2);
    assert.equal(calls[0].id,calls[1].id);
    assert.equal(initial.expires,latest().expires);
   }
   if(['offline-ok','refresh','refresh-auto'].includes(scenario)){
    const key=calls[1].body.match(/approval=([a-f0-9]{48})/)[1];
    assert.match(calls[1].body,/电脑时间/);
    const delivery=state=>db.prepare('UPDATE deliveries SET state=? WHERE request_id=?').run(state,initial.request);
    delivery('sending');
    assert.equal(channel.reviewDetail('b',row.epoch,key,true),undefined);
    delivery('accepted');
    const page=channel.reviewDetail('a',row.epoch,key,true);
    const firstView=()=>db.prepare('SELECT first_get,first_status FROM approval_views WHERE request=?').get(initial.request);
    assert.equal(firstView().first_status,'ready');
    const firstTime=firstView().first_get;
    assert.equal(page.decide('allow'),true);
    assert.equal(channel.reviewDetail('a',row.epoch,key,true).status,'ended');
    assert.equal(firstView().first_get,firstTime);
    assert.equal(page.decide('allow'),false);
    assert.equal(await pending,true);
   }else{
    const result=await pending;
    assert.equal(result,null,scenario);
    assert.deepEqual(hookAnswer(result),{});
   }
   const log=db.prepare('select code from approval_attempts where request=? order by attempt').all(initial.request);
   assert.equal(log.length,calls.length);
   assert.equal(log[0].code,scenario.startsWith('offline')?'ECONNREFUSED':scenario.startsWith('refresh')?'0_-2':scenario==='unknown'?'UNCONFIRMED':'403');
   await pump();
   assert.equal(calls.length,log.length);
  }finally{Date.now=clock}
 }
 const first=sent.length;
 const timeout=desktopDecision(hook,dir,AbortSignal.timeout(10000));
 for(let i=0;i<100&&sent.length===first;i++){await wait(10);await drain()}
 assert.equal(sent.length,first+1);
 assert.match(sent.at(-1),/转回电脑审批/);
 const late=lastPage();
 const clock=Date.now;
 try{
  Date.now=()=>clock()+91000;
  assert.equal(late.decide('allow'),false);input('待授权');
  const result=await timeout;
  assert.equal(result,null);
  assert.deepEqual(hookAnswer(result),{});
  assert.equal(db.prepare('select state from operation_approvals order by rowid desc limit 1').get().state,'expired');
 }finally{Date.now=clock}
 await drain();
 const {reviewableInspection}=await import('./operation-approval.mjs');
 const {realpathSync}=await import('node:fs');
 const other=join(dir,'work');
 mkdirSync(other);
 const inspect='Get-FileHash -LiteralPath "core/example.mjs"';
 assert.ok(reviewableInspection('E:\\project',inspect));
 for(const bad of ['git status',inspect+'; git status',inspect+'\nnode --test',inspect.replace('example','.env'),inspect.replace('core','..')])
   assert.equal(reviewableInspection(other,bad),false);
 for(const answer of [true,false]){
  const mark=sent.length;
  const result=desktopDecision({...hook,cwd:other,tool_input:{command:inspect}},dir,AbortSignal.timeout(10000));
  for(let i=0;i<100&&sent.length===mark;i++){await wait(10);await drain()}
  assert.equal(sent.length,mark+1);
  assert.equal(lastPage().detail.cwd,realpathSync.native(other));
  assert.equal(lastPage().detail.body,inspect);
  assert.ok(lastPage().decide(answer?'allow':'deny'));
  assert.equal(await result,answer);
  await drain();
 }
 const {reviewPage,reviewList}=await import('../adapters/conversation/approval-page.mjs');
 const requests=[];
 const inbox=()=>channel.reviewDetail('a',row.epoch,'pending');
 for(const command of ['echo sample11','echo sample22']){
  const n=sent.length;
  requests.push(desktopDecision({...hook,tool_input:{command}},dir,AbortSignal.timeout(8000)));
  for(let i=0;i<100&&sent.length===n;i++){await wait(10);await drain()}
 }
 const {approvalCounts}=await import('../adapters/conversation/task-status.mjs');
 const count=()=>channel.reviewDetail('a',row.epoch,approvalCounts).get(hook.session_id)?.count??0;
 assert.equal(count(),2);
 assert.equal(channel.reviewDetail('a','stale',approvalCounts),undefined);
 assert.equal(channel.reviewDetail('b',row.epoch,approvalCounts),undefined);
 const both=inbox();
 assert.equal(both.items.length,2);
 assert.doesNotMatch(reviewList(both),/sample11|sample22/);
 for(const i of [1,0]){
  const entry=both.items[i];
  const page=channel.reviewDetail('a',row.epoch,entry.path.split('=')[1]);
  assert.equal(page.detail.body,i?'echo sample22':'echo sample11');
  assert.ok(page.decide(i?'deny':'allow'));
  assert.equal(inbox().items.length,i);
  assert.equal(count(),i);
 }
 assert.deepEqual(await Promise.all(requests),[true,false]);
 await drain();
 channel.setReviewOrigin('https://example.org');
 for(const [name,tool,yes] of [
   ['Bash',{command:'python -c "print(123)"\n'+'# do not run\n'.repeat(160)},true],
   ['apply_patch',{command:'*** Begin Patch\n*** Add File: hello.md\n+<script>sample</script>\n*** End Patch'},false],
   ['mcp__example__preview',{id:42,description:'demo'},true],
   ['apply_patch',{command:'*** Begin Patch\n*** Add File: wxbr-039.txt\n+<script>fixture</script>\n*** End Patch'},true],
   ['mcp__example__preview',{id:43,description:'decline'},false],
   // These exercise the argument relay only when a host emits a tool PermissionRequest.
   ...['upload','download'].flatMap(action=>[true,false].map(yes=>['mcp__fixture__'+action,{origin:'http://127.0.0.1:57923',file:'wxbr-039.txt'},yes])),
   ['Bash',{command:'Set-Content -LiteralPath demo.txt -Value hi'},false]
 ]){
  const n=sent.length;
  const decision=desktopDecision({...hook,tool_input:tool,tool_name:name,cwd:other},dir,AbortSignal.timeout(8000));
  for(let i=0;i<100&&sent.length===n;i++){await wait(10);await drain()}
  assert.equal(sent.length,n+1);
  const notice=sent.at(-1),token=notice.match(/approval=([a-f0-9]{48})/)?.[1];
  assert.ok(token,notice);assert.doesNotMatch(notice,/python|script>|Set-Content/);
  assert.doesNotMatch(notice,/回复|拒绝 [0-9]{6}/);
  assert.match(notice,/点击下方链接/);assert.doesNotMatch(notice,/终端命令 · Bash|沙箱外执行/);
  input('允许一次');await drain();

  assert.equal(channel.reviewDetail('b',row.epoch,token),undefined);
  assert.equal(channel.reviewDetail('a','other',token),undefined);
  const data=channel.reviewDetail('a',row.epoch,token);
  const id=data.code;assert.ok(id);
  assert.equal(data.detail.name,name);
  const html=reviewPage(data);
  assert.ok(html.includes(id));assert.ok(html.includes('即页'));assert.ok(!html.includes('<script>'));
  if(name==='apply_patch')assert.ok(html.includes('&lt;script&gt;'));
  if(tool.command)assert.equal(data.detail.body,tool.command);
  if(name==='apply_patch'||name.startsWith('mcp__fixture__')){
   assert.equal(data.decide('invalid'),false);
   assert.equal(data.decide(yes?'allow':'deny'),true);
   assert.equal(data.decide(yes?'deny':'allow'),false);
  }else input((yes?'允许一次 ':'拒绝 ')+id);
  assert.equal(await decision,yes);
  assert.equal(channel.reviewDetail('a',row.epoch,token),undefined);await drain();
 }
 const n=sent.length;
 assert.equal(await desktopDecision({...hook,tool_name:'mcp__example__write',tool_input:{token:'DO-NOT-SHARE'}},dir),null);
 await drain();assert.equal(sent.length,n+1);assert.match(sent.at(-1),/请在电脑审批/);assert.doesNotMatch(sent.at(-1),/DO-NOT-SHARE/);
 channel.setReviewOrigin(null);
 const before=db.prepare('select count(*) n from operation_approvals').get().n;
 hook.tool_input={command:'git status; echo DO-NOT-SHARE',description:'是否允许修改微信桥源码并运行测试？'};
 assert.equal(await desktopDecision(hook,dir),null);
 await drain();
 assert.match(sent.at(-1),/请在电脑审批/);
 assert.doesNotMatch(sent.at(-1),/DO-NOT-SHARE|git status/);
 assert.match(sent.at(-1),/申请说明：是否允许修改微信桥源码并运行测试？/);
 hook.tool_input.description='token ABCDEF';
 assert.equal(await desktopDecision(hook,dir),null);
 await drain();
 assert.doesNotMatch(sent.at(-1),/ABCDEF|DO-NOT-SHARE/);
 assert.match(sent.at(-1),/敏感信息/);
 const previous=sent.length;
 hook.tool_input={command:'git status'};
 assert.equal(await desktopDecision({...hook,cwd:home},dir),null);
 await drain();
 assert.equal(sent.length,previous+1);
 assert.match(sent.at(-1),/请在电脑审批/);
 assert.match(sent.at(-1),/即页未就绪/);
 assert.doesNotMatch(sent.at(-1),/git status/);
 assert.equal(db.prepare('select count(*) n from operation_approvals').get().n,before);
});

test('new personal route starts both approvals and watch once without settings confirmation',async t=>{
 const {dir,input,args,drain,sent,db,channel,server,host}=await fixture(t);
 const {mkdirSync}=await import('node:fs');
 const {createHash,randomUUID}=await import('node:crypto');
 const {registerQueue}=await import('../adapters/conversation/desktop-queue.mjs');
 const {desktopDecision}=await import('./desktop-approval.mjs');
 const hash=x=>createHash('sha256').update(x).digest('hex');
 const saved={USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA};
 t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v});
 process.env.USERPROFILE=process.env.LOCALAPPDATA=dir;
 const key=randomUUID(),row=channel.account('a'),home=join(dir,'.codex');
 mkdirSync(join(home,'sessions'),{recursive:true});
 const file=join(home,'sessions',key+'.jsonl');
 const state=new DatabaseSync(join(home,'state_5.sqlite'));
 state.exec('CREATE TABLE threads(id TEXT, archived INTEGER, rollout_path TEXT,cwd TEXT)');
 state.prepare('INSERT INTO threads VALUES(?,0,?,?)').run(key,file,dir);
 state.close();
 writeFileSync(join(dir,'channel.env'),['WX_MCP_CONFIG='+join(dir,'channel.json'),'WX_MCP_DATA_DIR='+dir,
  'WX_MCP_PORT='+server.address().port,'WX_MCP_TOKEN='+host.secret].join('\n')+'\n');
 registerQueue(db,row,{sessionId:key,name:'Test'});
 db.prepare("UPDATE events SET content=json_set(content,'$.route_key',?) WHERE id=?").run(key,args.event);
 writeFileSync(file,'');
 const {sources,taskAction,applyRouteDefaults}=await import('./task-settings.mjs');

 const apply=()=>applyRouteDefaults(db,host,row.id,row.epoch,key);
 const current=()=>sources(db,row,[host]).find(x=>x.route===key);
 assert.equal(current().approvalTicket,undefined);
 assert.equal(apply(),false);
 db.prepare('insert into chat_routes values(?,?,?,?,?,?)').run('local',row.epoch,key,'Test',Date.now(),Date.now()+60000);
 assert.equal(applyRouteDefaults(db,host,'b',row.epoch,key),false);
 const {watchDesktopQueues}=await import('../adapters/conversation/desktop-queue.mjs');
 const stop=new AbortController();
 const run=async()=>{
  const running=watchDesktopQueues({channel,directory:dir,grant:host,signal:stop.signal,
   resolveTarget:async()=>({kind:'codex-queue',sessionId:key,name:'Test',workspace:dir}),
   titleReader:()=>async()=>'',ask:async()=>''});
  try{
   for(let n=0;n<60&&!current().watch;n++)await wait(80);
   assert.ok(current().watch);
  }finally{stop.abort();await running}
 };
 await run();
 assert.equal(apply(),true);
 const s=current();
 assert.equal(s.desktopApproval,'enabled');assert.equal(s.queueApproval,'on');assert.ok(s.watch);
 await taskAction(db,row,[host],'notify-stop',{route:key,watch:s.watch},true);
 await taskAction(db,row,[host],'desktop-approval-off',{route:key},true);
 await taskAction(db,row,[host],'queue-approval-off',{route:key},true);
 registerQueue(db,row,{sessionId:key,name:'Renamed'});
 assert.equal(apply(),true);
 assert.equal(current().watch,undefined);assert.equal(current().desktopApproval,'off');assert.equal(current().queueApproval,0);
 db.prepare('DELETE FROM personal_routes WHERE route_key=?').run(key);
 db.prepare("UPDATE notification_accounts SET mode='muted' WHERE epoch=?").run(row.epoch);
 db.prepare('INSERT INTO approval_setup VALUES(?,?,?)').run(key,row.epoch,'old-mcp');
 assert.equal(db.prepare('SELECT count(*) n FROM approval_setup WHERE route_key=?').get(key).n,0);
 registerQueue(db,row,{sessionId:key,name:'Muted'});
 db.prepare('insert or replace into chat_routes values(?,?,?,?,?,?)').run('local',row.epoch,key,'Muted',Date.now(),Date.now()+60000);
 assert.equal(apply(),true);
 assert.equal(current().watch,undefined);assert.equal(current().desktopApproval,'off');assert.equal(current().queueApproval,0);
});

test('MCP empty form decisions require a matching live turn and explicit user action',async t=>{
 const {elicitation}=await import('../adapters/conversation/provider.mjs');
 const {ask,input,sent,drain}=await fixture(t);
 const target={sessionId:'s',wechatApprovals:true},signal=new AbortController().signal;
 const p={threadId:'s',turnId:'t',serverName:'browser',mode:'form',requestedSchema:{type:'object',properties:{}}};
 const send=(command,signal,mcp)=>ask({command,mcp},signal);
 for(const [action,message] of [['accept','Allow upload to https://example.org?'],['decline','Allow download from https://example.org?']]){
  const job=elicitation(target,'t',{...p,message},send,signal);
  await drain();assert.ok(sent.at(-1)?.includes(message));
  input(action==='accept'?'允许一次':'拒绝');
  assert.equal((await job).action,action);
 }
 const unsafe={...p,message:'credential',requestedSchema:{type:'object',properties:{key:{type:'string'}}}};
 assert.equal((await elicitation(target,'t',unsafe,send,signal)).action,'decline');
 await drain();assert.match(sent.at(-1),/已拒绝本次操作/);
 assert.equal((await elicitation(target,'wrong',p,()=>true,signal)).action,'decline');
});

test('approval page preserves ordinary path references, restricts sensitive or unknown variables',async()=>{
 const {inspectDetail}=await import('./approval-detail.mjs');
 const inspect=command=>inspectDetail({name:'Bash',cwd:process.cwd(),input:{command}});
 for(const command of ['Get-Item "$env:TEMP/file.log"','echo $Env:localappdata','echo ' + '$'+'{env:USERPROFILE}', '$env:WX_TEST_IPM_ENTRY="bin/mcp.mjs"; node --test > "$env:TEMP/test.log"']){
  assert.equal(inspect(command).detail.body,command);
 }
 assert.equal(inspect('echo $env:TEMP_EXTRA').limit,'environment');
 assert.equal(inspect('echo $env:UNKNOWN').limit,'environment');
 assert.equal(inspect('echo $env:TEMP $env:API_KEY').limit,'sensitive');
 assert.equal(inspect('echo $env:TEMP; echo password').limit,'sensitive');
 assert.equal(inspect('a '.repeat(10001)).limit,'size');
});
