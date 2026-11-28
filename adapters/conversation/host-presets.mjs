import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join } from 'node:path';

const windows = process.platform === 'win32';
const suffix = windows ? '.exe' : '';

const presets = new Map([
  ['claude-code', {
    name: 'Claude Code', executables: ['claude-agent-acp'], args: [],
    scripts: ['@agentclientprotocol/claude-agent-acp/dist/index.js'],
    docs: 'https://github.com/agentclientprotocol/claude-agent-acp'
  }],
  ['deepseek-harness', {
    name: 'DeepSeek Harness', executables: ['dsh'], args: ['--profile', 'acp'],
    scripts: ['@deepseek-ai/dsh/lib/bin.js'],
    docs: 'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md'
  }],
  ['antigravity', {
    name: 'Antigravity', executables: ['agy'], args: ['acp'], windowsBin: ['agy', 'bin'],
    docs: 'https://antigravity.google/docs/ide/extensions/acp/'
  }],
  ['cursor-cli', {
    name: 'Cursor CLI', executables: ['cursor-agent', 'agent'], args: ['acp'],
    docs: 'https://cursor.com/docs/cli/acp'
  }],
  ['opencode', {
    name: 'OpenCode', executables: ['opencode'], args: ['acp'],
    binaries: ['opencode-' + process.platform + '-' + process.arch + '/bin/opencode' + suffix],
    docs: 'https://opencode.ai/docs/cli/acp/'
  }],
  ['github-copilot', {
    name: 'GitHub Copilot CLI', executables: ['copilot'], args: ['--acp', '--stdio'],
    binaries: windows ? ['@github/copilot-win32-' + process.arch + '/copilot.exe'] : [],
    scripts: ['@github/copilot/npm-loader.js'],
    docs: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server'
  }],
  ['volcengine-ark', {
    name: '火山方舟', protocol: 'http-session-events',
    endpoint: 'https://ark.cn-beijing.volces.com/api/v3', tokenEnv: 'WX_CONVERSATION_HTTP_ARK',
    docs: 'https://docs.volcengine.com/docs/ark/session-event-stream?lang=zh'
  }]
]);

export const hostPresetIds = [...presets.keys()];
export const hostPreset = id => presets.get(id);

function usableFile(path, mode) {
  try {
    accessSync(path, mode);
    return statSync(path).isFile();
  } catch { return false; }
}

function launcher(path, params) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) return;
  const extension = extname(path).toLowerCase();
  if (['.js', '.mjs', '.cjs'].includes(extension)) {
    if (usableFile(path, constants.R_OK)) return { command: process.execPath, args: [path, ...params] };
    return;
  }
  if (windows && !['.exe', '.com'].includes(extension)) return;
  if (usableFile(path, constants.X_OK)) return { command: path, args: [...params] };
}

function locations(preset, env) {
  const pathDirs = (env.PATH ?? env.Path ?? '').split(delimiter).map(path => path.replace(/^"(.+)"$/u, '$1'))
    .filter(path => isAbsolute(path));
  const commandDirs = [...pathDirs, join(homedir(), '.local', 'bin')];
  if (windows && preset.windowsBin && env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA)) {
    commandDirs.push(join(env.LOCALAPPDATA, ...preset.windowsBin));
  }
  const npmRoot = [env.npm_config_prefix ?? env.NPM_CONFIG_PREFIX, ...pathDirs,
    ...(windows && env.APPDATA ? [join(env.APPDATA, 'npm')] : [])].filter(path => typeof path === 'string' && isAbsolute(path));
  const modules = windows ? 'node_modules' : 'lib/node_modules';
  const packageDirs = [...new Set(npmRoot.flatMap(path => [join(path, modules),
    ...(!windows && dirname(path) !== path ? [join(dirname(path), modules)] : [])]))];
  return { commandDirs, packageDirs };
}

export function resolveHostLauncher(preset, env, { command, args = [] } = {}) {
  if (!preset?.executables || !Array.isArray(args) || args.length > 29 ||
      args.some(value => typeof value !== 'string' || value.includes('\0'))) return;
  const params = [...preset.args, ...args];
  if (command !== undefined) return launcher(command, params);
  const { commandDirs, packageDirs } = locations(preset, env);
  const candidates = [
    ...commandDirs.flatMap(directory => preset.executables.map(name => join(directory, name + suffix))),
    ...packageDirs.flatMap(directory => [...(preset.binaries ?? []), ...(preset.scripts ?? [])].map(name => join(directory, name)))
  ];
  for (const path of candidates) {
    const executable = launcher(path, params);
    if (executable) return executable;
  }
}

export function listHostPresets(env = process.env) {
  return hostPresetIds.map(id => {
    const preset = hostPreset(id);
    return { id, host_name: preset.name, protocol: preset.protocol ?? 'acp', docs: preset.docs,
      ...(preset.protocol
        ? { endpoint: preset.endpoint, token_env: preset.tokenEnv, credential_configured: Boolean(env[preset.tokenEnv]) }
        : { installed: Boolean(resolveHostLauncher(preset, env)) }) };
  });
}
