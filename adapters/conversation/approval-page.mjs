const base=import.meta.resolve('instant-page-mcp/package.json');
const {dashboardBlock}=await import(new URL('./src/dashboard.mjs',base));
const {escape:e}=await import(new URL('./src/appearance.mjs',base));
function operationText(d,reason){
 const raw='<pre dir="ltr">'+e(d.body)+'</pre>';
 return '<details '+(reason?'':'open ')+'style="margin:12px 0;background:white;padding:14px;border-radius:12px"><summary style="cursor:pointer;color:#07584a">核对操作详情</summary><small>'+e(d.name)+' · '+e(d.cwd)+'</small>'+raw+'</details>';
}
export function reviewPage({detail:d,label,reason,code,expires},nonce,items=[]){
 const controls=nonce?'<form method="post"><input type="hidden" name="proof" value="'+e(nonce)+'"><button name="choice" value="deny">拒绝</button><button name="choice" value="allow">允许一次</button></form>':'';
 const blocks=[{kind:'section',title:'操作审批',subtitle:label}];
 const until=new Date(expires).toLocaleTimeString('zh-CN',{hour12:false});
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>即页 · 操作核对</title><style>body{font:16px/1.6 system-ui;background:#f1f6f4;color:#133e36;max-width:840px;padding:18px;margin:auto;overflow-wrap:anywhere}small,dt{display:block;color:#49685e;font-weight:400;font-size:14px}dd{margin:0 0 12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:16px;background:#152f2e;color:#f5fffb;border-radius:12px;tab-size:4;font-size:14px}section,dl{background:white;padding:18px;border-radius:12px}b{color:#006956}form{display:flex;gap:12px;margin-bottom:12px}button{flex:1;min-height:48px;background:white;border:1px solid #cfdcd7;color:#9c2a28;border-radius:12px;font:600 16px system-ui}button[value=allow]{background:#006956;color:white;border-color:#006956}</style><body><a href="'+indexPath+'">‹ 我的审批 · 待处理 '+items.length+'</a>'+blocks.map((_,i)=>dashboardBlock(blocks,i,{})).join('')+
 '<p>'+e(reason||'请先核对本次操作')+'</p><small>'+e(d.scope)+' · '+e(until)+' 到期</small>'+operationText(d,reason)+'<section>'+controls+'<small>仅对本次操作生效。超时后请在电脑处理。<br>申请编号 '+code+'</small></section>'+pendingCards(items.filter(x=>x.code!==code),true)+'</body></html>';
}

const indexPath='/workbench/profile?approval=pending';
const stamp=ms=>new Date(ms).toLocaleString('zh-CN',{hour12:false});
function pendingCards(items,other=false){
 if(!items.length)return other?'':'<article>暂无待处理的即页审批</article>';
 return (other?'<h3>其他待审批</h3>':'')+items.map(x=>
  '<a class="card" style="display:block;background:white;border-radius:14px;padding:16px;margin:10px 0;color:#07584a;text-decoration:none" href="'+e(x.path)+'"><strong>'+e(x.label)+'</strong><br>'+(x.reason?e(x.reason)+'<br>':'')+(x.retrying?'<small>微信通知未确认，可在此处理</small>':'')+'申请编号 '+e(String(x.code))+'<small>'+e(stamp(x.expires))+' 到期</small>核对操作 ›</a>').join('');
}
const labels={approved:'已允许一次',denied:'已拒绝',expired:'微信审批已过期',interrupted:'已中断',cancelled:'已取消',undelivered:'未能投递',failed:'处理失败'};
export function reviewList({items,history},receipt){

 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>我的审批</title><meta http-equiv="refresh" content="10;url=/workbench/profile?approval=pending"><style>body{font:16px/1.6 system-ui;color:#153b35;background:#f3f7f6;max-width:650px;margin:auto;padding:20px;overflow-wrap:anywhere}a{color:#006957;text-decoration:none}nav,header{display:flex;justify-content:space-between;gap:10px}h1{font-size:26px}h2{font-size:18px;margin:24px 0 8px}article,aside{background:white;padding:16px;border-radius:14px;margin:8px 0}aside{background:#d9f3e9}small{display:block;color:#546b67;font-size:14px}b{color:#006957;flex:none;font-size:14px}</style><body><nav><a href="/workbench">‹ 返回工作台</a><a href="'+indexPath+'">刷新列表</a></nav><h1>我的审批</h1>'+
 (receipt?'<aside>电脑端微信桥已收到「'+e(receipt.result)+'」 · '+e(String(receipt.code))+'<small>本次审批已结束。请在原对话查看任务结果。</small></aside>':'')+
 '<small>微信通知未到也可以在这里处理。如未自动更新，请点「刷新列表」。</small><h2>待我审批 · '+items.length+'</h2>'+pendingCards(items)+'<h2>审批历史</h2><small>最近 50 条 · 仅记录微信桥审批状态，任务结果请查看原对话。</small>'+
 (history.map(x=>'<article><a style="display:block" href="/workbench/profile?approval=history-'+e(x.key)+'"><header><strong>'+e(x.label)+'</strong><b>'+e(labels[x.state]||'已结束')+'</b></header>'+
 '<div>'+e(x.reason||'未保存申请说明')+'</div><small>'+e(stamp(x.ended||x.created))+(x.deliveryError?' · 通知未确认（'+e(x.deliveryError)+'）':'')+'　查看详情 ›</small></a></article>').join('')||'<article>暂无审批记录</article>')+'</body></html>';
}

export function historyPage(x){
 const fields=[['来源对话',x.label],['申请时间',stamp(x.created)],['结束时间',x.ended&&stamp(x.ended)]];
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>审批详情</title>'+
 '<style>body{font:16px/1.6 system-ui;color:#153b35;background:#f3f7f6;max-width:680px;margin:auto;padding:18px;overflow-wrap:anywhere}a{color:#006957;text-decoration:none}h1{font-size:24px}h2{font-size:17px}section{background:white;border-radius:16px;padding:16px;margin-top:14px}small,dt{color:#546b67;font-size:14px}dl{display:grid;grid-template-columns:5em 1fr;gap:10px}dd{margin:0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#153b35;color:white;padding:14px;border-radius:12px}</style><body>'+
 '<a href="'+indexPath+'">‹ 我的审批</a><h1>审批详情 · '+e(labels[x.state]||'已结束')+'</h1>'+
 '<section><h2>申请说明</h2>'+e(x.reason||'未保存申请说明')+'<dl>'+fields.filter(([,v])=>v).map(([k,v])=>'<dt>'+k+'</dt><dd>'+e(String(v))+'</dd>').join('')+'</dl></section>'+
 '<small>任务结果请查看原对话。</small></body></html>';
}
