# 通用 MCP 工具合同

## 首次连接微信

在 0.1.6 的默认配置中，宿主登记 `weixin-bridge-mcp` 时可同时省略 `WX_MCP_PORT` 和 `WX_MCP_TOKEN`，然后用 `weixin_connect` 打开本机扫码页。手机确认后由后台通道接收消息。有配对码时在扫码页输入。已配置端口和能力值的宿主继续使用原来的账号授权。

新聊天连接时，`weixin_connect` 先提供个人线路（`route_type: "personal"`）和群聊线路（`route_type: "group"`）两种选项。选定后传宿主真实聊天 ID `window_id`。创建群聊还需提供 `group_name`，创建者成为群主。扫码完成后，沿用线路参数及确认后的 `account_id` 并传 `reuse: true` 完成登记。已有在线的微信授权也可直接复用。同一个聊天只能登记一种线路，个人线路与群聊线路监听均须使用返回的 `listener_profile_dir`、`listener_window_id` 和 `account_id`。个人窗口可直接沿用 `listener_args`，追加真实标题和宿主。用 `weixin-bridge-service status --profile-dir "<listener_profile_dir>"` 核对同一实例。终端不一定继承 MCP 的环境变量。

个人线路支持 `current_chat` 和高级 `cli_session`。使用 `cli_session` 时，先登记独立 CLI 会话并将其设为 `WX_CONVERSATION_CONFIG` 的默认目标。Windows Codex 群聊线路通过独立群聊窗口的 Queue 自动续聊，其他宿主使用独立聊天监听，群聊成员可发「群聊帮助」或 `/group help` 查看命令。

## 初始化本机配置

标准安装的宿主登记位于系统用户的 Weixin-Bridge-Hosts/hosts.sqlite。微信账号、凭据和线路继续保存在选定的数据目录。检测到多套历史配置时，在本机「微信桥设置 → 宿主管理」确认使用哪套，再重新加载各宿主。已有配置不会自动合并。显式自定义目录和指定端口及令牌的独立集成保持隔离。宿主身份依据本机 MCP 客户端和启动环境识别，属于同一系统用户下的误操作防护，不隔离拥有本机文件权限的其他程序。

调用 weixin_initialize 只打开本机确认页，返回 confirmation_required、manager、host 和 scopes。可传真实 window_id，未确认当前聊天时单条重置不可用。禁止使用昵称或其他窗口 ID。普通宿主提供 chat、host，主管理端另有 global。单条及宿主重置仅处理登记了归属的线路。旧版没有归属记录的线路不会按标题推断删除。群聊重置断开宿主助手，保留群和成员。全局初始化需要点击确认并输入「初始化整个微信桥」。所有宿主重新加载后使用新目录，原目录保留。

后台恢复与权属交接分开。主管理端在线时由该端在本机页面选择「设为主管理端」，离线后可从其他宿主手动交接给在线宿主。心跳超时约 35 秒。旧页面不能覆盖新的管理权。接入普通聊天无需初始化或选择 CLI。

## 本机管理员配置

在本机管理宿主注册一个独立的 stdio MCP，命令使用安装后的 `weixin-bridge-admin`，参数为 `--local-admin`。进程从 `WX_FORM_CONFIG`、`CFM_WEIXIN_CONFIG` 和 `WX_CONVERSATION_CONFIG` 读取对应的配置路径，可按实际部署登记所需的服务。管理工具在这个本机 MCP 入口提供。

