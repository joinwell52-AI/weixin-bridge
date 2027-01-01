import {createHash,randomUUID} from 'node:crypto';

const exists=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dot_hosts'").get();
const hash=value=>createHash('sha256').update(value).digest('hex');

function identity(host,conversation,secret){
  if(!/^[a-z][a-z0-9_-]{0,47}$/.test(host??'')||['main','default'].includes(host)||
     !/^[A-Za-z0-9_.:-]{4,160}$/.test(conversation??'')||!/^[a-f0-9]{64}$/.test(secret??''))throw Error('invalid_host_identity');
  return [host,hash(conversation),hash(secret)];
}

function ready(base){
  return base.direct===true&&!base.enabled&&!base.channelEnabled&&!!base.directEpoch;
}

const columns='host,epoch AS directEpoch,account,route_key AS key,floor AS afterSeq,label';
export function hosts(db,base){
  if(!ready(base)||!exists(db))return [];
  return db.prepare(`SELECT ${columns} FROM dot_hosts WHERE epoch=? AND account=? AND route_key NOT LIKE 'remote-%'`)
    .all(base.directEpoch,base.account).map(row=>({...row,direct:true}));
}

// Named remote routes share the registry, never the default Dot identity.
export function remoteBase(db,account){
  const row=db.prepare("SELECT epoch FROM accounts WHERE id=? AND active=1").get(account);
  if(!row)throw Error('inactive_account');
  return {direct:true,directEpoch:row.epoch,account,remote:true};
}

export function remoteHosts(db){
  if(!exists(db))return [];
  return db.prepare(`SELECT ${columns} FROM dot_hosts h WHERE route_key LIKE 'remote-%'
    AND EXISTS(SELECT 1 FROM accounts a WHERE a.active=1 AND a.id=h.account AND a.epoch=h.epoch)`)
    .all().map(row=>({...row,direct:true}));
}

export function resolveHost(db,base,host,conversation,secret){
  const id=identity(host,conversation,secret);
  const row=ready(base)&&exists(db)&&db.prepare(`SELECT ${columns} FROM dot_hosts
    WHERE host=? AND conversation_hash=? AND credential_hash=? AND epoch=? AND account=?`)
    .get(...id,base.directEpoch,base.account);
  if(!row||row.key===base.key||row.key.startsWith('remote-')!==!!base.remote)throw Error('host_not_authorized');
  return {...row,direct:true};
}

export function registerHost(db,base,host,conversation,secret,label,{nested=false}={}){
  const id=identity(host,conversation,secret);
  if(!ready(base)||!label||label!==label.trim()||label.length>48||/[\p{C}]/u.test(label))throw Error('invalid_registration');
  db.exec(nested?'SAVEPOINT dot_change':'BEGIN IMMEDIATE');
  try{
    if(base.remote){
      if(remoteBase(db,base.account).directEpoch!==base.directEpoch)throw Error('inactive_account');
    }else if(!db.prepare(`SELECT 1 FROM accounts a JOIN retained_personal_routes r USING(epoch)
      JOIN personal_routes p ON p.account_id=a.id AND p.route_key=r.route_key
      LEFT JOIN wake_routes w ON w.epoch=r.epoch AND w.route_key=r.route_key
      WHERE (w.route_key IS NOT NULL OR ?) AND a.active=1 AND a.id=? AND a.epoch=? AND r.route_key=?
      AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`).get(+isPaused(db,base),base.account,base.directEpoch,base.key))throw Error('inactive_route');
    db.exec(`CREATE TABLE IF NOT EXISTS dot_hosts(host TEXT PRIMARY KEY,conversation_hash TEXT UNIQUE,
      credential_hash TEXT UNIQUE,epoch TEXT NOT NULL,account TEXT NOT NULL,route_key TEXT UNIQUE,
      floor INTEGER NOT NULL,label TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS dot_remove_host AFTER DELETE ON retained_personal_routes BEGIN
        DELETE FROM dot_hosts WHERE epoch=OLD.epoch AND route_key=OLD.route_key;
      END;`);
    if(db.prepare('SELECT 1 FROM dot_hosts WHERE host=?').get(host)){
      const prior=resolveHost(db,base,host,conversation,secret);
      if(prior.label!==label)throw Error('host_conflict');
      db.exec(nested?'RELEASE dot_change':'COMMIT');
      return prior;
    }
    if(db.prepare('SELECT 1 FROM dot_hosts WHERE conversation_hash=? OR credential_hash=?').get(id[1],id[2])||
       db.prepare('SELECT 1 FROM chat_routes WHERE epoch=? AND label=?').get(base.directEpoch,label))throw Error('host_conflict');
    const epoch=base.directEpoch,key=(base.remote?'remote-':'dot-')+randomUUID(),floor=db.prepare('SELECT coalesce(max(seq),0) n FROM events').get().n;
    db.prepare('INSERT INTO dot_hosts VALUES(?,?,?,?,?,?,?,?)').run(...id,epoch,base.account,key,floor,label);
    db.prepare('INSERT INTO personal_routes VALUES(?,?)').run(key,base.account);
    db.prepare('INSERT INTO personal_route_chat_ids VALUES(?,?)').run(key,base.account);
    db.prepare("INSERT INTO chat_routes VALUES('local',?,?,?,?,0)").run(epoch,key,label,Date.now());
    db.prepare("INSERT INTO route_subscriptions VALUES('local',?,?,?,?)").run(epoch,key,floor,floor);
    db.prepare('INSERT INTO retained_personal_routes VALUES(?,?)').run(epoch,key);
    db.prepare('INSERT INTO wake_routes VALUES(?,?)').run(epoch,key);
    db.exec(nested?'RELEASE dot_change':'COMMIT');
    return {direct:true,host,directEpoch:epoch,account:base.account,key,afterSeq:floor,label};
  }catch(e){db.exec(nested?'ROLLBACK TO dot_change; RELEASE dot_change':'ROLLBACK');throw e;}
}

