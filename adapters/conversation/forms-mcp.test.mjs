import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { listTools } from '../../core/tools.mjs';
import { listFormTools } from './forms.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const coreServerEntry = join(root, 'core/server.mjs');
const legacyFormsEntry = join(root, 'adapters/conversation/forms-entry.mjs');
const channelSecret = 'channel-capability-secret-for-tests-0123456789';
const formSecret = 'forms-capability-secret-for-tests-0123456789';

async function startHttpMock(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    await handler(req, res, body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function connectStdio(entry, env, { captureStderr = false } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...process.env, ...env },
    stderr: captureStderr ? 'pipe' : 'inherit'
  });
  let stderr = '';
  if (captureStderr) {
    transport.stderr?.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  }
  const client = new Client({ name: 'forms-mcp-test', version: '0.1.0' });
  await client.connect(transport);
  return { client, getStderr: () => stderr };
}

test('基础模式仅列出 6 个微信通信工具并隔离表单工具名', async t => {
  const channelServer = await startHttpMock((req, res, body) => {
    assert.equal(req.headers.authorization, 'Bearer ' + channelSecret);
    assert.equal(req.url, '/v1/tools');
    assert.equal(body.name, 'weixin_channel_status');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      accounts: [], receive_types: ['text'], send_types: ['text'], link_format: 'text'
    }));
  });
  t.after(() => new Promise(done => channelServer.close(done)));

  const { client } = await connectStdio(coreServerEntry, {
    WX_MCP_PORT: String(channelServer.address().port),
    WX_MCP_TOKEN: channelSecret,
    WX_CONVERSATION_FORMS_ENV: ''
  });
  t.after(() => client.close());

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), listTools('zh-CN').map(tool => tool.name));

  const status = await client.callTool({ name: 'weixin_channel_status', arguments: {} });
  assert.equal(status.isError, false);
  assert.deepEqual(status.structuredContent.receive_types, ['text']);

  const unknown = await client.callTool({ name: 'weixin_create_form', arguments: { event: '0123456789ab' } });
  assert.equal(unknown.isError, true);
  assert.deepEqual(unknown.structuredContent, { code: 'invalid_arguments' });
});

