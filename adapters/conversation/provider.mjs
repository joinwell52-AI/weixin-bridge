import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { localize } from '../../core/language.mjs';
import { askHttpSession } from './http-session.mjs';
import { EventEmitter, on } from 'node:events';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const identity = { name: 'weixin-bridge', version: '0.1.0' };
const turnTimeout = 180_000;
const exec = promisify(execFile);
const protocolArguments = new Map([
  ['codex', ['app-server']], ['codex-queue', ['app-server']], ['cursor', ['acp']], ['acp', []]
]);

function hostEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:WX_(?:MCP|CONVERSATION|FORM)_|CFM_WEIXIN_)/iu.test(key)) delete env[key];
  }
  return env;
}

function connect(target, handleRequest) {
  const child = spawn(target.command, [...(target.args ?? []), ...protocolArguments.get(target.kind)], {
    cwd: target.workspace, env: hostEnvironment(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
  const notifications = new EventEmitter();
  const pending = new Map();
  let nextId = 0;
  let closed = false;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

  function close() {
    if (closed) return;
    closed = true;
    for (const request of pending.values()) request.finish(new Error('host_disconnected'));
    notifications.emit('close');
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
  child.once('error', close);
  child.once('exit', close);
  child.stdin.on('error', close);
  const write = message => {
    if (closed) throw new Error('host_disconnected');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  };
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message === null || typeof message !== 'object') return;
    if (message.method && message.id !== undefined) {
      const result = handleRequest(message);
      if (!closed) write(result === undefined
        ? { id: message.id, error: { code: -32601, message: 'Unsupported client request' } }
        : { id: message.id, result });
    } else if (message.method) {
      notifications.emit('notification', message);
    } else if (pending.has(message.id)) {
      const { finish, method } = pending.get(message.id);
      const error = message.error ? new Error('host_request_failed: ' + method, { cause: message.error }) : null;
      finish(error, message.result);
    }
  });

  return {
    close,
    notify: (method, params) => write({ method, params }),
    request(method, params, timeout = 30_000) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => finish(new Error('host_timeout: ' + method)), timeout);
        function finish(error, result) {
          clearTimeout(timer);
          pending.delete(id);
          if (error) reject(error);
          else resolve(result);
        }
        pending.set(id, { finish, method });
        try { write({ id, method, params }); } catch (error) { finish(error); }
      });
    },
    events: () => on(notifications, 'notification', { close: ['close'], signal: AbortSignal.timeout(turnTimeout) }),
    observe(handler) {
      notifications.on('notification', handler);
      return () => notifications.off('notification', handler);
    }
  };
}

function checkCodexThread(target, result) {
  if (result?.thread?.id !== target.sessionId || typeof result.thread.cwd !== 'string' ||
      relative(target.workspace, result.thread.cwd) !== '') throw new Error('host_session_mismatch');
}

async function modelForTurn(path, turnId) {
  if (typeof path !== 'string' || !isAbsolute(path) || !path.endsWith('.jsonl') || typeof turnId !== 'string') return;
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let model;
  try {
    for await (const line of lines) {
      if (!line.includes('"turn_context"') || !line.includes(turnId)) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type === 'turn_context' && entry.payload?.turn_id === turnId && typeof entry.payload.model === 'string') {
          model = entry.payload.model;
        }
      } catch { /* Ignore incomplete or invalid history records. */ }
    }
  } catch { /* An unavailable local history cannot confirm a model for this turn. */ }
  finally { lines.close(); input.destroy(); }
  return model;
}

async function checkCodexDesktop(target) {
  if (!isManagedWindowsCodex(target.command, process.env)) return;
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = String.raw`
    $session = (Get-Process -Id $PID -ErrorAction Stop).SessionId
    $desktop = Get-Process -Name ChatGPT,Codex -ErrorAction SilentlyContinue | Where-Object {
      $_.SessionId -eq $session -and $_.MainWindowHandle -ne [IntPtr]::Zero -and
      $_.Path -match '\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\(?:ChatGPT|Codex)\.exe$'
    } | Select-Object -First 1
    if ($desktop) { 'open' } else { 'closed' }
  `;
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: hostEnvironment(), windowsHide: true, timeout: 5000
  }).catch(() => { throw new Error('host_connection_failed'); });
  if (stdout.trim() !== 'open') throw new Error('codex_desktop_closed');
}

