import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync, realpathSync, lstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import { idle } from './update-idle.mjs';
import info from '../package.json' with { type: 'json' };

const pkg = 'weixin-bridge-mcp',
  registry = 'https://registry.npmjs.org';
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = promisify(execFile);
export function newer(next, current) {
  const valid = (v) =>
    typeof v === 'string' && /^(0|[1-9]\d{0,7})[.](0|[1-9]\d{0,7})[.](0|[1-9]\d{0,7})$/u.test(v);
  if (!valid(next) || !valid(current)) return false;
  const a = next.split('.').map(Number),
    b = current.split('.').map(Number);
  const i = a.findIndex((v, k) => v !== b[k]);
  return i >= 0 && a[i] > b[i];
}
export function managed(base = root) {
  try {
    const manifest = read(join(base, 'package.json'));
    return (
      basename(resolve(base)) === 'Weixin-Bridge-App' &&
      Object.keys(manifest).every((k) => k === 'dependencies' || k === 'overrides') &&
      (!manifest.overrides || (Object.keys(manifest.overrides).join() === ipm &&
        newer(manifest.overrides[ipm], '0.0.0'))) &&
      Object.keys(manifest.dependencies).join() === pkg &&
      !lstatSync(join(base, 'node_modules')).isSymbolicLink() &&
      realpathSync(join(base, 'node_modules', pkg)) ===
        realpathSync(fileURLToPath(new URL('../', import.meta.url)))
    );
  } catch {
    return false;
  }
}
const ipm = 'instant-page-mcp';
const installedPage = () => read(fileURLToPath(import.meta.resolve('instant-page-mcp/package.json'))).version;
export const pageCandidate = newer;
export async function validatePage(folder, opts) {
  const entry = join(dirname(createRequire(join(folder, 'package.json')).resolve(ipm + '/package.json')), 'bin', 'mcp.mjs');
  const probe = join(folder, 'adapters', 'conversation', 'forms-compat.mjs');
  const {stdout} = await run(process.execPath, ['--test', '--test-reporter=tap', probe], {
    ...opts, cwd:folder, timeout:120000, env:{...opts.env, WX_TEST_IPM_ENTRY:entry}
  });
  if (!(Number(stdout.match(/^# pass (\d+)/m)?.[1]) >= 2) || !/^# skipped 0\s*$/m.test(stdout)) throw Error('page_tests');
}
export async function prepare(base, version, integrity, patch) {
  if (!newer(version, '0.0.0') || !/^sha512-[a-zA-Z0-9+/]+=*$/u.test(integrity)) throw Error('invalid_release');
  if (patch && (!newer(patch.version,'0.0.0') || !/^sha512-[a-zA-Z0-9+/]+=*$/u.test(patch.integrity))) throw Error('invalid_page');
  const npm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const stage = mkdtempSync(join(base, '.wxbr-stage-'));
  try {
    writeFileSync(join(stage, 'package.json'), JSON.stringify({
      dependencies: { [pkg]: version },
      ...(patch && { overrides: { [ipm]: patch.version } }),
    }));
    const opts = {
      cwd: stage,
      windowsHide: true,
      timeout: 600000,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(path|systemroot|home|userprofile|temp|tmp|localappdata|appdata|https_proxy|http_proxy|no_proxy)$/iu.test(
            k,
          ),
        ),
      ),
    };
    await run(
      process.execPath,
      [
        npm,
        '--prefix',
        stage,
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--registry=' + registry,
        '--fetch-retries=1',
        '--prefer-offline',
      ],
      opts,
    );
    const lock = read(join(stage, 'package-lock.json')).packages['node_modules/' + pkg];
    if (lock.version !== version || lock.integrity !== integrity || !lock.resolved.startsWith(registry + '/'))
      throw Error('integrity');
    const folder = join(stage, 'node_modules', pkg);
    const manifest = read(join(folder, 'package.json'));
    if (manifest.name !== pkg || manifest.version !== version) throw Error('wrong_package');
    await run(process.execPath, [join(folder, 'core', 'service.mjs'), '--help'], { ...opts, timeout: 15000 });
    await run(process.execPath, ['--check', join(folder, 'core', 'server.mjs')], opts);
    await run(process.execPath,[fileURLToPath(new URL('./mcp-check.mjs',import.meta.url)),folder],{...opts,timeout:20000});
    if (!manifest.dependencies?.[ipm]) throw Error('page_missing');
    {
      const page = read(join(stage, 'package-lock.json')).packages['node_modules/' + ipm];
      if (patch && (page.version !== patch.version || page.integrity !== patch.integrity ||
          !page.resolved.startsWith(registry + '/'))) throw Error('page_integrity');
      if (realpathSync(createRequire(join(folder,'package.json')).resolve(ipm + '/package.json')) !==
          realpathSync(join(stage,'node_modules',ipm,'package.json'))) throw Error('page_shadowed');
      // Exercise the staged bridge against the actual installed schema before stopping the live service.
      {
        await run(process.execPath, ['--input-type=module', '-e', `
          import {dashboardSpec} from './node_modules/weixin-bridge-mcp/adapters/conversation/dashboard.mjs';
          const page = dashboardSpec({title:'Check', dashboard:{purpose:'Compatibility',theme:'glass',
            blocks:[{kind:'rows',title:'Data',columns:['Label'],rows:[['Value']]}]}});
          if (!page || page.actions.length) throw Error('dashboard_contract');
        `], { ...opts, timeout: 15000 });
        await validatePage(folder, opts);
      }
    }
    copyFileSync(new URL('./update-worker.mjs', import.meta.url), join(stage, 'worker.mjs'));
    return stage;
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

export function updater(dir, account, signal, stop, online) {
  const stateFile = join(dir, 'update-state.json'),
    lock = join(root, '.wxbr-updating');
  let lastManual = 0,
    busy = false,
    handoff,
    nextCheck = Date.now() + 15000,
    requested = false;
  const enabled = process.platform === 'win32' && process.env.WX_BRIDGE_AUTO_UPDATE !== '0' && managed();
  function report(state, version, pageVersion) {
    writeFileSync(stateFile, JSON.stringify({ state, version, pageVersion, time: Date.now() }));
  }
  function previous() {
    try {
      return read(stateFile) ?? {};
    } catch {
      return {};
    }
  }
  function ready() {
    return (
      !signal.aborted &&
      online() &&
      idle(dir) &&
      read(join(dir, 'setup-state.json')).pid === process.pid &&
      read(join(root, 'node_modules', pkg, 'package.json')).version === info.version
    );
  }
  async function check() {
    if (handoff || !enabled || busy || signal.aborted || Date.now() < nextCheck) return;
    busy = true;
    const manual = requested;
    requested = false;
    nextCheck = Date.now() + 6 * 3600000;
    let stage,
      locked = false;
    try {
      const res = await fetch(registry + '/' + pkg + '/latest', {
        signal: AbortSignal.timeout(12000),
        redirect: 'error',
      });
      if (!res.ok) throw Error('registry');
      const { name, version, dist, dependencies } = await res.json();
      if (name !== pkg || !newer(version, '0.0.0')) throw Error('version');
      let patch;
      if (version === info.version || (newer(version,info.version) && newer(installedPage(),dependencies?.[ipm]))) {
        const response = await fetch(registry + '/' + ipm + '/latest', {
          signal: AbortSignal.timeout(12000), redirect: 'error',
        });
        if (!response.ok) throw Error('page_registry');
        const page = await response.json();
        if (page.name !== ipm) throw Error('page_package');
        if (version === info.version && pageCandidate(page.version, installedPage()))
          patch = {version: page.version, integrity: page.dist?.integrity};
        else if (version !== info.version) {
          const current = installedPage();
          const stored = read(join(root,'package-lock.json')).packages['node_modules/'+ipm];
          if (stored.version !== current) throw Error('page_lock');
          patch = {version:current, integrity:stored.integrity};
        }
      }
      if (!patch && !newer(version, info.version)) {
        report('current', version);
        return;
      }
      const last = previous();
      if (!manual && last.version === version && last.pageVersion === patch?.version && ['rollback', 'inspect'].includes(last.state)) return;
      const postpone = () => {
        report('waiting', version, patch?.version);
        nextCheck = Date.now() + 120000;
      };
      if (!ready()) {
        postpone();
        return;
      }
      if (!managed()) return;
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      locked = true;
      report('preparing', version, patch?.version);
      stage = await prepare(root, version, dist?.integrity, patch);
      if (!ready() || !managed()) {
        postpone();
        return;
      }
      report('restarting', version, patch?.version);
      handoff = () =>
        spawn(process.execPath, [join(stage, 'worker.mjs'), root, stage, dir, account, version, patch?.version ?? ''], {
          cwd: root,
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
        }).unref();
      stop();
    } catch {
      report('failed');
      nextCheck = Date.now() + 3600000;
    } finally {
      busy = false;
      if (!handoff && locked) {
        rmSync(lock, { force: true });
        if (stage) rmSync(stage, { recursive: true, force: true });
      }
    }
  }
  if (enabled) {
    const timer = setInterval(() => check().catch(() => {}), 15000);
    timer.unref();
    signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  }
  return {
    restart() {
      handoff?.();
    },
    status(update, t) {
      const last = previous();
      if (!enabled)
        return t('自动更新未启用，请在电脑端升级。', 'Automatic updates disabled. Update on the computer.');
      if (update && !busy && !handoff && Date.now() - lastManual > 60000) {
        lastManual = Date.now();
        requested = true;
        nextCheck = 0;
        queueMicrotask(() => check().catch(() => {}));
        return t('已请求检查新版，空闲后自动安装。', 'Update check requested. Installation waits for idle time.');
      }
      const labels = {
        waiting: t('等待空闲', 'Waiting for idle'),
        preparing: t('正在下载验证', 'Preparing'),
        restarting: t('正在重启', 'Restarting'),
        rollback: t('升级失败，已恢复旧版程序', 'Rolled back'),
        failed: t('检查或准备失败，稍后重试', 'Check or staging failed. Will retry.'),
        inspect: t('升级异常，请在电脑上检查', 'Check installation on computer'),
        updated: t('已升级', 'Updated'),
        current: t('未发现更高版本', 'No newer version found'),
      };
      return (
        t('内置即页 ', 'Instant Page ') + installedPage() + ' · ' + t('自动更新已开启', 'Auto-update enabled') +
        ' · ' +
        (busy ? t('检查中', 'Checking') : (labels[last.state] ?? t('待检查', 'Pending'))) +
        (newer(last.version, info.version) ? ' v' + last.version : '')
      );
    },
  };
}
