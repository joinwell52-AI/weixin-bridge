import { spawn } from 'node:child_process';
import { EventEmitter, on } from 'node:events';
import { relative } from 'node:path';
import { createInterface } from 'node:readline';

const identity = { name: 'weixin-bridge', version: '0.1.0' };
const turnTimeout = 180_000;

function connect(target, handleRequest) {
  const env = { ...process.env };
  for (const key of ['WX_MCP_TOKEN', 'WX_MCP_CONFIG', 'WX_MCP_DATA_DIR']) delete env[key];
  const processArgs = target.kind === 'codex' ? ['app-server'] : ['acp'];
  const child = spawn(target.command, [...target.args, ...processArgs], {
    cwd: target.workspace, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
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

async function codex(target, input) {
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
    if (resumed?.thread?.id !== target.sessionId || typeof resumed.thread.cwd !== 'string' ||
        relative(target.workspace, resumed.thread.cwd) !== '') {
      throw new Error('host_session_mismatch');
    }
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

async function cursor(target, input) {
  const peer = connect(target, ({ method }) => {
    if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
  });
  try {
    const setup = await peer.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: identity });
    if (!setup?.agentCapabilities?.loadSession) throw new Error('host_cannot_resume');
    await peer.request('session/load', { sessionId: target.sessionId, cwd: target.workspace, mcpServers: [] });
    const answer = [];
    const unsubscribe = peer.observe(({ method, params }) => {
      if (method === 'session/update' && params?.sessionId === target.sessionId &&
          params.update?.sessionUpdate === 'agent_message_chunk' && params.update.content?.type === 'text' &&
          typeof params.update.content.text === 'string') answer.push(params.update.content.text);
    });
    try {
      const completed = await peer.request('session/prompt', {
        sessionId: target.sessionId, prompt: [{ type: 'text', text: input }]
      }, turnTimeout);
      if (completed?.stopReason !== 'end_turn') throw new Error('host_turn_failed');
      return answer.join('');
    } finally { unsubscribe(); }
  } finally {
    peer.close();
  }
}

export function askHost(target, input) {
  return target.kind === 'codex' ? codex(target, input) : cursor(target, input);
}
