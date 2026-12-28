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
 assert.equal(log('on-request','queue','guardian_subagent'),undefined);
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
 for(const source of ['composer','queue','automation_heartbeat_scheduled']){
  writeFileSync(file,JSON.stringify({type:'event_msg',payload:{type:'task_started',turn_id:'t',turn_attribution:{turn_trigger:source}}})+'\n'+JSON.stringify({type:'turn_context',payload:{turn_id:'t',approval_policy:'on-request'}}));
  assert.equal(permissionTurn(file,'t')?.source==='composer',source==='composer');
  assert.equal(permissionTurn(file,'another'),undefined);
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
 db.prepare('INSERT INTO queue_approval_routes VALUES (?,?,0)').run(row.epoch,key);
 db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(row.epoch,key,'Test',Date.now());
 const text='测试\n【WXBR '+hash(args.event).slice(0,12)+'】';
 const q=new DatabaseSync(join(dir,'queue-'+hash(JSON.stringify([row.epoch,key]))+'.sqlite'));
 q.exec('CREATE TABLE records(id TEXT, category TEXT,data TEXT)');
 q.prepare("INSERT INTO records VALUES(?,'message',?)").run(args.event,JSON.stringify({state:'running',queueDigest:hash(text)}));
 q.close();
 const hook={session_id:key,turn_id:'turn',cwd:dir,transcript_path:file,hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{command:'git status'}};
 for(const [policy,answer] of [['never',null],['on-request',true],['on-request',false]]){
  writeFileSync(file,[{type:'event_msg',payload:{type:'task_started',turn_id:'turn',turn_attribution:{turn_trigger:'queue'}}},
    {type:'turn_context',payload:{turn_id:'turn',approval_policy:policy,approvals_reviewer:'user'}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}}].map(x=>JSON.stringify(x)).join('\n'));
  await drain();
  const before=sent.length;
  const decision=desktopDecision(hook,dir,AbortSignal.timeout(10000));
  if(answer!==null){
   for(let i=0;i<100&&sent.length===before;i++){await wait(10);await drain()}
   assert.equal(sent.length,before+1);
   input(answer?'同意':'拒绝');
  }
  assert.equal(await decision,answer);
 }
});
