import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import {relayRuntime,setupEnvironment} from './relay-runtime.mjs';
import { defaultWorkspaceEnabled, runDefaultWorkspace,monitorRelay } from './default-workspace.mjs';

test('首次微信来信自动开通工作台，后续口令复用同一发布服务', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-default-workspace-'));
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await rm(directory, { force: true, recursive: true });
  });
  const channelConfig = join(directory, 'channel.json');
  const grant = { id: 'local', accounts: ['weixin'], origins: [] };
  await writeFile(channelConfig, JSON.stringify({ autoWorkspace: true, hosts: [grant] }));
  assert.equal(defaultWorkspaceEnabled(channelConfig, {}), true);
  assert.equal(defaultWorkspaceEnabled(channelConfig, { WX_CONVERSATION_FORMS_ENV: 'manual.env' }), false);
  const queue = [];
  const notices = [];
  const channel = {
    account: () => ({ epoch: 'binding-a', conversation: 'chat-a' }),
    workspaceEvents: (_id, after = 0) => queue.filter(item => item.seq > after),
    invoke(host, name, args) { notices.push({ host, name, args }); }
  };
  const sent = [];
  const origin = 'https://wxbr-fixture.trycloudflare.com';
  let starts = 0, tunnelCloses = 0, publisherConfig;
  const service = runDefaultWorkspace({ channel, grant, directory, channelConfig, signal: stop.signal }, {
    async openTunnel(_directory, _port, signal) {
      assert.equal(notices.length, 1);
      starts++;
      return { origin, closed: once(signal, 'abort'), close() { tunnelCloses++; } };
    },
    async startPublisher(config, _secret, { signal, onReady }) {
      publisherConfig = config;
      onReady();
      await once(signal, 'abort');
    },
    async checkPublic(target) { assert.equal(target, origin); },
    async call(port, _secret, path, args) {
      assert.equal(port, publisherConfig.apiPort);
      sent.push({ path, args });
      return { data: { state: 'accepted' } };
    }
  });
  await delay(100);
  assert.equal(starts, 0);
  queue.push({ seq: 1, id: 'hello', text: '你好' }, { seq: 2, id: 'ordinary', text: '普通聊天' },
    { seq: 3, id: 'workspace', text: '我的工作台！', command: 'workbench' },
    { seq: 4, id: 'files', text: '我的文件', command: 'files' });
  for (let n = 0; n < 20 && sent.length < 3; n++) await delay(75);
  stop.abort();
  await service;
  assert.equal(starts, 1);
  assert.equal(notices.length, 1);
  const [notice] = notices;
  assert.equal(notice.host, grant);
  assert.equal(notice.name, 'weixin_send_message');
  assert.equal(notice.args.conversation_id, 'chat-a');
  assert.equal(notice.args.reply_to, 'hello');
  assert.match(notice.args.content.text, /免费的临时转发（模式 0）.*可能较慢.*自建转发（模式 1）/u);
  assert.equal(tunnelCloses, 1);
  assert.equal(publisherConfig.relayMode, 0);
  assert.deepEqual(grant.origins, [origin]);
  assert.deepEqual(sent, [
    ['hello', '/v1/workbench/open'], ['workspace', '/v1/workbench/open'], ['files', '/v1/files/open']
  ].map(([id, path]) => ({
    path, args: { account_id: 'weixin', event: createHash('sha256').update(id).digest('hex').slice(0, 12) }
  })));
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace-progress.json'), 'utf8')),
    { epoch: 'binding-a', cursor: 4, welcomed: true });
});

test('临时转发限流时保留可查询状态并停止立即重试', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-relay-rate-limit-'));
  const stop = new AbortController();
  const attempted = Promise.withResolvers();
  const channel = {
    account: () => ({ epoch: 'binding-a', conversation: 'chat-a' }),
    workspaceEvents: () => [{ seq: 1, id: 'hello', text: '你好' }],
    invoke() {}
  };
  const grant = { id: 'local', accounts: ['weixin'], origins: [] };
  let starts = 0;
  const service = runDefaultWorkspace({ channel, grant, directory, signal: stop.signal, report: attempted.resolve }, {
    async openTunnel() {
      starts++;
      throw new Error('relay_rate_limited');
    }
  });
  t.after(async () => {
    stop.abort();
    await service;
    await rm(directory, { force: true, recursive: true });
  });
  assert.equal(await attempted.promise, 'relay_rate_limited');
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace-runtime.json'), 'utf8')),
    { state: 'relay_rate_limited' });
  assert.equal(starts, 1);
});

