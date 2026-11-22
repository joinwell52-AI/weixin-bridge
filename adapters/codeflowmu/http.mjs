import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { BridgeError } from './bridge.mjs';

const routes = new Map([
  ['/v1/channel/status', 'weixin_channel_status'],
  ['/v1/channel/reply', 'weixin_publish_reply'],
  ['/v1/channel/page', 'weixin_request_page'],
  ['/v1/channel/delivery', 'weixin_delivery_status']
]);
export const validCapability = token => typeof token === 'string' && /^[A-Za-z0-9._~-]{32,512}$/.test(token);

export function createLocalServer(bridge, capability) {
  if (!validCapability(capability)) throw new Error('invalid_capability');
  const expected = Buffer.from('Bearer ' + capability);
  return http.createServer({ requestTimeout: 10_000 }, async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const name = routes.get(req.url);
    if (req.method !== 'POST' || !name) return reply(404, {});
    const supplied = Buffer.from(req.headers.authorization ?? '');
    if (req.headers.origin || supplied.length !== expected.length ||
        !timingSafeEqual(expected, supplied)) return reply(403, {});
    if (req.headers['content-type'] !== 'application/json') return reply(400, {});
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) { reply(413, {}); return; }
        chunks.push(chunk);
      }
      reply(200, await bridge.invoke(name, JSON.parse(Buffer.concat(chunks).toString('utf8'))));
    } catch (error) {
      reply(error instanceof BridgeError ? error.status : error instanceof SyntaxError ? 400 : 503, {});
    }
  });
}

export function createHostClient(baseUrl, token) {
  const url = new URL(baseUrl);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username || url.password || url.search || url.hash || !validCapability(token)) throw new Error('invalid_host_config');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return async (operation, payload) => {
    const response = await fetch(new URL(operation, url), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if ([403, 404, 409].includes(response.status)) throw new BridgeError(response.status);
      throw new Error('host_unavailable');
    }
    return response.json();
  };
}