test('统一入口启用表单扩展后列出 12 个工具、跟随语言配置并正确路由且不覆盖通道凭据', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wxbr-unified-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const channelCalls = [];
  const channelServer = await startHttpMock((req, res, body) => {
    channelCalls.push({ url: req.url, auth: req.headers.authorization, body });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      accounts: [{ account_id: 'codex', state: 'online' }],
      receive_types: ['text'], send_types: ['text'], link_format: 'text'
    }));
  });
  t.after(() => new Promise(done => channelServer.close(done)));

  const formCalls = [];
  const formServer = await startHttpMock((req, res, body) => {
    formCalls.push({ url: req.url, auth: req.headers.authorization, body });
    if (req.url === '/v1/forms' && body?.title === 'relay-check') {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'relay_unavailable' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, route: req.url }));
  });
  t.after(() => new Promise(done => formServer.close(done)));

  const formConfigPath = join(dir, 'forms.config.json');
  const formEnvPath = join(dir, 'forms.env');
  const langFilePath = join(dir, 'language.json');
  await writeFile(formConfigPath, '\uFEFF' + JSON.stringify({ apiPort: formServer.address().port }), 'utf8');
  await writeFile(formEnvPath, '\uFEFF' + [
    `WX_FORM_CONFIG=${formConfigPath}`,
    `WX_FORM_CAPABILITY=${formSecret}`,
    'WX_MCP_PORT=1',
    'WX_MCP_TOKEN=wrong-channel-secret-should-not-override-0000'
  ].join('\n'), 'utf8');
  await writeFile(langFilePath, JSON.stringify({ language: 'en' }), 'utf8');

  const { client } = await connectStdio(coreServerEntry, {
    WX_MCP_PORT: String(channelServer.address().port),
    WX_MCP_TOKEN: channelSecret,
    WX_CONVERSATION_FORMS_ENV: formEnvPath,
    WX_BRIDGE_LANGUAGE_FILE: langFilePath
  });
  t.after(() => client.close());

  const { tools } = await client.listTools();
  const expectedTools = [...listTools('en'), ...listFormTools('en')];
  assert.equal(tools.length, 12);
  assert.equal(new Set(tools.map(tool => tool.name)).size, 12);
  assert.deepEqual(tools.map(tool => tool.name), expectedTools.map(tool => tool.name));
  for (const [index, tool] of tools.entries()) {
    if (tool.name === 'weixin_send_message') {
      assert.ok(tool.description.startsWith(expectedTools[index].description + ' '));
      assert.ok(tool.inputSchema.properties.current_chat);
    } else {
      assert.equal(tool.description, expectedTools[index].description);
    }
  }

  const status = await client.callTool({ name: 'weixin_channel_status', arguments: {} });
  assert.equal(status.isError, false);
  assert.equal(channelCalls.length, 1);
  assert.equal(channelCalls[0].auth, 'Bearer ' + channelSecret);

  const routeExpectations = [
    ['weixin_create_form', '/v1/forms', { event: '0123456789ab', title: 't', fields: [{ ref: 'a', label: 'A', type: 'text' }] }],
    ['weixin_get_form_result', '/v1/forms/result', { event: '0123456789ab' }],
    ['weixin_share_file_link', '/v1/files/share', { event: '0123456789ab', name: 'a.pdf' }],
    ['weixin_open_my_files', '/v1/files/open', { event: '0123456789ab' }],
    ['weixin_save_my_file', '/v1/files/save', { event: '0123456789ab' }],
    ['weixin_open_workbench', '/v1/workbench/open', { event: '0123456789ab' }]
  ];
  for (const [name, expectedPath, args] of routeExpectations) {
    const res = await client.callTool({ name, arguments: args });
    assert.equal(res.isError, false);
    assert.deepEqual(res.structuredContent, { ok: true, route: expectedPath });
  }
  assert.equal(formCalls.length, 6);
  assert.ok(formCalls.every(call => call.auth === 'Bearer ' + formSecret));

  const table = { ref: 'products', label: 'Products', type: 'table', columns: [
    { ref: 'price', label: 'Price', type: 'number' },
    { ref: 'quantity', label: 'Quantity', type: 'number', integer: true },
    { ref: 'amount', label: 'Total', type: 'number', readonly: true, summary: 'sum',
      compute: { op: 'mul', refs: ['price', 'quantity'], precision: 2 } },
    { ref: 'attachment', label: 'Attachment', type: 'image', accept: 'images_and_documents', max_files: 1 }
  ] };
  const formSchema = tools.find(tool => tool.name === 'weixin_create_form').inputSchema;
  const tableSchema = formSchema.properties.fields.items.oneOf.find(field => field.properties.type.const === 'table');
  assert.ok(tableSchema.required.includes('columns'));
  assert.deepEqual(tableSchema.properties.columns.items.properties.compute.properties.op.enum, ['mul', 'add']);
  assert.deepEqual(tableSchema.properties.columns.items.properties.accept.enum, ['images', 'images_and_pdf', 'images_and_documents']);
  const calculated = await client.callTool({ name: 'weixin_create_form',
    arguments: { event: '0123456789ab', title: 'Products', fields: [table] } });
  assert.equal(calculated.isError, false);
  assert.deepEqual(formCalls.at(-1).body.fields, [table]);

  const relayErr = await client.callTool({
    name: 'weixin_create_form',
    arguments: { event: '0123456789ab', title: 'relay-check', fields: [{ ref: 'a', label: 'A', type: 'text' }] }
  });
  assert.equal(relayErr.isError, true);
  assert.equal(relayErr.structuredContent.code, 'relay_unavailable');
  assert.match(relayErr.structuredContent.message, /Page forwarding is temporarily unavailable/);
});

