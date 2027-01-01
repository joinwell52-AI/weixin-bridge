import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { Script,runInNewContext } from 'node:vm';
import { addTaskStatus, observeRoute, taskStatus, invalidateTurn } from './task-status.mjs';

test('same label, distinct routes, count only the current account and epoch',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE codex_queue_routes(account_id, epoch, route_key); INSERT INTO codex_queue_routes VALUES ('a','e','first'),('a','e','second'),('b','x','third')");
 const list=['first','second','third','room:x'].map(name=>({name,label:'Orbit'}));
 const obs=observeRoute('a','e','first',()=>100);
 obs.begin().report('turn','running');
 let calls=0;
 addTaskStatus(db,'a','e',list,(a,e)=>{
  calls++;
  assert.deepEqual([a,e],['a','e']);
  return new Map([['second',{count:2,expires:1000,code:'secret'}]]);
 },200);
 assert.equal(calls,1);
 assert.deepEqual(list.map(x=>x.taskStatus?.state),['running','approval_pending',undefined,undefined]);
 assert.equal(list[1].taskStatus.pendingCount,2);
 assert.ok(!JSON.stringify(list).includes('secret'));
 db.close();obs.close();
});

test('only explicit snapshots advance state, no delivery inference',()=>{
 let now=1;
 const obs=observeRoute('a','e','k',()=>now),turn=obs.begin();
 const read=()=>taskStatus('a','e','k',null,now);
 assert.equal(read().state,'unknown');
 for (const state of ['queued','running','desktop_required','idle']) {
  turn.report('T',state);
  assert.equal(read().state,state);
 }
 for (const signal of ['accepted','failed','typing','auto_review','completed']) {
  turn.report('T',signal);
  assert.equal(read().state,'unknown');
 }
 obs.close();
});

test('silent expiry, explicit disconnect, fresh evidence and restart',()=>{
 let now=1;
 const obs=observeRoute('a','e','k',()=>now),turn=obs.begin();
 const read=()=>taskStatus('a','e','k',null,now);
 turn.report('x','running');
 const at=read().lastConfirmedAt;
 now+=14999;assert.equal(read().state,'running');
 now++;assert.deepEqual(read(),{state:'unknown',lastConfirmedAt:at});
 turn.report('x','running');assert.equal(read().state,'running');
 turn.end();assert.equal(read().state,'unknown');
 obs.close();assert.equal(read().lastConfirmedAt,null);
});

test('late results cannot clear a newer task or cross an epoch',()=>{
 const obs=observeRoute('a','e','k'),a=obs.begin(),b=obs.begin();
 b.report('B','running');a.report('A','idle');a.end();b.report('A','idle');
 assert.equal(taskStatus('a','e','k').state,'running');
 assert.equal(taskStatus('a','new','k').state,'unknown');
 assert.equal(taskStatus('b','e','k').state,'unknown');
 obs.close();
});

test('approval expires and a decision cannot imply completion or resumption',()=>{
 const obs=observeRoute('a','e','k',()=>1),t=obs.begin();
 t.report('x','running');
 const counts=new Map([['k',{count:1,expires:5}]]);
 assert.equal(taskStatus('a','e','k',counts,4).state,'approval_pending');
 invalidateTurn('a','e','k');
 assert.equal(taskStatus('a','e','k',counts,5).state,'unknown');
 t.report('x','running');assert.equal(taskStatus('a','e','k',null,6).state,'running');
 obs.close();
});

const script=readFileSync(new URL('../../examples/workbench.html',import.meta.url),'utf8').split('<script>')[1].split('</script>')[0];
test('workbench script parses and renders bilingual, expiring, non-switching review links',()=>{
 new Script(script);
 const document={createElement:tag=>({tag,dataset:{},children:[],append(...x){this.children.push(...x)}})};
 const render=runInNewContext('('+script.slice(script.indexOf('function taskLine'),script.indexOf('let expiryTimer'))+')',{document,english:true,text:(a,b)=>b});
 const status={state:'approval_pending',pendingCount:2,lastConfirmedAt:new Date(1).toISOString(),validUntil:new Date(8).toISOString()};
 assert.equal(render(status,7).children.at(-1).href,'/workbench/profile?approval=pending');
 assert.equal(render(status,8).dataset.state,'unknown');
 assert.equal(render({...status,state:'future'},2).dataset.state,'unknown');
 assert.equal(render({...status,state:'desktop_required'},2).children.length,0);
});

