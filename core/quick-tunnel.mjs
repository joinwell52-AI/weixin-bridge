import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const version = '2026.12.0';
const asset = 'cloudflared-windows-amd64.exe';
const sha256 = 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba';
const bytes = 55_584_112;
const quickOrigin = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/u;

async function tunnelBinary(directory, signal) {
  const windows = process.platform === 'win32';
  const name = windows ? 'cloudflared.exe' : 'cloudflared';
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    if (isAbsolute(entry) && existsSync(join(entry, name))) return join(entry, name);
  }
  if (!windows || process.arch !== 'x64') throw new Error('cloudflared_required');
  const tools = join(directory, 'tools');
  await mkdir(tools, { recursive: true, mode: 0o700 });
  const file = join(tools, version + '-' + asset);
  if (existsSync(file)) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (hash.digest('hex') === sha256) return file;
    throw new Error('cloudflared_integrity_failed');
  }
  const stop = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  const response = await fetch('https://github.com/cloudflare/cloudflared/releases/download/' + version + '/' + asset, { signal: stop });
  const temporary = file + '.' + randomUUID() + '.tmp';
  const hash = createHash('sha256');
  let size = 0;
  try {
    if (!response.ok || !response.body) throw new Error('cloudflared_download_failed');
    const verify = new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        if (size > bytes) return done(new Error('cloudflared_integrity_failed'));
        hash.update(chunk);
        done(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(temporary, { flags: 'wx', mode: 0o700 }), { signal: stop });
    if (size !== bytes || hash.digest('hex') !== sha256) throw new Error('cloudflared_integrity_failed');
    await rename(temporary, file);
    return file;
  } finally { await rm(temporary, { force: true }); }
}

export async function openQuickTunnel(directory, port, signal) {
  const executable = await tunnelBinary(directory, signal);
  signal.throwIfAborted();
  const child = spawn(executable, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://127.0.0.1:' + port],
    { cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  const close = () => { child.kill(); };
  signal.addEventListener('abort', close, { once: true });
  closed.then(() => signal.removeEventListener('abort', close));
  let log = '';
  let cleanup;
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('relay_unavailable')), 30_000);
      const receive = chunk => {
        log = (log + chunk).slice(-4096);
        if (/quick tunnel provisioning failed with status 429\b/iu.test(log)) {
          reject(new Error('relay_rate_limited'));
          return;
        }
        const match = quickOrigin.exec(log);
        if (match) resolve(match[0]);
      };
      child.stdout.on('data', receive);
      child.stderr.on('data', receive);
      closed.then(() => reject(new Error('relay_unavailable')));
      cleanup = () => {
        clearTimeout(timer);
        child.stdout.off('data', receive).resume();
        child.stderr.off('data', receive).resume();
      };
    });
    return { origin, closed, close };
  } catch (error) {
    close();
    throw error;
  } finally { cleanup?.(); }
}
