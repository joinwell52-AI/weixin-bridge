import { setTimeout as delay } from 'node:timers/promises';
import { validConversationName, validConversationTarget } from './config.mjs';

const relevantTypes = ['user.message', 'agent.message', 'session.status_idle', 'session.status_terminated',
  'session.error', 'session.deleted'];
const maxBody = 2 * 1024 * 1024;
const eventId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/u.test(value);

async function readJson(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > maxBody) throw new Error('host_response_too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
  catch { throw new Error('host_invalid_response'); }
}

async function listEvents(request, pathname, query, sessionId) {
  const { data, next_page: nextPage } = (await request(pathname, { query })) ?? {};
  if (!Array.isArray(data) || data.some(event => !eventId(event?.id) || typeof event.type !== 'string' ||
      (event.session_id !== undefined && event.session_id !== sessionId)) ||
      (nextPage !== undefined && (typeof nextPage !== 'string' || nextPage.length > 4096))) {
    throw new Error('host_invalid_response');
  }
  return { data, nextPage };
}

async function findTurn(request, eventsPath, sessionId, receipt) {
  const after = [], seen = new Set(), pages = new Set();
  let found = false, nextPage;
  do {
    const query = new URLSearchParams({ order: 'desc', limit: '100' });
    for (const type of relevantTypes) query.append('types', type);
    if (nextPage) query.set('page', nextPage);
    const page = await listEvents(request, eventsPath, query, sessionId);
    for (const event of page.data) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      if (!found && event.id === receipt.id) {
        if (event.type !== 'user.message') throw new Error('host_invalid_response');
        if (event.processed_at === null) return;
        found = true;
      } else if (!found) {
        if (event.type === 'user.message' && event.id === receipt.previous) return;
        after.push(event);
      } else if (event.type === 'user.message') {
        if (event.id !== receipt.previous) throw new Error('host_session_interleaved');
        return after.reverse();
      }
    }
    nextPage = page.nextPage;
    if (nextPage && pages.has(nextPage)) throw new Error('host_invalid_response');
    pages.add(nextPage);
  } while (nextPage);
  if (!found) return;
  if (receipt.previous !== null) throw new Error('host_session_interleaved');
  return after.reverse();
}

function readTurn(events) {
  const replies = [];
  for (const event of events) {
    if (event.type === 'user.message') throw new Error('host_session_interleaved');
    if (event.type === 'session.error' || event.type === 'session.status_terminated' || event.type === 'session.deleted') {
      throw new Error('host_turn_failed');
    }
    if (event.type === 'agent.message' && Array.isArray(event.content)) {
      for (const part of event.content) {
        if (part?.type === 'text' && typeof part.text === 'string') replies.push(part.text);
      }
    }
    if (event.type === 'session.status_idle') {
      if (event.stop_reason?.type !== 'end_turn') throw new Error('host_turn_failed');
      return replies.join('\n');
    }
  }
}

function httpSessionClient(target, env, timeout) {
  if (!validConversationTarget(target)) throw new Error('invalid_conversation_target');
  const token = env[target.tokenEnv];
  if (!token || /[\r\n]/u.test(token)) throw new Error('http_host_credential_missing');
  const base = new URL(target.endpoint);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const sessionPath = 'sessions/' + encodeURIComponent(target.sessionId);
  const eventsPath = sessionPath + '/events';
  const signal = AbortSignal.timeout(timeout);
  async function request(path, { query, data } = {}) {
    const url = new URL(path, base);
    if (query) url.search = query.toString();
    const options = {
      method: data ? 'POST' : 'GET', signal, redirect: 'error',
      headers: { authorization: 'Bearer ' + token, accept: 'application/json',
        ...(data && { 'content-type': 'application/json' }) },
      ...(data && { body: JSON.stringify(data) })
    };
    for (let retry = 0; ; retry++) {
      const response = await fetch(url, options).catch(error => {
        if (data || signal.aborted || retry >= 2) throw error;
      });
      if (response?.ok) return readJson(response);
      await response?.body?.cancel();
      if (response?.status === 401 || response?.status === 403) throw new Error('host_http_access_denied');
      if (!data && path === sessionPath && response?.status === 404) throw new Error('host_session_not_found');
      if (data || retry >= 2 || (response && response.status < 500 && response.status !== 429)) {
        throw new Error('host_http_rejected');
      }
      await delay(450 * (retry + 1), undefined, { signal });
    }
  }
  async function readSession() {
    const session = await request(sessionPath);
    if (session?.id !== target.sessionId) throw new Error('host_session_mismatch');
    if (typeof session.status !== 'string') throw new Error('host_invalid_response');
    return session.status;
  }
  return { request, readSession, sessionPath, eventsPath, signal };
}

export function cfmWorkbenchTarget(targets) {
  return targets.find(target => validConversationTarget(target) && target.discoverSessions === true &&
    target.kind === 'http-session-events' && target.sessionId === 'cfm-task' &&
    new URL(target.endpoint).pathname.replace(/\/$/u, '') === '/api/connect/weixin/task');
}