test('a late profile response cannot restore an approval after the return refresh',async()=>{
 const requests=[],states=[];
 const context={location:{protocol:'https:'},profile:null,unavailable:false,
  fetch:()=>new Promise(resolve=>requests.push(resolve)),render(){states.push(context.profile)}};
 const load=runInNewContext(script.slice(script.indexOf('let revision ='),script.indexOf('async function selectConversation'))+';loadProfile',context);
 const old=load(false),fresh=load(false);
 requests[1]({ok:true,json:async()=>({state:'unknown'})});
 await fresh;
 requests[0]({ok:true,json:async()=>({state:'approval_pending'})});
 await old;
 assert.equal(states.length,1);
 assert.equal(states[0].state,'unknown');
 const disconnect=load(false);
 requests[2]({status:503,ok:false});
 await disconnect;
 assert.equal(context.profile,undefined);
 assert.equal(context.unavailable,true);
});

test('30 conversations share one status lookup and survive an unavailable approval source',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE codex_queue_routes(account_id,epoch,route_key)');
 const rows=Array.from({length:30},(_,i)=>({name:String(i)}));
 for(const r of rows)db.prepare('INSERT INTO codex_queue_routes VALUES (?,?,?)').run('a','e',r.name);
 let calls=0;
 addTaskStatus(db,'a','e',rows,()=>{calls++;throw Error('offline')});
 assert.equal(calls,1);
 assert.ok(rows.every(x=>x.taskStatus.state==='unknown'));
 db.close();
});

