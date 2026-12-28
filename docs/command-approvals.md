# 微信桥 · 电脑任务审批 / Desktop approvals

## 中文

个人聊天始终通过原生 Queue 续聊，沿用原对话权限。完全访问下，微信发来的任务也有同等权限。需要审批时，请先在 Codex 中选择「请求批准」。只有收到真实的命令审批请求、已启用并信任 PermissionRequest 钩子、已授权对应线路时，微信桥才会转发支持的审批。微信任务还需保持该个人线路选中。电脑任务和微信任务分别授权。关闭转发不会降低原对话权限。

1. 在微信给已绑定的个人线路发一条消息。在电脑「微信桥设置 → 主动通知」选择接收账号，核对审批提醒和免打扰，再为个人线路开启「电脑任务审批」。这个开关会持续到关闭或解绑。请只选择你本人控制的微信。
2. 把下方示例合并进 Codex 用户目录的 `hooks.json`，保留其他钩子。三个示例路径分别替换为本机 Node、已安装的脚本和当前微信桥数据目录（与 `WX_MCP_DATA_DIR` 一致）。Windows PowerShell 下示例的 Node 路径不含空格，无需双引号。
3. 重新打开 Codex，在 `/hooks` 里核对 PermissionRequest 的实际命令和脚本来源，确认信任并勾选。命令变更后要重新检查。将测试聊天设为「请求批准」，从电脑输入框发起一项需要批准的简单命令。
4. 微信核对来源、命令和权限。只有一项时回复「同意」或「拒绝」。多项时发「待授权」，按实际编号逐条决定。原生 PermissionRequest 先等微信决定。90 秒未回复时微信编号失效，原请求交回 Codex 正常审批流程。明确拒绝会终止本次操作。不会代点已弹出的窗口，也不会重新提交任务。钩子不可用或请求不支持时，请检查电脑的原生审批提示。

微信发起的任务使用独立的「微信任务审批」开关，需要保持选中对应的个人 Queue 线路。以上两种方式均不授予永久命令权限。任务完成通知和文件回传需另外设置。

## English

1. Send a message from the paired personal WeChat account. On your computer, open Weixin Bridge settings, select the recipient under Proactive notifications, check approval reminders and quiet hours, and enable desktop approvals for that personal route. Use an account you control. The switch stays on until disabled or unbound.
2. Merge the example below into `hooks.json` in your Codex home. Preserve other hooks. Replace the example paths with your Node executable, installed bridge script and active bridge data directory (`WX_MCP_DATA_DIR`). The example uses a Windows executable path without spaces. Adapt quoting to your shell.
3. Reopen Codex. In `/hooks`, inspect the PermissionRequest command and script, trust it and ensure it is enabled. Review changes before trusting them. Set the test chat to Request approval and start a simple command that requires permission from the desktop composer.
4. Check the source, command and requested access in WeChat. Use `/approve` or `/deny` for one request. For several, send `/pending` and reply with the actual code, such as `/deny 123456`. For native PermissionRequest hooks, WeChat has 90 seconds to decide. On timeout the code expires and Codex resumes its normal approval flow. An explicit denial ends the operation. The bridge never clicks an existing dialog or resubmits the task. If the hook is unavailable or the request is unsupported, check the native desktop prompt.

WeChat-originated tasks use a separate switch and require the original personal Queue route to remain selected. Neither option grants standing permission to execute commands. Configure task results and attachments separately.

## 帮我批准 / Auto review

微信桥沿用 Codex 的实际审核设置。直连 App Server 时只处理匹配当前对话和任务的人工命令审批请求。自动审核的通过、拒绝和进度不触发微信审批。单项可回复「允许一次」或「同意」，拒绝请回复「拒绝」。桌面 Queue 的钩子在自动审核前触发，不能当成人工审批，也不能接管其他客户端已弹出的窗口。

Codex controls reviewer selection. On a direct App Server connection the bridge handles eligible command approval requests for the active thread and turn only. Automatic review events never grant permission or trigger a second review. The desktop Queue hook runs before automatic review and cannot take over another client's prompt.

