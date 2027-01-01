import {registerHost,resolveHost,remoteBase,isPaused,setPaused} from './dot-hosts.mjs';
import {installWake} from './dot-wake.mjs';
import {createHash} from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { take, answer, receipt, reconcileReplies, flushHeld, directActive } from './dot-slack.mjs';

export function nextDirect(db,cfg,offer=false) {
  if (!cfg.direct || cfg.enabled || cfg.channelEnabled || !Number.isSafeInteger(cfg.afterSeq)) return;
  const select=`SELECT w.nonce FROM wake_outbox w
    JOIN accounts a ON a.epoch=w.epoch AND a.active=1
    JOIN wake_routes r ON r.epoch=w.epoch AND r.route_key=w.route_key
    JOIN retained_personal_routes t ON t.epoch=w.epoch AND t.route_key=w.route_key
    JOIN personal_routes p ON p.account_id=a.id AND p.route_key=w.route_key
    JOIN route_subscriptions s ON s.epoch=w.epoch AND s.route_key=w.route_key AND s.host='local'
    JOIN events e ON e.id=w.event_id AND e.epoch=w.epoch
    WHERE a.id=? AND w.route_key=? AND w.epoch=? AND e.seq>max(?,s.ack)
      AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=w.route_key)
      AND w.state='pending' AND w.attempts=0 AND w.created>?
      AND json_extract(e.content,'$.route_key')=w.route_key
      AND (w.error IS NOT 'host_deferred' OR w.due<=?)
      AND (?=0 OR w.due<=?)
    ORDER BY CASE WHEN w.due>? THEN 1 ELSE 0 END,w.due,e.seq LIMIT 1`;
  const now=Date.now();
  const args=[cfg.account,cfg.key,cfg.directEpoch,cfg.afterSeq,now-900000,now,cfg.remoteStream?1:0,now,now];
  if(!offer)return db.prepare(select).get(...args);
  // Rotate unclaimed offers. Only take claims a task. No cursor is advanced.
  if(!db.prepare(select).get(...args))return;
  return db.prepare(`UPDATE wake_outbox SET due=?,error=NULL WHERE nonce=(${select})
    AND state='pending' RETURNING nonce`).get(now+30000,...args);
}

export function deferDirect(db,cfg,nonce){
  if(!cfg.direct||cfg.enabled||cfg.channelEnabled)throw Error('direct_disabled');
  const now=Date.now();
  const result=db.prepare(`UPDATE wake_outbox SET due=?,error='host_deferred'
    WHERE nonce=? AND epoch=? AND route_key=? AND attempts=0 AND state='pending'
    AND created>? AND EXISTS(SELECT 1 FROM events e WHERE e.id=wake_outbox.event_id
    AND e.epoch=wake_outbox.epoch AND e.seq>? AND json_extract(e.content,'$.route_key')=wake_outbox.route_key)`)
    .run(now+60000,nonce,cfg.directEpoch,cfg.key,now-900000,cfg.afterSeq);
  return result.changes?{state:'deferred',retrySeconds:60}:null;
}

