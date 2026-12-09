import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { defaultWorkspaceEnabled, runDefaultWorkspace } from './default-workspace.mjs';

test('首次微信来信自动开通工作台，后续口令复用同一发布服务', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-default-workspace-'));
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await rm(directory, { force: true, recursive: true });
  });
  const channelConfig = join(directory, 'channel.json');
  const grant = { id: 'local', accounts: ['weixin'], origins: [] };
  await writeFile(channelConfig, JSON.stringify({ autoWorkspace: true, hosts: [grant] }));
  assert.equal(defaultWorkspaceEnabled(channelConfig, {}), true);
  assert.equal(defaultWorkspaceEnabled(channelConfig, { WX_CONVERSATION_FORMS_ENV: 'manual.env' }), false);
  const queue = [];
  const notices = [];
  const channel = {
    account: () => ({ epoch: 'binding-a', conversation: 'chat-a' }),
    workspaceEvents: (_id, after = 0) => queue.filter(item => item.seq > after),
    invoke(host, name, args) { notices.push({ host, name, args }); }
  };
  const sent = [];
  const origin = 'https://wxbr-fixture.trycloudflare.com';
  let starts = 0, tunnelCloses = 0, publisherConfig;
  const service = runDefaultWorkspace({ channel, grant, directory, channelConfig, signal: stop.signal }, {
    async openTunnel(_directory, _port, signal) {
      assert.equal(notices.length, 1);
      starts++;
      return { origin, closed: once(signal, 'abort'), close() { tunnelCloses++; } };
    },
    async startPublisher(config, _secret, { signal, onReady }) {
      publisherConfig = config;
      onReady();
      await once(signal, 'abort');
    },
    async checkPublic(target) { assert.equal(target, origin); },
    async call(port, _secret, path, args) {
      assert.equal(port, publisherConfig.apiPort);
      sent.push({ path, args });
      return { data: { state: 'accepted' } };
    }
  });
  await delay(100);
  assert.equal(starts, 0);
  queue.push({ seq: 1, id: 'hello', text: '你好' }, { seq: 2, id: 'ordinary', text: '普通聊天' },
    { seq: 3, id: 'workspace', text: '我的工作台！', command: 'workbench' },
    { seq: 4, id: 'files', text: '我的文件', command: 'files' });
  for (let n = 0; n < 20 && sent.length < 3; n++) await delay(75);
  stop.abort();
  await service;
  assert.equal(starts, 1);
  assert.equal(notices.length, 1);
  const [notice] = notices;
  assert.equal(notice.host, grant);
  assert.equal(notice.name, 'weixin_send_message');
  assert.equal(notice.args.conversation_id, 'chat-a');
  assert.equal(notice.args.reply_to, 'hello');
  assert.match(notice.args.content.text, /免费的临时转发（模式 0）.*可能较慢.*自建转发（模式 1）/u);
  assert.equal(tunnelCloses, 1);
  assert.equal(publisherConfig.relayMode, 0);
  assert.deepEqual(grant.origins, [origin]);
  assert.deepEqual(sent, [
    ['hello', '/v1/workbench/open'], ['workspace', '/v1/workbench/open'], ['files', '/v1/files/open']
  ].map(([id, path]) => ({
    path, args: { account_id: 'weixin', event: createHash('sha256').update(id).digest('hex').slice(0, 12) }
  })));
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace-progress.json'), 'utf8')),
    { epoch: 'binding-a', cursor: 4, welcomed: true });
});

test('临时转发限流时保留可查询状态并停止立即重试', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-relay-rate-limit-'));
  const stop = new AbortController();
  const attempted = Promise.withResolvers();
  const channel = {
    account: () => ({ epoch: 'binding-a', conversation: 'chat-a' }),
    workspaceEvents: () => [{ seq: 1, id: 'hello', text: '你好' }],
    invoke() {}
  };
  const grant = { id: 'local', accounts: ['weixin'], origins: [] };
  let starts = 0;
  const service = runDefaultWorkspace({ channel, grant, directory, signal: stop.signal, report: attempted.resolve }, {
    async openTunnel() {
      starts++;
      throw new Error('relay_rate_limited');
    }
  });
  t.after(async () => {
    stop.abort();
    await service;
    await rm(directory, { force: true, recursive: true });
  });
  assert.equal(await attempted.promise, 'relay_rate_limited');
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace-runtime.json'), 'utf8')),
    { state: 'relay_rate_limited' });
  assert.equal(starts, 1);
});
