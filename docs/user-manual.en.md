# Weixin Bridge MCP user guide

[简体中文](user-manual.md) · **English**

## Connect and chat

1. Start pairing on your computer, open the scan page, scan in personal WeChat, and confirm on your phone.
2. Check the welcome message in WeChat. Reply “Call me Alex” to set a name that can appear in incoming desktop messages. You can use the same phrase to change it.
3. Send a message in the WeChat chat to continue the linked desktop conversation. Send `/sessions` to list targets, then reply `I choose 2` to select the second. You can also send `/switch chat name` at any time.

To set your own display name for the bot, edit its remark name in WeChat’s chat settings. The bridge sends the answer as soon as it is ready. Ordinary chats get at most one progress notice, only after ten seconds. First-contact greetings and name prompts are separate. Each paired account has separate inbound events and deliveries.

Replies show the chat that handled the message. A reply from an earlier turn keeps its original chat name even after you switch targets. You can use the title displayed in Codex when registering a chat.

### Dot direct connection · Preview

In the Dot conversation you want to connect, say **加入微信**. In WeChat, send `/sessions` to select it. Requires a paired WeChat account and access to the Windows computer. [Step-by-step guide to connecting, adding a group and resuming a conversation](dot-wechat.en.md).

### Receive WeChat messages in the active Antigravity IDE chat

Open the Antigravity chat where you want to receive messages and connect Weixin Bridge. You can reuse existing WeChat authorization. Ask in that chat:

> Start a silent Weixin Bridge watcher in this Antigravity chat. Check for new messages every two seconds and stay quiet while waiting. When a message arrives, handle it in this chat, reply in the original WeChat conversation, acknowledge the cursor after handling it, and then keep waiting.

When the chat shows `1 task running`, send a short test phrase from the original ClawBot conversation. Check for the incoming message in the IDE and the reply on your phone. Two seconds is the check interval. Reply time also includes AI processing and WeChat delivery.

Antigravity runs the watcher in the current chat. If you stop the task or close that chat, start the watcher again in the IDE. You can reuse the WeChat pairing. Give one window responsibility for replies during the test so that another adapter does not consume the same messages. The workspace lists registered routes. This watcher is not currently listed as a switchable route. For a standalone background session, choose the CLI option at setup.

### Send and receive in the active Cursor chat

After connecting Weixin Bridge, ask in Cursor: “Read my latest WeChat message, reply in the original WeChat conversation, and acknowledge it after sending.” Use the bridge signature for normal replies. If the sender asks for an exact response such as “Reply 7777”, send it verbatim. When recovering an earlier request, check the original event and any existing delivery receipt before sending, so you do not replay a batch of old messages.

## Workspace and help

Send /workbench in the original WeChat chat and open the private link. The workspace shows your registered nickname, numbered conversations, current chat, and personal files. Select **Help** on the workspace, or send /help in WeChat.

Send /sessions to list your conversations and reply “I choose 2” to switch to the second. Send /files to open My files directly. To save an attachment from that chat, send it, then reply /save-file.

If PC WeChat shows a URL as plain text, copy it to your browser. The same browser can return to the workspace for seven days.

## Work with forms and files

Ask the host to make a form when you need to enter data or confirm recognized values. Open the HTTPS link in WeChat. Review or edit the fields, then choose **Submit**. The host can retrieve the saved values from Instant Page for the original WeChat account. Reopening a review result shows the submitted values.

For a new register, use the mobile form to add records and view the list. The page has its own language menu for the controls. The author supplies the title and field labels. For CodeFlowMu task creation or approvals, look for the separate business receipt in the original WeChat chat.

You can send images and files to a host with authorized attachment storage. A host may also send a native attachment or share an expiring link for an image, PDF, Markdown, or Word file. The native channel attachment limit is 16 MiB.

Ask for “My files” in WeChat. The bridge sends a link to your personal folder on the computer. You can select multiple files and edit each name before uploading. Use “Rename” on an existing file to change its name. If a name is in use, change it and retry that upload. Folders granted by an administrator are available for viewing and downloading. The relay forwards requests and file data to the computer.

## Change the language

Call `weixin_admin_set_language` with `{"language":"en"}` or `{"language":"zh-CN"}` in the local admin MCP. Check the saved locale with `weixin_admin_get_settings` and restart the components listed in the result. For setup and Windows startup commands, see the [English README](../README.en.md).

## MCP tools

