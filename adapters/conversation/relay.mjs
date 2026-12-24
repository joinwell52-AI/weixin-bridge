import {relayRuntime} from '../../core/relay-runtime.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RequestError } from '../../core/channel.mjs';
import { validPort } from '../../core/config.mjs';
import { localize } from '../../core/language.mjs';

const path = value => typeof value === 'string' && !/[\x00-\x1f\x7f]/u.test(value) && isAbsolute(value);

export function validOfficialRelayTunnel(config) {
  return Boolean(config && typeof config.host === 'string' &&
    /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/iu.test(config.host) &&
    typeof config.user === 'string' && /^[a-z_][a-z0-9_-]{0,63}$/u.test(config.user) &&
    path(config.identityFile) && path(config.knownHostsFile) &&
    validPort(config.sshPort ?? 22) && validPort(config.remotePort ?? 18790));
}

// Never write raw SSH output (hostnames, user names, keys and paths) to logs.
export function relayError(stderr,code){
 if(code==='ENOENT')return 'ssh_not_found';
 if(code==='EACCES'||code==='EPERM')return 'ssh_launch_denied';
 const rules=[
  [/remote port forwarding failed|cannot listen to port|address already in use/i,'remote_forward_failed'],
  [/host key verification failed|host identification has changed/i,'host_key_verification_failed'],
  [/bad permissions|unprotected private key|load key|identity file .*not accessible/i,'identity_unavailable'],
  [/permission denied|authentication failed/i,'authentication_failed'],
  [/could not resolve|name or service not known/i,'dns_failed'],
  [/timed out|timeout/i,'connection_timeout'],
  [/connection refused/i,'connection_refused'],
  [/network is unreachable|no route to host/i,'network_unreachable'],
  [/connection (?:reset|closed)|broken pipe/i,'connection_lost']
 ];
 return rules.find(([pattern])=>pattern.test(stderr))?.[1]||'ssh_exit';
}

export async function keepOfficialRelay(tunnel, publicPort, signal, {
  launch = spawn, wait = delay, report = () => {}, onFault
} = {}) {
  const args = [
    '-F', 'none', '-N', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'IdentitiesOnly=yes', '-o', 'ForwardAgent=no', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    '-o', 'UserKnownHostsFile=' + tunnel.knownHostsFile, '-i', tunnel.identityFile,
    '-p', String(tunnel.sshPort ?? 22),
    '-R', '127.0.0.1:' + (tunnel.remotePort ?? 18790) + ':127.0.0.1:' + publicPort, tunnel.user + '@' + tunnel.host
  ];
  let backoff = 1000, failures=0;
  while (!signal.aborted) {
    const started = Date.now();
    const runtime=relayRuntime();
    const issue=await new Promise(resolve=>{
      let child,stderr='',finished=false;
      const stop=()=>child?.kill();
      function finish(code,termination){
        if(finished)return;
        finished=true;
        signal.removeEventListener('abort',stop);
        resolve({reason:relayError(stderr,code),code:typeof code==='number'||/^[A-Z0-9_]{2,32}$/.test(code)?code:null,
          signal:termination||null,client:runtime.client,durationMs:Date.now()-started});
      }
      try{
        child=launch(runtime.command,args,{cwd:runtime.cwd,env:runtime.env,stdio:['ignore','ignore','pipe'],windowsHide:true});
      }catch(e){finish(e.code);return}
      child.stderr?.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-4096)});
      child.once('error',e=>finish(e.code));
      child.once(child.stderr?'close':'exit',finish);
      signal.addEventListener('abort',stop,{once:true});
      if(signal.aborted)stop();
    });
    if(signal.aborted)return;
    if(issue.durationMs>30000){backoff=1000;failures=0}
    issue.attempt=++failures;
    report(issue);
    if(failures>=3&&onFault){onFault(issue);return}
    await wait(backoff, undefined, { signal }).catch(err => { if (!signal.aborted) throw err; });
    backoff = Math.min(backoff * 2, 30_000);
  }
}

export function createRelayProbe({ fetchResponse = fetch, timeout = 3500 } = {}) {
  const pending = new Map();
  const inFlight = new Map();
  async function check(origin) {
    const path = randomBytes(32).toString('hex');
    const proof = randomBytes(16).toString('hex');
    pending.set(path, { proof, host: new URL(origin).host });
    try {
      const response = await fetchResponse(origin + '/open/' + path, {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout)
      });
      if (response.status === 204 && response.headers.get('x-wxbr-probe') === proof) return;
      await response.body?.cancel();
    } catch { /* A reachable public site must return the publisher's fresh proof. */ }
    finally { pending.delete(path); }
    throw new RequestError('relay_unavailable');
  }

  return {
    ensure(origin) {
      if (!inFlight.has(origin)) inFlight.set(origin, check(origin).finally(() => inFlight.delete(origin)));
      return inFlight.get(origin);
    },
    respond(req, res, path, headers) {
      const challenge = pending.get(path);
      if (req.method !== 'GET' || !challenge || req.headers.host !== challenge.host) return false;
      res.writeHead(204, { ...headers, 'x-wxbr-probe': challenge.proof }).end();
      return true;
    }
  };
}

export const relayUnavailableText = language => localize(language,
  '页面转发暂时不可用。原聊天可以继续使用，稍后再请求页面。',
  'Page forwarding is temporarily unavailable. You can keep chatting and request the page again later.');
