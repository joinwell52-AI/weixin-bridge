#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createChannelClient } from '../../core/http.mjs';
import { defaultLanguage, localize, readLanguage } from '../../core/language.mjs';
import { createBridge, isTaskWindowId } from './bridge.mjs';
import { createHostClient, createLocalServer, validCapability } from './http.mjs';
import { createPageClient } from './page-client.mjs';
import { createProjectArchive } from './project-archive.mjs';
import { openStore } from './store.mjs';

let language = defaultLanguage;
const t = (chinese, english) => localize(language, chinese, english);

function port(value) {
  if (!/^[1-9][0-9]{0,4}$/.test(value ?? '') || Number(value) > 65535) throw new Error('invalid_port');
  return Number(value);
}

async function main() {
  language = readLanguage();
  if (process.argv.includes('--help')) {
    console.log('weixin-bridge-codeflowmu\n' + t('请先启动通用微信桥服务，再配置适配器与 CodeFlowMu 兼容 MCP。',
      'Start the Weixin Bridge channel service, then configure the adapter and the CodeFlowMu MCP endpoint.'));
    return;
  }
  const config = JSON.parse(readFileSync(process.env.CFM_WEIXIN_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
  const { binding, pageEntry } = config;
  const origin = new URL(config.publicOrigin);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' ||
      !['id', 'principal', 'workspace', 'instance', 'accountId', 'conversationId'].every(key =>
        typeof binding?.[key] === 'string' && binding[key].trim()) ||
      typeof pageEntry !== 'string' || !isAbsolute(pageEntry) ||
      !validCapability(process.env.PAGE_MCP_CAPABILITY) ||
      !validCapability(process.env.WX_MCP_TOKEN)) throw new Error('invalid_adapter_config');
  if (!isTaskWindowId(binding.taskId)) throw new Error('task_window_required');
  const pages = createPageClient({
    entry: pageEntry, port: String(port(process.env.PAGE_MCP_PORT)), capability: process.env.PAGE_MCP_CAPABILITY
  });
  const archiveProjectResult = config.projectDirectory === undefined ? undefined : createProjectArchive(config.projectDirectory);
  const host = createHostClient(config.hostUrl, process.env.CFM_WEIXIN_HOST_CAPABILITY);
  const channel = createChannelClient({ port: port(process.env.WX_MCP_PORT), secret: process.env.WX_MCP_TOKEN });
  const base = join(process.env.LOCALAPPDATA || homedir(), 'Weixin-Bridge-CodeFlowMu');
  const directory = resolve(process.env.CFM_WEIXIN_DATA_DIR || join(base, 'instance-' + port(process.env.CFM_WEIXIN_PORT)));
  const windowLocks = join(base, 'window-locks');
  const conversationKey = createHash('sha256').update(JSON.stringify([binding.accountId, binding.conversationId])).digest('hex');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  mkdirSync(windowLocks, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'));
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  let windowLock, server, store, bridge;
  let status = 'offline';
  const errors = new Map();
  const reportError = operation => {
    if ((errors.get(operation) ?? 0) + 60_000 > Date.now()) return;
    errors.set(operation, Date.now());
    console.error(t('CodeFlowMu 适配器操作待处理：', 'Pending CodeFlowMu adapter operation: ') + operation);
  };
  try {
    lock.exec('BEGIN EXCLUSIVE');
    windowLock = new DatabaseSync(join(windowLocks, conversationKey + '.sqlite'));
    try { windowLock.exec('BEGIN EXCLUSIVE'); }
    catch { throw new Error('conversation_window_in_use'); }
    store = openStore(join(directory, 'adapter.sqlite'));
    bridge = createBridge({ store, binding, host, pages, channel,
      publicOrigin: origin.origin, channelStatus: () => status, reportError, archiveProjectResult, language });
    server = createLocalServer(bridge, process.env.CFM_WEIXIN_CAPABILITY);
    server.listen(port(process.env.CFM_WEIXIN_PORT), '127.0.0.1');
    await once(server, 'listening');
    console.log(t('CodeFlowMu 微信桥适配器已启动。', 'The CodeFlowMu Weixin Bridge adapter is running.'));
    const account_id = binding.accountId;
    while (!stop.signal.aborted) {
      try {
        const { accounts } = await channel('weixin_channel_status', {});
        const account = accounts.find(current => current.account_id === account_id);
        status = account?.conversation_id === binding.conversationId ? account.state : 'unbound';
        if (account?.conversation_id === binding.conversationId) {
          const { events, next_cursor } = await channel('weixin_read_events', { account_id });
          for (const event of events) bridge.receive(event);
          if (events.length) await channel('weixin_ack_events', { account_id, cursor: next_cursor });
          await bridge.tick();
        }
      } catch {
        status = 'degraded';
        reportError('subscription');
      }
      await delay(750, null, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    if (server?.listening) await new Promise(done => server.close(done));
    await bridge?.idle();
    store?.close();
    windowLock?.close();
    lock.close();
  }
}
main().catch(error => {
  const code = /^[a-z_]+$/.test(error.message) ? error.message : 'startup_failed';
  console.error(t('CodeFlowMu 适配器启动失败：', 'The CodeFlowMu adapter could not start: ') + code);
  process.exitCode = 1;
});
