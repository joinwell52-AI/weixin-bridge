# 微信桥 · 电脑任务审批 / Desktop approvals

## 中文

个人聊天始终通过原生 Queue 续聊，沿用原对话权限。完全访问下，微信发来的任务也有同等权限。需要审批时，请先在 Codex 中选择「请求批准」。只有收到真实的命令审批请求、已启用并信任 PermissionRequest 钩子、已授权对应线路时，微信桥才会转发支持的审批。微信任务还需保持该个人线路选中。电脑任务和微信任务分别授权。关闭转发不会降低原对话权限。

1. 在微信给已绑定的个人线路发一条消息。在电脑「微信桥设置 → 主动通知」选择接收账号，核对审批提醒和免打扰，再为个人线路开启「电脑任务审批」。这个开关会持续到关闭或解绑。请只选择你本人控制的微信。
2. 把下方示例合并进 Codex 用户目录的 `hooks.json`，保留其他钩子。三个示例路径分别替换为本机 Node、已安装的脚本和当前微信桥数据目录（与 `WX_MCP_DATA_DIR` 一致）。Windows PowerShell 下示例的 Node 路径不含空格，无需双引号。
3. 重新打开 Codex，在 `/hooks` 里核对 PermissionRequest 的实际命令和脚本来源，确认信任并勾选。命令变更后要重新检查。将测试聊天设为「请求批准」，从电脑输入框发起一项需要批准的简单命令。
4. 微信核对来源、命令和权限。只有一项时回复「同意」或「拒绝」。多项时发「待授权」，按实际编号逐条决定。单项有效期 90 秒。未回复不会获得微信批准。钩子不可用或请求不支持时，请检查电脑的原生审批提示。

微信发起的任务使用独立的「微信任务审批」开关，需要保持选中对应的个人 Queue 线路。以上两种方式均不授予永久命令权限。任务完成通知和文件回传需另外设置。

## English

1. Send a message from the paired personal WeChat account. On your computer, open Weixin Bridge settings, select the recipient under Proactive notifications, check approval reminders and quiet hours, and enable desktop approvals for that personal route. Use an account you control. The switch stays on until disabled or unbound.
2. Merge the example below into `hooks.json` in your Codex home. Preserve other hooks. Replace the example paths with your Node executable, installed bridge script and active bridge data directory (`WX_MCP_DATA_DIR`). The example uses a Windows executable path without spaces. Adapt quoting to your shell.
3. Reopen Codex. In `/hooks`, inspect the PermissionRequest command and script, trust it and ensure it is enabled. Review changes before trusting them. Set the test chat to Request approval and start a simple command that requires permission from the desktop composer.
4. Check the source, command and requested access in WeChat. Use `/approve` or `/deny` for one request. For several, send `/pending` and reply with the actual code, such as `/deny 123456`. Each request lasts 90 seconds. Silence never grants approval. If the hook is unavailable or the request is unsupported, check the native desktop prompt.

WeChat-originated tasks use a separate switch and require the original personal Queue route to remain selected. Neither option grants standing permission to execute commands. Configure task results and attachments separately.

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
