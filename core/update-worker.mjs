import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, lstatSync, existsSync, renameSync, readFileSync, openSync, closeSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// This worker runs outside node_modules so Windows can move the npm tree.
export async function activate(root, stage, start, healthy) {
  const undo = [];
  const move = (a, b) => {
    // The service or an open terminal may hold a directory as its Windows cwd.
    // Leave those directory handles intact and journal each nested move instead.
    if (lstatSync(a).isDirectory()) {
      if (!existsSync(b)) {
        try {
          renameSync(a, b);
          undo.unshift(() => renameSync(b, a));
          return;
        } catch (error) {
          if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        }
        mkdirSync(b);
      }
      if (!lstatSync(b).isDirectory()) throw Error('unexpected_destination');
      for (const name of readdirSync(a)) move(join(a, name), join(b, name));
      return;
    }
    if (existsSync(b)) throw Error('unexpected_file');
    renameSync(a, b);
    undo.unshift(() => renameSync(b, a));
  };
  let child;
  try {
    for (const file of ['node_modules', 'package.json', 'package-lock.json']) {
      const dest = join(root, file);
      if (existsSync(dest)) move(dest, join(stage, 'old-' + file));
      move(join(stage, file), dest);
    }
    child = await start();
    if (!(await healthy(child))) throw Error('health');
    return true;
  } catch {
    if (child?.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    for (const restore of undo) restore();
    await start();
    return false;
  }
}

async function run() {
  const [root, stage, dir, account, version, pageVersion] = process.argv.slice(2);
  const file = join(dir, 'update-state.json');
  const entry = join(root, 'node_modules', 'weixin-bridge-mcp', 'core', 'service.mjs');
  const report = (state) => writeFileSync(file, JSON.stringify({ state, version, pageVersion: pageVersion || undefined, time: Date.now() }));
  async function start() {
    const fd = openSync(join(dir, 'service.log'), 'a', 0o600);
    try {
      const child = spawn(
        process.execPath,
        [entry, 'setup', '--desktop-pairing', '--no-open', '--account', account],
        {
          cwd: root,
          detached: true,
          windowsHide: true,
          stdio: ['ignore', fd, fd],
          env: { ...process.env, WX_BRIDGE_QUEUE_THREAD: '' },
        },
      );
      await once(child, 'spawn');
      child.unref();
      return child;
    } finally {
      closeSync(fd);
    }
  }
  async function healthy(child) {
    for (let i = 0; i < 40; i++) {
      await delay(1000);
      if (child.exitCode !== null || child.signalCode) return false;
      try {
        const state = JSON.parse(readFileSync(join(dir, 'setup-state.json'), 'utf8'));
        if (state.pid !== child.pid || !['starting', 'online'].includes(state.state)) continue;
        const { createChannelClient } = await import(new URL('./http.mjs', pathToFileURL(entry)));
        const call = createChannelClient({ port: process.env.WX_MCP_PORT, secret: process.env.WX_MCP_TOKEN });
        const status = await call('weixin_channel_status', {});
        if (status.accounts.some((a) => a.account_id === account && a.state === 'online')) return true;
      } catch {}
    }
    return false;
  }
  try {
    const ok = await activate(root, stage, start, healthy);
    report(ok ? 'updated' : 'rollback');
    if (ok) {
      try {
        rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
      } catch {}
    }
  } catch {
    report('inspect');
  } finally {
    rmSync(join(root, '.wxbr-updating'), { force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
