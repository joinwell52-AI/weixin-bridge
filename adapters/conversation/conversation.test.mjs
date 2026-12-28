import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const load = name => import(pathToFileURL(join(packageRoot, 'adapters', name)));
const { openStore } = await load('store.mjs');
const { createConversationBridge } = await load('conversation/bridge.mjs');
const { conversationScope, conversationTargetKey, readConversationProfile } = await load('conversation/config.mjs');
const { askHost, resolveManagedCodexCommand } = await load('conversation/provider.mjs');
const { askCurrentWindow, registerWindowTargets, runWindowTool } = await load('conversation/window-queue.mjs');

test('CodexMM 与普通桌面共享微信桥，按会话分别定位，冲突时不投递',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {profileForThread}=await load('conversation/provider.mjs');
  const user=await mkdtemp(join(tmpdir(),'wx-profiles-'));
  t.after(()=>rm(user,{recursive:true,force:true}));
  const local=join(user,'AppData','Local');
  const root=join(local,'Programs','CodexMM Launcher','.picker-profile');
  const homes=[join(user,'.codex'),join(root,'codex')];
  for(const [i,dir] of homes.entries()){
    await mkdir(dir,{recursive:true});
    const db=new DatabaseSync(join(dir,'state_5.sqlite'));
    db.exec("CREATE TABLE threads(id TEXT, archived INTEGER); INSERT INTO threads VALUES ('duplicate',0)");
    db.prepare('INSERT INTO threads VALUES (?,0)').run(String(i));db.close();
  }
  for (const base of [local,join(root,'localappdata')]){
    const env={USERPROFILE:user,LOCALAPPDATA:base};
    for(const [i,dir] of homes.entries())assert.equal(profileForThread(String(i),env).CODEX_HOME,dir);
    assert.throws(()=>profileForThread('duplicate',env),/ambiguous_codex_thread/);
  }
});

test('Windows Codex 更新移除旧版程序后仍使用原会话的宿主配置', { skip: process.platform !== 'win32' }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'wx-codex-upgrade-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const bin = join(profile, 'OpenAI', 'Codex', 'bin');
  const oldCommand = join(bin, 'aaaaaaaaaaaaaaaa', 'codex.exe');
  const currentFolder = join(bin, 'bbbbbbbbbbbbbbbb');
  const currentCommand = join(currentFolder, 'codex.exe');
  const env = { LOCALAPPDATA: profile, PATH: currentFolder };
  await mkdir(currentFolder, { recursive: true });
  await writeFile(currentCommand, '');
  assert.equal(resolveManagedCodexCommand(oldCommand, env), currentCommand);
  assert.equal(resolveManagedCodexCommand(oldCommand, { LOCALAPPDATA: profile }), currentCommand);
  const custom = join(profile, 'custom', 'codex.exe');
  assert.equal(resolveManagedCodexCommand(custom, env), custom);
});

