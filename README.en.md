<p align="center"><strong><a href="https://github.com/joinwell52-AI/weixin-bridge/blob/main/README.md">简体中文</a> &nbsp; | &nbsp; <a href="https://github.com/joinwell52-AI/weixin-bridge/blob/main/README.en.md">English</a></strong></p>

<p align="center"><img src="./docs/assets/weixin-bridge-logo-final.png" alt="Weixin Bridge · 微信桥" width="144"></p>
<h1 align="center">Weixin Bridge MCP · 微信桥</h1>
## Why use Weixin Bridge if you already have the ChatGPT app and Codex Remote?

### 1. Teams already work in WeChat

WeChat is where teams talk to colleagues and customers, share files and coordinate in groups. Bringing AI into that workflow means less switching between apps.

### 2. One workstation can serve a whole team

Configure the AI assistants, projects, tools and permissions on one computer. Each teammate uses their own WeChat account to work within the permissions they’ve been granted.

### 3. You can use models beyond OpenAI

With [CodexMM](https://github.com/joinwell52-AI/CodexMM), models such as DeepSeek and Doubao can use Codex tools. In a Weixin Bridge room, use `@所有` to get individual answers or `@协作` to have multiple assistants work together on one task.

### 4. Access the work on your computer from your phone

Download original files from **My Files**, view local reports and business dashboards, and use Instant Page to fill in forms, confirm data and review supported approval requests.

### 5. WeChat can become your company’s workspace

Connect existing web apps, PWAs and business systems.

---

**Here’s what I think makes Weixin Bridge stand out.**

> One computer, one AI workstation.  
> Everyone participates through their own WeChat account.

For individuals who only use ChatGPT, the official app may already be enough.

**I built Weixin Bridge for people and teams who already work in WeChat.**

<p align="center">
  <a href="https://joinwell52-ai.github.io/weixin-bridge/en.html#demo"><img src="https://joinwell52-ai.github.io/weixin-bridge/weixin-bridge-workbench-en.jpg" width="320" alt="Weixin Bridge, your AI workspace (1:00, English audio and captions)"></a><br>
  <strong><a href="https://joinwell52-ai.github.io/weixin-bridge/en.html#demo">▶ Weixin Bridge, your AI workspace (1:00, English)</a> · <a href="https://joinwell52-ai.github.io/weixin-bridge/en.html#connect">English walkthrough</a></strong><br>
  <a href="https://joinwell52-ai.github.io/joinwell52/zh/research/2026-12-19-weixin-bridge-workbench">Field test, report and spreadsheet (Chinese)</a> &nbsp; · &nbsp; <a href="#dot-wechat">Connect Dot</a> &nbsp; · &nbsp; <a href="https://joinwell52-ai.github.io/weixin-bridge/wechat-demo.mp4">▶ Product demo (1:07, Mandarin)</a>
</p>

<p align="center"><strong><a href="#install-with-ai">Get started</a> &nbsp; · &nbsp; <a href="https://joinwell52-ai.github.io/weixin-bridge/wechat-demo.mp4">▶ 67-second demo (Mandarin)</a> &nbsp; · &nbsp; <a href="https://joinwell52-ai.github.io/weixin-bridge/en.html">Team workspace walkthrough (English)</a> &nbsp; · &nbsp; <a href="docs/user-manual.en.md">User guide</a></strong></p>

## Install the Codex plugin

Add `joinwell52-AI/weixin-bridge` as a plugin marketplace, install **Weixin Bridge**, then ask to connect WeChat in a new chat. Requires Node.js 22.13+ and npm. Avoid duplicate manual registrations. [Setup, permissions and removal](plugins/weixin-bridge/README.md)

<a id="install-with-ai"></a>

## Install with one request to your AI

Copy this one request into a desktop AI assistant that can run local commands and configure MCP, such as Codex with the appropriate permissions:

```text
Please install and configure Weixin Bridge for me: https://github.com/joinwell52-AI/weixin-bridge
```

Your assistant can check Node.js, install the MCP server and configure your host. Reload MCP if prompted. In the desktop conversation you want to continue, ask the assistant to connect WeChat using a personal route.

### First connection: send “Hello” in WeChat after scanning

1. Scan the QR code in your desktop browser with your own WeChat account and confirm access on your phone.
2. **Open the ClawBot chat you just connected on your phone and send “Hello”.** This first message gives Weixin Bridge the context it needs to reply.<br>
   <sub>Why send “Hello” first? Three signals matter when using WeChat’s iLink API. See <a href="https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md">Tencent’s protocol guide (Chinese)</a>.</sub><br>
   <sub>① <strong>A successful QR sign-in</strong> confirms authorization only. It doesn’t verify two-way communication.</sub><br>
   <sub>② <strong>A successful poll</strong> can return an empty list, so it doesn’t verify that messages can travel both ways.</sub><br>
   <sub>③ <strong>A successful send request</strong> doesn’t guarantee delivery to your phone. See <a href="https://github.com/Tencent/openclaw-weixin/issues/264">this report in Tencent’s repository</a>.</sub>
3. Check your phone for the welcome message. With the default setup, Xiaoqiao also asks what to call you.
4. Return to the original desktop conversation and check that the route is registered and listening. Send “Reply with 666” from WeChat. Check that the message appears in the desktop conversation and that your phone receives the matching reply.

<p align="center">
  <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/first-message-en.png" width="480" alt="Weixin Bridge in the browser after authorization, waiting for the first Hello from WeChat">
</p>

If your assistant cannot install software or configure MCP, follow the [manual setup](#manual-install). CodexMM is optional for personal chats. Keep the computer awake, online and the relevant host running. See [integration options](#choose-an-integration) for host-specific capabilities and requirements.

**First test:** Ask Codex on your computer to draft three numbered paragraphs. From WeChat, ask it to remove the second paragraph and send the rest as a TXT file. Open the file on your phone, check that only paragraphs one and three remain, and confirm the exchange in your original desktop chat.

Team members need individual WeChat authorization. Bridge-managed rooms are separate from native WeChat groups, and model/subscription usage is subject to provider terms. Web pages, forms and large-file access require a reachable HTTPS relay.

If you get stuck, tell us which client you used and which step failed.

<p align="center"><em>Whether chance or fate brought you here, a single star can be a lasting bond between us. Thank you for taking a moment to look.</em></p>

<p align="center">
  <a href="https://www.npmjs.com/package/weixin-bridge-mcp"><img alt="npm version" src="https://img.shields.io/npm/v/weixin-bridge-mcp?style=flat-square&amp;color=087c62"></a>
  <a href="https://github.com/joinwell52-AI/weixin-bridge/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/joinwell52-AI/weixin-bridge?style=flat-square&amp;label=release&amp;color=087c62"></a>
  <a href="https://registry.modelcontextprotocol.io/?q=io.github.joinwell52-AI%2Fweixin-bridge"><img alt="Listed in the official MCP Registry" src="https://img.shields.io/badge/MCP%20Registry-listed-087c62?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-087c62?style=flat-square"></a>
</p>

<p align="center"><strong><a href="https://github.com/joinwell52-AI/weixin-bridge/discussions/new?category=q-a">Ask a question</a> &nbsp; · &nbsp; <a href="https://github.com/joinwell52-AI/weixin-bridge/issues/new">Report an issue</a> &nbsp; · &nbsp; <a href="https://github.com/joinwell52-AI/weixin-bridge/compare">Open a pull request</a></strong></p>

[Proactive notifications](#proactive-notifications) · [Multi-model chat](#codexmm-group) · [Where to find Weixin Bridge](#where-to-find-weixin-bridge) · [Quick start](#quick-start--installation) · [User guide and tools](docs/user-manual.en.md) · [Verification](#verification)

![Weixin Bridge connects a WeChat conversation on a phone with the conversation list and personal files in the desktop workbench.](./docs/assets/weixin-bridge-promo.png)

<a id="dot-wechat"></a>

## Connect ChatGPT · Dot to WeChat

**Start in Dot.** Open the ChatGPT · Dot conversation you want to reach from WeChat and send `加入微信` (Connect to WeChat). For example, open your outreach conversation if you want to ask about outreach progress.

First, install Weixin Bridge on Windows, [pair your WeChat account](docs/user-manual.en.md#connect-and-chat) and authorize Dot to connect to that computer. Keep the computer awake and online with the bridge running. You can reuse a paired account without scanning again or setting up Slack.

### Chat privately with Dot

| Where | What to do | What to look for |
| --- | --- | --- |
| Your Dot conversation in ChatGPT | Send `加入微信`, choose Personal chat, then select your paired WeChat account | Dot confirms it is listening |
| The Weixin Bridge chat on your phone | Send `/sessions` (线路) and find ChatGPT · Dot or the work conversation you connected | Its number in the current list, for example 2 |
| The same WeChat chat | Send `选 2` using the actual number | A confirmation naming the selected Dot conversation |
| The same WeChat chat | Ask “What are you working on today?” | Dot’s answer on your phone |

Keep chatting while this conversation is marked as current. To connect another Dot conversation, repeat the steps from that conversation. Each gets its own route.

### Add Dot to an existing Weixin Bridge group

1. **In Dot**, send `加入群聊` (Join a group). Choose an existing Weixin Bridge group, such as Project Discussion, and a nickname such as `@Dot`. Owners can register immediately. For other members, the owner sends `/group ai pending` and then `/group ai approve Dot` in the target group.
2. **In the Weixin Bridge chat in WeChat**, send `/groups` (我的群聊). If Project Discussion is first in the list, send `选 1`.
3. **Wait for confirmation that the group is selected**, then send `@Dot Are you there?`. Check that the reply shows both the group name and Dot’s nickname.

> **Listing groups does not switch chats.** If a personal route is selected, typing `@Dot` still sends a private message. In a group, a mention shares the question and recent group context with Dot. All members can see the answer. Switch back to the personal route for private questions.

**Pause and resume** by saying `退出微信` in the original Dot conversation, confirming the pause, then saying `加入微信` in that conversation when you want to reconnect. The WeChat command `停掉` removes the route and its group registrations.

[Full Dot guide and troubleshooting](docs/dot-wechat.en.md)

## Where to find Weixin Bridge

- **Open source** — [GitHub · joinwell52-AI/weixin-bridge](https://github.com/joinwell52-AI/weixin-bridge), under the [MIT License](LICENSE).
- **Local MCP** — Install [weixin-bridge-mcp on npm](https://www.npmjs.com/package/weixin-bridge-mcp) and follow [Quick start & installation](#quick-start--installation) to start the channel and pair WeChat.
- **Offline package** — [Download 0.3.16](https://github.com/joinwell52-AI/weixin-bridge/releases/download/v0.3.16/weixin-bridge-mcp-0.3.16.tgz) · [Release notes and SHA-256](https://github.com/joinwell52-AI/weixin-bridge/releases/tag/v0.3.16).
- **Official MCP Registry** — [io.github.joinwell52-AI/weixin-bridge](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.joinwell52-AI%2Fweixin-bridge/versions/latest) identifies the local stdio MCP package on npm.
- **MCP directories** — [ModelScope](https://modelscope.cn/mcp/servers/joinwell52/weixin-bridge) · [MCP Servers](https://mcpservers.org/zh-CN/servers/joinwell52-ai/weixin-bridge) · [Glama](https://glama.ai/mcp/servers/joinwell52-AI/weixin-bridge) · [LobeHub](https://lobehub.com/mcp/joinwell52-ai-weixin-bridge) · [MCPBeat](https://mcpbeat.com/mcp-servers/joinwell52-ai/weixin-bridge/) · [MCP Server Hub](https://mcpserver.dev/s/weixin-bridge-wxbr_jid8ing)
- **Community lists** — [Chinese Independent Developers](https://github.com/1c7/chinese-independent-developer/blob/master/.github/pages/README-Programmer-Edition.md#joinwell52---github) · [TensorBlock · Awesome MCP Servers](https://github.com/TensorBlock/awesome-mcp-servers/blob/main/docs/communication--messaging.md) · [Awesome Agent Clients · Mobile & Remote-Control Clients](https://github.com/arach/awesome-agent-clients#mobile--remote-control-clients)
- **Project write-up** — [OpenGithubs · Continue a desktop AI conversation in WeChat (Chinese)](https://github.com/OpenGithubs/weekly/blob/main/recommend/weixin-bridge-20261227.md)

## Personal workspace · Add your own app

Give Alex a **Team wiki** shortcut on the phone without changing anyone else’s workspace. The screenshots use a demo account. Select either image to enlarge it. The desktop labels below match the Chinese settings screen.

<p align="center">
  <a href="./docs/assets/workspace-desktop-en.png"><img src="./docs/assets/workspace-desktop-en.png" width="460" alt="Desktop settings for Alex with the Team wiki URL and preview"></a>
  <a href="./docs/assets/workspace-mobile-en.png"><img src="./docs/assets/workspace-mobile-en.png" width="295" alt="Team wiki appears first under Work on the phone"></a>
</p>

1. **Choose the account.** On the managing host, ask the AI to open Weixin Bridge settings (微信桥设置). Open Personal workspace (个人工作台) and select the WeChat account under 编辑对象.
2. **Add the site.** Select **HTTPS 网页 / PWA** and click **＋ 添加应用**. Find the new entry under 我的应用 (My apps). Name it **Team wiki**, open 配置 (Configure) and enter the app URL under 应用网址. Replace `https://example.org/wiki/` with a stable HTTPS address your phone can reach. Leave out credentials, query parameters and URL fragments.
3. **Place the shortcut.** Pick an icon, change the group to 常用工作 (Work) and use 上移 or 下移 to move it up or down. Check the preview and click **保存修改** (Save changes).
4. **Open it in WeChat.** From the selected account, send `/workbench`, open the returned link and tap **Team wiki**. Refresh if the workspace is already open. The site handles its own sign-in. Use WeChat’s back button to return.

**Have a local dashboard instead?** On Windows, expand 报告来源与授权 (Report sources and access). Click 登记报告文件 to register a static HTML file up to 4 MiB. Check the path and click 授权 to grant this account access. Choose 本机只读报告 (Local read-only report), select the report, click ＋ 添加应用 and save. Grants take effect immediately. Hiding or removing a shortcut preserves access. Click 撤销授权 to revoke it.

[Setup, migration and rollback guide (Chinese)](docs/personal-workbench.md)

## Release notes

<details>
<summary><strong>0.3.16 · Connect cloud Dot to WeChat and add independent chats to rooms</strong></summary>

In Dot, connect to the computer running Weixin Bridge and say `加入微信`. Choose personal chat and a paired account. Say `加入群聊` to pick an existing room and a nickname. In WeChat, send `线路` and select the room before mentioning Dot. [Setup, exit and recovery](docs/dot-wechat.en.md)

Each work conversation can listen independently. Send `我的群聊` to list rooms. Choose between room and personal work reports. Personal summaries require owner review before sharing. My Files now lists recently modified files first.

</details>

<details>
<summary><strong>0.3.15 · Modification times and numbered copies in My Files</strong></summary>

Send "My Files" (我的文件) in WeChat to see file sizes and modification times. Upload or archive four files named Report.pdf to get Report.pdf, Report-1.pdf, Report-2.pdf and Report-3.pdf. Existing copies stay intact. Retrying the same archive request reuses its copy.

Times reflect the stored copy in the computer’s local time. Numbers distinguish copies and do not identify an approved final draft.

</details>

<details>
<summary><strong>0.3.14 · Ninth-message reminder, unread dot, retry count and direct access to Notifications</strong></summary>

**Wondering whether you missed an update?** Send `/notifications` or `我的通知` in WeChat. The private link opens your notification history directly. To check the badge first, send `/workbench` and look for **Notifications** on the home screen.

- **A reminder on message nine.** The bridge counts messages accepted under the current conversation token for each WeChat account. It appends a reminder to the ninth message. Reply with any character, such as `1`. The reminder uses no extra message, and the bridge still tries to send message ten. If the ninth item is an attachment or the text is full, the reminder moves to the next text with room. The threshold is a precaution. Actual WeChat limits may vary.
- **A red dot means new activity in the workspace.** Opening Notifications clears the dot for that account across devices, including when you follow the direct link. Older records do not light up the badge on upgrade.
- **The retry count stays visible after you read.** If you see “1 awaiting retry”, send `/notifications` in WeChat. When WeChat supplies a fresh token, the bridge retries the queued message. The count drops when WeChat accepts it. Refreshing the webpage alone cannot renew the token.

**Desktop WeChat test**　Message nine included the reminder. Message eleven returned `-2` and entered the queue. Sending `我的通知` triggered the retry, cleared the pending count and returned a direct link to Notifications.

</details>

<details>
<summary><strong>0.3.13 · Automatic queuing and retry for missed notifications</strong></summary>

**How do I recover missed notifications?**

Suppose several project updates failed overnight. Send Weixin Bridge a normal message, such as `线路` (list routes). When WeChat supplies a fresh conversation token, the bridge retries queued notifications in order. You do not need a special “continue” command, and the original task does not run again.

- **Only confirmed failures enter this queue.** Personal proactive notifications retain their delivery IDs and content across restarts. The bridge waits for a fresh token and rechecks account binding, permissions and quiet hours before retrying. Group messages, approvals and scheduled jobs keep their own policies.
- **Check uncertain results first.** Send `投递记录` to view delivery history. If the response was lost and the message may have arrived, the bridge will not automatically send it again. Platform acceptance does not prove that a message was read.
- **Diagnose failures.** The `weixin_delivery_status` tool reports the latest notification error code and timestamp in `last_notification_error` when available. Upgrading cannot recover missing error codes or automatically replay historical failures.

**Desktop WeChat test**　We manually requeued nine distinct notifications after removing a duplicate attempt. A single `线路` message triggered delivery. We matched all nine original links in desktop WeChat and received the route list.

</details>

<details>
<summary><strong>0.3.12 · Task monitor and automatic MCP reload</strong></summary>

### Desktop task monitor

Ask your AI on the computer to **open Weixin Bridge settings** and select **Task monitor** (任务监控). If a personal report is running while a group task awaits approval, select **Waiting for approval** to find the conversation that needs attention without switching WeChat routes.

- Filter personal and group routes by WeChat account and status. Each row shows elapsed time and the last confirmed update. States include running, waiting for approval, desktop confirmation required, queued, idle and unknown. Missing or stale host data appears as unknown.
- Refresh manually or every 5, 10 or 30 seconds. Enable on-page alerts for approvals and task completion. WeChat notifications have separate settings.
- Recent issues checks the latest 100 conversation records within the past 24 hours. Open conversation diagnostics to investigate.

### Automatic MCP reload

When upgrading from the old entry point, reload Weixin Bridge MCP once in your host to activate the persistent launcher. Subsequent in-place updates keep the conversation connected. The launcher validates the new tool list before switching. Existing calls finish on the previous worker without replay. If the new worker fails to load, the previous working version stays available. Changing the install path, replacing the launcher itself or restoring a closed connection still requires a host reload.

</details>

<details>
<summary><strong>0.3.11 · See what each conversation is doing</strong></summary>

You left a report running on your computer and started a research task in another chat. Send **工作台** to Weixin Bridge in WeChat, open the link and choose **AI chats**. You can see which task is running and which needs your attention without switching chats.

| Status | What to do |
| --- | --- |
| ● Running | Your computer is working. You can check another chat and come back later. |
| ◆ Needs approval | Open the pending approvals, review the request and allow it once or decline. Reviewing a request leaves your selected chat unchanged. |
| ▲ Check desktop | A native prompt appeared on the computer. Handle it there. A regular WeChat reply cannot approve it. |
| ◷ Queued | A message is waiting. You can leave it in the queue without sending it again. |
| ○ Idle | The latest task has ended and the queues are empty. |
| ○ Status unknown | The bridge cannot verify progress. Expand the last confirmation time when available. |

**Current** marks where your next message will go. **Ready** means the route can receive messages. Check the task status to see whether work is running.

For example, an eligible request left unanswered for 90 seconds in WeChat returns to the computer. Once the bridge confirms that the native prompt appeared, the label changes to **Check desktop**. It stays visible while the same task is verifiably waiting. After a decision, the workspace updates as fresh progress arrives.

The list refreshes every five seconds while visible and immediately when you return. Coverage is fullest on personal Codex and CodexMM routes on Windows. Other hosts may report fewer states. Long gaps in activity can also result in an unknown status. [See how the bridge verifies each state](https://github.com/joinwell52-AI/weixin-bridge/blob/v0.3.11/docs/conversation-task-status.md)

</details>

<details>
<summary><strong>0.3.10 · Large attachments, retries and resends</strong></summary>

If a report is overwritten while quiet hours are in effect, Weixin Bridge still sends the version queued when the task finished.

- Task notification attachments of **1 MiB or larger** use a private file snapshot by default. Retries reuse it. The bridge verifies the account, authorization and digest before sending. Missing or damaged copies stop delivery and appear in task history.
- Offline and confirmed upload failures use backoff. If WeChat returns `-2`, the task stays queued until a new personal message arrives. An unknown receipt does not trigger a duplicate send. Check WeChat first, then send `/deliveries` on the original personal route. A resend requires an authorized, matching archive and never reruns the task.
- Adding a second WeChat account now waits for the previous pairing worker to exit and allows time for its database lock to clear.
- Chat and room attachments keep their existing behavior and size limits. Older queued data remains readable. Set `WX_QUEUE_SNAPSHOTS=0` to stop new snapshots. Drain existing references before downgrading. Default limits are 512 MiB per account and 2 GiB total. [Storage and rollback guide (Chinese)](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/attachment-queue.md)

</details>

<details>
<summary><strong>0.3.9 · Review Codex requests inside WeChat</strong></summary>

When Codex pauses a task, open the WeChat link or go to **Workspace → My approvals**. Check the conversation, requested action and deadline. Choose **Allow once** to let Codex proceed with this operation or **Deny** to block it. Open the history to check your decision. Check the original conversation for the execution result.

1. Bind a personal Codex route. Enable desktop or WeChat approvals for the right account in **Bridge settings → Proactive notifications**. Use an authorized HTTPS relay and sign in to the workspace from WeChat.
2. Choose **Request approval** in Codex. Verify the installed PermissionRequest hook in `/hooks` before trusting it. Only requests passed to the hook qualify. Patches and MCP calls require matching rules.
3. Desktop tasks can reach the bound account after you switch chats. Keep the original route selected for tasks started in WeChat. Open each pending request separately. Code -2 triggers one automatic retry after about three seconds without a chat reply. After two such rejections, use My approvals before the deadline. If delivery fails, the bridge records the error and retries eligible failures once within the original 90 seconds. Unanswered native requests return to Codex. Alerts for existing desktop dialogs, including some browser transfers, require a decision on the computer.

**Phone screenshots from testing** · The detail screenshot shows an earlier expanded view. The links shown have expired.

| Workspace | WeChat request |
| --- | --- |
| <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-1.jpg" alt="Workspace" width="280"> | <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-2.jpg" alt="WeChat request" width="280"> |

| Instant Page review | Approval history |
| --- | --- |
| <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-3.jpg" alt="Instant Page review" width="280"> | <img src="https://raw.githubusercontent.com/joinwell52-AI/weixin-bridge/main/docs/assets/approval-039-4.jpg" alt="Approval history" width="280"> |

Also in [#3](https://github.com/joinwell52-AI/weixin-bridge/issues/3) · Valid nested HTTPS links and ordinary report text now pass validation. For each local report, set a warning threshold in hours in its workspace configuration. Zero disables warnings. The phone shows time since the file changed.

</details>

<details>
<summary><strong>0.3.8 · Approval alerts across chats</strong></summary>

- In Bridge Settings → Proactive notifications, enable approval alerts for the recipient and desktop approvals for the personal route. Alerts stay private to that account when you switch chats.
- On Windows, the bridge checks the Codex prompt event against the original conversation. A local Chrome upload test delivered one alert to WeChat for Windows while another route was selected. Uploads, downloads and MCP tools may share an event type. Elapsed time alone never triggers an alert.
- Decide on the computer when a message says “电脑审批提醒”. Direct Codex connections can relay supported MCP confirmations with no form fields for a one-time decision. Requests requiring more input or unsafe to display are declined. For tasks started in WeChat, approve on the original personal route.

</details>

<details>
<summary><strong>0.3.7 · Independent Instant Page updates</strong></summary>

Includes Instant Page 0.11.0. Managed Windows installations can upgrade to newer stable releases on npm latest, including new minor and major versions, without waiting for a bridge release.

</details>

<details>
<summary><strong>0.3.6 · Approvals and notifications on new personal routes</strong></summary>

- **Connect once.** When a new personal Codex route comes online, desktop approval forwarding, WeChat approval forwarding and task notifications start automatically, subject to the account policy. Manage each switch in Proactive notifications. Reconnecting preserves manual choices. Existing routes, groups and schedules are unchanged.
- **Switch chats without missing desktop requests.** Desktop requests follow the bound WeChat account. For tasks started in WeChat, keep the original personal route selected. Forwarding a request never approves it.
- **Review the original request** in Instant Page. Choose Allow once or Deny without sending a code.
- **Auto review.** Codex handles automatic decisions. Existing Windows desktop dialogs can only trigger alerts when a matching desktop event is available. Some dialogs emit no detectable event.

- **Continue the original conversation.** WeChat messages enter the native Codex Queue without opening a second writer when the desktop already has the thread open.
- **Check your permissions.** Full access extends to tasks sent from WeChat. To review commands, select Request approval in Codex, trust and enable the hook, and check WeChat task approvals for the personal route. Ordinary chat does not trigger approval.
- **Investigate missing replies.** Open Queue diagnostics (续聊诊断) in bridge settings to check submission, execution and delivery. If submission is uncertain, the bridge checks the original task without running it again.

</details>

<details>
<summary><strong>0.3.4 · Native dashboards and Instant Page updates</strong></summary>

Installing the bridge brings in Instant Page 0.11.0. No separate installation is required.

**Updates** — Managed Windows installations in Weixin-Bridge-App check every six hours by default. Even when the bridge is current, the updater checks whether npm latest is a newer stable release. It waits for idle time, stages the package, checks integrity, dashboards, form readback, product pricing and account isolation, activates only on success, and rolls back if restart health checks fail. Send `/bridge version` for status or `/bridge update` to check now. Global npm installs, self-managed deployments and installations with automatic updates disabled require manual updates.

**MCP connections during updates**  Reload the Weixin Bridge MCP server in your host once when moving from the old entry point to the persistent launcher. Subsequent in-place upgrades keep the connection open. The launcher checks the new tool list before switching, lets existing calls finish on the previous worker and never replays them. New calls may wait briefly while the service restarts. If loading fails, the previous worker stays available. Reopen settings if the old page expires. Changing the installation path, replacing the launcher itself or recovering a closed connection still requires a host reload.

To create a dashboard, call `weixin_create_form` with the original event, title and dashboard. The read-only link returns to the originating chat with the usual form expiry. Do not forward sensitive links. Choose default, blue, mono, glass, dark, neo or editorial. Use rows for a table of strings in column order. Keep dashboard requests separate from register, review and product requests.

```json
{
  "event": "<WXBR event>",
  "title": "Rental dashboard",
  "dashboard": {
    "purpose": "Sample data in CNY 10,000",
    "theme": "glass",
    "blocks": [
      {
        "kind": "chart",
        "type": "bar",
        "title": "Rental income",
        "items": [
          {
            "label": "A",
            "value": 32.6
          },
          {
            "label": "B",
            "value": 24.8
          }
        ]
      },
      {
        "kind": "rows",
        "title": "Branches",
        "columns": [
          "Branch",
          "Rent"
        ],
        "rows": [
          [
            "A",
            "32.6"
          ],
          [
            "B",
            "24.8"
          ]
        ]
      }
    ]
  }
}
```

</details>

<details>
<summary><strong>0.3.3 · Personal delivery history and resends</strong></summary>

**Personal delivery history and resends**

1. Send `/deliveries` on a personal route to see its eight most recent deliveries. Each entry includes an ID, state and summary. Accepted means the platform took the request. It does not confirm receipt or a read on the phone.
2. Check WeChat before resending an unknown delivery. If an attachment fails or remains unconfirmed, the personal workspace tries to save a copy. Send `/files` to retrieve it when the record shows a saved file. Availability depends on workspace access, permissions and storage.
3. To confirm, send `/resend 1a2b3c4d` with the eight-character ID from your list. You may receive a duplicate if the first send succeeded. Repeating the same ID creates only one resend. An arrow points to the previous attempt. The original task does not run again.
4. Group messages, approval requests and older records without source metadata are excluded. Missing or changed files and revoked access stop the resend. An unconfirmed delivery stays unknown if the channel cannot look it up.

Queued messages wait silently. A single progress notice may appear after 10 seconds of processing. Keep your data directory, restart the service and reload MCP after upgrading.

**Personal workspaces**

- Choose a WeChat account in desktop workspace settings. Add, rename, reorder or hide built-in tools, web apps and local HTML reports. Review sources, update times and account permissions. To stop sharing, revoke access explicitly. Hiding a shortcut keeps its permissions intact.
- Send 工作台 in WeChat. Open a tool such as My Files and use Back to workspace to return home. Each visit renews the session for another 10 days by default. Adjust the duration per account. Initial sign-in links still expire after 10 minutes.
- Hosts now use a consistent SSH environment and log sanitized failure reasons. Three consecutive SSH failures or three failed public checks trigger a workspace and relay restart while WeChat stays connected. No profile reset is required.

[One computer, one workstation](#one-computer-one-workstation) — Share one bridge across AI hosts, transfer management and choose the reset scope. HTTPS links are allowed by default. Saved overrides remain in effect.

**Links and routes**

Manage links globally or per account. Filtered URLs leave the surrounding text intact. Request a fresh list with /sessions before using numbered commands after upgrading.

**Personal Codex Queue file delivery**

Only place deliverables in the current output folder. Files of any format, including extensionless files, go directly to WeChat up to 16 MiB. Larger files are saved to the recipient’s My files library with one link per turn. Defaults are 1 GiB per file and 5 GiB per user. Send /files for a fresh link. Requires an available workbench and relay. Group chats never automatically publish to a personal folder.

**Product pages and purchase interest**

Instant Page 0.9.0 and later let a WeChat user view photos, choose options and quantity, then preview and confirm interest. The server checks the price again before saving. Read back the selection and total without placing an order or charging anyone. [Catalog setup and upgrades](docs/products.md#english)

Keep the existing data directory, restart the bridge service and reload MCP after upgrading. You do not need to scan another QR code.

</details>

<details>
<summary><strong>0.2.22 · Personal approvals and task notifications</strong></summary>

- **Personal approvals** cover desktop and WeChat tasks separately. Only concurrent requests require a code.
- **Automatic task delivery** supports text or attachments per route, scheduled results, retries, duplicate prevention and delivery history. Restart the bridge service and reload MCP after upgrading. Keep the same data directory to retain bindings.

- **Proactive notifications** add global defaults, account overrides, quiet hours and a read-only mobile history.

- **Bilingual quick start** — The GitHub and npm landing pages now include setup instructions, features and guide links in Chinese and English.

- **Group delivery** now has no default ten-message cap. A WeChat -2 rejection pauses only that recipient. When they speak in the group or send “继续”, the bridge retries in order.
- **Recovery** monitors the paired background service while the default MCP host runs. Codex and CodexMM validate thread IDs. Excel delivery defaults to the original workbook.

- **Connection recovery** Personal desktop queues for Codex and CodexMM retain the original question on transient connection failures before submission and retry silently in the background. Once the route reconnects, the bridge submits it, without sending a "desktop check timed out / question saved" notice. If submission already started, the bridge checks the original turn without resubmitting.
- **Desktop checks** Separate messages identify a closed desktop, a timeout or a failed check. Each process check allows 15 seconds with up to two retries for transient failures. This timeout applies only to connection checks.
- **Long replies** Personal text replies over 4,000 UTF-16 code units are split into numbered parts, preferably at line breaks. Receipts let the bridge resume an interrupted enqueue. Platform acceptance does not confirm delivery to the phone.

- **Relay settings** Ask your desktop assistant to open Weixin Bridge settings. View the active address, test connectivity and switch between free and self-hosted relays in a local browser. No desktop shortcut is required.
- **Activation** The workspace switches after existing shares expire and queues are idle. Pairings and chat routes stay in place.

- **Personal chats** · Codex and CodexMM desktop queues keep the article readable in the original conversation. The bridge formats a separate copy after the reply, without requiring a JSON answer.
- **Images and files** · The bridge returns generated images and multiple finished files from the current turn’s delivery folder. Files over 16 MiB use My files. Include “text only” to skip attachments.
- **Reading in WeChat** · Bridge-rendered articles include an offline HTML attachment and a reading link when the workspace relay is ready. Other HTML files are delivered as attachments only.
- **Group chats** · Group permissions and collaboration remain unchanged. Use @collab for a combined response or @all for individual answers.

</details>

<details>
<summary><strong>0.2.15 · Automatic updates and rollback</strong></summary>

**First upgrade** · Versions through 0.2.14 need one manual update. Run the installation command below in your existing dedicated installation folder, keep your data directory and restart the bridge service. Send `/bridge version` in WeChat to confirm the update status.

The default desktop service in the dedicated Windows `Weixin-Bridge-App` installation checks npm for stable releases about 15 seconds after startup and every six hours. Send `/bridge version` for the running version or `/bridge update` to request a check. Bound accounts cannot supply a package URL or command.

The service waits for idle queues and expired workspace shares, stages the package, restarts and restores the previous program if the health check fails. Bindings and routes stay in the original data directory. Reload open MCP clients to pick up new tools. Set `WX_BRIDGE_AUTO_UPDATE=0` and restart the service to opt out. Global npm installations, source checkouts, standalone adapters and CodeFlowMu installations are managed separately.

</details>

<details>
<summary><strong>0.2.14 · File delivery and interactive calculations</strong></summary>

- **Personal delivery** · Codex and CodexMM desktop queues can return generated images and files to the original private WeChat conversation. All formats are eligible for delivery. Download the original if preview is unavailable.
- **Interactive calculations** · Ask for an HTML quote with quantity, unit price, shipping and discount. The bridge sends an offline attachment and adds a reading link when the workspace relay is ready.
- **Feature menu** · Send `/capabilities` or `/capabilities details` in a personal chat or group. Search, image and document features depend on the host tools and model.
- **Personal chat response** · The message comes first and the tracking ID goes last. Work starts immediately. A single asynchronous notice appears only after a 10-second wait. Completed replies go straight to the outbound queue.

</details>

## Approve a command from WeChat

When Codex asks for permission, Weixin Bridge can send the command and its source to your private WeChat conversation. On the computer, open **Weixin Bridge settings → Proactive notifications**, select the recipient account and enable notifications and approval requests. Then choose the switch for the personal route.

| Task origin | Switch | Requirement |
| --- | --- | --- |
| Codex desktop composer | Desktop task approvals (开启电脑任务审批) | Install and trust the PermissionRequest hook. WeChat can stay on another route. |
| WeChat personal chat | WeChat task approvals (开启微信任务审批) | Use Codex Queue and keep the original route selected. |

Personal messages use the native Codex Queue with the original thread permissions. Full access also applies to requests from WeChat. For approvals, select Request approval in Codex, enable and trust the PermissionRequest hook, and check the route settings. Only actual supported operation requests are forwarded. Keep the personal route selected for WeChat tasks. Desktop and WeChat tasks have separate forwarding switches. Turning off forwarding does not restrict the thread.

New Codex personal routes automatically enable desktop approval forwarding, WeChat approval forwarding and task notifications when connected, subject to account settings. No second confirmation is needed. Reconnecting preserves disabled switches. Only future tasks are monitored and attachments follow the account policy. Set Codex to **Request approval**. Only supported one-time operations qualify. Group chats and delegated turns are excluded. Installing the MCP package does not grant hook trust.

- Handle native approvals in Instant Page. For alerts only, use the computer. Follow text instructions only on legacy requests that offer them.

[Set up the Codex hook and verify permissions](https://github.com/joinwell52-AI/weixin-bridge/blob/main/docs/command-approvals.md#english)

## Proactive notifications

Ask your desktop AI to open Weixin Bridge settings. Under **主动通知** (Proactive notifications), choose the WeChat account, enable **允许主动通知** and save. All routes for that account share one policy. Receiving a notice leaves the active chat unchanged.

- **Defaults** include task completion, scheduled reports, alerts, approval requests and attachments. Progress updates and quiet hours start off.
- **Per-account controls** let you customize the policy with **自定义**. Clear it and save to restore defaults. Turning notifications off preserves custom settings and leaves normal chat available. Upgrades preserve previous sender permissions until you change them.
- **Notifications** opens directly from `/notifications`. Check enabled categories, quiet hours and up to 20 delivery records, with pending retries first. Use `/workbench` to check the unread dot and retry count before opening the list. The source appears when the sender supplies a route ID. Change permissions on the computer.

Send a personal message first, then use **发送测试通知** (Send test notification) and check WeChat. Quiet hours use the computer clock and defer delivery. Your host schedules jobs and the bridge delivers them. Platform acceptance does not confirm receipt.

<a id="codexmm-group"></a>

## Weixin Bridge + CodexMM: Chat with multiple AI models in WeChat

[CodexMM Launcher](https://github.com/joinwell52-AI/CodexMM) lets you choose a different model for each Codex conversation on your computer. Weixin Bridge brings those conversations to one WeChat ClawBot window. Switch between private chats or invite several assistants into a group.

**Should a rental company lower weekend rates?** Suppose you use DeepSeek for an assistant named Finance and Doubao for one named Operations. Here are three ways to ask the group.

| Send in WeChat | What happens |
| --- | --- |
| `@Finance If the daily rate drops from 150 to 135, how much must utilization rise to keep revenue flat?` | Only Finance answers. Everyone in the group can read the reply. |
| `@all Should we cut weekend rates? Give one reason each.` | Xiaoqiao and approved assistants answer separately so you can compare models. |
| `@collab @Finance @Operations Should we cut weekend rates? Calculate the break-even point and propose a pilot.` | The two assistants split the analysis. Xiaoqiao combines their findings. Send `/collab status` to check roles and progress. |

### Bring two models into one group

1. **Choose your models.** [Install CodexMM](https://github.com/joinwell52-AI/CodexMM/releases/latest), configure your model providers and [connect Weixin Bridge](#quick-start--installation) in CodexMM’s separate profile. Open two chats, choose a model for each and connect each as a personal route. You can reuse a linked WeChat account.
2. **Create a group in a new chat.** Choose the group route when connecting WeChat, name the group and select the owner’s account. On your phone, send `/sessions` and then `select 2`, replacing 2 with the group’s number.
3. **Register your assistants.** Send `/group ai` in the group. Within five minutes, reply `1` for the listed name or `1 Finance` for a custom name. Group owners join directly. Other members need the owner to run `/group ai pending` and `/group ai approve Finance`. Mentions share the question and recent group context with that chat and publish the answer to the group.
4. **Share progress by group.** The assistant owner opts in with `开启汇报 @Finance`. Members can then send `@Finance 汇报今天的工作` or `@所有 汇报工作`. By default the owner receives a private draft and has 30 minutes from the request to publish or cancel. Send `@小桥 汇总工作` for the latest report published today by each authorized assistant. Daily scheduling and file sharing are off by default.

> **Who can see what?** The group runs inside ClawBot through Weixin Bridge. Mentioned assistants receive the question and recent group messages. Members can see their replies. Switch to a personal route for private questions. Connect the group desktop queue for `@collab`. Keep the relevant desktop sessions online. Each provider’s usage terms apply.

[Download CodexMM](https://github.com/joinwell52-AI/CodexMM/releases/latest) · [Group chat guide](docs/user-manual.en.md)

<h1 align="center"><a href="https://joinwell52-ai.github.io/weixin-bridge/en.html">Is Weixin Bridge worth using?</a></h1>

## Group HTML articles · Read online or save offline

With the default workspace enabled, each group member gets the HTML attachment and a separate HTTPS link. Tap the link to view images, charts and the calculator, or save the attachment for offline use. Links expire after one hour by default (`formLinkTtlSeconds`). Anyone with the link can read the article, so keep it private. If the relay is offline, the attachment still queues and the link waits up to 24 hours.

On a Codex or CodexMM group queue route, send “@小桥 Generate an HTML article with charts and a calculator”. The assistant supplies content and data. Weixin Bridge builds one HTML attachment and queues delivery for each member. The assistant needs no permission to write local files.

- **Read offline.** Download the attachment and open it in a browser. Articles can include embedded images, bar charts and a calculator with editable inputs. Offline reading requires no public relay.
- **Resend.** Send “@小桥 Resend the HTML” to request the last HTML article this assistant shared in this group. Private files stay private.
- **Preview on mobile.** My Files supports HTML previews up to 16 MiB. Ordinary pages display without scripts or external resources. Only verified bridge articles can run the built-in calculator. After downloading an original file, open it only if you trust its source.

### Personal and group AI features

Send `/capabilities` on a personal or group route to see the feature menu. No prior usage is required. Only the requester receives the menu.

Send `/capabilities details` for examples and attachment formats. Search, image analysis, image generation and document processing depend on the model and host tools. Online reading requires a working workspace relay.

### Group files and late replies

Try “@小桥 Generate a PDF summary of this discussion” on a Codex or CodexMM queue route. The host needs a document generation tool.

- **Group attachments** — Each assistant can return one HTML, PDF, DOCX, XLSX, PPTX, CSV, MD or TXT file per turn, up to 16 MiB. Delivery is queued separately for each member.
- **Resend a file** — “@小桥 Resend the PDF” requests the latest PDF the assistant shared through this feature in this group. Private files stay private.
- **Late replies** — After the initial wait expires, the bridge keeps checking the original desktop turn and forwards recovered replies. Group delivery has no default ten-packet cap. If WeChat returns `-2`, only that recipient pauses. Their next group message or /group continue triggers a retry of rejected and queued messages.

Keep the existing data directory when upgrading to preserve WeChat bindings.

- Manage personal and group routes separately. In a group, use “成员” to list members, “@所有” for individual responses, or “@协作” for a coordinated answer.
- Share images and files with the group. This release improves attachment handling, reply delivery and route labels.
- CodeFlowMu keeps its task permissions and dedicated workspace. On that route, send “任务列表” or “工作台”. Switch back to a personal route for the bridge workspace. Upgrade separately managed CodeFlowMu installations independently.

## Choose an integration

| Integration | What it does | Setup |
| --- | --- | --- |
| **Per-chat direct binding (default)** | Bind any chat window in Antigravity IDE, Cursor, Codex, or other MCP hosts directly to WeChat. **Each chat is its own route** with an isolated wait lock and cursor. Send `/sessions` and `select 1` / `switch <name>` in WeChat or click in the mobile workspace to switch active chats. | [Quick start](#quick-start--installation) · [Tools guide](docs/tools.md) |
| **Standalone CLI / background sessions** | Continue an existing Codex chat, connect Cursor through its CLI, or use another compatible ACP or HTTP session host. Independent apps can call the messaging tools through MCP. | [Connect an application](#connect-an-application) · [Admin tools](docs/user-manual.en.md#mcp-tools) |
| **CodeFlowMu task integration** | Continue an authorized task chat in WeChat. CodeFlowMu handles progress, approvals, and business receipts, with Instant Page available for forms and confirmations. | [CodeFlowMu setup in Chinese](docs/codeflowmu-host.md) |

Weixin Bridge (WXBR) is a general-purpose MCP for local QR pairing, per-chat route switching, messages, attachments, and delivery receipts. Install the `weixin-bridge-mcp` package from npm.

**Inline links** — In desktop settings, open Link management (链接管理). Choose Block, Allowlist, or Allow all HTTPS links (default) globally or per WeChat account. In Allowlist mode, add one origin per line, for example `https://github.com`. The allowlist retains host grants. Personal and group messages, notifications and scheduled messages keep their paragraphs and approved links. Blocked URLs become [×]. Blocking links also affects workspace links. Delivery receipts report counts in `links.allowed`, `links.filtered` and `links.reasons`.

Send `/sessions` before using `select 1` or `stop 1`. Numbers refer to the last list for your WeChat account, even if routes are renamed or reordered. If WeChat has not accepted the list or the route is unavailable, request a fresh list and check the target before trying again.

**One route per chat.** Codex and CodexMM on Windows use Queue. For Cursor and Antigravity, the host runs the local waiter with the `listener_args` returned by `weixin_connect`, plus the real chat title and host name. Keep the profile directory, window ID and account intact. Waiting uses no model calls. The host must restart the waiter after handling each batch. Use a standalone CLI session only when explicitly requested. In WeChat, send `/sessions`, `select 1` or `stop 1` to list, switch or disconnect routes.

One ClawBot can also connect to authorized Codex and CodeFlowMu chats. Send `/sessions`, then reply `select 1` (or `I choose 1`). In CodeFlowMu, send `任务列表` to see your authorized tasks. Replies to messages sent before a switch keep their original route label and return to the same ClawBot.

Send `/workbench` in WeChat to open your switchable chat routes and personal files together. Tap any active chat route to switch, or batch-upload, rename, and download personal files. Folders shared by an administrator are read-only. [Workspace preview](examples/workbench.html)

<details>
<summary>See the workbench with sample data</summary>

![Weixin Bridge workbench with a conversation list and My files, shown with sample data](./docs/assets/workbench-preview.png)

</details>

## Multi-Account & Group Room Chat

A single Weixin Bridge service can host multiple bound WeChat accounts and cleanly separates **private per-user routes** from **shared group rooms**:

1. **One-step multi-account QR pairing**: Pass `account_id` (for example `weixin2` or `"new"` to auto-assign the next alias) to `weixin_connect` to open the scan page for an additional WeChat account. New accounts hot-load into the running bridge without restarting.
2. **Private routes vs. shared rooms**: One WeChat account can have multiple personal chats, one per topic. Each new group requires a separate host chat, even when names match. Choose the route type first, then the WeChat account. QR pairing only authorizes an account. Sending `/sessions` in WeChat shows only your own private routes plus rooms you belong to; reply `select <n>` to switch back and forth anytime.
3. **Zero-quota local relay (text, images & files)**: Inside a room, ordinary text, images, and files sent by one member are downloaded and relayed locally by the bridge to other active members currently focused on that room, and echoed back to the sender (prefixed with `[Room][Name]: `), **consuming zero AI model tokens**.
4. **Mention a room assistant**: Use `@xiaoqiao` or `@小桥` for the default assistant. Mention a configured assistant by name to share the room context with it. Replies carry the assistant's name and go to members in the room. [Room configuration](docs/multi-account-room-spec.md)
5. **Workbench Members & Group Chats panel**: Create a group in a dedicated host chat by selecting **Group chat route** when connecting WeChat. Use `/workbench` to manage existing groups, invite members, configure assistants, or confirm dissolution.

| WeChat Command | Chinese Alias | Action |
| --- | --- | --- |
| `/group help` | `群聊帮助` | Show the group chat commands |
| `Call me <name>` | `称呼 <名字>` | Set your display name in routes and rooms |
| `/group create <name>` | `建群 <群名>` | Explains how to create the group in a dedicated host chat |
| `/group invite <name>` | `拉人 <称呼或账号>` | Invite another bound account (owner only) |
| `/group join <name or invite ID>` | `加群 <群名或邀请编号>` | Accept an invitation, then select the room in `/sessions` |
| `/group leave` | `退群` | Leave the current room |
| `/group rename <name>` | `改群名 <新名称>` | Rename the current room (owner only) |
| `/group dissolve` → `/group dissolve confirm` | `解散群聊` → `确认解散` | Confirm dissolution of the current group (owner only) |
| `/group members` | `群成员` | List the owner, members, and registered AI assistants |

> **Note**: Each WeChat account must send at least one inbound message to activate its session before receiving room invites or relayed messages. See [multi-account-room-spec.md](docs/multi-account-room-spec.md) for the full specification.

## Quick Start & Installation

<a id="manual-install"></a>

**Manual setup (Node.js 22.13 or later)**

```sh
npm install -g --ignore-scripts weixin-bridge-mcp
```

Add a local stdio MCP server to your desktop host, using `weixin-bridge-mcp` as its command. Reload MCP if required, then follow the pairing steps below. If the host cannot register the server itself, use its MCP settings.

### One-step pairing in an MCP host (recommended)

You can pair WeChat directly from an MCP host (Antigravity IDE, Cursor, Codex, etc.). For a fresh installation, register `weixin-bridge-mcp` without `WX_MCP_PORT` or `WX_MCP_TOKEN` and call `weixin_connect` from the host. Weixin Bridge opens a local scan page and starts messaging in the background after phone confirmation. Enter any required pairing code on that page. Multiple chat windows in the same host share the saved WeChat binding and background channel while each chat registers as its own switchable route without lock conflicts.

When connecting a new chat, choose a **personal route** or a **group chat route**. A personal route binds one WeChat account. A group chat route needs a group name and a dedicated chat, and its creator becomes the group owner. Reuse an already authorized WeChat account or finish registering the route in the host after your first scan.

With a new default profile, send “Hello” in WeChat after authorizing the connection. Xiaoqiao will welcome you and ask what to call you. Weixin Bridge uses its bundled Instant Page dependency to set up the workspace in temporary relay mode (`0`) and sends the link to the same conversation. On Windows x64 it downloads and verifies the official Cloudflare client if `cloudflared` is missing. If the relay is unavailable, regular messaging can continue. Send “Open workspace” in WeChat to try again. Existing manual profiles keep using their own publisher and relay settings.

The `weixin-bridge-service setup` command also creates a default local profile, assigns a loopback port and generates an importable `mcp_config.json`. If authorization expires, call `weixin_connect` again or run `weixin-bridge-service setup --repair` and scan using the same WeChat account. See the host and Instant Page sections below for AI chat routing and mobile forms.

### One computer, one workstation

Standard installations of Codex, CodexMM, Cursor and Antigravity under one OS user share WeChat accounts, routes, the workbench, My Files and relay settings. Each chat keeps its own context. Separate computers operate independently. Do not sync the live directory or copy WeChat credentials between machines. Custom directories and explicitly scoped port/token integrations stay separate.

1. **First connection** — Start the MCP server in your preferred managing host first. Ask it to connect WeChat. Choose a personal or group route, then an account. For first-time authorization, scan the QR code, send “Hello” in WeChat and return to the original chat to finish registration.
2. **Add another host** — Enable the MCP server in Cursor or another host on this computer. Ask to connect a personal route using an existing account. Choose the online account by nickname and account ID. Skip initialization and pairing. Send `/sessions` in WeChat, then use the latest list to switch with a command such as `select 2`.
3. **Upgrade** — A single standard profile is reused automatically. If multiple legacy profiles exist, open Weixin Bridge Settings in the intended managing host. Under Host management (宿主管理), select the directory containing your existing accounts and routes. Reload MCP in each host. Old directories are preserved and never merged automatically. Renew expired authorization with the original WeChat account.
4. **Transfer management** — Open Host management, select **设为主管理端** next to the online destination and confirm. If the manager goes offline, another host can open the local page to transfer management manually. Other active hosts can restart a failed service without taking ownership. Reopen closed AI chats to resume their work.

#### What happens when I ask to initialize Weixin Bridge?

`weixin_initialize` opens a local confirmation page. Opening it leaves all data unchanged.

| Reset scope | Available to | Effect |
| --- | --- | --- |
| 1. Current chat | Any host | Disconnect only this chat. Requires its actual host chat ID. |
| 2. All routes of this host | Any host | In Cursor, for example, disconnect only routes recorded as belonging to Cursor. |
| 3. Entire bridge | Manager only | Confirm and type `初始化整个微信桥` to switch to a blank profile. Reload MCP in all hosts and pair again. |

The first two options preserve accounts, group membership, other hosts’ routes and workbench data. Bulk reset skips legacy routes of unknown ownership. A full reset keeps the old data directory.

### Manual CLI installation (PowerShell example)

Use Node.js 22.13 or later. To install from [GitHub Releases](https://github.com/joinwell52-AI/weixin-bridge/releases/tag/v0.3.16), download the `.tgz` and replace the package name and version in the `npm install` command below with the full path to the file.

To upgrade an existing binding, update the package in its current installation and restart the bridge service and conversation adapter with your existing configuration and data directories. In CodeFlowMu, upgrade Weixin Bridge under **Settings → MCP Plugins**, then restart the host's Weixin integration. A binding with valid Weixin authorization can keep using the same QR pairing.

```powershell
$wxInstall = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-App'
New-Item -ItemType Directory -Force $wxInstall | Out-Null
Set-Location $wxInstall
npm install --ignore-scripts 'weixin-bridge-mcp@0.3.16'

$wxPackage = Join-Path $PWD 'node_modules\weixin-bridge-mcp'
$env:WX_MCP_CONFIG = Join-Path $wxPackage 'examples\core.config.json'
$env:WX_MCP_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Weixin-Bridge'
$env:WX_MCP_PORT = '8766'
$env:WX_TRAINING_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:WX_MCP_TOKEN = $env:WX_TRAINING_TOKEN
.\node_modules\.bin\weixin-bridge-service.cmd check
.\node_modules\.bin\weixin-bridge-service.cmd bind training --qr-page
```

Open the local scan page printed in the terminal. Scan the code in WeChat, confirm on your phone, and enter the pairing code in the terminal if requested. The bridge attempts to send a welcome message after confirmation. Check the welcome message on your phone, then start the channel service with `.\node_modules\.bin\weixin-bridge-service.cmd serve`. Keep one polling process per bot.

In a second terminal, set the same `WX_MCP_PORT` and `WX_MCP_TOKEN`, then run the sample.

```powershell
Set-Location (Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-App')
.\node_modules\.bin\weixin-bridge-training-app.cmd training https://example.org/
```

Send the training question printed in the terminal. The sample sends back a text reply and an HTTPS link. Verify that both arrive and the link opens on your phone. The delivery state `accepted` records WeChat’s acceptance of the send. Run `weixin-bridge-service status` with the same environment to check the accounts visible to the test app.

## Set the language

Register `weixin-bridge-admin --local-admin` as a separate, local stdio MCP server. Call `weixin_admin_set_language` with `{"language":"en"}` for English or `{"language":"zh-CN"}` for Simplified Chinese. Simplified Chinese is the default. Call `weixin_admin_get_settings` to read the saved setting.

On Windows the default settings file is `%LOCALAPPDATA%\Weixin-Bridge\language.json`. To isolate installations, give the admin MCP, channel, and adapters the same absolute path in `WX_BRIDGE_LANGUAGE_FILE`. Restart the running services and reconnect the MCP servers listed in `restart_required`. The admin MCP reads the new setting on the next tool discovery. Existing WeChat connections can keep their bindings.

The setting covers scan screens, default bridge messages, MCP tool descriptions, and the default interface for new Instant Page forms. Host replies, custom welcome messages, and business field labels keep their original wording. Published links keep their original page settings and submissions.

## Connect an application

Use `weixin-bridge-service connect <account-alias>` to bind the account and start the service in one operation. Set the channel configuration and data directory first. To connect a standalone desktop conversation adapter, also set `WX_CONVERSATION_CONFIG` and `WX_MCP_TOKEN`, and register the desired host and its existing chat. You can omit `conversation` for a new account. Open the displayed scan page and confirm in WeChat. The page displays service readiness and the welcome receipt while the configured channel and conversation remain running.

For an existing account, the same command starts the service with the saved authorization. If authorization expires, stop the service for that data directory and run `connect <account-alias> --repair`. Confirm using the same WeChat account to keep the local conversation, registered routes and preferred name. Check the original WeChat chat to verify that the welcome message appeared.

Register `weixin-bridge-mcp` as a stdio MCP server using the channel’s `WX_MCP_PORT` and a scoped `WX_MCP_TOKEN`. For a desktop chat, copy the conversation example, set `WX_CONVERSATION_CONFIG`, and run `weixin-bridge-conversation`. Register the intended workspace and an existing chat or session ID. The `codex-queue` target continues an existing Codex chat. Use an ACP target for another host that supports session resumption. [Channel grant and conversation examples](examples/)

CodeFlowMu uses a separate adapter for one authorized root task chat per binding. Register `codeflowmu-weixin-mcp` in CodeFlowMu with the adapter port and a dedicated `CFM_WEIXIN_CAPABILITY`. Point `hostUrl` at the private CodeFlowMu business endpoint. CodeFlowMu controls AI access, task creation, approvals, and business receipts. The adapter replies with a task number after receiving the corresponding receipt. [Adapter example](examples/bridge.config.json) · [CodeFlowMu setup in Chinese](docs/codeflowmu-host.md)

## Connect Instant Page

**Opening workspace, form, image preview, or file download links on your phone requires a relay.** The default temporary relay is free and may be slow to start or load. You can host your own relay if you have a server and domain. Regular WeChat chat works without a relay. The bridge computer stores the form records and images.

**Default installations with automatic workspace setup use mode `0` by default.** After scanning, send “Hello” in WeChat. On first use, the bridge may need to download the relay component and connect before sending the workspace link back to the same chat. On your phone, simply tap the link.

| Mode | When to configure it |
| --- | --- |
| **Free temporary relay (`0`)** | The default setup configures this automatically. When deploying the form publisher manually, put the Cloudflare origin in `relayOrigins.free` and the host grant’s `origins`. Keep the bridge and tunnel running while people use the links. If the temporary address changes, request a fresh link in the same WeChat chat. |
| **Self-hosted relay (`1`)** | Configure your own HTTPS domain, Nginx or Caddy, and a reverse SSH tunnel. For the default automatic workspace, place `workspace-relay-config.json` (`relayMode: 1`, `origin`, and `tunnel`) in your data directory to switch directly without running a separate publisher; standalone publisher configs also support `relayMode: 1` and `relayOrigins.official`. `ai.chedian.cc` serves the project’s own deployment. |

**Relay settings**  With the default profile, call weixin_relay_settings on the desktop or run weixin-bridge-service settings. The local page shows active and pending settings. Configure the reverse proxy first, then enter the HTTPS origin, SSH host, user, ports, identity file and known_hosts path. Test before saving. Switching to free mode preserves the custom settings. Reopen the local page after 30 minutes.

For a manual setup, install Instant Page in the same installation directory if it is missing. Set `instantPageRoot` to the installed package’s absolute path, give each binding its channel environment file, and set `WX_FORM_CONFIG` and a separate `WX_FORM_CAPABILITY`. Run `weixin-bridge-forms serve` for the publisher and keep its API on loopback. [Form configuration](examples/forms.config.json) · [HTTPS relay setup in Chinese](docs/mobile-pages.md#使用自有服务器转发)

**Form link lifetime** defaults to one hour. For a 24-hour link, call `weixin_admin_set_form_link_ttl` with `{"ttl_seconds":86400}` or set `"formLinkTtlSeconds": 86400` in the form publisher configuration. Restart the publisher to apply the setting. Existing links keep their original expiry and submitted records stay on the bridge computer.

When upgrading a self-hosted relay, update the bridge and its server routing rules together. The current rules forward authorized image previews and CSV exports. [Nginx example](examples/mobile-pages.nginx.conf) · [Caddy example](examples/mobile-pages.Caddyfile)

## Verification

The automated suite exercises per-chat concurrent route binding and switching, independent apps, attachment handling, and Instant Page. The project owner confirmed the CodeFlowMu integration. The verification record lists phone, local simulation, and npm installation results. [Verification record in Chinese](docs/acceptance.md)
