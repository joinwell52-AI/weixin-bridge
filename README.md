# 微信桥 · Weixin Bridge MCP

**Weixin Bridge**（**WX-MCP**）是宿主无关的微信通信插件。应用通过通用 MCP 读取和确认入站事件，回复文字、图片和文件，发送自己准备的 HTTPS 页面链接，并查询投递状态。CodeFlowMu 是首发必须接入的宿主，其适配器负责业务会话和任务关联，需要页面时才调用独立的即页 MCP。

## Windows 安装

使用 Node.js 22.13 或更新版本。在 PowerShell 中运行：

```powershell
New-Item -ItemType Directory -Force E:\wx-install | Out-Null
Set-Location E:\wx-install
npm install --ignore-scripts 'E:\codeflowmu-weixin-mcp\weixin-bridge-mcp-0.1.0.tgz'

$wxPackage = Join-Path $PWD 'node_modules\weixin-bridge-mcp'
$env:WX_MCP_CONFIG = Join-Path $wxPackage 'examples\core.config.json'
$env:WX_MCP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge'
$env:WX_MCP_PORT = '8766'
$env:WX_TRAINING_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:WX_MCP_TOKEN = $env:WX_TRAINING_TOKEN
.\node_modules\.bin\weixin-bridge-service.cmd check
.\node_modules\.bin\weixin-bridge-service.cmd bind training --qr-page
```

在电脑浏览器打开终端输出的本地扫码页，用授权测试微信扫一扫，再在手机确认。若提示配对码，将手机上显示的码输入本机终端。同一账号只保留一个轮询进程。绑成功后，在配置服务环境的终端执行 `.\node_modules\.bin\weixin-bridge-service.cmd serve`。

在另一个注入相同 `WX_MCP_PORT` 与 `WX_MCP_TOKEN` 的 PowerShell 运行：

```powershell
Set-Location E:\wx-install
.\node_modules\.bin\weixin-bridge-training-app.cmd training https://example.org/
```

在机器人会话发送「我周几上课？」，确认手机收到文字和链接，再点开链接。示例默认投递公共演示页，改用自有地址时，把该 HTTPS 来源加入对应宿主的 `origins`，重启服务。两条 `accepted` 是平台回执，手机显示和页面打开需分别核对。

可在另一个配置了同一端口和宿主能力值的终端运行 `.\node_modules\.bin\weixin-bridge-service.cmd status`，查看该宿主获准的账号及通道状态。`check` 预检服务配置和能力值环境变量，`status` 查询正在运行的桥接服务。

退出常驻服务后运行 `weixin-bridge-service revoke training` 撤销本机绑定。平台侧在微信机器人管理中解除授权。重新扫码会创建新的会话编号。凭据和数据库保存在本机账户受限目录。

## 通用宿主接入

stdio 入口是安装目录的 `core/server.mjs`。宿主将端口和能力值传给 stdio 进程，通用服务据此确定账号和会话授权。同一服务支持配置多个宿主和账号，各宿主独立确认事件。

- [通用 MCP 配置示例](examples/mcp.config.json)
- [通用服务配置示例](examples/core.config.json)
- [工具、游标与投递合同](docs/tools.md)
- [独立培训应用](examples/training-app.mjs)

## CodeFlowMu 首发接入

独立启动 `weixin-bridge-codeflowmu`，在 CodeFlowMu 注册兼容 stdio 入口 `weixin-mcp/server.mjs`。适配器使用已发布的即页 npm 包。首发验收包含正式 CodeFlowMu 的微信任务续聊、任务创建与审批。详见[适配器及即页接入](docs/codeflowmu-host.md)和[分项验收记录](docs/acceptance.md)。

## 产品方向

微信桥为本机宿主提供统一的微信会话工具。高相关的开源参照包括 cc-connect 的多宿主设计、WeClaw 的微信端会话接续，以及腾讯 iLink 的媒体协议。图片和文件已经进入通用工具合同；Codex、Cursor 等会话接续走独立适配器。[cc-connect](https://github.com/chenhg5/cc-connect) · [WeClaw](https://github.com/fastclaw-ai/weclaw) · [腾讯 iLink 媒体协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#cdn-媒体流程)

| 能力 | 微信桥的设计 | 验收 |
| --- | --- | --- |
| 多个 ClawBot | 每个已授权机器人独立长轮询和保存游标，宿主按账号划分权限 | 双账号隔离已通过本机测试，双真机并行待验证 |
| 同员工并行任务 | CodeFlowMu 将同一聊天里的每轮消息绑定到任务，迟到回复携带原任务标识 | 同一聊天切换任务后，旧任务的答复仍回原会话并标注归属。指代不清先澄清 |
| 附件与可靠投递 | 接收方按附件号读取，出站入队保存文件快照。按投递 ID 查询，回执未知保留记录供核对 | MCP 双向附件及重启快照已通过本机测试，附件真机待验证 |
| 微信内办理业务 | CodeFlowMu 负责业务授权和写入，即页生成认证手机页面，微信桥回送正式业务回执 | 首发必验。插件挂载、即页与模拟业务已测，正式运行实例需联调 |

首发用一条可重复的场景验收：员工在一个微信会话中切换两项任务，收到带原任务标识的迟到回复，再用即页分别完成任务创建和审批，并同时看到手机回执和 CodeFlowMu 中的正式记录。
