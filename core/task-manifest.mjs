import {DatabaseSync} from 'node:sqlite';
import {join,relative,isAbsolute,sep} from 'node:path';
import {realpathSync} from 'node:fs';
import {hash,atomic} from './task-ledger.mjs';
import {desktop} from './task-events.mjs';

// For a trusted local scheduler. There is intentionally no "send on error" fallback.
export function declareTaskFile(directory,{route,schedule,turn,file}){
 const target=desktop(route);
 if(!target||!schedule||!turn)throw Error('missing_task_identity');
 const rel=relative(join(target.cwd,'outputs'),realpathSync.native(file));
 if(!rel||isAbsolute(rel)||rel.split(sep).some(x=>x.startsWith('.')))throw Error('invalid_output');
 const db=new DatabaseSync(join(directory,'channel.sqlite'));
 try{
  db.exec('PRAGMA busy_timeout=2000');
  return atomic(db,()=>{
   const w=db.prepare('SELECT id,identity FROM task_watch WHERE enabled=1 AND route=? AND schedule=?').get(route,schedule);
   if(!w||w.identity!==target.identity)throw Error('source_unavailable');
   const run=hash(w.id,turn);
   if(!db.prepare("SELECT 1 FROM task_runs WHERE id=? AND status='running'").get(run))throw Error('run_not_active');
   db.prepare('INSERT OR IGNORE INTO task_manifest VALUES(?,?)').run(run,'outputs/'+rel.split(sep).map(encodeURIComponent).join('/'));
   return {run,registered:true};
  });
 }finally{db.close()}
}
