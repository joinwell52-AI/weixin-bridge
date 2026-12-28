import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';

function check(file, inspect) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return inspect((sql, ...params) => Boolean(db.prepare(sql).get(...params)));
  } finally {
    db.close();
  }
}

// A parked reply for a different route stays in SQLite until the member returns.
export function idle(dir, now = Date.now()) {
  try {
    if (
      check(
        join(dir, 'channel.sqlite'),
        (has) =>
          has("SELECT 1 FROM deliveries WHERE state='sending'") ||
          has(
            "SELECT 1 FROM events WHERE seq=(SELECT MAX(seq) FROM events) AND json_extract(content,'$.time_ms')>?",
            now - 60000,
          ) ||
          has('SELECT 1 FROM room_article_links WHERE expires>? AND token_hash IS NOT NULL', now) ||
          (has("SELECT 1 FROM sqlite_master WHERE name='codex_late_replies'") &&
            has('SELECT 1 FROM codex_late_replies')) ||
          has(
            "SELECT 1 FROM subscriptions s JOIN events e ON e.seq=s.issued WHERE s.issued>s.ack AND json_extract(e.content,'$.time_ms')>?",
            now - 1800000,
          ) ||
          has(
            "SELECT 1 FROM route_subscriptions s JOIN events e ON e.seq=s.issued WHERE s.issued>s.ack AND json_extract(e.content,'$.time_ms')>?",
            now - 1800000,
          ) ||
          // Long polls reconnect. A parked group reply persists until the next inbound message.
          has(
            "SELECT 1 FROM deliveries d JOIN accounts a ON a.epoch=d.epoch AND a.active=1 LEFT JOIN room_reply_deliveries r ON r.delivery_id=d.delivery_id LEFT JOIN rooms g ON g.room_id=r.room_id LEFT JOIN active_windows w ON w.epoch=d.epoch WHERE d.state='queued' AND (r.room_id IS NULL OR (g.route_key=w.route_key AND coalesce(d.reconciliation,'') NOT IN ('room_rejected_-2','room_wait_context','room_wait_budget')))",
          ),
      )
    )
      return false;
    const forms = join(dir, 'workspace', 'forms.sqlite');
    if (
      existsSync(forms) &&
      check(forms, (has) =>
        has("SELECT 1 FROM records WHERE category='share' AND json_extract(data,'$.expiresAt')>?", now),
      )
    )
      return false;
    // Retired personal queues retain history, including unfinished turns.
    // Only the registered epoch/route pair can resume a personal queue.
    const registry = new DatabaseSync(join(dir,'channel.sqlite'), {readOnly:true});
    let registered;
    try {
      if (registry.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_queue_routes'").get()) {
        registered = new Set(registry.prepare('SELECT epoch, route_key FROM codex_queue_routes').all()
          .map(({epoch,route_key}) => 'queue-' + createHash('sha256').update(JSON.stringify([epoch,route_key])).digest('hex') + '.sqlite'));
      }
    } finally {
      registry.close();
    }
    for (const name of readdirSync(dir).filter((n) => /^(group-)?queue-.*\.sqlite$/u.test(n))) {
      if (registered && /^queue-[a-f0-9]{64}\.sqlite$/u.test(name) && !registered.has(name)) continue;
      if (
        check(join(dir, name), (has) =>
          has(
            name.startsWith('group-')
              ? "SELECT 1 FROM records WHERE category='assistant_turn' AND json_extract(data,'$.running')=1 AND NOT coalesce(json_extract(data,'$.done'),0)"
              : "SELECT 1 FROM records WHERE category='message' AND json_extract(data,'$.state') IN ('queued','running','reply')",
          ),
        )
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}
