import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Only the legacy import understands numeric identifiers. Never execute old templates.
export function legacyDesk(directory) {
  const path = join(directory, 'personal-workbench-weixin.json');
  const backup = join(directory, 'personal-apps-import.json');
  if (!existsSync(backup) && !existsSync(path)) return null;
  const data = JSON.parse(readFileSync(existsSync(backup) ? backup : path, 'utf8'));
  if (!Array.isArray(data.items)) throw Error('invalid_legacy');
  return data.items;
}
export function exportDesk(directory, items) {
  const dest = join(directory, 'personal-apps-import.json');
  writeFileSync(dest, JSON.stringify({ exportedAt: new Date().toISOString(), items }, null, 2), {
    flag: 'wx',
    mode: 0o600,
  });
  return dest;
}
export function convertLegacy(items, board, brief) {
  if (
    !Array.isArray(items) ||
    !items.every((x) => Number.isSafeInteger(x?.id) && x.id >= 0) ||
    new Set(items.map((x) => x.id)).size !== items.length ||
    ![1, 2].every((id) => items.some((x) => x.id === id))
  )
    throw Error('invalid_legacy');
  const builtins = ['files', 'chat', 'notifications', 'members'];
  const icons = ['💼', '📊', '🗞️', '📁', '💬', '🔔', '👥', '🚙', '🪪', '📝', '🎮', '⭐'];
  return items.map(({ id, name, enabled, url }) => {
    const base = { label: name, enabled, group: id >= 7 ? 'apps' : 'work', icon: icons[id] || '🌐' };
    if (id >= 3 && id <= 6)
      return { ...base, id: builtins[id - 3], target: builtins[id - 3], kind: 'builtin' };
    if (id === 1 || id === 2)
      return { ...base, id: randomUUID(), kind: 'report', sourceId: id === 1 ? board : brief };
    return { ...base, id: randomUUID(), kind: 'web', url };
  });
}
