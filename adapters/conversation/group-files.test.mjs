import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,linkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../store.mjs';
import {roomFileRequest} from './group-files.mjs';

test('group output handoff rejects traversal, hard links, unrelated rooms, fake Office files and private paths', t=>{
  const workspace=mkdtempSync(join(tmpdir(),'wxbr-files-')),store=openStore(':memory:');
  t.after(()=>{store.close();rmSync(workspace,{recursive:true,force:true});});
  const sent=[];
  const request=(text,room_id='one',targetKey='one')=>roomFileRequest({
    event:{event_id:'original',room:{room_id},content:{text}},target:{kind:'codex-queue',workspace},
    targetKey,name:'助手',store,send:(name,data)=>sent.push([name,data.toString()])
  });
  const action=request('@助手 生成一份 MD 文件');
  const dir=join(workspace,action.instruction.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0]);
  const privatePath=join(workspace,'private.md');
  writeFileSync(privatePath,'private');
  linkSync(privatePath,join(dir,'linked.md'));
  for(const name of ['linked.md','../../private.md',privatePath,'bad.exe','fake.pdf']) action.finish('WXBR_FILE:'+name);
  writeFileSync(join(dir,'bad.xlsx'),'PKbad');
  request('生成一份 Excel').finish('WXBR_FILE:bad.xlsx');
  assert.equal(sent.length,0);
  writeFileSync(join(dir,'公开.md'),'public');
  action.finish('WXBR_FILE:公开.md');
  request('再发一次 MD','other').reply();
  request('再发一次 MD','one','different').reply();
  assert.deepEqual(sent,[['公开.md','public']]);
  request('再发一次 MD').reply();
  assert.equal(sent.length,2);
  assert.equal(request('不要发送 PDF'),undefined);
  assert.equal(request('读一下 PDF'),undefined);
  const draft=request('@助手 生成一篇 HTML 文章');
  const doc={title:'价格：怎么算？',sections:[{heading:'图示',text:'<script>alert(1)</script>',chart:[{label:'收入',value:9}]}],calculator:{label:'合计',terms:[{sign:1,factors:[{label:'金额',value:9}]}]}};
  assert.match(draft.finish(JSON.stringify(doc)),/已加入/);
  assert.match(sent[2][0],/html$/);
  assert.match(sent[2][1],/<svg/);
  assert.doesNotMatch(sent[2][1],/<script>alert/);
  assert.match(sent[2][1],/data-calc/);
  request('再发一次 HTML').reply();
  assert.deepEqual(sent[2],sent[3]);
  request('再发一次 HTML','other').reply();
  draft.finish('<html>bad</html>');
  assert.equal(sent.length,4);
});
