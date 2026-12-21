import {taskScript} from './task-view.mjs';
export const noticeStyle=`
.tabs{display:flex;gap:22px;border-bottom:1px solid #d2dfe0;margin-bottom:20px}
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
export const noticePanel=`<div class="tabs"><button id="relayTab" aria-pressed="true">转发服务</button><button id="noticeTab" aria-pressed="false">主动通知</button></div>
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
<label class="switch"><input id="files" type="checkbox">允许附带图片和文件</label></div>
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
<section id="taskPanel" hidden><h2>任务结束自动通知</h2>
<p>旧版专用授权仅允许指定来源。单独开启一条线路不会授权其他对话。桌面仅监听已绑定对话的电脑输入，附件仅取本轮明确交付的 outputs 文件。微信问答不重复通知。</p>
<div id="taskSources"></div><h2>最近通知记录</h2>
<p>通道受理后请在微信核收。回执不明时请先核对原会话，避免重复发送。</p>
<button id="taskRefresh" type="button">刷新记录</button><div id="taskHistory"></div></section></div>`;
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
function switchTab(on){
 $('relayPanel').hidden=on;$('notice').hidden=!on;
 $('relayTab').setAttribute('aria-pressed',String(!on));$('noticeTab').setAttribute('aria-pressed',String(on));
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
