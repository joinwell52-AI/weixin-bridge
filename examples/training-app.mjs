#!/usr/bin/env node
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { localize, readLanguage } from '../core/language.mjs';

const [account_id = 'training', page = 'https://example.org/'] = process.argv.slice(2);
const language = readLanguage();
const t = (chinese, english) => localize(language, chinese, english);
const client = new Client({ name: 'training-schedule-app', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath, args: [fileURLToPath(new URL('../core/server.mjs', import.meta.url))],
  env: { WX_MCP_PORT: process.env.WX_MCP_PORT ?? '', WX_MCP_TOKEN: process.env.WX_MCP_TOKEN ?? '',
    ...(process.env.WX_BRIDGE_LANGUAGE_FILE && { WX_BRIDGE_LANGUAGE_FILE: process.env.WX_BRIDGE_LANGUAGE_FILE }) }
});
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(result.structuredContent?.code ?? 'tool_error');
  return result.structuredContent;
}

try {
  await client.connect(transport);
  const catalog = await client.listTools();
  if (!['weixin_read_events', 'weixin_ack_events', 'weixin_send_message', 'weixin_delivery_status']
    .every(name => catalog.tools.some(tool => tool.name === name))) throw new Error('unexpected_catalog');
  const deadline = Date.now() + 300000;
  let tested = false;
  console.log(t('请在微信机器人会话发送：我周几上课？', 'In the WeChat bot conversation, send: When is my training?'));
  while (!tested && Date.now() < deadline) {
    const { events, next_cursor } = await call('weixin_read_events', { account_id, limit: 1 });
    for (const event of events) {
      // This example consumes one isolated test subscription.
      if (/我周几上课[？?]?|when is my training\??/iu.test(event.content.text) && event.can_reply) {
        const messages = [
          { type: 'text', text: t('你的培训安排在周二上午。', 'Your training is scheduled for Tuesday morning.') },
          { type: 'link', title: t('查看培训示例页', 'Open the training example'), url: page }
        ];
        const deliveries = [];
        for (const content of messages) {
          const { delivery_id } = await call('weixin_send_message', {
            account_id, conversation_id: event.conversation_id, reply_to: event.event_id,
            request_id: event.event_id + '-' + content.type, content
          });
          deliveries.push({ delivery_id, type: content.type });
        }
        for (const { delivery_id, type } of deliveries) {
          let result;
          do {
            result = await call('weixin_delivery_status', { account_id, delivery_id });
            if (['queued', 'sending'].includes(result.state)) await delay(300);
            else break;
          } while (Date.now() < deadline);
          console.log(JSON.stringify({ type, delivery_id, state: result.state }));
          if (result.state !== 'accepted') throw new Error('delivery_' + result.state);
        }
        tested = true;
      }
    }
    if (events.length) await call('weixin_ack_events', { account_id, cursor: next_cursor });
    if (!tested) await delay(500);
  }
  if (!tested) throw new Error('message_timeout');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
