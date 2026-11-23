#!/usr/bin/env node
import { WeChatBot, FileStorage } from '@wechatbot/wechatbot';
import qr from 'qrcode-terminal';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { openChannel, RequestError } from './channel.mjs';
import { createChannelServer, validSecret } from './http.mjs';
import { createILinkTransport, SessionExpired } from './ilink.mjs';
import { openQrPage } from './qr-page.mjs';

const validId = value => typeof value === 'string' && /^[a-z0-9_.-]{1,128}$/.test(value);
async function pin() {
  process.stdout.write('请输入手机显示的配对码（输入隐藏）：');
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: muted, terminal: true });
  reader.on('SIGINT', () => process.exit(130));
  try { return (await reader.question('')).trim(); }
  finally { reader.close(); process.stdout.write('\n'); }
}
function loadConfig() {
  const config = JSON.parse(readFileSync(process.env.WX_MCP_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
  const port = Number(process.env.WX_MCP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Array.isArray(config.hosts) || !config.hosts.length) {
    throw new RequestError('invalid_config');
  }
  const grants = new Map();
  const secrets = new Set();
  for (const entry of config.hosts) {
    const secret = process.env[entry.tokenEnv];
    if (!validId(entry.id) || grants.has(entry.id) || !validSecret(secret) || secrets.has(secret) ||
        !Array.isArray(entry.accounts) || !entry.accounts.length || !entry.accounts.every(validId) ||
        new Set(entry.accounts).size !== entry.accounts.length || !Array.isArray(entry.origins) ||
        !entry.origins.every(value => {
          const url = new URL(value);
          return url.protocol === 'https:' && url.origin === value;
        }) || (entry.allowProactive !== undefined && typeof entry.allowProactive !== 'boolean')) {
      throw new RequestError('invalid_grant');
    }
    grants.set(entry.id, { ...entry, secret });
    secrets.add(secret);
  }
  return { port, grants };
}
async function runAccount(channel, id, storage, grants, signal) {
  const row = channel.account(id);
  if (!row?.active) return;
  const credentials = await storage.get('credentials');
  if (credentials?.accountId !== row.bot || credentials.userId !== row.peer) {
    channel.setStatus(id, 'expired');
    return;
  }
  const wire = createILinkTransport(credentials);
  const local = new AbortController();
  const accountSignal = AbortSignal.any([signal, local.signal]);
  let expired = false;
  function expire() {
    expired = true;
    channel.setStatus(id, 'expired');
    local.abort();
  }
  if (accountSignal.aborted) return;
  try {
    await wire.notifyStart(accountSignal);
  } catch (error) {
    if (error instanceof SessionExpired) {
      expire();
      return;
    }
    if (!accountSignal.aborted) console.error('微信通道上线通知未确认：' + id);
  }
  const transport = {
    async send(item) {
      const result = await wire.send(item, accountSignal);
      if (result === 'expired') expire();
      return result;
    }
  };
  async function poll() {
    let backoff = 1000;
    while (!accountSignal.aborted) {
      const cursor = channel.account(id).cursor;
      try {
        const batch = await wire.read(cursor, accountSignal);
        channel.commitBatch(id, cursor, batch.cursor, batch.messages);
        channel.setStatus(id, 'online');
        backoff = 1000;
      } catch (error) {
        if (accountSignal.aborted) break;
        if (error instanceof SessionExpired) {
          expire();
          break;
        }
        channel.setStatus(id, 'degraded');
        await delay(backoff, null, { signal: accountSignal }).catch(() => {});
        backoff = Math.min(10000, backoff * 2);
      }
    }
  }
  async function deliver() {
    while (!accountSignal.aborted) {
      await channel.drain(id, transport, grants);
      await delay(750, null, { signal: accountSignal }).catch(() => {});
    }
  }
  // Stop the sibling loop if a local storage error terminates either worker.
  const workers = [poll(), deliver()].map(worker => worker.catch(() => {
    channel.setStatus(id, 'degraded');
    local.abort();
  }));
  try {
    await Promise.all(workers);
  } finally {
    if (!expired) {
      channel.setStatus(id, 'offline');
      await wire.notifyStop().catch(() => console.error('微信通道离线通知未确认：' + id));
    }
  }
}
async function main() {
  const [mode = 'serve', id] = process.argv.slice(2);
  if (mode === '--help') {
    console.log('weixin-bridge-service [serve | bind <account_id> [--qr-page] | revoke <account_id>]');
    return;
  }
  if (!['serve', 'bind', 'revoke'].includes(mode) || (mode !== 'serve' && !validId(id))) throw new RequestError('invalid_command');
  if (mode === 'bind' && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new RequestError('interactive_terminal_required');
  const directory = resolve(process.env.WX_MCP_DATA_DIR || join(process.env.LOCALAPPDATA || homedir(), 'Weixin-Bridge'));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(directory, 'owner.sqlite'));
  const storage = alias => new FileStorage(join(directory, 'accounts', 'account-' + alias.toLowerCase()));
  let channel, server, qrPage;
  const shutdown = new AbortController();
  try {
    try { lock.exec('BEGIN EXCLUSIVE'); } catch { throw new RequestError('data_directory_in_use'); }
    channel = openChannel(join(directory, 'channel.sqlite'));
    if (mode === 'revoke') {
      channel.revoke(id);
      await storage(id).clear();
      console.log('已撤销本机绑定。');
      return;
    }
    if (mode === 'bind') {
      if (channel.account(id)?.active) throw new RequestError('already_bound');
      if (process.argv.includes('--qr-page')) {
        qrPage = await openQrPage();
        console.log('请在电脑浏览器打开扫码页：' + qrPage.url);
      }
      const bot = new WeChatBot({ storage: storage(id), logLevel: 'silent', botAgent: 'WeixinBridge/0.1.0' });
      const credentials = await bot.login({ force: true, callbacks: {
        onQrUrl: url => {
          if (qrPage) qrPage.setCode(url);
          else qr.generate(url, { small: true });
        },
        onScanned: () => console.log('请在微信中确认。'),
        onVerifyCode: pin
      } });
      channel.bind(id, credentials.accountId, credentials.userId);
      console.log('已绑定本机账号别名 ' + id);
      return;
    }
    const { port, grants } = loadConfig();
    server = createChannelServer(channel, grants);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    console.log('微信桥已监听本机端口 ' + port);
    const stopped = new Promise(resolve => {
      function stop() { shutdown.abort(); resolve(); }
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    const accounts = new Set([...grants.values()].flatMap(host => host.accounts));
    const jobs = [...accounts].map(alias => runAccount(channel, alias, storage(alias), grants, shutdown.signal)
      .catch(() => { channel.setStatus(alias, 'degraded'); console.error('通道初始化失败：' + alias); }));
    await stopped;
    await Promise.all(jobs);
  } finally {
    shutdown.abort();
    await qrPage?.close();
    if (server?.listening) await new Promise(done => server.close(done));
    channel?.close();
    lock.close();
  }
}
main().catch(error => {
  console.error('微信桥操作失败：' + (error instanceof RequestError ? error.message : 'startup_failed'));
  process.exitCode = 1;
});