async function queuedCodex(target, input, { eventId, recover, onQueued, onTurnState, sourceName, onModel, language,
  checkQueueConsumer = checkCodexDesktop }) {
  if (typeof eventId !== 'string' || !eventId) throw new Error('host_missing_event');
  const code = createHash('sha256').update(eventId).digest('hex').slice(0, 12);
  const markerFor = (channel, name) => '【' + channel + (name ? ' · ' + name + ' · ' : ' ') + 'WXBR ' + code + '】';
  const marker = markerFor(localize(language, '微信', 'WeChat'), sourceName);
  const markers = ['微信', 'WeChat'].flatMap(channel => [markerFor(channel, sourceName), markerFor(channel)]);
  const peer = connect(target, () => undefined);
  try {
    await peer.request('initialize', { clientInfo: identity });
    peer.notify('initialized');
    const read = await peer.request('thread/read', { threadId: target.sessionId, includeTurns: false });
    checkCodexThread(target, read);
    if (!recover) {
      await checkQueueConsumer(target);
      await exec(target.command, [...target.args, 'queue', '--thread', target.sessionId, '--message=' + marker + '\n' + input], {
        cwd: target.workspace, env: hostEnvironment(), windowsHide: true, timeout: 15_000
      });
      onQueued?.();
    }
    const deadline = Date.now() + (recover ? 180_000 : 15 * 60_000);
    let turnState;
    while (Date.now() < deadline) {
      const { data } = await peer.request('thread/turns/list', {
        threadId: target.sessionId, limit: 20, sortDirection: 'desc', itemsView: 'full'
      });
      const turn = data.find(candidate => candidate.items?.some(item => item.type === 'userMessage' &&
        item.content?.some(part => part.type === 'text' &&
          markers.some(value => part.text.startsWith(value + '\n')))));
      const state = turn || turnState === 'started' ? 'started' : 'waiting';
      if (state !== turnState) {
        turnState = state;
        onTurnState?.(state);
      }
      if (turn?.status === 'completed') {
        if (onModel) onModel(await modelForTurn(read.thread.path, turn.id));
        return turn.items.findLast(item => item.type === 'agentMessage' && item.phase !== 'commentary')?.text;
      }
      // A separate App Server can report an actively written turn as interrupted
      // until its terminal record is available in stored history.
      if (turn?.status === 'failed' && turn.error) throw new Error('host_turn_failed');
      await delay(1200);
    }
    throw new Error('host_queue_unconfirmed');
  } finally {
    peer.close();
  }
}

async function codex(target, input, onModel) {
  const peer = connect(target, ({ method }) => {
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
      return { decision: 'decline' };
    }
  });
  try {
    await peer.request('initialize', { clientInfo: identity });
    peer.notify('initialized');
    const resumed = await peer.request('thread/resume', {
      threadId: target.sessionId, excludeTurns: true
    }, 60_000).catch(error => {
      if (typeof error.cause?.message === 'string' && error.cause.message.includes('already has an active writer')) {
        throw new Error('host_thread_in_use');
      }
      throw error;
    });
    checkCodexThread(target, resumed);
    const events = peer.events();
    try {
      const started = await peer.request('turn/start', {
        threadId: target.sessionId, cwd: target.workspace, input: [{ type: 'text', text: input }]
      });
      const turnId = started?.turn?.id;
      if (!turnId) throw new Error('host_missing_turn');
      let answer = '';
      for await (const [{ method, params }] of events) {
        if (params?.threadId !== target.sessionId) continue;
        if (method === 'item/completed' && params.turnId === turnId &&
            params.item?.type === 'agentMessage' && typeof params.item.text === 'string' &&
            params.item.phase !== 'commentary') answer = params.item.text;
        if (method === 'turn/completed' && params.turn?.id === turnId) {
          if (params.turn.status !== 'completed') throw new Error('host_turn_failed');
          if (onModel) onModel(await modelForTurn(resumed.thread.path, turnId));
          return answer;
        }
      }
      throw new Error('host_disconnected');
    } finally {
      await events.return();
    }
  } finally {
    peer.close();
  }
}

function acpModel(state) {
  const option = Array.isArray(state?.configOptions) && state.configOptions.find(item =>
    item?.category === 'model' && item.type === 'select');
  const value = option?.currentValue ?? state?.models?.currentModelId;
  return typeof value === 'string' && !/^(?:auto|default)$/i.test(value) ? value : undefined;
}

function connectAcp(target) {
  return connect(target, ({ method }) => {
    if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
  });
}

async function acpCapabilities(peer, target, timeout) {
  const setup = await peer.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: identity }, timeout);
  if (setup?.protocolVersion !== 1 && (target.kind === 'acp' || setup?.protocolVersion !== undefined)) {
    throw new Error('host_acp_version_unsupported');
  }
  const capabilities = setup?.agentCapabilities;
  const resume = capabilities?.sessionCapabilities?.resume;
  const method = capabilities?.loadSession === true ? 'session/load' :
    resume && typeof resume === 'object' && !Array.isArray(resume) ? 'session/resume' : undefined;
  if (!method) throw new Error('host_cannot_resume');
  return { method, list: capabilities?.sessionCapabilities?.list };
}

