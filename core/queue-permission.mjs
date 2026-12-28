import {openSync,readSync,closeSync,fstatSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const hash=value=>createHash('sha256').update(value).digest('hex');

// Match the current turn only. Missing, truncated or ambiguous evidence leaves approval in Codex.
export function permissionTurn(file,turn){
 const fd=openSync(file,'r');
 try{
  const size=fstatSync(fd).size,buf=Buffer.alloc(Math.min(size,4*1024*1024));
  const n=readSync(fd,buf,0,buf.length,size-buf.length);
  const lines=buf.subarray(0,n).toString().split('\n');
  if(size>buf.length)lines.shift();
  let context,original;
  for(const line of lines.reverse()){
   if(!line.trim())continue;
   const {type,payload:p}=JSON.parse(line);
   if(type==='event_msg' && ['turn_aborted','task_complete','task_failed'].includes(p.type))return;
   if(type==='turn_context' && !context)context=p;
   if(type==='response_item' && p.type==='message' && p.role==='user')original=p;
   if(type!=='event_msg'||p.type!=='task_started')continue;
   if(p.turn_id!==turn||context?.turn_id!==turn||context.approval_policy!=='on-request'||
      (context.approvals_reviewer && context.approvals_reviewer!=='user'))return;
   const source=p.turn_attribution?.turn_trigger;
   if(source==='composer')return {source};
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
