// In-process observations only. A restart cannot resurrect a previous turn.
const routes = new Map();
const identity = (account, epoch, key) => JSON.stringify([account, epoch, key]);
export const approvalCounts = Symbol('workbench approval counts');
const iso = ms => new Date(ms).toISOString();

export function observeRoute(account, epoch, key, now = Date.now) {
  const id = identity(account, epoch, key);
  const row = {now};
  routes.set(id, row);
  return {
    snapshot(sample,backlog) {
      row.background = undefined;
      if (!sample) {
        if (sample===null || !row.prompt?.requests) row.prompt = undefined;
        return;
      }
      if (sample.active) {
        if (row.prompt?.requests && row.prompt.turn===sample.turn) {
          // Refresh only while the same turn is active and its native decision is outstanding.
          for (const item of row.prompt.requests) if (item.closed) row.prompt.requests.delete(item);
          if (row.prompt.requests.size) row.prompt.time=now();
          else row.prompt=undefined;
        } else if (row.prompt && (row.prompt.turn !== sample.turn || row.prompt.offset !== sample.offset))
          row.prompt = undefined;
        // A static inProgress projection can outlive its desktop. A poll is not progress.
        const at = sample.updatedAt, clock = now();
        if (!row.prompt && sample.turn && sample.offset > 0 && Number.isFinite(at) &&
            at > (row.invalidated ?? -1) && at <= clock && clock-at < 15000 &&
            (!row.live || at > row.at)) {
          row.live = undefined;
          row.at = at;
          row.background = 'running';
        }
        return;
      }
      row.prompt = undefined;
      if (row.token || backlog==='busy' || !['queued','idle'].includes(sample.state)) return;
      row.at = now();
      row.background = backlog==='queued'?'queued':sample.state;
    },
    begin() {
      row.background = undefined;
      const token = Symbol();
      row.token = token;
      row.live = undefined;
      let current;
      return {
        report(turn, state) {
          if (token !== row.token || (current && turn && current !== turn)) return;
          if (!turn) { row.live = undefined; return; }
          current = turn;
          if (!['running','desktop_required','queued','idle'].includes(state)) {
            row.live = undefined;
            return;
          }
          row.at = now();
          row.live = state;
        },
        end() {
          if (row.token === token) { row.live = undefined; row.token = null; }
        }
      };
    },
    close() { if (routes.get(id) === row) routes.delete(id); }
  };
}

export function desktopPrompt(account,epoch,key,proof,time,request) {
  const row = routes.get(identity(account,epoch,key));
  if (!row || !proof.turn || !proof.offset || !Number.isFinite(time)) return;
  row.invalidated = time;
  const requests = request ? (row.prompt?.turn===proof.turn && row.prompt.requests || new Set()) : undefined;
  requests?.add(request);
  row.prompt = {turn:proof.turn,offset:proof.offset,time,requests};
  row.live = undefined;
  row.background = undefined;
}

export function invalidateTurn(account,epoch,key) {
  const row = routes.get(identity(account,epoch,key));
  if (row) {
    row.invalidated = row.now();
    row.prompt = row.background = row.live = undefined;
  }
}

export function taskStatus(account, epoch, key, approvals, now = Date.now()) {
  const row = routes.get(identity(account, epoch, key));
  const pending = approvals?.get(key);
  if (pending?.count && pending.expires > now) {
    return { state:'approval_pending', pendingCount:pending.count,
      lastConfirmedAt:iso(now), validUntil:iso(pending.expires) };
  }
  const waiting = row?.prompt?.requests;
  const t = waiting && ![...waiting].some(item=>!item.closed) ? null : row?.prompt?.time;
  if (t != null && now >= t && now < t+15000)
    return {state:'desktop_required',lastConfirmedAt:iso(t),validUntil:iso(t+15000)};
  const state = row?.live ?? row?.background;
  const lastConfirmedAt = row?.at == null ? null : iso(row.at);
  if (!state || now < row.at || now >= row.at + 15000) return { state:'unknown', lastConfirmedAt };
  return { state, lastConfirmedAt, validUntil:iso(row.at + 15000) };
}

export function addTaskStatus(db, account, epoch, conversations, reviewDetail, now) {
  const available = db.prepare('SELECT route_key FROM codex_queue_routes WHERE account_id=? AND epoch=?').all(account,epoch);
  const keys = new Set(available.map(r => r.route_key));
  let counts;
  try { counts = reviewDetail?.(account,epoch,approvalCounts); } catch { counts = null; }
  for (const chat of conversations) {
    if (!chat.name.startsWith('room:') && keys.has(chat.name))
      chat.taskStatus = counts === null ? { state:'unknown' } : taskStatus(account,epoch,chat.name,counts,now);
  }
}
