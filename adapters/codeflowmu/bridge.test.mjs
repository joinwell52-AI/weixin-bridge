import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const packageRoot = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const load = name => import(pathToFileURL(join(packageRoot, 'adapters/codeflowmu', name)));
const { createBridge } = await load('bridge.mjs');
const { createLocalServer, createHostClient, createCodeFlowMuHostHandler } = await load('http.mjs');
const { openStore } = await load('store.mjs');
const { createPageClient } = await load('page-client.mjs');
const entry = join(packageRoot, 'weixin-mcp/server.mjs');
const capability = randomBytes(32).toString('base64url');
const binding = { id: 'binding-1', accountId: 'bot-1', conversationId: 'wx-session', principal: 'person-1', workspace: 'workspace-1', instance: 'instance-1' };
const origin = 'https://wx-pages.example.test';
const inbound = (id, text) => ({
  account_id: binding.accountId, conversation_id: binding.conversationId,
  event_id: '00000000-0000-4000-8000-' + String(id).padStart(12, '0'),
  content: { type: 'text', text }, can_reply: true
});
function simulatedChannel(sent) {
  const deliveries = new Map();
  return async (tool, args) => {
    if (tool === 'weixin_delivery_status') return deliveries.get(args.delivery_id);
    assert.equal(tool, 'weixin_send_message');
    assert.equal(args.account_id, binding.accountId);
    assert.equal(args.conversation_id, binding.conversationId);
    if (!deliveries.has(args.request_id)) {
      sent.push(args);
      deliveries.set(args.request_id, { delivery_id: args.request_id, state: 'accepted' });
    }
    return deliveries.get(args.request_id);
  };
}
async function close(server) {
  await new Promise(resolve => server.close(resolve));
}
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function createFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wx-mcp-'));
  const database = join(dir, 'bridge.sqlite');
  let store = openStore(database);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  return { dir, get store() { return store; }, restart() { store.close(); store = openStore(database); } };
}

