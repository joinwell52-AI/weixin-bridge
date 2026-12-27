import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const hash=value=>createHash('sha256').update(value).digest('hex');
const phases={received:'已接收',preflight:'连接检查',dispatch:'提交中',queued:'已入队',started:'执行中',
  completed:'已完成',retry:'提交前重试',verifying:'核对原任务',not_submitted:'未提交',unconfirmed:'结果未知',
  failed:'任务异常',delivery_error:'回传异常'};
const states={queued:'待发送',sending:'发送中',accepted:'平台已受理',unknown:'发送结果未知',failed:'发送失败',expired:'已过期'};

export function queueDiagnostics(directory,{route='',since=0,until=Date.now()}={}) {
  if(!Number.isSafeInteger(since)||!Number.isSafeInteger(until)||since>until||since<0||
      typeof route!=='string'||(route&&!/^[a-f0-9]{12}$/.test(route)))throw Error('invalid_filter');
  const result={routes:[],rows:[]};
  const path=join(directory,'channel.sqlite');
  if(!existsSync(path))return result;
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='codex_queue_routes'").get())return result;
    for(const r of db.prepare(`SELECT q.epoch,q.route_key FROM codex_queue_routes q
      JOIN accounts a ON a.id=q.account_id AND a.epoch=q.epoch AND a.active=1
      JOIN personal_routes p ON p.route_key=q.route_key AND p.account_id=q.account_id`).all()){
      const key=hash(JSON.stringify([r.epoch,r.route_key])),line=key.slice(0,12);
      result.routes.push(line);
      const file=join(directory,'queue-'+key+'.sqlite');
      if((route && line!==route)||!existsSync(file))continue;
      const queue=new DatabaseSync(file,{readOnly:true});
      try{
        const items=queue.prepare(`SELECT id,json_extract(data,'$.trace') trace,
          json_extract(data,'$.deliveries') receipts FROM records WHERE category='message'
          AND json_extract(data,'$.trace.at') BETWEEN ? AND ? ORDER BY json_extract(data,'$.trace.at') DESC LIMIT 100`);
        for(const row of items.all(since,until)){
          const tr=JSON.parse(row.trace);
          const deliveries=JSON.parse(row.receipts??'[]').map(d=>{
            const state=db.prepare('SELECT state FROM deliveries WHERE delivery_id=? AND epoch=? AND reply=?').get(d.id,r.epoch,row.id)?.state??d.state;
            return (d.id?.match(/^[a-f0-9]{8}/)?.[0]??'')+' '+(Object.hasOwn(states,state)?states[state]:'未知');
          });
          result.rows.push({line,event:hash(row.id).slice(0,12),at:tr.at,ms:tr.ms??0,
            phase:Object.hasOwn(phases,tr.phase)?phases[tr.phase]:'未知',
            submitted:tr.submitted==='yes'?'是':tr.submitted==='no'?'否':'未知',
            queued:tr.queued===true,completed:tr.completed===true,retries:tr.retries??0,
            error:/^(?:host_|codex_)[a-z_]{1,42}$|^(ETIMEDOUT|EPIPE)$/.test(tr.error)?tr.error:'',deliveries});
        }
      }finally{queue.close()}
    }
  }finally{db.close()}
  result.rows.sort((a,b)=>b.at-a.at);
  result.rows=result.rows.slice(0,100);
  return result;
}
