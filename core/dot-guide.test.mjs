import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const root=resolve(process.env.WX_TEST_PACKAGE_ROOT||join(import.meta.dirname,'..'));
const load=f=>import(pathToFileURL(join(root,f)));
const {openChannel}=await load('core/channel.mjs');
const {guide}=await load('core/dot-guide.mjs');
const {installWake,enableWake}=await load('core/dot-wake.mjs');
const {createHostGroup}=await load('adapters/conversation/workbench-rooms.mjs');

async function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'guide-dot-')),file=join(dir,'channel.sqlite');
  const ch=openChannel(file,{currentChat:true}),db=new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=3000');
  t.after(()=>{db.close();ch.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  ch.bind('training','bot-a','person-a');
  ch.bind('other','bot-b','person-b');
  const actor=ch.account('training');
  const base={account:'training',key:'Cloud',directEpoch:actor.epoch,direct:true,afterSeq:0,label:'Dot'};
  await Promise.all([delay(25),ch.waitForEvents({id:'local',accounts:['training'],allowProactive:true},{account_id:'training',window_id:'Cloud',window_title:'Cloud',wait_ms:10},AbortSignal.timeout(2500))]);
  db.exec("INSERT INTO retained_personal_routes SELECT epoch,route_key FROM chat_routes WHERE route_key='Cloud'");
  installWake(db);enableWake(db,'training','Cloud');
  writeFileSync(join(dir,'dot-slack.json'),JSON.stringify(base));
  const group=(name,owner=actor)=>createHostGroup(db,owner,{name,windowId:randomBytes(12).toString('hex')},'zh-CN').room_id;
  const id={host:'design',conversation:'chat-design',secret:randomBytes(32).toString('hex')};
  const run=(request,who=id)=>guide(db,base,who,request);
  const choose=(x,choice=1)=>run({step:x.step,choice});
  const start=()=>run({intent:'join',label:'Dot · 设计'});
  const selection=()=>db.prepare('SELECT * FROM active_windows').all();
  return {db,ch,dir,run,choose,start,group,selection,id,base};
}

test('Dot guide: registration, cancel, expiry, replay, identity and reversible exit',async t=>{
  const {db,run,choose,start,selection,id}=await fixture(t);
  const before=selection();
  assert.equal(choose(start(),3).state,'cancelled');
  const first=start();
  assert.equal(choose(first,30).state,'invalid');
  assert.equal(run({step:first.step,choice:1},{...id,host:'other',conversation:'other-chat'}).state,'expired');
  db.exec('UPDATE dot_guide SET expires=0');
  assert.equal(choose(first).state,'expired');
  const account=choose(start());
  assert.equal(choose(account).listener,'start');
  assert.equal(choose(account).state,'expired');
  assert.equal(start().state,'bound');
  assert.throws(()=>run({intent:'exit'},{...id,secret:'0'.repeat(64)}),/host_not_authorized/);
  assert.equal(choose(run({intent:'exit'})).state,'paused');
  assert.equal(choose(start()).state,'bound');
  assert.equal(db.prepare('SELECT count(*) n FROM dot_hosts').get().n,1);
  assert.deepEqual(selection(),before);
  assert.equal(run({intent:'join'},null).state,'bound');
});

test('Dot guide: authorized room snapshot, conflict, repeat, group permission survives exit',async t=>{
  const {db,run,choose,start,group,selection,ch}=await fixture(t);
  const room=group('项目群'),other=group('另一个群',ch.account('other'));
  const before=selection();
  const list=choose(choose(start(),2));
  assert.deepEqual(list.choices,['项目群','取消']);
  const alias=choose(list);
  assert.ok(alias.message.includes('公开'));
  db.prepare('UPDATE rooms SET name=? WHERE room_id=?').run('改名',room);
  assert.equal(choose(alias).state,'expired');
  const rooms=()=>run({intent:'groups'});
  const names=choose(rooms());
  db.prepare("INSERT INTO room_personal_assistants VALUES(?,?,?,?,?,1)").run(room,'设计','training','unrelated','another');
  assert.equal(choose(names).state,'conflict');
  const refreshed=choose(rooms());
  assert.ok(!refreshed.choices.includes('@设计'));
  assert.equal(choose(refreshed).state,'joined');
  const grant=()=>db.prepare("SELECT authorization_id FROM room_personal_assistants WHERE route_key<>'unrelated'").get();
  const saved=grant();
  assert.ok(saved);
  assert.equal(choose(run({intent:'exit'})).state,'paused');
  assert.equal(choose(start()).state,'bound');
  assert.equal(choose(rooms()).state,'joined');
  assert.deepEqual(grant(),saved);
  db.prepare('INSERT INTO room_members VALUES(?,?,?,?)').run(other,'training','member',Date.now());
  const list2=rooms(),pending=choose(choose(list2,list2.choices.indexOf('另一个群')+1));
  assert.equal(pending.state,'pending');
  assert.equal(db.prepare('SELECT approved FROM room_personal_assistants WHERE room_id=?').get(other).approved,0);
  assert.deepEqual(selection(),before);
});

test('Windows Dot conversation guide via PowerShell and protected credential',{skip:process.platform!=='win32'},async t=>{
  const {dir,group,selection}=await fixture(t);
  rmSync(join(dir,'dot-slack.json'));
  group('Example');
  const before=selection();
  function call(arg,...rest){
    const params=arg.step?['-Step',arg.step,'-Choice',String(Math.max(1,arg.choices.indexOf('training')+1))]:['-Intent',arg,...rest];
    const r=spawnSync('pwsh.exe',['-NoProfile','-File',join(root,'core/dot-guide.ps1'),'-ProfileDir',dir,...params],{windowsHide:true,timeout:10000,encoding:'utf8',env:{...process.env,CODEX_THREAD_ID:'guide-sandbox'}});
    assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  }
  assert.equal(call(call(call('join','-Label','Dot · 独立测试'))).state,'bound');
  assert.equal(call(call(call('groups'))).state,'joined');
  assert.equal(call(call('exit')).state,'paused');
  assert.equal(call(call('join')).state,'bound');
  assert.deepEqual(selection(),before);
});

test('Guided Dot receives a group mention, exits, rejoins and receives personal messages independently',async t=>{
  const {db,dir,ch,id,run,choose,start,group,base}=await fixture(t);
  const {renewDirect,drainDirect}=await load('core/dot-slack.mjs');
  const {hosts}=await load('core/dot-hosts.mjs');
  const host={id:'local',accounts:['training'],allowProactive:true};
  group('项目群');
  assert.equal(choose(choose(choose(choose(start(),2)))).state,'joined');
  const [cfg]=hosts(db,base);
  const call=(action,value)=>{
    const r=spawnSync(process.execPath,[join(root,'core/dot-direct.mjs'),action,dir,value,id.host,id.conversation],
      {windowsHide:true,timeout:6000,encoding:'utf8',input:'reply',env:{...process.env,WXBR_DOT_HOST_SECRET:id.secret}});
    assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  };
  async function turn(text,room){
    assert.ok(renewDirect(db,cfg));
    const key=crypto.randomUUID();
    ch.commitBatch('training',ch.account('training').cursor,key,[{id:key,text,peer:'person-a',token:'opaque-'+key,time:Date.now()}]);
    const {nonce}=call('wait','2');
    const task=call('take',nonce);
    assert.equal(task.room?.name,room);
    if(!room)assert.equal(task.text,text);
    assert.equal(call('take',nonce),null);
    assert.equal(call('reply',nonce).state,'queued');
    await drainDirect(db,cfg,()=>async(name,data)=>ch.invoke(host,name,data));
    await ch.drain('training',{send:async()=> 'accepted'},new Map([['local',host]]));
    assert.equal(call('receipt',nonce).state,'accepted');
  }
  await turn('@设计 在吗','项目群');
  assert.equal(choose(run({intent:'exit'})).state,'paused');
  assert.equal(choose(start()).state,'bound');
  await turn('@所有 你好','项目群');
  db.prepare('UPDATE active_windows SET route_key=?,label=? WHERE epoch=?').run(cfg.key,cfg.label,base.directEpoch);
  assert.match(choose(run({intent:'exit'})).message,/另一条/);
  await turn('私人问题');
});

test('Dot first guide without legacy file, supervisor restarts a dead worker and never claims the message',{timeout:20000},async t=>{
  let worker;
  t.after(async()=>{if(worker&&worker.exitCode===null){worker.kill();await delay(250);}});
  const {dir,db,ch,id,selection,base}=await fixture(t);
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {runDirect}=await load('core/dot-direct.mjs');
  const {remoteHosts}=await load('core/dot-hosts.mjs');
  rmSync(join(dir,'dot-slack.json'));
  const before=selection();
  const ask=request=>runDirect({...id,dir,action:'guide',input:Buffer.from(JSON.stringify(request)).toString('base64url')});
  const menu=await ask({intent:'join',label:'Dot fresh'});
  const accounts=await ask({step:menu.step,choice:1});
  assert.equal(accounts.choices.length,3);
  const bound=await ask({step:accounts.step,choice:accounts.choices.indexOf('training')+1});
  assert.equal(bound.state,'bound');
  assert.deepEqual(selection(),before);
  const [cfg]=remoteHosts(db);
  worker=spawn(process.execPath,[join(root,'core/dot-direct.mjs'),'listen',dir,'110',id.host,id.conversation],
    {windowsHide:true,env:{...process.env,WXBR_DOT_HOST_SECRET:id.secret},stdio:['ignore','pipe','pipe','ipc']});

  const done=once(worker,'close');
  let out='',err='';const pids=[];
  worker.stdout.on('data',b=>out+=b);worker.stderr.on('data',b=>err+=b);
  worker.on('message',m=>pids.push(m.worker));
  async function until(fn){for(let n=0;n<100;n++){if(fn())return;await delay(60);}assert.fail(err||'wait timeout');}
  await until(()=>pids.length&&db.prepare('SELECT 1 FROM waiting_windows WHERE route_key=?').get(cfg.key));
  process.kill(pids[0]);
  await until(()=>{try{process.kill(pids[0],0);return false;}catch(e){return e.code==='ESRCH';}});
  db.prepare('UPDATE active_windows SET route_key=?,label=? WHERE epoch=?').run(cfg.key,cfg.label,base.directEpoch);
  const key=crypto.randomUUID();
  ch.commitBatch('training',ch.account('training').cursor,key,[{id:key,text:'offline question',peer:'person-a',token:'test',time:Date.now()}]);
  assert.equal(db.prepare('select count(*) n from wake_outbox where route_key=?').get(cfg.key).n,1);
  await until(()=>pids.length===2);
  await until(()=>out.length>0);
  assert.equal((await done)[0],0,err);
  const nonce=JSON.parse(out).nonce;
  assert.equal(db.prepare('SELECT state FROM wake_outbox WHERE nonce=?').get(nonce).state,'pending');
  const take=()=>runDirect({...id,dir,action:'take',input:nonce});
  assert.equal((await take()).text,'offline question');
  assert.equal(await take(),null);
});

test('Dot offline reminders respect grace, replay, recovery and intentional exit',async t=>{
  const {dir,db,run,start,choose,base}=await fixture(t);
  const {inspectListeners}=await load('core/dot-health.mjs');
  choose(choose(start()));
  const cfg=db.prepare('SELECT * FROM dot_hosts').get();
  db.prepare("DELETE FROM wake_routes WHERE route_key='Cloud'").run();
  const calls=[];
  const send=async args=>{calls.push(args);if(calls.length===1)throw Error('lost');return {delivery_id:'demo'};};
  const tick=n=>inspectListeners(db,dir,send,n);
  await tick(0);await tick(89999);assert.equal(calls.length,0);
  await tick(90000);await tick(92000);assert.equal(calls.length,1);
  await tick(150000);await tick(300000);assert.equal(calls.length,2);
  assert.equal(calls[0].request_id,calls[1].request_id);
  assert.equal(calls[0].account_id,'training');
  assert.equal(calls[0].notification_type,'alert');
  db.prepare("INSERT OR REPLACE INTO waiting_windows(host,epoch,route_key,label,expires_at) VALUES('local',?,?,?,?)").run(base.directEpoch,cfg.route_key,cfg.label,330000);
  await tick(310000);await tick(340000);await tick(430000);
  assert.equal(calls.length,3);assert.notEqual(calls[0].request_id,calls[2].request_id);
  assert.equal(choose(run({intent:'exit'})).state,'paused');
  await tick(540000);await tick(700000);assert.equal(calls.length,3);
  assert.equal(db.prepare('SELECT count(*) n FROM dot_health').get().n,0);
});

test('Dot missing listener creates one real notification record on the original synthetic account',async t=>{
  const {dir,db,ch}=await fixture(t);
  const {inspectListeners}=await load('core/dot-health.mjs');
  const host={id:'local',accounts:['training'],allowProactive:true};
  const key=crypto.randomUUID();
  ch.commitBatch('training',ch.account('training').cursor,key,[{id:key,text:'example',peer:'person-a',token:'demo',time:Date.now()}]);
  db.exec("DELETE FROM waiting_windows WHERE route_key='Cloud'");
  let count=0;
  const notify=args=>{count++;return ch.invoke(host,'weixin_send_message',args);};
  await inspectListeners(db,dir,notify,1000);
  await inspectListeners(db,dir,notify,92000);
  await inspectListeners(db,dir,notify,192000);
  assert.equal(count,1);
  const rows=db.prepare("SELECT account_id,kind FROM deliveries JOIN notification_kinds USING(delivery_id) WHERE request_id LIKE 'dot-offline-%'").all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].account_id,'training');
  assert.equal(rows[0].kind,'alert');
  let packets=0;
  await ch.drain('training',{send:async()=>{packets++;return 'accepted';}},new Map([['local',host]]));
  assert.ok(packets>0);
  assert.equal(db.prepare("SELECT state FROM deliveries WHERE request_id LIKE 'dot-offline-%'").get().state,'accepted');
});

test('Clean profile needs pairing and rejects stale account selection before creating the first Dot',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'guide-new-')),file=join(dir,'channel.sqlite');
  const ch=openChannel(file,{currentChat:true}),db=new DatabaseSync(file);
  t.after(()=>{db.close();ch.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  const {runDirect}=await load('core/dot-direct.mjs');
  const id={host:'session-fresh',conversation:'new-chat',secret:randomBytes(32).toString('hex')};
  const call=request=>runDirect({...id,dir,action:'guide',input:Buffer.from(JSON.stringify(request)).toString('base64url')});
  const menu=()=>call({intent:'groups',label:'ChatGPT · Dot'});
  const pick=async a=>call({step:a.step,choice:1});
  assert.equal((await menu()).state,'pair');
  ch.bind('training','bot-a','person-a');
  const old=await menu();
  db.prepare("UPDATE accounts SET epoch=? WHERE id='training'").run(crypto.randomUUID());
  assert.equal((await pick(old)).state,'expired');
  assert.equal((await pick(await menu())).listener,'start');
  assert.equal(db.prepare('SELECT count(*) n FROM wake_routes').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM dot_hosts').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM active_windows').get().n,0);
});
