import {linkPolicy,linkError} from './links.mjs';
import {describe,pageKey} from './approval-detail.mjs';
import {permissionTurn,queueSource} from './queue-permission.mjs';
import {desktop} from './task-events.mjs';
import {autoReviewOrigin} from './desktop-reveals.mjs';
import {createHash,randomInt,randomUUID} from 'node:crypto';
import {accountSettings,defaults,personalContext,notificationPolicy,quietNow} from './notifications.mjs';

import { approvalCounts, invalidateTurn, desktopPrompt } from '../adapters/conversation/task-status.mjs';
export const approvalSchema = `
 CREATE TABLE IF NOT EXISTS queue_approval_routes(
   epoch TEXT NOT NULL,route_key TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS desktop_approval_routes(
   epoch TEXT NOT NULL,route_key TEXT PRIMARY KEY,identity TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS approval_views(
   request TEXT PRIMARY KEY,account TEXT NOT NULL,epoch TEXT NOT NULL,digest TEXT UNIQUE NOT NULL,
   first_get INTEGER,first_status TEXT);
 CREATE TABLE IF NOT EXISTS approval_attempts(
   request TEXT NOT NULL,epoch TEXT NOT NULL,attempt INTEGER NOT NULL,at INTEGER NOT NULL,
   result TEXT NOT NULL,code TEXT,PRIMARY KEY(request,epoch,attempt));
 CREATE TABLE IF NOT EXISTS approval_details(
   request TEXT PRIMARY KEY, account TEXT NOT NULL, epoch TEXT NOT NULL, content TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS operation_approvals(
   request TEXT PRIMARY KEY, epoch TEXT NOT NULL, host TEXT NOT NULL, event TEXT NOT NULL,
   created INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, ended INTEGER);
`;
export const operationCommand = /^(?:待授权|\/pending|(?:同意|允许一次|拒绝|\/approve|\/deny)\s*[0-9]{6})$/iu;
// Only relay a whole, short, displayable action. Never truncate an approval.
export const displayableCommand = value => typeof value==='string' && value.length<=180 &&
 /^[\p{L}\p{N}][\p{L}\p{N} ._/@-]*$/u.test(value) && !/(?:token|password|secret|credential|api.?key|[\w-]{32,}|(?:^|\s)\/|www\.|\.env\b)/iu.test(value);
