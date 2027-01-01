import {randomUUID,randomBytes} from 'node:crypto';
import {enqueueDotMention} from './dot-slack.mjs';

export const reportSchema=`
 CREATE TABLE IF NOT EXISTS report_choices(
   epoch TEXT PRIMARY KEY,room_id TEXT,request TEXT,expires INTEGER,choice TEXT);
 CREATE TRIGGER IF NOT EXISTS clear_report_choice_switch AFTER UPDATE OF route_key ON active_windows
 WHEN OLD.route_key<>NEW.route_key BEGIN
   DELETE FROM report_choices WHERE epoch=OLD.epoch;
 END;
 CREATE TRIGGER IF NOT EXISTS clear_report_choice_enter AFTER INSERT ON active_windows BEGIN
   DELETE FROM report_choices WHERE epoch=NEW.epoch;
 END;
 CREATE TABLE IF NOT EXISTS report_grants(
   auth TEXT PRIMARY KEY, epoch TEXT NOT NULL, version TEXT NOT NULL, review INTEGER NOT NULL,
   files INTEGER NOT NULL, daily TEXT NOT NULL, last_day TEXT);
 CREATE TABLE IF NOT EXISTS work_reports(
   code TEXT PRIMARY KEY, auth TEXT NOT NULL, version TEXT NOT NULL, origin TEXT NOT NULL,
   event TEXT UNIQUE NOT NULL, period TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL,
   summary TEXT, published INTEGER, UNIQUE(auth,origin));
 CREATE INDEX IF NOT EXISTS report_by_auth ON work_reports(auth,published);
 CREATE TABLE IF NOT EXISTS report_delivery(delivery TEXT,auth TEXT,version TEXT,PRIMARY KEY(delivery,auth));
 CREATE TRIGGER IF NOT EXISTS report_forget AFTER DELETE ON room_personal_assistants BEGIN
   DELETE FROM report_grants WHERE auth=OLD.authorization_id;
   DELETE FROM work_reports WHERE auth=OLD.authorization_id;
 END;
 CREATE TRIGGER IF NOT EXISTS report_leave AFTER DELETE ON room_members BEGIN
   DELETE FROM report_choices WHERE room_id=OLD.room_id AND epoch IN (SELECT epoch FROM accounts WHERE id=OLD.account_id);
   DELETE FROM report_grants WHERE auth IN (SELECT authorization_id FROM room_personal_assistants
    WHERE account_id=OLD.account_id AND room_id=OLD.room_id);
 END;
 CREATE TRIGGER IF NOT EXISTS report_cancel AFTER DELETE ON report_grants BEGIN
   DELETE FROM work_reports WHERE auth=OLD.auth;
   UPDATE deliveries SET state='expired' WHERE state='queued' AND delivery_id IN
    (SELECT delivery FROM report_delivery WHERE auth=OLD.auth);
   DELETE FROM report_delivery WHERE auth=OLD.auth;
 END;
 CREATE TRIGGER IF NOT EXISTS report_cleanup AFTER DELETE ON deliveries BEGIN
   DELETE FROM report_delivery WHERE delivery=OLD.delivery_id;
 END;`;

const eligible=` FROM room_personal_assistants p JOIN accounts a ON a.id=p.account_id AND a.active=1
 JOIN room_members m ON m.room_id=p.room_id AND m.account_id=p.account_id
 JOIN personal_route_chat_ids c ON c.account_id=p.account_id AND c.route_key=p.route_key
 JOIN report_grants g ON g.auth=p.authorization_id AND g.epoch=a.epoch
 WHERE p.approved=1 AND NOT EXISTS(SELECT 1 FROM stopped_routes s WHERE s.route_key=p.route_key)`;