| 工具 | 参数与作用 |
| --- | --- |
| `weixin_admin_get_settings` | 查询当前语言、支持的语言、转发模式、地址、表单目录、通用对话目标，以及 CodeFlowMu 工作区、任务窗口和本地归档目录。 |
| `weixin_admin_list_conversations` | 无参数。返回此微信账号的目标列表、当前对话 `current_target`，以及本机状态库是否可用 `state_available`。 |
| `weixin_admin_switch_conversation` | 传已登记的目标名称 `name`。写入微信会话选中项，新入站消息使用所选目标，已进入处理的消息仍由原目标回复。 |
| `weixin_admin_set_language` | 传 `language`，`zh-CN` 为简体中文（默认），`en` 为英文。设置保存到本机，适用于读取同一语言配置的全部连接。 |
| `weixin_admin_list_host_presets` | 列出内置宿主、接入协议、本机入口检测结果和官方接入文档。 |
| `weixin_admin_list_preset_sessions` | 传 ACP 宿主 `preset` 和工作目录 `workspace`，查询已有会话。可传 `command`、`args` 指定程序入口，传 `cursor` 翻页。 |
| `weixin_admin_set_window_target` | 传显示名 `name`、窗口 ID `session_id`、宿主名 `host_name` 和本机凭据环境变量名 `token_env`，登记当前窗口线路。保存后按回执重新加载对话适配器。 |
| `weixin_admin_set_host_preset` | 传 `preset`、显示名 `name`、已有会话 `session_id`。ACP 宿主还需 `workspace`。按回执重启对话适配器，微信对话列表即可选择新登记的会话。 |
| `weixin_admin_set_http_target` | 登记会话事件 API 基址 `endpoint`、已有会话 `session_id`、凭据环境变量名 `token_env` 和显示名称 `name`。重启对话适配器后生效。 |
| `weixin_admin_set_acp_target` | 登记名称 `name`、本机程序 `command`、工作目录 `workspace` 和已有会话 `session_id`，可带程序参数 `args` 及显示名 `host_name`。使用管理员认可的本机程序和参数。 |
| `weixin_admin_allow_origin` | 传 `account`、`origin`，为该账号的表单发布授权增加一个 HTTPS 地址。 |
| `weixin_admin_set_relay` | 传数字 `mode`，`0` 是免费，`1` 是自有服务器。传可选的 `origin` 可更新该档的地址。 |
| `weixin_admin_set_form_link_ttl` | 传 `ttl_seconds` 设置新表单链接的有效期，单位为秒，例如 `86400` 是一天。重启表单发布服务后生效。用 `weixin_admin_get_settings` 查询当前设置。 |
| `weixin_admin_set_official_relay_tunnel` | 保存官方转发的 `host`、`user`、本机 `identity_file`、`known_hosts_file`，可选 `ssh_port` 和 `remote_port`。模式 `1` 下由微信桥发布服务负责 SSH 连接和自动重连。 |
| `weixin_admin_set_page_directory` | 传 Windows 绝对路径 `directory`。停止发布服务后，可由工具复制每个账号的页面和已整理结果，再保存新目录。源记录保留，可作为回退。 |
| `weixin_admin_set_file_limits` | 传 `max_file_mib` 和 `quota_mib` 配置「我的文件」单文件上限与每用户配额，默认 1024 和 5120。重启发布服务后生效。 |
| `weixin_admin_grant_file_folder` | 传已绑定微信的 `account`、手机端显示的 `name` 和本机绝对路径 `directory`，授予该微信用户查看和下载权限。 |
| `weixin_admin_revoke_file_folder` | 传 `account` 和 `name`。撤销后该用户刷新时不再看到文件夹，旧下载地址也会失效。 |
| `weixin_admin_set_task_window` | 传已由 CodeFlowMu 宿主授权的根任务号 `task_id`。保存此微信适配器对应的任务聊天窗口，重启适配器后生效。 |
| `weixin_admin_set_project_directory` | 传已存在的项目绝对路径 `directory`，保存为当前已授权 CodeFlowMu 工作区的归档目录。 |

