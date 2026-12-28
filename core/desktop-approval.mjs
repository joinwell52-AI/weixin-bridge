import {realpathSync} from 'node:fs';
import {relative,isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {desktop} from './task-events.mjs';
import {readDefaultProfile} from './setup.mjs';
import {reviewableInspection,nativeCommand,desktopGrant,queueAuthorized} from './operation-approval.mjs';
import {validPort,validSecret} from './config.mjs';

import {category,describe} from './approval-detail.mjs';
import {permissionTurn,queueSource} from './queue-permission.mjs';

export function validDesktopTool(tool){
 return nativeCommand(tool?.command)&&Object.keys(tool).every(k=>
   k==='command'||k==='description'||(k==='sandbox_permissions'&&tool[k]==='require_escalated'));
}

export async function desktopDecision(input,directory,signal=AbortSignal.timeout(95000)){
 const {session_id:route,turn_id:turn,tool_input:tool,cwd,transcript_path:path}=input;
 const name=input.tool_name,kind=category(name);
 if(input.hook_event_name!=='PermissionRequest'||!kind||input.agent_id||input.agent_type||
    !turn||!tool||typeof tool!=='object'||typeof cwd!=='string'||!isAbsolute(cwd))return null;
 const target=desktop(route);
 if(!target||!path||relative(target.file,realpathSync.native(path)))return null;
 function match(){
  const proof=permissionTurn(target.file,turn,name==='Bash'&&tool.sandbox_permissions==='require_escalated',kind);
  if(!proof)return;
  const db=new DatabaseSync(join(directory,'channel.sqlite'),{readOnly:true});
  try{
   if(proof.source==='composer')return desktopGrant(db,route)?.identity===target.identity?'composer':undefined;
   const row=db.prepare('SELECT epoch FROM codex_queue_routes WHERE route_key=?').get(route);
   if(row && queueAuthorized(db,row.epoch,route) &&
     db.prepare('SELECT 1 FROM active_windows WHERE epoch=? AND route_key=?').get(row.epoch,route))
     return queueSource(directory,row.epoch,route,proof);
  }finally{db.close()}
 }
 const source=match();
 const actual=realpathSync.native(cwd);
 const cross=!!relative(target.cwd,actual);
 const limit=cross&&(!reviewableInspection(actual,tool.command)||relative(cwd,actual))?'directory':
   !nativeCommand(tool.command)?'command':!validDesktopTool(tool)?'scope':'';
 const detail={name,cwd:actual,input:tool};
 const extended=name!=='Bash'||!!limit;
 const actionable=!extended||(!relative(cwd,actual)&&!!describe(detail)&&Buffer.byteLength(JSON.stringify(detail))<26000);
 const description=name==='Bash'&&typeof tool.description==='string'&&tool.description.length<=180?tool.description:undefined;
 if(!source)return null;
 const env=readDefaultProfile({WX_MCP_DATA_DIR:directory});
 if(!validPort(env?.WX_MCP_PORT)||!validSecret(env?.WX_MCP_TOKEN))return null;
 const response=await fetch('http://127.0.0.1:'+Number(env.WX_MCP_PORT)+'/v1/operation-approval',{
   method:'POST',redirect:'error',signal,headers:{authorization:'Bearer '+env.WX_MCP_TOKEN,'content-type':'application/json'},
   body:JSON.stringify({name:'desktop',args:{route,identity:target.identity,turn,...(source!=='composer'&&{queueEvent:source}),
     ...(actionable&&extended?{detail,description}:actionable?{...(cross?{inspection:{cwd:actual,command:tool.command}}:{command:tool.command}),description:tool.description}:{desktopOnly:true,limit,kind,description}),...(name==='Bash'&&tool.sandbox_permissions&&{escalated:true})}})
 });
 if(!actionable||!response.ok)return null;
 const {approved}=await response.json();
 if(approved!==true)return approved===false?false:null;
 return !signal.aborted&&realpathSync.native(cwd)===actual&&desktop(route)?.identity===target.identity&&match()===source;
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
