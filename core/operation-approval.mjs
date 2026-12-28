import {permissionTurn,queueSource} from './queue-permission.mjs';
import {desktop} from './task-events.mjs';
import {randomInt,randomUUID} from 'node:crypto';
import {accountSettings,defaults,personalContext,notificationPolicy,quietNow} from './notifications.mjs';

export const approvalSchema = `
 CREATE TABLE IF NOT EXISTS queue_approval_routes(
   epoch TEXT NOT NULL,route_key TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS desktop_approval_routes(
   epoch TEXT NOT NULL,route_key TEXT PRIMARY KEY,identity TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS operation_approvals(
   request TEXT PRIMARY KEY, epoch TEXT NOT NULL, host TEXT NOT NULL, event TEXT NOT NULL,
   created INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, ended INTEGER);
`;
export const operationCommand = /^(?:待授权|\/pending|(?:同意|拒绝|\/approve|\/deny)\s*[0-9]{6})$/iu;
// Only relay a whole, short, displayable action. Never truncate an approval.
export const displayableCommand = value => typeof value==='string' && value.length<=180 &&
 /^[\p{L}\p{N}][\p{L}\p{N} ._/@-]*$/u.test(value) && !/(?:token|password|secret|credential|api.?key|[\w-]{32,}|(?:^|\s)\/|www\.|\.env\b)/iu.test(value);