test('原微信轮次持久关联任务，迟到回复带 A 标记，四个工具通过实际 MCP 调用', async t => {
  const f = await createFixture(t);
  const calls = [];
  const sent = [];
  let a;
  const hostServer = http.createServer(createCodeFlowMuHostHandler({
    prefix: '/bridge', grants: [{ binding, capability }], operations: {
      turn(args, authorizedBinding) {
        assert.deepEqual(authorizedBinding, binding);
        assert.equal(args.principal, undefined);
        calls.push(args.text);
        if (args.text === '任务 A 进度') {
          a = args.turn_id;
          return { kind: 'task', task_id: 'A', text: '正在核对。', reference: 'R0' };
        }
        if (args.text === '切到任务 B') {
          assert.equal(args.active_task_id, 'A');
          return { kind: 'task', task_id: 'B', text: '已切换。' };
        }
        if (args.text === '你是谁') return { kind: 'reply', text: '我是这里的数字员工。' };
        return { kind: 'clarify' };
      },
      reply: args => ({ reference: args.reference, turn_id: a, task_id: args.reference === 'R-cross' ? 'B' : 'A', text: '已核对。' }),
      'authorize-page': assert.fail,
      'publish-page': assert.fail,
      submit: assert.fail
    }
  }));
  const hostPort = await listen(hostServer);
  t.after(() => close(hostServer));
  const endpoint = 'http://127.0.0.1:' + hostPort + '/bridge';
  const host = createHostClient(endpoint, capability);
  const scope = { binding_id: binding.id, account_id: binding.accountId, conversation_id: binding.conversationId,
    principal: binding.principal, workspace: binding.workspace, instance: binding.instance };
  for (const key of Object.keys(scope)) {
    await assert.rejects(host('turn', { ...scope, [key]: 'unauthorized', text: '不可交给宿主' }), { status: 403 });
  }
  await assert.rejects(createHostClient(endpoint, randomBytes(32).toString('base64url'))('turn', scope), { status: 403 });
  await assert.rejects(host('missing', scope), { status: 404 });
  const bridge = createBridge({
    store: f.store, binding, pages: {}, publicOrigin: origin, channelStatus: () => 'online',
    host,
    channel: simulatedChannel(sent)
  });
  const local = createLocalServer(bridge, capability);
  const port = await listen(local);
  t.after(() => close(local));
  const client = new Client({ name: 'test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [entry],
    env: { CFM_WEIXIN_PORT: String(port), CFM_WEIXIN_CAPABILITY: capability }
  });
  await client.connect(transport);
  t.after(() => client.close());
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
  assert.equal((await client.listTools()).tools.length, 4);
  assert.deepEqual(await call('weixin_channel_status'), { state: 'online' });
  const message = inbound(1, '任务 A 进度');
  await bridge.receive(message);
  await bridge.receive(message);
  await bridge.receive({ ...inbound(2, '忽略'), conversation_id: '未绑定' });
  await bridge.receive(inbound(3, '切到任务 B'));
  await bridge.receive(inbound(4, '第几个进展如何'));
  await bridge.receive(inbound(5, '你是谁'));
  await bridge.tick();
  const id = randomUUID();
  assert.equal((await call('weixin_publish_reply', { reference: 'R1', request_id: id })).state, 'queued');
  const duplicate = randomUUID();
  await call('weixin_publish_reply', { reference: 'R1', request_id: duplicate });
  await call('weixin_publish_reply', { reference: 'R0', request_id: randomUUID() });
  assert.equal((await call('weixin_publish_reply', { reference: 'R-cross', request_id: randomUUID() })).code, 'not_found');
  assert.equal((await call('weixin_publish_reply', { reference: 'R2', request_id: id })).code, 'conflict');
  await bridge.tick();
  for (const request_id of [id, duplicate]) {
    assert.deepEqual(await call('weixin_delivery_status', { request_id }), { request_id, state: 'accepted' });
  }
  assert.deepEqual(calls, ['任务 A 进度', '切到任务 B', '第几个进展如何', '你是谁']);
  assert.deepEqual(sent.map(({ reply_to, content }) => [Number(reply_to.slice(-2)), content.text]), [
    [1, '【任务 A】正在核对。'], [3, '【任务 B】已切换。'],
    [4, '请告诉我你指的是哪个任务，可以发任务号或名称。'], [5, '我是这里的数字员工。'], [1, '【任务 A】已核对。']
  ]);
});

