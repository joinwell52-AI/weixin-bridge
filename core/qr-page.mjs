import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js';
import errorLevels from 'qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js';

import { defaultLanguage, localize } from './language.mjs';

const channelVerification = {
  zh: '微信扫码授权成功。请在手机微信里发送「你好」，验证消息收发。',
  en: 'WeChat authorization succeeded. Send “Hello” in WeChat to verify messaging.'
};

const chineseLabels = {
  pending: '等待微信生成二维码…',
  ready: '请用手机微信扫一扫，扫码后在手机确认。',
  scanned: '已扫码，等待你在手机微信上确认。',
  verification: '请在启动微信桥的终端输入手机显示的配对码。',
  browser_verification: '请输入手机微信显示的配对码。',
  verification_submitted: '配对码已提交，等待微信确认。',
  refreshing: '二维码已过期，正在获取新码…',
  bound: '微信扫码授权成功。启动微信桥后，请在手机微信里发送「你好」，验证消息收发。',
  welcome_sending: '微信绑定成功，正在主动发送欢迎语…',
  connecting: '微信已确认授权，正在启动收发服务…',
  connecting_welcome: '微信桥已上线，正在主动发送欢迎语…',
  connected_waiting_for_message: '微信已连接。请在手机微信里发「你好」，小桥会回复欢迎语并询问怎么称呼你。',
  connected_welcome_accepted: channelVerification.zh,
  connected_welcome_unconfirmed: channelVerification.zh,
  bound_connection_unavailable: '微信已确认授权，微信桥暂未上线。请返回宿主查看微信桥状态。',
  bound_welcome_accepted: channelVerification.zh,
  bound_welcome_unconfirmed: channelVerification.zh,
  qr_expired: '二维码已过期，请重新启动扫码绑定。',
  qr_binding_exists: '微信提示已有绑定。请先核对现有连接，再决定是否更换。',
  binding_account_mismatch: '请用原先绑定的微信扫码。现有绑定仍保留。',
  qr_network_unavailable: '暂时无法取得微信的确认回执，请检查网络后重新绑定。',
  qr_binding_failed: '微信暂未完成绑定，请返回宿主重试。'
};

const englishLabels = {
  pending: 'Waiting for WeChat to generate the QR code…',
  ready: 'Scan this code in WeChat and confirm on your phone.',
  scanned: 'Code scanned. Confirm the connection in WeChat.',
  verification: 'Enter the pairing code from your phone in the terminal where you started Weixin Bridge.',
  browser_verification: 'Enter the pairing code displayed in WeChat on your phone.',
  verification_submitted: 'Pairing code submitted. Waiting for WeChat confirmation.',
  refreshing: 'QR code expired. Getting a new code…',
  bound: 'WeChat authorization succeeded. Start Weixin Bridge, then send “Hello” in WeChat to verify messaging.',
  welcome_sending: 'WeChat is connected. Sending the welcome message…',
  connecting: 'WeChat confirmed authorization. Starting Weixin Bridge…',
  connecting_welcome: 'Weixin Bridge is online. Sending the welcome message…',
  connected_waiting_for_message: 'WeChat is connected. Send “Hello” from your phone. Xiaoqiao will welcome you and ask what to call you.',
  connected_welcome_accepted: channelVerification.en,
  connected_welcome_unconfirmed: channelVerification.en,
  bound_connection_unavailable: 'WeChat confirmed authorization. Check the Weixin Bridge status in your host.',
  bound_welcome_accepted: channelVerification.en,
  bound_welcome_unconfirmed: channelVerification.en,
  qr_expired: 'The QR code expired. Start a new connection attempt.',
  qr_binding_exists: 'WeChat reports an existing connection. Check that connection before replacing it.',
  binding_account_mismatch: 'Scan using the previously connected WeChat account. The existing binding is preserved.',
  qr_network_unavailable: 'WeChat confirmation is unavailable. Check your network and try again.',
  qr_binding_failed: 'WeChat did not confirm the connection. Return to your host to retry.'
};

const pairedStatuses = ['connected_waiting_for_message', 'connected_welcome_accepted', 'connected_welcome_unconfirmed',
  'bound_welcome_accepted', 'bound_welcome_unconfirmed'];

function qrCells(value) {
  const qr = new QRCode(-1, errorLevels.M);
  qr.addData(value);
  qr.make();
  return qr.modules.map(row => row.map(Number));
}

