import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

// The bridge owns messages and cursors. The outbox holds references only.
export function installWake(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wake_routes(
      epoch TEXT, route_key TEXT, PRIMARY KEY(epoch,route_key));
    CREATE TABLE IF NOT EXISTS wake_outbox(
      nonce TEXT PRIMARY KEY, epoch TEXT NOT NULL, route_key TEXT NOT NULL,
      event_id TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, due INTEGER NOT NULL,
      attempts INTEGER DEFAULT 0, state TEXT DEFAULT 'pending', error TEXT);
    CREATE TABLE IF NOT EXISTS dot_take_clock(nonce TEXT PRIMARY KEY,started INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS dot_held(nonce TEXT PRIMARY KEY,body TEXT NOT NULL,ready INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS dot_held_delete AFTER DELETE ON wake_outbox BEGIN
      DELETE FROM dot_take_clock WHERE nonce=OLD.nonce;
      DELETE FROM dot_held WHERE nonce=OLD.nonce;
    END;
    CREATE TRIGGER IF NOT EXISTS dot_held_release AFTER UPDATE OF state ON wake_outbox
    WHEN NEW.state!='claimed' BEGIN
      DELETE FROM dot_held WHERE nonce=NEW.nonce;
    END;
    CREATE TABLE IF NOT EXISTS wake_timing(
      nonce TEXT PRIMARY KEY,queued INTEGER,dispatch INTEGER,slack_ack INTEGER,claimed INTEGER,
      replying INTEGER,accepted INTEGER);
    CREATE TRIGGER IF NOT EXISTS wake_time_insert AFTER INSERT ON wake_outbox BEGIN
      INSERT OR IGNORE INTO wake_timing(nonce,queued) VALUES(NEW.nonce,round(unixepoch('subsec')*1000));
    END;
    CREATE TRIGGER IF NOT EXISTS wake_time_update AFTER UPDATE OF state ON wake_outbox BEGIN
      UPDATE wake_timing SET
        dispatch=coalesce(dispatch,CASE WHEN NEW.state='sending' THEN round(unixepoch('subsec')*1000) END),
        slack_ack=coalesce(slack_ack,CASE WHEN NEW.state='sent' THEN round(unixepoch('subsec')*1000) END),
        claimed=coalesce(claimed,CASE WHEN NEW.state='claimed' THEN round(unixepoch('subsec')*1000) END),
        replying=coalesce(replying,CASE WHEN NEW.state='replying' THEN round(unixepoch('subsec')*1000) END),
        accepted=coalesce(accepted,CASE WHEN NEW.state='replied' THEN round(unixepoch('subsec')*1000) END)
        WHERE nonce=NEW.nonce;
    END;
    CREATE TRIGGER IF NOT EXISTS wake_time_delete AFTER DELETE ON wake_outbox BEGIN
      DELETE FROM wake_timing WHERE nonce=OLD.nonce;
    END;
    CREATE INDEX IF NOT EXISTS wake_due ON wake_outbox(state,due);
    CREATE TRIGGER IF NOT EXISTS wake_personal AFTER INSERT ON events
    WHEN json_extract(NEW.content,'$.bridge_command') IS NULL
      AND json_extract(NEW.content,'$.room_id') IS NULL
      AND json_extract(NEW.content,'$.delegated_room') IS NULL
      AND json_extract(NEW.content,'$.room_broadcast_only') IS NULL
    BEGIN
      INSERT OR IGNORE INTO wake_outbox(nonce,epoch,route_key,event_id,created,due)
      SELECT lower(hex(randomblob(16))),r.epoch,r.route_key,NEW.id,unixepoch()*1000,0
        FROM wake_routes r JOIN retained_personal_routes USING(epoch,route_key)
        JOIN accounts a ON a.epoch=r.epoch AND a.active=1
        JOIN personal_routes p ON p.account_id=a.id AND p.route_key=r.route_key
        WHERE r.epoch=NEW.epoch AND r.route_key=json_extract(NEW.content,'$.route_key')
        AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key);
    END;
    CREATE TRIGGER IF NOT EXISTS wake_forget AFTER DELETE ON retained_personal_routes BEGIN
      DELETE FROM wake_routes WHERE epoch=OLD.epoch AND route_key=OLD.route_key;
      DELETE FROM wake_outbox WHERE epoch=OLD.epoch AND route_key=OLD.route_key;
    END;
  `);
}
export function enableWake(db,account,key) {
  const n=db.prepare(`INSERT OR IGNORE INTO wake_routes
    SELECT r.epoch,r.route_key FROM retained_personal_routes r JOIN accounts a USING(epoch)
    JOIN personal_routes p ON p.route_key=r.route_key AND p.account_id=a.id
    WHERE a.active=1 AND a.id=? AND r.route_key=?
      AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`).run(account,key);
  return n.changes;
}
const valid=` FROM wake_outbox w JOIN wake_routes r USING(epoch,route_key)
  JOIN retained_personal_routes USING(epoch,route_key)
  JOIN accounts a ON a.epoch=w.epoch AND a.active=1
  JOIN personal_routes p ON p.route_key=w.route_key AND p.account_id=a.id
  JOIN events e ON e.id=w.event_id AND e.epoch=w.epoch
  JOIN route_subscriptions s ON s.host='local' AND s.epoch=w.epoch AND s.route_key=w.route_key
  WHERE e.seq>s.ack AND json_extract(e.content,'$.route_key')=w.route_key
  AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=w.route_key)
  AND w.created>?`;
export function claim(db,nonce,account,key,now=Date.now()) {
  if(!/^[a-f0-9]{32}$/.test(nonce))return;
  return db.prepare(`UPDATE wake_outbox SET state='claimed',due=?,error=NULL WHERE nonce IN
    (SELECT w.nonce ${valid} AND w.nonce=? AND a.id=? AND w.route_key=?
     AND w.state IN ('sending','sent','pending','timed_out')) RETURNING event_id`)
    .get(now+180000,now-900000,nonce,account,key);
}
export async function dispatch(db,send,now=Date.now(),scope) {
  db.prepare("DELETE FROM wake_outbox WHERE created<?").run(now-86400000);
  const item=db.prepare(`UPDATE wake_outbox SET state='sending',due=?,attempts=attempts+1
    WHERE nonce=(SELECT w.nonce ${valid} AND w.route_key NOT LIKE 'remote-%' AND w.state IN ('pending','sending')
      AND (? IS NULL OR (a.id=? AND w.route_key=?)) AND w.due<=? AND w.attempts<5 ORDER BY e.seq LIMIT 1) RETURNING nonce,attempts`)
    .get(now+60000,now-900000,scope?1:null,scope?.account??null,scope?.key??null,now);
  if(!item)return false;
  let error=null,delay=0;
  try { await send('WXBR-DOT-WAKE '+item.nonce); }
  catch(e){delay=e.retryAfter*1000||0;error=/^[a-z_]{1,48}$/.test(e.code??"")?e.code:Number.isInteger(e.status)?'HTTP_'+e.status:'send_failed';}
  db.prepare("UPDATE wake_outbox SET state=?,due=?,error=? WHERE nonce=? AND state='sending' AND attempts=?")
    .run(!error?'sent':item.attempts>=5?'failed':'pending',now+(!error&&scope?(scope.claimWaitMs??60000):Math.max(delay,5000*2**item.attempts)),error,item.nonce,item.attempts);
  return true;
}

// Requires a local Gmail OAuth grant independent of any ChatGPT connector.
export function gmailSender(address,oauth,request=fetch){
  if(!/^[a-z0-9._+-]+@gmail\.com$/i.test(address))throw Error('invalid Gmail address');
  const post=async(url,headers,body)=>{
    const r=await request(url,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(12000)});
    if(!r.ok)throw Object.assign(Error('gmail'),{status:r.status});
    return r.json();
  };
  return async subject=>{
    if(!/^WXBR-DOT-WAKE [0-9a-f]{32}$/.test(subject))throw Error('invalid subject');
    const {access_token}=await post('https://oauth2.googleapis.com/token',{},
      new URLSearchParams({client_id:oauth.client_id,client_secret:oauth.client_secret,
        refresh_token:oauth.refresh_token,grant_type:'refresh_token'}));
    if(!access_token)throw Error('missing access token');
    const raw=Buffer.from('From: '+address+'\r\nTo: '+address+'\r\nSubject: '+subject+'\r\n\r\n').toString('base64url');
    const result=await post('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {authorization:'Bearer '+access_token,'content-type':'application/json'},JSON.stringify({raw}));
    if(!result.id)throw Error('no receipt');
  };
}

export function startWake(db,send){
  let busy=false;
  const timer=setInterval(async()=>{
    if(busy)return;
    busy=true;
    try{await dispatch(db,send);}catch{console.error('wake_dispatch_unavailable');}
    finally{busy=false;}
  },2500);
  timer.unref();
  return ()=>clearInterval(timer);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,action,dir,account,key,nonce]=process.argv;
  if(!dir || !account || !key)throw Error('expected action, profile, account and window ID');
  const db=new DatabaseSync(join(dir,'channel.sqlite'));
  try{
    db.exec('PRAGMA busy_timeout=3000');
    if(action==='claim')console.log(JSON.stringify(claim(db,nonce,account,key)??null));
    else if(action==='enable'){
      db.exec('BEGIN IMMEDIATE');
      installWake(db);
      const n=enableWake(db,account,key);
      db.exec('COMMIT');
      console.log({enabled:n});
    }else throw Error('unknown action');
  }finally{db.close();}
}
