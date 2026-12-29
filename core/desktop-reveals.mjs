import {openSync,closeSync,readSync,fstatSync,readdirSync,lstatSync} from 'node:fs';
import {desktopTrigger,recentTurnLines} from './queue-permission.mjs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

// This is a best-effort display signal only. It never supplies decisions or command text.
export function desktopReveals(root,started=Date.now()){
 const seen=new Map(),offsets=new Map(),requests=new Map();
 // The renderer and app-server write different files in the same desktop session.
 const pending=new Map(),answered=new Map();
 return function poll(notify,now=Date.now()){
  for(const [id,time] of answered)if(time<now-30000)answered.delete(id);
  for(const [id,item] of pending)if(item.time<now-86400000){item.closed=true;pending.delete(id)}
  const d=new Date(now),path=join(root,String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));
  for(const [key,time] of seen)if(time<now-30000)seen.delete(key);
  for(const [file,state] of offsets)if(state.at<now-60000)offsets.delete(file);
  for(const [id,r] of requests)if(r.time<now-5000)requests.delete(id);
  if(!root||!started)return;
  let entries;
  try{entries=readdirSync(path,{withFileTypes:true})}catch{return}
  for(const e of entries){
   if(!e.isFile()||!/^codex-desktop-[\w-]+\.log$/i.test(e.name))continue;
   const file=join(path,e.name);
   const session=e.name.match(/^codex-desktop-([a-f0-9-]{36})-/i)?.[1]??e.name;
   function show(thread,kind,time,id){
    const key=session+':'+id;
    if(answered.get(key)>=time)return;
    const previous=pending.get(key);
    if(previous && previous.thread===thread)return;
    if(previous)previous.closed=true;
    const item={time,thread,closed:false};
    pending.set(key,item);
    notify(thread,kind,time,item);
   }
   let fd;
   try{
    const st=lstatSync(file);
    if(!st.isFile()||st.mtimeMs<now-30000)continue;
    const prev=offsets.get(file);
    if(prev?.size===st.size&&prev.mtime===st.mtimeMs)continue;
    fd=openSync(file,'r');
    const {size}=fstatSync(fd),pos=Math.max(prev?.pos<=size?prev.pos:0,size-131072);
    const buf=Buffer.alloc(size-pos),n=readSync(fd,buf,0,buf.length,pos);
    const end=buf.lastIndexOf(10,n-1)+1;
    offsets.set(file,{at:now,size,mtime:st.mtimeMs,pos:pos+end});
    for(const line of buf.toString('utf8',0,end).split(/\r?\n/)){
     if(line.includes('Sending server response id=')){
      const response=/^(\S+) info \[host-app-server-manager\] Sending server response id=([\w.-]{1,100}) method=(?:item\/\w+\/requestApproval|mcpServer\/elicitation\/request) response=/.exec(line);
      if(response){
       const key=session+':'+response[2],time=Date.parse(response[1]),item=pending.get(key);
       if(time>=started&&time<=now){
        answered.set(key,time);
        if(item&&time>=item.time){item.closed=true;pending.delete(key)}
       }
      }
      continue;
     }
     // A received request alone is not proof that the desktop showed it.
     if(line.includes('[desktop-notifications]')){
      const received=/^(\S+) info \[electron-message-handler\] \[desktop-notifications\] received approval conversationId=([a-f0-9-]{36}) kind=(\w{1,64}) rendererWebContentsId=\d+ rendererWindowAppearance=\w+ rendererWindowFocused=(?:true|false) rendererWindowId=\d+ rendererWindowVisible=(?:true|false) requestId=(\d+)$/.exec(line);
      if(received){
       const time=Date.parse(received[1]);
       if(time>=started&&time<=now&&now-time<5000)
        requests.set(file+':'+received[4],{time,thread:received[2],kind:received[3]});
       continue;
      }
      const shown=/^(\S+) info \[desktop-notifications\] show notification actionCount=[1-9]\d* kind=permission notificationId=approval-local-(\d+)$/.exec(line);
      if(!shown)continue;
      const id=file+':'+shown[2],r=requests.get(id),time=Date.parse(shown[1]);
      requests.delete(id);
      if(!r||!(time>=r.time&&time<=now&&time-r.time<5000))continue;
      const key=e.name+':'+r.thread+':'+shown[2];
      if(!seen.has(key)){
       seen.set(key,now);
       show(r.thread,['commandExecution','fileChange','permissions','mcp','browserUpload','browserDownload'].includes(r.kind)?r.kind:'other',time,shown[2]);
      }
      continue;
     }
     const m=/^(\d{4}-\d\d-\d\dT\S+Z) info \[electron-message-handler\] \[windows-review-request\] reveal requested conversationId=([a-f0-9-]{36}) hostId=local method=item\/([a-zA-Z][a-zA-Z0-9_]{0,63})\/requestApproval requestId=([\w.-]{1,100})(?: wasMinimized=(?:true|false))?$/.exec(line.replace(' method=mcpServer/elicitation/request ', ' method=item/mcp/requestApproval '));
     if(!m)continue;
     const time=Date.parse(m[1]),key=e.name+':'+m[2]+':'+m[4];
     if(!Number.isFinite(time)||time<started||time>now||time<now-20000||seen.has(key))continue;
     seen.set(key,now);
     show(m[2],['commandExecution','fileChange','permissions','mcp','browserUpload','browserDownload'].includes(m[3])?m[3]:'other',time,m[4]);
    }
   }catch{/* Desktop logs are optional and can rotate. */}finally{if(fd!==undefined)closeSync(fd)}
  }
 };
}

export function autoReviewOrigin(file,time){
 const fd=openSync(file,'r');
 try{
  const offset=fstatSync(fd).size;
  let ctx,original;
  for(const l of recentTurnLines(fd)){
   if(!l.trim())continue;
   const {type,payload:p,timestamp}=JSON.parse(l);
   if(type==='response_item'&&p.type==='message'&&p.role==='user')original=p;
   if(type==='turn_context'&&!ctx)ctx=p;
   if(type!=='event_msg')continue;
   if(['turn_aborted','task_complete','task_failed'].includes(p.type))return;
   if(p.type==='task_started'){
    if(!(Date.parse(timestamp)<=time)||!p.turn_id||p.turn_id!==ctx?.turn_id||
       !['auto_review','guardian_subagent','user'].includes(ctx.approvals_reviewer??'user'))return;
    const source=p.turn_attribution?.turn_trigger;
    if(desktopTrigger(source,original))return {source:'composer',turn:p.turn_id,offset};
    if(source==='queue'&&original?.content?.length===1&&original.content[0].type==='input_text'){
     const text=original.content[0].text;
     const marker=typeof text==='string'&&/\n【WXBR ([0-9a-f]{12})】$/u.exec(text);
     if(marker)return {source,turn:p.turn_id,offset,marker:marker[1],digest:createHash('sha256').update(text).digest('hex')};
    }
    return;
   }
  }
 }catch{return}finally{closeSync(fd)}
}