async function restoreAcpSession(peer, method, target, timeout) {
  try {
    return await peer.request(method, { sessionId: target.sessionId, cwd: target.workspace, mcpServers: [] }, timeout);
  } catch (error) {
    if (error.cause && error.cause.code !== -32000) throw new Error('host_session_access_failed');
    throw error;
  }
}

export async function checkAcpSession(target) {
  const peer = connectAcp(target);
  try {
    const { method } = await acpCapabilities(peer, target, 10_000);
    await restoreAcpSession(peer, method, target, 10_000);
    return { session_method: method };
  } finally { peer.close(); }
}

export async function listAcpSessions(target, cursor) {
  const peer = connectAcp(target);
  try {
    const { method, list } = await acpCapabilities(peer, target);
    if (!list || typeof list !== 'object' || Array.isArray(list)) throw new Error('host_session_listing_unavailable');
    const result = await peer.request('session/list', { cwd: target.workspace, ...(cursor !== undefined && { cursor }) });
    if (!Array.isArray(result?.sessions) ||
        (result.nextCursor != null && (typeof result.nextCursor !== 'string' || result.nextCursor.length > 2048))) {
      throw new Error('host_invalid_response');
    }
    const short = (value, max) => typeof value === 'string' && value.length <= max &&
      !/[\x00-\x1f\x7f]/u.test(value) ? value : undefined;
    const sessions = result.sessions.flatMap(session => {
      if (!short(session?.sessionId, 512) || /\s/u.test(session.sessionId)) return [];
      return [{ session_id: session.sessionId, title: short(session.title, 250),
        workspace: short(session.cwd, 2048), updated_at: short(session.updatedAt, 60) }];
    });
    return { session_method: method, sessions, ...(result.nextCursor != null && { next_cursor: result.nextCursor }) };
  } finally {
    peer.close();
  }
}

async function acp(target, input, onModel) {
  const peer = connectAcp(target);
  try {
    const { method } = await acpCapabilities(peer, target);
    const session = await restoreAcpSession(peer, method, target);
    let model = acpModel(session);
    const answer = [];
    const unsubscribe = peer.observe(({ method, params }) => {
      if (method !== 'session/update' || params?.sessionId !== target.sessionId) return;
      if (params.update?.sessionUpdate === 'config_option_update') model = acpModel(params.update);
      if (params.update?.sessionUpdate === 'agent_message_chunk' && params.update.content?.type === 'text' &&
          typeof params.update.content.text === 'string') answer.push(params.update.content.text);
    });
    try {
      const completed = await peer.request('session/prompt', {
        sessionId: target.sessionId, prompt: [{ type: 'text', text: input }]
      }, turnTimeout);
      if (completed?.stopReason !== 'end_turn') throw new Error('host_turn_failed');
      onModel?.(model);
      return answer.join('');
    } finally { unsubscribe(); }
  } finally {
    peer.close();
  }
}

function isManagedWindowsCodex(command, env) {
  if (process.platform !== 'win32' || !env.LOCALAPPDATA) return false;
  const [version, leaf, extra] = relative(join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin'), command).split(sep);
  return /^[0-9a-f]{16}$/iu.test(version) && leaf?.toLowerCase() === 'codex.exe' && extra === undefined;
}

export function resolveManagedCodexCommand(command, env = process.env) {
  if (!isManagedWindowsCodex(command, env) || existsSync(command)) return command;
  const root = join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  for (const folder of (env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const candidate = join(folder, 'codex.exe');
    if (isManagedWindowsCodex(candidate, env) && existsSync(candidate)) return candidate;
  }
  try {
    const candidates = readdirSync(root, { withFileTypes: true }).flatMap(entry => {
      if (!entry.isDirectory() || !/^[0-9a-f]{16}$/iu.test(entry.name)) return [];
      const path = join(root, entry.name, 'codex.exe');
      const file = statSync(path, { throwIfNoEntry: false });
      return file?.isFile() ? [{ path, installed: file.birthtimeMs }] : [];
    });
    return candidates.sort((a, b) => b.installed - a.installed)[0]?.path ?? command;
  } catch { return command; }
}

export function askHost(target, input, options = {}) {
  if (target.kind === 'codex-queue' || target.kind === 'codex') {
    target = { ...target, command: resolveManagedCodexCommand(target.command) };
  }
  if (target.kind === 'codex-queue') return queuedCodex(target, input, options);
  const channel = localize(options.language, '微信', 'WeChat');
  const message = options.sourceName ? '【' + channel + ' · ' + options.sourceName + '】\n' + input : input;
  if (target.kind === 'codex') return codex(target, message, options.onModel);
  if (target.kind === 'http-session-events') return askHttpSession(target, message, options);
  if (target.kind === 'cursor' || target.kind === 'acp') return acp(target, message, options.onModel);
  throw new Error('unsupported_host_protocol');
}