test('配置 workspace-relay-config.json 模式 1 时直接使用自建转发而不启动临时隧道', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-relay-mode1-'));
  const configFile = join(directory, 'channel.json');
  const origin = 'https://relay.example.com';
  const tunnel = {
    host: 'relay.example.com',
    user: 'wxbr-relay',
    sshPort: 22,
    remotePort: 18790,
    identityFile: join(directory, 'id_ed25519'),
    knownHostsFile: join(directory, 'known_hosts')
  };
  await writeFile(configFile, JSON.stringify({
    autoWorkspace: true,
    hosts: [{ id: 'local', secretEnv: 'WX_MCP_TOKEN', accounts: ['weixin'], origins: [] }]
  }));
  await writeFile(join(directory, 'workspace-relay-config.json'), JSON.stringify({
    relayMode: 1, origin, tunnel
  }));
  const stop = new AbortController();
  const ready = Promise.withResolvers();
  let tunnelCalled = false;
  let publisherConfig;
  const grant = { id: 'local', accounts: ['weixin'], origins: [] };
  const channel = {
    account: () => ({ epoch: 'binding-a', conversation: 'chat-a' }),
    workspaceEvents: (_id, after = 0) => after ? [] : [{ seq: 1, id: 'hello', text: '你好' }],
    invoke() {}
  };
  const service = runDefaultWorkspace({ channel, grant, directory, channelConfig: configFile, signal: stop.signal }, {
    async openTunnel() {
      tunnelCalled = true;
      throw new Error('should_not_open_quick_tunnel');
    },
    async startPublisher(config, _secret, { signal, onReady }) {
      publisherConfig = config;
      onReady();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    },
    async checkPublic(checkedOrigin) {
      assert.equal(checkedOrigin, origin);
    },
    async call() {
      ready.resolve();
      return { isError: false, data: { state: 'accepted' } };
    }
  });
  t.after(async () => {
    stop.abort();
    await service;
    await rm(directory, { force: true, recursive: true });
  });
  await ready.promise;
  assert.equal(tunnelCalled, false);
  assert.equal(publisherConfig.relayMode, 1);
  assert.deepEqual(publisherConfig.relayOrigins, { official: origin });
  assert.deepEqual(publisherConfig.officialRelayTunnel, tunnel);
  assert.deepEqual(grant.origins, [origin]);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'workspace-relay.json'), 'utf8')),
    { origin, relayMode: 1 });
});

test('默认工作台服务遍历 grant.accounts 全量账号，新增账号 weixin2 也能直接打开工作台与我的文件', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-multi-workspace-'));
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    await rm(directory, { force: true, recursive: true });
  });
  const channelConfig = join(directory, 'channel.json');
  const grant = { id: 'local', accounts: ['weixin', 'weixin2'], origins: [] };
  await writeFile(channelConfig, JSON.stringify({ autoWorkspace: true, hosts: [grant] }));
  const queues = {
    weixin: [{ seq: 1, id: 'w1', text: '工作台', command: 'workbench' }],
    weixin2: [{ seq: 1, id: 'w2', text: '工作台', command: 'workbench' }, { seq: 2, id: 'f2', text: '我的文件', command: 'files' }]
  };
  const channel = {
    account: id => ({ epoch: 'epoch-' + id, conversation: 'chat-' + id }),
    workspaceEvents: (id, after = 0) => (queues[id] ?? []).filter(item => item.seq > after),
    invoke() {}
  };
  const sent = [];
  let publisherConfig;
  const service = runDefaultWorkspace({ channel, grant, directory, channelConfig, signal: stop.signal }, {
    async openTunnel(_dir, _port, signal) {
      return { origin: 'https://wxbr-multi.trycloudflare.com', closed: once(signal, 'abort'), close() {} };
    },
    async startPublisher(config, _secret, { signal, onReady }) {
      publisherConfig = config;
      onReady();
      await once(signal, 'abort');
    },
    async checkPublic() {},
    async call(_port, _secret, path, args) {
      sent.push({ path, account_id: args.account_id });
      return { data: { state: 'accepted' } };
    }
  });
  for (let n = 0; n < 30 && sent.length < 3; n++) await delay(75);
  stop.abort();
  await service;
  assert.deepEqual(publisherConfig.bindings.map(b => b.account), ['weixin', 'weixin2']);
  assert.deepEqual(sent, [
    { path: '/v1/workbench/open', account_id: 'weixin' },
    { path: '/v1/workbench/open', account_id: 'weixin2' },
    { path: '/v1/files/open', account_id: 'weixin2' }
  ]);
});