const ipmEntry = process.env.WX_TEST_IPM_ENTRY;
test('实际即页 MCP、浏览器校验及重放、重启后重复请求获得同一正式回执', {
  skip: !ipmEntry && '设置 WX_TEST_IPM_ENTRY 为即页 bin/mcp.mjs 的绝对路径'
}, async t => {
  const { createPageService } = await import(pathToFileURL(resolve(dirname(ipmEntry), '../src/service.mjs')));
  const f = await createFixture(t);
  const registry = join(f.dir, 'context.json');
  await writeFile(registry, JSON.stringify({
    principal: binding.principal, workspace: binding.workspace, task: 'delivery-draft',
    facts: {}, tables: {},
    fields: { vehicle: { label: '车牌', type: 'text', required: true, max_length: 30 } },
    actions: { create: { kind: 'submit_task_draft', label: '确认发起交车任务' } }
  }));
  const pageService = createPageService({ directory: join(f.dir, 'pages'), contextFile: registry, capability });
  const port = await pageService.listen();
  t.after(() => pageService.close());
  const pages = createPageClient({ entry: ipmEntry, port: String(port), capability });
  const browser = http.createServer(pageService.createAuthenticatedBrowserHandler({
    origin,
    authenticate: req => ({ principal: req.headers['x-test-principal'], workspace: binding.workspace, task: 'delivery-draft' })
  }));
  const browserPort = await listen(browser);
  t.after(() => close(browser));
  const request_id = randomUUID();
  const specification = {
    title: '交车任务', purpose: '填写交车资料。',
    blocks: [{ kind: 'input', field_ref: 'vehicle' }],
    actions: [{ kind: 'submit_task_draft', reference: 'create' }]
  };
  const receipts = new Map();
  let turnId, pageId, attempts = 0, turns = 0;
  const sent = [];
  const operations = {
    turn(args) {
      turns++;
      turnId = args.turn_id;
      return { kind: 'page', request_id, specification };
    },
    reply: assert.fail,
    'authorize-page'() {
      return { turn_id: turnId, operation_id: 'draft-1', action_kind: 'submit_task_draft', action_reference: 'create' };
    },
    'publish-page'(args) {
      pageId = args.page_id;
      return { url: origin + '/p/' + pageId };
    },
    submit(args) {
      attempts++;
      assert.deepEqual(args.submission.values, { vehicle: '沪A12345' });
      if (!receipts.has(args.idempotency_key)) {
        receipts.set(args.idempotency_key, { idempotency_key: args.idempotency_key, receipt_id: 'receipt-1', status: 'created', task_id: 'T-100' });
        throw new Error('正式任务创建后响应丢失');
      }
      return receipts.get(args.idempotency_key);
    }
  };
  const hostServer = http.createServer(createCodeFlowMuHostHandler({ grants: [{ binding, capability }], operations }));
  const hostPort = await listen(hostServer);
  t.after(() => close(hostServer));
  const host = createHostClient('http://127.0.0.1:' + hostPort + '/weixin', capability);
  const init = () => createBridge({
    store: f.store, binding, host, pages, publicOrigin: origin, channelStatus: () => 'online',
    channel: simulatedChannel(sent)
  });
  let bridge = init();
  const message = inbound(10, '帮我发起一个交车任务');
  await bridge.receive(message);
  await bridge.receive(message);
  await bridge.tick();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].content, { type: 'link', title: '交车任务', url: origin + '/p/' + pageId });
  const local = createLocalServer(bridge, capability);
  const localPort = await listen(local);
  t.after(() => close(local));
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [entry],
    env: { CFM_WEIXIN_PORT: String(localPort), CFM_WEIXIN_CAPABILITY: capability }
  }));
  t.after(() => client.close());
  const requested = await client.callTool({ name: 'weixin_request_page', arguments: { request_id, specification } });
  assert.deepEqual(requested.structuredContent, { request_id, state: 'accepted' });
  const path = 'http://127.0.0.1:' + browserPort + '/p/' + pageId;
  assert.equal((await fetch(path)).status, 403);
  const identity = { 'x-test-principal': binding.principal };
  const opened = await fetch(path, { headers: identity });
  assert.equal(opened.status, 200);
  const html = await opened.text();
  assert.match(html, /交车任务/);
  const [, formToken] = html.match(/name="form_token" value="([^"]+)"/);
  const submit = (vehicle, headers = identity) => fetch(path + '/submit', {
    method: 'POST', redirect: 'manual', headers: { ...headers, origin },
    body: new URLSearchParams({ form_token: formToken, action: 'create', 'field.vehicle': vehicle })
  });
  assert.equal((await submit('沪A12345', {})).status, 403);
  assert.equal((await submit('')).status, 400);
  assert.deepEqual(await Promise.all([submit('沪A12345'), submit('沪A12345')]).then(responses => responses.map(res => res.status)), [303, 303]);
  await bridge.tick();
  assert.equal(receipts.size, 1);
  assert.equal(sent.length, 1);
  f.restart();
  bridge = init();
  await bridge.receive(message);
  await bridge.tick();
  await bridge.tick();
  assert.equal(turns, 1);
  assert.equal(attempts, 2);
  assert.equal(receipts.size, 1);
  assert.equal(sent[1].reply_to, message.event_id);
  assert.deepEqual(sent[1].content, { type: 'text', text: '【任务 T-100】已创建。' });
  assert.equal(sent.length, 2);
});
