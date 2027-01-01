export const monitorStyle=`
#monitorPanel{font-variant-numeric:tabular-nums}
#monitorPanel .bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
#monitorPanel .push{margin-left:auto}
#monitorPanel select,#monitorPanel button{font:inherit;padding:7px 12px;border:1px solid #d3e0e2;border-radius:9px;background:white;color:#294952;cursor:pointer;width:auto;margin:0}
#monitorPanel button:hover{background:#eff8f6}
#monitorPanel small{font-size:12px;color:#637982}
#monitorPanel h1{font-size:23px}
#monitorPanel h2{font-size:16px}
#monitorPanel .metrics{display:grid;grid-template-columns:repeat(7,1fr);gap:8px;margin-top:18px}
#monitorPanel .metrics button{text-align:left;padding:11px 12px;display:grid;gap:4px;font-size:13px}
#monitorPanel .metrics b{font-size:25px;line-height:1.25}
#monitorPanel [aria-pressed=true]{border-color:#00786a;background:#e8f7f2;color:#006958}
#monitorPanel .dot:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor;margin-right:6px;vertical-align:2px}
#monitorPanel [data-s=running]{color:#007964}
#monitorPanel [data-s=queued]{color:#235fa1}
#monitorPanel [data-s=approval_pending]{color:#926400}
#monitorPanel [data-s=desktop_required]{color:#b74718}
#monitorPanel [data-s=unknown]{color:#697b84}
#monitorPanel .line{display:grid;grid-template-columns:minmax(0,2fr) 1fr 1fr .86fr .86fr;gap:10px;align-items:center;min-height:54px;border-top:1px solid #eaf0f0;font-size:13px}
#monitorPanel .line>*{overflow-wrap:anywhere}
#monitorPanel .line:first-child{color:#637982;border:0;font-size:12px;min-height:38px}
#monitorPanel .line b{font-weight:600;font-size:14px}
#monitorPanel .line small{display:block}
#monitorPanel .tip{background:#e4f4ef;color:#076a5b;border-radius:10px;padding:12px;margin-top:12px}
#monitorPanel .warning{color:#a3371e;background:#fff1eb}
#monitorPanel .events{display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap;padding:10px 0;border-top:1px solid #edf2f2;font-size:13px}
#monitorPanel .tool{border:0;color:#007467;padding:5px;background:none}
#monitorPanel .toggle{display:flex;gap:7px;align-items:center;font-size:13px}
#monitorPanel .toggle input{appearance:none;width:36px;height:21px;margin:0;border:none;border-radius:12px;background:#9cabb0;padding:3px;cursor:pointer}
#monitorPanel .toggle input:checked{background:#007b6d}
#monitorPanel .toggle input:before{content:"";display:block;width:15px;height:15px;background:white;border-radius:50%}
#monitorPanel .toggle input:checked:before{transform:translateX(15px)}
@media(max-width:820px){#monitorPanel .metrics{grid-template-columns:repeat(auto-fit,minmax(95px,1fr))}}
@media(max-width:600px){#monitorPanel .line:first-child{display:none}#monitorPanel .line{grid-template-columns:1fr 1fr;padding:12px 0}#monitorPanel .line b{grid-column:span 2}#monitorPanel .line>:nth-child(4):before{content:"耗时 "}#monitorPanel .line>:last-child:before{content:"确认 "}}
`;
export const monitorPanel=`<div id="monitorPanel" hidden>
<div class="bar"><h1>任务监控</h1><small id="monTime" role="status"></small>
<select class="push" id="monRate" aria-label="自动刷新间隔"><option value="5">每 5 秒刷新</option><option value="10">每 10 秒刷新</option><option value="30">每 30 秒刷新</option><option value="0">手动刷新</option></select>
<button id="monRefresh">刷新</button></div>
<div id="monTip" class="tip" hidden role="status"></div>
<div id="monCards" class="metrics"></div>
<section><div class="bar"><h2>聊天线路</h2><small id="monCount"></small>
<select class="push" id="monAccount" aria-label="微信账号"><option value="">全部账号</option></select></div>
<div id="monLines"></div>
<small>状态来自宿主。未接入任务状态或确认已过期的线路显示为未知。</small></section>
<section><div class="bar"><h2>最近异常</h2><small>近 24 小时 · 最近 100 条续聊记录</small>
<button class="push tool" id="monLog">查看续聊诊断 →</button></div><div id="monEvents"></div></section>
<section><div class="bar"><label class="toggle">本页状态提醒<input id="monNotify" type="checkbox" role="switch"></label>
<small>线路进入待审批、需电脑确认或执行结束时提醒</small><button class="tool push" id="monConfig">配置微信通知 →</button></div></section></div>`;