// One recovery for an expired, owner-reviewed draft lease only. Keep the
// event, nonce and idempotency key. Never retry ordinary work or a sent draft.
export function recoverDraft(db,cfg,now=Date.now()){
  if(!cfg.direct||cfg.enabled||cfg.channelEnabled||!Number.isSafeInteger(cfg.afterSeq))return 0;
  db.exec('SAVEPOINT recover_draft');
  try{
    db.exec('CREATE TABLE IF NOT EXISTS dot_draft_retry(nonce TEXT PRIMARY KEY, until_ms INTEGER)');
    db.exec('CREATE TABLE IF NOT EXISTS dot_draft_ticket(nonce TEXT PRIMARY KEY,ticket TEXT UNIQUE)');
    db.prepare('DELETE FROM dot_draft_ticket WHERE nonce IN (SELECT nonce FROM dot_draft_retry WHERE until_ms<=?)').run(now);
    db.prepare('DELETE FROM dot_draft_retry WHERE until_ms<=?').run(now);
    const r=db.prepare(`SELECT w.nonce,w.created FROM wake_outbox w JOIN events e ON e.id=w.event_id AND e.epoch=w.epoch
      JOIN work_reports j ON j.event=e.id AND j.code=json_extract(e.content,'$.delegated_room.report')
      JOIN report_grants g ON g.auth=j.auth AND g.version=j.version AND g.review=1
      JOIN accounts a ON a.id=? AND a.active=1 AND a.epoch=w.epoch
      JOIN route_subscriptions s ON s.epoch=w.epoch AND s.route_key=w.route_key AND s.host='local'
      JOIN wake_routes r ON r.epoch=w.epoch AND r.route_key=w.route_key
      JOIN retained_personal_routes t ON t.epoch=w.epoch AND t.route_key=w.route_key
      JOIN personal_routes p ON p.route_key=w.route_key AND p.account_id=a.id
      WHERE w.epoch=? AND w.route_key=? AND e.seq>max(s.ack,?) AND w.attempts=0
      AND j.state='waiting' AND j.summary IS NULL AND w.state='claimed' AND w.due<=? AND w.created>?
      AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=w.route_key)
      AND NOT EXISTS(SELECT 1 FROM dot_draft_retry WHERE nonce=w.nonce)
      AND NOT EXISTS(SELECT 1 FROM dot_held WHERE nonce=w.nonce)
      AND NOT EXISTS(SELECT 1 FROM wake_timing WHERE nonce=w.nonce AND replying IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM room_delegated_replies WHERE event_id=e.id)
      ORDER BY e.seq LIMIT 1`).get(cfg.account,cfg.directEpoch,cfg.key,cfg.afterSeq,now,now-900000);
    if(r){
      db.prepare('INSERT INTO dot_draft_retry VALUES(?,?)').run(r.nonce,r.created+900000);
      db.prepare("UPDATE wake_outbox SET state='pending',error='draft_retry' WHERE nonce=?").run(r.nonce);
    }
    db.exec('RELEASE recover_draft');
    return r?1:0;
  }catch(e){db.exec('ROLLBACK TO recover_draft; RELEASE recover_draft');throw e;}
}

export async function waitDirect(db,config,ms,onPoll=()=>{}){
  const until=performance.now()+ms;
  let retry=100;
  do {
    try {
      const cfg=config();
      onPoll(cfg);
      const pending=nextDirect(db,cfg,true);
      if(pending)return pending;
      retry=100;
    }catch(err){
      // Only transient I/O and SQLite contention are recoverable here.
      if(![5,6].includes(err.errcode&255)&&!['EBUSY','EAGAIN','EMFILE'].includes(err.code))throw err;
      const left=until-performance.now();
      if(left<=0)throw err;
      await delay(Math.min(retry,left));
      retry=Math.min(retry*2,3000);
      continue;
    }
    const left=until-performance.now();
    if(left<=0)return null;
    await delay(Math.min(500,left));
  }while(true);
}

// A resumed draft needs a fresh pickup ticket because cloud consumers
// deduplicate wake notifications. All delivery operations still use the
// original request ID, and only one ticket can exist per draft.
export function ticketFor(db,pending){
  if(!pending||!db.prepare('SELECT 1 FROM dot_draft_retry WHERE nonce=? AND until_ms>?').get(pending.nonce,Date.now()))return pending;
  db.exec('CREATE TABLE IF NOT EXISTS dot_draft_ticket(nonce TEXT PRIMARY KEY,ticket TEXT UNIQUE)');
  db.prepare('INSERT OR IGNORE INTO dot_draft_ticket VALUES(?,lower(hex(randomblob(16))))').run(pending.nonce);
  return {nonce:db.prepare('SELECT ticket FROM dot_draft_ticket WHERE nonce=?').get(pending.nonce).ticket,resumedDraft:true};
}
export function originalNonce(db,ticket){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_draft_ticket'").get())return ticket;
  return db.prepare('SELECT nonce FROM dot_draft_ticket JOIN dot_draft_retry USING(nonce) WHERE ticket=? AND until_ms>?').get(ticket,Date.now())?.nonce??ticket;
}

