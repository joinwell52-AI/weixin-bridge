import { WeChatBot } from '@wechatbot/wechatbot';
import { RequestError } from './channel.mjs';

export function createBindingBot(storage) {
  const bot = new WeChatBot({ storage, logLevel: 'silent', botAgent: 'WeixinBridge/0.1.0' });
  // The pinned SDK uses its 15 s GET default even for the long QR status poll.
  const request = bot.http.request.bind(bot.http);
  bot.http.request = options => {
    const polling = options.method === 'GET' && new URL(options.url).pathname === '/ilink/bot/get_qrcode_status';
    return request(polling ? { ...options, timeoutMs: 45_000 } : options);
  };
  return bot;
}

export function bindingFailure(error) {
  if (error instanceof RequestError) return error;
  if (/no local credentials/i.test(error.message)) return new RequestError('qr_binding_exists');
  if (/QR code expired/i.test(error.message)) return new RequestError('qr_expired');
  if (['TimeoutError', 'AbortError', 'TransportError'].includes(error.name)) {
    return new RequestError('qr_network_unavailable');
  }
  return new RequestError('qr_binding_failed');
}
