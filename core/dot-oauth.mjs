import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
const file=dir=>join(dir,'dot-slack.oauth');
const redirect='http://localhost:47831/slack/callback';
function dpapi(input,decrypt=false){
  if(process.platform!=='win32')throw Error('windows_required');
  const script="$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+(decrypt?'Unprotect':'Protect')+"([Convert]::FromBase64String([Console]::In.ReadToEnd()),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
  const p=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:12000,input:Buffer.from(input).toString('base64'),encoding:'utf8'});
  if(p.status!==0||!p.stdout)throw Error('windows_protection_failed');
  return Buffer.from(p.stdout,'base64');
}
function persist(dir,record){
 const dest=file(dir),tmp=dest+'.'+randomBytes(6).toString('hex');
 writeFileSync(tmp,dpapi(JSON.stringify(record)),{flag:'wx',mode:0o600});
 renameSync(tmp,dest);
}
export async function exchange(cfg,params,request=fetch){
 const res=await request('https://slack.com/api/oauth.v2.access',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),body:new URLSearchParams({client_id:cfg.clientId,...params})});
 const data=await res.json();
 if(!res.ok||!data.ok)throw Error(['invalid_code','bad_redirect_uri','invalid_client_id','invalid_grant','invalid_refresh_token','bad_code_verifier','invalid_code_verifier'].includes(data.error)?data.error:'oauth_exchange_failed');
 const u=data.authed_user?.access_token?data.authed_user:data;
 if((data.team?.id??cfg.team)!==cfg.team||u.token_type!=='user'||u.scope!=='chat:write'||!u.access_token)throw Error('unexpected_grant');
 const who=await request('https://slack.com/api/auth.test',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{authorization:'Bearer '+u.access_token}}).then(r=>r.json());
 if(!who.ok||who.team_id!==cfg.team||who.bot_id||!who.user_id||(cfg.user&&cfg.user!==who.user_id)||(u.id&&u.id!==who.user_id))throw Error('wrong_identity');
 return {token:u.access_token,refresh:u.refresh_token,expires:u.expires_in?Date.now()+u.expires_in*1000:null,user:who.user_id,team:cfg.team,clientId:cfg.clientId,dm:cfg.dm,key:cfg.key,account:cfg.account};
}
export async function authorizedToken(dir,cfg){
 let grant=JSON.parse(dpapi(readFileSync(file(dir)),true).toString());
 if(['team','clientId','dm','key','account'].some(k=>!cfg[k]||cfg[k]!==grant[k])||(cfg.user&&cfg.user!==grant.user))throw Error('identity_mismatch');
 if(grant.expires&&grant.expires<Date.now()+300000){
   if(!grant.refresh)throw Error('renew_authorization');
   grant=await exchange({...cfg,user:grant.user},{grant_type:'refresh_token',refresh_token:grant.refresh});
   persist(dir,grant);
 }
 return grant.token;
}
export function begin(dir,cfg){
 const verifier=randomBytes(48).toString('base64url'),state=randomBytes(32).toString('hex');
 const challenge=createHash('sha256').update(verifier).digest('base64url');
 const params=new URLSearchParams({client_id:cfg.clientId,team:cfg.team,user_scope:'chat:write',scope:'',redirect_uri:redirect,state,code_challenge:challenge,code_challenge_method:'S256'});
 let used=false;
 const server=createServer(async(req,res)=>{
   res.setHeader('cache-control','no-store');
   res.setHeader('referrer-policy','no-referrer');
   res.setHeader('content-type','text/plain; charset=utf-8');
   if(req.method!=='GET'||req.headers.host!=='localhost:47831'||used){res.writeHead(403).end();return;}
   const url=new URL(req.url,redirect);
   if(url.pathname==='/start'){res.writeHead(302,{location:'https://slack.com/oauth/v2/authorize?'+params}).end();return;}
   if(url.pathname!=='/slack/callback'||url.searchParams.get('state')!==state){res.writeHead(400).end('Invalid callback');return;}
   used=true;
   try{
     const code=url.searchParams.get('code');
     if(!code)throw Error('not_authorized');
     const grant=await exchange(cfg,{code,redirect_uri:redirect,code_verifier:verifier});
     persist(dir,grant);
     console.log('authorized');
     res.end('微信桥已获 Slack 私信发送授权，可以关闭本页。');
   }catch(e){
      console.error(/^[a-z_]+$/.test(e.message)?e.message:'oauth_failed');
      process.exitCode=1;res.writeHead(400).end('授权未完成，请返回微信桥核对。');
   }finally{server.close();clearTimeout(end);}
 });
 const end=setTimeout(()=>{server.close();console.log('expired');},900000);
 server.listen(47831,'127.0.0.1',()=>console.log('http://localhost:47831/start'));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const dir=process.argv[2];
 if(process.argv[3]==='test'){
   const test=randomBytes(32);
   if(!dpapi(dpapi(test),true).equals(test))throw Error('failed');
   console.log('protection_ok');
 }else begin(dir,JSON.parse(readFileSync(join(dir,'dot-slack.json'),'utf8')));
}
