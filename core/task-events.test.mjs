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

async function fixture(t,options={}){
 const dir=mkdtempSync(join(tmpdir(),'wxbr-event-')),env={WX_MCP_DATA_DIR:dir};
 await configureDefaultProfile(env,{accountId:'weixin'});
 const {grants}=loadServiceConfig(readDefaultProfile(env));
 const h=grants.get('local'),file=join(dir,'channel.sqlite'),ch=openChannel(file,options);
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

import {readdirSync,unlinkSync,symlinkSync,utimesSync,existsSync} from 'node:fs';
import {sweep,stage,deliveryBytes} from './queue-objects.mjs';
function flag(t,k,v){
 const old=process.env[k];
 process.env[k]=String(v);
 t.after(()=>{if(old==null)delete process.env[k];else process.env[k]=old});
}
async function queue(t){
 flag(t,'WX_QUEUE_SNAPSHOTS',1);
 flag(t,'WX_QUEUE_THRESHOLD_BYTES',1048576);
 let archive;
 const f=await fixture(t,{workspaceEnabled:true,saveOutput:async({source})=>{
  await source.copyTo({writeFile:b=>{archive=Buffer.from(b)}});return {name:source.name};
 },readOutput:()=>archive});
 const {db,w,target}=f;
 const root=join(target.cwd,'queue-objects'),out=join(target.cwd,'outputs');
 mkdirSync(out);
 function record(id,bytes=Buffer.alloc(1048576,42)){
  const timestamp=new Date().toISOString();
  writeFileSync(join(out,'same.zip'),bytes);
  writeFileSync(target.file,['task_started','task_complete'].map(type=>JSON.stringify({type:'event_msg',timestamp,
   payload:{type,turn_id:id,turn_attribution:{turn_trigger:'composer'},last_agent_message:'[same](outputs/same.zip)'}})+'\n').join(''),{flag:'a'});
  target.size=statSync(target.file).size;
  ingest(db,db.prepare('select * from task_watch where id=?').get(w.id),target);
 }
 const one=s=>db.prepare(s).get();
 return {...f,record,root,out,one,corrupt:()=>archive.fill(0)};
}
test('threshold, mixed legacy BLOB, same names, disable new writes and drain references',async t=>{
 const {record,db,one,root,drain,status}=await queue(t);
 for(const i of [-1,0,1])record('size'+i,Buffer.alloc(1048576+i,i+2));
 assert.equal(one('select sum(length(bytes)) n from task_parts').n,1048575);
 assert.equal(readdirSync(root).length,2);
 process.env.WX_QUEUE_SNAPSHOTS='0';
 record('legacy');
 await drain();
 assert.equal(one('select count(*) n from delivery_objects').n,2);
 assert.equal(one('select count(*) n from delivery_files').n,2);
 assert.equal(one('select count(*) n from task_objects').n,0);
 const sent=[];
 await drain(async x=>{sent.push([x.attachment.data.length,x.attachment.data[0]]);return 'accepted'});
 assert.deepEqual(sent,[[1048575,1],[1048576,2],[1048577,3],[1048576,42]]);
 assert.equal(status().filter(s=>s==='accepted').length,8);
 assert.deepEqual(readdirSync(root),[]);
});
test('offline and upload failures keep one object, unknown not retried, task resend uses verified archive',async t=>{
 const {record,db,root,drain,ch,h,row,one,corrupt}=await queue(t);
 record('retry');await drain();
 const files=readdirSync(root);
 for(const error of ['offline','upload']){
  await drain(async x=>{x.onRejected(error);return 'failed'});
  assert.deepEqual(readdirSync(root),files);
  db.exec('update task_parts set due=0');
 }
 let filesSent=0;
 const send=async x=>{if(x.attachment){filesSent++;return 'unknown'}return 'accepted'};
 await drain(send);await drain(send);
 assert.equal(filesSent,1);
 assert.deepEqual(readdirSync(root),[]);
 const original=one("select * from deliveries where state='unknown'");
 const resend=()=>ch.invoke(h,'weixin_resend_message',{account_id:row.id,conversation_id:row.conversation,resend_of:original.delivery_id,confirmation_id:'once'});
 const copy=resend();assert.equal(resend().delivery_id,copy.delivery_id);
 assert.equal(copy.original_delivery_id,original.delivery_id);
 assert.equal(copy.resend_of,original.delivery_id);
 assert.equal(one('select count(*) n from delivery_files').n,0);
 assert.equal(readdirSync(root).length,1);
 await drain(async x=>{if(!x.attachment)return 'accepted';x.onRejected('upload');return 'failed'});
 assert.equal(one('select tries from snapshot_retries').tries,1);
 assert.equal(one('select delivery from snapshot_retries').delivery,copy.delivery_id);
 db.exec('update snapshot_retries set due=0');
 await drain(async x=>{if(x.attachment)filesSent++;return 'accepted'});
 assert.equal(one('select count(*) n from snapshot_retries').n,0);
 assert.equal(filesSent,2);assert.equal(one('select count(*) n from task_runs').n,1);
 corrupt();
 assert.throws(()=>ch.invoke(h,'weixin_resend_message',{account_id:row.id,conversation_id:row.conversation,resend_of:copy.delivery_id,confirmation_id:'again'}),/attachment_unavailable/);
});
test('snapshot missing or modified never falls back, independent files still sent',async t=>{
 const {record,db,root,drain,status,one}=await queue(t);
 for(const id of ['missing','changed','ok'])record(id);
 await drain();
 const ids=db.prepare('select id from attachment_objects order by rowid').all();
 const item=one("select * from deliveries where state='queued'");
 for(const key of ['account_id','epoch','host'])assert.throws(()=>deliveryBytes(db,{...item,[key]:'other'},'same.zip'));
 unlinkSync(join(root,ids[0].id));writeFileSync(join(root,ids[1].id),Buffer.alloc(1048576,2));
 let n=0;await drain(async()=>{n++;return 'accepted'});
 assert.equal(n,1);
 assert.deepEqual(status().filter((_,i)=>i%2),['snapshot_missing','snapshot_invalid','accepted']);
});
test('snapshot quota, stale orphan and interrupted handoff cleanup',async t=>{
 const {record,root,db,w,drain,one,status}=await queue(t);
 const loose=stage(db,w,'aborted.zip',Buffer.alloc(64));
 sweep(db,true);assert.ok(existsSync(join(root,loose.id)));
 utimesSync(join(root,loose.id),1,1);sweep(db,true);
 assert.deepEqual(readdirSync(root),[]);
 flag(t,'WX_QUEUE_ACCOUNT_BYTES',1048576);
 record('ok');record('full');
 assert.ok(status().includes('snapshot_quota'));
 const ref=one('select * from task_objects');
 await drain();
 db.prepare('insert into task_objects values(?,?)').run(ref.request,ref.object);
 db.prepare("update task_parts set status='pending' where request=?").run(ref.request);
 let duplicates=0; pump(db,{invoke(){duplicates++}},new Map());assert.equal(duplicates,0);
 assert.equal(one('select count(*) n from task_objects').n,0);
 assert.equal(readdirSync(root).length,1);
 db.exec("update deliveries set state='failed' where state='queued';update attachment_objects set state='deleting'");
 sweep(db,true);assert.deepEqual(readdirSync(root),[]);
});
test('queue directory junction is rejected without redirecting bytes or cleanup',async t=>{
 const {root,out,record,status,db}=await queue(t);
 symlinkSync(out,root,'junction');record('unsafe');sweep(db,true);
 assert.deepEqual(readdirSync(out),['same.zip']);
 assert.deepEqual(status(),['pending','snapshot_failed']);
});
test('revocation and epoch changes retire pending delivery references',async t=>{
 const {record,root,db,drain,ch,row,tick}=await queue(t);
 record('before');await drain();db.exec('update task_watch set enabled=0');
 let n=0;await drain(async()=>{n++;return 'accepted'});assert.equal(n,0);
 db.exec('update task_watch set enabled=1');record('after');await drain();
 ch.bind(row.id,'bot','peer',undefined,{resume:true});tick();
 assert.deepEqual(readdirSync(root),[]);
});
test('task summary and snapshot wait on -2 without losing the queued file or polling the wire',async t=>{
 const {record,drain,root,ch,row,one}=await queue(t);
 record('blocked');
 let calls=0;
 const reject=async x=>{calls++;x.onRejected('0_-2');return 'failed'};
 await drain(reject);await drain(reject);
 assert.equal(calls,1);assert.equal(readdirSync(root).length,1);
 const refresh=i=>ch.commitBatch(row.id,String(i-1),String(i),[{id:'event'+i,peer:'peer',token:'ctx'+i,text:'hi',time:i}]);
 refresh(2);await drain();await drain(reject);await drain(reject);
 assert.equal(calls,2);assert.equal(readdirSync(root).length,1);
 refresh(3);
 await drain(async x=>{calls++;assert.equal(x.attachment.data.length,1048576);return 'accepted'});
 assert.equal(calls,3);assert.deepEqual(readdirSync(root),[]);
 assert.equal(one("select count(*) n from deliveries where state='accepted'").n,2);
});
import {spawnSync} from 'node:child_process';
test('process exits after rename, after delivery commit and during GC recover on restart',async t=>{
 const {record,db,target,root,out,one,ch,row,grants,tick,drain}=await queue(t);
 function crash(code,exit){
  const src=['queue-objects','channel','task-ledger','setup','config'].map(name=>
   'import * as '+name.replace('-','_')+' from '+JSON.stringify(new URL('./'+name+'.mjs',import.meta.url).href)+';').join('\n');
  const child=spawnSync(process.execPath,['--input-type=module','-e',src+`
   import {DatabaseSync} from 'node:sqlite';
   const dir=process.argv[1],file=dir+'/channel.sqlite',db=new DatabaseSync(file);
   const w=db.prepare('select * from task_watch').get();
   `+code,target.cwd],{encoding:'utf8',timeout:20000});
  assert.equal(child.status,exit,child.stderr);
 }
 record('crash');
 crash("queue_objects.stage(db,w,'orphan.zip',Buffer.alloc(512));process.exit(73)",73);
 assert.equal(readdirSync(root).length,2);
 for(const id of readdirSync(root))utimesSync(join(root,id),1,1);
 tick();await ch.drain(row.id,{send:async()=> 'accepted'},grants);
 crash(`const ch=channel.openChannel(file);
 const {grants}=config.loadServiceConfig(setup.readDefaultProfile({WX_MCP_DATA_DIR:dir}));
 task_ledger.pump(db,{invoke(...args){ch.invoke(...args);process.exit(74)}},grants)`,74);
 assert.equal(readdirSync(root).length,1);
 assert.ok(one('select 1 from task_objects join delivery_objects using(object)'));
 tick();
 assert.equal(one('select count(*) n from task_objects').n,0);
 let sent=0;
 await ch.drain(row.id,{send:async x=>{sent++;assert.equal(x.attachment.data[0],42);return 'accepted'}},grants);
 assert.equal(sent,1);
 crash(`const exec=db.exec.bind(db);db.exec=sql=>{exec(sql);if(sql.includes("SET state='deleting'"))process.exit(75)};
 queue_objects.sweep(db,true)`,75);
 assert.equal(one('select state from attachment_objects').state,'deleting');
 const restart=openChannel(join(target.cwd,'channel.sqlite'));restart.close();
 await drain(async()=>{sent++;return 'accepted'});
 assert.equal(sent,1);assert.deepEqual(readdirSync(root),[]);
 assert.equal(statSync(join(out,'same.zip')).size,1048576);
});
test('two active accounts have distinct quotas and receive only their own same-name snapshot',async t=>{
 const {db,ch,grants,record,h,row,target,tick,root,one}=await queue(t);
 flag(t,'WX_QUEUE_ACCOUNT_BYTES',1048576);
 record('first',Buffer.alloc(1048576,11));
 const id='other';
 const host={...h,accounts:[...h.accounts,id]};
 grants.set(h.id,host);
 ch.bind(id,'bot2','peer2');
 ch.commitBatch(id,'','1',[{id:'m2',peer:'peer2',token:'ctx2',text:'hi',time:1}]);
 const other=one("select * from accounts where id='other'");
 db.prepare('insert into chat_routes values(?,?,?,?,?,?)').run(h.id,other.epoch,'second','second',1,Date.now()+60000);
 db.prepare('insert into personal_routes values(?,?)').run('second',id);
 const watch=enable(db,other,host,'second','second',target,true);
 begin(db,watch,'second',1);
 finish(db,watch,'second',2,'done',[{name:'same.zip',snapshot:stage(db,watch,'same.zip',Buffer.alloc(1048576,22))}]);
 assert.equal(readdirSync(root).length,2);
 const seen=[];
 for(let i=0;i<2;i++)for(const a of [id,row.id]){
  tick();await ch.drain(a,{send:async x=>{if(x.attachment)seen.push([a,x.attachment.data[0]]);return 'accepted'}},grants);
 }
 tick();assert.deepEqual(seen,[[id,22],[row.id,11]]);
 assert.deepEqual(readdirSync(root),[]);
});
