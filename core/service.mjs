#!/usr/bin/env node
import { hostRegistry, stillSelected } from './host-registry.mjs';
import { FileStorage, MemoryStorage } from '@wechatbot/wechatbot';
import qr from 'qrcode-terminal';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { openChannel, RequestError } from './channel.mjs';
import { createChannelClient, createChannelServer } from './http.mjs';
import { loadServiceConfig, validAlias, watchServiceOrigins } from './config.mjs';
import { createILinkTransport, SessionExpired } from './ilink.mjs';
import { openQrPage } from './qr-page.mjs';
import { createBindingBot, bindingFailure } from './binding.mjs';
import { defaultLanguage, localize, readLanguage } from './language.mjs';
import { configureDefaultProfile, defaultAccount, readDefaultProfile, showSetupQr, writeSetupState } from './setup.mjs';
import { maxEventWaitMs, windowIdPattern } from './tools.mjs';
import { namePrompt, remarkTip } from './chat-commands.mjs';

let language = defaultLanguage;
function diagnostic(event, detail = {}) {
  console.error(JSON.stringify({time:new Date().toISOString(),pid:process.pid,event,...detail}));
}
function safeError(err) {
  return typeof err?.code === 'string' && /^[A-Z_0-9]{2,48}$/.test(err.code) ? err.code : 'worker_error';
}
if (process.argv.includes('--desktop-pairing')) {
  process.on('uncaughtExceptionMonitor', (err, origin)=>diagnostic('fatal',{origin,code:safeError(err)}));
  process.on('exit', code=>diagnostic('exit',{code}));
}

async function supervise(task, signal, worker, onFailure) {
  let wait = 1000;
  while (!signal.aborted) {
    const started = Date.now();
    try { await task(); return; }
    catch (err) {
      if (signal.aborted) return;
      onFailure?.();
      if (Date.now()-started > 60000) wait=1000;
      diagnostic('retry',{worker,code:safeError(err),wait});
      await delay(wait, null, {signal}).catch(()=>{});
      wait=Math.min(wait*2,30000);
    }
  }
}
const t = (chinese, english) => localize(language, chinese, english);
const bindingWelcome = (setup = false) => t([
  setup ? '你好，我是小桥。微信已经连上啦！' : '你好，我是微信桥 · WXBR。微信已经连上啦！',
], [
  setup ? 'Hi, I’m Xiaoqiao. Your WeChat is connected!' : 'Hi, I’m Weixin Bridge (WXBR). Your WeChat is connected!',
]).concat(namePrompt(language), remarkTip(language)).join('\n');

