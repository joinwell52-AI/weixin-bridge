# 微信桥 · Weixin Bridge MCP

**在微信里找 CodeFlowMu 数字员工交办工作。** 同事用日常语言发起任务、补充资料、追问进展或确认审批。数字员工在 CodeFlowMu 里继续办理，进度和结果回到原微信会话。

项目简称为「微信桥」或 **Weixin Bridge**。npm 候选包和 MCP 服务使用 `weixin-bridge-mcp`。

## 工作场景

| 同事在微信里做什么 | 数字员工怎样办理 |
| --- | --- |
| 「帮我安排一项交车任务。」 | 明确办理所需的资料。需要填写时发即页链接，CodeFlowMu 创建成功后回送正式任务号。 |
| 「A 任务做到哪了？」 | 根据员工与会话授权找出任务并回复进展。员工转去讨论 B 后，A 的迟到回复仍携带 A 的任务标识。 |
| 「我收到这条审批了，要怎么处理？」 | 提供本次审批资料和可办理入口。CodeFlowMu 校验身份、权限与版本，返回正式结果后，数字员工在原会话告知。 |

## 插件如何分工

**微信桥**是本机微信通信插件，提供扫码、收发、账号隔离、队列及投递回执。**CodeFlowMu** 是首发宿主，数字员工身份、任务归属、执行、状态和审批由宿主负责。**即页**按当前任务生成手机可打开的填写或确认页面。

六个通用 MCP 工具支持其他宿主复用收发能力。图片、文件按宿主授权目录办理。CodeFlowMu 的首发任务流程和通用工具的安装方式见下文。

## 首发验收

让同一位员工在微信交办并取得正式任务号，再切换到第二项任务验证迟到答复仍标记原任务。最后通过即页完成一次正式审批，核对微信中的业务回执和 CodeFlowMu 内的记录。任务续聊、创建和审批需要在正式运行实例联调。文字、链接和主动通知已通过手机验证，图片和文件已通过本机 MCP 往返测试，附件及双账号并行的真机验证待完成。[分项验收记录](docs/acceptance.md)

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

通用工具以微信账号、会话、消息和附件标识工作。新宿主可先通过 tools/list 读取接口结构，再查询通道状态，按本账号获准的消息类型启用发送或附件操作。宿主自己的聊天 ID、任务 ID、审批规则写在适配器里。独立培训应用的测试覆盖只安装微信桥时的发现、收信、回复与查询回执。

- [通用 MCP 配置示例](examples/mcp.config.json)
- [通用服务配置示例](examples/core.config.json)
- [工具、游标与投递合同](docs/tools.md)
- [独立培训应用](examples/training-app.mjs)

## CodeFlowMu 首发接入

独立启动 `weixin-bridge-codeflowmu`，在 CodeFlowMu 注册兼容 stdio 入口 `weixin-mcp/server.mjs`。适配器使用已发布的即页 npm 包。首发验收包含正式 CodeFlowMu 的微信任务续聊、任务创建与审批。详见[适配器及即页接入](docs/codeflowmu-host.md)和[分项验收记录](docs/acceptance.md)。

## 开源参照

cc-connect 提供多宿主接入参考，WeClaw 提供微信端会话接续参考，腾讯 iLink 定义媒体传输协议。[cc-connect](https://github.com/chenhg5/cc-connect) · [WeClaw](https://github.com/fastclaw-ai/weclaw) · [iLink 媒体协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#cdn-媒体流程)
