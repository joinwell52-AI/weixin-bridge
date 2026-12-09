#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { AdminError, createAdminConfig } from './admin-config.mjs';
import { defaultLanguage, languages, localize, readLanguage } from '../core/language.mjs';
import { hostPresetIds } from './conversation/host-presets.mjs';
import { hostConnectionMessage } from './conversation/connection-errors.mjs';
import { maxFormLinkTtlSeconds } from './conversation/forms.mjs';
import packageInfo from '../package.json' with { type: 'json' };

function toolDefinitions(language = readLanguage()) {
  const t = (chinese, english) => localize(language, chinese, english);
  const string = description => ({ type: 'string', minLength: 1, description });
  const directory = string(t('本机上的绝对路径。', 'Absolute path on the local host.'));
  const origin = string(t('HTTPS 源地址，省略路径和末尾斜杠。', 'HTTPS origin, without a path or trailing slash.'));
  const preset = { type: 'string', enum: hostPresetIds };
  const launcher = {
    command: string(t('可选的本机可执行文件或 JavaScript 入口绝对路径。', 'Optional absolute path to a local executable or JavaScript entry.')),
    args: { type: 'array', items: { type: 'string' }, maxItems: 29 }
  };
  const verification = {
    check_only: { type: 'boolean', description: t('只验证已有会话，验证后不写配置。', 'Verify the existing session without saving it.') },
    verify_connection: { type: 'boolean', default: true, description: t('默认先验证连接。设为 false 仅保存未验证配置。', 'Verify by default. Use false to save a configuration without verifying it.') }
  };
  const definitions = [
    ['weixin_admin_get_settings', t('读取微信桥的语言、转发、表单目录、对话目标和 CodeFlowMu 任务配置。',
      'Read the saved WXBR language, relay, form storage, conversation targets, and CodeFlowMu task settings.'), 'settings', {}, []],
    ['weixin_admin_list_conversations', t('查询此微信连接已登记的对话与当前选中项。',
      'List the registered chats and the selected target for this WeChat connection.'), 'listConversations', {}, []],
    ['weixin_admin_switch_conversation', t('切换此微信连接的对话。之后的消息发送到已选会话。',
      'Select a registered chat for this WeChat connection. New messages go to the selected chat.'), 'switchConversation',
      { name: string(t('已登记的对话名称。', 'The name of a registered chat.')) }, ['name']],
    ['weixin_admin_set_language', t('设置微信桥的默认语言。重新启动正在使用的相关组件后生效。',
      'Set the default language for Weixin Bridge. Restart the affected components you use.'), 'setLanguage',
      { language: { type: 'string', enum: languages } }, ['language']],
    ['weixin_admin_list_host_presets', t('列出内置的 AI 宿主接入和本机程序检测结果。',
      'List built-in AI host presets and detected local launchers.'), 'listHostPresets', {}, []],
    ['weixin_admin_list_preset_sessions', t('在指定工作目录查询已登录的 ACP 宿主会话。',
      'Discover existing sessions from a signed-in ACP host in the given workspace.'),
      'listPresetSessions', { preset, workspace: directory, ...launcher,
        cursor: string(t('上一页返回的会话列表游标。', 'Cursor returned by the previous session page.')) }, ['preset', 'workspace']],
    ['weixin_admin_set_host_preset', t('验证并登记内置宿主的已有会话，之后可从微信对话列表选择。',
      'Verify and register an existing chat using a built-in host preset so it can be selected from WeChat.'),
      'setHostPreset', { preset, name: string(t('微信对话列表中的名称。', 'Name shown in the WeChat conversation list.')),
        session_id: string(t('宿主已有会话的 ID。', 'ID of an existing host session.')), workspace: directory, ...launcher,
        endpoint: string(t('可选的云端会话 API 基址。', 'Optional cloud session API base URL.')),
        token_env: string(t('可选的云端凭据环境变量名。', 'Optional environment variable name for cloud credentials.')), ...verification
      }, ['preset', 'name', 'session_id']],
    ['weixin_admin_set_acp_target', t('登记本机 ACP v1 启动命令和已有会话，供微信续聊。',
      'Register a local ACP v1 agent command and an existing session for WeChat conversation continuation.'),
      'setAcpTarget', { name: string(t('微信会话列表显示的名称。', 'Name shown in the WeChat session list.')),
        command: string(t('可执行文件的绝对路径。', 'Absolute executable path.')),
        workspace: directory, session_id: string(t('已有 ACP 会话 ID。', 'Existing ACP session ID.')),
        host_name: string(t('可选的宿主显示名称。', 'Optional host display name.')),
        args: { type: 'array', items: { type: 'string' }, maxItems: 32 }, ...verification }, ['name', 'command', 'workspace', 'session_id']],
    ['weixin_admin_set_http_target', t('登记使用 HTTP 会话事件协议的已有云端会话。',
      'Register an existing cloud chat that uses the HTTP session events protocol.'),
      'setHttpTarget', {
        name: string(t('微信对话列表显示的名称。', 'Name in the WeChat conversation list.')),
        endpoint: string(t('HTTP 会话服务的 HTTPS API 基址。', 'HTTPS base URL for the session API.')),
        session_id: string(t('已有云端会话 ID。', 'Existing cloud session ID.')),
        token_env: string(t('本机凭据环境变量名，以 WX_CONVERSATION_HTTP_ 开头。',
          'Local credential environment variable name starting with WX_CONVERSATION_HTTP_.')),
        host_name: string(t('可选的宿主显示名称。', 'Optional host display name.')), ...verification
      }, ['name', 'endpoint', 'session_id', 'token_env']],
    ['weixin_admin_set_window_target', t('登记可主动等待微信任务的桌面聊天窗口。窗口与路由器各自读取同一线路的本机凭据。',
      'Register a desktop chat that waits for WeChat tasks. The window and router read the same local route capability.'),
      'setWindowTarget', {
        name: string(t('工作台中的线路名称。', 'Route name in the workspace.')),
        session_id: string(t('该窗口在线路中的稳定 ID。', 'Stable ID of the window route.')),
        host_name: string(t('宿主名称，例如 Cursor。', 'Host name, such as Cursor.')),
        token_env: string(t('独立的本机凭据环境变量名。', 'Unique local environment variable name for this route capability.'))
      }, ['name', 'session_id', 'host_name', 'token_env']],
    ['weixin_admin_set_relay', t('保存转发模式 0（免费）或 1（官方）。可选的源地址会覆盖此模式原有的地址。',
      'Save relay mode 0 (free) or 1 (official). An optional origin replaces that mode’s address.'),
      'setRelay', { mode: { type: 'integer', enum: [0, 1] }, origin }, ['mode']],
    ['weixin_admin_set_official_relay_tunnel', t('保存官方转发的 SSH 设置，由微信桥发布服务连接并重连。',
      'Save the SSH settings for the official relay. The Weixin Bridge publisher connects and reconnects.'),
      'setOfficialRelayTunnel', {
        host: string(t('转发服务器的主机名或 IPv4 地址。', 'Relay server hostname or IPv4 address.')),
        user: string(t('仅用于转发的 SSH 用户。', 'SSH account dedicated to forwarding.')),
        identity_file: string(t('本机 SSH 私钥文件的绝对路径。', 'Absolute path to the local SSH identity file.')),
        known_hosts_file: string(t('已核验服务器主机公钥文件的绝对路径。', 'Absolute path to the verified SSH known-hosts file.')),
        ssh_port: { type: 'integer', minimum: 1, maximum: 65535 },
        remote_port: { type: 'integer', minimum: 1, maximum: 65535 }
      }, ['host', 'user', 'identity_file', 'known_hosts_file']],
    ['weixin_admin_allow_origin', t('为一个已绑定的微信账号授权表单发布服务使用指定 HTTPS 源。',
      'Allow an HTTPS origin for the configured form publisher on one bound WeChat account.'),
      'addOrigin', { account: string(t('已配置的账号别名。', 'Configured account alias.')), origin }, ['account', 'origin']],
    ['weixin_admin_set_page_directory', t('设置新的表单和结果目录，并复制已有页面数据。操作前须停止表单发布服务。',
      'Save a new directory for forms and results and copy existing page data. The form publisher must be stopped.'),
      'setPageDirectory', { directory }, ['directory']],
    ['weixin_admin_set_file_limits', t('设置「我的文件」的单文件上限和每用户总容量，单位为 MiB。',
      'Set the My files size limit and per-user storage quota in MiB.'), 'setFileLimits',
      { max_file_mib: { type: 'integer', minimum: 1, maximum: 1024 },
        quota_mib: { type: 'integer', minimum: 1, maximum: 1048576 } }, ['max_file_mib', 'quota_mib']],
    ['weixin_admin_set_form_link_ttl', t('设置新生成的微信表单链接有效期，单位为秒。重启表单发布服务后生效。',
      'Set the lifetime of newly published WeChat form links, in seconds. Restart the form publisher to apply.'),
      'setFormLinkTtl', { ttl_seconds: { type: 'integer', minimum: 1, maximum: maxFormLinkTtlSeconds } }, ['ttl_seconds']],
    ['weixin_admin_grant_file_folder', t('向指定微信用户授权本机文件夹。用户可以查看和下载。',
      'Grant one WeChat user read-only access to a local folder.'), 'grantFileFolder',
      { account: string(t('已绑定的微信账号别名。', 'Bound WeChat account alias.')),
        name: string(t('在「我的文件」中显示的名称。', 'Folder name shown in My files.')), directory }, ['account', 'name', 'directory']],
    ['weixin_admin_revoke_file_folder', t('撤销指定微信用户对某个文件夹的访问。',
      'Revoke a WeChat user’s access to one local folder.'), 'revokeFileFolder',
      { account: string(t('已绑定的微信账号别名。', 'Bound WeChat account alias.')),
        name: string(t('已授权文件夹的名称。', 'Granted folder name.')) }, ['account', 'name']],
    ['weixin_admin_set_task_window', t('将此适配器绑定到 CodeFlowMu 宿主授权的一个根任务聊天窗口。',
      'Bind this CodeFlowMu adapter to one root task chat authorized by the CodeFlowMu host.'),
      'setTaskWindow', { task_id: string(t('宿主授权的根任务 ID，以 TASK- 开头。',
        'The authorized CodeFlowMu root task ID, beginning with TASK-.')) }, ['task_id']],
    ['weixin_admin_set_project_directory', t('设置 CodeFlowMu 工作区的本地结果归档目录。AI 接入方案由 CodeFlowMu 宿主管理。',
      'Save the local result archive directory for the configured CodeFlowMu workspace. CodeFlowMu AI access schemes are managed by the CodeFlowMu host.'),
      'setProjectDirectory', { directory }, ['directory']]
  ];

  return new Map(definitions.map(([name, description, action, properties, required]) => [name, {
    action, tool: { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
      annotations: { readOnlyHint: ['settings', 'listConversations', 'listHostPresets', 'listPresetSessions'].includes(action) } }
  }]));
}

