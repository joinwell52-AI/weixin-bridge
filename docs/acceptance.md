# 验收记录 · 2026-11-22 · Windows

## 2026-12-04 · 0.1.3

沿用已绑定的普通微信 ClawBot，在真机通过 AQR 切到 CodeFlowMu 再切回 Codex。原会话分别收到任务 16 的 PM 回复 `WXBR-CFM-DUAL-OK` 和原 Codex 对话的回复 `WXBR-CODEX-DUAL-OK`，两条投递回执均为 `accepted`。任务 16 的回复在切回 Codex 后到达，手机上仍显示任务 16。

Windows 回归覆盖同一绑定下的宿主线路切换、CodeFlowMu 任务列表和编号选择，以及重启后继续处理原消息。

## 2026-12-03 · 0.1.1

Windows 上登记为 Codex 桌面续聊的线路在投递前检查窗口。模拟关闭窗口时，微信桥返回离线提示，消息没有进入 Codex 队列。先前已入队的消息仍可只读核对回执。切换到 CodeFlowMu 任务聊天后，同一微信会话可收到该任务的模拟回复。

Windows 源码回归 52 项通过，包括本机即页进程。实际运行的 CFM 普通聊天和任务聊天接口均通过鉴权和事件读取。关闭 Codex 后的手机真机往返待验收。

## 2026-11-27 首发候选状态

首发候选为 `weixin-bridge-mcp@0.1.0`，Windows 本机安装包位于仓库 `output/npm`。实机已跑通普通微信文字收发、本机 Codex 续聊、官方入口的即页打开、编辑、提交和回读。管理员 MCP、通用 ACP、CodeFlowMu 任务窗口隔离及业务回执处理已通过本机回归。

本机 CodeFlowMu 的微信业务入口 `/weixin/turn` 探测仍返回 404。正式业务联调需在目标实例挂载业务回调，并用获准的任务聊天窗口核对跟进、建单及审批回执。PNG、Markdown 和 Word 的 HTTPS 转发已在隔离环境验字节，当前线上发布进程的更新和新文件类型手机验收待完成。Claude 与 DeepSeek 的账号往返另行记录。

Node.js 24.19.0，npm 11.17.0。新版开发包的原型回归 13 项全通过，最终源码验收 25 项全通过。现有 stdio 入口具备四工具发现和参数校验，探针支持独立扫码与文字回显，page-demo 负责旧版回归。通用频道、独立宿主和业务适配器在此基线上实现。

## 本机测试与第三方宿主

**2026-11-27，整套语言设置。** Windows 源码回归 42 项通过。新建空目录，离线安装 `weixin-bridge-mcp@0.1.0` 候选包和已发布的 `instant-page-mcp@0.4.2`，用安装入口复跑 28 项，全部通过。覆盖管理员 MCP 持久化和切回中文、四个 MCP 入口的双语工具发现、扫码页与欢迎语模拟、英文会话命令、CodeFlowMu 任务回执，以及切换语言后原表单继续编辑和回读。还验证了旧版在生成表单后、记录投递前中断的恢复。英文欢迎语的手机实收本轮待复验。

**2026-11-26，Codex 本机复验。** Windows 源码回归 34 项全部通过。打包后在干净目录安装 `weixin-bridge-mcp@0.1.0` 候选包和 npm 上已发布的 `instant-page-mcp@0.4.2`，20 项安装回归全部通过。实际用 Codex 注册的 stdio 参数启动两项 MCP 服务，通用微信桥发现六项工具并返回 `online`，微信表单发现创建和结果回读两项工具。已经打开的旧 Codex 会话可能保留旧连接，重新打开 Codex 后以新进程的工具列表与通道状态为准。

两个已绑定微信账号在本机均为 `online`，仍指向同一 Codex 对话。对话适配器保存最终答复的投递回执，重启继续查询已排队投递，结果未知时保留原回执。用真实即页和本机浏览器网关验证预填、修改、保存、重复提交、同账号回读及跨账号拒绝。即页支持页面上核对修改后的数据，手机是否进到页面及是否提交以用户操作为准。两个账号共用同一 Codex 对话时，宿主按轮次处理；手机表单公开入口目前使用临时 HTTPS。

