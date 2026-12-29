#!/usr/bin/env node
// The host owns this stdio connection. Replace only the isolated tool implementation.
import { Worker } from 'node:worker_threads';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';

const entry = new URL('./mcp-runtime.mjs',import.meta.url);
const manifest = new URL('../package.json',import.meta.url);
const lock = new URL('../../../.wxbr-updating',import.meta.url);
const workers = new Set();
let current, refreshing, stopped=false, client, server, timer, failed, retryAt=0, sequence=0;
const failure = () => Error('wxbr_runtime_interrupted_check_result_before_retry');

function installed() {
  try {
    if (existsSync(lock)) return;
    const file=statSync(manifest,{bigint:true});
    const key=[file.ino,file.mtimeNs,file.size].join(':');
    if (key===current?.key) return current.build;
    const {name,version}=JSON.parse(readFileSync(manifest,'utf8'));
    if (name==='weixin-bridge-mcp' && typeof version==='string' && version)
      return {key,version};
  } catch { /* The installer can temporarily move node_modules away. */ }
}

function launch(build) {
  const worker=new Worker(entry,{stdout:true,stderr:true});
  worker.stdout.resume();
  worker.stderr.pipe(process.stderr,{end:false});
  const pending=new Map();
  const ready=Promise.withResolvers(), active=Promise.withResolvers();
  active.promise.catch(()=>{});
  let retired=false, exited=false, activated=false;
  const slot={
    build,key:build.key,ready:ready.promise,
    activate() {
      if (!activated) {
        activated=true;
        worker.postMessage({type:'activate',client});
      }
      return active.promise;
    },
    call(params,signal) {
      if(exited||retired||signal.aborted)throw failure();
      const id=++sequence;
      const cancel=()=>worker.postMessage({type:'cancel',id});
      signal.addEventListener('abort',cancel,{once:true});
      const result=Promise.withResolvers();
      pending.set(id,result);
      try { worker.postMessage({type:'call',id,params}); }
      catch { pending.delete(id);result.reject(failure()); }
      return result.promise.finally(()=>{
        signal.removeEventListener('abort',cancel);
        if(retired&&!pending.size)close();
      });
    },
    retire(force=false) {
      retired=true;
      if(force||!pending.size)close();
    }
  };
  workers.add(slot);
  let closing=false;
  function close(){
    if(closing||exited)return;
    closing=true;
    worker.postMessage({type:'close'});
    setTimeout(()=>worker.terminate(),1000).unref();
  }
  function dead(){
    if(exited)return;
    exited=true;
    workers.delete(slot);
    if(current===slot)current=undefined;
    ready.reject(failure());active.reject(failure());
    for(const request of pending.values())request.reject(failure());
    pending.clear();
    if(!closing)console.error('wxbr_mcp_worker_stopped');
  }
  worker.on('error',dead);
  worker.on('exit',dead);
  worker.on('message',msg=>{
    if(msg.type==='ready'){
      try {
        if(msg.protocol!==1||msg.version!==build.version||typeof msg.instructions!=='string')throw failure();
        const {tools}=ListToolsResultSchema.parse({tools:msg.tools});
        if(!tools.some(t=>t.name==='weixin_channel_status')||new Set(tools.map(t=>t.name)).size!==tools.length)throw failure();
        slot.tools=tools;slot.instructions=msg.instructions;
        ready.resolve();
      } catch {ready.reject(failure());}
    }else if(msg.type==='active')active.resolve();
    else if(pending.has(msg.id)){
      const request=pending.get(msg.id);
      pending.delete(msg.id);
      if(msg.type==='result')request.resolve(msg.result);
      else request.reject(failure());
    }
  });
  return slot;
}

async function refresh(build){
  let candidate,timeout;
  try {
    candidate=launch(build);
    const deadline=new Promise((_,reject)=>{timeout=setTimeout(()=>reject(failure()),15000);});
    await Promise.race([candidate.ready,deadline]);
    if(client)await Promise.race([candidate.activate(),deadline]);
    if(stopped||installed()?.key!==build.key||!workers.has(candidate))throw failure();
    const old=current;
    current=candidate;failed=undefined;
    old?.retire();
    if(client){
      console.error('wxbr_mcp_reloaded',build.version);
      server.sendToolListChanged().catch(()=>{});
    }
  }catch{
    candidate?.retire(true);
    if(failed!==build.key)console.error('wxbr_mcp_reload_failed');
    failed=build.key;retryAt=Date.now()+30000;
    if(!current)throw failure();
  }finally{clearTimeout(timeout);}
}

function check(){
  if(stopped)return;
  if(refreshing)return refreshing;
  const build=installed();
  if(!build||current?.key===build.key||(failed===build.key&&Date.now()<retryAt))return;
  refreshing=refresh(build).finally(()=>{refreshing=undefined;});
  return refreshing;
}

async function runtime(signal){
  // Never replay calls. Wait before dispatch while the updater checks the backend.
  const deadline=Date.now()+45000;
  while(existsSync(lock)&&Date.now()<deadline&&!stopped)await delay(200,undefined,{signal});
  if(stopped||existsSync(lock))throw Error('wxbr_update_in_progress');
  await check();
  if(!current||stopped)throw failure();
  const slot=current;
  if(client)await slot.activate();
  return slot;
}

const initial=await runtime();
server=new Server({name:'weixin-bridge-mcp',version:initial.build.version},
  {capabilities:{tools:{listChanged:true}},instructions:initial.instructions});
server.oninitialized=()=>{
  client=server.getClientVersion();
  current?.activate().catch(()=>console.error('wxbr_mcp_activation_failed'));
  timer=setInterval(()=>check()?.catch(()=>{}),3000);
  timer.unref();
};
server.setRequestHandler(ListToolsRequestSchema,async(_,{signal})=>({tools:(await runtime(signal)).tools}));
server.setRequestHandler(CallToolRequestSchema,async({params},{signal})=>(await runtime(signal)).call(params,signal));
function stop(){
  stopped=true;clearInterval(timer);
  for(const slot of workers)slot.retire(true);
}
server.onclose=stop;
process.stdin.once('end',stop);
await server.connect(new StdioServerTransport());
