#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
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
import { createFormApi, createFormPublisher, listFormTools, resolveFormRelay } from './forms.mjs';
import { fileUserKey } from './file-folder-grants.mjs';
import { createRelayProbe, keepOfficialRelay, relayUnavailableText, validOfficialRelayTunnel } from './relay.mjs';
import { resolveFileLimits } from './my-files.mjs';
import { callFormApi } from './forms-client.mjs';
import { conversationLabel, conversationTargetKey, readConversationProfile, validConversationTarget } from './config.mjs';
import { hostWorkbench, listHttpSessions } from './http-session.mjs';

let language = defaultLanguage;
const t = (chinese, english) => localize(language, chinese, english);

const readLocal = path => readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
const readConfig = () => JSON.parse(readLocal(process.env.WX_FORM_CONFIG));
async function boundConversationProfile(binding, activeConversation, port, expected) {
  if (!binding.conversationEnv || !activeConversation) return { conversations: [] };
  const env = parseEnv(readLocal(binding.conversationEnv));
  const config = JSON.parse(readLocal(env.WX_CONVERSATION_CONFIG));
  if (config.account !== binding.account || config.conversation !== activeConversation ||
      !Array.isArray(config.targets) || !config.targets.every(validConversationTarget)) return { conversations: [] };
  const snapshot = () => readConversationProfile(config, env, language);
  const { conversations, preferredName, selectedKey } = snapshot();
  const profile = { conversations: [], preferredName };
  let active;
  for (const [index, target] of config.targets.entries()) {
    if (!target.discoverSessions) {
      profile.conversations.push(conversations[index]);
      if (target.name === selectedKey) active = target;
      continue;
    }
    const directory = await listHttpSessions(target, env).catch(() => undefined);
    for (const row of directory?.targets ?? []) {
      const selected = selectedKey === '@' + conversationTargetKey(row) ||
        (selectedKey === target.name && row.sessionId === directory.selected);
      if (selected) active = row;
      profile.conversations.push({ name: row.name, kind: row.kind, selected,
        label: conversationLabel(row, { ...config, language }) });
    }
  }
  if (!active || snapshot().selectedKey !== selectedKey) return profile;
  const destination = createHash('sha256').update(JSON.stringify([String(port), binding.account, activeConversation])).digest('hex');
  const descriptor = await hostWorkbench(active, env, destination).catch(() => undefined);
  if (!descriptor) return profile;
  const key = createHash('sha256').update(JSON.stringify([conversationTargetKey(active), destination, descriptor.origin])).digest('hex');
  profile.host = { label: descriptor.label, key };
  if (expected === key) {
    const entry = await hostWorkbench(active, env, destination, true);
    if (entry && new URL(entry.url).origin === descriptor.origin) profile.entry = entry.url;
  }
  return profile;
}
const listen = async (server, port) => {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
};
const close = server => server?.listening && new Promise(resolve => server.close(resolve));

async function serve(config, secret) {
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
      const db = new DatabaseSync(join(env.WX_MCP_DATA_DIR, 'channel.sqlite'), { readOnly: true });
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
        workbenchProfile(epoch, expected) {
          const row = account.get(item.account);
          return boundConversationProfile(item, row?.epoch === epoch ? row.conversation : undefined, env.WX_MCP_PORT, expected);
        },
        find(marker) {
          const row = account.get(item.account);
          if (!row) return [];
          return events.all(row.epoch).filter(({ id }) => createHash('sha256').update(id).digest('hex').slice(0,12) === marker)
            .map(({ id }) => ({ ...row, id, attachments: JSON.parse(eventContent.get(row.epoch, id).content).attachments }));
        }
      };
      data.push(binding);
      binding.pages = createPageClient({
        entry: join(config.instantPageRoot, 'bin/mcp.mjs'), port: String(await pageService.listen()), capability: pageCapability
      });
    }
    publisher = createFormPublisher({ ...relay, secret, store, bindings: data, language, filesRoot,
      fileLimits, relayProbe: createRelayProbe(),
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
    await new Promise(resolve => {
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
  const server = new Server({ name: 'weixin-forms', version: '0.1.0' }, { capabilities: { tools: {} } });
  const tools = listFormTools(language);
  const [formTool, formResultTool, fileLinkTool, myFilesTool, saveMyFileTool, workbenchTool] = tools;
  const routes = new Map([[formTool.name, '/v1/forms'], [formResultTool.name, '/v1/forms/result'],
    [fileLinkTool.name, '/v1/files/share'], [myFilesTool.name, '/v1/files/open'], [saveMyFileTool.name, '/v1/files/save'],
    [workbenchTool.name, '/v1/workbench/open']]);
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    let result = { code: 'unknown_tool' }, isError = true;
    const path = routes.get(params.name);
    if (path) {
      try {
        ({ data: result, isError } = await callFormApi(config.apiPort, secret, path, params.arguments ?? {}));
        if (result.code === 'relay_unavailable') result.message = relayUnavailableText(language);
      } catch {
        result = { code: 'form_service_unavailable' };
      }
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError };
  });
  await server.connect(new StdioServerTransport());
}

try {
  language = readLanguage();
  const config = readConfig();
  const secret = process.env.WX_FORM_CAPABILITY;
  if (!validPort(config.apiPort) || !validSecret(secret)) throw new Error('invalid_form_configuration');
  if (process.argv[2] === 'serve') await serve(config, secret);
  else await stdio(config, secret);
} catch (err) {
  const code = /^(?:invalid_form_[a-z_]+|EADDRINUSE)$/u.test(err?.message ?? '') ? err.message : 'startup_failed';
  console.error(t('微信桥表单服务启动失败：', 'The Weixin Bridge form service could not start: ') + code);
  process.exitCode = 1;
}
