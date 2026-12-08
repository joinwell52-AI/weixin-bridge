#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createChannelClient } from './http.mjs';
import { RequestError } from './channel.mjs';
import { listTools, validArguments } from './tools.mjs';
import { readLanguage } from './language.mjs';
import {
  createFormsToolCaller,
  formatToolResult,
  formToolRoutes,
  listFormTools,
  readFormsConnection
} from '../adapters/conversation/forms-mcp.mjs';
import packageInfo from '../package.json' with { type: 'json' };

const language = readLanguage();
const baseTools = listTools(language);
let forms;
const formsEnv = process.env.WX_CONVERSATION_FORMS_ENV;
if (formsEnv !== undefined && formsEnv !== '') {
  try {
    const connection = readFormsConnection(formsEnv);
    forms = {
      tools: listFormTools(language),
      call: createFormsToolCaller({ ...connection, language })
    };
  } catch (error) {
    const code = error instanceof Error ? error.message : 'invalid_forms_env';
    console.error(`weixin-bridge-mcp: WX_CONVERSATION_FORMS_ENV disabled (${code})`);
  }
}
const tools = forms ? [...baseTools, ...forms.tools] : baseTools;
const server = new Server({ name: 'weixin-bridge-mcp', version: packageInfo.version }, { capabilities: { tools: {} } });
const call = createChannelClient({ port: process.env.WX_MCP_PORT, secret: process.env.WX_MCP_TOKEN });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const name = params.name;
  const args = params.arguments ?? {};
  if (forms && formToolRoutes.has(name)) {
    const { result, isError } = await forms.call(name, args);
    return formatToolResult(result, isError);
  }
  let output, isError = false;
  try {
    if (!validArguments(name, args)) throw new RequestError('invalid_arguments');
    output = await call(name, args);
  } catch (error) {
    isError = true;
    output = { code: error instanceof RequestError ? error.message : 'channel_unavailable' };
  }
  return formatToolResult(output, isError);
});
await server.connect(new StdioServerTransport());
