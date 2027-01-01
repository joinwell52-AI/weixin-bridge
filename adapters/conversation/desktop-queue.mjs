import { desktopOnline, desktopSnapshot } from './desktop-activity.mjs';
import { activityProfile } from './provider.mjs';
import { observeRoute,roomObserver } from './task-status.mjs';
import {applyRouteDefaults} from '../../core/task-settings.mjs';
import {mcpScope,queueScope,queueAuthorized,approvalSchema} from '../../core/operation-approval.mjs';
import { observeGroup, observePersonal } from '../../core/group-capabilities.mjs';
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
    CREATE TABLE IF NOT EXISTS codex_late_replies(
      event_id TEXT PRIMARY KEY, room_id TEXT NOT NULL, session TEXT NOT NULL, epoch TEXT NOT NULL,
      delegated INTEGER NOT NULL, next_check INTEGER NOT NULL, notify_at INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS drop_late_replies AFTER DELETE ON rooms
    BEGIN DELETE FROM codex_late_replies WHERE room_id=OLD.room_id; END;
    CREATE TABLE IF NOT EXISTS codex_group_queues(
      room_id TEXT PRIMARY KEY, window_id TEXT NOT NULL UNIQUE, epoch TEXT NOT NULL, cursor INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS drop_group_queue AFTER DELETE ON rooms
    BEGIN DELETE FROM codex_group_queues WHERE room_id=OLD.room_id; END;
    CREATE TABLE IF NOT EXISTS codex_queue_routes(
      route_key TEXT PRIMARY KEY, account_id TEXT NOT NULL, epoch TEXT NOT NULL, title TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS approval_setup(
      route_key TEXT PRIMARY KEY, epoch TEXT NOT NULL, ticket TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS personal_route_defaults_pending(
      route_key TEXT PRIMARY KEY,epoch TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS discard_route_defaults AFTER DELETE ON personal_routes
    BEGIN DELETE FROM personal_route_defaults_pending WHERE route_key=OLD.route_key; END;
    -- Older MCP processes still insert a first-connection ticket. Do not
    -- consume pre-existing tickets or treat a reconnect as a new grant.
    CREATE TRIGGER IF NOT EXISTS queue_new_route_defaults AFTER INSERT ON approval_setup
    WHEN NOT EXISTS(SELECT 1 FROM codex_queue_routes WHERE route_key=NEW.route_key AND epoch=NEW.epoch)
    BEGIN
      INSERT OR IGNORE INTO personal_route_defaults_pending VALUES(NEW.route_key,NEW.epoch);
      DELETE FROM approval_setup WHERE route_key=NEW.route_key AND epoch=NEW.epoch;
    END;
    CREATE TRIGGER IF NOT EXISTS discard_approval_setup AFTER DELETE ON personal_routes
    BEGIN DELETE FROM approval_setup WHERE route_key=OLD.route_key; END;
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
  db.prepare(`INSERT OR IGNORE INTO personal_route_defaults_pending
    SELECT ?,? WHERE NOT EXISTS
    (SELECT 1 FROM codex_queue_routes WHERE route_key=? AND epoch=?)`)
    .run(target.sessionId,account.epoch,target.sessionId,account.epoch);
  db.prepare('INSERT OR REPLACE INTO codex_queue_routes VALUES (?,?,?,?)')
    .run(target.sessionId, account.id, account.epoch, title);
}

export async function watchDesktopQueues({ channel, directory, grant, signal, automaticWorkspace, language,
  resolveTarget = desktopQueueTarget, titleReader = desktopTitleReader, ask = askHost, collaborationWaitMs = 90000, latePollMs = 15000, reminderMs = 900000 }) {
  const db = new DatabaseSync(join(directory, 'channel.sqlite'));
  const workers = new Map();
  let monitor;
  try {
    queueRegistry(db);
    db.exec(approvalSchema+`
      CREATE TRIGGER IF NOT EXISTS revoke_desktop_approval AFTER DELETE ON personal_routes
      BEGIN DELETE FROM desktop_approval_routes WHERE route_key=OLD.route_key; END;
      CREATE TRIGGER IF NOT EXISTS revoke_queue_approval AFTER DELETE ON personal_routes
      BEGIN DELETE FROM queue_approval_routes WHERE route_key=OLD.route_key; END;`);
    const routes = db.prepare(`SELECT q.*, a.conversation FROM codex_queue_routes q
      JOIN accounts a ON a.id=q.account_id AND a.epoch=q.epoch AND a.active=1
      JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id`);
    monitor=roomObserver(db,grant.id);
    const personalFile = (epoch,key) => join(directory, 'queue-' + createHash('sha256').update(JSON.stringify([epoch,key])).digest('hex') + '.sqlite');
    const late = db.prepare('SELECT * FROM codex_late_replies WHERE next_check<=? ORDER BY next_check LIMIT 8');
    const removeLate = db.prepare('DELETE FROM codex_late_replies WHERE event_id=?');
    function deferTurn(event, row, target, started) {
      return () => {
        db.prepare('INSERT OR IGNORE INTO codex_late_replies VALUES (?,?,?,?,?,?,?,?)').run(
          event.event_id,event.room.room_id,target.sessionId,row.epoch,Number(!!event.room.delegated),
          Date.now()+latePollMs,started+reminderMs,started);
      };
    }
    async function recoverLate(job) {
      const {event_id:id,session,epoch,room_id:roomId,delegated} = job;
      const active = () => !signal.aborted && (delegated
        ? routes.all().some(r=>r.route_key===session && r.epoch===epoch)
        : groups.all().some(r=>r.room_id===roomId && r.window_id===session && r.epoch===epoch));
      const current = () => active() && channel.lateRoomEvent(grant,id,session);
      const event = current();
      if (!event || !!delegated !== event.room.delegated || roomId !== event.room.room_id) {
        if (!signal.aborted) removeLate.run(id);
        return;
      }
      const target = await resolveTarget(session);
      if (!current() || target.sessionId!==session) return;
      const store = openStore(delegated ? personalFile(epoch,session) : join(directory,'group-queue-'+roomId+'.sqlite'));
      try {
        let pending = false;
        const name = event.room.mentions[0];
        await answerRoomTurn(event, { store, resumeOnly:true,
          sendFile:(file,data)=>{
            if(!current())throw Error('route_disconnected');
            return channel.queueRoomFile(grant,event,session,file,data);
          }, defer:()=>{pending=true;}, targets:new Map([[name,target]]),
          channel:(tool,args)=>{
            if (!current()) throw Error('route_disconnected');
            return channel.invoke(grant,tool,args);
          },
          ask:(to,_input,options)=>ask(to,'',{...options,recover:true,checkOnce:true,stopSignal:signal,
            onEvidence:observeGroup(db,roomId,to,current),eventId:id,language,sourceName:event.preferred_name,onGeneratedImage:data=>{
              if (!current()) throw Error('route_disconnected');
              return channel.queueRoomImage(grant,event,session,data);
            }})
        });
        if (!pending) removeLate.run(id);
        else if (job.notify_at && Date.now()>=job.notify_at && current()) {
          channel.lateRoomEvent(grant,id,session,true);
          db.prepare('UPDATE codex_late_replies SET notify_at=0 WHERE event_id=?').run(id);
        }
      } finally { store.close(); }
    }
    async function run(row, active) {
      const { account_id: account, conversation, route_key: key, title } = row;
      const resolved=await resolveTarget(key);
      if(resolved.sessionId!==key)throw Error('host_session_mismatch');
      const readTitle=titleReader(resolved);
      let displayTitle=title;
      const target = { ...resolved, name: title,
        get wechatApprovals(){return active()&&queueAuthorized(db,row.epoch,key)}
      };
      const registered=db.prepare('SELECT title FROM codex_queue_routes WHERE route_key=? AND account_id=? AND epoch=?');
      const rename=db.prepare('UPDATE codex_queue_routes SET title=? WHERE route_key=? AND account_id=? AND epoch=?');
      if (!active()) return;
      const store = openStore(personalFile(row.epoch,key));
      const route = { account_id: account, window_id: key, window_title: 'Codex · ' + title };
      const invoke = (name, args) => {
        if (!active()) throw new Error('route_disconnected');
        return channel.invoke(grant, name, args);
      };
      const observer = observeRoute(account,row.epoch,key);
      const profile = activityProfile(target);
      let bridge, nextSample = 0;
      function sample(backlog) {
        if (!profile || Date.now()<nextSample) return;
        nextSample = Date.now()+5000;
        desktopOnline(profile).then(online=>{
          if (active()) observer.snapshot(online ? desktopSnapshot(profile.CODEX_HOME,key) : null,backlog);
        }).catch(()=>observer.snapshot(null));
      }
      try {
        bridge = createConversationBridge({ store, channel: invoke, account, conversation, language,
          async ask(to,input,options) {
            if (options.recover || !options.personalChat || to.sessionId !== key) return ask(to,input,options);
            const live = observer.begin();
            try { return await ask(to,input,{...options,onTaskSnapshot:live.report}); }
            finally { live.end(); }
          },
          requestApproval:(args,abort,mcp)=>active()&&channel.requestOperation(grant,{...args,[queueScope]:key,[mcpScope]:mcp},abort),
          routeActive:active,onPersonalEvidence:observePersonal(db,row,resolved,active),
          sendGenerated:(args,data)=>{
            if (!active()) throw Error('route_disconnected');
            return channel.invoke(grant,'weixin_send_message',args,{session:key,data});
          },
          targets: [target], initialTarget: title, desktopTitle:()=>displayTitle, assistantName: '小桥', showHost: true, showModel: true,
          saveOutput: (id, source) => {
            if (!active() || !automaticWorkspace?.saveOutput) throw Error('files_unavailable');
            return automaticWorkspace.saveOutput({ account, epoch: row.epoch, active, id, source });
          },
          ...formsActions(automaticWorkspace) });
        bridge.noteBindingWelcome(invoke('weixin_channel_status', {}).accounts.find(a => a.account_id === account)?.welcome_state);
        let checkDefaults=true,nextAttempt=0;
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
          if(checkDefaults&&Date.now()>=nextAttempt){
            nextAttempt=Date.now()+5000;
            try{checkDefaults=!applyRouteDefaults(db,grant,account,row.epoch,key)}
            catch{console.error('personal_route_defaults_pending')}
          }
          for (const event of events) {
            if (!event.room?.delegated) { bridge.receive(event); continue; }
            const task=monitor.begin(event);
            try {
            const name = event.room.mentions[0];
            const imageContext = await channel.roomImageContext(grant, event);
            await answerRoomTurn(event, { store, channel: invoke, imageContext,
              sendFile:(file,data)=>{
                if(!active())throw Error('route_disconnected');
                return channel.queueRoomFile(grant,event,key,file,data);
              }, defer:deferTurn(event,row,target,Date.now()), targets: new Map([[name, target]]),
              ask: (to, input, options) => reliableAsk(ask,to, event.room.workReport ? input : '这是公开群聊委托。只返回公开答复正文，由微信桥自动发回原群。\n' + input,
                { ...options, stopSignal:signal, queueTimeoutMs:imageContext ? 300000 : 30000, groupImageContext:imageContext, eventId: event.event_id, language, sourceName: event.preferred_name,
                  onEvidence:observeGroup(db,event.room.room_id,to,active,imageContext),
                  onGeneratedImage: data => { if (!active()) throw Error('route_disconnected'); return channel.queueRoomImage(grant,event,to.sessionId,data); },
                  onTaskSnapshot:task.snapshot, onQueued: () => {task.queued();options.onQueued({ eventId: event.event_id });} })
            });
            } finally { task.end(); }
          }
          if (events.length) invoke('weixin_ack_events', { ...route, cursor: next_cursor });
          sample(await bridge.tick());
        }
      } finally { observer.close(); bridge?.stopNotices(); await bridge?.idle(); store.close(); }
    }
    const groups = db.prepare(`SELECT q.*,r.owner_account_id FROM codex_group_queues q
      JOIN rooms r USING(room_id) JOIN room_route_chat_ids c USING(room_id,window_id)
      JOIN accounts a ON a.id=r.owner_account_id AND a.epoch=q.epoch AND a.active=1`);
    async function runGroup(row, event, task) {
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
        await answerRoomTurn(event, { store, imageContext, defer:plan ? undefined : deferTurn(event,row,target,Date.now()), guidance:plan?.guidance, prefix:plan?.prefix, fallback:plan?.fallback,unavailable,onResult:plan?.progress, targets: new Map([['小桥', target]]),
          sendFile:(file,data)=>{
            if (!valid() || (plan && !plan.stillAuthorized())) throw Error('route_disconnected');
            return channel.queueRoomFile(grant,event,row.window_id,file,data);
          },
          channel: (name, args) => {
            if (!valid()) throw new Error('route_disconnected');
            if (plan && !plan.stillAuthorized()) args.content.text='协作期间授权发生变化，本轮汇总已取消。';
            return channel.invoke(grant, name, args);
          },
          ask: (to, input, options) => reliableAsk(ask,to, '只返回要公开给全群的正文，微信桥自动发送。不要自行发送消息。\n' + input,
            { ...options, stopSignal:signal, queueTimeoutMs:plan ? 120000 : imageContext ? 300000 : 30000, groupImageContext:imageContext, eventId: event.event_id, language, sourceName: event.preferred_name,
              onEvidence:observeGroup(db,row.room_id,to,valid,imageContext),
              onGeneratedImage: data => { if (!valid() || (plan && !plan.stillAuthorized())) throw Error('route_disconnected'); return channel.queueRoomImage(grant,event,to.sessionId,data); },
              onTaskSnapshot:task.snapshot, onQueued: () => {task.queued();options.onQueued({ eventId: event.event_id });} })
        });
        db.prepare('UPDATE codex_group_queues SET cursor=? WHERE room_id=? AND epoch=? AND cursor=?')
          .run(event.seq, row.room_id, row.epoch, row.cursor);
      } finally { store.close(); }
    }
    while (!signal.aborted) {
      for (const job of late.all(Date.now())) {
        const key='late:'+job.event_id;
        if (workers.has(key)) continue;
        // Slow down orphaned lookups without retiring an unconfirmed turn.
        const age=Date.now()-job.created;
        const interval=age>86400000 ? 3600000 : age>3600000 ? 300000 : latePollMs;
        db.prepare('UPDATE codex_late_replies SET next_check=? WHERE event_id=?').run(Date.now()+interval,job.event_id);
        workers.set(key,recoverLate(job).catch(()=>{
          if (!signal.aborted) console.error('codex_late_reply_retry');
        }).finally(()=>workers.delete(key)));
      }
      const registeredRooms=groups.all().filter(r=>grant.accounts.includes(r.owner_account_id));
      const backlog=new Set();
      for (const row of registeredRooms) {
        const key = 'room:' + row.room_id;
        const busy=workers.get(key);
        const event = channel.groupQueueEvent(grant,row.room_id,Math.max(row.cursor,busy?.seq??0));
        if (!event) continue;
        if(busy){backlog.add(row.room_id);continue;}
        const task=monitor.begin(event,row.epoch);
        const job=runGroup(row, event,task).finally(task.end).catch(async err => {
          if (!signal.aborted) console.error('codex_group_queue_retry',failureText(err));
          await delay(3000, undefined, { signal }).catch(() => {});
        }).finally(() => workers.delete(key));
        job.seq=event.seq;
        workers.set(key,job);
      }
      try { monitor.sample(registeredRooms,backlog); } catch { monitor.close(); }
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
  } finally { monitor?.close(); await Promise.allSettled(workers.values()); db.close(); }
}
