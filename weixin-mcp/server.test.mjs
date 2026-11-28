import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const secret = randomBytes(32).toString('base64url');
const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
function client(t, port, token = secret, version = '2025-11-25') {
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, CFM_WEIXIN_PORT: port, CFM_WEIXIN_CAPABILITY: token },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  });
  const stopped = once(child, 'exit');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', x => { stderr += x; });
  const waiting = new Map();
  const reader = createInterface({ input: child.stdout, terminal: false });
  reader.on('line', line => {
    const msg = JSON.parse(line);
    assert.equal(msg.jsonrpc, '2.0');
    assert(!line.includes(secret), 'MCP output exposed token');
    assert(waiting.has(msg.id), 'Unexpected response or unsolicited notification');
    waiting.get(msg.id)(msg);
    waiting.delete(msg.id);
  });
  let seq = 0;
  const send = obj => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  const rpc = (method, params = {}) => new Promise(resolve => {
    const id = ++seq;
    waiting.set(id, resolve);
    send({ method, params, id });
  });
  t.after(async () => {
    child.stdin.end();
    await stopped;
    assert.equal(stderr, '');
    assert.equal(waiting.size, 0);
  });
  return {
    rpc,
    async init() {
      const { result } = await rpc('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test-client', version: '1' } });
      send({ method: 'notifications/initialized' });
      return result;
    },
    async call(name, args) {
      const response = await rpc('tools/call', { name, arguments: args });
      assert.deepEqual(JSON.parse(response.result.content[0].text), response.result.structuredContent);
      return response.result;
    }
  };
}
async function mock(t, handler) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const args = JSON.parse(raw);
    calls.push({ path: req.url, args, method: req.method, auth: req.headers.authorization });
    await handler(req, res, args);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: String(server.address().port), calls };
}
const json = (res, payload, code = 200) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
};
const opts = { timeout: 10000 };

