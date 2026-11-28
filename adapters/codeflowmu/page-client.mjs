import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export function createPageClient({ entry, port, capability }) {
  async function call(name, args) {
    const client = new Client({ name: 'codeflowmu-weixin-mcp', version: '0.1.0' });
    const transport = new StdioClientTransport({
      command: process.execPath, args: [entry], stderr: 'ignore',
      env: { PAGE_MCP_PORT: port, PAGE_MCP_CAPABILITY: capability }
    });
    try {
      await client.connect(transport, { timeout: 5000 });
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 5000 });
      if (result.isError && result.structuredContent?.code === 'conflict') throw new Error('page_specification_conflict');
      if (result.isError || !result.structuredContent) throw new Error('page_tool_failed');
      return result.structuredContent;
    } finally {
      await client.close();
    }
  }
  return {
    generate: (args) => call('generate_interaction_page', args),
    result: (page_id) => call('get_interaction_result', { page_id }),
    openPackage: (args) => call('open_work_package', args),
    packageRecord: (args) => call('get_work_package_record', args)
  };
}
