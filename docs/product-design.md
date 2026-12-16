# 微信桥 WXBR 产品与实施方案

**微信桥 · Weixin Bridge MCP** 让用户从普通微信连接本机的工作和对话。扫码绑定后，用户可以在原微信会话续聊本机 Codex 或 Cursor，也可以通过 CodeFlowMu 找数字员工交办工作。

- **通用对话接入**以 Codex、Cursor 为代表。用户选定本机会话，微信消息进入同一个会话，答复回原微信聊天。
- **CodeFlowMu 专用接入**以某个授权的任务聊天窗口为入口，由 CodeFlowMu 的 AI 接入方案和团队规则选择模型及执行架构。需要填写、查看明细或确认时发「即页」，正式办理结果回原微信聊天。

CodeFlowMu 是首发业务宿主。`weixin-bridge-mcp@0.1.0` 的通用通道已用独立培训应用验证。候选包提供 Codex 和 Cursor CLI 对话适配器，独立协议和本机恢复测试见验收记录。[验收记录](acceptance.md)

## 共用的微信通道

```mermaid
flowchart LR
    WX[普通微信 ClawBot] <-->|腾讯 iLink| Bridge[WXBR 通用微信桥]
    Bridge <-->|标准 MCP| Host[通用对话适配]
    Host <-->|App Server| Codex[本机 Codex 会话]
    Host <-->|ACP| Cursor[本机 Cursor CLI 会话]
    Bridge <-->|会话事件与投递| Adapter[CodeFlowMu 专用适配器]
    Adapter <-->|任务对话与业务回执| CFM[CodeFlowMu]
    Adapter <-->|生成页面与读取提交| Page[即页 MCP]
    Phone[手机微信内浏览器] <-->|HTTPS 表单| Page
```

| 部分 | 职责 | 使用方式 |
| --- | --- | --- |
| **微信桥核心** | 扫码绑定及撤销、按账号和会话收信、发送文字与链接、收发附件、查询投递状态。持久化入站事件和发送队列，服务重启后续接。 | 各宿主通过本机 MCP 入口接入，并使用分配给自己的微信账号及会话权限。 |
| **通用对话适配** | 把微信消息接到用户选定的宿主会话，把会话答复和运行状态传回原微信。 | ACP 宿主共用标准会话接口。Codex 的桌面排队仍可用自己的协议。第三方应用也可以通过 MCP 收发，维护自己的会话。 |
| **CodeFlowMu 专用适配** | 把微信会话映射到 CodeFlowMu 用户、实例和工作区，记录每轮所属任务，处理迟到回复。任务需要页面时调用即页，提交后向宿主取正式回执。 | 管理员登记绑定，连接 CodeFlowMu 私有业务端点、即页及手机认证网关。原有四个 MCP 工具继续提供兼容入口。 |

通用 MCP 入口有六项操作。`weixin_channel_status` 查连接，`weixin_read_events` 收信，`weixin_ack_events` 确认处理进度，`weixin_send_message` 发消息，`weixin_delivery_status` 查投递，`weixin_download_attachment` 下载附件。首版候选的通用入口已用独立培训应用验证。CodeFlowMu 兼容入口另有请求页面和按业务引用投递回复的工具。[通用工具合同](tools.md) · [CodeFlowMu 接入配置](codeflowmu-host.md)

## 通用对话接入实施方案

用户在电脑上登记「Codex · 官网项目」和「Cursor · 报表项目」。手机发「切到官网项目」再问「继续刚才的方案」，答复回原微信。稍后可以切到报表项目继续另一段对话。通用对话与 CodeFlowMu 专用接入可以分别安装和验收。

