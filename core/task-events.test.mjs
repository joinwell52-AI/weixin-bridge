import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openChannel} from './channel.mjs';
import {configureDefaultProfile,readDefaultProfile} from './setup.mjs';
import {loadServiceConfig} from './config.mjs';
import {defaultPolicy} from './notifications.mjs';
import {enable} from './task-settings.mjs';
import {pump,begin,finish} from './task-ledger.mjs';
import {event,ingest} from './task-events.mjs';

async function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'wxbr-event-')),env={WX_MCP_DATA_DIR:dir};
 await configureDefaultProfile(env,{accountId:'weixin'});
 const {grants}=loadServiceConfig(readDefaultProfile(env));
 const h=grants.get('local'),file=join(dir,'channel.sqlite'),ch=openChannel(file);
 const db=new DatabaseSync(file);
 t.after(()=>{db.close();ch.close();rmSync(dir,{recursive:true,force:true})});
 const a=h.accounts[0];
 ch.bind(a,'bot','peer');
 ch.commitBatch(a,'','1',[{id:'m',peer:'peer',token:'ctx',text:'hi',time:1}]);
 const row=db.prepare('select * from accounts where active=1').get();
 const target={size:0,identity:'test',file:join(dir,'data'),cwd:dir};
 const add=(route,host=h,schedule='')=>{
 db.prepare('insert into chat_routes values(?,?,?,?,?,?)').run('local',row.epoch,route,route,1,Date.now()+60000);
 db.prepare('insert into personal_routes values(?,?)').run(route,a);
 return enable(db,row,host,route,route,target,true,schedule)};
 const w=add('personal');
 const tick=()=>pump(db,ch,grants);
 const drain=async(send=async()=> 'accepted')=>{tick();await ch.drain(a,{send},grants);tick()};
 const status=()=>db.prepare('select status from task_parts order by rowid').all().map(r=>r.status);
 const run=(turn,kind='done')=>{begin(db,w,turn,1);finish(db,w,turn,2,kind,[{name:'a.xlsx',data:Buffer.from('ok')}])};
 return {db,w,row,h,add,target,run,drain,tick,status,ch,grants};
}
test('desktop completion snapshots current outputs only, ignores queue, no public proactive grant',async t=>{
 const {db,w,target,drain,status,ch,h,row}=await fixture(t);
 mkdirSync(join(target.cwd,'outputs'));writeFileSync(join(target.cwd,'outputs','稿.html'),'ok');
 const record=(type,trigger)=>JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),payload:{type,turn_id:trigger,turn_attribution:{turn_trigger:trigger},last_agent_message:'[稿](outputs/稿.html) [x](../private.txt)'}})+'\n';
 writeFileSync(target.file,['queue','composer'].map(x=>record('task_started',x)+record('task_complete',x)).join(''));
 target.size=statSync(target.file).size;
 ingest(db,{...w,pos:0,identity:'test'},target);
 assert.throws(()=>ch.invoke(h,'weixin_send_message',{account_id:row.id,conversation_id:row.conversation,request_id:'manual',notification_route:w.route,content:{type:'text',text:'no'}}),/reply_required/);
 await drain();await drain(async x=>{assert.equal(x.attachment.name,'稿.html');return 'accepted'});
 assert.deepEqual(status(),['accepted','accepted']);
});
test('duplicate completion, upload retry, unknown receipt never resent',async t=>{
 const {db,run,status,drain}=await fixture(t);
 run('a');run('a');await drain();
 await drain(async x=>{x.onRejected('upload');return 'failed'});
 assert.deepEqual(status(),['accepted','retry']);
 db.exec('update task_parts set due=0');
 await drain(async()=> 'unknown');await drain();
 assert.deepEqual(status(),['accepted','unknown']);
});
test('quiet, revocation, failed task, cancellation and file controls',async t=>{
 const {db,row,run,status,drain}=await fixture(t);
 const change=p=>db.prepare("insert or replace into notification_accounts values(?,'custom',?)").run(row.epoch,JSON.stringify({...defaultPolicy,...p}));
 change({files:false});run('a');await drain();
 assert.deepEqual(status(),['accepted','notification_media_disabled']);
 change({completion:false});run('b');await drain();assert.equal(status()[2],'notification_disabled');
 run('c','cancelled');assert.equal(status().length,4);
 change({quiet:true,start:new Date().toTimeString().slice(0,5),end:new Date(Date.now()+3600000).toTimeString().slice(0,5)});
 run('d');await drain();assert.equal(status()[4],'quiet');
 change({enabled:false});await drain();assert.equal(status()[4],'revoked');
});
test('heartbeat bound to schedule only, review classified once',async t=>{
 const {db,add,grants,h,target,drain,status}=await fixture(t);
 const g={...h,id:'growth',allowProactive:true};grants.set(g.id,g);
 const w=add('schedule',g,'abc');
 const send=(type,payload)=>event(db,w,target.cwd,{type,payload,timestamp:new Date().toISOString()});
 for(const id of ['other','abc']){
 send('event_msg',{type:'task_started',turn_id:id,turn_attribution:{turn_trigger:'automation_heartbeat_scheduled'}});
 send('response_item',{type:'function_call_output',namespace:'agent',output:'<heartbeat>\n  <automation_id>'+id+'</automation_id>'});
 send('event_msg',{type:'task_complete',turn_id:id});
 }
 await drain();assert.deepEqual(status(),['accepted']);assert.equal(db.prepare('select kind from notification_kinds').get().kind,'approval');
});
test('reopening the bridge recovers the attachment only; disconnection never changes the target',async t=>{
 const {db,run,ch,grants,row,target,tick,status}=await fixture(t);
 run('restart');tick();
 await ch.drain(row.id,{send:async()=> 'accepted'},grants);
 const reopened=openChannel(join(target.cwd,'channel.sqlite'));
 const sent=[];
 try{
  pump(db,reopened,grants);
  await reopened.drain(row.id,{send:async x=>{sent.push(x.attachment?.name);return 'accepted'}},grants);
  pump(db,reopened,grants);
  assert.deepEqual(sent,['a.xlsx']);assert.deepEqual(status(),['accepted','accepted']);
  run('lost');db.exec('UPDATE accounts SET active=0');tick();
  assert.deepEqual(status().slice(-2),['revoked','revoked']);
 }finally{reopened.close()}
});
test('route switch does not redirect notifications; failure is text only; offline reconnect',async t=>{
 const {db,add,w,row,run,drain,status}=await fixture(t);
 const second=add('second');
 begin(db,second,'same',1);finish(db,second,'same',2,'done');
 run('same','failed');
 db.prepare('INSERT OR REPLACE INTO active_windows VALUES(?,?,?,?)').run(row.epoch,second.route,'second',Date.now());
 await drain(async x=>{x.onRejected('offline');return 'failed'});
 assert.deepEqual(status(),['retry','retry']);
 db.exec('UPDATE task_parts SET due=0');
 const sent=[];
 await drain(async x=>{sent.push(x.body);return 'accepted'});
 assert.match(sent[0],/second/);assert.match(sent[1],/personal.*异常提醒/);
 assert.deepEqual(status(),['accepted','accepted']);
});
test('unsupported source, late revocation and cancelled events do not bypass permissions',async t=>{
 const {db,w,row,run,tick,drain,status}=await fixture(t);
 const {sources}=await import('./task-settings.mjs');
 assert.equal(sources(db,row,[])[0].supported,false);
 run('off');tick();db.prepare('update task_watch set enabled=0 where id=?').run(w.id);
 await drain(async()=>{throw Error('unexpected send')});
 assert.deepEqual(status(),['revoked','revoked']);
});
