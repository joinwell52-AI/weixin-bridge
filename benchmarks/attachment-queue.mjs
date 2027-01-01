import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir,cpus} from 'node:os';
import {readdirSync,mkdirSync,mkdtempSync,rmSync,writeFileSync,statSync,appendFileSync} from 'node:fs';
import {openChannel as initialChannel} from '../core/channel.mjs';
import {configureDefaultProfile,readDefaultProfile} from '../core/setup.mjs';
import {loadServiceConfig} from '../core/config.mjs';
import {defaultPolicy} from '../core/notifications.mjs';
import {enable} from '../core/task-settings.mjs';
import {pump as initialPump} from '../core/task-ledger.mjs';
import {ingest} from '../core/task-events.mjs';

const size=Number(process.argv[2]??8388608),count=20;
assert.ok(Number.isSafeInteger(size)&&size>0&&size<=16777216);
const dir=mkdtempSync(join(tmpdir(),'wxbr-bench-')), env={WX_MCP_DATA_DIR:dir};
const file=join(dir,'channel.sqlite'),log=join(dir,'events'),input=join(dir,'outputs','example.zip');
const sha=data=>createHash('sha256').update(data).digest('hex');
let db,ch,openChannel=initialChannel,pump=initialPump;
try{
 await configureDefaultProfile(env,{accountId:'weixin'});
 const {grants}=loadServiceConfig(readDefaultProfile(env)),host=grants.get('local'),a=host.accounts[0];
 mkdirSync(join(dir,'outputs'));
 ch=openChannel(file);db=new DatabaseSync(file);
 ch.bind(a,'bot','peer');ch.commitBatch(a,'','1',[{id:'m',peer:'peer',token:'ctx',text:'hi',time:1}]);
 const one=sql=>db.prepare(sql).get(), row=one('select * from accounts where active=1');
 const t={size:0,identity:'test',file:log,cwd:dir};
 db.prepare('insert into chat_routes values(?,?,?,?,?,?)').run('local',row.epoch,'personal','personal',1,Date.now()+3600000);
 db.prepare('insert into personal_routes values(?,?)').run('personal',a);
 const w=enable(db,row,host,'personal','personal',t,true,'');
 const quiet=on=>db.prepare("insert or replace into notification_accounts values(?,'custom',?)").run(row.epoch,JSON.stringify({...defaultPolicy,quiet:on,start:new Date(Date.now()-60000).toTimeString().slice(0,5),end:new Date(Date.now()+3600000).toTimeString().slice(0,5)}));
 quiet(true);
 const stats={size,count,node:process.version,cpu:cpus()[0].model,checkpoint:one('pragma wal_autocheckpoint'),sync:one('pragma synchronous')};
 const bytes=f=>statSync(f,{throwIfNoEntry:false})?.size??0;
 const snapshots=()=>{const root=join(dir,'queue-objects');return statSync(root,{throwIfNoEntry:false})?readdirSync(root,{recursive:true,withFileTypes:true}).reduce((n,e)=>n+(e.isFile()?bytes(join(e.parentPath,e.name)):0),0):0};
 const disk=()=>{let main=bytes(file),wal=bytes(file+'-wal'),shm=bytes(file+'-shm');const files=snapshots();return {main,wal,shm,files,total:main+wal+shm+files}};
 let peak=0,maxWal=0;
 const sample=()=>{const s=disk();peak=Math.max(s.total,peak);maxWal=Math.max(s.wal,maxWal);return s};
 const expected=[],locks=[],latencies=[],exec=db.exec.bind(db);
 let start;
 db.exec=sql=>{exec(sql);if(sql==='BEGIN IMMEDIATE')start=performance.now();if(sql==='COMMIT')locks.push(performance.now()-start)};
 stats.initial=sample();
 for(let i=0;i<count;i++){
  // A slow write must not make this turn's attachment look older than the task.
  const started=new Date().toISOString();
  const data=Buffer.alloc(size,i+1);expected.push(sha(data));writeFileSync(input,data);
  const completed=new Date().toISOString();
  for(const [type,timestamp] of [['task_started',started],['task_complete',completed]])
   appendFileSync(log,JSON.stringify({type:'event_msg',timestamp,payload:{type,turn_id:String(i),turn_attribution:{turn_trigger:'composer'},last_agent_message:'[example](outputs/example.zip)'}})+'\n');
  t.size=bytes(log);
  const watch=one('select * from task_watch where enabled=1'),now=performance.now();
  const ix=locks.length;ingest(db,watch,t);latencies.push(performance.now()-now);locks.push(locks.splice(ix).reduce((n,x)=>n+x,0));
  pump(db,ch,grants);sample();
 }
 stats.quiet=sample();
 const unexpected=db.prepare("select r.turn,p.n,p.status from task_parts p join task_runs r on r.id=p.run where p.status<>'quiet'").all();
 assert.equal(one("select count(*) n from task_parts where status='quiet'").n,2*count,
  'Expected one quiet summary and attachment per turn. Non-quiet parts: '+JSON.stringify(unexpected));
 stats.taskBytes=one('select sum(length(bytes)) n from task_parts').n;
 writeFileSync(input,'overwritten');
 db.close();ch.close();db=ch=null;
 if(process.argv[3]==='--upgrade'){
  assert.equal(stats.taskBytes,size*count);
  ({openChannel}=await import('../../../../core/channel.mjs'));
  ({pump}=await import('../../../../core/task-ledger.mjs'));
  process.env.WX_QUEUE_SNAPSHOTS='1';
 }
 ch=openChannel(file);db=new DatabaseSync(file);
 quiet(false);
 const received=[],attempts=[],byDelivery=new Map();
 const requests=new Map(db.prepare('select request,n,run from task_parts where n=1 order by rowid').all().map((r,i)=>[r.request,expected[i]]));
 const drain=async reject=>{pump(db,ch,grants);sample();
  const observed=[];
  await ch.drain(a,{send:async x=>{
  if(x.attachment){
   const digest=sha(x.attachment.data);attempts.push(digest);
   observed.push([x.id,digest]);
   if(reject){x.onRejected('upload');return 'failed'}
   received.push(digest);
  }
  return 'accepted';
 }},grants);
 // drain handles transport exceptions, so assert outside the mock send callback.
 for(const [id,digest] of observed)assert.equal(digest,byDelivery.get(id),'attachment mismatch for delivery '+id);
 sample();pump(db,ch,grants);sample()};
 const now=performance.now();
 await drain(false);
 stats.queued=sample();stats.deliveryBytes=one('select sum(length(data)) n from delivery_files').n;
 const digests=db.prepare("select d.delivery_id,d.request_id,h.digest from deliveries d join delivery_history h on d.delivery_id=h.id where d.state='queued'").all();
 assert.equal(digests.length,count);
 for(const d of digests){
  assert.equal(d.digest,requests.get(d.request_id));
  byDelivery.set(d.delivery_id,requests.get(d.request_id));
 }
 await drain(true);
 stats.failed=sample();stats.retryCount=one("select count(*) n from task_parts where tries>0").n;
 assert.ok(stats.retryCount>0);
 db.exec('update task_parts set due=0');
 for(let i=0;i<4&&received.length<count;i++)await drain(false);
 stats.drainMs=performance.now()-now;
 assert.deepEqual(received.sort(),expected.sort());assert.ok(attempts.every(d=>expected.includes(d)));
 assert.equal(one("select count(*) n from task_parts where status='accepted'").n,2*count);
 assert.equal(one('select count(*) n from deliveries').n,2*count);
 const summary=xs=>{xs.sort((a,b)=>a-b);return {mean:xs.reduce((a,b)=>a+b)/xs.length,p95:xs[Math.ceil(xs.length*.95)-1],max:xs.at(-1)}};
 console.log(JSON.stringify({...stats,final:sample(),peak,maxWal,peakRSSKiB:process.resourceUsage().maxRSS,lockMs:summary(locks),ingestMs:summary(latencies),verified:received.length}));
}finally{db?.close();ch?.close();rmSync(dir,{recursive:true,force:true})}
