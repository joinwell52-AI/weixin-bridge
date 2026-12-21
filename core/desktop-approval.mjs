import {openSync,readSync,closeSync,fstatSync,realpathSync} from 'node:fs';
import {relative,isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {desktop} from './task-events.mjs';
import {readDefaultProfile} from './setup.mjs';
import {displayableCommand,desktopGrant} from './operation-approval.mjs';
import {validPort,validSecret} from './config.mjs';

// Do not forward an agent's delegated work, queued Weixin messages or a stale turn.
export function composerTurn(file,turn){
 const fd=openSync(file,'r');
 try{
  const size=fstatSync(fd).size,buf=Buffer.alloc(Math.min(size,4*1024*1024));
  const bytes=readSync(fd,buf,0,buf.length,size-buf.length);
  for(const line of buf.subarray(0,bytes).toString().split('\n').reverse()){
   if(!line.includes('event_msg'))continue;
   const {type,payload:p}=JSON.parse(line);
   if(type!=='event_msg')continue;
   if(['turn_aborted','task_complete','task_failed'].includes(p.type)&&p.turn_id===turn)return false;
   if(p.type==='task_started')return p.turn_id===turn&&p.turn_attribution?.turn_trigger==='composer';
  }
  return false;
 }finally{closeSync(fd)}
}

export function validDesktopTool(tool){
 return displayableCommand(tool?.command)&&Object.keys(tool).every(k=>
   k==='command'||k==='description'||(k==='sandbox_permissions'&&tool[k]==='require_escalated'));
}

export async function desktopDecision(input,directory,signal=AbortSignal.timeout(95000)){
 const {session_id:route,turn_id:turn,tool_input:tool,cwd,transcript_path:path}=input;
 if(input.hook_event_name!=='PermissionRequest'||input.tool_name!=='Bash'||input.agent_id||input.agent_type||
    !turn||!validDesktopTool(tool)||typeof cwd!=='string'||!isAbsolute(cwd))return null;
 const target=desktop(route);
 if(!target||!path||relative(target.file,realpathSync.native(path))||relative(target.cwd,realpathSync.native(cwd)))return null;
 const db=new DatabaseSync(join(directory,'channel.sqlite'),{readOnly:true});
 try{if(desktopGrant(db,route)?.identity!==target.identity)return null}finally{db.close()}
 if(!composerTurn(target.file,turn))return null;
 const env=readDefaultProfile({WX_MCP_DATA_DIR:directory});
 if(!validPort(env?.WX_MCP_PORT)||!validSecret(env?.WX_MCP_TOKEN))return null;
 const response=await fetch('http://127.0.0.1:'+Number(env.WX_MCP_PORT)+'/v1/operation-approval',{
   method:'POST',redirect:'error',signal,headers:{authorization:'Bearer '+env.WX_MCP_TOKEN,'content-type':'application/json'},
   body:JSON.stringify({name:'desktop',args:{route,identity:target.identity,command:tool.command,...(tool.sandbox_permissions&&{escalated:true})}})
 });
 if(!response.ok)return null;
 const {approved}=await response.json();
 if(approved!==true)return approved===false?false:null;
 return !signal.aborted&&desktop(route)?.identity===target.identity&&composerTurn(target.file,turn);
}

export function hookAnswer(result){
 if(typeof result!=='boolean')return {};
 return {hookSpecificOutput:{hookEventName:'PermissionRequest',decision:result?{behavior:'allow'}:
   {behavior:'deny',message:'微信未批准此次操作。请勿自动重试。'}}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let result=null;
 try{
  let raw='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin){raw+=chunk;if(raw.length>65536)throw Error('input too large')}
  result=await desktopDecision(JSON.parse(raw),process.argv[2]);
 }catch{/* Missing hook context returns control to the normal Codex approval prompt. */}
 process.stdout.write(JSON.stringify(hookAnswer(result)));
}
