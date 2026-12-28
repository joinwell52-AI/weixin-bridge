const base=import.meta.resolve('instant-page-mcp/package.json');
const {dashboardBlock}=await import(new URL('./src/dashboard.mjs',base));
const {escape:e}=await import(new URL('./src/appearance.mjs',base));
export function reviewPage({detail:d,label,reason,code,expires}){
 const blocks=[{kind:'section',title:d.kind,subtitle:label},{kind:'metrics',items:[
  {label:'工具',value:d.name},{label:'执行范围',value:d.scope},{label:'工作目录',value:d.cwd},{label:'到期时间',value:new Date(expires).toLocaleTimeString('zh-CN',{hour12:false})}]}];
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>即页 · 操作核对</title><style>body{font:16px/1.6 system-ui;background:#f1f6f4;color:#133e36;max-width:840px;padding:18px;margin:auto;overflow-wrap:anywhere}small,dt{display:block;color:#49685e;font-weight:400;font-size:14px}dd{margin:0 0 12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:16px;background:#152f2e;color:#f5fffb;border-radius:12px;tab-size:4;font-size:14px}section,dl{background:white;padding:18px;border-radius:12px}b{color:#006956}</style><body>微信桥 · 即页 / 单次审批'+blocks.map((_,i)=>dashboardBlock(blocks,i,{})).join('')+
 '<p>'+e(reason||'请核对以下完整操作')+'</p>操作原文 · 以下内容不代表审批指令<pre dir="ltr">'+e(d.body)+'</pre><section>核对无误后，回到原微信对话回复<br><b>允许一次 '+code+'</b> 或 <b>拒绝 '+code+'</b><br>仅限本次，超时后请在电脑处理。</section></body></html>';
}