// Native hooks only. Keep ordinary senders on the short command policy.
// Render each line as data. Do not pass code payloads, links or credentials to chat.
const pageDigest = key => createHash('sha256').update(key).digest('hex');
const nativeScope=Symbol('native hook');
export function nativeCommand(cmd){
 if(displayableCommand(cmd))return true;
 if(typeof cmd!=='string'||cmd.length>1400||Buffer.byteLength(cmd)>2600||
    /[^\p{L}\p{N} ._/@:=$(){};|&'"\\,\[\]!?+\-\n\r]/u.test(cmd)||
    /\r(?!\n)|\/\/|\\\\|(?:^|[^\w])www\.|\.env\b|[\w-]{32,}|(?:token|password|passwd|secret|credential|api.?key|private.?key|authorization|cookie|bearer|密钥|密码|口令|凭据|验证码|令牌|密文|证书|签名|授权码|access.?key|connectionstring|\.pem\b|\.pfx\b|\.npmrc|\.ssh|env:)/iu.test(cmd))return false;
 const lines=cmd.split(/\r?\n/);
 return lines.length<=24&&lines.every(line=>line.split(';').every(part=>
   /^(?:git (?:status|diff|log|show|ls-files)|node --(?:test|check)|npm (?:test|run)|Get-FileHash|Get-Item|Get-ChildItem|Get-Content|Select-String|Set-Location|if\s*\(\$LASTEXITCODE\)\s*\{\s*exit 1\s*\})(?: |$)/iu.test(part.trim())&&
   !/[|&$(){}]/.test(part.replace(/^\s*if\s*\(\$LASTEXITCODE\)\s*\{\s*exit 1\s*\}\s*$/iu,''))));
}
// Separate wire shape: an older bridge must never ask without showing the directory.
const locationScope=Symbol('native working directory');
export function reviewableInspection(cwd,cmd){
 if(typeof cwd!=='string'||cwd.length>240||!/^(?:[A-Za-z]:[\\/]|\/)[\p{L}\p{N} _./\\()-]+$/u.test(cwd)||
    /(?:^|[\\/])\.|[\\/]{2}|token|secret|password|credential|密钥|密码|[\w-]{32,}/iu.test(cwd))return false;
 if(!nativeCommand(cmd)||/[^\p{L}\p{N} ._:/\\"()\r\n-]/u.test(cmd))return false;
 return cmd.split(/\r?\n/).every(line=>
   /^(?:Get-FileHash|Get-Item) -LiteralPath "(?:[a-z]:[\\/]|\/)?[\p{L}\p{N} _./\\()-]+"$/iu.test(line)&&
   !/(?:[\\/" ])\.{1,2}[\\/]|[\\/]{2}/u.test(line));
}
function renderCommand(cmd){
 return displayableCommand(cmd)?cmd:'\n'+cmd.split(/\r?\n/).map(line=>'│ '+line).join('\n');
}
// Only the local Queue worker can supply this capability (never HTTP/JSON).
export const queueScope=Symbol('local queue');
export function queueAuthorized(db,epoch,key,time=Date.now()){
 return !!db.prepare(`SELECT 1 FROM queue_approval_routes s
 JOIN codex_queue_routes q USING(epoch,route_key)
 JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id
 JOIN accounts a ON a.id=q.account_id AND a.active=1 AND a.epoch=q.epoch
 WHERE s.epoch=? AND s.route_key=? AND (s.expires=0 OR s.expires>?)`).get(epoch,key,time);
}
export const safePrompt=p=>p&&typeof p.server==='string'&&/^[\w.-]{1,64}$/.test(p.server)&&
    typeof p.message==='string'&&p.message.length<=180&&/^[\p{L}\p{N} .,:/_?！？，。()-]+$/u.test(p.message)&&
    !/password|passwd|token|credential|secret|cookie|bearer|authorization|api.?key|密码|密钥|口令|验证码|令牌|always|permanent|永远|始终|[\w-]{40,}/i.test(p.message)&&
    (!p.message.includes('://')||/^Allow (upload to|download from) https:\/\/[a-z0-9.-]+\??$/i.test(p.message));
export const mcpScope=Symbol('correlated MCP request');
const detailScope=Symbol('checked detail');
const reasonScope=Symbol('approval description');
const desktopScope=Symbol('desktop approval');
export function desktopGrant(db,key){
 return db.prepare(`SELECT s.epoch,s.identity,q.account_id,q.title FROM desktop_approval_routes s
 JOIN codex_queue_routes q USING(epoch,route_key)
 JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id
 JOIN accounts a ON a.id=q.account_id AND a.active=1 AND a.epoch=s.epoch
 WHERE s.route_key=?`).get(key);
}
export function createApprovals(db,{directory,account,event,enqueue,inRoom,now=()=>Date.now(),ttl=90000}){
 let reviewOrigin;
 const pending=new Map(),used=new Set(),localNotices=new Map();
 db.prepare("UPDATE operation_approvals SET state='interrupted',ended=? WHERE state='waiting'").run(now());
 const allowed=(host,row,key,identity,notice=false)=>{
  if(key){
   const p=accountSettings(db,row)?.policy??defaults(db);
   return row.active&&host.id==='local'&&host.accounts.includes(row.id)&&p.enabled&&p.approval&&!quietNow(p)&&
    (identity ? desktopGrant(db,key)?.identity===identity :
      queueAuthorized(db,row.epoch,key,now())&&(notice||!!db.prepare('SELECT 1 FROM active_windows WHERE epoch=? AND route_key=?').get(row.epoch,key)));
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
  if(a.key)invalidateTurn(a.row.id,a.row.epoch,a.key);
  clearInterval(a.timer);
  a.signal.removeEventListener('abort',a.abort);
  try{
   db.prepare("UPDATE operation_approvals SET state=?,ended=? WHERE request=? AND state='waiting'").run(state,now(),a.id);
   if(a.detail&&(sent(a)==='accepted'||a.opened&&['approved','denied'].includes(state))){
    const {kind,name,scope,cwd,body}=a.detail;
    const snapshot={label:a.label,reason:a.reason,code:a.code,kind,name,scope,cwd,body};
    try{
     db.prepare('INSERT OR IGNORE INTO approval_details VALUES(?,?,?,?)').run(a.id,a.row.id,a.row.epoch,JSON.stringify(snapshot));
     db.prepare("DELETE FROM approval_details WHERE epoch=? AND request NOT IN (SELECT request FROM operation_approvals WHERE epoch=? AND state!='waiting' ORDER BY ended DESC,rowid DESC LIMIT 50)").run(a.row.epoch,a.row.epoch);
    }catch{/* A history write must never affect the decision. */}
   }
   db.prepare("UPDATE deliveries SET state='expired' WHERE request_id=? AND epoch=? AND state='queued'").run(a.id,a.row.epoch);
  }finally{
   queueMicrotask(()=>{
    let ok=false;
    try{ok=state==='approved'&&valid(a)&&db.prepare('SELECT state FROM operation_approvals WHERE request=?').get(a.id)?.state==='approved'}catch{}
    // Only a native PermissionRequest can abstain. A rejection always denies.
    const fallback=state==='expired'||state==='undelivered';
    a.resolve(a.native && fallback && !a.signal.aborted ? null : ok);
   });
  }
 }
 function check(a){
  try{
   if(!valid(a))end(a,now()>=a.expires?'expired':'cancelled');
   else if(!['queued','sending','accepted'].includes(sent(a)))end(a,'undelivered');
  }catch{end(a,'failed')}
 }
 function forward(host,args,row,label,eventId,identity,signal){
  const key=args.route;
  const d=args.description;
  const reason=typeof d==='string'&&d.length<=180&&/^[\p{L}\p{N} ，。？！、（）·《》：；,.!?「」()-]+$/u.test(d)&&
    !/(密码|密钥|口令|cookie|bearer|passwd|authorization|www\.|https?[:：]|\.[a-z]{2,}(?:\b|$)|凭据|令牌|验证码|token|password|secret|credential|api.?key|[a-z0-9-]{24,}|\d{7,})/iu.test(d)?d:'';
  const detail=args[detailScope];
  const url=detail&&reviewOrigin?reviewOrigin+'/workbench/profile?approval='+pageKey():null;
  if(detail&&(!url||linkError(url,linkPolicy(db,row.epoch))))args={...args,desktopOnly:true,limit:'page'};
  if(args.desktopOnly===true){
   // Inform without creating an approvable item or disclosing the original script.
   if(!identity&&!args.privateNotice&&inRoom(row))return null;
   const e=event(eventId,row.epoch);
   if(!e?.token)return null;
   const meta=JSON.parse(e.content);
   if(meta.room_id||meta.delegated_room||(!identity&&!args.privateNotice&&(meta.bridge_command||meta.route_key!==key)))return null;
   for(const [id,n] of localNotices)if(n.expires<=now())localNotices.delete(id);
   if(localNotices.size>=32)return null;
   const id='permission-local-'+randomUUID();
   localNotices.set(id,{privateNotice:args.privateNotice,fromHook:!args.reveal,expires:now()+ttl,host,row,key,identity});
   const why=new Map([
    ['page','即页未就绪或链接被禁用'],['directory','执行路径与实际目录不一致'],
    ['scope','请求包含不支持的权限或参数'],['size','操作原文超过即页展示上限'],
    ['sensitive','操作内容可能包含敏感信息或不可见字符'],['environment','包含未确认安全的环境变量引用']
   ]).get(args.limit)||'无法完整展示操作原文';
   const text=args.reveal==='declined'?'【电脑审批提醒 · '+label+'】\n浏览器或 MCP 请求无法在当前线路安全确认，直连任务已拒绝本次操作。':args.reveal?'【电脑审批提醒 · '+label+'】\nCodex 已弹出'+args.reveal+'审批，请在电脑或已配对的手机 ChatGPT App → Codex 中查看原对话。此提醒不能用于授权。':['【请在电脑审批 · '+label+'】',reason?'申请说明：'+reason:'申请说明未提供或含敏感信息。',
     args.escalated?'操作：在沙箱外执行命令':'操作：'+(detail?.kind||(['MCP 工具','文件修改'].includes(args.kind)?args.kind:'执行命令')),
     why+'，已隐藏操作原文。','请在电脑核对原文，选择允许一次或拒绝。微信回复无效。'].join('\n');
   if(!enqueue(row,id,text,eventId))localNotices.delete(id);
   return null;
  }
  return request(host,{account:row.id,conversation:row.conversation,label,event:eventId,
    escalated:args.escalated===true,command:args.command,[nativeScope]:true,[detailScope]:detail&&{...detail,url},[locationScope]:args.inspection?.cwd,[queueScope]:key,[desktopScope]:identity,[reasonScope]:reason},signal);
 }
 function desktopRequest(host,args,signal){
  if(args?.reveal!==undefined||args?.privateNotice!==undefined)return null;
  if(args?.detail!==undefined){
   if(!args.turn||args.command!==undefined||args.desktopOnly||args.inspection!==undefined)return null;
   const detail=describe(args.detail);
   if(!detail)return null;
   args={...args,kind:detail.kind,[detailScope]:detail,command:'review'};
  }else if(!args?.desktopOnly&&args?.kind!==undefined)return null;
  if(args?.inspection!==undefined){
   if(!args.turn||args.command!==undefined||args.desktopOnly||!reviewableInspection(args.inspection?.cwd,args.inspection?.command))return null;
   args={...args,command:args.inspection.command};
  }
  if(host.id!=='local'||typeof args?.route!=='string'||!args.identity||signal.aborted||(!args.desktopOnly&&!nativeCommand(args.command)))return null;
  if(Object.hasOwn(args,'queueEvent')){
   if(!directory||typeof args.queueEvent!=='string'||!args.turn)return null;
   const route=args.route;
   const target=desktop(route);
   if(!target||target.identity!==args.identity)return null;
   const grant=db.prepare('SELECT epoch,account_id,title FROM codex_queue_routes WHERE route_key=?').get(route);
   if(!grant||!queueAuthorized(db,grant.epoch,route,now()))return null;
   const row=account(grant.account_id);
   if(!row||row.epoch!==grant.epoch||!allowed(host,row,route))return null;
   const proof=permissionTurn(target.file,args.turn,args.escalated===true,args.kind);
   if(proof?.source!=='queue'||queueSource(directory,row.epoch,route,proof)!==args.queueEvent)return null;
   return forward(host,args,row,grant.title,args.queueEvent,undefined,signal);
  }
  const grant=desktopGrant(db,args.route);
  if(!grant||grant.identity!==args.identity)return null;
  const row=account(grant.account_id);
  if(!row||row.epoch!==grant.epoch||!allowed(host,row,args.route,grant.identity))return null;
  const source=db.prepare(personalContext).get(row.epoch);
  if(!source)return null;
  if(args.desktopOnly===true||args.inspection||args[detailScope]){
   const target=desktop(args.route);
   if(!target||target.identity!==args.identity||permissionTurn(target.file,args.turn,args.escalated===true,args.kind)?.source!=='composer')return null;
  }
  return forward(host,args,row,grant.title,source.id,grant.identity,signal);
 }
 function request(host,args,signal){
  if(args?.mcp!==undefined&&!args[queueScope]){
   const p=args.mcp;
   const row=account(args.account);
   if(!row||args.conversation!==row.conversation||!allowed(host,row)||signal.aborted||inRoom(row))return false;
   if(!p?.message){
    const e=event(args.event,row.epoch);
    if(e?.token&&JSON.parse(e.content).route_key==null)forward(host,{desktopOnly:true,reveal:'declined'},row,'MCP',args.event);
    return false;
   }
   if(!safePrompt(p))return false;
   args={...args,command:'MCP',[reasonScope]:p.server+' · '+p.message};
  }
  if(args?.[mcpScope]&&args[queueScope]){
   const key=args[queueScope],row=account(args.account),p=args[mcpScope];
   if(!row||row.conversation!==args.conversation||!allowed(host,row,key,undefined,true)||signal.aborted)return false;
   const source=event(args.event,row.epoch);
   if(!source?.token)return false;
   const meta=JSON.parse(source.content);
   if(meta.room_id||meta.delegated_room||meta.bridge_command||meta.route_key!==key)return false;
   const label=db.prepare('SELECT title FROM codex_queue_routes WHERE epoch=? AND route_key=?').get(row.epoch,key)?.title;
   if(!label)return false;
   if(!safePrompt(p)||!allowed(host,row,key)||inRoom(row)){
    const latest=db.prepare(personalContext).get(row.epoch);
    if(latest)forward(host,{desktopOnly:true,privateNotice:true,route:key,reveal:'declined'},row,label,latest.id);
    return false;
   }
   args={...args,label,command:'MCP', [reasonScope]:p.server+' · '+p.message};
  }
  if(!args||typeof args.label!=='string'||signal.aborted||!(args[nativeScope]?nativeCommand:displayableCommand)(args.command)||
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
  const place=args[locationScope]?'执行目录（跨目录）：'+args[locationScope]+'\n':'';
  const detail=args[detailScope];
  if(detail) {
   db.prepare('DELETE FROM approval_views WHERE rowid IN (SELECT rowid FROM approval_views ORDER BY rowid DESC LIMIT -1 OFFSET 499)').run();
   db.prepare('INSERT INTO approval_views(request,account,epoch,digest) VALUES(?,?,?,?)').run(id,row.id,row.epoch,pageDigest(detail.url.split('approval=')[1]));
  }
  const notice=detail?['【操作授权 · '+args.label+'】',args[reasonScope]||'有一项操作需要你确认。',
    '点击下方链接核对操作，在页面上点「允许一次」或「拒绝」。',detail.url,
    '请在电脑时间 '+new Date(expires).toLocaleTimeString('zh-CN',{hour12:false})+' 前处理，超时转回电脑审批。'].filter(Boolean).join('\n'):(identity?'【电脑操作授权 · ':'【操作授权 · ')+args.label+'】\n'+(args.escalated?'需在沙箱外执行。\n':'')+(args[reasonScope]?'申请说明：'+args[reasonScope]+'\n':'')+place+'仅本次执行 '+renderCommand(args.command)+'\n'+
    '请在 '+Math.ceil(ttl/1000)+' 秒内'+(multiple?'带编号回复「同意 '+code+'」或「拒绝 '+code+'」。':'直接回复「允许一次」或「拒绝」，也可回复「同意」。\n编号 '+code+'（多项待授权时使用）')+(args[nativeScope]?'\n超时转回电脑审批，不会自动允许。':'\n不回复将取消。');
  db.prepare("INSERT INTO operation_approvals VALUES(?,?,?,?,?,?,'waiting',NULL)").run(id,row.epoch,host.id,args.event,now(),expires);
  return new Promise(resolve=>{
   const a={place,detail,reason:args[reasonScope],native:args[nativeScope]===true,host,row,key,identity,event:args.event,id,code,created:expires-ttl,expires,resolve,signal,label:args.label,command:args.command};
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
  return operationCommand.test(input)||(/^(同意|允许一次|拒绝|\/approve|\/deny)$/iu.test(input)&&mineFor(row).length>0);
 }
 function respond(row,input,time){
  let code=input.match(/\d{6}$/u)?.[0];
  for(const a of pending.values())if(a.row.epoch===row.epoch)check(a);
  const mine=mineFor(row);
  if(inRoom(row)&&!mine.some(a=>a.identity))return '请回到原个人线路处理操作授权。';
  const list=/^(待授权|\/pending)$/iu.test(input);
  if(!code&&!list){
   if(!/^(同意|允许一次|拒绝|\/approve|\/deny)$/iu.test(input)||!mine.length)return '当前没有待授权操作。';
   if(mine.length===1){
    const only=mine[0];
    if(!time||Math.floor(time/1000)<Math.floor(only.created/1000))return '消息时间无法匹配，请回复编号。';
    code=only.code;
   }
  }
  if(!code){
   const open=mine.filter(a=>valid(a)&&sent(a)==='accepted');
   if(!open.length)return '当前没有待授权操作。';
   const lines=['待授权 '+mine.length+' 项',open.some(a=>a.detail)?'有即页的申请可在页面核对并直接决定。':mine.length===1?'直接回复「允许一次」或「拒绝」，也可回复「同意」。':'请带编号回复，例如「同意 '+open[0].code+'」或「拒绝 '+open[0].code+'」。'];
   if(open.length<mine.length)lines.push('部分申请正在送达。');
   for(const a of open){
    const line=a.code+' · '+a.label+' · '+(a.detail?a.detail.kind+' '+a.detail.url:a.place+renderCommand(a.command))+' · 剩余 '+Math.ceil((a.expires-now())/1000)+' 秒';
    if(lines.join('\n').length+line.length>3650){lines.push('其余请查看原申请。');break}
    lines.push(line);
   }
   return lines.join('\n');
  }
  const a=mine.find(x=>x.code===code);
  if(a)check(a);
  if(!a||!pending.has(code)||!valid(a)||sent(a)!=='accepted')return '申请不存在、未送达或已失效，请查看「待授权」。';
  const yes=/^(同意|允许一次|\/approve)/iu.test(input);
  if(yes&&a.detail&&(!a.opened||!reviewOrigin||new URL(a.detail.url).origin!==reviewOrigin||linkError(a.detail.url,linkPolicy(db,row.epoch))||!input.endsWith(a.code)))return '请打开即页核对操作，再点击「允许一次」或「拒绝」。';
  end(a,yes?'approved':'denied');
  return yes?'已收到本次同意，执行结果以原任务回复为准。':'已拒绝本次操作。';
 }
 // The reply event stays immutable. A new context may change only the transport token.
 function prepareDelivery(id,epoch,original){
  const a=[...pending.values()].find(x=>x.id===id&&x.row.epoch===epoch);
  if(!a)return; // Reminder only, no decision is waiting.
  if(!valid(a)||a.sending||a.workspaceOnly||sent(a)!=='queued')return false;
  let target=original;
  if(a.retry){
   if(a.retry.due>now())return false;
   if(a.retry.refresh){
    const latest=db.prepare(personalContext).get(epoch);
    if(latest?.token&&latest.seq>a.retry.after)target=latest;
   }
  }
  const attempt=a.retry?2:1;
  const after=db.prepare('SELECT max(seq) AS n FROM events WHERE epoch=?').get(epoch).n;
  a.sending=true;
  return {token:target.token,remaining:Math.max(1,Math.ceil((a.expires-now())/1000)),
   finish(state,rejected,network){
    a.sending=false;
    const raw=String(network||rejected||'');
    const code=/^(?:-?\d{1,16}(?:_-?\d{1,16})?|HTTP_\d{3}|[A-Z_]{2,48}|offline|upload)$/.test(raw)?raw:
      state==='accepted'?null:state==='expired'?'SESSION_EXPIRED':'UNCONFIRMED';
    db.prepare('INSERT OR IGNORE INTO approval_attempts VALUES(?,?,?,?,?,?)').run(id,epoch,attempt,now(),state,code);
    if(state!=='failed'||pending.get(a.code)!==a||!valid(a))return;
    const refresh=String(rejected).split('_').includes('-2');
    if(attempt===2){
     // No third send. Leave the authenticated page usable until the native deadline.
     if(refresh&&a.native&&a.detail){a.workspaceOnly=true;return 'approval_workspace_only'}
     return;
    }
    if(!refresh&&rejected!=='offline')return;
    const due=now()+3000;
    if(due>=a.expires)return;
    a.retry={due,refresh,after};
    return 'approval_retry';
   }};
 }
 function canDeliver(id){
  const n=localNotices.get(id);
  if(n){
   const row=account(n.row.id);
   return n.expires>now()&&row?.epoch===n.row.epoch&&row.conversation===n.row.conversation&&
    !!(n.privateNotice||n.identity||!inRoom(row))&&allowed(n.host,row,n.key,n.identity,n.privateNotice);
  }
  const a=[...pending.values()].find(x=>x.id===id);
  if(!a)return false;
  check(a);
  return pending.has(a.code);
 }
 function desktopReveal(host,key,kind,time,request){
  const label=new Map([['commandExecution','命令执行'],['fileChange','文件修改'],['permissions','权限申请'],['mcp','MCP 工具或浏览器'],['browserUpload','浏览器上传'],['browserDownload','浏览器下载'],['other','操作']]).get(kind);
  if(!label||host?.id!=='local'||!Number.isFinite(time)||time>now()||now()-time>20000)return;
  const target=desktop(key);
  if(!target)return;
  const proof=autoReviewOrigin(target.file,time);
  if(!proof)return;
  function alreadyNotified(row){
   desktopPrompt(row.id,row.epoch,key,proof,time,request);
   return [...localNotices.values()].some(n=>n.key===key&&n.fromHook&&n.expires>now()&&n.expires-ttl>=time-4000&&n.expires-ttl<=time);
  }
  if(proof.source==='queue'){
   const q=db.prepare('SELECT epoch,account_id,title FROM codex_queue_routes WHERE route_key=?').get(key);
   if(!q||!directory)return;
   const row=account(q.account_id);
   if(!row||row.epoch!==q.epoch||!allowed(host,row,key,undefined,true))return;
   const id=queueSource(directory,q.epoch,key,proof);
   if(id&&!alreadyNotified(row)){
    const source=db.prepare(personalContext).get(row.epoch);
    if(source)forward(host,{desktopOnly:true,privateNotice:true,route:key,reveal:label},row,q.title,source.id);
   }
   return;
  }
  const grant=desktopGrant(db,key);
  if(!grant||target.identity!==grant.identity||proof.source!=='composer')return;
  const row=account(grant.account_id);
  if(!row||row.epoch!==grant.epoch||!allowed(host,row,key,grant.identity))return;
  const source=db.prepare(personalContext).get(row.epoch);
  if(!alreadyNotified(row)&&source)forward(host,{desktopOnly:true,route:key,reveal:label},row,grant.title,source.id,grant.identity);
 }
 function records(accountId,epoch,id=null){
  // Never send command bodies or live action URLs with the list.
  const rows=db.prepare("SELECT o.request,o.created,o.ended,o.expires,o.state,d.body,h.content,(SELECT code FROM approval_attempts WHERE request=o.request AND epoch=o.epoch ORDER BY attempt DESC LIMIT 1) AS deliveryError FROM operation_approvals o LEFT JOIN deliveries d ON d.epoch=o.epoch AND d.reply=o.event AND d.request_id=o.request AND d.account_id=? LEFT JOIN approval_details h ON h.request=o.request AND h.account=? AND h.epoch=o.epoch WHERE o.epoch=? AND o.state!='waiting' ORDER BY o.ended DESC,o.rowid DESC LIMIT 50").all(accountId,accountId,epoch);
  return rows.filter(x=>!id||x.request==='permission-'+id).map(x=>{
   let saved={},lines=[];
   try{saved=JSON.parse(x.content)||{}}catch{}
   try{lines=JSON.parse(x.body).text.split('\n')}catch{}
   const label=saved.label||/^【(?:电脑)?操作授权 · ([^\n】]{1,120})】/u.exec(lines[0])?.[1]||'操作审批';
   const match=/^(终端命令|文件修改|MCP 工具) · ([\w-]+)$/u.exec(lines[1]);
   const scope=match&&['沙箱外执行','按原请求执行'].includes(lines[2])?lines[2]:'';
   const legacy=/^点击下方链接/.test(lines[2])?lines[1]:scope&&/^(?:打开即页|点击下方链接)/.test(lines[4])?lines[3]:lines.find(l=>l.startsWith('申请说明：'))?.slice(5);
   const item={key:x.request.slice('permission-'.length),created:x.created,ended:x.ended,expires:x.expires,state:x.state,label,
    kind:saved.kind||match?.[1],name:saved.name||match?.[2],scope:saved.scope||scope,reason:saved.reason||legacy,code:saved.code};
   return {key:item.key,created:item.created,ended:item.ended,state:item.state,label:item.label,reason:item.reason,...(x.deliveryError?{deliveryError:x.deliveryError}:{})};
  });
 }
 // Authorized native requests belong to the authenticated workspace independently of push receipts.
 // Text replies still require confirmed acceptance of the original notice.
 function pageAvailable(a){
  const delivery=sent(a);
  return delivery==='accepted'||((a.native||!!a.retry)&&['queued','sending'].includes(delivery));
 }
 function reviewDetail(accountId,epoch,key,observe=false){
  if(typeof key==="string"&&/^history-[a-f0-9-]{36}$/.test(key)){
   const row=account(accountId);
   if(!row||row.epoch!==epoch)return;
   return records(accountId,epoch,key.slice(8))[0];
  }
  if(key==='pending'||key===approvalCounts){
   const row=account(accountId);
   if(!row||row.epoch!==epoch)return;
   const items=[], counts=new Map();
   for(const a of pending.values()){
    if(!a.detail||a.row.id!==accountId||a.row.epoch!==epoch||!valid(a)||!pageAvailable(a)||
     !reviewOrigin||!a.detail.url.startsWith(reviewOrigin+'/workbench/profile?approval=')||linkError(a.detail.url,linkPolicy(db,epoch)))continue;
    if(key===approvalCounts){
     const prior=counts.get(a.key);
     counts.set(a.key,{count:(prior?.count??0)+1,expires:Math.min(prior?.expires??Infinity,a.expires)});
     continue;
    }
    items.push({retrying:sent(a)!=='accepted',path:a.detail.url.slice(reviewOrigin.length),label:a.label,reason:a.reason,kind:a.detail.kind,code:a.code,expires:a.expires});
   }
   if(key===approvalCounts)return counts;
   items.sort((a,b)=>a.expires-b.expires);
   const history=records(accountId,epoch);
   return {items,history};
  }
  // A GET never decides. A POST must recheck the original live request and account.
  const at=now();
  const track=status=>{
   if(observe)db.prepare('UPDATE approval_views SET first_get=?,first_status=? WHERE request=? AND first_get IS NULL').run(at,status,view.request);
  };
  const view=observe&&/^[a-f0-9]{48}$/.test(key)&&account(accountId)?.epoch===epoch&&db.prepare(
   'SELECT v.request,o.expires,o.state FROM approval_views v JOIN operation_approvals o USING(request,epoch) WHERE v.account=? AND v.epoch=? AND v.digest=?'
  ).get(accountId,epoch,pageDigest(key));
  for(const a of pending.values()){
   if(!a.detail||a.row.id!==accountId||a.row.epoch!==epoch||!valid(a)||
      a.detail.url!==reviewOrigin+'/workbench/profile?approval='+key||linkError(a.detail.url,linkPolicy(db,epoch)))continue;
   if(!pageAvailable(a)){
    if(view&&['queued','sending'].includes(sent(a))){track('confirming');return {status:'confirming'}}
    continue;
   }
   if(view)track(sent(a)==='accepted'?'ready':'workspace');
   a.opened=true;
   return {detail:a.detail,label:a.label,reason:a.reason,code:a.code,expires:a.expires,
    decide(choice){
     if(!['allow','deny'].includes(choice)||pending.get(a.code)!==a||!valid(a)||!pageAvailable(a)||
        a.detail.url!==reviewOrigin+'/workbench/profile?approval='+key||linkError(a.detail.url,linkPolicy(db,epoch)))return false;
     end(a,choice==='allow'?'approved':'denied');
     return true;
    }};
  }
  if(view){
   const status=view.state==='expired'||(view.state==='waiting'&&at>=view.expires)?'expired':
     view.state==='waiting'?'unavailable':'ended';
   track(status);
   return {status,expires:view.expires};
  }
 }
 function setReviewOrigin(origin){reviewOrigin=origin&&URL.parse(origin)?.protocol==='https:'&&new URL(origin).origin===origin?origin:null}
 return {prepareDelivery,setReviewOrigin,reviewDetail,desktopReveal,desktopRequest,request,handles,respond,canDeliver,close(){for(const a of pending.values())end(a,'interrupted')}};
}
