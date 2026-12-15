import { createHash } from 'node:crypto';
import { mediaLimit } from '../../core/media.mjs';

const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function text(value,limit=10000) {
  if(typeof value!=='string'||!value.trim()||value.length>limit||value.includes('\0')) throw Error('invalid_article');
  return esc(value.trim());
}
function num(n) {
  if(!Number.isFinite(n)||Math.abs(n)>1e15) throw Error('invalid_number');
  return n;
}
const calculate="(()=>{const box=document.querySelector('section[data-calc]');if(!box)return;function update(){let total=0;for(const row of box.querySelectorAll('fieldset')){let product=Number(row.dataset.sign);for(const input of row.querySelectorAll('input'))product*=input.valueAsNumber;total+=product}box.querySelector('output').textContent=Number.isFinite(total)?total.toLocaleString('zh-CN',{maximumFractionDigits:2}):'请填写数字'}box.addEventListener('input',update);update()})()";
const digest=createHash('sha256').update(calculate).digest('base64');
const policy="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'";
const scriptPolicy=policy+"; script-src 'sha256-"+digest+"'";
export const htmlType='text/html; charset=utf-8';
export function previewPolicy(bytes) {
  return (verifiedArticle(bytes)?'sandbox allow-scripts; '+scriptPolicy:'sandbox; '+policy)+"; frame-ancestors 'none'";
}
const style='*{box-sizing:border-box}body{margin:0;background:#f5f3eb;color:#163236;font:17px/1.75 system-ui,sans-serif;overflow-wrap:anywhere}main{max-width:760px;margin:auto;padding:24px 5vw 64px}header{border-top:5px solid #176c66;padding-top:12px}small{letter-spacing:.12em;color:#176c66;font-weight:700}h1{font-size:clamp(29px,5vw,46px);line-height:1.25;letter-spacing:-.03em}h2{font-size:23px;line-height:1.4}p{white-space:pre-line}section{margin-top:32px;border-top:1px solid #afc3bd}figure,section[data-calc]{margin:24px 0;padding:16px;background:white;border:1px solid #d2dfd8;border-radius:14px}svg,img{display:block;width:100%;height:auto}figure div,label{display:flex;justify-content:space-between;align-items:center;gap:10px}figure div{margin-top:12px}fieldset{padding:8px 0;margin:0;border:0}input{width:43%;padding:6px;font:inherit;border:1px solid #8ba99f;border-radius:6px}output{display:block;font-weight:bold;font-size:30px;color:#176c66}footer{font-size:14px;color:#465d60;margin-top:30px}';
function chart(rows) {
  if(!Array.isArray(rows)||rows.length>40) throw Error('invalid_chart');
  if(!rows.length) return '';
  const max=Math.max(...rows.map(r=>Math.abs(num(r.value))))||1;
  const signed=rows.some(r=>r.value<0);
  return '<figure>'+rows.map(r=>{
    const width=Math.abs(r.value)/max*(signed?150:300);
    return '<div><span>'+text(r.label,100)+'</span><b>'+r.value+'</b></div><svg viewBox="0 0 300 9" aria-hidden="true"><rect width="300" height="9" rx="3" fill="#eef2ee"/><rect x="'+(signed?150-(r.value<0?width:0):0)+'" width="'+width+'" height="9" rx="3" fill="'+(r.value<0?'#ba5435':'#176c66')+'"/></svg>';
  }).join('')+'</figure>';
}
function calculator(c) {
  if(!Array.isArray(c.terms)||!c.terms.length||c.terms.length>16) throw Error('invalid_calculator');
  return '<section data-calc><small>试算 · 修改数字即可更新</small><h2>'+text(c.label,100)+'</h2>'+c.terms.map(t=>{
    if(![1,-1].includes(t.sign)||!Array.isArray(t.factors)||!t.factors.length||t.factors.length>6) throw Error('invalid_term');
    return '<fieldset data-sign="'+t.sign+'">'+t.factors.map((f,i)=>'<label>'+(i?'× ':t.sign===1?'＋ ':'− ')+text(f.label,80)+'<input type="number" step="any" value="'+num(f.value)+'"></label>').join('')+'</fieldset>';
  }).join('')+'<output></output></section>';
}
export function article(data) {
  const title=text(data.title,180);
  if(!Array.isArray(data.sections)||!data.sections.length||data.sections.length>40) throw Error('invalid_sections');
  const inline=src=>{
    if(typeof src!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+=*$/u.test(src)) throw Error('invalid_image');
    return '<img alt="" src="'+src+'">';
  };
  const cover=data.cover?'<figure>'+inline(data.cover)+'</figure>':'';
  const sections=data.sections.map((s,i)=>{
    const picture=s.image?inline(s.image):'';
    return '<section><h2>'+String(i+1).padStart(2,'0')+'　'+text(s.heading,160)+'</h2><p>'+text(s.text)+'</p>'+picture+(s.chart==null?'':chart(s.chart))+'</section>';
  }).join('');
  // Do not carry model-only metadata into the offline attachment.
  const payload=Buffer.from(JSON.stringify({
    ...(cover && {cover:true}),
    title:data.title,summary:data.summary||undefined,
    sections:data.sections.map(s=>({heading:s.heading,text:s.text,image:cover&&s.image?true:s.image||undefined,
      chart:s.chart?.map(r=>({label:r.label,value:r.value}))})),
    calculator:data.calculator?{label:data.calculator.label,terms:data.calculator.terms.map(t=>({
      sign:t.sign,factors:t.factors.map(f=>({label:f.label,value:f.value}))}))}:undefined,
    sources:data.sources||undefined
  })).toString('base64');
  const bytes=Buffer.from('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+scriptPolicy+'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><style>'+style+'</style></head><body><main><header><small>WXBR　/　离线阅读</small><h1>'+title+'</h1>'+(data.summary?'<p>'+text(data.summary)+'</p>':'')+'</header>'+cover+sections+(data.calculator?calculator(data.calculator):'')+(data.sources?'<footer>'+text(data.sources)+'</footer>':'')+'</main><script>'+calculate+'</script></body></html><!--WXBR:'+payload+'-->');
  if(bytes.length>mediaLimit) throw Error('article_too_large');
  return bytes;
}
// Only our exact, reproducible template can enable the fixed calculator. No model-provided scripts.
export function verifiedArticle(bytes) {
  if(!bytes || bytes.length>mediaLimit) return false;
  const start=bytes.lastIndexOf('<!--WXBR:');
  if(start<0 || bytes.length-start>mediaLimit) return false;
  try {
    const data=JSON.parse(Buffer.from(bytes.toString('ascii',start+9,bytes.length-3),'base64').toString());
    if(data.cover===true){
      const images=bytes.toString('utf8',0,start).matchAll(/<img alt="" src="(data:image\/[^"]+)">/gu);
      const next=()=>{const item=images.next();if(item.done)throw Error('missing_image');return item.value[1];};
      data.cover=next();
      for(const s of data.sections)if(s.image===true)s.image=next();
    }
    return article(data).equals(bytes);
  } catch { return false; }
}
