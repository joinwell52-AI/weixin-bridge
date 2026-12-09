#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createChannelClient } from './http.mjs';
import { RequestError } from './channel.mjs';
import { listTools, validArguments } from './tools.mjs';
import { localize, readLanguage } from './language.mjs';
import { defaultAccount, readDefaultProfile, readSetupState } from './setup.mjs';
import { hasDefaultBinding, launchDefaultSetup } from './setup-launcher.mjs';
import { defaultWorkspaceEnabled, readWorkspaceRuntime, workspaceRelayStarting } from './default-workspace.mjs';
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
const useDefaultProfile = !process.env.WX_MCP_PORT && !process.env.WX_MCP_TOKEN;
const connectTool = {
  name: 'weixin_connect',
  description: localize(language, '连接微信。打开本机扫码页，手机确认后由后台启动微信收发。已有绑定会直接恢复。',
    'Connect WeChat. Open the local QR page and start messaging in the background after phone confirmation. Reuse an existing binding.'),
  inputSchema: { type: 'object', properties: { repair: { type: 'boolean' } }, additionalProperties: false }
};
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
let autoWorkspace = false;
if (useDefaultProfile && !forms) {
  try { autoWorkspace = defaultWorkspaceEnabled(readDefaultProfile()?.WX_MCP_CONFIG); }
  catch { /* Leave profile diagnostics to the existing connection tools. */ }
}
const tools = [...(useDefaultProfile ? [connectTool] : []), ...baseTools,
  ...(forms?.tools ?? (autoWorkspace ? listFormTools(language) : []))];
const server = new Server({ name: 'weixin-bridge-mcp', version: packageInfo.version }, { capabilities: { tools: {} } });
const call = createChannelClient({ port: process.env.WX_MCP_PORT, secret: process.env.WX_MCP_TOKEN });
async function callDefault(name, args) {
  const settings = readDefaultProfile();
  if (!settings) {
    if (name !== 'weixin_channel_status') throw new RequestError('connector_unavailable');
    return { accounts: [{ account_id: defaultAccount, state: 'unbound' }],
      link_format: 'text', receive_types: ['text'], send_types: ['text', 'link'] };
  }
  const invoke = createChannelClient({ port: settings.WX_MCP_PORT, secret: settings.WX_MCP_TOKEN });
  try { return await invoke(name, args); }
  catch (error) {
    if (!(error instanceof RequestError) || error.message !== 'channel_unavailable' || !hasDefaultBinding(settings)) throw error;
    if (readSetupState(settings.WX_MCP_DATA_DIR)?.state === 'expired') throw new RequestError('wechat_authorization_expired');
    await launchDefaultSetup({ resumeOnly: true });
    return invoke(name, args);
  }
}
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const name = params.name;
  const args = params.arguments ?? {};
  if (forms && formToolRoutes.has(name)) {
    const { result, isError } = await forms.call(name, args);
    return formatToolResult(result, isError);
  }
  if (autoWorkspace && formToolRoutes.has(name)) {
    try {
      const profile = readDefaultProfile();
      const workspace = profile && readWorkspaceRuntime(profile.WX_MCP_DATA_DIR);
      if (workspace?.state === 'ready') {
        const callForm = createFormsToolCaller({ apiPort: workspace.apiPort, secret: workspace.secret, language });
        const { result, isError } = await callForm(name, args);
        return formatToolResult(result, isError);
      }
      if (workspace?.state === 'relay_unavailable') {
        return formatToolResult({ code: 'relay_unavailable', message: localize(language,
          '工作台的临时公网转发暂不可用，微信聊天可以继续。', 'The temporary workspace relay is unavailable. You can keep chatting.') }, true);
      }
      if (workspace?.state === 'starting') {
        return formatToolResult({ code: 'relay_starting', message: workspaceRelayStarting(language) }, true);
      }
    } catch { /* Report the same safe diagnostic for an unreadable or unstarted service. */ }
    return formatToolResult({ code: 'form_service_unavailable', message: localize(language,
      '扫码授权后，请先在手机微信里发送「你好」。微信桥会自动配置工作台。', 'After scanning, send “Hello” from WeChat on your phone. The workspace is set up automatically.') }, true);
  }
  let output, isError = false;
  try {
    if (useDefaultProfile && name === connectTool.name) {
      if (Object.keys(args).some(key => key !== 'repair') || (args.repair !== undefined && typeof args.repair !== 'boolean')) {
        throw new RequestError('invalid_arguments');
      }
      output = await launchDefaultSetup({ repair: args.repair === true });
    } else {
      if (!validArguments(name, args)) throw new RequestError('invalid_arguments');
      output = await (useDefaultProfile ? callDefault(name, args) : call(name, args));
    }
  } catch (error) {
    isError = true;
    output = { code: error instanceof RequestError ? error.message : 'channel_unavailable' };
  }
  return formatToolResult(output, isError);
});
await server.connect(new StdioServerTransport());
