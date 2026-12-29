import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,copyFileSync,readFileSync,rmSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ToolListChangedNotificationSchema} from '@modelcontextprotocol/sdk/types.js';

async function wait(check){
  for(let i=0;i<160;i++){if(check())return;await delay(50);}
  assert.fail('observation timed out');
}
async function fixture(t){
  const root=mkdtempSync(join(import.meta.dirname,'.reload-'));
  const folder=join(root,'node_modules/weixin-bridge-mcp'),core=join(folder,'core');
  mkdirSync(core,{recursive:true});
  for(const file of ['server.mjs','mcp-runtime.mjs'])copyFileSync(join(import.meta.dirname,file),join(core,file));
  const lock=join(root,'.wxbr-updating'),log=join(root,'calls'),release=join(root,'release');
  function install(v,broken=false){
    writeFileSync(join(core,'mcp-business.mjs'),broken?'throw new Error("broken")':`
      import {appendFileSync,existsSync} from 'node:fs';
      import {setTimeout as delay} from 'node:timers/promises';
      export const version='${v}',instructions='test';
      export const tools=[{name:'weixin_channel_status',description:version,inputSchema:{type:'object'}}];
      let identity;
      export function activate(client){identity=client.name;}
      export function shutdown(){}
      export async function dispatch({params},{signal}){
        const op=params.arguments.op;
        appendFileSync(${JSON.stringify(log)},op+'\\n');
        if(op==='crash')process.exit(7);
        while(op==='hold' && !existsSync(${JSON.stringify(release)}) && !signal.aborted)await delay(20);
        return {content:[{type:'text',text:identity+'/'+version}]};
      }`);
    writeFileSync(join(folder,'package.json'),JSON.stringify({name:'weixin-bridge-mcp',version:v}));
  }
  install('1.0.0');
  const client=new Client({name:'probe',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,args:[join(core,'server.mjs')],stderr:'ignore'});
  t.after(async()=>{await client.close();rmSync(root,{recursive:true,force:true,maxRetries:5});});
  let changed=0;
  client.setNotificationHandler(ToolListChangedNotificationSchema,()=>{changed++});
  await client.connect(transport);
  const call=async op=>(await client.callTool({name:'weixin_channel_status',arguments:{op}})).content[0].text;
  return {install,call,lock,release,transport,client,changed:()=>changed,calls:()=>existsSync(log)?readFileSync(log,'utf8').trim().split('\n'):[]};
}

test('one stdio connection, automatic refresh, update barrier and drain without replay',async t=>{
  const f=await fixture(t),pid=f.transport.pid;
  const old=f.call('hold');
  await wait(()=>f.calls().includes('hold'));
  writeFileSync(f.lock,'install');
  f.install('2.0.0');
  const next=f.call('after');
  await delay(350);
  assert.deepEqual(f.calls(),['hold']);
  rmSync(f.lock);
  assert.equal(await next,'probe/2.0.0');
  writeFileSync(f.release,'ok');
  assert.equal(await old,'probe/1.0.0');
  await wait(()=>f.changed()===1);
  f.install('3.0.0');
  await wait(()=>f.changed()===2);
  assert.equal((await f.client.listTools()).tools[0].description,'3.0.0');
  assert.equal(f.transport.pid,pid);
  assert.deepEqual(f.calls(),['hold','after']);
});
test('bad candidate preserves old worker, rollback and crash recovery never retry a call',async t=>{
  const f=await fixture(t),pid=f.transport.pid;
  f.install('2.0.0',true);
  assert.equal(await f.call('fallback'),'probe/1.0.0');
  f.install('1.0.0');
  assert.equal(await f.call('rollback'),'probe/1.0.0');
  await assert.rejects(f.call('crash'),/wxbr_runtime_interrupted/);
  assert.equal(await f.call('new'),'probe/1.0.0');
  assert.deepEqual(f.calls(),['fallback','rollback','crash','new']);
  assert.equal(f.transport.pid,pid);
});
