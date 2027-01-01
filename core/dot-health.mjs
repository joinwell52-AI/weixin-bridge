import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync} from 'node:fs';

export async function inspectListeners(db,dir,send,now=Date.now()){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='wake_routes'").get())return;
  const file=join(dir,'dot-slack.json');
  let main;
  if(existsSync(file)){
    const c=JSON.parse(readFileSync(file,'utf8'));
    if(c.direct&&!c.enabled&&!c.channelEnabled)main=c;
  }
  const registered=db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_hosts'").get();
  const routes=db.prepare(`SELECT a.id,a.conversation,a.epoch,r.route_key,r.label,w.expires_at
    FROM wake_routes r0 JOIN retained_personal_routes t USING(epoch,route_key)
    JOIN accounts a ON a.epoch=r0.epoch AND a.active=1
    JOIN personal_routes p ON p.route_key=r0.route_key AND p.account_id=a.id
    JOIN chat_routes r ON r.epoch=a.epoch AND r.route_key=p.route_key AND r.host='local'
    LEFT JOIN waiting_windows w ON w.epoch=a.epoch AND w.route_key=r.route_key AND w.host='local'
    WHERE NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`).all();
  const one=db.prepare('SELECT 1 FROM wake_routes WHERE epoch=? AND route_key=?');
  for(const r of routes){
    const primary=main?.directEpoch===r.epoch&&main?.account===r.id&&main?.key===r.route_key;
    if(!primary&&!(registered&&db.prepare("SELECT 1 FROM dot_hosts WHERE route_key=? AND account=? AND epoch=? AND (route_key LIKE 'dot-%' OR host GLOB 'session-*')").get(r.route_key,r.id,r.epoch)))continue;
    const args=[r.epoch,r.route_key];
    if(!one.get(...args))continue;
    db.exec(`CREATE TABLE IF NOT EXISTS dot_health(epoch TEXT,route_key TEXT,since INTEGER,request TEXT,retry INTEGER,sent INTEGER,PRIMARY KEY(epoch,route_key));
      CREATE TRIGGER IF NOT EXISTS dot_health_clear AFTER DELETE ON wake_routes BEGIN
        DELETE FROM dot_health WHERE epoch=OLD.epoch AND route_key=OLD.route_key;
      END`);
    const prev=db.prepare('SELECT * FROM dot_health WHERE epoch=? AND route_key=?').get(...args);
    if(r.expires_at>now){
      if(prev)db.prepare('DELETE FROM dot_health WHERE epoch=? AND route_key=?').run(...args);
      continue;
    }
    // A missing wait during answer generation is normal. Allow a grace period.
    if(!prev){
      db.prepare('INSERT OR IGNORE INTO dot_health VALUES(?,?,?,?,0,0)').run(...args,now,'dot-offline-'+randomUUID());
      continue;
    }
    if(prev.sent||now-prev.since<90000||prev.retry>now)continue;
    if(!db.prepare(`UPDATE dot_health SET retry=? WHERE request=? AND sent=0 AND retry<=?
      AND NOT EXISTS(SELECT 1 FROM waiting_windows WHERE host='local' AND epoch=? AND route_key=? AND expires_at>?)`)
      .run(now+60000,prev.request,now,...args,now).changes)continue;
    try{
      const result=await send({account_id:r.id,conversation_id:r.conversation,request_id:prev.request,
        notification_type:'alert',content:{type:'text',text:'【Dot 监听提醒】「'+r.label+'」连续 90 秒未检测到监听。请回原 Dot 对话检查电脑连接并恢复监听，已发过的问题请先查回执。'}});
      if(result?.delivery_id)db.prepare('UPDATE dot_health SET sent=1 WHERE request=?').run(prev.request);
    }catch{/* A policy refusal or a lost response never creates a second request ID. */}
  }
}

export function startHealth(db,dir,send){
  let busy=false;
  const tick=async()=>{
    if(busy)return;
    busy=true;
    try{await inspectListeners(db,dir,send);}catch{console.error('dot_health_unavailable');}finally{busy=false;}
  };
  const timer=setInterval(tick,10000);
  timer.unref();
  return ()=>clearInterval(timer);
}

// Temporary companion for updating an already running bridge without replacing it.
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,dir,id]=process.argv;
  if(!/^[1-9]\d*$/.test(id))throw Error('missing_service_pid');
  const db=new DatabaseSync(join(dir,'channel.sqlite'));
  db.exec('PRAGMA busy_timeout=2000');
  const stop=startHealth(db,dir,async args=>{
    const {readDefaultProfile}=await import('./setup.mjs');
    const {createChannelClient}=await import('./http.mjs');
    const env=readDefaultProfile({WX_MCP_DATA_DIR:dir});
    return createChannelClient({port:env.WX_MCP_PORT,secret:env.WX_MCP_TOKEN})('weixin_send_message',args);
  });
  const owner=setInterval(()=>{try{process.kill(Number(id),0);}catch{clearInterval(owner);stop();db.close();}},3000);
}
