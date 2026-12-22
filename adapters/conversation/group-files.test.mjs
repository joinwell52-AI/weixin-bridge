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
  doc.sections.push({heading:'结论',text:'不带图表',chart:[]},{heading:'附注',text:'保留正文',chart:[]});
  assert.match(draft.finish(JSON.stringify(doc)),/已加入/);
  assert.match(sent[2][1],/保留正文/);
  assert.equal(sent[2][1].match(/<figure>/g).length,1);
  assert.match(draft.finish(JSON.stringify({...doc,sections:[{heading:'图',text:'应拒绝',chart:{}}]})),/图表格式/);
  assert.match(draft.finish('{'),/完整 JSON/);
  assert.match(sent[2][0],/html$/);
  assert.match(sent[2][1],/<svg/);
  assert.doesNotMatch(sent[2][1],/<script>alert/);
  assert.match(sent[2][1],/data-calc/);
  request('再发一次 HTML').reply();
  assert.deepEqual(sent[2],sent[3]);
  request('再发一次 HTML','other').reply();
  draft.finish('<html>bad</html>');
  assert.equal(sent.length,4);
  const illustrated=request('生成 HTML 题图和配图','art');
  const photo=Buffer.from('89504e470d0a1a0a','hex');
  const data={...doc,title:'带图',coverRef:'new1',sections:[{heading:'司机',text:'正文',imageRef:'new2'}]};
  assert.match(illustrated.finish(JSON.stringify(data)),/未取得/);
  illustrated.onArticleImage(photo);
  illustrated.onArticleImage(photo);
  assert.match(illustrated.finish(JSON.stringify(data)),/已加入/);
  assert.equal(sent.at(-1)[1].match(/<img /g).length,2);
  assert.match(request('生成 HTML 图文','art').instruction,/previous2/);
  assert.doesNotMatch(request('生成 HTML 图文','other').instruction,/previous2/);
  assert.doesNotMatch(request('生成 HTML 图文','art','other').instruction,/previous2/);
});

test('personal files use only the matching conversation and source, never a group',t=>{
  const workspace=mkdtempSync(join(tmpdir(),'wxbr-personal-')),store=openStore(':memory:');
  t.after(()=>{store.close();rmSync(workspace,{recursive:true,force:true});});
  const sent=[];
  const request=(text,personal='private-A',targetKey='thread')=>roomFileRequest({
    event:{event_id:text,room:{room_id:'group'},content:{text}},target:{kind:'codex-queue',workspace},
    personal,targetKey,name:'personal',store,send:(name,data)=>sent.push([name,data])
  });
  for(const [ext,body] of Object.entries({pdf:'%PDF-1.4',md:'# Hello',txt:'Hi',csv:'one,two',
      docx:'PK\x03\x04[Content_Types].xmlword/document.xml',xlsx:'PK\x03\x04[Content_Types].xmlxl/workbook.xml',
      pptx:'PK\x03\x04[Content_Types].xmlppt/presentation.xml'})){
    const action=request('生成 '+ext);
    const file='report.'+ext;
    writeFileSync(join(workspace,action.instruction.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0],file),body);
    assert.match(action.finish('WXBR_FILE:'+file),/个人微信/u);
    assert.equal(sent.at(-1)[1].toString(),body);
  }
  assert.equal(sent.length,7);
  for(const [scope,thread] of [['private-B','thread'],['private-A','other'],[false,'thread']])
    request('重发 PDF',scope,thread).reply();
  assert.equal(sent.length,7);
  request('重发 PDF').reply();
  assert.equal(sent.length,8);
  assert.ok(request('生成一篇文章').onArticleImage);
});

