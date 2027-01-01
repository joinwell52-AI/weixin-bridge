#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {runDirect,transientDirect} from './dot-direct.mjs';

const [action,profile,account,host,conversation,input,...extra]=process.argv.slice(2);
const secret=process.env.WXBR_REMOTE_SECRET;
delete process.env.WXBR_REMOTE_SECRET;
const usage='weixin-bridge-remote <register|status|pause|exit|resume|watch|listen|wait|take|reply|receipt|defer> PROFILE ACCOUNT HOST CONVERSATION [LABEL|SECONDS|NONCE]';
const entry=fileURLToPath(import.meta.url);
const line=value=>process.stdout.write(JSON.stringify(value??null)+'\n');

// Only the supervisor owns the long-lived stream. A worker never claims an event.
async function watch(dir){
  let worker,attempt=0;
  const stop=()=>{worker?.kill();process.exit(0);};
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  process.stdout.on('error',stop);
  for(;;){
    worker=spawn(process.execPath,[entry,'wait',dir,account,host,conversation,'110'],{
      env:{...process.env,WXBR_REMOTE_SECRET:secret},windowsHide:true,
      stdio:['ignore','pipe','inherit','ipc']
    });
    let result='',permanent=false;
    worker.on('message',m=>{if(m?.permanent)permanent=true;});
    if(process.send)process.send({worker:worker.pid});
    worker.stdout.setEncoding('utf8');
    worker.stdout.on('data',chunk=>{result+=chunk;});
    const [code]=await once(worker,'close');
    worker=null;
    if(code===0){
      const event=JSON.parse(result);
      attempt=0;
      if(event){
        if(!line(event))await once(process.stdout,'drain');
        if(action==='listen')return;
      }
      continue;
    }
    // On Windows an externally killed worker can also exit 1. Only a reported permanent error stops supervision.
    if(permanent){
      process.exitCode=1;
      return;
    }
    const wait=[2,5,10,30][Math.min(attempt++,3)];
    console.error('remote_wait_retry_in_seconds',wait);
    await sleep(wait*1000);
  }
}

async function main(){
  if(action==='--help'){console.log(usage);return;}
  if(!profile||!account||!host||!conversation||extra.length||
    !['register','status','pause','exit','resume','watch','listen','wait','take','reply','receipt','defer'].includes(action))throw Error('invalid_arguments');
  if(!/^[a-f0-9]{64}$/.test(secret??''))throw Error('missing_remote_credential');
  const dir=resolve(profile);
  if(!existsSync(join(dir,'channel.sqlite')))throw Error('missing_profile');
  if(action==='watch'||action==='listen')return watch(dir);
  if(process.send)process.once('disconnect',()=>process.exit(0));
  const result=await runDirect({action,dir,input,host,conversation,secret,account});
  line(result);
  if(process.connected)process.disconnect();
}
main().catch(e=>{
  console.error(/^[a-z_]+$/.test(e.message)?e.message:'remote_host_error');
  process.exitCode=transientDirect(e)?75:1;
  if(process.connected)process.send({permanent:process.exitCode===1},()=>process.disconnect());
});
