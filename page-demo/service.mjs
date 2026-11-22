import http from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validToolArguments } from '../weixin-mcp/schema.mjs';
import { renderPage, UnknownReference, csp } from './render.mjs';

const digest = value => createHash('sha256').update(value).digest();
function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k,normalized(value[k])]));
  return value;
}
const routes = new Map([
  ['/v1/channel/page','weixin_request_page'],
  ['/v1/channel/status','weixin_channel_status'],
  ['/v1/channel/delivery','weixin_delivery_status'],
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer' };
const respond = (res, status, body) => {
  res.writeHead(status, { ...headers, 'content-type':'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};
async function body(req) {
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > 65536) throw new Error('body_too_large');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
export function createPageService({ directory, capability, onQueue = () => {} }) {
  if (!/^[A-Za-z0-9._~-]{32,512}$/.test(capability ?? '')) throw new Error('invalid_demo_capability');
  const expected = digest('Bearer ' + capability);
  const byPage = new Map();
  const byRequest = new Map();
  mkdirSync(directory, { recursive:true, mode:0o700 });
  function load(requestId) {
    const folder = join(directory,requestId);
    const row = JSON.parse(readFileSync(join(folder,'receipt.json'),'utf8'));
    if (row.request_id !== requestId || !uuid.test(row.page_id) || !/^[a-f0-9]{64}$/.test(row.fingerprint)) throw Error('invalid_demo_receipt');
    const path = join(folder,row.page_id + '.html');
    if (!existsSync(path)) throw Error('missing_demo_page');
    byRequest.set(requestId,row);
    byPage.set(row.page_id,path);
    return row;
  }
  for (const name of readdirSync(directory)) if (uuid.test(name)) load(name);
  function publish(args) {
    const id = args.request_id.toLowerCase();
    const fingerprint = digest(JSON.stringify(normalized(args.specification))).toString('hex');
    const folder = join(directory,id);
    if (existsSync(folder)) {
      const row = load(id);
      return row.fingerprint === fingerprint ? 'queued' : 'conflict';
    }
    const html = renderPage(args.specification); // all business references must resolve before persistence
    const pageId = randomUUID();
    const temp = mkdtempSync(join(directory,'.stage-'));
    try {
      writeFileSync(join(temp,pageId + '.html'),html,{ mode:0o600, flag:'wx' });
      writeFileSync(join(temp,'receipt.json'),JSON.stringify({ request_id:id, page_id:pageId, fingerprint }),{ mode:0o600, flag:'wx' });
      try { renameSync(temp,folder); }
      catch (error) {
        if (!existsSync(folder)) throw error;
        return load(id).fingerprint === fingerprint ? 'queued' : 'conflict';
      }
    } finally { rmSync(temp,{ recursive:true, force:true }); }
    load(id);
    onQueue('/p/' + pageId);
    return 'queued';
  }
  const server = http.createServer(async (req,res) => {
    try {
      if (req.headers.host !== '127.0.0.1:' + server.address()?.port) return respond(res,403,{code:'invalid_host'});
      if (req.method === 'GET' && req.url.startsWith('/p/')) {
        const path = byPage.get(req.url.slice(3));
        if (!path) return respond(res,404,{code:'not_found'});
        const html = readFileSync(path);
        res.writeHead(200,{ ...headers, 'content-type':'text/html; charset=utf-8','content-security-policy':csp });
        return res.end(html);
      }
      if (req.method !== 'POST' || !routes.has(req.url)) return respond(res,404,{code:'not_found'});
      if (!timingSafeEqual(expected,digest(String(req.headers.authorization ?? '')))) return respond(res,403,{code:'scope_denied'});
      if ((req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/json') return respond(res,415,{code:'json_required'});
      let args;
      try { args = await body(req); } catch (error) { return respond(res,error.message==='body_too_large'?413:400,{code:'invalid_body'}); }
      if (!validToolArguments(routes.get(req.url),args)) return respond(res,400,{code:'invalid_arguments'});
      if (req.url.endsWith('/status')) return respond(res,200,{state:'unbound'});
      if (req.url.endsWith('/delivery') && !byRequest.has(args.request_id.toLowerCase())) return respond(res,404,{code:'not_found'});
      if (req.url.endsWith('/page') && publish(args)==='conflict') return respond(res,409,{code:'conflict'});
      return respond(res,200,{request_id:args.request_id,state:'queued'});
    } catch (error) {
      if (error instanceof UnknownReference) return respond(res,404,{code:'unknown_reference'});
      if (!res.headersSent) return respond(res,500,{code:'local_service_error'});
      res.destroy();
    }
  });
  return {
    server,
    outbox: () => [...byPage.keys()].map(id=>'/p/'+id),
    listen(port=0) {
      return new Promise((resolve,reject) => {
        server.once('error',reject);
        server.listen(port,'127.0.0.1',() => { server.removeListener('error',reject); resolve(server.address().port); });
      });
    },
    close: () => new Promise((resolve,reject) => server.close(error=>error?reject(error):resolve())),
  };
}
