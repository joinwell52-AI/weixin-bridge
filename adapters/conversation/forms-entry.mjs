#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { validAlias, validPort, validSecret } from '../../core/config.mjs';
import { defaultLanguage, localize, readLanguage } from '../../core/language.mjs';
import { createChannelClient } from '../../core/http.mjs';
import { openStore } from '../store.mjs';
import { mediaRoot } from '../../core/media.mjs';
import { createPageClient } from '../codeflowmu/page-client.mjs';
import { createFormApi, createFormPublisher, resolveFormLinkTtl, resolveFormRelay } from './forms.mjs';
import { fileUserKey } from './file-folder-grants.mjs';
import { createRelayProbe, keepOfficialRelay, validOfficialRelayTunnel } from './relay.mjs';
import { resolveFileLimits } from './my-files.mjs';
import { createFormsToolCaller, formatToolResult, listFormTools } from './forms-mcp.mjs';
import { conversationState, readConversationProfile, validConversationTarget } from './config.mjs';
import packageInfo from '../../package.json' with { type: 'json' };

let language = defaultLanguage;
const t = (chinese, english) => localize(language, chinese, english);

const readLocal = path => readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
const readConfig = () => JSON.parse(readLocal(process.env.WX_FORM_CONFIG));
function boundConversationConfig(binding, activeConversation, defaultEnv) {
  const env = binding.conversationEnv ? parseEnv(readLocal(binding.conversationEnv)) : defaultEnv;
  if (!env?.WX_CONVERSATION_CONFIG || !activeConversation) return;
  const config = JSON.parse(readLocal(env.WX_CONVERSATION_CONFIG));
  if (config.account !== binding.account ||
      (config.conversation !== activeConversation && (binding.conversationEnv || config.conversation !== undefined)) ||
      !Array.isArray(config.targets) || !config.targets.every(validConversationTarget)) return;
  return { config: { ...config, conversation: activeConversation }, env };
}
const listen = async (server, port) => {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
};
const close = server => server?.listening && new Promise(resolve => server.close(resolve));

