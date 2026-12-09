import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { loadServiceConfig, validAlias, validHttpsOrigin, validSecret } from '../core/config.mjs';
import { isLanguage, languageFile, languages, readLanguage } from '../core/language.mjs';
import { mediaRoot } from '../core/media.mjs';
import { isTaskWindowId } from './codeflowmu/bridge.mjs';
import { conversationState, uniqueWindowTargets, validConversationName, validConversationTarget } from './conversation/config.mjs';
import { hostPreset, listHostPresets, resolveHostLauncher } from './conversation/host-presets.mjs';
import { checkAcpSession, listAcpSessions } from './conversation/provider.mjs';
import { checkHttpSession } from './conversation/http-session.mjs';
import { hostConnectionCode } from './conversation/connection-errors.mjs';
import { resolveFormLinkTtl, resolveFormRelay } from './conversation/forms.mjs';
import { validOfficialRelayTunnel } from './conversation/relay.mjs';
import { resolveFileLimits } from './conversation/my-files.mjs';
import { fileFolderGrants, fileFolderScope, fileUserKey } from './conversation/file-folder-grants.mjs';
import { openStore } from './store.mjs';

export class AdminError extends Error {
  constructor(code, details) { super(code); this.details = details; }
}

const fail = (code, details) => { throw new AdminError(code, details); };
const absolute = value => typeof value === 'string' && value.isWellFormed() && !value.includes('\0') && isAbsolute(value);
const accountAlias = value => validAlias(value) && !['.', '..'].includes(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function configFile(path, name) {
  if (!absolute(path)) fail('config_not_registered', { service: name });
  try { return realpathSync(path); } catch { return fail('config_unreadable', { service: name }); }
}

function readConfig(path) {
  try {
    const config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
    if (object(config)) return config;
  } catch { /* Invalid files must fail before any change. */ }
  return fail('config_unreadable');
}

function writeConfig(path, next) {
  const temp = join(dirname(path), '.wxbr-config-' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally { if (existsSync(temp)) rmSync(temp); }
}

function locked(path, busy, work) {
  const lock = new DatabaseSync(path);
  try {
    try { lock.exec('BEGIN EXCLUSIVE'); }
    catch { fail(busy); }
    return work();
  } finally { lock.close(); }
}

const update = (path, work) => locked(path + '.wxbr-admin.sqlite', 'configuration_busy', () => work(readConfig(path)));
const activation = (restart, values) => ({ ...values, restart_required: restart });

function formAccounts(config) {
  if (!Array.isArray(config.bindings) || !config.bindings.length ||
      config.bindings.some(binding => !accountAlias(binding?.account) || !absolute(binding.channelEnv)) ||
      new Set(config.bindings.map(binding => binding.account)).size !== config.bindings.length) {
    fail('invalid_forms_config');
  }
  return config.bindings;
}

function channelGrant(binding) {
  try {
    const env = parseEnv(readFileSync(binding.channelEnv, 'utf8').replace(/^\uFEFF/u, ''));
    const path = configFile(env.WX_MCP_CONFIG, 'channel');
    const grant = [...loadServiceConfig(env).grants.values()]
      .find(host => host.secret === env.WX_MCP_TOKEN && host.accounts.includes(binding.account));
    if (grant) return { path, grant, env };
  } catch { /* Avoid returning environment contents or capabilities. */ }
  return fail('channel_grant_unavailable', { account: binding.account });
}

function privateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return mediaRoot(path);
}

function contains(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\');
}

function folderUser(binding, channelEnv) {
  if (!absolute(channelEnv.WX_MCP_DATA_DIR)) fail('channel_grant_unavailable');
  let db;
  try {
    db = new DatabaseSync(join(channelEnv.WX_MCP_DATA_DIR, 'channel.sqlite'), { readOnly: true });
    const row = db.prepare('SELECT peer FROM accounts WHERE id=? AND active=1').get(binding.account);
    if (row?.peer) return fileUserKey(row.peer);
  } catch { /* The selected WeChat account must have a usable binding. */ }
  finally { db?.close(); }
  return fail('account_not_bound');
}

function copyPageData(source, destination, accounts, saveConfig) {
  const stage = mkdtempSync(join(destination, '.wxbr-migration-'));
  const moves = [];
  const copied = [];
  try {
    for (const { account } of accounts) {
      for (const name of ['pages', 'results']) {
        const original = join(source, account, name);
        if (!existsSync(original)) continue;
        if (relative(original, realpathSync(original)) || !lstatSync(original).isDirectory()) fail('invalid_page_storage');
        const parent = join(destination, account);
        if (relative(parent, privateDirectory(parent))) fail('invalid_page_storage');
        const target = join(parent, name);
        if (existsSync(target)) fail('destination_in_use', { account });
        const staged = join(stage, account + '-' + name);
        cpSync(original, staged, { recursive: true, errorOnExist: true, force: false, filter(path) {
          if (lstatSync(path).isSymbolicLink()) fail('invalid_page_storage');
          return true;
        } });
        moves.push({ staged, target });
      }
    }
    for (const move of moves) {
      renameSync(move.staged, move.target);
      copied.push(move);
    }
    saveConfig();
    return copied.length;
  } catch (err) {
    for (const move of copied.reverse()) renameSync(move.target, move.staged);
    throw err;
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export function createAdminConfig(env = process.env) {
  const formsFile = () => configFile(env.WX_FORM_CONFIG, 'forms');
  const projectFile = () => configFile(env.CFM_WEIXIN_CONFIG, 'codeflowmu');
  const conversationFile = () => configFile(env.WX_CONVERSATION_CONFIG, 'conversation');
  function withFileFolders(account, name, work) {
    if (!accountAlias(account) || !validConversationName(name)) fail('invalid_arguments');
    const forms = formsFile();
    const config = readConfig(forms);
    const bindings = formAccounts(config);
    const binding = bindings.find(item => item.account === account);
    if (!binding) fail('account_not_configured');
    const channel = channelGrant(binding);
    const key = folderUser(binding, channel.env);
    const root = privateDirectory(config.directory);
    const store = openStore(join(root, 'forms.sqlite'));
    try { return work({ store, key, root, forms, config, bindings }); }
    finally { store.close(); }
  }
  function validateConversation(config) {
    if (!validAlias(config.account) || !validAlias(config.conversation) ||
        !Array.isArray(config.targets) || config.targets.length > 30 || !config.targets.every(validConversationTarget) ||
        !uniqueWindowTargets(config.targets) ||
        new Set(config.targets.map(target => target.name)).size !== config.targets.length ||
        !config.targets.some(target => target.name === config.initialTarget)) fail('invalid_conversation_config');
  }
  function saveConversationTarget(target) {
    const path = conversationFile();
    return update(path, config => {
      if (!Array.isArray(config.targets) || !config.targets.every(validConversationTarget) ||
          !config.targets.some(item => item.name === config.initialTarget)) fail('invalid_conversation_config');
      const index = config.targets.findIndex(item => item.name === target.name);
      if (index !== -1 && config.targets[index].kind !== target.kind) fail('target_name_in_use');
      if (index === -1 && config.targets.length >= 30) fail('conversation_target_limit');
      const changed = !isDeepStrictEqual(config.targets[index], target);
      if (changed) {
        const targets = [...config.targets];
        if (index === -1) targets.push(target);
        else targets[index] = target;
        if (!uniqueWindowTargets(targets)) fail('window_target_in_use');
        writeConfig(path, { ...config, targets });
      }
      return changed ? ['conversation'] : [];
    });
  }
  function existingWorkspace(path) {
    if (!absolute(path)) fail('invalid_acp_target');
    try { return mediaRoot(path); } catch { return fail('acp_workspace_not_found'); }
  }
  async function verifyAndSave(target, options, values) {
    const { check_only: checkOnly = false, verify_connection: verify = true } = options;
    if (typeof checkOnly !== 'boolean' || typeof verify !== 'boolean' || (checkOnly && !verify)) fail('invalid_arguments');
    let result = { connection_status: 'unverified' };
    if (verify) {
      try {
        const checked = target.kind === 'acp' ? await checkAcpSession(target) : await checkHttpSession(target, env);
        result = { connection_status: 'verified', ...checked };
      } catch (error) { fail(hostConnectionCode(error, 'host_connection_failed')); }
    }
    const restart = checkOnly ? [] : saveConversationTarget(target);
    return activation(restart, { ...values, ...result, ...(checkOnly && { check_only: true }) });
  }
  function setAcpTarget(options) {
    const { name, command, workspace, session_id, host_name, args = [] } = options;
    const target = { name, kind: 'acp', command, workspace, sessionId: session_id,
      ...(host_name !== undefined && { hostName: host_name }), args };
    if (!validConversationTarget(target) || args.length > 32) fail('invalid_acp_target');
    try { if (!statSync(command).isFile()) fail('acp_command_not_found'); }
    catch { fail('acp_command_not_found'); }
    target.workspace = existingWorkspace(workspace);
    return verifyAndSave(target, options, { name, workspace: target.workspace, session_id });
  }
  function setHttpTarget(options) {
    const { name, endpoint, session_id, token_env, host_name } = options;
    const target = { name, kind: 'http-session-events', endpoint, sessionId: session_id, tokenEnv: token_env,
      ...(host_name !== undefined && { hostName: host_name }) };
    if (!validConversationTarget(target)) fail('invalid_http_target');
    target.endpoint = new URL(endpoint).href.replace(/\/$/u, '');
    return verifyAndSave(target, options, { name, endpoint: target.endpoint, session_id, token_env });
  }
  function acpPreset(options, preset) {
    const launch = resolveHostLauncher(preset, env, options);
    if (!launch) fail('host_launcher_not_found', { preset: options.preset });
    return { ...launch, workspace: existingWorkspace(options.workspace) };
  }

  function openConversation(file, readOnly) {
    try { return openStore(realpathSync(file), { readOnly }); }
    catch { return fail('conversation_state_unavailable'); }
  }
  return {
    settings() {
      const result = { language: readLanguage(env), supported_languages: languages };
      if (env.WX_FORM_CONFIG) {
        const config = readConfig(formsFile());
        const origins = Object.fromEntries(['free', 'official'].filter(slot => validHttpsOrigin(config.relayOrigins?.[slot]))
          .map(slot => [slot, config.relayOrigins[slot]]));
        const { maxFileMiB, quotaMiB } = resolveFileLimits(config.fileLimits);
        result.forms = { relay_mode: config.relayMode ?? null, relay_origins: origins,
          public_origin: resolveFormRelay(config).origin, page_directory: config.pageDataDirectory ?? config.directory,
          official_relay_managed: config.relayMode === 1 && validOfficialRelayTunnel(config.officialRelayTunnel),
          file_limits_mib: { max_file: maxFileMiB, per_user: quotaMiB },
          form_link_ttl_seconds: resolveFormLinkTtl(config.formLinkTtlSeconds),
          accounts: formAccounts(config).map(({ account }) => account) };
      }
      if (env.CFM_WEIXIN_CONFIG) {
        const config = readConfig(projectFile());
        result.codeflowmu = { workspace: config.binding?.workspace ?? null, task_id: config.binding?.taskId ?? null,
          project_directory: config.projectDirectory ?? null };
      }
      if (env.WX_CONVERSATION_CONFIG) {
        const config = readConfig(conversationFile());
        if (!Array.isArray(config.targets) || !config.targets.every(validConversationTarget)) fail('invalid_conversation_config');
        result.conversation = { initial_target: config.initialTarget,
          targets: config.targets.map(({ name, kind, hostName, workspace, sessionId, endpoint, tokenEnv }) =>
            ({ name, kind, host_name: hostName, workspace, session_id: sessionId,
              ...(kind === 'http-session-events' && { endpoint, token_env: tokenEnv }) })) };
      }
      return result;
    },
    listConversations() {
      const config = readConfig(conversationFile());
      validateConversation(config);
      const { scope, stateFile } = conversationState(config, env);
      const stateAvailable = existsSync(stateFile);
      const store = stateAvailable ? openConversation(stateFile, true) : undefined;
      try {
        const current = store?.get(scope, 'context', 'active')?.name ?? config.initialTarget;
        return { account_id: config.account, current_target: current, state_available: stateAvailable,
          targets: config.targets.map(({ name, kind }) => ({ name, kind, selected: name === current })) };
      } finally { store?.close(); }
    },
    switchConversation({ name }) {
      if (!validConversationName(name)) fail('invalid_arguments');
      return update(conversationFile(), config => {
        validateConversation(config);
        if (!config.targets.some(target => target.name === name)) fail('conversation_target_not_found');
        const { scope, stateFile } = conversationState(config, env);
        const store = openConversation(stateFile, false);
        try {
          store.put(scope, 'context', 'active', { name });
          return { account_id: config.account, current_target: name };
        } finally { store.close(); }
      });
    },
    setLanguage({ language }) {
      if (!isLanguage(language)) fail('invalid_arguments');
      const path = languageFile(env);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return locked(path + '.wxbr-admin.sqlite', 'configuration_busy', () => {
        const changed = readLanguage(env) !== language;
        if (!existsSync(path) || changed) writeConfig(path, { language });
        const components = ['channel', 'channel_mcp', 'conversation', 'forms', 'forms_mcp', 'codeflowmu', 'codeflowmu_mcp'];
        return activation(changed ? components : [], { language });
      });
    },
    setAcpTarget,
    setHttpTarget,
    setWindowTarget({ name, session_id, token_env, host_name }) {
      const target = { name, kind: 'current-window', sessionId: session_id, tokenEnv: token_env, hostName: host_name };
      if (!validConversationTarget(target)) fail('invalid_window_target');
      return activation(saveConversationTarget(target), {
        name, session_id, host_name, token_env, credential_configured: validSecret(env[token_env])
      });
    },
    listHostPresets() {
      return { presets: listHostPresets(env) };
    },
    async listPresetSessions(options) {
      const preset = hostPreset(options.preset);
      if (!preset) fail('unknown_host_preset');
      if (preset.protocol) fail('host_session_listing_unavailable');
      if (options.cursor !== undefined && (typeof options.cursor !== 'string' || options.cursor.length > 2048)) {
        fail('invalid_arguments');
      }
      const target = { kind: 'acp', ...acpPreset(options, preset) };
      try { return { preset: options.preset, ...await listAcpSessions(target, options.cursor) }; }
      catch (error) { fail(hostConnectionCode(error, 'host_session_query_failed')); }
    },
    async setHostPreset(options) {
      const { preset: id, name, session_id } = options;
      const preset = hostPreset(id);
      if (!preset) fail('unknown_host_preset');
      if (preset.protocol) {
        if (options.workspace !== undefined || options.command !== undefined || options.args !== undefined) fail('invalid_arguments');
        return { preset: id, ...await setHttpTarget({ ...options, name, session_id, host_name: preset.name,
          endpoint: options.endpoint ?? preset.endpoint, token_env: options.token_env ?? preset.tokenEnv }) };
      }
      if (options.endpoint !== undefined || options.token_env !== undefined) fail('invalid_arguments');
      return { preset: id, ...await setAcpTarget({ ...options, name, session_id, host_name: preset.name, ...acpPreset(options, preset) }) };
    },
    grantFileFolder({ account, name, directory }) {
      if (!absolute(directory)) fail('invalid_directory');
      let folder;
      try { folder = mediaRoot(directory); } catch { fail('invalid_directory'); }
      if (folder === parse(folder).root) fail('invalid_directory');
      return withFileFolders(account, name, ({ store, key, root, forms, config, bindings }) => {
        const roots = [root, config.pageDataDirectory];
        const privateFiles = [forms];
        for (const binding of bindings) {
          privateFiles.push(binding.channelEnv);
          try {
            const saved = parseEnv(readFileSync(binding.channelEnv, 'utf8').replace(/^\uFEFF/u, ''));
            roots.push(saved.WX_MCP_DATA_DIR);
            privateFiles.push(saved.WX_MCP_CONFIG);
          } catch { /* An unavailable profile does not authorize any extra paths. */ }
        }
        if (roots.filter(absolute).some(path => contains(path, folder) || contains(folder, path)) ||
            privateFiles.filter(absolute).some(path => contains(folder, path))) fail('file_folder_protected');
        store.transaction(() => {
          if (!store.get(fileFolderScope, key, name) && fileFolderGrants(store, key).length >= 10) fail('file_folder_limit');
          store.put(fileFolderScope, key, name, { name, directory: folder });
        });
        return { account, name, access: 'read_only' };
      });
    },
    revokeFileFolder({ account, name }) {
      return withFileFolders(account, name, ({ store, key }) => {
        let revoked;
        store.transaction(() => {
          revoked = Boolean(store.get(fileFolderScope, key, name));
          if (revoked) store.put(fileFolderScope, key, name, null);
        });
        return { account, name, revoked };
      });
    },
    addOrigin({ account, origin }) {
      if (!accountAlias(account) || !validHttpsOrigin(origin)) fail('invalid_arguments');
      const binding = formAccounts(readConfig(formsFile())).find(item => item.account === account);
      if (!binding) fail('account_not_configured');
      const channel = channelGrant(binding);
      return update(channel.path, config => {
        const { grant } = channelGrant(binding);
        const host = config.hosts.find(entry => entry.id === grant.id);
        if (!host) fail('channel_grant_unavailable', { account });
        const changed = !host.origins.includes(origin);
        if (changed) {
          host.origins.push(origin);
          writeConfig(channel.path, config);
        }
        return activation([], { account, origin });
      });
    },
    setRelay({ mode, origin }) {
      if ((mode !== 0 && mode !== 1) || (origin !== undefined && !validHttpsOrigin(origin))) fail('invalid_arguments');
      const path = formsFile();
      return update(path, config => {
        const previous = config.publicOrigin;
        const relayOrigins = { ...config.relayOrigins };
        if (validHttpsOrigin(previous)) {
          const slot = new URL(previous).hostname.endsWith('.trycloudflare.com') ? 'free' : 'official';
          relayOrigins[slot] ??= previous;
        }
        const slot = mode === 0 ? 'free' : 'official';
        if (origin !== undefined) relayOrigins[slot] = origin;
        if (!validHttpsOrigin(relayOrigins[slot])) fail('relay_origin_required', { mode });
        const next = { ...config, relayMode: mode, relayOrigins };
        const selected = resolveFormRelay(next).origin;
        const missing = formAccounts(config).filter(binding => !channelGrant(binding).grant.origins.includes(selected));
        if (missing.length) fail('origin_not_authorized', { accounts: missing.map(binding => binding.account), origin: selected });
        const changed = config.relayMode !== mode || config.relayOrigins?.[slot] !== selected;
        if (changed) writeConfig(path, next);
        return activation(changed ? ['forms'] : [], { mode, origin: selected });
      });
    },
    setOfficialRelayTunnel({ host, user, identity_file, known_hosts_file, ssh_port = 22, remote_port = 18790 }) {
      const tunnel = { host, user, identityFile: identity_file, knownHostsFile: known_hosts_file,
        sshPort: ssh_port, remotePort: remote_port };
      if (!validOfficialRelayTunnel(tunnel)) fail('invalid_form_relay_tunnel');
      for (const key of ['identityFile', 'knownHostsFile']) {
        try {
          tunnel[key] = realpathSync(tunnel[key]);
          if (!statSync(tunnel[key]).isFile()) fail('relay_tunnel_file_unavailable');
        } catch { fail('relay_tunnel_file_unavailable'); }
      }
      const path = formsFile();
      return update(path, config => {
        if (!validHttpsOrigin(config.relayOrigins?.official)) fail('relay_origin_required', { mode: 1 });
        const changed = !isDeepStrictEqual(config.officialRelayTunnel, tunnel);
        if (changed) writeConfig(path, { ...config, officialRelayTunnel: tunnel });
        return activation(changed && config.relayMode === 1 ? ['forms'] : [],
          { host, user, ssh_port, remote_port, official_relay_managed: config.relayMode === 1 });
      });
    },
    setFileLimits({ max_file_mib, quota_mib }) {
      let limits;
      try { limits = resolveFileLimits({ maxFileMiB: max_file_mib, quotaMiB: quota_mib }); }
      catch { fail('invalid_form_file_limits'); }
      const path = formsFile();
      return update(path, config => {
        const changed = !isDeepStrictEqual(config.fileLimits, limits);
        if (changed) writeConfig(path, { ...config, fileLimits: limits });
        return activation(changed ? ['forms'] : [], { max_file_mib, quota_mib });
      });
    },
    setFormLinkTtl({ ttl_seconds }) {
      let seconds;
      try { seconds = resolveFormLinkTtl(ttl_seconds); }
      catch { fail('invalid_form_link_ttl'); }
      const path = formsFile();
      return update(path, config => {
        const changed = seconds !== (config.formLinkTtlSeconds === undefined ? resolveFormLinkTtl() : config.formLinkTtlSeconds);
        if (changed || config.formLinkTtlSeconds === undefined) writeConfig(path, { ...config, formLinkTtlSeconds: seconds });
        return activation(changed ? ['forms'] : [], { form_link_ttl_seconds: seconds });
      });
    },
    setPageDirectory({ directory }) {
      if (!absolute(directory)) fail('invalid_directory');
      const path = formsFile();
      return update(path, config => {
        const previous = config.pageDataDirectory ?? config.directory;
        if (!absolute(config.directory) || !absolute(previous)) fail('invalid_forms_config');
        if (!relative(previous, directory)) return activation([], { directory: previous, copied_folders: 0 });
        const accounts = formAccounts(config);
        const owner = privateDirectory(config.directory);
        return locked(join(owner, 'owner.sqlite'), 'stop_forms_for_directory_change', () => {
          const source = privateDirectory(previous);
          const change = () => {
            const destination = privateDirectory(directory);
            if (!relative(source, destination)) return activation([], { directory: destination, copied_folders: 0 });
            const save = () => writeConfig(path, { ...config, pageDataDirectory: destination });
            const copy = () => copyPageData(source, destination, accounts, save);
            const count = relative(owner, destination)
              ? locked(join(destination, 'owner.sqlite'), 'directory_in_use', copy) : copy();
            return activation(['forms'], { directory: destination, copied_folders: count });
          };
          return relative(owner, source) ? locked(join(source, 'owner.sqlite'), 'directory_in_use', change) : change();
        });
      });
    },
    setTaskWindow({ task_id }) {
      if (!isTaskWindowId(task_id)) fail('invalid_task_window');
      const path = projectFile();
      return update(path, config => {
        if (!config.binding?.workspace) fail('invalid_project_config');
        const changed = config.binding.taskId !== task_id;
        if (changed) writeConfig(path, { ...config, binding: { ...config.binding, taskId: task_id } });
        return activation(changed ? ['codeflowmu'] : [], { workspace: config.binding.workspace, task_id });
      });
    },
    setProjectDirectory({ directory }) {
      if (!absolute(directory)) fail('invalid_directory');
      let physical;
      try { physical = mediaRoot(directory); } catch { fail('project_directory_not_found'); }
      const path = projectFile();
      return update(path, config => {
        if (!config.binding?.workspace) fail('invalid_project_config');
        const changed = config.projectDirectory !== physical;
        if (changed) writeConfig(path, { ...config, projectDirectory: physical });
        return activation(changed ? ['codeflowmu'] : [], { workspace: config.binding.workspace,
          directory: physical, results_directory: join(physical, 'WXBR') });
      });
    }
  };
}
