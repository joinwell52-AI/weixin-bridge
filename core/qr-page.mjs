import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js';
import errorLevels from 'qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js';

function image(value) {
  const qr = new QRCode(-1, errorLevels.M);
  qr.addData(value);
  qr.make();
  const cells = qr.modules.map(row => row.map(Number));
  const side = cells.length + 8;
  return `<canvas id="qr" width="${side * 10}" height="${side * 10}" aria-label="微信绑定二维码"></canvas>
<script>
const cells = ${JSON.stringify(cells)};
const canvas = document.getElementById('qr');
const ctx = canvas.getContext('2d');
ctx.fillStyle = 'white';
ctx.fillRect(0, 0, canvas.width, canvas.height);
ctx.fillStyle = 'black';
cells.forEach((row, y) => row.forEach((dark, x) => {
  if (dark) ctx.fillRect((x + 4) * 10, (y + 4) * 10, 10, 10);
}));
</script>`;
}

export async function openQrPage() {
  const path = '/scan/' + randomUUID();
  let current;
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== path || req.headers.host !== '127.0.0.1:' + server.address().port) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'referrer-policy': 'no-referrer'
    }).end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="8"><title>微信桥 · 手机扫码</title>
<style>
body{min-height:100vh;margin:0;display:grid;place-items:center;background:#eff5f1;color:#15261c;font:16px system-ui,sans-serif}
main{box-sizing:border-box;width:min(94vw,530px);padding:28px;border-radius:20px;background:white;text-align:center}
h1{font-size:26px;margin:0 0 8px}
p{line-height:1.55;margin:10px 0}
canvas{display:block;width:min(100%,410px);height:auto;margin:0 auto;image-rendering:pixelated}
</style>
<main><h1>微信桥 · 手机扫码</h1>
<p>用手机微信扫一扫，扫描并在手机上确认绑定。</p>
${current ?? '<p role="status">等待微信生成二维码…</p>'}
<p>若手机提示配对码，请在启动微信桥的终端输入。</p></main></html>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port + path,
    setCode(value) { current = image(value); },
    close: () => new Promise(done => server.close(done))
  };
}
