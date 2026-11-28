import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
const { createMobilePageServer } = await load('mobile-pages.mjs');
const { createProjectArchive } = await load('project-archive.mjs');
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
  const toolNames = new Set((await client.listTools()).tools.map(tool => tool.name));
  for (const name of ['weixin_channel_status', 'weixin_delivery_status', 'weixin_publish_reply', 'weixin_request_page']) {
    assert.ok(toolNames.has(name));
  }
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

test('每个任务窗口校验独立授权，同一消息编号重用时也隔离对话和迟到回复', async t => {
  const f = await createFixture(t);
  const taskA = 'TASK-window-a', taskB = 'TASK-window-b';
  const sent = [], decisions = new Map(), errors = [];
  async function openWindow(taskId) {
    const scoped = { ...binding, taskId };
    const hostServer = http.createServer(createCodeFlowMuHostHandler({ grants: [{ binding: scoped, capability }], operations: {
      turn(args, authorized) {
        assert.equal(authorized.taskId, taskId);
        assert.equal(args.active_task_id, taskId);
        decisions.set(taskId, args.turn_id);
        return args.text === '另一个窗口' ? { kind: 'reply', task_id: taskA, text: '越界回复' } : { kind: 'reply', text: '本窗口' };
      },
      reply(args) {
        return { turn_id: decisions.get(taskA), task_id: taskA, reference: args.reference, text: '窗口 A 的补充' };
      },
      'authorize-page': assert.fail, 'publish-page': assert.fail, submit: assert.fail
    } }));
    const port = await listen(hostServer);
    t.after(() => close(hostServer));
    const host = createHostClient('http://127.0.0.1:' + port + '/weixin', capability);
    return { host, bridge: createBridge({ store: f.store, binding: scoped, host, pages: {}, publicOrigin: origin,
      channel: simulatedChannel(sent), channelStatus: () => 'online', reportError: error => errors.push(error) }) };
  }
  const first = await openWindow(taskA);
  const scope = { binding_id: binding.id, account_id: binding.accountId, conversation_id: binding.conversationId,
    principal: binding.principal, workspace: binding.workspace, instance: binding.instance };
  await assert.rejects(first.host('turn', scope), { status: 403 });
  await assert.rejects(first.host('turn', { ...scope, bound_task_id: taskB }), { status: 403 });
  assert.equal(decisions.size, 0);
  const sameEvent = inbound(15, '继续');
  first.bridge.receive(sameEvent);
  await first.bridge.tick();
  assert.equal(sent[0].content.text, '【任务 ' + taskA + '】本窗口');
  f.restart();
  const second = await openWindow(taskB);
  second.bridge.receive(sameEvent);
  await second.bridge.tick();
  assert.equal(sent[1].content.text, '【任务 ' + taskB + '】本窗口');
  assert.notEqual(decisions.get(taskA), decisions.get(taskB));
  assert.notEqual(sent[0].request_id, sent[1].request_id);
  await assert.rejects(second.bridge.invoke('weixin_publish_reply', { request_id: randomUUID(), reference: 'a-late' }), { status: 404 });
  second.bridge.receive(inbound(16, '另一个窗口'));
  await second.bridge.tick();
  assert.deepEqual(errors, ['turn']);
  assert.equal(sent.length, 2);
});

