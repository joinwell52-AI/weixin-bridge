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
import { confirmedConversationModel, conversationLabel, conversationModelPattern, validConversationName } from '../adapters/conversation/config.mjs';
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
    '带 reply_to 的文字回复默认加上【宿主·小桥】。正文只写回答。确知对话名或模型时可用 current_chat 补充。仅在要求原样回包时传 verbatim: true。',
    'Text replies with reply_to get a host signature by default. Send only the answer in the body. Use current_chat to include a known title or model. Set verbatim: true only for an exact reply.'),
  inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties,
    verbatim: { type: 'boolean', description: localize(language, '设为 true 时原样发送文字。', 'Set true to send the reply text unchanged.') },
    current_chat: {
    type: 'object', additionalProperties: false, properties: {
      title: { type: 'string', minLength: 1, maxLength: 60 },
      model: { type: 'string', minLength: 1, maxLength: 100, pattern: conversationModelPattern,
        description: localize(language, '模型显示名，例如 Gemini 4 Neon 或 gpt-6.2-sol。',
          'Model display name, e.g. Gemini 4 Neon or gpt-6.2-sol.') }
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
    model: { type: 'string', minLength: 1, maxLength: 100, pattern: conversationModelPattern }
  } }
}] : [];
const routerOnlyTools = new Set(['weixin_read_events', 'weixin_ack_events', 'weixin_send_message']);
const connectTool = {
  name: 'weixin_connect',
  description: localize(language,
    '连接微信并统一走扫码确认（默认不静默复用已有绑定；仅在明确复用在线通道时传 reuse: true）。支持通过 account_id（默认 weixin，如 weixin2）一键弹出浏览器二维码绑定多个微信号。推荐 current_chat（当前窗口按聊天线路收发），也可选择 cli_session（登记独立 CLI 会话，后台自动续聊）。',
    'Connect WeChat with QR scan confirmation (does not silently reuse an existing binding by default; pass reuse: true only when explicitly reusing an online channel). Supports custom account_id (default: weixin, e.g. weixin2) for one-click multi-account browser QR pairing. Use current_chat for per-chat MCP messaging, or cli_session for automatic replies through a registered standalone CLI session.'),
  inputSchema: { type: 'object', properties: {
    account_id: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_.-]+$',
      description: localize(language, '可选，微信账号别名，默认 weixin；新增第二个微信号可传 weixin2。',
        'Optional WeChat account alias (default: weixin). Pass e.g. weixin2 to pair an additional WeChat account.') },
    repair: { type: 'boolean' },
    reuse: { type: 'boolean', description: localize(language, '仅在明确要求复用已有在线绑定而不扫码确认时设为 true。', 'Set true only to explicitly reuse an existing online binding without QR confirmation.') },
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
  '微信桥把微信接到宿主。扫码只授权微信收发。当前 IDE 对话通过 MCP 按需收发，自动回复需要另行登记支持续聊的会话。当用户要求「连接微信 / 绑定微信」时，必须先调 weixin_channel_status 检查本机已接入账号：若用户已明确指明具体账号或要求扫码加新号，直接按指定执行；若本机尚无已绑定账号，直接调 weixin_connect 弹窗扫码；若本机已有 1 个或多个已接入账号且用户未明确指定，严禁擅自默认绑定，必须先列出已接入的账号清单并询问用户选择「接入哪个已绑定账号」还是「扫码接入全新微信号（传入新 account_id 如 weixin2/weixin3 调 weixin_connect）」。',
  '回复微信时，用原消息的账号、会话和 event_id 作为 reply_to。微信桥自动给文字回复加宿主署名。只有用户要求原样回复时，才传 verbatim: true。新安装扫码后，请用户在手机发「你好」。默认当前窗口模式下，微信桥处理欢迎语、帮助、线路、工作台、我的文件和称呼口令。',
  '如果投递仍在排队，可用 weixin_delivery_status 查回执。只有消息已处理后，才用 weixin_ack_events 确认连续处理完成的游标。单纯查收时，不要确认未处理的消息。accepted 表示微信平台受理，手机实收需要核对。',
  '用户要求绑定当前聊天并持续接收时，在微信授权在线后启动本窗口的静默等待。严禁用 AI 模型或子代理循环空等 weixin_read_events（会消耗模型额度）；支持后台命令的宿主必须运行内置零额度等待命令 weixin-bridge-service wait --title "<当前对话真实标题>" --host "<宿主名>"（底层使用 wait_ms 最长 20000 毫秒长轮询，绝不编造别称、不省略标题裸轮询），空结果在本地进程内静默循环（0 额度），仅在收到非空事件打印 JSON 并退出时唤醒主对话。多个聊天同时等待互不冲突，微信发「线路」按真实窗口名称列出、「选 1」切换，工作台也可点选切换；窗口主动断开时自动移除线路。收到消息则处理、回复原微信（通过 current_chat 传真实窗口名与模型名，正文不要重复手写抬头），并必须在当前聊天窗口同步展示收到的微信消息原文与回复内容（不可只藏在后台或折叠工具调用中），确认游标后再重新拉起本地等待。宿主无法保持后台任务时，明确说明当前只能按需收发。',
  '用户发「工作台」时调用 weixin_open_workbench。若转发不可用，明确告知链接尚未发出。'
].join('\n'), [
  'Weixin Bridge connects WeChat to the host. Pairing authorizes messaging. The current IDE chat uses MCP on demand. Automatic replies require a separately registered session that supports resumption. When the user asks to connect or bind WeChat, always call weixin_channel_status first: if the user explicitly named an account or asked to scan a new WeChat, proceed directly; if no account is bound yet, call weixin_connect for QR pairing; if one or more accounts are already bound and the user did not specify which one, never bind a default account silently—list the bound accounts and ask whether to attach to an existing account or scan a brand-new WeChat account (passing a new account_id such as weixin2/weixin3 to weixin_connect).',
  'Reply using the original account, conversation and event_id as reply_to. Text replies are signed automatically. Set verbatim: true only when asked for an exact reply. After first-time pairing, ask the user to send “Hello” in WeChat. In the default current-chat setup, Weixin Bridge handles welcome, help, sessions, workspace, My files and preferred-name commands.',
  'If a delivery is queued, use weixin_delivery_status to check it. Use weixin_ack_events only after processing all messages through that cursor. When only checking messages, do not acknowledge unprocessed events. Accepted means WeChat accepted delivery. Confirm device receipt separately.',
  'When the user asks to link this chat and keep receiving, start waiting in this chat once the WeChat connection is online. Never loop empty weixin_read_events calls with an AI model or subagent (that burns model quota); if the host can run background shell commands, run the built-in zero-quota waiter `weixin-bridge-service wait --title "<real chat title>" --host "<host>"` (long-polling with wait_ms up to 20000 ms; always read the real chat title from the host — never invent an alias or poll without a title). It loops locally with zero token usage and prints JSON and exits only when events arrive; actively disconnecting removes the route immediately. When a message arrives, handle it, reply in the original WeChat conversation (passing the real title and model in current_chat without duplicating the header in the body), always display both the received WeChat message and your reply visibly in the current chat transcript, acknowledge the event, then start the waiter again. If the host cannot keep a task running, report that messaging is on demand.',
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
  const { current_chat: chat = {}, verbatim = false, ...message } = args;
  if (!validArguments('weixin_send_message', message) || typeof verbatim !== 'boolean') throw new RequestError('invalid_arguments');
  const textReply = message.reply_to && message.content.type === 'text';
  if (!textReply || verbatim) return message;
  if (!chat || typeof chat !== 'object' || Array.isArray(chat) ||
      Object.keys(chat).some(key => !['title', 'model'].includes(key))) throw new RequestError('invalid_arguments');
  for (const [field, validate] of [['title', validConversationName], ['model', confirmedConversationModel]]) {
    if (chat[field] !== undefined && !validate(chat[field])) {
      const error = new RequestError('invalid_arguments');
      error.field = 'current_chat.' + field;
      throw error;
    }
  }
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
      if (Object.keys(args).some(key => !['account_id', 'repair', 'reuse', 'mode'].includes(key)) ||
          (args.account_id !== undefined && (typeof args.account_id !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(args.account_id))) ||
          (args.repair !== undefined && typeof args.repair !== 'boolean') ||
          (args.reuse !== undefined && typeof args.reuse !== 'boolean') ||
          (args.mode !== undefined && !['current_chat', 'cli_session'].includes(args.mode))) {
        throw new RequestError('invalid_arguments');
      }
      if (args.mode === 'cli_session') await verifyCliSetup();
      output = await launchDefaultSetup({ accountId: args.account_id ?? defaultAccount,
        repair: args.repair === true, reuse: args.reuse === true, hostName: pairingHostName(),
        mode: args.mode === 'current_chat' && windowTools.length ? undefined : args.mode });
      if (args.mode === 'current_chat') {
        output = { ...output, mode: args.mode, route_status: windowTools.length ? 'configured' : 'not_registered',
          next_action: output.state === 'online' ? 'wait_in_current_chat' : 'finish_wechat_pairing',
          message: localize(language,
            '微信授权在线后，在当前窗口开启静默等待。收到消息就处理、回复原微信并在当前聊天窗口同步展示收发内容，随后继续等待。',
            'Once WeChat is online, start silent waiting in this window. Process each incoming message, reply in the original WeChat chat, display the received message and reply in this chat window, then continue waiting.') };
      }
      if (args.mode === 'cli_session') output = { ...output, mode: args.mode, route_status: 'session_verified' };
      if (args.mode === 'cli_session' && output.state === 'online') {
        output.message = localize(language,
          '已复用微信授权，CLI 会话可以恢复。请启动或重启已登记的对话适配器，再发消息确认自动回复。',
          'Existing WeChat authorization was reused and the CLI session can resume. Start or restart its configured conversation adapter, then send a message to verify automatic replies.');
      }
    } else {
      if (windowTools.length && routerOnlyTools.has(name)) throw new RequestError('window_route_required');
      let request = name === 'weixin_send_message' ? signedReply(args) : args;
      if (!validArguments(name, request)) throw new RequestError('invalid_arguments');
      if ((name === 'weixin_read_events' || name === 'weixin_ack_events') && request.window_title !== undefined) {
        const title = request.window_title.trim();
        if (!title || title.length > 56 || (name === 'weixin_read_events' && !(request.wait_ms > 0))) throw new RequestError('invalid_arguments');
        request = { ...request, window_title: displayHost() + ' · ' + title };
      }
      const waitSignal = name === 'weixin_read_events' && request.wait_ms > 0 ? signal : undefined;
      output = await (useDefaultProfile ? callDefault(name, request, waitSignal) : call(name, request, waitSignal));
    }
  } catch (error) {
    isError = true;
    output = { code: error instanceof RequestError ? error.message : 'channel_unavailable' };
    if (error instanceof RequestError && error.field) output.field = error.field;
    if (output.code === 'cli_conversation_not_configured') {
      output.message = localize(language,
        '请先选择已登录的独立 CLI 会话。用管理员工具 weixin_admin_list_preset_sessions 查会话，再用 weixin_admin_set_host_preset 登记。',
        'Choose a signed-in standalone CLI session first. Use the administrator tools weixin_admin_list_preset_sessions to find it and weixin_admin_set_host_preset to register it.');
    }
  }
  return formatToolResult(output, isError);
});
await server.connect(new StdioServerTransport());
