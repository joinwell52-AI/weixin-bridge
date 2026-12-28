import { idle } from './update-idle.mjs';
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
  if (config?.autoWorkspace !== true || !host || !host.accounts.length) throw new Error('workspace_grant_missing');
  const origins = new Set(host.origins);
  if (previous && previous !== origin) origins.delete(previous);
  origins.add(origin);
  host.origins = [...origins];
  save(file, config);
  grant.origins = host.origins;
}

export async function monitorRelay(verify,signal,rebuild,intervalMs){
  let misses=0;
  while(!signal.aborted){
    await delay(intervalMs,undefined,{signal}).catch(()=>{});
    if(signal.aborted)return;
    try{await verify();misses=0}
    catch{
      if(signal.aborted)return;
      if(++misses>=3){rebuild({reason:'public_probe_failed'});return}
    }
  }
}

export async function runDefaultWorkspace({ registerOutput, channel, grant, directory, channelConfig, signal, language, conversationEnv,
  handleWorkbenchCommands = true, report = () => {} }, {
  openTunnel = openQuickTunnel, startPublisher = serveFormPublisher, checkPublic = publicReady, call = callFormApi, probeIntervalMs=30000, recoveryDelayMs=2000
} = {}) {
  if (!grant) throw new Error('workspace_grant_missing');
  const runtimeFile = stateFile(directory);
  const progressFile = join(directory, 'workspace-progress.json');
  const relayFile = join(directory, 'workspace-relay.json');
  const previous = read(progressFile);
  let progress = previous ?? { cursor: 0, welcomed: false };
  const progressOf = id => {
    if (id === defaultAccount) return progress;
    progress.accounts ??= {};
    progress.accounts[id] ??= { cursor: 0, welcomed: false };
    return progress.accounts[id];
  };
  // Status notices must never consume a request that still needs its link.
  const noticeCursors = new Map();
  const notifyPending = state => {
    if (!handleWorkbenchCommands || signal.aborted) return;
    for (const id of grant.accounts) {
      const account = channel.account(id);
      if (!account) continue;
      const saved = progressOf(id);
      const offlineKey = 'offline:' + account.epoch;
      const key = state === 'starting' ? 'starting:' + account.epoch : offlineKey;
      const after = Math.max(saved.epoch === account.epoch ? saved.cursor : 0,
        noticeCursors.get(key) ?? 0, noticeCursors.get(offlineKey) ?? 0);
      for (const event of channel.workspaceEvents(id, after)) {
        if (event.seq <= after) continue;
        const files = event.command === 'files';
        if (files || event.command === 'workbench') {
          const page = files ? '我的文件' : '工作台';
          const reason = state === 'starting' ? localize(language, '转发服务正在启动', 'The relay is starting') :
            state === 'relay_rate_limited' ? localize(language, '免费转发服务触发限流', 'The free relay is rate limited') :
              localize(language, '转发服务暂不可用', 'The relay is unavailable');
          const marker = createHash('sha256').update(event.id).digest('hex').slice(0, 32);
          try {
            channel.invoke(grant, 'weixin_send_message', {
              account_id: id, conversation_id: account.conversation, reply_to: event.id,
              request_id: 'page-' + (state === 'starting' ? 'starting-' : 'offline-') + marker,
              content: { type: 'text', text: localize(language,
                `已收到「${page}」。${reason}，链接暂未发出。恢复后会自动发送，无需重复操作。`,
                `${reason}. Your ${files ? 'My files' : 'workspace'} link will be sent when ready. No need to resend.`) }
            });
          } catch (error) { report(error.message); break; }
        }
        noticeCursors.set(key, event.seq);
      }
    }
  };
  let retryMs = 10_000, recoveryMs=recoveryDelayMs;
  save(runtimeFile, { state: 'waiting_for_message' });
  while (!signal.aborted) {
    let starter;
    for (const id of grant.accounts) {
      const account = channel.account(id);
      const acctProgress = progressOf(id);
      if (acctProgress.epoch !== account?.epoch) {
        Object.assign(acctProgress, { epoch: account?.epoch, cursor: 0, welcomed: false });
      }
      const [first] = channel.workspaceEvents(id);
      if (first && account) { starter = { id, account, acctProgress, first }; break; }
    }
    if (!starter) {
      await delay(500, undefined, { signal }).catch(() => {});
      continue;
    }
    const stop = new AbortController();
    const lifetime = AbortSignal.any([signal, stop.signal]);
    let revision, switching=false, checkAt=0, selfHosted=false, verify, relayFault;
    function rebuild(issue){
      if(lifetime.aborted)return;
      relayFault=issue.reason;
      console.error(JSON.stringify({time:new Date().toISOString(),event:'workspace_rebuild',reason:relayFault}));
      stop.abort();
    }
    const changedRelay=()=>{
      if(Date.now()<checkAt)return false;
      checkAt=Date.now()+4000;
      try {
        const config=read(join(directory,'workspace-relay-config.json'));
        return config?.revision && config.revision!==revision && idle(directory);
      }catch{return false;}
    };
    let relay, publisher, failureState = 'relay_unavailable', failure;
    const starting = setInterval(() => {
      try { notifyPending('starting'); } catch (error) { report(error.message); }
    }, 3000);
    try {
      save(runtimeFile, { state: 'starting' });
      if (!starter.acctProgress.welcomed) {
        try {
          channel.invoke(grant, 'weixin_send_message', {
            account_id: starter.id, conversation_id: starter.account.conversation, reply_to: starter.first.id,
            request_id: 'workbench-relay-start-' + createHash('sha256').update(starter.first.id).digest('hex').slice(0, 32),
            content: { type: 'text', text: workspaceRelayStarting(language) }
          });
        } catch (error) { report(error.message); }
      }
      const [publicPort, apiPort] = await localPorts();
      const customRelay = read(join(directory, 'workspace-relay-config.json'));
      revision=customRelay?.revision;
      const useOfficial = customRelay?.relayMode === 1 &&
        typeof customRelay.origin === 'string' && /^https:\/\/[^/\s]+$/iu.test(customRelay.origin) &&
        validOfficialRelayTunnel(customRelay.tunnel);
      let origin;
      selfHosted=useOfficial;
      if (useOfficial) {
        origin = customRelay.origin;
      } else {
        relay = await openTunnel(directory, publicPort, lifetime);
        relay.closed.then(() => stop.abort());
        origin = relay.origin;
      }
      authorizeOrigin(channelConfig, grant, origin, read(relayFile)?.origin);
      save(relayFile, { origin, revision, relayMode: useOfficial ? 1 : 0 });
      const secret = randomBytes(32).toString('base64url');
      const boundAccounts = [...grant.accounts];
      const config = {
        publicPort, apiPort,
        relayMode: useOfficial ? 1 : 0,
        relayOrigins: useOfficial ? { official: origin } : { free: origin },
        ...(useOfficial && { officialRelayTunnel: customRelay.tunnel }),
        directory: join(directory, 'workspace'),
        instantPageRoot: dirname(fileURLToPath(import.meta.resolve('instant-page-mcp/package.json'))),
        bindings: boundAccounts.map(id => ({ account: id, channelEnv: join(directory, 'channel.env') }))
      };
      const ready = Promise.withResolvers();
      publisher = startPublisher(config, secret, { signal: lifetime, onRelayFault:rebuild, onReady: (ttl, save, check, read) => { verify=check; registerOutput?.(save,read); ready.resolve(ttl); }, conversationEnv, reviewDetail:channel.reviewDetail, readRoomArticle:channel.readRoomArticle })
        .then(() => { stop.abort(); ready.reject(new Error('form_service_unavailable')); },
          error => { stop.abort(); ready.reject(error); });
      const ttl = await ready.promise;
      await checkPublic(origin, lifetime);
      if(selfHosted&&verify)await verify();
      lifetime.throwIfAborted();
      if(selfHosted){
        console.error(JSON.stringify({time:new Date().toISOString(),event:'workspace_relay_ready'}));
        if(verify)void monitorRelay(verify,lifetime,rebuild,probeIntervalMs);
      }
      channel.setArticleRelay?.(origin,ttl);
      channel.setReviewOrigin?.(origin);
      clearInterval(starting);
      retryMs = 10_000; recoveryMs=recoveryDelayMs;
      save(runtimeFile, { state: 'ready', apiPort, secret });
      while (!lifetime.aborted) {
        if(changedRelay()){switching=true;break;}
        if (grant.accounts.some(id => !boundAccounts.includes(id))) {
          stop.abort();
          break;
        }
        let changed = false;
        for (const accountId of boundAccounts) {
          const account = channel.account(accountId);
          if (!account) continue;
          const acctProgress = progressOf(accountId);
          if (acctProgress.epoch !== account.epoch) {
            Object.assign(acctProgress, { epoch: account.epoch, cursor: 0, welcomed: false });
            changed = true;
          }
          const events = channel.workspaceEvents(accountId, acctProgress.cursor);
          for (const event of events) {
            const files = handleWorkbenchCommands && event.command === 'files';
            if (files || !acctProgress.welcomed || (handleWorkbenchCommands && workbenchCommand.test(event.text.trim()))) {
              const marker = createHash('sha256').update(event.id).digest('hex').slice(0, 12);
              try {
                const result = await call(apiPort, secret, files ? '/v1/files/open' : '/v1/workbench/open',
                  { account_id: accountId, event: marker });
                if (result.isError || !['accepted', 'queued', 'sending'].includes(result.data?.state)) {
                  throw new Error(result.data?.code ?? 'workbench_delivery_failed');
                }
                if (!files) acctProgress.welcomed = true;
              } catch (error) {
                if (!lifetime.aborted) {
                  report(error.message);
                  if (event.command === 'workbench' || files) {
                    try {
                      channel.invoke(grant, 'weixin_send_message', {
                        account_id: accountId, conversation_id: account.conversation, reply_to: event.id,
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
            acctProgress.cursor = event.seq;
            changed = true;
          }
        }
        if (changed) save(progressFile, progress);
        await delay(500, undefined, { signal: lifetime }).catch(() => {});
      }
    } catch (error) {
      failure = error.message;
      if (failure === 'relay_rate_limited') {
        failureState = 'relay_rate_limited';
        retryMs = Math.max(retryMs, 300_000);
      }
    } finally {
      registerOutput?.(undefined);
      channel.setArticleRelay?.(null);
      channel.setReviewOrigin?.(null);
      clearInterval(starting);
      stop.abort();
      relay?.close();
      await publisher;
      save(runtimeFile, { state: signal.aborted ? 'stopped' : failureState });
    }
    if (!signal.aborted) {
      if(switching){retryMs=10000;continue;}
      if (failure&&!selfHosted) report(failure);
      const pause=selfHosted?Math.min(30000,relayFault?recoveryMs:retryMs):retryMs;
      if(selfHosted){
        console.error(JSON.stringify({time:new Date().toISOString(),event:'workspace_relay_retry',reason:relayFault||'public_check_failed',retryMs:pause}));
        recoveryMs=Math.min(30000,2*recoveryMs);
      }
      const retryAt = Date.now() + pause;
      while (!signal.aborted && Date.now() < retryAt) {
        if(changedRelay())break;
        notifyPending(failureState);
        await delay(Math.min(500, Math.max(1, retryAt - Date.now())), undefined, { signal }).catch(() => {});
      }
      retryMs = Math.min(retryMs * 2, 900_000);
    }
  }
}
