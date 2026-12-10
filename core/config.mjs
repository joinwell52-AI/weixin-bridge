import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { RequestError } from './channel.mjs';
import { mediaRoot } from './media.mjs';

export const validAlias = value => typeof value === 'string' && /^[a-z0-9_.-]{1,128}$/.test(value);
export const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{32,512}$/.test(value);

export function validPort(value) {
  return /^\d{1,5}$/.test(String(value ?? '')) && Number(value) >= 1 && Number(value) <= 65535;
}

export function validHttpsOrigin(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false;
  try { return new URL(value).origin === value; }
  catch { return false; }
}

export function loadServiceConfig(env = process.env) {
  if (!validPort(env.WX_MCP_PORT)) throw new RequestError('invalid_port');
  if (!env.WX_MCP_CONFIG) throw new RequestError('config_path_required');
  let source;
  try { source = readFileSync(env.WX_MCP_CONFIG, 'utf8'); }
  catch { throw new RequestError('config_file_unreadable'); }
  let config;
  try { config = JSON.parse(source.replace(/^\uFEFF/, '')); }
  catch { throw new RequestError('invalid_config_json'); }
  if (!Array.isArray(config?.hosts) || !config.hosts.length) throw new RequestError('invalid_config');
  const grants = new Map();
  const secrets = new Set();
  const mediaRoots = new Set();
  for (const entry of config.hosts) {
    if (!validAlias(entry?.id) || grants.has(entry.id) ||
        typeof entry.tokenEnv !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(entry.tokenEnv) ||
        !Array.isArray(entry.accounts) || !entry.accounts.length || !entry.accounts.every(validAlias) ||
        new Set(entry.accounts).size !== entry.accounts.length ||
        !Array.isArray(entry.origins) || !entry.origins.every(validHttpsOrigin) ||
        (entry.allowProactive !== undefined && typeof entry.allowProactive !== 'boolean')) {
      throw new RequestError('invalid_grant');
    }
    const secret = env[entry.tokenEnv];
    if (!validSecret(secret)) throw new RequestError('invalid_grant_token');
    if (secrets.has(secret)) throw new RequestError('duplicate_grant_token');
    let mediaDirectory;
    if (entry.mediaDirectory !== undefined) {
      try { mediaDirectory = mediaRoot(entry.mediaDirectory); }
      catch { throw new RequestError('invalid_media_directory'); }
      const key = process.platform === 'win32' ? mediaDirectory.toLowerCase() : mediaDirectory;
      if (mediaRoots.has(key)) throw new RequestError('duplicate_media_directory');
      mediaRoots.add(key);
    }
    grants.set(entry.id, { id: entry.id, accounts: entry.accounts, origins: entry.origins,
      allowProactive: entry.allowProactive === true, mediaDirectory, secret });
    secrets.add(secret);
  }
  return { port: Number(env.WX_MCP_PORT), grants, autoWorkspace: config.autoWorkspace === true };
}

export function watchServiceOrigins({ port, grants }, env = process.env, { onAccountsAdded } = {}) {
  const file = env.WX_MCP_CONFIG;
  function refresh() {
    let next;
    try { next = loadServiceConfig(env); }
    catch { return; } // Retain the last valid configuration during an incomplete edit.
    if (next.port !== port) return;
    const added = [];
    for (const grant of grants.values()) {
      const replacement = next.grants.get(grant.id);
      if (!replacement) continue;
      if (isDeepStrictEqual({ ...grant, origins: null, accounts: null }, { ...replacement, origins: null, accounts: null })) {
        grant.origins = replacement.origins;
        for (const acc of replacement.accounts) {
          if (!grant.accounts.includes(acc)) {
            grant.accounts.push(acc);
            added.push(acc);
          }
        }
      }
    }
    if (added.length && onAccountsAdded) onAccountsAdded([...new Set(added)]);
  }
  watchFile(file, { interval: 500, persistent: false }, refresh);
  refresh();
  return () => unwatchFile(file, refresh);
}
