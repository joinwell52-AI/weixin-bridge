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
export function event(db,w,cwd,e){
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
 const links=Array.from(String(p.last_agent_message||'').matchAll(/\[[^\]\n]*\]\(<?([^)\n>]+)>?\)/g),m=>m[1]);
 const declared=db.prepare('SELECT path FROM task_manifest WHERE run=?').all(r.id);
 if(declared.length)links.splice(0,links.length,...declared.map(f=>f.path));
 const files=['done','approval'].includes(status)?(w.files?artifacts(cwd,links,r.started,time):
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
  const lines=buf.toString('utf8',0,boundary).trim().split('\n');
  atomic(db,()=>{
   if(!db.prepare("UPDATE task_watch SET pos=?,issue='' WHERE enabled=1 AND id=? AND pos=?").run(w.pos+boundary,w.id,w.pos).changes)return;
   for(const line of lines)if(line.includes('"event_msg"')||line.includes('<heartbeat>'))event(db,w,t.cwd,JSON.parse(line));
  });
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
    poll((key,kind,time)=>channel.desktopReveal(grants.get('local'),key,kind,time));
   pump(db,channel,grants);
   await delay(1500,null,{signal}).catch(()=>{});
  }
 }finally{db.close()}
}
