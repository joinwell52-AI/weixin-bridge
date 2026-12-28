import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {desktopReviewer} from './provider.mjs';

test('read only the current local desktop reviewer on each direct connection',t=>{
 const home=mkdtempSync(join(tmpdir(),'wxbr-profile-'));

 assert.deepEqual(desktopReviewer(home),{});
 const db=new DatabaseSync(join(home,'.codex-global-state.sqlite'));
 t.after(()=>{db.close();rmSync(home,{recursive:true,force:true})});
 db.exec('CREATE TABLE settings(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key))');
 const mode=(local,scope='electron-owner-atoms:a')=>db.prepare("INSERT OR REPLACE INTO settings VALUES(?,'agent-mode-by-host-id',?)").run(scope,JSON.stringify({local,remote:'guardian-approvals'}));
 mode('guardian-approvals','unrelated');
 assert.deepEqual(desktopReviewer(home),{});
 mode('guardian-approvals');
 assert.deepEqual(desktopReviewer(home),{approvalsReviewer:'auto_review'});
 mode('auto');
 assert.deepEqual(desktopReviewer(home),{approvalsReviewer:'user'});
 for(const v of ['full-access','custom',undefined]){mode(v);assert.deepEqual(desktopReviewer(home),{})}
 mode('guardian-approvals','electron-owner-atoms:b');
 assert.throws(()=>desktopReviewer(home),/ambiguous_codex_reviewer/);
});
