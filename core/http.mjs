import http from 'node:http';
import { createHash } from 'node:crypto';
import { RequestError } from './channel.mjs';
import { maxEventWaitMs, validArguments, validError, validSuccess } from './tools.mjs';
import { validPort, validSecret } from './config.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

export function createChannelServer(channel, grants, shutdownSignal) {
  const credentials = new Map([...grants.values()].map(grant => [digest(grant.secret), grant]));
  return http.createServer({ requestTimeout: 10000 }, async (request, response) => {
    const send = (status, data) => {
      if (response.destroyed) return;
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(data));
    };
    if (request.method !== 'POST' || !['/v1/tools','/v1/operation-approval','/v1/task-monitor'].includes(request.url)) return send(404, { code: 'not_found' });
    const auth = request.headers.authorization;
    const host = auth?.startsWith('Bearer ') && credentials.get(digest(auth.slice(7)));
    if (!host || request.headers.origin) return send(403, { code: 'scope_denied' });
    if (request.headers['content-type'] !== 'application/json') return send(400, { code: 'invalid_arguments' });
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 32768) return send(413, { code: 'invalid_arguments' });
        chunks.push(chunk);
      }
      const { name, args } = JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {};
      if(request.url==='/v1/task-monitor'){
        if(host.id!=='local')return send(403,{code:'scope_denied'});
        return send(200,channel.monitor(host));
      }
      if(request.url==='/v1/operation-approval'){
        const disconnect=new AbortController();
        response.once('close',()=>disconnect.abort());
        const signal=shutdownSignal?AbortSignal.any([shutdownSignal,disconnect.signal]):disconnect.signal;
        if(name==='desktop'){
          const approved=await channel.requestDesktopOperation(host,args,signal);
          return send(200,{approved:approved===null?null:approved===true});
        }
        const approved=await channel.requestOperation(host,args,signal);
        return send(200,{approved:approved===true});
      }
      if (!validArguments(name, args)) return send(400, { code: 'invalid_arguments' });
      if (name === 'weixin_read_events' && args.window_title !== undefined &&
          (!args.window_title.trim() || !(args.wait_ms > 0))) return send(400, { code: 'invalid_arguments' });
      if (name === 'weixin_read_events' && args.wait_ms > 0) {
        const disconnect = new AbortController();
        response.once('close', () => disconnect.abort());
        const signal = shutdownSignal ? AbortSignal.any([shutdownSignal, disconnect.signal]) : disconnect.signal;
        return send(200, await channel.waitForEvents(host, args, signal));
      }
      const result = await channel.invoke(host, name, args);
      // Older clients reject additional properties in account status.
      if (name === 'weixin_channel_status' && request.headers['x-wxbr-account-names'] !== '1') {
        return send(200, { ...result, accounts: result.accounts.map(({ preferred_name, ...rest }) => rest) });
      }
      send(200, result);
    } catch (error) {
      if (error instanceof RequestError) return send(400, { code: error.message });
      if (error instanceof SyntaxError) return send(400, { code: 'invalid_arguments' });
      send(503, { code: 'channel_unavailable' });
    }
  });
}

// Private host callback. Never expose an approval decision as a model-callable tool.
export async function requestOperation({port,secret},args,signal){
  if(!validPort(port)||!validSecret(secret)||!signal)return false;
  try{
    const response=await fetch('http://127.0.0.1:'+Number(port)+'/v1/operation-approval',{
      method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(95000)]),
      headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({args})
    });
    return response.ok&&(await response.json()).approved===true;
  }catch{return false}
}

export function createChannelClient({ port, secret }) {
  if (!validPort(port) || !validSecret(secret)) {
    return async () => { throw new RequestError('connector_unavailable'); };
  }
  return async (name, args, callerSignal) => {
    const timeoutMs = name === 'weixin_download_attachment' ? 18_000 :
      name === 'weixin_read_events' && Number.isSafeInteger(args?.wait_ms) && args.wait_ms > 0
        ? Math.min(args.wait_ms, maxEventWaitMs) + 5_000 : 5_000;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout;
    const response = await fetch('http://127.0.0.1:' + Number(port) + '/v1/tools', {
      method: 'POST', redirect: 'error', signal,
      headers: { 'x-wxbr-account-names': '1', authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify({ name, args })
    }).catch(() => { throw new RequestError(callerSignal?.aborted ? 'event_wait_cancelled' : 'channel_unavailable'); });
    const result = await response.json().catch(() => { throw new RequestError('channel_unavailable'); });
    if (!response.ok) throw new RequestError(validError(result) ? result.code : 'channel_unavailable');
    if (!validSuccess(name, result)) throw new RequestError('invalid_channel_response');
    return result;
  };
}
