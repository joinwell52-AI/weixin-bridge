import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = process.env.WX_TEST_PACKAGE_ROOT ? resolve(process.env.WX_TEST_PACKAGE_ROOT) :
  fileURLToPath(new URL('../', import.meta.url));

test('全新 MCP 安装通过本机页面配对，多窗口复用同一个后台进程', { timeout: 25000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-no-terminal-'));
  const fixture = join(directory, 'mock.mjs');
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
        return Response.json({ ret: 0, get_updates_buf: 'next', msgs: JSON.parse(options.body).get_updates_buf ? [] : [{
          message_type: 1, from_user_id: 'person', message_id: '203', context_token: 'local',
          item_list: [{ type: 1, text_item: { text: '你好' } }]
        }] });
      }
      return Response.json({ ret: 0, message_id: '1234' });
    };
  `);
  async function openClient() {
    const client = new Client({ name: 'desktop-setup-test', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'core/server.mjs')], env: {
      WX_MCP_DATA_DIR: profile, WX_MCP_CONFIG: '', WX_MCP_PORT: '', WX_MCP_TOKEN: '', WX_BRIDGE_NO_BROWSER: '1',
      WX_BRIDGE_AUTO_WORKSPACE: '0',
      WX_CONVERSATION_CONFIG: '', WX_CONVERSATION_FORMS_ENV: '', WX_BRIDGE_LANGUAGE_FILE: join(directory, 'language.json'),
      NODE_OPTIONS: '--import=' + pathToFileURL(fixture).href
    } }));
    return client;
  }
  const [a, b] = await Promise.all([openClient(), openClient()]);
  const tool = (client, name, args = {}) => client.callTool({ name, arguments: args }).then(result => {
    assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
    return result.structuredContent;
  });
  assert.ok((await a.listTools()).tools.some(value => value.name === 'weixin_connect'));
  assert.equal((await tool(a, 'weixin_channel_status')).accounts[0].state, 'unbound');
  const [one, two] = await Promise.all([tool(a, 'weixin_connect'), tool(b, 'weixin_connect')]);
  assert.equal(one.state, 'pairing');
  assert.deepEqual(two, one);
  const { scan_url: scan } = one;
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
    if (online.status === 'connected_welcome_accepted') break;
    await delay(100);
  }
  assert.equal(online.status, 'connected_welcome_accepted');
  assert.equal(online.code, null);
  const onlineAttempt = await readFile(join(profile, 'setup-state.json'), 'utf8').then(JSON.parse);
  assert.equal(onlineAttempt.pid, initialAttempt.pid);
  assert.equal((await tool(a, 'weixin_channel_status')).accounts[0].state, 'online');
  await a.close();
  const { events } = await tool(b, 'weixin_read_events', { account_id: 'weixin' });
  assert.equal(events[0].content.text, '你好');
  assert.ok(events[0].can_reply);
  assert.doesNotMatch(await readFile(join(profile, 'service.log'), 'utf8'), /817294/u);
});
