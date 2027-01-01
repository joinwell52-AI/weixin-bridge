import {openRelaySettings} from './relay-settings.mjs';
import { hostRegistry } from './host-registry.mjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createChannelClient } from './http.mjs';
import { RequestError } from './channel.mjs';
import { listTools, validArguments } from './tools.mjs';
import { localize, readLanguage } from './language.mjs';
import { defaultProfileDirectory, defaultAccount, readDefaultProfile, readSetupState } from './setup.mjs';
import { hasDefaultBinding, launchDefaultSetup, watchSetup } from './setup-launcher.mjs';
import { defaultWorkspaceEnabled, readWorkspaceRuntime, workspaceRelayStarting } from './default-workspace.mjs';
import { confirmedConversationModel, conversationLabel, conversationModelPattern, validConversationName } from '../adapters/conversation/config.mjs';
import { runWindowTool } from '../adapters/conversation/window-queue.mjs';
import { createHostGroup, reservePersonalRoute } from '../adapters/conversation/workbench-rooms.mjs';
import { validGroupName } from './chat-commands.mjs';
import {
  createFormsToolCaller,
  formatToolResult,
  formToolRoutes,
  listFormTools,
  readFormsConnection
} from '../adapters/conversation/forms-mcp.mjs';
import { desktopQueueTarget } from '../adapters/conversation/provider.mjs';
import { registerGroupQueue, registerQueue } from '../adapters/conversation/desktop-queue.mjs';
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
const registry = useDefaultProfile ? hostRegistry() : null;
if (registry?.directory) {
  if (defaultProfileDirectory() !== registry.directory) {
    for(const key of ['WX_CONVERSATION_CONFIG','WX_CONVERSATION_FORMS_ENV','WX_CONVERSATION_DATA_DIR'])delete process.env[key];
  }
  process.env.WX_MCP_DATA_DIR = registry.directory;
  process.env.WX_BRIDGE_REGISTRY = registry.file;
}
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
const routerOnlyTools = new Set(['weixin_read_events', 'weixin_ack_events', 'weixin_send_message', 'weixin_resend_message']);
const chatIdPattern = /^[A-Za-z0-9_.-]{1,128}$/u;
const connectTool = {
  name: 'weixin_connect',
  description: localize(language,
    '新对话先二选一，个人线路或群聊线路。选定线路后再选账号。复用微信授权传 account_id 和 reuse: true，新增微信传 account_id: new。每个新对话独立登记，默认接入当前聊天，无需询问 CLI。Windows Codex 个人和群聊线路均自动走 Queue。',
    'First select personal or group chat. Then select an existing WeChat account with account_id and reuse: true, or pair a new one with account_id: new. Each chat gets a distinct route.'),
  inputSchema: { type: 'object', properties: {
    account_id: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_.-]+$',
      description: localize(language, '可选，微信账号别名，默认 weixin；新增第二个微信号可传 weixin2。',
        'Optional WeChat account alias (default: weixin). Pass e.g. weixin2 to pair an additional WeChat account.') },
    repair: { type: 'boolean' },
    reuse: { type: 'boolean', description: localize(language, '仅在明确要求复用已有在线绑定而不扫码确认时设为 true。', 'Set true only to explicitly reuse an existing online binding without QR confirmation.') },
    route_type: { enum: ['personal', 'group'], description: localize(language, '新聊天接入必选：个人线路或群聊线路。', 'Select a personal or group chat route when connecting a new chat.') },
    window_id: { type: 'string', pattern: chatIdPattern.source, description: localize(language, '宿主聊天 ID。Codex/CodexMM 使用当前聊天命令环境的 $env:CODEX_THREAD_ID，严禁传微信 conversation_id、昵称或猜测值。', 'Host chat ID. For Codex/CodexMM use the current shell’s $env:CODEX_THREAD_ID. Never use a WeChat conversation_id, nickname or guess.') },
    group_name: { type: 'string', minLength: 1, maxLength: 60, description: localize(language, '群聊线路必填，由创建者指定的群聊名称。', 'Required for a group chat route. The creator names the group.') },
    mode: { enum: ['current_chat', 'cli_session'], default: 'current_chat',
      description: localize(language, '默认 current_chat，直接接入当前聊天，不要询问接入模式。仅用户明确要求独立 CLI 会话时才传 cli_session。',
        'Default to current_chat. Do not ask for a mode. Use cli_session only on explicit request.') }
  }, additionalProperties: false }
};
const initializeTool = {
  name: 'weixin_initialize',
  description: localize(language,
    '查看共享配置、主管理端和重置范围。打开本机设置供用户确认，不直接初始化。普通接入使用 weixin_connect。',
    'Show the shared profile and reset scopes. Only the local user can confirm changes in settings. Use weixin_connect for pairing.'),
  inputSchema: { type: 'object', properties: {window_id:{type:'string',pattern:chatIdPattern.source,description:'传当前宿主真实聊天 ID 以启用单条重置，不得猜测。'}}, additionalProperties: false }
};
let forms;
const formsEnv = registry && !registry.directory ? undefined : process.env.WX_CONVERSATION_FORMS_ENV;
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
if (useDefaultProfile && registry?.directory && !forms) {
  try { autoWorkspace = defaultWorkspaceEnabled(readDefaultProfile()?.WX_MCP_CONFIG); }
  catch { /* Leave profile diagnostics to the existing connection tools. */ }
}
const settingsTool = {
  name:'weixin_relay_settings',
  description:localize(language,'用户在电脑说「微信桥设置」「打开微信桥设置」或要求设置链接权限、主动通知、转发时，在本机浏览器打开微信桥设置，设置主动通知或选择转发方式。只能由电脑用户在页面上修改配置，不向微信发送管理链接。','Open local link, notification and relay settings in the desktop browser. Never forward the administration URL.'),
  inputSchema:{type:'object',properties:{},additionalProperties:false}
};
let settingsPage;
const approvalPages=new Map();
export const tools = [...(useDefaultProfile ? [connectTool, initializeTool, settingsTool] : []),
  ...baseTools.filter(tool => !windowTools.length || !routerOnlyTools.has(tool.name)), ...windowTools,
  ...(forms?.tools ?? (autoWorkspace ? listFormTools(language) : []))];
