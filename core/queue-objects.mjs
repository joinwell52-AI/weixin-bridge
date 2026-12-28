import {createHash,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,fstatSync,lstatSync,mkdirSync,openSync,readSync,readdirSync,
 realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join,relative} from 'node:path';
import {mediaLimit} from './media.mjs';

// No caller-provided paths. Objects live beside channel.sqlite, never under media or outputs.
export const queueSchema=`
 CREATE TABLE IF NOT EXISTS attachment_objects(
 id TEXT PRIMARY KEY,account TEXT NOT NULL,epoch TEXT NOT NULL,host TEXT NOT NULL,
 name TEXT NOT NULL,size INTEGER NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('live','deleting')));
 CREATE TABLE IF NOT EXISTS task_objects(request TEXT PRIMARY KEY,object TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS delivery_objects(delivery TEXT PRIMARY KEY,object TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS snapshot_retries(delivery TEXT PRIMARY KEY,tries INTEGER NOT NULL,due INTEGER NOT NULL);
 CREATE TRIGGER IF NOT EXISTS release_snapshot_retry AFTER DELETE ON delivery_objects BEGIN
 DELETE FROM snapshot_retries WHERE delivery=OLD.delivery; END;
 CREATE TRIGGER IF NOT EXISTS expire_queue_objects AFTER UPDATE OF active,epoch ON accounts
 WHEN NEW.active=0 OR OLD.epoch<>NEW.epoch BEGIN
 UPDATE deliveries SET state='expired' WHERE account_id=OLD.id AND epoch=OLD.epoch AND state='queued'
 AND delivery_id IN (SELECT delivery FROM delivery_objects);
 END;
 CREATE TRIGGER IF NOT EXISTS release_task_object AFTER UPDATE OF status ON task_parts
 WHEN NEW.status NOT IN ('pending','quiet') BEGIN
 DELETE FROM task_objects WHERE request=NEW.request; END;
 CREATE TRIGGER IF NOT EXISTS release_delivery_object AFTER UPDATE OF state ON deliveries
 WHEN NEW.state NOT IN ('queued','sending') BEGIN
 DELETE FROM delivery_objects WHERE delivery=NEW.delivery_id; END;
 CREATE TRIGGER IF NOT EXISTS drop_task_object AFTER DELETE ON task_parts BEGIN
 DELETE FROM task_objects WHERE request=OLD.request; END;
 CREATE TRIGGER IF NOT EXISTS drop_delivery_object AFTER DELETE ON deliveries BEGIN
 DELETE FROM delivery_objects WHERE delivery=OLD.delivery_id; END;
`;
const digest=b=>createHash('sha256').update(b).digest('hex');
const validId=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function root(db,create=false){
 const file=db.prepare('PRAGMA database_list').get().file;
 if(!file)throw Error('snapshot_unavailable');
 const dir=join(realpathSync.native(dirname(file)),'queue-objects');
 if(create&&!lstatSync(dir,{throwIfNoEntry:false})) {
  try{mkdirSync(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 }
 const s=lstatSync(dir);
 if(!s.isDirectory()||s.isSymbolicLink()||relative(dir,realpathSync.native(dir)))throw Error('snapshot_unavailable');
 return dir;
}
function location(db,id){
 if(!validId.test(id))throw Error('snapshot_invalid');
 return join(root(db),id);
}
function regular(path){
 const s=lstatSync(path);
 if(!s.isFile()||s.nlink!==1||relative(path,realpathSync.native(path)))throw Error('snapshot_invalid');
 return s;
}
function limit(key,fallback){
 const n=Number(process.env[key]);
 return Number.isSafeInteger(n)&&n>0?n:fallback;
}
export function usesSnapshot(size){
 return process.env.WX_QUEUE_SNAPSHOTS!=='0' && size>=limit('WX_QUEUE_THRESHOLD_BYTES',1048576);
}
function quota(db,o,reserved=0){
 const q=db.prepare('SELECT coalesce(sum(size),0) total,coalesce(sum(CASE WHEN account=? THEN size END),0) own FROM attachment_objects').get(o.account);
 if(q.total+reserved+o.size>limit('WX_QUEUE_TOTAL_BYTES',2147483648)||q.own+reserved+o.size>limit('WX_QUEUE_ACCOUNT_BYTES',536870912))throw Error('snapshot_quota');
}
export function stage(db,w,name,data,reserved=0){
 const id=randomUUID(),o={id,account:w.account,epoch:w.epoch,host:w.host,name,size:data.length,digest:digest(data),created:Date.now()};
 if(!o.size||o.size>mediaLimit)throw Error('snapshot_invalid');
 quota(db,o,reserved);
 const dir=root(db,true),file=join(dir,id),temp=file+'.tmp';
 const fd=openSync(temp,'wx',0o600);
 try{
  try{writeFileSync(fd,data);fsyncSync(fd)}finally{closeSync(fd)}
  regular(temp);
  renameSync(temp,file);
  if(process.platform!=='win32'){
   const d=openSync(dir,'r');try{fsyncSync(d)}finally{closeSync(d)}
  }
  return o;
 }catch(e){try{unlinkSync(temp)}catch{}throw e}
}
export function attach(db,o,request,delivery){
 quota(db,o); // serialized by the caller's write transaction
 const {id,account,epoch,host,name,size,digest,created}=o;
 if(regular(location(db,id)).size!==size)throw Error('snapshot_invalid');
 db.prepare("INSERT INTO attachment_objects VALUES(?,?,?,?,?,?,?,?,'live')").run(id,account,epoch,host,name,size,digest,created);
 if(delivery)db.prepare('INSERT INTO delivery_objects VALUES(?,?)').run(delivery,id);
 else db.prepare('INSERT INTO task_objects VALUES(?,?)').run(request,id);
}
export function taskObject(db,request){
 return db.prepare("SELECT o.* FROM task_objects t JOIN attachment_objects o ON o.id=t.object WHERE t.request=? AND o.state='live'").get(request);
}
export function transfer(db,request,delivery,row,host,name){
 const o=taskObject(db,request);
 if(!o||o.account!==row.id||o.epoch!==row.epoch||o.host!==host.id||o.name!==name)throw Error('snapshot_invalid');
 db.prepare('INSERT INTO delivery_objects VALUES(?,?)').run(delivery,o.id);
 return o.digest;
}
export function deliveryBytes(db,item,name){
 const o=db.prepare(`SELECT o.*,r.digest original FROM delivery_objects d
 LEFT JOIN attachment_objects o ON o.id=d.object
 LEFT JOIN delivery_history h ON h.id=d.delivery LEFT JOIN delivery_history r ON r.id=h.root
 WHERE d.delivery=?`).get(item.delivery_id);
 if(!o)return;
 if(o.state!=='live'||o.account!==item.account_id||o.host!==item.host||o.epoch!==item.epoch||
    o.name!==name||o.size<1||o.size>mediaLimit||o.digest!==o.original)throw Error('snapshot_invalid');
 const path=location(db,o.id),s=regular(path);
 if(s.size!==o.size)throw Error('snapshot_invalid');
 const fd=openSync(path,'r');
 try{
  const f=fstatSync(fd);
  if(f.ino!==s.ino||f.dev!==s.dev||f.nlink!==1||f.size!==o.size)throw Error('snapshot_invalid');
  const data=Buffer.alloc(o.size);
  if(readSync(fd,data)!==o.size||digest(data)!==o.digest)throw Error('snapshot_invalid');
  return data;
 }finally{closeSync(fd)}
}
const lastSweep=new Map();
export function sweep(db,startup=false){
 try{
  const now=Date.now(),dir=root(db);
  // Writers can only transfer a live task reference. A marked object cannot be acquired again.
  const unused=`NOT EXISTS(SELECT 1 FROM task_objects WHERE object=attachment_objects.id)
   AND NOT EXISTS(SELECT 1 FROM delivery_objects WHERE object=attachment_objects.id)`;
  if(db.prepare("SELECT 1 FROM attachment_objects WHERE state='live' AND "+unused+" LIMIT 1").get())
   db.exec("UPDATE attachment_objects SET state='deleting' WHERE state='live' AND "+unused);
  for(const {id} of db.prepare("SELECT id FROM attachment_objects WHERE state='deleting' AND "+unused).all()){
   try{
    const path=location(db,id);
    if(lstatSync(path,{throwIfNoEntry:false})){regular(path);unlinkSync(path)}
    db.prepare("DELETE FROM attachment_objects WHERE id=? AND state='deleting'").run(id);
   }catch{} // retry on the next pump
  }
  if(!startup&&now-(lastSweep.get(dir)||0)<3600000)return;
  lastSweep.set(dir,now);
  for(const entry of readdirSync(dir)){
   const id=entry.replace(/\.tmp$/,'');
   if(!validId.test(id))continue;
   try{
    const path=join(root(db),entry);
    if(now-regular(path).mtimeMs<86400000)continue;
    if(!db.prepare('SELECT 1 FROM attachment_objects WHERE id=?').get(id))unlinkSync(path);
   }catch{}
  }
 }catch{} // missing/unavailable storage must not block text messages
}
