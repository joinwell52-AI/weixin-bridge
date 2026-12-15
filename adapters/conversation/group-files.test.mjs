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
});
