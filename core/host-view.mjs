export const hostPanel = `<section id="hostPanel" hidden><h2>宿主管理</h2>
<p id="hostInfo"></p><div id="hostChoices"></div><div id="resetActions"></div>
<p id="hostResult" role="status"></p></section>`;

export const hostScript = `
async function loadHosts(){
 const info=await api('host-status',{});
 const choices=$('hostChoices'), resets=$('resetActions');
 choices.replaceChildren();resets.replaceChildren();
 if(!info.directory){
   switchTab('hosts');
   for(const id of ['relayTab','noticeTab','linksTab','deskTab'])$(id).disabled=true;
 }
 $('hostInfo').textContent=info.directory?'主管理端 · '+(info.manager||'等待首个宿主')+'　当前 · '+(info.host||'本机设置')+'　共享目录 · '+info.directory:'发现多套旧配置，请选择要共用的一套。原数据将保留。';
 function button(parent,label,action,config,question){
   const b=document.createElement('button');b.type='button';b.textContent=label;
   b.onclick=async()=>{
     if(!confirm(question))return;
     if(action==='host-global'){
       const text=prompt('全部宿主将切换为空白配置，需重新扫码。原数据保留。请输入「初始化整个微信桥」确认。');
       if(text!=='初始化整个微信桥')return;
       config.confirm=text;
     }
     b.disabled=true;
     try{
       const result=await api(action,{...config,revision:info.revision});
       $('hostResult').textContent=result.message;
       if(['host-global','host-select'].includes(action)){choices.replaceChildren();resets.replaceChildren();return}
       await loadHosts();
     }catch(e){$('hostResult').textContent=e.message;b.disabled=false}
   };
   parent.append(b);return b;
 }
 if(!info.directory){
   for(const directory of info.choices)button(choices,directory,'host-select',{directory},'所有接入宿主将使用 '+directory+'，确定吗？');
   return;
 }
 const offline=!info.hosts.some(h=>h.name===info.manager && h.online);
 for(const h of info.hosts){
   const line=document.createElement('p');line.textContent=h.name+' · '+(h.online?'在线':'离线')+(h.name===info.manager?' · 主管理端':'')+'　';
   if(h.name!==info.manager && h.online && (info.managerAccess || offline))
     button(line,'设为主管理端','host-transfer',{target:h.name},'确认将全局管理权转移给 '+h.name+'？');
   choices.append(line);
 }
 if(!info.host)return;
 const note=document.createElement('p');note.textContent='重置线路仅断开已确认归属的聊天，保留微信账号、群聊和工作台数据。';
 resets.append(note);
 button(resets,'1. 重置当前聊天线路','host-chat',{},'确认断开当前聊天？').disabled=!info.routes.chat;
 button(resets,'2. 重置 '+info.host+' 的全部线路（'+info.routes.count+'）','host-all',{},'确认断开本宿主的全部已登记线路？').disabled=!info.routes.count;
 if(info.managerAccess)button(resets,'3. 初始化整个微信桥','host-global',{},'此操作影响所有宿主，确定继续？');
}
function refreshHosts(){loadHosts().catch(e=>$('hostResult').textContent=e.message)}
$('hostTab').onclick=()=>{switchTab('hosts');refreshHosts()};
if(location.hash==='#hosts')switchTab('hosts');
refreshHosts();
`;
