import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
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
const secrets = Array.from({ length: 2 }, () => randomBytes(32).toString('base64url'));
const origin = 'https://example.org';
const training = { id: 'training-app', secret: secrets[0], accounts: ['training'], origins: [origin], allowProactive: true };
const second = { id: 'other-app', secret: secrets[1], accounts: ['other'], origins: [], allowProactive: false };
const grants = new Map([[training.id, training], [second.id, second]]);
const message = (id, peer = 'person-a') => ({ id, peer, text: '我周几上课？', token: 'opaque-' + id, time: 1 });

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
  assert.throws(() => send({ request_id: 'link', content: { type: 'link', url: 'https://other.invalid/' } }), /origin_denied/);
  assert.throws(() => send({ request_id: 'link', content: { type: 'text', text: 'https://other.invalid/' } }), /use_link_content/);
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
      encoding: 'utf8', timeout: 7000
    });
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
  for (const receipt of receipts) assert.equal(channel.invoke(grant, 'weixin_delivery_status',
    { account_id: 'training', delivery_id: receipt.delivery_id }).state, 'accepted');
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
  assert.match(sent.at(-1), /Antigravity IDE · 微信桥联调（当前）/u);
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
  assert.match(sent.at(-1), /Antigravity IDE · 微信桥联调（当前）/u);
  assert.doesNotMatch(sent.at(-1), /前端修复/u);
});

test('weixin-bridge-service wait 零额度静默等待并按真实标题注册线路，收到消息输出 JSON 退出', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-cli-wait-'));
  const file = join(directory, 'channel.sqlite');
  const channel = openChannel(file, { currentChat: true });
  channel.bind('training', 'bot-a', 'person-a');
  const shutdown = new AbortController();
  const waitStarted = Promise.withResolvers();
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
  assert.match(sent.at(-1), /Antigravity IDE · 零额度联调窗口（当前）/u);
  // Deliver a normal message and verify the CLI waiter prints JSON and exits 0.
  channel.commitBatch('training', 'w-1', 'w-2', [{ ...message('2'), text: '零额度唤醒测试' }]);
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, stderr);
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].content.text, '零额度唤醒测试');
  // Start a second waiter and verify WeChat command "停掉 1" remotely stops it and removes the route.
  const waitStarted2 = Promise.withResolvers();
  const prevWait = server.listeners('request');
  void prevWait;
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
  await new Promise(resolve => setTimeout(resolve, 250));
  void waitStarted2;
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
  channel.commitBatch('training', 'a-1', 'a-2', [{ ...message('a2'), text: '建房 项目评审' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已创建房间「项目评审」/u);
  channel.commitBatch('training', 'a-2', 'a-3', [{ ...message('a3'), text: '拉人 猪猪侠' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已将「猪猪侠」加入房间「项目评审」/u);
  assert.match(sentB.at(-1), /\[老朱同志\] 邀请你加入房间「项目评审」/u);
  // Second member lists routes and enters the room.
  channel.commitBatch('other', 'b-1', 'b-2', [{ ...message('b2', 'person-b'), text: '线路' }]);
  await drainAll();
  assert.match(sentB.at(-1), /项目评审（房间·2人）/u);
  channel.commitBatch('other', 'b-2', 'b-3', [{ ...message('b3', 'person-b'), text: '选 1' }]);
  await drainAll();
  assert.match(sentB.at(-1), /已切换到「项目评审（房间·2人）」/u);
  // Normal message inside room broadcasts locally at 0 quota without waking AI.
  const prevCountA = sentA.length;
  channel.commitBatch('training', 'a-3', 'a-4', [{ ...message('a4'), text: '大家好，评审开始' }]);
  await drainAll();
  assert.equal(sentA.length, prevCountA); // No echo back to sender.
  assert.equal(sentB.at(-1), '[老朱同志]：大家好，评审开始');
  assert.deepEqual(channel.invoke(roomHost, 'weixin_read_events', { account_id: 'training' }).events, []);
  // @小桥 message wakes AI and broadcasts AI's single reply to both members.
  channel.commitBatch('other', 'b-3', 'b-4', [{ ...message('b4', 'person-b'), text: '@小桥 总结一下' }]);
  await drainAll();
  assert.equal(sentA.at(-1), '[猪猪侠]：@小桥 总结一下');
  // Query actual room route_key via SQLite to simulate the bound IDE window reading the room.
  const reader = new DatabaseSync(file, { readOnly: true });
  const roomRow = reader.prepare('SELECT * FROM rooms WHERE name=?').get('项目评审');
  reader.close();
  const woken = channel.invoke(roomHost, 'weixin_read_events', { account_id: 'other', window_id: roomRow.route_key });
  assert.equal(woken.events.length, 1);
  assert.equal(woken.events[0].content.text, '@小桥 总结一下');
  // AI sends 1 reply; bridge automatically fans it out to training as well.
  channel.invoke(roomHost, 'weixin_send_message', {
    account_id: 'other', conversation_id: woken.events[0].conversation_id,
    request_id: 'ai-room-reply-1', reply_to: woken.events[0].event_id,
    content: { type: 'text', text: '小桥总结：需求评审已通过。' }
  });
  await drainAll();
  assert.equal(sentB.at(-1), '小桥总结：需求评审已通过。');
  assert.equal(sentA.at(-1), '小桥总结：需求评审已通过。');
  // Rename and dissolve room.
  channel.commitBatch('training', 'a-4', 'a-5', [{ ...message('a5'), text: '改房名 终审会' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已将房间改名为「终审会」/u);
  channel.commitBatch('training', 'a-5', 'a-6', [{ ...message('a6'), text: '解散房间' }]);
  await drainAll();
  assert.match(sentA.at(-1), /已解散房间「终审会」/u);
});

test('房间内图片和文件由微信桥下载后零额度转给在场成员，AI 回复的图片同步全员', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-room-media-'));
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('room-image')]);
  const channel = openChannel(join(directory, 'channel.sqlite'), {
    currentChat: true,
    fetchAttachment: async attachment => attachment.type === 'image' ? png : Buffer.from('文件内容')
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
  channel.commitBatch('training', 'a-1', 'a-2', [{ ...message('a2'), text: '建房 评审' }]);
  channel.commitBatch('training', 'a-2', 'a-3', [{ ...message('a3'), text: '拉人 猪猪侠' }]);
  channel.commitBatch('other', 'b-1', 'b-2', [{ ...message('b2', 'person-b'), text: '选 1' }]);
  await drainAll();
  sentA.length = 0; sentB.length = 0;
  channel.commitBatch('training', 'a-3', 'a-4', [{ ...message('a4'), text: '', attachments: [
    { type: 'image', fullUrl: 'x', query: 'x' }, { type: 'file', name: '方案.txt', fullUrl: 'y', query: 'y' }] }]);
  assert.equal(await channel.relayRoomMedia('training'), 2);
  assert.equal(await channel.relayRoomMedia('training'), 0); // Already relayed, no duplicates.
  await drainAll();
  assert.equal(sentA.length, 0);
  const kinds = sentB.map(item => item.attachment?.type ?? 'text');
  assert.deepEqual(kinds.sort(), ['file', 'image', 'text']);
  assert.ok(sentB.find(item => item.attachment?.type === 'image').attachment.data.equals(png));
  assert.equal(sentB.find(item => item.attachment?.type === 'file').attachment.name, '方案.txt');
  assert.deepEqual(channel.invoke(host, 'weixin_read_events', { account_id: 'training' }).events, []);
});
