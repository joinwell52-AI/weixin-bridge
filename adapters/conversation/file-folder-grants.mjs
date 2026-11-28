import { createHash } from 'node:crypto';

export const fileFolderScope = 'weixin-file-folders';
export const fileUserKey = peer => createHash('sha256').update(JSON.stringify(['ilink', peer])).digest('hex');
export const fileFolderGrants = (store, key) => store.all(fileFolderScope, key)
  .map(([, grant]) => grant).filter(Boolean);