CodeFlowMu 的模型、执行架构和团队设置通过 CodeFlowMu 的「AI 接入方案」管理。已获授权的 PM 根任务可使用宿主原生 `codeflowmu_access_schemes`。[CodeFlowMu 接入说明](codeflowmu-host.md#ai-接入方案)

`weixin_admin_set_host_preset`、`weixin_admin_set_acp_target` 和 `weixin_admin_set_http_target` 默认先验证指定会话。无法连接时，返回简体中文或英文的 `message` 与稳定错误码 `code`，本次配置不写入。传 `check_only: true` 可只验证，传 `verify_connection: false` 可提前保存离线配置，回执会显示 `connection_status: unverified`。

对话管理工具使用管理员进程的 `WX_CONVERSATION_CONFIG` 和同一适配器的 `WX_CONVERSATION_DATA_DIR`。每个微信连接应登记自己的管理员 MCP 配置。适配器首次启动后即可切换已加载的目标，微信端发送「对话列表」也会读到选中项。新增或修改目标需要先重启对话适配器。没有状态库时，切换返回 `conversation_state_unavailable`。

使用新地址时先授权对应账号，再切换转发。工具返回 `restart_required`，列出本次保存涉及的服务。`channel` 是微信通道，`forms` 是表单发布，`codeflowmu` 是数字员工适配器，`conversation` 是通用对话适配器。服务重启后使用新设置。迁移时遇到同名目录会保留现有内容，并返回 `destination_in_use`。管理员工具读取和写入固定的本机配置。

Windows 默认使用 `%LOCALAPPDATA%\Weixin-Bridge\language.json`，由语言工具写入。自定义部署可以将 `WX_BRIDGE_LANGUAGE_FILE` 设为本机绝对路径，管理员 MCP、各服务和各 MCP 入口须指向同一文件。语言切换回执中的 `channel_mcp`、`forms_mcp`、`codeflowmu_mcp` 分别表示通道、表单和兼容 MCP 子进程，重新连接对应 MCP 即可加载新工具说明。管理员 MCP 自己重新发现工具时会读取新设置。已发布表单的链接、原语言和提交记录由原请求保留。

## 通用通道

服务监听本机回环端口。MCP 子进程使用 `WX_MCP_PORT` 和 `WX_MCP_TOKEN`。每个授权主体在服务配置中有稳定 `id`、独立能力值环境变量、可操作账号别名、HTTPS 来源清单及可选 `allowProactive`。一个主体和一个账号构成一个独立订阅。工具发现会公布每项操作的请求和响应 JSON Schema，错误响应使用结构化 code。

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `weixin_channel_status` | `{}` | `accounts[]` 含获准的 `account_id`、`state`、绑定时的 `conversation_id` 和可选的 `welcome_state`。同时返回 `receive_types`、`send_types` 和 `link_format`。 |
| `weixin_read_events` | `account_id`，可选 `cursor`、`limit`、`wait_ms`、`window_id`、`window_title` | `events[]`、`next_cursor`。默认从已确认位置读取 20 条，最多 100 条。队列为空时可通过 `wait_ms` 等待，最长 20 秒；传入 `window_title`（可选 `window_id`）可把当前聊天绑定为一条独立可切换线路。 |
| `weixin_ack_events` | `account_id`、`cursor`，可选 `window_id`、`window_title` | 已确认位置 `cursor`。确认到指定位置前的事件均已处理，重复确认安全。带窗口参数时确认的是该聊天线路的游标。 |
| `weixin_send_message` | `account_id`、`conversation_id`、`request_id`、`content`，可选 `reply_to` | `delivery_id`、`account_id`、`conversation_id`、`request_id`、`state`。 |
| `weixin_delivery_status` | `account_id`、`delivery_id` | 原投递与补发各有状态。可附 `reconciliation`、`attempts`、`warning`、`my_files`。 |
| `weixin_resend_message` | `account_id`、`conversation_id`、`resend_of`、`confirmation_id` | 用户明确确认后，按最后一次个人投递 ID 补发。新回执含 `resend_of`、`original_delivery_id`、`requested_at`（毫秒）、`source`。 |

同一请求网络重试沿用原 `request_id`，不调用补发工具。结果未知时先提示用户核对微信和「我的文件」。确认后为这次操作生成稳定的 `confirmation_id`，重复提交沿用它。桥侧分配新的请求和投递 ID，按投递 ID 分别对账。即使确认标识不同，同一个父投递也只能产生一条补发。再次主动补发需用户重新确认最新投递。旧记录可查询，缺少来源时不允许补发。
| `weixin_download_attachment` | `account_id`、`event_id`、`attachment_id` | 附件类型、文件名、已下载的本机路径和实际字节数。 |

事件含 `event_id`、`message_id`、`account_id`、`conversation_id`、`time_ms`、`content`、`can_reply`。平台没有提供时间时 `time_ms` 为 0。回复用原事件的 `event_id` 作为 `reply_to`。内容格式为 `{"type":"text","text":"..."}` 或 `{"type":"link","url":"https://...","title":"..."}`，标题可省略。文本可在原段落中包含多个 HTTPS 网址。使用「微信桥设置 → 链接管理」设置默认权限或按微信账号覆盖。默认允许所有 HTTPS 链接，仍过滤含登录凭据、格式无效或使用其他协议的地址。已保存的全局或账号规则继续有效。白名单按协议、域名和端口精确匹配，包含宿主授权和用户添加的来源。禁止链接也会阻止工作台等独立链接。单独的 link 类型被拒时仍返回 origin_denied。正文链接被过滤时保留其他文字，回执 links.allowed 和 links.filtered 分别统计保留和过滤的数量，links.reasons 按 disabled、https_required、invalid_url、credentials、origin_denied 计数，不回显网址。queued 表示排队，需用 weixin_delivery_status 核实最终状态。桥接通道把标题和 URL 作为文字发送，点击行为由微信决定。

宿主可在每个聊天窗口分别挂起读取请求，例如 `{"account_id":"weixin","wait_ms":20000,"window_title":"微信桥联调"}`。已有消息立即返回，队列为空时在收到新事件或达到等待时间后返回。空结果可继续等待。不同聊天窗口传入各自的 `window_title`（或 `window_id`）后各自持有独立游标与等待锁，同一 IDE 多开聊天窗口互不冲突。

对于不支持外部续聊队列的 IDE 聊天窗口，推荐直接运行内置零额度等待命令 `weixin-bridge-service wait --profile-dir "<listener_profile_dir>" --window-id "<listener_window_id>" --account "<account_id>" --title "<真实聊天名>" --host "<宿主名>"`（底层使用 `wait_ms: 20000` 长轮询，空等期间严格 0 模型额度消耗，收到非空事件输出 JSON 并退出唤醒主对话）。窗口主动断开或进程被终止时，该线路会立即从「线路」列表和工作台移除；正常重连或回复间隙仍保留 90 秒宽限期防止闪烁。普通微信消息只分发给当前激活的那条聊天线路，互不串话。

### 已登记的窗口线路

[三宿主示例](../examples/conversation.windows.config.json)沿用同一个微信绑定。Codex 使用 `codex-queue`，Cursor 和 Antigravity 可通过 `weixin_admin_set_window_target` 登记为 `current-window`。三个宿主使用同一微信数据目录、`WX_CONVERSATION_CONFIG` 和 `WX_CONVERSATION_DATA_DIR`。中央对话适配器持有原微信游标。为每个窗口生成不同能力值，由中央适配器和对应窗口的 MCP 进程共享。窗口进程设置自己的 `WX_CONVERSATION_WINDOW_ID`，该值与线路的 `sessionId` 一致。

窗口内的等待任务循环调用 `weixin_window_receive`，空结果继续等待。收到任务后，将答复和原 `event_id`、`claim` 交给 `weixin_window_reply`。微信桥按消息入队时的线路署名并回原微信。工作台可以在已登记线路之间切换，新消息使用新线路，正在等回复的旧消息沿用原线路。MCP 配置加载后仍需在 Cursor 或 Antigravity 当前窗口启动等待任务。

同一条任务只会交给一个读取者。路由器重启后，原窗口仍可用原 `claim` 提交回复。已领取的任务超时后保留待核对状态，避免在窗口可能已经处理的情况下再次派发。使用同一个 `claim` 重交同一答复会复用处理结果。

通过 MCP 用 `weixin_send_message` 回复文字时，传原消息的 `reply_to`，微信桥默认根据 MCP 宿主名称添加署名，例如「【Cursor·小桥】」。已知对话名或模型时，可在 `current_chat` 中传 `title` 和 `model`，例如 `Gemini 4 Neon`。字段校验失败时，`invalid_arguments` 会附上对应的 `field`。用户要求原样回包时传 `verbatim: true`。重试时沿用原始参数和 `request_id`。

默认安装的当前窗口模式由微信桥直接处理「线路」「选 1 / 切到 名称」「停掉 1 / 断开 名称」「帮助」「欢迎语」「叫我小林」「工作台」和「我的文件」。「线路」列出所有在线聊天线路并标注当前线路，「选 1」或「切到 名称」可直接切换，「停掉 1」或「断开 名称」可从微信侧远程断开线路并通知电脑端 `wait` 进程优雅退出。微信和工作台均不能建群。「建群」只提示在宿主中新开独立对话。群聊另由通道直接处理「拉人」「加群」「退群」「改群名」「解散群聊」「群成员」。群聊内未点名任何助手的普通消息在本机转给当前也停在该群聊的其他成员，不进入 AI 队列；「@小桥」把该条交给群聊助手，回复再同步给群聊内其他人。`weixin_connect` 可传 `account_id`（例如 `weixin2`）为另一个微信号打开扫码页。工作台和文件由页面发布服务投递。已处理的固定口令不会进入 AI 的消息队列。设定称呼后，后续普通消息带 `preferred_name`。

入站内容与平台游标在同一事务提交。平台消息以稳定编号去重，原文相同但编号不同的消息各自保留。宿主应先持久保存处理结果或完成幂等投递，再确认游标。断线时省略游标可从最后确认点续读。撤销后，原会话、事件和投递编号失效。

相同宿主、账号绑定及请求编号内，同一会话、回复引用和规范化内容复用原投递。重复编号配不同内容返回 `conflict`。投递状态包括 `queued`、`sending`、`accepted`、`failed`、`unknown`、`expired`。平台返回成功码或有效服务端消息 ID 时为 `accepted`，手机收到和打开页面需单独核验。请求可能已发出而回执丢失时，保持 `unknown` 并停止重发。通道有查询能力时以投递 ID 对账。停服时，仅已开始发送且回执未确认的投递记为未知，尚未开始的项保留在队列中。当前 iLink 路径没有已确认可用的查询 API，故记录 `reconciliation: "unsupported"`。

主动通知须在本机设置页授权或由管理员给宿主启用 `allowProactive`，且原会话至少收到一条带微信上下文的消息。此时省略 `reply_to` 使用该会话最新可用的上下文，平台仍可拒绝。当前启用扫码主体的一对一机器人会话、文本和 HTTPS 链接。为宿主配置附件目录后，可收发图片与文件。[腾讯公开协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)

使用 `weixin_connect` 或 `setup` 的默认安装流程时，扫码页提示在原微信会话发「你好」。欢迎语在绑定事务中入队，每次绑定只创建一条。收到首条带回复上下文的消息后，通道自动使用该上下文发送欢迎语。手工 `bind` 或 `connect <account_id>` 保留原有的主动欢迎语流程。可通过 `welcome_state` 核对平台结果，`accepted` 表示平台受理，真机实收需另行确认。 [腾讯发送协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md#sendmessage)

## 多个机器人与附件

先按独立别名绑定已获授权的机器人，再在各宿主的 accounts 中列出获准别名。一个桥进程可管理多个不同的机器人，每个机器人只有一个上游轮询。同一台手机或同一个微信账号能否开通多个独立 ClawBot 取决于微信的账号授权，当前未进行该组合的真机验证。

附件功能由每个宿主的 mediaDirectory 启用，值为该宿主独占、已经存在的本机绝对目录。例如在宿主配置项中设置：

```json
"mediaDirectory": "E:/wx-install/host-media"
```

收到图片或文件时，read_events 返回 attachments。纯附件消息的 content.type 为 attachments，带文字时仍为 text。宿主用其中的 attachment_id 和原 event_id 调用 weixin_download_attachment，下载到 mediaDirectory/incoming。返回路径可在本机读取。微信 CDN 的下载参数和密钥仅保存在桥内，不写入 MCP 响应。

发送时将文件放在 mediaDirectory/outgoing 下，用 weixin_send_message 传 {"type":"image","name":"chart.png"} 或 {"type":"file","name":"report.pdf"}，并携带原会话和可用的回复引用。单个附件上限 16 MiB。微信桥入队时保存字节快照，相同请求和文件名重用第一次快照，源文件之后修改不改变待发内容。

## 微信客户端的连接提示

手机可能显示「暂无法连接 OpenClaw」。这是微信 ClawBot 界面使用的提示文案。微信桥自身通过 iLink 收发，通道进程的状态以 `weixin_channel_status` 为准。用 `weixin-bridge-service check` 预检本机配置，用 `weixin-bridge-service status` 查询当前宿主可见的账号。电脑上停止 `weixin-bridge-service serve` 后，这个账号的长轮询会停止。正常启停时，微信桥会调用 iLink 的上线和下线通知。微信桥已使用自己的 `bot_agent` 标识，该字段用于日志归因。公开协议未提供修改这条手机提示的字段。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)


### 微信内登记个人 AI

在目标群聊发送「登记我的AI」，5 分钟内按私下返回的序号回复「1」或「1 老朱助手」即可。旧格式「登记我的AI 1 老朱助手」仍需回复「确认登记AI」。群主自己登记立即生效。其他成员申请后，群主在同一群聊发「待审批AI」，再发「批准AI 老朱助手」。发「群成员」查看，发「撤销AI 老朱助手」撤销。被点名时，问题和最近最多 20 条群消息进入该个人聊天，回答公开给当前在群内的成员。

发送「我的群聊」查看本人加入的群、当前群、角色和已登记助手，按列表回复「选 1」切换。「@所有 谁在」由小桥先列出助手和上次点名情况，其他助手分别响应。

工作汇报按群、按助手单独授权。线路本人发「开启汇报 @老朱助手」或「关闭汇报 @老朱助手」，发「我的汇报」查待办。群成员发「@老朱助手 汇报本周工作」或「@所有 汇报工作」。收到选择菜单后，回复 1 只汇报群内工作，回复 2 汇报个人线路工作。「工作汇报」和「汇报工作」均支持。个人线路默认先私下审稿，申请后 30 分钟内由本人发送「发布汇报 编号」或「取消汇报 编号」。发「@小桥 汇总工作」或「@小桥 汇总本周工作」，按发布时间分别取今天或本周每位仍获授权的助手最近公开的一份。工作台「成员与群聊」可配置审核、定时和成果文件。撤销后不再参与汇总，已发出的群消息仍会保留。

## 主动通知接口

默认配置下用 `weixin_relay_settings` 打开本机设置页，设定全局默认和各微信账号的接收策略。授权账号共享其全部线路的设置，发送方仍须有对应账号权限。已授权任务调用 `weixin_send_message` 时省略 `reply_to`，使用 `notification_type` 指定 `completion`（完成）、`scheduled`（定时）、`alert`（异常）、`approval`（审批确认）或 `progress`（进度）。旧调用按页面设置的默认类型处理，初始为 completion。指定 `reply_to` 时请勿同时传通知类型。复用原 request_id 查询同一投递，使用 weixin_delivery_status 查看结果。

未启用返回 reply_required，无个人来信上下文返回 no_reply_context，类型或附件被禁止时返回 notification_disabled 或 notification_media_disabled。独立宿主须先有 allowProactive 授权，设置页只能在其授权范围内调整。

传入 `notification_route` 时使用实际登记的来源线路 ID（个人聊天的 window_id 或群聊的 room:… 线路标识）。文字通知会自动标注来源和类型。未提供时保留原有投递行为，不用当前选中的线路冒充来源。群后台任务按目标成员逐个投递，使用各自的账号、会话和 request_id。微信桥检查来源绑定、群成员资格及每位接收人的策略。普通回复沿用 reply_to，不传通知参数。