| 宿主 | 接法 |
| --- | --- |
| **Codex** | 当前已打开的对话使用 `codex-queue` 模式。微信输入通过 `codex queue` 进入原窗口，待本轮完成后回传对应的最终答复。未被其他进程占用的独立会话可使用 `codex` 模式，由 App Server 恢复该线程并发起新一轮。 [Codex 命令文档](https://learn.chatgpt.com/docs/developer-commands#codex-queue) · [Codex App Server 文档](https://developers.openai.com/codex/app-server) |
| **Cursor** | 通过 Cursor CLI 的 ACP 接口使用 `session/load` 恢复会话，以 `session/prompt` 发起一轮。首个接入目标是可由 ACP 加载的 Cursor CLI 会话，Cursor IDE 聊天窗口的互通单独验收。 [Cursor ACP 文档](https://cursor.com/docs/cli/acp) |
| **通用 ACP** | 配置 `kind: acp`，指定本机可执行文件、参数、项目目录和已有会话 ID。微信桥读取 ACP v1 的会话恢复能力，使用 `session/load` 或 `session/resume` 接回同一个会话，再用 `session/prompt` 续聊。适配器取消通过 ACP 请求的交互式工具批准。[ACP 会话规范](https://agentclientprotocol.com/protocol/v1/session-setup) |
| **HTTP 会话事件** | 配置 `kind: http-session-events`，指定 API 基址、已有会话 ID 和本机凭据环境变量。发送文本后按业务回执读取该轮事件，确认该轮正常结束才回微信。火山方舟 Managed Agents 使用这个接口形状。[方舟会话事件](https://docs.volcengine.com/docs/ark/session-event-stream?lang=zh) |

Windows 上使用 Codex 桌面自带的 CLI 登记 `codex-queue` 时，微信桥在提交前检查本机同一登录会话里是否有 Codex 桌面窗口。关窗后，新消息会收到线路离线提示。CodeFlowMu 普通聊天和任务聊天通过独立的 HTTP 接口运行，按各自的服务和模型状态处理微信消息。

用本机管理员 MCP 的 `weixin_admin_set_acp_target` 登记已安装的 ACP 宿主及已有会话。管理进程读取 `WX_CONVERSATION_CONFIG` 指向的现有对话配置。重启通用对话适配器后，微信里可用「会话列表」查看名称，再用「切到 研究项目」选择。例如使用 Node 启动已安装的 Claude Agent ACP：

```json
{
  "name": "研究项目",
  "host_name": "Claude",
  "command": "C:/Program Files/nodejs/node.exe",
  "args": ["E:/wx-install/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js"],
  "workspace": "E:/projects/research",
  "session_id": "REPLACE-WITH-AN-EXISTING-ACP-SESSION-ID"
}
```

使用模型 API 的第三方应用也可以作为微信桥 MCP 宿主。以 Claude Messages API 为例，应用负责保存会话历史，并随每次请求传入；微信桥提供入站事件、附件和原会话回复。[Claude Messages API](https://platform.claude.com/docs/en/build-with-claude/working-with-messages)

### 内置宿主接入

`weixin_admin_list_host_presets` 返回内置接入项和本机启动入口检测结果。ACP 宿主在本机登录后，可用 `weixin_admin_list_preset_sessions` 传入 `preset`、`workspace` 查询已有会话。宿主提供分页时，可用返回的 `next_cursor` 查下一页。宿主未开放会话列表时，从宿主取得会话 ID 后直接登记。

`weixin_admin_set_host_preset` 接收 `preset`、微信显示名 `name`、已有会话 `session_id`，以及 ACP 宿主的绝对工作目录 `workspace`。微信桥会查找常见安装位置并补齐 ACP 启动参数。如需指定本机入口，可传 `command` 为实际可执行文件或 JavaScript 入口的绝对路径。登记成功后按回执重启对话适配器，在原微信聊天发「对话列表」选择该会话。

登记默认验证指定会话。ACP 尝试恢复会话，HTTP 读取会话及事件，验证过程不会提交聊天消息。宿主找不到、要求登录、协议不支持恢复、会话拒绝访问或云端缺凭据时，管理员 MCP 会提示原因和处理方式。只想先验证时传 `check_only: true`。验证通过后，可继续用微信进行真实收发验收。

| 宿主 | `preset` | 接入入口 |
| --- | --- | --- |
| Claude Code | `claude-code` | [Claude Agent ACP](https://github.com/agentclientprotocol/claude-agent-acp) |
| DeepSeek Harness | `deepseek-harness` | [`dsh --profile acp`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md) |
| Google Antigravity CLI | `antigravity` | [`agy acp`](https://antigravity.google/docs/ide/extensions/acp/) |
| Cursor CLI | `cursor-cli` | [`agent acp`](https://cursor.com/docs/cli/acp) |
| OpenCode | `opencode` | [`opencode acp`](https://opencode.ai/docs/cli/acp/) |
| GitHub Copilot CLI | `github-copilot` | [`copilot --acp --stdio`](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) |
| 火山方舟托管智能体 | `volcengine-ark` | [HTTP 会话事件](https://docs.volcengine.com/docs/ark/session-event-stream?lang=zh) |

Antigravity 预设用于独立 CLI 对话。接入已打开的 Antigravity IDE 聊天需要宿主提供向当前窗口投递消息的接口。本机实测 `agy acp --app-data-dir antigravity` 可以加载桌面对话，但微信来信未实时显示在已经打开的窗口中。桌面与 ACP 同时写入同一对话时，观察到会话记录分叉。请将后台 ACP 接入限制在独立 CLI 对话。

要在 Antigravity 当前窗口查收并回复微信，可让该窗口运行静默等待任务。[当前窗口操作说明](user-manual.md#antigravity-ide-当前窗口收发)

微信桥在后台统一收信和排队。没有桌面投递入口的宿主使用 `current-window` 线路，由当前聊天等待并领取发给它的任务。窗口关闭后，微信桥仍可收信，工作台根据窗口最近的等待状态显示是否就绪。窗口接入应由宿主插件启动，避免安装者手动打开另一个收信服务。[窗口线路工具](tools.md#已登记的窗口线路)

宿主扩展能力按界面和版本验证。Antigravity App 的 MCP Apps 文档描述了通过 `ui/message` 发到当前会话的能力，Antigravity IDE 的支持范围不同。Grok Build 的 `stop` hook 可以在一轮结束时安排后续消息，仍需验证本机 Cursor IDE 的版本支持及循环上限。两条路径均需在原窗口实测后才能替代等待任务。[Antigravity MCP Apps](https://antigravity.google/docs/mcp-apps/) · [Grok Build hooks](https://docs.grok.com/build/agents-window/hooks)

登记火山方舟的已有托管会话也使用 `weixin_admin_set_host_preset`。从方舟取得已有会话 ID，使用预设默认的 API 地址和凭据环境变量名即可。

```json
{
  "preset": "volcengine-ark",
  "name": "方舟交车助手",
  "session_id": "sesn-REPLACE-WITH-YOUR-SESSION-ID"
}
```

把方舟 API Key 放进启动对话适配器的本机环境变量 `WX_CONVERSATION_HTTP_ARK`，按回执重启对话适配器后在微信选择该对话。同一个托管会话由微信桥单独写入，避免多个客户端把不同用户消息排进同一轮。此入口接收文字，按 `user.message` 回执读取 `agent.message`，等对应的正常结束状态才返回。重启时从已保存的回执查结果。 [方舟发送会话事件](https://docs.volcengine.com/docs/ark/send-event-api?lang=zh) · [方舟查询会话事件](https://docs.volcengine.com/docs/ark/list-events-api?lang=zh)

DeepSeek 模型也可由支持该模型的 ACP 宿主提供。例如在 OpenCode 里选定 DeepSeek，用 `opencode acp` 启动，再向微信桥登记已有的 OpenCode 会话。OpenCode 提供 ACP v1 的会话恢复，通过这条路径继续使用通用适配器。该组合的实际微信往返待验收。[OpenCode ACP](https://opencode.ai/docs/cli/acp/) · [OpenCode 模型提供方](https://opencode.ai/docs/console/providers/)

新出现的宿主也可走这两条通用接入路径。本机 ACP 用 `weixin_admin_set_acp_target`，提供兼容会话事件 API 的宿主可用 `weixin_admin_set_http_target`。使用 Node 版本的 ACP 宿主时，通用登记可以传入 `node.exe`，再把 JavaScript 入口和启动参数填入 `args`。

### 本机绑定和消息流转

1. **在电脑上选择对话。** 先在本机宿主中创建或选定会话，取得会话 ID 和工作区路径。给它起一个微信里容易输入的名字，例如「官网项目」。适配器保存微信账号、原会话、宿主与目标会话 ID 的映射。
2. **启动常驻适配器。** 适配器通过标准 MCP 读取微信事件，把消息与目标会话的对应关系写入本机后，再确认已读游标。按原微信事件 ID 去重。同一目标内的消息排队进入已选会话，命令执行和文件修改沿用宿主的授权流程。
3. **回复原微信。** 适配器收集本轮答复并交给微信桥投递。每轮单独记录来源，切换目标后，之前尚未返回的答复仍带原会话名。目标不可用时提示用户在电脑上恢复或重新选择。
   文字和附件进入适配器后，立即处理或按同一目标的轮次排队。10 秒内完成只发答案。超过 10 秒仍未完成，按实际状态异步提示一次。正式答复完成后立即提交并唤醒发送服务。首次欢迎和称呼引导独立处理。
   扫码绑定确认时，桥接服务主动尝试给刚绑定的账号发欢迎语，无需等首条消息。微信平台未确认受理时，已启用欢迎语的适配器会在首条可回复消息到达时提供接续提示。`welcomeMessage` 配置的是这条接续提示。
   可设置 `assistantName` 作为微信回复的名字，例如「小桥」。启用 `showHost` 后，按实际宿主署名为 `codex·小桥` 或 `cursor·小桥`。对话选择仍按各项目的登记名称进行。
   启用 `showModel` 后，Codex 从该轮会话记录取模型，ACP 宿主使用会话明确报告的模型。缺少模型或宿主选择「自动」时显示「模型未确认」。
   扫码后的欢迎语会问怎么称呼，并提示用户可从这条微信会话右上角的设置进入「…」修改机器人的备注名。启用 `askPreferredName` 后，用户可以发「叫我 小林」或「我叫小林」登记或更改自己的称呼。称呼由微信桥按账号和原会话保存，个人线路通过 Codex Queue 投递时，第一段保留用户原文。末尾附当前会话说明、称呼和 WXBR 事件编号，供微信桥匹配答复和表单。群聊仍沿用带发送者的消息头。
   图片和文件通过授权目录下载，把本机附件引用和文字一起送到选定对话。实际读取或识别由该对话的宿主完成。
   常用表单可在该微信会话的 `formShortcuts` 配置中按指令登记 `title`、`url` 和可选的 `expiresAt`（毫秒时间戳）。用户发送完整指令时，微信桥直接回有效的表单入口，由该会话授权的 HTTPS 来源控制投递。
4. **重启后续接。** 适配器恢复微信游标和会话绑定，重新连接同一宿主会话。中途断开且结果待确认的轮次会提示在电脑核对，避免自动重复向宿主提交。新消息照常接到已登记的会话。

### Windows 启动

通用微信服务和扫码绑定完成后，用 `weixin_channel_status` 取得获准的 `conversation_id`。复制[通用对话配置示例](../examples/conversation.config.json)，填入微信账号、会话号、真实工作区和宿主会话 ID。`command` 使用原生可执行文件的绝对路径。Cursor 若从 Windows 官方分发包装配，可用该包的 `node.exe` 加 `index.js` 启动，先在本机登录 Cursor CLI。

```powershell
$env:WX_CONVERSATION_CONFIG = 'E:\wx-install\conversation.local.json'
# 同一终端提供已绑定通道的 WX_MCP_PORT 和 WX_MCP_TOKEN。
.\node_modules\.bin\weixin-bridge-conversation.cmd
```

在另一窗口用同一适配器配置运行 `weixin-bridge-conversation.cmd --status`，查看通道是否在线、是否匹配登记会话，以及本地入站和新产生的投递回执计数。`queued` 和 `sending` 表示仍在投递，`accepted` 表示平台受理。整条微信是否显示以手机为准。最终回执保存在适配器状态库，服务重启后继续查询尚在排队的答复；`unknown` 保留待核对的回执，不自动补发。

在微信发「会话列表」查看已登记的目标，发「切到 官网项目」切换，再正常发消息。每个适配器使用独立的宿主授权和本机状态库。可用只读宿主配置试跑。按会话保留原生工作区和权限，适配器遇到必须交互批准的操作会拒绝或提示检查电脑。

### 微信中显示的头像和名称

普通微信 ClawBot 用户可在会话的「更多」页设置头像和备注名。腾讯云智能体开发平台也将 ClawBot 和微信客服分成两套渠道配置。公开的 ClawBot 配置只有绑定信息，微信客服配置有客服名称和头像。[腾讯云渠道结构](https://cloud.tencent.com/document/api/1759/132545#WechatClawBotChannelConfig)

若需要给所有用户统一展示 CodeFlowMu 数字员工的名称和头像，可以考虑企业微信提供的「微信客服」。企业微信管理员开通并授权客服账号后，可用 `kf/account/update` 管理外观。面向用户的客服链接在普通微信中打开一条独立的客服会话。这个选型还要实测允许的消息时限和主动通知能力。企业微信自建应用可设置自己的名称和头像，服务于获准的企业成员。微信开放平台的小程序基本信息权限适用于已授权的小程序。[微信客服账号管理实现](https://hex.pm/packages/wechat_sdk/0.20.0/files/lib/wechat/work/kf/account.ex?fallback=default) · [腾讯云扫码授权示例](https://cloud.tencent.com/document/product/679/88892) · [设置企业微信应用](https://developer.work.weixin.qq.com/document/path/90228) · [小程序授权权限说明](https://main.qcloudimg.com/raw/document/product/pdf/1301_67286_cn.pdf)

### 通用接入验收

- **两端各走一遍。** 在电脑上的 Codex 会话中交代一项背景，手机接着追问，回到电脑核对同一线程的上下文。Cursor 按相同步骤核对已绑定的 CLI 会话。
- **验证切换和重启。** 同一微信会话登记两个目标，交错发消息，核对答复归属。重启微信桥与适配器后继续追问，原会话仍能接上。
- **验证授权和重试。** 只有本机登记的对话能接收微信输入。重复微信事件只进入宿主一次，过期或失效的会话绑定返回可操作的提示。

## CodeFlowMu 专用业务接入

CodeFlowMu 执行任务创建、审批和保存，校验身份、权限与对象版本，并保存正式记录和回执。即页按本次操作生成手机表单，负责展示、字段校验与保存提交。认证网关在用户打开和提交时校验身份、任务以及办理权限。以下连接关系与业务流程对应 CodeFlowMu 专用接入。

数字员工运行使用 CodeFlowMu 的 AI 接入方案。CodeFlowMu 可以按默认方案管理项目，也可以按授权为根任务选择已测试的方案。项目归档路径由微信桥的管理员工具配置，运行方案用 CodeFlowMu 的原生入口管理。[AI 接入方案](codeflowmu-host.md#ai-接入方案)

### 多对一和一对多

| 用户需要 | 具体方案 | 当前状态 |
| --- | --- | --- |
| **多人找同一个数字员工** | 张三和李四各用自己的微信扫码，两个账号接入同一个微信桥。CodeFlowMu 按各自身份授权，允许两人都找交车员工，回复各回各的微信会话。 | 已用两个隔离账号和同一个模拟员工在本机验证，双账号真机待验收。 |
| **一个人找多个数字员工** | 给想跟进的工作指定一个已授权的任务窗口。切换到另一个任务时明确更改绑定，任务上下文各自保存。 | 首版候选支持绑定单个任务窗口。微信内点名切换列入后续实现。 |
| **一个微信号有多个独立业务入口** | 普通微信 ClawBot 采用每个用户一个现行连接的产品设计。腾讯官方插件会清理同用户旧绑定。需要「交车」「审批」分别进入时，可评估企业开通的多个微信客服账号，各渠道接不同员工。 | 微信客服是独立渠道，受其发送规则约束，列入后续评估。 |

多对一参考腾讯官方多账号登录和 cc-connect 的独立游标、会话令牌。一个会话里选不同员工的交互参考 WeClaw，其微信用户可指定 Agent 或切换默认 Agent。WXBR 采用自己的本机通道与 CodeFlowMu 适配器。[腾讯多账号说明](https://github.com/Tencent/openclaw-weixin#multiple-accounts) · [腾讯旧绑定处理](https://github.com/Tencent/openclaw-weixin/blob/main/src/auth/accounts.ts) · [cc-connect 微信通道](https://github.com/chenhg5/cc-connect/blob/main/docs/weixin.md) · [WeClaw 微信命令](https://github.com/fastclaw-ai/weclaw/blob/main/README_CN.md#聊天命令) · [腾讯云微信客服](https://cloud.tencent.com/document/product/269/117050)

### 两条首发业务流程

#### 任务续聊和进度

1. 管理员把微信会话绑定到已授权的任务 A 聊天窗口。用户在微信问「到哪了？」时，适配器一并传递原消息、微信会话和绑定任务号。
2. CodeFlowMu 在 A 的任务窗口处理并返回结果。迟到回复按 A 的原轮次和任务号核对归属，再回原微信会话。
3. 要续聊 B，先选择它的授权窗口。A 和 B 各有对话记录、表单和投递状态。

#### 交车建单和审批

1. 用户说「帮我发起一个交车任务」。CodeFlowMu 确认需要补齐的字段和本次办理授权，适配器调用即页生成专用表单，微信桥把链接发到原会话。
2. 用户在手机打开并提交。即页校验字段并保存提交，适配器读取结果后转交 CodeFlowMu。审批同样在此步骤校验当前审批材料版本和办理权限。
3. CodeFlowMu 正式创建任务或执行审批，返回业务回执。微信桥拿到 `created` 和任务号后回复「已创建」。拿到 `approved` 后回复「已批准」，审批驳回或材料失效则返回对应状态。
4. 微信重复推送按原消息标识去重。重复提交、断线重试或适配器重启沿用同一个业务幂等键。正式业务写入和回执由 CodeFlowMu 原子保存，重试取回同一回执。此链路已通过本机模拟业务验证，正式宿主仍需接线验收。[业务端点和回执合同](codeflowmu-host.md#codeflowmu-业务接线) · [验收记录](acceptance.md)

## 产品特点和优势

- **微信里就能开始办事。** 用户沿用熟悉的聊天方式。只有涉及录入、明细或确认时才打开即页，办理结果自动回到原会话。
- **桌面聊过的事可以从手机接着问。** 通用方案沿用用户选定的 Codex 或 Cursor 会话，让前文和项目上下文由原宿主继续管理。
- **工作对话按任务独立。** 微信延续所选任务窗口，任务号随办理轮次记录，员工可以把回复和表单与正式任务记录对上。
- **办理结果可核对。** 微信平台受理、手机收到、页面提交、CodeFlowMu 正式办理分别有状态。平台回执丢失时，微信投递记为 `unknown`，以免重复发送可能已到达的消息。
- **通用接入与业务权限各有归属。** 第三方能复用同一套通道工具，CodeFlowMu 负责数字员工、任务、审批和审计。每个宿主按授予的账号、链接来源和附件目录运行，正式业务权限由 CodeFlowMu 复核。

普通微信首版使用 iLink 的授权机器人会话。主动通知要求宿主明确获准，且原会话有可用的入站上下文，最终受理取决于微信。图片和文件可按授权目录收发，单件上限 16 MiB。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md) · [通道行为和附件配置](tools.md)

## 实施与首版验收

| 步骤 | 要完成的事 | 当前记录或验收标准 |
| --- | --- | --- |
| **通用通道与安装** | Windows 安装、扫码、独立宿主标准 MCP 收发、链接打开、队列重启恢复。 | 源码回归 25 项通过，干净目录安装后 11 项通过。普通微信真机验证了文字和链接收发、链接打开、在已有会话里主动通知。附件收发及双账号隔离有本机证据，仍需真机复验。 |
| **CodeFlowMu 首发接线** | 在目标实例挂载正式业务回调，部署即页的手机认证 HTTPS 网关。 | 用真机跑通任务 A/B、交车建单和审批。核对原会话消息、即页提交、CodeFlowMu 记录及回执。重复提交和重启后只产生一项正式业务记录。 |
| **Codex 和 Cursor 对话接入** | 候选包包含会话选择、微信收信、对话接续和结果回传。 | 本机协议测试通过，手机追问、重启续聊及切换归属在真实宿主上验收。 |
| **按员工切换** | 在 CodeFlowMu 适配层增加点名与切换，按员工保存当前任务。 | 微信切到审批员工后，交车员工的迟到回复仍带原员工和任务号。越权请求被拒，无法区分时询问用户。 |
| **独立入口扩展** | 需要多个对外业务窗口时，用企业测试账号评估微信客服接入。 | 验证多个客服入口、身份和会话隔离，以及平台允许的主动通知条件，再决定接入范围。 |

首版发布前确认 npm 包名和版本，并以目标 CodeFlowMu 实例的业务联调作为发布验收。安装和验收操作见[Windows 安装](../README.md#windows-安装)、[CodeFlowMu 首发接入](codeflowmu-host.md)和[分项验收记录](acceptance.md)。