test('显式表单配置损坏或缺失时回退到 6 个基础工具且诊断不含密钥', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wxbr-bad-forms-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const channelServer = await startHttpMock((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      accounts: [], receive_types: ['text'], send_types: ['text'], link_format: 'text'
    }));
  });
  t.after(() => new Promise(done => channelServer.close(done)));

  const badJsonConfig = join(dir, 'bad.json');
  const badEnvFile = join(dir, 'bad.env');
  await writeFile(badJsonConfig, '{not-json', 'utf8');
  await writeFile(badEnvFile, `WX_FORM_CONFIG=${badJsonConfig}\nWX_FORM_CAPABILITY=${formSecret}\n`, 'utf8');

  for (const envPath of [join(dir, 'missing.env'), badEnvFile]) {
    const { client, getStderr } = await connectStdio(coreServerEntry, {
      WX_MCP_PORT: String(channelServer.address().port),
      WX_MCP_TOKEN: channelSecret,
      WX_CONVERSATION_FORMS_ENV: envPath
    }, { captureStderr: true });

    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), listTools('zh-CN').map(tool => tool.name));
    const status = await client.callTool({ name: 'weixin_channel_status', arguments: {} });
    assert.equal(status.isError, false);
    await client.close();

    const diag = getStderr();
    assert.match(diag, /WX_CONVERSATION_FORMS_ENV/);
    assert.equal(diag.includes(formSecret), false);
    assert.equal(diag.includes('{not-json'), false);
  }
});

test('表单服务离线时保留 12 个工具并返回 form_service_unavailable，恢复后可直接重试', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wxbr-offline-forms-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const probeServer = createServer();
  probeServer.listen(0, '127.0.0.1');
  await once(probeServer, 'listening');
  const apiPort = probeServer.address().port;
  await new Promise(done => probeServer.close(done));

  const formConfigPath = join(dir, 'forms.config.json');
  const formEnvPath = join(dir, 'forms.env');
  await writeFile(formConfigPath, JSON.stringify({ apiPort }), 'utf8');
  await writeFile(formEnvPath, `WX_FORM_CONFIG=${formConfigPath}\nWX_FORM_CAPABILITY=${formSecret}\n`, 'utf8');

  const { client } = await connectStdio(coreServerEntry, {
    WX_MCP_PORT: '1',
    WX_MCP_TOKEN: channelSecret,
    WX_CONVERSATION_FORMS_ENV: formEnvPath
  });
  t.after(() => client.close());

  assert.equal((await client.listTools()).tools.length, 12);

  const offline = await client.callTool({ name: 'weixin_open_workbench', arguments: { event: '0123456789ab' } });
  assert.equal(offline.isError, true);
  assert.deepEqual(offline.structuredContent, { code: 'form_service_unavailable' });

  const recoveredServer = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + formSecret);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ delivered: true }));
  });
  recoveredServer.listen(apiPort, '127.0.0.1');
  await once(recoveredServer, 'listening');
  t.after(() => new Promise(done => recoveredServer.close(done)));

  const recovered = await client.callTool({ name: 'weixin_open_workbench', arguments: { event: '0123456789ab' } });
  assert.equal(recovered.isError, false);
  assert.deepEqual(recovered.structuredContent, { delivered: true });
});

test('旧 weixin-forms 入口仍可独立列出并调用 6 个表单工具', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wxbr-legacy-forms-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const formServer = await startHttpMock((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + formSecret);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ legacy: true, path: req.url }));
  });
  t.after(() => new Promise(done => formServer.close(done)));

  const formConfigPath = join(dir, 'forms.config.json');
  await writeFile(formConfigPath, JSON.stringify({ apiPort: formServer.address().port }), 'utf8');

  const { client } = await connectStdio(legacyFormsEntry, {
    WX_FORM_CONFIG: formConfigPath,
    WX_FORM_CAPABILITY: formSecret
  });
  t.after(() => client.close());

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), listFormTools('zh-CN').map(tool => tool.name));

  const res = await client.callTool({ name: 'weixin_open_my_files', arguments: { event: '0123456789ab' } });
  assert.equal(res.isError, false);
  assert.deepEqual(res.structuredContent, { legacy: true, path: '/v1/files/open' });
});
