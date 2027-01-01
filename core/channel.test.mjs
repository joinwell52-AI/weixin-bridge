import {linkSettings} from './links.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

const root = process.env.WX_TEST_PACKAGE_ROOT ? resolve(process.env.WX_TEST_PACKAGE_ROOT) :
  fileURLToPath(new URL('../', import.meta.url));
const load = path => import(pathToFileURL(join(root, path)));
const { openChannel } = await load('core/channel.mjs');
const { createChannelServer, createChannelClient } = await load('core/http.mjs');
const { createILinkTransport } = await load('core/ilink.mjs');
const { createHostGroup } = await load('adapters/conversation/workbench-rooms.mjs');
const { answerRoomTurn } = await load('adapters/conversation/room-service.mjs');
const { openStore } = await load('adapters/store.mjs');
const { managePersonalAssistant } = await load('core/room-state.mjs');
const { configureDefaultProfile } = await load('core/setup.mjs');
const secrets = Array.from({ length: 2 }, () => randomBytes(32).toString('base64url'));
const origin = 'https://example.org';
const training = { id: 'training-app', secret: secrets[0], accounts: ['training'], origins: [origin], allowProactive: true };
const second = { id: 'other-app', secret: secrets[1], accounts: ['other'], origins: [], allowProactive: false };
const grants = new Map([[training.id, training], [second.id, second]]);
const message = (id, peer = 'person-a') => ({ id, peer, text: '我周几上课？', token: 'opaque-' + id, time: 1 });
function newGroupFromHost(file, account, name) {
  const writer = new DatabaseSync(file);
  try {
    assert.equal(createHostGroup(writer, account, { name }, 'zh-CN').code, 'host_chat_required');
    return createHostGroup(writer, account, { name, windowId: 'dedicated-group-chat' }, 'zh-CN');
  }
  finally { writer.close(); }
}

test('选和停掉按已受理的线路列表绑定 ID，换序、重启和失效不误选群聊', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-choice-'));
  const file = join(directory, 'channel.sqlite');
  let channel = openChannel(file, { currentChat: true });
  const db = new DatabaseSync(file);
  t.after(async () => { db.close(); channel.close(); await rm(directory, { recursive: true, force: true }); });
  channel.bind('training', 'bot-a', 'person-a');
  const account = channel.account('training');
  const room = newGroupFromHost(file, account, 'Bravo');
  const active = () => db.prepare('SELECT route_key FROM active_windows WHERE epoch=?').get(account.epoch)?.route_key;
  const add = (key, label) => {
    db.prepare('INSERT INTO personal_routes VALUES (?,?)').run(key, 'training');
    db.prepare('INSERT INTO chat_routes VALUES (?,?,?,?,?,?)').run(training.id, account.epoch, key, label, Date.now(), Date.now()+60000);
  };
  add('personal-a', 'Alpha');
  let i = 0;
  const send = async (...texts) => {
    const batch = texts.map(text => ({ ...message(String(++i)), text }));
    channel.commitBatch('training', channel.account('training').cursor, String(i), batch);
    let answer;
    await channel.drain('training', { send: async item => { answer = item.body; return 'accepted'; } }, grants);
    return answer;
  };
  assert.match(await send('停掉 1'), /未执行操作/u);
  assert.match(await send('线路', '选 1'), /未执行操作/u);
  assert.match(await send('线路'), /1[.] Alpha.*\n2[.] .*Bravo/u);
  channel.close();
  channel = openChannel(file, { currentChat: true });
  db.prepare("UPDATE chat_routes SET label='Zulu' WHERE route_key='personal-a'").run();
  assert.match(await send('选 1'), /已切换到「Zulu」/u);
  assert.equal(active(), 'personal-a');
  assert.match(await send('stop 0'), /未执行操作/u);
  assert.match(await send('切换 101'), /未执行操作/u);
  assert.match(await send('select 2'), /Bravo/u);
  assert.equal(active(), room.route_key);
  add('replacement', 'Alpha');
  db.prepare("UPDATE chat_routes SET expires_at=0 WHERE route_key='personal-a'").run();
  assert.match(await send('选 1'), /未执行操作/u);
  assert.match(await send('停掉 1'), /未执行操作/u);
  assert.equal(active(), room.route_key);
  assert.match(await send('线路'), /1[.] Alpha/u);
  add('first', 'AAAA');
  assert.match(await send('stop 1'), /已停掉线路「Alpha」/u);
  assert.match(await send('选 1'), /已切换到「AAAA」/u);
});

test('主管理端初始化需本机二次确认，重新加载共享空白配置并保留旧数据', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-initialize-'));
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await rm(directory, { recursive: true, force: true });
  });
  const oldProfile = join(directory, 'old');
  const { settings } = await configureDefaultProfile({ WX_MCP_DATA_DIR: oldProfile });
  const relayFile = join(oldProfile, 'workspace-relay-config.json');
  const conversationFile = join(oldProfile, 'conversation.json');
  await writeFile(relayFile, '{"relayMode":1}');
  await writeFile(conversationFile, '{"targets":[]}');
  const requireFromPackage = createRequire(join(root, 'package.json'));
  const { Client } = requireFromPackage('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = requireFromPackage('@modelcontextprotocol/sdk/client/stdio.js');
  async function connect(options) {
    const client = new Client({ name: 'initialize-profile-test', version: '1.0.0' });
    await client.connect(new StdioClientTransport(options));
    clients.push(client);
    return client;
  }
  const client = await connect({ command: process.execPath, args: [join(root, 'core/server.mjs')],
    env: { WX_BRIDGE_NO_BROWSER:'1', WX_MCP_DATA_DIR: oldProfile, WX_CONVERSATION_CONFIG: conversationFile } });
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'weixin_initialize'));
  const invalid = await client.callTool({ name: 'weixin_initialize', arguments: { path: oldProfile } });
  assert.equal(invalid.isError, true);
  const { structuredContent: initialized } = await client.callTool({ name: 'weixin_initialize', arguments: {} });
  assert.equal(initialized.state, 'confirmation_required');
  assert.deepEqual(initialized.scopes,['chat','host','global']);
  const page=await fetch(initialized.local_url);
  const nonce=(await page.text()).match(/script nonce="([a-f0-9]+)"/u)[1];
  const confirm=await fetch(initialized.local_url,{method:'POST',headers:{origin:new URL(initialized.local_url).origin,'content-type':'application/json','x-wxbr':nonce},
    body:JSON.stringify({action:'host-global',config:{revision:1,confirm:'初始化整个微信桥'}})});
  assert.equal(confirm.status,200);
  const {directory:freshDirectory}=await confirm.json();
  assert.notEqual(freshDirectory, oldProfile);
  assert.equal(await readFile(relayFile, 'utf8'), '{"relayMode":1}');
  assert.equal(await readFile(conversationFile, 'utf8'), '{"targets":[]}');
  const freshSettings = parseEnv(await readFile(join(freshDirectory, 'channel.env'), 'utf8'));
  assert.notEqual(freshSettings.WX_MCP_TOKEN, settings.WX_MCP_TOKEN);
  assert.equal(JSON.stringify(initialized).includes(freshSettings.WX_MCP_TOKEN), false);
  const fresh = await connect({command:process.execPath,args:[join(root,'core/server.mjs')],env:{WX_MCP_DATA_DIR:oldProfile}});
  const status = await fresh.callTool({ name: 'weixin_channel_status', arguments: {} });
  assert.deepEqual(status.structuredContent.accounts, [{ account_id: 'weixin', state: 'unbound' }]);
});

test('通用消息等待在原游标上及时返回新消息，守住账号授权且不自动确认', { timeout: 6000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-window-wait-'));
  const dbPath = join(directory, 'channel.sqlite');
  const channel = openChannel(dbPath);
  const reader = new DatabaseSync(dbPath, { readOnly: true });
  channel.bind('training', 'bot-a', 'person-a');
  const shutdown = new AbortController();
  let waitStarted = Promise.withResolvers();
  let waitFinished = Promise.withResolvers();
  const server = createChannelServer({
    ...channel,
    waitForEvents(host, args, signal) {
      const pending = channel.waitForEvents(host, args, signal);
      const finished = waitFinished;
      waitStarted.resolve();
      return pending.finally(finished.resolve);
    }
  }, grants, shutdown.signal);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    shutdown.abort();
    await new Promise(done => server.close(done));
    reader.close();
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const read = createChannelClient({ port: server.address().port, secret: training.secret });
  const wrongAccount = createChannelClient({ port: server.address().port, secret: second.secret });
  const options = { account_id: 'training', wait_ms: 3000, window_title: 'Antigravity IDE · 即页项目' };
  const windows = reader.prepare('SELECT label FROM waiting_windows WHERE epoch=? AND expires_at>?');
  const visible = () => windows.all(channel.account('training').epoch, Date.now()).map(row => row.label);
  const pending = read('weixin_read_events', options);
  await waitStarted.promise;
  assert.deepEqual(visible(), ['Antigravity IDE · 即页项目']);
  await assert.rejects(wrongAccount('weixin_read_events', options), /not_found/u);
  await assert.rejects(read('weixin_read_events', options), /event_wait_in_progress/u);
  channel.commitBatch('training', '', 'cursor-1', [message('1')]);
  const delivered = await pending;
  assert.deepEqual(visible(), []);
  assert.equal(delivered.events[0].message_id, '1');
  assert.deepEqual(await read('weixin_read_events', { account_id: 'training' }), delivered);
  await read('weixin_ack_events', { account_id: 'training', cursor: delivered.next_cursor });
  assert.deepEqual(await read('weixin_read_events', { ...options, wait_ms: 30 }), {
    events: [], next_cursor: delivered.next_cursor
  });
  waitStarted = Promise.withResolvers();
  waitFinished = Promise.withResolvers();
  const abort = new AbortController();
  const cancelled = read('weixin_read_events', options, abort.signal);
  await waitStarted.promise;
  assert.deepEqual(visible(), ['Antigravity IDE · 即页项目']);
  abort.abort();
  await assert.rejects(cancelled, /event_wait_cancelled/u);
  await waitFinished.promise;
  assert.deepEqual(visible(), []);
  const openAgain = read('weixin_read_events', { ...options, wait_ms: 30 });
  assert.equal((await openAgain).events.length, 0);
});

test('A1 独立培训应用进程通过标准 MCP 收信、回复、发送自备链接并查询两份回执', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-training-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const channel = openChannel(':memory:');
  channel.bind('training', 'bot-a', 'person-a');
  channel.commitBatch('training', '', 'wx-cursor-1', [message('1')]);
  const server = createChannelServer(channel, grants);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sent = [];
  let draining = false;
  const timer = setInterval(async () => {
    if (draining) return;
    draining = true;
    try {
      await channel.drain('training', { send: async item => { sent.push(item); return 'accepted'; } }, grants);
    } finally { draining = false; }
  }, 30);
  t.after(async () => {
    clearInterval(timer);
    await new Promise(done => server.close(done));
    channel.close();
  });
  const port = server.address().port;
  const child = spawn(process.execPath, [join(root, 'examples/training-app.mjs')], {
    windowsHide: true, env: { ...process.env, WX_MCP_PORT: String(port), WX_MCP_TOKEN: training.secret,
      WX_BRIDGE_LANGUAGE_FILE: join(directory, 'language.json') }
  });
  t.after(() => child.kill());
  let output = '', errors = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  child.stderr.setEncoding('utf8').on('data', data => { errors += data; });
  assert.equal((await once(child, 'close'))[0], 0, errors);
  const receipts = output.split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(receipts.map(({ type, state }) => ({ type, state })), [
    { type: 'text', state: 'accepted' }, { type: 'link', state: 'accepted' }
  ]);
  assert.equal(new Set(receipts.map(receipt => receipt.delivery_id)).size, 2);
  assert.deepEqual(sent.map(({ peer, token, body }) => [peer, token, body]), [
    ['person-a', 'opaque-1', '【training-schedule-app·小桥】\n你的培训安排在周二上午。'],
    ['person-a', 'opaque-1', '查看培训示例页\nhttps://example.org/']
  ]);
  const call = createChannelClient({ port, secret: training.secret });
  assert.deepEqual((await call('weixin_read_events', { account_id: 'training' })).events, []);
  const inline = await call('weixin_send_message', {
    account_id:'training', conversation_id:channel.account('training').conversation, request_id:'inline-test',
    content:{type:'text',text:'简报\nhttps://example.org/one\nhttps://other.invalid/\nhttps://example.org/two'}
  });
  assert.deepEqual(inline.links,{allowed:3,filtered:0,reasons:{}});
  const checked = await call('weixin_delivery_status',{account_id:'training',delivery_id:inline.delivery_id});
  assert.deepEqual(checked.links,inline.links);
  await assert.rejects(createChannelClient({ port, secret: second.secret })('weixin_read_events', { account_id: 'training' }), /not_found/);
  const requireFromPackage = createRequire(join(root, 'package.json'));
  const { Client } = requireFromPackage('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = requireFromPackage('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'contract-check', version: '0.1.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'core/server.mjs')],
    env: { WX_MCP_PORT: String(port), WX_MCP_TOKEN: second.secret }
  }));
  try {
    assert.ok((await client.listTools()).tools.every(tool => tool.outputSchema?.type === 'object'));
    const denied = await client.callTool({ name: 'weixin_read_events', arguments: { account_id: 'training' } });
    assert.equal(denied.isError, true);
    assert.deepEqual(denied.structuredContent, { code: 'not_found' });
  } finally { await client.close(); }
});

test('A2 游标事务、两个独立账号和订阅、重启续读、撤销和重绑定', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wx-core-'));
  const file = join(directory, 'store.sqlite');
  let channel = openChannel(file);
  t.after(async () => { channel.close(); await rm(directory, { recursive: true, force: true }); });
  const read = (host, account_id, options) => channel.invoke(host, 'weixin_read_events', { account_id, ...options });
  channel.bind('training', 'bot-a', 'person-a');
  channel.bind('other', 'bot-b', 'person-b');
  assert.throws(() => channel.commitBatch('training', '', 'c1', [message('1'), message(undefined)]), /invalid_upstream_message/);
  assert.equal(channel.account('training').cursor, '');
  assert.equal(read(training, 'training').events.length, 0);
  channel.commitBatch('training', '', 'c1', [message('1'), message('1'), message('2'), message('3', 'person-b')]);
  channel.commitBatch('other', '', 'c2', [message('3', 'person-b')]);
  assert.equal(read(second, 'other').events.length, 1);
  assert.throws(() => read(second, 'training'), /not_found/);
  const extra = { ...second, accounts: ['training'] };
  const previous = read(training, 'training', { limit: 1 });
  assert.throws(() => channel.invoke(training, 'weixin_ack_events', { account_id: 'training', cursor: previous.next_cursor + 1 }), /invalid_cursor/);
  channel.invoke(training, 'weixin_ack_events', { account_id: 'training', cursor: previous.next_cursor });
  channel.invoke(training, 'weixin_ack_events', { account_id: 'training', cursor: previous.next_cursor });
  channel.close();
  channel = openChannel(file);
  assert.equal(channel.account('training').cursor, 'c1');
  const next = read(training, 'training');
  assert.equal(next.events.length, 1);
  assert.notEqual(next.events[0].event_id, previous.events[0].event_id);
  assert.equal(next.events[0].content.text, previous.events[0].content.text);
  assert.equal(JSON.stringify(next).includes('opaque-'), false);
  assert.equal(read(extra, 'training').events.length, 2);
  channel.revoke('training');
  assert.throws(() => read(training, 'training'), /not_bound/);
  channel.bind('training', 'bot-a', 'person-a');
  const old = previous.events[0];
  assert.throws(() => channel.invoke(training, 'weixin_send_message', {
    account_id: 'training', conversation_id: old.conversation_id, request_id: 'old', reply_to: old.event_id,
    content: { type: 'text', text: 'hello' }
  }), /not_found/);
  assert.equal(read(training, 'training').events.length, 0);
});

test('A3 幂等投递、链接域检查、未知状态对账和会话主动发送条件', async t => {
  const channel = openChannel(':memory:');
  t.after(() => channel.close());
  channel.bind('training', 'bot-a', 'person-a');
  channel.commitBatch('training', '', 'c1', [message('1'), message('2')]);
  const { events: [first] } = channel.invoke(training, 'weixin_read_events', { account_id: 'training' });
  const send = (options = {}) => channel.invoke(training, 'weixin_send_message', {
    account_id: 'training', conversation_id: first.conversation_id, request_id: 'stable',
    reply_to: first.event_id, content: { type: 'text', text: 'hello' }, ...options
  });
  const status = id => channel.invoke(training, 'weixin_delivery_status', { account_id: 'training', delivery_id: id });
  const prior = send();
  assert.deepEqual(send(), prior);
  assert.throws(() => send({ content: { type: 'text', text: 'changed' } }), /conflict/);
  assert.throws(() => send({ request_id: 'link', content: { type: 'link', url: 'http://other.invalid/' } }), /origin_denied/);
  const proactive = send({ request_id: 'auto', reply_to: undefined });
  const writes = [];
  await channel.drain('training', { send: async item => { writes.push(item); throw new Error('response_lost'); } }, grants);
  assert.deepEqual(writes.map(item => item.token), ['opaque-1', 'opaque-2']);
  assert.equal(status(prior.delivery_id).state, 'unknown');
  await channel.drain('training', {
    send: async () => assert.fail('Do not resend an unverified delivery'),
    lookup: async id => id === prior.delivery_id ? 'accepted' : undefined
  }, grants);
  assert.equal(status(prior.delivery_id).state, 'accepted');
  assert.equal(status(proactive.delivery_id).state, 'unknown');
  assert.equal(status(proactive.delivery_id).reconciliation, 'unverified');
  assert.equal(send().delivery_id, prior.delivery_id);
});

test('iLink 回执按平台返回值分类并在请求中保留会话上下文和稳定 client_id', async () => {
  const payloads = [];
  const transport = createILinkTransport({ baseUrl: 'https://ilinkai.weixin.qq.com', userId: 'me', token: 'local' },
    async (url, request) => {
      const body = JSON.parse(request.body);
      payloads.push(body);
      if (url.pathname.endsWith('/getupdates')) return Response.json({
        ret: 0, get_updates_buf: 'next', msgs: [{ message_type: 1, from_user_id: 'me',
          message_id: 2, context_token: 'token', item_list: [{ type: 1, text_item: { text: '你好' } }] }]
      });
      if (payloads.length === 2) return Response.json({ ret: 0 });
      if (payloads.length === 3) return new Response('{"message_id":1234567890123456789}');
      if (payloads.length === 4) return Response.json({});
      return Response.json({ errcode: -14 });
    });
  const batch = await transport.read('original', new AbortController().signal);
  assert.equal(batch.cursor, 'next');
  assert.equal(batch.messages[0].id, '2');
  assert.equal(payloads[0].get_updates_buf, 'original');
  const message = { id: 'stable', peer: 'me', token: 'token', body: '你好' };
  assert.equal(await transport.send(message), 'accepted');
  assert.equal(await transport.send(message), 'accepted');
  assert.equal(await transport.send(message), 'unknown');
  assert.equal(await transport.send(message), 'expired');
  assert.equal(payloads[1].msg.client_id, 'stable');
  assert.equal(payloads[1].msg.context_token, 'token');
});

test('新绑定立即主动发欢迎语，空回执保留未知，重启不重发', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-welcome-'));
  const file = join(directory, 'channel.sqlite');
  let channel = openChannel(file);
  const server = createChannelServer(channel, grants);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(done => server.close(done));
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const call = createChannelClient({ port: String(server.address().port), secret: training.secret });
  const welcome = '欢迎使用微信桥。怎么称呼你？';
  channel.bind('training', 'bot-a', 'person-a', welcome);
  const { accounts: [row] } = await call('weixin_channel_status', {});
  assert.equal(row.welcome_state, 'queued');
  await assert.rejects(call('weixin_send_message', { account_id: 'training', conversation_id: row.conversation_id,
    request_id: 'welcome', content: { type: 'text', text: welcome } }), /no_reply_context/);
  assert.equal((await call('weixin_read_events', { account_id: 'training' })).events.length, 0);

  const outgoing = [];
  const makeWire = response => createILinkTransport({ baseUrl: 'https://ilinkai.weixin.qq.com', token: 'test' },
    async (url, request) => {
      assert.match(url.pathname, /sendmessage$/u);
      const { msg } = JSON.parse(request.body);
      assert.equal(Object.hasOwn(msg, 'context_token'), false);
      assert.equal(msg.item_list[0].text_item.text, welcome);
      outgoing.push(msg);
      return Response.json(response);
    });
  await channel.drain('training', makeWire({ ret: 0 }), new Map());
  assert.equal(channel.bindingWelcomeState('training'), 'unknown');
  assert.equal((await call('weixin_channel_status', {})).accounts[0].welcome_state, 'unknown');
  channel.close();
  channel = openChannel(file);
  await channel.drain('training', makeWire({ ret: 0 }), new Map());
  assert.equal(outgoing.length, 1);
  assert.equal(outgoing[0].to_user_id, 'person-a');
  channel.bind('other', 'bot-b', 'person-b', welcome);
  await channel.drain('other', makeWire({ ret: 0, message_id: '123456789' }), new Map());
  assert.equal(channel.bindingWelcomeState('other'), 'accepted');
  assert.equal(outgoing[1].to_user_id, 'person-b');
  assert.notEqual(outgoing[1].client_id, outgoing[0].client_id);
});

