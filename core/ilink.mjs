import { randomBytes } from 'node:crypto';
import { incomingAttachment, uploadItem } from './media.mjs';

const version = '2.2.0';
export class SessionExpired extends Error {}
const messageId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);

export function createILinkTransport(credentials, request = fetch) {
  const base = new URL(credentials.baseUrl);
  if (base.protocol !== 'https:' || !/(^|\.)weixin\.qq\.com$/i.test(base.hostname) ||
      base.username || base.password || base.port) throw new Error('invalid_ilink_endpoint');
  async function post(path, data, signal, timeout) {
    const headers = {
      'content-type': 'application/json', AuthorizationType: 'ilink_bot_token',
      Authorization: 'Bearer ' + credentials.token, 'iLink-App-Id': 'bot',
      'iLink-App-ClientVersion': String(0x020200),
      'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64')
    };
    const response = await request(new URL('/ilink/bot/' + path, base), {
      method: 'POST', redirect: 'error', headers,
      body: JSON.stringify({ ...data, base_info: { channel_version: version, bot_agent: 'WeixinBridge/0.1.0' } }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)])
    });
    if (!response.ok) { await response.body?.cancel(); throw Object.assign(new Error('ilink_http_error'),{httpStatus:response.status}); }
    const result = JSON.parse(await response.text(), (key, value, context) =>
      key === 'message_id' && typeof value === 'number' && messageId(context?.source)
        ? context.source : value);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid_ilink_response');
    if (result.errcode === -14 || result.ret === -14) throw new SessionExpired();
    return result;
  }
  async function notify(state, signal = new AbortController().signal) {
    const result = await post('msg/notify' + state, {}, signal, 4500);
    if ((result.ret ?? 0) !== 0 || (result.errcode ?? 0) !== 0) throw new Error('ilink_notify_failed');
  }
  return {
    notifyStart: signal => notify('start', signal),
    notifyStop: () => notify('stop'),
    async read(cursor, signal) {
      const response = await post('getupdates', { get_updates_buf: cursor }, signal, 45_000);
      if ((response.ret ?? 0) !== 0 || (response.errcode ?? 0) !== 0 ||
          (response.msgs !== undefined && !Array.isArray(response.msgs)) ||
          (response.get_updates_buf !== undefined && typeof response.get_updates_buf !== 'string')) {
        throw new Error('invalid_ilink_batch');
      }
      const messages = [];
      for (const wire of response.msgs ?? []) {
        if (wire?.message_type !== 1 || wire.group_id || wire.from_user_id !== credentials.userId ||
            !Array.isArray(wire.item_list)) continue;
        const body = wire.item_list.filter(item => item?.type === 1 && typeof item.text_item?.text === 'string')
          .map(item => item.text_item.text).join('\n');
        const attachments = wire.item_list.slice(0, 16).map(incomingAttachment).filter(Boolean);
        if (!body.trim() && !attachments.length) continue;
        const stable = messageId(wire.message_id) ? wire.message_id :
          typeof wire.client_id === 'string' && wire.client_id ? 'client:' + wire.client_id :
            Number.isSafeInteger(wire.seq) && wire.seq > 0 ? 'seq:' + wire.seq : undefined;
        messages.push({
          id: stable, peer: wire.from_user_id, text: body, attachments, token: wire.context_token ?? '',
          time: Number.isSafeInteger(wire.create_time_ms) && wire.create_time_ms >= 0 ? wire.create_time_ms : 0
        });
      }
      return { cursor: response.get_updates_buf ?? '', messages };
    },
    async send({ id, peer, token, body, attachment, onRejected }, signal = new AbortController().signal) {
      let item = { type: 1, text_item: { text: body } };
      if (attachment) {
        try {
          item = await uploadItem({ ...attachment, peer },
            args => post('getuploadurl', args, signal, 10000), request, signal);
        } catch (error) {
          if (error instanceof SessionExpired) return 'expired';
          if(!signal.aborted)onRejected?.('upload');
          return signal.aborted ? 'queued' : 'failed';
        }
      }
      if (signal.aborted) return 'queued';
      try {
        const result = await post('sendmessage', {
          msg: { from_user_id: '', to_user_id: peer, client_id: id, message_type: 2, message_state: 2,
            context_token: token, item_list: [item] }
        }, signal, 10_000);
        if ((typeof result.ret === 'number' && result.ret !== 0) ||
            (typeof result.errcode === 'number' && result.errcode !== 0)) {
          onRejected?.([result.ret, result.errcode].filter(Number.isSafeInteger).join('_'));
          return 'failed';
        }
        // A bare success code can hide a dropped send when no conversation context exists yet.
        return messageId(result.message_id) || (token && result.ret === 0) ? 'accepted' : 'unknown';
      } catch (error) {
        if (error instanceof SessionExpired) {onRejected?.('-14');return 'expired';}
        if(Number.isInteger(error.httpStatus))onRejected?.('HTTP_'+error.httpStatus);
        else if(error.name==='TimeoutError')onRejected?.('TIMEOUT');
        else if(typeof error.cause?.code==='string'&&!['EAI_AGAIN','ENOTFOUND','ENETUNREACH','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause.code))onRejected?.('unknown',error.cause.code);
        if(['EAI_AGAIN','ENOTFOUND','ENETUNREACH','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code)){
          onRejected?.('offline',error.cause.code);return 'failed';
        }
        throw error;
      }
    }
  };
}
