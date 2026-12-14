import { randomUUID, randomInt } from 'node:crypto';
import { localize } from './language.mjs';

export const roomAssistantName = /^(?!(?:所有|协作|[cC][oO][lL][lL][aA][bB]|[aA][lL][lL])$)[\p{L}\p{M}\p{N}_-]{1,24}$/u;

export function managePersonalAssistant(db, room, actor, payload) {
  const owner = room.owner_account_id === actor.id;
  const member = db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND account_id=?');
  if (!member.get(room.room_id, actor.id)) return { ok: false, code: 'room_not_found' };
  if (payload.action === 'register_personal_assistant') {
    const name = payload.name;
    if (typeof name !== 'string' || !roomAssistantName.test(name) ||
        ['小桥', 'xiaoqiao'].includes(name.toLowerCase()) || typeof payload.route_key !== 'string') {
      return { ok: false, code: 'invalid_room_assistants' };
    }
    db.exec('SAVEPOINT register_ai');
    try {
      const route = db.prepare(`SELECT 1 FROM personal_route_chat_ids c JOIN personal_routes p
        ON p.route_key=c.route_key AND p.account_id=c.account_id
        JOIN accounts a ON a.id=c.account_id AND a.active=1
        WHERE c.route_key=? AND c.account_id=? AND a.epoch=?`).get(payload.route_key, actor.id, actor.epoch);
      if (!route || !member.get(room.room_id, actor.id)) {
        db.exec('ROLLBACK TO register_ai; RELEASE register_ai');
        return { ok: false, code: 'personal_route_required' };
      }
      if (db.prepare('SELECT name FROM room_assistants WHERE room_id=? UNION SELECT name FROM room_personal_assistants WHERE room_id=?').all(room.room_id, room.room_id).some(r => r.name.toLowerCase() === name.toLowerCase())) {
        db.exec('ROLLBACK TO register_ai; RELEASE register_ai');
        return { ok: false, code: 'room_assistant_name_in_use' };
      }
      const changed = db.prepare('INSERT OR IGNORE INTO room_personal_assistants VALUES (?,?,?,?,?,?)')
        .run(room.room_id, name, actor.id, payload.route_key, randomUUID(), Number(owner));
      db.exec('RELEASE register_ai');
      return changed.changes ? { ok: true } : { ok: false, code: 'room_assistant_already_registered' };
    } catch (error) { db.exec('ROLLBACK TO register_ai; RELEASE register_ai'); throw error; }
  }
  if (typeof payload.authorization_id !== 'string') return { ok: false, code: 'invalid_arguments' };
  const change = payload.action === 'approve_personal_assistant'
    ? (owner && db.prepare('UPDATE room_personal_assistants SET approved=1 WHERE room_id=? AND authorization_id=?')
      .run(room.room_id, payload.authorization_id))
    : db.prepare('DELETE FROM room_personal_assistants WHERE room_id=? AND authorization_id=? AND (account_id=? OR ?=1)')
      .run(room.room_id, payload.authorization_id, actor.id, Number(owner));
  return change?.changes ? { ok: true } : { ok: false, code: 'room_assistant_not_found' };
}

export function inviteRoomMember(db, room, target, language, now = Date.now()) {
  if (db.prepare('SELECT 1 FROM room_members WHERE room_id=? AND account_id=?').get(room.room_id, target.id)) {
    return 'already_member';
  }
  const used = new Set(db.prepare('SELECT invitation_id FROM room_invites WHERE account_id=?')
    .all(target.id).map(i => i.invitation_id));
  let invitation;
  do { invitation = String(randomInt(100000, 1000000)); } while (used.has(invitation));
  db.prepare(`INSERT INTO room_invites VALUES (?,?,?,?)
    ON CONFLICT(room_id,account_id) DO UPDATE SET invitation_id=excluded.invitation_id, expires_at=excluded.expires_at`)
    .run(room.room_id, target.id, invitation, now + 24 * 60 * 60_000);
  const last = db.prepare("SELECT id FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1").get(target.epoch);
  if (!last) return 'waiting_for_activation';
  const text = localize(language,
    '邀请你加入群聊「' + room.name + '」。回复「加群 ' + room.name + '」确认，再发「线路」选择进入。',
    'You are invited to “' + room.name + '”. Reply “/group join ' + room.name + '” to accept, then select it from “/sessions”.');
  db.prepare('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)')
    .run(randomUUID(), target.id, target.conversation, target.epoch, '$binding', 'invite-' + randomUUID(),
      JSON.stringify({ type: 'text', text }), last.id, 'queued');
  return 'queued';
}

export function dissolveWorkbenchRoom(db, room, actor, confirmation, now = Date.now()) {
  if (room.owner_account_id !== actor.id) return { ok: false, code: 'not_room_owner' };
  if (confirmation === undefined) {
    const token = randomUUID();
    db.prepare(`INSERT INTO room_dissolutions VALUES (?,?,?,?)
      ON CONFLICT(room_id) DO UPDATE SET epoch=excluded.epoch, token=excluded.token, expires_at=excluded.expires_at`)
      .run(room.room_id, actor.epoch, token, now + 5 * 60_000);
    return { ok: true, confirmation: token };
  }
  const pending = db.prepare('SELECT token FROM room_dissolutions WHERE room_id=? AND epoch=? AND expires_at>?')
    .get(room.room_id, actor.epoch, now);
  if (!pending || pending.token !== confirmation) return { ok: false, code: 'confirmation_required' };
  for (const table of ['room_members', 'room_invites', 'room_dissolutions', 'room_assistants', 'room_personal_assistants', 'room_route_chat_ids']) {
    db.prepare(`DELETE FROM ${table} WHERE room_id=?`).run(room.room_id);
  }
  db.prepare('DELETE FROM rooms WHERE room_id=?').run(room.room_id);
  db.prepare('DELETE FROM active_windows WHERE route_key=?').run(room.route_key);
  return { ok: true };
}