import { mkdtempSync,mkdirSync,writeFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { desktopSnapshot } from './desktop-activity.mjs';
import { desktopPrompt } from './task-status.mjs';

test('live inventory requires current projection, local session and matching queue',t=>{
 const home=mkdtempSync(join(tmpdir(),'wx-task-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 mkdirSync(join(home,'sessions'));
 const file=join(home,'sessions','rollout');
 writeFileSync(file,'abc');
 const sql=(name,s)=>{
  const db=new DatabaseSync(join(home,name+'.sqlite'));
  try { db.exec(s); } finally { db.close(); }
 };
 const read=()=>desktopSnapshot(home,'k');
 assert.equal(read(),undefined);
 sql('state_5',"CREATE TABLE threads(id,archived,rollout_path); INSERT INTO threads VALUES ('k',0,'"+file.replaceAll("'","''")+"')");
 sql('queue_1',"CREATE TABLE queued_items(thread_id); INSERT INTO queued_items VALUES ('other')");
 sql('thread_history_1',`CREATE TABLE thread_turns(thread_id,turn_id,status,rollout_ordinal,rollout_end_byte_offset);
 CREATE TABLE thread_history_projection_state(thread_id,next_rollout_byte_offset);
 INSERT INTO thread_turns VALUES ('k','t','completed',1,3);
 INSERT INTO thread_history_projection_state VALUES ('k',3)`);
 assert.equal(read().state,'idle');
 sql('queue_1',"INSERT INTO queued_items VALUES ('k')");
 assert.equal(read().state,'queued');
 sql('thread_history_1',"INSERT INTO thread_turns VALUES ('k','new','inProgress',2,NULL)");
 assert.equal(read().active,true);
 assert.ok(Number.isFinite(read().updatedAt));
 writeFileSync(file,'more');
 assert.equal(read(),undefined);
});

test('desktop reveal is scoped, expires without renewal, and yields to mobile approval and progress',()=>{
 let now=100;
 const route=observeRoute('a','e','k',()=>now);
 const state=(map)=>taskStatus('a','e','k',map,now).state;
 route.snapshot({state:'idle'},'queued');
 assert.equal(state(),'queued');
 route.snapshot({state:'idle'},'busy');
 assert.equal(state(),'unknown');
 const sample={turn:'t',offset:10,active:true};
 route.snapshot(sample);
 desktopPrompt('a','old','k',sample,now);
 assert.equal(state(),'unknown');
 desktopPrompt('a','e','k',sample,now);
 assert.equal(state(),'desktop_required');
 assert.equal(state(new Map([['k',{count:1,expires:200}]])),'approval_pending');
 route.snapshot(sample);
 now+=15000;
 assert.equal(state(),'unknown');
 desktopPrompt('a','e','k',sample,now);
 route.snapshot({...sample,offset:11});
 assert.equal(state(),'unknown');
 route.snapshot({state:'idle'});
 assert.equal(state(),'idle');
 route.snapshot(null);
 assert.equal(state(),'unknown');
 route.close();
});

test('desktop-initiated turn uses actual rollout freshness and cannot revive a decision',()=>{
 let clock=1000;
 const route=observeRoute('a','e','desk',()=>clock);
 const read=()=>taskStatus('a','e','desk',null,clock);
 const sample={turn:'t',offset:80,active:true,updatedAt:950};
 route.snapshot(sample,'queued');
 assert.equal(read().state,'running');
 clock=15950;
 route.snapshot(sample);
 assert.equal(read().state,'unknown');
 assert.equal(Date.parse(read().lastConfirmedAt),950);
 const progress={...sample,offset:83,updatedAt:clock};
 route.snapshot(progress);
 assert.equal(read().state,'running');
 desktopPrompt('a','e','desk',progress,clock);
 route.snapshot(progress);
 assert.equal(read().state,'desktop_required');
 invalidateTurn('a','e','desk');
 route.snapshot(progress);
 assert.equal(read().state,'unknown');
 route.snapshot({...progress,offset:94,updatedAt:++clock});
 assert.equal(read().state,'running');
 route.snapshot(null);
 assert.equal(read().state,'unknown');
 route.snapshot({state:'idle'});
 assert.equal(read().state,'idle');
 route.close();
});

test('desktop notification needs a matching local show event, including across polls',async t=>{
 const {desktopReveals}=await import('../../core/desktop-reveals.mjs');
 const home=mkdtempSync(join(tmpdir(),'wx-show-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const date=new Date(), now=date.getTime(), iso=date.toISOString();
 const dir=join(home,String(date.getFullYear()),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0'));
 mkdirSync(dir,{recursive:true});
 const file=join(dir,'codex-desktop-test.log'),poll=desktopReveals(home,now-1),events=[];
 const key='11111111-2222-3333-4444-555555555555';
 let lines='';
 function append(line){
  lines+=iso+' info '+line+'\n';
  writeFileSync(file,lines);
  poll((...args)=>events.push(args),now);
 }
 append('[electron-message-handler] [desktop-notifications] received approval conversationId='+key+' kind=commandExecution rendererWebContentsId=1 rendererWindowAppearance=primary rendererWindowFocused=true rendererWindowId=1 rendererWindowVisible=true requestId=275');
 append('[notifications-service] [desktop-notifications] forward show kind=permission notificationId=approval-local-275');
 const show='[desktop-notifications] show notification actionCount=3 kind=permission notificationId=approval-local-';
 append(show+'276');
 assert.equal(events.length,0);
 append(show+'275');
 append(show+'275');
 assert.deepEqual(events.map(e=>e.slice(0,3)),[[key,'commandExecution',now]]);
 const request=events[0][3];
 let clock=now;
 const route=observeRoute('a','e',key,()=>clock);
 const sample={active:true,turn:'native',offset:22};
 desktopPrompt('a','e',key,sample,now,request);
 const read=()=>taskStatus('a','e',key,null,clock).state;
 for(let i=0;i<12;i++){
  clock+=5000;
  route.snapshot({...sample,offset:23+i});
  assert.equal(read(),'desktop_required');
 }
 append('[host-app-server-manager] Sending server response id=276 method=item/commandExecution/requestApproval response={}');
 assert.equal(read(),'desktop_required');
 append('[host-app-server-manager] Sending server response id=275 method=item/commandExecution/requestApproval response={}');
 assert.equal(read(),'unknown');
 route.snapshot({...sample,updatedAt:clock});
 assert.equal(read(),'running');
 route.close();
});
test('Dot route tracks new work, isolates accounts and stops reporting idle after listener expiry',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE accounts(id,epoch,active); INSERT INTO accounts VALUES('a','e',1);
 CREATE TABLE personal_routes(account_id,route_key); INSERT INTO personal_routes VALUES('a','k');
 CREATE TABLE wake_routes(epoch,route_key); INSERT INTO wake_routes VALUES('e','k');
 CREATE TABLE retained_personal_routes(epoch,route_key); INSERT INTO retained_personal_routes VALUES('e','k');
 CREATE TABLE waiting_windows(host,epoch,route_key,expires_at); INSERT INTO waiting_windows VALUES('local','e','k',1100000);
 CREATE TABLE stopped_routes(route_key);
 CREATE TABLE route_subscriptions(host,epoch,route_key,ack); INSERT INTO route_subscriptions VALUES('local','e','k',0);
 CREATE TABLE events(id,epoch,seq); INSERT INTO events VALUES('m','e',1),('n','e',2);
 CREATE TABLE wake_outbox(event_id,epoch,route_key,created,state,attempts,due);
 INSERT INTO wake_outbox VALUES('m','e','k',1,'sent',1,1100000);`);
 const read=(id='a',now=1000000)=>{const chats=[{name:'k'}];addTaskStatus(db,id,'e',chats,null,now);return chats[0].taskStatus};
 assert.equal(read('b'),undefined);assert.equal(read().state,'idle');
 db.exec("UPDATE wake_outbox SET created=999000");
 assert.equal(read().state,'queued');assert.equal(read().wakePhase,'sent');
 db.exec("UPDATE wake_outbox SET state='claimed';INSERT INTO wake_outbox VALUES('n','e','k',999100,'pending',0,0)");
 assert.equal(read().state,'running');assert.equal(read().hasQueue,true);
 db.exec("UPDATE wake_outbox SET state='replying'");
 assert.equal(read().wakePhase,'replying');
 db.exec("UPDATE wake_outbox SET state='reply_failed'");
 assert.equal(read().state,'unknown');
 db.exec("UPDATE wake_outbox SET state='replied'");
 assert.equal(read().state,'idle');assert.equal(read('a',1100000).state,'unknown');
 db.exec("INSERT INTO stopped_routes VALUES('k')");assert.equal(read(),undefined);
});
test('ordinary hosts share window status without names, cross-account data or bridge commands',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE accounts(id,epoch,active);INSERT INTO accounts VALUES('a','e',1);
 CREATE TABLE personal_routes(account_id,route_key);INSERT INTO personal_routes VALUES('a','k');
 CREATE TABLE chat_routes(host,epoch,route_key,expires_at,last_seen_at);INSERT INTO chat_routes VALUES('local','e','k',5000,100);
 CREATE TABLE route_subscriptions(host,epoch,route_key,ack,issued);INSERT INTO route_subscriptions VALUES('local','e','k',0,0);
 CREATE TABLE waiting_windows(host,epoch,route_key,expires_at);INSERT INTO waiting_windows VALUES('local','e','k',4000);
 CREATE TABLE stopped_routes(route_key);CREATE TABLE deliveries(epoch,host,account_id,reply,state);
 CREATE TABLE events(epoch,id,seq INTEGER PRIMARY KEY,content);
 INSERT INTO events VALUES('e','x',1,'{"route_key":"k","bridge_command":"sessions"}'),('e','y',2,'{"route_key":"other"}'),('e','z',3,'{"route_key":"k","room_id":"g"}');`);
 const read=(account='a',now=1000,label='Cursor')=>{const chats=[{name:'k',label}];addTaskStatus(db,account,'e',chats,null,now);return chats[0].taskStatus};
 for(const label of ['Cursor','Antigravity','Other'])assert.equal(read('a',1000,label).state,'idle');
 assert.equal(read('b'),undefined);assert.equal(read('a',4001).state,'unknown');
 db.exec(`INSERT INTO events VALUES('e','m',4,'{"route_key":"k","time_ms":900}'),('e','n',5,'{"route_key":"k"}')`);
 assert.equal(read().state,'queued');
 db.exec("UPDATE route_subscriptions SET issued=4; DELETE FROM waiting_windows;INSERT INTO deliveries VALUES('e','other','a','m','accepted')");
 assert.equal(read().state,'running');assert.equal(read().startedAt,900);assert.equal(read().hasQueue,true);
 db.exec("UPDATE deliveries SET host='local',state='sending';UPDATE route_subscriptions SET ack=4");
 assert.equal(read().windowPhase,'replying');
 db.exec("UPDATE deliveries SET state='accepted'");assert.equal(read().state,'queued');
 db.exec("UPDATE route_subscriptions SET issued=5;INSERT INTO deliveries VALUES('e','local','a','n','failed')");
 assert.equal(read().windowPhase,'failed');
 db.exec("UPDATE deliveries SET state='accepted'");assert.equal(read().windowPhase,'confirming');
 db.exec("UPDATE route_subscriptions SET ack=5;INSERT INTO waiting_windows VALUES('local','e','k',4000)");
 assert.equal(read().state,'idle');
 db.exec("INSERT INTO stopped_routes VALUES('k')");assert.equal(read(),undefined);
});