async function pin() {
  process.stdout.write(t('请输入手机显示的配对码（输入隐藏）：', 'Enter the pairing code from your phone (input hidden): '));
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: muted, terminal: true });
  reader.on('SIGINT', () => process.exit(130));
  try { return (await reader.question('')).trim(); }
  finally { reader.close(); process.stdout.write('\n'); }
}
async function runAccount(channel, id, storage, grants, signal, onExpired) {
  const row = channel.account(id);
  if (!row?.active) return;
  const credentials = await storage.get('credentials');
  if (credentials?.accountId !== row.bot || credentials.userId !== row.peer) {
    channel.setStatus(id, 'expired');
    onExpired?.();
    return;
  }
  const wire = createILinkTransport(credentials);
  const local = new AbortController();
  const accountSignal = AbortSignal.any([signal, local.signal]);
  let expired = false;
  function expire() {
    expired = true;
    channel.setStatus(id, 'expired');
    local.abort();
    onExpired?.();
  }
  if (accountSignal.aborted) return;
  try {
    await wire.notifyStart(accountSignal);
    if (!accountSignal.aborted) channel.setStatus(id, 'online');
  } catch (error) {
    if (error instanceof SessionExpired) {
      expire();
      return;
    }
    if (!accountSignal.aborted) console.error(t('微信通道上线通知未确认：', 'WeChat start notification unconfirmed: ') + id);
  }
  const transport = {
    async send(item) {
      const result = await wire.send(item, accountSignal);
      if (result === 'expired') expire();
      return result;
    }
  };
  async function poll() {
    let backoff = 1000;
    while (!accountSignal.aborted) {
      const cursor = channel.account(id).cursor;
      try {
        const batch = await wire.read(cursor, accountSignal);
        channel.commitBatch(id, cursor, batch.cursor, batch.messages);
        if (batch.messages.some(message => message.attachments?.length)) channel.relayRoomMedia(id).catch(() => {});
        channel.setStatus(id, 'online');
        backoff = 1000;
      } catch (error) {
        if (accountSignal.aborted) break;
        if (error instanceof SessionExpired) {
          expire();
          break;
        }
        channel.setStatus(id, 'degraded');
        await delay(backoff, null, { signal: accountSignal }).catch(() => {});
        backoff = Math.min(10000, backoff * 2);
      }
    }
  }
  async function deliver() {
    while (!accountSignal.aborted) {
      await channel.drain(id, transport, grants, accountSignal);
      await channel.waitForDelivery(id,accountSignal);
    }
  }
  // Stop the sibling loop if a local storage error terminates either worker.
  let failure;
  const workers = [poll(), deliver()].map(worker => worker.catch(error => {
    if (!accountSignal.aborted) failure = error;
    local.abort();
  }));
  try {
    await Promise.all(workers);
    if (failure && !expired) throw failure;
  } finally {
    if (!expired) {
      channel.setStatus(id, 'offline');
      await wire.notifyStop().catch(() => console.error(t('微信通道离线通知未确认：', 'WeChat stop notification unconfirmed: ') + id));
    }
  }
}
function parseWaitArgs(argv) {
  let title, profileDir, host = process.env.WX_BRIDGE_HOST_NAME?.trim() || '', accountList = [defaultAccount], allAccounts = false, windowId, waitMs = maxEventWaitMs;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--title' && next !== undefined) { title = next.trim(); i++; }
    else if (flag === '--host' && next !== undefined) { host = next.trim(); i++; }
    else if (flag === '--account' && next !== undefined) {
      accountList = next.split(',').map(s => s.trim()).filter(Boolean);
      allAccounts = false;
      i++;
    }
    else if (flag === '--all-accounts') { allAccounts = true; }
    else if (flag === '--profile-dir' && next?.trim()) { profileDir = resolve(next); i++; }
    else if (flag === '--window-id' && next !== undefined) { windowId = next.trim(); i++; }
    else if (flag === '--wait-ms' && next !== undefined) { waitMs = Number(next); i++; }
    else throw new RequestError('invalid_command');
  }
  if (!title || title.length > 140 || /[<>\x00-\x1f\x7f]/u.test(title) ||
      (!allAccounts && (!accountList.length || !accountList.every(validAlias))) ||
      !Number.isInteger(waitMs) || waitMs < 1 || waitMs > maxEventWaitMs ||
      (windowId !== undefined && !new RegExp(windowIdPattern).test(windowId))) {
    throw new RequestError('invalid_arguments');
  }
  const fullTitle = host && !title.startsWith(host + ' · ') ? host + ' · ' + title : title;
  if (fullTitle.length > 140 || /[<>\x00-\x1f\x7f]/u.test(fullTitle)) throw new RequestError('invalid_arguments');
  return { profileDir, accountIds: [...new Set(accountList)], allAccounts, windowTitle: fullTitle, windowId, waitMs };
}

