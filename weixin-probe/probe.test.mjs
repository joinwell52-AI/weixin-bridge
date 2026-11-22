import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerProbe, responseText } from './probe.mjs';

test('只回复一次原消息，忽略其他文本、媒体和引用', async () => {
  let handler;
  const replies = [];
  let sent = 0;
  const bot = {
    onMessage(fn) { handler = fn; },
    async reply(msg, content) { replies.push([msg, content]); },
  };
  registerProbe(bot, () => sent++);
  const sample = { type: 'text', text: '接入测试', raw: { item_list: [{}] } };
  for (const change of [{ text: '接入测试 ' }, { text: '通过' }, { type: 'voice' },
    { quotedMessage: {} }, { raw: { item_list: [{}, {}] } }]) {
    await handler({ ...sample, ...change });
  }
  assert.equal(replies.length, 0);
  await Promise.all([handler(sample), handler(sample)]);
  assert.deepEqual(replies, [[sample, responseText]]);
  assert.equal(sent, 1);
});

test('发送异常不报告成功，也不会自动重发', async () => {
  let handler;
  let attempts = 0;
  const bot = {
    onMessage(fn) { handler = fn; },
    async reply() { attempts++; throw new Error('模拟故障'); },
  };
  registerProbe(bot, () => assert.fail('不能报告成功'));
  const sample = { type: 'text', text: '接入测试', raw: { item_list: [{}] } };
  await assert.rejects(handler(sample), /模拟故障/);
  await handler(sample);
  assert.equal(attempts, 1);
});
