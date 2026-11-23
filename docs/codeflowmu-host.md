# CodeFlowMu 首发接入

CodeFlowMu 是微信桥首发必接宿主。员工在微信把工作交给 CodeFlowMu 数字员工，并在同一会话跟进任务。CodeFlowMu 通过外部 MCP 插件加载微信工具。适配器以独立的宿主凭据订阅一个微信账号，把已授权的原会话映射到指定员工、实例及工作区。不同员工或实例使用独立订阅、端口和数据目录。重新扫码后，用通用 `weixin_channel_status` 核对新会话编号，复核员工身份后再更新配置。

同一个员工可以在同一微信原会话处理多个任务。绑定确定员工、实例和工作区，CodeFlowMu 再根据当轮内容和活动任务解析 task_id，并将它连同原始 turn_id 保存在适配器。切换任务只改变后续消息的默认上下文，已关联任务的延迟回复仍按原轮次标注。下次指令可能指向多个任务时，宿主返回 clarify 并由微信桥请求任务名或任务号。

## 安装和启动

1. 按[微信桥安装说明](../README.md)绑定 `delivery`。合并[核心授权示例](../examples/core.codeflowmu.config.json)的宿主项，配置独立的 `WX_CODEFLOWMU_TOKEN` 并启动核心服务。
2. 在同一安装目录安装已发布的即页 0.4.1。复制[授权目录](../examples/instant-page.context.json)和[适配器配置](../examples/bridge.config.json)，填写实际员工、实例、工作区、会话编号和路径。

```powershell
npm install --ignore-scripts instant-page-mcp@0.4.1
$env:PAGE_MCP_PORT = '8765'
$env:PAGE_MCP_CAPABILITY = '<从本机秘密配置取得>'
$env:PAGE_MCP_CONTEXT_FILE = 'E:\wx-install\instant-page.context.json'
$env:PAGE_MCP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-Pages'
$env:PAGE_MCP_LINK_TTL_SECONDS = '1800'
.\node_modules\.bin\instant-page-mcp-service.cmd
```

即页安装和版本说明见[官方发布页](https://github.com/joinwell52-AI/instant-page-mcp/releases/tag/v0.4.1)。

认证网关可用同一个由 `createPageService` 创建的即页实例，同时提供本机能力接口与手机路由。通过即页的 `createAuthenticatedBrowserHandler` 绑定原员工、工作空间与任务范围，对读取和提交分别校验。页面路由为 `/p/:page_id` 和 `/p/:page_id/submit`，转发链接不会获得原权限。即页 0.4.1 每个授权目录由独立实例提供。交车草稿使用[页面规格](../examples/delivery-page.spec.json)和对应目录。

3. 新终端继承即页端口、能力值以及 `WX_MCP_PORT`，设定适配器环境。

```powershell
$env:WX_MCP_TOKEN = $env:WX_CODEFLOWMU_TOKEN
$env:CFM_WEIXIN_CONFIG = 'E:\wx-install\bridge.local.json'
$env:CFM_WEIXIN_PORT = '8767'
$env:CFM_WEIXIN_CAPABILITY = '<为兼容 MCP 单独生成的能力值>'
$env:CFM_WEIXIN_HOST_CAPABILITY = '<与 CodeFlowMu 业务端点一致的能力值>'
.\node_modules\.bin\weixin-bridge-codeflowmu.cmd
```

4. 在 CodeFlowMu 的 `.codeflowmu/runtime/external-mcp.json` 中合并[兼容 MCP 清单](../examples/codeflowmu.external-mcp.json)，按团队角色配置权限，示例使用 `PM-01`。替换 Node.js 和已装包路径以及兼容能力值。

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

默认路由前缀为 `/weixin`。每个绑定使用独立的能力值，适配器的 `CFM_WEIXIN_HOST_CAPABILITY` 需与该绑定一致。处理器先核对 Bearer 和 `binding_id`、`account_id`、`conversation_id`、`principal`、`workspace`、`instance`，再调用 `operations[操作名](参数, 已登记的绑定)`。绑定对象由服务端配置提供。回调使用正式权限、版本和持久化接口，预期拒绝通过 `BridgeError(403 | 404 | 409)` 返回。[任务会话](https://github.com/joinwell52-AI/codeflowmu/blob/794123058b8db012ca0da189b43fdf0c5ec2ff04/codeflowmu-shell/src/v3-task-conversation-routes.ts) · [任务创建与审批](https://github.com/joinwell52-AI/codeflowmu/blob/794123058b8db012ca0da189b43fdf0c5ec2ff04/codeflowmu-shell/src/mobile/mobileRoutes.ts)

| POST | 合同 |
| --- | --- |
| `turn` | 接收 `turn_id`、`event_id`、`text`、可选 `active_task_id`、`idempotency_key`。返回 `kind:"reply"` 加 `text`；或 `kind:"task"` 加 `task_id` 和可选 `text`、`reference`；或 `kind:"clarify"`；或 `kind:"page"` 加 `request_id`、`specification` 和适用的 `task_id`。 |
| `reply` | 输入 `reference`、`request_id`。核对员工及任务权限后读取已落盘的公开回复，返回同一 `reference`、原 `turn_id`、`task_id`、`text`。 |
| `authorize-page` | 输入 `request_id`、`specification`、可选原 `turn_id`。核对数据、字段和操作，返回 `turn_id`、适用的 `task_id`。可提交页面还返回稳定的 `operation_id`、`action_kind`、`action_reference`。同一业务操作再次出页须沿用操作 ID。 |
| `publish-page` | 输入 `request_id`、`page_id`、`turn_id` 和适用的 `task_id`。返回已接入认证网关的 `{"url":"https://配置中的域名/p/页面UUID"}`。 |
| `submit` | 根据 `idempotency_key`、`request_id`、`page_id`、`turn_id`、适用的 `task_id` 及提交 `submission` 复核权限、当前版本及业务字段。正式写入与幂等回执原子保存，同键重试返回同一 `idempotency_key`、`receipt_id`、`task_id`、`status`。创建返回 `created`，审批返回 `approved`、`rejected` 或 `stale`，保存类返回 `saved`。 |

宿主可先持久化对话轮次，再异步通过兼容工具投递迟到回复。应先响应 `turn`，再发起兼容 MCP 调用。仓库测试经过上述私有路由，使用模拟业务回调。正式部署还需在目标 CodeFlowMu 分支挂载这些回调并部署认证 HTTPS 网关。
