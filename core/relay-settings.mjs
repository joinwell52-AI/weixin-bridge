import {queueDiagnostics} from './queue-diagnostics.mjs';
import {adminDesk} from './personal-apps.mjs';
import {readDefaultProfile} from './setup.mjs';
import {createChannelClient} from './http.mjs';
import {linkSettings} from './links.mjs';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync,mkdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {defaultProfileDirectory,showSetupQr,writeNewConfig} from './setup.mjs';
import {keepOfficialRelay,validOfficialRelayTunnel} from '../adapters/conversation/relay.mjs';
import {openQuickTunnel} from './quick-tunnel.mjs';
import {notificationSettings} from './notification-settings.mjs';
import {relayView} from './relay-view.mjs';

const token=()=>randomBytes(24).toString('hex');
const read=(file)=>existsSync(file)?JSON.parse(readFileSync(file,'utf8').trim()):{};
const configName='workspace-relay-config.json';
const fail=message=>{throw Object.assign(Error(message),{userMessage:message});};
const fields=['host','user','sshPort','remotePort','identityFile','knownHostsFile'];

export function normalize(input,previous={}) {
  if(input?.relayMode===0) return {...previous,relayMode:0};
  if(input?.relayMode!==1) fail('请选择转发模式。');
  const url=URL.parse(input.origin);
  if(!url || url.protocol!=='https:' || url.username || url.password || url.href!==url.origin+'/')
    fail('请填写完整的 HTTPS 域名，不含路径或登录信息。');
  const tunnel=Object.fromEntries(fields.map(key=>[key,input.tunnel?.[key]]));
  if(!validOfficialRelayTunnel(tunnel) || ![tunnel.sshPort,tunnel.remotePort].every(p=>Number.isInteger(p)&&p>=1&&p<=65535))
    fail('请核对 SSH 主机、用户名、端口和两个文件的绝对路径。');
  for(const [label,path] of [['私钥',tunnel.identityFile],['已知主机文件',tunnel.knownHostsFile]]){
    if(/[%$"\r\n]/u.test(path) || /^[/\\]{2}/u.test(path) || !statSync(path,{throwIfNoEntry:false})?.isFile())
      fail(label+'不可用，请选择本机文件。');
  }
  return {relayMode:1,origin:url.origin,tunnel};
}
function status(directory) {
  const config=read(join(directory,configName));
  const runtime=read(join(directory,'workspace-runtime.json'));
  const active=read(join(directory,'workspace-relay.json'));
  const state=read(join(directory,'setup-state.json'));
  let running=false;
  try{if(Number.isSafeInteger(state.pid)&&state.pid>0){process.kill(state.pid,0);running=true;}}catch{}
  const mode=config.relayMode===1?1:0;
  return {config:{relayMode:mode,origin:config.origin??'',tunnel:Object.fromEntries(fields.map(k=>[k,config.tunnel?.[k]]))},
    active:{mode:active.relayMode,origin:active.origin,state:running?runtime.state:'offline'},
    pending:!running || runtime.state!=='ready' || mode!==active.relayMode ||
      (mode===1 && config.origin!==active.origin) || Boolean(config.revision && config.revision!==active.revision),
    picker:process.platform==='win32'};
}

async function probe(config,directory,active,signal){
  if(active.state==='ready' && active.mode===config.relayMode && (!config.relayMode||active.origin===config.origin)){
    const saved=read(join(directory,configName));
    if(!config.relayMode || fields.every(key=>saved.tunnel?.[key]===config.tunnel[key])){
      const r=await fetch(active.origin+'/workbench',{method:'HEAD',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])});
      if(r.status!==200)fail('当前工作台无法访问，请检查转发服务。');
      return '当前工作台可访问，HTTPS 检查通过。';
    }
  }
  const controller=new AbortController(),proof=token();
  const life=AbortSignal.any([controller.signal,signal,AbortSignal.timeout(45000)]);
  const server=createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.url!=='/workbench'){res.writeHead(404);res.end();return;}
    res.end(proof);
  });
  let worker,relay;
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const port=server.address().port;
    if(config.relayMode===1)worker=keepOfficialRelay(config.tunnel,port,life);
    else relay=await openQuickTunnel(directory,port,life);
    const origin=config.relayMode===1?config.origin:relay.origin;
    for(let i=0;i<12&&!life.aborted;i++){
      await wait(850,undefined,{signal:life});
      try{
        const r=await fetch(origin+'/workbench',{redirect:'error',signal:AbortSignal.any([life,AbortSignal.timeout(2500)])});
        const reader=r.body?.getReader();
        const data=await reader?.read();
        await reader?.cancel().catch(()=>{});
        if(r.ok && data?.value && Buffer.from(data.value).toString()===proof)return '测试通过，公网请求已正确返回本机。';
      }catch{}
    }
    fail(config.relayMode?'未收到本机测试响应。请检查 SSH 授权、端口占用和网站反向代理。':'临时转发暂不可用，请稍后重试。');
  }finally{
    controller.abort();relay?.close();server.close();server.closeAllConnections();await worker;
  }
}

async function pickFile(){
  if(process.platform!=='win32')fail('请填写本机文件的绝对路径。');
  const script="[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; if($d.ShowDialog() -eq 'OK'){$d.FileName}";
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-STA','-Command',script],{windowsHide:true,timeout:120000});
  return stdout.trim();
}

