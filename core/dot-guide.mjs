import {createHash, randomBytes} from 'node:crypto';
import {registerHost,resolveHost,setPaused,isPaused} from './dot-hosts.mjs';
import {installWake} from './dot-wake.mjs';
import {managePersonalAssistant,roomAssistantName} from './room-state.mjs';

// Never apply an ordinal against a newly sorted list. Each choice is bound to
// the original conversation, account generation and snapshot, and consumed once.
export function guide(db,base,identity,request){
  const fresh=!!(identity&&base.remote&&!base.directEpoch);
  if(!base.direct||base.enabled||base.channelEnabled||(!base.directEpoch&&!fresh))throw Error('direct_disabled');
  let {account,directEpoch:epoch}=base;
  const {host,conversation,secret}=identity??{};
  const scope=createHash('sha256').update(JSON.stringify([base.remote?null:account,base.remote?null:epoch,base.key,host,conversation,secret])).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try{
    const result=step();
    db.exec('COMMIT');
    return result;
  }catch(e){db.exec('ROLLBACK');throw e;}

  function step(){
    const actor=!fresh&&db.prepare('SELECT id,epoch FROM accounts WHERE id=? AND epoch=? AND active=1').get(account,epoch);
    if(!actor&&!fresh)throw Error('inactive_account');
    const nick=!fresh&&db.prepare('SELECT preferred_name FROM chat_preferences WHERE epoch=?').get(epoch)?.preferred_name;
    const display=nick?nick+'（'+account+'）':account;
    let cfg=base;
    if(identity){
      if(!/^[a-z][a-z0-9_-]{0,47}$/.test(host)||!/^[A-Za-z0-9_.:-]{4,160}$/.test(conversation)||!/^[a-f0-9]{64}$/.test(secret))throw Error('invalid_host_identity');
      cfg=db.prepare("SELECT 1 FROM sqlite_master WHERE name='dot_hosts'").get() &&
        db.prepare('SELECT 1 FROM dot_hosts WHERE host=? OR conversation_hash=?').get(host,createHash('sha256').update(conversation).digest('hex'))
        ?resolveHost(db,base,host,conversation,secret):null;
    }
    const paused=cfg&&isPaused(db,cfg);
    if(cfg&&!paused&&!db.prepare(`SELECT 1 FROM wake_routes JOIN retained_personal_routes USING(epoch,route_key)
      JOIN personal_routes USING(route_key) WHERE epoch=? AND route_key=? AND account_id=?
      AND route_key NOT IN (SELECT route_key FROM stopped_routes)`).get(epoch,cfg.key,account))throw Error('inactive_route');
    db.exec('CREATE TABLE IF NOT EXISTS dot_guide(scope TEXT PRIMARY KEY,step TEXT,expires INTEGER,data TEXT)');
    db.prepare('DELETE FROM dot_guide WHERE expires<=?').run(Date.now());
    const finish=(state,message,extra={})=>({state,message,...extra});
    const stale=()=>finish('expired','选择已过期或线路有变化，请重新开始。');
    const ask=(message,options)=>{
      const step=randomBytes(16).toString('hex');
      const snapshot={key:cfg?.key??null,paused:cfg?isPaused(db,cfg):null,options};
      db.prepare('INSERT OR REPLACE INTO dot_guide VALUES(?,?,?,?)').run(scope,step,Date.now()+300000,JSON.stringify(snapshot));
      return {state:'choose',step,message,choices:[...options.map(o=>o.label),'取消']};
    };
    const listening=()=>!!db.prepare("SELECT 1 FROM waiting_windows WHERE host='local' AND epoch=? AND route_key=? AND expires_at>?").get(epoch,cfg.key,Date.now());
    const ready=()=>listening()?{listener:'keep'}:{listener:'start'};
    const rooms=()=>db.prepare(`SELECT r.room_id,r.name,r.owner_account_id,m.joined_at FROM rooms r
      JOIN room_members m USING(room_id) WHERE m.account_id=? ORDER BY r.name,r.room_id`).all(account);
    const registered=r=>db.prepare('SELECT name,approved FROM room_personal_assistants WHERE room_id=? AND account_id=? AND route_key=?').get(r.room_id,account,cfg.key);
    const groups=()=>{
      const options=rooms().map(r=>{
        const member=registered(r);
        return {action:'room',room:r,label:r.name+(member?'（@'+member.name+(member.approved?' 已加入':' 待审批')+'）':'')};
      });
      const result=options.length?ask('要让「'+cfg.label+'」参加哪个已有群？',options):finish('empty','这个微信账号还没有加入群聊。');
      return {...result,...ready()};
    };
    const accounts=option=>{
      const options=db.prepare(`SELECT id,epoch,preferred_name FROM accounts LEFT JOIN chat_preferences USING(epoch)
        WHERE active=1 ORDER BY id`).all().map(a=>({...option,action:'join',account:a.id,epoch:a.epoch,
        label:a.preferred_name?a.preferred_name+'（'+a.id+'）':a.id}));
      return options.length?ask('使用哪个已配对的微信账号？',options):finish('pair','请先在原电脑用微信桥配对微信，完成后再说「加入微信」。');
    };
    let pick;
    if(request.step){
      const row=db.prepare('SELECT data FROM dot_guide WHERE scope=? AND step=?').get(scope,request.step);
      if(!row)return stale();
      const snap=JSON.parse(row.data);
      if(snap.key!==(cfg?.key??null)||snap.paused!==paused)return stale();
      if(!Number.isSafeInteger(request.choice)||request.choice<1||request.choice>snap.options.length+1)return finish('invalid','请按刚才的选项回复编号。');
      pick=snap.options[request.choice-1];
    }
    db.prepare('DELETE FROM dot_guide WHERE scope=?').run(scope);
    if(request.step&&!pick)return finish('cancelled','已取消。');
    if(!pick){
      const intent=request.intent;
      if(!['join','exit','groups'].includes(intent))throw Error('invalid_intent');
      if(intent==='exit'){
        if(!cfg||paused)return finish('inactive','当前对话没有接收微信消息。');
        return ask('暂停「'+cfg.label+'」的微信收发？保留原线路和群内身份。',[{action:'exit',label:'确认退出'}]);
      }
      if(cfg&&!paused){
        if(intent==='groups')return groups();
        return finish('bound','已登记「'+cfg.label+'」。',ready());
      }
      const label=cfg?.label||request.label;
      if(!label||label.length>48||label.trim()!==label||/[\p{C}]/u.test(label))return finish('missing_title','请先为当前对话设置一个简短名称。');
      const option={action:'join',title:label,label:display,groups:intent==='groups'};
      if(fresh&&intent==='groups')return accounts(option);
      if(cfg||intent==='groups')return ask('使用以下微信账号'+(cfg?'恢复':'接入')+'「'+label+'」'+(option.groups?'并选择已有群':'')+'？',[option]);
      return ask('你想怎样使用「'+label+'」？',[{action:'account',title:label,label:'个人聊天'},{action:'account',title:label,label:'参加已有群聊',groups:true}]);
    }
    if(pick.action==='account'&&fresh)return accounts(pick);
    if(pick.action==='account')return ask('使用哪个已授权的微信账号？',[{...pick,action:'join',label:display}]);
    if(pick.action==='exit'){
      if(db.prepare('SELECT 1 FROM active_windows WHERE epoch=? AND route_key=?').get(epoch,cfg.key))
        return ask('微信正选中这条线路。请先在微信发「线路」并选择另一条，再确认退出。',[pick]);
      setPaused(db,cfg,true,{nested:true});
      return finish('paused','已退出「'+cfg.label+'」。以后说「加入微信」即可恢复。',{listener:'stop'});
    }
    if(pick.action==='join'){
      if(fresh){
        account=pick.account;epoch=pick.epoch;
        if(!db.prepare('SELECT 1 FROM accounts WHERE active=1 AND id=? AND epoch=?').get(account,epoch))return stale();
        base={remote:true,direct:true,account,directEpoch:epoch};
        installWake(db);
      }
      if(cfg)setPaused(db,cfg,false,{nested:true});
      else cfg=registerHost(db,base,host,conversation,secret,pick.title,{nested:true});
      return pick.groups?groups():finish('bound','已登记「'+cfg.label+'」。',ready());
    }
    const room=rooms().find(r=>r.room_id===pick.room.room_id);
    if(!room||JSON.stringify(room)!==JSON.stringify(pick.room))return stale();
    const report=m=>finish(m.approved?'joined':'pending','「'+room.name+'」@'+m.name+(m.approved?' 已加入。':' 已申请，等待群主批准。'),ready());
    const prior=registered(room);
    if(prior)return report(prior);
    const used=new Set(db.prepare('SELECT name FROM room_assistants WHERE room_id=? UNION SELECT name FROM room_personal_assistants WHERE room_id=?').all(room.room_id,room.room_id).map(r=>r.name.toLowerCase()));
    if(pick.action==='room'){
      const stem=Array.from(cfg.label.split('·').at(-1).replace(/[^\p{L}\p{M}\p{N}_-]/gu,'')).slice(0,18).join('')||'Dot';
      const names=new Set();
      for(const n of [stem,'Dot',stem+'助手',...Array.from({length:used.size+4},(_,i)=>stem+(i+2))]){
        if(!used.has(n.toLowerCase())&&roomAssistantName.test(n)&&!['小桥','xiaoqiao'].includes(n.toLowerCase()))names.add(n);
        if(names.size===3)break;
      }
      return ask('在「'+room.name+'」用哪个昵称？被点名时，群问题和近期群聊记录会进入这段对话，回答公开到群里。选择即'+(room.owner_account_id===account?'登记。':'申请，需群主批准。'),[...names].map(name=>({action:'apply',room,name,label:'@'+name})));
    }
    if(pick.action!=='apply')throw Error('invalid_step');
    const result=managePersonalAssistant(db,room,actor,{action:'register_personal_assistant',name:pick.name,route_key:cfg.key});
    if(!result.ok)return finish('conflict','登记条件已变化，请重新选群。');
    return report(registered(room));
  }
}
