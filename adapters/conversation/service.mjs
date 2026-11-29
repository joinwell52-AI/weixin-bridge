#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { validAlias, validPort, validSecret } from '../../core/config.mjs';
import { defaultLanguage, localize, readLanguage } from '../../core/language.mjs';
import { openStore } from '../store.mjs';
import { createConversationBridge } from './bridge.mjs';
import { conversationState, validConversationName as validName, validConversationTarget } from './config.mjs';
import { askHost } from './provider.mjs';
import { listHttpSessions, selectHttpSession } from './http-session.mjs';
import { callFormApi } from './forms-client.mjs';

let language = defaultLanguage;
const t = (chinese, english) => localize(language, chinese, english);

function loadConfig() {
  const config = JSON.parse(readFileSync(process.env.WX_CONVERSATION_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
  const { account, conversation, targets, initialTarget, assistantName, welcomeMessage,
    askPreferredName = false, showHost = false, showModel = false, formShortcuts = {} } = config;
  if (!validAlias(account) || !validAlias(conversation) || !Array.isArray(targets) ||
      targets.length === 0 || targets.length > 30 || !validName(initialTarget)) {
    throw new Error('invalid_conversation_config');
  }
  if (welcomeMessage !== undefined && (typeof welcomeMessage !== 'string' || !welcomeMessage.trim() ||
      welcomeMessage.length > 500 || /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i.test(welcomeMessage))) {
    throw new Error('invalid_welcome_message');
  }
  if (typeof askPreferredName !== 'boolean') throw new Error('invalid_ask_preferred_name');
  if (typeof showModel !== 'boolean') throw new Error('invalid_show_model');
  if (typeof showHost !== 'boolean') throw new Error('invalid_show_host');
  if (assistantName !== undefined && (!validName(assistantName) || /\bwww\./i.test(assistantName))) {
    throw new Error('invalid_assistant_name');
  }
  const validForm = ([command, form]) => {
    if (!validName(command) || command.startsWith('切到') || command === '会话列表' ||
        typeof form?.title !== 'string' || !form.title.trim() || form.title.length > 120 || /[\r\n]|:\/\/|\bwww\./i.test(form.title) ||
        typeof form.url !== 'string' || form.url.length > 2048 ||
        (form.expiresAt !== undefined && (!Number.isSafeInteger(form.expiresAt) || form.expiresAt <= 0))) return false;
    const url = URL.parse(form.url);
    return url?.protocol === 'https:' && !url.username && !url.password;
  };
  if (!formShortcuts || Array.isArray(formShortcuts) || typeof formShortcuts !== 'object' ||
      Object.keys(formShortcuts).length > 20 || !Object.entries(formShortcuts).every(validForm)) {
    throw new Error('invalid_form_shortcuts');
  }
  if (!targets.every(validConversationTarget)) {
    throw new Error('invalid_conversation_target');
  }
  const names = new Set(targets.map(target => target.name));
  if (names.size !== targets.length || !names.has(initialTarget)) throw new Error('invalid_conversation_target');
  return { account, conversation, initialTarget, assistantName, welcomeMessage, askPreferredName, showHost, showModel, formShortcuts,
    targets: targets.map(target => target.kind === 'http-session-events' ? target : { ...target, args: target.args ?? [] }) };
}

function formsActions() {
  const envFile = process.env.WX_CONVERSATION_FORMS_ENV;
  const settings = envFile ? parseEnv(readFileSync(envFile, 'utf8').replace(/^\uFEFF/, '')) : process.env;
  const { WX_FORM_CONFIG, WX_FORM_CAPABILITY } = settings;
  if (!WX_FORM_CONFIG && !WX_FORM_CAPABILITY) return {};
  if (!WX_FORM_CONFIG || !validSecret(WX_FORM_CAPABILITY)) throw new Error('invalid_forms_connection');
  const { apiPort } = JSON.parse(readFileSync(WX_FORM_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
  if (!validPort(apiPort)) throw new Error('invalid_forms_connection');
  const action = path => async args => {
    const { data, isError } = await callFormApi(apiPort, WX_FORM_CAPABILITY, path, args);
    if (isError) throw new Error(data?.code ?? 'form_service_unavailable');
    return data;
  };
  return {
    saveMyFile: action('/v1/files/save'), openMyFiles: action('/v1/files/open'), openWorkbench: action('/v1/workbench/open')
  };
}

async function main() {
  language = readLanguage();
  if (process.argv.includes('--help')) {
    console.log('weixin-bridge-conversation [--status]\n' + t('设置 WX_CONVERSATION_CONFIG、WX_MCP_PORT 和 WX_MCP_TOKEN 后运行。',
      'Set WX_CONVERSATION_CONFIG, WX_MCP_PORT and WX_MCP_TOKEN before starting.'));
    return;
  }
  const config = loadConfig();
  const { WX_MCP_PORT, WX_MCP_TOKEN } = process.env;
  if (!validPort(WX_MCP_PORT) || !validSecret(WX_MCP_TOKEN)) throw new Error('invalid_channel_connection');
  const { scope, directory, stateFile } = conversationState(config);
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
  if (process.argv.includes('--status')) {
    try {
      const { accounts } = await channel('weixin_channel_status', {});
      const account = accounts.find(value => value.account_id === config.account);
      const counts = { received: {}, deliveryReceipts: {} };
      if (existsSync(stateFile)) {
        const local = new DatabaseSync(stateFile, { readOnly: true });
        const mapCounts = rows => Object.fromEntries(rows.map(({ state, count }) => [state, count]));
        try {
          counts.received = mapCounts(local.prepare(`SELECT json_extract(data, '$.state') AS state, count(*) AS count
            FROM records WHERE scope=? AND category='message' GROUP BY state`).all(scope));
          counts.deliveryReceipts = mapCounts(local.prepare(`SELECT json_extract(receipt.value, '$.state') AS state, count(*) AS count
            FROM records, json_each(records.data, '$.deliveries') AS receipt
            WHERE records.scope=? AND records.category='message' GROUP BY state`).all(scope));
        } finally { local.close(); }
      }
      console.log(JSON.stringify({ account: config.account, channel: account?.state ?? 'unavailable',
        boundToConfiguredConversation: account?.conversation_id === config.conversation,
        ...(account?.welcome_state && { bindingWelcome: account.welcome_state }), ...counts }, null, 2));
    } finally { await client?.close(); }
    return;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'));
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let store, bridge;
  try {
    try { lock.exec('BEGIN EXCLUSIVE'); } catch { throw new Error('data_directory_in_use'); }
    store = openStore(stateFile);
    bridge = createConversationBridge({ ...config, store, channel, ask: askHost, language,
      selectDiscovered: selectHttpSession, ...formsActions() });
    const directories = config.targets.filter(target => target.kind === 'http-session-events' && target.discoverSessions);
    let refreshAfter = 0;
    console.log(t('微信桥通用对话适配器已启动。', 'The Weixin Bridge conversation adapter is running.'));
    let previousError;
    while (!stop.signal.aborted) {
      try {
        const { accounts } = await channel('weixin_channel_status', {});
        const account = accounts.find(value => value.account_id === config.account);
        if (account?.conversation_id === config.conversation) {
          bridge.noteBindingWelcome(account.welcome_state);
          const { events, next_cursor } = await channel('weixin_read_events', { account_id: config.account });
          if (directories.length && (events.length || Date.now() >= refreshAfter)) {
            const results = await Promise.allSettled(directories.map(async target =>
              bridge.updateDirectory(target.name, await listHttpSessions(target))));
            refreshAfter = results.some(result => result.status === 'rejected') ? Date.now() + 10_000 : Infinity;
          }
          for (const event of events) await bridge.receive(event);
          if (events.length) await channel('weixin_ack_events', { account_id: config.account, cursor: next_cursor });
          await bridge.tick();
          previousError = undefined;
        } else {
          if (previousError !== 'conversation_not_bound') console.error(t('微信桥等待已登记的微信会话。',
            'Weixin Bridge is waiting for a registered WeChat conversation.'));
          previousError = 'conversation_not_bound';
        }
      } catch {
        if (previousError !== 'channel_unavailable') console.error(t('微信桥通用对话通道暂不可用，将重试。',
          'The Weixin Bridge channel is unavailable. Retrying.'));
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
  console.error(t('微信桥通用对话适配器启动失败：', 'The Weixin Bridge conversation adapter could not start: ') +
    (/^[a-z_]+$/.test(error.message) ? error.message : 'startup_failed'));
  process.exitCode = 1;
});
