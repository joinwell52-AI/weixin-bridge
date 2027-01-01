import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const entry=fileURLToPath(new URL('./dot-direct.mjs',import.meta.url));

// One cloud listen invocation owns its worker. Never fabricate a cloud heartbeat.
export async function listen(dir,host,conversation,secret){
  const parent=process.ppid;
  let worker,attempt=0,pin;
  const stop=()=>{worker?.kill();process.exit(0);};
  const owner=setInterval(()=>{try{process.kill(parent,0);}catch(e){if(e.code==='ESRCH')stop();}},3000);
  owner.unref();
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
  if(process.connected)process.once('disconnect',stop);
  try{
    for(;;){
      const args=[entry,'wait',dir,'110',...(host?[host,conversation]:[])];
      const env={...process.env};
      if(secret)env.WXBR_DOT_HOST_SECRET=secret;
      if(pin)env.WXBR_LISTEN_PIN=pin;
      worker=spawn(process.execPath,args,{env,windowsHide:true,stdio:['ignore','pipe','inherit','ipc']});
      let output='',fatal=false;
      worker.on('message',m=>{
        if(m?.permanent)fatal=true;
        if(m?.pin)pin=m.pin;
      });
      if(process.connected)process.send({worker:worker.pid});
      worker.stdout.setEncoding('utf8');
      worker.stdout.on('data',v=>{output+=v;});
      const limit=setTimeout(()=>worker?.kill(),135000);
      let code;
      try{[code]=await once(worker,'close');}finally{clearTimeout(limit);}
      worker=null;
      if(fatal)throw Error('listener_not_authorized_or_inactive');
      if(code===0&&output.trim()){
        const event=JSON.parse(output);
        if(event)return event;
        attempt=0;
        continue;
      }
      const seconds=[2,5,10,30][Math.min(attempt++,3)];
      console.error('dot_worker_retry_seconds',seconds);
      await sleep(seconds*1000);
    }
  }finally{clearInterval(owner);worker?.kill();if(process.connected)process.disconnect();}
}
