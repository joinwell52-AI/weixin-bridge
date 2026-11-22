import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPageService } from './service.mjs';
import { examples } from './fixtures.mjs';

const mcpFile = fileURLToPath(new URL('../weixin-mcp/server.mjs',import.meta.url));
export async function submitExamples(port,capability,requests) {
  const child = spawn(process.execPath,[mcpFile],{ env:{ ...process.env, CFM_WEIXIN_PORT:String(port),CFM_WEIXIN_CAPABILITY:capability },stdio:['pipe','pipe','inherit'],windowsHide:true });
  const done = once(child,'exit');
  const lines = createInterface({input:child.stdout});
  const messages = lines[Symbol.asyncIterator]();
  let id = 0;
  const send = message => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  async function call(method,params) {
    const current = ++id;
    send({id:current,method,params});
    const next = await messages.next();
    if (next.done) throw Error('mcp_closed');
    const reply = JSON.parse(next.value);
    if (reply.id !== current || !reply.result) throw Error('mcp_protocol_error');
    return reply.result;
  }
  const timeout = setTimeout(()=>child.kill(),12000);
  try {
    await call('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'page-demo',version:'1.0'}});
    send({method:'notifications/initialized'});
    const replies = [];
    for (const args of requests) {
      const result = await call('tools/call',{name:'weixin_request_page',arguments:args});
      if (result.isError) throw Error('page_request_refused');
      replies.push(result.structuredContent);
    }
    return replies;
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    await done;
    lines.close();
  }
}
async function main() {
  const capability = process.env.CFM_WEIXIN_CAPABILITY ?? randomBytes(32).toString('base64url');
  const inputPort = process.env.CFM_WEIXIN_PORT ?? '0';
  if (!/^\d{1,5}$/.test(inputPort) || Number(inputPort)>65535) throw Error('invalid_demo_port');
  const directory = process.env.CFM_WEIXIN_DEMO_DIR || join(homedir(),'.codeflowmu-weixin-page-demo');
  const service = createPageService({directory,capability});
  const port = await service.listen(Number(inputPort));
  const base = 'http://127.0.0.1:' + port;
  try {
    await submitExamples(port,capability,examples.map(specification=>({request_id:randomUUID(),specification})));
    console.log('本机模拟发件箱 · 以下两条链接仅在当前电脑打开');
    for (const path of service.outbox().slice(-2)) console.log(base + path);
    console.log('微信状态：未绑定。按 Ctrl+C 退出。');
  } catch (error) { await service.close();throw error; }
}
if(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)){
  main().catch(()=>{console.error('本机演示未能启动或生成页面，请检查端口、目录权限和配套 MCP 文件。');process.exitCode=1;});
}
