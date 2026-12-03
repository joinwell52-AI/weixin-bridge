#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createChannelClient } from './http.mjs';
import { RequestError } from './channel.mjs';
import { listTools, validArguments } from './tools.mjs';
import { readLanguage } from './language.mjs';
import packageInfo from '../package.json' with { type: 'json' };

const tools = listTools(readLanguage());
const server = new Server({ name: 'weixin-bridge-mcp', version: packageInfo.version }, { capabilities: { tools: {} } });
const call = createChannelClient({ port: process.env.WX_MCP_PORT, secret: process.env.WX_MCP_TOKEN });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const name = params.name;
  const args = params.arguments ?? {};
  let output, isError = false;
  try {
    if (!validArguments(name, args)) throw new RequestError('invalid_arguments');
    output = await call(name, args);
  } catch (error) {
    isError = true;
    output = { code: error instanceof RequestError ? error.message : 'channel_unavailable' };
  }
  return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output, isError };
});
await server.connect(new StdioServerTransport());
