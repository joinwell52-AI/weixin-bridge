import {attach,taskObject,sweep} from './queue-objects.mjs';
import {createHash} from 'node:crypto';
import {accountSettings,defaults,notificationPolicy,notificationSource,notificationError,quietNow,personalContext} from './notifications.mjs';

export const taskSchema=`
 CREATE TABLE IF NOT EXISTS task_review(watch TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS task_manifest(run TEXT,path TEXT,PRIMARY KEY(run,path));
 CREATE TABLE IF NOT EXISTS task_watch(
 id TEXT PRIMARY KEY,account TEXT,epoch TEXT,conversation TEXT,route TEXT,host TEXT,schedule TEXT,
 label TEXT,pos INTEGER,identity TEXT,enabled INTEGER,issue TEXT,seen INTEGER,files INTEGER);
 CREATE UNIQUE INDEX IF NOT EXISTS task_active ON task_watch(epoch,route,schedule) WHERE enabled=1;
 CREATE TABLE IF NOT EXISTS task_runs(
 id TEXT PRIMARY KEY,watch TEXT,turn TEXT,started INTEGER,ended INTEGER,status TEXT,kind TEXT);
 CREATE TABLE IF NOT EXISTS task_parts(
 request TEXT PRIMARY KEY,run TEXT,n INTEGER,name TEXT,bytes BLOB,status TEXT,tries INTEGER DEFAULT 0,due INTEGER DEFAULT 0);
 CREATE INDEX IF NOT EXISTS task_by_run ON task_parts(run,n);
 CREATE INDEX IF NOT EXISTS task_by_source ON task_runs(watch,started);
`;
export const hash=(...a)=>createHash('sha256').update(JSON.stringify(a)).digest('hex');
export function atomic(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const value=fn();db.exec('COMMIT');return value}catch(e){db.exec('ROLLBACK');throw e}
}
export function policyFor(db,w,h){
 const row={id:w.account,epoch:w.epoch};
 if(!w.enabled||!h?.accounts.includes(w.account)||w.host!==h.id||w.route.startsWith('room:')||
 !db.prepare('SELECT 1 FROM accounts WHERE active=1 AND epoch=? AND id=? AND conversation=?').get(w.epoch,w.account,w.conversation)||
 !notificationSource(db,row,w.route))return {enabled:false};
 const p=h.id==='local'&&!accountSettings(db,row)?defaults(db):notificationPolicy(db,h,row);
 return {...p,files:!!(p.files&&w.files&&h.mediaDirectory)};
}
// Extra authority is private to persisted items. No MCP argument can opt in.
export function taskPolicy(db,h,row,request,resend=false){
 const w=db.prepare(`SELECT w.*,p.due,p.n,p.name,r.kind,p.status AS part FROM task_parts p JOIN task_runs r ON r.id=p.run
 JOIN task_watch w ON w.id=r.watch WHERE p.request=? AND w.epoch=? AND w.host=? AND w.account=?`).get(request,row.epoch,h.id,row.id);
 if(!w)return;
 const p=policyFor(db,w,h);return {...p,enabled:!!(p.enabled&&(resend||['pending','quiet','queued','retry','sending'].includes(w.part))),
 due:w.due,route:w.route,kind:w.kind};
}
export function begin(db,w,turn,time){
 const id=hash(w.id,turn);
 db.prepare("INSERT OR IGNORE INTO task_runs VALUES(?,?,?,?,NULL,'running',NULL)").run(id,w.id,turn,time);
 return id;
}
export function finish(db,w,turn,time,status,files=[]){
 const id=hash(w.id,turn);
 if(status==='failed')files=[];
 const kind=({approval:'approval',failed:'alert',done:w.schedule?'scheduled':'completion'})[status];
 if(!db.prepare("UPDATE task_runs SET ended=?,status=?,kind=? WHERE id=? AND status='running'").run(time,status,kind||null,id).changes||!kind)return;
 const put=db.prepare('INSERT INTO task_parts(request,run,n,name,bytes,status) VALUES(?,?,?,?,?,?)');
 put.run(hash(id,0),id,0,'',null,'pending');
 for(const [i,f] of files.entries()){
  const request=hash(id,i+1);
  let state=f.error||(f.data||f.snapshot?'pending':f.disabled?'notification_media_disabled':'unsafe');
  if(f.snapshot){
   try{attach(db,f.snapshot,request)}
   catch(e){
    if(String(e.code).startsWith('ERR_SQLITE'))throw e;
    state=e.message==='snapshot_quota'?'snapshot_quota':'snapshot_failed';
   }
  }
  put.run(request,id,i+1,f.name,f.data||null,state);
 }
}
export function pump(db,channel,grants){
 const parts=db.prepare(`SELECT p.request,p.run,p.n,p.name,p.status,p.due,r.kind,w.id AS source FROM task_parts p
 JOIN task_runs r ON p.run=r.id JOIN task_watch w ON w.id=r.watch
 WHERE p.status IN ('pending','queued','quiet','retry','unknown','sending') ORDER BY p.rowid`).all();
 for(const part of parts){
  const {request,run,n,name,kind}=part;
  const w=db.prepare('SELECT * FROM task_watch WHERE id=?').get(part.source);
  const host=grants.get(w.host),policy=policyFor(db,w,host);
  const set=status=>{
   if(status!==part.status)db.prepare('UPDATE task_parts SET status=?,bytes=NULL WHERE request=?').run(status,request);
  };
  const sent=db.prepare('SELECT state,reconciliation FROM deliveries WHERE epoch=? AND host=? AND request_id=?').get(w.epoch,w.host,request);
  if(sent){
   if(['snapshot_invalid','snapshot_missing','attachment_unavailable'].includes(sent.reconciliation)){set(sent.reconciliation);continue}
   set(sent.state==='queued'?(part.due>Date.now()?'retry':'queued'):sent.state==='failed'&&sent.reconciliation==='task_revoked'?'revoked':sent.state);
   continue;
  }
  if(part.status==='unknown'||part.status==='sending'){set('unknown');continue}
  if(!policy.enabled){set('revoked');continue}
  const error=notificationError(policy,kind,n?'file':'text');
  if(error){set(error);continue}
  if(!db.prepare(personalContext).get(w.epoch)){set('no_reply_context');continue}
  if(quietNow(policy)){
   const when=new Date();when.setHours(...policy.end.split(':').map(Number),0,0);
   if(when<=new Date())when.setDate(when.getDate()+1);
   db.prepare("UPDATE task_parts SET status='quiet',due=? WHERE request=?").run(+when,request);
   continue;
  }
  if(n){
   const prior=db.prepare('SELECT status FROM task_parts WHERE run=? AND n=0').get(run);
   if(prior.status!=='accepted'){
    if(!['pending','quiet','queued','retry','sending','unknown'].includes(prior.status))set('summary_failed');
    continue;
   }
  }
  const files=db.prepare('SELECT name,status FROM task_parts WHERE run=? AND n>0 ORDER BY n').all(run);
  let text=({completion:'电脑任务已完成。',approval:'审阅稿已准备好，请确认后再发布。',alert:'任务执行失败，请在电脑上查看详情。',scheduled:'定时任务已完成。'})[kind];
  text+=files.length?(policy.files?'\n交付文件 '+files.length+' 份。'+files.filter(f=>f.status!=='unsafe').map(f=>f.name).join('、').slice(0,220):'\n附件权限已关闭，文件请在电脑端查看。'):'\n请在原对话查看结果。';
  if(policy.files&&files.some(f=>f.status.startsWith('snapshot_'))){
   const count=files.filter(f=>f.status.startsWith('snapshot_')).length;
   text+=' 其中 '+count+' 份附件暂存失败，请检查磁盘空间及队列配额，在电脑上取回原件。';
  }
  if(files.some(f=>f.status==='unsafe'))text+=' 部分文件未通过安全检查，请在电脑上查看。';
  try{
   const snapshot=!!n&&!!taskObject(db,request);
   const bytes=n&&!snapshot?Buffer.from(db.prepare('SELECT bytes FROM task_parts WHERE request=?').get(request).bytes):null;
   db.prepare("UPDATE task_parts SET status='pending',due=0 WHERE request=?").run(request);
   channel.invoke(host,'weixin_send_message',{account_id:w.account,conversation_id:w.conversation,notification_route:w.route,
    notification_type:kind,request_id:request,content:n?{type:'file',name}:{type:'text',text}},undefined,{bytes,snapshot});
   set('queued');
  }catch(e){if(!String(e.code).startsWith('ERR_SQLITE'))set('not_created')}
 }
 sweep(db);
}
