import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { BridgeError, isTaskWindowId } from './bridge.mjs';
import { isObject, toolRoutes } from '../../weixin-mcp/schema.mjs';

const routes = new Map([...toolRoutes].map(([name, path]) => [path, name]));
const hostOperations = ['turn', 'reply', 'authorize-page', 'publish-page', 'submit'];
const bindingFields = new Map([
  ['binding_id', 'id'], ['account_id', 'accountId'], ['conversation_id', 'conversationId'],
  ['principal', 'principal'], ['workspace', 'workspace'], ['instance', 'instance']
]);
const bindingKeys = [...bindingFields.values()];
export const validCapability = token => typeof token === 'string' && /^[A-Za-z0-9._~-]{32,512}$/.test(token);
const digest = text => createHash('sha256').update(text).digest('hex');

function jsonHandler(routeMap, authorize, invoke) {
  return async (req, res) => {
    const reply = (status, data) => {
      const body = JSON.stringify(data);
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(body);
    };
    const name = routeMap.get(req.url);
    if (req.method !== 'POST' || !name) return reply(404, {});
    const auth = req.headers.authorization;
    const grant = !req.headers.origin && auth?.startsWith('Bearer ') && authorize(digest(auth.slice(7)));
    if (!grant) return reply(403, {});
    if (req.headers['content-type'] !== 'application/json') return reply(400, {});
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) { reply(413, {}); return; }
        chunks.push(chunk);
      }
      const args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      reply(200, await invoke(name, args, grant));
    } catch (error) {
      reply(error instanceof BridgeError ? error.status : error instanceof SyntaxError ? 400 : 503, {});
    }
  };
}

export function createLocalServer(bridge, capability) {
  if (!validCapability(capability)) throw new Error('invalid_capability');
  const expected = Buffer.from(digest(capability), 'hex');
  return http.createServer({ requestTimeout: 10_000 },
    jsonHandler(routes, supplied => timingSafeEqual(expected, Buffer.from(supplied, 'hex')),
      (name, args) => bridge.invoke(name, args)));
}

export function createCodeFlowMuHostHandler({ grants, operations, prefix = '/weixin' }) {
  if (typeof prefix !== 'string' || !/^(?:\/[A-Za-z0-9_-]+)+$/.test(prefix) ||
      !Array.isArray(grants) || grants.length === 0 ||
      !hostOperations.every(name => typeof operations?.[name] === 'function')) {
    throw new Error('invalid_host_handler_config');
  }
  const credentials = new Map();
  const bindingIds = new Set();
  for (const { capability, binding } of grants) {
    if (!validCapability(capability) || bindingKeys.some(key => typeof binding?.[key] !== 'string' || !binding[key].trim()) ||
        (binding.taskId !== undefined && !isTaskWindowId(binding.taskId))) {
      throw new Error('invalid_host_grant');
    }
    const key = digest(capability);
    if (credentials.has(key) || bindingIds.has(binding.id)) throw new Error('duplicate_host_grant');
    const identity = Object.fromEntries(bindingKeys.map(field => [field, binding[field]]));
    if (binding.taskId !== undefined) identity.taskId = binding.taskId;
    credentials.set(key, Object.freeze(identity));
    bindingIds.add(binding.id);
  }
  const callbacks = new Map(hostOperations.map(name => [name, operations[name]]));
  const hostRoutes = new Map(hostOperations.map(name => [prefix + '/' + name, name]));
  return jsonHandler(hostRoutes, supplied => credentials.get(supplied), async (name, args, binding) => {
    if (!isObject(args)) throw new BridgeError(400);
    for (const [field, key] of bindingFields) {
      if (args[field] !== binding[key]) throw new BridgeError(403);
      delete args[field];
    }
    if (args.bound_task_id !== binding.taskId) throw new BridgeError(403);
    delete args.bound_task_id;
    const result = await callbacks.get(name)(args, binding);
    if (!isObject(result)) throw new Error('invalid_host_result');
    return result;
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