export async function readCfmWorkbench(targets, env) {
  const target = cfmWorkbenchTarget(targets);
  if (!target) return;
  const ordinary = targets.find(row => validConversationTarget(row) && row.kind === 'http-session-events' &&
    row.sessionId === 'cfm-ordinary' && new URL(row.endpoint).origin === new URL(target.endpoint).origin &&
    new URL(row.endpoint).pathname.replace(/\/$/u, '') === '/api/connect/weixin/ordinary');
  const [result, ordinaryStatus] = await Promise.all([
    httpSessionClient(target, env, 45_000).request('workbench'),
    ordinary ? httpSessionClient(ordinary, env, 8_000).readSession().then(() => '已连接', () => '暂时无法连接') : '未绑定'
  ]);
  if (result?.app !== 'codeflowmu' || !Array.isArray(result.tasks) || result.tasks.length > 500)
    throw new Error('host_invalid_workbench');
  const str = (value, max = 200) => typeof value === 'string' ? value.slice(0, max) : '';
  return { ordinary: ordinaryStatus, observedAt: str(result.observedAt), tasks: result.tasks.map(task => ({
    title: str(task.title), stage: str(task.stage), execution: str(task.execution), updated: str(task.updated),
    historyAvailable: task.historyAvailable === true,
    reports: { eval: str(task.reports?.eval), bxp: str(task.reports?.bxp) },
    timeline: task.timeline.slice(0, 10).map(event => ({ at: str(event.at), label: str(event.label) })),
    team: task.team.slice(0, 500).map(child => ({ role: str(child.role), stage: str(child.stage) }))
  })) };
}

export async function listHttpSessions(target, env = process.env) {
  const { request } = httpSessionClient(target, env, 10_000);
  const result = await request('sessions');
  if (!Array.isArray(result?.sessions) || result.sessions.length > 500) throw new Error('host_invalid_response');
  const ids = new Set();
  const targets = result.sessions.map(row => {
    const discovered = { name: row?.name, sessionId: row?.id, kind: target.kind,
      endpoint: target.endpoint, tokenEnv: target.tokenEnv, hostName: target.hostName };
    if (!validConversationName(row?.name) || !validConversationTarget(discovered) || ids.has(row.id) || row.id === target.sessionId) {
      throw new Error('host_invalid_response');
    }
    ids.add(row.id);
    return discovered;
  });
  if (result.selected !== undefined && !ids.has(result.selected)) throw new Error('host_invalid_response');
  return { targets, selected: result.selected };
}

export async function selectHttpSession(target, env = process.env) {
  const { request, sessionPath } = httpSessionClient(target, env, 10_000);
  const result = await request(sessionPath + '/select', { data: {} });
  if (result?.id !== target.sessionId || result.selected !== true) throw new Error('host_session_mismatch');
}

export async function checkHttpSession(target, env) {
  const { request, readSession, eventsPath } = httpSessionClient(target, env, 10_000);
  const status = await readSession();
  if (status !== 'idle' && status !== 'running') throw new Error('host_session_unavailable');
  await listEvents(request, eventsPath, new URLSearchParams({ order: 'desc', limit: '1' }), target.sessionId);
  return { session_state: status };
}

export async function askHttpSession(target, text, { recover, hostReceipt, onQueued, onModel } = {}) {
  const { request, readSession, eventsPath, signal } = httpSessionClient(target, process.env, 180_000);
  let receipt = hostReceipt;
  if (!recover) {
    const query = new URLSearchParams({ order: 'desc', limit: '1', types: 'user.message' });
    const prior = (await listEvents(request, eventsPath, query, target.sessionId)).data[0];
    if (prior && prior.type !== 'user.message') throw new Error('host_invalid_response');
    const previous = prior?.id ?? null;
    if (await readSession() !== 'idle') throw new Error('host_session_busy');
    const response = await request(eventsPath, { data: { events: [{ type: 'user.message', content: [{ type: 'text', text }] }] } });
    const accepted = response?.data?.[0];
    if (response?.data?.length !== 1 || accepted?.type !== 'user.message' || !eventId(accepted.id) ||
        (accepted.session_id !== undefined && accepted.session_id !== target.sessionId)) throw new Error('host_invalid_response');
    receipt = { id: accepted.id, previous };
    onQueued?.(receipt);
  }
  if (!eventId(receipt?.id) || (receipt.previous !== null && !eventId(receipt.previous))) {
    throw new Error('host_receipt_missing');
  }
  for (;;) {
    const events = await findTurn(request, eventsPath, target.sessionId, receipt);
    const answer = events && readTurn(events);
    if (answer !== undefined) {
      onModel?.(undefined);
      return answer;
    }
    await delay(900, undefined, { signal });
  }
}
