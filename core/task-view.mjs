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
    if(action==='queue-approval-on'&&!confirm('仅限当前个人线路从微信发起的新请求。请先结束此对话的桌面任务。微信桥将以只读沙箱和请求批准模式接管本轮 Queue。仅支持可完整显示的本地命令，不处理其他窗口已弹出的申请。'))return;
    if(!confirm(s.label+' → '+selected.name+'，确认'+label+'？'))return;
    const id=selected.id;b.disabled=true;
    try{const r=await api(action,{id,epoch:selected.epoch,route:s.route,schedule:s.schedule,watch:s.watch,files,review});await reloadNotices(id);message(r.message)}
    catch(e){message(e.message,true)}finally{b.disabled=false}
   }
  }
  if(s.queueApproval!==undefined){
   if(s.queueApproval){
    el.append(' 操作授权至 '+new Date(s.queueApproval).toLocaleTimeString()+' ');
    button('关闭操作授权','queue-approval-off')
   }else if(s.supported)button('开启操作授权 30 分钟','queue-approval-on')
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
