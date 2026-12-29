import pkg from '../package.json' with { type: 'json' };
import {readFileSync} from 'node:fs';
import {monitorStyle,monitorPanel,monitorScript} from './monitor-view.mjs';
const brand=readFileSync(new URL('../examples/assets/weixin-bridge-workbench-logo.jpg',import.meta.url)).toString('base64');
import {deskStyle,deskPanel,deskScript} from './desk-view.mjs';
import {hostPanel,hostScript} from './host-view.mjs';
import {noticeStyle,noticePanel,noticeScript} from './notification-view.mjs';
export function relayView(nonce,managed=false){
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>微信桥设置 · 转发服务与主动通知</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f4f7f8;color:#162d36;font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif}
header{background:white;border-bottom:1px solid #e1e8ea}header div,main{max-width:900px;margin:auto;padding:0 24px}
header div,.row,footer{display:flex;align-items:center;gap:12px}header div{height:66px;font-size:17px;font-weight:650}
header img{width:136px;height:auto;display:block;margin-left:-8px}header span{border-left:1px solid #dbe6e3;padding-left:14px;white-space:nowrap}@media(max-width:430px){header small{display:none}}small,.hint,p{color:#546c76;font-size:13px;font-weight:400;margin:4px 0}
header small,footer a{margin-left:auto}@media(max-width:580px){header small{font-size:10px;line-height:1.25;text-align:right}}a{color:#006d62}main{padding-top:24px;padding-bottom:40px}h1{font-size:27px;margin:0}h2{font-size:17px;margin:0 0 12px}
section{background:white;border:1px solid #dfe7ea;box-shadow:0 3px 10px #20394504;border-radius:16px;margin-top:18px;padding:22px}
.live{margin-top:16px;padding:13px 16px;border-radius:10px;background:#e3f4ef;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.live b{color:#006759}#host{overflow-wrap:anywhere;font-size:13px}#pending{margin-left:auto;color:#805000;background:#fff3d6;border-radius:6px;padding:2px 9px;font-size:12px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:15px}.option{padding:14px 15px;display:flex;align-items:flex-start;gap:11px;border:1px solid #cbd7dc;border-radius:12px;cursor:pointer}
.option:has(:checked){border-color:#008373;background:#f1fbf8;box-shadow:inset 0 0 0 1px #008373}
.option b{font-size:16px}input[type=radio]{accent-color:#00786c;width:17px;height:17px;margin:5px 0}
label{font-weight:550}input:not([type=radio]){width:100%;min-width:0;border:1px solid #cad6db;background:white;color:#16343f;padding:9px 12px;border-radius:8px;font:14px/1.5 system-ui}
input:focus-visible,button:focus-visible{outline:3px solid #8cdbcf}label>input,label>.row{margin-top:5px}.wide{grid-column:1/-1}
button{white-space:nowrap;border:1px solid #bdcdd3;color:#1c3844;background:#fff;border-radius:8px;font:inherit;padding:9px 17px;cursor:pointer}
button:hover{background:#f0f5f5}.primary{background:#00796a;color:white;border-color:#00796a}.primary:hover{background:#006356}
button:disabled{opacity:.55;cursor:wait}#feedback{color:#006659;min-height:24px;margin:12px 0}#feedback.error{color:#b32d28}
#hostInfo{overflow-wrap:anywhere}#resetActions,#hostChoices{display:grid;gap:8px}#hostPanel button{white-space:normal;overflow-wrap:anywhere;text-align:left;height:auto}#hostResult{color:#006759}#custom{margin-top:18px;padding-top:16px;border-top:1px solid #e5ebee}footer{flex-wrap:wrap}footer a{font-size:13px}
@media(max-width:630px){header div,main{padding-left:14px;padding-right:14px}section{padding:15px}.grid{grid-template-columns:1fr}footer a{margin-left:0}#pending{margin-left:0}}
${noticeStyle}
${managed?monitorStyle:""}
${deskStyle}
</style>
<header><div><img src="data:image/jpeg;base64,${brand}" width="624" height="230" alt="微信桥 · Weixin Bridge"><span>设置</span><small>微信桥 MCP v${pkg.version} · 仅本机可访问</small></div></header>
<main>${noticePanel(managed)}${managed?monitorPanel+deskPanel+hostPanel:""}<div id="relayPanel"><h1>转发服务</h1><p>用于在微信中打开工作台、表单、文章和文件。普通聊天无需公网转发。</p>
<div class="live" role="status"><b id="live">正在读取运行状态…</b><span id="host"></span><span id="pending" hidden></span></div>
<form id="form"><section><h2>选择转发方式</h2>
<div class="grid">
<label class="option"><input type="radio" name="mode" value="0" required><span><b>免费临时转发</b><p>无需服务器。首次连接可能较慢，重启后网址可能变化。</p></span></label>
<label class="option"><input type="radio" name="mode" value="1" required><span><b>自建服务器</b><p>使用自己的 HTTPS 域名和 SSH 反向隧道，网址固定。</p></span></label></div>
<div id="custom" hidden><h2>自建服务器配置</h2>
<div class="grid">
<label class="wide">公网域名<input id="origin" type="url" placeholder="https://wx.example.com"></label>
<label>SSH 主机<input id="sshHost" placeholder="服务器域名或 IP"></label>
<label>SSH 用户名<input id="user" placeholder="wxbridge"></label>
<label>SSH 端口<input type="number" min="1" max="65535" id="sshPort"></label>
<label>服务器转发端口<input type="number" min="1" max="65535" id="remotePort"></label>
<label class="wide">SSH 私钥路径<div class="row"><input id="identityFile" placeholder="本机私钥文件的绝对路径"><button type="button" data-pick="identityFile">选择文件</button></div></label>
<label class="wide">已知主机文件路径<div class="row"><input id="knownHostsFile" placeholder="本机 known_hosts 文件的绝对路径"><button type="button" data-pick="knownHostsFile">选择文件</button></div></label>
</div><p>私钥留在本机。请先在服务器上配置 HTTPS 和反向代理，转发至 127.0.0.1:<span id="port">18790</span>。</p></div>
<div id="feedback" role="status" aria-live="polite"></div>
<footer><button type="button" id="test">测试连接</button><button type="submit" class="primary">保存设置</button><a href="https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/mobile-pages.md#使用自有服务器转发" rel="noreferrer" target="_blank">查看部署说明 ↗</a></footer>
</section><p class="hint">保存后仅切换转发服务，保留微信绑定和群聊。已有分享链接将等待到期。此页面 30 分钟后失效。</p></form></div></main>
<script nonce="${nonce}">
const $=id=>document.getElementById(id),form=$('form'),buttons=[...form.querySelectorAll('button')];
let loaded=false,working=false;
function say(text,error=false){$('feedback').textContent=text;$('feedback').className=error?'error':''}
function mode(){return Number(form.elements.mode.value)}
function toggle(){
 $('custom').hidden=mode()!==1;
 for(const i of $('custom').querySelectorAll('input')){i.disabled=mode()!==1;i.required=!i.disabled}
 $('port').textContent=$('remotePort').value||'18790';
}
function values(){
 return {relayMode:mode(),origin:$('origin').value.trim(),tunnel:{host:$('sshHost').value.trim(),user:$('user').value.trim(),
 sshPort:$('sshPort').valueAsNumber,remotePort:$('remotePort').valueAsNumber,identityFile:$('identityFile').value.trim(),knownHostsFile:$('knownHostsFile').value.trim()}}
}
async function api(action,config=values()){
 const r=await fetch(location.pathname,{method:'POST',headers:{'X-WXBR':'${nonce}','Content-Type':'application/json'},body:JSON.stringify({action,config})});
 const data=await r.json();if(!r.ok)throw Error(data.message||'请重新打开设置页面。');return data
}
function show(data){
 const a=data.active,c=data.config,t=c.tunnel;
 $('live').textContent=a.state==='ready'?'当前使用 · '+(a.mode===1?'自建服务器':'免费临时转发'):({starting:'正在连接',waiting_for_message:'等待首条微信消息',offline:'微信桥未启动',stopped:'转发已停止'})[a.state]||'转发暂不可用';
 $('host').textContent=a.state==='ready'?a.origin:'';
 $('pending').hidden=!data.pending;
 $('pending').textContent='待生效 · '+(c.relayMode===1?'自建服务器':'免费临时转发');
 if(loaded)return;
 form.elements.mode.value=String(c.relayMode);
 for(const [id,v] of Object.entries({origin:c.origin,sshHost:t.host,user:t.user,sshPort:t.sshPort??22,remotePort:t.remotePort??18790,identityFile:t.identityFile,knownHostsFile:t.knownHostsFile}))$(id).value=v??'';
 document.querySelectorAll('[data-pick]').forEach(b=>b.hidden=!data.picker);
 loaded=true;toggle()
}
async function act(action,target){
 if(working)return;
 if(action!=='pick'&&action!=='status'&&!form.reportValidity())return;
 working=true;buttons.forEach(b=>b.disabled=true);
 say(action==='test'?'正在验证连接，请稍候…':action==='pick'?'请在电脑上选择文件…':'');
 try{
 const data=await api(action);
 if(action==='pick'){if(data.path)$(target).value=data.path;say('')}
 else if(action==='test')say(data.message);
 else {show(data);if(action==='save')say(data.pending?'设置已保存。待原有分享结束后切换，请关注上方运行状态。':'设置已保存，当前配置已生效。')}
 }catch(e){say(e.name==='TypeError'?'无法联系设置服务，请在电脑上重新打开。':e.message,true)}
 finally{working=false;buttons.forEach(b=>b.disabled=!loaded)}
}
form.addEventListener('input',()=>{toggle();say('有未保存的修改。')});
form.onsubmit=e=>{e.preventDefault();act('save')};$('test').onclick=()=>act('test');
document.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>act('pick',b.dataset.pick));
${managed?hostScript:""}
${noticeScript}
${managed?monitorScript:""}
${managed?deskScript:""}
if(location.hash.startsWith('#setup-')){
 switchTab(true);
 reloadNotices().then(()=>{
  const entry=entries.find(e=>e.sources.some(s=>s.approvalTicket&&'#setup-'+s.approvalTicket===location.hash));
  if(!entry)return message('请刷新个人线路或重新打开微信桥设置。');
  $('noticeAccount').value=entry.id;loadAccount();refreshNotice();
  $(location.hash.slice(1))?.scrollIntoView({block:'center'});
 }).catch(e=>message(e.message,true));
}
act('status');const timer=setInterval(async()=>{if(!working&&loaded){try{show(await api('status'))}catch{clearInterval(timer);say('页面已失效，请重新打开微信桥设置。',true)}}},6000);
</script></html>`;
}