test('Windows 安装入口在扫码确认后主动下发欢迎语', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-bind-command-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = join(directory, 'mock-ilink.mjs');
  const trace = join(directory, 'trace.jsonl');
  await writeFile(fixture, `
    import { appendFileSync } from 'node:fs';
    for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { value: true });
    globalThis.fetch = async (url, options) => {
      const path = new URL(url).pathname;
      const msg = options.body ? JSON.parse(options.body).msg : undefined;
      appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ path, msg }) + '\\n');
      if (path.endsWith('/get_bot_qrcode')) return Response.json({ qrcode: 'ticket', qrcode_img_content: 'test-qr' });
      if (path.endsWith('/get_qrcode_status')) return Response.json({ status: 'confirmed', bot_token: 'test',
        ilink_bot_id: 'bot', ilink_user_id: 'person', baseurl: 'https://ilinkai.weixin.qq.com' });
      if (path.endsWith('/sendmessage')) return Response.json({ ret: 0, message_id: '1234' });
      throw Error('unexpected_request');
    };
  `);
  const languageFile = join(directory, 'language.json');
  for (const [language, accepted, welcome] of [
    ['zh-CN', /微信平台已受理欢迎语/u, /我该怎么称呼你.*\n.*备注名/u],
    ['en', /WeChat accepted the welcome message/u, /What should I call you\?.*\n.*remark name/u]
  ]) {
    await writeFile(languageFile, JSON.stringify({ language }));
    await writeFile(trace, '');
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(fixture).href,
      join(root, 'core/service.mjs'), 'bind', 'training', '--qr-page'], {
      env: { ...process.env, WX_MCP_DATA_DIR: join(directory, language), WX_BRIDGE_LANGUAGE_FILE: languageFile },
      // Includes cold Node startup, local QR server and the welcome screen display delay.
      encoding: 'utf8', timeout: 25000
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, accepted);
    const requests = (await readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(requests.map(value => value.path), ['/ilink/bot/get_bot_qrcode', '/ilink/bot/get_qrcode_status', '/ilink/bot/sendmessage']);
    const sent = requests.at(-1).msg;
    assert.equal(sent.to_user_id, 'person');
    assert.equal(Object.hasOwn(sent, 'context_token'), false);
    assert.match(sent.item_list[0].text_item.text, welcome);
  }
});

test('扫码页只在绑定期间提供本地二维码并阻止错误路径与 Host', async t => {
  const { openQrPage } = await load('core/qr-page.mjs');
  const page = await openQrPage();
  t.after(() => page.close());
  const url = new URL(page.url);
  assert.equal(url.hostname, '127.0.0.1');
  const pending = await fetch(url);
  assert.equal(pending.headers.get('cache-control'), 'no-store');
  assert.match(await pending.text(), /等待微信生成二维码/);
  page.setCode('local-qr-check');
  const response = await fetch(url);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /<canvas id="qr"/);
  assert.match(html, /<section id="pages" aria-labelledby="pages-title" hidden>/u);
  assert.equal(html.includes('local-qr-check'), false);
  const readState = () => fetch(page.url + '/state').then(response => response.json());
  const ready = await readState();
  assert.equal(ready.status, 'ready');
  assert.ok(ready.code.length > 0);
  page.setStatus('scanned');
  assert.deepEqual(await readState(), { ...ready, status: 'scanned' });
  page.setStatus('verification');
  assert.deepEqual(await readState(), { ...ready, status: 'verification', code: null });
  page.setStatus('bound');
  assert.deepEqual(await readState(), { ...ready, status: 'bound', code: null });
  page.setStatus('welcome_sending');
  assert.deepEqual(await readState(), { ...ready, status: 'welcome_sending', code: null });
  page.setStatus('bound_welcome_unconfirmed');
  const connected = await fetch(url).then(response => response.text());
  assert.match(connected, /微信扫码授权成功。请在手机微信里发送「你好」，验证消息收发/u);
  assert.match(connected, /要自动回复，请在宿主中连接一条支持续聊的对话线路/u);
  assert.match(connected, /<section id="pages" aria-labelledby="pages-title">/u);
  assert.match(connected, /手机打开工作台、表单或文件链接时才需要公网转发/u);
  assert.match(connected, /查看转发设置/u);
  assert.doesNotMatch(connected, /http-equiv="refresh"/i);
  const automatic = await openQrPage('zh-CN', { autoWorkspace: true });
  t.after(() => automatic.close());
  automatic.setStatus('connected_welcome_accepted');
  const automaticHtml = await fetch(automatic.url).then(response => response.text());
  assert.match(automaticHtml, /微信桥会自动启用模式 0（免费临时公网转发）/u);
  assert.match(automaticHtml, /首次可能要下载转发组件并等待连接/u);
  assert.match(automaticHtml, /默认使用免费的临时转发，首次开通和打开链接可能较慢。有服务器和域名时，可自建转发/u);
  assert.match(automaticHtml, /普通微信聊天无需转发/u);
  assert.equal((await fetch(new URL('/scan/other', url))).status, 404);
  assert.equal((await fetch(url, { method: 'POST' })).status, 404);
  const english = await openQrPage('en');
  t.after(() => english.close());
  english.setStatus('qr_network_unavailable');
  const translated = await fetch(english.url).then(response => response.text());
  assert.match(translated, /<html lang="en">/);
  assert.match(translated, /WeChat confirmation is unavailable/);
});

test('扫码确认后自动启用收发和对话，补授权沿用原会话', { timeout: 25000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-connect-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = join(directory, 'mock.mjs');
  const trace = join(directory, 'sent.jsonl');
  await writeFile(trace, '');
  await writeFile(fixture, `
    import { appendFileSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { value: true });
    const fetchLocal = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const target = new URL(url);
      if (target.hostname !== 'ilinkai.weixin.qq.com') return fetchLocal(url, options);
      const path = target.pathname;
      if (path.endsWith('/get_bot_qrcode')) return Response.json({ qrcode: 'ticket', qrcode_img_content: 'test-qr' });
      if (path.endsWith('/get_qrcode_status')) return Response.json({ status: 'confirmed', bot_token: 'test',
        ilink_bot_id: process.env.WX_TEST_BOT, ilink_user_id: process.env.WX_TEST_PEER, baseurl: 'https://ilinkai.weixin.qq.com' });
      if (path.endsWith('/getupdates')) {
        await setTimeout(70, undefined, { signal: options.signal });
        return Response.json({ ret: 0, get_updates_buf: 'next', msgs: JSON.parse(options.body).get_updates_buf ? [] : [{
          message_type: 1, from_user_id: 'person', message_id: '123', context_token: 'original',
          item_list: [{ type: 1, text_item: {
            text: process.env.WX_TEST_BOT === 'fresh-bot' ? '你好' : '对话列表'
          } }]
        }] });
      }
      if (path.endsWith('/sendmessage')) appendFileSync(${JSON.stringify(trace)}, JSON.stringify(JSON.parse(options.body).msg) + '\\n');
      return Response.json({ ret: 0, message_id: '1234' });
    };
  `);
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(done => listener.close(done));
  const channelFile = join(directory, 'channel.json'), conversationFile = join(directory, 'conversation.json');
  await writeFile(channelFile, JSON.stringify({
    hosts: [{ id: 'fixture', tokenEnv: 'WX_MCP_TOKEN', accounts: ['training'], origins: [] }]
  }));
  const profile = { account: 'training', initialTarget: '已登记对话', targets: [
    { name: '已登记对话', kind: 'codex-queue', sessionId: 'desktop-chat', command: process.execPath, workspace: directory }
  ] };
  await writeFile(conversationFile, JSON.stringify(profile));
  const env = { ...process.env, WX_MCP_CONFIG: channelFile, WX_MCP_DATA_DIR: directory,
    WX_MCP_PORT: String(port), WX_MCP_TOKEN: training.secret, WX_CONVERSATION_CONFIG: conversationFile,
    WX_CONVERSATION_DATA_DIR: join(directory, 'conversation'), WX_CONVERSATION_FORMS_ENV: '',
    WX_FORM_CONFIG: '', WX_BRIDGE_LANGUAGE_FILE: join(directory, 'language.json') };
  const channel = createChannelClient({ port, secret: training.secret });
  const childArgs = ['--import', pathToFileURL(fixture).href, join(root, 'core/service.mjs'), 'connect', 'training'];
  const sent = async () => (await readFile(trace, 'utf8')).split('\n').filter(Boolean).map(JSON.parse);
  async function verifyConnection(bot, repair) {
    const child = spawn(process.execPath, [...childArgs, ...(repair ? ['--repair'] : [])], {
      env: { ...env, WX_TEST_BOT: bot, WX_TEST_PEER: 'person' }, windowsHide: true
    });
    const closed = once(child, 'close');
    let output = '', errors = '';
    child.stdout.setEncoding('utf8').on('data', part => { output += part; });
    child.stderr.setEncoding('utf8').on('data', part => { errors += part; });
    try {
      const deadline = Date.now() + 6000;
      const expected = repair ? 2 : 1;
      while (Date.now() < deadline && child.exitCode === null) {
        const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/scan\/[a-f0-9-]+/u)?.[0];
        const state = url && await fetch(url + '/state').then(reply => reply.json()).catch(() => undefined);
        const out = await sent();
        if (state?.status === 'connected_welcome_accepted' && out.filter(item => item.context_token === 'original').length === expected) {
          assert.equal(state.code, null);
          assert.match(await fetch(url).then(reply => reply.text()), /微信扫码授权成功。请在手机微信里发送「你好」，验证消息收发/u);
          assert.match(out.at(-1).item_list[0].text_item.text, /已登记对话/u);
          assert.equal(out.filter(item => !item.context_token).length, expected);
          const { accounts: [account] } = await channel('weixin_channel_status', {});
          assert.equal(account.state, 'online');
          return account.conversation_id;
        }
        await delay(75);
      }
      assert.fail('Scan did not finish with active messaging: ' + output + errors);
    } finally {
      child.kill();
      await closed;
    }
  }
  const conversation = await verifyConnection('original-bot', false);
  await writeFile(conversationFile, JSON.stringify({ ...profile, conversation }));
  const rejected = spawnSync(process.execPath, [...childArgs, '--repair'], { env: {
    ...env, WX_TEST_BOT: 'wrong-bot', WX_TEST_PEER: 'another-person'
  }, encoding: 'utf8', timeout: 6000 });
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /binding_account_mismatch/u);
  assert.equal(await verifyConnection('replacement-bot', true), conversation);

  const freshDirectory = join(directory, 'fresh');
  const freshEnv = { ...env, WX_TEST_BOT: 'fresh-bot', WX_TEST_PEER: 'person',
    WX_MCP_CONFIG: '', WX_MCP_TOKEN: '', WX_MCP_PORT: '', WX_CONVERSATION_CONFIG: '', WX_MCP_DATA_DIR: freshDirectory,
    WX_BRIDGE_AUTO_WORKSPACE: '0' };
  const entry = childArgs.slice(0, -2);
  const envPath = join(freshDirectory, 'channel.env');
  async function verifySetup(firstRun) {
    const child = spawn(process.execPath, [...entry, 'setup', '--no-open'], { env: freshEnv, windowsHide: true });
    const stopped = once(child, 'close');
    let output = '', errors = '';
    child.stdout.setEncoding('utf8').on('data', data => { output += data; });
    child.stderr.setEncoding('utf8').on('data', data => { errors += data; });
    try {
      for (let attempt = 0; attempt < 65 && child.exitCode === null; attempt++) {
        const settings = await readFile(envPath, 'utf8').then(parseEnv).catch(() => undefined);
        const local = settings && createChannelClient({ port: settings.WX_MCP_PORT, secret: settings.WX_MCP_TOKEN });
        const channelStatus = await local?.('weixin_channel_status', {}).catch(() => undefined);
        const account = channelStatus?.accounts[0];
        if (account?.state === 'online' && account.welcome_state === 'accepted') {
          assert.equal(output.includes('/scan/'), firstRun);
          assert.equal(account.account_id, 'weixin');
          const hostConfig = JSON.parse(await readFile(join(freshDirectory, 'mcp_config.json'), 'utf8'));
          assert.ok(hostConfig.mcpServers['weixin-bridge-mcp'].args.includes('--env-file=' + envPath));
          assert.ok(!JSON.stringify(hostConfig).includes(settings.WX_MCP_TOKEN));
          if (firstRun) {
            let event;
            for (let retry = 0; retry < 15 && !event; retry++) {
              const { events } = await local('weixin_read_events', { account_id: 'weixin' });
              event = events[0];
              if (!event) await delay(100);
            }
            assert.ok(event?.can_reply);
            const link = { account_id: 'weixin', conversation_id: account.conversation_id,
              reply_to: event.event_id, request_id: 'new-form-origin', content: { type: 'link', url: origin + '/form' } };
            linkSettings(freshDirectory,'links-save',{epoch:'*',mode:'allowlist',origins:[]});
            await assert.rejects(local('weixin_send_message', link), /origin_denied/u);
            const saved = JSON.parse(await readFile(settings.WX_MCP_CONFIG, 'utf8'));
            saved.hosts[0].origins.push(origin);
            await writeFile(settings.WX_MCP_CONFIG, JSON.stringify(saved));
            let queued;
            for (let retry = 0; retry < 15 && !queued; retry++) {
              try { queued = await local('weixin_send_message', link); }
              catch (error) {
                if (error.message !== 'origin_denied') throw error;
                await delay(100);
              }
            }
            assert.ok(queued?.delivery_id, 'The running channel should pick up a new authorized origin');
          }
          return { port: settings.WX_MCP_PORT, conversation: account.conversation_id };
        }
        await delay(80);
      }
      assert.fail('Default setup did not come online: ' + output + errors);
    } finally {
      child.kill();
      await stopped;
    }
  }
  const firstStart = await verifySetup(true);
  assert.deepEqual(await verifySetup(false), firstStart);
  assert.equal((await sent()).filter(item => item.item_list[0].text_item.text.includes('我是小桥')).length, 1);
});

test('扫码状态长轮询使用独立超时，其余 SDK 请求保留原超时', async t => {
  const { createBindingBot, bindingFailure } = await load('core/binding.mjs');
  const { MemoryStorage } = await import('@wechatbot/wechatbot');
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const durations = [];
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    durations.push(milliseconds);
    return timeout(milliseconds);
  });
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (path === '/ilink/bot/get_bot_qrcode') {
      return Response.json({ qrcode: 'scan-ticket', qrcode_img_content: 'sample-qr' });
    }
    assert.equal(path, '/ilink/bot/get_qrcode_status');
    return Response.json({ status: 'confirmed', bot_token: 'test', ilink_bot_id: 'bot', ilink_user_id: 'user' });
  });
  const bot = createBindingBot(new MemoryStorage());
  const result = await bot.login({ force: true, callbacks: { onQrUrl: value => assert.equal(value, 'sample-qr') } });
  assert.equal(result.userId, 'user');
  assert.deepEqual(durations, [15_000, 45_000]);
  assert.equal(bindingFailure(Error('no local credentials')).message, 'qr_binding_exists');
});

test('iLink 通道启动和停止分别通知微信，停止通知使用独立信号', async () => {
  const paths = [];
  const transport = createILinkTransport({ baseUrl: 'https://ilinkai.weixin.qq.com', userId: 'me', token: 'local' },
    async (url, request) => {
      assert.equal(request.signal.aborted, false);
      assert.equal(JSON.parse(request.body).base_info.bot_agent, 'WeixinBridge/0.1.0');
      paths.push(url.pathname);
      return Response.json({ ret: 0 });
    });
  const controller = new AbortController();
  await transport.notifyStart(controller.signal);
  controller.abort();
  await transport.notifyStop();
  assert.deepEqual(paths, ['/ilink/bot/msg/notifystart', '/ilink/bot/msg/notifystop']);
});

test('停服中断当前请求后，其余待发项保留为 queued 并可继续投递', async t => {
  const channel = openChannel(':memory:');
  t.after(() => channel.close());
  channel.bind('training', 'bot-a', 'person-a');
  channel.commitBatch('training', '', 'c1', [message('1')]);
  const { events: [entry] } = channel.invoke(training, 'weixin_read_events', { account_id: 'training' });
  const submit = request_id => channel.invoke(training, 'weixin_send_message', {
    account_id: 'training', conversation_id: entry.conversation_id, request_id,
    reply_to: entry.event_id, content: { type: 'text', text: '测试消息' }
  });
  const first = submit('message-1');
  const second = submit('message-2');
  const status = ({ delivery_id }) =>
    channel.invoke(training, 'weixin_delivery_status', { account_id: 'training', delivery_id }).state;
  const shutdown = new AbortController();
  const attempted = [];
  await channel.drain('training', {
    async send({ id }) {
      attempted.push(id);
      shutdown.abort();
      throw new Error('connection closed during request');
    }
  }, grants, shutdown.signal);
  assert.deepEqual(attempted, [first.delivery_id]);
  assert.equal(status(first), 'unknown');
  assert.equal(status(second), 'queued');
  await channel.drain('training', {
    async send({ id }) {
      assert.equal(id, second.delivery_id);
      return 'accepted';
    }
  }, grants);
  assert.equal(status(first), 'unknown');
  assert.equal(status(second), 'accepted');
});

test('管理入口预检配置并从实际运行服务查询授权范围', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wx-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(done => listener.close(done));
  const file = join(directory, 'config.json');
  await writeFile(file, JSON.stringify({
    hosts: [{ id: 'training-app', tokenEnv: 'WX_DIAGNOSTIC_TOKEN', accounts: ['training'], origins: [origin] }]
  }));
  const env = {
    ...process.env, WX_MCP_PORT: String(port), WX_MCP_CONFIG: file,
    WX_MCP_TOKEN: training.secret, WX_DIAGNOSTIC_TOKEN: training.secret, WX_MCP_DATA_DIR: join(directory, 'db')
  };
  const cli = join(root, 'core/service.mjs');
  const runCli = (mode, overrides = {}) => spawnSync(process.execPath, [cli, mode], {
    env: { ...env, ...overrides }, encoding: 'utf8', windowsHide: true, timeout: 7000
  });
  const valid = runCli('check');
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), { ready: true, port, hosts: 1, accounts: ['training'] });
  assert.equal(valid.stdout.includes(training.secret), false);
  const missing = runCli('check', { WX_DIAGNOSTIC_TOKEN: '' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /invalid_grant_token/);
  const offline = runCli('status');
  assert.equal(offline.status, 1);
  assert.match(offline.stderr, /channel_unavailable/);
  const service = spawn(process.execPath, [cli, 'serve'], { env, windowsHide: true });
  const stopped = once(service, 'close');
  try {
    await Promise.race([
      once(service.stdout, 'data'),
      stopped.then(() => { throw Error('Service exited before listening'); })
    ]);
    const active = runCli('status');
    assert.equal(active.status, 0, active.stderr);
    assert.deepEqual(JSON.parse(active.stdout).accounts, [{ account_id: 'training', state: 'unbound' }]);
    const denied = runCli('status', { WX_MCP_TOKEN: second.secret });
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /scope_denied/);
  } finally {
    service.kill();
    await stopped;
  }
});

