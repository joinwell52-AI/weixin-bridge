import http from 'node:http';
import { createHash } from 'node:crypto';
import { RequestError } from './channel.mjs';
import { validArguments } from './tools.mjs';

export const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{32,512}$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');

export function createChannelServer(channel, grants) {
  const credentials = new Map([...grants.values()].map(grant => [digest(grant.secret), grant]));
  return http.createServer({ requestTimeout: 10000 }, async (request, response) => {
    const send = (status, data) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(data));
    };
    if (request.method !== 'POST' || request.url !== '/v1/tools') return send(404, { code: 'not_found' });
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
      if (!validArguments(name, args)) return send(400, { code: 'invalid_arguments' });
      send(200, channel.invoke(host, name, args));
    } catch (error) {
      if (error instanceof RequestError) return send(400, { code: error.message });
      if (error instanceof SyntaxError) return send(400, { code: 'invalid_arguments' });
      send(503, { code: 'channel_unavailable' });
    }
  });
}

export function createChannelClient({ port, secret }) {
  if (!/^\d{1,5}$/.test(String(port ?? '')) || Number(port) < 1 || Number(port) > 65535 ||
      !validSecret(secret)) return async () => { throw new RequestError('connector_unavailable'); };
  return async (name, args) => {
    const response = await fetch('http://127.0.0.1:' + Number(port) + '/v1/tools', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify({ name, args })
    });
    const result = await response.json();
    if (!response.ok) throw new RequestError(result.code ?? 'channel_unavailable');
    return result;
  };
}
