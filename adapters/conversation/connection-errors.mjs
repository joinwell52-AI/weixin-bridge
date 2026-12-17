import { localize } from '../../core/language.mjs';

const messages = new Map([
  ['unknown_host_preset', ['没有这个内置宿主。可用通用 ACP 或 HTTP 会话接入工具登记。', 'Unknown host preset. Use the generic ACP or HTTP session tool.']],
  ['host_launcher_not_found', ['找不到宿主程序。请先安装，或提供可执行文件或 JavaScript 入口的绝对路径。', 'Host launcher not found. Install the host or provide the absolute path to its executable or JavaScript entry.']],
  ['acp_command_not_found', ['找不到登记的宿主程序。请检查本机安装位置。', 'Host executable not found. Check where it is installed.']],
  ['acp_workspace_not_found', ['指定的工作目录找不到或不可访问。请检查本机目录。', 'The workspace is missing or inaccessible. Check the local directory.']],
  ['invalid_acp_target', ['需要本机 ACP 程序、绝对工作目录和已有会话 ID。请检查这些参数。', 'Provide a local ACP launcher, absolute workspace path and existing session ID.']],
  ['invalid_http_target', ['需要兼容的 HTTP 会话事件 API 和已有会话 ID。请检查 API 地址和凭据环境变量名。', 'Provide a compatible HTTP session-events API and existing session ID. Check the base URL and credential variable name.']],
  ['host_login_required', ['宿主需要登录。请先在本机登录该宿主，然后重试。', 'The host requires sign-in. Sign in on this computer and try again.']],
  ['codex_probe_timeout', ['最后一次检测 Codex 桌面端超时。已检测 3 次，问题尚未提交，请稍后重发。', 'The last Codex desktop check timed out after three attempts. Nothing was submitted. Please resend later.']],
  ['codex_probe_failed', ['已检测 3 次，仍无法确认 Codex 桌面状态。问题尚未提交，请在电脑上检查后重发。', 'Could not verify Codex desktop after three checks. Nothing was submitted. Check the desktop and resend.']],
  ['codex_desktop_closed', ['Codex 桌面线路离线，这条消息没有排队。请打开 Codex 后重发，或切到其他线路。', 'The Codex desktop route is offline. Open Codex and resend, or switch to another route. This message was not queued.']],
  ['host_cannot_resume', ['这个宿主的 ACP 接口不支持恢复已有会话，微信桥无法续聊该对话。', 'This ACP host does not support restoring existing chats. Weixin Bridge cannot continue this conversation.']],
  ['host_acp_version_unsupported', ['该宿主的 ACP 协议版本与微信桥不兼容。请检查宿主的 ACP v1 入口。', 'This ACP version is incompatible. Check the host’s ACP v1 launcher.']],
  ['host_session_listing_unavailable', ['宿主不提供会话列表。若已知道会话 ID，可以直接验证该会话。', 'This host does not offer session listing. You can verify a session using its ID.']],
  ['http_host_credential_missing', ['缺少云端会话凭据。请在运行微信桥的本机环境中配置指定的凭据变量。', 'The cloud credential is missing. Set the configured credential variable in the local Weixin Bridge environment.']],
  ['host_http_access_denied', ['云端拒绝访问。请检查凭据是否有效，以及它是否有权访问此会话。', 'Cloud access was denied. Check the credential and its permission to access this session.']],
  ['host_session_not_found', ['云端接口没找到该会话。请核对 API 地址和会话 ID。', 'The cloud endpoint could not find this session. Check the API base URL and session ID.']],
  ['host_session_access_failed', ['宿主拒绝恢复指定会话。请核对会话 ID 和工作目录，并在宿主里打开该会话确认可以继续。', 'The host declined to restore this session. Check its ID and workspace, and verify it can be opened in the host.']],
  ['host_session_mismatch', ['宿主返回了其他会话。请核对登记的会话 ID 和工作目录。', 'The host returned a different session. Check the registered session ID and workspace.']],
  ['host_session_unavailable', ['云端会话目前不可用。请在宿主中检查会话状态。', 'The cloud session is unavailable. Check its status in the host.']],
  ['host_invalid_response', ['宿主返回的数据与接口约定不符。请确认选用的是兼容的 ACP 或会话事件接口。', 'The host response was incompatible. Check that you are using a supported ACP or session-events endpoint.']],
  ['host_http_rejected', ['云端接口拒绝了请求。请在宿主中检查 API 地址和服务状态。', 'The cloud endpoint rejected the request. Check the API URL and service status.']],
  ['host_disconnected', ['宿主连接已断开。请检查宿主能否在本机正常启动，再到宿主里确认这段对话。', 'The host disconnected. Check that it starts locally, then confirm this session in the host.']],
  ['host_connection_timeout', ['等待宿主响应超时。请检查本机宿主或云端服务是否可用。', 'Waiting for the host timed out. Check that the local host or cloud service is available.']],
  ['host_connection_failed', ['无法验证宿主连接。请检查宿主程序、网络或会话接口。', 'Unable to verify the host connection. Check the launcher, network or session endpoint.']],
  ['host_session_query_failed', ['无法查询已有会话。请在宿主里检查登录和会话状态。', 'Unable to list existing sessions. Check the login and session status in the host.']]
]);

export function hostConnectionCode(error, fallback) {
  if (error?.cause?.code === -32000 && error.message?.startsWith('host_request_failed: ')) return 'host_login_required';
  if (error?.name === 'TimeoutError' || error?.message?.startsWith('host_timeout: ')) return 'host_connection_timeout';
  return messages.has(error?.message) ? error.message : fallback;
}

export function hostConnectionMessage(code, language) {
  const message = messages.get(code);
  return message && localize(language, ...message);
}
