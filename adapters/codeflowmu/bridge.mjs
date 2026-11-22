import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isObject, validToolArguments } from '../../weixin-mcp/schema.mjs';

export class BridgeError extends Error {
  constructor(status) { super('bridge_request_rejected'); this.status = status; }
}
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isUuid = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const text = (value, max = 4000) => typeof value === 'string' && value.trim() && value.length <= max;
const task = value => typeof value === 'string' && /^[A-Za-z0-9_一-鿿][A-Za-z0-9_.一-鿿-]{0,127}$/u.test(value);
const clarify = '请告诉我你指的是哪个任务，可以发任务号或名称。';

export function createBridge({ store, binding, host, pages, channel, channelStatus, publicOrigin, reportError = () => {} }) {
  const { id, accountId, conversationId, principal, workspace, instance } = binding;
  const scope = hash([id, accountId, conversationId, principal, workspace, instance]);
  const get = (category, key) => store.get(scope, category, key);
  const put = (category, key, value) => store.put(scope, category, key, value);
  const all = category => store.all(scope, category);
  const call = (operation, payload) => host(operation, { binding_id: id, account_id: accountId, conversation_id: conversationId, principal, workspace, instance, ...payload });
  let sequence = Promise.resolve();
  function serialize(work) {
    const result = sequence.then(work);
    sequence = result.catch(() => {});
    return result;
  }
  function enqueue(key, turn, body) {
    const content = typeof body === 'string' ? { type: 'text', text: body } : body;
    if (!get('outbox', key)) put('outbox', key, { turn, content, state: 'queued' });
  }
  function registerRequest(requestId, kind, input, key = requestId) {
    const entry = get('request', requestId);
    if (entry && !isDeepStrictEqual(entry, { kind, input, key })) throw new BridgeError(409);
    if (!entry) put('request', requestId, { kind, input, key });
  }
  function delivery(requestId) {
    const request = get('request', requestId);
    if (!request) throw new BridgeError(404);
    return { request_id: requestId, state: get('outbox', request.key)?.state ?? 'queued' };
  }
  async function handleTurn(turnId, turn) {
    if (!turn.decision) {
      const context = get('context', 'active');
      const decision = await call('turn', {
        turn_id: turnId, event_id: turn.eventId, text: turn.text,
        active_task_id: context?.taskId, idempotency_key: turnId
      });
      if (!isObject(decision) || !['reply', 'task', 'clarify', 'page'].includes(decision.kind) ||
          (decision.task_id !== undefined && !task(decision.task_id)) ||
          (decision.kind === 'task' && !task(decision.task_id))) throw new Error('invalid_turn_decision');
      turn = { ...turn, decision };
      put('turn', turnId, turn);
    }
    const decision = turn.decision;
    const active = get('context', 'active');
    put('context', 'active', { taskId: decision.task_id ?? active?.taskId, turnId });
    if (decision.kind === 'clarify') enqueue('turn:' + turnId, turnId, clarify);
    if (decision.kind === 'reply' || (decision.kind === 'task' && decision.text !== undefined)) {
      if (!text(decision.text)) throw new Error('invalid_reply');
      const key = task(decision.reference) ? 'reply:' + decision.reference : 'turn:' + turnId;
      enqueue(key, turnId, label(decision.task_id, decision.text));
    }
    if (decision.kind === 'page') {
      const { request_id, specification } = decision;
      if (!validToolArguments('weixin_request_page', { request_id, specification })) throw new Error('invalid_page_plan');
      await acceptPage(request_id, specification, turnId);
    }
    put('turn', turnId, { ...turn, handled: true });
  }
  const label = (taskId, body) => taskId ? '【任务 ' + taskId + '】' + body : body;

  async function acceptPage(requestId, specification, expectedTurn) {
    const prior = get('request', requestId);
    if (prior) {
      if (prior.kind !== 'page' || !isDeepStrictEqual(prior.input, specification) ||
          (expectedTurn && get('page_plan', requestId)?.turnId !== expectedTurn)) throw new BridgeError(409);
      return delivery(requestId);
    }
    const plan = await call('authorize-page', { request_id: requestId, specification, turn_id: expectedTurn });
    const turn = get('turn', plan?.turn_id ?? '');
    if (!turn?.decision || (expectedTurn && plan.turn_id !== expectedTurn) ||
        (plan.task_id ?? null) !== (turn.decision.task_id ?? null) ||
        (specification.actions.length && (!text(plan.operation_id, 128) ||
        specification.actions.length !== 1 || plan.action_reference !== specification.actions[0].reference ||
        plan.action_kind !== specification.actions[0].kind))) throw new BridgeError(404);
    const planRecord = { turnId: plan.turn_id, taskId: plan.task_id, specification, operationId: plan.operation_id };
    const savedPlan = get('page_plan', requestId);
    if (savedPlan && !isDeepStrictEqual(savedPlan, JSON.parse(JSON.stringify(planRecord)))) throw new BridgeError(409);
    put('page_plan', requestId, planRecord);
    registerRequest(requestId, 'page', specification);
    return delivery(requestId);
  }
  async function processPage(requestId, plan) {
    let record = get('page', requestId);
    if (record?.completed) return;
    if (!record) {
      const page = await pages.generate({ request_id: requestId, specification: plan.specification });
      if (!isUuid(page.page_id)) throw new Error('invalid_page_id');
      record = { pageId: page.page_id };
      put('page', requestId, record);
    }
    if (!record.linkReady) {
      const published = await call('publish-page', {
        request_id: requestId, turn_id: plan.turnId, task_id: plan.taskId, page_id: record.pageId
      });
      const url = new URL(published?.url);
      if (url.origin !== publicOrigin || url.pathname !== '/p/' + record.pageId ||
          url.username || url.password || url.search || url.hash) throw new Error('invalid_public_page_url');
      enqueue(requestId, plan.turnId, { type: 'link', title: label(plan.taskId, plan.specification.title), url: url.href });
      put('page', requestId, { ...record, linkReady: true });
    }
    if (!plan.operationId || plan.specification.actions.length === 0) return;
    const result = await pages.result(record.pageId);
    if (result.page_id !== record.pageId) throw new Error('invalid_page_result');
    if (result.state !== 'submitted') return;
    const action = plan.specification.actions[0];
    if (result.submission?.action !== action.kind || result.submission.reference !== action.reference ||
        !isObject(result.submission.values)) throw new Error('invalid_submission');
    const receipt = get('receipt', requestId) ?? await call('submit', {
      idempotency_key: plan.operationId, request_id: requestId, page_id: record.pageId, turn_id: plan.turnId,
      task_id: plan.taskId, submission: result.submission
    });
    if (receipt?.idempotency_key !== plan.operationId || !text(receipt.receipt_id, 128) || !task(receipt.task_id) ||
        (plan.taskId && receipt.task_id !== plan.taskId)) throw new Error('invalid_business_receipt');
    const outcome = {
      submit_task_draft: { created: '已创建。' },
      decide_approval: { approved: '已批准。', rejected: '审批已驳回。', stale: '审批材料已更新，请重新查看后提交。' },
      submit_response: { saved: '已保存回复。' },
      ask_followup: { saved: '已保存追问。' }
    }[action.kind]?.[receipt.status];
    if (typeof outcome !== 'string') throw new Error('unexpected_business_status');
    put('receipt', requestId, receipt);
    const active = get('context', 'active');
    if (action.kind === 'submit_task_draft' && receipt.status === 'created' && active?.turnId === plan.turnId) {
      put('context', 'active', { taskId: receipt.task_id, turnId: plan.turnId });
    }
    enqueue('receipt:' + plan.operationId, plan.turnId, label(receipt.task_id, outcome));
    put('page', requestId, { ...record, linkReady: true, completed: true });
  }
  async function publish(requestId, reference) {
    const key = 'reply:' + reference;
    const prior = get('request', requestId);
    if (prior) {
      registerRequest(requestId, 'reply', reference, key);
      return delivery(requestId);
    }
    if (!get('outbox', key)) {
      const reply = await call('reply', { reference, request_id: requestId });
      const turn = get('turn', reply?.turn_id ?? '');
      if (!turn?.decision || !task(reply.task_id) || reply.task_id !== turn.decision.task_id ||
          reply.reference !== reference || !text(reply.text)) throw new BridgeError(404);
      enqueue(key, reply.turn_id, label(reply.task_id, reply.text));
    }
    registerRequest(requestId, 'reply', reference, key);
    return delivery(requestId);
  }
  async function attempt(operation, fn) {
    try { await fn(); } catch { reportError(operation); }
  }
  let ticking = false;
  return {
    idle: () => sequence,
    receive(event) {
      if (event.account_id !== accountId || event.conversation_id !== conversationId ||
          event.content?.type !== 'text' || !event.can_reply || !isUuid(event.event_id) ||
          !text(event.content.text, 16384)) return;
      const turnId = hash([scope, event.event_id]);
      if (!get('turn', turnId)) put('turn', turnId, { text: event.content.text, eventId: event.event_id });
    },
    invoke: (name, args) => serialize(async () => {
      if (!validToolArguments(name, args)) throw new BridgeError(400);
      if (channelStatus() === 'unbound' && name !== 'weixin_channel_status') throw new BridgeError(404);
      if (name === 'weixin_channel_status') return { state: channelStatus() };
      if (name === 'weixin_delivery_status') return delivery(args.request_id.toLowerCase());
      if (name === 'weixin_publish_reply') return publish(args.request_id.toLowerCase(), args.reference);
      return acceptPage(args.request_id.toLowerCase(), args.specification);
    }).then(result => args.request_id ? { ...result, request_id: args.request_id } : result),
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        await serialize(async () => {
          for (const [key, turn] of all('turn')) {
            if (!turn.handled) {
              try { await handleTurn(key, turn); }
              catch { reportError('turn'); break; }
            }
          }
          for (const [key, plan] of all('page_plan')) {
            if (get('request', key)) await attempt('page', () => processPage(key, plan));
          }
          for (const [key, item] of all('outbox')) {
            if (!['queued', 'sending', 'unknown'].includes(item.state)) continue;
            const turn = get('turn', item.turn);
            try {
              const result = item.deliveryId
                ? await channel('weixin_delivery_status', { account_id: accountId, delivery_id: item.deliveryId })
                : await channel('weixin_send_message', {
                    account_id: accountId, conversation_id: conversationId, request_id: hash([scope, key]),
                    reply_to: turn.eventId, content: item.content
                  });
              put('outbox', key, { ...item, deliveryId: result.delivery_id, state: result.state });
            } catch (error) {
              if (['not_found', 'not_bound', 'no_reply_context'].includes(error.message)) {
                put('outbox', key, { ...item, state: 'expired' });
              } else if (['invalid_arguments', 'invalid_content', 'origin_denied', 'use_link_content', 'conflict'].includes(error.message)) {
                put('outbox', key, { ...item, state: 'failed' });
              } else reportError('delivery');
            }
          }
        });
      } finally { ticking = false; }
    }
  };
}