function monitor($,api,switchTab){
 const labels={all:'全部线路',running:'正在执行',approval_pending:'等待审批',desktop_required:'需电脑确认',queued:'排队中',idle:'空闲',unknown:'状态未知'};
 const priority=['desktop_required','approval_pending','running','queued','idle','unknown'];
 const time=ms=>ms?new Date(ms).toLocaleTimeString('zh-CN',{hour12:false}):'—';
 const duration=ms=>ms>=1000? (ms>=60000?Math.floor(ms/60000)+' 分 ':'')+Math.floor(ms/1000)%60+' 秒':ms>=0?'< 1 秒':'—';
 const el=(tag,t,cls)=>{const n=document.createElement(tag);n.textContent=t;if(cls)n.className=cls;return n};
 const panel=$('monitorPanel'),accounts=$('monAccount'),rate=$('monRate'),notify=$('monNotify'),tip=$('monTip');
 let rows=[],filter='all',busy=false,observed=0,logAt=0,logs=[],due=0;
 const cards=new Map();
 for(const [s,label] of Object.entries(labels)){
  const b=el('button',''),caption=el('span',label,s==='all'?'':'dot');
  caption.dataset.s=s;b.append(caption,el('b',0));cards.set(s,b);
  b.onclick=()=>{filter=s;render()};$('monCards').append(b);
 }
 const visible=()=>!panel.hidden&&!document.hidden;
 function render(){
  const now=Date.now();
  const scoped=rows.filter(r=>!accounts.value||accounts.value===r.id).map(r=>
    now-observed>=15000||Date.parse(r.validUntil)<=now?{...r,state:'unknown',hasQueue:false,wakePhase:null,windowPhase:null}:r);
  const match=(r,s)=>s==='all'||r.state===s||(s==='queued'&&r.hasQueue);
  for(const [s,b] of cards){
   b.setAttribute('aria-pressed',String(s===filter));
   b.lastChild.textContent=scoped.filter(r=>match(r,s)).length;
  }
  const list=scoped.filter(r=>match(r,filter)).sort((a,b)=>priority.indexOf(a.state)-priority.indexOf(b.state));
  $('monCount').textContent=list.length+' 条';
  const box=$('monLines'),head=el('div','','line');
  for(const t of ['对话','微信账号','任务状态','本轮耗时','最近确认'])head.append(el('span',t));
  box.replaceChildren(head);
  for(const r of list){
   const n=el('div','','line'),label=el('b',r.label),state=el('span',labels[r.state],'dot');
   state.dataset.s=r.state;
   const phase={dispatch:'正在发送唤醒请求',sent:'等待领取',retry:'正在重试唤醒',timeout:'唤醒超时，未领取',slow:'已领取，回复超时',unconfirmed:'回复待核对',claimed:'已领取，等待回复',replying:'正在回传微信',failed:'投递失败'}[r.wakePhase];
   if(phase)state.append(el('small',phase));
   const windowText={waiting:'等待宿主领取',claimed:'已领取，等待回复',replying:'正在回传微信',confirming:'等待宿主确认',listening:'监听中',failed:'回复投递异常',disconnected:'等待宿主监听'}[r.windowPhase];
   if(windowText)state.append(el('small',windowText));
   if(r.hasQueue)state.append(el('small','另有排队'));
   if(r.state==='approval_pending')state.append(el('small',r.pendingCount+' 项 · '+time(r.validUntil)+' 到期'));
   if(!r.online||!r.supported)label.append(el('small',!r.online?'账号未在线':'未接入任务状态'));
   const name=el('span',r.account);name.title=r.id;
   n.append(label,name,state,el('span',r.startedAt&&r.state!=='unknown'?duration(now-r.startedAt):'—'),el('span',time(r.lastConfirmedAt)));box.append(n);
  }
  if(!list.length)box.append(el('p',observed?'当前筛选下没有线路':'暂时没有可用的状态数据'));
  const events=$('monEvents');events.replaceChildren();
  const byLine=new Map(scoped.map(r=>[r.line,r]));
  for(const e of logs??[]){
   const r=byLine.get(e.line);if(!r)continue;
   const n=el('div','','events');
   n.append(el('span',time(e.at)+' · '+r.label),el('span',[e.phase,e.error,duration(e.ms)].filter(Boolean).join(' · ')));events.append(n);
   if(events.childElementCount>=5)break;
  }
  if(!events.childElementCount)events.append(el('small',logs===null?'异常记录读取失败':!logAt?'正在读取…':'当前账号的在线线路暂无异常记录'));
 }
 async function refresh(force=false){
  if(busy||!visible())return;
  busy=true;$('monRefresh').disabled=true;
  try{
   const data=await api('task-monitor',{});
   const prev=new Map(rows.map(r=>[r.line,r.state]));
   rows=data.rows;observed=data.now;
   const ids=new Map(rows.map(r=>[r.id,r.account]));
   const old=accounts.value;
   if(old&&!ids.has(old))ids.set(old,old);
   if(JSON.stringify([...ids])!==accounts.dataset.options){
    accounts.replaceChildren(new Option('全部账号',''),...[...ids].map(([id,name])=>new Option(name+' · '+id,id)));
    accounts.value=old;accounts.dataset.options=JSON.stringify([...ids]);
   }
   $('monTime').textContent=time(observed)+' 更新';
   if(tip.classList.contains('warning'))tip.hidden=true;
   if(notify.checked){
    const changes=rows.filter(r=>(!old||old===r.id)&&prev.has(r.line)&&prev.get(r.line)!==r.state&&
     (['desktop_required','approval_pending'].includes(r.state)||(r.state==='idle'&&prev.get(r.line)==='running')));
    if(changes.length){tip.className='tip';tip.hidden=false;tip.textContent=time(observed)+' · '+changes.map(r=>r.label+' 已转为'+labels[r.state]).join('，')}
   }
   render();
   if(force||observed-logAt>=60000){
    try{
     const result=await api('queue-diagnostics',{since:observed-86400000,until:observed});
     logs=result.rows.filter(e=>e.error||['未提交','结果未知','任务异常','回传异常','提交前重试'].includes(e.phase)||e.deliveries.some(d=>/失败|过期|结果未知/.test(d)))
       .map(e=>e.deliveries.some(d=>/失败|过期|结果未知/.test(d))?{...e,phase:'回传异常'}:e);
    }catch{logs=null}
    logAt=observed;render();
   }
  }catch{
   rows=[];observed=0;logs=null;logAt=0;render();$('monTime').textContent='连接中断';
   tip.hidden=false;tip.className='tip warning';tip.textContent='无法读取后台状态，请检查微信桥连接或重新打开设置。';
  }finally{busy=false;$('monRefresh').disabled=false;due=Date.now()+Number(rate.value)*1000}
 }
 $('monitorTab').onclick=()=>{switchTab('monitor');refresh(true)};
 $('monRefresh').onclick=()=>refresh(true);
 accounts.onchange=()=>{filter='all';tip.hidden=true;render()};
 rate.onchange=()=>{due=0};
 notify.onchange=()=>{if(!notify.checked)tip.hidden=true};
 $('monLog').onclick=()=>{ $('queueRoute').value='';$('queueSince').value='';$('queueUntil').value='';$('queueTab').click() };
 $('monConfig').onclick=()=>$('noticeTab').click();
 document.addEventListener('visibilitychange',()=>{if(visible())refresh()});
 setInterval(()=>{if(visible()){if(+rate.value&&Date.now()>=due)refresh();if(observed)render()}},1000);
 if(location.hash==='#monitor')$('monitorTab').click();
}
export const monitorScript=';('+monitor.toString()+')($,api,switchTab);';
