import http from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPageService } from './service.mjs';
import { submitExamples } from './demo.mjs';
import { examples } from './fixtures.mjs';

async function setup(t) {
  const directory = mkdtempSync(join(tmpdir(),'cfm-demo-'));
  const capability = randomBytes(32).toString('base64url');
  const notices=[];
  const start=async()=> {
    const svc = createPageService({directory,capability,onQueue:x=>notices.push(x)});
    const port = await svc.listen();
    return {svc,port,base:'http://127.0.0.1:'+port};
  };
  let current=await start();
  t.after(async()=>{ await current.svc.close();rmSync(directory,{force:true,recursive:true}); });
  const post=(route,args,token=capability,extra={})=>fetch(current.base+'/v1/channel/'+route,{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...extra},body:JSON.stringify(args),
  });
  return {directory,capability,notices,post,get current(){return current;},async restart(){await current.svc.close(); current=await start();}};
}
test('真实 MCP 调两个独立页面，重试复用原页，重启可恢复',async t=>{
  const ctx=await setup(t);
  const requests=examples.map(specification=>({request_id:randomUUID(),specification}));
  const results=await submitExamples(ctx.current.port,ctx.capability,[requests[0],requests[1],requests[0]]);
  assert.deepEqual(results,[requests[0],requests[1],requests[0]].map(x=>({request_id:x.request_id,state:'queued'})));
  assert.equal(ctx.notices.length,2);
  assert.notEqual(ctx.notices[0],ctx.notices[1]);
  for(const [i,path] of ctx.notices.entries()){
    const response=await fetch(ctx.current.base+path);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-security-policy'),/default-src 'none'/);
    const html=await response.text();
    assert.ok(html.includes(examples[i].title));
    assert.ok(!html.includes(examples[1-i].title));
    assert.ok(!html.includes(ctx.capability));
    assert.ok(!html.includes(requests[i].request_id));
    assert.ok(!/<(?:script|link|iframe)[^>]+(?:src|href)=/i.test(html));
    const id=path.split('/').pop();
    assert.equal(readFileSync(join(ctx.directory,requests[i].request_id,id+'.html'),'utf8'),html);
  }
  const existing=ctx.notices[0];
  await ctx.restart();
  assert.equal((await fetch(ctx.current.base+existing)).status,200);
  assert.equal((await ctx.post('page',requests[0])).status,200);
  assert.equal(ctx.notices.length,2);
  const conflict={...requests[0],specification:examples[1]};
  assert.equal((await ctx.post('page',conflict)).status,409);
  assert.deepEqual(await (await ctx.post('delivery',{request_id:requests[0].request_id})).json(),results[0]);
  assert.deepEqual(await (await ctx.post('status',{})).json(),{state:'unbound'});
  assert.equal((await ctx.post('delivery',{request_id:randomUUID()})).status,404);
});
test('鉴权、危险文本和未知引用被拒绝，数据作为文本安全显示',async t=>{
  const ctx=await setup(t);
  const spec=examples[1];
  const page=overrides=>({request_id:randomUUID(),specification:{...spec,...overrides}});
  assert.equal((await ctx.post('page',page({}),'wrong')).status,403);
  const foreignHostStatus = await new Promise((resolve,reject) => {
    const req=http.get(ctx.current.base+'/p/nonexistent',{headers:{host:'bad.example'}},res=>{res.resume();resolve(res.statusCode);});
    req.on('error',reject);
  });
  assert.equal(foreignHostStatus,403);
  assert.equal((await ctx.post('page',page({title:'<img src=x onerror=alert(1)>'}))).status,400);
  for(const block of [
    {kind:'facts',source_ref:'missing'},
    {kind:'table',source_ref:'vendor-quotes',columns:['__proto__']},
    {kind:'input',field_ref:'another-task-field'},
  ]) assert.equal((await ctx.post('page',page({blocks:[block]}))).status,404);
  assert.equal((await ctx.post('page',page({actions:[{kind:'decide_approval',reference:'note-draft'}]}))).status,404);
  assert.equal(readdirSync(ctx.directory).length,0);
  const safe=page({blocks:[{kind:'facts',source_ref:'quote-terms'},{kind:'table',source_ref:'vendor-quotes'}]});
  assert.equal((await ctx.post('page',safe)).status,200);
  const html=await(await fetch(ctx.current.base+ctx.notices[0])).text();
  assert.match(html,/里程 &lt; 800 公里 &amp; 市内交车/);
  assert.match(html,/<th scope="col">押金<\/th>/);
  assert.equal((await fetch(ctx.current.base+'/p/unknown')).status,404);
});
