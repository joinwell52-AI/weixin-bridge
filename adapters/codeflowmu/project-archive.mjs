import { mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { mediaRoot } from '../../core/media.mjs';
import { exportReviewResult } from '../review-export.mjs';

export function createProjectArchive(projectDirectory) {
  let root;
  try { root = mediaRoot(projectDirectory); }
  catch { throw new Error('invalid_project_directory'); }
  const directory = join(root, 'WXBR');
  return ({ pageId, title, createdAt, submission, workspace, principal, receipt }) => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (relative(directory, mediaRoot(directory))) throw new Error('invalid_project_archive_directory');
    return exportReviewResult({ directory, pageId, title: `${receipt.task_id}-${title}`, createdAt, submission,
      metadata: { workspace, principal, task_id: receipt.task_id, receipt_id: receipt.receipt_id, status: receipt.status } });
  };
}
