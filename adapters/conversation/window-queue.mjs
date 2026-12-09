import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { validSecret } from '../../core/config.mjs';
import { openStore } from '../store.mjs';
import { confirmedConversationModel, conversationState, isCurrentWindowListening, windowQueueKey } from './config.mjs';

const audience = 'window_authorization';
const presence = 'window_presence';
const digest = value => createHash('sha256').update(value).digest('hex');
const turnMs = 180_000;

export function registerWindowTargets(store, scope, targets, env = process.env) {
  const existing = store.all(scope, audience);
  store.transaction(() => {
    for (const [key] of existing) store.put(scope, audience, key, null);
    for (const target of targets.filter(value => value.kind === 'current-window')) {
      const secret = env[target.tokenEnv];
      if (validSecret(secret)) store.put(scope, audience, windowQueueKey(target), digest(secret));
    }
  });
}

export async function askCurrentWindow(store, scope, target, input, options, signal) {
  const { eventId, onQueued, onTurnState, onModel } = options;
  const key = windowQueueKey(target);
  let turn = store.get(scope, key, eventId);
  if (!turn) {
    const now = Date.now();
    if (!isCurrentWindowListening(store, scope, target)) throw new Error('host_window_offline');
    turn = { state: 'queued', input, deadline: now + turnMs, ...(options.sourceName && { sourceName: options.sourceName }) };
    store.put(scope, key, eventId, turn);
  }
  onQueued?.();
  while (!signal.aborted) {
    turn = store.get(scope, key, eventId);
    if (turn.state === 'answered') {
      if (turn.model) onModel?.(turn.model);
      return turn.reply;
    }
    if (turn.state === 'expired') throw new Error('host_window_timeout');
    if (Date.now() >= turn.deadline) {
      store.transaction(() => {
        if (store.get(scope, key, eventId).state !== 'answered') {
          store.put(scope, key, eventId, { state: 'expired' });
        }
      });
      continue;
    }
    onTurnState?.(turn.state === 'claimed' ? 'started' : 'waiting');
    await delay(250, undefined, { signal }).catch(() => {});
  }
  throw new Error('window_router_stopped');
}

export async function runWindowTool({ config, target, secret, name, args, signal, env = process.env }) {
  const { scope, stateFile } = conversationState(config, env);
  if (!existsSync(stateFile)) throw new Error('window_router_unavailable');
  const store = openStore(stateFile);
  const key = windowQueueKey(target);
  try {
    if (!validSecret(secret)) throw new Error('window_access_denied');
    const credential = digest(secret);
    const authorize = () => {
      if (store.get(scope, audience, key) !== credential) throw new Error('window_access_denied');
    };
    authorize();
    if (name === 'weixin_window_reply') {
      return store.transaction(() => {
        authorize();
        const turn = store.get(scope, key, args.event_id);
        if (!turn || turn.claim !== args.claim) throw new Error('window_claim_invalid');
        const model = confirmedConversationModel(args.model);
        if (turn.state === 'answered' && turn.reply === args.text && turn.model === model) return { state: 'accepted' };
        if (turn.state !== 'claimed' || Date.now() >= turn.deadline) throw new Error('window_claim_invalid');
        store.put(scope, key, args.event_id, { state: 'answered', claim: turn.claim, reply: args.text, ...(model && { model }) });
        return { state: 'accepted' };
      });
    }
    const deadline = Date.now() + (args.wait_ms ?? 20_000);
    store.put(scope, presence, key, Date.now());
    while (!signal.aborted) {
      const now = Date.now();
      authorize();
      const next = store.nextQueued(scope, key, now);
      const entry = next && store.transaction(() => {
        authorize();
        const [event_id] = next;
        const turn = store.get(scope, key, event_id);
        if (turn?.state !== 'queued' || turn.deadline <= Date.now()) return;
        const claim = randomUUID();
        store.put(scope, key, event_id, { ...turn, state: 'claimed', claim });
        return { event_id, event: digest(event_id).slice(0, 12), claim, text: turn.input,
          ...(turn.sourceName && { source_name: turn.sourceName }) };
      });
      if (entry) return { state: 'received', ...entry };
      if (now >= deadline) return { state: 'waiting' };
      await delay(Math.min(300, deadline - now), undefined, { signal }).catch(() => {});
    }
    throw new Error('event_wait_cancelled');
  } finally { store.close(); }
}
