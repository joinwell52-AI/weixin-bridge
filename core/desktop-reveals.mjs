import {openSync,closeSync,readSync,fstatSync,readdirSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

// This is a best-effort display signal only. It never supplies decisions or command text.
export function desktopReveals(root,started=Date.now()){
 const seen=new Map(),offsets=new Map();
 return function poll(notify,now=Date.now()){
  const d=new Date(now),path=join(root,String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));
  for(const [key,time] of seen)if(time<now-30000)seen.delete(key);
  for(const [file,state] of offsets)if(state.at<now-60000)offsets.delete(file);
  if(!root||!started)return;
  let entries;
  try{entries=readdirSync(path,{withFileTypes:true})}catch{return}
  for(const e of entries){
   if(!e.isFile()||!/^codex-desktop-[\w-]+\.log$/i.test(e.name))continue;
   const file=join(path,e.name);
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
     const m=/^(\d{4}-\d\d-\d\dT\S+Z) info \[electron-message-handler\] \[windows-review-request\] reveal requested conversationId=([a-f0-9-]{36}) hostId=local method=item\/([a-zA-Z][a-zA-Z0-9_]{0,63})\/requestApproval requestId=([\w.-]{1,100})(?: wasMinimized=(?:true|false))?$/.exec(line.replace(' method=mcpServer/elicitation/request ', ' method=item/mcp/requestApproval '));
     if(!m)continue;
     const time=Date.parse(m[1]),key=e.name+':'+m[2]+':'+m[4];
     if(!Number.isFinite(time)||time<started||time>now||time<now-20000||seen.has(key))continue;
     seen.set(key,now);
     notify(m[2],['commandExecution','fileChange','permissions','mcp','browserUpload','browserDownload'].includes(m[3])?m[3]:'other',time);
    }
   }catch{/* Desktop logs are optional and can rotate. */}finally{if(fd!==undefined)closeSync(fd)}
  }
 };
}

export function autoReviewOrigin(file,time){
 const fd=openSync(file,'r');
 try{
  const size=fstatSync(fd).size;
  // Scan backwards in bounded chunks. Active browser turns can include large screenshots.
  function* recent(){
   let end=size, tail=Buffer.alloc(0);
   while(end>0 && size-end<64*1024*1024){
    const length=Math.min(end,512*1024),block=Buffer.alloc(length);
    end-=length;
    if(readSync(fd,block,0,length,end)!==length)return;
    const data=Buffer.concat([block,tail]);
    let stop=data.length;
    for(let i=data.lastIndexOf(10);i>=0;i=i?data.lastIndexOf(10,i-1):-1){
     if(stop>i+1)yield data.toString('utf8',i+1,stop);
     stop=i;
    }
    if(stop>12*1024*1024)return;
    tail=data.subarray(0,stop);
   }
   if(!end&&tail.length)yield tail.toString('utf8');
  }
  let ctx,original;
  for(const l of recent()){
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
    if(source==='composer')return {source};
    if(source==='queue'&&original?.content?.length===1&&original.content[0].type==='input_text'){
     const text=original.content[0].text;
     const marker=typeof text==='string'&&/\n【WXBR ([0-9a-f]{12})】$/u.exec(text);
     if(marker)return {source,marker:marker[1],digest:createHash('sha256').update(text).digest('hex')};
    }
    return;
   }
  }
 }catch{return}finally{closeSync(fd)}
}
