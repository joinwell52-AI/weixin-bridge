# Weixin Bridge MCP · 微信桥

<img src="docs/assets/weixin-bridge-logo-final.png" alt="Weixin Bridge 微信桥" width="360">

[简体中文](README.md) · **English**

Continue a desktop chat from personal WeChat, or work with a CodeFlowMu digital employee in a linked task chat. Weixin Bridge (WXBR) handles QR pairing, message and attachment delivery, and delivery status. [User guide and tool list](docs/user-manual.en.md) · [Static workspace](examples/workbench.html)

The npm package and general-purpose MCP server are named `weixin-bridge-mcp`. The current version is `0.1.1`. [GitHub Releases](https://github.com/joinwell52-AI/weixin-bridge/releases) · [npm](https://www.npmjs.com/package/weixin-bridge-mcp) · [MIT License](LICENSE)

Connect existing Codex chats or use built-in presets for Claude Code, DeepSeek Harness, Antigravity, Cursor CLI, OpenCode, GitHub Copilot CLI, and Volcengine Ark Managed Agents. The local admin MCP detects installed launchers, lists chats when the host supports it, and registers an existing chat for use from WeChat. [Local admin tools](docs/user-manual.en.md#mcp-tools)

Send `/workbench` in WeChat to open your conversation list and personal files together. The workbench supports batch uploads, renaming, and downloads. Folders shared by an administrator are read-only.

## Install on Windows

Use Node.js 22.13 or later. To install from [GitHub Releases](https://github.com/joinwell52-AI/weixin-bridge/releases/tag/v0.1.1), download the `.tgz` and replace the package name and version in the `npm install` command below with the full path to the file.

```powershell
$wxInstall = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-App'
New-Item -ItemType Directory -Force $wxInstall | Out-Null
Set-Location $wxInstall
npm install --ignore-scripts 'weixin-bridge-mcp@0.1.1'

$wxPackage = Join-Path $PWD 'node_modules\weixin-bridge-mcp'
$env:WX_MCP_CONFIG = Join-Path $wxPackage 'examples\core.config.json'
$env:WX_MCP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge'
$env:WX_MCP_PORT = '8766'
$env:WX_TRAINING_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:WX_MCP_TOKEN = $env:WX_TRAINING_TOKEN
.\node_modules\.bin\weixin-bridge-service.cmd check
.\node_modules\.bin\weixin-bridge-service.cmd bind training --qr-page
```

Open the local scan page printed in the terminal. Scan the code in WeChat, confirm on your phone, and enter the pairing code in the terminal if requested. The bridge attempts to send a welcome message after confirmation. Check the welcome message on your phone, then start the channel service with `.\node_modules\.bin\weixin-bridge-service.cmd serve`. Keep one polling process per bot.

In a second terminal, set the same `WX_MCP_PORT` and `WX_MCP_TOKEN`, then run the sample.

```powershell
Set-Location (Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-App')
.\node_modules\.bin\weixin-bridge-training-app.cmd training https://example.org/
```

Send the training question printed in the terminal. The sample sends back a text reply and an HTTPS link. Verify that both arrive and the link opens on your phone. The delivery state `accepted` records WeChat’s acceptance of the send. Run `weixin-bridge-service status` with the same environment to check the accounts visible to the test app.

## Set the language

Register `weixin-bridge-admin --local-admin` as a separate, local stdio MCP server. Call `weixin_admin_set_language` with `{"language":"en"}` for English or `{"language":"zh-CN"}` for Simplified Chinese. Simplified Chinese is the default. Call `weixin_admin_get_settings` to read the saved setting.

On Windows the default settings file is `%LOCALAPPDATA%\Weixin-Bridge\language.json`. To isolate installations, give the admin MCP, channel, and adapters the same absolute path in `WX_BRIDGE_LANGUAGE_FILE`. Restart the running services and reconnect the MCP servers listed in `restart_required`. The admin MCP reads the new setting on the next tool discovery. Existing WeChat connections can keep their bindings.

The setting covers scan screens, default bridge messages, MCP tool descriptions, and the default interface for new Instant Page forms. Host replies, custom welcome messages, and business field labels keep their original wording. Published links keep their original page settings and submissions.

## Connect an application

Register `weixin-bridge-mcp` as a stdio MCP server using the channel’s `WX_MCP_PORT` and a scoped `WX_MCP_TOKEN`. For a desktop chat, copy the conversation example, set `WX_CONVERSATION_CONFIG`, and run `weixin-bridge-conversation`. Register the intended workspace and an existing chat or session ID. The `codex-queue` target continues an existing Codex chat. Use an ACP target for another host that supports session resumption. [Channel grant and conversation examples](examples/)

CodeFlowMu uses a separate adapter for one authorized root task chat per binding. Register `codeflowmu-weixin-mcp` in CodeFlowMu with the adapter port and a dedicated `CFM_WEIXIN_CAPABILITY`. Point `hostUrl` at the private CodeFlowMu business endpoint. CodeFlowMu controls AI access, task creation, approvals, and business receipts. The adapter replies with a task number after receiving the corresponding receipt. [Adapter example](examples/bridge.config.json) · [CodeFlowMu setup in Chinese](docs/codeflowmu-host.md)

## Connect Instant Page

Use `npm install --ignore-scripts instant-page-mcp@0.4.2` in the same installation directory. Set `instantPageRoot` in the form publisher configuration to the installed package’s absolute path. Give each binding its channel environment file, and set `WX_FORM_CONFIG` and a separate `WX_FORM_CAPABILITY`. Run `weixin-bridge-forms serve` for the publisher and register `weixin-bridge-forms` without arguments for stdio.

Configure a phone-accessible HTTPS origin and authorize it for the publisher’s channel grant. Use relay mode `0` for the free relay and `1` for your own HTTPS relay. Route only `/open/…`, `/p/…` and `/w/…` to the public publisher port. Keep the publisher API on loopback. [Form configuration](examples/forms.config.json) · [HTTPS relay setup in Chinese](docs/mobile-pages.md)

## Verification

The Windows suite exercises the independent app, chat routing, attachment handling, and Instant Page. The project owner confirmed the CodeFlowMu integration. The verification record lists phone, local simulation, and npm installation results. [Verification record in Chinese](docs/acceptance.md)
