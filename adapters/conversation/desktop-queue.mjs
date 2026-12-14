import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopQueueTarget, desktopTitleReader, askHost } from './provider.mjs';
import { createConversationBridge } from './bridge.mjs';
import { openStore } from '../store.mjs';
import { reservePersonalRoute } from './workbench-rooms.mjs';
import { reliableAsk, failureText } from './group-delivery.mjs';
import { coordinate } from './collaboration.mjs';
import { answerRoomTurn } from './room-service.mjs';
import { formsActions } from './service.mjs';

export function queueRegistry(db) {
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS codex_group_queues(
      room_id TEXT PRIMARY KEY, window_id TEXT NOT NULL UNIQUE, epoch TEXT NOT NULL, cursor INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS drop_group_queue AFTER DELETE ON rooms
    BEGIN DELETE FROM codex_group_queues WHERE room_id=OLD.room_id; END;
    CREATE TABLE IF NOT EXISTS codex_queue_routes(
      route_key TEXT PRIMARY KEY, account_id TEXT NOT NULL, epoch TEXT NOT NULL, title TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS drop_codex_queue AFTER DELETE ON personal_routes
    BEGIN DELETE FROM codex_queue_routes WHERE route_key=OLD.route_key; END;`);
}

export function registerGroupQueue(db, account, roomId, target) {
  queueRegistry(db);
  if (!db.prepare(`SELECT 1 FROM rooms r JOIN room_route_chat_ids c USING(room_id)
    JOIN accounts a ON a.id=r.owner_account_id AND a.active=1
    WHERE r.room_id=? AND c.window_id=? AND a.id=? AND a.epoch=?`)
    .get(roomId, target.sessionId, account.id, account.epoch)) throw new Error('group_binding_mismatch');
  db.prepare(`INSERT INTO codex_group_queues VALUES (?,?,?,(SELECT coalesce(max(seq),0) FROM events))
    ON CONFLICT(room_id) DO UPDATE SET epoch=excluded.epoch,cursor=excluded.cursor
    WHERE epoch<>excluded.epoch`).run(roomId, target.sessionId, account.epoch);
}

function cleanTitle(name) {
  return name.replace(/[^\p{L}\p{N} _·.-]/gu,' ').replace(/ +/g,' ').trim().slice(0,50).trim();
}

export function registerQueue(db, account, target) {
  queueRegistry(db);
  const error = reservePersonalRoute(db, account.id, target.sessionId);
  if (error) throw new Error(error);
  const title = cleanTitle(target.name) || 'Codex';
  db.prepare('INSERT OR REPLACE INTO codex_queue_routes VALUES (?,?,?,?)')
    .run(target.sessionId, account.id, account.epoch, title);
}

export async function watchDesktopQueues({ channel, directory, grant, signal, automaticWorkspace, language,
  resolveTarget = desktopQueueTarget, titleReader = desktopTitleReader, ask = askHost, collaborationWaitMs = 90000 }) {
  const db = new DatabaseSync(join(directory, 'channel.sqlite'));
  const workers = new Map();
  try {
    queueRegistry(db);
    const routes = db.prepare(`SELECT q.*, a.conversation FROM codex_queue_routes q
      JOIN accounts a ON a.id=q.account_id AND a.epoch=q.epoch AND a.active=1
      JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id`);
    async function run(row, active) {
      const { account_id: account, conversation, route_key: key, title } = row;
      const resolved=await resolveTarget(key);
      if(resolved.sessionId!==key)throw Error('host_session_mismatch');
      const readTitle=titleReader(resolved);
      let displayTitle=title;
      const target = { ...resolved, name: title };
      const registered=db.prepare('SELECT title FROM codex_queue_routes WHERE route_key=? AND account_id=? AND epoch=?');
      const rename=db.prepare('UPDATE codex_queue_routes SET title=? WHERE route_key=? AND account_id=? AND epoch=?');
      if (!active()) return;
      const store = openStore(join(directory, 'queue-' + createHash('sha256').update(JSON.stringify([row.epoch, key])).digest('hex') + '.sqlite'));
      const route = { account_id: account, window_id: key, window_title: 'Codex · ' + title };
      const invoke = (name, args) => {
        if (!active()) throw new Error('route_disconnected');
        return channel.invoke(grant, name, args);
      };
      let bridge;
      try {
        bridge = createConversationBridge({ store, channel: invoke, ask, account, conversation, language,
          targets: [target], initialTarget: title, desktopTitle:()=>displayTitle, assistantName: '小桥', showHost: true, showModel: true,
          ...formsActions(automaticWorkspace) });
        bridge.noteBindingWelcome(invoke('weixin_channel_status', {}).accounts.find(a => a.account_id === account)?.welcome_state);
        while (active()) {
          const updated=cleanTitle(await readTitle() || '');
          if(!active())return;
          if(updated) rename.run(updated,key,account,row.epoch);
          const current=registered.get(key,account,row.epoch);
          if(!current)return;
          displayTitle=current.title;
          route.window_title='Codex · '+displayTitle;
          const { events, next_cursor } = await channel.waitForEvents(grant, { ...route, wait_ms: 850 }, signal);
          if (!active()) return;
          for (const event of events) {
            if (!event.room?.delegated) { bridge.receive(event); continue; }
            const name = event.room.mentions[0];
            const imageContext = await channel.roomImageContext(grant, event);
            await answerRoomTurn(event, { store, channel: invoke, imageContext, targets: new Map([[name, target]]),
              ask: (to, input, options) => reliableAsk(ask,to, '这是公开群聊委托。只返回公开答复正文，由微信桥自动发回原群。\n' + input,
                { ...options, stopSignal:signal, groupImageContext:imageContext, eventId: event.event_id, language, sourceName: event.preferred_name,
                  onGeneratedImage: data => { if (!active()) throw Error('route_disconnected'); return channel.queueRoomImage(grant,event,to.sessionId,data); },
                  onQueued: () => options.onQueued({ eventId: event.event_id }) })
            });
          }
          if (events.length) invoke('weixin_ack_events', { ...route, cursor: next_cursor });
          await bridge.tick();
        }
      } finally { await bridge?.idle(); store.close(); }
    }
    const groups = db.prepare(`SELECT q.*,r.owner_account_id FROM codex_group_queues q
      JOIN rooms r USING(room_id) JOIN room_route_chat_ids c USING(room_id,window_id)
      JOIN accounts a ON a.id=r.owner_account_id AND a.epoch=q.epoch AND a.active=1`);
    async function runGroup(row, event) {
      let target,unavailable;
      try {
        target=await reliableAsk(()=>resolveTarget(row.window_id),null,'',{stopSignal:signal});
        if(target?.sessionId!==row.window_id)throw Error('host_session_mismatch');
      } catch(err) {
        if(signal.aborted)return;
        unavailable=failureText(err,'resolve');
        target=undefined;
      }
      const valid = () => !signal.aborted && groups.all().some(g => g.room_id === row.room_id &&
        g.window_id === row.window_id && g.epoch === row.epoch && g.cursor === row.cursor) &&
        channel.groupQueueEvent(grant, row.room_id, row.cursor)?.event_id === event.event_id;
      if (!valid()) return;
      const store = openStore(join(directory, 'group-queue-' + row.room_id + '.sqlite'));
      try {
        const imageContext = await channel.roomImageContext(grant, event);
        if (!valid()) return;
        const plan = event.collaborators ? await coordinate({db,event,store,grant,valid,resolveTarget,ask,
          imageContext,language,signal,waitMs:collaborationWaitMs}) : null;
        await answerRoomTurn(event, { store, imageContext, guidance:plan?.guidance, prefix:plan?.prefix, fallback:plan?.fallback,unavailable,onResult:plan?.progress, targets: new Map([['小桥', target]]),
          channel: (name, args) => {
            if (!valid()) throw new Error('route_disconnected');
            if (plan && !plan.stillAuthorized()) args.content.text='协作期间授权发生变化，本轮汇总已取消。';
            return channel.invoke(grant, name, args);
          },
          ask: (to, input, options) => reliableAsk(ask,to, '只返回要公开给全群的正文，微信桥自动发送。不要自行发送消息。\n' + input,
            { ...options, stopSignal:signal, ...(plan && {queueTimeoutMs:120000}), groupImageContext:imageContext, eventId: event.event_id, language, sourceName: event.preferred_name,
              onGeneratedImage: data => { if (!valid() || (plan && !plan.stillAuthorized())) throw Error('route_disconnected'); return channel.queueRoomImage(grant,event,to.sessionId,data); },
              onQueued: () => options.onQueued({ eventId: event.event_id }) })
        });
        db.prepare('UPDATE codex_group_queues SET cursor=? WHERE room_id=? AND epoch=? AND cursor=?')
          .run(event.seq, row.room_id, row.epoch, row.cursor);
      } finally { store.close(); }
    }
    while (!signal.aborted) {
      for (const row of groups.all()) {
        const key = 'room:' + row.room_id;
        if (workers.has(key)) continue;
        const event = channel.groupQueueEvent(grant, row.room_id, row.cursor);
        if (!event) continue;
        workers.set(key, runGroup(row, event).catch(async err => {
          if (!signal.aborted) console.error('codex_group_queue_retry',failureText(err));
          await delay(3000, undefined, { signal }).catch(() => {});
        }).finally(() => workers.delete(key)));
      }
      for (const row of routes.all()) {
        const key = row.route_key;
        if (workers.has(key) || !grant.accounts.includes(row.account_id)) continue;
        const active = () => !signal.aborted && routes.all().some(r => r.route_key === key && r.epoch === row.epoch);
        workers.set(key, run(row, active).catch(async err => {
          if (!signal.aborted) console.error('codex_queue_retry', /^[a-z_]{1,60}$/.test(err.message) ? err.message : 'unavailable');
          await delay(3000, undefined, { signal }).catch(() => {});
        }).finally(() => workers.delete(key)));
      }
      await delay(1000, undefined, { signal }).catch(() => {});
    }
  } finally { await Promise.allSettled(workers.values()); db.close(); }
}