export async function openRelaySettings({registry,windowId,approvalTicket,showHosts=false,directory=registry?.directory||defaultProfileDirectory(),open=true,test=probe}={}){
  if(!registry || registry.directory)mkdirSync(directory,{recursive:true,mode:0o700});
  const path='/settings/'+token(),nonce=token(),controller=new AbortController();
  const file=join(directory,configName);
  let origin,busy=false,timer;
  const server=createServer(async(req,res)=>{
    const reply=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; img-src data:; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if('http://'+req.headers.host!==origin || req.url!==path)return reply(404,{});
    if(req.method==='GET'){
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(relayView(nonce,!!registry));return;
    }
    if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-wxbr']!==nonce||req.headers['content-type']!=='application/json')return reply(403,{});
    let acquired=false;
    try{
      let raw='';
      req.setEncoding('utf8');
      for await(const chunk of req){raw+=chunk;if(raw.length>40000)return reply(413,{});}
      const {action,config}=JSON.parse(raw);
      if(registry){
        const info=registry.status();
        if(action==='host-status')return reply(200,{...info,routes:registry.routes(windowId)});
        if(action==='host-transfer'||action==='host-select')return reply(200,registry.management(action,config));
        if(action==='host-global')return reply(200,await registry.reset(config));
        if(action==='host-chat'||action==='host-all')return reply(200,registry.routes(windowId,action==='host-chat'?'chat':'host'));
        if(!info.directory)fail('请先选定共享配置。');
        if(!info.managerAccess && !['status','links-list','notify-list'].includes(action))fail('请从主管理端打开微信桥设置。');
      }
      if(registry && action==='task-monitor'){
        const env=readDefaultProfile({WX_MCP_DATA_DIR:directory});
        if(!env?.WX_MCP_TOKEN || !/^\d{1,5}$/.test(env.WX_MCP_PORT))fail('未连接微信桥后台。');
        const r=await fetch('http://127.0.0.1:'+Number(env.WX_MCP_PORT)+'/v1/task-monitor',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(3500),
          headers:{authorization:'Bearer '+env.WX_MCP_TOKEN,'content-type':'application/json'},body:'{}'
        });
        if(!r.ok)fail('暂时无法读取任务状态，请检查微信桥后台。');
        const data=await r.json();
        if(!registry.status().managerAccess || registry.directory!==directory)fail('请从主管理端重新打开。');
        return reply(200,data);
      }
      if(registry && action==='queue-diagnostics')return reply(200,queueDiagnostics(directory,config));
      if(action==='status')return reply(200,status(directory));
      if(busy)fail('正在执行其他操作，请稍候。');
      acquired=busy=true;
      if(typeof action==='string'&&action.startsWith('desk-')){
        if(!registry?.status().managerAccess)fail('请在主管理端打开微信桥设置。');
        const picked=action==='desk-register'?await pickFile():undefined;
        if(action==='desk-register'&&!picked)fail('未选择报告文件。');
        let accounts=[];
        if(action==='desk-accounts'){
          const env=readDefaultProfile({WX_MCP_DATA_DIR:directory});
          if(!env)fail('请先绑定微信。');
          try{accounts=(await createChannelClient({port:env.WX_MCP_PORT,secret:env.WX_MCP_TOKEN})('weixin_channel_status',{},AbortSignal.timeout(2000))).accounts}catch{}
        }
        const current=registry.status();
        if(!current.managerAccess)fail('管理权已转移，请重新打开设置。');
        const result=adminDesk(directory,current.host,action,config,picked);
        for(const row of result.accounts??[])row.state=accounts.find(a=>a.account_id===row.id)?.state||'offline';
        return reply(200,result);
      }
      if(['links-list','links-save'].includes(action))return reply(200,linkSettings(directory,action,config));
      if(['confirm-approvals','desktop-approval-on','desktop-approval-off','queue-approval-on','queue-approval-off','notify-start','notify-stop','notify-run','notify-list','notify-defaults','notify-save','notify-test'].includes(action))return reply(200,await notificationSettings(directory,action,config));
      if(action==='pick')return reply(200,{path:await pickFile()});
      if(!['test','save'].includes(action))return reply(400,{});
      const old=read(file),next=normalize(config,old);
      if(action==='test')return reply(200,{message:await test(next,directory,status(directory).active,controller.signal)});
      if(old.relayMode!==next.relayMode || (next.relayMode===1 && (old.origin!==next.origin || fields.some(k=>old.tunnel?.[k]!==next.tunnel[k])))){
        next.revision=token();
        writeNewConfig(file,JSON.stringify(next,null,2)+'\n');
      }
      return reply(200,status(directory));
    }catch(e){reply(400,{message:e.userMessage||'操作未完成，请检查本机文件、配置和网络。'});}
    finally{if(acquired)busy=false;}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  const close=()=>{clearTimeout(timer);controller.abort();server.close();server.closeAllConnections();};
  timer=setTimeout(close,30*60*1000);timer.unref();
  const url=origin+path+(approvalTicket?'#setup-'+approvalTicket:registry && showHosts?'#hosts':'');
  if(open)showSetupQr(url);
  return {url,close};
}
