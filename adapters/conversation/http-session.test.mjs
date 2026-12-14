import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const { askHost } = await import(pathToFileURL(join(packageRoot, 'adapters/conversation/provider.mjs')));
const { answerRoomTurn } = await import(pathToFileURL(join(packageRoot, 'adapters/conversation/room-service.mjs')));
const { openStore } = await import(pathToFileURL(join(packageRoot, 'adapters/store.mjs')));

test('HTTP 会话事件按回执读取本轮结果，断线恢复不重复提交，交叉输入不会串话', async t => {
  const tokenEnv = 'WX_CONVERSATION_HTTP_TEST';
  const oldToken = process.env[tokenEnv];
  process.env[tokenEnv] = 'fixture-secret-not-shared-with-subprocesses';
  t.after(() => {
    if (oldToken === undefined) delete process.env[tokenEnv];
    else process.env[tokenEnv] = oldToken;
  });
  let mode = 'normal', submissions = 0, historyReads = 0;
  const event = (id, type, extra = {}) => ({ id, type, session_id: 'sesn-test',
    processed_at: '2026-01-01T00:00:00Z', ...extra });
  const previous = event('older', 'user.message');
  const current = index => event('receipt-' + index, 'user.message');
  const textPart = text => ({ type: 'text', text });
  const server = createServer(async (req, res) => {
    const send = (data, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (req.headers.authorization !== 'Bearer fixture-secret-not-shared-with-subprocesses') return send({}, 401);
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/v3/sessions/sesn-test' && req.method === 'GET') {
      return send({ id: 'sesn-test', status: mode === 'busy' ? 'running' : 'idle' });
    }
    if (url.pathname !== '/api/v3/sessions/sesn-test/events') return send({}, 404);
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { events } = JSON.parse(Buffer.concat(chunks).toString());
      if (events[0]?.content?.[0]?.text !== '【微信 · 老朱】\n继续这个任务') return send({}, 422);
      const user = current(++submissions);
      return send({ data: [{ ...user, processed_at: null }] });
    }
    if (url.searchParams.get('limit') === '1') return send({ data: [previous] });
    historyReads++;
    if (url.searchParams.get('page') === 'older-page') {
      return send({ data: [current(submissions), ...(mode === 'interleaved-before' ? [event('foreign-before', 'user.message')] : []),
        previous, event('old-assistant', 'agent.message', { content: [textPart('旧答复')] })] });
    }
    const latest = [
      event('finished', 'session.status_idle', { stop_reason: { type: mode === 'failed' ? 'error' : 'end_turn' } }),
      event('answer', 'agent.message', { content: [textPart('本轮答复'), { type: 'image', source: {} }] })
    ];
    if (mode === 'interleaved-after') latest.push(event('foreign-after', 'user.message'));
    if (mode === 'wrong-session') latest[1].session_id = 'sesn-other';
    return send({ data: latest, next_page: 'older-page' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const target = { name: 'HTTP 会话示例', kind: 'http-session-events', sessionId: 'sesn-test', tokenEnv,
    endpoint: 'http://127.0.0.1:' + server.address().port + '/api/v3' };

  let receipt;
  const options = { sourceName: '老朱', onQueued: value => { receipt = value; } };
  assert.equal(await askHost(target, '继续这个任务', options), '本轮答复');
  assert.deepEqual(receipt, { id: 'receipt-1', previous: 'older' });
  assert.equal(submissions, 1);
  assert.equal(await askHost(target, '恢复时不再发送', { recover: true, hostReceipt: receipt }), '本轮答复');
  assert.equal(submissions, 1);
  assert.equal(historyReads, 4);
  await assert.rejects(askHost(target, '恢复时不再发送', { recover: true }), /host_receipt_missing/u);
  assert.equal(submissions, 1);
  mode = 'busy';
  await assert.rejects(askHost(target, '继续这个任务', options), /host_session_busy/u);
  assert.equal(submissions, 1);
  for (const state of ['interleaved-before', 'interleaved-after', 'wrong-session', 'failed']) {
    mode = state;
    const reason = state.startsWith('interleaved') ? /host_session_interleaved/u
      : state === 'wrong-session' ? /host_invalid_response/u : /host_turn_failed/u;
    await assert.rejects(askHost(target, '继续这个任务', options), reason);
  }
  assert.equal(submissions, 5);
});

test('房间适配器调用两个独立 HTTP 会话，复用上下文和重复投递编号', async t => {
  const tokenEnv = 'WX_CONVERSATION_HTTP_ROOM_TEST';
  const old = process.env[tokenEnv];
  process.env[tokenEnv] = 'fixture-room-token';
  const received = new Map();
  const server = createServer(async (req, res) => {
    const send = (data, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    if (req.headers.authorization !== 'Bearer fixture-room-token') return send({}, 401);
    const url = new URL(req.url, 'http://127.0.0.1');
    const match = /^\/api\/sessions\/(docs|analysis)(\/events)?$/u.exec(url.pathname);
    if (!match) return send({}, 404);
    const [, session_id, events] = match;
    if (!events) return send({ id: session_id, status: 'idle' });
    const item = (type, extra = {}) => ({ id: type, type, session_id, processed_at: '2026-01-01T00:00:00Z', ...extra });
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const text = JSON.parse(Buffer.concat(chunks).toString()).events[0].content[0].text;
      received.set(session_id, JSON.parse(text.slice(text.indexOf('\n') + 1)));
      return send({ data: [item('user.message', { processed_at: null })] });
    }
    if (url.searchParams.get('limit') === '1') return send({ data: [] });
    return send({ data: [item('session.status_idle', { stop_reason: { type: 'end_turn' } }),
      item('agent.message', { content: [{ type: 'text', text: session_id + ' result' }] }), item('user.message')] });
  });
  const store = openStore(':memory:');
  t.after(async () => {
    store.close();
    if (old === undefined) delete process.env[tokenEnv]; else process.env[tokenEnv] = old;
    await new Promise(resolve => server.close(resolve));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';
  const names = ['文档助手', '分析助手'];
  const targets = new Map(names.map((name, index) => [name, {
    name, kind: 'http-session-events', sessionId: ['docs', 'analysis'][index], tokenEnv, endpoint
  }]));
  const delivered = [];
  const services = { targets, store, channel: async (_tool, args) => { delivered.push(args); } };
  const history = [{ sender: 'A', text: '这个任务的预算是 100 元。' }];
  const turn = { account_id: 'training', conversation_id: 'chat', event_id: 'room-event',
    content: { type: 'text', text: '@文档助手 @分析助手 请核对预算。' }, room: { room_id: 'room', name: '评审', mentions: names, history } };
  await answerRoomTurn(turn, services);
  await answerRoomTurn(turn, services);
  assert.deepEqual([...received.keys()].sort(), ['analysis', 'docs']);
  for (const input of received.values()) assert.deepEqual(input.history, history);
  assert.deepEqual(delivered.map(r => [r.room_assistant, r.content.text]).sort(),
    [['分析助手', 'analysis result'], ['文档助手', 'docs result']].sort());
  assert.ok(delivered.every(r => r.reply_to === turn.event_id));
  assert.equal(new Set(delivered.map(r => r.request_id)).size, 2);
});


test('工作台请求通过已配置的会话路径发出，独立于聊天轮次', async t => {
  const {openCfmWorkbench} = await import(pathToFileURL(join(packageRoot, 'adapters/conversation/http-session.mjs')));
  const requestId = 'd'.repeat(64);
  const expected = '[打开 CodeFlowMu 工作台](https://gateway.test/apps/cfm-weixin-workbench/)';
  const calls = [];
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({path:req.url,method:req.method,auth:req.headers.authorization,body:JSON.parse(Buffer.concat(chunks).toString())});
    res.writeHead(req.url === '/api/connect/weixin/task/sessions/task-16/quick-action' ? 200 : 404,
      {'content-type':'application/json'}).end(JSON.stringify({text:expected}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const target = { name:'任务 16',kind:'http-session-events',sessionId:'task-16',
    endpoint:'http://127.0.0.1:'+server.address().port+'/api/connect/weixin/task',tokenEnv:'WX_CONVERSATION_HTTP_TEST'};
  assert.equal(await openCfmWorkbench(target,requestId,{WX_CONVERSATION_HTTP_TEST:'fixture-token'}),expected);
  assert.deepEqual(calls,[{path:'/api/connect/weixin/task/sessions/task-16/quick-action',method:'POST',
    auth:'Bearer fixture-token',body:{action:'workbench',request_id:requestId}}]);
});