export function configureReport(db,room,actor,{authorization_id:auth,enabled,review=true,files=false,daily=''}){
  if(typeof auth!=='string'||![enabled,review,files].every(x=>typeof x==='boolean')||
    typeof daily!=='string'||(daily&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(daily)))return {ok:false,code:'invalid_arguments'};
  db.exec('SAVEPOINT report_settings');
  try{
    const own=db.prepare(`SELECT 1 FROM room_personal_assistants p JOIN room_members m USING(room_id,account_id)
      JOIN accounts a ON a.id=p.account_id AND a.active=1
      WHERE p.authorization_id=? AND p.approved=1 AND p.account_id=? AND p.room_id=? AND a.epoch=?`).get(auth,actor.id,room.room_id,actor.epoch);
    if(!own){db.exec('RELEASE report_settings');return {ok:false,code:'not_owner'};}
    const old=db.prepare('SELECT * FROM report_grants WHERE auth=?').get(auth);
    if(!enabled||!old||old.epoch!==actor.epoch||old.review!==+review||old.files!==+files||old.daily!==daily){
      db.prepare('DELETE FROM report_grants WHERE auth=?').run(auth);
      if(enabled)db.prepare('INSERT INTO report_grants VALUES(?,?,?,?,?,?,NULL)').run(auth,actor.epoch,randomUUID(),+review,+files,daily);
    }
    db.exec('RELEASE report_settings');
    return {ok:true};
  }catch(e){db.exec('ROLLBACK TO report_settings; RELEASE report_settings');throw e;}
}

const ask=/^[@＠]\s*([\p{L}\p{M}\p{N}_-]+)[\s,，：:]+(?:汇报(?:一下)?|汇报\s*(今天|今日|本周)?(?:的)?工作(?:进展)?|(?:(今天|今日|本周)的?)?工作汇报)[。！!？?]?$/iu;
const digest=/^(?:[@＠]\s*小桥[\s,，：:]+)?汇总(今天|今日|本周)?(?:的)?工作[。！!？?]?$/u;
const pref=/^(开启|关闭)汇报\s*[@＠]?([^\s]+)$/u;
const decision=/^(发布|取消)汇报\s+([a-f0-9]{10})$/iu;
export function reportCommand(text,inRoom){
  return decision.test(text)||pref.test(text)||text==='我的汇报'||(inRoom&&(ask.test(text)||digest.test(text)));
}
export function reportPrompt(period){
  return '请仅依据本线路已有工作进展，整理'+period+'可对群成员公开的工作摘要，按完成事项、实际成果、问题、下一步列出，限300字。没有可靠进展就明确说暂无。不要列出个人聊天原文、姓名、联系方式、路径、链接、凭据或私有文件。禁止调用工具、执行任务或发送消息。仅返回摘要。';
}
function dayStart(now,period){
  const d=new Date(now);d.setHours(0,0,0,0);
  if(period==='本周')d.setDate(d.getDate()-(d.getDay()+6)%7);
  return d.getTime();
}