async function runWaitCommand(argv) {
  const { profileDir, accountIds: fixedAccounts, allAccounts, windowTitle, windowId, waitMs } = parseWaitArgs(argv);
  const stop = new AbortController();
  const halt = () => stop.abort();
  process.once('SIGINT', halt);
  process.once('SIGTERM', halt);
  try {
    while (!stop.signal.aborted) {
      let port = process.env.WX_MCP_PORT;
      let secret = process.env.WX_MCP_TOKEN;
      if (profileDir || !port || !secret) {
        const defaults = readDefaultProfile(profileDir ? {WX_MCP_DATA_DIR: profileDir} : process.env);
        if (profileDir && !defaults) throw new RequestError('listener_profile_missing');
        port = defaults?.WX_MCP_PORT;
        secret = defaults?.WX_MCP_TOKEN;
      }
      if (!port || !secret) {
        await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
        continue;
      }
      const call = createChannelClient({ port, secret });
      let targets = fixedAccounts;
      if (allAccounts) {
        try {
          const statusRes = await call('weixin_channel_status', {}, stop.signal);
          const activeIds = (statusRes?.accounts ?? [])
            .filter(a => a.state !== 'unbound' && a.state !== 'disabled')
            .map(a => a.account_id);
          targets = activeIds.length ? activeIds : (statusRes?.accounts ?? []).map(a => a.account_id);
        } catch (error) {
          if (stop.signal.aborted) return;
          await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
          continue;
        }
        if (!targets.length) {
          await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
          continue;
        }
      }
      if (targets.length === 1) {
        try {
          const result = await call('weixin_read_events', {
            account_id: targets[0],
            wait_ms: waitMs,
            window_title: windowTitle,
            ...(windowId && { window_id: windowId })
          }, stop.signal);
          if (Array.isArray(result?.events) && result.events.length > 0) {
            process.stdout.write(JSON.stringify(result) + '\n');
            return;
          }
        } catch (error) {
          if (stop.signal.aborted) return;
          const code = error instanceof RequestError ? error.message : '';
          if (code === 'route_disconnected') {
            process.stdout.write(JSON.stringify({ disconnected: true, window_title: windowTitle }) + '\n');
            return;
          }
          if (['wechat_authorization_expired', 'not_bound', 'not_found', 'invalid_arguments', 'scope_denied'].includes(code)) {
            throw error;
          }
          await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
        }
        continue;
      }
      // Single-process multi-account zero-quota wait: race all target accounts in parallel.
      const batchAbort = new AbortController();
      const batchSignal = AbortSignal.any([stop.signal, batchAbort.signal]);
      let winner = null;
      let disconnected = false;
      const tasks = targets.map(accountId =>
        call('weixin_read_events', {
          account_id: accountId,
          wait_ms: waitMs,
          window_title: windowTitle,
          ...(windowId && { window_id: windowId })
        }, batchSignal).then(result => {
          if (!winner && Array.isArray(result?.events) && result.events.length > 0) {
            winner = result;
            batchAbort.abort();
          }
        }).catch(error => {
          const code = error instanceof RequestError ? error.message : '';
          if (code === 'route_disconnected') {
            disconnected = true;
            batchAbort.abort();
          }
        })
      );
      await Promise.allSettled(tasks);
      if (stop.signal.aborted) return;
      if (winner) {
        process.stdout.write(JSON.stringify(winner) + '\n');
        return;
      }
      if (disconnected) {
        process.stdout.write(JSON.stringify({ disconnected: true, window_title: windowTitle }) + '\n');
        return;
      }
    }
  } finally {
    process.off('SIGINT', halt);
    process.off('SIGTERM', halt);
  }
}

