import { randomUUID } from 'node:crypto';

function rememberHost(db, key, host, created) {
  if(!host)return true;
  db.exec(`CREATE TABLE IF NOT EXISTS route_hosts(route_key TEXT PRIMARY KEY,host TEXT);
    CREATE TRIGGER IF NOT EXISTS remove_route_host AFTER DELETE ON personal_routes
      BEGIN DELETE FROM route_hosts WHERE route_key=OLD.route_key; END;
    CREATE TRIGGER IF NOT EXISTS remove_group_host AFTER DELETE ON rooms
      BEGIN DELETE FROM route_hosts WHERE route_key=OLD.route_key; END;
    CREATE TABLE IF NOT EXISTS stopped_routes(route_key TEXT PRIMARY KEY);`);
  const owner=db.prepare('SELECT host FROM route_hosts WHERE route_key=?').get(key);
  if(owner && owner.host!==host)return false;
  if(created)db.prepare('INSERT INTO route_hosts VALUES(?,?)').run(key,host);
  db.prepare('DELETE FROM stopped_routes WHERE route_key=?').run(key);
  return true;
}

export function createHostGroup(db, account, { name, windowId, host }, language) {
  if (typeof windowId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/u.test(windowId)) {
    return { ok: false, code: 'host_chat_required' };
  }
  const roomId = randomUUID();
  const routeKey = 'room:' + roomId;
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous = db.prepare(`SELECT r.room_id, r.route_key, r.name, r.owner_account_id
      FROM room_route_chat_ids c JOIN rooms r ON r.room_id=c.room_id WHERE c.window_id=?`).get(windowId);
    if (previous || db.prepare('SELECT 1 FROM personal_routes WHERE route_key=?').get(windowId)) {
      db.exec('ROLLBACK');
      if (previous?.owner_account_id === account.id) {
        if(host && db.prepare("SELECT 1 FROM sqlite_master WHERE name='route_hosts'").get() && db.prepare('SELECT 1 FROM route_hosts WHERE route_key=? AND host<>?').get(previous.route_key,host))return {ok:false,code:'route_type_conflict'};
        if (previous.name !== name) return { ok: false, code: 'group_chat_already_bound' };
        return { ok: true, room_id: previous.room_id, route_key: previous.route_key, name: previous.name };
      }
      return { ok: false, code: 'route_type_conflict' };
    }
    db.prepare('INSERT INTO rooms VALUES (?,?,?,?,?,?,?)').run(roomId, routeKey, name, account.id, 'mention', now, now);
    rememberHost(db,routeKey,host,true);
    db.prepare('INSERT INTO room_route_chat_ids VALUES (?,?)').run(windowId, roomId);
    const addMember = db.prepare('INSERT OR IGNORE INTO room_members VALUES (?,?,?,?)');
    addMember.run(roomId, account.id, 'owner', now);
    const label = name + (language === 'en' ? ' (Group chat · 1)' : '（群聊·1人）');
    db.prepare(`INSERT INTO active_windows VALUES (?,?,?,?)
      ON CONFLICT(epoch) DO UPDATE SET route_key=excluded.route_key, label=excluded.label, updated_at=excluded.updated_at`)
      .run(account.epoch, routeKey, label, now);
    db.exec('COMMIT');
    return { ok: true, room_id: roomId, route_key: routeKey, name };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function reservePersonalRoute(db, accountId, windowId, host) {
  // The write lock prevents a simultaneous group registration for the same chat.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT 1 FROM room_route_chat_ids WHERE window_id=?').get(windowId)) {
      return 'route_type_conflict';
    }
    const created=db.prepare('INSERT OR IGNORE INTO personal_routes VALUES (?,?)').run(windowId, accountId).changes;
    if(!rememberHost(db,windowId,host,created))return 'route_type_conflict';
    if (db.prepare('SELECT account_id FROM personal_routes WHERE route_key=?').get(windowId).account_id !== accountId) {
      return 'personal_route_already_bound';
    }
    db.prepare('INSERT OR IGNORE INTO personal_route_chat_ids VALUES (?,?)').run(windowId, accountId);
    db.exec('COMMIT');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}