| Channel tool | What it does |
| --- | --- |
| `weixin_channel_status` | Shows authorized accounts, channel capabilities, and welcome delivery status. |
| `weixin_read_events` | Reads incoming messages and attachment references in cursor order. |
| `weixin_ack_events` | Confirms processing through the returned cursor. |
| `weixin_send_message` | Queues text, an allowed HTTPS link, an image, or a file. |
| `weixin_delivery_status` | Checks a delivery by `delivery_id`. |
| `weixin_download_attachment` | Downloads an authorized attachment to local storage. |

| Form and file tool | What it does |
| --- | --- |
| `weixin_create_form` | Sends an Instant Page register or editable review form to the original WeChat event. |
| `weixin_get_form_result` | Reads the saved values and submission state of an editable review form. |
| `weixin_share_file_link` | Shares an expiring HTTPS link for a file staged in the original account’s outgoing folder. |
| `weixin_open_my_files` | Opens the personal file folder for the original WeChat user. |
| `weixin_save_my_file` | Saves an attachment from the original WeChat message to its sender’s My files folder. |
| `weixin_open_workbench` | Sends a private workspace sign-in link to the original WeChat chat. |

| Local admin tool | What it does |
| --- | --- |
| `weixin_admin_get_settings` | Reads language, relay, directory, and host settings. |
| `weixin_admin_list_conversations` | Lists registered chats and the current selection for the configured WeChat connection. |
| `weixin_admin_switch_conversation` | Selects a registered chat by `name` for future incoming messages. |
| `weixin_admin_set_language` | Saves `language` as `zh-CN` or `en`. |
| `weixin_admin_list_host_presets` | Lists built-in hosts, supported protocols, and detected launchers. |
| `weixin_admin_list_preset_sessions` | Lists existing chats for an ACP host preset in the selected workspace, when supported by the host. |
| `weixin_admin_set_host_preset` | Registers an existing host session using a preset. ACP hosts also require `workspace`. |
| `weixin_admin_set_acp_target` | Registers a local ACP command and existing session. |
| `weixin_admin_set_http_target` | Registers an existing session on an HTTP session-events endpoint. |
| `weixin_admin_allow_origin` | Authorizes an HTTPS origin for a paired account’s form publisher. |
| `weixin_admin_set_relay` | Selects free relay mode `0` or self-hosted mode `1`. |
| `weixin_admin_set_official_relay_tunnel` | Saves the local OpenSSH settings. The publisher starts and reconnects the official relay in mode `1`. |
| `weixin_admin_set_page_directory` | Sets the local form storage directory. |
| `weixin_admin_set_file_limits` | Sets the My files per-file limit and per-user quota, in MiB. |
| `weixin_admin_grant_file_folder` | Grants one WeChat user read-only access to a local folder. |
| `weixin_admin_revoke_file_folder` | Revokes the selected user's folder access. |
| `weixin_admin_set_task_window` | Selects an authorized CodeFlowMu root task chat. |
| `weixin_admin_set_project_directory` | Selects the local CodeFlowMu archive directory. |

The CodeFlowMu compatibility server exposes `weixin_channel_status`, `weixin_publish_reply`, `weixin_request_page`, and `weixin_delivery_status`. Its delivery lookup uses `request_id`.

