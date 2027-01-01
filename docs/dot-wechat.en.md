# Chat with Dot in WeChat

**Already connected?** Open the Weixin Bridge chat in WeChat and send `/sessions`. If you see your Dot conversation, skip to step 2.

**Adding a work conversation?** Open that specific conversation in Dot. Your main Dot and a conversation such as “Dot · Outreach” can each have their own route. The selected conversation answers your messages.

## Before you start

Dot generates replies in the cloud. Weixin Bridge receives and sends messages on your Windows computer. Keep the computer awake, online and running the bridge. Dot needs permission to access that computer and must keep listening. Direct mode requires neither Slack nor a second WeChat installation.

The first Dot connection requires a paired WeChat account and a stable conversation identity on the authorized computer. If unsure, ask Dot to check access to the original computer, the primary connection and background listening without changing anything. On a new computer, start with [WeChat pairing](user-manual.en.md#connect-and-chat). Once paired, start the guide directly. No previous Dot route is required.

## 1. In Dot, connect the conversation

Open the conversation you want to use and say **加入微信** (“Connect this chat to WeChat”). The example uses the current Chinese menu. Choose from the live list.

| Speaker | Message |
| --- | --- |
| You | 加入微信 |
| Dot | 1 Personal chat · 2 Join an existing group · 3 Cancel |
| You | 1 |
| Dot | 1 Your authorized WeChat account · 2 Cancel |
| You | 1 |

An existing route may skip some questions. Choices expire after five minutes. **Wait for Dot to verify that it is listening.** Registration alone does not confirm that it can answer.

If Dot does not offer choices, send this in the same Dot conversation.

> Use the authorized original computer. Read the “Dot 助手主动引导” section of docs/dot-direct.md in the Weixin Bridge installation. Guide this conversation through setup one choice at a time. Leave the other routes unchanged. Start listening and verify the status, or tell me which step is blocked.

## 2. In WeChat, select the chat and try it

1. Send `/sessions` in the Weixin Bridge chat. Find the conversation, for example “8. Dot · Outreach”.
2. Send `选 8` if its current number is 8. Check the name in the confirmation. Numbers can change.
3. Ask “How is outreach going today?” Check the reply on your phone. Keep chatting without selecting again until you want to switch.

## 3. Add the assistant to an existing group

In the original Dot conversation, say **加入已有群聊** (“Join an existing group”). Pick a group and an available nickname, for example Outreach. Only Weixin Bridge collaboration groups that the authorized account belongs to are listed. Regular WeChat groups do not appear automatically.

Choosing the nickname submits the request. Group owners can add their own assistants immediately. For other members, the owner sends `/group ai pending` and then `/group ai approve Outreach` in the target group.

In Weixin Bridge, send `/groups`, then `选 1` if the target group is first. Try `@Outreach What did we finish today?` or `@所有 Who is here?`. Use the registered nickname. When mentioned, the assistant receives the question and recent group context. Its answer is public to the group. Switch back to the personal route for private questions.

For reports, send `@Outreach 汇报`. Choose 1 for group activity or 2 for work in the assistant’s own conversation. If option 2 is disabled, send `开启汇报 @Outreach` and ask again. Review the private draft and use its code to publish or cancel.

## 4. Pause, resume or remove

- **Switch chats** in WeChat with `/sessions` and the current number. This keeps the previous route available.
- **Pause** by saying `退出微信` in the original Dot chat and choosing confirmation. Switch away in WeChat first if the route is selected. Avoid the permanent disconnect command for a temporary pause.
- **Resume** by saying `加入微信` in that same conversation. Select the original account and wait for listening to resume. Group identity is retained.
- **Remove from one group only** with `/group ai remove Outreach` in that group. The personal route stays available.

If a wait worker exits unexpectedly, the running supervisor retries after 2, 5, 10 and then 30 seconds. Revoked credentials or changed bindings stop retries. While the PC and bridge are running, 90 seconds without a valid listening heartbeat triggers an alert attempt subject to notification settings and WeChat availability. An ended cloud task must be restarted in Dot.

If replies stop, verify the selected route and account. Ask the original Dot to check listening, the latest claim and the delivery receipt before retrying. If only group replies fail, check owner approval and the nickname.

On January 1, 2027, the natural-language join and group-join guides were tested with cloud Dot on an already paired Windows computer. A personal message was claimed and its reply accepted by WeChat; an authorized @Dot room reply was confirmed on an iPhone. Earlier personal message exchanges have also been observed on a phone. First-time pairing on a new computer, message delivery with the ChatGPT page closed, and uninterrupted all-day availability still require separate verification.