for (const [reason, expected] of [['relay_rate_limited', /限流.*自动发送/u], ['relay_unavailable', /暂不可用.*自动发送/u]])
test(reason + ' 期间逐条回复口令，恢复后补发链接', { timeout: 7000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-notices-'));
  const grant = { id: 'local', accounts: ['weixin'], origins: [] };
  const channelConfig = join(directory, 'channel.json');
  await writeFile(channelConfig, JSON.stringify({ autoWorkspace: true, hosts: [grant] }));
  const progress = join(directory, 'workspace-progress.json');
  await writeFile(progress, JSON.stringify({ epoch: 'a', welcomed: true, cursor: 1 }));
  const events = [{ seq: 1, id: 'old', command: 'workbench', text: '工作台' },
    { seq: 2, id: 'first', command: 'workbench', text: '工作台' }];
  const notices = [];
  const channel = {
    account: () => ({ epoch: 'a', conversation: 'chat' }),
    workspaceEvents: (_, after = 0) => events.filter(e => e.seq > after),
    invoke: (_, name, args) => notices.push(args)
  };
  const stop = new AbortController();
  const options = { channel, grant, directory, channelConfig, signal: stop.signal };
  const service = runDefaultWorkspace(options, {
    async openTunnel() { throw new Error(reason); }
  });
  const restart = new AbortController();
  t.after(async () => {
    stop.abort();
    restart.abort();
    await service;
    await rm(directory, { recursive: true, force: true });
  });
  await delay(150);
  events.push({ seq: 3, id: 'chat', text: '你好' },
    { seq: 4, id: 'second', command: 'workbench', text: '工作台' },
    { seq: 5, id: 'file', command: 'files', text: '我的文件' });
  await delay(1100);
  stop.abort();
  await service;
  assert.deepEqual(notices.map(n => n.reply_to), ['first', 'second', 'file']);
  assert.match(notices[1].content.text, expected);
  assert.match(notices[2].content.text, /我的文件/u);
  assert.equal(JSON.parse(await readFile(progress, 'utf8')).cursor, 1);
  const links = [];
  await runDefaultWorkspace({ ...options, signal: restart.signal }, {
    async openTunnel(_, port, signal) {
      return { origin: 'https://test.trycloudflare.com', closed: once(signal, 'abort'), close() {} };
    },
    async startPublisher(config, secret, { signal, onReady }) { onReady(); await once(signal, 'abort'); },
    async checkPublic() {},
    async call(port, secret, path) {
      links.push(path);
      if (links.length === 3) restart.abort();
      return { data: { state: 'accepted' } };
    }
  });
  assert.deepEqual(links, ['/v1/workbench/open', '/v1/workbench/open', '/v1/files/open']);
});

test('不同宿主使用同一 Windows SSH 程序，剔除编辑器注入的变量',()=>{
 const base={SystemRoot:'C:/Windows',USERPROFILE:'C:/Example'};
 const start=name=>relayRuntime({...base,HOME:name,PATH:'D:/'+name,SSH_AUTH_SOCK:name,WX_MCP_TOKEN:name},'win32',()=>true);
 assert.deepEqual(start('Cursor'),start('Codex'));
 assert.ok(start('Cursor').command.endsWith('OpenSSH'+String.fromCharCode(92)+'ssh.exe'));
 assert.equal(start('Cursor').env.HOME,base.USERPROFILE);
 const setup=setupEnvironment({NODE_OPTIONS:'--inspect',WX_MCP_DATA_DIR:'data'});
 assert.equal(setup.NODE_OPTIONS,undefined);assert.equal(setup.WX_MCP_DATA_DIR,'data');
});
test('探测成功后清零，仅连续三次失败才触发重建',async()=>{
 let n=0,fault;
 await monitorRelay(async()=>{if(++n!==3)throw Error('offline')},new AbortController().signal,x=>fault=x,1);
 assert.equal(n,6);assert.equal(fault.reason,'public_probe_failed');
});
test('自建转发故障后重建工作台并恢复，保留微信服务且不重复投递',{timeout:8000},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'relay-rebuild-'));
 const ctl=new AbortController(),done=Promise.withResolvers(),origin='https://relay.example.org';
 const config=join(directory,'channel.json');
 const grant={id:'local',accounts:['a'],origins:[]};
 await writeFile(config,JSON.stringify({autoWorkspace:true,hosts:[grant]}));
 await writeFile(join(directory,'workspace-relay-config.json'),JSON.stringify({relayMode:1,origin,tunnel:{
  host:'relay.example.org',user:'sample',identityFile:join(directory,'id'),knownHostsFile:join(directory,'hosts')
 }}));
 let starts=0,active=0,delivered=0;
 const channel={account:()=>({epoch:'one',conversation:'test'}),workspaceEvents:(_,after)=>after?[]:[{id:'1',seq:1,text:'你好'}],invoke(){}};
 const job=runDefaultWorkspace({channel,grant,directory,channelConfig:config,signal:ctl.signal},{
   recoveryDelayMs:5,probeIntervalMs:15,
   async startPublisher(cfg,secret,{signal,onRelayFault,onReady}){
     assert.equal(++active,1);starts++;
     onReady(3600,null,async()=>{});
     if(starts===1)setTimeout(()=>onRelayFault({reason:'connection_lost'}),100);
     await once(signal,'abort');active--;
   },
   async checkPublic(){if(starts===2)done.resolve()},
   async call(){delivered++;return {isError:false,data:{state:'accepted'}}}
 });
 t.after(async()=>{ctl.abort();await job;await rm(directory,{recursive:true,force:true})});
 await done.promise;await delay(60);
 assert.equal(JSON.parse(await readFile(join(directory,'workspace-runtime.json'))).state,'ready');
 assert.equal(starts,2);assert.equal(delivered,1);assert.equal(ctl.signal.aborted,false);
});
