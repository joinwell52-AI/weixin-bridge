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
      row.activity = sample?.active ? {turn:sample.turn,startedAt:sample.startedAt,queued:sample.queued || backlog==='queued'} : undefined;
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
          if (row.activity?.turn !== turn) row.activity = undefined;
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

export function monitorActivity(account,epoch,key,state) {
  const row=routes.get(identity(account,epoch,key));
  if (!row?.activity || !['running','desktop_required','approval_pending'].includes(state)) return {};
  if (row.prompt && row.prompt.turn!==row.activity.turn) return {};
  return {startedAt:row.activity.startedAt,hasQueue:!!row.activity.queued};
}

// The listener observes this route's WeChat work, not Dot's unrelated cloud activity.
function addWakeStatus(db,account,epoch,chats,now){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wake_routes'").get())return;
  const bindings=db.prepare(`SELECT r.route_key,l.expires_at FROM wake_routes r
    JOIN retained_personal_routes USING(epoch,route_key)
    JOIN accounts a ON a.epoch=r.epoch AND a.active=1
    JOIN personal_routes p ON p.account_id=a.id AND p.route_key=r.route_key
    LEFT JOIN waiting_windows l ON l.host='local' AND l.epoch=r.epoch AND l.route_key=r.route_key
    WHERE a.id=? AND r.epoch=? AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`).all(account,epoch);
  for(const {route_key:key,expires_at:expires} of bindings){
    const chat=chats.find(c=>c.name===key&&!c.name.startsWith('room:'));
    if(!chat)continue;
    if(!expires||expires<=now){chat.taskStatus={state:'unknown'};continue;}
    const work=db.prepare(`SELECT w.created,w.state,w.attempts,w.due FROM wake_outbox w
      JOIN events e ON e.id=w.event_id AND e.epoch=w.epoch
      JOIN route_subscriptions s ON s.host='local' AND s.route_key=w.route_key AND s.epoch=w.epoch
      WHERE w.epoch=? AND w.route_key=? AND e.seq>s.ack AND w.created>? AND w.created<=?
      ORDER BY w.created,e.seq`).all(epoch,key,now-900000,now);
    const active=work.filter(w=>['claimed','replying'].includes(w.state));
    const queued=work.filter(w=>['pending','sending','sent'].includes(w.state));
    const fault=work.at(-1);
    const current=active[0]??queued[0];
    const state=active.length?'running':queued.length?'queued':fault&&fault.state!=='replied'?'unknown':'idle';
    const wakePhase=current?.state==='claimed'?(current.due<=now?'slow':'claimed'):current?.state==='replying'?(current.due<=now?'unconfirmed':'replying'):
      current?.attempts>1?'retry':current?.state==='sent'?'sent':current?'dispatch':fault?.state==='timed_out'?'timeout':state==='unknown'?'failed':undefined;
    chat.taskStatus={state,lastConfirmedAt:iso(now),validUntil:iso(Math.min(expires,now+15000)),
      ...(wakePhase?{wakePhase}:{}),...(current?{startedAt:current.created}:{}),
      ...(active.length&&queued.length?{hasQueue:true}:{})};
  }
}