if (process.argv.length !== 3 || process.argv[2] !== '--local-admin') {
  console.error(localize(readLanguage(), '用法：weixin-bridge-admin --local-admin', 'Usage: weixin-bridge-admin --local-admin'));
  process.exitCode = 1;
} else {
  const admin = createAdminConfig();
  const server = new Server({ name: 'weixin-bridge-admin', version: packageInfo.version }, { capabilities: { tools: { listChanged: true } } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...toolDefinitions().values()].map(({ tool }) => tool) }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    let output, isError = false, language = defaultLanguage;
    try {
      language = readLanguage();
      const descriptor = toolDefinitions(language).get(params.name);
      if (!descriptor) throw new AdminError('unknown_tool');
      const args = params.arguments ?? {};
      const { properties, required } = descriptor.tool.inputSchema;
      if (!required.every(key => Object.hasOwn(args, key)) || !Object.keys(args).every(key => Object.hasOwn(properties, key))) {
        throw new AdminError('invalid_arguments');
      }
      output = await admin[descriptor.action](args);
      if (descriptor.action === 'setLanguage' && output.restart_required.length) {
        await server.sendToolListChanged().catch(() => {});
      }
    } catch (error) {
      isError = true;
      output = error instanceof AdminError ? { code: error.message, ...error.details } : { code: 'configuration_failed' };
      const message = hostConnectionMessage(output.code, language);
      if (message) output.message = message;
    }
    return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output, isError };
  });
  await server.connect(new StdioServerTransport());
}
