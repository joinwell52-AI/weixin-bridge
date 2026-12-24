import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const load = name => import(pathToFileURL(join(root, 'adapters', name)));
const { createRelayProbe, keepOfficialRelay, validOfficialRelayTunnel } = await load('conversation/relay.mjs');
const { createFormPublisher, createFormApi } = await load('conversation/forms.mjs');
const { openStore } = await load('store.mjs');

test('官方转发只连接配置的主机和回环端口，退出重连，服务停止时关闭隧道', async () => {
  const config = { host: 'relay.example.test', user: 'wxbr-relay',
    identityFile: join(tmpdir(), 'identity'), knownHostsFile: join(tmpdir(), 'known_hosts') };
  assert.equal(validOfficialRelayTunnel(config), true);
  assert.equal(validOfficialRelayTunnel({ ...config, host: '-other' }), false);
  assert.equal(validOfficialRelayTunnel({ ...config, identityFile: 'relative/key' }), false);
  const run = new AbortController();
  const delays = [], launches = [];
  let killed = 0;
  await keepOfficialRelay(config, 18791, run.signal, {
    async wait(ms) { delays.push(ms); },
    launch(command, args, options) {
      launches.push({ command, args, options });
      const child = new EventEmitter();
      child.kill = () => { ++killed; queueMicrotask(() => child.emit('exit')); };
      queueMicrotask(() => {
        if (launches.length === 3) run.abort();
        else child.emit('exit');
      });
      return child;
    }
  });
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(launches.length, 3);
  assert.equal(killed, 1);
  for (const { args, options } of launches) {
    assert.ok(args.includes('StrictHostKeyChecking=yes'));
    assert.ok(args.includes('ExitOnForwardFailure=yes'));
    assert.deepEqual(args.slice(-3), ['-R', '127.0.0.1:18790:127.0.0.1:18791', 'wxbr-relay@relay.example.test']);
    assert.equal(options.windowsHide, true);
  }
});

test('公网返回 502 或错误证明时不发链接，转发恢复后按原事件发给原微信', async t => {
  const origin = 'https://relay.example.test';
  const secret = 'wxbr-local-fixture-capability';
  const store = openStore(':memory:');
  let listener, mode = 'offline';
  const probe = createRelayProbe({
    fetchResponse(url, { signal }) {
      if (mode === 'offline') return Promise.resolve(new Response(null, { status: 502 }));
      if (mode === 'wrong') {
        return Promise.resolve(new Response(null, { status: 204, headers: { 'x-wxbr-probe': 'wrong-receipt' } }));
      }
      const publicUrl = new URL(url);
      return new Promise((resolve, reject) => {
        const req = request({ hostname: '127.0.0.1', port: listener.address().port,
          path: publicUrl.pathname, headers: { host: publicUrl.host }, signal }, res => {
          res.resume();
          resolve(new Response(null, { status: res.statusCode, headers: res.headers }));
        });
        req.on('error', reject);
        req.end();
      });
    }
  });
  const sent = [];
  const binding = {
    id: 'wx-one', allows: epoch => epoch === 'active', libraryKey: () => '1'.repeat(64),
    find: marker => marker === '111111111111' ? [{ id: 'original-event', epoch: 'active', conversation: 'original-chat' }] : [],
    pageService: { createAuthenticatedBrowserHandler: () => (_req, res) => res.writeHead(403).end() },
    async channel(tool, args) { sent.push({ tool, args }); return { delivery_id: args.request_id, state: 'accepted' }; }
  };
  const publisher = createFormPublisher({ origin, secret, store, bindings: [binding], filesRoot: tmpdir(), relayProbe: probe });
  listener = publisher.browser;
  const api = createFormApi({ secret, openMyFiles: publisher.openMyFiles });
  for (const server of [listener, api]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(async () => {
    await Promise.all([listener, api].map(server => new Promise(resolve => server.close(resolve))));
    store.close();
  });
  const host = new URL(origin).host;
  const visit = (path, method = 'GET', hostname = host) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: listener.address().port, path, method,
      headers: { host: hostname } }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', reject);
    req.end();
  });
  const workbench = await visit('/workbench?from=wechat');
  assert.equal(workbench.status, 200);
  assert.equal(workbench.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(workbench.headers['set-cookie'], undefined);
  assert.match(workbench.headers['content-security-policy'], /script-src 'sha256-/u);
  assert.match(workbench.body, /<h1 id="workspace-title">我的工作台<\/h1>/u);
  const head = await visit('/workbench', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal((await visit('/workbench', 'POST')).status, 405);
  assert.equal((await visit('/workbench', 'GET', 'other.example.test')).status, 404);
  const open = () => fetch('http://127.0.0.1:' + api.address().port + '/v1/files/open', {
    method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify({ event: '111111111111' })
  });
  for (const simulated of ['offline', 'wrong']) {
    mode = simulated;
    const response = await open();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: 'relay_unavailable' });
    assert.equal(sent.length, 0);
  }
  mode = 'online';
  const response = await open();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, 'accepted');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].args.reply_to, 'original-event');
  assert.equal(sent[0].args.conversation_id, 'original-chat');
  assert.match(sent[0].args.content.url, /\/open\/[a-f0-9]{64}$/u);
});

test('SSH 失败分类，连续三次触发重建，日志不含敏感原文',async()=>{
 const tunnel={user:'demo',host:'server.invalid',identityFile:join(tmpdir(),'id'),knownHostsFile:join(tmpdir(),'known')};
 const issues=[],faults=[];
 await keepOfficialRelay(tunnel,12345,new AbortController().signal,{
   wait:async()=>{},report:x=>issues.push(x),onFault:x=>faults.push(x),
   launch(command,args,options){
     assert.equal(options.env.WX_MCP_TOKEN,undefined);
     assert.equal(options.env.SSH_AUTH_SOCK,undefined);
     if(!issues.length)throw Object.assign(Error('PRIVATE'),{code:'ENOENT'});
     const proc=new EventEmitter();proc.stderr=new EventEmitter();
     queueMicrotask(()=>{
       proc.stderr.emit('data',Buffer.from('PRIVATE '+(issues.length===1?'Permission denied (publickey)':'remote port forwarding failed for listen port 443')));
       proc.emit('close',255,null);
     });
     return proc;
   }
 });
 assert.deepEqual(issues.map(x=>x.reason),['ssh_not_found','authentication_failed','remote_forward_failed']);
 assert.equal(faults.length,1);assert.equal(faults[0].attempt,3);assert.equal(faults[0].code,255);
 assert.doesNotMatch(JSON.stringify(issues),/PRIVATE|publickey|server.invalid|demo/);
});
