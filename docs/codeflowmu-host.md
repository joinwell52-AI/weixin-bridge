# CodeFlowMu 首发接入

CodeFlowMu 是微信桥首发必接宿主。每个接入目标是 CodeFlowMu 中一个已授权的根任务聊天窗口。适配器使用独立宿主凭据，把微信原会话绑定到指定实例、工作区和 `binding.taskId`。不同任务窗口使用各自的轮次、表单和投递状态。重新扫码后，用通用 `weixin_channel_status` 核对新会话编号，再核对任务窗口授权。

同一个数字员工可以有多个独立任务窗口。微信原会话同一时间连接其中一个窗口，适配器按绑定发送，宿主复核任务号与原轮次。窗口 A 创建任务 B 后，创建回执仍发回原会话并标注 B 的任务号，后续对话沿用 A。切到另一个窗口时，先确认该窗口的宿主授权，然后使用本机管理员 MCP 的 `weixin_admin_set_task_window` 指定根任务号并重启适配器。

## 指定项目目录

适配器的 `binding.workspace` 对应 CodeFlowMu 授权工作区。用本机管理员 MCP 的 `weixin_admin_set_project_directory` 指定项目绝对路径，例如 `E:/projects/pilot`。每个项目的绑定选择自己的目录。微信消息无需携带电脑路径。[适配器配置示例](../examples/bridge.config.json) · [管理员工具](tools.md#本机管理员配置)

正式业务回执到达后，适配器在 `<项目目录>/WXBR` 留一份表单结果副本，文件名带任务号，内容含工作区、任务号和回执号。归档失败时，后续重试复用已存的回执，业务保持幂等。旧配置省略 `projectDirectory` 时仍可处理 CodeFlowMu 任务。数字员工的工作权限、任务执行位置和正式业务记录由 CodeFlowMu 工作区管理。

## AI 接入方案

直连 Codex 或 Cursor 时，微信桥连接用户选定的本机会话。接 CodeFlowMu 时，消息进入所绑定的任务聊天窗口，CodeFlowMu 为该任务解析 AI 接入方案和团队角色。

CodeFlowMu 的方案包含已配置连接、执行架构、模型和兼容配置。管理员在 CodeFlowMu 的「AI 接入方案」中测试并保存方案，再选用默认方案。获准的根任务可单独选择已测试方案，子任务继承所属根任务的设置。团队里的具体角色模型也由 CodeFlowMu 管理。选用方案从下一次模型会话生效。

获准的 PM 根任务可调用 CodeFlowMu 原生 MCP `codeflowmu_access_schemes` 查询、预览、选用和核对方案回执。微信桥管理员 MCP 管理本机项目归档路径和微信侧配置。CodeFlowMu 内应同时注册业务工作流需要的微信桥工具、保留原生 AI 方案工具，并以 CodeFlowMu 的授权和正式回执作为依据。

引入 Claude 等模型时，先在目标 CodeFlowMu 实例验证该模型、连接和执行架构组成的方案，再为对应任务窗口选用。当前 CodeFlowMu 源码有 `claude-api` 连接项及 Claude Code 运行入口，组合方案的实际可选性和执行结果需要通过宿主的测试及任务运行核对。

DeepSeek 有 CodeFlowMu 原生的 `deepseek-harness` 执行方案。由 CodeFlowMu 测试并登记连接，再为相应任务窗口选用；微信桥沿用任务窗口绑定。

## 多人和多个数字员工怎么接

| 用户场景 | 接法与首版状态 |
| --- | --- |
| 多个微信用户找同一个数字员工 | 每个用户各自授权一个 ClawBot，每条连接选择获准访问的任务窗口，回复各回自己的微信。双账号、本机模拟同一员工、各回原会话已验证，双账号真机及正式 CodeFlowMu 仍待联调。 |
| 一个微信用户找多个数字员工 | 每个工作任务有自己的聊天窗口。同一个微信原会话需要明确切换到另一个授权窗口。聊天内点名切换和并排打开多个入口待开发。 |
| 一个普通微信号打开多个独立机器人窗口 | 个人微信 ClawBot 按一个微信用户保留一个现行连接设计。腾讯官方插件扫码后清理同用户的旧连接记录。需要独立业务入口时，可另行评估企业开通的「微信客服」账号。 |

腾讯官方插件支持分别登录多个微信账号，并按账号、通道、对端隔离私聊会话。官方实现对同一微信用户保留最新连接记录。腾讯云智能工作台的 ClawBot 渠道也说明重复绑定会覆盖旧连接。[官方多账号说明](https://github.com/Tencent/openclaw-weixin#multiple-accounts) · [官方绑定源码](https://github.com/Tencent/openclaw-weixin/blob/main/src/auth/accounts.ts) · [腾讯云工作台绑定说明](https://cloud.tencent.com/document/product/1759/132562)

WeClaw 已在同一普通微信会话实现指定 Agent、切换默认 Agent 和重启后恢复选择。cc-connect 为不同微信账号分别保存游标和会话令牌。微信桥借鉴这两种做法，由一个通道进程收信，由 CodeFlowMu 决定当前用户能找哪些员工和处理哪些任务。[WeClaw 微信命令](https://github.com/fastclaw-ai/weclaw/blob/main/README_CN.md#聊天命令) · [cc-connect 微信通道](https://github.com/chenhg5/cc-connect/blob/main/docs/weixin.md)

未来的点名切换需要在宿主授权范围内选择具体任务窗口。原消息引用提供线索，宿主核对授权及归属。转交时记录该轮的微信会话、员工和任务，迟到回复使用原窗口的轮次，即页办理及正式回执沿用该轮的身份与任务授权。

需要在普通微信给用户提供交车、审批等独立入口时，可由企业开通不同「微信客服」账号。腾讯云已支持按客服渠道选择不同智能体，并用客服渠道 ID 和微信用户 ID 发送回复，受微信客服发送限制。若用户使用企业微信客户端，也可创建有独立名称、头像和 Bot ID 的企微智能机器人，支持单聊及群内 `@`。这两种渠道均待微信桥接入。[腾讯云微信客服接入](https://cloud.tencent.com/document/product/269/117050) · [腾讯云微信客服发送接口](https://cloud.tencent.com/document/product/679/116635) · [腾讯企微智能机器人指南](https://www.tencentcloud.com/zh/document/product/1316/84454)

## 安装和启动

1. 按[微信桥安装说明](../README.md)绑定 `delivery`。合并[核心授权示例](../examples/core.codeflowmu.config.json)的宿主项，配置独立的 `WX_CODEFLOWMU_TOKEN` 并启动核心服务。
2. 在同一安装目录安装已发布的即页 0.4.2。复制[授权目录](../examples/instant-page.context.json)和[适配器配置](../examples/bridge.config.json)，配置实例、工作区、微信会话和已授权根任务。已有配置可用 `weixin_admin_set_task_window` 补齐 `binding.taskId`。

```powershell
npm install --ignore-scripts instant-page-mcp@0.4.2
$env:PAGE_MCP_PORT = '8765'
$env:PAGE_MCP_CAPABILITY = '<从本机秘密配置取得>'
$env:PAGE_MCP_CONTEXT_FILE = 'E:\wx-install\instant-page.context.json'
$env:PAGE_MCP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-Pages'
$env:PAGE_MCP_LINK_TTL_SECONDS = '1800'
.\node_modules\.bin\instant-page-mcp-service.cmd
```

即页安装和版本说明见[即页 npm 包](https://www.npmjs.com/package/instant-page-mcp/v/0.4.2)。

认证网关可用同一个由 `createPageService` 创建的即页实例，同时提供本机能力接口与手机路由。网关绑定原员工、工作空间与任务范围，对读取和提交分别校验。页面路由为 `/p/:page_id` 和 `/p/:page_id/submit`，转发链接不会获得原权限。每个授权目录由独立即页实例提供。交车草稿使用[页面规格](../examples/delivery-page.spec.json)和对应目录。[固定 HTTPS 入口及 Windows 转发配置](mobile-pages.md)

3. 新终端继承即页端口、能力值以及 `WX_MCP_PORT`，设定适配器环境。

```powershell
$env:WX_MCP_TOKEN = $env:WX_CODEFLOWMU_TOKEN
$env:CFM_WEIXIN_CONFIG = 'E:\wx-install\bridge.local.json'
$env:CFM_WEIXIN_PORT = '8767'
$env:CFM_WEIXIN_CAPABILITY = '<为兼容 MCP 单独生成的能力值>'
$env:CFM_WEIXIN_HOST_CAPABILITY = '<与 CodeFlowMu 业务端点一致的能力值>'
.\node_modules\.bin\weixin-bridge-codeflowmu.cmd
```

4. 在 CodeFlowMu 的 `.codeflowmu/runtime/external-mcp.json` 中合并[专用 MCP 清单](../examples/codeflowmu.external-mcp.json)。示例只向 `PM-01` 提供入口。在已获准的任务运行环境登记此清单，替换 Node.js、安装包路径和此窗口独立的本机 MCP 能力值。不同任务窗口使用各自的授权和能力值。

## CodeFlowMu 专用工具

| MCP 工具 | 参数 | 结果 |
| --- | --- | --- |
| `weixin_cfm_get_task_context` | 无 | 根任务号 `task_id`、工作区 `workspace`、微信通道 `state`。 |
| `weixin_cfm_publish_task_reply` | `task_id`、`turn_id`、`reference`、`request_id` | 投递这轮已在 CFM 保存的 PM 公开回复，返回投递状态。 |
| `weixin_cfm_request_task_page` | `task_id`、`turn_id`、`request_id`、`specification` | 为本轮生成并投递进度页、交车资料页或审批确认页。 |
| `weixin_cfm_get_page_status` | `task_id`、`request_id` | 查看页面阶段 `page_state`、链接投递状态 `delivery_state`。获得正式回执后，返回 `business_receipt` 和回执投递状态 `receipt_delivery_state`。 |

`task_id` 使用绑定的根任务号。`turn_id` 由微信桥通过宿主的 `turn` 回调交给 CFM，随对应任务对话保存。需要异步发回复或页面时，先完成 `turn` 回调再调用专用工具。工具匹配原轮次和根任务，同一个 `request_id` 用于同一操作的重试。绑定外任务、其他轮次上的回复引用、未知请求都会返回 `not_found`。

进度展示在页面规格里使用空的 `actions`。交车和审批确认分别使用宿主授权的 `submit_task_draft` 和 `decide_approval` 引用，每页最多一个业务动作。页面收到了合法提交时，`page_state` 为 `submission_received`。CFM 返回正式结果后，`page_state` 为 `processed`，`business_receipt` 包含 `receipt_id`、业务任务号及 `status`。建单后的业务任务号可能是新任务号，工具外层的 `task_id` 仍是原绑定根任务。状态工具不返回表单字段、访问链接或凭据。两个投递状态各自使用微信桥的标准状态，`accepted` 表示微信平台受理。

其余页面阶段为 `queued`、`preparing`、`read_only`、`awaiting_submission`、`expired`、`revoked`。其中 `expired` 和 `revoked` 来自适配器观察到的可提交页面状态。

## 旧工具兼容

从 `weixin-mcp/server.mjs` 仍可发现旧版四个工具。原有回复和页面参数保持不变，旧状态查询仍按 `request_id`。通用入口 `core/server.mjs` 的状态查询按 `delivery_id`，需分别注册。旧服务命令 `codeflowmu-weixin-service` 仍可启动适配器，账号与游标由 `weixin-bridge-service` 管理。试点旧数据库及扫码数据和新版分别存放，使用新版流程重新绑定。

## CodeFlowMu 业务接线

将 `hostUrl` 指向 CodeFlowMu 进程中的私有接入路由。已安装的微信桥包提供 `adapters/codeflowmu/http.mjs` 中的 `createCodeFlowMuHostHandler`。在 CodeFlowMu 启动时，把宿主维护的绑定表和正式业务回调交给处理器，并挂载到本机 HTTP 服务或私有 HTTPS 服务。

```js
import { createServer } from 'node:http';
import { createCodeFlowMuHostHandler } from './node_modules/weixin-bridge-mcp/adapters/codeflowmu/http.mjs';

// 使用 CodeFlowMu 部署登记的绑定、能力值及业务回调。
const handle = createCodeFlowMuHostHandler({ grants: [{ binding, capability }], operations });
createServer({ requestTimeout: 10_000 }, handle).listen(8768, '127.0.0.1');
```

默认路由前缀为 `/weixin`。每个任务窗口绑定使用独立能力值，适配器的 `CFM_WEIXIN_HOST_CAPABILITY` 需与宿主授权一致。处理器核对 Bearer、`binding_id`、微信会话、授权工作区、`instance` 和 `bound_task_id`。随后使用宿主登记的 `binding.taskId` 定位获准的根任务聊天窗口，调用 `operations[操作名](参数, 已登记的绑定)`。回调使用正式权限、版本和持久化接口，预期拒绝通过 `BridgeError(403 | 404 | 409)` 返回。[任务会话](https://github.com/joinwell52-AI/codeflowmu/blob/794123058b8db012ca0da189b43fdf0c5ec2ff04/codeflowmu-shell/src/v3-task-conversation-routes.ts) · [任务创建与审批](https://github.com/joinwell52-AI/codeflowmu/blob/794123058b8db012ca0da189b43fdf0c5ec2ff04/codeflowmu-shell/src/mobile/mobileRoutes.ts)

| POST | 合同 |
| --- | --- |
| `turn` | 接收 `turn_id`、`event_id`、`text`、可选 `active_task_id`、`idempotency_key`。返回 `kind:"reply"` 加 `text`；或 `kind:"task"` 加 `task_id` 和可选 `text`、`reference`；或 `kind:"clarify"`；或 `kind:"page"` 加 `request_id`、`specification` 和适用的 `task_id`。需要异步处理时，CFM 按 `turn_id` 幂等保存轮次后可先返回 `kind:"accepted"`，完成后再调用专用 MCP 投递。 |
| `reply` | 输入 `reference`、`request_id`，专用工具还提供指定的 `turn_id`。核对员工、任务及轮次权限后读取已落盘的公开回复，返回同一 `reference`、原 `turn_id`、`task_id`、`text`。 |
| `authorize-page` | 输入 `request_id`、`specification`、可选原 `turn_id`。核对数据、字段和操作，返回 `turn_id`、适用的 `task_id`。可提交页面还返回稳定的 `operation_id`、`action_kind`、`action_reference`。同一业务操作再次出页须沿用操作 ID。 |
| `publish-page` | 输入 `request_id`、`page_id`、`turn_id` 和适用的 `task_id`。返回已接入认证网关的 `{"url":"https://配置中的域名/p/页面UUID"}`。 |
| `submit` | 根据 `idempotency_key`、`request_id`、`page_id`、`turn_id`、适用的 `task_id` 及提交 `submission` 复核权限、当前版本及业务字段。正式写入与幂等回执原子保存，同键重试返回同一 `idempotency_key`、`receipt_id`、`task_id`、`status`。创建返回 `created`，审批返回 `approved`、`rejected` 或 `stale`，保存类返回 `saved`。 |

宿主可先持久化对话轮次，再异步通过兼容工具投递迟到回复。应先响应 `turn`，再发起兼容 MCP 调用。仓库测试经过上述私有路由，使用模拟业务回调。正式部署还需在目标 CodeFlowMu 分支挂载这些回调并部署认证 HTTPS 网关。
