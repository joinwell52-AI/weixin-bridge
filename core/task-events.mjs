import {stage,usesSnapshot} from './queue-objects.mjs';
import {DatabaseSync} from 'node:sqlite';
import {openSync,closeSync,statSync,fstatSync,readSync,realpathSync} from 'node:fs';
import {basename,resolve,join,relative,isAbsolute,sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {profileForThread} from '../adapters/conversation/provider.mjs';
import {validFileName,mediaLimit} from './media.mjs';
import {begin,finish,atomic,pump,hash} from './task-ledger.mjs';
import {notificationSource} from './notifications.mjs';

export function desktop(route){
 if(!/^[a-f0-9-]{36}$/i.test(route))return;
 try{
  const home=profileForThread(route)?.CODEX_HOME;
  if(!home)return;
  const state=new DatabaseSync(join(home,'state_5.sqlite'),{readOnly:true});
  try{
   const r=state.prepare('SELECT rollout_path,cwd FROM threads WHERE id=? AND archived=0').get(route);
   const file=realpathSync.native(r.rollout_path),cwd=realpathSync.native(r.cwd);
   if(!file.startsWith(realpathSync.native(join(home,'sessions'))+sep)||!file.endsWith(route+'.jsonl'))return;
   const s=statSync(file,{bigint:true});
   return {file,cwd,home,size:Number(s.size),identity:hash(file,cwd,String(s.ino),String(s.dev))};
  }finally{state.close()}
 }catch{return}
}
export function artifacts(cwd,links,start,end){
 const root=resolve(cwd,'outputs'),result=[],seen=new Set();
 let total=0;
 for(const link of links){
  if(result.length>=10)break;
  try{
   if(/^([a-z]+:)?[\\/]{2}/i.test(link))continue;
   const file=resolve(cwd,decodeURIComponent(link).replace(/^\/(?=[a-z]:)/i,''));
   const name=basename(file),rel=relative(root,file);
   if(isAbsolute(rel)||rel.split(sep).some(p=>p.startsWith('.')||!validFileName(p))||seen.has(file)||
    !/\.(html?|xlsx|docx|pptx|pdf|csv|txt|md|png|jpe?g|webp|mp4|zip)$/i.test(name))continue;
   seen.add(file);
   if(relative(file,realpathSync.native(file)))throw Error();
   const fd=openSync(file,'r');
   try{
    const s=fstatSync(fd);
    if(!s.isFile()||s.nlink!==1||s.size<1||s.size>mediaLimit||s.mtimeMs<start-1000||s.mtimeMs>end+1000||
     (total+=s.size)>32*1024*1024)throw Error();
    const data=Buffer.alloc(s.size);
    if(readSync(fd,data)!==s.size||s.mtimeMs!==fstatSync(fd).mtimeMs||statSync(file).ino!==s.ino)throw Error();
    result.push({name,data});
   }finally{closeSync(fd)}
  }catch{result.push({name:'附件检查失败'})}
 }
 return result;
}
function declarations(db,r){
 return db.prepare('SELECT path FROM task_manifest WHERE run=? ORDER BY rowid').all(r.id).map(f=>f.path);
}
function outputLinks(p,paths){
 const links=paths.length?paths:Array.from(String(p.last_agent_message||'').matchAll(/\[[^\]\n]*\]\(<?([^)\n>]+)>?\)/g),m=>m[1]);
 return links;
}
function prepare(db,w,cwd,e){
 const p=e.payload,time=Date.parse(e.timestamp);
 if(!w.files||!Number.isFinite(time)||p.error)return;
 const r=db.prepare("SELECT * FROM task_runs WHERE id=? AND status='running'").get(hash(w.id,p.turn_id));
 if(!r)return;
 const paths=declarations(db,r);
 let reserved=0;
 const files=artifacts(cwd,outputLinks(p,paths),r.started,time).map(f=>{
  if(!f.data||!usesSnapshot(f.data.length))return f;
  try{
   const snapshot=stage(db,w,f.name,f.data,reserved);
   reserved+=snapshot.size;
   return {name:f.name,snapshot};
  }
  catch(err){
   if(String(err.code).startsWith('ERR_SQLITE'))throw err;
   return {name:f.name,error:err.message==='snapshot_quota'?'snapshot_quota':'snapshot_failed'};
  }
 });
 return {paths,files};
}
export function event(db,w,cwd,e,prepared){
 const p=e.payload||{},time=Date.parse(e.timestamp);
 if(!Number.isFinite(time))return;
 if(e.type==='response_item'&&w.schedule&&p.type==='function_call_output'&&p.namespace==='agent'&&
   typeof p.output==='string'&&p.output.startsWith('<heartbeat>\n  <automation_id>'+w.schedule+'</automation_id>')){
  db.prepare("UPDATE task_runs SET status='running' WHERE watch=? AND status='checking' AND id=(SELECT id FROM task_runs WHERE watch=? ORDER BY rowid DESC LIMIT 1)").run(w.id,w.id);
  return;
 }
 if(e.type!=='event_msg'||!p.turn_id)return;
 const turn=p.turn_id;
 if(p.type==='task_started'){
  const trigger=p.turn_attribution?.turn_trigger;
  if(w.schedule?trigger!=='automation_heartbeat_scheduled':!['composer','app_tool_send_message'].includes(trigger))return;
  const id=begin(db,w,turn,time);
  if(w.schedule)db.prepare("UPDATE task_runs SET status='checking' WHERE id=? AND status='running'").run(id);
  return;
 }
 if(!['task_complete','turn_aborted','task_failed'].includes(p.type))return;
 const r=db.prepare('SELECT * FROM task_runs WHERE id=?').get(hash(w.id,turn));
 if(!r)return;
 if(r.status==='checking'){
  db.prepare("UPDATE task_runs SET status='unmatched',ended=? WHERE id=?").run(time,r.id);return;
 }
 if(r.status!=='running')return;
 const status=p.type==='turn_aborted'?'cancelled':p.type==='task_failed'||p.error?'failed':w.schedule&&(w.host==='growth'||db.prepare('SELECT 1 FROM task_review WHERE watch=?').get(w.id))?'approval':'done';
 const paths=declarations(db,r);
 if(prepared&&JSON.stringify(prepared.paths)!==JSON.stringify(paths))throw Error('manifest_changed');
 const links=outputLinks(p,paths);
 const files=['done','approval'].includes(status)?(w.files?prepared?.files??artifacts(cwd,links,r.started,time):
  links.filter(path=>/(?:^|[\\/])outputs[\\/]/i.test(path)).slice(0,10).map(()=>({name:'未授权附件',disabled:true}))):[];
 finish(db,w,turn,time,status,files);
 db.prepare('DELETE FROM task_manifest WHERE run=?').run(r.id);
}
export function ingest(db,w,t){
 if(!t||t.identity!==w.identity||t.size<w.pos)throw Error('source_changed');
 if(t.size===w.pos)return;
 const fd=openSync(t.file,'r');
 try{
  const buf=Buffer.alloc(Math.min(8*1024*1024,t.size-w.pos));
  const len=readSync(fd,buf,0,buf.length,w.pos);
  const boundary=buf.lastIndexOf(10,len-1)+1;
  if(!boundary&&len<8*1024*1024)return;
  if(!boundary)throw Error('event_size');
  // Commit preceding events before staging a completion. Never advance past
  // a completion until its manifest, files and cursor can be committed together.
  let pos=w.pos,events=[];
  function commit(end,prepared){
   if(end===pos)return true;
   const ok=atomic(db,()=>{
    const updated=db.prepare("UPDATE task_watch SET pos=?,issue='' WHERE enabled=1 AND id=? AND pos=? AND identity=? AND epoch=? AND host=? AND account=? AND files=?")
     .run(end,w.id,pos,w.identity,w.epoch,w.host,w.account,+w.files);
    if(!updated.changes)return false;
    for(const e of events)event(db,w,t.cwd,e,prepared);
    return true;
   });
   pos=end;events=[];return ok;
  }
  for(let at=0;at<boundary;){
   const next=buf.indexOf(10,at)+1,line=buf.toString('utf8',at,next);
   if(line.includes('"event_msg"')||line.includes('<heartbeat>')){
    const e=JSON.parse(line);
    if(process.env.WX_QUEUE_SNAPSHOTS!=='0'&&e.type==='event_msg'&&e.payload?.type==='task_complete'&&e.payload.turn_id){
     if(!commit(w.pos+at))return;
     const prepared=prepare(db,w,t.cwd,e);
     events.push(e);
     if(!commit(w.pos+next,prepared))return;
    }else events.push(e);
   }
   at=next;
  }
  commit(w.pos+boundary);
 }finally{closeSync(fd)}
}
import {desktopReveals} from './desktop-reveals.mjs';
export async function watchTasks(directory,channel,grants,signal){
 const poll=process.platform==='win32'&&process.env.LOCALAPPDATA&&desktopReveals(join(process.env.LOCALAPPDATA,'Codex','logs'));
 const db=new DatabaseSync(join(directory,'channel.sqlite'));
 try{
  db.exec('PRAGMA busy_timeout=2000');
  while(!signal.aborted){
   for(const w of db.prepare('SELECT * FROM task_watch WHERE enabled=1').all()){
    try{
     if(!notificationSource(db,{id:w.account,epoch:w.epoch},w.route))throw Error('binding');
     ingest(db,w,desktop(w.route));
     if(w.issue||Date.now()-w.seen>10000)db.prepare("UPDATE task_watch SET seen=?,issue='' WHERE id=?").run(Date.now(),w.id);
    }catch{db.prepare("UPDATE task_watch SET issue='请检查绑定和桌面事件，必要时重新开启' WHERE id=?").run(w.id)}
   }
   if(poll&&db.prepare('SELECT 1 FROM desktop_approval_routes UNION ALL SELECT 1 FROM queue_approval_routes LIMIT 1').get())
    poll((key,kind,time,request)=>channel.desktopReveal(grants.get('local'),key,kind,time,request));
   pump(db,channel,grants);
   await delay(1500,null,{signal}).catch(()=>{});
  }
 }finally{db.close()}
}
