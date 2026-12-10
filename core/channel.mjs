import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { exportMedia, fetchMedia, snapshotMedia, validFileName } from './media.mjs';
import { chatCommand, disconnectSessionCommand, namePrompt, preferredNameCommand, remarkTip, selectSessionCommand } from './chat-commands.mjs';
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
  function listActiveRoutes(epoch, now = Date.now()) {
    return list(
      'SELECT route_key, label, MAX(last_seen_at) AS last_seen_at FROM chat_routes WHERE epoch=? AND expires_at>? GROUP BY route_key ORDER BY label, route_key LIMIT 20',
      epoch, now
    ).filter(({ label }) => safeLabel(label));
  }
  function setActiveRoute(epoch, routeKey, label, now = Date.now()) {
    run(`INSERT INTO active_windows VALUES (?,?,?,?)
      ON CONFLICT(epoch) DO UPDATE SET route_key=excluded.route_key, label=excluded.label, updated_at=excluded.updated_at`,
      epoch, routeKey, label, now);
  }
  function resolveActiveRoute(epoch, now = Date.now()) {
    const routes = listActiveRoutes(epoch, now);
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
        AND (json_extract(content, '$.route_key') IS NULL OR json_extract(content, '$.route_key')=?)
        AND (? OR json_extract(content, '$.type')='text') ORDER BY seq LIMIT ?`,
        row.epoch, cursor, routeKey, Number(Boolean(host.mediaDirectory)), limit)
      : currentChat
        ? list(`SELECT * FROM events WHERE epoch=? AND seq>? AND json_extract(content, '$.bridge_command') IS NULL
          AND json_extract(content, '$.route_key') IS NULL
          AND (? OR json_extract(content, '$.type')='text') ORDER BY seq LIMIT ?`,
          row.epoch, cursor, Number(Boolean(host.mediaDirectory)), limit)
        : list(`SELECT * FROM events WHERE epoch=? AND seq>? AND json_extract(content, '$.bridge_command') IS NULL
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
      const { time_ms, attachments, preferred_name, route_key: _routeKey, ...content } = JSON.parse(item.content);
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
        const { routes, active: current } = resolveActiveRoute(row.epoch);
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
        const { routes, active: current } = resolveActiveRoute(row.epoch);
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
        const { routes, active: current } = resolveActiveRoute(row.epoch);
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
          run('DELETE FROM chat_routes WHERE epoch=? AND route_key=?', row.epoch, target.route_key);
          run('DELETE FROM waiting_windows WHERE epoch=? AND route_key=?', row.epoch, target.route_key);
          run('DELETE FROM active_windows WHERE epoch=? AND route_key=?', row.epoch, target.route_key);
          const disconnectEvent = 'disconnect:' + row.epoch + ':' + target.route_key;
          disconnectedRoutes.set(disconnectEvent, Date.now() + 30_000);
          changes.emit(disconnectEvent);
          const remaining = resolveActiveRoute(row.epoch);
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
      case 'help':
        answer = t('微信桥使用说明\n「线路」查看聊天线路，「选 1」切换，「停掉 1」断开。\n「工作台」或「我的文件」打开对应入口。\n「欢迎语」重看欢迎语。\n发「叫我小林」可以设置或更改称呼。',
          'Weixin Bridge guide\n“/sessions” lists chat routes; “select 1” switches; “stop 1” disconnects.\n“/workbench” and “/files” open your pages.\n“/welcome” shows the greeting.\nReply “Call me Alex” to set or change your name.');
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
          const targetRoute = !command ? resolveActiveRoute(row.epoch).active?.route_key : undefined;
          const eventId = randomUUID();
          const result = run('INSERT OR IGNORE INTO events (id,epoch,upstream_id,content,token) VALUES (?,?,?,?,?)',
            eventId, row.epoch, message.id, JSON.stringify({
              ...body, time_ms: message.time, ...(attachments.length && { attachments }),
              ...(command && { bridge_command: command }), ...(name && { preferred_name: name }),
              ...(targetRoute && { route_key: targetRoute })
            }), message.token);
          if (result.changes) {
            if (command) answerCommand(row, eventId, command, message.text);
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
        try { checkContent(content, host ?? {}); } catch { save('failed'); continue; }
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
