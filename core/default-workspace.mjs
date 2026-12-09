import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { callFormApi } from '../adapters/conversation/forms-client.mjs';
import { serveFormPublisher } from '../adapters/conversation/forms-entry.mjs';
import { validOfficialRelayTunnel } from '../adapters/conversation/relay.mjs';
import { defaultAccount, writeNewConfig } from './setup.mjs';
import { openQuickTunnel } from './quick-tunnel.mjs';
import { localize } from './language.mjs';
import { workbenchCommand } from './chat-commands.mjs';

const stateFile = directory => join(directory, 'workspace-runtime.json');
const read = path => {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
};
const save = (path, value) => writeNewConfig(path, JSON.stringify(value) + '\n');

export const workspaceRelayStarting = language => localize(language,
  '工作台、表单和文件链接需要转发。正在启动免费的临时转发（模式 0），首次开通和打开链接可能较慢。有服务器和域名时可自建转发（模式 1）。',
  'Workspace, form, and file links need a relay. The free temporary relay (mode 0) is starting and may take time to start or load links. If you have a server and domain, you can host your own relay (mode 1).');

export function defaultWorkspaceEnabled(config, env = process.env) {
  return env.WX_BRIDGE_AUTO_WORKSPACE !== '0' && !env.WX_CONVERSATION_FORMS_ENV &&
    (!config || read(config)?.autoWorkspace === true);
}

export function readWorkspaceRuntime(directory) {
  return read(stateFile(directory));
}

async function localPorts() {
  const listeners = [createServer(), createServer()];
  try {
    await Promise.all(listeners.map(async server => {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }));
    return listeners.map(server => server.address().port);
  } finally { await Promise.all(listeners.map(server => new Promise(resolve => server.close(resolve)))); }
}

async function publicReady(origin, signal) {
  for (let i = 0; i < 20 && !signal.aborted; i++) {
    try {
      const response = await fetch(origin + '/workbench', {
        method: 'HEAD', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)])
      });
      if (response.status === 200) return;
    } catch { /* Tunnel registration can precede DNS and edge routing. */ }
    await delay(500, undefined, { signal });
  }
  throw new Error('relay_unavailable');
}

function authorizeOrigin(file, grant, origin, previous) {
  const config = read(file);
  const host = config?.hosts.find(host => host.id === grant.id);
  if (config?.autoWorkspace !== true || !host || !host.accounts.includes(defaultAccount)) throw new Error('workspace_grant_missing');
  const origins = new Set(host.origins);
  if (previous && previous !== origin) origins.delete(previous);
  origins.add(origin);
  host.origins = [...origins];
  save(file, config);
  grant.origins = host.origins;
}

