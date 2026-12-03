#!/usr/bin/env node
// CodeFlowMu 微信工具参考实现。仅标准输入输出 MCP；微信接入、授权与投递由本机服务负责。
import http from 'node:http';
import { businessStates, channelStates, deliveryStates, isObject, isTaskWindowId, listTools, pageStates,
  toolRoutes, validToolArguments } from './schema.mjs';
import { readLanguage } from '../core/language.mjs';
import { createInterface } from 'node:readline';
import packageInfo from '../package.json' with { type: 'json' };

const tools = listTools(readLanguage());

const versions = ['2025-11-25', '2025-06-18'];
const portValue = process.env.CFM_WEIXIN_PORT ?? '';
const port = /^[1-9][0-9]{0,4}$/.test(portValue) ? Number(portValue) : 0;
const capability = process.env.CFM_WEIXIN_CAPABILITY ?? '';
// 能力值由宿主使用安全随机数生成并限定权限，本程序仅能检查格式。
const configured = port > 0 && port <= 65535 && /^[A-Za-z0-9._~-]{32,512}$/.test(capability);
class LocalError extends Error {}
function localCall(path, args, signal) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(args);
    const req = http.request({
      hostname: '127.0.0.1', port, path, method: 'POST', agent: false, signal,
      headers: {
        authorization: 'Bearer ' + capability,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body)
      }
    }, (res) => {
      if (res.statusCode !== 200) {
        const code = ({ 401: 'scope_denied', 403: 'scope_denied', 404: 'not_found', 409: 'conflict' })[res.statusCode];
        reject(new LocalError(code ?? 'companion_unavailable'));
        res.destroy();
        return;
      }
      if (res.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        reject(new LocalError('invalid_companion_response'));
        res.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 16384) {
          reject(new LocalError('invalid_companion_response'));
          res.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      res.on('error', () => reject(new LocalError('companion_unavailable')));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new LocalError('invalid_companion_response')); }
      });
    });
    req.on('error', () => reject(new LocalError('companion_unavailable')));
    req.end(body);
  });
}
function toolResult(payload, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError };
}
const safeIdentifier = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit &&
  !/[\u0000-\u001f\u007f]/u.test(value);

function checkedOutput(name, args, data) {
  if (!isObject(data)) return;
  if (name === 'weixin_channel_status') {
    if (channelStates.includes(data.state)) return { state: data.state };
    return;
  }
  if (name === 'weixin_cfm_get_task_context') {
    if (isTaskWindowId(data.task_id) && channelStates.includes(data.state) && safeIdentifier(data.workspace, 256)) {
      return { task_id: data.task_id, workspace: data.workspace, state: data.state };
    }
    return;
  }
  if (data.request_id !== args.request_id) return;
  if (name !== 'weixin_cfm_get_page_status') {
    if (deliveryStates.includes(data.state)) return { request_id: args.request_id, state: data.state };
    return;
  }
  if (data.task_id !== args.task_id || !pageStates.includes(data.page_state) || !deliveryStates.includes(data.delivery_state)) return;
  const page = { request_id: data.request_id, task_id: data.task_id, page_state: data.page_state, delivery_state: data.delivery_state };
  if (data.page_state !== 'processed') return page;
  const receipt = data.business_receipt;
  if (!isObject(receipt) || !safeIdentifier(receipt.receipt_id, 128) || !isTaskWindowId(receipt.task_id) ||
      !businessStates.includes(receipt.status) || (receipt.status !== 'created' && receipt.task_id !== data.task_id) ||
      !deliveryStates.includes(data.receipt_delivery_state)) return;
  return { ...page, business_receipt: { receipt_id: receipt.receipt_id, task_id: receipt.task_id, status: receipt.status },
    receipt_delivery_state: data.receipt_delivery_state };
}
async function invoke(name, args, signal) {
  if (!configured) return toolResult({ code: 'connector_unavailable' }, true);
  try {
    const result = checkedOutput(name, args, await localCall(toolRoutes.get(name), args, signal));
    if (result) return toolResult(result);
    throw new LocalError('invalid_companion_response');
  } catch (error) {
    return toolResult({ code: error instanceof LocalError ? error.message : 'companion_unavailable' }, true);
  }
}

const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });
const pending = new Map();
let phase = 'new';
async function handle(message) {
  const validId = isObject(message) && (typeof message.id === 'string' || Number.isSafeInteger(message.id));
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (Object.hasOwn(message, 'id') && !validId)) {
    return fail(validId ? message.id : null, -32600, 'Invalid Request');
  }
  const { id, method, params = {} } = message;
  if (!validId) {
    if (method === 'notifications/initialized' && phase === 'initializing') phase = 'ready';
    if (method === 'notifications/cancelled') pending.get(params?.requestId)?.abort();
    return;
  }
  if (!isObject(params)) return fail(id, -32602, 'Invalid params');
  const result = value => write({ jsonrpc: '2.0', id, result: value });
  if (method === 'ping') return result({});
  if (method === 'initialize') {
    if (phase !== 'new') return fail(id, -32600, 'Already initialized');
    if (typeof params.protocolVersion !== 'string' || !isObject(params.capabilities) || !isObject(params.clientInfo)) {
      return fail(id, -32602, 'Invalid initialize params');
    }
    phase = 'initializing';
    return result({
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'codeflowmu-weixin', version: packageInfo.version }
    });
  }
  if (phase !== 'ready') return fail(id, -32002, 'Initialization incomplete');
  if (method === 'tools/list') return result({ tools });
  if (method !== 'tools/call') return fail(id, -32601, 'Method not found');
  const { name, arguments: args = {} } = params;
  if (!toolRoutes.has(name)) return fail(id, -32602, 'Unknown tool');
  if (!validToolArguments(name, args)) return result(toolResult({ code: 'invalid_arguments' }, true));
  if (pending.has(id)) return fail(id, -32600, 'Duplicate request id');
  const controller = new AbortController();
  pending.set(id, controller);
  try {
    const output = await invoke(name, args, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
    if (!controller.signal.aborted) result(output);
  } finally { pending.delete(id); }
}

const input = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
input.on('line', line => {
  if (Buffer.byteLength(line) > 65536) { fail(null, -32600, 'Request too large'); return; }
  let msg;
  try { msg = JSON.parse(line); }
  catch { fail(null, -32700, 'Parse error'); return; }
  handle(msg).catch(() => fail(null, -32603, 'Internal error'));
});
input.on('close', () => { for (const ctl of pending.values()) ctl.abort(); });