async function main(){
  const [action,dir,input,host,conversation,...extra]=process.argv.slice(2);
  const secret=process.env.WXBR_DOT_HOST_SECRET;
  delete process.env.WXBR_DOT_HOST_SECRET;
  if(action==='listen'){
    if(extra.length||((host||conversation||secret)&&(!host||!conversation||!secret)))throw Error('invalid_host_identity');
    const {listen}=await import('./dot-supervisor.mjs');
    return listen(dir,host,conversation,secret);
  }
  if(process.connected&&action==='wait'){process.once('disconnect',()=>process.exit(0));process.channel.unref();}
  // Discovery never grants access. All operations still require the original DPAPI credential.
  if(action==='session-host' && !host && /^[A-Za-z0-9_.:-]{4,160}$/.test(input??'')){
    const db=new DatabaseSync(join(dir,'channel.sqlite'),{readOnly:true});
    try{
      const hash=createHash('sha256').update(input).digest('hex');
      const row=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dot_hosts'").get() &&
        db.prepare('SELECT host FROM dot_hosts WHERE conversation_hash=?').get(hash);
      return {host:row?.host??'session-'+hash.slice(0,32),existing:!!row};
    }finally{db.close();}
  }
  return runDirect({action,dir,input,host,conversation,extra,secret});
}