export const instructions = localize(language, [
  '先用 weixin_channel_status 查账号，再用无参 weixin_connect 获取线路选项。用户未明确类型时原样展示 choices，第一步只有个人线路和群聊线路，禁止把扫码、复用账号、CLI 模式列成线路。第二步再选微信账号，按 choices.label 展示称呼、账号和状态，严禁擅自默认绑定。同一个微信号可有多个个人线路，每个话题对应独立聊天。群聊只能新建，必须提供独立新对话和群名。只选择群主微信号，禁止提供复用群聊选项。Codex 返回 codex-queue 时自动续聊，禁止另挂等待或重复回包。',
  '仅对已授权的 Dot 直连对话，优先用 core/dot-guide.ps1 引导加入微信、退出微信、恢复、参加已有群，分别传 -Intent join、exit、join、groups，-ProfileDir 用已核实的原目录，首次 -Label 用真实对话名。新用户和停掉后重登记无需旧配置，只有仍有效的旧版主 Dot 加 -Main，独立对话用真实 CODEX_THREAD_ID。只展示 message 和编号 choices，等用户选择后同入口传 -Step 上次的step -Choice 序号，绝不代选。按 docs/dot-direct.md 执行 listener 指示，查实心跳才报在线。授权不明或能力不足时停止并解释。新建群仍走常规接入。',
  '回复微信时，用原消息的账号、会话和 event_id 作为 reply_to。微信桥自动给文字回复加宿主署名。只有用户要求原样回复时，才传 verbatim: true。新安装扫码后，请用户在手机发「你好」。默认当前窗口模式下，微信桥处理欢迎语、帮助、线路、工作台、我的文件和称呼口令。',
  '文件交付遵循用户指定格式。个人 Codex Queue 本轮交付目录内的原文件不限格式，超过 16 MiB 自动走「我的文件」下载。Excel 直接发 .xlsx 原文件，微信可预览。除非用户明确要求 PDF，不要转 PDF，也不要因链接不支持而改格式。Word、PPT、PDF 发原文件，图片发原图。HTML 文章提供在线链接和原文件。在线填写、登记、提交优先用即页 weixin_create_form。商品用 weixin_create_form 先查 list_products:true，再以同一 event 和 product_ref 发页。用 weixin_get_form_result 回读购买意向，不代表下单。Queue 由微信桥回传，勿重复发送。',
  '如果投递仍在排队，可用 weixin_delivery_status 查回执。只有消息已处理后，才用 weixin_ack_events 确认连续处理完成的游标。单纯查收时，不要确认未处理的消息。accepted 表示微信平台受理，手机实收需要核对。',
  '仅其他窗口模式下，用户要求绑定当前聊天并持续接收时，在微信授权在线后启动本窗口的静默等待。严禁用 AI 模型或子代理循环空等 weixin_read_events（会消耗模型额度）；支持后台命令的宿主必须运行内置零额度等待命令 weixin-bridge-service wait --profile-dir "<listener_profile_dir>" --window-id "<listener_window_id>" --account "<account_id>" --title "<当前对话真实标题>" --host "<宿主名>"（底层使用 wait_ms 最长 20000 毫秒长轮询，绝不编造别称、不省略标题裸轮询），空结果在本地进程内静默循环（0 额度），仅在收到非空事件打印 JSON 并退出时唤醒主对话。多个聊天同时等待互不冲突，微信发「线路」按真实窗口名称列出、「选 1」切换，工作台也可点选切换；窗口主动断开时自动移除线路。收到消息则处理、回复原微信（通过 current_chat 传真实窗口名与模型名，正文不要重复手写抬头），并必须在当前聊天窗口同步展示收到的微信消息原文与回复内容（不可只藏在后台或折叠工具调用中），确认游标后再重新拉起本地等待。宿主无法保持后台任务时，明确说明当前只能按需收发。',
  '用户发「工作台」时调用 weixin_open_workbench。若转发不可用，明确告知链接尚未发出。',
  '消息带 room 时，这是群聊消息。room.history 是共享记录，room.mentions 是被点名的助手。若 room.delegated 为 true，由本聊天直接回答，可分析群内公开资料并使用只读公开联网搜索或天气工具。仅搜索必要的公开关键词，不向外部发送群名、成员身份、聊天原文或文件。勿读取或引用个人聊天、私有文件，勿执行命令或改动文件。用原消息的 reply_to 和 room_assistant 回传公开答复。每条答复使用独立 request_id。'
].join('\n'), [
  'Check weixin_channel_status, then call weixin_connect without arguments for the two route choices. Unless specified, show only personal or group chat first. Ask about account reuse or QR pairing separately. Show account choice labels verbatim. Reusing authorization creates a distinct route, never a copy of an existing chat. Groups need a dedicated chat and name. In codex-queue mode never start a second listener or send duplicate replies.',
  'Only for authorized direct Dot chats, use core/dot-guide.ps1 with -ProfileDir and -Intent join (also resume), exit or groups. Use the actual title for -Label. Only an active legacy primary Dot uses -Main. New or disconnected conversations use their own identity. Show message and numbered choices, wait for the user and pass -Step and -Choice. Follow listener instructions in docs/dot-direct.md and verify the heartbeat before reporting online. Stop if identity or access is unclear.',
  'Reply using the original account, conversation and event_id as reply_to. Text replies are signed automatically. Set verbatim: true only when asked for an exact reply. After first-time pairing, ask the user to send “Hello” in WeChat. In the default current-chat setup, Weixin Bridge handles welcome, help, sessions, workspace, My files and preferred-name commands.',
  'Honor the requested format. Personal Codex Queue accepts any file format and sends files over 16 MiB through My files. Send the original .xlsx attachment for WeChat preview. Never convert it to PDF unless explicitly requested, even if link sharing is unavailable. Send original Word, PowerPoint, PDF and image files. Deliver HTML articles as a link plus the original file. Prefer weixin_create_form for online entry and submission. For products use weixin_create_form with list_products:true then event + product_ref. Read interest (not orders) via weixin_get_form_result. Queue handles delivery, so do not send duplicates.',
  'If a delivery is queued, use weixin_delivery_status to check it. Use weixin_ack_events only after processing all messages through that cursor. When only checking messages, do not acknowledge unprocessed events. Accepted means WeChat accepted delivery. Confirm device receipt separately.',
  'Only for non-Queue windows, when the user asks to link this chat and keep receiving, start waiting in this chat once the WeChat connection is online. Never loop empty weixin_read_events calls with an AI model or subagent (that burns model quota); if the host can run background shell commands, run the built-in zero-quota waiter `weixin-bridge-service wait --profile-dir "<listener_profile_dir>" --window-id "<listener_window_id>" --account "<account_id>" --title "<real chat title>" --host "<host>"` (long-polling with wait_ms up to 20000 ms; always read the real chat title from the host — never invent an alias or poll without a title). It loops locally with zero token usage and prints JSON and exits only when events arrive; actively disconnecting removes the route immediately. When a message arrives, handle it, reply in the original WeChat conversation (passing the real title and model in current_chat without duplicating the header in the body), always display both the received WeChat message and your reply visibly in the current chat transcript, acknowledge the event, then start the waiter again. If the host cannot keep a task running, report that messaging is on demand.',
  'For a workspace request, call weixin_open_workbench. If the relay is unavailable, say that no link was sent.',
  'An event with room is a room turn. Use room.history as shared context and room.mentions to identify requested assistants. If room.delegated is true, answer in this chat using shared room information and read-only public web or weather searches. Search only public keywords. Never transmit chat text, identities or files, access private conversations or files, run commands or modify files. Return public answers using the original reply_to and room_assistant. Give each answer its own request_id.'
].join('\n')) + (useDefaultProfile ? '\n' + localize(language,
  '所有宿主共用微信桥。只有明确要求初始化时使用 weixin_initialize，在本机设置确认范围。禁止自动新建配置或代用户确认。',
  'Share the existing profile. Use weixin_initialize only on explicit request. Let the user confirm scope locally.') + '\n' + localize(language,
  '新聊天接入前先请用户选择个人线路或群聊线路。账号用 account_id，window_id 由宿主提供。Codex/CodexMM 在当前聊天执行 $env:CODEX_THREAD_ID 获取，禁止使用微信 conversation_id 或昵称；群聊还要请群主给群聊取名。微信已授权且用户选择该账号时传 reuse: true。扫码完成后以同样的线路参数和已确认的 account_id 重新调用一次，传 reuse: true 完成登记。若返回 codex-queue，禁止另起 wait。其他模式收到 listener_window_id 后用它启动 wait --window-id，并用返回的 account_id 启动 wait --account。个人和群聊等待均须传 --profile-dir "<返回的 listener_profile_dir>"，群聊标题使用返回的 group_name。',
  'Before connecting a new chat, ask the user to choose a personal or group chat route. Use account_id for WeChat and the host thread for window_id (Codex: read $env:CODEX_THREAD_ID in this chat, never the WeChat conversation_id). Ask the group owner to name the group. Set reuse: true for an authorized account the user selected. After scanning, repeat the same route arguments with the confirmed account_id and reuse: true to register. Never start wait for codex-queue. For other modes start wait with the returned listener_window_id and account_id. For both personal and group listeners pass --profile-dir "<listener_profile_dir>" and use group_name as the group title.') : '') +
  (windowTools.length ? '\n' + localize(language,
  '当前宿主已配置为窗口线路。仅用 weixin_window_receive 取得已分发给本窗口的微信消息，再用 weixin_window_reply 回传答复。原始收发游标由中央路由处理。',
  'This host is configured as a window route. Use weixin_window_receive for messages assigned to this window, then weixin_window_reply for answers. The central router owns the raw messaging cursor.') : '');