// Only the local Queue worker can supply this capability (never HTTP/JSON).
export const queueScope=Symbol('local queue');
export function queueAuthorized(db,epoch,key,time=Date.now()){
 return !!db.prepare(`SELECT 1 FROM queue_approval_routes s
 JOIN codex_queue_routes q USING(epoch,route_key)
 JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id
 JOIN accounts a ON a.id=q.account_id AND a.active=1 AND a.epoch=q.epoch
 WHERE s.epoch=? AND s.route_key=? AND (s.expires=0 OR s.expires>?)`).get(epoch,key,time);
}
const desktopScope=Symbol('desktop approval');
export function desktopGrant(db,key){
 return db.prepare(`SELECT s.epoch,s.identity,q.account_id,q.title FROM desktop_approval_routes s
 JOIN codex_queue_routes q USING(epoch,route_key)
 JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id
 JOIN accounts a ON a.id=q.account_id AND a.active=1 AND a.epoch=s.epoch
 WHERE s.route_key=?`).get(key);
}
export function createApprovals(db,{directory,account,event,enqueue,inRoom,now=()=>Date.now(),ttl=90000}){
 const pending=new Map(),used=new Set();
 db.prepare("UPDATE operation_approvals SET state='interrupted',ended=? WHERE state='waiting'").run(now());
 const allowed=(host,row,key,identity)=>{
  if(key){
   const p=accountSettings(db,row)?.policy??defaults(db);
   return row.active&&host.id==='local'&&host.accounts.includes(row.id)&&p.enabled&&p.approval&&!quietNow(p)&&
    (identity ? desktopGrant(db,key)?.identity===identity :
      queueAuthorized(db,row.epoch,key,now())&&!!db.prepare('SELECT 1 FROM active_windows WHERE epoch=? AND route_key=?').get(row.epoch,key));
  }
  const p=notificationPolicy(db,host,row);
  return row.active&&host.id==='local'&&host.accounts.includes(row.id)&&p.enabled&&p.approval&&!quietNow(p);
 };
 function valid(a){
  const row=account(a.row.id);
  return row?.epoch===a.row.epoch&&row.conversation===a.row.conversation&&allowed(a.host,row,a.key,a.identity)&&
    (a.identity||!inRoom(row))&&!a.signal.aborted&&now()<a.expires;
 }
 function sent(a){
  return db.prepare('SELECT state FROM deliveries WHERE epoch=? AND request_id=? AND reply=?').get(a.row.epoch,a.id,a.event)?.state;
 }
 function end(a,state){
  if(!pending.delete(a.code))return;
  clearInterval(a.timer);
  a.signal.removeEventListener('abort',a.abort);
  try{
   db.prepare("UPDATE operation_approvals SET state=?,ended=? WHERE request=? AND state='waiting'").run(state,now(),a.id);
   db.prepare("UPDATE deliveries SET state='expired' WHERE request_id=? AND epoch=? AND state='queued'").run(a.id,a.row.epoch);
  }finally{
   queueMicrotask(()=>{
    let ok=false;
    try{ok=state==='approved'&&valid(a)&&db.prepare('SELECT state FROM operation_approvals WHERE request=?').get(a.id)?.state==='approved'}catch{}
    a.resolve(ok);
   });
  }
 }
 function check(a){
  try{
   if(!valid(a))end(a,now()>=a.expires?'expired':'cancelled');
   else if(!['queued','sending','accepted'].includes(sent(a)))end(a,'undelivered');
  }catch{end(a,'failed')}
 }
 function desktopRequest(host,args,signal){
  if(host.id!=='local'||typeof args?.route!=='string'||!args.identity||!displayableCommand(args.command))return null;
  if(Object.hasOwn(args,'queueEvent')){
   if(!directory||typeof args.queueEvent!=='string'||!args.turn)return null;
   const route=args.route;
   const target=desktop(route);
   if(!target||target.identity!==args.identity)return null;
   const grant=db.prepare('SELECT epoch,account_id,title FROM codex_queue_routes WHERE route_key=?').get(route);
   if(!grant||!queueAuthorized(db,grant.epoch,route,now()))return null;
   const row=account(grant.account_id);
   if(!row||row.epoch!==grant.epoch||!allowed(host,row,route))return null;
   const proof=permissionTurn(target.file,args.turn);
   if(proof?.source!=='queue'||queueSource(directory,row.epoch,route,proof)!==args.queueEvent)return null;
   return request(host,{account:row.id,conversation:row.conversation,label:grant.title,event:args.queueEvent,
     escalated:args.escalated===true,command:args.command,[queueScope]:route},signal);
  }
  const grant=desktopGrant(db,args.route);
  if(!grant||grant.identity!==args.identity)return null;
  const row=account(grant.account_id);
  if(!row||row.epoch!==grant.epoch||!allowed(host,row,args.route,grant.identity))return null;
  const source=db.prepare(personalContext).get(row.epoch);
  if(!source)return null;
  return request(host,{account:row.id,conversation:row.conversation,label:grant.title,event:source.id,
    escalated:args.escalated===true,command:args.command,[queueScope]:args.route,[desktopScope]:grant.identity},signal);
 }
 function request(host,args,signal){
  if(!args||typeof args.label!=='string'||signal.aborted||!displayableCommand(args.command)||
     !/^[\p{L}\p{N} _·.-]{1,60}$/u.test(args.label)||typeof args.event!=='string'||typeof args.account!=='string')return false;
  const key=args[queueScope],identity=args[desktopScope];
  const row=account(args.account);
  if(!row||row.conversation!==args.conversation||!allowed(host,row,key,identity)||(!identity&&inRoom(row)))return false;
  const source=event(args.event,row.epoch);
  if(!source?.token)return false;
  const meta=JSON.parse(source.content);
  if(meta.room_id||meta.delegated_room||(!identity&&(meta.bridge_command||meta.route_key!==key))||
    pending.size>=32)return false;
  let code;
  do{code=String(randomInt(100000,1000000))}while(used.has(code));
  used.add(code);
  const id='permission-'+randomUUID(),expires=now()+ttl;
  const multiple=mineFor(row).length>0;
  const notice=(identity?'【电脑操作授权 · ':'【操作授权 · ')+args.label+'】\n'+(args.escalated?'需在沙箱外执行。\n':'')+'仅本次执行 '+args.command+'\n'+
    '请在 '+Math.ceil(ttl/1000)+' 秒内'+(multiple?'带编号回复「同意 '+code+'」或「拒绝 '+code+'」。':'直接回复「同意」或「拒绝」。\n编号 '+code+'（多项待授权时使用）')+'\n不回复将取消。';
  db.prepare("INSERT INTO operation_approvals VALUES(?,?,?,?,?,?,'waiting',NULL)").run(id,row.epoch,host.id,args.event,now(),expires);
  return new Promise(resolve=>{
   const a={host,row,key,identity,event:args.event,id,code,created:expires-ttl,expires,resolve,signal,label:args.label,command:args.command};
   pending.set(code,a);
   a.abort=()=>end(a,'cancelled');
   signal.addEventListener('abort',a.abort,{once:true});
   a.timer=setInterval(()=>check(a),500);
   if(!enqueue(row,id,notice,args.event))end(a,'undelivered');
  });
 }
 function mineFor(row){
  return [...pending.values()].filter(a=>a.row.epoch===row.epoch&&a.row.id===row.id&&a.row.conversation===row.conversation&&valid(a));
 }
 function handles(row,input){
  return operationCommand.test(input)||(/^(同意|拒绝|\/approve|\/deny)$/iu.test(input)&&mineFor(row).length>0);
 }
 function respond(row,input,time){
  let code=input.match(/\d{6}$/u)?.[0];
  for(const a of pending.values())if(a.row.epoch===row.epoch)check(a);
  const mine=mineFor(row);
  if(inRoom(row)&&!mine.some(a=>a.identity))return '请回到原个人线路处理操作授权。';
  const list=/^(待授权|\/pending)$/iu.test(input);
  if(!code&&!list){
   if(!/^(同意|拒绝|\/approve|\/deny)$/iu.test(input)||!mine.length)return '当前没有待授权操作。';
   if(mine.length===1){
    const only=mine[0];
    if(!time||Math.floor(time/1000)<Math.floor(only.created/1000))return '消息时间无法匹配，请回复编号。';
    code=only.code;
   }
  }
  if(!code){
   const open=mine.filter(a=>valid(a)&&sent(a)==='accepted');
   if(!open.length)return '当前没有待授权操作。';
   const lines=['待授权 '+mine.length+' 项',mine.length===1?'直接回复「同意」或「拒绝」。':'请带编号回复，例如「同意 '+open[0].code+'」或「拒绝 '+open[0].code+'」。'];
   if(open.length<mine.length)lines.push('部分申请正在送达。');
   for(const a of open){
    const line=a.code+' · '+a.label+' · '+a.command+' · 剩余 '+Math.ceil((a.expires-now())/1000)+' 秒';
    if(lines.join('\n').length+line.length>3650){lines.push('其余请查看原申请。');break}
    lines.push(line);
   }
   return lines.join('\n');
  }
  const a=mine.find(x=>x.code===code);
  if(a)check(a);
  if(!a||!pending.has(code)||!valid(a)||sent(a)!=='accepted')return '申请不存在、未送达或已失效，请查看「待授权」。';
  const yes=/^(同意|\/approve)/iu.test(input);
  end(a,yes?'approved':'denied');
  return yes?'已收到本次同意，执行结果以原任务回复为准。':'已拒绝本次操作。';
 }
 function canDeliver(id){
  const a=[...pending.values()].find(x=>x.id===id);
  if(!a)return false;
  check(a);
  return pending.has(a.code);
 }
 return {desktopRequest,request,handles,respond,canDeliver,close(){for(const a of pending.values())end(a,'interrupted')}};
}