export async function serveFormPublisher(config, secret, { signal, onReady, conversationEnv } = {}) {
  if (!validPort(config.publicPort) || !isAbsolute(config.directory) || !isAbsolute(config.instantPageRoot) ||
      !Array.isArray(config.bindings) || !config.bindings.length || config.bindings.length > 20) {
    throw new Error('invalid_form_configuration');
  }
  if (config.publicPort === config.apiPort ||
      new Set(config.bindings.map(item => item.account)).size !== config.bindings.length) {
    throw new Error('invalid_form_configuration');
  }
  if (config.pageDataDirectory !== undefined &&
      (typeof config.pageDataDirectory !== 'string' || !isAbsolute(config.pageDataDirectory))) {
    throw new Error('invalid_form_page_data_directory');
  }
  const relay = resolveFormRelay(config);
  const formLinkTtlSeconds = resolveFormLinkTtl(config.formLinkTtlSeconds);
  const fileLimits = resolveFileLimits(config.fileLimits);
  const tunnel = config.relayMode === 1 ? config.officialRelayTunnel : undefined;
  if (tunnel !== undefined && !validOfficialRelayTunnel(tunnel)) throw new Error('invalid_form_relay_tunnel');
  const { createPageService } = await import(pathToFileURL(join(config.instantPageRoot, 'src/service.mjs')));
  mkdirSync(config.directory, { recursive: true, mode: 0o700 });
  const dataRoot = mediaRoot(config.directory);
  const filesPath = join(dataRoot, 'files');
  mkdirSync(filesPath, { recursive: true, mode: 0o700 });
  const filesRoot = mediaRoot(filesPath);
  if (relative(filesPath, filesRoot)) throw new Error('invalid_form_files_directory');
  const lock = new DatabaseSync(join(dataRoot, 'owner.sqlite'));
  const data = [];
  let pageRoot = dataRoot;
  let pageLock, store, publisher, api;
  const relayLifetime = new AbortController();
  let relayJob;
  try {
    lock.exec('BEGIN EXCLUSIVE');
    if (config.pageDataDirectory !== undefined) {
      mkdirSync(config.pageDataDirectory, { recursive: true, mode: 0o700 });
      pageRoot = mediaRoot(config.pageDataDirectory);
      if (relative(dataRoot, pageRoot)) {
        pageLock = new DatabaseSync(join(pageRoot, 'owner.sqlite'));
        pageLock.exec('BEGIN EXCLUSIVE');
      }
    }
    store = openStore(join(config.directory, 'forms.sqlite'));
    for (const item of config.bindings) {
      if (!validAlias(item.account) || ['.', '..'].includes(item.account) ||
          typeof item.channelEnv !== 'string' || !isAbsolute(item.channelEnv) ||
          (item.conversationEnv !== undefined && (typeof item.conversationEnv !== 'string' || !isAbsolute(item.conversationEnv)))) {
        throw new Error('invalid_form_binding');
      }
      const env = parseEnv(readFileSync(item.channelEnv, 'utf8').replace(/^\uFEFF/, ''));
      if (!validPort(env.WX_MCP_PORT) || !validSecret(env.WX_MCP_TOKEN) || !isAbsolute(env.WX_MCP_DATA_DIR)) {
        throw new Error('invalid_form_binding');
      }
      const directory = join(config.directory, item.account);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const contextFile = join(directory, 'context.json');
      const identity = { principal: item.account, workspace: 'weixin-codex', task: 'mobile-forms' };
      writeFileSync(contextFile, JSON.stringify({ ...identity, actions: {}, fields: {}, facts: {}, tables: {} }), { mode: 0o600 });
      const channelDbPath = join(env.WX_MCP_DATA_DIR, 'channel.sqlite');
      const db = new DatabaseSync(channelDbPath, { readOnly: true });
      const pageCapability = randomBytes(32).toString('base64url');
      const pageService = createPageService({ directory: join(pageRoot, item.account, 'pages'), contextFile, capability: pageCapability });
      const account = db.prepare('SELECT epoch,conversation,peer FROM accounts WHERE id=? AND active=1');
      const events = db.prepare("SELECT id FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 500");
      const eventContent = db.prepare('SELECT content FROM events WHERE epoch=? AND id=?');
      const binding = {
        id: item.account, pageService, identity, db, mediaDirectory: mediaRoot(directory),
        resultDirectory: join(pageRoot, item.account, 'results'),
        channel: createChannelClient({ port: env.WX_MCP_PORT, secret: env.WX_MCP_TOKEN }),
        allows: epoch => account.get(item.account)?.epoch === epoch,
        libraryKey(epoch) {
          const row = account.get(item.account);
          return row?.epoch === epoch && row.peer ? fileUserKey(row.peer) : undefined;
        },
        workbenchProfile(epoch) {
          const row = account.get(item.account);
          if (row?.epoch !== epoch) return { conversations: [] };
          const linked = boundConversationConfig(item, row.conversation, conversationEnv);
          const profile = linked ? readConversationProfile(linked.config, linked.env, language) : { conversations: [] };
          const hasPreferences = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_preferences'").get();
          const preferredName = profile.preferredName ?? (hasPreferences
            ? db.prepare('SELECT preferred_name FROM chat_preferences WHERE epoch=?').get(epoch)?.preferred_name : undefined);
          const hasWindows = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='waiting_windows'").get();
          const hasChatRoutes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_routes'").get();
          const hasActiveWindows = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='active_windows'").get();
          const now = Date.now();
          const waitingWindows = hasWindows
            ? db.prepare('SELECT label FROM waiting_windows WHERE epoch=? AND expires_at>? ORDER BY label LIMIT 20').all(epoch, now)
            : [];
          if (!linked && hasChatRoutes) {
            const routes = db.prepare(
              'SELECT route_key, label, MAX(last_seen_at) AS last_seen_at FROM chat_routes WHERE epoch=? AND expires_at>? GROUP BY route_key ORDER BY label, route_key LIMIT 20'
            ).all(epoch, now).filter(({ label }) => !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(label));
            const activeRow = hasActiveWindows
              ? db.prepare('SELECT route_key FROM active_windows WHERE epoch=?').get(epoch) : undefined;
            const activeKey = routes.some(r => r.route_key === activeRow?.route_key)
              ? activeRow.route_key
              : [...routes].sort((a, b) => b.last_seen_at - a.last_seen_at)[0]?.route_key;
            const conversations = routes.map(({ route_key, label }) => ({
              name: route_key, label, selected: route_key === activeKey, listening: true
            }));
            return { ...profile, conversations, ...(preferredName && { preferredName }), waitingWindows,
              canSelect: conversations.length > 0 };
          }
          return { ...profile, ...(preferredName && { preferredName }), waitingWindows,
            canSelect: Boolean(linked && existsSync(conversationState(linked.config, linked.env).stateFile)) };
        },
        selectConversation(epoch, name) {
          const row = account.get(item.account);
          if (row?.epoch !== epoch) return false;
          const linked = boundConversationConfig(item, row.conversation, conversationEnv);
          if (linked) {
            if (!linked.config.targets.some(target => target.name === name)) return false;
            const { scope, stateFile } = conversationState(linked.config, linked.env);
            if (!existsSync(stateFile)) return false;
            const navigation = openStore(stateFile);
            try { navigation.put(scope, 'context', 'active', { name }); }
            finally { navigation.close(); }
            return true;
          }
          const hasChatRoutes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_routes'").get();
          const hasActiveWindows = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='active_windows'").get();
          if (!hasChatRoutes || !hasActiveWindows) return false;
          const route = db.prepare(
            'SELECT route_key, label FROM chat_routes WHERE epoch=? AND route_key=? AND expires_at>? ORDER BY last_seen_at DESC LIMIT 1'
          ).get(epoch, name, Date.now());
          if (!route) return false;
          const writer = new DatabaseSync(channelDbPath);
          try {
            writer.prepare(`INSERT INTO active_windows VALUES (?,?,?,?)
              ON CONFLICT(epoch) DO UPDATE SET route_key=excluded.route_key, label=excluded.label, updated_at=excluded.updated_at`)
              .run(epoch, route.route_key, route.label, Date.now());
          } finally { writer.close(); }
          return true;
        },
        find(marker) {
          const row = account.get(item.account);
          if (!row) return [];
          return events.all(row.epoch).filter(({ id }) => createHash('sha256').update(id).digest('hex').slice(0,12) === marker)
            .map(({ id }) => ({ ...row, id, attachments: JSON.parse(eventContent.get(row.epoch, id).content).attachments }));
        },
        readPackageRecords(packageId) {
          const contextsDir = join(pageRoot, item.account, 'pages', 'contexts');
          if (!existsSync(contextsDir)) return [];
          const records = [];
          for (const ctx of readdirSync(contextsDir)) {
            const recDir = join(contextsDir, ctx, 'work-packages', packageId, 'records');
            if (!existsSync(recDir)) continue;
            for (const entry of readdirSync(recDir)) {
              const file = join(recDir, entry, 'record.json');
              if (!existsSync(file)) continue;
              try { records.push(JSON.parse(readFileSync(file, 'utf8'))); } catch { /* Ignore unreadable record. */ }
            }
          }
          return records.sort((a, b) => String(b.submitted_at ?? '').localeCompare(String(a.submitted_at ?? '')));
        }
      };
      data.push(binding);
      binding.pages = createPageClient({
        entry: join(config.instantPageRoot, 'bin/mcp.mjs'), port: String(await pageService.listen()), capability: pageCapability
      });
    }
    publisher = createFormPublisher({ ...relay, secret, store, bindings: data, language, filesRoot,
      fileLimits, formLinkTtlSeconds, relayProbe: createRelayProbe(),
      pdfDirectory: mediaRoot(config.directory), reportExportError: () => console.error(t('微信桥核对表副本写入失败。',
        'Weixin Bridge could not write a copy of the review form.')) });
    api = createFormApi({ publish: publisher.publish, publishFile: publisher.publishFile, openMyFiles: publisher.openMyFiles,
      openWorkbench: publisher.openWorkbench, saveMyFile: publisher.saveMyFile, readResult: publisher.readResult, secret });
    await listen(publisher.browser, config.publicPort);
    await listen(api, config.apiPort);
    if (tunnel) {
      relayJob = keepOfficialRelay(tunnel, config.publicPort, relayLifetime.signal, {
        report: () => console.error(t('官方转发连接已断开，微信桥将重试。', 'Official relay disconnected. Weixin Bridge will retry.'))
      }).catch(() => console.error(t('微信桥无法管理官方转发。', 'Weixin Bridge could not manage the official relay.')));
    }
    console.log(t('微信桥表单发布服务已就绪。', 'The Weixin Bridge form service is ready.'));
    onReady?.();
    if (signal) {
      try { await once(signal, 'abort', { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    } else await new Promise(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    relayLifetime.abort();
    await relayJob;
    await Promise.all([close(api), close(publisher?.browser)]);
    await publisher?.idle();
    for (const { db, pageService } of data) {
      await pageService.close().catch(() => {});
      db.close();
    }
    store?.close();
    pageLock?.close();
    lock.close();
  }
}

async function stdio(config, secret) {
  const server = new Server({ name: 'weixin-forms', version: packageInfo.version }, { capabilities: { tools: {} } });
  const tools = listFormTools(language);
  const callForm = createFormsToolCaller({ apiPort: config.apiPort, secret, language });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { result, isError } = await callForm(params.name, params.arguments ?? {});
    return formatToolResult(result, isError);
  });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) try {
  language = readLanguage();
  const config = readConfig();
  const secret = process.env.WX_FORM_CAPABILITY;
  if (!validPort(config.apiPort) || !validSecret(secret)) throw new Error('invalid_form_configuration');
  if (process.argv[2] === 'serve') await serveFormPublisher(config, secret);
  else await stdio(config, secret);
} catch (err) {
  const code = /^(?:invalid_form_[a-z_]+|EADDRINUSE)$/u.test(err?.message ?? '') ? err.message : 'startup_failed';
  console.error(t('微信桥表单服务启动失败：', 'The Weixin Bridge form service could not start: ') + code);
  process.exitCode = 1;
}
