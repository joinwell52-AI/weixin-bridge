import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const section=id=>html.match(new RegExp('<script id="'+id+'">([\\s\\S]*?)</script>'))[1];
const {engine,cases}=vm.runInNewContext(section('page-engine')+'\n'+section('sample-data')+'\n;({engine:pageEngine,cases})');
class Element {
  constructor(tag) { this.tag=tag;this.children=[];this.textContent=''; }
  append(...children){this.children.push(...children);}
  addEventListener() {}
}
const doc={createElement:tag=>new Element(tag),createDocumentFragment:()=>new Element('fragment')};
const descendants=root=>[root,...root.children.flatMap(descendants)];
const tags=root=>descendants(root).map(el=>el.tag);
function build(c,spec=c.specification){return engine.render(doc,spec,c.registry,()=>{});}

test('车辆页从本任务引用解析证据表、处置选项和两项操作',()=>{
  const out=build(cases.vehicle);
  assert(tags(out.blocks).includes('table'));
  assert.equal(tags(out.blocks).filter(x=>x==='td').length,9);
  assert(tags(out.blocks).includes('select'));
  assert.equal(out.actions.children.length,2);
});
test('时段申请页渲染另一种顺序，包括自由说明与独立确认操作',()=>{
  const out=build(cases.period);
  assert(!tags(out.blocks).includes('table'));
  assert.deepEqual(tags(out.blocks).filter(x=>['p','select','textarea'].includes(x)),['p','select','textarea']);
  assert.equal(out.actions.children[0].textContent,'预览申请确认单');
});
test('可按需生成第三种组合而不注册页面类型，文本以纯文字保存',()=>{
  const literal='<img src=x onerror=alert(1)>';
  const c=structuredClone(cases.vehicle);
  c.registry.sources.handover.values[0][1]=literal;
  const custom={title:'临时复核',purpose:'核对两条事实',blocks:[{kind:'narrative',text:'核对当前清单'},c.specification.blocks[1],c.specification.blocks[0]],actions:[]};
  const out=build(c,custom);
  assert(descendants(out.blocks).some(el=>el.tag==='dd' && el.textContent===literal));
  assert.deepEqual(out.blocks.children.map(x=>x.children[0].tag),['p','h2','h2']);
  assert(!tags(out.blocks).includes('img'));
  assert.equal(out.actions.children.length,0);
  assert.doesNotMatch(html,/\.innerHTML\s*=|insertAdjacentHTML|document\.write\(/);
});
test('拒绝跨任务取事实、任意地址、未知列和未授予的操作',()=>{
  assert.throws(()=>build(cases.period,cases.vehicle.specification));
  for(const invalid of [
    {blocks:[{kind:'external',url:'https://example.com'}]},
    {blocks:[{kind:'narrative',text:'<img onerror=alert(1)>'}]},
    {blocks:[{kind:'facts',source_ref:'handover',url:'https://example.com'}]},
    {blocks:[{kind:'table',source_ref:'missing_records',columns:['unlisted']}]},
    {actions:[{kind:'decide_approval',reference:'save_priority'}]},
  ]) assert.throws(()=>build(cases.vehicle,{...cases.vehicle.specification,...invalid}));
});
