import { closeSync, mkdirSync, openSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';

export const responseText = '已收到接入测试，微信文字往返成功。';

export function registerProbe(bot, onSent) {
  let attempted = false;
  bot.onMessage(async (message) => {
    if (attempted || message.type !== 'text' || message.text !== '接入测试' ||
        message.quotedMessage || message.raw?.item_list?.length !== 1) return;
    attempted = true;
    await bot.reply(message, responseText);
    onSent();
  });
}

async function askForPin(retry) {
  process.stdout.write(retry ? '请重新输入手机显示的配对码（输入隐藏）：' : '请输入手机显示的配对码（输入隐藏）：');
  const muted = new Writable({ write(_chunk, _encoding, next) { next(); } });
  const reader = createInterface({ input: process.stdin, output: muted, terminal: true });
  reader.on('SIGINT', () => process.exit(130));
  try { return (await reader.question('')).trim(); }
  finally { reader.close(); process.stdout.write('\n'); }
}

async function main() {
  if (!process.argv.slice(2).includes('--scan')) {
    console.log('需要真机测试时，在本机交互终端运行 node probe.mjs --scan');
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('请在本机交互终端扫码，关闭输入输出重定向后重试。');
    process.exitCode = 2;
    return;
  }
  const { WeChatBot } = await import('@wechatbot/wechatbot');
  const { default: qr } = await import('qrcode-terminal');
  const storageDir = join(process.env.LOCALAPPDATA || homedir(), 'CodeFlowMu-Weixin-Probe');
  mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  const lock = join(storageDir, 'probe.lock');
  try { closeSync(openSync(lock, 'wx', 0o600)); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    console.error('探针已运行或上次异常退出。请先核对进程，再按说明处理占用标记。');
    process.exitCode = 2;
    return;
  }
  process.once('exit', () => { try { unlinkSync(lock); } catch { /* May already be removed. */ } });
  const bot = new WeChatBot({ storage: 'file', storageDir, logLevel: 'silent' });
  const end = (code, message) => {
    console.log(message);
    bot.stop();
    process.exit(code);
  };
  process.once('SIGINT', () => end(130, '测试已取消。'));
  process.once('SIGTERM', () => end(143, '测试已取消。'));
  const deadline = setTimeout(() => end(2, '五分钟内未完成本次测试。'), 300_000);
  try {
    await bot.login({ callbacks: {
      onQrUrl: url => {
        console.log('用测试微信扫描下方二维码。');
        qr.generate(url, { small: true });
      },
      onScanned: () => console.log('已扫码，请在微信里完成确认。'),
      onVerifyCode: askForPin,
      onExpired: () => console.log('二维码已过期，正在换码。')
    } });
    bot.on('session:expired', () => end(2, '测试授权已过期，请重新配对。'));
    bot.on('error', () => end(2, '收发遇到错误，投递状态未确认，请查看手机。'));
    registerProbe(bot, () => {
      console.log('发送接口已返回，请在手机确认固定回复；看到后即完成本次验收。');
      bot.stop();
    });
    console.log('请在绑定的微信会话中单独发送四个字：接入测试');
    await bot.start();
  } finally {
    clearTimeout(deadline);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => {
    console.error('测试未完成。请核对依赖、网络、扫码授权和本机凭据目录。');
    process.exitCode = 2;
  });
}
