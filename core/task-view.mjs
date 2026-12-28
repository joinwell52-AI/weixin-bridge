export const taskScript=`
const states={snapshot_quota:'附件队列配额不足，请清理积压',snapshot_failed:'暂存失败，请检查磁盘和目录权限',snapshot_missing:'附件快照丢失，请核对原件',snapshot_invalid:'附件快照校验失败，已停止发送',attachment_unavailable:'附件不可用',completion:'完成',scheduled:'定时',approval:'审阅',alert:'异常',running:'执行中，尚未触发',checking:'等待核对计划',cancelled:'已取消',quiet:'免打扰延后',pending:'待提交',queued:'排队中',sending:'投递中',accepted:'通道已受理',failed:'失败，请检查微信授权',unknown:'回执不明，需人工核对',expired:'授权失效',retry:'等待重试',revoked:'授权已关闭或绑定失效',notification_disabled:'此类通知已关闭',notification_media_disabled:'未授权文件',unsafe:'请检查文件来源和大小',no_reply_context:'请先在微信发消息',not_created:'请求未创建，请检查配置',summary_failed:'摘要未发，已暂停附件'};
function renderTasks(){
 $('taskPanel').hidden=!selected;
 if(!selected)return;
 const root=$('taskSources');root.replaceChildren();
 function add(parent,tag,text,cls){
  const el=document.createElement(tag);if(cls)el.className=cls;
  if(text!==undefined)el.textContent=text;parent.append(el);return el
 }
 function line(parent,t){return add(parent,'p',t)}
 $('taskResult').textContent='';
 const info=add(root,'div','','task-status');info.setAttribute('role','status');
 function feedback(t,error=false){info.textContent=t;info.classList.toggle('bad',error);message(t,error)}
 const lists=new Map();
 function group(s){
  const kind=s.schedule?'定时任务':s.supported||s.watch||s.desktopApproval==='enabled'||s.queueApproval?'个人线路':'暂不可用';
  if(!lists.has(kind)){
   const box=add(root,kind==='暂不可用'?'details':'div','','task-group');
   const heading=add(box,kind==='暂不可用'?'summary':'h3',kind);
   const rows=add(box,'div','','task-table');
   const head=add(rows,'div','','task-row task-head'+(s.schedule?' plan':''));
   for(const t of s.schedule?['任务名称','自动通知','']:['对话名称','电脑审批','微信审批','自动通知',''])add(head,'span',t);
   lists.set(kind,{rows,box,heading,n:0})
  }
  const g=lists.get(kind);g.heading.textContent=kind+'  ·  '+(++g.n);return g.rows;
 }
 for(const s of selected.sources){
  if(s.approvalTicket&&s.supported){
   const box=document.createElement('section');root.prepend(box);
   box.className='task-setup';box.id='setup-'+s.approvalTicket;
   const title=document.createElement('h3');title.textContent='新个人线路 · 审批与自动通知';box.append(title);
   line(box,s.label+' → '+selected.name+'（'+selected.id+'）');
   line(box,'仅转发 Codex 实际发出的命令审批，每次单独决定。完全访问不会询问。电脑任务在切换线路后也能收到，微信任务需选中本线路。');
   function option(name,available){
    const l=document.createElement('label'),c=document.createElement('input');
    l.className='switch';c.type='checkbox';c.setAttribute('role','switch');c.checked=available;c.disabled=!available;l.append(c,name);box.append(l);return c
   }
   const pc=option('电脑审批',s.initialApprovals),wx=option('微信审批',s.initialApprovals);
   const auto=option('自动通知',s.initialNotify);
   line(box,s.initialNotify?'确认后，从下次电脑任务开始通知。'+(selected.taskFiles?'包含图片和文件。':'仅发送文字。'):'自动通知沿用已有设置或受账号设置限制。');
   add(box,'div','','task-break');

   for(const skip of [false,true]){
    const b=document.createElement('button');b.type='button';b.textContent=skip?'仅聊天':'确认所选授权';
    if(!skip)b.className='primary';box.append(b);
    b.onclick=async()=>{
     if(dirty||pendingNotice)return message('请先保存账号设置。',true);
     const enabled=!skip&&(pc.checked||wx.checked),id=selected.id;
     const config={id,epoch:selected.epoch,route:s.route,ticket:s.approvalTicket,reminders:enabled,
       computer:enabled&&pc.checked,wechat:enabled&&wx.checked,notify:!skip&&auto.checked,files:!skip&&auto.checked&&!!selected.taskFiles};
     pendingNotice=true;b.disabled=true;
     try{const result=await api('confirm-approvals',config);await reloadNotices(id);message(result.message)}
     catch(e){message(e.message,true);line(box,e.message)}
     finally{pendingNotice=false;b.disabled=false;refreshNotice()}
    };
   }
   continue;
  }
  const rows=group(s),row=add(rows,'div','','task-row'+(s.schedule?' plan':''));
  const title=add(row,'div','','task-title');add(title,'strong',s.label);
  if(!s.supported)add(title,'small','未接入或绑定失效');
  else if(s.watch&&s.state!=='监听中')add(title,'small',s.state);
  const panel=add(rows,'div','','task-detail');panel.hidden=true;
  const active=!!s.watch;
  async function apply(action,files=false,review=false){
   if(dirty||pendingNotice){feedback('请先保存账号设置或等当前操作完成。',true);return}
   const id=selected.id;
   pendingNotice=true;refreshNotice();
   try{
    const r=await api(action,{id,epoch:selected.epoch,route:s.route,schedule:s.schedule,watch:s.watch,files,review});
    await reloadNotices(id);$('taskResult').textContent=r.message;
   }catch(e){feedback(e.message,true)}
   finally{pendingNotice=false;refreshNotice()}
  }
  function toggle(name,on,available,change){
   const label=add(row,'label','','task-toggle');
   add(label,'span',name);
   if(!available){add(label,'small','—');return}
   const c=add(label,'input');c.type='checkbox';c.setAttribute('role','switch');
   c.setAttribute('aria-label',s.label+' '+name);c.checked=on;
   c.onchange=async()=>{c.checked=on;if(dirty||pendingNotice)return feedback('请先保存账号设置或等当前操作完成。',true);
    c.disabled=true;try{await change()}finally{c.disabled=false}};
  }
  const where=s.label+' → '+selected.name+'（'+selected.id+'）';
  if(!s.schedule){
   const pc=!!s.desktopApproval&&s.desktopApproval!=='off',wx=!!s.queueApproval;
   toggle('电脑审批',pc,pc||s.supported&&!!s.desktopApproval,()=>{
    if(pc||confirm(where+'\\n开启电脑审批？即使切换线路，电脑命令申请也会发给这个微信。仅授权本人账号。'))return apply(pc?'desktop-approval-off':'desktop-approval-on')
   });
   toggle('微信审批',wx,wx||s.supported&&s.queueApproval!==undefined,()=>{
    if(wx||confirm(where+'\\n开启微信审批？仅转发当前选中线路的真实命令申请，完全访问不会询问。'))return apply(wx?'queue-approval-off':'queue-approval-on')
   });
  }
  const attachments=!!selected.taskFiles;
  let review;
  if(s.schedule&&!active&&s.supported){
   const l=add(panel,'label','','switch');review=add(l,'input');review.type='checkbox';l.append('只发待审通知');
  }
  toggle('自动通知',active,active||s.supported,()=>{
   if(active){if(confirm(where+'\\n关闭自动通知并取消尚未发送的任务通知？'))return apply('notify-stop');return}
   const mode=(review?.checked?'待审通知 · ':'')+(attachments?'文字及附件':'仅文字');
   if(confirm(where+'\\n开启自动通知（'+mode+'）？'+(s.schedule?'请确保旧脚本已停止发送。':'')))return apply('notify-start',true,!!review?.checked)
  });
  const more=add(row,'button','详情','task-more');more.type='button';more.setAttribute('aria-expanded','false');
  more.onclick=()=>{panel.hidden=!panel.hidden;more.textContent=panel.hidden?'详情':'收起';more.setAttribute('aria-expanded',String(!panel.hidden))};
  if(!s.supported){line(panel,'请检查原对话是否可用。')}
  else if(active){
   line(panel,'自动通知 · '+s.state+' · '+s.permission+(s.types.length?' · '+s.types.join('、'):''));
   if(!s.schedule){const b=add(panel,'button','发送测试通知');b.type='button';b.onclick=()=>apply('notify-run')}
  }else line(panel,'通知附件使用当前微信账号的统一设置。');
  if(s.desktopApproval==='invalid')line(panel,'原电脑会话已失效，请关闭后重新授权。');
  if(s.queueApproval&&s.queueApproval!=='on')line(panel,'微信审批有效至 '+new Date(s.queueApproval).toLocaleString());
 }
 for(const k of ['个人线路','定时任务','暂不可用'])if(lists.has(k))root.append(lists.get(k).box);
 if(!selected.sources.length)line(root,'暂无个人线路。');
 const help=add(root,'details','','task-help');add(help,'summary','审批与通知说明');
 line(help,'电脑审批接收从电脑发起的命令申请。微信审批只接收当前选中个人线路的申请。请在 Codex /hooks 信任微信桥。完全访问不发起审批。');
 line(help,'仅转发不超过 180 个字符的简单命令。包含串联、重定向、敏感参数或不支持的审批类型时，微信仅提醒，请在电脑上处理。');
 line(help,'自动通知单独管理任务结果，微信问答不会重复通知。可用的附件取自本轮交付目录。');
 line(help,'接收人 '+selected.name+' · 发送来源 '+selected.permissions.join('、'));
 const log=$('taskHistory');log.replaceChildren();
 if(!selected.history.length)line(log,'暂无任务记录');
 for(const r of selected.history)line(log,new Date(r.ended||r.started).toLocaleString()+' · '+r.label+' · '+(r.name||'摘要')+' · '+(states[r.part||r.status]||r.status)+(r.due>Date.now()?' · '+new Date(r.due).toLocaleString():'')+(r.receipt?' · '+r.receipt.slice(0,8):''))
}
$('taskRefresh').onclick=()=>{if(!dirty)reloadNotices(selected.id).catch(e=>message(e.message,true))};
`;