// Window clients share a cursor protocol. A long poll alone is never a running task.
function addWindowStatus(db,account,epoch,chats,now){
  const targets=chats.filter(c=>!c.taskStatus&&!c.name.startsWith('room:'));
  if(!targets.length||!db.prepare("SELECT 1 FROM sqlite_master WHERE name='chat_routes'").get())return;
  const routes=db.prepare(`SELECT c.route_key,c.host,c.expires_at,c.last_seen_at,
      l.expires_at listening,s.ack,s.issued
    FROM chat_routes c JOIN accounts a ON a.epoch=c.epoch AND a.active=1
    JOIN personal_routes p ON p.account_id=a.id AND p.route_key=c.route_key
    JOIN route_subscriptions s USING(host,epoch,route_key)
    LEFT JOIN waiting_windows l ON l.epoch=c.epoch AND l.host=c.host AND l.route_key=c.route_key
    WHERE c.epoch=? AND a.id=? AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=c.route_key)
    ORDER BY c.expires_at>? DESC,l.expires_at>? DESC,c.last_seen_at DESC`).all(epoch,account,now,now);
  const events=db.prepare(`SELECT e.seq,json_extract(e.content,'$.time_ms') started,
      max(d.state IN ('sending','queued')) sending,max(d.state='accepted') accepted,
      max(d.state IN ('failed','unknown')) failed
    FROM events e LEFT JOIN deliveries d ON d.epoch=e.epoch AND d.reply=e.id AND d.host=? AND d.account_id=?
    WHERE e.epoch=? AND e.seq>? AND json_extract(e.content,'$.route_key')=?
      AND json_extract(e.content,'$.bridge_command') IS NULL AND json_extract(e.content,'$.room_id') IS NULL
      AND json_extract(e.content,'$.delegated_room') IS NULL AND json_extract(e.content,'$.room_broadcast_only') IS NULL
    GROUP BY e.seq ORDER BY e.seq`);
  const pending=db.prepare(`SELECT json_extract(e.content,'$.time_ms') started
    FROM deliveries d JOIN events e ON e.id=d.reply AND e.epoch=d.epoch
    WHERE d.epoch=? AND d.account_id=? AND d.host=? AND d.state IN ('queued','sending')
      AND e.seq<=? AND json_extract(e.content,'$.route_key')=? AND json_extract(e.content,'$.room_id') IS NULL
      AND json_extract(e.content,'$.bridge_command') IS NULL AND json_extract(e.content,'$.delegated_room') IS NULL
    ORDER BY e.seq LIMIT 1`);
  for(const chat of targets){
    const r=routes.find(x=>x.route_key===chat.name);
    if(!r)continue;
    const listening=r.listening>now;
    const work=events.all(r.host,account,epoch,r.ack,chat.name);
    const queued=work.find(x=>x.seq>r.issued);
    const processing=work.find(x=>x.seq<=r.issued&&!x.accepted&&!x.failed&&!x.sending);
    const sending=work.find(x=>x.sending)??pending.get(epoch,account,r.host,r.ack,chat.name);
    const current=processing??sending??queued;
    const phase=r.expires_at<=now?'disconnected':processing?'claimed':sending?'replying':queued?'waiting':
      work.some(x=>x.failed&&!x.accepted)?'failed':work.length?'confirming':listening?'listening':'disconnected';
    const state=phase==='disconnected'||phase==='failed'?'unknown':processing||sending?'running':
      queued?'queued':phase==='confirming'?'unknown':'idle';
    chat.taskStatus={state,windowPhase:phase,lastConfirmedAt:iso(phase==='disconnected'?r.last_seen_at:now),
      ...(state!=='unknown'?{validUntil:iso(Math.min(now+15000,r.expires_at,state==='idle'?r.listening:Infinity))}:{}),
      ...(current?.started>0&&current.started<=now?{startedAt:current.started}:{}),
      ...(queued&&state==='running'?{hasQueue:true}:{})};
  }
}

export function addTaskStatus(db, account, epoch, conversations, reviewDetail, now=Date.now()) {
  addRooms(db,account,epoch,conversations,now);
  addWakeStatus(db,account,epoch,conversations,now);
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='codex_queue_routes'").get())
    return addWindowStatus(db,account,epoch,conversations,now);
  const available = db.prepare('SELECT route_key FROM codex_queue_routes WHERE account_id=? AND epoch=?').all(account,epoch);
  const keys = new Set(available.map(r => r.route_key));
  let counts;
  try { counts = reviewDetail?.(account,epoch,approvalCounts); } catch { counts = null; }
  for (const chat of conversations) {
    if (!chat.name.startsWith('room:') && keys.has(chat.name))
      chat.taskStatus = counts === null ? { state:'unknown' } : taskStatus(account,epoch,chat.name,counts,now);
  }
  addWindowStatus(db,account,epoch,conversations,now);
}

// Only the room worker owns these observations. Never sample the private conversation
// of a delegated assistant: it may be handling unrelated personal work.
const activeRooms=new Map();
const roomKey=(id,epoch,window)=>JSON.stringify([id,epoch,window]);