export async function runDefaultWorkspace({ channel, grant, directory, channelConfig, signal, language, conversationEnv,
  handleWorkbenchCommands = true, report = () => {} }, {
  openTunnel = openQuickTunnel, startPublisher = serveFormPublisher, checkPublic = publicReady, call = callFormApi
} = {}) {
  if (!grant) throw new Error('workspace_grant_missing');
  const runtimeFile = stateFile(directory);
  const progressFile = join(directory, 'workspace-progress.json');
  const relayFile = join(directory, 'workspace-relay.json');
  const previous = read(progressFile);
  let progress = previous ?? { cursor: 0, welcomed: false };
  let retryMs = 10_000;
  save(runtimeFile, { state: 'waiting_for_message' });
  while (!signal.aborted) {
    const account = channel.account(defaultAccount);
    if (progress.epoch !== account?.epoch) progress = { epoch: account?.epoch, cursor: 0, welcomed: false };
    const [first] = channel.workspaceEvents(defaultAccount);
    if (!first) {
      await delay(500, undefined, { signal }).catch(() => {});
      continue;
    }
    const stop = new AbortController();
    const lifetime = AbortSignal.any([signal, stop.signal]);
    let relay, publisher, failureState = 'relay_unavailable', failure;
    try {
      save(runtimeFile, { state: 'starting' });
      if (!progress.welcomed) {
        try {
          channel.invoke(grant, 'weixin_send_message', {
            account_id: defaultAccount, conversation_id: account.conversation, reply_to: first.id,
            request_id: 'workbench-relay-start-' + createHash('sha256').update(first.id).digest('hex').slice(0, 32),
            content: { type: 'text', text: workspaceRelayStarting(language) }
          });
        } catch (error) { report(error.message); }
      }
      const [publicPort, apiPort] = await localPorts();
      const customRelay = read(join(directory, 'workspace-relay-config.json'));
      const useOfficial = customRelay?.relayMode === 1 &&
        typeof customRelay.origin === 'string' && /^https:\/\/[^/\s]+$/iu.test(customRelay.origin) &&
        validOfficialRelayTunnel(customRelay.tunnel);
      let origin;
      if (useOfficial) {
        origin = customRelay.origin;
      } else {
        relay = await openTunnel(directory, publicPort, lifetime);
        relay.closed.then(() => stop.abort());
        origin = relay.origin;
      }
      authorizeOrigin(channelConfig, grant, origin, read(relayFile)?.origin);
      save(relayFile, { origin, relayMode: useOfficial ? 1 : 0 });
      const secret = randomBytes(32).toString('base64url');
      const config = {
        publicPort, apiPort,
        relayMode: useOfficial ? 1 : 0,
        relayOrigins: useOfficial ? { official: origin } : { free: origin },
        ...(useOfficial && { officialRelayTunnel: customRelay.tunnel }),
        directory: join(directory, 'workspace'),
        instantPageRoot: dirname(fileURLToPath(import.meta.resolve('instant-page-mcp/package.json'))),
        bindings: [{ account: defaultAccount, channelEnv: join(directory, 'channel.env') }]
      };
      const ready = Promise.withResolvers();
      publisher = startPublisher(config, secret, { signal: lifetime, onReady: ready.resolve, conversationEnv })
        .then(() => { stop.abort(); ready.reject(new Error('form_service_unavailable')); },
          error => { stop.abort(); ready.reject(error); });
      await ready.promise;
      await checkPublic(origin, lifetime);
      retryMs = 10_000;
      save(runtimeFile, { state: 'ready', apiPort, secret });
      while (!lifetime.aborted) {
        const events = channel.workspaceEvents(defaultAccount, progress.cursor);
        for (const event of events) {
          const files = handleWorkbenchCommands && event.command === 'files';
          if (files || !progress.welcomed || (handleWorkbenchCommands && workbenchCommand.test(event.text.trim()))) {
            const marker = createHash('sha256').update(event.id).digest('hex').slice(0, 12);
            try {
              const result = await call(apiPort, secret, files ? '/v1/files/open' : '/v1/workbench/open',
                { account_id: defaultAccount, event: marker });
              if (result.isError || !['accepted', 'queued', 'sending'].includes(result.data?.state)) {
                throw new Error(result.data?.code ?? 'workbench_delivery_failed');
              }
              if (!files) progress.welcomed = true;
            } catch (error) {
              if (!lifetime.aborted) {
                report(error.message);
                if (event.command === 'workbench' || files) {
                  try {
                    channel.invoke(grant, 'weixin_send_message', {
                      account_id: defaultAccount, conversation_id: account.conversation, reply_to: event.id,
                      request_id: 'page-command-unavailable-' + marker,
                      content: { type: 'text', text: localize(language,
                        files ? '小桥暂时打不开「我的文件」。请稍后再发「我的文件」。' : '小桥暂时打不开工作台。请稍后再发「工作台」。',
                        files ? 'My files is unavailable. Send “/files” to try again.' :
                          'The workspace is unavailable. Send “/workbench” to try again.') }
                    });
                  } catch (noticeError) { report(noticeError.message); }
                }
              }
            }
          }
          progress.cursor = event.seq;
        }
        if (events.length) save(progressFile, progress);
        await delay(500, undefined, { signal: lifetime }).catch(() => {});
      }
    } catch (error) {
      failure = error.message;
      if (failure === 'relay_rate_limited') {
        failureState = 'relay_rate_limited';
        retryMs = Math.max(retryMs, 300_000);
      }
    } finally {
      stop.abort();
      relay?.close();
      await publisher;
      save(runtimeFile, { state: signal.aborted ? 'stopped' : failureState });
    }
    if (!signal.aborted) {
      if (failure) report(failure);
      await delay(retryMs, undefined, { signal }).catch(() => {});
      retryMs = Math.min(retryMs * 2, 900_000);
    }
  }
}
