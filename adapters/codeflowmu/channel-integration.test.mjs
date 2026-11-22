import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { openChannel } from '../../core/channel.mjs';
import { createChannelServer, createChannelClient } from '../../core/http.mjs';
import { createBridge } from './bridge.mjs';
import { openStore } from './store.mjs';

test('A5 审批页走真实通用通道，旧版材料只转发失效结果，业务重试不重复写入', async t => {
  const channel = openChannel(':memory:');
  channel.bind('employee', 'bot', 'peer');
  channel.bind('other-employee', 'second-bot', 'other-peer');
  const secret = randomBytes(32).toString('base64url');
  const origin = 'https://pages.example.com';
  const grant = { id: 'adapter', accounts: ['employee'], origins: [origin], secret };
  const grants = new Map([[grant.id, grant]]);
  const http = createChannelServer(channel, grants);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const call = createChannelClient({ port: http.address().port, secret });
  const store = openStore(':memory:');
  t.after(async () => { await new Promise(resolve => http.close(resolve)); store.close(); channel.close(); });
  const { accounts: [active] } = await call('weixin_channel_status', {});
  const binding = { id: 'binding', accountId: 'employee', conversationId: active.conversation_id,
    principal: 'employee-1', workspace: 'operations', instance: 'production-1' };
  const request_id = randomUUID();
  const page_id = randomUUID();
  const specification = {
    title: '交车审批', purpose: '核对本次材料。',
    blocks: [{ kind: 'input', field_ref: 'reason' }],
    actions: [{ kind: 'decide_approval', reference: 'confirm' }]
  };
  let turnId, attempts = 0, applied = 0;
  const host = async (operation, args) => {
    assert.equal(args.principal, 'employee-1');
    assert.equal(args.instance, 'production-1');
    switch (operation) {
      case 'turn':
        turnId = args.turn_id;
        return { kind: 'page', task_id: 'T-1', request_id, specification };
      case 'authorize-page':
        return { turn_id: turnId, task_id: 'T-1', operation_id: 'approval-version-1',
          action_kind: 'decide_approval', action_reference: 'confirm' };
      case 'publish-page':
        return { url: origin + '/p/' + args.page_id };
      case 'submit':
        attempts++;
        assert.equal(args.idempotency_key, 'approval-version-1');
        assert.equal(args.task_id, 'T-1');
        assert.deepEqual(args.submission.values, { reason: '材料齐全' });
        return { idempotency_key: args.idempotency_key, receipt_id: 'approval-stale-v1', status: 'stale', task_id: 'T-1' };
      default:
        applied++;
        assert.fail(operation);
    }
  };
  let submitted = false;
  const pages = {
    generate: async args => { assert.equal(args.request_id, request_id); return { page_id }; },
    result: async () => ({ page_id, state: submitted ? 'submitted' : 'open',
      ...(submitted && { submission: { action: 'decide_approval', reference: 'confirm', values: { reason: '材料齐全' } } }) })
  };
  const bridge = createBridge({ store, binding, host, pages, channel: call, publicOrigin: origin, channelStatus: () => 'online' });
  channel.commitBatch('employee', '', 'wx-cursor', [{ peer: 'peer', id: 'message-1', time: 1, token: 'ctx', text: '处理交车审批' }]);
  const { events: [event], next_cursor } = await call('weixin_read_events', { account_id: 'employee' });
  bridge.receive({ ...event, conversation_id: 'unrelated-conversation' });
  bridge.receive(event);
  await call('weixin_ack_events', { account_id: 'employee', cursor: next_cursor });
  const sent = [];
  const drain = () => channel.drain('employee', { send: async outgoing => { sent.push(outgoing); return 'accepted'; } }, grants);
  await bridge.tick();
  await drain();
  await bridge.tick();
  assert.equal((await bridge.invoke('weixin_delivery_status', { request_id })).state, 'accepted');
  assert.equal(attempts, 0);
  assert.deepEqual(sent.map(item => [item.token, item.body]), [['ctx', '【任务 T-1】交车审批\n' + origin + '/p/' + page_id]]);
  submitted = true;
  await bridge.tick();
  await drain();
  await bridge.tick();
  assert.equal(attempts, 1);
  assert.equal(applied, 0);
  assert.equal(sent[1].body, '【任务 T-1】审批材料已更新，请重新查看后提交。');
  assert.equal(sent.length, 2);
});