export function createReports({db,account,get,run,list,roomById,roomByRouteKey,roomPeers,isRoomMember,queueSystemText,markRoomDelivery,storeRoomMessage,wakeDelivery,changes,fail}){
  const allowed=(id)=>list('SELECT p.*,g.*,a.epoch '+eligible+' AND p.room_id=? ORDER BY p.rowid',id);
  function start(room,p,origin,period,now){
    const id=randomUUID(),code=randomBytes(5).toString('hex');
    if(get("SELECT 1 FROM work_reports WHERE auth=? AND state IN ('waiting','review') AND created>? AND period=?",p.auth,now-1800000,period))return false;
    run("INSERT INTO work_reports VALUES (?,?,?,?,?,?,?,'waiting',NULL,NULL)",code,p.auth,p.version,origin,id,period,now);
    const actor=account(p.account_id);
    const content={type:'text',text:reportPrompt(period),time_ms:now,route_key:p.route_key,room_id:room.room_id,
      room_name:room.name,room_assistants:[p.name],room_mentions:[p.name],
      delegated_room:{authorization:p.auth,original_event_id:origin,report:code}};
    run('INSERT INTO events(id,epoch,upstream_id,content,token) VALUES(?,?,?,?,?)',id,p.epoch,'work-report-'+id,JSON.stringify(content),'');
    enqueueDotMention(db,actor,p,id);
    queueMicrotask(()=>changes.emit('account:'+actor.id));
    return true;
  }
  function post(room,id,text,grants,sender='小桥'){
    let first;
    for(const peer of roomPeers(room,'')){
      const key='report-'+id+'-'+peer.id;
      if(!queueSystemText(peer,key,text))continue;
      markRoomDelivery(room.room_id,peer,key,sender);
      const d=get("SELECT delivery_id FROM deliveries WHERE epoch=? AND request_id=? AND host='$binding'",peer.epoch,key);
      for(const g of grants)run('INSERT OR IGNORE INTO report_delivery VALUES(?,?,?)',d.delivery_id,g.auth,g.version);
      first??=d.delivery_id;
      wakeDelivery(peer.id);
    }
    if(!first)fail('no_room_recipient');
    storeRoomMessage(room.room_id,id,sender,text);
    return first;
  }
  function publish(room,p,job,now){
    if(!run("UPDATE work_reports SET state='published',published=? WHERE code=? AND state='review' AND version=?",now,job.code,p.version).changes)fail('not_found');
    return post(room,job.event,'【'+room.name+' · '+p.name+' · '+job.period+'工作汇报】\n'+job.summary,[p],p.name);
  }
  function draft(row,room,turn,reply,text){
    const code=turn.delegated_room.report;
    const job=get("SELECT * FROM work_reports WHERE code=? AND event=? AND auth=? AND state='waiting' AND created>?",code,reply,turn.delegated_room.authorization,Date.now()-1800000);
    const p=job&&allowed(room.room_id).find(x=>x.auth===job.auth&&x.version===job.version&&x.epoch===row.epoch);
    if(!p)fail('not_found');
    const summary=text.trim().slice(0,1000);
    run("UPDATE work_reports SET summary=?,state='review' WHERE code=?",summary,code);
    const risk=/(?:https?:\/\/|[a-z]:[\\/]|\/(?:Users|home|root)\/|[\w.+-]+@[\w.-]+\.|(?:secret|password|token|密码|密钥)\s*[:=]|\d{11})/iu.test(text);
    if(!p.review&&!risk&&text.length<=1000)return publish(room,p,{...job,summary},Date.now());
    const key='review-'+code;
    if(!queueSystemText(row,key,'【仅本人 · '+room.name+' · @'+p.name+'】\n'+summary+'\n确认公开请发「发布汇报 '+code+'」，放弃发「取消汇报 '+code+'」。申请后30分钟内有效。'))fail('delivery_failed');
    const d=get("SELECT delivery_id FROM deliveries WHERE epoch=? AND request_id=? AND host='$binding'",row.epoch,key);
    // Publish only the exact text that survived the owner's link policy.
    const displayed=JSON.parse(get('SELECT body FROM deliveries WHERE delivery_id=?',d.delivery_id).body).text;
    if(!displayed.includes(summary))run('UPDATE work_reports SET summary=? WHERE code=?',displayed.split('\n').slice(1,-1).join('\n'),code);
    run('INSERT INTO report_delivery VALUES(?,?,?)',d.delivery_id,p.auth,p.version);
    wakeDelivery(row.id);
    return d.delivery_id;
  }
  function scope(room,name,period){
    const everyone=/^(所有|all)$/iu.test(name);
    const members=list('SELECT name,account_id,authorization_id,route_key FROM room_personal_assistants WHERE room_id=? AND approved=1 ORDER BY rowid',room.room_id)
      .filter(p=>everyone||p.name.toLowerCase()===name.toLowerCase());
    const targets=allowed(room.room_id).filter(p=>members.some(m=>p.auth===m.authorization_id));
    return {name,period,everyone,members,versions:targets.map(p=>p.version)};
  }
  function selection(row,room,text,now=Date.now()){
    if(!/^(1|2|取消汇报|取消选择)$/u.test(text))return;
    const saved=get('SELECT * FROM report_choices WHERE epoch=? AND room_id=?',row.epoch,room.room_id);
    if(!saved)return;
    if(text.startsWith('取消'))return {notice:'已取消选择。'};
    const c=JSON.parse(saved.choice);
    if(saved.expires<=now||!get("SELECT 1 FROM deliveries WHERE epoch=? AND request_id=? AND state='accepted'",row.epoch,'command-'+saved.request)
      ||JSON.stringify(scope(room,c.name,c.period))!==saved.choice)
      return {notice:'选择已失效，请重新点名发起汇报。'};
    if(text==='1')return {group:'@'+(c.everyone?'所有':c.members[0].name)+' 请只汇报'+c.period+'在本群参与的工作、成果和待办。仅依据本群公开记录，不引用个人对话。'};
    return c;
  }
  function handle(row,id,text,now=Date.now()){
    const match=decision.exec(text);
    if(match){
      const job=get("SELECT * FROM work_reports WHERE code=? AND state='review' AND created>?",match[2].toLowerCase(),now-1800000);
      const grant=job&&get('SELECT p.room_id '+eligible+' AND g.auth=? AND g.version=? AND a.epoch=?',job.auth,job.version,row.epoch);
      if(!grant)return '未找到本人有效的待审核汇报。';
      const room=roomById(grant.room_id);
      if(match[1]==='取消'){run('DELETE FROM work_reports WHERE code=?',job.code);return '已取消，未公开。';}
      publish(room,allowed(room.room_id).find(p=>p.auth===job.auth),job,now);
      return '已提交到「'+room.name+'」，请查看群聊。';
    }
    const focus=get('SELECT route_key FROM active_windows WHERE epoch=?',row.epoch);
    const room=focus&&roomByRouteKey(focus.route_key);
    if(!room||!isRoomMember(room.room_id,row.id))return '请先切换到目标群聊。';
    const rid=room.room_id;
    const m=pref.exec(text);
    if(m){
      const p=get('SELECT * FROM room_personal_assistants WHERE room_id=? AND name=? AND account_id=? AND approved=1',rid,m[2],row.id);
      if(!p)return '只能设置自己已获准加入该群的助手。';
      const enabled=m[1]==='开启';
      if(enabled&&get('SELECT 1 FROM report_grants WHERE auth=? AND epoch=?',p.authorization_id,row.epoch))return '已开启。请在工作台「成员与群聊」管理权限。';
      const result=configureReport(db,room,row,{authorization_id:p.authorization_id,enabled});
      return !result.ok?'权限已变化，请重新选择。':enabled?'已开启「'+room.name+'」@'+p.name+' 的工作汇报。仅本人审核后公开，定时和成果文件默认关闭。':'已关闭汇报并清除该授权下的待办。';
    }
    const all=allowed(rid);
    if(text==='我的汇报'){
      const jobs=list(`SELECT p.name,j.code,j.state,j.period FROM work_reports j JOIN report_grants g ON j.version=g.version
        JOIN room_personal_assistants p ON p.authorization_id=j.auth WHERE p.room_id=? AND g.epoch=? AND j.state IN ('waiting','review') AND j.created>? ORDER BY j.created DESC LIMIT 15`,rid,row.epoch,now-1800000);
      return ['「'+room.name+'」我的汇报',...all.filter(p=>p.epoch===row.epoch).map(p=>'@'+p.name+(p.review?' · 本人审核':' · 自动公开')),
        ...jobs.map(j=>'@'+j.name+' '+j.period+(j.state==='review'?' · 待审核 '+j.code:' · 整理中')),'发「开启汇报 @昵称」或「关闭汇报 @昵称」'].join('\n');
    }
    const sum=digest.exec(text);
    if(sum){
      const period=sum[1]||'今天',from=dayStart(now,period);
      const reports=all.map(p=>({p,j:get("SELECT * FROM work_reports WHERE version=? AND state='published' AND published>=? ORDER BY published DESC,rowid DESC LIMIT 1",p.version,from)})).filter(x=>x.j);
      if(!reports.length)return '该群'+period+'还没有已公开的汇报。';
      const lines=reports.map(({p,j})=>'@'+p.name+'（'+j.period+'）\n'+j.summary);
      let entries=[],grants=[],part=0;
      const flush=()=>{post(room,id+'-'+(++part),'【'+room.name+' · '+period+'工作汇总】\n'+entries.join('\n\n'),grants);entries=[];grants=[];};
      for(const [i,line] of lines.entries()){
        if(entries.length&&entries.join('\n\n').length+line.length>2800)flush();
        entries.push(line);grants.push(reports[i].p);
      }
      flush();
      return '已汇总 '+reports.length+' 位助手最近公开的汇报。';
    }
    const q=ask.exec(text);
    if(q){
      const c=scope(room,q[1],q[2]||q[3]||'近期');
      run('DELETE FROM report_choices WHERE epoch=?',row.epoch);
      if(!c.members.length)return '没有匹配的已登记助手，请发「群成员」查看。';
      const first=c.members[0];
      let label=c.everyone?'各助手自己的线路':first.name+' 的个人线路';
      if(!c.everyone&&first.account_id===row.id){
        const route=get('SELECT label FROM chat_routes WHERE epoch=? AND route_key=? ORDER BY last_seen_at DESC LIMIT 1',row.epoch,first.route_key);
        if(route?.label)label=route.label.split('·').at(-1).trim()||label;
      }
      run('DELETE FROM pending_chat_ai WHERE epoch=?',row.epoch);
      run('INSERT INTO report_choices VALUES(?,?,?,?,?)',row.epoch,rid,id,now+300000,JSON.stringify(c));
      return ['【'+(c.everyone?'小桥':first.name)+'】你想看哪种工作汇报？',
        '1. 群里汇报（'+room.name+'）','2. '+label+'汇报'+(c.versions.length?(c.everyone?'（仅已授权）':''):'（未开启）'),
        '5 分钟内回复 1 或 2，或发「取消选择」。'].join('\n');
    }
    const selected=selection(row,room,text,now);
    run('DELETE FROM report_choices WHERE epoch=?',row.epoch);
    if(!selected||selected.notice)return selected?.notice||'请重新点名发起汇报。';
    const {period,versions}=selected;
    const targets=all.filter(p=>versions.includes(p.version));
    if(!targets.length)return '没有匹配的已授权助手。由线路本人在本群发送「开启汇报 @昵称」。';
    const started=targets.filter(p=>start(room,p,id,period,now));
    const lines=[];
    if(started.length){
      const who=started.length===1?'@'+started[0].name:started.length+' 位助手';
      lines.push('已通知 '+who+' 整理'+(started.length>1?'各自的':'')+period+'工作。');
      if(started.every(p=>p.review)){
        const owner=started.every(p=>p.epoch===row.epoch)?'你':started.length===1?'线路本人':'各自的线路负责人';
        lines.push('完成后将'+(started.length>1?'分别':'')+'发给'+owner+'审核，确认后再发布到群聊。');
      }else if(started.every(p=>!p.review)){
        lines.push('完成后将自动发布到群聊，需复核的内容会先发给线路本人审核。');
      }else{
        lines.push('各助手按自己的设置发布到群聊，需要审核的草稿会先发给对应的线路负责人。');
      }
    }
    const existing=targets.filter(p=>!started.includes(p));
    if(existing.length){
      const who=existing.length===1?'@'+existing[0].name:existing.length+' 位助手';
      lines.push(who+' 已有待处理的汇报，不重复申请。');
      if(existing.some(p=>p.epoch===row.epoch))lines.push('发送「我的汇报」查看进度。');
    }
    return lines.join('');
  }
  function tick(now=Date.now()){
    const d=new Date(now),day=[d.getFullYear(),d.getMonth()+1,d.getDate()].join('-');
    const clock=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
    db.exec('BEGIN IMMEDIATE');
    try{
      run('DELETE FROM report_choices WHERE expires<?',now-300000);
      run("DELETE FROM work_reports WHERE (published IS NULL AND created<=?) OR published<?",now-1800000,now-8*86400000);
      for(const p of list('SELECT p.*,g.* '+eligible+" AND g.daily=? AND coalesce(g.last_day,'')<>?",clock,day)){
        const room=roomById(p.room_id);
        if(!room)continue;
        const origin=randomUUID();
        run('INSERT INTO events(id,epoch,upstream_id,content,token) VALUES(?,?,?,?,?)',origin,p.epoch,'scheduled-report-'+origin,
          JSON.stringify({room_id:p.room_id,route_key:room.route_key,type:'text',text:'定时工作汇报',time_ms:now,bridge_command:'scheduled_report'}),'');
        start(room,p,origin,'今天',now);
        run('UPDATE report_grants SET last_day=? WHERE auth=?',day,p.auth);
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  return {handle,draft,tick,selection};
}
