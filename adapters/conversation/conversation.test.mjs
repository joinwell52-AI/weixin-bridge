import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const load = name => import(pathToFileURL(join(packageRoot, 'adapters', name)));
const { openStore } = await load('store.mjs');
const { createConversationBridge } = await load('conversation/bridge.mjs');
const { askHost } = await load('conversation/provider.mjs');

test('两种宿主协议恢复指定会话，只回传本轮的最终答复', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'wx-host-protocol-test-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const script = join(workspace, 'fixture.mjs');
  await writeFile(script, `
    import { createInterface } from 'node:readline';
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
    const result = (id, value) => send({ id, result: value });
    const notify = (method, params) => send({ method, params });
    const codex = process.argv[2] === 'app-server';
    let session;
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') result(id, codex ? {} : { agentCapabilities: { loadSession: true } });
      if (method === 'thread/resume') {
        session = params.threadId;
        result(id, { thread: { id: session, cwd: session === 'foreign' ? 'unrelated-directory' : process.cwd() } });
      }
      if (method === 'turn/start') {
        if (params.threadId !== session) process.exit(1);
        const scope = { threadId: session, turnId: 'new-turn' };
        const out = session + ': ' + params.input[0].text;
        notify('item/completed', { ...scope, item: { type: 'agentMessage', phase: 'commentary', text: 'discard progress' } });
        notify('item/completed', { ...scope, item: { type: 'agentMessage', phase: 'final_answer', text: out } });
        notify('turn/completed', { threadId: session, turn: { id: 'new-turn', status: 'completed' } });
        result(id, { turn: { id: 'new-turn' } });
      }
      if (method === 'session/load') {
        if (params.cwd !== process.cwd()) process.exit(1);
        session = params.sessionId;
        notify('session/update', { sessionId: session, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old history' } } });
        result(id, {});
      }
      if (method === 'session/prompt') {
        if (params.sessionId !== session) process.exit(1);
        for (const text of [session + ': ', params.prompt[0].text]) notify('session/update', {
          sessionId: session, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
        });
        result(id, { stopReason: 'end_turn' });
      }
    }
  `);
  const target = { command: process.execPath, args: [script], workspace };
  assert.equal(await askHost({ ...target, kind: 'codex', sessionId: 'codex-test' }, '继续'), 'codex-test: 继续');
  await assert.rejects(askHost({ ...target, kind: 'codex', sessionId: 'foreign' }, '忽略'), /host_session_mismatch/);
  assert.equal(await askHost({ ...target, kind: 'cursor', sessionId: 'Cursor-Test' }, '追问'), 'Cursor-Test: 追问');
});

test('微信轮次绑定原宿主，切换不改迟到回复，重启不重复提交', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wx-conversation-store-test-'));
  const file = join(root, 'state.sqlite');
  let store = openStore(file);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const scope = createHash('sha256').update(JSON.stringify(['codex', 'original'])).digest('hex');
  const targetBase = { command: process.execPath, args: [], workspace: root };
  const targets = [{ ...targetBase, name: '官网', kind: 'codex', sessionId: 'project-A' },
    { ...targetBase, name: '报表', kind: 'cursor', sessionId: 'project-B' }];
  const delivered = [];
  const calls = [];
  const first = Promise.withResolvers();
  const ask = async (target, text) => {
    calls.push([target.sessionId, text]);
    return target.kind === 'codex' ? first.promise : '报表内容 https://not-approved.test/';
  };
  const channel = async (tool, args) => {
    assert.equal(tool, 'weixin_send_message');
    assert.equal(args.conversation_id, 'original');
    delivered.push(args);
    return { state: 'queued' };
  };
  const start = () => createConversationBridge({ store, channel, ask, account: 'codex', conversation: 'original', targets, initialTarget: '官网' });
  const event = (id, text) => ({ account_id: 'codex', conversation_id: 'original', event_id: id,
    can_reply: true, content: { type: 'text', text } });
  let bridge = start();
  const initial = event('a', '继续官网');
  bridge.receive(initial);
  bridge.receive(initial);
  bridge.receive({ ...event('foreign', '错误的会话'), conversation_id: 'other' });
  await bridge.tick();
  bridge.receive(event('choose', '切到 报表'));
  bridge.receive(event('b', '继续报表'));
  await bridge.tick();
  first.resolve('官网的迟到答复');
  await bridge.idle();
  await bridge.tick();
  assert.deepEqual(calls, [['project-A', '继续官网'], ['project-B', '继续报表']]);
  assert.match(delivered.find(item => item.reply_to === 'a').content.text, /^【官网】/u);
  assert.equal(delivered.find(item => item.reply_to === 'b').content.text, '【报表】报表内容 [链接请在电脑查看]');
  store.put(scope, 'message', 'interrupted', { name: '官网', state: 'running', text: '未知结果' });
  store.close();
  store = openStore(file);
  bridge = start();
  bridge.receive(initial);
  bridge.receive(event('follow', '再追问一下'));
  await bridge.tick();
  await bridge.idle();
  await bridge.tick();
  assert.deepEqual(calls.at(-1), ['project-B', '再追问一下']);
  assert.equal(calls.length, 3);
  assert.match(delivered.find(item => item.reply_to === 'interrupted').content.text, /电脑上核对/u);
  assert.equal(delivered.filter(item => item.reply_to === 'a').length, 1);
});
