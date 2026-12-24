import { existsSync } from 'node:fs';
import { win32, posix } from 'node:path';

// Resolve the OS client independently of the IDE's current project and PATH.
export function relayRuntime(env = process.env, platform = process.platform, exists = existsSync) {
  const windows = platform === 'win32';
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows';
  const system = win32.join(root, 'System32');
  const candidates = windows
    ? [
        win32.join(system, 'OpenSSH', 'ssh.exe'),
        win32.join(env.ProgramFiles || 'C:\\Program Files', 'OpenSSH', 'ssh.exe'),
      ]
    : ['/usr/bin/ssh', '/bin/ssh'];
  const binary = candidates.find(exists);
  const cwd = windows ? system : '/';
  const path = windows ? win32 : posix;
  const safe = {};
  for (const [k, v] of Object.entries(env)) {
    if (
      /^(SystemRoot|windir|USERPROFILE|HOMEDRIVE|HOMEPATH|TEMP|TMP|LOCALAPPDATA|APPDATA|PROGRAMDATA|LANG|HOME|TMPDIR)$/i.test(
        k,
      )
    )
      safe[k] = v;
  }
  if (windows) {
    safe.SystemRoot = root;
    if (safe.USERPROFILE) safe.HOME = safe.USERPROFILE;
  }
  safe.LC_ALL = 'C';
  const search = Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] || '';
  const dirs = [
    ...(binary ? [path.dirname(binary)] : []),
    ...(windows ? [system, root] : ['/usr/bin', '/bin']),
  ];
  // Preserve custom installations only when the system client is unavailable.
  if (!binary) dirs.push(...search.split(path.delimiter).filter((p) => path.isAbsolute(p)));
  safe.PATH = [...new Set(dirs)].join(path.delimiter);
  return {
    command: binary || (windows ? 'ssh.exe' : 'ssh'),
    cwd,
    env: safe,
    client: binary ? 'system' : 'path',
  };
}

export function setupEnvironment(env = process.env) {
  const result = { ...env };
  const runtime = relayRuntime(env);
  for (const key of Object.keys(result)) {
    if (/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|VSCODE_INSPECTOR_OPTIONS)$/i.test(key))
      delete result[key];
  }
  const key = Object.keys(result).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const delimiter = process.platform === 'win32' ? ';' : ':';
  result[key] = [
    ...new Set(
      [...runtime.env.PATH.split(delimiter), ...(result[key] || '').split(delimiter)].filter(Boolean),
    ),
  ].join(delimiter);
  return result;
}
