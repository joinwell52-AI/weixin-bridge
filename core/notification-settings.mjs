import {sources,history,taskAction} from './task-settings.mjs';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {readDefaultProfile} from './setup.mjs';
import {loadServiceConfig} from './config.mjs';
import {createChannelClient} from './http.mjs';
import {accountSettings,defaults,accountSummary,notificationPolicy,notificationKinds,validPolicy,personalContext,quietNow} from './notifications.mjs';

function fail(userMessage){throw Object.assign(Error(userMessage),{userMessage});}

export async function notificationSettings(directory,action,input){
  const env=readDefaultProfile({WX_MCP_DATA_DIR:directory});
  const file=join(directory,'channel.sqlite');
  if(!env || !existsSync(file))fail('请先连接微信，并在个人聊天中发一条消息。');
  const {grants,port}=loadServiceConfig(env);
  const db=new DatabaseSync(file,{readOnly:['notify-list','notify-test'].includes(action)});
  let test;
  try{
    db.exec('PRAGMA busy_timeout=3000');
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='notification_policy'").get())
      fail('请先更新并重启微信桥后台。');
    if(action==='notify-defaults'){
      if(!validPolicy(input?.policy))fail('请检查全局通知类型及免打扰时间。');
      db.prepare('INSERT OR REPLACE INTO notification_defaults VALUES (1,?)').run(JSON.stringify(input.policy));
      return {message:'全局默认已保存，仅影响使用默认设置且已授权的微信账号。'};
    }
    const rows=db.prepare(`SELECT a.id,a.epoch,a.conversation,p.preferred_name FROM accounts a
      LEFT JOIN chat_preferences p USING(epoch) WHERE active=1 ORDER BY a.rowid`).all();
    const options=[];
    for(const row of rows){
      const hosts=[...grants.values()].filter(h=>(h.id==='local'||h.allowProactive)&&h.accounts.includes(row.id));
      if(!hosts.length)continue;
      const {mode,policy,custom=false}=accountSummary(db,row,hosts);
      const context=!!db.prepare(personalContext).get(row.epoch);
      const entry={id:row.id,epoch:row.epoch,name:row.preferred_name||row.id,mode,custom,context,
        media:hosts.some(h=>!!h.mediaDirectory),policy};
      entry.hosts=hosts.map(h=>h.id);
      entry.permissions=hosts.map(h=>{
        const p=notificationPolicy(db,h,row);
        return h.id+' '+(p.enabled?(p.files?'文字及附件':'文字'):'仅回复');
      });
      if(action==='notify-list'){
        const taskPolicy=accountSettings(db,row)?.policy??defaults(db);
        entry.taskFiles=!!(taskPolicy.enabled&&taskPolicy.files&&hosts.some(h=>h.id==='local'&&h.mediaDirectory));
        entry.sources=sources(db,row,hosts);
        entry.history=db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_watch'").get()?history(db,row):[];
      }
      options.push(entry);
      if(action==='notify-list'||input?.id!==row.id||input?.epoch!==row.epoch)continue;
      if(['confirm-approvals','desktop-approval-on','desktop-approval-off','queue-approval-on','queue-approval-off','notify-start','notify-stop','notify-run'].includes(action))return await taskAction(db,row,hosts,action,input,context);
      if(action==='notify-save'){
        if(typeof input.enabled!=='boolean'||typeof input.custom!=='boolean')fail('请检查通知开关。');
        const nextMode=input.enabled?(input.custom?'custom':'follow'):(input.custom?'muted':'off');
        const p=input.custom?input.policy:defaults(db);
        if(!validPolicy(p)||(input.custom&&(!p.enabled||(!entry.media&&p.files))))
          fail('请选择通知类型，检查附件权限和免打扰时段。');
        const result=db.prepare(`INSERT OR REPLACE INTO notification_accounts
          SELECT epoch,?,? FROM accounts WHERE id=? AND epoch=? AND active=1`)
          .run(nextMode,input.custom?JSON.stringify(p):'{}',row.id,row.epoch);
        if(!result.changes)fail('绑定已变化，请刷新页面。');
        return {message:'设置已保存，该微信账号的所有线路立即生效。'};
      }
      const host=hosts.find(h=>notificationPolicy(db,h,row).enabled);
      if(action!=='notify-test'||!host||!policy.enabled)fail('请先开启通知并保存。');
      if(!context)fail('请先在这个微信账号的个人线路发一条消息。');
      if(quietNow(policy))fail('当前在免打扰时段，未发送测试。');
      test={call:createChannelClient({port,secret:host.secret}),args:{
        account_id:row.id,conversation_id:row.conversation,request_id:randomUUID(),
        notification_type:notificationKinds.find(k=>policy[k]),
        content:{type:'text',text:'【微信桥 · 测试通知】这条消息来自电脑上的主动通知设置。'}}};
    }
    if(action==='notify-list')return {options,defaults:defaults(db)};
    if(!test)fail('未找到授权账号，请刷新页面。');
  }finally{db.close();}
  const {call,args}=test;
  let result=await call('weixin_send_message',args);
  for(let i=0;i<10 && ['queued','sending'].includes(result.state);i++){
    await delay(500);
    result=await call('weixin_delivery_status',{account_id:args.account_id,delivery_id:result.delivery_id});
  }
  return {state:result.state,delivery_id:result.delivery_id,message:({
    accepted:'微信平台已受理，请在手机上确认。',failed:'投递失败，请在个人线路发消息后再试。',
    unknown:'平台回执不明，请先查看微信，避免重复投递。',expired:'微信授权已过期，请重新连接。'
  })[result.state]||'消息已入队，尚未收到平台回执。'};
}
