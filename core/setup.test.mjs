import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openStore } from '../adapters/store.mjs';
import { conversationScope, windowQueueKey } from '../adapters/conversation/config.mjs';
import { registerWindowTargets } from '../adapters/conversation/window-queue.mjs';

const root = process.env.WX_TEST_PACKAGE_ROOT ? resolve(process.env.WX_TEST_PACKAGE_ROOT) :
  fileURLToPath(new URL('../', import.meta.url));

test('全新 MCP 安装通过本机页面配对，多窗口复用同一个后台进程', { timeout: 45000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-no-terminal-'));
  const fixture = join(directory, 'mock.mjs');
  const sentFile = join(directory, 'sent.jsonl');
  const firstMessage = join(directory, 'first-message');
  const profile = join(directory, 'profile');
  const clients = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close().catch(() => {})));
    const state = await readFile(join(profile, 'setup-state.json'), 'utf8').then(JSON.parse).catch(() => undefined);
    if (state?.pid) {
      try { process.kill(state.pid); } catch { /* Already stopped. */ }
      for (let i = 0; i < 20; i++) {
        try { process.kill(state.pid, 0); } catch { break; }
        await delay(40);
      }
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });
  await writeFile(fixture, `
    import { setTimeout } from 'node:timers/promises';
    import { appendFileSync, existsSync } from 'node:fs';
    // The service strips host NODE_OPTIONS. Install the mock only in this test's setup child.
    import cp from 'node:child_process';
    import {DatabaseSync} from 'node:sqlite';
    import { syncBuiltinESMExports } from 'node:module';
    const spawn = cp.spawn;
    cp.spawn = (cmd, args, options) => {
      if (cmd === process.execPath && args?.[1] === 'setup' && args[0].endsWith('service.mjs')) {
        // Model the old worker's owner lock outliving its HTTP listener during account handoff.
        if (args.includes('weixin2')) {
          const owner = new DatabaseSync(${JSON.stringify(join(profile,'owner.sqlite'))});
          owner.exec('PRAGMA busy_timeout=1500; BEGIN EXCLUSIVE');
          globalThis.setTimeout(() => owner.close(), 1500);
        }
        args = ['--import', import.meta.url, ...args];
      }
      return spawn(cmd, args, options);
    };
    syncBuiltinESMExports();
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const endpoint = new URL(url);
      if (endpoint.hostname !== 'ilinkai.weixin.qq.com') return original(url, options);
      if (endpoint.pathname.endsWith('/get_bot_qrcode')) {
        return Response.json({ qrcode: 'ticket', qrcode_img_content: 'test-qr' });
      }
      if (endpoint.pathname.endsWith('/get_qrcode_status')) {
        if (endpoint.searchParams.get('verify_code') !== '817294') return Response.json({ status: 'need_verifycode' });
        return Response.json({ status: 'confirmed', bot_token: 'test', ilink_bot_id: 'bot', ilink_user_id: 'person',
          baseurl: 'https://ilinkai.weixin.qq.com' });
      }
      if (endpoint.pathname.endsWith('/getupdates')) {
        await setTimeout(80, undefined, { signal: options.signal });
        if (!existsSync(${JSON.stringify(firstMessage)})) return Response.json({ ret: 0, get_updates_buf: '', msgs: [] });
        const messages = ['叫我小林', '欢迎语呢？', '帮助', '线路？', '我的工作台', '我的文件', '你好'];
        return Response.json({ ret: 0, get_updates_buf: 'next', msgs: JSON.parse(options.body).get_updates_buf ? [] :
          messages.map((text, index) => ({
            message_type: 1, from_user_id: 'person', message_id: String(203 + index), context_token: index === 0 ? 'first' : 'local',
            item_list: [{ type: 1, text_item: { text } }]
          })) });
      }
      if (endpoint.pathname.endsWith('/sendmessage')) {
        const { context_token, item_list } = JSON.parse(options.body).msg;
        appendFileSync(${JSON.stringify(sentFile)}, JSON.stringify({ context_token, text: item_list[0].text_item.text }) + '\\n');
      }
      return Response.json({ ret: 0, message_id: '1234' });
    };
  `);
  async function openClient(conversationConfig = '', name = 'antigravity-mcp-client', extraEnv = {}) {
    const client = new Client({ name, version: '1.0.0' });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'core/server.mjs')], env: {
      WX_MCP_DATA_DIR: profile, WX_MCP_CONFIG: '', WX_MCP_PORT: '', WX_MCP_TOKEN: '', WX_BRIDGE_NO_BROWSER: '1',
      WX_BRIDGE_AUTO_WORKSPACE: '0',
      WX_CONVERSATION_CONFIG: conversationConfig, WX_CONVERSATION_FORMS_ENV: '', WX_BRIDGE_LANGUAGE_FILE: join(directory, 'language.json'),
      NODE_OPTIONS: '--import=' + pathToFileURL(fixture).href, ...extraEnv
    } }));
    return client;
  }
  const [a, b] = await Promise.all([openClient(), openClient()]);
  const tool = (client, name, args = {}) => client.callTool({ name, arguments: args }).then(result => {
    assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
    return result.structuredContent;
  });
  const connect = (await a.listTools()).tools.find(value => value.name === 'weixin_connect');
  assert.deepEqual(connect.inputSchema.properties.mode.enum, ['current_chat', 'cli_session']);
  assert.deepEqual(connect.inputSchema.properties.route_type.enum, ['personal', 'group']);
  assert.equal((await tool(a, 'weixin_channel_status')).accounts[0].state, 'unbound');
  const choice = await tool(a, 'weixin_connect');
  assert.equal(choice.state, 'choose_route_type');
  assert.deepEqual(choice.choices.map(item => item.route_type), ['personal', 'group']);
  const missingGroup = await a.callTool({ name: 'weixin_connect', arguments: { route_type: 'group', window_id: 'group-chat' } });
  assert.equal(missingGroup.structuredContent.code, 'route_details_required');
  const cliRoute = { route_type: 'personal', window_id: 'cli-chat', mode: 'cli_session' };
  const missingCli = await a.callTool({ name: 'weixin_connect', arguments: cliRoute });
  assert.equal(missingCli.isError, true);
  assert.equal(missingCli.structuredContent.code, 'cli_conversation_not_configured');
  await assert.rejects(readFile(join(profile, 'setup-state.json')), { code: 'ENOENT' });
  const current = { route_type: 'personal', window_id: 'personal-chat' };
  const [one, two] = await Promise.all([tool(a, 'weixin_connect', current), tool(b, 'weixin_connect', current)]);
  assert.equal(one.state, 'pairing');
  assert.equal(one.mode, 'current_chat');
  assert.equal(one.route_status, 'not_registered');
  assert.equal(one.next_action, 'finish_wechat_pairing');
  assert.deepEqual(two, one);
  const { scan_url: scan } = one;
  const html = await fetch(scan).then(reply => reply.text());
  assert.match(html, /发起宿主 · <strong>Antigravity IDE<\/strong>/u);
  assert.match(html, /当前聊天线路/u);
  const origin = new URL(scan).origin;
  const initialAttempt = await readFile(join(profile, 'setup-state.json'), 'utf8').then(JSON.parse);
  let state;
  for (let tries = 0; tries < 35; tries++) {
    state = await fetch(scan + '/state').then(reply => reply.json());
    if (state.status === 'browser_verification') break;
    await delay(100);
  }
  assert.equal(state.status, 'browser_verification');
  const verify = (from, code) => fetch(scan + '/verify', { method: 'POST',
    headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.equal((await verify('https://unrelated.example', '817294')).status, 403);
  assert.equal((await verify(origin, 'wrong')).status, 400);
  assert.equal((await verify(origin, '817294')).status, 204);
  assert.equal((await verify(origin, '817294')).status, 409);

  let online;
  for (let tries = 0; tries < 35; tries++) {
    online = await fetch(scan + '/state').then(reply => reply.json());
    if (online.status === 'connected_waiting_for_message') break;
    await delay(100);
  }
  assert.equal(online.status, 'connected_waiting_for_message');
  assert.equal(online.code, null);
  const onlineAttempt = await readFile(join(profile, 'setup-state.json'), 'utf8').then(JSON.parse);
  assert.equal(onlineAttempt.pid, initialAttempt.pid);
  const { accounts: [account] } = await tool(a, 'weixin_channel_status');
  assert.equal(account.state, 'online');
  assert.equal(account.welcome_state, 'queued');
  if (process.platform === 'win32') {
    const mm = await openClient('', 'codexmm');
    assert.ok(account.conversation_id);
    for (const window_id of [undefined, '老朱同志', account.conversation_id]) {
      const bad = await mm.callTool({name:'weixin_connect', arguments:{
        route_type:'personal', account_id:'weixin', reuse:true, window_id
      }});
      assert.equal(bad.structuredContent.code, 'codex_thread_id_required');
      assert.equal(bad.structuredContent.field, 'window_id');
      assert.match(bad.structuredContent.message, /CODEX_THREAD_ID/);
    }
  }
  await assert.rejects(readFile(sentFile), { code: 'ENOENT' });
  await writeFile(firstMessage, '');
  // Keep the initial personal greeting on its original route before switching to the new group.
  const greeting = await tool(b, 'weixin_read_events', { account_id: 'weixin', wait_ms: 4000 });
  assert.equal(greeting.events[0]?.content.text, '你好');
  const reconnected = await tool(a, 'weixin_connect', { ...current, reuse: true });
  assert.equal(reconnected.state, 'online');
  assert.equal(reconnected.next_action, 'wait_in_current_chat');
  assert.equal(reconnected.listener_window_id, current.window_id);
  assert.equal(reconnected.listener_profile_dir, profile);
  assert.deepEqual(reconnected.listener_args, ['wait','--profile-dir',profile,'--window-id',current.window_id,'--account','weixin']);
  const poll = await tool(a,'weixin_read_events',{account_id:'weixin',window_id:current.window_id,window_title:'微信gemini'});
  assert.ok(Array.isArray(poll.events));
  const groupRoute = { route_type: 'group', group_name: '项目评审群', window_id: 'group-chat', reuse: true };
  const wrongKind = await a.callTool({ name: 'weixin_connect', arguments: { ...groupRoute, window_id: current.window_id } });
  assert.equal(wrongKind.structuredContent.code, 'route_type_conflict', JSON.stringify(wrongKind.structuredContent));
  const wrongScan = await a.callTool({ name: 'weixin_connect', arguments: {
    route_type: 'group', group_name: '测试', window_id: current.window_id, account_id: 'new'
  } });
  assert.equal(wrongScan.structuredContent.code, 'route_type_conflict');
  const group = await tool(a, 'weixin_connect', groupRoute);
  assert.equal(group.group_name, '项目评审群', JSON.stringify(group));
  assert.equal(group.group_role, 'owner');
  assert.equal(group.listener_profile_dir, profile);
  assert.equal(group.listener_window_id, 'room:' + group.group_id);
  assert.deepEqual(await tool(b, 'weixin_connect', groupRoute), group);
  const renameAttempt = await a.callTool({ name: 'weixin_connect', arguments: { ...groupRoute, group_name: '另一个群' } });
  assert.equal(renameAttempt.structuredContent.code, 'group_chat_already_bound');
  const sameName = await tool(b, 'weixin_connect', { ...groupRoute, window_id: 'new-group-chat' });
  assert.notEqual(sameName.group_id, group.group_id);
  const reversed = await a.callTool({ name: 'weixin_connect', arguments: { ...current, window_id: 'group-chat', reuse: true } });
  assert.equal(reversed.structuredContent.code, 'route_type_conflict');
  const cli = join(directory, 'acp.mjs');
  const conversationConfig = join(directory, 'conversation.json');
  await writeFile(cli, `
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { loadSession: true } } :
        method === 'session/load' && params.sessionId === 'cli-test' ? {} : undefined;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601 } }) }) + '\\n');
    }
  `);
  await writeFile(conversationConfig, JSON.stringify({ account: 'weixin', initialTarget: 'CLI test', targets: [
    { kind: 'acp', name: 'CLI test', command: process.execPath, args: [cli], workspace: directory, sessionId: 'cli-test' }
  ] }));
  const cliConnection = await tool(await openClient(conversationConfig), 'weixin_connect', { ...cliRoute, reuse: true });
  assert.equal(cliConnection.state, 'online');
  assert.equal(cliConnection.mode, 'cli_session');
  assert.equal(cliConnection.route_status, 'session_verified');
  assert.match(cliConnection.message, /启动或重启已登记的对话适配器/u);
  assert.equal((await readFile(join(profile, 'setup-state.json'), 'utf8').then(JSON.parse)).pid, initialAttempt.pid);
  await a.close();
  const { events, next_cursor: nextCursor } = await tool(b, 'weixin_read_events', { account_id: 'weixin' });
  assert.equal(events.length, 1);
  assert.equal(events[0].content.text, '你好');
  assert.equal(events[0].preferred_name, '小林');
  assert.equal((await tool(b, 'weixin_channel_status')).accounts[0].preferred_name, '小林');
  const ownerMenu = await tool(b, 'weixin_connect', {route_type:'group', window_id:'owner-menu', group_name:'测试群'});
  assert.equal(ownerMenu.choices[0].label, '小林（weixin · 在线）');
  assert.ok(events[0].can_reply);
  const cursorClient = await openClient('', 'cursor-vscode');
  assert.match(cursorClient.getInstructions(), /单纯查收时，不要确认未处理的消息/u);
  assert.match(cursorClient.getInstructions(), /自动给文字回复加宿主署名/u);
  assert.match(cursorClient.getInstructions(), /严禁擅自默认绑定/u);
  assert.match(cursorClient.getInstructions(), /wait_ms/u);
  const event = events[0];
  const addressed = { account_id: event.account_id, conversation_id: event.conversation_id, reply_to: event.event_id };
  const signed = { ...addressed, request_id: 'signed-reply', content: { type: 'text', text: '已收到。' },
    current_chat: { title: '登记测试', model: 'Gemini 4 Neon' } };
  const invalid = await cursorClient.callTool({ name: 'weixin_send_message',
    arguments: { ...signed, current_chat: { model: 'Gemini\nNeon' } } });
  assert.equal(invalid.isError, true);
  assert.deepEqual(invalid.structuredContent, { code: 'invalid_arguments', field: 'current_chat.model' });
  const firstReply = await tool(cursorClient, 'weixin_send_message', signed);
  assert.equal((await tool(cursorClient, 'weixin_send_message', signed)).delivery_id, firstReply.delivery_id);
  await tool(cursorClient, 'weixin_send_message', { ...addressed, request_id: 'default-signature', content: { type: 'text', text: '默认署名' } });
  await tool(cursorClient, 'weixin_send_message', { ...addressed, request_id: 'plain-reply', verbatim: true,
    content: { type: 'text', text: '7777' } });
  let sent;
  for (let tries = 0; tries < 35; tries++) {
    sent = (await readFile(sentFile, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    })).trim().split('\n').filter(Boolean).map(JSON.parse);
    if (sent.some(item => item.text === '7777')) break;
    await delay(80);
  }
  const welcome = sent.filter(item => item.text.includes('我该怎么称呼你？'));
  assert.equal(welcome.length, 1);
  assert.equal(welcome[0].context_token, 'first');
  assert.ok(sent.some(item => item.text === '好的，以后就叫你「小林」。' && item.context_token === 'first'));
  assert.ok(sent.some(item => item.text.startsWith('小林，你好！我是小桥。')));
  assert.ok(sent.some(item => item.text.startsWith('微信桥使用说明') && item.text.includes('「成员」') && item.text.includes('「工作台」')));
  assert.ok(sent.some(item => item.text.startsWith('当前没有正在等待微信消息的窗口')));
  assert.equal(sent.filter(item => item.text === '当前未启用微信桥的工作台和文件发布服务。').length, 2);
  assert.ok(sent.some(item => item.text === '【Cursor·小桥】\n默认署名'));
  assert.equal(sent.filter(item => item.text === '【Cursor·小桥 · 对话 登记测试 · Gemini 4 Neon】\n已收到。').length, 1);
  assert.ok(sent.some(item => item.text === '7777'));
  assert.deepEqual(await tool(cursorClient, 'weixin_read_events', {
    account_id: event.account_id, cursor: nextCursor, wait_ms: 30
  }), { events: [], next_cursor: nextCursor });
  const panel = { name: 'Cursor 面板', hostName: 'Cursor', kind: 'current-window', sessionId: 'cursor-panel',
    tokenEnv: 'WX_CONVERSATION_WINDOW_TEST' };
  const panelEnv = { WX_CONVERSATION_DATA_DIR: directory, WX_CONVERSATION_WINDOW_ID: panel.sessionId,
    WX_CONVERSATION_WINDOW_TEST: 'c'.repeat(43) };
  const sharedConfig = join(directory, 'shared-conversation.json');
  await writeFile(sharedConfig, JSON.stringify({ account: 'weixin', conversation: event.conversation_id,
    targets: [panel], initialTarget: panel.name }));
  const queue = openStore(join(directory, 'conversation.sqlite'));
  try {
    const scope = conversationScope(event.account_id, event.conversation_id);
    registerWindowTargets(queue, scope, [panel], panelEnv);
    queue.put(scope, windowQueueKey(panel), event.event_id, { state: 'queued', input: 'panel job', deadline: Date.now() + 15_000 });
    const panelClient = await openClient(sharedConfig, 'cursor-vscode', panelEnv);
    const panelTools = (await panelClient.listTools()).tools.map(value => value.name);
    assert.ok(panelTools.includes('weixin_window_receive') && panelTools.includes('weixin_window_reply'));
    assert.ok(!panelTools.includes('weixin_read_events'));
    assert.equal((await panelClient.callTool({ name: 'weixin_read_events', arguments: { account_id: 'weixin' } }))
      .structuredContent.code, 'window_route_required');
    const task = await tool(panelClient, 'weixin_window_receive', { wait_ms: 0 });
    assert.equal(task.text, 'panel job');
    assert.equal((await tool(panelClient, 'weixin_window_reply', {
      event_id: task.event_id, claim: task.claim, text: 'panel reply'
    })).state, 'accepted');
    assert.equal(queue.get(scope, windowQueueKey(panel), task.event_id).reply, 'panel reply');
  } finally { queue.close(); }
  // Kill only the mock fixture service. No MCP call may be needed to wake it up.
  const stateFile = join(profile, 'setup-state.json');
  const beforeCrash = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(beforeCrash.pid, initialAttempt.pid);
  process.kill(beforeCrash.pid, 'SIGKILL');
  let resumed;
  for (let i=0; i<150; i++) {
    await delay(100);
    resumed = JSON.parse(await readFile(stateFile, 'utf8'));
    if (resumed.pid !== beforeCrash.pid && resumed.state === 'online') break;
  }
  assert.notEqual(resumed.pid, beforeCrash.pid);
  assert.equal(resumed.state,'online');
  assert.equal(resumed.scan_url,undefined);
  const restored=(await tool(cursorClient,'weixin_channel_status')).accounts[0];
  assert.equal(restored.conversation_id,account.conversation_id);
  assert.equal(restored.state,'online');
  const recoveryLog=await readFile(join(profile,'service.log'),'utf8');
  assert.equal(recoveryLog.split('"reason":"watchdog"').length,2);
  assert.ok(recoveryLog.includes('"lostPid":'+beforeCrash.pid));
  // Default weixin_connect without reuse: true must require QR scan confirmation rather than silently reusing.
  const typeMenu = await tool(cursorClient, 'weixin_connect', { account_id: 'new' });
  assert.deepEqual(typeMenu.choices.map(c => c.route_type), ['personal', 'group']);
  const accountMenu = await tool(cursorClient, 'weixin_connect', current);
  assert.equal(accountMenu.state, 'choose_account');
  assert.deepEqual(accountMenu.choices.map(c => c.account_id), ['weixin', 'new']);
  const secondPrivate = await tool(cursorClient, 'weixin_connect', {
    ...current, window_id: 'second-chat-same-account', account_id: 'weixin', reuse: true
  });
  assert.equal(secondPrivate.listener_window_id, 'second-chat-same-account');
  const rescan = await tool(cursorClient, 'weixin_connect', { ...current, account_id: 'weixin' });
  assert.equal(rescan.state, 'pairing');
  assert.equal(rescan.account_id, 'weixin');
  assert.equal(rescan.next_action, 'finish_wechat_pairing');
  assert.match(rescan.scan_url, /^http:\/\/127\.0\.0\.1:\d+\/scan\/[a-f0-9-]{36}$/u);
  // Adding a second WeChat account via weixin_connect({ account_id: 'weixin2' }) auto-registers it and opens QR pairing.
  const secondAccount = await tool(cursorClient, 'weixin_connect', { ...current, account_id: 'weixin2', window_id: 'second-personal-chat' });
  assert.equal(secondAccount.state, 'pairing');
  assert.equal(secondAccount.account_id, 'weixin2');
  assert.match(secondAccount.scan_url, /^http:\/\/127\.0\.0\.1:\d+\/scan\/[a-f0-9-]{36}$/u);
  const savedChannelConfig = JSON.parse(await readFile(join(profile, 'channel.json'), 'utf8'));
  assert.ok(savedChannelConfig.hosts[0].accounts.includes('weixin2'));
  assert.doesNotMatch(await readFile(join(profile, 'service.log'), 'utf8'), /817294/u);
});