test('两种宿主协议恢复指定会话，只回传本轮的最终答复', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'wx-host-protocol-test-'));
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await writeFile(join(workspace, 'fixture-history.jsonl'), [
    { type: 'turn_context', payload: { turn_id: 'queued-1', model: 'test-sol' } },
    { type: 'turn_context', payload: { turn_id: 'unused', model: 'other-model' } }
  ].map(value => JSON.stringify(value)).join('\n'));
  const script = join(workspace, 'fixture.mjs');
  await writeFile(script, `
    import { appendFile, readFile } from 'node:fs/promises';
    import { createInterface } from 'node:readline';
    if (process.argv[2] === 'queue') {
      const text = process.argv.find(arg => arg.startsWith('--message=')).slice(10);
      await appendFile('queued.jsonl', JSON.stringify(text) + '\\n');
      process.exit(0);
    }
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
    const result = (id, value) => send({ id, result: value });
    const notify = (method, params) => send({ method, params });
    const codex = process.argv[2] === 'app-server';
    const generic = process.argv[2]?.startsWith('--fixture-');
    if (generic && (process.argv.length !== 3 || process.env.WX_MCP_TOKEN || process.env.WX_FORM_CAPABILITY)) process.exit(1);
    let session;
    let turnReads = 0;
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') result(id, codex ? {} : {
        protocolVersion: process.argv[2] === '--fixture-version-2' ? 2 : 1,
        agentCapabilities: process.argv[2] === '--fixture-resume-only' ? { sessionCapabilities: { resume: {} } } :
          { loadSession: process.argv[2] !== '--fixture-no-resume' }
      });
      if (method === 'thread/read') result(id, { thread: { id: params.threadId, cwd: process.cwd(), path: process.cwd() + '/fixture-history.jsonl' } });
      if (method === 'thread/turns/list') {
        const queued = (await readFile('queued.jsonl', 'utf8')).trim().split('\\n').map(JSON.parse);
        const delayed = params.threadId === 'delayed-thread' && turnReads++ === 0 && !params.cursor;
        const visible = delayed ? [] : queued;
        result(id, { ...(delayed && {nextCursor:'older'}), data: [{ status: 'completed', items: [
          { type: 'userMessage', content: [{ type: 'text', text: 'unrelated message' }] },
          { type: 'agentMessage', text: 'ignore unrelated answer' }
        ] }, ...visible.map((text, index) => ({ id: 'queued-' + index, status: 'completed', items: [
          { type: 'userMessage', content: [{ type: 'text', text }] },
          { type: 'agentMessage', phase: 'commentary', text: 'ignore status update' },
          { type: 'agentMessage', phase: 'final_answer', text: '原会话回复' }
        ] }))] });
      }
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
      if (method === 'session/load' || method === 'session/resume') {
        const expected = process.argv[2] === '--fixture-resume-only' ? 'session/resume' : 'session/load';
        if (method !== expected || params.cwd !== process.cwd() || params.mcpServers.length) process.exit(1);
        session = params.sessionId;
        notify('session/update', { sessionId: session, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old history' } } });
        result(id, { configOptions: [{ category: 'model', type: 'select', currentValue: 'auto' }] });
      }
      if (method === 'session/prompt') {
        if (params.sessionId !== session) process.exit(1);
        notify('session/update', { sessionId: 'wrong-session', update: { sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'another session' } } });
        notify('session/update', { sessionId: session, update: {sessionUpdate: 'config_option_update',
          configOptions: [{category: 'model', type: 'select', currentValue: generic ? process.argv[2].slice(2) : 'test-cursor-model'}]} });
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
  let cursorModel;
  assert.equal(await askHost({ ...target, kind: 'cursor', sessionId: 'Cursor-Test' }, '追问',
    { onModel: value => { cursorModel = value; } }), 'Cursor-Test: 追问');
  assert.equal(cursorModel, 'test-cursor-model');
  for (const name of ['fixture-agent-one', 'fixture-agent-two', 'fixture-resume-only']) {
    const acp = { ...target, kind: 'acp', sessionId: name, args: [script, '--' + name] };
    let model;
    assert.equal(await askHost(acp, '继续', { sourceName: '老朱', onModel: value => { model = value; } }),
      name + ': 【微信 · 老朱】\n继续');
    assert.equal(model, name);
  }
  await assert.rejects(askHost({ ...target, kind: 'acp', sessionId: 'no-resume', args: [script, '--fixture-no-resume'] }, '忽略'), /host_cannot_resume/u);
  await assert.rejects(askHost({ ...target, kind: 'acp', sessionId: 'wrong-version', args: [script, '--fixture-version-2'] }, '忽略'), /host_acp_version_unsupported/u);
  const activeCodex = { ...target, kind: 'codex-queue', sessionId: 'active-thread' };
  const {probeDesktop}=await import('./provider.mjs');
  let probes=0, submissions=0;
  const checkQueueConsumer=()=>probeDesktop(async ({timeout})=>{
    assert.equal(timeout,15000);
    if(++probes<3)throw Object.assign(Error(),{killed:true});
    return {stdout:'open'};
  },{wait:async()=>{}});
  assert.equal(await askHost(activeCodex, '从微信发来的话', { eventId: 'original-event',checkQueueConsumer,onDispatch:()=>submissions++ }), '原会话回复');
  assert.equal(probes,3);
  assert.equal(submissions,1);
  const closedDesktop = async () => { throw new Error('codex_desktop_closed'); };
  await assert.rejects(askHost(activeCodex, '桌面关闭时不提交', {
    eventId: 'offline-event', checkQueueConsumer: closedDesktop, onQueued: () => assert.fail('离线消息不应排队')
  }), /codex_desktop_closed/u);
  assert.equal(await askHost(activeCodex, '重启只读回执', {
    personalChat:true, eventId: 'original-event', recover: true, sourceName: '枫', checkQueueConsumer: closedDesktop
  }), '原会话回复');
  let model;
  assert.equal(await askHost({...activeCodex,wechatApprovals:true}, '带称呼的消息', { personalChat:true, approve:()=>assert.fail('普通聊天不应请求审批'), onDispatch:digest=>assert.match(digest,/^[a-f0-9]{64}$/u), eventId: 'named-event', sourceName: '枫', onModel: value => { model = value; } }), '原会话回复');
  assert.equal(model, 'test-sol');
  assert.equal(await askHost(activeCodex, '继续读回执',
    { personalChat:true, eventId: 'named-event', recover: true, sourceName: '新称呼', language: 'en' }), '原会话回复');
  assert.equal(await askHost(activeCodex, 'Hello from WeChat',
    { personalChat:true, eventId: 'english-event', sourceName: 'Alex', language: 'en' }), '原会话回复');
  assert.equal(await askHost(activeCodex, '恢复英文会话',
    { personalChat:true, eventId: 'english-event', recover: true, sourceName: 'Alex', language: 'zh-CN' }), '原会话回复');
  const forwarded = (await readFile(join(workspace, 'queued.jsonl'), 'utf8')).trim().split(/\r?\n/u).map(JSON.parse);
  assert.equal(forwarded.length, 3);
  assert.match(forwarded[0], /^【微信 WXBR [a-f0-9]{12}】\n从微信发来的话$/u);
  assert.match(forwarded[1], /^带称呼的消息\n\n个人对话续聊。.*"枫"\n【WXBR [a-f0-9]{12}】$/u);
  assert.match(forwarded[2], /^Hello from WeChat\n\nContinue this personal chat.*"Alex"\n【WXBR [a-f0-9]{12}】$/u);
  const phases = [];
  assert.equal(await askHost({ ...activeCodex, sessionId: 'delayed-thread' }, '等待现有对话', {
    eventId: 'delayed-event', onQueued: () => phases.push('queued'), onTurnState: value => phases.push(value)
  }), '原会话回复');
  assert.deepEqual(phases, ['queued', 'waiting', 'started']);
  assert.equal(await askHost({ ...activeCodex, sessionId:'delayed-thread' }, '', {
    eventId:'delayed-event', recover:true, checkOnce:true
  }), '原会话回复');
  const question='本机什么版本？';
  for (const eventId of ['same-one','same-two']) {
    assert.equal(await askHost(activeCodex,question,{personalChat:true,eventId,queueTimeoutMs:3000}),'原会话回复');
  }
  const messages=(await readFile(join(workspace,'queued.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(messages.length,6);
  for (const msg of messages.slice(-2)) {
    assert.equal(msg.split('\n')[0],question);
    assert.match(msg,/沿用当前会话的权限和工具.*\n【WXBR [a-f0-9]{12}】$/u);
  }
  assert.notEqual(messages[4],messages[5]);
});

test('十秒内不提示；排队消息静默等待；开始处理后才提示一次；正式答复无需再 tick', async t => {
  t.mock.timers.enable({ apis: ['Date','setTimeout'], now: 1000 });
  const store = openStore(':memory:');
  t.after(() => store.close());
  const replies = [];
  const turns = new Map();
  const bridge = createConversationBridge({
    store, account: 'codex', conversation: 'original', initialTarget: '当前对话',
    targets: [{ name: '当前对话', kind: 'codex-queue', command: process.execPath, workspace: process.cwd() }],
    assistantName: '小桥',
    async channel(_name, args) {
      assert.equal(args.account_id, 'codex');
      assert.equal(args.conversation_id, 'original');
      replies.push(args);
      return { delivery_id: args.request_id, state: 'accepted' };
    },
    async ask(_target, _input, options) {
      const done = Promise.withResolvers();
      turns.set(options.eventId, { done, phase: options.onTurnState });
      options.onQueued();
      options.onTurnState('waiting');
      return done.promise;
    }
  });
  for (const id of ['first', 'second']) {
    bridge.receive({ account_id: 'codex', conversation_id: 'original', event_id: id, can_reply: true,
      content: { type: 'text', text: '处理 ' + id } });
  }
  await bridge.tick();
  const busyReplies = () => replies.filter(item => item.content.text.includes('正在处理')).map(item => item.reply_to);
  const queueReplies = () => replies.filter(item => item.content.text.includes('正在排队')).map(item => item.reply_to);
  assert.equal(turns.has('first'),true);
  t.mock.timers.tick(10000);
  assert.equal(replies.length,0);
  t.mock.timers.tick(1);
  // 排队中的消息不再收到“消息正在排队”提示
  assert.equal(replies.length,0);
  turns.get('first').phase('started');
  turns.get('first').done.resolve('第一条答复');
  await bridge.idle();
  assert.match(replies.at(-1).content.text,/第一条答复/);
  await bridge.tick();
  turns.get('second').phase('started');
  await bridge.tick();
  t.mock.timers.tick(10000);
  assert.deepEqual(busyReplies(), []);
  t.mock.timers.tick(1);
  // 轮到第二条并开始处理后，才提示“正在处理”，且只提示一次
  assert.deepEqual(busyReplies(), ['second']);
  assert.deepEqual(queueReplies(), []);
  t.mock.timers.tick(6000);
  await bridge.tick();
  assert.deepEqual(busyReplies(), ['second']);
  turns.get('second').done.resolve('第二条答复');
  await bridge.idle();
  await bridge.tick();
  assert.match(replies.findLast(item => item.reply_to === 'first').content.text, /第一条答复/u);
  assert.match(replies.findLast(item => item.reply_to === 'second').content.text, /第二条答复/u);
});

test('Codex 桌面离线只影响该线路，切换后 CFM 仍可在原微信回复', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const deliveries = new Map();
  const bridge = createConversationBridge({
    store, account: 'codex', conversation: 'original', initialTarget: '桌面聊天',
    targets: [
      { name: '桌面聊天', kind: 'codex-queue', command: process.execPath, workspace: process.cwd(), sessionId: 'desktop' },
      { name: 'CFM 任务聊天', kind: 'http-session-events', endpoint: 'http://127.0.0.1:18766',
        sessionId: 'cfm-task', tokenEnv: 'WX_CONVERSATION_HTTP_FIXTURE' }
    ],
    async ask(target, text) {
      if (target.sessionId === 'desktop') throw new Error('codex_desktop_closed');
      assert.equal(target.sessionId, 'cfm-task');
      assert.equal(text, '检查任务进度');
      return '当前任务进度正常';
    },
    async channel(tool, args) {
      assert.equal(tool, 'weixin_send_message');
      assert.equal(args.conversation_id, 'original');
      deliveries.set(args.reply_to, args.content.text);
      return { state: 'accepted' };
    }
  });
  for (const [id, text] of [['desktop-offline', '你好'], ['switch-cfm', '切到 CFM 任务聊天'],
    ['cfm-task', '检查任务进度']]) {
    bridge.receive({ account_id: 'codex', conversation_id: 'original', event_id: id, can_reply: true,
      content: { type: 'text', text } });
    await bridge.tick();
    await bridge.idle();
    await bridge.tick();
  }
  assert.match(deliveries.get('desktop-offline'), /Codex 桌面线路离线，这条消息没有排队/u);
  assert.match(deliveries.get('switch-cfm'), /已切到「CFM 任务聊天」/u);
  assert.match(deliveries.get('cfm-task'), /当前任务进度正常/u);
});

test('微信轮次绑定原宿主，切换不改迟到回复，重启不重复提交', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wx-conversation-store-test-'));
  const file = join(root, 'state.sqlite');
  let store = openStore(file);
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const scope = createHash('sha256').update(JSON.stringify(['codex', 'original'])).digest('hex');
  const targetBase = { command: process.execPath, args: [], workspace: root };
  const targets = [{ ...targetBase, name: '官网', kind: 'codex', sessionId: 'project-A' },
    { ...targetBase, name: '报表', kind: 'acp', hostName: '示例宿主', sessionId: 'project-B' }];
  const delivered = [];
  const calls = [];
  const first = Promise.withResolvers();
  const ask = async (target, text) => {
    calls.push([target.sessionId, text]);
    return target.kind === 'codex' ? first.promise
      : '报表内容 [手机地图](https://approved.test/map) [本地 PDF](E:/文件.pdf) [仓库说明](<E:/my docs/README.md>) https://not-approved.test/';
  };
  const channel = async (tool, args) => {
    assert.equal(tool, 'weixin_send_message');
    assert.equal(args.conversation_id, 'original');
    if (args.content.url === 'https://not-approved.test/') throw new Error('origin_denied');
    delivered.push(args);
    return { state: 'accepted' };
  };
  const start = () => createConversationBridge({ store, channel, ask, account: 'codex', conversation: 'original', targets,
    initialTarget: '官网', assistantName: '小桥', showHost: true, welcomeMessage: '你好，已接入本机 Codex。' });
  const event = (id, text) => ({ account_id: 'codex', conversation_id: 'original', event_id: id,
    can_reply: true, content: { type: 'text', text } });
  let bridge = start();
  const initial = event('a', '继续官网');
  bridge.receive(initial);
  bridge.receive(initial);
  bridge.receive({ ...event('foreign', '错误的会话'), conversation_id: 'other' });
  await bridge.tick();
  await bridge.tick();
  assert.deepEqual(delivered.map(({ reply_to, content }) => [reply_to, content.text]),
    [['a', '你好，已接入本机 Codex。']]);
  bridge.receive(event('list', '对话列表'));
  bridge.receive(event('invalid-choice', '我选3'));
  await bridge.tick();
  targets[1].sessionId = 'different-project';
  bridge.receive(event('changed', '我选2'));
  await bridge.tick();
  assert.match(delivered.find(item => item.reply_to === 'changed').content.text, /当前对话：官网/u);
  targets[1].sessionId = 'project-B';
  bridge.receive(event('fresh', '对话列表'));
  await bridge.tick();
  bridge.receive(event('choose', '我选2'));
  bridge.receive(event('b', '继续报表'));
  await bridge.tick();
  first.resolve('官网的迟到答复');
  await bridge.idle();
  await bridge.tick();
  assert.deepEqual(calls, [['project-A', '继续官网'], ['project-B', '继续报表']]);
  assert.match(delivered.find(item => item.reply_to === 'list').content.text, /1\. 官网\n2\. 报表/u);
  assert.match(delivered.find(item => item.reply_to === 'invalid-choice').content.text, /当前对话：官网/u);
  assert.equal(delivered.find(item => item.reply_to === 'choose').content.text, '已切到「报表」。');
  assert.equal(delivered.findLast(item => item.reply_to === 'a').content.text, '【codex·小桥 · 对话 官网】官网的迟到答复');
  const report = delivered.filter(item => item.reply_to === 'b');
  assert.equal(report[0].content.text, '【示例宿主·小桥 · 对话 报表】报表内容 手机地图 https://approved.test/map 本地 PDF 仓库说明 https://not-approved.test/');
  assert.equal(report.length, 1);
  assert.equal(delivered.filter(item => item.content.text === '你好，已接入本机 Codex。').length, 1);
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
  assert.equal(delivered.filter(item => item.reply_to === 'a').length, 2);
  bridge.receive(event('unrelated-choice', '我选2'));
  await bridge.tick();
  await bridge.idle();
  assert.deepEqual(calls.at(-1), ['project-B', '我选2']);
});

test('等待提示卡住也不阻塞正式答复，十秒内完成的消息只投递答案', async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const store=openStore(':memory:');
  t.after(()=>store.close());
  const answers=[], notices=[], stuck=Promise.withResolvers();
  const bridge=createConversationBridge({
    store,account:'codex',conversation:'original',initialTarget:'test',
    targets:[{name:'test',kind:'codex-queue',command:process.execPath,workspace:process.cwd()}],
    ask(){const answer=Promise.withResolvers(); answers.push(answer);return answer.promise;},
    async channel(_name,args){
      notices.push(args.content.text);
      if(args.content.text.includes('正在处理'))return stuck.promise;
      return {state:'accepted'};
    }
  });
  for (const id of ['fast','slow']){
    bridge.receive({event_id:id,account_id:'codex',conversation_id:'original',can_reply:true,content:{type:'text',text:'测试'}});
    await bridge.tick();
    t.mock.timers.tick(10000);
    assert.equal(notices.length,answers.length-1);
    if(id==='slow')t.mock.timers.tick(15000);
    answers.at(-1).resolve(id);
    await bridge.idle();
    assert.ok(notices.at(-1).endsWith(id));
  }
  t.mock.timers.tick(30000);
  assert.equal(notices.length,3);
  assert.match(notices[1],/正在处理/);
  stuck.resolve({state:'accepted'});
});

test('重启后继续查询已排队的最终答复，结果未知时保留回执且不重发', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const scope = createHash('sha256').update(JSON.stringify(['codex', 'original'])).digest('hex');
  const calls = [];
  const bindings = {
    store, account: 'codex', conversation: 'original', initialTarget: '当前对话',
    targets: [{ name: '当前对话', kind: 'codex', command: process.execPath, workspace: process.cwd() }],
    ask: async () => '最终答复',
    async channel(name, args) {
      calls.push(name);
      if (name === 'weixin_delivery_status') {
        assert.equal(args.delivery_id, 'final');
        return { state: 'unknown' };
      }
      return args.content.text.includes('最终答复') ? { delivery_id: 'final', state: 'queued' }
        : { delivery_id: 'ack', state: 'accepted' };
    }
  };
  const bridge = createConversationBridge(bindings);
  bridge.receive({ account_id: 'codex', conversation_id: 'original', event_id: 'source', can_reply: true,
    content: { type: 'text', text: '查任务' } });
  await bridge.tick();
  await bridge.idle();
  assert.equal(store.get(scope, 'message', 'source').state, 'delivering');
  const restarted = createConversationBridge(bindings);
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(calls, ['weixin_send_message', 'weixin_delivery_status']);
  assert.deepEqual(store.get(scope, 'message', 'source'), { state: 'sent', deliveries: [{ id: 'final', state: 'unknown' }] });
});

test('纯图片消息无多余提示，下载后自动进入指定会话，重放不重复', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wx-conversation-media-test-'));
  const store = openStore(join(root, 'state.sqlite'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const savedPhoto = join(root, 'incoming', 'photo.jpg');
  const uploads = [];
  const deliveries = [];
  const bridge = createConversationBridge({
    store, account: 'codex', conversation: 'original', initialTarget: '当前对话',
    targets: [{ name: '当前对话', kind: 'codex-queue', command: process.execPath, args: [], workspace: root, sessionId: 'current' }],
    async channel(tool, args) {
      if (tool === 'weixin_download_attachment') {
        uploads.push(args);
        return { attachment_id: 'photo-1', type: 'image', path: savedPhoto };
      }
      assert.equal(tool, 'weixin_send_message');
      deliveries.push(args);
      return { state: 'accepted' };
    },
    async ask(target, input, { eventId }) {
      assert.equal(target.sessionId, 'current');
      assert.equal(eventId, 'incoming-1');
      assert.ok(input.includes('图片：' + savedPhoto));
      assert.equal(deliveries.length,0);
      return '看到了图片。';
    }
  });
  const event = { account_id: 'codex', conversation_id: 'original', event_id: 'incoming-1', can_reply: true,
    content: { type: 'attachments' }, attachments: [{ attachment_id: 'photo-1', type: 'image' }] };
  bridge.receive(event);
  bridge.receive(event);
  await bridge.tick();
  await bridge.idle();
  await bridge.tick();
  bridge.receive(event);
  await bridge.tick();
  assert.deepEqual(uploads, [{ account_id: 'codex', event_id: 'incoming-1', attachment_id: 'photo-1' }]);
  assert.deepEqual(deliveries.map(delivery => delivery.content.text), [
    '【当前对话】看到了图片。'
  ]);
  assert.ok(deliveries.every(delivery => delivery.reply_to === 'incoming-1'));
});

test('微信保存附件命令由微信桥处理，按原会话归档并回复', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const saved = [], replies = [];
  const create = (account, conversation) => createConversationBridge({
    store, account, conversation, targets: [], initialTarget: '', ask: assert.fail,
    async saveMyFile(args) {
      saved.push(args);
      return { name: '资料.pdf', size: 8 };
    },
    async channel(tool, args) {
      assert.equal(tool, 'weixin_send_message');
      replies.push(args);
      return { state: 'accepted' };
    }
  });
  const event = (account_id, conversation_id, event_id, text, attachments = []) => ({
    account_id, conversation_id, event_id, can_reply: true, content: { type: 'text', text }, attachments
  });
  const a = create('alpha', 'chat-a'), b = create('beta', 'chat-b');
  a.receive(event('alpha', 'chat-a', 'with-caption', '保存到我的文件', [{ type: 'file', attachment_id: 'test-file' }]));
  await a.tick();
  await a.idle();
  await a.tick();
  const restarted = create('alpha', 'chat-a');
  restarted.receive(event('alpha', 'chat-a', 'follow-up', '把刚才的文件保存到我的文件'));
  b.receive(event('beta', 'chat-b', 'other-user', '保存到我的文件'));
  await restarted.tick();
  await restarted.idle();
  await restarted.tick();
  await b.tick();
  const original = createHash('sha256').update('with-caption').digest('hex').slice(0, 12);
  assert.deepEqual(saved, Array.from({ length: 2 }, () => ({ event: original, account_id: 'alpha' })));
  assert.deepEqual(replies.map(({ reply_to, conversation_id, content }) => [reply_to, conversation_id, content.text]), [
    ['with-caption', 'chat-a', '已将「资料.pdf」保存到「我的文件」。'],
    ['follow-up', 'chat-a', '已将「资料.pdf」保存到「我的文件」。'],
    ['other-user', 'chat-b', '请先在微信发送一个文件或图片，再发「保存到我的文件」。']
  ]);
});

test('微信桥帮助、我的对话列表和我的文件直接在原会话办理', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const replies = [], opens = [];
  const bridge = createConversationBridge({
    store, account: 'alpha', conversation: 'chat-a', initialTarget: '第一条对话',
    targets: [{ name: '第一条对话', sessionId: 'one' }, { name: '第二条对话', sessionId: 'two' }], ask: assert.fail,
    saveMyFile: assert.fail,
    async openMyFiles(args) {
      opens.push(['files', args]);
      return { delivery_id: 'files-delivery', state: 'accepted' };
    },
    async openWorkbench(args) {
      opens.push(['workbench', args]);
      return { delivery_id: 'workbench-delivery', state: 'accepted' };
    },
    async channel(tool, args) {
      assert.equal(tool, 'weixin_send_message');
      replies.push(args);
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  });
  for (const [event_id, text] of [
    ['help', '微信桥说明'], ['list', '我的对话列表'], ['choice', '我选2'], ['files', '我的文件'], ['workbench', '我的工作台']
  ]) {
    bridge.receive({ account_id: 'alpha', conversation_id: 'chat-a', event_id, can_reply: true, content: { type: 'text', text } });
    await bridge.tick();
    await bridge.idle();
  }
  assert.deepEqual(replies.map(reply => reply.reply_to), ['help', 'list', 'choice']);
  assert.match(replies[0].content.text, /微信桥使用说明[\s\S]*工作台[\s\S]*对话列表[\s\S]*我的文件/u);
  assert.match(replies[1].content.text, /1\. 第一条对话\n2\. 第二条对话/u);
  assert.match(replies[2].content.text, /已切到「第二条对话」/u);
  assert.deepEqual(opens, ['files', 'workbench'].map(type => [type, {
    event: createHash('sha256').update(type).digest('hex').slice(0, 12), account_id: 'alpha'
  }]));
});

test('HTTP 目标用保存的回执恢复，云端只收到明确发出的文字', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const target = { name: '云端业务', kind: 'http-session-events', endpoint: 'https://agent.example.test/api/v3',
    sessionId: 'sesn-fixture', tokenEnv: 'WX_CONVERSATION_HTTP_FIXTURE' };
  const scope = conversationScope('alpha', 'chat-a');
  const receipt = { id: 'accepted-event', previous: null };
  store.put(scope, 'message', 'before-restart', { state: 'running', name: target.name,
    targetKey: conversationTargetKey(target), text: '恢复我的回复', hostQueued: true, hostReceipt: receipt });
  const asked = [], delivered = [];
  const bridge = createConversationBridge({
    store, account: 'alpha', conversation: 'chat-a', targets: [target], initialTarget: target.name,
    async ask(_target, text, options) {
      asked.push({ text, recover: options.recover, receipt: options.hostReceipt });
      if (text === '检查云端') throw new Error('http_host_credential_missing');
      return '本轮回复';
    },
    async channel(tool, args) {
      assert.equal(tool, 'weixin_send_message');
      delivered.push(args);
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  });
  for (const [event_id, text] of [['with-attachment', '文字部分'], ['attachment-only', '']]) {
    bridge.receive({ account_id: 'alpha', conversation_id: 'chat-a', event_id, can_reply: true,
      content: { type: 'text', text }, attachments: [{ attachment_id: 'id', type: 'file' }] });
  }
  bridge.receive({ account_id: 'alpha', conversation_id: 'chat-a', event_id: 'host-unavailable', can_reply: true,
    content: { type: 'text', text: '检查云端' } });
  for (let i = 0; i < 4; i++) { await bridge.tick(); await bridge.idle(); }
  assert.deepEqual(asked, [
    { text: '恢复我的回复', recover: true, receipt },
    { text: '文字部分', recover: false, receipt: undefined },
    { text: '检查云端', recover: false, receipt: undefined }
  ]);
  assert.match(delivered.findLast(item => item.reply_to === 'before-restart').content.text, /本轮回复/u);
  assert.match(delivered.findLast(item => item.reply_to === 'with-attachment').content.text, /仅收到了文字/u);
  assert.match(delivered.findLast(item => item.reply_to === 'attachment-only').content.text, /请补充文字/u);
  assert.match(delivered.findLast(item => item.reply_to === 'host-unavailable').content.text, /【云端业务】.*缺少云端会话凭据/su);
});

test('微信工作台口令用原事件投递专属入口，重复事件不重发', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const calls = [];
  const bridge = createConversationBridge({
    store, account: 'alpha', conversation: 'chat-a', targets: [], initialTarget: '', ask: assert.fail,
    channel: async (tool, args) => {
      assert.equal(tool, 'weixin_delivery_status');
      assert.equal(args.account_id, 'alpha');
      assert.equal(args.delivery_id, 'workbench-delivery');
      return { state: 'accepted' };
    },
    async openWorkbench(args) {
      calls.push(args);
      return { delivery_id: 'workbench-delivery', state: 'queued' };
    }
  });
  const event = { account_id: 'alpha', conversation_id: 'chat-a', event_id: 'original-workbench', can_reply: true,
    content: { type: 'text', text: '打开工作台' } };
  bridge.receive(event);
  bridge.receive(event);
  await bridge.tick();
  await bridge.idle();
  await bridge.tick();
  const marker = createHash('sha256').update(event.event_id).digest('hex').slice(0, 12);
  assert.deepEqual(calls, [{ event: marker, account_id: 'alpha' }]);
});

test('登记快捷命令在原微信直接回有效链接，过期提示均不占用 Codex 会话', async t => {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const delivered = [];
  const form = { title: '车辆登记表', url: 'https://pages.example.test/vehicle', expiresAt: Date.now() + 60_000 };
  const bridge = createConversationBridge({
    store, account: 'codex-2', conversation: 'second', targets: [], initialTarget: '', ask: assert.fail,
    formShortcuts: { 车辆登记: form, 旧表: { ...form, expiresAt: 1 } },
    channel: async (name, args) => {
      assert.equal(name, 'weixin_send_message');
      delivered.push(args);
      return { state: 'accepted' };
    }
  });
  for (const [event_id, text] of [['active', '车辆登记'], ['expired', '旧表']]) {
    bridge.receive({ account_id: 'codex-2', conversation_id: 'second', event_id, can_reply: true,
      content: { type: 'text', text } });
  }
  await bridge.tick();
  assert.deepEqual(delivered.map(({ reply_to, conversation_id, content }) => [reply_to, conversation_id, content]), [
    ['active', 'second', { type: 'link', title: form.title, url: form.url }],
    ['expired', 'second', { type: 'text', text: '「车辆登记表」的链接已过期。请发「重新打开旧表」，以便生成新链接。' }]
  ]);
});

test('欢迎询问称呼，按微信绑定保存并在重启后继续转发', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wx-conversation-name-'));
  const file = join(root, 'conversation.sqlite');
  let store = openStore(file);
  t.after(async () => { store.close(); await rm(root, {recursive: true, force: true}); });
  const sent = [];
  const prompted = [];
  const config = account => ({ account, conversation: 'chat-' + account, initialTarget: '当前对话',
    assistantName: '小桥', showHost: true, showModel: true,
    targets: [{ name: '当前对话', kind: 'codex-queue', command: process.execPath, args: [], workspace: root, sessionId: 'same' }] });
  const profile = account => readConversationProfile(config(account), { WX_CONVERSATION_DATA_DIR: root });
  const start = (account, language) => createConversationBridge({
    ...config(account), store, language, askPreferredName: true,
    async channel(_tool, args) { sent.push(args); return { state: 'accepted' }; },
    async ask(_target, input, options) {
      prompted.push([account, input, options.sourceName]);
      options.onModel('test-sol');
      return '收到。';
    }
  });
  const deliver = async (bridge, account, event_id, text) => {
    bridge.receive({ account_id: account, conversation_id: 'chat-' + account, event_id,
      can_reply: true, content: { type: 'text', text } });
    await bridge.tick();
    await bridge.idle();
    await bridge.tick();
  };
  const a = start('first');
  await deliver(a, 'first', 'hello', '你好');
  assert.match(sent[0].content.text, /我该怎么称呼你/u);
  assert.match(sent[0].content.text, /我是小桥/u);
  assert.match(sent[0].content.text, /右上角的设置.*备注名/u);
  const firstLabel = '【codex·小桥 · 对话 当前对话 · test-sol】';
  assert.equal(sent[1].content.text, firstLabel + '收到。');
  assert.equal(profile('first').conversations[0].label, firstLabel);
  assert.equal(profile('second').conversations[0].label, '【codex·小桥 · 对话 当前对话 · 模型未确认】');
  await deliver(a, 'first', 'name', '叫我小林！');
  assert.match(sent.find(item => item.reply_to === 'name').content.text, /小林/u);
  assert.deepEqual(prompted, [['first', '你好', null]]);
  store.close();
  store = openStore(file);
  assert.equal(profile('first').conversations[0].label, firstLabel);
  await deliver(start('first'), 'first', 'next', '继续聊');
  await deliver(start('second'), 'second', 'other', '你好');
  assert.deepEqual(prompted.slice(1), [['first', '继续聊', '小林'], ['second', '你好', null]]);
  assert.equal(sent.filter(item => item.account_id === 'first' && /怎么称呼/u.test(item.content.text)).length, 1);
  assert.ok(sent.some(item => item.account_id === 'second' && /怎么称呼/u.test(item.content.text)));
  await deliver(start('second'), 'second', 'bare-name', '朱朱');
  assert.equal(profile('second').preferredName, '朱朱');
  for (const account of ['first', 'second']) {
    assert.equal(sent.filter(item => item.account_id === account && /备注名/u.test(item.content.text)).length, 1);
  }
  const welcomed = start('welcome-already-accepted');
  welcomed.noteBindingWelcome('accepted');
  await deliver(welcomed, 'welcome-already-accepted', 'already-welcomed', '你好');
  assert.match(sent.find(item => item.reply_to === 'already-welcomed').content.text, /我该怎么称呼你/u);
  const continued = start('welcome-already-accepted');
  continued.noteBindingWelcome('accepted');
  await deliver(continued, 'welcome-already-accepted', 'another-message', '继续聊');
  assert.deepEqual(sent.filter(item => item.reply_to === 'another-message').map(item=>item.content.text),[firstLabel+'收到。']);
  await deliver(welcomed, 'welcome-already-accepted', 'set-welcomed-name', '叫我木木');
  await deliver(welcomed, 'welcome-already-accepted', 'continue-after-welcome', '继续聊');
  assert.deepEqual(prompted.at(-1), ['welcome-already-accepted', '继续聊', '木木']);
  const english = start('english', 'en');
  await deliver(english, 'english', 'en-first', 'Hello');
  await deliver(english, 'english', 'en-name', 'Call me Alex');
  await deliver(english, 'english', 'en-list', '/sessions');
  await deliver(english, 'english', 'en-switch', '/switch 当前对话');
  await deliver(english, 'english', 'en-followup', '继续聊');
  const reply = id => sent.find(item => item.reply_to === id)?.content.text;
  assert.match(reply('en-first'), /What should I call you\?/);
  assert.equal(reply('en-name'), 'Got it. I’ll call you Alex.');
  assert.match(reply('en-list'), /Current chat: 当前对话/u);
  assert.equal(reply('en-switch'), 'Switched to “当前对话”.');
  assert.deepEqual(prompted.at(-1), ['english', '继续聊', 'Alex']);
});


test('工作台呢和欢迎语呢直接回复，任务正在等待也不占用 PM', async t => {
  const folder=await mkdtemp(join(tmpdir(),'wxbr-quick-'));
  const store=openStore(join(folder,'adapter.sqlite'));
  t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true});});
  const target={kind:'http-session-events',name:'CFM',endpoint:'http://127.0.0.1:18766/api/connect/weixin/task',
    sessionId:'task-16',tokenEnv:'WX_CONVERSATION_HTTP_CFM'};
  const sent=[],asked=[];
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const bridge=createConversationBridge({store,account:'training',conversation:'conversation',targets:[target],
    initialTarget:'CFM',assistantName:'小桥',askPreferredName:true,
    async channel(_name,delivery){sent.push(delivery);return {state:'accepted'};},
    async openHostWorkbench(row,requestId){
      assert.equal(row.sessionId,'task-16');assert.match(requestId,/^[a-f0-9]{64}$/u);
      return '[打开 CodeFlowMu 工作台](https://gateway.test/workbench)';
    },
    async ask(_target,text){asked.push(text);return pending;}
  });
  const receive=(id,text)=>bridge.receive({event_id:id,account_id:'training',conversation_id:'conversation',
    can_reply:true,content:{type:'text',text}});
  try {
    receive('original','之前的任务');
    await bridge.tick();
    receive('open','工作台呢？');
    receive('welcome','欢迎语呢？');
    await bridge.tick();
    await new Promise(resolve=>setImmediate(resolve));
    await bridge.tick();
    assert.deepEqual(asked,['之前的任务']);
    assert.deepEqual(sent.find(row=>row.reply_to==='open')?.content,
      {type:'link',title:'打开 CodeFlowMu 工作台',url:'https://gateway.test/workbench'});
    assert.match(sent.find(row=>row.reply_to==='welcome')?.content.text,/怎么称呼你/u);
  } finally {finish('上一轮结束');await bridge.idle();}
});


test('向宿主委托线路列表和选择时，微信桥保留原来的会话和称呼', async t => {
  const directory=await mkdtemp(join(tmpdir(),'wxbr-host-owned-lines-'));
  const store=openStore(join(directory,'adapter.sqlite'));
  t.after(async()=>{store.close();await rm(directory,{recursive:true,force:true});});
  const target={
    kind:'http-session-events',name:'普通聊天',endpoint:'http://127.0.0.1:18766/api/connect/weixin/contact/'+
      'a'.repeat(32)+'/chat',sessionId:'contact-a',tokenEnv:'WX_CONVERSATION_HTTP_TEST',
    hostManagesSessions:true
  };
  const prompts=[], receipts=[];
  const bridge=createConversationBridge({store,account:'training',conversation:'origin',targets:[target],
    initialTarget:target.name,assistantName:'小桥',askPreferredName:true,
    async channel(tool,content){assert.equal(tool,'weixin_send_message');receipts.push(content);return {state:'accepted'};},
    async ask(route,text,{sourceName}){prompts.push([route.sessionId,text,sourceName]);return '宿主已处理 '+text;}
  });
  for(const [id,text] of [['name','叫我小林'],['lines','线路'],['choose','我选2']]){
    bridge.receive({event_id:id,account_id:'training',conversation_id:'origin',can_reply:true,content:{type:'text',text}});
    await bridge.tick();await bridge.idle();await bridge.tick();
  }
  assert.deepEqual(prompts,[['contact-a','线路','小林'],['contact-a','我选2','小林']]);
  assert.ok(receipts.every(x=>x.conversation_id==='origin'));
  assert.ok(receipts.some(x=>x.reply_to==='choose'&&x.content.text.includes('宿主已处理')));
});


test('同一微信可在 Codex 和 CodeFlowMu 间切换，任务编号由宿主处理', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'wxbr-shared-host-routes-'));
  const store = openStore(join(folder, 'adapter.sqlite'));
  t.after(async () => { store.close(); await rm(folder, { recursive: true, force: true }); });
  const targets = [
    { kind: 'codex-queue', name: 'Codex', command: process.execPath, workspace: folder, sessionId: 'desktop' },
    { kind: 'http-session-events', name: 'CodeFlowMu', sessionId: 'contact-a',
      endpoint: 'http://127.0.0.1:18766/api/connect/weixin/contact/' + 'a'.repeat(32) + '/chat',
      tokenEnv: 'WX_CONVERSATION_HTTP_TEST', hostManagesSessions: true }
  ];
  const prompts = [], controls = [], sent = [], workspaces = [];
  const bridge = createConversationBridge({
    store, account: 'training', conversation: 'origin', targets, initialTarget: 'Codex',
    async openHostWorkbench(route) {
      workspaces.push(route.sessionId);
      if (workspaces.length === 2) throw new Error('host_offline');
      return '[打开 CodeFlowMu 工作台](https://gateway.test/board)';
    },
    async openWorkbench() {
      workspaces.push('personal');
      return {delivery_id:'personal-board',state:'accepted'};
    },
    async ask(route, text) { prompts.push([route.sessionId, text]); return route.name + ' reply'; },
    async openHostLine(route, _id, text) { controls.push([route.sessionId, text]); return '宿主已处理'; },
    async channel(_tool, delivery) { sent.push(delivery); return { state: 'accepted' }; }
  });
  for (const [id, text] of [
    ['global', '线路'], ['to-cfm', '我选2'], ['cfm', 'CFM ping'],
    ['cfm-board', '我的工作台'], ['cfm-board', '我的工作台'], ['cfm-offline', '工作台'],
    ['expire-global', '/sessions'], ['tasks', '任务列表'], ['task-choice', '我选2'],
    ['global-from-cfm', '/sessions'], ['to-codex', 'I choose 1'], ['codex', 'Codex ping'],
    ['personal-board', '我的工作台'],
    ['named-to-cfm', '/switch CodeFlowMu'], ['named-to-codex', '/switch Codex'], ['codex-again', 'Codex again']
  ]) {
    bridge.receive({ event_id: id, account_id: 'training', conversation_id: 'origin',
      can_reply: true, content: { type: 'text', text } });
    await bridge.tick(); await bridge.idle(); await bridge.tick();
  }
  assert.deepEqual(prompts, [['contact-a', 'CFM ping'], ['desktop', 'Codex ping'], ['desktop', 'Codex again']]);
  assert.deepEqual(controls, [['contact-a', '任务列表'], ['contact-a', '我选2']]);
  assert.deepEqual(workspaces, ['contact-a','contact-a','personal']);
  assert.equal(sent.find(row => row.reply_to === 'cfm-board')?.content.url, 'https://gateway.test/board');
  assert.match(sent.find(row => row.reply_to === 'cfm-offline')?.content.text, /打不开 CodeFlowMu 工作台/u);
  assert.ok(sent.every(row => row.conversation_id === 'origin'));
  assert.match(sent.find(row => row.reply_to === 'global-from-cfm')?.content.text, /1\. Codex[\s\S]+2\. CodeFlowMu/u);
  assert.match(sent.findLast(row => row.reply_to === 'cfm')?.content.text, /CodeFlowMu reply/u);
  assert.match(sent.findLast(row => row.reply_to === 'codex')?.content.text, /Codex reply/u);
});

test('三个窗口共用微信绑定，窗口各取自己的消息，切换时迟到回复归属不变', { timeout: 8000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-window-routes-'));
  const config = { account: 'training', conversation: 'origin', initialTarget: 'Codex', assistantName: '小桥', showHost: true };
  const env = { WX_CONVERSATION_DATA_DIR: directory,
    WX_CONVERSATION_WINDOW_CURSOR: 'x'.repeat(40), WX_CONVERSATION_WINDOW_AGY: 'y'.repeat(40) };
  const targets = [
    { kind: 'codex-queue', name: 'Codex', command: process.execPath, workspace: directory, sessionId: 'desktop' },
    { kind: 'current-window', name: 'Cursor 项目', hostName: 'Cursor', sessionId: 'cursor', tokenEnv: 'WX_CONVERSATION_WINDOW_CURSOR' },
    { kind: 'current-window', name: 'Antigravity 项目', hostName: 'Antigravity IDE', sessionId: 'agy', tokenEnv: 'WX_CONVERSATION_WINDOW_AGY' }
  ];
  const scope = conversationScope(config.account, config.conversation);
  const stop = new AbortController();
  const store = openStore(join(directory, 'conversation.sqlite'));
  t.after(async () => {
    stop.abort();
    await bridge.idle();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  registerWindowTargets(store, scope, targets, env);
  const calls = [], outgoing = [];
  const bridge = createConversationBridge({ ...config, store, targets,
    async ask(target, text, options) {
      if (target.kind === 'current-window') return askCurrentWindow(store, scope, target, text, options, stop.signal);
      calls.push([target.name, text]);
      return 'Codex ok';
    },
    async channel(_name, args) { outgoing.push(args); return { state: 'accepted' }; }
  });
  const windowTool = (target, name, args, secret = env[target.tokenEnv]) =>
    runWindowTool({ config, target, secret, name, args, signal: stop.signal, env });
  const receive = async (event_id, text) => {
    bridge.receive({ ...config, account_id: config.account, conversation_id: config.conversation,
      event_id, can_reply: true, content: { type: 'text', text } });
    await bridge.tick();
  };
  const [, cursor, agy] = targets;
  assert.equal((await windowTool(cursor, 'weixin_window_receive', { wait_ms: 0 })).state, 'waiting');
  assert.equal((await windowTool(agy, 'weixin_window_receive', { wait_ms: 0 })).state, 'waiting');
  await assert.rejects(windowTool(cursor, 'weixin_window_receive', { wait_ms: 0 }, env[agy.tokenEnv]), /window_access_denied/u);
  await receive('codex-input', 'code ping');
  await bridge.idle(); await bridge.tick();
  await receive('list', '线路');
  await receive('pick-cursor', '我选2');
  await receive('cursor-input', 'cursor ping');
  const cursorTurn = await windowTool(cursor, 'weixin_window_receive', { wait_ms: 900 });
  assert.equal(cursorTurn.text, 'cursor ping');
  assert.equal((await windowTool(agy, 'weixin_window_receive', { wait_ms: 0 })).state, 'waiting');
  await receive('pick-agy', '切到 Antigravity 项目');
  await receive('agy-input', 'agy ping');
  const agyTurn = await windowTool(agy, 'weixin_window_receive', { wait_ms: 900 });
  assert.equal(agyTurn.text, 'agy ping');
  const reply = (target, re, text) => windowTool(target, 'weixin_window_reply', { event_id: re.event_id, claim: re.claim, text });
  await assert.rejects(reply(cursor, agyTurn, 'wrong window'), /window_claim_invalid/u);
  assert.deepEqual(await reply(agy, agyTurn, 'AGY ok'), { state: 'accepted' });
  assert.deepEqual(await reply(cursor, cursorTurn, 'Cursor ok'), { state: 'accepted' });
  assert.deepEqual(await reply(cursor, cursorTurn, 'Cursor ok'), { state: 'accepted' });
  await bridge.idle(); await bridge.tick();
  assert.deepEqual(calls, [['Codex', 'code ping']]);
  assert.ok(outgoing.every(value => value.conversation_id === 'origin'));
  assert.match(outgoing.find(value => value.reply_to === 'list').content.text, /2\. Cursor 项目 · 已就绪[\s\S]+3\. Antigravity 项目 · 已就绪/u);
  assert.ok(outgoing.some(value => value.reply_to === 'cursor-input' && /【Cursor·小桥.*Cursor ok/u.test(value.content.text)));
  assert.ok(outgoing.some(value => value.reply_to === 'agy-input' && /【Antigravity IDE·小桥.*AGY ok/u.test(value.content.text)));
  assert.equal(readConversationProfile({ ...config, targets }, env).conversations.find(target => target.selected).name, agy.name);
});

test('窗口正在回复时路由器重启，沿原领取回执恢复且不重新派发', { timeout: 6000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-window-recovery-'));
  const env = { WX_CONVERSATION_DATA_DIR: directory, WX_CONVERSATION_WINDOW_CURSOR: 'v'.repeat(43) };
  const config = { account: 'weixin', conversation: 'same-chat' };
  const target = { kind: 'current-window', name: 'Cursor', sessionId: 'cursor-panel', tokenEnv: 'WX_CONVERSATION_WINDOW_CURSOR' };
  const path = join(directory, 'conversation.sqlite');
  const scope = conversationScope(config.account, config.conversation);
  const initial = new AbortController();
  const next = new AbortController();
  const tool = (name, args) => runWindowTool({
    config, target, name, args, secret: env[target.tokenEnv], env, signal: next.signal
  });
  let store = openStore(path);
  t.after(async () => { initial.abort(); next.abort(); store.close(); await rm(directory, { recursive: true, force: true }); });
  registerWindowTargets(store, scope, [target], env);
  await tool('weixin_window_receive', { wait_ms: 0 });
  const eventId = 'first';
  const original = askCurrentWindow(store, scope, target, 'test message', { eventId }, initial.signal);
  const task = await tool('weixin_window_receive', { wait_ms: 0 });
  assert.equal(task.event_id, eventId);
  initial.abort();
  await assert.rejects(original, /window_router_stopped/u);
  store.close();
  store = openStore(path);
  registerWindowTargets(store, scope, [target], env);
  assert.equal((await tool('weixin_window_receive', { wait_ms: 0 })).state, 'waiting');
  const recovered = askCurrentWindow(store, scope, target, '', { eventId, recover: true }, next.signal);
  const reply = { event_id: eventId, claim: task.claim, text: 'same-window answer' };
  assert.deepEqual(await tool('weixin_window_reply', reply), { state: 'accepted' });
  assert.equal(await recovered, reply.text);
  assert.deepEqual(await tool('weixin_window_reply', reply), { state: 'accepted' });
  await assert.rejects(tool('weixin_window_reply', { ...reply, text: 'other answer' }), /window_claim_invalid/u);
});


test('CodeFlowMu 联系人直接获取线路和我的工作台，等待中的 PM 收不到命令', async t => {
  const folder=await mkdtemp(join(tmpdir(),'wxbr-contact-quick-'));
  const store=openStore(join(folder,'adapter.sqlite'));
  t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true});});
  const target={kind:'http-session-events',name:'普通聊天',endpoint:'http://127.0.0.1:18766/api/connect/weixin/contact/'+
    'a'.repeat(32)+'/chat',sessionId:'contact-a',tokenEnv:'WX_CONVERSATION_HTTP_TEST',hostManagesSessions:true};
  const asked=[],sent=[],controls=[];
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const bridge=createConversationBridge({store,account:'training',conversation:'origin',targets:[target],initialTarget:target.name,
    async ask(route,text){asked.push(text);return pending;},
    async channel(_tool,content){sent.push(content);return {state:'accepted'};},
    async openHostWorkbench(){return '[打开 CodeFlowMu 工作台](https://gateway.test/board)';},
    async openHostLine(route,id,command){
      assert.equal(route.sessionId,'contact-a');assert.match(id,/^[a-f0-9]{64}$/);
      controls.push(command);
      return command==='我选2'?'已切到任务 16':'1. 普通聊天\n2. 任务 16';
    },
  });
  const receive=(event_id,text)=>bridge.receive({event_id,account_id:'training',conversation_id:'origin',can_reply:true,content:{type:'text',text}});
  try{
    receive('busy','南京到机场的路线');await bridge.tick();
    receive('lines','路线');receive('choose','我选2');receive('workbench','我的工作台');await bridge.tick();
    await new Promise(resolve=>setImmediate(resolve));await bridge.tick();
    assert.deepEqual(asked,['南京到机场的路线']);
    assert.deepEqual(controls,['路线','我选2']);
    assert.ok(sent.some(x=>x.reply_to==='lines'&&x.content.text.includes('任务 16')));
    assert.ok(sent.some(x=>x.reply_to==='choose'&&x.content.text==='已切到任务 16'));
    assert.ok(sent.some(x=>x.reply_to==='workbench'&&x.content.type==='link'&&x.conversation_id==='origin'));
  }finally{finish('前面的任务结束');await bridge.idle();}
});

test('Codex 桌面检测区分离线、超时、执行失败和取消',async()=>{
  const {probeDesktop}=await import('./provider.mjs');
  const wait=async()=>{};
  for(const [run,code,count] of [
    [()=>({stdout:'closed'}),'codex_desktop_closed',1],
    [()=>({stdout:''}),'codex_probe_failed',3],
    [()=>{throw Object.assign(Error(),{code:'ETIMEDOUT'})},'codex_probe_timeout',3],
    [()=>{throw Error('failure')},'codex_probe_failed',3]
  ]){
    let calls=0;
    await assert.rejects(probeDesktop(()=>{calls++;return run()},{wait}),{message:code});
    assert.equal(calls,count);
  }
  const ctrl=new AbortController();
  let calls=0;
  await assert.rejects(probeDesktop(()=>{calls++;throw Error()},{signal:ctrl.signal,wait:async()=>ctrl.abort()}),{name:'AbortError'});
  assert.equal(calls,1);
});

test('个人线路断线跨重启保留原文，提交后仅查回执，长回复续发',async t=>{
  const store=openStore(':memory:');
  t.after(()=>store.close());
  let now=1000,tries=0,dispatches=0,drop=true;
  const sent=[],attempts=[],original='问'.repeat(1777),answer='甲'.repeat(3949)+'🙂'+'乙'.repeat(4721);
  const start=()=>createConversationBridge({
    store,account:'wx',conversation:'chat',desktopTitle:()=> 'desk',initialTarget:'desk',retryClock:()=>now,
    targets:[{name:'desk',kind:'codex-queue',command:process.execPath,workspace:process.cwd(),sessionId:'desk'}],
    async ask(target,text,opts){
      assert.equal(text,original);
      tries++;
      if(tries===1)throw Error('codex_probe_timeout');
      if(!opts.recover){
        opts.onDispatch();dispatches++;opts.onQueued();throw Error('host_disconnected');
      }
      return answer;
    },
    channel(tool,args){
      const body=args.content.text;
      if(body.startsWith('【2/')){attempts.push(args.request_id);if(drop){drop=false;throw Error('transient');}}
      sent.push(body);return {delivery_id:args.request_id,state:'accepted'};
    }
  });
  let b=start();
  b.receive({account_id:'wx',conversation_id:'chat',event_id:'original',can_reply:true,content:{type:'text',text:original}});
  await b.tick();await b.idle();await b.tick();assert.equal(tries,1);
  // 尚未提交的临时连接失败只在后台静默重试，不再向微信推送“原问题已保存”提示。
  assert.equal(sent.length,0);
  now+=60001;b=start();await b.tick();await b.idle();
  assert.match(sent[0],/不会重复提交/u);
  now+=60001;b=start();await b.tick();await b.idle();
  b=start();await b.tick();await b.idle();
  assert.equal(tries,3);assert.equal(dispatches,1);
  assert.equal(attempts.length,2);assert.equal(attempts[0],attempts[1]);
  assert.equal(sent.length,4);
  assert.ok(sent.every(v=>v.length<=4000 && v.isWellFormed()));
  assert.ok(sent.slice(1).map((v,i)=>v.replace('【'+(i+1)+'/3】','')).join('').endsWith(answer));
});

test('个人审批写入冲突不绕过审批，按事件去重，投递提示不代表任务完成',async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  let now=1,tries=0;const sent=[];
  const event={account_id:'wx',conversation_id:'chat',event_id:'e1',can_reply:true,content:{type:'text',text:'test'}};
  const start=()=>createConversationBridge({store,account:'wx',conversation:'chat',desktopTitle:()=> 'desk',
    initialTarget:'desk',retryClock:()=>now,
    targets:[{name:'desk',kind:'codex-queue',workspace:process.cwd(),sessionId:'desk',wechatApprovals:true}],
    async ask(target){assert.equal(target.wechatApprovals,true);tries++;throw Error('host_approval_writer_busy')},
    channel(tool,args){sent.push(args.content.text);return {delivery_id:args.request_id,state:'accepted'}}
  });
  for(let i=0;i<5;i++){
    const bridge=start();bridge.receive(event);await bridge.tick();await bridge.idle();now+=60001;
  }
  assert.equal(tries,3);assert.equal(sent.length,1);assert.match(sent[0],/未提交/);
  const saved=store.get(conversationScope('wx','chat'),'message','e1');
  assert.equal(saved.trace.phase,'not_submitted');assert.equal(saved.trace.submitted,'no');
  assert.ok(!saved.trace.completed);assert.equal(saved.deliveries[0].state,'accepted');
  const b=start();b.receive({...event,event_id:'e2'});await b.tick();await b.idle();assert.equal(tries,4);
});
test('提交后未知异常只核对原事件，达到上限停止且不二次执行',async t=>{
  const store=openStore(':memory:');t.after(()=>store.close());
  let now=1,count=0,reads=0;
  const b=createConversationBridge({store,account:'wx',conversation:'chat',desktopTitle:()=> 'desk',
    initialTarget:'desk',retryClock:()=>now,
    targets:[{name:'desk',kind:'codex-queue',workspace:process.cwd(),sessionId:'desk'}],
    async ask(target,input,o){if(!o.recover){count++;o.onDispatch()}else reads++;throw Error('unknown sensitive content')},
    channel(tool,args){return {delivery_id:args.request_id,state:'accepted'}}
  });
  b.receive({account_id:'wx',conversation_id:'chat',event_id:'e1',can_reply:true,content:{type:'text',text:'test'}});
  for(let i=0;i<65;i++){await b.tick();await b.idle();now+=60001}
  assert.equal(count,1);assert.equal(reads,60);
  const saved=store.get(conversationScope('wx','chat'),'message','e1');
  assert.equal(saved.trace.phase,'unconfirmed');assert.equal(saved.trace.error,'host_error');
  assert.doesNotMatch(JSON.stringify(saved),/sensitive/);
});

test('长会话只从末尾核对同一回合的模型，不冒用其他轮次',async t=>{
  const {modelForTurn}=await load('conversation/provider.mjs');
  const dir=await mkdtemp(join(tmpdir(),'wxbr-model-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'thread.jsonl');
  const line=id=>JSON.stringify({type:'turn_context',payload:{turn_id:id,model:'model-'+id}})+'\n';
  await writeFile(path,line('old')+' '.repeat(4200000)+'\n'+line('current')+line('other'));
  assert.equal(await modelForTurn(path,'current'),'model-current');
  assert.equal(await modelForTurn(path,'old'),undefined);
});
