import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { exportMedia, fetchMedia, imageSuffix, snapshotMedia, validFileName } from './media.mjs';
import {
  aiMentioned, chatCommand, createRoomCommand, disconnectSessionCommand,
  inviteMemberCommand, joinRoomCommand, namePrompt, preferredNameCommand,
  remarkTip, renameRoomCommand, selectSessionCommand
} from './chat-commands.mjs';
import { defaultLanguage, localize } from './language.mjs';

export class RequestError extends Error {
  constructor(code, options) { super(code, options); }
}
const fail = code => { throw new RequestError(code); };
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const nonempty = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
const number = value => Number.isSafeInteger(value) && value >= 0;
const bindingHost = '$binding';
const welcomeRequest = 'welcome';
const contextualWelcomeRequest = 'welcome-on-first-message';
const publicDelivery = ({ delivery_id, account_id, conversation_id, request_id, state, reconciliation }) =>
  ({ delivery_id, account_id, conversation_id, request_id, state, ...(reconciliation && { reconciliation }) });

export function openChannel(file, { fetchAttachment = fetchMedia, currentChat = false,
  workspaceEnabled = false, language = defaultLanguage, routeGraceMs = 90_000 } = {}) {
  const db = new DatabaseSync(file);
  const waitingCols = db.prepare('PRAGMA table_info(waiting_windows)').all().map(col => col.name);
  if (waitingCols.length && !waitingCols.includes('route_key')) db.exec('DROP TABLE waiting_windows');
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, epoch TEXT NOT NULL, bot TEXT NOT NULL, peer TEXT NOT NULL,
      conversation TEXT NOT NULL, active INTEGER NOT NULL, cursor TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS active_bot ON accounts(bot) WHERE active=1;
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, epoch TEXT NOT NULL,
      upstream_id TEXT NOT NULL, content TEXT NOT NULL, token TEXT NOT NULL,
      UNIQUE(epoch, upstream_id)
    );
    CREATE INDEX IF NOT EXISTS events_epoch ON events(epoch,seq);
    CREATE TABLE IF NOT EXISTS chat_preferences (
      epoch TEXT PRIMARY KEY, preferred_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      host TEXT NOT NULL, epoch TEXT NOT NULL, ack INTEGER NOT NULL, issued INTEGER NOT NULL,
      PRIMARY KEY(host,epoch)
    );
    CREATE TABLE IF NOT EXISTS route_subscriptions (
      host TEXT NOT NULL, epoch TEXT NOT NULL, route_key TEXT NOT NULL,
      ack INTEGER NOT NULL, issued INTEGER NOT NULL,
      PRIMARY KEY(host,epoch,route_key)
    );
    CREATE TABLE IF NOT EXISTS waiting_windows (
      host TEXT NOT NULL, epoch TEXT NOT NULL, route_key TEXT NOT NULL,
      label TEXT NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY(host,epoch,route_key)
    );
    CREATE TABLE IF NOT EXISTS chat_routes (
      host TEXT NOT NULL, epoch TEXT NOT NULL, route_key TEXT NOT NULL,
      label TEXT NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY(host,epoch,route_key)
    );
    CREATE TABLE IF NOT EXISTS active_windows (
      epoch TEXT PRIMARY KEY, route_key TEXT NOT NULL, label TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rooms (
      room_id TEXT PRIMARY KEY, route_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      owner_account_id TEXT NOT NULL, ai_mode TEXT NOT NULL DEFAULT 'mention',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
      joined_at INTEGER NOT NULL,
      PRIMARY KEY(room_id, account_id)
    );
    DELETE FROM waiting_windows;
    CREATE TABLE IF NOT EXISTS deliveries (
      delivery_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      epoch TEXT NOT NULL, host TEXT NOT NULL, request_id TEXT NOT NULL, body TEXT NOT NULL,
      reply TEXT, state TEXT NOT NULL, reconciliation TEXT,
      UNIQUE(epoch,host,request_id)
    );
    CREATE TABLE IF NOT EXISTS delivery_files (
      delivery_id TEXT PRIMARY KEY, data BLOB NOT NULL
    );
    UPDATE deliveries SET state='unknown' WHERE state='sending';
    DELETE FROM delivery_files WHERE delivery_id IN (SELECT delivery_id FROM deliveries WHERE state<>'queued');
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const list = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const status = new Map();
  const changes = new EventEmitter().setMaxListeners(0);
  const waiting = new Set();
  const disconnectedRoutes = new Map();
  const account = id => get('SELECT * FROM accounts WHERE id=?', id);
  const t = (zh, en) => localize(language, zh, en);
  const preferredName = epoch => get('SELECT preferred_name FROM chat_preferences WHERE epoch=?', epoch)?.preferred_name;
  const bindingWelcomeState = epoch => get('SELECT state FROM deliveries WHERE epoch=? AND host=? AND request_id IN (?,?)',
    epoch, bindingHost, welcomeRequest, contextualWelcomeRequest)?.state;
  function active(id) {
    const row = account(id);
    if (!row?.active) fail('not_bound');
    return row;
  }
  function authorized(host, id) {
    if (!identifier(id) || !host.accounts.includes(id)) fail('not_found');
    return active(id);
  }
  function subscription(host, epoch) {
    run('INSERT OR IGNORE INTO subscriptions VALUES (?,?,0,0)', host, epoch);
    return get('SELECT ack,issued FROM subscriptions WHERE host=? AND epoch=?', host, epoch);
  }
  function routeOf(args) {
    const id = args?.window_id?.trim() || '';
    const title = args?.window_title?.trim() || '';
    const key = id || title;
    return { key, label: title || id };
  }
  function routeSubscription(host, epoch, routeKey) {
    if (!routeKey) return subscription(host, epoch);
    const existing = get('SELECT ack,issued FROM route_subscriptions WHERE host=? AND epoch=? AND route_key=?', host, epoch, routeKey);
    if (existing) return existing;
    const base = subscription(host, epoch).ack;
    run('INSERT OR IGNORE INTO route_subscriptions VALUES (?,?,?,?,?)', host, epoch, routeKey, base, base);
    return get('SELECT ack,issued FROM route_subscriptions WHERE host=? AND epoch=? AND route_key=?', host, epoch, routeKey);
  }
  const safeLabel = label => !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(label);
  const roomDisplayLabel = (room, memberCount) => room.name + t('（房间·' + memberCount + '人）', ' (Room · ' + memberCount + ')');
  function roomByRouteKey(routeKey) {
    return routeKey ? get('SELECT * FROM rooms WHERE route_key=?', routeKey) : undefined;
  }
  function roomById(roomId) {
    return roomId ? get('SELECT * FROM rooms WHERE room_id=?', roomId) : undefined;
  }
  function roomMembers(roomId) {
    return list('SELECT * FROM room_members WHERE room_id=? ORDER BY joined_at', roomId);
  }
  function isRoomMember(roomId, accountId) {
    return Boolean(get('SELECT 1 FROM room_members WHERE room_id=? AND account_id=?', roomId, accountId));
  }
  function lastReplyableEvent(epoch) {
    return get("SELECT id, token FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1", epoch);
  }
  function memberDisplayName(accountRow) {
    return (accountRow?.epoch && preferredName(accountRow.epoch)) || accountRow?.id || '';
  }
  function findActiveAccount(query) {
    const needle = query?.trim().toLowerCase();
    if (!needle) return undefined;
    const all = list('SELECT * FROM accounts WHERE active=1 ORDER BY id');
    return all.find(a => a.id.toLowerCase() === needle || (preferredName(a.epoch) ?? '').toLowerCase() === needle)
      ?? all.find(a => a.id.toLowerCase().includes(needle) || (preferredName(a.epoch) ?? '').toLowerCase().includes(needle));
  }
  function queueSystemText(targetRow, requestId, text, replyTo = null) {
    if (!targetRow?.active) return false;
    const reply = replyTo ?? lastReplyableEvent(targetRow.epoch)?.id ?? null;
    if (!reply) return false;
    try {
      run('INSERT OR IGNORE INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)', randomUUID(), targetRow.id, targetRow.conversation,
        targetRow.epoch, bindingHost, requestId, JSON.stringify({ type: 'text', text }), reply, 'queued');
      return true;
    } catch { return false; }
  }
  function queueSystemMedia(targetRow, requestId, content, data) {
    if (!targetRow?.active) return false;
    const reply = lastReplyableEvent(targetRow.epoch)?.id ?? null;
    if (!reply) return false;
    const deliveryId = randomUUID();
    try {
      const result = run('INSERT OR IGNORE INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)', deliveryId, targetRow.id, targetRow.conversation,
        targetRow.epoch, bindingHost, requestId, JSON.stringify({ type: content.type, name: content.name }), reply, 'queued');
      if (result.changes) run('INSERT INTO delivery_files VALUES (?,?)', deliveryId, data);
      return Boolean(result.changes);
    } catch { return false; }
  }
  // Active room members other than the sender who currently focus on this room.
  function roomPeers(room, senderId) {
    const peers = [];
    for (const member of roomMembers(room.room_id)) {
      if (member.account_id === senderId) continue;
      const peerAcc = account(member.account_id);
      if (!peerAcc?.active) continue;
      if (get('SELECT route_key FROM active_windows WHERE epoch=?', peerAcc.epoch)?.route_key !== room.route_key) continue;
      peers.push(peerAcc);
    }
    return peers;
  }
  function listActiveRoutes(epoch, now = Date.now(), accountId) {
    const windowRoutes = list(
      'SELECT route_key, label, MAX(last_seen_at) AS last_seen_at FROM chat_routes WHERE epoch=? AND expires_at>? GROUP BY route_key ORDER BY label, route_key LIMIT 20',
      epoch, now
    ).filter(({ label }) => safeLabel(label));
    const roomKeys = new Set();
    const joinedRooms = accountId
      ? list(`SELECT r.* FROM rooms r JOIN room_members m ON m.room_id=r.room_id WHERE m.account_id=? ORDER BY r.name, r.room_id LIMIT 20`, accountId)
      : [];
    const routes = [];
    for (const room of joinedRooms) {
      roomKeys.add(room.route_key);
      const count = roomMembers(room.room_id).length;
      routes.push({
        route_key: room.route_key,
        label: roomDisplayLabel(room, count),
        last_seen_at: room.updated_at,
        room_id: room.room_id
      });
    }
    for (const item of windowRoutes) {
      if (!roomKeys.has(item.route_key)) routes.push(item);
    }
    return routes.sort((a, b) => a.label.localeCompare(b.label) || a.route_key.localeCompare(b.route_key));
  }
  function setActiveRoute(epoch, routeKey, label, now = Date.now()) {
    run(`INSERT INTO active_windows VALUES (?,?,?,?)
      ON CONFLICT(epoch) DO UPDATE SET route_key=excluded.route_key, label=excluded.label, updated_at=excluded.updated_at`,
      epoch, routeKey, label, now);
  }
  function resolveActiveRoute(epoch, now = Date.now(), accountId) {
    const routes = listActiveRoutes(epoch, now, accountId);
    if (!routes.length) return { routes, active: undefined };
    const current = get('SELECT route_key, label FROM active_windows WHERE epoch=?', epoch);
    let activeRoute = current && routes.find(r => r.route_key === current.route_key);
    if (!activeRoute) {
      activeRoute = [...routes].sort((a, b) => b.last_seen_at - a.last_seen_at)[0];
      setActiveRoute(epoch, activeRoute.route_key, activeRoute.label, now);
    }
    return { routes, active: activeRoute };
  }
  function registerRoute(hostId, epoch, routeKey, label, expiresAt, now = Date.now()) {
    if (!routeKey || !label) return;
    run(`INSERT INTO chat_routes VALUES (?,?,?,?,?,?)
      ON CONFLICT(host, epoch, route_key) DO UPDATE SET label=excluded.label, last_seen_at=excluded.last_seen_at,
      expires_at=max(expires_at, excluded.expires_at)`,
      hostId, epoch, routeKey, label, now, expiresAt);
    const current = get('SELECT route_key FROM active_windows WHERE epoch=?', epoch);
    const currentAlive = current && get('SELECT 1 FROM chat_routes WHERE epoch=? AND route_key=? AND expires_at>?', epoch, current.route_key, now);
    if (!currentAlive || current.route_key === routeKey) {
      setActiveRoute(epoch, routeKey, label, now);
    }
  }
  function event(id, epoch) {
    return get('SELECT * FROM events WHERE id=? AND epoch=?', id, epoch);
  }
  function readEvents(host, row, args) {
    const { key: routeKey } = routeOf(args);
    const sub = routeSubscription(host.id, row.epoch, routeKey);
    const cursor = args.cursor ?? sub.ack;
    const limit = args.limit ?? 20;
    if (!number(cursor) || cursor > sub.issued || !number(limit) || limit < 1 || limit > 100) fail('invalid_cursor');
    const rows = routeKey
      ? list(`SELECT * FROM events WHERE epoch=? AND seq>? AND json_extract(content, '$.bridge_command') IS NULL
        AND json_extract(content, '$.room_broadcast_only') IS NULL
        AND (json_extract(content, '$.route_key') IS NULL OR json_extract(content, '$.route_key')=?)
        AND (? OR json_extract(content, '$.type')='text') ORDER BY seq LIMIT ?`,
        row.epoch, cursor, routeKey, Number(Boolean(host.mediaDirectory)), limit)
      : currentChat
        ? list(`SELECT * FROM events WHERE epoch=? AND seq>? AND json_extract(content, '$.bridge_command') IS NULL
          AND json_extract(content, '$.room_broadcast_only') IS NULL
          AND json_extract(content, '$.route_key') IS NULL
          AND (? OR json_extract(content, '$.type')='text') ORDER BY seq LIMIT ?`,
          row.epoch, cursor, Number(Boolean(host.mediaDirectory)), limit)
        : list(`SELECT * FROM events WHERE epoch=? AND seq>? AND json_extract(content, '$.bridge_command') IS NULL
          AND json_extract(content, '$.room_broadcast_only') IS NULL
          AND (? OR json_extract(content, '$.type')='text') ORDER BY seq LIMIT ?`,
          row.epoch, cursor, Number(Boolean(host.mediaDirectory)), limit);
    const next_cursor = rows.at(-1)?.seq ?? cursor;
    if (next_cursor > sub.issued) {
      if (routeKey) {
        run('UPDATE route_subscriptions SET issued=? WHERE host=? AND epoch=? AND route_key=?', next_cursor, host.id, row.epoch, routeKey);
      } else {
        run('UPDATE subscriptions SET issued=? WHERE host=? AND epoch=?', next_cursor, host.id, row.epoch);
      }
    }
    return { next_cursor, events: rows.map(item => {
      const { time_ms, attachments, preferred_name, route_key: _routeKey, room_id: _roomId, room_name: _roomName,
        room_broadcast_only: _rbo, ...content } = JSON.parse(item.content);
      return { event_id: item.id, account_id: row.id, conversation_id: row.conversation,
        message_id: item.upstream_id, time_ms, content, can_reply: Boolean(item.token), ...(preferred_name && { preferred_name }),
        ...(host.mediaDirectory && attachments?.length && {
          attachments: attachments.map(({ id, type, name }) => ({ attachment_id: id, type, name }))
        })
      };
    }) };
  }
  function checkContent(content, host) {
    if (content?.type === 'image' || content?.type === 'file') {
      if (!host.mediaDirectory) fail('media_not_enabled');
      if (!validFileName(content.name) || Object.keys(content).length !== 2) fail('invalid_media_name');
      return { type: content.type, name: content.name };
    }
    if (content?.type === 'text' && nonempty(content.text, 4000) &&
        Object.keys(content).length === 2) {
      // URL-shaped text must use the link variant so the origin policy applies.
      if (/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i.test(content.text)) fail('use_link_content');
      return { type: 'text', text: content.text };
    }
    if (content?.type !== 'link' || !nonempty(content.url, 2048) ||
        Object.keys(content).some(key => !['type', 'url', 'title'].includes(key)) ||
        (content.title !== undefined && (!nonempty(content.title, 160) || /[\r\n]|:\/\/|\bwww\./i.test(content.title)))) fail('invalid_content');
    let url;
    try { url = new URL(content.url); } catch { fail('invalid_content'); }
    if (url.protocol !== 'https:' || url.username || url.password || !host.origins.includes(url.origin)) fail('origin_denied');
    return { type: 'link', url: url.href, ...(content.title !== undefined && { title: content.title }) };
  }

  function answerCommand(row, eventId, command, text) {
    let answer;
    const name = preferredName(row.epoch);
    switch (command) {
      case 'preferred_name': {
        const next = preferredNameCommand(text.trim());
        run('INSERT INTO chat_preferences VALUES (?,?) ON CONFLICT(epoch) DO UPDATE SET preferred_name=excluded.preferred_name', row.epoch, next);
        answer = t('好的，以后就叫你「' + next + '」。', 'Got it. I’ll call you ' + next + '.');
        break;
      }
      case 'welcome':
        answer = [name ? t(name + '，你好！我是小桥。', 'Hi ' + name + ', I’m Xiaoqiao.')
          : t('你好，我是小桥。微信已经连上啦！', 'Hi, I’m Xiaoqiao. Your WeChat is connected!'),
        ...(!name ? [namePrompt(language)] : []), remarkTip(language)].join('\n');
        break;
      case 'sessions': {
        const { routes, active: current } = resolveActiveRoute(row.epoch, Date.now(), row.id);
        answer = routes.length
          ? [t('当前聊天线路', 'Chat routes'),
            ...routes.map((route, index) => (index + 1) + '. ' + route.label +
              (current?.route_key === route.route_key ? t('（当前）', ' (current)') : '')),
            t('回复「选 1」切换，「停掉 1」断开。', 'Reply “select 1” to switch or “stop 1” to disconnect.')].join('\n')
          : t('当前没有正在等待微信消息的窗口。请在想接续聊天的窗口启动微信等待。',
            'No window is waiting for WeChat. Start waiting in the chat you want to use.');
        break;
      }
      case 'select_session': {
        const choice = selectSessionCommand(text);
        const { routes, active: current } = resolveActiveRoute(row.epoch, Date.now(), row.id);
        if (!routes.length) {
          answer = t('当前没有正在等待微信消息的窗口。请在想接续聊天的窗口启动微信等待。',
            'No window is waiting for WeChat. Start waiting in the chat you want to use.');
          break;
        }
        let target;
        if (choice?.index) {
          target = routes[choice.index - 1];
        } else if (choice?.query) {
          const needle = choice.query.toLowerCase();
          target = routes.find(r => r.label.toLowerCase() === needle || r.route_key.toLowerCase() === needle)
            ?? routes.find(r => r.label.toLowerCase().includes(needle) || r.route_key.toLowerCase().includes(needle));
        }
        if (target) {
          setActiveRoute(row.epoch, target.route_key, target.label);
          answer = t('已切换到「' + target.label + '」，接下来发的消息会直接发给这个聊天。',
            'Switched to “' + target.label + '”. Your next messages will go to this chat.');
        } else {
          answer = [t('没有找到对应的聊天线路。当前可用线路：', 'No matching chat route. Available routes:'),
            ...routes.map((route, index) => (index + 1) + '. ' + route.label +
              (current?.route_key === route.route_key ? t('（当前）', ' (current)') : '')),
            t('回复「选 1」可切换到对应聊天。', 'Reply “select 1” to switch chats.')].join('\n');
        }
        break;
      }
      case 'disconnect_session': {
        const choice = disconnectSessionCommand(text);
        const { routes, active: current } = resolveActiveRoute(row.epoch, Date.now(), row.id);
        if (!routes.length) {
          answer = t('当前没有在线聊天线路可停掉。', 'No active chat routes to disconnect.');
          break;
        }
        let target;
        if (choice?.index) {
          target = routes[choice.index - 1];
        } else if (choice?.query) {
          const needle = choice.query.toLowerCase();
          target = routes.find(r => r.label.toLowerCase() === needle || r.route_key.toLowerCase() === needle)
            ?? routes.find(r => r.label.toLowerCase().includes(needle) || r.route_key.toLowerCase().includes(needle));
        }
        if (target) {
          if (target.room_id) {
            run('DELETE FROM room_members WHERE room_id=? AND account_id=?', target.room_id, row.id);
          }
          run('DELETE FROM chat_routes WHERE epoch=? AND route_key=?', row.epoch, target.route_key);
          run('DELETE FROM waiting_windows WHERE epoch=? AND route_key=?', row.epoch, target.route_key);
          run('DELETE FROM active_windows WHERE epoch=? AND route_key=?', row.epoch, target.route_key);
          const disconnectEvent = 'disconnect:' + row.epoch + ':' + target.route_key;
          disconnectedRoutes.set(disconnectEvent, Date.now() + 30_000);
          changes.emit(disconnectEvent);
          const remaining = resolveActiveRoute(row.epoch, Date.now(), row.id);
          answer = remaining.routes.length
            ? [t('已停掉线路「' + target.label + '」。当前在线线路：', 'Disconnected “' + target.label + '”. Active routes:'),
              ...remaining.routes.map((route, index) => (index + 1) + '. ' + route.label +
                (remaining.active?.route_key === route.route_key ? t('（当前）', ' (current)') : ''))].join('\n')
            : t('已停掉线路「' + target.label + '」。当前没有其他在线聊天线路。',
              'Disconnected “' + target.label + '”. No other active chat routes remain.');
        } else {
          answer = [t('没有找到要停掉的线路。当前在线线路：', 'No matching chat route to disconnect. Active routes:'),
            ...routes.map((route, index) => (index + 1) + '. ' + route.label +
              (current?.route_key === route.route_key ? t('（当前）', ' (current)') : '')),
            t('回复「停掉 1」可断开对应聊天。', 'Reply “stop 1” to disconnect a chat.')].join('\n');
        }
        break;
      }
      case 'create_room': {
        const parsed = createRoomCommand(text);
        const now = Date.now();
        const activeRoute = resolveActiveRoute(row.epoch, now, row.id).active;
        const existingRoom = activeRoute && roomByRouteKey(activeRoute.route_key);
        if (existingRoom) {
          answer = t('当前线路已经是房间「' + existingRoom.name + '」。可直接发「拉人 <称呼/账号>」添加成员。',
            'This route is already room “' + existingRoom.name + '”. Send “/invite <name>” to add members.');
          break;
        }
        const roomId = randomUUID();
        const routeKey = activeRoute?.route_key ?? ('room:' + roomId);
        const defaultName = activeRoute?.label?.split(' · ').at(-1)?.trim() || t('多人房间', 'Group room');
        const roomName = parsed?.name || defaultName;
        run('INSERT INTO rooms VALUES (?,?,?,?,?,?,?)', roomId, routeKey, roomName, row.id, 'mention', now, now);
        run('INSERT OR IGNORE INTO room_members VALUES (?,?,?,?)', roomId, row.id, 'owner', now);
        setActiveRoute(row.epoch, routeKey, roomDisplayLabel({ name: roomName }, 1), now);
        answer = t('已创建房间「' + roomName + '」（当前 1 人，默认 @小桥 唤醒 AI）。发「拉人 <称呼/账号>」邀请其他已绑定微信号加入。',
          'Created room “' + roomName + '” (1 member, @xiaoqiao wakes AI). Send “/invite <member>” to add bound accounts.');
        break;
      }
      case 'invite_member': {
        const parsed = inviteMemberCommand(text);
        const now = Date.now();
        const current = get('SELECT route_key FROM active_windows WHERE epoch=?', row.epoch);
        const room = current && roomByRouteKey(current.route_key);
        if (!room) {
          answer = t('请先进入一个房间或发「建房 <房间名>」，再使用「拉人」。', 'Enter or create a room first before inviting members.');
          break;
        }
        if (room.owner_account_id !== row.id) {
          answer = t('只有房主才能拉人进房。', 'Only the room owner can invite members.');
          break;
        }
        const targetAcc = findActiveAccount(parsed?.target);
        if (!targetAcc) {
          answer = t('没有找到已绑定的成员「' + (parsed?.target ?? '') + '」。发「成员」查看本机已绑定账号。',
            'No bound member matching “' + (parsed?.target ?? '') + '”. Send “/members” to list bound accounts.');
          break;
        }
        run('INSERT OR IGNORE INTO room_members VALUES (?,?,?,?)', room.room_id, targetAcc.id, 'member', now);
        run('UPDATE rooms SET updated_at=? WHERE room_id=?', now, room.room_id);
        const targetName = memberDisplayName(targetAcc);
        const ownerName = memberDisplayName(row);
        const canNotify = targetAcc.id !== row.id && Boolean(lastReplyableEvent(targetAcc.epoch));
        if (canNotify) {
          queueSystemText(targetAcc, 'room-invite-' + eventId + '-' + targetAcc.id,
            t('[' + ownerName + '] 邀请你加入房间「' + room.name + '」，回复「线路」再「选 序号」即可进入。',
              '[' + ownerName + '] invited you to room “' + room.name + '”. Send “/sessions” then “select <n>” to join.'));
        }
        const count = roomMembers(room.room_id).length;
        answer = canNotify || targetAcc.id === row.id
          ? t('已将「' + targetName + '」加入房间「' + room.name + '」（共 ' + count + ' 人），并已通知对方进房。',
            'Added “' + targetName + '” to room “' + room.name + '” (' + count + ' members) and sent an invite.')
          : t('已将「' + targetName + '」加入房间「' + room.name + '」（共 ' + count + ' 人）。对方尚未发过入站消息，需对方在微信先发任意一句话激活会话后才能收到广播。',
            'Added “' + targetName + '” to room “' + room.name + '” (' + count + ' members). They need to send any WeChat message first to activate delivery.');
        break;
      }
      case 'join_room': {
        const parsed = joinRoomCommand(text);
        const now = Date.now();
        const needle = parsed?.name?.toLowerCase();
        const allRooms = list('SELECT * FROM rooms ORDER BY updated_at DESC');
        const room = allRooms.find(r => r.name.toLowerCase() === needle)
          ?? allRooms.find(r => r.name.toLowerCase().includes(needle));
        if (!room) {
          answer = t('没有找到房间「' + (parsed?.name ?? '') + '」。', 'Room “' + (parsed?.name ?? '') + '” not found.');
          break;
        }
        run('INSERT OR IGNORE INTO room_members VALUES (?,?,?,?)', room.room_id, row.id, 'member', now);
        run('UPDATE rooms SET updated_at=? WHERE room_id=?', now, room.room_id);
        const count = roomMembers(room.room_id).length;
        setActiveRoute(row.epoch, room.route_key, roomDisplayLabel(room, count), now);
        answer = t('已加入并切换到房间「' + room.name + '」（共 ' + count + ' 人）。直接发消息自动同步房内成员，发「@小桥」唤醒 AI。',
          'Joined and switched to room “' + room.name + '” (' + count + ' members). Normal messages broadcast directly; mention @xiaoqiao to wake AI.');
        break;
      }
      case 'leave_room': {
        const current = get('SELECT route_key FROM active_windows WHERE epoch=?', row.epoch);
        const room = current && roomByRouteKey(current.route_key);
        if (!room || !isRoomMember(room.room_id, row.id)) {
          answer = t('你当前不在任何多人房间内。', 'You are not currently inside a room.');
          break;
        }
        run('DELETE FROM room_members WHERE room_id=? AND account_id=?', room.room_id, row.id);
        run('DELETE FROM active_windows WHERE epoch=? AND route_key=?', row.epoch, room.route_key);
        answer = t('已退出房间「' + room.name + '」，不再接收该房间广播。', 'Left room “' + room.name + '”.');
        break;
      }
      case 'rename_room': {
        const parsed = renameRoomCommand(text);
        const now = Date.now();
        const current = get('SELECT route_key FROM active_windows WHERE epoch=?', row.epoch);
        const room = current && roomByRouteKey(current.route_key);
        if (!room) {
          answer = t('你当前不在房间内，无法改房名。', 'Switch into a room first to rename it.');
          break;
        }
        if (room.owner_account_id !== row.id) {
          answer = t('只有房主才能修改房名。', 'Only the room owner can rename the room.');
          break;
        }
        run('UPDATE rooms SET name=?, updated_at=? WHERE room_id=?', parsed.name, now, room.room_id);
        const count = roomMembers(room.room_id).length;
        run('UPDATE active_windows SET label=?, updated_at=? WHERE route_key=?',
          roomDisplayLabel({ name: parsed.name }, count), now, room.route_key);
        answer = t('已将房间改名为「' + parsed.name + '」。', 'Renamed room to “' + parsed.name + '”.');
        break;
      }
      case 'dissolve_room': {
        const current = get('SELECT route_key FROM active_windows WHERE epoch=?', row.epoch);
        const room = current && roomByRouteKey(current.route_key);
        if (!room) {
          answer = t('你当前不在房间内。', 'You are not currently inside a room.');
          break;
        }
        if (room.owner_account_id !== row.id) {
          answer = t('只有房主才能解散房间。', 'Only the room owner can dissolve the room.');
          break;
        }
        run('DELETE FROM room_members WHERE room_id=?', room.room_id);
        run('DELETE FROM rooms WHERE room_id=?', room.room_id);
        run('DELETE FROM active_windows WHERE route_key=?', room.route_key);
        answer = t('已解散房间「' + room.name + '」，已恢复普通单人线路。', 'Dissolved room “' + room.name + '”.');
        break;
      }
      case 'members': {
        const current = get('SELECT route_key FROM active_windows WHERE epoch=?', row.epoch);
        const room = current && roomByRouteKey(current.route_key);
        if (room && isRoomMember(room.room_id, row.id)) {
          const members = roomMembers(room.room_id).map((m, idx) => {
            const acc = account(m.account_id);
            const label = acc ? memberDisplayName(acc) : m.account_id;
            const roleTag = m.role === 'owner' ? t('（房主）', ' (owner)') : '';
            const st = status.get(m.account_id) ?? 'offline';
            const ready = acc && lastReplyableEvent(acc.epoch) ? '' : t('·未激活', '·inactive');
            return (idx + 1) + '. ' + label + roleTag + ' [' + st + ready + ']';
          });
          answer = [t('房间「' + room.name + '」成员（' + members.length + '人）', 'Room “' + room.name + '” members (' + members.length + ')'),
            ...members].join('\n');
        } else {
          const all = list('SELECT * FROM accounts WHERE active=1 ORDER BY id');
          const lines = all.map((acc, idx) => {
            const label = memberDisplayName(acc);
            const st = status.get(acc.id) ?? 'offline';
            const cur = get('SELECT label FROM active_windows WHERE epoch=?', acc.epoch)?.label;
            return (idx + 1) + '. ' + label + ' (' + acc.id + ') [' + st + ']' + (cur ? ' · ' + cur : '');
          });
          answer = lines.length
            ? [t('本机已绑定成员', 'Bound members'), ...lines].join('\n')
            : t('当前没有已绑定的成员。', 'No bound members.');
        }
        break;
      }
      case 'help':
        answer = t('微信桥使用说明\n「线路」查看线路与房间，「选 1」切换，「停掉 1」断开。\n「建房 房名」「拉人 称呼」「进房 房名」「退房」「成员」管理多人房间，房内发「@小桥」唤醒 AI。\n「工作台」或「我的文件」打开对应入口。\n发「叫我小林」或「称呼 小林」设置称呼。',
          'Weixin Bridge guide\n“/sessions” lists routes & rooms; “select 1” switches; “stop 1” disconnects.\n“/room create <name>”, “/invite <name>”, “/join <name>”, “/leave”, “/members” manage rooms; mention @xiaoqiao to wake AI.\n“/workbench” and “/files” open your pages.\nReply “Call me Alex” to set your name.');
        break;
      default:
        if (workspaceEnabled) return;
        answer = t('当前未启用微信桥的工作台和文件发布服务。', 'The workspace and file publisher is unavailable.');
    }
    run('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)', randomUUID(), row.id, row.conversation, row.epoch,
      bindingHost, 'command-' + eventId, JSON.stringify({ type: 'text', text: answer }), eventId, 'queued');
  }

  return {
    close: () => db.close(),
    account,
    workspaceEvents(id, after = 0) {
      const row = account(id);
      if (!row?.active) return [];
      return list("SELECT seq,id,content FROM events WHERE epoch=? AND seq>? AND token<>'' ORDER BY seq LIMIT 100",
        row.epoch, after).map(event => {
        const { text = '', bridge_command } = JSON.parse(event.content);
        return { seq: event.seq, id: event.id, text, ...(bridge_command && { command: bridge_command }) };
      });
    },
    setStatus(id, state) {
      if (status.get(id) === state) return;
      status.set(id, state);
      changes.emit('account:' + id);
    },
    bindingWelcomeState(id) { return bindingWelcomeState(active(id).epoch); },
    bind(id, bot, peer, welcome, { resume = false, epoch = randomUUID(), welcomeOnFirstMessage = false } = {}) {
      if (!identifier(id) || !nonempty(bot, 512) || !nonempty(peer, 512)) fail('invalid_binding');
      const previous = account(id);
      if (resume && (!previous?.active || previous.peer !== peer)) fail('binding_account_mismatch');
      if (!resume && previous?.active) fail('already_bound');
      const content = welcome === undefined ? undefined : checkContent({ type: 'text', text: welcome }, {});
      const conversation = resume ? previous.conversation : randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try {
        run(`INSERT INTO accounts VALUES (?,?,?,?,?,1,'')
          ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,bot=excluded.bot,peer=excluded.peer,
          conversation=excluded.conversation,active=1,cursor=''`, id, epoch, bot, peer, conversation);
        if (content) {
          run('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,NULL,?,NULL)',
            randomUUID(), id, conversation, epoch, bindingHost,
            welcomeOnFirstMessage ? contextualWelcomeRequest : welcomeRequest, JSON.stringify(content), 'queued');
        }
        if (resume) run('INSERT INTO chat_preferences SELECT ?,preferred_name FROM chat_preferences WHERE epoch=?', epoch, previous.epoch);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      changes.emit('account:' + id);
    },
    revoke(id) {
      const row = account(id);
      if (!row?.active) return;
      run('UPDATE accounts SET active=0 WHERE id=?', id);
      status.delete(id);
      changes.emit('account:' + id);
    },
    commitBatch(id, expectedCursor, nextCursor, messages) {
      const row = active(id);
      if (row.cursor !== expectedCursor) fail('cursor_conflict');
      let inserted = false;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const message of messages) {
          if (message.peer !== row.peer) continue;
          const attachments = (message.attachments ?? []).map(attachment => ({ ...attachment, id: randomUUID() }));
          const text = nonempty(message.text, 16384);
          if (!nonempty(message.id, 512) || (!text && !attachments.length) ||
              typeof message.token !== 'string' || message.token.length > 4096 ||
              !number(message.time)) fail('invalid_upstream_message');
          const body = text ? { type: 'text', text: message.text } : { type: 'attachments' };
          const command = currentChat && message.token && !attachments.length && chatCommand(message.text);
          const name = currentChat && preferredName(row.epoch);
          const activeRoute = !command ? resolveActiveRoute(row.epoch, Date.now(), row.id).active : undefined;
          const targetRoute = activeRoute?.route_key;
          const activeRoom = !command && targetRoute ? roomByRouteKey(targetRoute) : undefined;
          const inRoom = Boolean(activeRoom && isRoomMember(activeRoom.room_id, row.id));
          const wakeAi = !inRoom || activeRoom.ai_mode === 'always' || aiMentioned(message.text);
          const eventId = randomUUID();
          const result = run('INSERT OR IGNORE INTO events (id,epoch,upstream_id,content,token) VALUES (?,?,?,?,?)',
            eventId, row.epoch, message.id, JSON.stringify({
              ...body, time_ms: message.time, ...(attachments.length && { attachments }),
              ...(command && { bridge_command: command }), ...(name && { preferred_name: name }),
              ...(targetRoute && { route_key: targetRoute }),
              ...(inRoom && { room_id: activeRoom.room_id, room_name: activeRoom.name }),
              ...(inRoom && !wakeAi && { room_broadcast_only: true })
            }), message.token);
          if (result.changes) {
            if (command) {
              answerCommand(row, eventId, command, message.text);
            } else if (inRoom && !text && attachments.length) {
              // Media is fetched asynchronously by relayRoomMedia(); announce it locally right away.
              const senderLabel = memberDisplayName(row);
              for (const peerAcc of roomPeers(activeRoom, row.id)) {
                queueSystemText(peerAcc, 'room-media-note-' + eventId + '-' + peerAcc.id,
                  t('[' + senderLabel + '] 发来 ' + attachments.length + ' 个图片/文件：', '[' + senderLabel + '] sent ' + attachments.length + ' image/file(s):'));
              }
            } else if (inRoom && text) {
              // Zero-quota local broadcast to other members focused on the same room.
              const senderLabel = memberDisplayName(row);
              const relayBody = '[' + senderLabel + ']：' + message.text;
              for (const member of roomMembers(activeRoom.room_id)) {
                if (member.account_id === row.id) continue;
                const peerAcc = account(member.account_id);
                if (!peerAcc?.active) continue;
                const peerFocus = get('SELECT route_key FROM active_windows WHERE epoch=?', peerAcc.epoch)?.route_key;
                if (peerFocus !== activeRoom.route_key) continue;
                queueSystemText(peerAcc, 'room-msg-' + eventId + '-' + peerAcc.id, relayBody);
              }
            }
            inserted = true;
          }
        }
        if (nextCursor) run('UPDATE accounts SET cursor=? WHERE id=?', nextCursor, id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      if (inserted) changes.emit('account:' + id);
    },
    // Zero-quota media relay: download room members' images/files and forward them to the other members.
    async relayRoomMedia(id) {
      const row = account(id);
      if (!row?.active) return 0;
      db.exec('CREATE TABLE IF NOT EXISTS room_media_relayed (event_id TEXT PRIMARY KEY)');
      const pending = list("SELECT id, content FROM events WHERE epoch=? AND json_extract(content,'$.room_id') IS NOT NULL AND json_extract(content,'$.attachments') IS NOT NULL AND id NOT IN (SELECT event_id FROM room_media_relayed) ORDER BY seq LIMIT 20", row.epoch);
      let sent = 0;
      for (const item of pending) {
        const meta = JSON.parse(item.content);
        const room = roomById(meta.room_id);
        run('INSERT OR IGNORE INTO room_media_relayed VALUES (?)', item.id);
        if (!room) continue;
        for (const attachment of meta.attachments ?? []) {
          let data;
          try { data = await fetchAttachment(attachment); } catch { continue; }
          const name = attachment.type === 'image' ? 'image' + imageSuffix(data) : attachment.name;
          if (!validFileName(name)) continue;
          for (const peerAcc of roomPeers(room, row.id)) {
            if (queueSystemMedia(peerAcc, 'room-media-' + item.id + '-' + attachment.id + '-' + peerAcc.id,
              { type: attachment.type === 'image' ? 'image' : 'file', name }, data)) sent++;
          }
        }
      }
      return sent;
    },
    async waitForEvents(host, args, signal) {
      const { account_id: id, wait_ms } = args;
      const initial = authorized(host, id);
      const { key: routeKey, label: routeLabel } = routeOf(args);
      const disconnectEvent = routeKey ? 'disconnect:' + initial.epoch + ':' + routeKey : '';
      if (disconnectEvent) {
        const until = disconnectedRoutes.get(disconnectEvent);
        if (until && until > Date.now()) {
          disconnectedRoutes.delete(disconnectEvent);
          fail('route_disconnected');
        }
        if (until) disconnectedRoutes.delete(disconnectEvent);
      }
      const key = JSON.stringify([host.id, id, routeKey]);
      if (waiting.has(key)) fail('event_wait_in_progress');
      waiting.add(key);
      const now = Date.now();
      if (routeKey) registerRoute(host.id, initial.epoch, routeKey, routeLabel, now + wait_ms + routeGraceMs, now);
      const timeout = AbortSignal.timeout(wait_ms);
      const routeStop = new AbortController();
      const onDisconnect = () => routeStop.abort();
      if (disconnectEvent) changes.once(disconnectEvent, onDisconnect);
      const lifetime = AbortSignal.any([timeout, signal, routeStop.signal]);
      let visible = false;
      const expiresAt = now + wait_ms;
      try {
        while (true) {
          if (routeStop.signal.aborted) {
            disconnectedRoutes.delete(disconnectEvent);
            fail('route_disconnected');
          }
          signal.throwIfAborted();
          const row = authorized(host, id);
          if (row.epoch !== initial.epoch) fail('binding_changed');
          const result = readEvents(host, row, args);
          if (result.events.length || timeout.aborted) return result;
          if (status.get(id) === 'expired') fail('wechat_authorization_expired');
          if (!visible && routeKey) {
            run('INSERT OR REPLACE INTO waiting_windows VALUES (?,?,?,?,?)', host.id, row.epoch, routeKey, routeLabel, expiresAt);
            visible = true;
          }
          try { await once(changes, 'account:' + id, { signal: lifetime }); }
          catch (error) {
            if (routeStop.signal.aborted) {
              disconnectedRoutes.delete(disconnectEvent);
              fail('route_disconnected');
            }
            if (!lifetime.aborted) throw error;
          }
        }
      } finally {
        if (disconnectEvent) changes.off(disconnectEvent, onDisconnect);
        waiting.delete(key);
        if (visible) run('DELETE FROM waiting_windows WHERE host=? AND epoch=? AND route_key=?', host.id, initial.epoch, routeKey);
        if (routeKey) {
          if (signal.aborted || routeStop.signal.aborted) {
            run('DELETE FROM chat_routes WHERE host=? AND epoch=? AND route_key=?', host.id, initial.epoch, routeKey);
            const stillAlive = get('SELECT 1 FROM chat_routes WHERE epoch=? AND route_key=? AND expires_at>?',
              initial.epoch, routeKey, Date.now());
            if (!stillAlive) run('DELETE FROM active_windows WHERE epoch=? AND route_key=?', initial.epoch, routeKey);
          } else {
            const end = Date.now();
            run('UPDATE chat_routes SET last_seen_at=?, expires_at=max(expires_at, ?) WHERE host=? AND epoch=? AND route_key=?',
              end, end + routeGraceMs, host.id, initial.epoch, routeKey);
          }
        }
      }
    },
    invoke(host, name, args) {
      if (name === 'weixin_channel_status') {
        const media = host.mediaDirectory ? ['image', 'file'] : [];
        return { accounts: host.accounts.map(id => {
          const row = account(id);
          const welcome = row?.active ? bindingWelcomeState(row.epoch) : undefined;
          return { account_id: id, state: row?.active ? status.get(id) ?? 'offline' : 'unbound',
            ...(row?.active && { conversation_id: row.conversation }), ...(welcome && { welcome_state: welcome }) };
        }), receive_types: ['text', ...media], send_types: ['text', 'link', ...media], link_format: 'text' };
      }
      const row = authorized(host, args.account_id);
      if (name === 'weixin_download_attachment') {
        if (!host.mediaDirectory) fail('media_not_enabled');
        const entry = event(args.event_id, row.epoch);
        const attachment = entry && JSON.parse(entry.content).attachments?.find(a => a.id === args.attachment_id);
        if (!attachment) fail('not_found');
        return exportMedia(host.mediaDirectory, attachment, fetchAttachment)
          .then(download => ({ ...download, attachment_id: attachment.id, type: attachment.type }))
          .catch(() => fail('attachment_download_failed'));
      }
      if (name === 'weixin_read_events') {
        return readEvents(host, row, args);
      }
      if (name === 'weixin_ack_events') {
        if (!number(args.cursor)) fail('invalid_cursor');
        const { key: routeKey } = routeOf(args);
        if (routeKey) {
          const sub = routeSubscription(host.id, row.epoch, routeKey);
          if (args.cursor > sub.issued) fail('invalid_cursor');
          run('UPDATE route_subscriptions SET ack=max(ack,?) WHERE host=? AND epoch=? AND route_key=?',
            args.cursor, host.id, row.epoch, routeKey);
          return { cursor: Math.max(args.cursor, sub.ack) };
        }
        const sub = subscription(host.id, row.epoch);
        const targetEvent = get('SELECT content FROM events WHERE epoch=? AND seq=?', row.epoch, args.cursor);
        const eventRoute = targetEvent ? JSON.parse(targetEvent.content).route_key : undefined;
        const routeSub = eventRoute
          ? get('SELECT ack,issued FROM route_subscriptions WHERE host=? AND epoch=? AND route_key=?', host.id, row.epoch, eventRoute)
          : undefined;
        const validDefault = args.cursor <= sub.issued;
        const validRoute = Boolean(routeSub && args.cursor <= routeSub.issued);
        if (!validDefault && !validRoute) fail('invalid_cursor');
        if (validDefault) run('UPDATE subscriptions SET ack=max(ack,?) WHERE host=? AND epoch=?', args.cursor, host.id, row.epoch);
        if (validRoute) {
          run('UPDATE route_subscriptions SET ack=max(ack,?) WHERE host=? AND epoch=? AND route_key=?',
            args.cursor, host.id, row.epoch, eventRoute);
        }
        return { cursor: Math.max(args.cursor, validRoute ? routeSub.ack : sub.ack) };
      }
      if (name === 'weixin_delivery_status') {
        const delivery = get('SELECT * FROM deliveries WHERE epoch=? AND host=? AND delivery_id=?', row.epoch, host.id, args.delivery_id);
        if (!delivery) fail('not_found');
        return publicDelivery(delivery);
      }
      if (name !== 'weixin_send_message') fail('unknown_tool');
      if (args.conversation_id !== row.conversation || !identifier(args.request_id)) fail('not_found');
      const content = checkContent(args.content, host);
      const body = JSON.stringify(content);
      const reply = args.reply_to ?? null;
      const prior = get('SELECT * FROM deliveries WHERE epoch=? AND host=? AND request_id=?', row.epoch, host.id, args.request_id);
      if (prior) {
        if (prior.body !== body || prior.reply !== reply) fail('conflict');
        return publicDelivery(prior);
      }
      if (!reply && !host.allowProactive) fail('reply_required');
      const target = reply ? event(reply, row.epoch) : get(
        "SELECT * FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1", row.epoch);
      if (!target?.token) fail('no_reply_context');
      const delivery_id = randomUUID();
      let data;
      if (content.name) {
        try { data = snapshotMedia(host.mediaDirectory, content.name); }
        catch { fail('attachment_unavailable'); }
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        run('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)', delivery_id, row.id, row.conversation,
          row.epoch, host.id, args.request_id, body, reply, 'queued');
        if (data) run('INSERT INTO delivery_files VALUES (?,?)', delivery_id, data);
        // When AI replies to a room event, automatically fan out the reply to other active room members.
        const targetMeta = target?.content ? JSON.parse(target.content) : undefined;
        if (targetMeta?.room_id && (content.type === 'text' || (data && (content.type === 'image' || content.type === 'file')))) {
          const room = roomById(targetMeta.room_id);
          if (room) {
            for (const peerAcc of roomPeers(room, row.id)) {
              if (content.type === 'text') queueSystemText(peerAcc, 'room-ai-' + delivery_id + '-' + peerAcc.id, content.text);
              else queueSystemMedia(peerAcc, 'room-ai-' + delivery_id + '-' + peerAcc.id, content, data);
            }
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return publicDelivery({ delivery_id, account_id: row.id, conversation_id: row.conversation, request_id: args.request_id, state: 'queued' });
    },
    async drain(id, transport, grants, signal) {
      const row = active(id);
      const messages = list("SELECT * FROM deliveries WHERE epoch=? AND (state='queued' OR (state='unknown' AND reconciliation IS NULL)) ORDER BY rowid", row.epoch);
      for (const item of messages) {
        if (signal?.aborted) break;
        const save = (state, reconciliation = null) => {
          run('UPDATE deliveries SET state=?,reconciliation=? WHERE delivery_id=?', state, reconciliation, item.delivery_id);
          if (state !== 'queued' && state !== 'sending') run('DELETE FROM delivery_files WHERE delivery_id=?', item.delivery_id);
        };
        if (item.state === 'unknown') {
          if (!transport.lookup) { save('unknown', 'unsupported'); continue; }
          try {
            const state = await transport.lookup(item.delivery_id);
            if (state === 'accepted' || state === 'failed') save(state, 'confirmed');
            else save('unknown', 'unverified');
          } catch { /* Keep eligible for reconciliation on the next pass. */ }
          continue;
        }
        const isBindingWelcome = item.host === bindingHost;
        const host = grants.get(item.host);
        if (!isBindingWelcome && (!host?.accounts.includes(id) || (!item.reply && !host.allowProactive))) {
          save('failed'); continue;
        }
        const content = JSON.parse(item.body);
        try { checkContent(content, host ?? (isBindingWelcome ? { mediaDirectory: 'bridge', origins: [] } : {})); } catch { save('failed'); continue; }
        const waitsForFirstMessage = isBindingWelcome && item.request_id === contextualWelcomeRequest;
        const target = waitsForFirstMessage
          ? get("SELECT token FROM events WHERE epoch=? AND token<>'' ORDER BY seq LIMIT 1", row.epoch)
          : item.reply ? event(item.reply, row.epoch) : isBindingWelcome ? undefined : get(
            "SELECT * FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1", row.epoch);
        if (waitsForFirstMessage && !target) continue;
        if ((!isBindingWelcome || item.reply) && !target?.token) { save('expired'); continue; }
        const body = content.type === 'text' ? content.text : [content.title, content.url].filter(Boolean).join('\n');
        let attachment;
        if (content.name) {
          const file = get('SELECT data FROM delivery_files WHERE delivery_id=?', item.delivery_id);
          if (!file) { save('failed'); continue; }
          attachment = { type: content.type, name: content.name, data: Buffer.from(file.data) };
        }
        save('sending');
        try {
          const state = await transport.send({ id: item.delivery_id, peer: row.peer, token: target?.token, body,
            ...(attachment && { attachment }) });
          save(['accepted', 'failed', 'expired', 'queued'].includes(state) ? state : 'unknown');
          if (state === 'expired') break;
        } catch { save('unknown'); }
      }
    }
  };
}
