import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export class RequestError extends Error {
  constructor(code) { super(code); }
}
const fail = code => { throw new RequestError(code); };
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const nonempty = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
const number = value => Number.isSafeInteger(value) && value >= 0;
const publicDelivery = ({ delivery_id, account_id, conversation_id, request_id, state, reconciliation }) =>
  ({ delivery_id, account_id, conversation_id, request_id, state, ...(reconciliation && { reconciliation }) });

export function openChannel(file) {
  const db = new DatabaseSync(file);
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
    CREATE TABLE IF NOT EXISTS subscriptions (
      host TEXT NOT NULL, epoch TEXT NOT NULL, ack INTEGER NOT NULL, issued INTEGER NOT NULL,
      PRIMARY KEY(host,epoch)
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      delivery_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      epoch TEXT NOT NULL, host TEXT NOT NULL, request_id TEXT NOT NULL, body TEXT NOT NULL,
      reply TEXT, state TEXT NOT NULL, reconciliation TEXT,
      UNIQUE(epoch,host,request_id)
    );
    UPDATE deliveries SET state='unknown' WHERE state='sending';
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const list = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const status = new Map();
  const account = id => get('SELECT * FROM accounts WHERE id=?', id);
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
  function event(id, epoch) {
    return get('SELECT * FROM events WHERE id=? AND epoch=?', id, epoch);
  }
  function checkContent(content, origins) {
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
    if (url.protocol !== 'https:' || url.username || url.password || !origins.includes(url.origin)) fail('origin_denied');
    return { type: 'link', url: url.href, ...(content.title !== undefined && { title: content.title }) };
  }

  return {
    close: () => db.close(),
    account,
    setStatus: (id, state) => status.set(id, state),
    bind(id, bot, peer) {
      if (!identifier(id) || !nonempty(bot, 512) || !nonempty(peer, 512)) fail('invalid_binding');
      if (account(id)?.active) fail('already_bound');
      run(`INSERT INTO accounts VALUES (?,?,?,?,?,1,'')
        ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,bot=excluded.bot,peer=excluded.peer,
        conversation=excluded.conversation,active=1,cursor=''`, id, randomUUID(), bot, peer, randomUUID());
    },
    revoke(id) {
      const row = account(id);
      if (!row?.active) return;
      run('UPDATE accounts SET active=0 WHERE id=?', id);
      status.delete(id);
    },
    commitBatch(id, expectedCursor, nextCursor, messages) {
      const row = active(id);
      if (row.cursor !== expectedCursor) fail('cursor_conflict');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const message of messages) {
          if (message.peer !== row.peer) continue;
          if (!nonempty(message.id, 512) || !nonempty(message.text, 16384) ||
              typeof message.token !== 'string' || message.token.length > 4096 ||
              !number(message.time)) fail('invalid_upstream_message');
          run('INSERT OR IGNORE INTO events (id,epoch,upstream_id,content,token) VALUES (?,?,?,?,?)',
            randomUUID(), row.epoch, message.id, JSON.stringify({ type: 'text', text: message.text, time_ms: message.time }), message.token);
        }
        if (nextCursor) run('UPDATE accounts SET cursor=? WHERE id=?', nextCursor, id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    invoke(host, name, args) {
      if (name === 'weixin_channel_status') {
        return { accounts: host.accounts.map(id => {
          const row = account(id);
          return { account_id: id, state: row?.active ? status.get(id) ?? 'offline' : 'unbound',
            ...(row?.active && { conversation_id: row.conversation }) };
        }), receive_types: ['text'], send_types: ['text', 'link'], link_format: 'text' };
      }
      const row = authorized(host, args.account_id);
      if (name === 'weixin_read_events') {
        const sub = subscription(host.id, row.epoch);
        const cursor = args.cursor ?? sub.ack;
        const limit = args.limit ?? 20;
        if (!number(cursor) || cursor > sub.issued || !number(limit) || limit < 1 || limit > 100) fail('invalid_cursor');
        const rows = list('SELECT * FROM events WHERE epoch=? AND seq>? ORDER BY seq LIMIT ?', row.epoch, cursor, limit);
        const next_cursor = rows.at(-1)?.seq ?? cursor;
        run('UPDATE subscriptions SET issued=max(issued,?) WHERE host=? AND epoch=?', next_cursor, host.id, row.epoch);
        return { next_cursor, events: rows.map(item => {
          const { time_ms, ...content } = JSON.parse(item.content);
          return { event_id: item.id, account_id: row.id, conversation_id: row.conversation,
            message_id: item.upstream_id, time_ms, content, can_reply: Boolean(item.token) };
        }) };
      }
      if (name === 'weixin_ack_events') {
        const sub = subscription(host.id, row.epoch);
        if (!number(args.cursor) || args.cursor > sub.issued) fail('invalid_cursor');
        run('UPDATE subscriptions SET ack=max(ack,?) WHERE host=? AND epoch=?', args.cursor, host.id, row.epoch);
        return { cursor: Math.max(args.cursor, sub.ack) };
      }
      if (name === 'weixin_delivery_status') {
        const delivery = get('SELECT * FROM deliveries WHERE epoch=? AND host=? AND delivery_id=?', row.epoch, host.id, args.delivery_id);
        if (!delivery) fail('not_found');
        return publicDelivery(delivery);
      }
      if (name !== 'weixin_send_message') fail('unknown_tool');
      if (args.conversation_id !== row.conversation || !identifier(args.request_id)) fail('not_found');
      const body = JSON.stringify(checkContent(args.content, host.origins));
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
      run('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)', delivery_id, row.id, row.conversation,
        row.epoch, host.id, args.request_id, body, reply, 'queued');
      return publicDelivery({ delivery_id, account_id: row.id, conversation_id: row.conversation, request_id: args.request_id, state: 'queued' });
    },
    async drain(id, transport, grants, signal) {
      const row = active(id);
      const messages = list("SELECT * FROM deliveries WHERE epoch=? AND (state='queued' OR (state='unknown' AND reconciliation IS NULL)) ORDER BY rowid", row.epoch);
      for (const item of messages) {
        if (signal?.aborted) break;
        const save = (state, reconciliation = null) => run(
          'UPDATE deliveries SET state=?,reconciliation=? WHERE delivery_id=?', state, reconciliation, item.delivery_id);
        if (item.state === 'unknown') {
          if (!transport.lookup) { save('unknown', 'unsupported'); continue; }
          try {
            const state = await transport.lookup(item.delivery_id);
            if (state === 'accepted' || state === 'failed') save(state, 'confirmed');
            else save('unknown', 'unverified');
          } catch { /* Keep eligible for reconciliation on the next pass. */ }
          continue;
        }
        const host = grants.get(item.host);
        if (!host?.accounts.includes(id) || (!item.reply && !host.allowProactive)) { save('failed'); continue; }
        const content = JSON.parse(item.body);
        try { checkContent(content, host.origins); } catch { save('failed'); continue; }
        const target = item.reply ? event(item.reply, row.epoch) : get(
          "SELECT * FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1", row.epoch);
        if (!target?.token) { save('expired'); continue; }
        const body = content.type === 'text' ? content.text : [content.title, content.url].filter(Boolean).join('\n');
        save('sending');
        try {
          const state = await transport.send({ id: item.delivery_id, peer: row.peer, token: target.token, body });
          save(['accepted', 'failed', 'expired'].includes(state) ? state : 'unknown');
          if (state === 'expired') break;
        } catch { save('unknown'); }
      }
    }
  };
}
