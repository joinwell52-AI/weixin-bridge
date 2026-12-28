import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {desktop} from './task-events.mjs';
import {policyFor,begin,finish,atomic} from './task-ledger.mjs';
import {accountSettings,defaults,notificationPolicy,quietNow} from './notifications.mjs';
const fail=userMessage=>{throw Object.assign(Error(userMessage),{userMessage})};

function plans(target,route){
 if(!target)return [];
 try{
  const state=new DatabaseSync(join(target.home,'sqlite','codex.db'),{readOnly:true});
  try{return state.prepare("SELECT id,name FROM automations WHERE target_thread_id=? AND kind='heartbeat' AND status='ACTIVE'").all(route)}
  finally{state.close()}
 }catch{return []}
}
export function sources(db,row,hosts){
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_watch'").get())return [];
 const routes=db.prepare('SELECT DISTINCT route_key FROM personal_routes WHERE account_id=? UNION SELECT route FROM task_watch WHERE epoch=? AND enabled=1').all(row.id,row.epoch);
 const desktopReady=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desktop_approval_routes'").get();
 const queueReady=db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('codex_queue_routes','queue_approval_routes')").get().n===2;
 const list=[];
 for(const {route_key:route} of routes){
  const r=db.prepare('SELECT label FROM chat_routes WHERE epoch=? AND route_key=? AND expires_at>? ORDER BY last_seen_at DESC LIMIT 1').get(row.epoch,route,Date.now());
  const watches=db.prepare('SELECT * FROM task_watch WHERE epoch=? AND route=? AND enabled=1').all(row.epoch,route);
  if(!r&&!watches.length)continue;
  const target=r?desktop(route):undefined;
  const plansHere=plans(target,route);
  const schedules=new Set([...(r?['']:[]),...plansHere.map(x=>x.id),...watches.map(x=>x.schedule)]);
  for(const schedule of schedules){
   const w=watches.find(x=>x.schedule===schedule);
   const plan=plansHere.find(x=>x.id===schedule);
   const h=hosts.find(x=>x.id===(w?.host||'local'));
   const p=w?policyFor(db,w,h):h&&notificationPolicy(db,h,row);
   const supported=!!target&&!!r&&(!schedule||!!plan)&&(!w||w.identity===target.identity);
   const state=!supported?'未接入或绑定失效':!w?'未开启':w.issue||(!p?.enabled?'已暂停':!p[schedule?(w.host==='growth'||db.prepare('SELECT 1 FROM task_review WHERE watch=?').get(w.id)?'approval':'scheduled'):'completion']?'对应通知类型已关闭':Date.now()-w.seen>30000?'等待后台连接':'监听中');
   const queue=queueReady&&!schedule&&db.prepare('SELECT 1 FROM codex_queue_routes WHERE route_key=? AND epoch=? AND account_id=?').get(route,row.epoch,row.id);
   const until=queue&&db.prepare('SELECT expires FROM queue_approval_routes WHERE route_key=? AND epoch=?').get(route,row.epoch)?.expires;
   const pc=desktopReady&&queue&&db.prepare('SELECT identity FROM desktop_approval_routes WHERE route_key=? AND epoch=?').get(route,row.epoch);
   list.push({route,...(queue&&{queueApproval:until===0?'on':until>Date.now()?until:0}),
    ...(desktopReady&&queue&&{desktopApproval:pc?(pc.identity===target?.identity?'enabled':'invalid'):'off'}),label:w?.label||(plan?'定时 · '+plan.name:r?.label),supported,state,watch:w?.id,schedule,
    permission:p?.enabled?('允许'+(p.files?'文字及附件':'文字')+(quietNow(p)?' · 免打扰至 '+p.end:'')):'仅可回复',
    types:p?.enabled?['completion','scheduled','approval','alert'].filter(k=>p[k]):[]});
  }
 }
 return list;
}
export function history(db,row){
 return db.prepare(`SELECT r.started,r.ended,r.status,r.kind,w.label,p.name,p.status AS part,p.due,p.tries,d.delivery_id AS receipt
 FROM (SELECT r.* FROM task_runs r JOIN task_watch w ON r.watch=w.id WHERE w.epoch=? AND r.status!='unmatched'
 ORDER BY r.started DESC LIMIT 12) r JOIN task_watch w ON r.watch=w.id LEFT JOIN task_parts p ON p.run=r.id
 LEFT JOIN deliveries d ON d.epoch=w.epoch AND d.host=w.host AND d.request_id=p.request ORDER BY r.started DESC,p.n`).all(row.epoch);
}
export function enable(db,row,h,route,label,t,files,schedule='',review=false){
 const w={id:randomUUID(),account:row.id,epoch:row.epoch,conversation:row.conversation,route,host:h.id,schedule,label,enabled:1,files:+files};
 const p=policyFor(db,w,h);
 if(!p.enabled||!p[schedule?(review||h.id==='growth'?'approval':'scheduled'):'completion']||(files&&!p.files))fail('请先检查账号开关、通知类型和文件授权。');
 if(!t)fail('此对话没有可用的结束事件。');
 db.prepare("INSERT INTO task_watch VALUES(?,?,?,?,?,?,?,?,?,?,1,'',0,?)").run(w.id,row.id,row.epoch,row.conversation,route,h.id,schedule,label,t.size,t.identity,+files);
 if(review)db.prepare('INSERT INTO task_review VALUES(?)').run(w.id);
 return w;
}
export async function taskAction(db,row,hosts,action,input,context){
 const s=sources(db,row,hosts).find(x=>x.route===input.route&&x.watch===input.watch&&x.schedule===(input.schedule||''));
 if(!s)fail('线路已变化，请刷新。');
 if(action==='desktop-approval-on'||action==='desktop-approval-off'){
  if(!s.desktopApproval)fail('请检查个人线路和微信桥服务版本。');
  if(action==='desktop-approval-off'){
   db.prepare('DELETE FROM desktop_approval_routes WHERE route_key=? AND epoch=?').run(s.route,row.epoch);
   return {message:'已关闭该线路的电脑操作授权。'};
  }
  const p=accountSettings(db,row)?.policy??defaults(db),target=desktop(s.route);
  if(!target||!s.supported||!context||!p.enabled||!p.approval||!hosts.some(h=>h.id==='local'))fail('请检查个人线路、待确认通知和微信会话。');
  db.prepare('INSERT OR REPLACE INTO desktop_approval_routes VALUES(?,?,?)').run(row.epoch,s.route,target.identity);
  return {message:'已保存。首次使用请在 Codex /hooks 核对并信任微信桥 PermissionRequest。仅对之后发起的电脑任务生效。'};
 }
 if(action==='queue-approval-off'||action==='queue-approval-on'){
  if(s.queueApproval===undefined)fail('仅支持已登记的个人 Queue 线路。');
  if(action==='queue-approval-off'){
   db.prepare('DELETE FROM queue_approval_routes WHERE route_key=? AND epoch=?').run(s.route,row.epoch);
   return {message:'已关闭此线路的操作授权。'};
  }
  const p=accountSettings(db,row)?.policy??defaults(db);
  if(!context||!s.supported||!p.enabled||!p.approval||quietNow(p))fail('请检查个人线路、待确认通知和免打扰时段。');
  db.prepare('INSERT OR REPLACE INTO queue_approval_routes VALUES (?,?,?)').run(row.epoch,s.route,0);
  return {message:'已开启审批转发。请在 Codex /hooks 信任微信桥，并在微信选中该线路。聊天权限由桌面设置，完全访问不会触发审批。'};
 }
 if(action==='notify-stop'&&s.watch){
  atomic(db,()=>{
   db.prepare('UPDATE task_watch SET enabled=0 WHERE id=?').run(s.watch);
   db.prepare("UPDATE task_runs SET status='cancelled',ended=? WHERE watch=? AND ended IS NULL").run(Date.now(),s.watch);
   db.prepare("DELETE FROM task_manifest WHERE run IN (SELECT id FROM task_runs WHERE watch=?)").run(s.watch);
  });
  return {message:'已停止该来源的自动通知。'};
 }
 if(!context||!s.supported)fail('请检查桌面对话并先在个人微信发一条消息。');
 if(action==='notify-start'&&!s.watch&&typeof input.files==='boolean'){
  const h=hosts.find(h=>h.id==='local');
  if(!h)fail('缺少本机授权。');
  atomic(db,()=>enable(db,row,h,s.route,s.label,desktop(s.route),input.files,s.schedule,!!s.schedule&&input.review===true));
  return {message:'已授权这条个人线路，从下一次电脑任务开始监听。'};
 }
 if(action!=='notify-run'||!s.watch||s.schedule)fail('请先启用个人线路。');
 const w=db.prepare('SELECT * FROM task_watch WHERE id=?').get(s.watch);
 const p=policyFor(db,w,hosts.find(h=>h.id===w.host));
 if(!p.enabled||!p.completion||!p.files||quietNow(p))fail('请检查任务完成、附件授权和免打扰。');
 const turn=randomUUID();
 begin(db,w,turn,Date.now());
 try{
  const {stdout}=await promisify(execFile)(process.execPath,['-e',"console.log('<!doctype html><meta charset=utf-8><h1>微信桥测试任务完成</h1><p>'+process.argv[1]+'</p>')",turn.slice(0,8)],{windowsHide:true,timeout:10000});
  atomic(db,()=>finish(db,w,turn,Date.now(),'done',[{name:'微信桥测试-'+turn.slice(0,8)+'.html',data:Buffer.from(stdout)}]));
  return {message:'测试任务已完成，请刷新通知记录核对。'};
 }catch{atomic(db,()=>finish(db,w,turn,Date.now(),'failed'));fail('测试任务失败。')}
}
