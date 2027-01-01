import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {installWake,enableWake,dispatch,claim,gmailSender} from './dot-wake.mjs';

test('personal wake: no replay, no command/room/foreign leakage, lease, retry and one claim',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT,epoch TEXT,content TEXT);
    CREATE TABLE accounts(id,epoch,active);
    CREATE TABLE retained_personal_routes(epoch,route_key);
    CREATE TABLE personal_routes(account_id,route_key);
    CREATE TABLE route_subscriptions(host,epoch,route_key,ack);
    CREATE TABLE stopped_routes(route_key);
    INSERT INTO accounts VALUES('a','e',1);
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
  const now=Date.now(),subjects=[];
  assert.equal(db.prepare('SELECT COUNT(*) n FROM wake_outbox').get().n,1);
  await dispatch(db,async s=>{subjects.push(s);throw Error('offline')},now);
  assert.equal(await dispatch(db,async()=>{},now),false);
  await Promise.all([1,2].map(()=>dispatch(db,async s=>subjects.push(s),now+12000)));
  assert.equal(subjects.length,2);assert.equal(subjects[0],subjects[1]);
  assert.match(subjects[0],/^WXBR-DOT-WAKE [a-f0-9]{32}$/);
  const nonce=subjects[0].split(' ')[1];
  assert.equal(claim(db,nonce,'other','k'),undefined);
  assert.equal(claim(db,nonce,'a','k',now+910000),undefined);
  assert.equal(claim(db,nonce,'a','k').event_id,'new');
  assert.equal(claim(db,nonce,'a','k'),undefined);
  add('read');db.exec('UPDATE route_subscriptions SET ack=999');
  assert.equal(await dispatch(db,async()=>{}),false);
  db.exec('DELETE FROM retained_personal_routes');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM wake_outbox').get().n,0);
});
test('Gmail self-send only contains a nonce and has no body',async()=>{
  let raw;
  const sender=gmailSender('example@gmail.com',{},async(url,options)=>{
    assert.equal(options.redirect,'error');
    if(url.endsWith('/send'))raw=Buffer.from(JSON.parse(options.body).raw,'base64url').toString();
    return Response.json({access_token:'example',id:'m'});
  });
  await assert.rejects(sender('bad subject'));
  const subject='WXBR-DOT-WAKE '+'a'.repeat(32);
  await sender(subject);
  assert.equal(raw,'From: example@gmail.com\r\nTo: example@gmail.com\r\nSubject: '+subject+'\r\n\r\n');
});
