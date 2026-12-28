export const taskScript=`
const states={completion:'完成',scheduled:'定时',approval:'审阅',alert:'异常',running:'执行中，尚未触发',checking:'等待核对计划',cancelled:'已取消',quiet:'免打扰延后',pending:'待提交',queued:'排队中',sending:'投递中',accepted:'通道已受理',failed:'失败，请检查微信授权',unknown:'回执不明，需人工核对',expired:'授权失效',retry:'等待重试',revoked:'授权已关闭或绑定失效',notification_disabled:'此类通知已关闭',notification_media_disabled:'未授权文件',unsafe:'请检查文件来源和大小',no_reply_context:'请先在微信发消息',not_created:'请求未创建，请检查配置',summary_failed:'摘要未发，已暂停附件'};
function renderTasks(){
 $('taskPanel').hidden=!selected;
 if(!selected)return;
 const root=$('taskSources');root.replaceChildren();
 function line(el,t){const p=document.createElement('p');p.textContent=t;el.append(p);return p}
 line(root,'接收人 '+selected.name+' · 账号发送来源 '+selected.permissions.join('、'));
 for(const s of selected.sources){
  const el=line(root,s.label+' ｜ 主动通知 '+s.permission+' ｜ '+s.state+' '+s.types.map(k=>states[k]).join('、')+' ');
  function button(label,action,files=false,review=false){
   const b=document.createElement('button');b.type='button';b.textContent=label;el.append(b);
   b.onclick=async()=>{
    if(dirty||pendingNotice)return message('请先保存账号设置。',true);
    if(s.schedule&&action==='notify-start'&&!confirm('请确认此任务已停止旧脚本发送，避免重复通知。'))return;
    if(action==='desktop-approval-on'&&!confirm('将此电脑会话的新命令申请私发给选定微信。即使在其他线路也可审批。持续至关闭或解绑，每条申请单独确认。首次需在 Codex 信任微信桥钩子。'))return;
    if(action==='queue-approval-on'&&!confirm('微信聊天沿用原对话权限。完全访问直接执行，不会询问。仅在原对话设为「请求批准」并触发受支持的命令审批时转发。需在 Codex /hooks 信任微信桥。'))return;
    if(!confirm(s.label+' → '+selected.name+'，确认'+label+'？'))return;
    const id=selected.id;b.disabled=true;
    try{const r=await api(action,{id,epoch:selected.epoch,route:s.route,schedule:s.schedule,watch:s.watch,files,review});await reloadNotices(id);message(r.message)}
    catch(e){message(e.message,true)}finally{b.disabled=false}
   }
  }
  if(s.desktopApproval){
   if(s.desktopApproval==='off'){
    if(s.supported)button('开启电脑任务审批','desktop-approval-on')
   }else{
    el.append(s.desktopApproval==='invalid'?' 电脑会话已失效 ':' 电脑审批已授权 · 须在 Codex /hooks 信任微信桥 ');
    button('关闭电脑任务审批','desktop-approval-off')
   }
  }
  if(s.queueApproval!==undefined){
   if(s.queueApproval){
    el.append(s.queueApproval==='on'?' 微信审批转发已开启 · 沿用桌面权限 · 完全访问不询问 ':' 微信任务审批至 '+new Date(s.queueApproval).toLocaleTimeString()+' ');
    button('关闭微信任务审批','queue-approval-off')
   }else if(s.supported)button('开启微信任务审批','queue-approval-on')
  }
  if(s.watch){
   button('关闭自动通知','notify-stop');
   if(!s.schedule&&s.supported)button('测试任务通知','notify-run')
  }else if(s.supported){button('仅启用文字','notify-start');button('启用文字及附件','notify-start',true);if(s.schedule)button('仅发待审通知及附件','notify-start',true,true)}
 }
 line(root,'未接入结束事件的客户端暂不支持自动通知。通道测试仅验证收发。');
 const log=$('taskHistory');log.replaceChildren();
 if(!selected.history.length)line(log,'暂无任务记录');
 for(const r of selected.history)line(log,new Date(r.ended||r.started).toLocaleString()+' · '+r.label+' · '+(r.name||'摘要')+' · '+(states[r.part||r.status]||r.status)+(r.due>Date.now()?' · '+new Date(r.due).toLocaleString():'')+(r.receipt?' · '+r.receipt.slice(0,8):''))
}
$('taskRefresh').onclick=()=>{if(!dirty)reloadNotices(selected.id).catch(e=>message(e.message,true))};
`;
