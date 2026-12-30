export const notificationKinds = ['completion','scheduled','alert','approval','progress'];
export const notificationSchema = `
 CREATE TABLE IF NOT EXISTS notification_defaults(id INTEGER PRIMARY KEY CHECK(id=1),policy TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS notification_accounts(epoch TEXT PRIMARY KEY,mode TEXT NOT NULL,policy TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS notification_sources(delivery_id TEXT PRIMARY KEY,route TEXT,label TEXT,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS notification_unread(seq INTEGER PRIMARY KEY AUTOINCREMENT, delivery_id TEXT UNIQUE NOT NULL);
 CREATE TRIGGER IF NOT EXISTS notification_arrived AFTER INSERT ON notification_sources BEGIN
   INSERT INTO notification_unread(delivery_id) VALUES(NEW.delivery_id);
 END;
 CREATE TRIGGER IF NOT EXISTS notification_removed AFTER DELETE ON notification_sources BEGIN
   DELETE FROM notification_unread WHERE delivery_id=OLD.delivery_id;
 END;
 CREATE TABLE IF NOT EXISTS notification_legacy_hosts(account TEXT,host TEXT,media INTEGER,PRIMARY KEY(account,host));
 CREATE TABLE IF NOT EXISTS notification_policy(
   host TEXT, account TEXT, epoch TEXT NOT NULL, policy TEXT NOT NULL, PRIMARY KEY(host,account));
 CREATE TABLE IF NOT EXISTS notification_kinds(delivery_id TEXT PRIMARY KEY, kind TEXT NOT NULL);
`;
export const defaultPolicy=Object.freeze({
  enabled:true,completion:true,scheduled:true,alert:true,approval:true,progress:false,
  files:true,quiet:false,start:'22:00',end:'08:00',fallback:'completion'
});
export function defaults(db){
  const saved=db.prepare('SELECT policy FROM notification_defaults WHERE id=1').get();
  return saved ? JSON.parse(saved.policy) : {...defaultPolicy};
}
// A new binding must explicitly opt in on the PC. Keep pre-upgrade grants scoped
// to the original sender until the owner chooses a shared account policy.
export function accountSettings(db,row){
  const saved=db.prepare('SELECT mode,policy FROM notification_accounts WHERE epoch=?').get(row.epoch);
  if(saved){
    const custom=saved.mode==='custom'||saved.mode==='muted';
    const policy=custom?JSON.parse(saved.policy):defaults(db);
    return {mode:saved.mode==='muted'?'off':saved.mode,custom,
      policy:{...policy,enabled:['follow','custom'].includes(saved.mode) && policy.enabled}};
  }
  return null;
}
export function notificationPolicy(db,host,row){
  const shared=accountSettings(db,row);
  const eligible=host.id==='local'||host.allowProactive===true;
  if(shared)return {...shared.policy,enabled:eligible&&shared.policy.enabled};
  const saved=db.prepare('SELECT epoch,policy FROM notification_policy WHERE host=? AND account=?').get(host.id,row.id);
  const legacy=host.allowProactive===true;
  const policy={...defaultPolicy,enabled:legacy,files:legacy&&!!host.mediaDirectory,
    ...(saved?JSON.parse(saved.policy):{})};
  if(!eligible || (saved && saved.epoch!==row.epoch))policy.enabled=false;
  return policy;
}
export function accountSummary(db,row,hosts){
  const current=accountSettings(db,row);
  if(current)return current;
  for(const host of hosts){
    const policy=notificationPolicy(db,host,row);
    if(policy.enabled)return {mode:'legacy',policy};
  }
  return {mode:'pending',policy:{...defaults(db),enabled:false}};
}
export function readNotifications(db,id,epoch,through){
  if(!Number.isSafeInteger(through)||through<=0)return false;
  db.prepare(`DELETE FROM notification_unread WHERE seq<=? AND delivery_id IN (
    SELECT d.delivery_id FROM deliveries d JOIN accounts a ON a.epoch=d.epoch AND a.id=d.account_id
    WHERE a.active=1 AND a.id=? AND a.epoch=?)`).run(through,id,epoch);
  return true;
}
export function notificationProfile(db,id,epoch){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='notification_accounts'").get())return;
  if(!db.prepare('SELECT 1 FROM accounts WHERE active=1 AND id=? AND epoch=?').get(id,epoch))return;
  const hosts=db.prepare('SELECT host AS id,media AS mediaDirectory FROM notification_legacy_hosts WHERE account=?').all(id)
    .map(h=>({...h,allowProactive:true}));
  const {mode,policy}=accountSummary(db,{id,epoch},[{id:'local'},...hosts]);
  const waiting="d.state='queued' AND (d.reconciliation='notification_wait_context' OR d.reconciliation LIKE 'task_wait_-2:%' OR d.reconciliation='task_retry')";
  const counts=db.prepare(`SELECT coalesce(max(u.seq),0) AS unreadThrough,
    count(CASE WHEN ${waiting} THEN 1 END) AS pendingResend
    FROM deliveries d JOIN notification_sources s USING(delivery_id) LEFT JOIN notification_unread u USING(delivery_id)
    WHERE d.epoch=? AND d.account_id=?`).get(epoch,id);
  const recent=db.prepare(`SELECT k.kind,s.created,s.label,d.state, CASE WHEN ${waiting} THEN 1 ELSE 0 END AS retry FROM notification_sources s
    JOIN deliveries d USING(delivery_id) JOIN notification_kinds k USING(delivery_id)
    WHERE d.epoch=? AND d.account_id=? ORDER BY retry DESC,s.created DESC,s.rowid DESC LIMIT 20`).all(epoch,id);
  return {...counts,mode,enabled:policy.enabled,types:policy.enabled?[...notificationKinds,'files'].filter(k=>policy[k]):[],
    quiet:policy.enabled&&policy.quiet?{start:policy.start,end:policy.end,active:quietNow(policy)}:null,recent};
}
export function notificationSource(db,row,key){
  if(typeof key!=='string'||!key||key.length>256)return;
  if(key.startsWith('room:'))return db.prepare(`SELECT r.name AS label FROM rooms r JOIN room_members m USING(room_id)
    WHERE r.route_key=? AND m.account_id=?`).get(key,row.id)?.label;
  return db.prepare(`SELECT r.label FROM chat_routes r JOIN personal_routes p USING(route_key)
    WHERE r.epoch=? AND p.account_id=? AND r.route_key=? AND r.expires_at>? ORDER BY r.last_seen_at DESC LIMIT 1`)
    .get(row.epoch,row.id,key,Date.now())?.label;
}
export const notificationLabels={completion:'任务完成',scheduled:'定时汇报',alert:'异常提醒',approval:'待确认',progress:'任务进度'};
export function validPolicy(p){
  const flags=['enabled',...notificationKinds,'files','quiet'];
  return p && Object.keys(p).length===flags.length+3 && flags.every(k=>typeof p[k]==='boolean') &&
    notificationKinds.includes(p.fallback) && [p.start,p.end].every(v=>typeof v==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(v)) &&
    (!p.quiet || p.start!==p.end) && (!p.enabled || notificationKinds.some(k=>p[k]));
}
export function quietNow(p,now=new Date()){
  const time=now.toTimeString().slice(0,5);
  return p.quiet && (p.start<p.end ? time>=p.start && time<p.end : time>=p.start || time<p.end);
}
export function notificationError(p,kind,type){
  if(!p.enabled) return 'reply_required';
  if(!notificationKinds.includes(kind) || !p[kind]) return 'notification_disabled';
  if(!p.files && ['image','file'].includes(type)) return 'notification_media_disabled';
}
export const personalContext="SELECT * FROM events WHERE epoch=? AND token<>'' AND json_extract(content,'$.room_id') IS NULL AND json_extract(content,'$.delegated_room') IS NULL ORDER BY seq DESC LIMIT 1";
