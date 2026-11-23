# 通用 MCP 工具合同

服务监听本机回环端口。MCP 子进程使用 `WX_MCP_PORT` 和 `WX_MCP_TOKEN`。每个授权主体在服务配置中有稳定 `id`、独立能力值环境变量、可操作账号别名、HTTPS 来源清单及可选 `allowProactive`。一个主体和一个账号构成一个独立订阅。工具发现会公布每项操作的请求和响应 JSON Schema，错误响应使用结构化 code。

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `weixin_channel_status` | `{}` | `accounts[]` 含获准的 `account_id`、`state`、绑定时的 `conversation_id`。同时返回 `receive_types`、`send_types` 和 `link_format`。 |
| `weixin_read_events` | `account_id`，可选整数 `cursor`、`limit` | `events[]`、`next_cursor`。默认从已确认位置读取 20 条，最多 100 条。 |
| `weixin_ack_events` | `account_id`、`cursor` | 已确认位置 `cursor`。确认到指定位置前的事件均已处理，重复确认安全。 |
| `weixin_send_message` | `account_id`、`conversation_id`、`request_id`、`content`，可选 `reply_to` | `delivery_id`、`account_id`、`conversation_id`、`request_id`、`state`。 |
| `weixin_delivery_status` | `account_id`、`delivery_id` | 同投递回执，可附 `reconciliation`。 |

事件含 `event_id`、`message_id`、`account_id`、`conversation_id`、`time_ms`、`content`、`can_reply`。平台没有提供时间时 `time_ms` 为 0。回复用原事件的 `event_id` 作为 `reply_to`。内容格式为 `{"type":"text","text":"..."}` 或 `{"type":"link","url":"https://...","title":"..."}`，标题可省略。显式 URL 使用链接类型，链接来源与宿主清单精确匹配。桥接通道把标题和 URL 作为文字发送，点击行为由微信决定。

入站内容与平台游标在同一事务提交。平台消息以稳定编号去重，原文相同但编号不同的消息各自保留。宿主应先持久保存处理结果或完成幂等投递，再确认游标。断线时省略游标可从最后确认点续读。撤销后，原会话、事件和投递编号失效。

相同宿主、账号绑定及请求编号内，同一会话、回复引用和规范化内容复用原投递。重复编号配不同内容返回 `conflict`。投递状态包括 `queued`、`sending`、`accepted`、`failed`、`unknown`、`expired`。平台返回成功码或有效服务端消息 ID 时为 `accepted`，手机收到和打开页面需单独核验。请求可能已发出而回执丢失时，保持 `unknown` 并停止重发。通道有查询能力时以投递 ID 对账。停服时，仅已开始发送且回执未确认的投递记为未知，尚未开始的项保留在队列中。当前 iLink 路径没有已确认可用的查询 API，故记录 `reconciliation: "unsupported"`。

主动通知须由管理员给宿主启用 `allowProactive`，且原会话至少收到一条带微信上下文的消息。此时省略 `reply_to` 使用该会话最新可用的上下文，平台仍可拒绝。当前启用扫码主体的一对一机器人会话，以及文本与文本形式的 HTTPS 链接。[腾讯公开协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)

## 微信客户端的连接提示

手机可能显示「暂无法连接 OpenClaw」。这是微信 ClawBot 界面使用的提示文案。微信桥自身通过 iLink 收发，通道进程的状态以 `weixin_channel_status` 为准。用 `weixin-bridge-service check` 预检本机配置，用 `weixin-bridge-service status` 查询当前宿主可见的账号。电脑上停止 `weixin-bridge-service serve` 后，这个账号的长轮询会停止。正常启停时，微信桥会调用 iLink 的上线和下线通知。微信桥已使用自己的 `bot_agent` 标识，该字段用于日志归因。公开协议未提供修改这条手机提示的字段。[腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)