test('实际适配器入口要求任务窗口，同一微信会话只允许一个活动绑定', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-window-lease-'));
  const channelServer = http.createServer((req, res) => res.writeHead(404).end('{}'));
  const service = join(packageRoot, 'adapters', 'codeflowmu', 'service.mjs');
  let first;
  try {
    const channelPort = await listen(channelServer);
    async function configuration(name, taskId) {
      const reserved = http.createServer();
      const port = await listen(reserved);
      await close(reserved);
      const path = join(directory, name + '.json');
      const hostUrl = 'http://127.0.0.1:' + channelPort + '/weixin';
      await writeFile(path, JSON.stringify({ binding: { ...binding, taskId }, publicOrigin: origin, hostUrl, pageEntry: service }));
      return { ...process.env, LOCALAPPDATA: directory, CFM_WEIXIN_CONFIG: path, CFM_WEIXIN_DATA_DIR: join(directory, name),
        CFM_WEIXIN_PORT: String(port), CFM_WEIXIN_CAPABILITY: capability, CFM_WEIXIN_HOST_CAPABILITY: capability,
        WX_MCP_PORT: String(channelPort), WX_MCP_TOKEN: capability, PAGE_MCP_PORT: String(channelPort), PAGE_MCP_CAPABILITY: capability };
    }
    const noWindow = spawnSync(process.execPath, [service], { env: await configuration('missing'), encoding: 'utf8', timeout: 6000 });
    assert.equal(noWindow.status, 1);
    assert.match(noWindow.stderr, /task_window_required/u);
    first = spawn(process.execPath, [service], { env: await configuration('first', 'TASK-one'), stdio: ['ignore', 'pipe', 'pipe'] });
    const [ready] = await once(first.stdout, 'data', { signal: AbortSignal.timeout(8000) });
    assert.match(ready.toString('utf8'), /已启动/u);
    const second = spawnSync(process.execPath, [service], { env: await configuration('second', 'TASK-two'), encoding: 'utf8', timeout: 6000 });
    assert.equal(second.status, 1);
    assert.match(second.stderr, /conversation_window_in_use/u);
  } finally {
    if (first && first.exitCode === null && first.signalCode === null) {
      const exited = once(first, 'exit');
      first.kill();
      await exited;
    }
    await close(channelServer);
    await rm(directory, { recursive: true, force: true });
  }
});