function render(current, language, autoWorkspace, hostName, mode) {
  const labels = localize(language, chineseLabels, englishLabels);
  const title = localize(language, '微信桥 · 手机扫码', 'Weixin Bridge · Scan with WeChat');
  const hostLabel = localize(language, '发起宿主', 'Initiating host');
  const routeHint = mode !== 'current_chat' ? localize(language, '要自动回复，请在宿主中连接一条支持续聊的对话线路。',
    'For automatic replies, connect a conversation route that supports session continuation.') : localize(language, '扫码后请在微信发送「你好」，再回到发起聊天确认线路登记与监听状态。',
    'After scanning, send Hello in WeChat. Check route registration and listener status in the initiating chat.');
  const pairingMode = mode === 'current_chat' ? localize(language, '当前聊天线路', 'Current chat') :
    mode === 'cli_session' ? localize(language, '独立 CLI 会话自动续聊', 'Automatic replies through a standalone CLI session') : '';
  const host = typeof hostName === 'string' && /^[\p{L}\p{M}\p{N} ._·()+-]{1,80}$/u.test(hostName.trim())
    ? hostName.trim() : localize(language, '本机启动', 'Started locally');
  const qrLabel = localize(language, '微信绑定二维码', 'WeChat connection QR code');
  const closed = localize(language, '扫码页已关闭。可在宿主里查看连接状态。', 'The scan page closed. Check the connection status in your host.');
  const pinLabel = localize(language, '微信配对码', 'WeChat pairing code');
  const confirmLabel = localize(language, '确认配对', 'Confirm pairing');
  const pinError = localize(language, '配对码未提交，请检查后重试。', 'The code was not submitted. Check it and try again.');
  const pagesTitle = localize(language, '在手机打开工作台', 'Open your workspace on your phone');
  const pagesHint = autoWorkspace ? localize(language,
    '发来第一条微信消息后，微信桥会自动启用模式 0（免费临时公网转发），并把工作台链接发回这个微信会话。首次可能要下载转发组件并等待连接，请稍等。',
    'After your first WeChat message, Weixin Bridge starts the free temporary relay (mode 0) and sends the workspace link to the same chat. On first use, downloading the relay component and connecting may take a while.') : localize(language,
    '手机打开工作台、表单或文件链接时才需要公网转发。请先按说明配置转发，开通后在原微信会话发「工作台」。',
    'Set up a public relay when you want to open workspace, form, or file links on your phone. After setup, send “Open workspace” in the same WeChat chat.');
  const pagesNote = localize(language,
    '手机打开工作台、表单、图片预览或文件下载链接需要转发。默认使用免费的临时转发，首次开通和打开链接可能较慢。有服务器和域名时，可自建转发。普通微信聊天无需转发。',
    'Opening workspace, form, image preview, or file download links on your phone requires a relay. The default temporary relay is free and may be slow to start or load. You can host your own relay if you have a server and domain. Regular WeChat chat works without a relay.');
  const pagesLink = localize(language, '查看转发设置', 'View relay setup');
  const pagesGuide = localize(language, 'README.md#即页与手机访问', 'README.en.md#connect-instant-page');
  return `<!doctype html><html lang="${language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body{min-height:100vh;margin:0;display:grid;place-items:center;background:#eff5f1;color:#15261c;font:16px system-ui,sans-serif}
main{box-sizing:border-box;width:min(94vw,530px);padding:28px;border-radius:20px;background:white;text-align:center}
h1{font-size:26px;margin:0 0 8px}
p{line-height:1.55;margin:10px 0}
canvas{display:block;width:min(100%,410px);height:auto;margin:0 auto;image-rendering:pixelated}
canvas[hidden]{display:none}
form{margin-top:18px} label{display:block;margin-bottom:8px} input,button{font:inherit;padding:10px}
input{width:8em;border:1px solid #9ab4a5;border-radius:6px} button{margin-left:8px;color:white;background:#176641;border:0;border-radius:6px}
#pages{margin-top:20px;padding:16px 18px;border:1px solid #d4e4d9;border-radius:12px;background:#f5faf7;text-align:left}
#pages h2{margin:0;font-size:16px}#pages p{margin:6px 0;font-size:14px}#pages a{color:#176641;font-weight:650}
</style>
<main><h1>${title}</h1>
<p id="pairing-host">${hostLabel} · <strong>${host}</strong></p>
${pairingMode ? `<p id="pairing-mode">${pairingMode}</p>` : ''}
<p id="status" role="status">${labels[current.status]}</p>
${mode !== 'cli_session' ? `<p>${routeHint}</p>` : ''}
<canvas id="qr" role="img" aria-label="${qrLabel}" hidden></canvas>
<form id="pair" hidden autocomplete="off">
  <label for="pin">${pinLabel}</label>
  <input id="pin" type="text" inputmode="numeric" pattern="[0-9]{1,12}" maxlength="12" required>
  <button type="submit">${confirmLabel}</button>
</form>
<section id="pages" aria-labelledby="pages-title"${pairedStatuses.includes(current.status) ? '' : ' hidden'}>
  <h2 id="pages-title">${pagesTitle}</h2>
  <p>${pagesHint}</p>
  <p>${pagesNote}</p>
  <a href="https://github.com/joinwell52-AI/weixin-bridge/blob/main/${pagesGuide}" target="_blank" rel="noopener noreferrer">${pagesLink}</a>
</section>
</main>
<script>
const labels = ${JSON.stringify(labels)};
const pairedStatuses = ${JSON.stringify(pairedStatuses)};
const canvas = document.getElementById('qr');
const status = document.getElementById('status');
const form = document.getElementById('pair');
const pin = document.getElementById('pin');
const pages = document.getElementById('pages');
form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const reply = await fetch(location.pathname + '/verify', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pin.value.trim() }) });
    if (!reply.ok) throw new Error('verification_unavailable');
    form.hidden = true;
    status.textContent = labels.verification_submitted;
  } catch {
    status.textContent = ${JSON.stringify(pinError)};
  } finally {
    pin.value = '';
    button.disabled = false;
  }
});
let painted = -1;
function show(value) {
  status.textContent = labels[value.status];
  form.hidden = value.status !== 'browser_verification';
  canvas.hidden = !value.code;
  pages.hidden = !pairedStatuses.includes(value.status);
  if (value.code && painted !== value.generation) {
    const side = (value.code.length + 8) * 10;
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, side, side);
    ctx.fillStyle = 'black';
    value.code.forEach((row, y) => row.forEach((dark, x) => {
      if (dark) ctx.fillRect((x + 4) * 10, (y + 4) * 10, 10, 10);
    }));
    painted = value.generation;
  }
  if (['pending', 'ready', 'scanned', 'verification', 'browser_verification', 'verification_submitted', 'refreshing', 'welcome_sending', 'connecting', 'connecting_welcome']
    .includes(value.status)) setTimeout(refresh, 750);
}
async function refresh() {
  try {
    const reply = await fetch(location.pathname + '/state', { cache: 'no-store' });
    if (!reply.ok) throw new Error('state_unavailable');
    show(await reply.json());
  } catch {
    canvas.hidden = true;
    form.hidden = true;
    status.textContent = ${JSON.stringify(closed)};
  }
}
show(${JSON.stringify(current)});
</script></html>`;
}

