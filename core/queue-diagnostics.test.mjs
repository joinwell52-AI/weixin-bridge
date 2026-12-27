import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {queueDiagnostics} from './queue-diagnostics.mjs';

test('续聊诊断按有效线路和时间筛选，只返回脱敏元数据和归属匹配的投递',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wxbr-diagnostics-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db=new DatabaseSync(join(dir,'channel.sqlite'));
  db.exec(`CREATE TABLE codex_queue_routes(epoch,route_key,account_id);
    CREATE TABLE accounts(id,epoch,active);
    CREATE TABLE personal_routes(route_key,account_id);
    CREATE TABLE deliveries(delivery_id,epoch,reply,state);
    INSERT INTO accounts VALUES('private','epoch',1);
    INSERT INTO personal_routes VALUES('thread','private');
    INSERT INTO codex_queue_routes VALUES('epoch','thread','private');
    INSERT INTO deliveries VALUES('12345678-abc','epoch','event-id','accepted');`);
  db.close();
  const key=createHash('sha256').update(JSON.stringify(['epoch','thread'])).digest('hex');
  const q=new DatabaseSync(join(dir,'queue-'+key+'.sqlite'));
  q.exec('CREATE TABLE records(id,category,data)');
  q.prepare("INSERT INTO records VALUES('event-id','message',?)").run(JSON.stringify({
    text:'secret',trace:{at:120,phase:'not_submitted',submitted:'no',error:'host_approval_writer_busy'},
    deliveries:[{id:'12345678-abc',state:'sending'}]}));
  q.close();
  const {rows}=queueDiagnostics(dir,{route:key.slice(0,12),since:120,until:120});
  assert.equal(rows.length,1);
  assert.equal(rows[0].completed,false);
  assert.equal(rows[0].submitted,'否');
  assert.deepEqual(rows[0].deliveries,['12345678 平台已受理']);
  assert.doesNotMatch(JSON.stringify(rows),/private|secret|event-id|thread|12345678-abc/);
  assert.equal(queueDiagnostics(dir,{since:121}).rows.length,0);
  assert.equal(queueDiagnostics(dir,{route:'aaaaaaaaaaaa'}).rows.length,0);
  assert.throws(()=>queueDiagnostics(dir,{route:'../'}),/invalid_filter/);
});
