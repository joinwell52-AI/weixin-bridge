import { DatabaseSync } from 'node:sqlite';
import { statSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
let discovery, nextDiscovery = 0;
async function discover() {
  const script = String.raw`
    $session = (Get-Process -Id $PID).SessionId
    Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object {
      $_.SessionId -eq $session -and $_.CommandLine -match '\sapp-server\s+--analytics-default-enabled' -and
      (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue).ProcessName -in 'ChatGPT','Codex'
    } | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)" }
  `;
  const { stdout } = await exec(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script], { windowsHide:true, timeout:4000 });
  return stdout.trim().toLowerCase().split(/\r?\n/).map(line=>line.split('|'));
}

// One discovery per workstation. Test liveness on every sample, including after a restart.
export async function desktopOnline(profile) {
  if (!profile || process.platform !== 'win32') return false;
  if (Date.now() >= nextDiscovery) {
    nextDiscovery = Date.now()+30000;
    discovery = discover().catch(()=>[]);
  }
  const prefix = join(profile.LOCALAPPDATA,'OpenAI','Codex','bin','').toLowerCase();
  return (await discovery).some(([pid,path])=>{
    if (!path?.startsWith(prefix) || !/^\d+$/.test(pid)) return false;
    try { process.kill(Number(pid),0); return true; } catch { return false; }
  });
}

// Independent read-only databases. Discard racing snapshots, never load payloads or transcripts.
export function desktopSnapshot(home, key) {
  const handles = [];
  function open(name) {
    const db = new DatabaseSync(join(home,name+'.sqlite'),{readOnly:true});
    handles.push(db);
    return db;
  }
  try {
    const state = open('state_5'), queue = open('queue_1'), history = open('thread_history_1');
    const version = () => handles.map(db=>db.prepare('PRAGMA data_version').get().data_version).join('/');
    const before = version();
    const path = state.prepare('SELECT rollout_path FROM threads WHERE id=? AND archived=0').get(key)?.rollout_path;
    if (!path || !isAbsolute(path)) return;
    const canonical = file => realpathSync.native(file).replace(/^\\\\\?\\(?=[a-z]:)/i,'');
    const rel = relative(canonical(join(home,'sessions')),canonical(path));
    if (rel.startsWith('..') || isAbsolute(rel)) return;
    const first = statSync(path);
    const row = history.prepare(`SELECT turn_id,status,rollout_end_byte_offset AS end,
        next_rollout_byte_offset AS offset FROM thread_turns JOIN thread_history_projection_state USING(thread_id)
        WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1`).get(key);
    if (!row?.turn_id || !first.isFile() || !first.size || first.size !== row.offset) return;
    const queued = !!queue.prepare('SELECT 1 FROM queued_items WHERE thread_id=? LIMIT 1').get(key);
    const last = statSync(path);
    if (before !== version() || first.size !== last.size || first.mtimeMs !== last.mtimeMs) return;
    if (row.status === 'inProgress') {
      let startedAt;
      try {
        const start = history.prepare('SELECT started_at FROM thread_turns WHERE thread_id=? AND turn_id=?').get(key,row.turn_id)?.started_at;
        if (Number.isSafeInteger(start) && start > 0 && start*1000 <= Date.now()) startedAt=start*1000;
      } catch { /* Older hosts omit this field. */ }
      return {turn:row.turn_id, offset:row.offset, active:true, updatedAt:Math.floor(last.mtimeMs),startedAt,queued};
    }
    if (['completed','failed','interrupted'].includes(row.status) && row.end === row.offset)
      return {turn:row.turn_id, state:queued?'queued':'idle'};
  } catch { /* Optional host schema, unavailable or busy. */ }
  finally { for (const db of handles) db.close(); }
}