export async function runDirect({action,dir,input,host,conversation,extra=[],secret,account}){
  const remote=account!==undefined;
  const named=remote||host!==undefined||conversation!==undefined||secret!==undefined;
  if(extra.length||(named&&(!host||!conversation||!secret)))throw Error('invalid_host_identity');
  let arg=input;
  const base=()=>{
    if(remote)return remoteBase(db,account);
    if(named){
      const saved=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dot_hosts'").get() &&
        db.prepare('SELECT account,route_key FROM dot_hosts WHERE host=?').get(host);
      if(saved?.route_key.startsWith('remote-'))return remoteBase(db,saved.account);
      if(!saved&&action==='guide')return {direct:true,remote:true};
      if(!saved&&action!=='register')throw Error('host_not_authorized');
    }
    return JSON.parse(readFileSync(join(dir,'dot-slack.json'),'utf8'));
  };
  const db=new DatabaseSync(join(dir,'channel.sqlite'));
  try{
    db.exec('PRAGMA busy_timeout=3000');
    if(action==='guide'&&!remote){
      const {guide}=await import('./dot-guide.mjs');
      const request=JSON.parse(Buffer.from(input,'base64url').toString('utf8'));
      return guide(db,base(),named?{host,conversation,secret}:null,request);
    }
    if(action==='register'){
      if(remote){base();installWake(db);}
      const {label,afterSeq}=registerHost(db,base(),host,conversation,secret,input);
      return {host,label,afterSeq,paused:isPaused(db,resolveHost(db,base(),host,conversation,secret))};
    }
    const config=()=>named?resolveHost(db,base(),host,conversation,secret):base();
    const initial=config();
    if(!initial.direct||initial.channelEnabled||initial.enabled||!initial.directEpoch||!Number.isSafeInteger(initial.afterSeq))throw Error('direct_disabled');
    if(['pause','exit','resume'].includes(action))return setPaused(db,initial,action!=='resume');
    if(action==='status'&&isPaused(db,initial))return {host:host??'main',label:initial.label,afterSeq:initial.afterSeq,paused:true,managed:false,listening:false};
    const current=()=>{
      const c=config();
      if(isPaused(db,c))throw Error('route_paused');
      if(['direct','enabled','channelEnabled','directEpoch','account','key','afterSeq'].some(k=>initial[k]!==c[k]))throw Error('configuration_changed');
      if(!db.prepare(`SELECT 1 FROM accounts a JOIN wake_routes r USING(epoch)
        JOIN retained_personal_routes USING(epoch,route_key) JOIN personal_routes p ON p.account_id=a.id AND p.route_key=r.route_key
        WHERE a.id=? AND a.active=1 AND a.epoch=? AND r.route_key=? AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`).get(c.account,c.directEpoch,c.key))throw Error('inactive_route');
      return c;
    };
    const client=async()=>{
      const {readDefaultProfile}=await import('./setup.mjs');
      const {createChannelClient}=await import('./http.mjs');
      const env=readDefaultProfile({WX_MCP_DATA_DIR:dir});
      return createChannelClient({port:env.WX_MCP_PORT,secret:env.WX_MCP_TOKEN});
    };
    const cfg=current();
    const managed=directActive(db,cfg);
    if(action==='status'){
      const waiting=db.prepare("SELECT expires_at FROM waiting_windows WHERE host='local' AND epoch=? AND route_key=?").get(cfg.directEpoch,cfg.key);
      return {host:host??'main',label:cfg.label,afterSeq:cfg.afterSeq,paused:false,managed,listening:waiting?.expires_at>Date.now()};
    }
    if(!managed)reconcileReplies(db,cfg);
    if(action==='wait'){
      if(process.connected&&!remote){
        const pin=createHash('sha256').update(JSON.stringify([cfg.account,cfg.directEpoch,cfg.key,cfg.afterSeq])).digest('hex');
        if(process.env.WXBR_LISTEN_PIN&&process.env.WXBR_LISTEN_PIN!==pin)throw Error('configuration_changed');
        process.send({pin});
      }
      const seconds=Number(arg??110);
      if(!Number.isInteger(seconds)||seconds<1||seconds>600)throw Error('invalid_timeout');
      if(!managed&&db.prepare('SELECT 1 FROM dot_held JOIN wake_outbox USING(nonce) WHERE epoch=? AND route_key=? LIMIT 1').get(cfg.directEpoch,cfg.key))await flushHeld(db,cfg,await client());
      let renew=0;
      const poll=remote&&process.send?()=>({...current(),remoteStream:true}):current;
      const pending=await waitDirect(db,poll,seconds*1000,c=>{
        const now=Date.now();
        if(now<renew)return;
        db.prepare(`UPDATE chat_routes SET expires_at=max(expires_at,?) WHERE host='local' AND epoch=? AND route_key=?`).run(now+30000,c.directEpoch,c.key);
        db.prepare(`INSERT INTO waiting_windows(host,epoch,route_key,label,expires_at)
          SELECT 'local',epoch,route_key,label,? FROM chat_routes WHERE host='local' AND epoch=? AND route_key=?
          ON CONFLICT(host,epoch,route_key) DO UPDATE SET expires_at=excluded.expires_at`).run(now+12000,c.directEpoch,c.key);
        recoverDraft(db,c,now);
        renew=now+5000;
      });
      return ticketFor(db,pending);
    }
    if(!/^[a-f0-9]{32}$/.test(arg??''))throw Error('invalid_nonce');
    arg=originalNonce(db,input);
    if(!db.prepare(`SELECT 1 FROM wake_outbox w JOIN events e ON e.id=w.event_id AND e.epoch=w.epoch
      WHERE w.nonce=? AND w.epoch=? AND w.route_key=? AND e.seq>? AND w.attempts=0
      AND json_extract(e.content,'$.route_key')=w.route_key`).get(arg,cfg.directEpoch,cfg.key,cfg.afterSeq))return null;
    if(action==='defer')return deferDirect(db,current(),arg);
    if(action==='take'){
      const task=take(db,cfg,arg);
      return task?{...task,nonce:input}:null;
    }
    if(action==='receipt')return receipt(db,cfg,arg);
    if(action==='reply'){
      const body=readFileSync(0,'utf8').trim();
      if(managed)return await answer(db,{...current(),deferReply:true},arg,body,null);
      return await answer(db,current(),arg,body,await client());
    }
    throw Error('unknown_action');
  }finally{db.close();}
}
export function transientDirect(e){
  return [5,6].includes(e.errcode&255)||['EBUSY','EAGAIN','EMFILE','channel_unavailable','connector_unavailable','ECONNREFUSED'].includes(e.code??e.message);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().then(r=>console.log(JSON.stringify(r??null))).catch(e=>{
    console.error(/^[a-z_]+$/.test(e.message)?e.message:'direct_error');
    process.exitCode=transientDirect(e)?75:1;
    if(process.connected)process.send({permanent:process.exitCode===1});
  });
}
