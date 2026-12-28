import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openChannel } from './channel.mjs';
import { newer, managed, pageCandidate } from './auto-update.mjs';
import { activate } from './update-worker.mjs';
import { idle } from './update-idle.mjs';
import info from '../package.json' with { type: 'json' };

function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'wxbr-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
test('only newer stable versions, never modify a source checkout', () => {
  assert.ok(newer('0.10.0', '0.9.10'));
  for (const v of ['0.2.15', '0.2.14', '0.3.0-rc', '../latest', '1.0.0;cmd', '01.0.0'])
    assert.ok(!newer(v, '0.2.15'));
  assert.ok(!managed());
});
test('every newer stable Instant Page release is eligible for validation', () => {
  for (const v of ['0.10.1','0.11.0','1.0.0','2.3.4'])
    assert.ok(pageCandidate(v,'0.10.0'));
  for (const v of ['0.10.0','0.9.9','0.11.0-rc','latest'])
    assert.ok(!pageCandidate(v,'0.10.0'));
});
for (const success of [true, false])
  test('health check ' + (success ? 'keeps new tree' : 'restores old tree'), async (t) => {
    const root = temp(t),
      stage = join(root, 'stage');
    mkdirSync(stage);
    for (const path of [root, stage]) {
      mkdirSync(join(path, 'node_modules'));
      for (const f of ['node_modules/version', 'package.json', 'package-lock.json'])
        writeFileSync(join(path, f), path);
    }
    const launches = [];
    const start = async () => {
      launches.push(readFileSync(join(root, 'node_modules/version'), 'utf8'));
    };
    assert.equal(await activate(root, stage, start, async () => success), success);
    assert.deepEqual(launches, success ? [stage] : [stage, root]);
    for (const f of ['package.json', 'package-lock.json'])
      assert.equal(readFileSync(join(root, f), 'utf8'), success ? stage : root);
  });
test('commands reply locally, manual check only on explicit request, defer while delivering', async (t) => {
  let channel;
  t.after(() => channel?.close());
  const root = temp(t),
    calls = [],
    sent = [];
  channel = openChannel(join(root, 'channel.sqlite'), {
    currentChat: true,
    updates: {
      status(update) {
        calls.push(update);
        return 'OK';
      },
    },
  });

  channel.bind('training', 'bot-a', 'person-a');
  assert.ok(idle(root));
  let cursor = '';
  for (const text of ['微信桥版本', '更新微信桥', '/bridge version', '/bridge update']) {
    channel.commitBatch('training', cursor, text, [
      { id: text, text, peer: 'person-a', token: 'token', time: Date.now() },
    ]);
    cursor = text;
    assert.ok(!idle(root));
    await channel.drain(
      'training',
      {
        send: async (i) => {
          sent.push(i.body);
          return 'accepted';
        },
      },
      new Map(),
    );
    assert.ok(sent.at(-1)?.includes('v' + info.version));
  }
  assert.deepEqual(calls, [false, true, false, true]);
  assert.ok(idle(root, Date.now() + 61000));
});
test('Windows locked working directory survives rollback', {skip:process.platform!=='win32'},async t=>{
  const root=temp(t),stage=join(root,'stage'),cwd=process.cwd();
  for(const folder of [root,stage]){
    mkdirSync(join(folder,'node_modules','bridge'),{recursive:true});
    for(const file of ['node_modules/bridge/version','package.json','package-lock.json'])writeFileSync(join(folder,file),folder);
  }
  try{
    process.chdir(join(root,'node_modules','bridge'));
    for(const ok of [false,true]){
      const started=[];
      assert.equal(await activate(root,stage,async()=>{started.push(readFileSync('version','utf8'));},async()=>ok),ok);
      assert.deepEqual(started,ok?[stage]:[stage,root]);
    }
  }finally{process.chdir(cwd);}
});
test('passive listeners and parked room replies allow updates, active deliveries block them', t => {
  let db, channel;
  t.after(() => { db?.close(); channel?.close(); });
  const root = temp(t);
  const path = join(root, 'channel.sqlite');
  channel = openChannel(path, { currentChat: true });
  channel.bind('training', 'bot-a', 'person-a');
  db = new DatabaseSync(path);
  db.exec(`
    INSERT INTO waiting_windows SELECT 'local',epoch,'win','test',9999999999999 FROM accounts;
    INSERT INTO rooms VALUES ('r','room:r','test','training','mention',1,1);
    INSERT INTO active_windows SELECT epoch,'room:r','test',1 FROM accounts;
    INSERT INTO room_reply_deliveries VALUES ('d','r',NULL);
    INSERT INTO deliveries SELECT 'd',id,conversation,epoch,'local','req','{}',NULL,'queued','room_rejected_-2' FROM accounts;
  `);
  assert.ok(idle(root));
  db.exec("UPDATE deliveries SET reconciliation=NULL");
  assert.ok(!idle(root));
  db.exec("UPDATE deliveries SET state='sending'");
  assert.ok(!idle(root));
});

test('retired queue history cannot block upgrades, registered tasks still block', t => {
  let queue,registry,channel;
  t.after(()=>{queue?.close();registry?.close();channel?.close();});
  const root = temp(t);
  channel = openChannel(join(root,'channel.sqlite'),{currentChat:true});
  registry = new DatabaseSync(join(root,'channel.sqlite'));
  const key = createHash('sha256').update(JSON.stringify(['epoch','route'])).digest('hex');
  queue = new DatabaseSync(join(root,'queue-'+key+'.sqlite'));
  queue.exec(`CREATE TABLE records(category,data); INSERT INTO records VALUES ('message','{"state":"running"}')`);
  registry.exec("CREATE TABLE IF NOT EXISTS codex_queue_routes(epoch,route_key); INSERT INTO codex_queue_routes(epoch,route_key) VALUES ('epoch','route')");
  assert.equal(idle(root),false);
  registry.exec('DELETE FROM codex_queue_routes');
  assert.equal(idle(root),true);
  assert.equal(queue.prepare('SELECT count(*) n FROM records').get().n,1);
});