export async function openQrPage(language = defaultLanguage, { autoWorkspace = false, hostName, mode } = {}) {
  const path = '/scan/' + randomUUID();
  const statePath = path + '/state';
  const verifyPath = path + '/verify';
  const privateHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
  let current = { status: 'pending', code: null, generation: 0 };
  let verification;
  const setStatus = status => {
    const code = ['ready', 'scanned'].includes(status) ? current.code : null;
    current = { ...current, status: Object.hasOwn(chineseLabels, status) ? status : 'qr_binding_failed', code };
  };
  async function acceptCode(req, res) {
    if (req.headers.origin !== 'http://' + req.headers.host || req.headers['content-type'] !== 'application/json') {
      return res.writeHead(403, privateHeaders).end();
    }
    const pending = verification;
    if (!pending) return res.writeHead(409, privateHeaders).end();
    try {
      let body = '', bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 64) return res.writeHead(413, privateHeaders).end();
        body += chunk.toString();
      }
      const { code } = JSON.parse(body);
      if (typeof code !== 'string' || !/^[0-9]{1,12}$/u.test(code)) return res.writeHead(400, privateHeaders).end();
      if (pending !== verification) return res.writeHead(409, privateHeaders).end();
      setStatus('verification_submitted');
      pending.finish(code);
      return res.writeHead(204, privateHeaders).end();
    } catch { return res.writeHead(400, privateHeaders).end(); }
  }
  let expectedHost = '';
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
    if (!expectedHost) {
      res.writeHead(503).end();
      return;
    }
    if (req.headers.host === expectedHost && req.url === verifyPath && req.method === 'POST') {
      return acceptCode(req, res);
    }
    if (req.method !== 'GET' || (req.url !== path && req.url !== statePath) ||
        req.headers.host !== expectedHost) {
      res.writeHead(404).end();
      return;
    }
    if (req.url === statePath) {
      res.writeHead(200, { ...privateHeaders, 'content-type': 'application/json' }).end(JSON.stringify(current));
      return;
    }
    res.writeHead(200, {
      ...privateHeaders,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
    }).end(render(current, localize(language, 'zh-CN', 'en'), autoWorkspace, hostName, mode));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  expectedHost = '127.0.0.1:' + server.address().port;
  let closed = false;
  return {
    url: 'http://' + expectedHost + path,
    setCode(value) {
      current = { status: 'ready', code: qrCells(value), generation: current.generation + 1 };
    },
    setStatus,
    requestCode() {
      if (verification) return verification.promise;
      setStatus('browser_verification');
      const { promise, resolve } = Promise.withResolvers();
      const timer = setTimeout(() => verification?.finish(''), 120_000);
      verification = { promise, finish(code) {
        clearTimeout(timer);
        verification = undefined;
        resolve(code);
      } };
      return promise;
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      verification?.finish('');
      server.closeIdleConnections?.();
      return new Promise(done => server.close(() => done()));
    }
  };
}