The same server provides four CodeFlowMu task tools. Use `weixin_cfm_get_task_context` to inspect the bound root task. Use `weixin_cfm_publish_task_reply` and `weixin_cfm_request_task_page` with the root task and original turn IDs. Use `weixin_cfm_get_page_status` to read page progress, the official business receipt, and the delivery status of both the link and the outcome. [CodeFlowMu integration contract](codeflowmu-host.md#codeflowmu-专用工具)

## Troubleshoot

- If a reply is missing, check the channel and host adapter. An `accepted` state means WeChat accepted the send. Check the phone before retrying a delivery with an `unknown` state.
- If the QR code expires, start a fresh pairing attempt. The terminal shows whether WeChat accepted the welcome message.
- If a form link fails, check the expiry, HTTPS relay and form publisher. Ask the host to retrieve the saved result or issue a new link.
- If tool descriptions still use the previous language, reconnect that MCP server so the host discovers the new descriptions.

## Images and files in group chats

Post an image or file, then send “@xiaoqiao read this image” or “@xiaoqiao read this file” in the same group within 5 minutes. Add a question or mention multiple assistants by name from /members. Senders and recipients may ask about the latest shared group image or file. Send /group missed to check missed messages privately. TXT, MD, CSV, TSV, JSON, PDF, DOCX, XLSX and PPTX can be passed to the assistant. Reading them depends on its document tools.
In a group connected to the Codex desktop queue, send “@collab How can we reduce car rental costs?” Approved personal assistants work in parallel. Xiaoqiao waits up to 90 seconds for their input and posts one synthesis with each assistant’s assignment and response status. Assignments vary by task, including document review, voting, and general analysis. With no personal assistants, Xiaoqiao answers alone. If synthesis fails, authorized public excerpts appear in one fallback reply. Use “@all” for separate answers.

Use “@all read this file” or “@all read this image” for Xiaoqiao and all approved group assistants. UTF-8 text previews cover up to 6,000 characters in total. Windows hosts with Codex bundled Poppler can preview up to three PDF pages.

Group messages, images, files, questions and AI replies go to all members. Mentions select responders only. Messages wait while a member uses another route and resume on return. Leaving cancels pending deliveries. Attachments explicitly rejected by the platform wait up to 24 hours for a new incoming message from the recipient.
Use /group history for the latest answered group question and /group history 2 for the previous one. Only public turns since joining are shown. Short @all answers may be combined for other members with individual names, waiting up to 8 seconds. Codex Python with openpyxl reads visible XLSX cells and formula text without running formulas or macros.

### Check assistant capabilities

Send `/capabilities` on a personal or group route to see the feature menu. No prior usage is required. Only the requester receives the menu.

Send `/capabilities details` for examples and attachment formats. Search, image analysis, image generation and document processing depend on the model and host tools. Online reading requires a working workspace relay.

### Generate and resend group files

On a Codex or CodexMM queue route, ask “@小桥 Generate a PDF summary of this discussion” or mention a registered assistant. The host needs a document generation tool. Each assistant can return one HTML, PDF, DOCX, XLSX, PPTX, CSV, MD or TXT file per turn, up to 16 MiB. Delivery and allowances are tracked separately for each recipient.

Ask “@小桥 Generate an HTML article with charts and a calculator”. The bridge formats the response as a standalone attachment for offline reading. Send “@小桥 Resend the HTML” to request another copy.

With the default workspace enabled, each group member gets the HTML attachment and a separate HTTPS link. Tap the link to view images, charts and the calculator, or save the attachment for offline use. Links expire after one hour by default (`formLinkTtlSeconds`). Anyone with the link can read the article, so keep it private. If the relay is offline, the attachment still queues and the link waits up to 24 hours.

My Files offers static HTML previews up to 16 MiB. Only a verified bridge article can run the built-in calculator. Scripts and external resources are disabled for ordinary previews. These restrictions do not apply after downloading the original. Only open trusted files.

“@小桥 Resend the PDF” requests the most recent PDF that assistant shared through this feature in this group. Private files are excluded. Resending stops if the original changes, is moved or authorization expires.

### Group collaboration and delivery

Send “@collab @Alice @Bob Which plan should we choose?” to invite only those approved assistants. Send /members to check names and /collab status for a private progress report. The workbench shows owners, recent assignments, queued deliveries and the reason for any pause.

Group messages are sent without a default packet ceiling. Set WX_GROUP_PACKET_LIMIT to 2–100 only to opt into a local cap. Restart the service after changes. After WeChat rejects a packet with -2, that recipient’s rejected and later messages wait for fresh inbound activity. Send /group continue or speak in that group to resume in order. There are no timed retries for -2. Restarting does not clear a rejection. Use /group missed to check confirmed failures. Media may expire. Unknown deliveries are never blindly replayed. Acceptance does not prove receipt on the phone.

## Proactive notifications

Open Weixin Bridge settings on the computer and select 主动通知. Choose global defaults or a linked WeChat account. Confirm permissions once per account for all its routes. Upgrades preserve previous sender grants until you explicitly change the account policy.

- Authorized accounts use global defaults automatically unless customized. Turn off customization to restore defaults. Completion, scheduled reports, alerts, approval requests and attachments are initially selected. Progress and quiet hours are off.
- Custom settings apply only to this account. Opting out leaves normal replies and public group messages intact.
- Quiet hours use the computer clock and may cross midnight. Queued notifications resume afterward, subject to a fresh permission check. Schedule tasks in the host.
- Send a personal message first. The test button sends a real notification. Verify receipt in WeChat.

Send /workbench and open My notifications to view your policy, categories, quiet hours and the last five notifications. This view is read-only. Receiving a notice does not switch your active route.