test('个人线路原文写作、自动排版、批量附件与失败隔离',t=>{
  const workspace=mkdtempSync(join(tmpdir(),'wxbr-private-')),store=openStore(':memory:');
  t.after(()=>{store.close();rmSync(workspace,{recursive:true,force:true});});
  const sent=[];
  const request=(text,event_id)=>roomFileRequest({
    event:{event_id,content:{text}},target:{kind:'codex-queue',workspace},
    personal:'private-owner',targetKey:'desktop',name:'personal',store,send:(name,data,type)=>sent.push({name,data,type})
  });
  const action=request('要给微信桥写一篇文章。直接在微信里拥有你的ai；还能群聊！共享ai订阅，等等优势！还有团队工作！','one');
  assert.doesNotMatch(action.instruction,/JSON|禁止|群聊|WXBR_FILE/u);
  const answer='# 微信桥来了\n\n## 团队工作\n\n在微信里继续电脑上的对话。';
  const png=Buffer.from('89504e470d0a1a0a','hex');
  action.onArticleImage(png);
  action.onArticleImage(png);
  assert.ok(action.finish(answer).startsWith(answer));
  assert.deepEqual(sent.map(f=>f.type),['image','file']);
  assert.match(sent[1].data.toString(),/<h1>微信桥来了<\/h1>/u);
  assert.match(sent[1].data.toString(),/data:image\/png;base64/u);
  const ordinary=request('平时怎么使用微信桥？','two');
  assert.equal(ordinary.finish('普通回答'),'普通回答');
  assert.equal(sent.length,2);
  const docs=request('生成 PDF 和表格','three');
  const dir=join(workspace,docs.instruction.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0]);
  writeFileSync(join(dir,'report.pdf'),'%PDF-1.7');
  writeFileSync(join(dir,'table.csv'),'name,quantity');
  writeFileSync(join(dir,'broken.xlsx'),'bad');
  const secret=join(workspace,'old.md');
  writeFileSync(secret,'unrelated');
  linkSync(secret,join(dir,'alias.md'));
  const reply=docs.finish('已整理好两份文件。');
  assert.ok(reply.startsWith('已整理好两份文件。'));
  assert.match(reply,/未能回传/u);
  assert.deepEqual(sent.slice(2).map(f=>f.name),['report.pdf','table.csv']);
  assert.equal(request('普通问题','four').finish('参考 [old.md]('+secret+')').includes('参考'),true);
  assert.equal(sent.length,4);
});

test('personal MP4 originals are files, invalid bytes fail, resend is scoped',t=>{
  const workspace=mkdtempSync(join(tmpdir(),'wxbr-mp4-')),store=openStore(':memory:'),sent=[];
  t.after(()=>{store.close();rmSync(workspace,{recursive:true,force:true});});
  const request=(text,event_id,personal='private-owner')=>roomFileRequest({
    event:{event_id,content:{text}},target:{kind:'codex-queue',workspace},
    personal,targetKey:'desktop',name:'personal',store,send:(name,data,type)=>sent.push({name,data,type})
  });
  const action=request('把新同事的视频发我','one');
  const dir=join(workspace,action.instruction.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0]);
  const original=Buffer.concat([Buffer.from('000000106674797069736f6d00000000','hex'),Buffer.from('moovmdat')]);
  writeFileSync(join(dir,'test.mp4'),original);
  writeFileSync(join(dir,'bad.mp4'),'invalid');
  assert.match(action.finish(''),/bad.mp4/);
  assert.deepEqual(sent,[{name:'test.mp4',data:original,type:'file'}]);
  request('重发视频','two','private-other').reply();
  assert.equal(sent.length,1);
  request('重发视频','three').reply();
  assert.deepEqual(sent[0],sent[1]);
  assert.match(request('把视频发给我','four').finish('视频.mp4'),/没有视频原文件/);
});

test('个人交付目录支持自定义扩展名、无后缀、归档、原始视频和二进制文件',t=>{
  const workspace=mkdtempSync(join(tmpdir(),'wxbr-types-')),store=openStore(':memory:'),sent=[];
  t.after(()=>{store.close();rmSync(workspace,{recursive:true,force:true});});
  const request=(text,event_id)=>roomFileRequest({
    event:{event_id,content:{text}},target:{kind:'codex-queue',workspace},
    personal:'private-owner',targetKey:'desktop',name:'personal',store,send:(name,data,type)=>sent.push({name,data,type})
  });
  const action=request('发我这些文件','one');
  const dir=join(workspace,action.instruction.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0]);
  const names=['README','raw.custom','video.MOV','压缩包.7z','项目.dwg','账本.csv','代码.tar.gz'].sort();
  const bytes=Buffer.from([0,255,13,10,42]);
  for(const name of [...names,'.env'])writeFileSync(join(dir,name),bytes);
  action.finish('完成');
  assert.deepEqual(sent,names.map(name=>({name,data:bytes,type:'file'})));
  request('重发视频','two').reply();
  assert.equal(sent.at(-1).name,'video.MOV');
});
