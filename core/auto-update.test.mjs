import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openChannel } from './channel.mjs';
import { newer, managed } from './auto-update.mjs';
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