// Pause only the authenticated route. Keeping the owner and retained row
// preserves the original identity and group authorizations across resume.
export function isPaused(db,cfg){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='remote_paused'").get() &&
    !!db.prepare('SELECT 1 FROM remote_paused WHERE epoch=? AND route_key=?').get(cfg.directEpoch,cfg.key);
}
export function setPaused(db,cfg,paused,{nested=false}={}){
  const {directEpoch:epoch,key,account}=cfg;
  db.exec(nested?'SAVEPOINT dot_change':'BEGIN IMMEDIATE');
  try{
    if(!db.prepare(`SELECT 1 FROM accounts a JOIN retained_personal_routes r USING(epoch)
      JOIN personal_routes p ON p.route_key=r.route_key AND p.account_id=a.id
      WHERE a.active=1 AND a.id=? AND a.epoch=? AND r.route_key=?
      AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`).get(account,epoch,key))throw Error('inactive_route');
    db.exec(`CREATE TABLE IF NOT EXISTS remote_paused(epoch TEXT,route_key TEXT,label TEXT,last_seen INTEGER,has_chat_id INTEGER,PRIMARY KEY(epoch,route_key));
      CREATE TRIGGER IF NOT EXISTS remote_pause_cleanup AFTER DELETE ON retained_personal_routes BEGIN
        DELETE FROM remote_paused WHERE epoch=OLD.epoch AND route_key=OLD.route_key;
      END`);
    const saved=db.prepare('SELECT * FROM remote_paused WHERE epoch=? AND route_key=?').get(epoch,key);
    if(paused&&!saved){
      if(db.prepare('SELECT 1 FROM active_windows WHERE epoch=? AND route_key=?').get(epoch,key))throw Error('switch_route_first');
      const route=db.prepare("SELECT * FROM chat_routes WHERE host='local' AND epoch=? AND route_key=?").get(epoch,key);
      if(!route||!db.prepare('SELECT 1 FROM wake_routes WHERE epoch=? AND route_key=?').get(epoch,key))throw Error('inactive_route');
      const hasId=db.prepare('SELECT 1 FROM personal_route_chat_ids WHERE account_id=? AND route_key=?').get(account,key);
      db.prepare('INSERT INTO remote_paused VALUES(?,?,?,?,?)').run(epoch,key,route.label,route.last_seen_at,+!!hasId);
      db.prepare("DELETE FROM waiting_windows WHERE host='local' AND epoch=? AND route_key=?").run(epoch,key);
      db.prepare("DELETE FROM chat_routes WHERE host='local' AND epoch=? AND route_key=?").run(epoch,key);
      db.prepare('DELETE FROM personal_route_chat_ids WHERE account_id=? AND route_key=?').run(account,key);
      db.prepare('DELETE FROM wake_routes WHERE epoch=? AND route_key=?').run(epoch,key);
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_local_listener'").get())
        db.prepare('DELETE FROM dot_local_listener WHERE epoch=? AND route_key=?').run(epoch,key);
    }else if(!paused&&saved){
      if(db.prepare('SELECT 1 FROM chat_routes WHERE epoch=? AND label=?').get(epoch,saved.label))throw Error('host_conflict');
      db.prepare("INSERT INTO chat_routes VALUES('local',?,?,?,?,0)").run(epoch,key,saved.label,saved.last_seen);
      if(saved.has_chat_id)db.prepare('INSERT INTO personal_route_chat_ids VALUES(?,?)').run(key,account);
      db.prepare('INSERT INTO wake_routes VALUES(?,?)').run(epoch,key);
      db.prepare('DELETE FROM remote_paused WHERE epoch=? AND route_key=?').run(epoch,key);
    }
    db.exec(nested?'RELEASE dot_change':'COMMIT');
    return {paused,changed:paused!==!!saved};
  }catch(e){db.exec(nested?'ROLLBACK TO dot_change; RELEASE dot_change':'ROLLBACK');throw e;}
}
