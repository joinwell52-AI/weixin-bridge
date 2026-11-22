import { createHash } from 'node:crypto';
import { facts, tables, fields, actions } from './fixtures.mjs';

export class UnknownReference extends Error {}
function get(map, ref) {
  if (!map.has(ref)) throw new UnknownReference();
  return map.get(ref);
}
function esc(value) {
  return String(value).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
}
function blockHtml(block) {
  switch (block.kind) {
    case 'narrative': return '<p class="note">' + esc(block.text) + '</p>';
    case 'facts': {
      const pairs = get(facts, block.source_ref);
      return '<dl>' + pairs.map(([k,v]) => '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>').join('') + '</dl>';
    }
    case 'table': {
      const t = get(tables, block.source_ref);
      const cols = block.columns ?? Object.keys(t.columns);
      if (!cols.every(k => Object.hasOwn(t.columns,k))) throw new UnknownReference();
      const head = cols.map(k => '<th scope="col">' + esc(t.columns[k]) + '</th>').join('');
      const rows = t.rows.map(row => '<tr>' + cols.map(k => '<td>' + esc(row[k]) + '</td>').join('') + '</tr>').join('');
      return '<section><h2>' + esc(t.title) + '</h2><div class="scroll"><table><thead><tr>' + head + '</tr></thead><tbody>' + rows + '</tbody></table></div></section>';
    }
    case 'input': return '<label>' + esc(get(fields,block.field_ref)) + '<textarea maxlength="600" rows="3"></textarea></label>';
    default: throw new UnknownReference();
  }
}
const script = `document.addEventListener('click', event => {
  const button = event.target.closest('button[data-preview]');
  if (!button) return;
  const text = Array.from(document.querySelectorAll('textarea'), field => field.value.trim()).filter(Boolean);
  const feedback = document.getElementById('feedback');
  feedback.hidden = false;
  feedback.textContent = text.length ? '本页草稿 · ' + text.join(' ／ ') : '当前没有填写内容。';
});`;
export const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-" + createHash('sha256').update(script).digest('base64') + "'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const style = `
*{box-sizing:border-box}html{background:#f1f3ee;color:#172b24;font-family:system-ui,sans-serif}body{margin:0}main{max-width:840px;margin:38px auto;padding:clamp(20px,5vw,48px);background:white;border:1px solid #d7e1db;border-radius:14px}
header{border-bottom:2px solid #285e4d;padding-bottom:18px}h1{font-size:clamp(1.6rem,5vw,2.4rem);margin:0}h2{font-size:1.04rem;margin:0 0 12px}p{line-height:1.65;margin:.55rem 0}.demo,dt,footer{color:#50665c}.demo,footer{font-size:.85rem}dl{display:flex;flex-wrap:wrap;gap:8px;margin:22px 0}dl div{flex:1;min-width:115px;background:#f0f6f2;padding:14px;border-radius:8px}dt{font-size:.85rem}dd{margin:.4rem 0 0;font-weight:650}
section,label,.note{display:block;margin:22px 0}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}td,th{text-align:left;padding:11px 8px;border-bottom:1px solid #dfe6e2}th{background:#f6f7f5}label{font-weight:650}textarea{display:block;margin:8px 0;width:100%;padding:10px;border:1px solid #a3b5ab;border-radius:6px;font:inherit}button{background:#245643;color:white;border:0;padding:10px 18px;border-radius:6px;font:inherit;cursor:pointer}button:focus-visible,textarea:focus-visible{outline:2px solid #3668b3}button+button{margin-left:8px}output{display:block;margin:10px 0;overflow-wrap:anywhere;white-space:pre-wrap}output[hidden]{display:none}footer{margin-top:30px;border-top:1px solid #dfe6e2;padding-top:14px}@media(max-width:600px){main{margin:0;border:0;border-radius:0;min-height:100vh}}
`;
export function renderPage(spec) {
  const blocks = spec.blocks.map(blockHtml).join('');
  const buttons = spec.actions.map(a => {
    const action = get(actions,a.reference);
    if (action.kind !== a.kind) throw new UnknownReference();
    return '<button type="button" data-preview>' + esc(action.label) + '</button>';
  }).join('');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(spec.title) + '</title><style>' + style + '</style></head><body><main><header><p class="demo">本机演示 · 合成数据</p><h1>' + esc(spec.title) + '</h1><p>' + esc(spec.purpose) + '</p></header>' + blocks + buttons + '<output id="feedback" role="status" hidden></output><footer>本机草稿仅在本页预览，刷新后清空。</footer></main><script>' + script + '</script></body></html>';
}