const ipmEntry = process.env.WX_TEST_IPM_ENTRY;
test('实际即页重放、正式回执防重和项目目录归档重试', {
  skip: !ipmEntry && '设置 WX_TEST_IPM_ENTRY 为即页 bin/mcp.mjs 的绝对路径'
}, async t => {
  const { createPageService } = await import(pathToFileURL(resolve(dirname(ipmEntry), '../src/service.mjs')));
  const f = await createFixture(t);
  const projectDirectory = join(f.dir, 'project');
  const archiveDirectory = join(projectDirectory, 'WXBR');
  await mkdir(projectDirectory);
  assert.throws(() => createProjectArchive('relative/project'), /invalid_project_directory/u);
  const archive = createProjectArchive(projectDirectory);
  let archiveAttempts = 0;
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
  const browser = createMobilePageServer({ origin, pageService, authenticate(req, { pageId: requestedPage, access }) {
    if (requestedPage !== pageId || (access === 'submit' && req.headers['x-test-access'] !== 'submit')) return null;
    return { principal: req.headers['x-test-principal'], workspace: binding.workspace, task: 'delivery-draft' };
  } });
  const browserPort = await listen(browser);
  t.after(() => close(browser));
  const request_id = randomUUID();
  const specification = {
    title: '交车任务', purpose: '填写交车资料。',
    blocks: [{ kind: 'input', field_ref: 'vehicle' }],
    actions: [{ kind: 'submit_task_draft', reference: 'create' }]
  };
  const receipts = new Map();
  let turnId, followupTurnId, pageId, attempts = 0, turns = 0;
  const sent = [];
  const taskBinding = { ...binding, taskId: 'TASK-INTAKE' };
  const operations = {
    turn(args) {
      turns++;
      assert.equal(args.active_task_id, taskBinding.taskId);
      if (args.text === '还在原任务吗？') {
        followupTurnId = args.turn_id;
        return { kind: 'accepted' };
      }
      turnId = args.turn_id;
      return { kind: 'page', request_id, specification };
    },
    reply(args) {
      return { turn_id: followupTurnId, task_id: taskBinding.taskId, reference: args.reference, text: '稍后的任务说明。' };
    },
    'authorize-page'(args) {
      if (!args.specification.actions.length) return { turn_id: args.turn_id, task_id: taskBinding.taskId };
      return { turn_id: turnId, task_id: taskBinding.taskId, operation_id: 'draft-1', action_kind: 'submit_task_draft', action_reference: 'create' };
    },
    'publish-page'(args) {
      pageId = args.page_id;
      return { url: origin + '/p/' + pageId };
    },
    submit(args) {
      attempts++;
      assert.equal(args.task_id, taskBinding.taskId);
      assert.deepEqual(args.submission.values, { vehicle: '沪A12345' });
      if (!receipts.has(args.idempotency_key)) {
        receipts.set(args.idempotency_key, { idempotency_key: args.idempotency_key, receipt_id: 'receipt-1', status: 'created', task_id: 'TASK-T100',
          private_vehicle: args.submission.values.vehicle });
        throw new Error('正式任务创建后响应丢失');
      }
      return receipts.get(args.idempotency_key);
    }
  };
  const hostServer = http.createServer(createCodeFlowMuHostHandler({ grants: [{ binding: taskBinding, capability }], operations }));
  const hostPort = await listen(hostServer);
  t.after(() => close(hostServer));
  const host = createHostClient('http://127.0.0.1:' + hostPort + '/weixin', capability);
  const init = (language = 'en') => createBridge({
    store: f.store, binding: taskBinding, host, pages, language, publicOrigin: origin, channelStatus: () => 'online',
    channel: simulatedChannel(sent), archiveProjectResult(result) {
      if (++archiveAttempts === 1) throw new Error('project temporarily unavailable');
      return archive(result);
    }
  });
  let bridge = init();
  const message = inbound(10, '帮我发起一个交车任务');
  await bridge.receive(message);
  await bridge.receive(message);
  await bridge.tick();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].content, { type: 'link', title: '[Task TASK-INTAKE] 交车任务', url: origin + '/p/' + pageId });
  const local = createLocalServer({ invoke: (...args) => bridge.invoke(...args) }, capability);
  const localPort = await listen(local);
  t.after(() => close(local));
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [entry],
    env: { CFM_WEIXIN_PORT: String(localPort), CFM_WEIXIN_CAPABILITY: capability }
  }));
  t.after(() => client.close());
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
  const task_id = taskBinding.taskId;
  const status = () => call('weixin_cfm_get_page_status', { task_id, request_id });
  const pageState = page_state => ({ request_id, task_id, page_state, delivery_state: 'accepted' });
  assert.deepEqual(await call('weixin_cfm_get_task_context'), { task_id, workspace: binding.workspace, state: 'online' });
  assert.deepEqual(await status(), pageState('awaiting_submission'));
  const pageArgs = { task_id, request_id, turn_id: turnId, specification };
  assert.deepEqual(await call('weixin_cfm_request_task_page', pageArgs), { request_id, state: 'accepted' });
  assert.deepEqual(await call('weixin_cfm_request_task_page', { ...pageArgs, turn_id: 'a'.repeat(64) }), { code: 'not_found' });
  assert.deepEqual(await call('weixin_cfm_get_page_status', { task_id: 'TASK-foreign', request_id }), { code: 'not_found' });
  const requested = await client.callTool({ name: 'weixin_request_page', arguments: { request_id, specification } });
  assert.deepEqual(requested.structuredContent, { request_id, state: 'accepted' });
  const requestPage = (path, { method = 'GET', headers, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: browserPort, path, method,
      headers: { host: new URL(origin).host, ...headers } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
  const path = '/p/' + pageId;
  assert.equal((await requestPage(path, { headers: { host: '127.0.0.1' } })).status, 404);
  assert.equal((await requestPage(path)).status, 403);
  assert.equal((await requestPage(path + '?k=preview')).status, 404);
  assert.equal((await requestPage('/v1/pages/context', { method: 'POST' })).status, 404);
  const identity = { 'x-test-principal': binding.principal };
  const opened = await requestPage(path, { headers: identity });
  assert.equal(opened.status, 200);
  const html = opened.body;
  assert.match(html, /交车任务/);
  assert.match(html, /<html lang="en">/);
  const [, formToken] = html.match(/name="form_token" value="([^"]+)"/);
  const submit = (vehicle, headers = { ...identity, 'x-test-access': 'submit' }) => requestPage(path + '/submit', {
    method: 'POST', headers: { ...headers, origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ form_token: formToken, action: 'create', 'field.vehicle': vehicle }).toString()
  });
  assert.equal((await submit('沪A12345', {})).status, 403);
  assert.equal((await submit('沪A12345', identity)).status, 403);
  assert.equal((await submit('')).status, 400);
  assert.deepEqual(await Promise.all([submit('沪A12345'), submit('沪A12345')]).then(responses => responses.map(res => res.status)), [303, 303]);
  await bridge.tick();
  assert.equal(receipts.size, 1);
  assert.equal(archiveAttempts, 0);
  await assert.rejects(readdir(archiveDirectory), { code: 'ENOENT' });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].reply_to, message.event_id);
  assert.deepEqual(sent[1].content, { type: 'text', text: '[Task TASK-INTAKE] I received your form and will post the result here once it is confirmed.' });
  assert.deepEqual(await status(), pageState('submission_received'));
  f.restart();
  bridge = init();
  assert.deepEqual(await status(), pageState('submission_received'));
  await bridge.receive(message);
  await bridge.tick();
  assert.equal(archiveAttempts, 1);
  await assert.rejects(readdir(archiveDirectory), { code: 'ENOENT' });
  f.restart();
  bridge = init();
  await bridge.tick();
  await bridge.tick();
  assert.equal(turns, 1);
  assert.equal(attempts, 2);
  assert.equal(receipts.size, 1);
  assert.equal(sent[2].reply_to, message.event_id);
  assert.deepEqual(sent[2].content, { type: 'text', text: '[Task TASK-T100] Created.' });
  assert.equal(sent.length, 3);
  assert.equal(archiveAttempts, 2);
  assert.deepEqual(await status(), { ...pageState('processed'),
    business_receipt: { receipt_id: 'receipt-1', status: 'created', task_id: 'TASK-T100' }, receipt_delivery_state: 'accepted' });
  const files = await readdir(archiveDirectory);
  assert.equal(files.length, 1);
  assert.match(files[0], /TASK-T100-交车任务-[a-f0-9]{8}\.json$/u);
  const saved = JSON.parse(await readFile(join(archiveDirectory, files[0]), 'utf8'));
  assert.equal(saved.workspace, binding.workspace);
  assert.equal(saved.task_id, 'TASK-T100');
  assert.equal(saved.receipt_id, 'receipt-1');
  assert.deepEqual(saved.values, { vehicle: '沪A12345' });
  const followup = inbound(17, '还在原任务吗？');
  bridge.receive(followup);
  await bridge.tick();
  assert.equal(sent.length, 3);

  const late = { task_id, turn_id: followupTurnId, request_id: randomUUID(), reference: 'cfm-late-reply' };
  assert.deepEqual(await call('weixin_cfm_publish_task_reply', { ...late, turn_id: turnId }), { code: 'not_found' });
  assert.deepEqual(await call('weixin_cfm_publish_task_reply', late), { request_id: late.request_id, state: 'queued' });
  assert.deepEqual(await call('weixin_cfm_publish_task_reply', { ...late, turn_id: turnId }), { code: 'not_found' });
  await bridge.tick();
  assert.equal(sent[3].reply_to, followup.event_id);
  assert.equal(sent[3].content.text, '[Task TASK-INTAKE] 稍后的任务说明。');

  const progress = { task_id, turn_id: followupTurnId, request_id: randomUUID(), specification: {
    title: '交车进度', purpose: '查看当前进度。', blocks: [{ kind: 'narrative', text: '资料已核对。' }], actions: []
  } };
  assert.deepEqual(await call('weixin_cfm_request_task_page', progress), { request_id: progress.request_id, state: 'queued' });
  const progressKey = { task_id, request_id: progress.request_id };
  assert.deepEqual(await call('weixin_cfm_get_page_status', progressKey), { ...progressKey, page_state: 'queued', delivery_state: 'queued' });
  await bridge.tick();
  assert.equal(sent[4].reply_to, followup.event_id);
  assert.deepEqual(await call('weixin_cfm_get_page_status', progressKey), { ...progressKey, page_state: 'read_only', delivery_state: 'accepted' });
});