const composed = {
  title:'本次维修预算核对', purpose:'查看费用构成并补充差额说明。',
  blocks:[
    {kind:'narrative',text:'请核对下列费用，如有差额请填写原因。'},
    {kind:'facts',source_ref:'budget_summary'},
    {kind:'table',source_ref:'repair_rows',columns:['item','amount']},
    {kind:'input',field_ref:'reason'}
  ],
  actions:[{kind:'submit_response',reference:'response_1'}]
};
test('stdio discovery, legacy calls and CodeFlowMu task-scoped tools', opts, async t => {
  const task_id = 'TASK-delivery';
  const turn_id = 'a'.repeat(64);
  const local = await mock(t, (req, res, args) => {
    assert.equal(req.headers.host, '127.0.0.1:' + local.port);
    assert.equal(req.headers.authorization, 'Bearer ' + secret);
    assert.equal(req.headers['content-type'], 'application/json');
    if (req.url === '/v1/cfm/task/context') return json(res, { task_id, state: 'online', workspace: 'pilot', credential: secret });
    if (req.url === '/v1/cfm/task/page-status') {
      return json(res, { request_id: args.request_id, task_id, page_state: 'processed', delivery_state: 'accepted',
        receipt_delivery_state: 'queued', business_receipt: { status: 'created', task_id: 'TASK-created', receipt_id: 'receipt-1',
          credential: secret }, values: { private: secret } });
    }
    const state = { status: 'online', reply: 'accepted', page: 'queued', delivery: 'sending' }[req.url.split('/').pop()];
    json(res, { state, request_id: args.request_id, url: 'https://should-never-be-returned.example', credential: secret });
  });
  const c = client(t, local.port);
  assert.equal((await c.rpc('tools/list')).error.code, -32002);
  assert.equal((await c.init()).protocolVersion, '2025-11-25');
  assert.deepEqual((await c.rpc('ping')).result, {});
  const listed = (await c.rpc('tools/list')).result.tools;
  assert.deepEqual(listed.map(t => t.name).sort(), ['weixin_cfm_get_page_status', 'weixin_cfm_get_task_context',
    'weixin_cfm_publish_task_reply', 'weixin_cfm_request_task_page', 'weixin_channel_status', 'weixin_delivery_status',
    'weixin_publish_reply', 'weixin_request_page']);
  assert.deepEqual((await c.call('weixin_channel_status', {})).structuredContent, { state: 'online' });
  const id = randomUUID();
  assert.deepEqual((await c.call('weixin_publish_reply', { reference: 'r-001', request_id: id })).structuredContent, { request_id: id, state: 'accepted' });
  const pages = [composed, {
    title: '对照进度', purpose: '按对话需要先展示表格，再解释进度。',
    blocks:[{kind:'table',source_ref:'progress_rows'}, {kind:'narrative',text:'可返回聊天继续提问。'}], actions:[]
  }];
  for (const specification of pages) {
    const request_id = randomUUID();
    const args = { specification, request_id };
    assert.deepEqual((await c.call('weixin_request_page',args)).structuredContent,{ request_id,state:'queued' });
    assert.deepEqual(local.calls.at(-1).args,args);
  }
  assert.deepEqual((await c.call('weixin_delivery_status', { request_id: id })).structuredContent, { request_id: id, state: 'sending' });
  const scoped = { task_id, turn_id, request_id: id };
  assert.deepEqual((await c.call('weixin_cfm_get_task_context', {})).structuredContent, { task_id, workspace: 'pilot', state: 'online' });
  assert.deepEqual((await c.call('weixin_cfm_publish_task_reply', { ...scoped, reference: 'reply-1' })).structuredContent,
    { request_id: id, state: 'accepted' });
  assert.deepEqual((await c.call('weixin_cfm_request_task_page', { ...scoped, specification: composed })).structuredContent,
    { request_id: id, state: 'queued' });
  assert.deepEqual((await c.call('weixin_cfm_get_page_status', { task_id, request_id: id })).structuredContent,
    { request_id: id, task_id, page_state: 'processed', delivery_state: 'accepted',
      receipt_delivery_state: 'queued', business_receipt: { status: 'created', task_id: 'TASK-created', receipt_id: 'receipt-1' } });
  assert(local.calls.every(call => call.method === 'POST'));
  assert.deepEqual(local.calls.map(call => call.path), ['/v1/channel/status','/v1/channel/reply', ...Array(2).fill('/v1/channel/page'),
    '/v1/channel/delivery', '/v1/cfm/task/context', '/v1/cfm/task/reply', '/v1/cfm/task/page', '/v1/cfm/task/page-status']);
});
test('invalid calls never reach local service', opts, async t => {
  const local = await mock(t, (_q,r) => json(r, {}));
  const c = client(t, local.port, secret, '2025-06-18');
  assert.equal((await c.init()).protocolVersion, '2025-06-18');
  const id = randomUUID();
  const bad = [
    ['weixin_channel_status', { role: 'PM-01' }],
    ['weixin_request_page', { view: 'task', request_id: id }],
    ['weixin_request_page', { view: 'approval', reference: 'T-1', request_id:id, decision:'approve' }],
    ['weixin_request_page', { view: 'create', request_id:id, recipient:'someone' }],
    ['weixin_request_page', { view: 'create', request_id:id, url:'http://127.0.0.1/' }],
    ['weixin_request_page', { view: 'progress', request_id:id, reference:'https://bad.example' }],
    ['weixin_request_page', { view: 'anything', request_id:id, reference:'T-1' }],
    ['weixin_publish_reply', { request_id:id, reference:'../other/chat' }],
    ['weixin_publish_reply', { request_id:id, reference:'r-001', text:'arbitrary' }],
    ['weixin_publish_reply', { request_id:id }],
    ['weixin_delivery_status', { request_id:'not-uuid' }],
    ['weixin_delivery_status', { request_id:id, target:'other' }],
    ['weixin_cfm_get_task_context', { task_id: 'TASK-another' }],
    ['weixin_cfm_get_page_status', { task_id: 'other', request_id: id }],
    ['weixin_cfm_publish_task_reply', { task_id: 'TASK-one', turn_id: 'forged', request_id: id, reference: 'ref' }],
    ['weixin_cfm_request_task_page', { task_id: 'TASK-one', request_id: id, specification: composed }]
  ];
  const invalidSpecs = [
    {...composed, title:'<script>alert(1)</script>'},
    {...composed, purpose:'查看 https://example.org'},
    {...composed, title:'   '},
    {...composed, title:'文'.repeat(81)},
    {...composed, recipient:'other'},
    {...composed, blocks:[]},
    {...composed, blocks:Array(17).fill({kind:'narrative',text:'说明'})},
    {...composed, blocks:[{kind:'iframe',src:'about:blank'}]},
    {...composed, blocks:[{kind:'facts',source_ref:'costs',facts:{amount:999}}]},
    {...composed, blocks:[{kind:'table',source_ref:'costs',query:'SELECT * FROM private'}]},
    {...composed, blocks:[{kind:'table',source_ref:'facts',columns:['amount','amount']}]},
    {...composed, blocks:[{kind:'table',source_ref:'facts',columns:['other.amount']}]},
    {...composed, blocks:[{kind:'input',field_ref:'../hidden'}]},
    {...composed, blocks:[{kind:'input',field_ref:'note',value:'prefilled'}]},
    {...composed, actions:[{kind:'run_script',reference:'reply'}]},
    {...composed, actions:[{kind:'decide_approval',reference:'approval',decision:'approve'}]},
    {...composed, actions:[{kind:'ask_followup',reference:'https://example.org/r'}]},
    {...composed, actions:Array(5).fill({kind:'ask_followup',reference:'ask'})}
  ];
  for (const specification of invalidSpecs) bad.push(['weixin_request_page',{request_id:id,specification}]);
  for (const [name,args] of bad) {
    const result = await c.call(name,args);
    assert.equal(result.isError,true);
    assert.equal(result.structuredContent.code,'invalid_arguments');
  }
  assert.equal((await c.rpc('tools/call', {name:'weixin_approve',arguments:{}})).error.code,-32602);
  assert.equal(local.calls.length, 0);
});
test('no scoped secret or valid loopback port still permits installer discovery only', opts, async t => {
  const local = await mock(t, (_q,r) => json(r, {}));
  for (const [port, token] of [[local.port,''],[local.port,'bad\nheader'],['65536',secret],['127.0.0.1:' + local.port,secret]]) {
    const c = client(t, port, token, '2099-01-01');
    assert.equal((await c.init()).protocolVersion,'2025-11-25');
    assert.equal((await c.rpc('tools/list')).result.tools.length,8);
    const result = await c.call('weixin_channel_status',{});
    assert.equal(result.isError,true);
    assert.equal(result.structuredContent.code,'connector_unavailable');
  }
  assert.equal(local.calls.length,0);
});
test('companion denial, wrong request id, unknown states and redirects fail closed', opts, async t => {
  const redirect = await mock(t, (_q,r) => json(r,{ state:'online' }));
  const wrongScope = randomBytes(32).toString('base64url');
  const id = randomUUID();
  const local = await mock(t, (q,r,args) => {
    if (q.headers.authorization !== 'Bearer ' + secret) return json(r,{ secret },403);
    if (q.url.endsWith('/reply')) return json(r,{state:'accepted',request_id:randomUUID()});
    if (q.url.endsWith('/delivery')) return json(r,{state:secret,request_id:args.request_id});
    if (q.url.endsWith('/page-status')) return json(r,{task_id:'TASK-other',page_state:'queued',delivery_state:'accepted',request_id:args.request_id});
    r.writeHead(307,{location:'http://127.0.0.1:' + redirect.port + '/no'});
    r.end();
  });
  const c = client(t,local.port);
  await c.init();
  assert.equal((await c.call('weixin_channel_status',{})).structuredContent.code,'companion_unavailable');
  assert.equal(redirect.calls.length,0);
  assert.equal((await c.call('weixin_publish_reply',{reference:'r-1',request_id:id})).structuredContent.code,'invalid_companion_response');
  assert.equal((await c.call('weixin_delivery_status',{request_id:id})).structuredContent.code,'invalid_companion_response');
  assert.equal((await c.call('weixin_cfm_get_page_status',{task_id:'TASK-original',request_id:id})).structuredContent.code,'invalid_companion_response');
  const denied = client(t,local.port,wrongScope);
  await denied.init();
  const result = await denied.call('weixin_channel_status',{});
  assert.equal(result.isError,true);
  assert.equal(result.structuredContent.code,'scope_denied');
});

