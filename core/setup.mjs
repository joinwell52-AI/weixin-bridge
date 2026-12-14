import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { RequestError } from './channel.mjs';
import { validAlias } from './config.mjs';

export const defaultAccount = 'weixin';
export const defaultProfileDirectory = (env = process.env) =>
  resolve(env.WX_MCP_DATA_DIR || join(env.LOCALAPPDATA || homedir(), 'Weixin-Bridge-Setup'));

export function writeNewConfig(file, body) {
  const staging = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(staging, body, { flag: 'wx', mode: 0o600 });
    renameSync(staging, file);
  } finally {
    rmSync(staging, { force: true });
  }
}

function nextAccountAlias(existing = []) {
  const taken = new Set(existing);
  if (!taken.has(defaultAccount)) return defaultAccount;
  for (let i = 2; i <= 999; i++) {
    const candidate = defaultAccount + i;
    if (!taken.has(candidate)) return candidate;
  }
  throw new RequestError('account_limit_reached');
}

export async function configureDefaultProfile(env = process.env, { accountId = defaultAccount } = {}) {
  const wantNew = accountId === 'new';
  if (!wantNew && !validAlias(accountId)) throw new RequestError('invalid_arguments');
  const directory = defaultProfileDirectory(env);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const configFile = join(directory, 'channel.json');
  const environmentFile = join(directory, 'channel.env');
  const hostFile = join(directory, 'mcp_config.json');
  const lock = new DatabaseSync(join(directory, 'setup.sqlite'));
  try {
    lock.exec('PRAGMA busy_timeout=3000');
    try { lock.exec('BEGIN EXCLUSIVE'); }
    catch { throw new RequestError('setup_in_progress'); }
    let resolvedAccountId = wantNew ? defaultAccount : accountId;
    if (!existsSync(environmentFile)) {
      if (existsSync(join(directory, 'channel.sqlite'))) throw new RequestError('setup_existing_channel');
      const server = createServer();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const { port } = server.address();
      await new Promise(done => server.close(done));
      const mediaDirectory = join(directory, 'media');
      mkdirSync(mediaDirectory, { recursive: true, mode: 0o700 });
      if (!existsSync(configFile)) writeNewConfig(configFile, JSON.stringify({ autoWorkspace: true, hosts: [{ id: 'local',
        tokenEnv: 'WX_MCP_TOKEN', accounts: [...new Set([defaultAccount, resolvedAccountId])], origins: [], mediaDirectory
      }] }, null, 2) + '\n');
      const settings = { WX_MCP_CONFIG: configFile, WX_MCP_DATA_DIR: directory, WX_MCP_PORT: port,
        WX_MCP_TOKEN: randomBytes(32).toString('base64url') };
      const lines = Object.entries(settings).map(([key, value]) => {
        const quote = String(value).includes('"') ? "'" : '"';
        if (String(value).includes(quote)) throw new RequestError('invalid_setup_path');
        return `${key}=${quote}${value}${quote}`;
      });
      writeNewConfig(environmentFile, lines.join('\n') + '\n');
    } else if (existsSync(configFile)) {
      const config = JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/u, ''));
      const localHost = config?.hosts?.find(h => h.id === 'local') ?? config?.hosts?.[0];
      if (localHost && Array.isArray(localHost.accounts)) {
        if (wantNew) resolvedAccountId = nextAccountAlias(localHost.accounts);
        if (!localHost.accounts.includes(resolvedAccountId)) {
          localHost.accounts.push(resolvedAccountId);
          writeNewConfig(configFile, JSON.stringify(config, null, 2) + '\n');
        }
      }
    }
    const settings = parseEnv(readFileSync(environmentFile, 'utf8'));
    if (settings.WX_MCP_CONFIG !== configFile || settings.WX_MCP_DATA_DIR !== directory) {
      throw new RequestError('setup_existing_profile');
    }
    if (!existsSync(hostFile)) {
      const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
      const autoWorkspace = env.WX_BRIDGE_AUTO_WORKSPACE !== '0' &&
        JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/u, '')).autoWorkspace === true;
      const host = autoWorkspace
        ? { command: process.execPath, args: [entry], env: { WX_MCP_DATA_DIR: directory } }
        : { command: process.execPath, args: [`--env-file=${environmentFile}`, entry] };
      writeNewConfig(hostFile, JSON.stringify({ mcpServers: { 'weixin-bridge-mcp': host } }, null, 2) + '\n');
    }
    return { settings, hostFile, accountId: resolvedAccountId };
  } finally {
    lock.close();
  }
}

export function readDefaultProfile(env = process.env) {
  const directory = defaultProfileDirectory(env);
  const file = join(directory, 'channel.env');
  if (!existsSync(file)) return undefined;
  const settings = parseEnv(readFileSync(file, 'utf8'));
  if (settings.WX_MCP_CONFIG !== join(directory, 'channel.json') || settings.WX_MCP_DATA_DIR !== directory) {
    throw new RequestError('setup_existing_profile');
  }
  return settings;
}

export async function initializeFreshProfile(env = process.env) {
  const parent = dirname(defaultProfileDirectory(env));
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'Weixin-Bridge-Fresh-'));
  const { hostFile } = await configureDefaultProfile({ WX_MCP_DATA_DIR: directory });
  return { state: 'initialized', profile_directory: directory, mcp_config_path: hostFile,
    account_id: defaultAccount, next_action: 'load_mcp_config_then_connect' };
}

export function writeSetupState(directory, values) {
  writeNewConfig(join(directory, 'setup-state.json'), JSON.stringify({ pid: process.pid, ...values }) + '\n');
}

export function readSetupState(directory) {
  try { return JSON.parse(readFileSync(join(directory, 'setup-state.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function showSetupQr(url) {
  const [command, args] = process.platform === 'win32' ? ['explorer.exe', [url]] :
    process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const browser = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  browser.on('error', () => {}); // The terminal also shows the scan URL.
  browser.unref();
}