直连 Codex 每次续聊均从对应用户目录读取桌面审核设置。选择「帮我批准」时，使用 auto_review，并在发送任务前核对服务返回值。设置冲突时停止本次提交。不会复制完全访问权限、沙箱或可写目录。缺少可识别的设置时沿用原服务配置。桌面 Queue 仍由原对话决定权限。

For direct Codex sessions the bridge reads the desktop reviewer from the matching profile on each resume and checks the returned reviewer before dispatch. It never copies full access, sandbox settings or writable roots. Unrecognized or missing settings keep the server default. Desktop Queue continues to use the original conversation.

## 即页详情和电脑提醒 / Review details and desktop alerts

- 电脑发起的任务按原线路授权发送到绑定的微信账号，无需微信当前选中该线路。微信发起的任务必须仍选中原个人线路。请勿把审批发到群聊。
- 使用「请求批准」时，短命令可在微信直接核对。复杂脚本、跨目录写入、文件补丁及 MCP 参数需要在同账号已登录的工作台打开即页，核对原文和执行目录后回复「允许一次 123456」（用实际编号）。回复「拒绝」可拒绝单项。90 秒后交还电脑。详情仅保留在内存，操作结束即失效。
- 下方示例只匹配 Bash。希望同时处理原生补丁和 MCP 请求时，可单独增加匹配器 `^(apply_patch|mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+)$`，复用同一命令并在 Codex 手动核对信任。只处理宿主实际提供的 PermissionRequest。
- 缺少可用详情页、疑似敏感信息、原文超过 20000 字节或包含额外权限时，保留电脑审批。「帮我批准」由 Codex 先审核。Windows 桌面在日志提供可识别的人工审批事件时才发送提醒，不能在微信代点已弹出的窗口。未授权、免打扰、会话无法核对或微信拒收均可能导致收不到提醒。

Desktop tasks use the original authorized account even when another personal chat is selected. WeChat tasks require the original personal route to stay selected. In manual review mode, review scripts, cross-directory changes, patches and MCP arguments in the authenticated workbench. Reply with the displayed code within 90 seconds. Details expire with the request. The example matches Bash only. To opt in to patch and MCP events, add the separate matcher above and verify trust in Codex. Sensitive, oversized or unsupported requests stay on the desktop. In automatic review mode, alerts depend on identifiable Windows desktop events and cannot answer an existing dialog.

## hooks.json

```json
{
  "hooks": {
    "PermissionRequest": [{
      "matcher": "^Bash$",
      "hooks": [{
        "type": "command",
        "command": "C:/Node/node.exe \"C:/Bridge/node_modules/weixin-bridge-mcp/core/desktop-approval.mjs\" \"C:/Bridge/data\"",
        "statusMessage": "Weixin Bridge · Review desktop command",
        "timeout": 105
      }]
    }]
  }
}
```

## 0.3.8 · 跨线路审批提醒

- 在电脑上打开「微信桥设置 → 主动通知」，为接收账号启用审批提醒和对应个人线路的电脑任务审批。切换微信线路后，已授权的提醒仍私发给原账号，不发到群里。
- Windows 上，微信桥只在识别到 Codex 弹窗事件并核对原对话后发送弹窗提醒。已在 Chrome 本机上传测试中验证，切换线路后 PC 微信收到一条提醒。浏览器上传、下载和 MCP 工具可能共用同一类事件。没有明确事件时不会根据等待时间猜测。
- 收到「电脑审批提醒」请在电脑决定。微信桥直连 Codex 时，已授权且无需填写字段的简单 MCP 确认可在微信按提示逐次处理。需要额外输入或无法安全展示的直连请求会被拒绝。微信发起的任务要在原个人线路上批准。

## 0.3.8 · Approval alerts across chats

- In Bridge Settings → Proactive notifications, enable approval alerts for the recipient and desktop approvals for the personal route. Alerts stay private to that account when you switch chats.
- On Windows, the bridge checks the Codex prompt event against the original conversation. A local Chrome upload test delivered one alert to WeChat for Windows while another route was selected. Uploads, downloads and MCP tools may share an event type. Elapsed time alone never triggers an alert.
- Decide on the computer when a message says “电脑审批提醒”. Direct Codex connections can relay supported MCP confirmations with no form fields for a one-time decision. Requests requiring more input or unsafe to display are declined. For tasks started in WeChat, approve on the original personal route.
