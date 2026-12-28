import {setupEnvironment} from './relay-runtime.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, closeSync, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { RequestError } from './channel.mjs';
import { createChannelClient } from './http.mjs';
import { configureDefaultProfile, defaultAccount, readDefaultProfile, readSetupState } from './setup.mjs';

const entry = fileURLToPath(new URL('./service.mjs', import.meta.url));
const scanPattern = /^http:\/\/127\.0\.0\.1:\d{1,5}\/scan\/[a-f0-9-]{36}$/u;
let starting;

export function hasDefaultBinding(settings, accountId = defaultAccount) {
  const file = join(settings.WX_MCP_DATA_DIR, 'channel.sqlite');
  if (!existsSync(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('SELECT active FROM accounts WHERE id=?').get(accountId)?.active === 1; }
  finally { db.close(); }
}

async function accountStatus(settings, accountId = defaultAccount) {
  try {
    const call = createChannelClient({ port: settings.WX_MCP_PORT, secret: settings.WX_MCP_TOKEN });
    const { accounts } = await call('weixin_channel_status', {});
    return accounts.find(account => account.account_id === accountId);
  } catch (error) {
    if (error instanceof RequestError && error.message === 'channel_unavailable') return undefined;
    throw error;
  }
}

export function launchDefaultSetup(options = {}) {
  const next = (starting?.catch(() => {}) ?? Promise.resolve()).then(() => launch(options));
  const pending = next.finally(() => {
    if (starting === pending) starting = undefined;
  });
  starting = pending;
  return pending;
}

function record(dir, event, detail) {
  try {
    appendFileSync(join(dir, 'service.log'), JSON.stringify({time:new Date().toISOString(), event, ...detail})+'\n', {mode:0o600});
  } catch { /* Logging must not prevent recovery. */ }
}

function missing(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

// While the host is open, detect a lost desktop worker even without any MCP calls.
// Never terminate a live process on a slow HTTP response.
export function watchSetup(isCurrent = () => true) {
  let busy = false, retryAt = 0, failures = 0, stableSince = Date.now();
  async function check() {
    if (busy || Date.now() < retryAt) return;
    busy = true;
    try {
      if (!isCurrent()) return;
      const profile = readDefaultProfile();
      if (!profile) return;
      const dir = profile.WX_MCP_DATA_DIR;
      const state = readSetupState(dir);
      if (!['starting','online'].includes(state?.state) || state.adapter === true) return;
      if (!missing(state.pid)) {
        if (Date.now()-stableSince > 60000) failures = 0;
        return;
      }
      const accountId = state.account_id ?? defaultAccount;
      if (!hasDefaultBinding(profile, accountId)) return;
      stableSince = Date.now();
      retryAt = stableSince + Math.min(120000, 5000 * 2 ** Math.min(failures++, 5));
      await launchDefaultSetup({accountId, resumeOnly:true, noOpen:true, lostPid:state.pid});
    } catch (error) {
      retryAt = Math.max(retryAt, Date.now()+5000);
      if (error.message !== 'setup_in_progress') console.error('wxbr_watchdog_retry');
    } finally { busy = false; }
  }
  const timer = setInterval(check, 5000);
  timer.unref();
  return () => clearInterval(timer);
}

async function stopExistingSetup(dir, settings) {
  const state = readSetupState(dir);
  if (Number.isInteger(state?.pid) && state.pid > 0 && state.pid !== process.pid) {
    record(dir, 'pairing_replace', {pid:state.pid});
    try { process.kill(state.pid); } catch { /* Already exited. */ }
  }
  const until = Date.now() + 4000;
  while (Date.now() < until) {
    const exited = !state?.pid || missing(state.pid);
    if (exited && !(await accountStatus(settings))) return;
    await delay(100);
  }
  record(dir, 'pairing_stop_timeout', { pid: state?.pid });
  throw new RequestError('setup_in_progress');
}

async function launch({ accountId: requestedAccountId = defaultAccount, repair = false, reuse = false, resumeOnly = false, noOpen = false, hostName = process.env.WX_BRIDGE_HOST_NAME, queueThread, mode, lostPid } = {}) {
  const { settings, accountId } = await configureDefaultProfile(process.env, { accountId: requestedAccountId });
  const dir = settings.WX_MCP_DATA_DIR;
  const lock = new DatabaseSync(join(dir, 'setup-launch.sqlite'));
  try {
    lock.exec('PRAGMA busy_timeout=3500');
    try { lock.exec('BEGIN EXCLUSIVE'); }
    catch { throw new RequestError('setup_in_progress'); }
    if (lostPid !== undefined) {
      const latest = readSetupState(dir);
      if (latest?.pid !== lostPid || !['starting','online'].includes(latest.state) ||
          latest.adapter || !missing(lostPid) ||
          existsSync(fileURLToPath(new URL('../../../.wxbr-updating', import.meta.url)))) return;
    }
    const account = await accountStatus(settings, accountId);
    const state = readSetupState(dir);
    const hasBinding = hasDefaultBinding(settings, accountId);
    const samePairing = state?.state === 'pairing' && (state.account_id ?? defaultAccount) === accountId && scanPattern.test(state.scan_url);
    if (resumeOnly && state?.state==='pairing' && !missing(state.pid)) return {state:'pairing',account_id:accountId};
    const forceScan = !resumeOnly && !reuse;
    const needsRepair = repair || (state?.state === 'expired' && (state.account_id ?? defaultAccount) === accountId) || (forceScan && hasBinding);
    if (account?.state === 'online') {
      if (!forceScan) return { state: 'online', account_id: accountId };
      await stopExistingSetup(dir, settings);
    } else if (account) {
      if (account.state === 'unbound' && samePairing) {
        return { state: 'pairing', account_id: accountId, scan_url: state.scan_url };
      }
      if (!forceScan) return { state: account.state, account_id: accountId };
      await stopExistingSetup(dir, settings);
    } else if (await accountStatus(settings, defaultAccount)) {
      if (resumeOnly) return { state: 'starting', account_id: accountId };
      if (samePairing) return { state: 'pairing', account_id: accountId, scan_url: state.scan_url };
      await stopExistingSetup(dir, settings);
    }
    if (!hasBinding) {
      if (repair) throw new RequestError('not_bound');
      if (resumeOnly) throw new RequestError('connector_unavailable');
    }
    if (resumeOnly && (repair || (state?.state === 'expired' && (state.account_id ?? defaultAccount) === accountId))) {
      throw new RequestError('wechat_authorization_expired');
    }

    const log = openSync(join(dir, 'service.log'), 'a', 0o600);
    let child;
    try {
      const pairingHost = typeof hostName === 'string' ? hostName.trim() : '';
      child = spawn(process.execPath, [entry, 'setup', '--desktop-pairing',
        ...(accountId !== defaultAccount ? ['--account', accountId] : []),
        ...(needsRepair ? ['--repair'] : []), ...(noOpen ? ['--no-open'] : [])], {
        cwd:dir, env: { ...setupEnvironment(), ...settings, ...(mode === 'current_chat' && { WX_CONVERSATION_CONFIG: '' }),
          WX_BRIDGE_QUEUE_THREAD: queueThread ?? '', WX_BRIDGE_PAIRING_MODE: mode ?? '',
          WX_BRIDGE_HOST_NAME: pairingHost.length <= 80 && !pairingHost.includes('\0') ? pairingHost : '' },
        detached: true, windowsHide: true, stdio: ['ignore', log, log]
      });
      await once(child, 'spawn');
      const pid = child.pid;
      record(dir,'spawn',{pid, parent:process.pid, accountId, reason:lostPid ? 'watchdog' : resumeOnly ? 'resume' : 'connect', lostPid});
      child.once('exit',(code,signal)=>record(dir,'child_exit',{pid,code,signal}));
      child.unref();
    } finally { closeSync(log); }

    const until = Date.now() + 4000;
    do {
      const next = readSetupState(dir);
      if (next?.pid === child.pid) {
        if (next.state === 'pairing' && scanPattern.test(next.scan_url)) return { state: 'pairing', account_id: accountId, scan_url: next.scan_url };
        if (next.state === 'starting' || next.state === 'online') return { state: next.state, account_id: accountId };
        throw new RequestError(next.state);
      }
      if (child.exitCode !== null || child.signalCode) {
        record(dir, 'pairing_start_failed', { pid:child.pid, accountId, code:child.exitCode, signal:child.signalCode });
        throw new RequestError('setup_start_failed');
      }
      await delay(75);
    } while (Date.now() < until);
    return { state: 'starting', account_id: accountId };
  } finally { lock.close(); }
}
