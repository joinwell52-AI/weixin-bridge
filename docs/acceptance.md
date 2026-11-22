# 验收记录 · 2026-11-22 · Windows

Node.js 24.19.0，npm 11.17.0。新版开发包的原型回归 13 项全通过，最终源码验收 20 项全通过。现有 stdio 入口具备四工具发现和参数校验，探针支持独立扫码与文字回显，page-demo 负责旧版回归。通用频道、独立宿主和业务适配器在此基线上实现。

## 本机测试与第三方宿主

| 场景 | 本机结果 | 证据 |
| --- | --- | --- |
| A1 独立第三方 | 通过 | 干净目录只有 WX-MCP 及其 npm 依赖。真实独立培训应用进程通过 stdio 收取模拟微信入站、回一段文字、投递自备 HTTPS 链接，并查询两条独立投递的受理状态。 |
| A2 隔离、撤销和重启 | 通过 | 两主体与两账号隔离。事务失败保持原游标。重复平台编号去重。相同原文和不同编号分别处理。确认位置重启后保留。撤销和重绑定后拒绝旧会话。 |
| A3 幂等和未知回执 | 通过 | 同键复用、异文冲突。模拟发送回执丢失后保持未知，对账有证据时更新。iLink 通道缺少可验证的查询接口，实际未知送达保留未知。 |
| A4 CodeFlowMu 会话 | 本机通过 | 模拟业务宿主处理普通文字和进度。切换 B 后 A 的迟到回复仍标注 A。指代不明时澄清。旧四工具有实际 stdio 回归。 |
| A5 即页与业务回执 | 本机通过 | 实际即页 stdio 和浏览器处理器验证了鉴权、字段错误、重复提交。模拟 CodeFlowMu 创建正式记录后丢失回应，重启用同键取回同一业务编号。审批材料过期时转发已失效结果。 |
| A6 npm 安装 | 通过 | 从 `npm pack` 生成的 tarball 在新目录安装，运行实际安装入口，复跑第三方工具链；再安装独立即页候选包复跑适配器测试。候选名 `weixin-bridge-mcp`，版本 `0.1.0`。 |

源码复验命令：

```powershell
$env:WX_TEST_IPM_ENTRY = 'E:\instant-page-mcp\bin\mcp.mjs'
npm test
```

复验安装产物时设置 `WX_TEST_PACKAGE_ROOT` 为干净安装下 `node_modules\weixin-bridge-mcp` 的绝对路径，再执行 `node --test core/channel.test.mjs adapters/codeflowmu/bridge.test.mjs`。即页安装完成后，`WX_TEST_IPM_ENTRY` 指向该目录下的 `node_modules\instant-page-mcp\bin\mcp.mjs`。

## 普通微信真机

当前没有可用的授权测试微信。扫码、手机收发、微信内打开 HTTPS 页面、主动通知、旧上下文失效的实际反馈均待测。正式 CodeFlowMu 实例与移动 HTTPS 网关也待接线。

通道采用腾讯公开的微信机器人 iLink 协议。扫码、配对码使用社区 SDK。本候选版支持本人扫码和服务端要求的 PIN 提示。腾讯 3.0 预发布说明将代他人绑定列为单独的实名流程；当前候选未实现代绑。微信版本和目标账号准入仍需实测。独立客户端公开准入咨询不构成准入证明。平台文档建议携带对应回复上下文。微信桥默认要求原事件引用，显式授予主动发送后才使用同一会话最近的上下文。可持续多久以及平台是否受理，需实测确认。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md) · [腾讯绑定及验证说明](https://github.com/Tencent/openclaw-weixin/blob/main/docs/release-notes-bot-realname-auth_zh_CN.md) · [独立客户端准入咨询](https://github.com/Tencent/openclaw-weixin/issues/265)

真机账号就绪后按[快速开始](../README.md)绑定并运行培训应用。记录微信版本、绑定提示、入站发生时间、两条投递的编号和状态、手机收到时间、链接是否可打开。再单独对允许主动通知的测试主体核对有无上下文、短延迟和重启后的可用性。CodeFlowMu 联调另外记录即页提交、业务回执和原会话里的正式任务号或审批结果。
