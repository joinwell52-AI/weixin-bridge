import {execFile, spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {access, copyFile, readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {missingDesktopKeys} from './real-responses.mjs';

const directory = import.meta.dirname;
const profile = join(directory, '.picker-profile');
const exec = promisify(execFile);

async function findDesktop() {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
    $package = Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1
    if ($package) { Join-Path $package.InstallLocation 'app\\ChatGPT.exe' }
  `;
  const {stdout} = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide:true, timeout:10000,
  });
  const desktop = stdout.trim();
  if (!desktop) throw Error('Install the Windows ChatGPT / Codex desktop app for this Windows user.');
  await access(desktop);
  return desktop;
}

async function pickerHealth(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/picker-health`, {
      redirect:'error', signal:AbortSignal.timeout(1500),
    });
    if (response.ok) return await response.json();
  } catch { /* The local gateway may be closed. */ }
}

function isOurProfile(health) {
  return typeof health?.profile === 'string' && health.profile.toLowerCase() === profile.toLowerCase();
}

async function savedPort() {
  try {
    const config = await readFile(join(profile, 'codex', 'config.toml'), 'utf8');
    const port = Number(config.match(/^base_url = "http:\/\/127\.0\.0\.1:(\d+)\/v1"$/m)?.[1]);
    return port >= 1 && port <= 65535 ? port : undefined;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function run(command, args) {
  const child = spawn(command, args, {stdio:'inherit', windowsHide:true});
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
}

async function start() {
  try {
    await copyFile(join(directory, '.env.example'), join(directory, '.env'), constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const missing = await missingDesktopKeys();
  if (missing.length) throw Error(`请编辑 .env 文件，填写缺少的字段后重新启动。\n${missing.join('\n')}`);
  const desktop = await findDesktop();
  const explicitPort = process.env.CODEX_PICKER_PORT;
  const port = Number(explicitPort ?? await savedPort() ?? '50529');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid CODEX_PICKER_PORT.');
  const flags = ['--workspace-profile', '--chat', '--vision', '--allow-other-images', '--new-chat'];
  const health = await pickerHealth(port);
  if (isOurProfile(health)) flags.push('--attach');
  else if (health && explicitPort) throw Error(`Port ${port} is already in use by another profile.`);
  else if (!explicitPort) flags.push('--auto-port');
  flags.push(`--port=${port}`);
  const entry = fileURLToPath(new URL('./desktop-live.mjs', import.meta.url));
  await run(process.execPath, [entry, desktop, ...flags]);
}

try {
  if (process.platform !== 'win32' || Number(process.versions.node.split('.')[0]) < 24) {
    throw Error('This launcher requires Windows and Node.js 24 or newer.');
  }
  const args = process.argv.slice(2);
  if (args.length === 0) await start();
  else throw Error('Run Start-Codex-MultiModel.cmd to open the desktop window.');
} catch (error) {
  console.error(error.code === 'ENOENT' ? 'A required file is missing. Start the Picker desktop first and check the package files.' : error.message);
  process.exitCode = 1;
}
