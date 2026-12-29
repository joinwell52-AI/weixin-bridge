import {taskScript} from './task-view.mjs';
export const noticeStyle=`#taskPanel .task-group{margin:20px 0}#taskPanel h3,#taskPanel summary{font-size:14px;font-weight:650;margin:0 0 10px}#taskPanel summary{cursor:pointer;color:#366064}
.task-table{border:1px solid #dce6e7;border-radius:12px;overflow:hidden}.task-row{display:grid;align-items:center;grid-template-columns:minmax(0,1fr) repeat(3,88px) 54px;min-height:56px;padding:0 14px;border-top:1px solid #edf1f2;text-align:center}
.task-row.plan{grid-template-columns:minmax(0,1fr) 88px 54px}.task-title,.task-head span:first-child{text-align:left;overflow-wrap:anywhere}.task-title{padding:11px 8px 11px 0}.task-title strong{font-size:14px;font-weight:550}.task-title small{display:block}
.task-head{border:0;background:#f3f7f7;font-size:12px;color:#526974;min-height:36px;font-weight:600}
.task-toggle{display:flex;align-items:center;justify-content:center;min-height:44px}.task-toggle span{display:none}
#taskPanel .task-toggle input{cursor:pointer;transition:background .14s}#taskPanel input:checked{background:#008677}#taskPanel input:before{transition:transform .14s}
#taskPanel .task-more{border:0;background:transparent;padding:7px;color:#00766a;font-weight:550;font-size:13px}
#taskPanel .task-more:hover{background:#e8f5f2}.task-detail{background:#f7fafb;padding:12px 16px;text-align:left}.task-detail .switch{font-size:14px}.task-setup{background:#f4fbf9;border-color:#a7d9ce;padding:18px}
#notice .task-setup .switch{display:inline-flex;margin-right:18px;font-size:14px}.task-setup button{margin:6px 8px 0 0}.task-status.bad{color:#aa331d}
#taskResult,.task-status{color:#007064;font-size:14px}.task-help{margin-top:18px}.task-help summary{padding:6px 0}
@media(max-width:700px){.task-head{display:none}.task-row:not(.task-head),.task-row.plan:not(.task-head){grid-template-columns:repeat(3,minmax(0,1fr));padding:10px;gap:6px}.task-title{grid-column:1/3;padding:0}.task-more{grid-row:1;grid-column:3;justify-self:end}.task-toggle{flex-direction:column;gap:5px;padding:6px 0}.task-toggle span{display:block;font-size:12px;color:#526974}.task-row:first-of-type{border-top:0}}
.tabs{display:flex;flex-wrap:wrap;gap:0 clamp(10px,3vw,22px);border-bottom:1px solid #d2dfe0;margin-bottom:20px}
.tabs button{padding:8px 3px 12px;border:0;border-radius:0;background:none;color:#53707a;font-weight:600}
.tabs button[aria-pressed=true]{color:#006b60;box-shadow:inset 0 -3px #008374}
#notice [hidden]{display:none!important}#notice select{font:inherit;padding:10px;border:1px solid #bfcecf;border-radius:8px;background:white;width:100%;margin-top:6px}
#notice .switch{display:flex;align-items:center;gap:12px;cursor:pointer;padding:12px 0}
#notice input[type=checkbox]{appearance:none;flex:0 0 42px;width:42px;height:24px;border:none;border-radius:20px;background:#a1b3bb;padding:3px;margin:0;cursor:pointer}
#notice input[type=checkbox]:before{display:block;content:'';background:white;border-radius:50%;height:18px;width:18px}
#notice input:checked{background:#00796a}#notice input:checked:before{transform:translateX(18px)}
#notice input:disabled{opacity:.45;cursor:default}
#notice .live{margin:0 0 18px;color:#006759}#notice h2{margin-bottom:6px}#notice fieldset{border:0;padding:0;margin:0;min-width:0}
#noticeMsg{margin:12px 0;overflow-wrap:anywhere;color:#006759}
#noticeMsg.error{color:#a6371e}#notice .grid>*{min-width:0}
`;
export const noticePanel=managed=>`<div class="tabs"><button id="relayTab" aria-pressed="true">转发服务</button><button id="noticeTab" aria-pressed="false">主动通知</button><button id="linksTab" aria-pressed="false">链接管理</button>${managed?'<button id="monitorTab" aria-pressed="false">任务监控</button><button id="deskTab" aria-pressed="false">个人工作台</button><button id="hostTab" aria-pressed="false">宿主管理</button><button id="queueTab" aria-pressed="false">续聊诊断</button>':""}</div>
<section id="queuePanel" hidden><h2>个人线路 · 续聊与投递</h2>
<p>最多显示最近 100 条新记录。编号与桌面 WXBR 回执对应。平台受理不代表已读，异常提示送达也不代表任务完成。</p>
<label>线路编号<select id="queueRoute"><option value="">全部线路</option></select></label>
<label>开始时间<input type="datetime-local" id="queueSince"></label>
<label>截止时间<input type="datetime-local" id="queueUntil"></label>
<button id="queueRefresh">查询</button><div id="queueRows" aria-live="polite"></div></section>
<section id="linksPanel" hidden><h2>微信消息中的链接</h2>
<p>个人聊天、群聊和通知按接收账号校验。正文中被过滤的网址显示为 [×]，其余段落保留。</p>
<label>接收账号<select id="linksAccount"></select></label>
<label>链接权限<select id="linksMode"><option value="inherit">使用全局默认</option><option value="off">禁止链接</option><option value="allowlist">白名单模式</option><option value="https">允许所有 HTTPS 链接（默认）</option></select></label>
<label>额外可信来源（每行一个，含协议和可选端口）<textarea id="linksOrigins" rows="5" style="width:100%;padding:10px" placeholder="https://github.com"></textarea></label>
<p class="hint">白名单保留宿主已授权的来源。禁止链接会同时阻止工作台和表单链接。默认允许陌生网站的 HTTPS 链接，打开前请核对来源。含登录凭据的地址始终禁止。</p>
<button id="linksSave" disabled>保存链接权限</button><p id="linksFeedback" role="status"></p></section>
<div id="notice" hidden><h1>主动通知</h1>
<p>同一微信账号的所有线路共用一份设置。首次授权请选中账号并保存，普通聊天不受影响。</p>
<form id="noticeForm"><fieldset id="noticeFields" disabled>
<section><label>管理范围<select id="noticeAccount"></select></label>
<div id="modeBox" class="grid">
<label class="switch"><input type="checkbox" id="accountEnabled">允许主动通知</label>
<label class="switch"><input type="checkbox" id="customNotice">自定义</label>
</div>
<label class="switch" id="defaultBox"><input type="checkbox" id="enabled">默认接收主动通知</label>
<p id="noticeScope" class="live"></p><p id="noticeContext"></p></section>
<fieldset id="policyFields"><section><h2>接收内容</h2><div class="grid">
<label class="switch"><input id="approval" type="checkbox">审批确认提醒</label>
<label class="switch"><input id="progress" type="checkbox">任务进度</label>
<label class="switch"><input id="completion" type="checkbox">任务完成</label>
<label class="switch"><input id="scheduled" type="checkbox">定时汇报</label>
<label class="switch"><input id="alert" type="checkbox">异常提醒</label>
<label class="switch"><input id="files" type="checkbox">通知附带图片和文件（本账号通用）</label></div>
<label>未标注类型的任务按以下类别处理<select id="fallback"><option value="completion">任务完成</option><option value="scheduled">定时汇报</option><option value="alert">异常提醒</option><option value="approval">审批确认</option><option value="progress">任务进度</option></select></label>
</section><section><h2>免打扰</h2>
<label class="switch"><input type="checkbox" id="quiet">在指定时间内暂缓发送</label>
<div class="grid" id="times"><label>开始时间<input id="start" type="time" required></label><label>结束时间<input id="end" type="time" required></label></div>
<p>按电脑本地时间，可跨午夜。到期后按顺序投递。普通对话和群聊回复不受影响。</p></section>
</fieldset></fieldset>
<div id="noticeMsg" role="status"></div>
<footer><button type="submit" class="primary" id="noticeSave" disabled>保存通知设置</button><button type="button" id="noticeTest" disabled>发送测试通知</button></footer>
<p>定时任务由宿主安排。测试会向选中的微信发送一条真实消息。页面 30 分钟后失效。</p>
</form>
<section id="taskPanel" hidden><h2>线路审批与自动通知</h2>
<div id="taskResult" role="status"></div><div id="taskSources"></div>
<details class="task-help"><summary>最近通知记录</summary>
<button id="taskRefresh" type="button">刷新记录</button><div id="taskHistory"></div></details></section></div>`;
export const noticeScript=`
const fields=['enabled','completion','scheduled','alert','approval','progress','files','quiet','start','end','fallback'];
const modes={pending:'待授权',legacy:'保留原授权',follow:'默认',custom:'自定义',off:'已关闭'};
let entries=[],standard,selected,dirty=false,pendingNotice=false;
function message(text,error=false){$('noticeMsg').textContent=text;$('noticeMsg').className=error?'error':''}
function refreshNotice(){
 const account=!!selected,on=$('accountEnabled').checked,custom=$('customNotice').checked;
 $('noticeFields').disabled=!standard||pendingNotice;
 $('modeBox').hidden=!account;$('defaultBox').hidden=account;
 $('customNotice').disabled=!on;
 $('policyFields').disabled=account?!on||!custom:!$('enabled').checked;
 $('policyFields').hidden=account&&!on;
 $('noticeSave').disabled=pendingNotice||!dirty;
 $('noticeTest').hidden=!account;
 $('noticeTest').disabled=!account||pendingNotice||dirty||!selected.policy.enabled||!selected.context;
 $('times').hidden=!$('quiet').checked;
 $('noticeScope').textContent=!account?'已授权的微信自动使用默认设置。自定义和已关闭的账号不受影响。':
   !on?'主动通知已关闭，普通问答照常。':selected.mode==='legacy'&&!dirty?'当前保留升级前的授权。保存后按微信账号统一管理。':
   custom?'仅修改这个微信账号。取消自定义并保存可恢复默认。':
   standard.enabled?'使用全局默认设置。若需单独调整，请打开自定义。':'全局默认已关闭。可打开自定义单独接收通知。';
 $('noticeContext').textContent=account&&!selected.context?'请先在此微信的个人线路发一条消息。':'';
}
function fillPolicy(p){
 for(const k of fields){const el=$(k);if(el.type==='checkbox')el.checked=p[k];else el.value=p[k]}
 $('files').disabled=!!selected&&!selected.media;
 if($('files').disabled)$('files').checked=false;
 refreshNotice()
}
${taskScript}
function loadAccount(){
 selected=entries.find(o=>o.id===$('noticeAccount').value);
 $('accountEnabled').checked=!!selected&&!['pending','off'].includes(selected.mode);
 $('customNotice').checked=!!selected?.custom;
 renderTasks();dirty=false;fillPolicy(selected?.policy||standard);message('')
}
async function reloadNotices(id=''){
 const data=await api('notify-list',{});
 entries=data.options;standard=data.defaults;
 $('noticeAccount').replaceChildren(new Option('全局默认设置',''),...entries.map(o=>new Option(o.name+' · '+o.id+' ｜ '+modes[o.mode]+(['custom','follow'].includes(o.mode)?(o.policy.enabled?' · 开启':' · 关闭'):''),o.id)));
 $('noticeAccount').value=id;loadAccount()
}
let linkProfiles;
function showLinks(){
 const profile=linkProfiles.find(p=>p.epoch===$('linksAccount').value);
 $('linksMode').options[0].disabled=profile.epoch==='*';
 $('linksMode').value=profile.mode;
 $('linksOrigins').value=profile.origins.join('\\n');
 $('linksOrigins').disabled=profile.mode!=='allowlist';
 $('linksFeedback').textContent='';
}
$('linksAccount').onchange=showLinks;
$('linksMode').onchange=()=>{$('linksOrigins').disabled=$('linksMode').value!=='allowlist'};
async function manageLinks(save){
 const epoch=$('linksAccount').value,mode=$('linksMode').value;
 if(save&&mode==='https'&&!confirm('允许来自任意 HTTPS 网站的链接？'))return;
 $('linksSave').disabled=true;
 try{
  const origins=$('linksOrigins').value.split('\\n').map(v=>v.trim()).filter(Boolean);
  linkProfiles=(await api(save?'links-save':'links-list',{epoch,mode,origins})).profiles;
  $('linksAccount').replaceChildren(...linkProfiles.map(p=>new Option(p.preferred_name?p.preferred_name+' · '+p.id:p.id,p.epoch)));
  if(save)$('linksAccount').value=epoch;
  showLinks();$('linksSave').disabled=false;
  if(save)$('linksFeedback').textContent='已保存，下次投递时生效。';
 }catch(e){$('linksFeedback').textContent=e.message;$('linksSave').disabled=!save}
}
$('linksSave').onclick=()=>manageLinks(true);
$('linksTab').onclick=()=>{switchTab('links');manageLinks(false)};
async function loadQueueDiagnostics(){
 const box=$('queueRows'),list=$('queueRoute'),route=list.value;
 const date=(id,fallback)=>$(id).value?new Date($(id).value).getTime():fallback;
 try{
  const data=await api('queue-diagnostics',{route,since:date('queueSince',0),until:date('queueUntil',Date.now())+59999});
  list.replaceChildren(new Option('全部线路',''),...data.routes.map(x=>new Option(x,x)));list.value=route;
  box.textContent=data.rows.length?'':'没有符合条件的新记录';
  for(const r of data.rows){
   const card=document.createElement('p');card.style.whiteSpace='pre-line';
   card.textContent=[new Date(r.at).toLocaleString()+' · '+r.phase+' · '+r.ms+' ms',
    '线路 '+r.line+' · WXBR '+r.event,
    '提交 '+r.submitted+' · 入队证据 '+(r.queued?'有':'无')+' · 完成证据 '+(r.completed?'有':'无'),
    '重试 '+r.retries+' 次 '+r.error,
    (r.completed?'结果':'提示')+'投递 '+(r.deliveries.join('、')||'暂无回执')].join(String.fromCharCode(10));
   box.append(card);
  }
 }catch{box.textContent='无法查询，请核对时间范围并从主管理端打开设置。'}
}
if($('queueTab')){
 $('queueTab').onclick=()=>{switchTab('queue');loadQueueDiagnostics()};
 $('queueRefresh').onclick=loadQueueDiagnostics;
}
function switchTab(on){
 if($('monitorTab')){
  $('monitorPanel').hidden=on!=='monitor';
  $('monitorTab').setAttribute('aria-pressed',String(on==='monitor'));
 }
 if($('queueTab')){$('queuePanel').hidden=on!=='queue';$('queueTab').setAttribute('aria-pressed',String(on==='queue'))}

 if($('hostTab')){
   $('deskPanel').hidden=on!=='desk';$('deskTab').setAttribute('aria-pressed',String(on==='desk'));
   $('hostPanel').hidden=on!=='hosts';
   $('hostTab').setAttribute('aria-pressed',String(on==='hosts'));
 }
 $('linksPanel').hidden=on!=='links';
 $('linksTab').setAttribute('aria-pressed',String(on==='links'));
 $('relayPanel').hidden=!!on;$('notice').hidden=on!==true;
 $('relayTab').setAttribute('aria-pressed',String(!on));$('noticeTab').setAttribute('aria-pressed',String(on===true));
}
$('relayTab').onclick=()=>switchTab(false);
$('noticeTab').onclick=async()=>{
 switchTab(true);if(pendingNotice||dirty)return;
 pendingNotice=true;refreshNotice();
 try{await reloadNotices(selected?.id)}catch(e){message(e.message,true)}finally{pendingNotice=false;refreshNotice()}
};
$('noticeAccount').onchange=()=>{
 if(dirty&&!confirm('放弃未保存的设置？')){$('noticeAccount').value=selected?.id||'';return}
 loadAccount()
};
$('noticeFields').oninput=e=>{
 if(e.target.id==='noticeAccount')return;
 dirty=true;
 if(e.target.id==='customNotice'||(e.target.id==='accountEnabled'&&!$('customNotice').checked)){
   fillPolicy($('customNotice').checked&&selected.custom?selected.policy:standard)
 }
 refreshNotice();message('设置尚未保存。')
};
async function applyNotice(test){
 if(pendingNotice||!standard)return;
 const enabled=$('accountEnabled').checked,custom=$('customNotice').checked;
 if(test&&!confirm('向 '+selected.name+'（'+selected.id+'）发送一条微信测试通知？'))return;
 if(!test&&selected&&['pending','legacy','off'].includes(selected.mode)&&enabled&&
   !confirm('允许已授权的任务向 '+selected.name+'（'+selected.id+'）主动发送通知？此设置适用于该微信账号的全部线路。允许的发送来源包括 '+selected.hosts.join('、')+'。'))return;
 const policy=Object.fromEntries(fields.map(k=>[k,$(k).type==='checkbox'?$(k).checked:$(k).value]));
 if(selected)policy.enabled=true;
 pendingNotice=true;refreshNotice();message(test?'正在查询微信回执…':'正在保存…');
 try{
 const r=await api(test?'notify-test':selected?'notify-save':'notify-defaults',{id:selected?.id,epoch:selected?.epoch,enabled,custom,policy});
 if(!test)await reloadNotices(selected?.id);
 message(r.message+(r.delivery_id?' 投递 ID '+r.delivery_id:''),['failed','expired'].includes(r.state))
 }catch(e){message(e.message,true)}finally{pendingNotice=false;refreshNotice()}
}
$('noticeForm').onsubmit=e=>{e.preventDefault();applyNotice(false)};
$('noticeTest').onclick=()=>applyNotice(true);
`;
