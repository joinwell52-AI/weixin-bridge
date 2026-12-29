import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// Probe a staged package without joining a workstation or contacting WeChat.
export async function checkMcp(folder) {
  const version=JSON.parse(readFileSync(join(folder,'package.json'),'utf8')).version;
  const client=new Client({name:'wxbr-preflight',version:'1.0.0'});
  try {
    await client.connect(new StdioClientTransport({
      command:process.execPath,args:[join(folder,'core','server.mjs')],cwd:folder,
      env:{WX_MCP_PORT:'1',WX_MCP_TOKEN:randomBytes(32).toString('hex')},stderr:'ignore'
    }));
    const {tools}=await client.listTools();
    if(client.getServerVersion()?.version!==version || !client.getServerCapabilities()?.tools?.listChanged ||
      !['weixin_channel_status','weixin_read_events','weixin_send_message'].every(n=>tools.some(t=>t.name===n)))
      throw Error('mcp_contract');
  } finally { await client.close(); }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  await checkMcp(process.argv[2]);