// 契约示例：真实后端必须自行实现权限核对和幂等，stdio 客户端不会替它持有业务状态。
test('reply fixture keeps saved content, verifies scope and shares one delivery across automatic/manual requests', opts, async t => {
  const accepted = [];
  const requestMap = new Map();
  const bound = { task: 'T1', person: 'P1' };
  const stored = new Map([
    ['R1', { task: 'T1', visibility: 'public', author: 'PM', text: '任务一已收到。' }],
    ['R2', { task: 'T2', visibility: 'public', author: 'PM', text: '任务二。' }],
    ['R3', { task: 'T1', visibility: 'private', author: 'PM', text: '内部草稿。' }]
  ]);
  const publish = (id, ref) => {
    const msg = stored.get(ref);
    if (!msg || msg.task !== bound.task || msg.visibility !== 'public' || msg.author !== 'PM') return 404;
    if (requestMap.has(id) && requestMap.get(id) !== ref) return 409;
    requestMap.set(id, ref);
    if (!accepted.some(entry => entry.ref === ref)) accepted.push({ ref, recipient: bound.person, body: msg.text });
    return 200;
  };
  assert.equal(publish(randomUUID(), 'R1'), 200); // 常驻服务已经自动发出保存的 R1。
  const local = await mock(t, (_req, res, args) => {
    const code = publish(args.request_id, args.reference);
    json(res, code === 200 ? { request_id:args.request_id,state:'accepted' } : {}, code);
  });
  const c = client(t, local.port);
  await c.init();
  const id = randomUUID();
  for (const request_id of [id,id,randomUUID()]) {
    assert.equal((await c.call('weixin_publish_reply',{ reference:'R1', request_id })).structuredContent.state,'accepted');
  }
  for (const ref of ['R2','R3','missing']) {
    assert.equal((await c.call('weixin_publish_reply',{reference:ref, request_id:randomUUID()})).structuredContent.code,'not_found');
  }
  assert.deepEqual(accepted,[{ref:'R1',recipient:'P1',body:'任务一已收到。'}]);
});