export const version = packageInfo.version;
let clientVersion;
const call = createChannelClient({ port: process.env.WX_MCP_PORT, secret: process.env.WX_MCP_TOKEN });
function pairingHostName() {
  if (process.env.WX_BRIDGE_HOST_NAME) return process.env.WX_BRIDGE_HOST_NAME;
  const client = clientVersion;
  const identity = [client?.name, client?.title].filter(Boolean).join(' ');
  if (/\b(?:antigravity|agy)\b/iu.test(identity)) return 'Antigravity IDE';
  if (/\bcodex(?:mm)?\b/iu.test(identity)) return 'Codex';
  if (/\bcursor\b/iu.test(identity)) return 'Cursor';
  return client?.title || client?.name;
}

function displayHost() {
  const identity = pairingHostName();
  return typeof identity === 'string' && /^[\p{L}\p{M}\p{N} ._-]{1,80}$/u.test(identity) ? identity : 'MCP';
}

// Reject incompatible chats before launching a QR flow. The write transaction
// checks again in case another window registers while pairing is under way.
function checkExistingChat(args, nativeQueue) {
  const settings = readDefaultProfile();
  if (!settings || !existsSync(join(settings.WX_MCP_DATA_DIR, 'channel.sqlite'))) return;
  const db = new DatabaseSync(join(settings.WX_MCP_DATA_DIR, 'channel.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (nativeQueue && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts'").get() &&
        db.prepare('SELECT 1 FROM accounts WHERE conversation=? COLLATE NOCASE').get(args.window_id)) {
      throw new RequestError('codex_thread_id_required');
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_route_chat_ids'").get()) return;
    const personal = db.prepare('SELECT account_id FROM personal_routes WHERE route_key=?').get(args.window_id);
    const group = db.prepare('SELECT r.name FROM room_route_chat_ids c JOIN rooms r ON r.room_id=c.room_id WHERE c.window_id=?').get(args.window_id);
    if ((group && args.route_type === 'personal') || (personal && args.route_type === 'group')) {
      throw new RequestError('route_type_conflict');
    }
    if (group && group.name !== validGroupName(args.group_name)) throw new RequestError('group_chat_already_bound');
    if (personal && args.account_id && personal.account_id !== args.account_id) throw new RequestError('personal_route_already_bound');
  } finally { db.close(); }
}

function registerConnectedRoute(args, accountId, queueTarget) {
  const profile = readDefaultProfile();
  const db = new DatabaseSync(join(profile.WX_MCP_DATA_DIR, 'channel.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3000');
    const account = db.prepare('SELECT id, epoch FROM accounts WHERE id=? AND active=1').get(accountId);
    if (!account) throw new RequestError('not_bound');
    if (args.route_type === 'personal') {
      const error = reservePersonalRoute(db, accountId, args.window_id, registry.status().host);
      if (error) throw new RequestError(error);
      if (queueTarget) {
        registerQueue(db, account, queueTarget);
        const pending=db.prepare('SELECT ticket FROM approval_setup WHERE route_key=? AND epoch=?').get(queueTarget.sessionId,account.epoch);
        if(pending)return {route_type:'personal',listener_window_id:args.window_id,approvalTicket:pending.ticket};
        if(db.prepare('SELECT 1 FROM personal_route_defaults_pending WHERE route_key=? AND epoch=?').get(queueTarget.sessionId,account.epoch))
          return {route_type:'personal',listener_window_id:args.window_id,route_defaults:'pending'};
      }
      return { route_type: 'personal', listener_window_id: args.window_id,
        ...(!queueTarget && args.mode !== 'cli_session' && { listener_profile_dir: profile.WX_MCP_DATA_DIR }) };
    }
    const room = createHostGroup(db, account, {
      name: validGroupName(args.group_name), windowId: args.window_id, host: registry.status().host
    }, language);
    if (!room.ok) throw new RequestError(room.code);
    if (queueTarget) registerGroupQueue(db, account, room.room_id, queueTarget);
    return { route_type: 'group', listener_profile_dir: profile.WX_MCP_DATA_DIR, listener_window_id: room.route_key, group_name: room.name,
      group_id: room.room_id, group_role: 'owner' };
  } finally { db.close(); }
}

function signedReply(args) {
  const { current_chat: chat = {}, verbatim = false, ...message } = args;
  if (!validArguments('weixin_send_message', message) || typeof verbatim !== 'boolean') throw new RequestError('invalid_arguments');
  const textReply = message.reply_to && message.content.type === 'text';
  if (!textReply || verbatim || message.room_assistant !== undefined) return message;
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
  const unbound = { accounts: [{ account_id: defaultAccount, state: 'unbound' }],
    link_format: 'text', receive_types: ['text'], send_types: ['text', 'link'] };
  const settings = readDefaultProfile();
  if (!settings) {
    if (name !== 'weixin_channel_status') throw new RequestError('connector_unavailable');
    return unbound;
  }
  const invoke = createChannelClient({ port: settings.WX_MCP_PORT, secret: settings.WX_MCP_TOKEN });
  try { return await invoke(name, args, signal); }
  catch (error) {
    if (!(error instanceof RequestError) || error.message !== 'channel_unavailable') throw error;
    const state = readSetupState(settings.WX_MCP_DATA_DIR)?.state;
    if (!hasDefaultBinding(settings)) {
      if (!state && name === 'weixin_channel_status') return unbound;
      throw error;
    }
    if (state === 'expired') throw new RequestError('wechat_authorization_expired');
    await launchDefaultSetup({ resumeOnly: true });
    return invoke(name, args, signal);
  }
}
export async function dispatch({ params }, { signal }) {
  const name = params.name;
  const args = params.arguments ?? {};
  if(registry && !registry.current())return formatToolResult({code:'shared_profile_changed',message:'共享配置已更新，请重新加载微信桥 MCP。'},true);
  if (registry && !registry.directory && ![settingsTool.name,initializeTool.name].includes(name)) {
    return formatToolResult({code:'shared_profile_required',message:'请打开微信桥设置选择共享配置，再重新加载微信桥 MCP。不要另行扫码。'},true);
  }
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
    } else if (useDefaultProfile && [settingsTool.name,initializeTool.name].includes(name)) {
      if(Object.keys(args).some(k=>name!==initializeTool.name || k!=='window_id' || typeof args[k]!=='string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(args[k])))throw new RequestError('invalid_arguments');
      settingsPage?.close();
      settingsPage=await openRelaySettings({registry,showHosts:name===initializeTool.name,windowId:args.window_id || process.env.CODEX_THREAD_ID,open:process.env.WX_BRIDGE_NO_BROWSER!=='1'});
      output={message:localize(language,'请在运行微信桥的电脑上打开设置页面。页面仅本机可用，30 分钟内有效。','Open relay settings on this computer. The page expires in 30 minutes.'),
        ...(process.env.WX_BRIDGE_NO_BROWSER==='1' && {local_url:settingsPage.url})};
      if(name===initializeTool.name) {
        const info=registry.status();
        Object.assign(output,{state:'confirmation_required',manager:info.manager,host:info.host,profile_directory:info.directory,
          message:info.directory ? ['当前微信桥由 '+info.manager+' 管理，已接入共享配置。','请在本机设置页面选择初始化范围：','1. 重置当前聊天线路','2. 重置 '+info.host+' 的全部线路',...(info.managerAccess?['3. 初始化整个微信桥（需要二次确认）']:[]),'前两项不影响其他宿主、微信账号及工作台数据。'].join('\n') : '请先在本机选择共享配置。',
          scopes:info.directory ? ['chat','host',...(info.managerAccess?['global']:[])] : ['select_profile']});
      }
    } else if (useDefaultProfile && name === connectTool.name) {
      const desktopCodex = process.platform === 'win32' && displayHost() === 'Codex';
      const nativeQueue = desktopCodex && ['personal', 'group'].includes(args.route_type) &&
        args.mode !== 'cli_session' && !windowTools.length;
      if (nativeQueue && (typeof args.window_id !== 'string' ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(args.window_id))) {
        throw new RequestError('codex_thread_id_required');
      }
      if (Object.keys(args).some(key => !['account_id', 'repair', 'reuse', 'mode', 'route_type', 'window_id', 'group_name'].includes(key)) ||
          (args.account_id !== undefined && (typeof args.account_id !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(args.account_id))) ||
          (args.repair !== undefined && typeof args.repair !== 'boolean') ||
          (args.reuse !== undefined && typeof args.reuse !== 'boolean') ||
          (args.mode !== undefined && !['current_chat', 'cli_session'].includes(args.mode)) ||
          (args.route_type !== undefined && !['personal', 'group'].includes(args.route_type)) ||
          (args.window_id !== undefined && (typeof args.window_id !== 'string' || !chatIdPattern.test(args.window_id))) ||
          (args.group_name !== undefined && (args.route_type !== 'group' || !validGroupName(args.group_name)))) {
        throw new RequestError('invalid_arguments');
      }
      if (!args.route_type && !args.repair) {
        return formatToolResult({ state: 'choose_route_type', message: localize(language,
          '请选择新对话的线路类型。选好后再选择微信账号。', 'Choose the route type first. Select a WeChat account afterwards.'), choices: [
          { route_type: 'personal', label: localize(language, '个人线路', 'Personal route') },
          { route_type: 'group', label: localize(language, '群聊线路', 'Group chat route') }
        ] }, false);
      }
      if (args.route_type && (!args.window_id || (args.route_type === 'group' && !args.group_name))) {
        throw new RequestError('route_details_required');
      }
      if (args.route_type === 'group' && (windowTools.length || args.mode === 'cli_session')) {
        throw new RequestError('group_requires_independent_chat');
      }
      if (args.route_type) checkExistingChat(args, nativeQueue);
      if (args.mode === 'cli_session') await verifyCliSetup();
      if (args.route_type && !args.repair && !args.account_id && !args.reuse) {
        const settings = readDefaultProfile();
        if (settings && hasDefaultBinding(settings)) {
          const { accounts } = await callDefault('weixin_channel_status', {}, signal);
          const existing = accounts.filter(a => a.state === 'online');
          if (existing.length) return formatToolResult({
            state: 'choose_account', route_type: args.route_type, window_id: args.window_id,
            ...(args.group_name && { group_name: args.group_name }),
            message: localize(language, '请选择微信账号。每个话题独立登记，群聊只能新建。', 'Choose an account. This chat gets a separate route.'),
            choices: [...existing.map(a => ({ account_id: a.account_id, reuse: true, label: localize(language,
              `${a.preferred_name || "未设置称呼"}（${a.account_id} · 在线）`,
              `${a.preferred_name || "Name not set"} (${a.account_id} · online)`) })),
              { account_id: 'new', reuse: false, label: localize(language, '扫码接入新微信号', 'Pair a new WeChat account') }]
          }, false);
        }
      }
      const target = nativeQueue ? await desktopQueueTarget(args.window_id).catch(() => {
        throw new RequestError('codex_queue_target_unavailable');
      }) : undefined;
      const mode = args.mode ?? 'current_chat';
      output = await launchDefaultSetup({ accountId: args.account_id ?? defaultAccount,
        queueThread: args.route_type === 'personal' ? target?.sessionId : undefined, repair: args.repair === true, reuse: args.reuse === true, hostName: pairingHostName(),
        mode: mode === 'current_chat' && windowTools.length ? undefined : mode });
      if (mode === 'current_chat' && args.route_type) {
        output = { ...output, mode, route_status: windowTools.length ? 'configured' : 'not_registered',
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
      if (args.route_type && output.state === 'online') {
        output = { ...output, ...registerConnectedRoute(args, output.account_id, target),
          route_status: args.mode === 'cli_session' ? 'session_verified' : 'registered' };
        if (args.route_type === 'personal' && output.listener_profile_dir) {
          output.listener_args = ['wait','--profile-dir',output.listener_profile_dir,'--window-id',output.listener_window_id,'--account',output.account_id];
          output.message = localize(language,
            '个人线路已登记。请在当前聊天用 weixin-bridge-service 按 listener_args 原样传参，追加 --title 真实聊天名和 --host 宿主名。监听成功后线路才在线，收到并处理消息后重新等待。无需重新扫码或初始化。',
            'Personal route reserved. Run weixin-bridge-service with listener_args in this chat, adding --title and --host. The route goes online when waiting starts. Start waiting again after each reply.');
        }
        if (args.route_type === 'group') {
          output.next_action = 'wait_in_group_chat';
          output.message = localize(language,
            '群聊「' + output.group_name + '」已登记，你是群主。使用返回的 listener_profile_dir 作为 --profile-dir 启动独立聊天监听后，在微信发「群聊帮助」查看命令。',
            'Group chat “' + output.group_name + '” is registered. You are its owner. Start the dedicated chat listener and send “/group help” in WeChat.');
        }
      } else if (args.route_type) {
        output = { ...output, route_type: args.route_type, next_action: 'finish_wechat_pairing' };
      }
      if (target) {
        const online = output.state === 'online';
        output = { ...output, mode: 'codex-queue', next_action: online ? 'check_queue_listener' : 'finish_wechat_pairing',
          message: localize(language, 'Codex 线路由微信桥通过 Queue 自动续聊，扫码后请在微信发「你好」。无需另挂静默等待。',
            'The bridge handles this Codex chat through Queue. Send Hello after pairing. Do not start a second listener.') };
      }
      if(output.route_defaults==='pending'){
        output.notification_setup=localize(language,
         '新个人线路上线后按账号策略自动开启电脑审批、微信审批和自动通知，无需再确认。可在微信桥设置中分别关闭。审批仍需 Codex 信任钩子。',
         'New personal routes automatically enable desktop approvals, WeChat approvals and task notifications under the account policy when online. Manage switches in settings. Codex hook trust is still required.');
      }
      if(output.approvalTicket){
        const ticket=output.approvalTicket;
        delete output.approvalTicket;
        output.approval_setup=localize(language,
          '请本人在电脑微信桥设置 → 主动通知中确认个人线路审批或选择仅聊天。确认前不会授权，请勿代选。',
          'Confirm approval forwarding or choose chat only in desktop notification settings. Leave the decision to the user.');
        if(registry?.status().managerAccess && process.env.WX_BRIDGE_NO_BROWSER!=='1' && !approvalPages.has(ticket)){
          try{
            const page=await openRelaySettings({registry,approvalTicket:ticket,windowId:args.window_id});
            approvalPages.set(ticket,page);
            setTimeout(()=>approvalPages.delete(ticket),30*60*1000).unref();
          }catch{ /* Registration remains usable through notification settings. */ }
        }
      }
      if (!output.notification_setup && !args.reuse && ['pairing','online'].includes(output.state)) {
        output.notification_setup = localize(language,
          '请提示用户可在电脑「微信桥设置 → 主动通知」选择此微信账号，打开主动通知，按需自定义。无需逐条线路配置。',
          'Manage notifications for this account in desktop Weixin Bridge settings. Confirm defaults or customize once for all routes.');
      }
    } else {
      if (windowTools.length && routerOnlyTools.has(name)) throw new RequestError('window_route_required');
      let request = name === 'weixin_send_message' ? signedReply(args) : args;
      if (!validArguments(name, request)) throw new RequestError('invalid_arguments');
      if ((name === 'weixin_read_events' || name === 'weixin_ack_events') && request.window_title !== undefined) {
        const title = request.window_title.trim();
        if (!title) throw new RequestError('invalid_arguments');
        const prefix = displayHost() + ' · ';
        const label = title.startsWith(prefix) ? title : prefix + title;
        if (label.length > 140) throw new RequestError('invalid_arguments');
        request = { ...request, window_title: label };
        // A titled one-shot poll still needs to enter the channel's route registration path.
        if (name === 'weixin_read_events' && !request.wait_ms) request.wait_ms = 1;
      }
      const waitSignal = name === 'weixin_read_events' && request.wait_ms > 0 ? signal : undefined;
      output = await (useDefaultProfile ? callDefault(name, request, waitSignal) : call(name, request, waitSignal));
    }
  } catch (error) {
    isError = true;
    output = { code: error instanceof RequestError ? error.message : 'channel_unavailable' };
    if (['codex_thread_id_required', 'codex_queue_target_unavailable'].includes(output.code)) {
      output.field = 'window_id';
      output.message = localize(language,
        (output.code === 'codex_thread_id_required' ? '需要当前 Codex 聊天 ID。' : '未能验证 Codex Queue 目标，请核对桌面连接和聊天 ID。') +
        '请在目标聊天执行 $env:CODEX_THREAD_ID，使用该值作为 window_id。不要使用微信 conversation_id、昵称或其他聊天的 ID。保留原账号授权，不要重新扫码或反复 repair。',
        'Verify the desktop connection and read $env:CODEX_THREAD_ID in the intended Codex chat for window_id. Never use a WeChat conversation_id, nickname or another chat. Do not rescan or retry repair.');
    }
    if (error instanceof RequestError && error.field) output.field = error.field;
    if (output.code === 'group_chat_already_bound') output.message = localize(language,
      '该对话已绑定群聊。请在新对话中创建另一个群聊。',
      'This conversation already has a group. Open a new chat to create another group.');
    if (output.code === 'host_chat_required') output.message = localize(language,
      '请在 Codex 新开独立对话，并使用该对话的真实 ID 建立群聊线路。',
      'Open a dedicated Codex chat and use its real thread ID for the group route.');
    if (output.code === 'route_details_required') output.message = localize(language,
      '请提供此聊天的真实 ID；群聊线路还需填写群聊名称。',
      'Provide the real chat ID and a group name for a group chat route.');
    if (output.code === 'route_type_conflict') output.message = localize(language,
      '此聊天已登记为另一种线路，请在独立聊天中创建新线路。',
      'This chat already has another route type. Create the new route in a separate chat.');
    if (output.code === 'cli_conversation_not_configured') {
      output.message = localize(language,
        '请先选择已登录的独立 CLI 会话。用管理员工具 weixin_admin_list_preset_sessions 查会话，再用 weixin_admin_set_host_preset 登记。',
        'Choose a signed-in standalone CLI session first. Use the administrator tools weixin_admin_list_preset_sessions to find it and weixin_admin_set_host_preset to register it.');
    }
  }
  return formatToolResult(output, isError);
}
let stopWatching;
export function activate(client) {
  clientVersion=client;
  if (!registry) return;
  const name = /codexmm/i.test([process.env.CODEX_HOME,clientVersion?.name,process.env.WX_BRIDGE_HOST_NAME].join(' ')) ? 'CodexMM' : displayHost();
  registry.attach(name);
  if (!registry.directory || process.env.WX_CONVERSATION_CONFIG) return;
  stopWatching = watchSetup(()=>registry.current());
  try {
    const settings = readDefaultProfile();
    if (settings && hasDefaultBinding(settings) && readSetupState(registry.directory)?.state!=='pairing') {
      void launchDefaultSetup({resumeOnly:true,noOpen:true}).catch(()=>console.error('shared_profile_resume_failed'));
    }
  } catch { console.error('shared_profile_unavailable'); }
};
export function shutdown(){for(const page of approvalPages.values())page.close();stopWatching?.(); settingsPage?.close(); registry?.close();};
