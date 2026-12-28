import {openSync,readSync,closeSync,fstatSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const hash=value=>createHash('sha256').update(value).digest('hex');

// Only explicit interactive triggers may reuse the bound desktop grant.
// A queued WXBR message must not become a desktop grant through Run now.
export function desktopTrigger(trigger,original){
 if(trigger==='composer')return true;
 if(!['composer_queue_run_now','remote_ios','remote_android'].includes(trigger))return false;
 return !original?.content?.some?.(c=>typeof c?.text==='string'&&/【WXBR [a-f0-9]{12}】/iu.test(c.text));
}

// Only a native PermissionRequest enters this path. MCP elicitation and
// request_permissions do not authorize a shell prompt.
function allowsCommandPrompt(policy,escalated,kind){
 if(policy==='on-request')return true;
 const g=policy?.granular;
 if(!g || typeof g.rules!=='boolean' || typeof g.sandbox_approval!=='boolean' ||
    typeof g.mcp_elicitations!=='boolean')return false;
 if(kind==='MCP 工具')return g.mcp_elicitations;
 if(kind==='文件修改')return g.sandbox_approval;
 return escalated ? g.sandbox_approval : g.rules;
}

export function* recentTurnLines(fd){
  const size=fstatSync(fd).size;
  // Scan backwards in bounded chunks. Active browser turns can include large screenshots.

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
    if(stop>32*1024*1024)return;
    tail=data.subarray(0,stop);
   }
   if(!end&&tail.length)yield tail.toString('utf8');
  }

// Match the current turn only. Missing, truncated or ambiguous evidence leaves approval in Codex.
export function permissionTurn(file,turn,escalated=false,kind){
 const fd=openSync(file,'r');
 try{
  let context,original;
  for(const line of recentTurnLines(fd)){
   if(!line.trim())continue;
   const {type,payload:p}=JSON.parse(line);
   if(type==='event_msg' && ['turn_aborted','task_complete','task_failed'].includes(p.type))return;
   if(type==='turn_context' && !context)context=p;
   if(type==='response_item' && p.type==='message' && p.role==='user')original=p;
   if(type!=='event_msg'||p.type!=='task_started')continue;
   // PermissionRequest runs BEFORE automatic review. Leave auto_review and
   // guardian_subagent to Codex. Only an actual post-routing server request
   // on a connection owned by the bridge can be answered in that mode.
   if(p.turn_id!==turn||context?.turn_id!==turn||!allowsCommandPrompt(context.approval_policy,escalated,kind)||
      (context.approvals_reviewer && context.approvals_reviewer!=='user'))return;
   const source=p.turn_attribution?.turn_trigger;
   if(desktopTrigger(source,original))return {source:'composer',trigger:source};
   if(source!=='queue'||original?.content?.length!==1||original.content[0].type!=='input_text')return;
   const text=original.content[0].text;
   const marker=typeof text==='string' && /\n【WXBR ([0-9a-f]{12})】$/u.exec(text);
   if(marker)return {source,marker:marker[1],digest:hash(text)};
   return;
  }
 }finally{closeSync(fd)}
}

export function queueSource(directory,epoch,route,proof){
 const file=join(directory,'queue-'+hash(JSON.stringify([epoch,route]))+'.sqlite');
 if(!existsSync(file)||!proof?.digest)return;
 const q=new DatabaseSync(file,{readOnly:true});
 try{
  const rows=q.prepare(`SELECT id FROM records WHERE category='message'
   AND json_extract(data,'$.state')='running' AND json_extract(data,'$.queueDigest')=? LIMIT 2`).all(proof.digest);
  if(rows.length===1&&hash(rows[0].id).slice(0,12)===proof.marker)return rows[0].id;
 }finally{q.close()}
}
