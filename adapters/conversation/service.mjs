#!/usr/bin/env node
import { mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { validAlias, validPort, validSecret } from '../../core/config.mjs';
import { openStore } from '../store.mjs';
import { createConversationBridge } from './bridge.mjs';
import { askHost } from './provider.mjs';

function loadConfig() {
  const config = JSON.parse(readFileSync(process.env.WX_CONVERSATION_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
  const { account, conversation, targets, initialTarget } = config;
  const validName = value => typeof value === 'string' && /^[\p{L}\p{N} _·.-]{1,60}$/u.test(value) && value === value.trim();
  const absolute = value => typeof value === 'string' && isAbsolute(value);
  const session = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,512}$/u.test(value);
  if (!validAlias(account) || !validAlias(conversation) || !Array.isArray(targets) ||
      targets.length === 0 || targets.length > 30 || !validName(initialTarget)) {
    throw new Error('invalid_conversation_config');
  }
  if (targets.some(target => !target || !validName(target.name) || !['codex', 'cursor'].includes(target.kind) ||
      !absolute(target.command) || !absolute(target.workspace) || !session(target.sessionId) ||
      (target.args !== undefined && (!Array.isArray(target.args) || target.args.some(arg => typeof arg !== 'string'))))) {
    throw new Error('invalid_conversation_target');
  }
  const names = new Set(targets.map(target => target.name));
  if (names.size !== targets.length || !names.has(initialTarget)) throw new Error('invalid_conversation_target');
  return { account, conversation, initialTarget, targets: targets.map(target => ({ ...target, args: target.args ?? [] })) };
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('weixin-bridge-conversation\n设置 WX_CONVERSATION_CONFIG、WX_MCP_PORT 和 WX_MCP_TOKEN 后运行。');
    return;
  }
  const config = loadConfig();
  const { WX_MCP_PORT, WX_MCP_TOKEN } = process.env;
  if (!validPort(WX_MCP_PORT) || !validSecret(WX_MCP_TOKEN)) throw new Error('invalid_channel_connection');
  const scope = createHash('sha256').update(JSON.stringify([config.account, config.conversation])).digest('hex');
  const directory = resolve(process.env.WX_CONVERSATION_DATA_DIR ||
    join(process.env.LOCALAPPDATA || homedir(), 'Weixin-Bridge-Conversations', scope));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'));
  let client;
  async function channel(name, args) {
    if (!client) {
      const connection = new Client({ name: 'weixin-bridge-conversation', version: '0.1.0' });
      connection.onclose = () => { if (client === connection) client = undefined; };
      client = connection;
      try {
        await connection.connect(new StdioClientTransport({
          command: process.execPath, args: [fileURLToPath(new URL('../../core/server.mjs', import.meta.url))],
          env: { WX_MCP_PORT, WX_MCP_TOKEN }
        }));
      } catch (error) {
        client = undefined;
        await connection.close().catch(() => {});
        throw error;
      }
    }
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.structuredContent?.code ?? 'channel_unavailable');
    return result.structuredContent;
  }
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let store, bridge;
  try {
    try { lock.exec('BEGIN EXCLUSIVE'); } catch { throw new Error('data_directory_in_use'); }
    store = openStore(join(directory, 'conversation.sqlite'));
    bridge = createConversationBridge({ ...config, store, channel, ask: askHost });
    console.log('微信桥通用对话适配器已启动。');
    let previousError;
    while (!stop.signal.aborted) {
      try {
        const { accounts } = await channel('weixin_channel_status', {});
        const account = accounts.find(value => value.account_id === config.account);
        if (account?.conversation_id === config.conversation) {
          const { events, next_cursor } = await channel('weixin_read_events', { account_id: config.account });
          for (const event of events) bridge.receive(event);
          if (events.length) await channel('weixin_ack_events', { account_id: config.account, cursor: next_cursor });
          await bridge.tick();
          previousError = undefined;
        } else {
          if (previousError !== 'conversation_not_bound') console.error('微信桥等待已登记的微信会话。');
          previousError = 'conversation_not_bound';
        }
      } catch {
        if (previousError !== 'channel_unavailable') console.error('微信桥通用对话通道暂不可用，将重试。');
        previousError = 'channel_unavailable';
      }
      await delay(750, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    process.off('SIGTERM', abort);
    process.off('SIGINT', abort);
    await bridge?.idle();
    try { await client?.close(); }
    finally { store?.close(); lock.close(); }
  }
}

main().catch(error => {
  console.error('微信桥通用对话适配器启动失败：' + (/^[a-z_]+$/.test(error.message) ? error.message : 'startup_failed'));
  process.exitCode = 1;
});