test('通道收到微信上线确认后无需等第一条消息即可报告在线', {timeout:15000}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'wxbr-idle-first-poll-'));
  const {FileStorage}=await import(pathToFileURL(createRequire(join(root,'package.json')).resolve('@wechatbot/wechatbot')));
  const storage=new FileStorage(join(directory,'accounts','account-training'));
  await mkdir(directory,{recursive:true});
  const channel=openChannel(join(directory,'channel.sqlite'));
  try{channel.bind('training','mock-bot','mock-user');}
  finally{channel.close();}
  await storage.set('credentials',{accountId:'mock-bot',userId:'mock-user',token:'mock-token',baseUrl:'https://ilinkai.weixin.qq.com'});
  const fixture=join(directory,'mock.mjs');
  await writeFile(fixture,`
    import { setTimeout } from 'node:timers/promises';
    const local=globalThis.fetch;
    globalThis.fetch=async(url,options)=>{
      const target=new URL(url);
      if(target.hostname!=='ilinkai.weixin.qq.com')return local(url,options);
      if(target.pathname.endsWith('/getupdates'))await setTimeout(35000,undefined,{signal:options.signal});
      return Response.json({ret:0});
    };
  `);
  const listener=createServer();
  listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(done=>listener.close(done));
  const file=join(directory,'channel.json');
  await writeFile(file,JSON.stringify({hosts:[{id:'fixture',tokenEnv:'WX_MCP_TOKEN',accounts:['training'],origins:[]}]}));
  const worker=spawn(process.execPath,['--import',pathToFileURL(fixture).href,join(root,'core/service.mjs'),'serve'],{
    env:{...process.env,WX_MCP_CONFIG:file,WX_MCP_DATA_DIR:directory,WX_MCP_PORT:String(port),WX_MCP_TOKEN:training.secret},
    windowsHide:true,
  });
  const stopped=once(worker,'close');
  try{
    await Promise.race([once(worker.stdout,'data'),stopped.then(()=>{throw Error('Channel worker exited during startup');})]);
    const call=createChannelClient({port,secret:training.secret});
    let status;
    for(let i=0;i<15;i++){
      status=(await call('weixin_channel_status',{})).accounts[0].state;
      if(status==='online')break;
      await new Promise(done=>setTimeout(done,100));
    }
    assert.equal(status,'online');
    assert.deepEqual((await call('weixin_read_events',{account_id:'training'})).events,[]);
  }finally{worker.kill();await stopped;await rm(directory,{recursive:true,force:true});}
});

// The authorization and original digest come from the sender, never from the observed request.
function verifyAttachment(expected, observed) {
  assert.equal(observed.id, expected.id);
  const contentMatches = observed.digest === expected.digest;
  const targetMatches = observed.peer === expected.peer;
  return {
    contentMatches, targetMatches,
    phoneVerified: observed.state === 'delivered' || observed.state === 'read',
    verified: contentMatches && targetMatches && observed.state === 'accepted',
  };
}

for (const [id, changeBytes, redirect] of [
  ['WXBR-ATT-01', true, false],
  ['WXBR-ATT-02', false, true],
  ['WXBR-ATT-03', false, false],
]) {
  test(id + ' HTTP 200 和平台受理不证明附件、目标或手机实收', async () => {
    const sha = bytes => createHash('sha256').update(bytes).digest('hex');
    const original = Buffer.from('report-A');
    const expected = { id, peer: 'person-a', digest: sha(original) };
    let upload, finalMessage, httpStatus;
    const objects = new Map();
    const wire = createILinkTransport({ baseUrl: 'https://ilinkai.weixin.qq.com', userId: expected.peer, token: 'local' },
      async (url, request) => {
        if (url.pathname.endsWith('getuploadurl')) {
          upload = JSON.parse(request.body);
          return Response.json({ upload_param: 'upload-' + id });
        }
        if (url.pathname.endsWith('/upload')) {
          const decipher = createDecipheriv('aes-128-ecb', Buffer.from(upload.aeskey, 'hex'), null);
          const bytes = Buffer.concat([decipher.update(request.body), decipher.final()]);
          const ref = 'sent-' + id;
          objects.set(ref, sha(bytes));
          return new Response('', { headers: { 'x-encrypted-param': ref } });
        }
        assert.ok(url.pathname.endsWith('sendmessage'));
        // Simulate misrouting only on the final hop. The upload still targets A.
        const { msg } = JSON.parse(request.body);
        finalMessage = redirect ? { ...msg, to_user_id: 'person-b' } : msg;
        const response = Response.json({ ret: 0 });
        httpStatus = response.status;
        return response;
      });
    const state = await wire.send({
      id, peer: expected.peer, token: 'private-context',
      attachment: { type: 'file', name: 'report.txt', data: changeBytes ? Buffer.from('report-B') : original },
    });
    assert.equal(upload.to_user_id, expected.peer);
    assert.equal(finalMessage.context_token, 'private-context');
    assert.equal(httpStatus, 200);
    assert.equal(state, 'accepted');
    const ref = finalMessage.item_list[0].file_item.media.encrypt_query_param;
    assert.ok(objects.has(ref));
    const observed = { id: finalMessage.client_id, peer: finalMessage.to_user_id, digest: objects.get(ref), state, httpStatus };
    assert.deepEqual(verifyAttachment(expected, observed), {
      phoneVerified: false, contentMatches: !changeBytes, targetMatches: !redirect, verified: !changeBytes && !redirect,
    });
  });
}

