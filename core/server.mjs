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
import { confirmedConversationModel, conversationLabel, validConversationName } from '../adapters/conversation/config.mjs';
import { runWindowTool } from '../adapters/conversation/window-queue.mjs';
import {
  createFormsToolCaller,
  formatToolResult,
  formToolRoutes,
  listFormTools,
  readFormsConnection
} from '../adapters/conversation/forms-mcp.mjs';
import packageInfo from '../package.json' with { type: 'json' };

const language = readLanguage();
const baseTools = listTools(language).map(tool => tool.name === 'weixin_send_message' ? {
  ...tool,
  description: tool.description + ' ' + localize(language,
    '当前窗口回复普通聊天时传 current_chat 加署名。只填写宿主能确认的对话名和模型。需要原样回包时省略。',
    'For a normal reply from the current chat, supply current_chat to add a signature. Include a title and model only when known. Omit it when replying verbatim.'),
  inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, current_chat: {
    type: 'object', additionalProperties: false, properties: {
      title: { type: 'string', minLength: 1, maxLength: 60 },
      model: { type: 'string', minLength: 1, maxLength: 100 }
    }
  } } }
} : tool);
const useDefaultProfile = !process.env.WX_MCP_PORT && !process.env.WX_MCP_TOKEN;
const windowId = process.env.WX_CONVERSATION_WINDOW_ID;
const windowTools = windowId && process.env.WX_CONVERSATION_CONFIG ? [{
  name: 'weixin_window_receive',
  description: localize(language, '在已登记的当前窗口里等待路由到这里的微信消息。拿到消息后在本窗口回答，再用 weixin_window_reply 回传。',
    'Wait for a WeChat message routed to this registered window. Answer in this chat, then return the result with weixin_window_reply.'),
  inputSchema: { type: 'object', additionalProperties: false, properties: { wait_ms: { type: 'integer', minimum: 0, maximum: 20_000 } } }
}, {
  name: 'weixin_window_reply',
  description: localize(language, '把当前窗口答复交给微信桥，由微信桥加线路署名并回复原微信会话。',
    'Return this window’s answer to Weixin Bridge, which adds the route signature and replies to the originating WeChat conversation.'),
  inputSchema: { type: 'object', additionalProperties: false, required: ['event_id', 'claim', 'text'], properties: {
    event_id: { type: 'string' }, claim: { type: 'string' }, text: { type: 'string', minLength: 1, maxLength: 4000 },
    model: { type: 'string', minLength: 1, maxLength: 100 }
  } }
}] : [];
const routerOnlyTools = new Set(['weixin_read_events', 'weixin_ack_events', 'weixin_send_message']);
const connectTool = {
  name: 'weixin_connect',
  description: localize(language,
    '连接微信前先确认接入方式。推荐 current_chat（当前窗口调用 MCP 收发），也可选择 cli_session（登记独立 CLI 会话，后台自动续聊）。两种方式共用已有微信绑定。',
    'Confirm the connection mode first. Use current_chat for on-demand MCP messaging in this window, or cli_session for automatic replies through a registered standalone CLI session. Both reuse existing WeChat authorization.'),
  inputSchema: { type: 'object', properties: {
    repair: { type: 'boolean' },
    mode: { enum: ['current_chat', 'cli_session'],
      description: localize(language, '由用户选择。扫码授权本身不会把消息自动推到当前 IDE 窗口。',
        'Choose with the user. QR authorization alone does not push messages into the current IDE chat.') }
  }, additionalProperties: false }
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
const tools = [...(useDefaultProfile ? [connectTool] : []),
  ...baseTools.filter(tool => !windowTools.length || !routerOnlyTools.has(tool.name)), ...windowTools,
  ...(forms?.tools ?? (autoWorkspace ? listFormTools(language) : []))];
const instructions = localize(language, [
  '微信桥把微信接到宿主。扫码只授权微信收发。当前 IDE 对话通过 MCP 按需收发，自动回复需要另行登记支持续聊的会话。',
  '用户要求回复微信时，先用 weixin_channel_status 确认账号，再用 weixin_read_events 读取目标消息。用原消息的账号、会话和 event_id 作为 reply_to 调用 weixin_send_message。普通文字回复可加 current_chat 获取宿主署名，用户要求原样回复时省略。',
  '如果投递仍在排队，可用 weixin_delivery_status 查回执。只有消息已处理后，才用 weixin_ack_events 确认连续处理完成的游标。单纯查收时，不要确认未处理的消息。accepted 表示微信平台受理，手机实收需要核对。',
  '用户要求绑定当前聊天并持续接收时，在微信授权在线后启动本窗口的静默等待。若宿主允许挂起后台任务，用 weixin_read_events 的 wait_ms 等待新消息，最长 20000 毫秒。传 window_title 可在工作台显示窗口的等待状态。空结果继续等待，不发空报告。收到消息则处理、回复原微信、确认游标，再继续等待。宿主无法保持后台任务时，明确说明当前只能按需收发。',
  '用户发「工作台」时调用 weixin_open_workbench。若转发不可用，明确告知链接尚未发出。'
].join('\n'), [
  'Weixin Bridge connects WeChat to the host. Pairing authorizes messaging. The current IDE chat uses MCP on demand. Automatic replies require a separately registered session that supports resumption.',
  'To reply in WeChat, use weixin_channel_status to identify the account and weixin_read_events to find the message. Call weixin_send_message with the original account and conversation and use the original event_id as reply_to. Add current_chat to sign a normal text reply, or omit it for a verbatim reply.',
  'If a delivery is queued, use weixin_delivery_status to check it. Use weixin_ack_events only after processing all messages through that cursor. When only checking messages, do not acknowledge unprocessed events. Accepted means WeChat accepted delivery. Confirm device receipt separately.',
  'When the user asks to link this chat and keep receiving, start waiting in this chat once the WeChat connection is online. If the host can keep a background task running, use wait_ms on weixin_read_events to wait up to 20000 milliseconds. Provide window_title to show that window in the workspace. On an empty result, wait again silently. When a message arrives, handle it, reply in the original WeChat conversation, acknowledge the event, then wait again. If the host cannot keep a task running, report that messaging is on demand.',
  'For a workspace request, call weixin_open_workbench. If the relay is unavailable, say that no link was sent.'
].join('\n')) + (windowTools.length ? '\n' + localize(language,
  '当前宿主已配置为窗口线路。仅用 weixin_window_receive 取得已分发给本窗口的微信消息，再用 weixin_window_reply 回传答复。原始收发游标由中央路由处理。',
  'This host is configured as a window route. Use weixin_window_receive for messages assigned to this window, then weixin_window_reply for answers. The central router owns the raw messaging cursor.') : '');
const server = new Server({ name: 'weixin-bridge-mcp', version: packageInfo.version }, { capabilities: { tools: {} }, instructions });
const call = createChannelClient({ port: process.env.WX_MCP_PORT, secret: process.env.WX_MCP_TOKEN });
function pairingHostName() {
  if (process.env.WX_BRIDGE_HOST_NAME) return process.env.WX_BRIDGE_HOST_NAME;
  const client = server.getClientVersion();
  const identity = [client?.name, client?.title].filter(Boolean).join(' ');
  if (/\b(?:antigravity|agy)\b/iu.test(identity)) return 'Antigravity IDE';
  if (/\bcodex\b/iu.test(identity)) return 'Codex';
  if (/\bcursor\b/iu.test(identity)) return 'Cursor';
  return client?.title || client?.name;
}

function displayHost() {
  const identity = pairingHostName();
  return typeof identity === 'string' && /^[\p{L}\p{M}\p{N} ._-]{1,80}$/u.test(identity) ? identity : 'MCP';
}

function signedReply(args) {
  const { current_chat: chat, ...message } = args;
  if (!chat || typeof chat !== 'object' || Array.isArray(chat) || !message.reply_to || message.content?.type !== 'text' ||
      Object.keys(chat).some(key => !['title', 'model'].includes(key)) ||
      !validArguments('weixin_send_message', message) ||
      (chat.title !== undefined && !validConversationName(chat.title)) ||
      (chat.model !== undefined && !confirmedConversationModel(chat.model))) throw new RequestError('invalid_arguments');
  const header = conversationLabel({ hostName: displayHost(), name: chat.title }, {
    assistantName: '小桥', showHost: true, model: chat.model, language
  });
  return { ...message, content: { type: 'text', text: header + '\n' + message.content.text } };
}

async function verifyCliSetup() {
  if (!process.env.WX_CONVERSATION_CONFIG) throw new RequestError('cli_conversation_not_configured');
  const { loadConversationConfig } = await import('../adapters/conversation/service.mjs');
  let profile;
  try { profile = loadConversationConfig({ allowUnassigned: true }); }
  catch { throw new RequestError('invalid_conversation_config'); }
  const target = profile.targets.find(value => value.name === profile.initialTarget);
  if (profile.account !== defaultAccount || !['acp', 'cursor'].includes(target?.kind)) {
    throw new RequestError('cli_conversation_not_configured');
  }
  const { checkAcpSession } = await import('../adapters/conversation/provider.mjs');
  try { await checkAcpSession(target); }
  catch (error) {
    throw new RequestError(/^host_[a-z_]+$/u.test(error.message) ? error.message : 'host_session_access_failed');
  }
}

async function handleWindow(name, args, signal) {
  const receive = name === 'weixin_window_receive';
  if (!args || typeof args !== 'object' || Array.isArray(args) || (receive
    ? Object.keys(args).some(key => key !== 'wait_ms') ||
      (args.wait_ms !== undefined && (!Number.isInteger(args.wait_ms) || args.wait_ms < 0 || args.wait_ms > 20_000))
    : Object.keys(args).some(key => !['event_id', 'claim', 'text', 'model'].includes(key)) ||
      !['event_id', 'claim'].every(key => typeof args[key] === 'string' && /^[a-f0-9-]{36}$/u.test(args[key])) ||
      typeof args.text !== 'string' || !args.text.trim() || args.text.length > 4000 ||
      (args.model !== undefined && !confirmedConversationModel(args.model)))) throw new RequestError('invalid_arguments');
  const { loadConversationConfig } = await import('../adapters/conversation/service.mjs');
  let config;
  try { config = loadConversationConfig({ allowUnassigned: true }); }
  catch { throw new RequestError('invalid_conversation_config'); }
  const target = config.targets.find(value => value.kind === 'current-window' && value.sessionId === windowId);
  if (!target) throw new RequestError('window_not_registered');
  const { accounts } = await (useDefaultProfile ? callDefault('weixin_channel_status', {}, signal) : call('weixin_channel_status', {}, signal));
  const account = accounts.find(value => value.account_id === config.account && value.state === 'online');
  if (!account || (config.conversation && config.conversation !== account.conversation_id)) throw new RequestError('conversation_not_bound');
  try {
    return await runWindowTool({ config: { ...config, conversation: account.conversation_id },
      target, secret: process.env[target.tokenEnv], name, args, signal });
  } catch (error) {
    throw new RequestError(/^(?:window_[a-z_]+|event_wait_cancelled)$/u.test(error.message) ? error.message : 'window_router_unavailable');
  }
}

async function callDefault(name, args, signal) {
  const settings = readDefaultProfile();
  if (!settings) {
    if (name !== 'weixin_channel_status') throw new RequestError('connector_unavailable');
    return { accounts: [{ account_id: defaultAccount, state: 'unbound' }],
      link_format: 'text', receive_types: ['text'], send_types: ['text', 'link'] };
  }
  const invoke = createChannelClient({ port: settings.WX_MCP_PORT, secret: settings.WX_MCP_TOKEN });
  try { return await invoke(name, args, signal); }
  catch (error) {
    if (!(error instanceof RequestError) || error.message !== 'channel_unavailable' || !hasDefaultBinding(settings)) throw error;
    if (readSetupState(settings.WX_MCP_DATA_DIR)?.state === 'expired') throw new RequestError('wechat_authorization_expired');
    await launchDefaultSetup({ resumeOnly: true });
    return invoke(name, args, signal);
  }
}
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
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
      if (workspace?.state === 'relay_rate_limited') {
        return formatToolResult({ code: 'relay_rate_limited', message: localize(language,
          '免费临时转发暂时限制创建新隧道，微信桥稍后会重试。普通微信聊天可以继续。',
          'The free relay is temporarily limiting new tunnels. Weixin Bridge will retry later. Regular WeChat chat can continue.') }, true);
      }
    } catch { /* Report the same safe diagnostic for an unreadable or unstarted service. */ }
    return formatToolResult({ code: 'form_service_unavailable', message: localize(language,
      '扫码授权后，请先在手机微信里发送「你好」。微信桥会自动配置工作台。', 'After scanning, send “Hello” from WeChat on your phone. The workspace is set up automatically.') }, true);
  }
  let output, isError = false;
  try {
    if (windowTools.some(tool => tool.name === name)) {
      output = await handleWindow(name, args, signal);
    } else if (useDefaultProfile && name === connectTool.name) {
      if (Object.keys(args).some(key => !['repair', 'mode'].includes(key)) ||
          (args.repair !== undefined && typeof args.repair !== 'boolean') ||
          (args.mode !== undefined && !['current_chat', 'cli_session'].includes(args.mode))) {
        throw new RequestError('invalid_arguments');
      }
      if (args.mode === 'cli_session') await verifyCliSetup();
      output = await launchDefaultSetup({ repair: args.repair === true, hostName: pairingHostName(),
        mode: args.mode === 'current_chat' && windowTools.length ? undefined : args.mode });
      if (args.mode === 'current_chat') {
        output = { ...output, mode: args.mode, route_status: windowTools.length ? 'configured' : 'not_registered',
          next_action: output.state === 'online' ? 'wait_in_current_chat' : 'finish_wechat_pairing',
          message: localize(language,
            '微信授权在线后，在当前窗口开启静默等待。收到消息就处理并回复原微信，随后继续等待。',
            'Once WeChat is online, start silent waiting in this window. Process each incoming message, reply in the original WeChat chat, then continue waiting.') };
      }
      if (args.mode === 'cli_session') output = { ...output, mode: args.mode, route_status: 'session_verified' };
      if (args.mode === 'cli_session' && output.state === 'online') {
        output.message = localize(language,
          '已复用微信授权，CLI 会话可以恢复。请启动或重启已登记的对话适配器，再发消息确认自动回复。',
          'Existing WeChat authorization was reused and the CLI session can resume. Start or restart its configured conversation adapter, then send a message to verify automatic replies.');
      }
    } else {
      if (windowTools.length && routerOnlyTools.has(name)) throw new RequestError('window_route_required');
      let request = name === 'weixin_send_message' && Object.hasOwn(args, 'current_chat') ? signedReply(args) : args;
      if (!validArguments(name, request)) throw new RequestError('invalid_arguments');
      if (name === 'weixin_read_events' && request.window_title !== undefined) {
        const title = request.window_title.trim();
        if (!title || title.length > 56 || !(request.wait_ms > 0)) throw new RequestError('invalid_arguments');
        request = { ...request, window_title: displayHost() + ' · ' + title };
      }
      const waitSignal = name === 'weixin_read_events' && request.wait_ms > 0 ? signal : undefined;
      output = await (useDefaultProfile ? callDefault(name, request, waitSignal) : call(name, request, waitSignal));
    }
  } catch (error) {
    isError = true;
    output = { code: error instanceof RequestError ? error.message : 'channel_unavailable' };
    if (output.code === 'cli_conversation_not_configured') {
      output.message = localize(language,
        '请先选择已登录的独立 CLI 会话。用管理员工具 weixin_admin_list_preset_sessions 查会话，再用 weixin_admin_set_host_preset 登记。',
        'Choose a signed-in standalone CLI session first. Use the administrator tools weixin_admin_list_preset_sessions to find it and weixin_admin_set_host_preset to register it.');
    }
  }
  return formatToolResult(output, isError);
});
await server.connect(new StdioServerTransport());