export function roomObserver(db,host,now=Date.now){
  const owned=new Set(), jobs=new Map();
  const waiting=db.prepare(`SELECT e.id FROM room_personal_assistants p
    JOIN room_members m USING(room_id,account_id)
    JOIN accounts a ON a.id=p.account_id AND a.active=1
    JOIN codex_queue_routes q ON q.route_key=p.route_key AND q.epoch=a.epoch AND q.account_id=a.id
    JOIN personal_route_chat_ids c ON c.route_key=p.route_key AND c.account_id=p.account_id
    JOIN route_subscriptions s ON s.host=? AND s.epoch=a.epoch AND s.route_key=q.route_key
    JOIN events e ON e.epoch=a.epoch AND e.seq>s.ack
    WHERE p.room_id=? AND p.approved=1 AND json_extract(e.content,'$.room_id')=p.room_id
    AND json_extract(e.content,'$.delegated_room.authorization')=p.authorization_id
    AND json_extract(e.content,'$.route_key')=p.route_key LIMIT 32`);
  const late=db.prepare('SELECT 1 FROM codex_late_replies WHERE room_id=? LIMIT 1');
  return {
    begin(event,epoch){
      const job={room:event.room.room_id,epoch,state:'running',start:now()};
      jobs.set(event.event_id,job);
      return {
        queued(){job.state='queued';},
        snapshot(turn,state){
          if(turn && state==='running')job.state='running';
          else if(turn)job.state='unknown';
        },
        end(){jobs.delete(event.event_id);}
      };
    },
    sample(groups,backlog){
      const current=new Set();
      for(const g of groups){
        const id=roomKey(g.room_id,g.epoch,g.window_id);
        current.add(id);owned.add(id);
        const work=[...jobs.values()].filter(j=>j.room===g.room_id && (!j.epoch||j.epoch===g.epoch));
        const running=work.filter(j=>j.state==='running');
        const queued=backlog.has(g.room_id)||work.some(j=>j.state==='queued')||
          waiting.all(host,g.room_id).some(e=>!jobs.has(e.id));
        const state=running.length?'running':queued?'queued':work.length||late.get(g.room_id)?'unknown':'idle';
        activeRooms.set(id,{state,at:now(),...(running.length?{startedAt:Math.min(...running.map(j=>j.start)),hasQueue:queued}:{})});
      }
      for(const id of owned)if(!current.has(id)){activeRooms.delete(id);owned.delete(id);}
    },
    close(){for(const id of owned)activeRooms.delete(id);jobs.clear();owned.clear();}
  };
}

function addRooms(db,account,epoch,chats,now=Date.now()){
  if(!chats.some(c=>c.name.startsWith('room:'))||
    !db.prepare("SELECT 1 FROM sqlite_master WHERE name='codex_group_queues'").get())return;
  const rooms=db.prepare(`SELECT r.route_key,q.room_id,q.epoch,q.window_id FROM codex_group_queues q
    JOIN rooms r USING(room_id) JOIN room_route_chat_ids c USING(room_id,window_id)
    JOIN accounts owner ON owner.id=r.owner_account_id AND owner.active=1 AND owner.epoch=q.epoch
    JOIN room_members m ON m.room_id=q.room_id JOIN accounts a ON a.id=m.account_id
    WHERE m.account_id=? AND a.epoch=? AND a.active=1`).all(account,epoch);
  for(const r of rooms){
    const chat=chats.find(c=>c.name===r.route_key);
    if(!chat)continue;
    const sample=activeRooms.get(roomKey(r.room_id,r.epoch,r.window_id));
    if(!sample||sample.at>now||now-sample.at>=15000||sample.state==='unknown'){
      chat.taskStatus={state:'unknown',lastConfirmedAt:sample?.state==='unknown'||!sample?null:iso(sample.at)};
      continue;
    }
    const {at,...info}=sample;
    chat.taskStatus={...info,lastConfirmedAt:iso(at),validUntil:iso(at+15000)};
  }
}