test('图片和文件通过实际 MCP 下载及入队，重启后按首次快照投递', { timeout: 15000 }, async t => {
  const { fetchMedia } = await load('core/media.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'wx-media-'));
  const mediaDirectory = join(directory, 'host');
  await mkdir(join(mediaDirectory, 'outgoing'), { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/1sAAAAASUVORK5CYII=', 'base64');
  const memo = Buffer.from('工作说明');
  const inputKey = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  const encrypted = data => {
    const cipher = createCipheriv('aes-128-ecb', inputKey, null);
    return Buffer.concat([cipher.update(data), cipher.final()]);
  };
  const incomingRef = tag => ({
    encrypt_query_param: 'private-' + tag, aes_key: inputKey.toString('base64')
  });
  const transportCalls = [];
  const uploads = new Map();
  const wire = createILinkTransport({ baseUrl: 'https://ilinkai.weixin.qq.com', userId: 'person-a', token: 'local' },
    async (url, request) => {
      if (url.pathname.endsWith('getupdates')) return Response.json({ get_updates_buf: 'media-next', msgs: [{
        message_type: 1, from_user_id: 'person-a', message_id: '100', context_token: 'private-context',
        item_list: [{ type: 2, image_item: { media: incomingRef('image') } },
          { type: 4, file_item: { file_name: '说明.txt', media: incomingRef('file') } }]
      }] });
      if (url.pathname.endsWith('getuploadurl')) {
        const args = JSON.parse(request.body);
        assert.equal(args.to_user_id, 'person-a');
        uploads.set(String(args.media_type), args);
        return Response.json({ upload_param: String(args.media_type) });
      }
      if (url.pathname.endsWith('/upload')) {
        const kind = url.searchParams.get('encrypted_query_param');
        const args = uploads.get(kind);
        const decipher = createDecipheriv('aes-128-ecb', Buffer.from(args.aeskey, 'hex'), null);
        const data = Buffer.concat([decipher.update(request.body), decipher.final()]);
        assert.deepEqual(data, kind === '1' ? png : memo);
        return new Response('', { headers: { 'x-encrypted-param': 'sent-' + kind } });
      }
      const { msg } = JSON.parse(request.body);
      assert.equal(msg.context_token, 'private-context');
      assert.equal(msg.to_user_id, 'person-a');
      transportCalls.push(msg);
      return Response.json({ ret: 0 });
    });
  const fetchAttachment = attachment => fetchMedia(attachment, async (url, options) => {
    assert.equal(url.hostname, 'novac2c.cdn.weixin.qq.com');
    assert.equal(options.redirect, 'error');
    const type = url.searchParams.get('encrypted_query_param');
    return new Response(encrypted(type === 'private-image' ? png : memo));
  });
  const file = join(directory, 'channel.sqlite');
  let channel = openChannel(file, { fetchAttachment });
  let server;
  const grant = { ...training, mediaDirectory };
  const allGrants = new Map([[grant.id, grant], [second.id, { ...second, accounts: ['training'] }]]);
  t.after(async () => {
    if (server?.listening) await new Promise(done => server.close(done));
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  channel.bind('training', 'bot-a', 'person-a');
  const batch = await wire.read('', new AbortController().signal);
  channel.commitBatch('training', '', batch.cursor, batch.messages);
  server = createChannelServer(channel, allGrants);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const requireFromPackage = createRequire(join(root, 'package.json'));
  const { Client } = requireFromPackage('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = requireFromPackage('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'media-contract-check', version: '0.1.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'core/server.mjs')],
    env: { WX_MCP_PORT: String(port), WX_MCP_TOKEN: grant.secret }
  }));
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent;
  const receipts = [];
  try {
    assert.ok((await client.listTools()).tools.some(tool => tool.name === 'weixin_download_attachment'));
    const account_id = 'training';
    const { events: [entry] } = await call('weixin_read_events', { account_id });
    assert.equal(entry.content.type, 'attachments');
    assert.equal(JSON.stringify(entry).includes('private-'), false);
    assert.deepEqual(entry.attachments.map(a => a.type), ['image', 'file']);
    const args = { account_id, event_id: entry.event_id, attachment_id: entry.attachments[0].attachment_id };
    const denied = createChannelClient({ port, secret: second.secret });
    await assert.rejects(denied('weixin_download_attachment', args), /media_not_enabled/);
    assert.deepEqual((await denied('weixin_read_events', { account_id })).events, []);
    assert.deepEqual(await call('weixin_download_attachment', { ...args, event_id: 'different-event' }), { code: 'not_found' });
    const picture = await call('weixin_download_attachment', args);
    const report = await call('weixin_download_attachment', { ...args, attachment_id: entry.attachments[1].attachment_id });
    assert.deepEqual(await readFile(picture.path), png);
    assert.deepEqual(await readFile(report.path), memo);
    const route = { account_id, conversation_id: entry.conversation_id, reply_to: entry.event_id };
    assert.deepEqual(await call('weixin_send_message', {
      ...route, request_id: 'unsafe', content: { type: 'file', name: '../说明.txt' }
    }), { code: 'invalid_media_name' });
    for (const [type, name, bytes] of [['image', 'chart.png', png], ['file', '说明.txt', memo]]) {
      const path = join(mediaDirectory, 'outgoing', name);
      await writeFile(path, bytes);
      const send = { ...route, request_id: type, content: { type, name } };
      const receipt = await call('weixin_send_message', send);
      assert.equal(receipt.state, 'queued');
      receipts.push(receipt);
      await writeFile(path, 'changed after queueing');
      assert.deepEqual(await call('weixin_send_message', send), receipt);
    }
  } finally { await client.close(); }
  await new Promise(done => server.close(done));
  channel.close();
  channel = openChannel(file, { fetchAttachment });
  await channel.drain('training', wire, allGrants);
  assert.deepEqual(transportCalls.map(msg => msg.client_id), receipts.map(item => item.delivery_id));
  assert.equal(transportCalls[0].item_list[0].image_item.media.encrypt_query_param, 'sent-1');
  assert.equal(transportCalls[1].item_list[0].file_item.file_name, '说明.txt');
  for (const receipt of receipts) {
    const status = channel.invoke(grant, 'weixin_delivery_status',
      { account_id: 'training', delivery_id: receipt.delivery_id });
    assert.equal(status.state, 'accepted');
    for (const field of ['delivered', 'read', 'device_receipt', 'delivered_at', 'read_at'])
      assert.ok(!status[field], 'no device evidence for ' + field);
  }
});

test('同一宿主多聊天窗口按聊天分线路，互不撞锁，微信侧可查看并切换线路且不串话', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-chat-routes-'));
  const file = join(directory, 'channel.sqlite');
  const channel = openChannel(file, { currentChat: true });
  channel.bind('training', 'bot-a', 'person-a');
  const shutdown = new AbortController();
  let startedCount = 0;
  const bothStarted = Promise.withResolvers();
  const server = createChannelServer({
    invoke: (...args) => channel.invoke(...args),
    waitForEvents(host, args, signal) {
      const pending = channel.waitForEvents(host, args, signal);
      startedCount += 1;
      if (startedCount === 2) bothStarted.resolve();
      return pending;
    }
  }, grants, shutdown.signal);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    shutdown.abort();
    await new Promise(done => server.close(done));
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const call = createChannelClient({ port: server.address().port, secret: training.secret });
  const chatA = { account_id: 'training', wait_ms: 5000, window_title: 'Antigravity IDE · 微信桥联调' };
  const chatB = { account_id: 'training', wait_ms: 5000, window_title: 'Antigravity IDE · 前端修复' };
  const waitA = call('weixin_read_events', chatA);
  // Ensure chatA registers first so it becomes the initial active route.
  await new Promise(resolve => setTimeout(resolve, 40));
  const waitB = call('weixin_read_events', chatB);
  await bothStarted.promise;
  // Duplicate wait on the same chat still collides, while different chats do not.
  await assert.rejects(call('weixin_read_events', chatA), /event_wait_in_progress/u);
  const sent = [];
  const drain = () => channel.drain('training', { send: async item => { sent.push(item.body); return 'accepted'; } }, grants);
  channel.commitBatch('training', '', 'c-1', [{ ...message('1'), text: '线路' }]);
  await drain();
  assert.match(sent.at(-1), /当前聊天线路/u);
  assert.match(sent.at(-1), /Antigravity IDE · 微信桥联调（个人）（当前）/u);
  assert.match(sent.at(-1), /Antigravity IDE · 前端修复/u);
  // First normal message routes only to active chat A.
  channel.commitBatch('training', 'c-1', 'c-2', [{ ...message('2'), text: '给微信桥联调的消息' }]);
  const deliveredA = await waitA;
  assert.equal(deliveredA.events.length, 1);
  assert.equal(deliveredA.events[0].content.text, '给微信桥联调的消息');
  // Bare poll without window_title must not steal routed messages in currentChat mode.
  const bareRead = await call('weixin_read_events', { account_id: 'training' });
  assert.deepEqual(bareRead.events, []);
  await call('weixin_ack_events', { account_id: 'training', cursor: deliveredA.next_cursor });
  // Switch by index to chat B (sorted alphabetically: 1 = 前端修复, 2 = 微信桥联调).
  channel.commitBatch('training', 'c-2', 'c-3', [{ ...message('3'), text: '选 1' }]);
  await drain();
  assert.match(sent.at(-1), /已切换到「Antigravity IDE · 前端修复」/u);
  // Next message routes only to chat B.
  channel.commitBatch('training', 'c-3', 'c-4', [{ ...message('4'), text: '给前端修复的消息' }]);
  const deliveredB = await waitB;
  assert.equal(deliveredB.events.length, 1);
  assert.equal(deliveredB.events[0].content.text, '给前端修复的消息');
  await call('weixin_ack_events', { account_id: 'training', cursor: deliveredB.next_cursor, window_title: chatB.window_title });
  // Chat A must not receive chat B's message.
  const emptyA = await call('weixin_read_events', { ...chatA, wait_ms: 40 });
  assert.deepEqual(emptyA.events, []);
  // Switch back by name fragment.
  channel.commitBatch('training', 'c-4', 'c-5', [{ ...message('5'), text: '切到 微信桥联调' }]);
  await drain();
  assert.match(sent.at(-1), /已切换到「Antigravity IDE · 微信桥联调」/u);
  // When a chat actively disconnects (abort/kill), its route must be removed immediately.
  const disconnectB = new AbortController();
  const waitB2 = call('weixin_read_events', chatB, disconnectB.signal);
  await new Promise(resolve => setTimeout(resolve, 40));
  disconnectB.abort();
  await assert.rejects(waitB2, /event_wait_cancelled/u);
  await new Promise(resolve => setTimeout(resolve, 40));
  channel.commitBatch('training', 'c-5', 'c-6', [{ ...message('6'), text: '线路' }]);
  await drain();
  assert.match(sent.at(-1), /Antigravity IDE · 微信桥联调（个人）（当前）/u);
  assert.doesNotMatch(sent.at(-1), /前端修复/u);
});

test('weixin-bridge-service wait 零额度静默等待并按真实标题注册线路，收到消息输出 JSON 退出', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-cli-wait-'));
  const file = join(directory, 'channel.sqlite');
  const channel = openChannel(file, { currentChat: true });
  channel.bind('training', 'bot-a', 'person-a');
  const shutdown = new AbortController();
  let waitStarted = Promise.withResolvers();
  const server = createChannelServer({
    invoke: (...args) => channel.invoke(...args),
    waitForEvents(host, args, signal) {
      const pending = channel.waitForEvents(host, args, signal);
      waitStarted.resolve();
      return pending;
    }
  }, grants, shutdown.signal);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    shutdown.abort();
    await new Promise(done => server.close(done));
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const child = spawn(process.execPath, [
    join(root, 'core/service.mjs'), 'wait',
    '--title', '零额度联调窗口',
    '--host', 'Antigravity IDE',
    '--account', 'training',
    '--wait-ms', '3000'
  ], {
    env: { ...process.env, WX_MCP_PORT: String(server.address().port), WX_MCP_TOKEN: training.secret },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
  await waitStarted.promise;
  // Verify the CLI waiter registered the route under its real title.
  const sent = [];
  channel.commitBatch('training', '', 'w-1', [{ ...message('1'), text: '线路' }]);
  await channel.drain('training', { send: async item => { sent.push(item.body); return 'accepted'; } }, grants);
  assert.match(sent.at(-1), /Antigravity IDE · 零额度联调窗口（个人）（当前）/u);
  // Deliver a normal message and verify the CLI waiter prints JSON and exits 0.
  channel.commitBatch('training', 'w-1', 'w-2', [{ ...message('2'), text: '零额度唤醒测试' }]);
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, stderr);
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].content.text, '零额度唤醒测试');
  // Start a second waiter and verify WeChat command "停掉 1" remotely stops it and removes the route.
  waitStarted = Promise.withResolvers();
  const child2 = spawn(process.execPath, [
    join(root, 'core/service.mjs'), 'wait',
    '--title', '远程可停窗口',
    '--host', 'Antigravity IDE',
    '--account', 'training',
    '--wait-ms', '5000'
  ], {
    env: { ...process.env, WX_MCP_PORT: String(server.address().port), WX_MCP_TOKEN: training.secret },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout2 = '';
  let stderr2 = '';
  child2.stdout.on('data', chunk => { stdout2 += chunk.toString('utf8'); });
  child2.stderr.on('data', chunk => { stderr2 += chunk.toString('utf8'); });
  t.after(() => { if (child2.exitCode === null) child2.kill(); });
  await waitStarted.promise;
  channel.commitBatch('training', 'w-2', 'w-3', [{ ...message('3'), text: '停掉 远程可停窗口' }]);
  await channel.drain('training', { send: async item => { sent.push(item.body); return 'accepted'; } }, grants);
  assert.match(sent.at(-1), /已停掉线路「Antigravity IDE · 远程可停窗口」/u);
  const [code2] = await once(child2, 'exit');
  assert.equal(code2, 0, stderr2);
  assert.deepEqual(JSON.parse(stdout2.trim()), { disconnected: true, window_title: 'Antigravity IDE · 远程可停窗口' });
  channel.commitBatch('training', 'w-3', 'w-4', [{ ...message('4'), text: '线路' }]);
  await channel.drain('training', { send: async item => { sent.push(item.body); return 'accepted'; } }, grants);
  assert.doesNotMatch(sent.at(-1), /远程可停窗口/u);
});

test('个人线路心跳不会把仍站在房间里的人拉回一对一', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-room-heartbeat-'));
  const file = join(directory, 'channel.sqlite');
  const channel = openChannel(file, { currentChat: true, routeGraceMs: 500 });
  channel.bind('training', 'bot-a', 'person-a');
  t.after(async () => {
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const sent = [];
  const drain = () => channel.drain('training', { send: async item => { sent.push(item.body); return 'accepted'; } }, grants);
  const roomWait = channel.waitForEvents(training, {
    account_id: 'training', wait_ms: 20, window_title: '项目房间'
  }, AbortSignal.timeout(1000));
  await roomWait;
  channel.commitBatch('training', '', 'hb-1', [
    { ...message('hb1'), text: '建房 项目评审' },
    { ...message('hb-en'), text: '/room create Project Review' }
  ]);
  await drain();
  assert.equal(sent.length, 2);
  assert.ok(sent.every(reply => reply.includes('独立对话') && !reply.includes('工作台')));
  const db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM rooms').get().count, 0);
  assert.equal(db.prepare('SELECT route_key FROM active_windows WHERE epoch=?').get(channel.account('training').epoch).route_key, '项目房间');
  db.close();
  const room = newGroupFromHost(file, channel.account('training'), '项目评审');
  assert.equal(room.route_key, 'room:' + room.room_id);
  channel.commitBatch('training', 'hb-1', 'hb-ai', [{ ...message('hb-ai'), text: '@小桥 总结一下' }]);
  const privateEvents = channel.invoke(training, 'weixin_read_events', { account_id: 'training', window_title: '项目房间' });
  assert.deepEqual(privateEvents.events, []);
  const roomEvents = channel.invoke(training, 'weixin_read_events', { account_id: 'training', window_id: room.route_key });
  assert.deepEqual(roomEvents.events.map(event => event.content.text), ['@小桥 总结一下']);
  // The room chat's waiter is gone and its grace has elapsed. Membership still stands.
  await delay(550);
  const personalStop = new AbortController();
  const personalWait = channel.waitForEvents(training, {
    account_id: 'training', wait_ms: 3000, window_title: '老朱专线'
  }, personalStop.signal);
  channel.commitBatch('training', 'hb-ai', 'hb-2', [{ ...message('hb2'), text: '线路' }]);
  await drain();
  assert.match(sent.at(-1), /项目评审（群聊·1人）（当前）/u);
  assert.match(sent.at(-1), /老朱专线/u);
  assert.doesNotMatch(sent.at(-1), /老朱专线（个人）（当前）/u);
  channel.commitBatch('training', 'hb-2', 'hb-3', [{ ...message('hb3'), text: '还在房间里' }]);
  await drain();
  const raced = await Promise.race([
    personalWait.then(result => result),
    delay(80).then(() => null)
  ]);
  assert.equal(raced, null);
  personalStop.abort();
  await assert.rejects(personalWait, /aborted/u);
  channel.commitBatch('training', 'hb-3', 'hb-4', [{ ...message('hb4'), text: '停掉 项目评审' }]);
  await drain();
  assert.match(sent.at(-1), /已停掉线路「项目评审/u);
  const back = channel.waitForEvents(training, {
    account_id: 'training', wait_ms: 30, window_title: '老朱专线'
  }, AbortSignal.timeout(1000));
  await back;
  channel.commitBatch('training', 'hb-4', 'hb-5', [{ ...message('hb5'), text: '线路' }]);
  await drain();
  assert.match(sent.at(-1), /老朱专线（个人）（当前）/u);
  assert.match(sent.at(-1), /项目评审（群聊·1人）/u);
});

test('多账号房间建房、拉人、零额度本地直转、@小桥唤醒 AI 自动全员同步与解散', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-rooms-'));
  const file = join(directory, 'channel.sqlite');
  const channel = openChannel(file, { currentChat: true });
  const roomHost = { id: 'room-host', secret: secrets[0], accounts: ['training', 'other'], origins: [origin], allowProactive: true };
  const roomGrants = new Map([[roomHost.id, roomHost]]);
  channel.bind('training', 'bot-a', 'person-a');
  channel.bind('other', 'bot-b', 'person-b');
  t.after(async () => {
    channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  const sentA = [];
  const sentB = [];
  const drainAll = async () => {
    await channel.drain('training', { send: async item => { sentA.push(item.body); return 'accepted'; } }, roomGrants);
    await channel.drain('other', { send: async item => { sentB.push(item.body); return 'accepted'; } }, roomGrants);
  };
  // Set preferred names including no-space "称呼猪猪侠" tolerance.
  channel.commitBatch('training', '', 'a-1', [{ ...message('a1'), text: '称呼 老朱同志' }]);
  channel.commitBatch('other', '', 'b-1', [{ ...message('b1', 'person-b'), text: '称呼猪猪侠' }]);
  await drainAll();
  assert.match(sentA.at(-1), /老朱同志/u);
  assert.match(sentB.at(-1), /猪猪侠/u);
  // Owner creates room and invites second member.
  const room = newGroupFromHost(file, channel.account('training'), '项目评审');
  const writer = new DatabaseSync(file);
  // Legacy standalone room workers used per-member subscriptions without an IDE window.
  writer.prepare('DELETE FROM room_route_chat_ids WHERE room_id=?').run(room.room_id);
  writer.prepare('INSERT INTO room_assistants VALUES (?,?)').run(room.room_id, '文档助手');
  writer.prepare('INSERT INTO room_assistants VALUES (?,?)').run(room.room_id, '分析助手');
  writer.close();
  await channel.waitForEvents(roomHost, { account_id: 'training', window_id: 'personal-a', window_title: 'A 线路', wait_ms: 10 },
    AbortSignal.timeout(1000));
  await assert.rejects(channel.waitForEvents(roomHost, { account_id: 'other', window_id: 'personal-a', window_title: 'A 线路', wait_ms: 10 },
    AbortSignal.timeout(1000)), /personal_route_already_bound/u);
  channel.commitBatch('training', 'a-1', 'a-3', [{ ...message('a3'), text: '拉人 猪猪侠' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已邀请「猪猪侠」/u);
  assert.match(sentB.at(-1), /邀请你加入群聊「项目评审」。回复「加群 项目评审」/u);
  assert.throws(() => channel.invoke(roomHost, 'weixin_read_events', { account_id: 'other', window_id: room.route_key }), /not_found/u);
  // Second member lists routes and enters the room.
  channel.commitBatch('other', 'b-1', 'b-accept', [{ ...message('b-accept', 'person-b'), text: '加群 项目评审' }]);
  await drainAll();
  assert.match(sentB.at(-1), /已接受群聊/u);
  channel.commitBatch('other', 'b-accept', 'b-2', [{ ...message('b2', 'person-b'), text: '线路' }]);
  await drainAll();
  assert.match(sentB.at(-1), /项目评审（群聊·2人）/u);
  assert.doesNotMatch(sentB.at(-1), /项目评审（群聊·2人）（当前）/u);
  channel.commitBatch('other', 'b-2', 'b-3', [{ ...message('b3', 'person-b'), text: '选 1' }]);
  await drainAll();
  assert.match(sentB.at(-1), /已切换到「项目评审（群聊·2人）」/u);
  const beforeHelp = sentB.length;
  channel.commitBatch('training', 'a-3', 'a-help', ['群聊命令哪些','@小桥 命令哪些','@小桥'].map((text,i)=>({...message('a-help-'+i),text})));
  await drainAll();
  assert.equal(sentB.length, beforeHelp);
  assert.equal(sentA.slice(-3).filter(x=>x.startsWith('群聊帮助')).length, 3);
  assert.deepEqual(channel.invoke(roomHost,'weixin_read_events',{account_id:'training',window_id:room.route_key}).events, []);
  const beforeBroadcast = sentA.length;
  // Normal message inside room broadcasts locally at 0 quota without waking AI.
  channel.commitBatch('training', 'a-help', 'a-4', [{ ...message('a4'), text: '大家好，评审开始' }]);
  await drainAll();
  assert.equal(sentA.length, beforeBroadcast);
  assert.equal(sentB.at(-1), '[项目评审][老朱同志]：大家好，评审开始');
  assert.deepEqual(channel.invoke(roomHost, 'weixin_read_events', { account_id: 'training' }).events, []);
  // @小桥 message wakes AI and broadcasts AI's single reply to both members.
  channel.commitBatch('other', 'b-3', 'b-4', [{ ...message('b4', 'person-b'), text: '@文档助手 @分析助手 总结一下' }]);
  await drainAll();
  assert.equal(sentA.at(-1), '[项目评审][猪猪侠]：@文档助手 @分析助手 总结一下');
  // Query actual room route_key via SQLite to simulate the bound IDE window reading the room.
  const reader = new DatabaseSync(file, { readOnly: true });
  const roomRow = reader.prepare('SELECT * FROM rooms WHERE name=?').get('项目评审');
  reader.close();
  const server = createChannelServer(channel, roomGrants);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const call = createChannelClient({ port: server.address().port, secret: roomHost.secret });
  let woken;
  try {
    woken = await call('weixin_read_events', { account_id: 'other', window_id: roomRow.route_key });
  } finally {
    await new Promise(done => server.close(done));
  }
  assert.equal(woken.events.length, 1);
  assert.equal(woken.events[0].content.text, '@文档助手 @分析助手 总结一下');
  assert.deepEqual(woken.events[0].room.mentions, ['文档助手', '分析助手']);
  assert.deepEqual(woken.events[0].room.history, [{ sender: '老朱同志', text: '大家好，评审开始' }]);
  const reply = { account_id: 'other', conversation_id: woken.events[0].conversation_id, reply_to: woken.events[0].event_id };
  const store = openStore(join(directory, 'turns.sqlite'));
  const calls = [];
  const worker = {
    store, channel: (tool, input) => channel.invoke(roomHost, tool, input),
    targets: new Map(woken.events[0].room.mentions.map(name => [name, {
      name, kind: 'http-session-events', endpoint: 'http://127.0.0.1:12345', sessionId: name
    }])),
    ask: async (target, input) => {
      calls.push(target.name);
      assert.deepEqual(JSON.parse(input.slice(input.indexOf('\n') + 1)).history, woken.events[0].room.history);
      return target.name + '的意见' + (target.name==='分析助手' ? ' https://example.org/docs http://blocked.test/' : '');
    }
  };
  try {
    await answerRoomTurn(woken.events[0], worker);
    await answerRoomTurn(woken.events[0], worker);
    assert.deepEqual(calls, ['文档助手', '分析助手']);
  } finally { store.close(); }
  await drainAll();
  for (const sent of [sentA, sentB]) {
    assert.deepEqual(sent.slice(-2), ['【项目评审 · 文档助手】\n文档助手的意见', '【项目评审 · 分析助手】\n分析助手的意见 https://example.org/docs [×]']);
  }
  await channel.waitForEvents(roomHost, { account_id: 'other', window_id: 'personal-b', window_title: 'B线路', wait_ms: 10 },
    AbortSignal.timeout(1000));
  channel.commitBatch('other', 'b-4', 'b-private', [{ ...message('b-private', 'person-b'), text: '切到 B线路' }]);
  const settings = new DatabaseSync(file);
  try {
    const register = { action: 'register_personal_assistant', name: 'B助手', route_key: 'personal-b' };
    assert.equal(managePersonalAssistant(settings, roomRow, channel.account('training'), register).code, 'personal_route_required');
    assert.equal(managePersonalAssistant(settings, roomRow, channel.account('other'), register).ok, true);
    const { authorization_id } = settings.prepare('SELECT authorization_id FROM room_personal_assistants WHERE room_id=?').get(roomRow.room_id);
    const approve = { action: 'approve_personal_assistant', authorization_id };
    assert.equal(managePersonalAssistant(settings, roomRow, channel.account('other'), approve).ok, false);
    assert.equal(managePersonalAssistant(settings, roomRow, channel.account('training'), approve).ok, true);
    channel.commitBatch('training', 'a-4', 'a-delegated', [{ ...message('a-delegated'), text: '@B助手 请复核' }]);
    const personalAddress = { account_id: 'other', window_id: 'personal-b' };
    const turn = channel.invoke(roomHost, 'weixin_read_events', personalAddress).events[0];
    assert.equal(turn.content.text, '@B助手 请复核');
    assert.equal(turn.room.delegated, true);
    assert.deepEqual(turn.room.mentions, ['B助手']);
    assert.ok(turn.room.history.some(m => m.text === '文档助手的意见'));
    assert.deepEqual(channel.invoke(roomHost, 'weixin_read_events', { account_id: 'training', window_id: room.route_key }).events, []);
    await drainAll();
    const bCount = sentB.length;
    const send = { account_id: 'other', conversation_id: turn.conversation_id, request_id: 'b-room-reply',
      reply_to: turn.event_id, room_assistant: 'B助手', content: { type: 'text', text: '已复核。' } };
    const receipt = channel.invoke(roomHost, 'weixin_send_message', send);
    assert.equal(channel.invoke(roomHost, 'weixin_send_message', send).delivery_id, receipt.delivery_id);
    await drainAll();
    assert.equal(sentA.at(-1), '【项目评审 · B助手】\n已复核。');
    assert.equal(sentB.length, bCount);
    assert.equal(channel.invoke(roomHost, 'weixin_delivery_status', { account_id: 'other', delivery_id: receipt.delivery_id }).state, 'accepted');
    assert.equal(managePersonalAssistant(settings, roomRow, channel.account('training'), {
      action: 'register_personal_assistant', name: 'A助手', route_key: 'personal-a'
    }).ok, true);
    channel.commitBatch('training', 'a-delegated', 'a-two', [{ ...message('a-two'), text: '@A助手 @B助手 都说说' }]);
    const aTurn = channel.invoke(roomHost, 'weixin_read_events', { account_id: 'training', window_id: 'personal-a' }).events.at(-1);
    const bTurn = channel.invoke(roomHost, 'weixin_read_events', personalAddress).events.at(-1);
    assert.deepEqual(aTurn.room.mentions, ['A助手']);
    assert.deepEqual(bTurn.room.mentions, ['B助手']);
    assert.deepEqual(aTurn.room.history, bTurn.room.history);
    assert.equal(managePersonalAssistant(settings, roomRow, channel.account('other'),
      { action: 'remove_personal_assistant', authorization_id }).ok, true);
    assert.throws(() => channel.invoke(roomHost, 'weixin_send_message', { ...send, request_id: 'revoked' }), /not_found/u);
  } finally { settings.close(); }
  channel.commitBatch('training', 'a-two', 'a-help', [{ ...message('a-help'), text: '群聊帮助' }]);
  await drainAll();
  const help=sentA.at(-1);
  for(const cmd of ['「AI能力」','「群成员」','「成员」','「工作台」','「继续」','「补看」','「协作状态」','@协作 @','5 分钟内','@小桥 看图片','@小桥 读文件','「拉人 称呼」','「改群名 新名称」','「解散群聊」','「确认解散」'])assert.ok(help.includes(cmd),cmd);
  assert.equal(help.split('\n\n').length,6);
  assert.ok(help.split('\n').every(line=>line.length<=22));
  assert.match(help,/【群主专用】[\s\S]*「确认解散」$/u);
  channel.commitBatch('training', 'a-help', 'a-members', [{ ...message('a-members'), text: '/group members' }]);
  await drainAll();
  assert.match(sentA.at(-1), /群主/u);
  assert.match(sentA.at(-1), /AI 助手 · @小桥.*@A助手/u);
  channel.commitBatch('training', 'a-members', 'a-5', [{ ...message('a5'), text: '改群名 终审会' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已将群聊改名为「终审会」/u);
  channel.commitBatch('training', 'a-5', 'a-6', [{ ...message('a6'), text: '解散群聊' }]);
  await drainAll();
  assert.match(sentA.at(-1), /回复「确认解散」/u);
  channel.commitBatch('training', 'a-6', 'a-7', [{ ...message('a7'), text: '确认解散' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已解散群聊「终审会」/u);
  assert.throws(() => channel.invoke(roomHost, 'weixin_send_message', {
    ...reply, request_id: 'late-answer', content: { type: 'text', text: '迟到回复' }
  }), /not_found/u);
});

test('房间内图片和文件由微信桥下载后零额度转给在场成员，AI 回复的图片同步全员', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-room-media-'));
  let fileReads=0;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('room-image')]);
  const file = join(directory, 'channel.sqlite');
  const channel = openChannel(file, {
    currentChat: true,
    fetchAttachment: async attachment => attachment.type === 'image' ? png : (++fileReads, Buffer.from('文件内容'))
  });
  channel.bind('training', 'bot-a', 'person-a');
  channel.bind('other', 'bot-b', 'person-b');
  const media = join(directory, 'media');
  await mkdir(media, { recursive: true });
  const host = { id: 'room-host', secret: secrets[0], accounts: ['training', 'other'], origins: [], allowProactive: true, mediaDirectory: media };
  const hosts = new Map([[host.id, host]]);
  t.after(async () => { channel.close(); await rm(directory, { recursive: true, force: true }); });
  const sentA = [];
  const sentB = [];
  const drainAll = async () => {
    await channel.drain('training', { send: async item => { sentA.push(item); return 'accepted'; } }, hosts);
    await channel.drain('other', { send: async item => { sentB.push(item); return 'accepted'; } }, hosts);
  };
  channel.commitBatch('training', '', 'a-1', [{ ...message('a1'), text: '称呼 老朱同志' }]);
  channel.commitBatch('other', '', 'b-1', [{ ...message('b1', 'person-b'), text: '称呼 猪猪侠' }]);
  const hostedGroup = newGroupFromHost(file, channel.account('training'), '评审');
  channel.commitBatch('training', 'a-1', 'a-3', [{ ...message('a3'), text: '拉人 猪猪侠' }]);
  channel.commitBatch('other', 'b-1', 'b-list', [
    { ...message('b-accept', 'person-b'), text: '进房 评审' },
    { ...message('b-list', 'person-b'), text: '线路' }
  ]);
  await drainAll();
  channel.commitBatch('other', 'b-list', 'b-2', [
    { ...message('b2', 'person-b'), text: '选 1' }
  ]);
  await drainAll();
  assert.throws(() => channel.invoke(host, 'weixin_read_events', {
    account_id: 'other', window_id: hostedGroup.route_key
  }), /not_found/u);
  sentA.length = 0; sentB.length = 0;
  const sharedAt=Date.now()+1;
  channel.commitBatch('training', 'a-3', 'a-4', [{ ...message('a4'),time:sharedAt, text: '', attachments: [
    { type: 'image', fullUrl: 'x', query: 'x' }, { type: 'file', name: '方案.txt', fullUrl: 'y', query: 'y' }] }]);
  assert.equal(await channel.relayRoomMedia('training'), 2);
  assert.equal(await channel.relayRoomMedia('training'), 0); // Already relayed, no duplicates.
  await drainAll();
  assert.equal(sentA.length, 0);
  const kinds = sentB.map(item => item.attachment?.type ?? 'text');
  assert.deepEqual(kinds.sort(), ['file', 'image', 'text']);
  assert.ok(sentB.find(item => item.attachment?.type === 'image').attachment.data.equals(png));
  assert.equal(sentB.find(item => item.attachment?.type === 'file').attachment.name, '方案.txt');
  channel.commitBatch('other','b-2','b-3',[{...message('no-picture','person-b'),time:sharedAt+1,text:'@小桥 看图'}]);
  const wrong = channel.groupQueueEvent(host, hostedGroup.room_id, 0);
  const sharedContext=await channel.roomImageContext(host,wrong);
  assert.match(sharedContext,/view_image/);
  assert.doesNotMatch(sharedContext,/方案.txt/);
  const lookup=new DatabaseSync(file);
  lookup.prepare("UPDATE deliveries SET state='failed' WHERE account_id='other' AND json_extract(body,'$.type')='image'").run();
  assert.match(await channel.roomImageContext(host,wrong), /重新发图/);
  lookup.close();
  channel.commitBatch('training','a-4','a-5',[{...message('image-question'),time:sharedAt+2,text:'@小桥 看图片'}]);
  const right = channel.groupQueueEvent(host,hostedGroup.room_id,wrong.seq);
  const context = await channel.roomImageContext(host,right);
  assert.match(context,/view_image/);
  assert.deepEqual(await readFile(JSON.parse(context.split('\n').at(-1))[0]),png);
  assert.doesNotMatch(context,/方案.txt/);
  channel.commitBatch('training','a-5','a-doc',[{...message('doc-question'),time:sharedAt+3,text:'@小桥 读文件'}]);
  const doc = channel.groupQueueEvent(host,hostedGroup.room_id,right.seq);
  const priorReads=fileReads;
  const [docContext,duplicate]=await Promise.all([channel.roomImageContext(host,doc),channel.roomImageContext(host,doc)]);
  assert.equal(duplicate,docContext);
  assert.equal(fileReads,priorReads+1);
  channel.commitBatch('other','b-3','b-file',[{...message('shared-file','person-b'),time:sharedAt+4,text:'@小桥 识别文件'}]);
  const sharedFile=channel.groupQueueEvent(host,hostedGroup.room_id,doc.seq);
  assert.match(await channel.roomImageContext(host,sharedFile),/文件内容/);
  const receiptDb=new DatabaseSync(file);
  receiptDb.prepare("UPDATE deliveries SET state='failed' WHERE account_id='other' AND json_extract(body,'$.type')='file'").run();
  receiptDb.close();
  assert.doesNotMatch(await channel.roomImageContext(host,sharedFile),/文件内容/);
  assert.match(docContext,/方案\.txt/);
  assert.doesNotMatch(docContext,/view_image/);
  assert.match(docContext,/文件内容/);
  channel.commitBatch('training','a-doc','a-6',[{...message('expired'),time:sharedAt+300001,text:'@小桥 识别图片'}]);
  assert.match(await channel.roomImageContext(host,channel.groupQueueEvent(host,hostedGroup.room_id,sharedFile.seq)),/重新发图/);
  assert.deepEqual(channel.invoke(host, 'weixin_read_events', { account_id: 'training' }).events, []);
});

test('desktop Queue resumes the registered personal cursor without replay and stops on unlink', async t => {
  const { registerQueue, watchDesktopQueues } = await load('adapters/conversation/desktop-queue.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-queue-'));
  const path = join(directory, 'channel.sqlite');
  const channel = openChannel(path, { currentChat: true, workspaceEnabled:true });
  channel.setArticleRelay(origin);
  const db = new DatabaseSync(path);
  const stop = new AbortController();
  let running;
  t.after(async () => {
    stop.abort(); await running; db.close(); channel.close();
    await rm(directory, { recursive: true, force: true });
  });
  channel.bind('training', 'bot-a', 'person-a');
  channel.setStatus('training', 'online');
  const target = { kind: 'codex-queue', sessionId: 'personal-id', name: 'Personal', command: 'test', workspace: directory };
  const args = { account_id: 'training', window_id: target.sessionId, window_title: target.name };
  registerQueue(db, channel.account('training'), target);
  channel.commitBatch('training', '', 'one', [message('1')]);
  const old = channel.invoke(training, 'weixin_read_events', args);
  channel.invoke(training, 'weixin_ack_events', { ...args, cursor: old.next_cursor });
  const seen = [], sent = [];
  const {desktopTitleReader}=await load('adapters/conversation/provider.mjs');
  const index=join(directory,'session_index.jsonl');
  await writeFile(index,JSON.stringify({id:target.sessionId,thread_name:'Personal'}));
  const mediaGrant={...training,mediaDirectory:directory};
  const mediaGrants=new Map([[training.id,mediaGrant]]);
  running = watchDesktopQueues({ directory, channel, grant: mediaGrant, signal: stop.signal,
    titleReader:t=>desktopTitleReader(t,directory),
    resolveTarget: async id => { assert.equal(id, target.sessionId); return target; },
    ask: async (to, text, options) => {
      if(text.startsWith('生成 HTML')) {
        assert.equal(text,'生成 HTML');
        assert.doesNotMatch(options.deliveryHint,/只返回|JSON|群聊|禁止/u);
        return '# 读物\n\n## 标题\n\n内容';
      }
      if(text.startsWith('生成 TXT')){
        const folder=options.deliveryHint.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0];
        await writeFile(join(directory,folder,'demo.txt'),'hello');
        return '文档已经整理好了。';
      }
      seen.push([to.sessionId, text]);
      options.onEvidence({model:'private-model',drawing:true,search:true});
      options.onGeneratedImage(generatedPng);
      options.onGeneratedImage(generatedPng);
      return 'QUEUE_TEST_OK';
    } });
  await delay(100);
  await writeFile(index,[{id:target.sessionId,thread_name:'Personal'},{id:target.sessionId,thread_name:'猪猪侠的微信聊天'},{id:'another',thread_name:'其他聊天'}].map(x=>JSON.stringify(x)).join('\n')+'\n{');
  const label=()=>db.prepare('SELECT label FROM chat_routes WHERE route_key=?').get(target.sessionId)?.label;
  for(let n=0;n<50&&label()!=='Codex · 猪猪侠的微信聊天';n++)await delay(100);
  assert.equal(label(),'Codex · 猪猪侠的微信聊天');
  assert.equal(db.prepare('SELECT title FROM codex_queue_routes WHERE route_key=?').get(target.sessionId).title,'猪猪侠的微信聊天');
  channel.commitBatch('training', 'one', 'two', [{ ...message('2'), text: 'second message' }]);
  for (let i = 0; i < 60 && !JSON.stringify(sent).includes('QUEUE_TEST_OK'); i++) {
    await delay(75);
    await channel.drain('training', { send: async item => { sent.push(item); return 'accepted'; } }, mediaGrants);
  }
  assert.deepEqual(seen, [[target.sessionId, 'second message']]);
  assert.match(JSON.stringify(sent), /QUEUE_TEST_OK/);
  assert.match(JSON.stringify(sent), /猪猪侠的微信聊天/);
  assert.equal(db.prepare('SELECT ack FROM route_subscriptions WHERE route_key=?').get(target.sessionId).ack, 2);
  assert.deepEqual(sent.filter(x=>x.attachment).map(x=>x.attachment.data),[generatedPng]);
  for(const [from,next,text,ext] of [['two','three','生成 TXT','txt'],['three','four','生成 HTML','html']]){
    channel.commitBatch('training',from,next,[{...message(next),text}]);
    for(let n=0;n<60&&!sent.some(x=>x.attachment?.name.endsWith(ext));n++){
      await delay(75);
      await channel.drain('training',{send:async i=>{sent.push(i);return 'accepted';}},mediaGrants);
    }
    assert.ok(sent.some(x=>x.attachment?.name.endsWith(ext)),JSON.stringify(sent.map(x=>x.body)));
  }
  const token=sent.map(x=>x.body).join(' ').match(/open\/([a-f0-9]{64})/u)?.[1];
  assert.ok(token);
  assert.deepEqual(channel.readRoomArticle(token),sent.find(x=>x.attachment?.name.endsWith('.html')).attachment.data);
  for(const [from,next,text] of [['four','five','AI能力'],['five','six','/capabilities'],['six','seven','助手能力']]){
    channel.commitBatch('training',from,next,[{...message(next),text}]);
    await channel.drain('training',{send:async i=>{sent.push(i);return 'accepted';}},mediaGrants);
    const report=sent.at(-1).body;
    assert.match(report,/个人线路 · AI能力/u);
    assert.match(report,/private-model/u);
    assert.match(report,/联网搜索/u);
    assert.match(report,/识别图片 · 生成图片/u);
    assert.match(report,/AI能力详情/u);
    assert.doesNotMatch(report,/实测|已受理|验证|暂无记录|登记/u);
  }
  for(const [from,next,text] of [['seven','eight','AI能力详情'],['eight','nine','/capabilities details']]){
    channel.commitBatch('training',from,next,[{...message(next),text}]);
    await channel.drain('training',{send:async i=>{sent.push(i);return 'accepted';}},mediaGrants);
    assert.match(sent.at(-1).body,/表格　Excel、CSV/u);
    assert.match(sent.at(-1).body,/生成 Excel 租车台账/u);
    assert.match(sent.at(-1).body,/生成 HTML 图文报告/u);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM group_ai_usage').get().n,0);
  db.prepare('DELETE FROM personal_routes WHERE route_key=?').run(target.sessionId);
  assert.equal(db.prepare('SELECT count(*) n FROM personal_ai_usage').get().n,0);
  assert.equal(channel.readRoomArticle(token),undefined);
  assert.equal(db.prepare('SELECT count(*) n FROM codex_queue_routes').get().n, 0);
});

const generatedPng=Buffer.from('89504e470d0a1a0a','hex');
test('生成图只取该窗口该轮完成的图片，拒绝其他路径、输入附件和混合轮次',async t=>{
  const {generatedTurnImages}=await load('adapters/conversation/provider.mjs');
  const home=await mkdtemp(join(tmpdir(),'wxbr-generated-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const session='11111111-2222-3333-4444-555555555555',id='exec-'+session;
  const dir=join(home,'generated_images',session);
  await mkdir(dir,{recursive:true});
  const savedPath=join(dir,id+'.png');
  await writeFile(savedPath,generatedPng);
  const image={type:'imageGeneration',id,savedPath,status:'completed'},user={type:'userMessage'};
  const read=(...items)=>generatedTurnImages(session,{status:'completed',items:[user,...items]},home);
  assert.deepEqual(read(image),[generatedPng]);
  assert.deepEqual(read({...image,savedPath:join(home,'other.png')},{...image,status:'failed'},{...image,type:'imageView'}),[]);
  assert.deepEqual(read(user,image),[]);
});
test('Codex 群聊队列接收群主和成员的点名，只回群一次，忽略普通消息',async t=>{
  const {registerGroupQueue,watchDesktopQueues}=await load('adapters/conversation/desktop-queue.mjs');
  const directory=await mkdtemp(join(tmpdir(),'wxbr-group-'));
  const file=join(directory,'channel.sqlite'),channel=openChannel(file,{currentChat:true});
  const db=new DatabaseSync(file), stop=new AbortController();
  const grant={...training,accounts:['training','other'],mediaDirectory:directory},sent=[],seen=[];
  let running;
  t.after(async()=>{stop.abort();await running;db.close();channel.close();await rm(directory,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  const owner=channel.account('training'),room=newGroupFromHost(file,owner,'开心农场');
  const target={kind:'codex-queue',sessionId:'dedicated-group-chat',command:'test',workspace:directory};
  registerGroupQueue(db,owner,room.room_id,target);
  db.prepare('INSERT INTO room_members VALUES (?,?,?,?)').run(room.room_id,'other','member',Date.now());
  db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(channel.account('other').epoch,room.route_key,room.name,Date.now());
  channel.commitBatch('training','','a',[{...message('a'),time:Date.now()+1,text:'@小桥 在吗亲'}]);
  channel.commitBatch('other','','b',[{...message('b','person-b'),text:'大家好'},{...message('c','person-b'),text:'@小桥 天气不好'}]);
  registerGroupQueue(db,owner,room.room_id,target);
  const {addTaskStatus}=await load('adapters/conversation/task-status.mjs');
  const snapshot=(id,epoch=channel.account(id).epoch,now=Date.now())=>{
    const c={name:room.route_key};
    addTaskStatus(db,id,epoch,[c],undefined,now);
    return c.taskStatus;
  };
  const observed=[];
  running=watchDesktopQueues({channel,grant,directory,signal:stop.signal,resolveTarget:async id=>{assert.equal(id,target.sessionId);return target;},
    ask:async(to,input,opts)=>{seen.push([input,opts.eventId]);opts.onQueued();if(seen.length===1){
      await delay(1150);
      observed.push(snapshot('training'),snapshot('other'));
      opts.onTaskSnapshot('test','running');
      await delay(1150);
      observed.push(snapshot('other'),snapshot('training','stale'),snapshot('training',owner.epoch,Date.now()+16000));
      opts.onGeneratedImage(generatedPng);opts.onGeneratedImage(generatedPng);}return '收到'+seen.length;}});
  for(let i=0;i<90 && seen.length<2;i++) await delay(100);
  assert.deepEqual(observed.map(r=>r?.state),['queued','queued','running',undefined,'unknown']);
  assert.equal(observed[2].hasQueue,true);
  assert.equal(typeof observed[2].startedAt,'number');
  assert.equal(JSON.stringify(observed).includes('在吗亲'),false);
  for(let i=0;i<30 && snapshot('other')?.state!=='idle';i++) await delay(100);
  assert.equal(snapshot('other').state,'idle');
  assert.equal(seen.length,2); assert.match(seen[0][0],/只读公开联网搜索/);assert.match(seen[0][0],/在吗亲/u);assert.match(seen[1][0],/天气不好/u);
  assert.ok(seen[0][1] && seen[0][1]!==seen[1][1]);
  for(const id of grant.accounts){
    const got=[],images=[];await channel.drain(id,{send:async item=>{if(item.attachment)images.push(item.attachment.data);else got.push(item.body);return 'accepted';}},new Map([[grant.id,grant]]));
    assert.deepEqual(images,[generatedPng]);assert.deepEqual(got.filter(x=>x.startsWith('【开心农场')),['【开心农场 · 小桥】\n收到1','【开心农场 · 小桥】\n收到2']);
  }
  assert.equal(db.prepare('SELECT cursor FROM codex_group_queues').get().cursor,3);
  stop.abort();
  await running;
  channel.commitBatch('other','b','c',[{...message('renew','person-b'),text:'@小桥 续绑期间的消息'}]);
  channel.bind('training','bot-new','person-a',undefined,{resume:true});
  const renewed=channel.account('training');
  assert.notEqual(renewed.epoch,owner.epoch);
  const queue=db.prepare('SELECT * FROM codex_group_queues').get();
  assert.equal(queue.epoch,renewed.epoch);
  assert.equal(queue.cursor,3);
  assert.equal(queue.window_id,target.sessionId);
  assert.equal(channel.groupQueueEvent(grant,room.room_id,queue.cursor).seq,4);
});
test('群聊助手生成 PDF 经原群分发，指定助手可复发，文件变更后拒发', async t => {
  const {registerGroupQueue,registerQueue, watchDesktopQueues} = await load('adapters/conversation/desktop-queue.mjs');
  const directory = await mkdtemp(join(tmpdir(),'wxbr-pdf-'));
  const file = join(directory,'channel.sqlite');
  const channel = openChannel(file,{currentChat:true,workspaceEnabled:true});
  const db = new DatabaseSync(file); let stop = new AbortController();
  const grant = {...training,accounts:['training','other'],mediaDirectory:directory}, sent = {training:[],other:[]}, seen=[];
  let running;
  t.after(async()=>{stop.abort();await running;db.close();channel.close();await rm(directory,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  const drain = async()=>{
    for (const id of grant.accounts) await channel.drain(id, {send:async item=>{
      sent[id].push(item.body); return 'accepted';
    }}, new Map([[grant.id,grant]]));
  };
  let i=0;
  const send=async(id,text)=>{
    const item={...message(String(++i),id==='training'?'person-a':'person-b'),time:Date.now()+i,text};
    channel.commitBatch(id,channel.account(id).cursor,String(i),[item]);
    await drain();return sent[id].at(-1);
  };
  const target = id=>({name:id,sessionId:id,kind:'codex-queue',command:'test',workspace:directory});
  for(const id of grant.accounts) {
    const key=id+'-private';
    registerQueue(db,channel.account(id),target(key));
    await channel.waitForEvents(grant,{account_id:id,window_id:key,window_title:key,wait_ms:10},AbortSignal.timeout(1000));
  }
  assert.match(await send('other','登记我的AI'),/切换/);
  const room = newGroupFromHost(file,channel.account('training'),'开心农场');
  registerGroupQueue(db,channel.account('training'),room.room_id,target('dedicated-group-chat'));
  await send('training','拉人 other'); await send('other','加群 开心农场');await send('other','线路');await send('other','选 1');
  await send('training','登记我的AI'); await send('training','登记我的AI 1 测试助手'); await send('training','确认登记AI');
  await send('other','登记我的AI'); await send('other','登记我的AI 1 待撤销'); await send('other','确认登记AI');
  await send('training','批准AI 待撤销');
  const pdf=process.env.WXBR_TEST_PDF ? await readFile(process.env.WXBR_TEST_PDF) : Buffer.from('%PDF-1.7 test');
  const files=[];
  running=start();
  function start(){return watchDesktopQueues({channel,grant,directory,signal:stop.signal,resolveTarget:async id=>target(id),
    ask:async(to,input,opts)=>{
      opts.onQueued();
      opts.onEvidence({model:'Gemini 4 Neon',search:true});
      seen.push(to.sessionId);
      if(input.includes('单文件 HTML 文章'))return JSON.stringify({title:'试算',sections:[{heading:'示例',text:'测试'}]});
      const match=input.match(/outputs\/wxbr-[a-f0-9]{64}/u);
      assert.ok(match);
      const path=join(directory,match[0],'报告.pdf');
      files.push(path);
      await writeFile(path,pdf);
      return '报告已完成。\nWXBR_FILE:报告.pdf';
    }});}
  const packets=()=>db.prepare("SELECT d.account_id,d.body,f.data FROM deliveries d JOIN delivery_files f USING(delivery_id) WHERE request_id LIKE 'room-file-%'").all();
  async function wait(ok){for(let i=0;i<100;i++){if(ok())return;await delay(100);}assert.fail('missing room attachment '+seen);}
  function enqueue(text){channel.commitBatch('training',channel.account('training').cursor,String(++i),[{...message(String(i)),time:Date.now()+i,text}]);}
  enqueue('@所有 生成一份PDF报告');
  await wait(()=>packets().length===6);
  assert.equal(seen.length,3);
  assert.equal(new Set(files).size,3);
  for(const id of grant.accounts)assert.equal(packets().filter(x=>x.account_id===id).length,3);
  for(const row of packets()){
    assert.deepEqual(JSON.parse(row.body),{type:'file',name:'报告.pdf'});
    assert.deepEqual(Buffer.from(row.data),pdf);
  }
  stop.abort();await running;stop=new AbortController();running=start();
  enqueue('@测试助手 把你做的pdf发给大家看看');
  await wait(()=>packets().length===8);
  for (const path of files) await writeFile(path,'%PDF-1.7 changed');
  enqueue('@测试助手 再发一次 PDF');
  await wait(()=>db.prepare("SELECT count(*) n FROM room_messages WHERE body LIKE '%原文件已变更%'").get().n);
  assert.equal(packets().length,8);
  assert.equal(seen.length,3);
  const received=[];
  for(const id of grant.accounts)await channel.drain(id,{send:async item=>{
    if(item.attachment)received.push([id,item.attachment.type,item.attachment.name,Buffer.from(item.attachment.data).equals(pdf)]);
    return 'accepted';
  }},new Map([[grant.id,grant]]));
  for(const id of grant.accounts)assert.ok(received.some(([account,type,name,ok])=>account===id && type==='file' && name==='报告.pdf' && ok));
  const report=await send('training','AI能力');
  for(const word of ['@小桥','@测试助手','Gemini 4 Neon','联网搜索','文件自动回传','生成图片','HTML 图文文章','交互式计算'])assert.ok(report.includes(word),JSON.stringify(report));
  assert.doesNotMatch(report,/实测|已受理|验证|暂无记录/);
  assert.match(await send('other','/capabilities'),/AI能力/);
  assert.match(await send('other','@小桥 AI能力'),/AI能力/);
  assert.equal(seen.length,3);
  const htmlFiles=()=>packets().filter(x=>JSON.parse(x.body).name==='试算.html');
  enqueue('@小桥 生成 HTML 文章');
  await wait(()=>htmlFiles().length===2);
  enqueue('@小桥 再发一次 HTML');
  await wait(()=>htmlFiles().length===4);
  const htmlPackets=htmlFiles();
  assert.equal(htmlPackets.length,4);
  assert.equal(new Set(htmlPackets.map(x=>x.account_id)).size,2);
  assert.equal(new Set(htmlPackets.map(x=>Buffer.from(x.data).toString())).size,1);
  assert.equal(seen.length,4);
  const raw = Buffer.from(htmlPackets[0].data);
  assert.equal(db.prepare('SELECT count(*) n FROM room_article_links').get().n,4);
  await drain(); // Offline attachments must not wait for a tunnel.
  assert.equal(db.prepare("SELECT count(*) n FROM deliveries WHERE request_id LIKE 'online-room-file-%' AND state='queued'").get().n,4);
  const origin='https://preview.example.test';
  assert.throws(()=>channel.setArticleRelay('http://unsafe.test'));
  channel.setArticleRelay(origin);
  for (const id of grant.accounts) await send(id,'继续');
  const urls=grant.accounts.map(id=>sent[id].find(body=>body?.includes(origin+'/open/'))?.split('\n').find(s=>s.startsWith(origin)));
  assert.ok(urls.every(Boolean),JSON.stringify(sent));
  assert.notEqual(...urls);
  const tokens=urls.map(url=>new URL(url).pathname.slice(6));
  for(const token of tokens)assert.deepEqual(channel.readRoomArticle(token),raw);
  const {createFormPublisher}=await load('adapters/conversation/forms.mjs');
  const {openStore}=await load('adapters/store.mjs');
  const store=openStore(':memory:');
  const {browser}=createFormPublisher({origin,secret:'example-key-for-local-test',store,bindings:[],readRoomArticle:channel.readRoomArticle});
  t.after(()=>{browser.close();store.close()});
  browser.listen(0,'127.0.0.1');await once(browser,'listening');
  const {request}=await import('node:http');
  const visit=(token,method='GET')=>new Promise((resolve,reject)=>{
    request({hostname:'127.0.0.1',port:browser.address().port,path:'/open/'+token,method,headers:{host:new URL(origin).host}},async res=>{
      const chunks=[]; for await (const chunk of res)chunks.push(chunk);
      resolve({status:res.statusCode,headers:new Headers(res.headers),bytes:Buffer.concat(chunks)});
    }).on('error',reject).end();
  });
  const response=await visit(tokens[0]);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-security-policy'),/sandbox allow-scripts/);
  assert.deepEqual(response.bytes,raw);
  assert.equal((await visit(tokens[1],'HEAD')).status,200);
  assert.equal((await visit('a'.repeat(64))).status,404);
  db.prepare('DELETE FROM room_members WHERE account_id=?').run('other');
  assert.equal((await visit(tokens[1])).status,404);
  assert.equal((await visit(tokens[0])).status,200);
  db.exec('UPDATE room_article_links SET expires=0');
  assert.equal((await visit(tokens[0])).status,404);
});

test('群聊迟到回复跨重启只查原回合，合并提醒，逐条投递并复核授权', async t => {
  const {registerGroupQueue,registerQueue, watchDesktopQueues} = await load('adapters/conversation/desktop-queue.mjs');
  const directory = await mkdtemp(join(tmpdir(),'wxbr-register-'));
  const file = join(directory,'channel.sqlite');
  const channel = openChannel(file,{currentChat:true});
  const db = new DatabaseSync(file); let stop = new AbortController();
  const grant = {...training,accounts:['training','other'],mediaDirectory:directory}, sent = {training:[],other:[]}, seen=[];
  let running;
  t.after(async()=>{stop.abort();await running;db.close();channel.close();await rm(directory,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  const drain = async()=>{
    for (const id of grant.accounts) await channel.drain(id, {send:async item=>{
      sent[id].push(item.body); return 'accepted';
    }}, new Map([[grant.id,grant]]));
  };
  let i=0;
  const send=async(id,text)=>{
    const item={...message(String(++i),id==='training'?'person-a':'person-b'),time:Date.now()+i,text};
    channel.commitBatch(id,channel.account(id).cursor,String(i),[item]);
    await drain();return sent[id].at(-1);
  };
  const target = id=>({name:id,sessionId:id,kind:'codex-queue',command:'test',workspace:directory});
  for(const id of grant.accounts) {
    const key=id+'-private';
    registerQueue(db,channel.account(id),target(key));
    await channel.waitForEvents(grant,{account_id:id,window_id:key,window_title:key,wait_ms:10},AbortSignal.timeout(1000));
  }
  assert.match(await send('other','登记我的AI'),/切换/);
  const room = newGroupFromHost(file,channel.account('training'),'开心农场');
  registerGroupQueue(db,channel.account('training'),room.room_id,target('dedicated-group-chat'));
  await send('training','拉人 other'); await send('other','加群 开心农场');await send('other','线路');await send('other','选 1');
  await send('training','登记我的AI'); await send('training','登记我的AI 1 测试助手'); await send('training','确认登记AI');
  await send('other','登记我的AI'); await send('other','登记我的AI 1 待撤销'); await send('other','确认登记AI');
  await send('training','批准AI 待撤销');
  await send('training','@所有 测试迟到');
  const originals=new Map(), ready=new Set();
  const start=()=>watchDesktopQueues({channel,grant,directory,signal:stop.signal,resolveTarget:async id=>target(id),
    latePollMs:10,reminderMs:0,ask:async(to,input,opts)=>{
      seen.push([to.sessionId,opts.recover]);
      if (!opts.recover) {
        originals.set(to.sessionId,opts.eventId);
        opts.onQueued();opts.onTurnState('waiting');
      } else {
        assert.equal(opts.eventId,originals.get(to.sessionId));
        assert.equal(input,'');
        if(ready.has(to.sessionId))return '原答案-'+to.sessionId;
      }
      throw Error('host_queue_unconfirmed');
    }});
  const count=()=>db.prepare('select count(*) n from codex_late_replies').get().n;
  async function until(ok){for(let j=0;j<80;j++){await delay(100);if(ok())return;}assert.fail(JSON.stringify(seen));}
  running=start();
  await until(()=>count()===3 && seen.filter(x=>x[1]).length>=3);
  stop.abort();await running;
  await drain();
  assert.equal(sent.training.filter(s=>s.includes('无需重发')).length,1);
  assert.equal(sent.other.filter(s=>s.includes('无需重发')).length,0);
  db.prepare('delete from room_personal_assistants where account_id=?').run('other');
  ready.add('other-private');ready.add('training-private');
  stop=new AbortController();running=start();
  await until(()=>count()===1);
  ready.add('dedicated-group-chat');
  await until(()=>count()===0);
  stop.abort();await running;
  assert.equal(seen.filter(x=>!x[1]).length,3);
  const answers=db.prepare("select sender,body from room_messages where body like '原答案-%' order by seq").all();
  assert.deepEqual(answers.map(x=>x.body),['原答案-training-private','原答案-dedicated-group-chat']);
  for (const id of grant.accounts) assert.equal(db.prepare("select count(*) n from deliveries where account_id=? and body like '%原答案-%'").get(id).n,2);
});

test('微信内登记个人 AI、审批、群聊点名与撤销，无工作台也可用', async t => {
  const {registerQueue, watchDesktopQueues} = await load('adapters/conversation/desktop-queue.mjs');
  const directory = await mkdtemp(join(tmpdir(),'wxbr-register-'));
  const file = join(directory,'channel.sqlite');
  const channel = openChannel(file,{currentChat:true});
  const db = new DatabaseSync(file), stop = new AbortController();
  const grant = {...training,accounts:['training','other'],mediaDirectory:directory}, sent = {training:[],other:[]}, seen=[];
  let running;
  t.after(async()=>{stop.abort();await running;db.close();channel.close();await rm(directory,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  let rejectPeer = false;
  const peerPackets=[];
  const drain = async()=>{ for (const id of grant.accounts) await channel.drain(id,{send:async item=>{if(rejectPeer && id==='training' && item.body.startsWith('【开心农场')) {peerPackets.push(item.body);return 'failed';}sent[id].push(item.body);return 'accepted';}},new Map([[grant.id,grant]])); };
  let i=0;
  const send=async(id,text)=>{
    const item={...message(String(++i),id==='training'?'person-a':'person-b'),time:Date.now()+i,text};
    channel.commitBatch(id,channel.account(id).cursor,String(i),[item]);
    await drain();return sent[id].at(-1);
  };
  const target = id=>({name:id,sessionId:id,kind:'codex-queue',command:'test',workspace:directory});
  for(const id of grant.accounts) {
    const key=id+'-private';
    registerQueue(db,channel.account(id),target(key));
    await channel.waitForEvents(grant,{account_id:id,window_id:key,window_title:key,wait_ms:10},AbortSignal.timeout(1000));
  }
  assert.match(await send('other','登记我的AI'),/切换/);
  const room = newGroupFromHost(file,channel.account('training'),'开心农场');
  await send('training','拉人 other'); await send('other','加群 开心农场');await send('other','线路');await send('other','选 1');
  const before=sent.other.length;
  assert.match(await send('training','登记我的AI'),/training-private/);
  assert.equal(sent.other.length,before);
  assert.match(await send('training','登记我的AI 1 老朱助手'),/公开到群里/);
  assert.equal(db.prepare('select count(*) n from room_personal_assistants').get().n,0);
  assert.match(await send('training','确认登记AI'),/已加入/);
  assert.match(await send('other','登记我的AI'),/other-private/);
  assert.match(await send('other','登记我的AI 1 小桥'),/不能叫小桥/);
  assert.match(await send('other','登记我的AI 1 猪猪助手'),/公开到群里/);
  assert.match(await send('other','确认登记AI'),/等待群主/);
  assert.match(sent.training.at(-1),/批准AI 猪猪助手/);
  assert.match(await send('other','批准AI 猪猪助手'),/只有群主/);
  assert.match(await send('training','批准AI 猪猪助手'),/已批准/);
  assert.match(await send('other','群成员'),/@猪猪助手/);
  await send('training','@猪猪助手 你好');
  running=watchDesktopQueues({channel,grant,directory,signal:stop.signal,resolveTarget:async id=>target(id),
    collaborationWaitMs:2500,
    ask:async(to,input,opts)=>{seen.push([to.sessionId,input]);
      if (input.includes('你是协作助手')) {
        if (input.includes('超时用例') && to.sessionId==='other-private') { opts.onQueued();return new Promise(()=>{}); }
        return '草稿-'+to.sessionId;
      }
      opts.onQueued();
      if(input.includes('你主持本轮协作') && input.includes('汇总失败演练'))throw Error('host_turn_failed');
      if(input.includes('你主持本轮协作'))return '最终方案';
      if(seen.length===1)opts.onGeneratedImage(generatedPng);return '大家好';}});
  for(let j=0;j<35 && !sent.other.at(-1)?.includes('大家好');j++){await delay(100);await drain();}
  assert.equal(seen.length,1);assert.equal(seen[0][0],'other-private');assert.equal(db.prepare("SELECT count(DISTINCT account_id) n FROM deliveries WHERE request_id LIKE 'room-image-%' AND state='accepted'").get().n,2);
  assert.match(seen[0][1],/允许使用宿主提供的只读公开联网搜索和天气工具/);
  assert.match(seen[0][1],/禁止访问或引用个人聊天和私有文件/);
  assert.doesNotMatch(seen[0][1],/不执行工具操作/);
  assert.match(seen[0][1],/开心农场/);assert.doesNotMatch(seen[0][1],/确认登记AI/);
  for(const id of grant.accounts) assert.equal(sent[id].at(-1),'【开心农场 · 猪猪助手】\n大家好');
  const {registerGroupQueue}=await load('adapters/conversation/desktop-queue.mjs');
  registerGroupQueue(db,channel.account('training'),room.room_id,target('dedicated-group-chat'));
  rejectPeer=true;
  await send('other','@ 所有 @猪猪助手 @小桥 在吗');
  for(let j=0;j<55 && seen.length<4;j++){await delay(100);await drain();}
  assert.deepEqual(seen.slice(1).map(x=>x[0]).sort(),['dedicated-group-chat','other-private','training-private']);
  await delay(120);await drain();
  assert.equal(peerPackets.length,1);
  for(const who of ['小桥','猪猪助手','老朱助手'])assert.ok(peerPackets[0].includes('【开心农场 · '+who+'】'));
  assert.equal(sent.other.filter(x=>x.includes('有 AI 回复未送达')).length,1);
  rejectPeer=false;
  const missed=await send('training','补看');
  for(const who of ['小桥','猪猪助手','老朱助手'])assert.ok(missed.includes('【开心农场 · '+who+'】'));
  assert.match(await send('training','补看'),/暂无/);
  const shared=await send('other','群聊记录');
  assert.equal(await send('training','群聊记录'),shared);
  for(const who of ['小桥','猪猪助手','老朱助手'])assert.ok(shared.includes('【'+who+'】大家好'));
  assert.match(await send('other','@协作'),/小桥统一回复/);
  for (const question of ['@ 协作 降低成本','@collab 超时用例']) {
    const before=seen.length;
    await send('other',question);
    for(let n=0;n<100 && seen.length<before+3;n++){await delay(75);await drain();}
    await drain();
    assert.equal(seen.length,before+3);
    const [session,prompt]=seen.at(-1);
    assert.equal(session,'dedicated-group-chat');
    assert.match(prompt,/草稿-training-private/);
    if(question.includes('超时')) assert.doesNotMatch(prompt,/草稿-other-private/);
    else assert.match(prompt,/草稿-other-private/);
    for(const id of grant.accounts) {
      const body=sent[id].at(-1);
      assert.match(body,/本轮分工\n小桥 · 主持讨论/);
      assert.match(body,/协作汇总\n最终方案/);
      for(const [key,input] of seen.slice(before,before+2)){
        const name=key==='training-private'?'老朱助手':'猪猪助手';
        const role=input.split('你是协作助手「'+name+'」。')[1].split('。')[0];
        assert.ok(body.includes(name+' · '+role+'（'));
      }
      assert.match(body,/最终方案/);
      if(question.includes('超时')) assert.match(body,/猪猪助手.*已入队，等待超时/);
      assert.ok(!sent[id].some(s=>s?.includes('草稿-')));
    }
  }
  const count=seen.length;
  assert.match(await send('other','@协作 @不存在 问题'),/已批准/);
  const start=await send('other','@协作 @老朱助手 汇总失败演练');
  assert.match(start,/协作开始/);
  assert.doesNotMatch(start,/猪猪助手/);
  for(let n=0;n<55 && !sent.other.at(-1).includes('未经小桥汇总');n++){await delay(75);await drain();}
  assert.equal(seen.length,count+2);
  assert.match(sent.other.at(-1),/模型执行失败[\s\S]*草稿-training-private/);
  assert.doesNotMatch(sent.other.at(-1),/草稿-other-private/);
  const prior=sent.training.length;
  assert.match(await send('other','协作状态'),/汇总失败/);
  assert.equal(sent.training.length,prior);
  assert.match(await send('other','撤销AI 猪猪助手'),/已撤销/);
  assert.doesNotMatch(await send('training','群成员'),/@猪猪助手/);
});
test('群聊全体点名与 Markdown 只读预览', async t => {
  const {roomMentions}=await load('core/chat-commands.mjs');
  const {groupDocument}=await load('core/group-document.mjs');
  for(const text of ['@ 所有 chatgpt6.3 更新了什么？','＠　所有，读图','@  all help','@所有 读文件','＠所有，看图片','@all @A read this file'])
    assert.deepEqual(roomMentions(text,['A','B']),['小桥','A','B']);
  assert.deepEqual(roomMentions('＠ 协作 @所有 读图',['A']),['小桥']);
  assert.deepEqual(roomMentions('@协作社 你好',['A']),[]);
  assert.deepEqual(roomMentions('@ 严小M 为什么',['严小M']),['严小M']);
  assert.deepEqual(roomMentions('a@ 所有 你好',['A']),[]);
  assert.deepEqual(roomMentions('@所有人类 你好',['A']),[]);
  const dir=await mkdtemp(join(tmpdir(),'wxbr-md-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'计划.md');
  await writeFile(path,'# 项目计划\n正文'.repeat(1000));
  const preview=await groupDocument([path]);
  assert.match(preview,/# 项目计划/);
  assert.match(preview,/"truncated":true/);
  assert.ok(!preview.includes(dir));
});


for (const packetLimit of [undefined,3]) test('群消息拒收后保留原文，重启不重投，换上下文恢复 '+(packetLimit??'默认不限量'),async t=>{
  const dir=await mkdtemp(join(tmpdir(),'wxbr-budget-'));
  const file=join(dir,'channel.sqlite');
  const open=()=>openChannel(file,{currentChat:true,packetLimit});
  let ch=open();
  const db=new DatabaseSync(file);
  t.after(async()=>{db.close();ch.close();await rm(dir,{recursive:true,force:true});});
  ch.bind('training','bot-a','person-a');ch.bind('other','bot-b','person-b');
  const room=newGroupFromHost(file,ch.account('training'),'额度测试');
  db.prepare('INSERT INTO room_members VALUES (?,?,?,?)').run(room.room_id,'other','member',Date.now());
  db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(ch.account('other').epoch,room.route_key,room.name,Date.now());
  let i=0;
  function send(id,text){
    const m=message(String(++i),id==='other'?'person-b':'person-a');
    ch.commitBatch(id,ch.account(id).cursor,String(i),[{...m,time:Date.now()+100,text}]);
  }
  const sent=[];
  const drain=(reject=false)=>ch.drain('other',{send:async item=>{
    sent.push(item.body);if(reject){item.onRejected(packetLimit ? -2 : '0_-2');return 'failed';}return 'accepted';
  }},new Map());
  send('other','在吗');
  if (!packetLimit) {
    for (let n=1;n<=15;n++) send('training','直接投递'+n);
    await drain();
    assert.equal(sent.length,15);
    assert.doesNotMatch(sent.join(''),/连续接收上限|预计还可接收/);
    sent.length=0;
    send('other','下一轮');
  }
  for(let n=1;n<=5;n++)send('training','测试'+n);
  await drain();
  if(packetLimit){
    assert.equal(sent.length,3);assert.match(sent[1],/继续/);assert.match(sent[2],/上限/);
    ch.close();ch=open();await drain();assert.equal(sent.length,3);
    send('other','继续');await drain();
  }
  assert.equal(sent.length,5);
  assert.match(sent.at(-1),/测试5/);
  assert.equal(db.prepare("SELECT count(*) n FROM room_messages WHERE body='继续'").get().n,0);
  send('other','新轮次');send('training','遭拒');send('training','暂存');
  await drain(true);assert.equal(sent.length,6);
  // Even a legacy timer that is already due must not trigger a send after upgrade.
  db.exec(`CREATE TABLE IF NOT EXISTS room_retry (epoch TEXT,reply TEXT,attempts INTEGER,due INTEGER,PRIMARY KEY(epoch,reply));
    INSERT OR REPLACE INTO room_retry SELECT epoch,reply,0,1 FROM deliveries WHERE reconciliation='room_rejected_-2'`);
  ch.close();ch=open();
  await drain();await drain();assert.equal(sent.length,6);
  send('other',packetLimit ? '继续' : '我回来了');await drain();
  assert.equal(sent.filter(x=>x.includes('暂存')).length,1);
  assert.deepEqual(sent.slice(6),[sent[5],sent.find(x=>x.includes('暂存'))]);
  assert.match(sent[5],/遭拒/);
  await drain();assert.equal(sent.length,8);
});
test('入队确认前暂时断开只重试一次，提交后只查询原回合',async()=>{
  const {reliableAsk}=await load('adapters/conversation/group-delivery.mjs');
  for(const dispatch of [false,true]){
    let calls=0;
    const value=await reliableAsk(async(_t,_i,o)=>{
      if(!calls++){if(dispatch)o.onDispatch();throw Error('host_disconnected');}
      assert.equal(o.recover,dispatch);return 'ok';
    },{},'test',{});
    assert.equal(value,'ok');assert.equal(calls,2);
  }
});
test('群转发用最新凭据，拒收后成员发言私下补看，不重复发送',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'wxbr-missed-'));
  const file=join(dir,'channel.sqlite'), channel=openChannel(file,{currentChat:true});
  const db=new DatabaseSync(file);
  t.after(async()=>{db.close();channel.close();await rm(dir,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  const room=newGroupFromHost(file,channel.account('training'),'联调');
  db.prepare('INSERT INTO room_members VALUES (?,?,?,?)').run(room.room_id,'other','member',Date.now());
  db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(channel.account('other').epoch,room.route_key,room.name,Date.now());
  let i=0;
  function send(id,text) {
    const m=message(String(++i),id==='other'?'person-b':'person-a');
    channel.commitBatch(id,channel.account(id).cursor,String(i),[{...m,time:Date.now()+100,text}]);
    return m.token;
  }
  const sent=[];
  const drain=state=>channel.drain('other',{send:async item=>{sent.push(item);return state;}},new Map());
  send('other','你好');send('training','消息一');
  const latest=send('other','继续');
  await drain('failed');
  assert.equal(sent.at(-1).token,latest);
  send('training','消息二');await drain('unknown');
  const token=send('other','在吗');
  await drain('accepted');
  assert.equal(sent.at(-1).token,token);
  assert.match(sent.at(-1).body,/漏发消息.*\n.*消息一/u);
  assert.doesNotMatch(sent.at(-1).body,/消息二/u);
  send('other','补看');await drain('accepted');
  assert.match(sent.at(-1).body,/暂无/u);
  send('training','消息三');await drain('failed');
  send('other','补看');await drain('accepted');
  assert.match(sent.at(-1).body,/消息三/u);
  for (const tag of ['甲','乙','丙']) send('training',tag.repeat(620));
  await drain('failed');
  const start=sent.length;
  send('other','我没看到');await drain('accepted');
  const packets=sent.slice(start).map(item=>item.body);
  assert.equal(packets.length,3);
  for(const tag of ['甲','乙','丙'])assert.equal(packets.filter(body=>body.includes(tag.repeat(620))).length,1);
  send('other','补看');await drain('accepted');
  assert.match(sent.at(-1).body,/暂无/u);
});

test('群成员回群收取图文、文件与 AI 回复，附件拒收等新来信，退群后不补发',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'wxbr-all-'));
  const file=join(dir,'channel.sqlite');
  const channel=openChannel(file,{currentChat:true,fetchAttachment:async a=>a.type==='file'?Buffer.from('text'):Buffer.from('89504e470d0a1a0a','hex')});
  const db=new DatabaseSync(file);
  t.after(async()=>{db.close();channel.close();await rm(dir,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a'); channel.bind('other','bot-b','person-b');
  const room=newGroupFromHost(file,channel.account('training'),'同步');
  const epoch=channel.account('other').epoch;
  const joinRoom=()=>db.prepare('INSERT INTO room_members VALUES (?,?,?,?)').run(room.room_id,'other','member',Date.now());
  joinRoom();
  function focus(route){ db.prepare('INSERT OR REPLACE INTO active_windows VALUES (?,?,?,?)').run(epoch,route,route,Date.now()); }
  focus(room.route_key);
  channel.commitBatch('other','','1',[{...message('b','person-b'),time:Date.now()}]);
  focus('private');
  channel.commitBatch('training','','1',[{...message('a'),text:'@小桥 看图片',time:Date.now(),attachments:[{type:'image',name:'image'},{type:'file',name:'test.md'}]}]);
  const grant={...training,accounts:['training','other']};
  const turn=channel.groupQueueEvent(grant,room.room_id,0);
  channel.invoke(grant,'weixin_send_message',{account_id:'training',conversation_id:turn.conversation_id,request_id:'ai-answer',reply_to:turn.event_id,room_assistant:'小桥',content:{type:'text',text:'回复内容'}});
  assert.equal(await channel.relayRoomMedia('training'),2);
  const seen=[];
  let reject=true;
  const drain=()=>channel.drain('other',{send:async item=>{
    seen.push(item.attachment?.type??item.body);
    if(reject&&item.attachment?.type==='file'){item.onRejected('-2');return 'failed';}
    return 'accepted';
  }},new Map());
  await drain();assert.deepEqual(seen,[]);
  focus(room.route_key);await drain();
  assert.equal(seen.length,4);assert.match(seen[0],/看图片/);assert.match(seen[1],/回复内容/);
  assert.deepEqual(seen.slice(2),['image','file']);
  reject=false;await drain();assert.equal(seen.length,4);
  channel.commitBatch('other','1','2',[{...message('b2','person-b'),time:Date.now(),text:'继续'}]);
  await drain();assert.deepEqual(seen.slice(4),['file']);
  focus('private');
  channel.commitBatch('training','1','2',[{...message('a2'),text:'仅限原成员'}]);
  db.prepare('DELETE FROM room_members WHERE account_id=?').run('other');
  joinRoom();focus(room.route_key);await drain();assert.equal(seen.length,5);
});
test('Excel 群文件提取工作表、数值和公式，损坏文件明确提示',async t=>{
  const {homedir}=await import('node:os');
  const py=join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies','python','python.exe');
  const dir=await mkdtemp(join(tmpdir(),'wxbr-workbook-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'test.xlsx');
  const make=spawnSync(py,['-I','-X','utf8','-c',"import openpyxl,sys; w=openpyxl.Workbook(); w.active.title='数据'; w.active.append([5,6,'=A1*B1']); w.create_sheet('汇总'); w.save(sys.argv[1])",path],{windowsHide:true});
  if(make.error?.code==='ENOENT')return t.skip('Codex Python runtime unavailable');
  assert.equal(make.status,0);
  const {groupDocument}=await load('core/group-document.mjs');
  const preview=await groupDocument([path]);
  assert.match(preview,/数据、汇总/);assert.match(preview,/A1:5.*B1:6.*C1:=A1\*B1/);
  await writeFile(path,'broken');assert.match(await groupDocument([path]),/Excel 解析失败/);
});

test('0.3.3 原投递超时、用户确认补发与迟到回执分别对账', async t=>{
  const channel=openChannel(':memory:');
  t.after(()=>channel.close());
  channel.bind('training','bot-a','person-a');
  channel.commitBatch('training','','c1',[message('1')]);
  const {events:[first]}=channel.invoke(training,'weixin_read_events',{account_id:'training'});
  const scope={account_id:'training',conversation_id:first.conversation_id};
  const send=()=>channel.invoke(training,'weixin_send_message',{...scope,request_id:'first',reply_to:first.event_id,content:{type:'text',text:'Report'}});
  const original=send(), writes=[];
  const again={...scope,resend_of:original.delivery_id,confirmation_id:'clicked-once'};
  const resend=(args=again,h=training)=>channel.invoke(h,'weixin_resend_message',args);
  const status=id=>channel.invoke(training,'weixin_delivery_status',{account_id:'training',delivery_id:id});
  assert.throws(()=>resend(),/delivery_not_ready/);
  const transport={send:async x=>{writes.push(x.id);return writes.length===1?'unknown':'accepted'},lookup:async()=>undefined};
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await channel.drain('training',transport,grants);
  assert.equal(send().delivery_id,original.delivery_id);
  assert.match(send().warning,/重复|duplicate/);
  assert.throws(()=>resend({...again,conversation_id:'wrong'}),/invalid_arguments/);
  assert.throws(()=>resend(again,{...training,id:'different'}),/not_found/);
  const retry=resend();
  assert.equal(retry.resend_of,original.delivery_id);
  assert.notEqual(retry.request_id,original.request_id);
  assert.equal(resend().delivery_id,retry.delivery_id);
  assert.throws(()=>resend({...again,confirmation_id:'other'}),/check_latest_delivery/);
  await channel.drain('training',transport,grants);
  assert.equal(status(retry.delivery_id).state,'accepted');
  assert.equal(status(original.delivery_id).state,'unknown');
  t.mock.timers.tick(31000);
  await channel.drain('training',{...transport,lookup:async id=>id===original.delivery_id?'accepted':undefined},grants);
  assert.deepEqual(status(original.delivery_id).attempts.map(a=>a.state),['accepted','accepted']);
  const {validSuccess,validArguments}=await load('core/tools.mjs');
  assert.ok(validArguments('weixin_resend_message',again));
  assert.ok(validSuccess('weixin_resend_message',resend()));
  assert.deepEqual(writes,[original.delivery_id,retry.delivery_id]);
  channel.setStatus('training','expired');
  assert.throws(()=>resend(),/not_found/);
});

test('0.3.3 文件兜底、原件变更和权限撤销时禁止补发',async t=>{
  const mediaDirectory=await mkdtemp(join(tmpdir(),'wxbr-resend-'));
  const host={...training,mediaDirectory},saved=[];
  const channel=openChannel(':memory:',{workspaceEnabled:true,saveOutput:async({source,active})=>{
    assert.ok(active());await source.copyTo({writeFile:async b=>saved.push(b.toString())});return {name:source.name};
  }});
  t.after(async()=>{channel.close();await rm(mediaDirectory,{recursive:true,force:true})});
  channel.bind('training','bot-a','person-a');
  channel.commitBatch('training','','c1',[message('1')]);
  const path=join(mediaDirectory,'outgoing','result.txt');
  await mkdir(join(mediaDirectory,'outgoing'));await writeFile(path,'original');
  const scope={account_id:'training',conversation_id:channel.account('training').conversation};
  const original=channel.invoke(host,'weixin_send_message',{...scope,request_id:'file',notification_type:'completion',content:{type:'file',name:'result.txt'}});
  let sends=0;
  const transport={send:async()=>{sends++;return 'unknown'}};
  const allow=new Map([[host.id,host]]);
  await channel.drain('training',transport,allow);
  await channel.drain('training',transport,allow);
  const check=()=>channel.invoke(host,'weixin_delivery_status',{account_id:'training',delivery_id:original.delivery_id});
  assert.equal(check().my_files,'result.txt');
  assert.equal(check().reconciliation,'unsupported');
  assert.deepEqual(saved,['original']);
  const resend=(h=host)=>channel.invoke(h,'weixin_resend_message',{...scope,resend_of:original.delivery_id,confirmation_id:'go'});
  assert.throws(()=>resend({...host,allowProactive:false}),/reply_required/);
  await writeFile(path,'changed');
  assert.throws(()=>resend(),/attachment_unavailable/);
  await writeFile(path,'original');const copy=resend();
  await rm(path);
  await channel.drain('training',transport,allow);
  assert.equal(sends,1);
  assert.equal(check().attempts.find(a=>a.delivery_id===copy.delivery_id).state,'failed');
});

test('0.3.3 微信投递记录与同编号重复确认不会重跑任务或重复入队',async t=>{
  const host={...training,id:'local'}, local=new Map([['local',host]]);
  const channel=openChannel(':memory:',{currentChat:true,notificationGrants:local});
  t.after(()=>channel.close());
  channel.bind('training','bot-a','person-a');
  channel.commitBatch('training','','a',[message('1')]);
  const {events:[first]}=channel.invoke(host,'weixin_read_events',{account_id:'training'});
  const receipt=channel.invoke(host,'weixin_send_message',{account_id:'training',conversation_id:first.conversation_id,
    request_id:'report',reply_to:first.event_id,content:{type:'text',text:'original report'}});
  const log=[];
  const drain=()=>channel.drain('training',{send:async x=>{log.push(x.body);return log.length===1?'unknown':'accepted'}},local);
  await drain();
  const code=receipt.delivery_id.slice(0,8);
  channel.commitBatch('training','a','b',[{...message('2'),text:'投递记录'}]);
  await drain();
  assert.ok(log.some(s=>s.includes(code)&&s.includes('original report')));
  channel.commitBatch('training','b','c',['3','4'].map(id=>({...message(id),text:'补发 '+code})));
  await drain();
  assert.equal(log.filter(s=>s==='original report').length,2);
  const result=channel.invoke(host,'weixin_delivery_status',{account_id:'training',delivery_id:receipt.delivery_id});
  assert.equal(result.attempts.length,2);
  assert.equal(result.attempts[1].source,'wechat');
});

test('proactive rejection persists across restart, waits for fresh personal context and retries once', async t => {
  const dir=await mkdtemp(join(tmpdir(),'wxbr-notify-'));
  const file=join(dir,'test.sqlite');
  let ch=openChannel(file);
  t.after(async()=>{ch.close();await rm(dir,{recursive:true,force:true});});
  ch.bind('training','bot-a','person-a');
  ch.commitBatch('training','','c1',[message('1')]);
  const invoke=(name,args={})=>ch.invoke(training,name,{account_id:'training',...args});
  const {conversation_id}=invoke('weixin_read_events').events[0];
  const {delivery_id}=invoke('weixin_send_message',{conversation_id,request_id:'notify',content:{type:'text',text:'report'}});
  const status=()=>invoke('weixin_delivery_status',{delivery_id});
  const {notificationProfile,readNotifications}=await import('./notifications.mjs');
  const reader=new DatabaseSync(file);
  const epoch=ch.account('training').epoch;
  const info=()=>notificationProfile(reader,'training',epoch);
  const writes=[];
  const drain=()=>ch.drain('training',{send:async item=>{
    writes.push([item.id,item.token]);
    if(writes.length===1){item.onRejected('0_-2');return 'failed';}
    return 'accepted';
  }},grants);
  await drain();
  assert.equal(status().state,'queued');
  assert.equal(status().last_notification_error.code,'0_-2');
  assert.equal(info().pendingResend,1);
  assert.ok(info().unreadThrough);
  readNotifications(reader,'training',epoch,info().unreadThrough);
  assert.equal(info().unreadThrough,0);
  assert.equal(info().pendingResend,1);
  ch.close();ch=openChannel(file);
  await drain();
  ch.commitBatch('training','c1','c2',[{...message('2'),token:'opaque-1'}]);
  await drain();
  assert.equal(writes.length,1);
  ch.commitBatch('training','c2','c3',[message('3')]);
  await drain();await drain();
  assert.equal(info().pendingResend,0);
  assert.equal(info().unreadThrough,0);
  reader.close();
  assert.deepEqual(writes,[[delivery_id,'opaque-1'],[delivery_id,'opaque-3']]);
  assert.equal(status().state,'accepted');
  assert.equal(status().last_notification_error.code,'0_-2');
});

test('ninth personal packet carries one reminder across restart, new messages reset it', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'wxbr-ninth-'));
  const file=join(dir,'test.sqlite');
  let ch=openChannel(file,{language:'zh-CN'});
  t.after(async()=>{ch.close();await rm(dir,{recursive:true,force:true});});
  ch.bind('training','bot-a','person-a');
  ch.commitBatch('training','','c1',[message('1')]);
  const invoke=(name,args={})=>ch.invoke(training,name,{account_id:'training',...args});
  const first=invoke('weixin_read_events').events[0];
  const sent=[];
  const push=async(i,reply=false,text='hello')=>{
    invoke('weixin_send_message',{conversation_id:first.conversation_id,request_id:'msg-'+i,
      ...(reply?{reply_to:first.event_id}:{}),content:{type:'text',text}});
    await ch.drain('training',{send:async item=>{sent.push(item.body);return 'accepted';}},grants);
  };
  for(let i=1;i<=8;i++)await push(i,i%2===0);
  ch.close();ch=openChannel(file,{language:'zh-CN'});
  await push(9);await push(10);
  assert.equal(sent.length,10);
  assert.deepEqual(sent.map((x,i)=>x.includes('任意字符')?i+1:0).filter(Boolean),[9]);
  ch.commitBatch('training','c1','c2',[message('2')]);
  await push('late',true);
  assert.equal(sent.pop(),'hello');
  for(let i=11;i<=18;i++)await push(i);
  await push(19,false,'a'.repeat(4000));
  await push(20);await push(21);
  assert.equal(sent[18].length,4000);
  assert.deepEqual(sent.map((x,i)=>x.includes('任意字符')?i+1:0).filter(Boolean),[9,20]);
});
test('保留个人线路在离线后可选，重连只取本线路消息，停掉后取消保留', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'retained-line-'));
  const file = join(dir, 'channel.sqlite');
  const channel = openChannel(file, { currentChat: true });
  channel.bind('training', 'bot-a', 'person-a');
  const db = new DatabaseSync(file);
  t.after(async () => { db.close(); channel.close(); await rm(dir, {recursive:true, force:true}); });
  const wait = id => channel.waitForEvents(training, {account_id:'training', window_id:id, window_title:id, wait_ms:15},AbortSignal.timeout(15000));
  await wait('Main');
  await wait('Cloud');
  db.exec("INSERT INTO retained_personal_routes SELECT epoch,route_key FROM chat_routes WHERE route_key='Cloud'; UPDATE chat_routes SET expires_at=0 WHERE route_key='Cloud'");
  const sent = [];
  let cursor = '';
  async function send(text) {
    const next = crypto.randomUUID();
    channel.commitBatch('training',cursor,next,[{...message(next),text}]);
    cursor = next;
    await channel.drain('training',{send: async item=>{sent.push(item.body);return 'accepted';}},grants);
    return sent.at(-1);
  }
  const lines = await send('线路');
  assert.match(lines,/Cloud（离线）/u);
  assert.match(lines,/Main（个人）（当前）/u);
  assert.match(await send('选 1'),/离线/u);
  await wait('Main');
  await send('消息仅给原线路');
  assert.equal((await wait('Main')).events.length,0);
  const read = await wait('Cloud');
  assert.equal(read.events.at(-1).content.text,'消息仅给原线路');
  assert.doesNotMatch(await send('线路'),/Cloud（离线）/u);
  await send('停掉 1');
  assert.equal(db.prepare('SELECT count(*) n FROM retained_personal_routes').get().n,0);
  assert.doesNotMatch(await send('线路'),/Cloud/u);
});

for(const direct of [false,true]) test('Dot '+(direct?'direct wait':'wake dispatch')+' on authorized direct and all room mentions and reconciles the original room',async t=>{
  const {installWake,enableWake,dispatch}=await load('core/dot-wake.mjs');
  const {take,answer,receipt,reconcileReplies}=await load('core/dot-slack.mjs');
  const dir=await mkdtemp(join(tmpdir(),'dot-room-')),file=join(dir,'channel.sqlite');
  const channel=openChannel(file,{currentChat:true}),db=new DatabaseSync(file);
  t.after(async()=>{db.close();channel.close();await rm(dir,{recursive:true,force:true});});
  const cfg={account:'training',key:'Cloud'},host={...training,id:'local'};
  channel.bind('training','bot-a','person-a');
  await channel.waitForEvents(host,{account_id:'training',window_id:'Cloud',window_title:'Cloud',wait_ms:10},AbortSignal.timeout(2500));
  db.exec("INSERT INTO retained_personal_routes SELECT epoch,route_key FROM chat_routes WHERE route_key='Cloud'");
  installWake(db);assert.equal(enableWake(db,cfg.account,cfg.key),1);
  const actor=channel.account('training'),room=db.prepare('SELECT * FROM rooms WHERE room_id=?').get(newGroupFromHost(file,actor,'讨论').room_id);
  assert.ok(managePersonalAssistant(db,room,actor,{action:'register_personal_assistant',name:'Dot',route_key:'Cloud'}).ok);
  const push=text=>{
    const next=crypto.randomUUID();
    channel.commitBatch('training',channel.account('training').cursor,next,[{...message(next),time:Date.now(),text}]);
  };
  const {nextDirect}=await load('core/dot-direct.mjs');
  if(direct)Object.assign(cfg,{direct:true,directEpoch:actor.epoch,afterSeq:db.prepare("select max(seq) n from events").get().n??0});
  const signals=[],drain=()=>channel.drain('training',{send:async item=>{signals.push(item.body);return 'accepted';}},new Map([[host.id,host]]));
  push('普通消息');push('@小桥 在吗');
  if(direct)assert.equal(nextDirect(db,cfg),undefined);
  else assert.equal(await dispatch(db,async()=>{}),false);
  async function wake(question='@Dot 只回复 123'){
    push(question);
    if(direct){
      const {nonce}=nextDirect(db,cfg);
      assert.equal(db.prepare('select attempts from wake_outbox where nonce=?').get(nonce).attempts,0);
      return nonce;
    }
    let signal;
    assert.ok(await dispatch(db,async s=>{signal=s;}));
    assert.match(signal,/^WXBR-DOT-WAKE [a-f0-9]{32}$/);
    return signal.split(' ')[1];
  }
  const nonce=await wake();
  push('提问后的消息');
  const task=take(db,cfg,nonce);
  assert.deepEqual(task.room.history.map(row=>row.text),['普通消息','@小桥 在吗']);
  assert.ok(task.room.history.every(row=>Object.keys(row).sort().join(',')==='sender,text'));
  assert.deepEqual(task.bridgeReplyScope,{kind:'original_room',registrationApproved:true,contentType:'text',maxReplies:1});
  assert.equal(task.room.room_id,room.room_id);
  assert.equal(task.room.assistant,'Dot');
  assert.equal(task.room.delegated,true);
  assert.equal(task.room.name,'讨论');assert.equal(task.text,'@Dot 只回复 123');
  assert.equal(take(db,cfg,nonce),null);
  const call=(name,args)=>channel.invoke(host,name,args);
  assert.equal((await answer(db,cfg,nonce,'123',call)).state,'queued');
  assert.equal(await answer(db,cfg,nonce,'123',call),null);
  await drain();
  assert.equal(signals.filter(s=>s==='【讨论 · Dot】\n123').length,1);
  assert.equal(receipt(db,cfg,nonce).state,'accepted');
  assert.equal(reconcileReplies(db,cfg),1);
  assert.equal(reconcileReplies(db,cfg),0);
  if(direct){
    const {deferDirect}=await load('core/dot-direct.mjs');
    const skipped=await wake('@所有 等待处理');
    push('开启汇报 @Dot');await drain();
    push('@Dot 汇报');await drain();
    push('2');await drain();
    assert.ok(signals.some(x=>x.includes('已通知 @Dot 整理近期工作。完成后将发给你审核，确认后再发布到群聊。')));
    const {recoverDraft,ticketFor,originalNonce}=await load('core/dot-direct.mjs');
    assert.equal(nextDirect(db,cfg,true).nonce,skipped);
    const key=nextDirect(db,cfg,true).nonce;
    assert.notEqual(key,skipped);
    const draft=take(db,cfg,key);
    assert.equal(draft.room.workReport,true);
    assert.deepEqual(draft.room.history,[]);
    assert.match(draft.text,/reply 提交/);
    assert.doesNotMatch(draft.text,/禁止调用工具/);
    assert.equal(recoverDraft(db,cfg),0);
    db.prepare('UPDATE wake_outbox SET due=0 WHERE nonce=?').run(key);
    assert.equal(recoverDraft(db,cfg),1);
    const ticket=ticketFor(db,nextDirect(db,cfg));
    assert.notEqual(ticket.nonce,key);
    assert.deepEqual(ticketFor(db,nextDirect(db,cfg)),ticket);
    assert.equal(originalNonce(db,ticket.nonce),key);
    assert.ok(take(db,cfg,originalNonce(db,ticket.nonce)));
    db.prepare('UPDATE wake_outbox SET due=0 WHERE nonce=?').run(key);
    assert.equal(recoverDraft(db,cfg),0);
    await answer(db,cfg,key,'测试草稿',call);
    await drain();
    reconcileReplies(db,cfg);
    assert.equal(receipt(db,cfg,key).state,'accepted');
    assert.equal(db.prepare('SELECT state FROM work_reports').get().state,'review');
    assert.equal(signals.filter(x=>x.includes('测试草稿')).length,1);
    assert.equal(nextDirect(db,cfg).nonce,skipped);
    assert.equal(deferDirect(db,{...cfg,key:'wrong'},skipped),null);
    assert.equal(deferDirect(db,cfg,skipped).state,'deferred');
    assert.equal(nextDirect(db,cfg),undefined);
    const another=await wake('@Dot 后续问题');
    assert.ok(take(db,cfg,another));
    assert.equal(deferDirect(db,cfg,another),null);
    await answer(db,cfg,another,'后续回复',call);
    await drain();
    reconcileReplies(db,cfg);
    assert.equal(receipt(db,cfg,another).state,'accepted');
    db.prepare('UPDATE wake_outbox SET due=0 WHERE nonce=?').run(skipped);
    assert.equal(nextDirect(db,cfg).nonce,skipped);
    assert.ok(take(db,cfg,skipped));
    assert.equal(take(db,cfg,skipped),null);
  }
  const before=await wake('@所有 @Dot 都在？');
  assert.ok(take(db,cfg,before));
  if(direct)assert.equal(nextDirect(db,cfg),undefined);
  else assert.equal(await dispatch(db,async()=>{}),false);
  const after=await wake('@所有 都在？');
  db.exec("DELETE FROM room_personal_assistants WHERE name='Dot'");
  assert.equal(take(db,cfg,after),null);
  assert.equal(await answer(db,cfg,before,'blocked',call),null);
});

test('快捷登记与跨线路工作汇报按群授权、审核、汇总、撤销', async t => {
  const {registerQueue, watchDesktopQueues} = await load('adapters/conversation/desktop-queue.mjs');
  const directory = await mkdtemp(join(tmpdir(),'wxbr-register-'));
  const file = join(directory,'channel.sqlite');
  const channel = openChannel(file,{currentChat:true});
  const db = new DatabaseSync(file), stop = new AbortController();
  const grant = {...training,accounts:['training','other'],mediaDirectory:directory}, sent = {training:[],other:[]}, seen=[];
  let running;
  t.after(async()=>{stop.abort();await running;db.close();channel.close();await rm(directory,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  let rejectPeer = false;
  const peerPackets=[];
  const drain = async()=>{ for (const id of grant.accounts) await channel.drain(id,{send:async item=>{if(rejectPeer && id==='training' && item.body.startsWith('【开心农场')) {peerPackets.push(item.body);return 'failed';}sent[id].push(item.body);return 'accepted';}},new Map([[grant.id,grant]])); };
  let i=0;
  const send=async(id,text)=>{
    const item={...message(String(++i),id==='training'?'person-a':'person-b'),time:Date.now()+i,text};
    channel.commitBatch(id,channel.account(id).cursor,String(i),[item]);
    await drain();return sent[id].at(-1);
  };
  const target = id=>({name:id,sessionId:id,kind:'codex-queue',command:'test',workspace:directory});
  for(const id of grant.accounts) {
    const key=id+'-private';
    registerQueue(db,channel.account(id),target(key));
    await channel.waitForEvents(grant,{account_id:id,window_id:key,window_title:key,wait_ms:10},AbortSignal.timeout(1000));
  }
  assert.match(await send('other','登记我的AI'),/切换/);
  assert.match(await send('other','我的群聊'),/还没有加入/);
  const room = newGroupFromHost(file,channel.account('training'),'开心农场');
  await send('training','拉人 other'); await send('other','加群 开心农场');await send('other','线路');await send('other','选 1');

  assert.match(await send('training','登记我的AI'),/training-private/);
  assert.match(await send('training','1 分析'),/已加入/);
  assert.match(await send('other','登记我的AI'),/other-private/);
  assert.match(await send('other','1'),/等待群主/);
  const name=db.prepare("SELECT name FROM room_personal_assistants WHERE account_id='other'").get().name;
  assert.match(await send('training','批准AI '+name),/已批准/);
  const roster=await send('training','我的群聊');
  assert.match(roster,/开心农场.*当前.*群主/);
  assert.match(roster,/@分析/);
  assert.doesNotMatch(roster,/training-private/);
  assert.match(await send('other','我的群聊'),/当前.*成员/);
  assert.match(await send('other','选 1'),/开心农场/);
  assert.match(await send('training','@所有 汇报工作'),/群里汇报/);
  assert.match(await send('training','2'),/没有匹配/);
  assert.match(await send('training','@分析 工作汇报'),/群里汇报/);
  assert.match(await send('training','取消选择'),/已取消/);
  assert.match(await send('training','开启汇报 @'+name),/只能设置/);
  assert.match(await send('other','开启汇报 @'+name),/仅本人审核/);
  assert.match(await send('training','@所有 汇报今天的工作'),/群里汇报/);
  assert.equal(await send('training','2'),'已通知 @'+name+' 整理今天工作。完成后将发给线路本人审核，确认后再发布到群聊。');
  assert.match(await send('training','@所有 汇报今天的工作'),/群里汇报/);
  assert.match(await send('training','2'),/不重复/);
  assert.match(await send('training','@'+name+' 今天的工作汇报'),/群里汇报/);
  assert.match(await send('training','2'),/不重复/);
  const addr={account_id:'other',window_id:'other-private'};
  const turn=channel.invoke(grant,'weixin_read_events',addr).events.find(x=>x.room?.workReport);
  assert.ok(turn);assert.deepEqual(turn.room.history,[]);
  assert.match(turn.content.text,/工作摘要/);
  const submit={account_id:'other',conversation_id:turn.conversation_id,request_id:'report-one',reply_to:turn.event_id,room_assistant:name,content:{type:'text',text:'成果：完成周报，下一步复查。'}};
  const result=channel.invoke(grant,'weixin_send_message',submit);
  assert.equal(result.delivery_id,channel.invoke(grant,'weixin_send_message',submit).delivery_id);
  await drain();
  assert.match(sent.other.at(-1),/仅本人/);
  assert.ok(!sent.training.join('').includes('完成周报'));
  assert.match(await send('training','@小桥 汇总工作'),/还没有/);
  const code=db.prepare("SELECT code FROM work_reports WHERE state='review'").get().code;
  assert.match(await send('training','发布汇报 '+code),/未找到/);
  await send('other','发布汇报 '+code);
  assert.match(sent.training.at(-1),/完成周报/);
  assert.match(await send('other','发布汇报 '+code),/未找到/);
  await send('training','@小桥 汇总工作');
  assert.match(sent.other.at(-1),/工作汇总.*[\s\S]*完成周报/);
  await send('other','关闭汇报 @'+name);
  assert.match(await send('training','@小桥 汇总工作'),/还没有/);
  assert.equal(db.prepare("SELECT count(*) n FROM work_reports").get().n,0);
  assert.match(await send('training','@所有 谁在？'),/小桥在.*[\s\S]*@分析/);
  const calls=db.prepare("SELECT content FROM events WHERE json_extract(content,'$.text')=? ORDER BY seq").all('@所有 谁在？').map(e=>JSON.parse(e.content));
  assert.equal(calls.filter(e=>e.delegated_room).length,2);
  assert.ok(!calls.some(e=>e.room_mentions.includes('小桥')));
  assert.match(await send('training','@分析 工作汇报'),/群里汇报/);
  createHostGroup(db,channel.account('training'),{name:'第二个群',windowId:'another-room-window'},'zh-CN');
  const both=await send('training','我的群聊');
  assert.match(both,/第二个群/);
  assert.match(both,/开心农场/);
  assert.doesNotMatch(await send('other','我的群聊'),/第二个群/);
  const firstLine=both.split('\n').find(line=>line.includes('开心农场'));
  assert.match(await send('training','选 '+parseInt(firstLine)),/开心农场/);
  assert.equal(db.prepare('SELECT count(*) n FROM report_choices').get().n,0);


});

test('定时汇报只触发一次、原助手生成、群汇总不泄露私有草稿', async t => {
  const {registerQueue, watchDesktopQueues} = await load('adapters/conversation/desktop-queue.mjs');
  const directory = await mkdtemp(join(tmpdir(),'wxbr-register-'));
  const file = join(directory,'channel.sqlite');
  const channel = openChannel(file,{currentChat:true});
  const db = new DatabaseSync(file), stop = new AbortController();
  const grant = {...training,accounts:['training','other'],mediaDirectory:directory}, sent = {training:[],other:[]}, seen=[];
  let running;
  t.after(async()=>{stop.abort();await running;db.close();channel.close();await rm(directory,{recursive:true,force:true});});
  channel.bind('training','bot-a','person-a');channel.bind('other','bot-b','person-b');
  let rejectPeer = false;
  const peerPackets=[];
  const drain = async()=>{ for (const id of grant.accounts) await channel.drain(id,{send:async item=>{if(rejectPeer && id==='training' && item.body.startsWith('【开心农场')) {peerPackets.push(item.body);return 'failed';}sent[id].push(item.body);return 'accepted';}},new Map([[grant.id,grant]])); };
  let i=0;
  const send=async(id,text)=>{
    const item={...message(String(++i),id==='training'?'person-a':'person-b'),time:Date.now()+i,text};
    channel.commitBatch(id,channel.account(id).cursor,String(i),[item]);
    await drain();return sent[id].at(-1);
  };
  const target = id=>({name:id,sessionId:id,kind:'codex-queue',command:'test',workspace:directory});
  for(const id of grant.accounts) {
    const key=id+'-private';
    registerQueue(db,channel.account(id),target(key));
    await channel.waitForEvents(grant,{account_id:id,window_id:key,window_title:key,wait_ms:10},AbortSignal.timeout(1000));
  }
  assert.match(await send('other','登记我的AI'),/切换/);
  const room = newGroupFromHost(file,channel.account('training'),'开心农场');
  await send('training','拉人 other'); await send('other','加群 开心农场');await send('other','线路');await send('other','选 1');


  const {configureReport,createReports}=await load('core/work-reports.mjs');
  await send('training','登记我的AI');
  assert.match(await send('training','1 计划'),/已加入/);
  const actor=channel.account('training');
  const reportRoom=db.prepare("SELECT * FROM rooms WHERE name='开心农场'").get();
  const auth=db.prepare('SELECT authorization_id FROM room_personal_assistants').get().authorization_id;
  const cfg={authorization_id:auth,enabled:true,daily:'17:45',review:false};
  assert.equal(configureReport(db,reportRoom,channel.account('other'),cfg).ok,false);
  assert.equal(configureReport(db,reportRoom,actor,{...cfg,daily:'24:00'}).ok,false);
  assert.ok(configureReport(db,reportRoom,actor,cfg).ok);
  const table=fn=>(sql,...args)=>db.prepare(sql)[fn](...args);
  const scheduler=createReports({db,get:table('get'),run:table('run'),list:table('all'),roomById:()=>reportRoom,account:id=>channel.account(id),changes:{emit(){}}});
  // Freeze only the scheduled minute, keep request TTL aligned with the live test clock.
  const current=new Date();
  const daily=String(current.getHours()).padStart(2,'0')+':'+String(current.getMinutes()).padStart(2,'0');
  assert.ok(configureReport(db,reportRoom,actor,{...cfg,daily}).ok);
  scheduler.tick(+current);scheduler.tick(+current);
  assert.equal(db.prepare("SELECT count(*) n FROM work_reports").get().n,1);
  running=watchDesktopQueues({channel,grant,directory,signal:stop.signal,resolveTarget:async id=>target(id),
    ask:async(to,input,opts)=>{seen.push([to.sessionId,input]);opts.onQueued();return '成果：已准备好明天的安排。';}});
  for(let j=0;j<60 && !sent.other.at(-1)?.includes('已准备好');j++){await delay(100);await drain();}
  assert.match(sent.other.at(-1),/已准备好/);
  assert.equal(seen.length,1);
  assert.equal(seen[0][0],'training-private');
  assert.match(seen[0][1],/今天可对群成员公开/);
  assert.doesNotMatch(seen[0][1],/公开群聊委托|开心农场/);
  assert.doesNotMatch(await send('other','@计划 汇报本周工作'),/training-private/);
  await send('other','2');
  for(let j=0;j<60 && seen.length<2;j++){await delay(100);await drain();}
  assert.equal(seen.length,2);
  assert.match(seen[1][1],/本周可对群成员公开/);
  assert.match(await send('training','@计划 工作汇报'),/training-private/);
  await send('training','2');
  for(let j=0;j<60 && seen.length<3;j++){await delay(100);await drain();}
  assert.equal(seen.length,3);
  assert.match(seen[2][1],/近期可对群成员公开/);
  assert.match(await send('other','@计划 汇报'),/群里汇报/);
  await send('other','1');
  assert.match(db.prepare('select body from room_messages where sender<>? order by seq desc limit 1').get('计划').body,/仅依据本群公开记录/);
});
test('Dot multi-host CLI isolates conversations, claims, replies and receipts without switching routes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dot-hosts-')),file=join(dir,'channel.sqlite');
  const channel=openChannel(file,{currentChat:true}),db=new DatabaseSync(file);
  const {installWake,enableWake}=await load('core/dot-wake.mjs');
  const {startDirectListener}=await load('core/dot-slack.mjs');
  let stop;
  t.after(async()=>{stop?.();db.close();channel.close();await rm(dir,{recursive:true,force:true});});
  const host={...training,id:'local'};
  channel.bind('training','bot-a','person-a');
  await channel.waitForEvents(host,{account_id:'training',window_id:'Cloud',window_title:'Cloud',wait_ms:10},AbortSignal.timeout(2500));
  const epoch=channel.account('training').epoch;
  db.exec("INSERT INTO retained_personal_routes SELECT epoch,route_key FROM chat_routes WHERE route_key='Cloud'");
  installWake(db);enableWake(db,'training','Cloud');
  const config=JSON.stringify({account:'training',key:'Cloud',directEpoch:epoch,direct:true,afterSeq:0});
  await writeFile(join(dir,'dot-slack.json'),config);
  const original=()=>db.prepare('SELECT * FROM active_windows').all();
  const before=original();
  const add=(key,text)=>db.prepare("INSERT INTO events(id,epoch,upstream_id,content,token) VALUES(?,?,?,?,?)")
    .run(crypto.randomUUID(),epoch,crypto.randomUUID(),JSON.stringify({route_key:key,type:'text',text}),'');
  const a=['growth','chat-growth',randomBytes(32).toString('hex')],b=['design','chat-design',randomBytes(32).toString('hex')];
  function cli(action,input,who,fail=false){
    const env={...process.env};delete env.WXBR_DOT_HOST_SECRET;
    if(who)env.WXBR_DOT_HOST_SECRET=who[2];
    const r=spawnSync(process.execPath,[join(root,'core/dot-direct.mjs'),action,dir,input,...(who?who.slice(0,2):[])],
      {encoding:'utf8',windowsHide:true,env,input:'draft',timeout:6000});
    if(fail){assert.equal(r.status,1);return;}
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  }
  add('Cloud','legacy');
  const first=cli('register','Dot · 推广',a);
  const key=id=>db.prepare('SELECT route_key FROM dot_hosts WHERE host=?').get(id).route_key;
  add(key(a[0]),'growth');
  const second=cli('register','Dot · 设计',b);
  assert.ok(first.afterSeq<second.afterSeq);
  assert.deepEqual(cli('register','Dot · 推广',a),first);
  cli('register','Dot · 设计',[b[0],a[1],a[2]],true);
  cli('register','other',['other',a[1],randomBytes(32).toString('hex')],true);
  cli('status','0',[a[0],a[1],b[2]],true);
  cli('status','0',[a[0],b[1],a[2]],true);
  add(key(b[0]),'design');
  const one=cli('wait','1',a).nonce,two=cli('wait','1',b).nonce;
  assert.notEqual(one,two);
  assert.equal(cli('take',one,b),null);
  assert.equal(cli('take',two),null);
  assert.equal(cli('take',one,a).text,'growth');
  assert.equal(cli('take',one,a),null);
  assert.equal(cli('take',two,b).text,'design');
  stop=startDirectListener(db,dir);
  assert.equal(cli('status','0',a).managed,true);
  assert.equal(cli('status','0',b).managed,true);
  cli('exit','0',[b[0],b[1],a[2]],true);
  assert.deepEqual(cli('exit','0',b),{paused:true,changed:true});
  assert.equal(cli('status','0',b).paused,true);
  assert.equal(cli('exit','0',b).changed,false);
  cli('wait','1',b,true);
  cli('reply',two,b,true);
  assert.equal(cli('status','0',a).managed,true);
  assert.deepEqual(original(),before);
  assert.equal(cli('resume','0',b).changed,true);
  assert.equal(cli('resume','0',b).changed,false);
  assert.equal(cli('status','0',b).afterSeq,second.afterSeq);
  assert.equal(cli('reply',one,b),null);
  assert.equal(cli('reply',one,a).state,'queued');
  assert.equal(cli('receipt',one,b),null);
  assert.equal(cli('receipt',one,a).state,'queued');
  assert.deepEqual(original(),before);
  assert.equal(await readFile(join(dir,'dot-slack.json'),'utf8'),config);
  if(before.some(r=>r.route_key==='Cloud'))cli('exit','0',undefined,true);
  db.prepare('UPDATE active_windows SET route_key=? WHERE epoch=?').run(key(b[0]),epoch);
  cli('exit','0',b,true);
  assert.equal(cli('exit','0').paused,true);
  assert.equal(cli('status','0').listening,false);
  assert.equal(cli('status','0',b).paused,false);
  assert.equal(cli('resume','0').paused,false);
  assert.equal(cli('status','0').paused,false);
  db.prepare('DELETE FROM personal_routes WHERE route_key=?').run(key(a[0]));
  cli('status','0',a,true);
  assert.equal(cli('status','0',b).managed,true);
  assert.equal(cli('status','0').host,'main');
});
test('remote AI without Dot: registration, supervised wait, private and group delivery, revoke', {timeout:40000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'remote-host-')),file=join(dir,'channel.sqlite');
  const channel=openChannel(file,{currentChat:true}),db=new DatabaseSync(file);
  const cli=join(root,'core/remote-host.mjs');
  const env={...process.env,WXBR_REMOTE_SECRET:randomBytes(32).toString('hex')};
  delete env.CODEX_THREAD_ID;delete env.WXBR_DOT_HOST_SECRET;
  const args=[dir,'training','agent-one','session-one'];
  const call=(action,value,other=env)=>{
    const r=spawnSync(process.execPath,[cli,action,...args,...(value?[value]:[])],{env:other,encoding:'utf8',windowsHide:true,timeout:6000,input:'synthetic answer'});
    if(other!==env){assert.equal(r.status,1);return;}
    assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  };
  let watcher;
  t.after(async()=>{
    if(watcher&&watcher.exitCode===null)watcher.kill();
    db.close();channel.close();await rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  channel.bind('training','bot-a','person-a');
  const actor=channel.account('training'),host={...training,id:'local'};
  const group=newGroupFromHost(file,actor,'讨论');
  const room=db.prepare('select * from rooms where room_id=?').get(group.room_id);
  const selection=()=>db.prepare('select * from active_windows').all();
  const before=selection();
  const reg=call('register','Remote · Research');
  assert.deepEqual(call('register','Remote · Research'),reg);
  assert.deepEqual(selection(),before);
  call('status',null,{...env,WXBR_REMOTE_SECRET:'0'.repeat(64)});
  const {remoteHosts}=await load('core/dot-hosts.mjs');
  const {drainDirect}=await load('core/dot-slack.mjs');
  const [cfg]=remoteHosts(db);
  const push=text=>{
    const id=crypto.randomUUID();
    channel.commitBatch('training',channel.account('training').cursor,id,[{...message(id),text,time:Date.now()}]);
  };
  const drain=()=>channel.drain('training',{send:async()=> 'accepted'},new Map([[host.id,host]]));
  const wait=async pred=>{for(let i=0;i<120;i++){if(pred())return;await delay(80);}assert.fail('wait timeout');};
  assert.ok(managePersonalAssistant(db,room,actor,{action:'register_personal_assistant',name:'研究',route_key:cfg.key}).ok);
  assert.equal(call('pause').paused,true);
  assert.equal(call('status').paused,true);
  assert.equal(call('register','Remote · Research').paused,true);
  push('@研究 暂停时消息');
  assert.equal(db.prepare('SELECT count(*) n FROM wake_outbox WHERE route_key=?').get(cfg.key).n,0);
  assert.equal(call('resume').changed,true);
  assert.equal(remoteHosts(db)[0].key,cfg.key);
  assert.deepEqual(selection(),before);
  const pids=[],seen=[];let buf='',errors='';
  watcher=spawn(process.execPath,[cli,'watch',...args],{env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  watcher.on('message',m=>pids.push(m.worker));
  watcher.stderr.on('data',b=>errors+=b);
  watcher.stdout.on('data',b=>{buf+=b;const lines=buf.split('\n');buf=lines.pop();for(const l of lines)seen.push(JSON.parse(l));});
  await wait(()=>pids.length&&db.prepare("select 1 from waiting_windows where route_key=?").get(cfg.key));
  process.kill(pids[0]);
  push('群内背景');push('@研究 你好');
  await wait(()=>seen.length);
  assert.match(errors,/remote_wait_retry/);
  assert.equal(call('status').managed,true);
  const one=seen[0].nonce,task=call('take',one);
  assert.equal(task.room.name,'讨论');assert.equal(task.room.history.at(-1).text,'群内背景');
  assert.equal(call('take',one),null);
  assert.equal(call('reply',one).state,'queued');
  await drainDirect(db,cfg,()=>async(name,data)=>channel.invoke(host,name,data));
  await drain();
  assert.equal(call('receipt',one).state,'accepted');
  push('@所有 在吗');await wait(()=>seen.length>=2);
  assert.equal(call('take',seen[1].nonce).room.assistant,'研究');
  db.prepare("UPDATE active_windows SET route_key=?,label=? WHERE epoch=?").run(cfg.key,cfg.label,actor.epoch);
  push('私人问题');await wait(()=>seen.length>=3);
  const personal=call('take',seen[2].nonce);
  assert.equal(personal.text,'私人问题');assert.equal(personal.room,undefined);
  assert.equal(new Set(seen.map(m=>m.nonce)).size,3);
  db.prepare('DELETE FROM personal_routes WHERE route_key=?').run(cfg.key);
  await wait(()=>watcher.exitCode!==null);assert.equal(watcher.exitCode,1);
  assert.equal(remoteHosts(db).length,0);
});
