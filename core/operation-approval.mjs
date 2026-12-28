import {linkPolicy,linkError} from './links.mjs';
import {describe,pageKey} from './approval-detail.mjs';
import {permissionTurn,queueSource} from './queue-permission.mjs';
import {desktop} from './task-events.mjs';
import {autoReviewOrigin} from './desktop-reveals.mjs';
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
export const operationCommand = /^(?:待授权|\/pending|(?:同意|允许一次|拒绝|\/approve|\/deny)\s*[0-9]{6})$/iu;
// Only relay a whole, short, displayable action. Never truncate an approval.
export const displayableCommand = value => typeof value==='string' && value.length<=180 &&
 /^[\p{L}\p{N}][\p{L}\p{N} ._/@-]*$/u.test(value) && !/(?:token|password|secret|credential|api.?key|[\w-]{32,}|(?:^|\s)\/|www\.|\.env\b)/iu.test(value);
// Native hooks only. Keep ordinary senders on the short command policy.
// Render each line as data. Do not pass code payloads, links or credentials to chat.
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
  clearInterval(a.timer);
  a.signal.removeEventListener('abort',a.abort);
  try{
   db.prepare("UPDATE operation_approvals SET state=?,ended=? WHERE request=? AND state='waiting'").run(state,now(),a.id);
   db.prepare("UPDATE deliveries SET state='expired' WHERE request_id=? AND epoch=? AND state='queued'").run(a.id,a.row.epoch);
  }finally{
   queueMicrotask(()=>{
    let ok=false;
    try{ok=state==='approved'&&valid(a)&&db.prepare('SELECT state FROM operation_approvals WHERE request=?').get(a.id)?.state==='approved'}catch{}
    // Only a native PermissionRequest can abstain. A rejection always denies.
    a.resolve(a.native && state==='expired' && !a.signal.aborted ? null : ok);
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
  const reason=typeof d==='string'&&d.length<=180&&/^[\p{L}\p{N} ，。？！、（）·《》：；,.!?()-]+$/u.test(d)&&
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
   const why=args.limit==='page'?'即页未就绪或链接被禁用':args.limit==='directory'?'执行目录与本对话不同':args.limit==='scope'?'请求包含额外权限或参数':'命令无法完整安全展示';
   const text=args.reveal==='declined'?'【电脑审批提醒 · '+label+'】\n浏览器或 MCP 请求无法在当前线路安全确认，直连任务已拒绝本次操作。':args.reveal?'【电脑审批提醒 · '+label+'】\nCodex 已弹出'+args.reveal+'审批，请在电脑查看并决定。此提醒不能用于授权。':['【请在电脑审批 · '+label+'】',reason?'申请说明：'+reason:'申请说明未提供或含敏感信息。',
     args.escalated?'操作：在沙箱外执行命令':'操作：'+(detail?.kind||(['MCP 工具','文件修改'].includes(args.kind)?args.kind:'执行命令')),
     why+'，已隐藏命令。','请在电脑核对原文，选择允许一次或拒绝。微信回复无效。'].join('\n');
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
  const notice=detail?['【操作授权 · '+args.label+'】',detail.kind+' · '+detail.name,detail.scope,args[reasonScope],
    '打开即页，核对完整操作后按页尾编号回复。',detail.url,
    '如需拒绝，回复「拒绝 '+code+'」。'+Math.ceil(ttl/1000)+' 秒后转回电脑。'].filter(Boolean).join('\n'):(identity?'【电脑操作授权 · ':'【操作授权 · ')+args.label+'】\n'+(args.escalated?'需在沙箱外执行。\n':'')+(args[reasonScope]?'申请说明：'+args[reasonScope]+'\n':'')+place+'仅本次执行 '+renderCommand(args.command)+'\n'+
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
   const lines=['待授权 '+mine.length+' 项',open.some(a=>a.detail)?'有即页的申请请先核对详情，再按页尾编号回复。':mine.length===1?'直接回复「允许一次」或「拒绝」，也可回复「同意」。':'请带编号回复，例如「同意 '+open[0].code+'」或「拒绝 '+open[0].code+'」。'];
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
  if(yes&&a.detail&&(!a.opened||!reviewOrigin||new URL(a.detail.url).origin!==reviewOrigin||linkError(a.detail.url,linkPolicy(db,row.epoch))||!input.endsWith(a.code)))return '请先打开即页核对全文，再按页面编号回复。';
  end(a,yes?'approved':'denied');
  return yes?'已收到本次同意，执行结果以原任务回复为准。':'已拒绝本次操作。';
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
 function desktopReveal(host,key,kind,time){
  const label=new Map([['commandExecution','命令执行'],['fileChange','文件修改'],['permissions','权限申请'],['mcp','MCP 工具或浏览器'],['browserUpload','浏览器上传'],['browserDownload','浏览器下载'],['other','操作']]).get(kind);
  if(!label||host?.id!=='local'||!Number.isFinite(time)||time>now()||now()-time>20000)return;
  const target=desktop(key);
  if(!target)return;
  const proof=autoReviewOrigin(target.file,time);
  if(!proof)return;
  if([...localNotices.values()].some(n=>n.key===key&&n.fromHook&&n.expires>now()&&n.expires-ttl>=time-4000&&n.expires-ttl<=time))return;
  if(proof.source==='queue'){
   const q=db.prepare('SELECT epoch,account_id,title FROM codex_queue_routes WHERE route_key=?').get(key);
   if(!q||!directory)return;
   const row=account(q.account_id);
   if(!row||row.epoch!==q.epoch||!allowed(host,row,key,undefined,true))return;
   const id=queueSource(directory,q.epoch,key,proof);
   if(id){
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
  if(source)forward(host,{desktopOnly:true,route:key,reveal:label},row,grant.title,source.id,grant.identity);
 }
 function reviewDetail(accountId,epoch,key){
  for(const a of pending.values()){
   if(!a.detail||a.row.id!==accountId||a.row.epoch!==epoch||!valid(a)||sent(a)!=='accepted'||
      a.detail.url!==reviewOrigin+'/workbench/profile?approval='+key||linkError(a.detail.url,linkPolicy(db,epoch)))continue;
   a.opened=true;
   return {detail:a.detail,label:a.label,reason:a.reason,code:a.code,expires:a.expires};
  }
 }
 function setReviewOrigin(origin){reviewOrigin=origin&&URL.parse(origin)?.protocol==='https:'&&new URL(origin).origin===origin?origin:null}
 return {setReviewOrigin,reviewDetail,desktopReveal,desktopRequest,request,handles,respond,canDeliver,close(){for(const a of pending.values())end(a,'interrupted')}};
}
