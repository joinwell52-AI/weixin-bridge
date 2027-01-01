import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {dispatch} from './dot-wake.mjs';
import {slackSender} from './dot-slack.mjs';

const dir=process.argv[2]||join(process.env.LOCALAPPDATA,'Weixin-Bridge');
const file=join(dir,'dot-slack.json');
const config=()=>JSON.parse(readFileSync(file,'utf8'));
async function run(){
  const cfg=config();
  const token=process.env.WXBR_SLACK_USER_TOKEN;
  delete process.env.WXBR_SLACK_USER_TOKEN;
  if(!token)throw Error('missing_user_oauth');
  const db=new DatabaseSync(join(dir,'channel.sqlite'));
  try{
    db.exec('PRAGMA busy_timeout=3000');
    const active=db.prepare(`SELECT r.epoch FROM retained_personal_routes r JOIN accounts a USING(epoch)
      JOIN personal_routes p ON p.route_key=r.route_key AND p.account_id=a.id
      WHERE a.active=1 AND a.id=? AND r.route_key=? AND NOT EXISTS(SELECT 1 FROM stopped_routes WHERE route_key=r.route_key)`);
    const epoch=active.get(cfg.account,cfg.key)?.epoch;
    if(!epoch)throw Error('missing_route');
    if(!cfg.enabled){
      const probe=randomBytes(16).toString('hex');
      const expiresAt=Date.now()+900000;
      writeFileSync(join(dir,'dot-wake-probe.json'),JSON.stringify({kind:'probe',nonce:probe,expiresAt}));
      const {user,ts}=await slackSender({...cfg,token})('WXBR-DOT-WAKE '+probe);
      Object.assign(cfg,{probe,user,ts});
      writeFileSync(file,JSON.stringify(cfg));
      console.log('Slack 已受理测试编号',probe,'等待核对 Dot 回复。');
      while(!config().enabled){
        if(config().probe!==probe||Date.now()>=expiresAt)throw Error('probe_expired');
        await wait(2000);
      }
    }
    if(!cfg.user)throw Error('missing_user');
    const sender=slackSender({...cfg,token});
    console.log('正在监听原 Dot 线路。按 Ctrl+C 停止。');
    for(;;){
      const current=config();
      if(!current.enabled||['account','key','team','dm','user','probe'].some(k=>current[k]!==cfg[k])||
        active.get(cfg.account,cfg.key)?.epoch!==epoch)break;
      await dispatch(db,sender,Date.now(),cfg);
      await wait(2000);
    }
  }finally{db.close();}
}
run().catch(e=>{
  const reason=e.code||e.message;
  console.error(/^[a-z_]{1,48}$/.test(reason)?reason:'dot_listener_error');
  process.exitCode=1;
});
