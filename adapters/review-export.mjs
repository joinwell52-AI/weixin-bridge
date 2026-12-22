import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const fileTime = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' });

function samePage(path, pageId) {
  try { return JSON.parse(readFileSync(path, 'utf8')).page_id === pageId; }
  catch { return false; }
}

export function exportReviewResult({ directory, pageId, title = '核对表', createdAt, submission, metadata }) {
  const fileTitle = Array.from(title.replace(/[<>:"/\\|?*\x00-\x1f]/gu, '-')).slice(0, 24).join('').trim();
  const stamp = fileTime.format(new Date(submission.submitted_at ?? createdAt)).replaceAll(':', '').replace(' ', '-');
  const base = `${stamp}-${fileTitle || '核对表'}`;
  let path = join(directory, `${base}-${pageId.slice(0, 8)}.json`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (existsSync(path)) {
    if (samePage(path, pageId)) return path;
    // Preserve existing files if a shortened ID or a user-created name collides.
    path = join(directory, `${base}-${pageId}.json`);
    if (existsSync(path)) {
      if (samePage(path, pageId)) return path;
      throw new Error('review_export_name_conflict');
    }
  }
  const temp = join(directory, '.' + randomUUID() + '.tmp');
  try {
    const contents = { ...metadata, title, page_id: pageId, submitted_at: submission.submitted_at, values: submission.values,
      ...(submission.product_selection && {product_selection:submission.product_selection}) };
    writeFileSync(temp, JSON.stringify(contents, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
    return path;
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}