async function main() {
  language = readLanguage();
  const [command = process.env.WX_MCP_CONFIG ? 'serve' : 'setup', account] = process.argv.slice(2);
  const setup = command === 'setup';
  const desktopPairing = setup && process.argv.includes('--desktop-pairing');
  let setupAccount = defaultAccount;
  if (setup) {
    const rest = process.argv.slice(3);
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      if (flag === '--account' && rest[i + 1] !== undefined) {
        setupAccount = rest[++i];
        if (!validAlias(setupAccount)) throw new RequestError('invalid_command');
      } else if (!['--no-open', '--repair', '--desktop-pairing'].includes(flag)) {
        throw new RequestError('invalid_command');
      }
    }
  }
  const mode = setup ? 'connect' : command;
  const id = setup ? setupAccount : account;
  const connect = mode === 'connect';
  const repair = connect && process.argv.includes('--repair');
  if (mode === '--help') {
    console.log('weixin-bridge-service [settings [--no-open] | setup [--account <id>] [--repair] [--no-open] | serve | check | status [--profile-dir <directory>] | wait [--profile-dir <directory>] --title <title> [--host <host>] [--account <id>] [--window-id <id>] | connect <account_id> [--repair] | bind <account_id> [--qr-page] | revoke <account_id>]');
    return;
  }
  let registry;
  if (!process.env.WX_BRIDGE_REGISTRY && (mode==='settings' || setup ||
      (['status','wait'].includes(mode) && !process.argv.includes('--profile-dir') && !process.env.WX_MCP_PORT && !process.env.WX_MCP_TOKEN))) {
    registry=hostRegistry();
    if(!registry.directory && mode!=='settings')throw new RequestError('shared_profile_required');
    if(registry.directory){
      process.env.WX_MCP_DATA_DIR=registry.directory;
      process.env.WX_BRIDGE_REGISTRY=registry.file;
    }
  }
  if (mode === 'settings') {
    const {openRelaySettings}=await import('./relay-settings.mjs');
    const page=await openRelaySettings({registry,open:!process.argv.includes('--no-open')});
    console.log(page.url);
    return;
  }
  if (mode === 'wait') {
    await runWaitCommand(process.argv.slice(3));
    return;
  }
  if (setup) {
    const { settings, hostFile } = await configureDefaultProfile(process.env, { accountId: setupAccount });
    Object.assign(process.env, settings);
    console.log(t('本机 MCP 宿主配置：', 'Local MCP host configuration: ') + hostFile);
  }
  if (mode === 'status' && (id === undefined || id === '--profile-dir')) {
    const explicit = id === '--profile-dir';
    if (explicit && (!process.argv[4]?.trim() || process.argv.length !== 5)) throw new RequestError('invalid_command');
    const profile = explicit ? readDefaultProfile({WX_MCP_DATA_DIR:resolve(process.argv[4])})
      : process.env.WX_MCP_PORT && process.env.WX_MCP_TOKEN ? process.env : readDefaultProfile();
    if (!profile) throw new RequestError('listener_profile_missing');
    const call = createChannelClient({ port: profile.WX_MCP_PORT, secret: profile.WX_MCP_TOKEN });
    console.log(JSON.stringify(await call('weixin_channel_status', {}), null, 2));
    return;
  }
  let configuration, adapter, profile;
  if (connect && validAlias(id)) {
    configuration = loadServiceConfig();
    if (![...configuration.grants.values()].some(grant => grant.accounts.includes(id))) throw new RequestError('account_not_granted');
    if (process.env.WX_CONVERSATION_CONFIG) {
      adapter = await import('../adapters/conversation/service.mjs');
      profile = adapter.loadConversationConfig({ allowUnassigned: true });
      if (profile.account !== id) throw new RequestError('binding_account_mismatch');
      if (![...configuration.grants.values()].some(grant =>
        grant.accounts.includes(id) && grant.secret === process.env.WX_MCP_TOKEN)) throw new RequestError('invalid_channel_connection');
    }
  } else if (['serve', 'check'].includes(mode) && id === undefined) {
    configuration = loadServiceConfig();
    if (mode === 'check') {
      const { port, grants } = configuration;
      const accounts = [...new Set([...grants.values()].flatMap(host => host.accounts))];
      console.log(JSON.stringify({ ready: true, port, hosts: grants.size, accounts }, null, 2));
      return;
    }
  } else if (!['bind', 'revoke'].includes(mode) || !validAlias(id)) {
    throw new RequestError('invalid_command');
  }
  if (mode === 'bind' && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new RequestError('interactive_terminal_required');
  const directory = resolve(process.env.WX_MCP_DATA_DIR || join(process.env.LOCALAPPDATA || homedir(), 'Weixin-Bridge'));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'));
  const storagePath = alias => join(directory, 'accounts', 'account-' + alias.toLowerCase());
  const storage = (alias, epoch = channel?.account(alias)?.epoch) => {
    const base = storagePath(alias);
    const revision = epoch && join(base, epoch);
    return new FileStorage(revision && existsSync(join(revision, 'credentials.json')) ? revision : base);
  };
  let updates, channel, server, qrPage, stopWatchingOrigins;
  const shutdown = new AbortController();
  if(setup && process.env.WX_BRIDGE_REGISTRY){
    const timer=setInterval(()=>{
      try{
        if(stillSelected(process.env.WX_BRIDGE_REGISTRY,directory))return;
        setupState('stopped');
        shutdown.abort();
      }catch{ console.error('shared_profile_check_failed'); }
    },2000);
    timer.unref();
    shutdown.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
  }
  const runningAccounts = new Set();
  const jobs = [];
  let accountsStarted = false;
  function startAccount(alias) {
    if (runningAccounts.has(alias) || shutdown.signal.aborted) return;
    runningAccounts.add(alias);
    const { grants } = configuration;
    jobs.push(supervise(()=>runAccount(channel, alias, storage(alias), grants, shutdown.signal,
      desktopPairing && alias === id ? () => {
        setupState('expired');
        if (qrPage) qrPage.setStatus('bound_connection_unavailable');
        diagnostic('authorization_expired',{account:alias});
        if (![...runningAccounts].some(other=>other!==alias && channel.account(other)?.active)) shutdown.abort();
      } : undefined), shutdown.signal, 'account:'+alias, ()=>channel.setStatus(alias, 'degraded')));
  }
  function setupState(state, scan_url) {
    if (desktopPairing) writeSetupState(directory, { state, adapter: Boolean(adapter), account_id: id, ...(scan_url && { scan_url }) });
  }
  async function listen() {
    const { port, grants } = configuration;
    server = createChannelServer(channel, grants, shutdown.signal);
    server.listen(port, '127.0.0.1');
    try { await once(server, 'listening'); }
    catch (error) {
      if (error.code === 'EADDRINUSE') throw new RequestError('port_in_use');
      throw error;
    }
    stopWatchingOrigins = watchServiceOrigins(configuration, process.env, {
      onAccountsAdded: added => {
        if (!accountsStarted) return;
        for (const alias of added) startAccount(alias);
      }
    });
    console.log(t('微信桥已监听本机端口 ', 'Weixin Bridge is listening on local port ') + port);
  }
  try {
    // On Windows the previous pairing worker can still own SQLite after its HTTP listener closes.
    // Keep single ownership, but give a retiring desktop worker time to release its handle.
    if (desktopPairing) lock.exec('PRAGMA busy_timeout=2000');
    try { lock.exec('BEGIN EXCLUSIVE'); } catch (error) {
      if (error.errcode !== 5 && error.errcode !== 6) throw error;
      throw new RequestError('data_directory_in_use');
    }
    const workspace = setup && configuration.autoWorkspace ? await import('./default-workspace.mjs') : undefined;
    const workspaceEnabled = workspace?.defaultWorkspaceEnabled(process.env.WX_MCP_CONFIG) ?? false;
    if (desktopPairing && !adapter) {
      const { updater } = await import('./auto-update.mjs');
      updates = updater(directory,id,shutdown.signal,()=>{setupState('updating');diagnostic('update');shutdown.abort();}, () =>
        channel?.invoke(configuration.grants.get('local'),'weixin_channel_status',{}).accounts
          .some(a=>a.account_id===id && a.state==='online'));
    }
    let automaticWorkspace;
    channel = openChannel(join(directory, 'channel.sqlite'), {
      saveOutput: args=>automaticWorkspace?.saveOutput?.(args),
      readOutput: args=>automaticWorkspace?.readOutput?.(args),
      notificationGrants:configuration?.grants, updates, currentChat: setup && !adapter, workspaceEnabled, language });
    if (mode === 'revoke') {
      const credentials = storage(id);
      channel.revoke(id);
      await credentials.clear();
      console.log(t('已撤销本机绑定。', 'The local WeChat connection was revoked.'));
      return;
    }
    const previous = id && channel.account(id);
    if (profile?.conversation && (!previous?.active || profile.conversation !== previous.conversation)) {
      throw new RequestError('conversation_not_bound');
    }
    if (repair && !previous?.active) throw new RequestError('not_bound');
    if (connect) await listen();
    if (mode === 'bind' || (connect && (!previous?.active || repair))) {
      if (mode === 'bind' && previous?.active) throw new RequestError('already_bound');
      if (!desktopPairing && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new RequestError('interactive_terminal_required');
      if (connect || process.argv.includes('--qr-page')) {
        qrPage = await openQrPage(language, { hostName: process.env.WX_BRIDGE_HOST_NAME,
          mode: process.env.WX_BRIDGE_PAIRING_MODE, autoWorkspace: setup && configuration.autoWorkspace &&
          process.env.WX_BRIDGE_AUTO_WORKSPACE !== '0' && !process.env.WX_CONVERSATION_FORMS_ENV });
        setupState('pairing', qrPage.url);
        console.log(t('请在电脑浏览器打开扫码页：', 'Open the scan page in your computer browser: ') + qrPage.url);
        if (setup && !process.argv.includes('--no-open') && process.env.WX_BRIDGE_NO_BROWSER !== '1') showSetupQr(qrPage.url);
      }
      let credentials;
      try {
        credentials = await createBindingBot(connect ? new MemoryStorage() : new FileStorage(storagePath(id))).login({ force: true, callbacks: {
          onQrUrl: url => {
            if (qrPage) qrPage.setCode(url);
            else qr.generate(url, { small: true });
          },
          onScanned: () => {
            qrPage?.setStatus('scanned');
            console.log(t('请在微信中确认。', 'Confirm the connection in WeChat.'));
          },
          onExpired: () => qrPage?.setStatus('refreshing'),
          onVerifyCode: async () => {
            if (desktopPairing) {
              const code = await qrPage.requestCode();
              if (!code) throw new RequestError('qr_expired');
              return code;
            }
            qrPage?.setStatus('verification');
            return pin();
          }
        } });
        if (connect) {
          if (repair && previous.peer !== credentials.userId) throw new RequestError('binding_account_mismatch');
          const epoch = randomUUID();
          const nextStorage = new FileStorage(join(storagePath(id), epoch));
          const previousStorage = repair ? storage(id) : undefined;
          await nextStorage.set('credentials', credentials);
          try {
            channel.bind(id, credentials.accountId, credentials.userId, bindingWelcome(setup),
              { resume: repair, epoch, welcomeOnFirstMessage: setup });
          }
          catch (error) { await nextStorage.clear().catch(() => {}); throw error; }
          // The current epoch selects the credential revision after the binding commits.
          await previousStorage?.delete('credentials').catch(() => {});
        } else {
          channel.bind(id, credentials.accountId, credentials.userId, bindingWelcome());
        }
      } catch (error) {
        const failure = bindingFailure(error);
        setupState(failure.message);
        qrPage?.setStatus(failure.message);
        if (qrPage) await delay(1500);
        throw failure;
      }
      if (!connect) {
        qrPage?.setStatus('welcome_sending');
        console.log(t('已绑定本机账号别名 ' + id + '，正在主动发送欢迎语。',
          'Connected local account ' + id + '. Sending the welcome message.'));
        let confirmed = false;
        try {
          await channel.drain(id, createILinkTransport(credentials), new Map(), shutdown.signal);
          confirmed = channel.bindingWelcomeState(id) === 'accepted';
        } catch { /* The binding remains valid if the welcome cannot be sent. */ }
        qrPage?.setStatus(confirmed ? 'bound_welcome_accepted' : 'bound_welcome_unconfirmed');
        console.log(confirmed
          ? t('微信平台已受理欢迎语，请在手机会话中查看。', 'WeChat accepted the welcome message. Check the conversation on your phone.')
          : t('绑定已成功，欢迎语的发送结果未确认。', 'WeChat is connected. Delivery of the welcome message is unconfirmed.'));
        if (qrPage) await delay(1500);
        return;
      }
      qrPage.setStatus('connecting');
    }
    if (!server) await listen();
    const { grants } = configuration;
    setupState('starting', qrPage?.url);
    const stopped = new Promise(resolve => {
      function stop(signal) { setupState('stopped'); diagnostic('stop',{signal}); shutdown.abort(); resolve(); }
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      shutdown.signal.addEventListener('abort', resolve, { once: true });
    });
    accountsStarted = true;
    const accounts = new Set([...grants.values()].flatMap(host => host.accounts));
    for (const alias of accounts) startAccount(alias);
    if (workspaceEnabled) {
      const { readWorkspaceRuntime, runDefaultWorkspace } = workspace;
      automaticWorkspace = () => readWorkspaceRuntime(directory);
      jobs.push(runDefaultWorkspace({ registerOutput: (save,read) => { automaticWorkspace.saveOutput = save; automaticWorkspace.readOutput = read; }, channel, grant: grants.get('local'), directory,
        channelConfig: process.env.WX_MCP_CONFIG, signal: shutdown.signal, language,
        conversationEnv: profile ? process.env : undefined, handleWorkbenchCommands: !adapter,
        report: code => console.error(code === 'relay_rate_limited'
          ? t('免费转发限制创建新隧道，至少等待 5 分钟后重试。', 'The free relay is limiting new tunnels. Waiting at least 5 minutes before retrying.')
          : t('工作台临时转发尚未就绪，将自动重试。', 'Temporary workspace relay is unavailable. Retrying.'))
      }).catch(() => console.error(t('微信桥工作台无法启动。', 'Weixin Bridge workspace could not start.'))));
    }
    if (setup && !adapter && grants.has('local')) {
      const { watchDesktopQueues, registerQueue } = await import('../adapters/conversation/desktop-queue.mjs');
      if (process.env.WX_BRIDGE_QUEUE_THREAD) {
        try {
          const { desktopQueueTarget } = await import('../adapters/conversation/provider.mjs');
          const target = await desktopQueueTarget(process.env.WX_BRIDGE_QUEUE_THREAD);
          const db = new DatabaseSync(join(directory, 'channel.sqlite'));
          try { registerQueue(db, channel.account(id), target); } finally { db.close(); }
        } catch { console.error('codex_queue_registration_failed'); }
      }
      jobs.push(supervise(()=>watchDesktopQueues({ channel, directory, grant: grants.get('local'), signal: shutdown.signal,
        automaticWorkspace, language }), shutdown.signal, 'desktop_queue'));
    }
    if(setup){
      const {watchTasks}=await import('./task-events.mjs');
      jobs.push(supervise(()=>watchTasks(directory,channel,grants,shutdown.signal),shutdown.signal,'task_notifications'));
    }
    let adapterReady = !adapter, adapterFailed = false;
    if (adapter) {
      jobs.push(adapter.runConversationService({ epoch: channel.account(id).epoch, config: { ...profile, conversation: channel.account(id).conversation },
        signal: shutdown.signal, automaticWorkspace, onReady: () => { adapterReady = true; } }).catch(() => {
        adapterFailed = true;
        console.error(t('对话适配器启动失败。', 'The conversation adapter could not start.'));
      }));
    }
    if (desktopPairing && !qrPage && !adapter) {
      jobs.push((async()=>{
        while (!shutdown.signal.aborted) {
          const account=channel.invoke(configuration.grants.get('local'),'weixin_channel_status',{}).accounts.find(a=>a.account_id===id);
          if (account?.state==='online') { setupState('online'); diagnostic('online',{account:id}); return; }
          if (account?.state==='expired') return;
          await delay(500, null, {signal:shutdown.signal}).catch(()=>{});
        }
      })().catch(err=>diagnostic('status_error',{code:safeError(err)})));
    }
    if (connect && qrPage) {
      const grant = [...grants.values()].find(value => value.accounts.includes(id));
      jobs.push((async () => {
        while (!shutdown.signal.aborted) {
          const account = channel.invoke(grant, 'weixin_channel_status', {}).accounts.find(value => value.account_id === id);
          if (adapterFailed || account.state === 'expired') {
            qrPage.setStatus('bound_connection_unavailable');
            return;
          }
          if (adapterReady && account.state === 'online') {
            const welcome = account.welcome_state;
            if (setup && welcome === 'queued') {
              setupState('online', qrPage.url);
              qrPage.setStatus('connected_waiting_for_message');
              return;
            }
            if (welcome !== 'queued' && welcome !== 'sending') {
              setupState('online', qrPage.url);
              qrPage.setStatus(welcome === 'accepted' ? 'connected_welcome_accepted' : 'connected_welcome_unconfirmed');
              return;
            }
            qrPage.setStatus('connecting_welcome');
          }
          await delay(250, undefined, { signal: shutdown.signal }).catch(() => {});
        }
      })());
    }
    await stopped;
    await Promise.all(jobs);
  } finally {
    shutdown.abort();
    stopWatchingOrigins?.();
    await qrPage?.close();
    if (server?.listening) await new Promise(done => server.close(done));
    channel?.close();
    lock.close();
    updates?.restart();
  }
}
main().catch(error => {
  console.error(t('微信桥操作失败：', 'Weixin Bridge operation failed: ') +
    (error instanceof RequestError || /^\w*language\w*$/u.test(error.message) ? error.message : 'startup_failed'));
  process.exitCode = 1;
});
