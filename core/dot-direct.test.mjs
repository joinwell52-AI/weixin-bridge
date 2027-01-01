import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { installWake,enableWake } from './dot-wake.mjs';
import { take,answer,receipt,renewDirect,directActive,drainDirect,startDirectListener } from './dot-slack.mjs';
import { waitDirect,nextDirect } from './dot-direct.mjs';

function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT,epoch TEXT,content TEXT);
    CREATE TABLE dot_reply_events(event_id PRIMARY KEY,epoch,nonce); CREATE TABLE accounts(id,epoch,active,conversation); CREATE TABLE deliveries(delivery_id,state,epoch,host,reply,request_id,account_id);
    CREATE TABLE retained_personal_routes(epoch,route_key);
    CREATE TABLE personal_routes(account_id,route_key);
    CREATE TABLE route_subscriptions(host,epoch,route_key,ack);
    CREATE TABLE stopped_routes(route_key);
    INSERT INTO accounts VALUES('a','e',1,'peer');
    INSERT INTO personal_routes VALUES('a','k');
    INSERT INTO route_subscriptions VALUES('local','e','k',0);
    INSERT INTO retained_personal_routes VALUES('e','k');`);
  const add=(id,extra={},epoch='e')=>db.prepare('INSERT INTO events(id,epoch,content) VALUES(?,?,?)')
    .run(id,epoch,JSON.stringify({route_key:'k',text:'private',...extra}));
  installWake(db);add('old');
  assert.equal(enableWake(db,'other','k'),0);
  assert.equal(enableWake(db,'a','k'),1);
  add('foreign',{},'f');add('command',{bridge_command:'list'});add('room',{room_id:'r'});
  add('other',{route_key:'b'});add('new');
  const cfg={account:'a',key:'k',directEpoch:'e',direct:true,afterSeq:db.prepare('SELECT max(seq) n FROM events').get().n};
  db.prepare("UPDATE wake_outbox SET state='failed' WHERE event_id='new'").run();
  assert.equal(nextDirect(db,cfg),undefined);
  return {db,add,cfg};
}

test('Dot direct wait skips backlog and replies once with no Slack dispatch',async t=>{
  const {db,add,cfg}=fixture(t);
  const ms=process.env.WXBR_LONG_WAIT_TEST==='1'?95000:10;
  const timer=setTimeout(()=>add('direct'),ms);
  t.after(()=>clearTimeout(timer));
  const start=performance.now();
  const {nonce}=await waitDirect(db,()=>cfg,ms+4000);
  console.log('wait ms',Math.round(performance.now()-start));
  assert.equal(nextDirect(db,{...cfg,channelEnabled:true}),undefined);
  assert.equal(nextDirect(db,{...cfg,account:'other'}),undefined);
  assert.equal(nextDirect(db,{...cfg,directEpoch:'old'}),undefined);
  assert.equal(take(db,cfg,nonce).text,'private');
  assert.equal(take(db,cfg,nonce),null);
  let calls=0;
  const send=async(name,args)=>{
    calls++;
    assert.equal(name,'weixin_send_message');assert.equal(args.reply_to,'direct');
    assert.equal(args.conversation_id,'peer');
    db.prepare("INSERT INTO deliveries VALUES('d','accepted','e','local','direct',?,'a')").run(args.request_id);
    return {delivery_id:'d',state:'queued'};
  };
  assert.equal((await answer(db,cfg,nonce,'ok',send)).state,'queued');
  assert.equal(await answer(db,cfg,nonce,'ok',send),null);
  assert.equal(calls,1);
  assert.equal(receipt(db,cfg,nonce).state,'accepted');
  assert.equal(nextDirect(db,cfg),undefined);
  assert.equal(db.prepare("SELECT attempts FROM wake_outbox WHERE nonce=?").get(nonce).attempts,0);
  assert.equal(db.prepare("SELECT slack_ack FROM wake_timing WHERE nonce=?").get(nonce).slack_ack,null);
});

test('local listener queues during generation, reconnects and releases replies in order without another wait',async t=>{
  const {db,add,cfg}=fixture(t);
  assert.equal(renewDirect(db,{...cfg,enabled:true}),false);
  assert.equal(renewDirect(db,{...cfg,directEpoch:'old'}),false);
  assert.equal(renewDirect(db,cfg),true);
  assert.equal(directActive(db,cfg,Date.now()+13000),false);
  add('first');
  const a=nextDirect(db,cfg).nonce;
  assert.ok(take(db,cfg,a));
  add('second');
  const b=nextDirect(db,cfg).nonce;
  assert.ok(take(db,cfg,b));
  const queue=(n,text)=>answer(db,{...cfg,deferReply:true},n,text,null);
  await queue(b,'two');
  await drainDirect(db,cfg,()=>assert.fail('must wait for first'));
  await queue(a,'one');
  await queue(a,'duplicate');
  const calls=[];
  const send=async(_,args)=>{
    calls.push([args.reply_to,args.content.text,args.request_id]);
    if(calls.length===1)throw Error('channel_unavailable');
    db.prepare("INSERT INTO deliveries VALUES(?,'accepted','e','local',?,?,'a')").run(args.reply_to,args.reply_to,args.request_id);
    if(calls.length===3)throw Error('channel_unavailable');
    return {delivery_id:args.reply_to,state:'accepted'};
  };
  await assert.rejects(drainDirect(db,cfg,()=>send),/channel_unavailable/);
  assert.equal(receipt(db,cfg,a).state,'queued');
  assert.equal(take(db,cfg,a),null);
  await drainDirect(db,cfg,()=>send,Date.now()+3000);
  await drainDirect(db,cfg,()=>send);
  assert.deepEqual(calls,[['first','one','dot-'+a],['first','one','dot-'+a],['second','two','dot-'+b]]);
  assert.equal(receipt(db,cfg,b).state,'accepted');
  db.exec("INSERT INTO stopped_routes VALUES('k')");
  assert.equal(renewDirect(db,cfg),false);
});
test('transient contention reconnects, inactive route does not retry',async t=>{
  const {db,add,cfg}=fixture(t);
  add('during-disconnect');
  let calls=0;
  const result=await waitDirect(db,()=>{
    if(!calls++)throw Object.assign(Error('busy'),{errcode:5});
    return cfg;
  },2000);
  assert.equal(result.nonce,nextDirect(db,cfg).nonce);
  await assert.rejects(waitDirect(db,()=>{throw Error('inactive_route')},2000),/inactive_route/);
});

test('local worker restarts without Slack, recovers pending work and never fakes a remote heartbeat',async t=>{
  const {db,add,cfg}=fixture(t);
  const dir=mkdtempSync(join(tmpdir(),'wxbr-direct-'));
  const file=join(dir,'dot-slack.json');
  writeFileSync(file,JSON.stringify(cfg));
  let stop=startDirectListener(db,dir);
  try{
    assert.equal(directActive(db,cfg),true);
    stop();
    add('offline');
    const n=nextDirect(db,cfg).nonce;
    db.exec('DELETE FROM dot_local_listener');
    writeFileSync(file,JSON.stringify({...cfg,direct:false}));
    stop=startDirectListener(db,dir);
    assert.equal(directActive(db,cfg),false);
    writeFileSync(file,JSON.stringify(cfg));
    for(let i=0;i<30&&!directActive(db,cfg);i++)await sleep(100);
    assert.equal(directActive(db,cfg),true);
    assert.equal(nextDirect(db,cfg).nonce,n);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='waiting_windows'").get(),undefined);
    assert.equal(db.prepare("SELECT count(*) n FROM wake_outbox WHERE attempts>0").get().n,0);
  }finally{
    stop();
    rmSync(dir,{recursive:true,force:true});
  }
});
