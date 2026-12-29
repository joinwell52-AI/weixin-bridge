import {usesSnapshot,stage,attach} from './queue-objects.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { snapshotMedia } from './media.mjs';
import {
  notificationPolicy,
  notificationSource,
  notificationError,
  personalContext,
} from './notifications.mjs';
import { taskPolicy } from './task-ledger.mjs';

export const historySchema = `
 CREATE TABLE IF NOT EXISTS delivery_lookup(id TEXT PRIMARY KEY, tries INTEGER NOT NULL, due INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS delivery_history(
  id TEXT PRIMARY KEY, root TEXT NOT NULL, parent TEXT UNIQUE, confirmation TEXT,
  requested INTEGER NOT NULL, source TEXT NOT NULL, digest TEXT, archive TEXT,
  UNIQUE(root,confirmation));
 CREATE INDEX IF NOT EXISTS delivery_history_root ON delivery_history(root);
`;
const hash = (data) => createHash('sha256').update(data).digest('hex');

export function deliveryHistory({
  db,
  get,
  run,
  list,
  fail,
  checkContent,
  wakeDelivery,
  identifier,
  event,
  t,
  isExpired,
  readOutput,
}) {
  const info = (id) => get('SELECT * FROM delivery_history WHERE id=?', id);
  function record(id, source, data, snapshotDigest) {
    run(
      'INSERT INTO delivery_history VALUES(?,?,NULL,NULL,?,?,?,NULL)',
      id,
      id,
      Date.now(),
      source,
      data ? hash(data) : snapshotDigest || null,
    );
  }
  function describe(d) {
    const m = info(d.delivery_id);
    const result = {};
    if (d.state === 'unknown')
      result.warning = t(
        '微信未确认投递结果，可能已经收到。补发可能重复，请先检查微信和「我的文件」。',
        'Delivery unconfirmed. Check WeChat and My files first. Resending may cause duplicates.',
      );
    if (!m) return result;
    const root = info(m.root);
    if (root?.archive) result.my_files = root.archive;
    if (m.parent)
      Object.assign(result, {
        resend_of: m.parent,
        original_delivery_id: m.root,
        confirmation_id: m.confirmation,
        requested_at: m.requested,
        source: m.source,
      });
    const attempts = list(
      `SELECT d.delivery_id,d.state,h.parent,h.requested,h.source FROM delivery_history h JOIN deliveries d ON d.delivery_id=h.id
      WHERE h.root=? AND d.epoch=? AND d.host=? AND d.conversation_id=? ORDER BY h.rowid`,
      m.root,
      d.epoch,
      d.host,
      d.conversation_id,
    );
    if (attempts.length > 1)
      result.attempts = attempts.map((a) => ({
        delivery_id: a.delivery_id,
        state: a.state,
        source: a.source,
        requested_at: a.requested,
        ...(a.parent && { resend_of: a.parent }),
      }));
    return result;
  }
  function check(row, host, original) {
    if (
      !host?.accounts.includes(row.id) ||
      isExpired(row.id) ||
      !original ||
      original.host !== host.id ||
      original.epoch !== row.epoch ||
      original.conversation_id !== row.conversation ||
      original.account_id !== row.id
    )
      fail('not_found');
    const content = checkContent(JSON.parse(original.body), host, row.epoch);
    if (original.reply) {
      const target = event(original.reply, row.epoch);
      if (!target?.token) fail('no_reply_context');
      const meta = JSON.parse(target.content);
      if (
        meta.room_id ||
        meta.delegated_room ||
        get('SELECT 1 FROM room_reply_deliveries WHERE delivery_id=?', original.delivery_id)
      )
        fail('room_resend_unsupported');
      if (
        meta.route_key &&
        !get('SELECT 1 FROM personal_routes WHERE route_key=? AND account_id=?', meta.route_key, row.id)
      )
        fail('route_disconnected');
    } else {
      const n = get(
        'SELECT kind,route FROM notification_kinds JOIN notification_sources USING(delivery_id) WHERE delivery_id=?',
        original.delivery_id,
      );
      if (!n || n.kind === 'approval' || (n.route && !notificationSource(db, row, n.route)))
        fail('notification_route_unavailable');
      const job = taskPolicy(db, host, row, original.request_id, true);
      if (info(original.delivery_id)?.source === 'task' && !job) fail('task_revoked');
      const error = notificationError(job || notificationPolicy(db, host, row), n.kind, content.type);
      if (error) fail(error);
      if (!get(personalContext, row.epoch)) fail('no_reply_context');
      return { content, job };
    }
    return { content };
  }
  function bytes(row, host, root, content) {
    if (!content.name) return;
    if (!root?.digest) fail('attachment_unavailable');
    let data;
    try {
      if (root.source === 'mcp') data = snapshotMedia(host.mediaDirectory, content.name);
      else if (root.archive)
        data = readOutput?.({ account: row.id, epoch: row.epoch, id: root.id, name: content.name });
    } catch {
      fail('attachment_unavailable');
    }
    if (!Buffer.isBuffer(data) || hash(data) !== root.digest) fail('attachment_unavailable');
    return data;
  }
  function validateQueued(row, host, item) {
    const m = info(item.delivery_id);
    if (!m?.parent) return;
    const original = get('SELECT * FROM deliveries WHERE delivery_id=?', m.root);
    const { content, job } = check(row, host, original);
    const retry = job && get('SELECT tries,due FROM snapshot_retries WHERE delivery=?', item.delivery_id);
    if (retry && retry.due > Date.now()) return { job, retry: { ...retry, waiting: true } };
    bytes(row, host, info(m.root), content);
    return { job, retry };
  }
  function resend(row, host, args, source = 'mcp') {
    if (
      !identifier(args.confirmation_id) ||
      !identifier(args.resend_of) ||
      args.conversation_id !== row.conversation
    )
      fail('invalid_arguments');
    db.exec('SAVEPOINT delivery_retry');
    let result;
    try {
      const parent = get(
        'SELECT * FROM deliveries WHERE delivery_id=? AND host=? AND epoch=? AND conversation_id=?',
        args.resend_of,
        host.id,
        row.epoch,
        row.conversation,
      );
      if (!parent) fail('not_found');
      const m = info(parent.delivery_id);
      if (!m) fail('legacy_delivery_unavailable');
      const original = get('SELECT * FROM deliveries WHERE delivery_id=?', m.root);
      const { content } = check(row, host, original);
      const prior = get(
        'SELECT d.*,h.parent FROM delivery_history h JOIN deliveries d ON d.delivery_id=h.id WHERE h.root=? AND h.confirmation=?',
        m.root,
        args.confirmation_id,
      );
      if (prior && prior.parent !== parent.delivery_id) fail('conflict');
      if (prior) result = prior;
      else {
        if (!['unknown', 'accepted', 'failed'].includes(parent.state)) fail('delivery_not_ready');
        if (get('SELECT 1 FROM delivery_history WHERE parent=?', parent.delivery_id))
          fail('check_latest_delivery');
        const data = bytes(row, host, info(m.root), content);
        let snapshot;
        if(data && info(m.root).source==='task' && usesSnapshot(data.length)){
          try{snapshot=stage(db,{account:row.id,epoch:row.epoch,host:host.id},content.name,data)}
          catch{fail('attachment_unavailable')}
        }
        const id = randomUUID(),
          request = randomUUID();
        run('DELETE FROM delivery_lookup WHERE id=?', parent.delivery_id);
        run(
          "INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,'queued',NULL)",
          id,
          row.id,
          row.conversation,
          row.epoch,
          host.id,
          request,
          parent.body,
          parent.reply,
        );
        run(
          'INSERT INTO delivery_history VALUES(?,?,?,?,?,?,NULL,NULL)',
          id,
          m.root,
          parent.delivery_id,
          args.confirmation_id,
          Date.now(),
          source,
        );
        if(snapshot){
          try{attach(db,snapshot,null,id)}catch{fail('attachment_unavailable')}
        }else if (data) run('INSERT INTO delivery_files VALUES (?,?)', id, data);
        if (!original.reply) {
          run(
            'INSERT INTO notification_kinds SELECT ?,kind FROM notification_kinds WHERE delivery_id=?',
            id,
            m.root,
          );
          run(
            'INSERT INTO notification_sources SELECT ?,route,label,? FROM notification_sources WHERE delivery_id=?',
            id,
            Date.now(),
            m.root,
          );
        }
        result = get('SELECT * FROM deliveries WHERE delivery_id=?', id);
      }
      db.exec('RELEASE delivery_retry');
    } catch (e) {
      db.exec('ROLLBACK TO delivery_retry; RELEASE delivery_retry');
      throw e;
    }
    wakeDelivery(row.id);
    return result;
  }
  function mobile(row, host, text) {
    const unavailable = t(
      '请切到原个人线路，发送「投递记录」核对编号。',
      'Switch to the original personal route and send /deliveries.',
    );
    if (!host?.accounts.includes(row.id)) return unavailable;
    const route = get('SELECT route_key FROM active_windows WHERE epoch=?', row.epoch)?.route_key;
    if (route && get('SELECT 1 FROM rooms WHERE route_key=?', route)) return unavailable;
    const items = list(
      `SELECT d.*,h.parent,h.requested,root.archive FROM deliveries d
      JOIN delivery_history h ON h.id=d.delivery_id JOIN delivery_history root ON root.id=h.root
      LEFT JOIN events e ON e.id=d.reply AND e.epoch=d.epoch
      LEFT JOIN notification_sources s ON s.delivery_id=d.delivery_id
      LEFT JOIN notification_kinds k ON k.delivery_id=d.delivery_id
      WHERE d.epoch=? AND d.host=? AND d.conversation_id=? AND COALESCE(k.kind,'')<>'approval'
      AND COALESCE(s.route,json_extract(e.content,'$.route_key'),'')=?
      ORDER BY d.rowid DESC LIMIT 8`,
      row.epoch,
      host.id,
      row.conversation,
      route || '',
    );
    const code = text.trim().split(/\s+/u)[1]?.toLowerCase();
    const short = (id) => id.slice(0, 8);
    if (code) {
      const matches = items.filter((d) => short(d.delivery_id) === code);
      if (matches.length !== 1) return unavailable;
      const parent = matches[0];
      try {
        const copy = resend(
          row,
          host,
          {
            conversation_id: row.conversation,
            resend_of: parent.delivery_id,
            confirmation_id: 'wechat-' + parent.delivery_id,
          },
          'wechat',
        );
        return (
          t('补发记录 ', 'Resend ') +
          short(copy.delivery_id) +
          ' ← ' +
          code +
          t('。发「投递记录」查看状态。', '. Send /deliveries for status.')
        );
      } catch (e) {
        if (e.message === 'attachment_unavailable')
          return t('原件已变更或无法读取，未补发。', 'File unavailable or changed. Nothing sent.');
        if (e.message === 'delivery_not_ready')
          return t('投递未结束或已失效，未补发。', 'Delivery pending or expired. Nothing sent.');
        return t(
          '请检查最新投递记录、原线路及当前授权。未新增补发。',
          'Check the latest attempt, route and permissions. No new resend.',
        );
      }
    }
    if (!items.length) return t('本线路暂无可查询的个人投递。', 'No personal deliveries for this route.');
    const labels = {
      accepted: '已受理',
      failed: '失败',
      unknown: '结果未知',
      queued: '排队中',
      sending: '发送中',
      expired: '已失效',
    };
    return [
      t('最近个人投递 · 已受理不代表已读', 'Recent deliveries · accepted does not mean read'),
      ...items.map((d) => {
        const c = JSON.parse(d.body);
        const summary = (c.name || c.title || c.text || c.type)
          .replace(/https?:\/\/\S+/giu, '[…]')
          .replace(/\s+/gu, ' ')
          .slice(0, 34);
        return (
          short(d.delivery_id) +
          (d.parent ? ' ← ' + short(d.parent) : '') +
          ' · ' +
          t(labels[d.state] || d.state, d.state) +
          (d.reconciliation==='notification_wait_context' ? t('\uff08\u7b49\u5f85\u65b0\u7684\u4e2a\u4eba\u6d88\u606f\u81ea\u52a8\u8865\u53d1\uff09',' (waiting for a new personal message to retry)') : '') +
          (d.reconciliation?.startsWith('task_wait_-2:') ? t('（微信拒收 -2，等待新的个人消息）',' (WeChat -2, waiting for a new personal message)') : '') +
          (['snapshot_invalid','snapshot_missing'].includes(d.reconciliation)
            ? t('（附件快照缺失或校验失败，请在电脑核对原件）',' (Snapshot missing or invalid. Check original.)') : '') +
          '\n' +
          summary +
          (d.archive ? '\n' + t('我的文件 · ', 'My files · ') + d.archive : '')
        );
      }),
      t(
        '先检查「我的文件」。结果未知时补发可能重复。确认补发请发「补发 8位编号」。',
        'Check /files first. Unknown may already have arrived. Confirm with /resend <8-character ID>.',
      ),
    ].join('\n\n');
  }
  return { record, describe, resend, validateQueued, info, check, mobile };
}
