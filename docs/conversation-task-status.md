# 个人工作台 · 对话任务状态 / Conversation activity

0.3.11。打开工作台 → AI 对话。点对话名切换线路，点「查看审批」只打开当前账号的待审批列表。编号和顺序不变。「已就绪」表示线路可接收消息，「当前」表示选中，均不代表任务在运行。

Version 0.3.11. In Workspace → AI conversations, select a name to switch routes. Review opens the signed-in account’s pending approvals without switching. Ready indicates reachability. Current marks the selected destination. Neither indicates activity.

| 手机标记 / State | 桌面 Queue / Desktop Queue | 直连 / Direct |
| --- | --- | --- |
| 等待审批 / Needs approval | 同账号、授权代次、线路的有效即页请求，按最早截止时间失效并重查。Live mobile requests grouped by account, binding epoch and route, expiring at the earliest deadline. | 无可靠的逐线路审批关联，暂不展示。No per-route correlation yet. |
| 需电脑确认 / Check desktop | 按桌面会话和请求编号匹配原生弹窗与处理回执。同一轮仍活动时持续显示，收到回执、轮次结束或断开即撤下。缺少新快照时 15 秒后显示未知。Native prompts remain visible during the same active turn until a matching response, turn end or disconnect. Snapshots expire after 15 seconds without fresh evidence. | 暂无 / Unavailable |
| 正在执行 / Running | 微信发起的任务按回执匹配。电脑直接发起的任务要求宿主在线、当前轮执行中、索引同步且记录在 15 秒内更新。Desktop turns require an online host, an in-progress turn and a synchronized rollout updated within 15 seconds. WeChat tasks also use receipt tracking. | 同进程，按会话和轮次匹配启动及条目事件。In-process start and item events scoped to thread and turn. |
| 排队中 / Queued | 桌面无活动轮次，宿主队列或桥内仍有待处理消息。Pending host or bridge work with no active turn. | 暂无 / Unavailable |
| 空闲 / Idle | 宿主在线，最新轮次已结束，索引与记录末尾一致，两个队列均无待办。Live desktop with a fully indexed, finished turn and empty queues. | 暂无 / Unavailable |
| 状态未知 / Status unknown | 缺少证据、断开、超过 15 秒无快照或进程重启。Missing, disconnected, stale (15 s), or restarted. | 同左。独立进程及长时间静默也显示未知。Also separate processes or extended silence. |

列表仅复用已有观测。前台每 5 秒读取一次，切回前台立即刷新。仅本进程保留最后确认时间。无确认时间时省略，点击相对时间可看准确时间。无状态能力的宿主沿用原界面。桌面独立发起且没有经过桥接观测的任务可能显示未知。发送受理、正在输入、审批决定不代表执行结果。

The foreground list refreshes every five seconds and on return. It uses existing observations without starting models. Expand a relative timestamp for the exact time. Last confirmation is kept in memory only. Unsupported hosts keep their original layout. Desktop-only work may be unknown. Transport and approval outcomes do not prove execution.

## 验证 / Verification

node --test adapters/conversation/task-status.test.mjs core/operation-approval.test.mjs

本机实测通过 PC 微信取得工作台链接，在 Chrome 核对排队、空闲、执行及审批状态。微信审批超时后，电脑端等待约 87 秒，工作台仍显示需电脑确认，批准后恢复执行。未验证手机窄屏布局。

The PC WeChat test opened the workspace in Chrome. It covered queued, idle, running and both approval states. After WeChat timed out, the desktop decision took about 87 seconds. The label persisted and execution resumed after approval. Narrow phone layouts were not verified.
