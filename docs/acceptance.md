# 验收记录 · 2026-11-22 · Windows

Node.js 24.19.0，npm 11.17.0。新版开发包的原型回归 13 项全通过，最终源码验收 25 项全通过。现有 stdio 入口具备四工具发现和参数校验，探针支持独立扫码与文字回显，page-demo 负责旧版回归。通用频道、独立宿主和业务适配器在此基线上实现。

## 本机测试与第三方宿主

**2026-11-23，首版候选复跑。** Windows 源码回归 25 项全部通过。任务 A/B 与交车表单场景通过新的 CodeFlowMu 宿主 HTTP 处理器运行，使用模拟业务回调。验证错误能力值和任意一项绑定字段不匹配时，业务回调均未被调用。在干净目录同时安装微信桥打包产物和 npm 发布的即页 0.4.1，验证 Windows 命令入口，安装后 11 项回归全部通过。正式 CodeFlowMu 部署仍需接入业务回调。

| 场景 | 本机结果 | 证据 |
| --- | --- | --- |
| A1 独立第三方 | 通过 | 干净目录只有微信桥及其 npm 依赖。真实独立培训应用进程通过 stdio 收取模拟微信入站、回一段文字、投递自备 HTTPS 链接，并查询两条独立投递的受理状态。 |
| A2 隔离、撤销和重启 | 通过 | 两主体与两账号隔离。事务失败保持原游标。重复平台编号去重。相同原文和不同编号分别处理。确认位置重启后保留。撤销和重绑定后拒绝旧会话。 |
| A3 幂等和未知回执 | 通过 | 同键复用、异文冲突。模拟发送回执丢失后保持未知，对账有证据时更新。中途停服时，尚未发送的项保留排队。iLink 通道缺少可验证的查询接口，实际未知送达保留未知。 |
| A4 CodeFlowMu 会话 | 本机通过 | 模拟业务宿主处理普通文字和进度。切换 B 后 A 的迟到回复仍标注 A。指代不明时澄清。旧四工具有实际 stdio 回归。 |
| A5 即页与业务回执 | 本机通过 | 实际即页 stdio 和浏览器处理器验证了鉴权、字段错误、重复提交。模拟 CodeFlowMu 创建正式记录后丢失回应，重启用同键取回同一业务编号。审批材料过期时转发已失效结果。 |
| A6 npm 安装 | 通过 | 从 `npm pack` 生成的 tarball 在新目录安装，运行实际安装入口，复跑第三方工具链；再从 npm 安装已发布的即页 0.4.1，复跑适配器测试。候选名 `weixin-bridge-mcp`，版本 `0.1.0`。 |

源码复验命令：

```powershell
$ipmTest = Join-Path $env:TEMP 'wx-mcp-instant-page-test'
npm install --prefix $ipmTest --ignore-scripts instant-page-mcp@0.4.1
$env:WX_TEST_IPM_ENTRY = Join-Path $ipmTest 'node_modules\instant-page-mcp\bin\mcp.mjs'
npm test
```

复验安装产物时设置 `WX_TEST_PACKAGE_ROOT` 为干净安装下 `node_modules\weixin-bridge-mcp` 的绝对路径，再执行 `node --test core/channel.test.mjs adapters/codeflowmu/bridge.test.mjs`。即页安装完成后，`WX_TEST_IPM_ENTRY` 指向该目录下的 `node_modules\instant-page-mcp\bin\mcp.mjs`。


CodeFlowMu 插件挂载已在本机宿主源码上验证。使用临时工作区加载外部 MCP 清单，PM-01 可发现四个微信桥工具，DEV-01 依清单被排除。CodeFlowMu 的实际 MCP 调用成功查询了未绑定测试通道。首发验收还需在正式 CodeFlowMu 实例中验证任务续聊、创建和审批回执。

多对一补充验证使用两个独立的模拟微信账号、两个授权身份和两个适配器状态库，经实际通用通道 HTTP 接口汇到同一个模拟数字员工。两个账号使用相同的平台消息 ID 和同一业务回复引用，仍生成两个独立投递 ID，各自使用原会话和上下文令牌。双账号真机验证待完成。[连接方案](codeflowmu-host.md#多人和多个数字员工怎么接)

图片和文件通过了本机 MCP 集成测试，覆盖授权、私有下载参数、原会话回复、持久化快照和重启后的投递。测试使用模拟 iLink 和微信 CDN；附件往返尚未使用普通微信真机复测。

## 普通微信真机

**2026-11-23，普通微信真机通过。** 用授权测试微信打开 ClawBot，扫描电脑浏览器里的二维码并完成绑定。手机发来「你好」，Windows 上独立 MCP 宿主收到该事件。测试人确认收到原会话里的文字和 HTTPS 链接，并在微信内打开了该链接。

单独为测试宿主启用主动通知，复用已建立会话的上下文。测试人在同一 ClawBot 会话确认收到主动测试文字。该场景使用短时有效的上下文。没有入站上下文以及长时间未互动后的平台表现仍待实测。

首轮两条回复实际送达，但旧版解析器将缺少顶层 `ret` 字段的回执记作 `unknown`。修正后识别 iLink 返回的有效 `message_id`，新一条真实回复获得 `accepted`。手机送达仍单独取证，旧投递记录保留原状态。[腾讯回执类型](https://github.com/Tencent/openclaw-weixin/blob/main/src/api/types.ts)

终端二维码易因窗口换行失真。候选包增加 `bind training --qr-page`，提供只监听本机、绑定完成后关闭的浏览器扫码页。真机本次扫码使用相同方式绘制的临时本地页。正式 CodeFlowMu 实例和手机业务 HTTPS 网关仍待接线。

通道采用腾讯公开的微信机器人 iLink 协议。扫码、配对码使用社区 SDK。本候选版支持本人扫码和服务端要求的 PIN 提示。腾讯 3.0 预发布说明将代他人绑定列为单独的实名流程；当前候选未实现代绑。微信版本和目标账号准入仍需实测。独立客户端公开准入咨询不构成准入证明。平台文档建议携带对应回复上下文。微信桥默认要求原事件引用，显式授予主动发送后才使用同一会话最近的上下文。可持续多久以及平台是否受理，需实测确认。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md) · [腾讯绑定及验证说明](https://github.com/Tencent/openclaw-weixin/blob/main/docs/release-notes-bot-realname-auth_zh_CN.md) · [独立客户端准入咨询](https://github.com/Tencent/openclaw-weixin/issues/265)

微信桥常驻通道开始和正常结束时分别通知微信。使用同一真机绑定复跑，上线和下线接口均返回 HTTP 200，ret 为 0。手机顶部连接文案是否消失尚未单独确认。

后续复测可按[快速开始](../README.md)绑定并运行培训应用。记录微信版本、绑定提示、入站发生时间、两条投递的编号和状态、手机收到时间、链接是否可打开。再单独对允许主动通知的测试主体核对有无上下文、短延迟和重启后的可用性。CodeFlowMu 联调另外记录即页提交、业务回执和原会话里的正式任务号或审批结果。
