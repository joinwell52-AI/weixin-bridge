// Run in the trusted statistics producer after it completes, outside the bridge.
import { readFileSync, existsSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function publishReports(folder, full) {
  const split = full.indexOf('<main>');
  const start = full.indexOf('<article><h2>晨报原文</h2>');
  const end = full.indexOf('</article>', start);
  if (split < 0 || start < split || end < 0 || !full.trimEnd().endsWith('</html>'))
    throw Error('Incomplete report');
  const brief =
    full.slice(0, split).replace('微信桥推广看板', '微信晨报') +
    '<main>' +
    (full.slice(split + 6).match(/<p>[^<]*<\/p>/g)?.[1] || '') +
    full.slice(start, end + 10) +
    '</main></html>';
  for (const [file, body] of [
    ['dashboard.html', full],
    ['brief.html', brief],
  ]) {
    const target = join(folder, file);
    if (existsSync(target) && readFileSync(target, 'utf8') === body) continue;
    const tmp = target + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 });
      renameSync(tmp, target);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}
if (import.meta.main) publishReports(process.argv[3], readFileSync(process.argv[2], 'utf8'));