**2026-11-26，手机表单固定入口。** 用已安装的即页 0.4.2 和手机页网关复跑 27 项，全部通过。验证正确域名和身份可打开表单，错误域名、预览参数和私有 API 返回 404，未认证或只有读取权限的身份不能提交。重复提交和回执恢复仅保留一条模拟业务记录。Cloudflare 具名隧道示例通过语法和路由匹配检查。此前的产品录入演示使用临时 HTTPS，固定域名、正式宿主会话和普通微信移动网络待联调。[固定入口部署说明](mobile-pages.md)

**自有服务器转发。** Caddy 示例通过 v2.11.9 配置校验。Windows 用实际 Caddy 进程和模拟页面网关验证六项允许请求、六项应拒绝请求，以及 Host 和表单内容透传。OpenSSH 客户端有效配置确认服务器和 Windows 端的转发地址均为回环地址。实际服务器 SSH、域名证书与手机端访问待部署后复验。[自有服务器转发步骤](mobile-pages.md#使用自有服务器转发)

**2026-11-26，会话适配器复跑。** Windows 源码回归 27 项通过，干净目录安装后 13 项通过。使用模拟微信入站、实际 MCP stdio 和本机 Codex App Server，验证恢复此前创建的同一线程，追问能读到先前上下文，回复按原会话投递。实际 Codex 也验证了线程已被另一个写入者占用时会拒绝附加。Cursor 的官方 Windows CLI 已通过 ACP 握手并报告可恢复会话，真实 Cursor CLI 对话仍待登录联调。两种适配器的会话选择、切换、迟到回复归属和重启重放通过本机测试。

首次注册 `weixin-bridge-mcp` 时使用独立的未绑定测试通道，当次返回 `unbound`。本机后来改用正式获准的本机绑定，复验结果见本节开头。

**2026-11-23，首版候选复跑。** Windows 源码回归 25 项全部通过。任务 A/B 与交车表单场景通过新的 CodeFlowMu 宿主 HTTP 处理器运行，使用模拟业务回调。验证错误能力值和任意一项绑定字段不匹配时，业务回调均未被调用。在干净目录同时安装微信桥打包产物和 npm 发布的即页 0.4.1，验证 Windows 命令入口，安装后 11 项回归全部通过。正式 CodeFlowMu 部署仍需接入业务回调。

| 场景 | 本机结果 | 证据 |
| --- | --- | --- |
| A1 独立第三方 | 通过 | 干净目录只有微信桥及其 npm 依赖。真实独立培训应用进程通过 stdio 收取模拟微信入站、回一段文字、投递自备 HTTPS 链接，并查询两条独立投递的受理状态。 |
| A2 隔离、撤销和重启 | 通过 | 两主体与两账号隔离。事务失败保持原游标。重复平台编号去重。相同原文和不同编号分别处理。确认位置重启后保留。撤销和重绑定后拒绝旧会话。 |
| A3 幂等和未知回执 | 通过 | 同键复用、异文冲突。模拟发送回执丢失后保持未知，对账有证据时更新。中途停服时，尚未发送的项保留排队。iLink 通道缺少可验证的查询接口，实际未知送达保留未知。 |
| A4 CodeFlowMu 任务聊天窗口 | 本机通过 | 模拟宿主验证任务窗口单独授权、对话轮次隔离及迟到回复归属。旧四工具有实际 stdio 回归。 |
| A5 即页与业务回执 | 本机通过 | 实际即页 stdio 和浏览器处理器验证了鉴权、字段错误、重复提交。模拟 CodeFlowMu 创建正式记录后丢失回应，重启用同键取回同一业务编号。审批材料过期时转发已失效结果。 |
| A6 npm 安装 | 通过 | 从 `npm pack` 生成的 tarball 在新目录安装，运行实际安装入口，复跑第三方工具链；再从 npm 安装已发布的即页 0.4.1，复跑适配器测试。候选名 `weixin-bridge-mcp`，版本 `0.1.0`。 |
| A7 手机页转发模式 | Windows 本机通过 | 从干净目录安装的包启动 `weixin-bridge-forms`，通过真实 MCP stdio 调用和本机即页 0.4.2 验证两档。`0` 使用本机 Caddy 模拟免费 HTTPS 入口，`1` 使用本机 Nginx 1.30.8 模拟自有服务器。两档均验证模拟微信原会话投递、HTTPS 打开、编辑、重复提交和结果回读，下载约 2 MiB 的 PDF 测试载荷并比对字节一致，私有接口返回 404。重启切档后，旧请求重放复用原投递，新请求走新入口。Nginx 请求和响应的临时文件目录为空。公网路径与手机验收另行验证。 |

2026-11-26，Windows 表单发布服务切换到 `relayMode: 1`。复用 `ai.chedian.cc` 的 HTTPS 站点和独立 SSH 转发账户，现有 CodeFlowMu PWA 在切换前后均返回 HTTP 200。微信平台受理了发给原会话的测试表单。公网测试确认入口 303、持授权浏览器页 200、无授权页面 403、私有 MCP 接口 404。用户在普通微信手机端打开、编辑并提交表单后，用同一微信绑定的后续消息通过 `weixin_get_form_result` 回读，状态为 `submitted`，两项字段均保存为手机修改后的值。官方转发表单真机验收通过。

文件链接扩展在隔离的 Windows 环境通过实际 MCP 调用和本机 Nginx HTTPS 转发验证。PNG、Markdown 和 Word 文档的响应字节与本机文件一致，图片以内联方式响应，文档以附件方式响应。公开端口对文件签发 API 返回 404。回归另覆盖旧 PDF、跨账号目录隔离、文件替换和绑定撤销。扩展能力的现网重载和手机验收待完成。

表单数据目录在隔离的 Windows 环境通过真实即页验证。默认配置先保存一份提交，复制账号的 `pages` 目录并用 `pageDataDirectory` 指定新位置后重启，旧记录仍可回读，新记录写入指定目录。微信桥的发布状态数据库继续使用 `directory`。

项目目录归档使用真实即页和模拟 CodeFlowMu 宿主验证。首次业务响应丢失时尚未写入项目目录。取得正式回执后模拟目录暂不可写，再重启适配器，复用同一业务回执完成归档。项目的 `WXBR` 下仅有一份带工作区、任务号、回执号的结果文件，原微信也只收到一次任务创建结果。

本机管理员 MCP 通过真实 stdio 往返测试。工具将新来源只加到指定的发布授权；发布服务占用数据库时拒绝搬迁；服务停止后复制即页数据和结果。用 MCP 将隔离服务从免费档切到官方档并指定新目录，重启后可读回旧提交，新表单使用选定入口，结果落到指定目录。

CodeFlowMu 任务窗口绑定通过本机隔离回归。服务要求指定任务号，同一个微信会话的并行适配器会被拒绝。A、B 使用同一状态库和测试消息编号时，轮次和迟到回复仍只归到自己的窗口。窗口 A 内成功创建新任务后，新任务号回到原微信，后续对话仍进入 A。目标 CodeFlowMu 实例的窗口授权和手机链路待验收。

通用 ACP 对话入口通过两种不同启动配置的模拟宿主验证，覆盖指定会话、丢弃其他会话和历史回放、读取模型、拒绝不兼容版本或缺少 `loadSession` 的宿主。管理员 MCP 可登记目标。另在 Windows 隔离目录安装真实的 Claude Agent ACP 0.113.0，它返回 ACP v1 和 `loadSession: true`。Claude 登录后的真实续聊和微信真机往返待验收。

源码复验命令：

```powershell
$ipmTest = Join-Path $env:TEMP 'wx-mcp-instant-page-test'
npm install --prefix $ipmTest --ignore-scripts instant-page-mcp@0.4.1
$env:WX_TEST_IPM_ENTRY = Join-Path $ipmTest 'node_modules\instant-page-mcp\bin\mcp.mjs'
npm test
```

复验安装产物时设置 `WX_TEST_PACKAGE_ROOT` 为干净安装下 `node_modules\weixin-bridge-mcp` 的绝对路径，再执行 `node --test core/channel.test.mjs adapters/codeflowmu/bridge.test.mjs`。即页安装完成后，`WX_TEST_IPM_ENTRY` 指向该目录下的 `node_modules\instant-page-mcp\bin\mcp.mjs`。


CodeFlowMu 插件挂载已在本机宿主源码上验证。使用临时工作区加载外部 MCP 清单，PM-01 可发现四个微信桥工具，DEV-01 依清单被排除。CodeFlowMu 的实际 MCP 调用成功查询了未绑定测试通道。首发验收还需在正式 CodeFlowMu 实例中验证任务续聊、创建和审批回执。

2026-11-26，在隔离工作树装齐 CodeFlowMu 源码环境。确认本机运行中的 CodeFlowMu 3.1.12 已初始化并激活，健康检查和正式任务会话查询返回 HTTP 200。该实例的微信业务路由返回 404。下一轮需要为获准的测试工作区挂载业务回调，再核对即页提交、宿主正式写入及微信回执。

多对一补充验证使用两个独立的模拟微信账号、两个授权身份和两个适配器状态库，经实际通用通道 HTTP 接口汇到同一个模拟数字员工。两个账号使用相同的平台消息 ID 和同一业务回复引用，仍生成两个独立投递 ID，各自使用原会话和上下文令牌。双账号真机验证待完成。[连接方案](codeflowmu-host.md#多人和多个数字员工怎么接)

图片和文件通过了本机 MCP 集成测试，覆盖授权、私有下载参数、原会话回复、持久化快照和重启后的投递。测试使用模拟 iLink 和微信 CDN；附件往返尚未使用普通微信真机复测。

2026-11-26，恢复此前授权的微信测试连接。随后两个微信号均完成扫码，手机实发图片在 Windows 上成功下载，进入对应 Codex 会话。反向发送图片及文件的手机端完整复测仍待完成。

## 普通微信真机

**2026-11-26，两个微信号接入同一 Codex 对话。** 两个独立微信号均授权绑定。使用不同的通道状态库和授权配置，两个适配器目标指向同一个本机 Codex 对话。两边的微信答复都取得平台受理回执。第二个号发来首条消息后，欢迎语在其原会话取得受理回执。最初的扫码尝试未完成，延长 QR 状态轮询等待后绑定成功。源码随后增加扫码状态展示及长轮询回归，未对已绑定账号重复扫码。

**绑定成功主动发送欢迎语。** Windows 安装入口用模拟 iLink 验证，在收到扫码确认后直接向扫码账号发起一次文本投递，整个流程没有读入任何用户消息。收到消息编号才记为受理，仅成功码保留为未知。复跑和重启不会重发已尝试的欢迎语。已受理的欢迎语不会在首次聊天时重复发。真实手机需另用可单独绑定的测试账号，扫码确认后先不发消息，以核对欢迎语能否先到。[腾讯发送协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#sendmessage)

**发送者昵称复核。** 腾讯公开的 iLink 消息模型暴露 `from_user_id`，没有发送者昵称或头像字段。本机用两个现有授权账号分别调用公开的 `getConfig`，响应都仅含 `ret` 和 `typing_ticket`。`cc-connect` 的个人微信通道以 iLink 用户 ID 关联发送者。微信桥在 Codex 标题中显示用户自己登记的称呼，由本机按微信绑定保存。[腾讯消息模型](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#weixinmessage) · [腾讯 getConfig](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#getconfig) · [cc-connect 个人微信接入](https://github.com/chenhg5/cc-connect/blob/main/docs/weixin.md)

**手机里的机器人外观。** 真机截图确认，微信 ClawBot 会话的「更多」页有「头像」和「备注名」设置，用户已验证可在微信内更改备注名。这两项是手机微信里机器人会话的显示设置。当前公开 iLink 接口未列出微信桥读取、预设或同步这些设置的方法。其他 iLink 接入项目也记录了手机上的操作入口。[AstrBot 操作说明](https://github.com/AstrBotDevs/AstrBot/blob/master/docs/zh/platform/weixin_oc.md#修改头像和备注名) · [腾讯仓库应用级外观功能请求](https://github.com/Tencent/openclaw-weixin/issues/350)

**2026-11-23，普通微信真机通过。** 用授权测试微信打开 ClawBot，扫描电脑浏览器里的二维码并完成绑定。手机发来「你好」，Windows 上独立 MCP 宿主收到该事件。测试人确认收到原会话里的文字和 HTTPS 链接，并在微信内打开了该链接。

单独为测试宿主启用主动通知，复用已建立会话的上下文。测试人在同一 ClawBot 会话确认收到主动测试文字。该场景使用短时有效的上下文。没有入站上下文以及长时间未互动后的平台表现仍待实测。

首轮两条回复实际送达，但旧版解析器将缺少顶层 `ret` 字段的回执记作 `unknown`。修正后识别 iLink 返回的有效 `message_id`，新一条真实回复获得 `accepted`。手机送达仍单独取证，旧投递记录保留原状态。[腾讯回执类型](https://github.com/Tencent/openclaw-weixin/blob/main/src/api/types.ts)

终端二维码易因窗口换行失真。候选包增加 `bind training --qr-page`，提供只监听本机、绑定完成后关闭的浏览器扫码页。真机本次扫码使用相同方式绘制的临时本地页。正式 CodeFlowMu 实例和手机业务 HTTPS 网关仍待接线。

通道采用腾讯公开的微信机器人 iLink 协议。扫码、配对码使用社区 SDK。本候选版支持本人扫码和服务端要求的 PIN 提示。腾讯 3.0 预发布说明将代他人绑定列为单独的实名流程；当前候选未实现代绑。微信版本和目标账号准入仍需实测。独立客户端公开准入咨询不构成准入证明。平台文档建议携带对应回复上下文。微信桥默认要求原事件引用，显式授予主动发送后才使用同一会话最近的上下文。可持续多久以及平台是否受理，需实测确认。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md) · [腾讯绑定及验证说明](https://github.com/Tencent/openclaw-weixin/blob/main/docs/release-notes-bot-realname-auth_zh_CN.md) · [独立客户端准入咨询](https://github.com/Tencent/openclaw-weixin/issues/265)

微信桥常驻通道开始和正常结束时分别通知微信。使用同一真机绑定复跑，上线和下线接口均返回 HTTP 200，ret 为 0。手机顶部连接文案是否消失尚未单独确认。

后续复测可按[快速开始](../README.md)绑定并运行培训应用。记录微信版本、绑定提示、入站发生时间、两条投递的编号和状态、手机收到时间、链接是否可打开。再单独对允许主动通知的测试主体核对有无上下文、短延迟和重启后的可用性。CodeFlowMu 联调另外记录即页提交、业务回执和原会话里的正式任务号或审批结果。

## 通用宿主接入

2026-11-27，通用 ACP 通过本机进程回归，覆盖分别提供 session/load 和 session/resume 的宿主。使用同一个适配器续接登记的会话，只收本轮文本。Windows 上分别启动 Claude Agent ACP 0.113.0、OpenCode 1.19.6 和 GitHub Copilot CLI 1.0.116，三者均成功完成 ACP v1 初始化并声明可加载已有会话。Antigravity、Cursor 的公开实现与 DeepSeek Harness 的 resume 接口已核对。 [ACP 兼容性报告](https://github.com/agentclientprotocol/registry/blob/main/.protocol-matrix/latest.md) · [DeepSeek 官方 ACP](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)

HTTP 会话事件在 Windows 使用模拟服务验证了管理员工具登记、回执与本轮结果关联、重启续查、分页补查和并发消息隔离。本机全量回归 51 项通过。已授权的第三方宿主和方舟测试会话仍需分别做微信往返确认。 [宿主配置](product-design.md#通用对话接入实施方案)

七个内置宿主通过本机管理员 MCP 验证了登记、重复登记和默认启动参数。使用 ACP 测试进程验证了发现启动入口、会话列表、分页和未登录提示。Windows 上用真实 Claude Agent ACP、OpenCode 和 Copilot CLI 调用 `weixin_admin_list_preset_sessions` 成功，三个宿主在独立测试工作目录均返回空列表。DeepSeek Harness、Antigravity、Cursor 和火山方舟的已登录会话仍待联调。[内置宿主接入](product-design.md#内置宿主接入)

Windows 下打包候选版本 `weixin-bridge-mcp@0.1.0`，在干净目录通过 npm 安装。通过已安装代码复跑本机管理员、通用对话和 HTTP 会话事件测试，14 项通过。

## 我的文件批量上传与重命名

Windows Chrome 使用手机宽度验证一次选择三个文件、上传前改名、同名冲突后继续上传其余文件、重试失败项，以及上传后的重命名。本机测试覆盖跨账号和只读授权限制、同名保护、服务重启后的改名恢复，以及原微信附件改名后重放保存请求仍复用原文件。批量上传逐个发送文件，重命名复用现有表单入口。微信手机的系统文件选择器待真机验收。

## 2026-11-28 CodeFlowMu 专用工具

项目方于 2026-11-29 确认 CodeFlowMu 接入已跑通，并确认首发版本 `weixin-bridge-mcp@0.1.0`。下文记录此前的本机模拟验收。

Windows 全量回归 51 项通过。使用实际 MCP stdio、即页和模拟 CFM 宿主验证了根任务上下文、指定原轮次投递、只读进度页及交车表单回执查询。篡改任务号或轮次的请求被拒绝。模拟正式建单后响应丢失，重启后用同一幂等键取回原回执，原微信只收到一条带正式任务号的结果。查询回执时，页面、链接投递和结果投递各有状态。正式 CFM 实例的业务回调和普通微信端到端仍待联调。[工具合同](codeflowmu-host.md#codeflowmu-专用工具)
