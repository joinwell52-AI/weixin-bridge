import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const interrupted = '上一轮中途断开。请先在电脑上核对原会话，再决定是否重发。';
const safeText = output => String(output ?? '')
  .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s<>]*/gi, '[链接请在电脑查看]')
  .trim();

export function createConversationBridge({ store, channel, ask, account, conversation, targets, initialTarget }) {
  const byName = new Map(targets.map(target => [target.name, target]));
  const scope = hash([account, conversation]);
  const get = (category, id) => store.get(scope, category, id);
  const put = (category, id, value) => store.put(scope, category, id, value);
  const current = () => get('context', 'active')?.name ?? initialTarget;
  const sessions = () => '当前对话：' + current() + '\n可选：' + [...byName.keys()].join('、') + '\n发送「切到 对话名」切换。';
  const targetKey = target => hash([target.kind, target.command, target.args, target.workspace, target.sessionId]);
  const jobs = new Map();

  async function run(id, item, target) {
    put('message', id, { ...item, state: 'running' });
    let answer;
    try {
      answer = safeText(await ask(target, item.text)) || '宿主已完成本轮，没有可发送的文字答复。';
    } catch (error) {
      answer = error.message === 'host_thread_in_use'
        ? '这段 Codex 对话正由另一个进程使用。请在电脑上释放该对话后重试。'
        : '本轮未能确认结果。请在电脑上检查这段对话。';
    }
    put('message', id, { ...item, state: 'reply', answer: ('【' + item.name + '】' + answer).slice(0, 4000) });
  }

  return {
    receive(event) {
      const id = event.event_id;
      if (event.account_id !== account || event.conversation_id !== conversation || !event.can_reply ||
          typeof id !== 'string' || event.content?.type !== 'text' || typeof event.content.text !== 'string' ||
          get('message', id)) return;
      const text = event.content.text.trim();
      if (!text) return;
      if (text === '会话列表') {
        put('message', id, { state: 'reply', answer: sessions() });
        return;
      }
      const selection = /^切到\s*(.+)$/u.exec(text)?.[1];
      if (selection) {
        if (byName.has(selection)) put('context', 'active', { name: selection });
        put('message', id, { state: 'reply', answer: byName.has(selection) ? '已切到「' + selection + '」。' : sessions() });
        return;
      }
      const name = current();
      const target = byName.get(name);
      if (!target) {
        put('message', id, { state: 'reply', answer: sessions() });
        return;
      }
      put('message', id, { state: 'queued', name, targetKey: targetKey(target), text });
    },
    async tick() {
      const failures = [];
      for (const [id, item] of store.all(scope, 'message')) {
        if (jobs.has(id) || item.state === 'sent') continue;
        if (item.state === 'running') {
          put('message', id, { state: 'reply', answer: '【' + item.name + '】' + interrupted });
          continue;
        }
        if (item.state === 'reply') {
          try {
            await channel('weixin_send_message', {
              account_id: account, conversation_id: conversation, reply_to: id,
              request_id: hash([scope, id]), content: { type: 'text', text: item.answer }
            });
            put('message', id, { state: 'sent' });
          } catch (error) {
            if (['not_found', 'not_bound', 'no_reply_context', 'invalid_content', 'invalid_arguments', 'conflict'].includes(error.message)) {
              put('message', id, { state: 'sent' });
            }
            failures.push(error);
          }
          continue;
        }
        const target = byName.get(item.name);
        if (!target || targetKey(target) !== item.targetKey) {
          put('message', id, { state: 'reply', answer: '对话绑定已更新，请确认后重新发送。' });
          continue;
        }
        if ([...jobs.values()].some(job => job.key === item.targetKey)) continue;
        const completion = run(id, item, target).finally(() => jobs.delete(id));
        jobs.set(id, { key: item.targetKey, completion });
        completion.catch(() => {});
      }
      if (failures.length) throw failures[0];
    },
    idle: () => Promise.allSettled([...jobs.values()].map(job => job.completion))
  };
}
