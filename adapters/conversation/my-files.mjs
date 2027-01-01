import { htmlType,previewPolicy } from './offline-article.mjs';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, createReadStream, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { link, open as openFile, unlink } from 'node:fs/promises';
import { extname, isAbsolute, join, relative } from 'node:path';
import { localize } from '../../core/language.mjs';
import { RequestError } from '../../core/channel.mjs';
import { imageSuffix, mediaLimit, validFileName } from '../../core/media.mjs';

const route = /^\/w\/[a-f0-9-]{36}\/(?<route>form|records\/(?<id>[a-f0-9-]{36}))(?:\?(?<download>download=1))?$/u;
const recordId = /^[a-f0-9-]{36}$/u;
const credential = /(?:^|;\s*)wxbr_files=([a-f0-9]{64})(?:\.([a-f0-9]{64}))?(?:;|$)/u;
const deviceCredential = /(?:^|;\s*)wxbr_workbench=([a-f0-9]{64})\.([a-f0-9]{64})(?:;|$)/u;
const pendingCredential = /(?:^|;\s*)wxbr_workbench_pending=([a-f0-9]{64})(?:;|$)/u;
const formContentType = 'application/x-www-form-urlencoded';
import {defaultLoginDays} from '../../core/personal-apps.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
const numberOfFiles = 200;
const MiB = 1024 * 1024;
const blockSize = 64 * 1024;
export const filesTransferTimeout = 2 * 60 * 60 * 1000;
const filesIdleTimeout = 60_000;

export function resolveFileLimits(config = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('invalid_form_file_limits');
  const { maxFileMiB = 1024, quotaMiB = 5120 } = config;
  if (!Number.isInteger(maxFileMiB) || maxFileMiB < 1 || maxFileMiB > 1024 ||
      !Number.isInteger(quotaMiB) || quotaMiB < maxFileMiB || quotaMiB > 1024 * 1024) {
    throw new Error('invalid_form_file_limits');
  }
  return { maxFileMiB, quotaMiB };
}
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const visibleName = name => validFileName(name) && !name.startsWith('.') && name.isWellFormed();
function availableName(folder, original) {
  const extension = extname(original);
  const stem = original.slice(0, original.length - extension.length);
  for (let n = 0; n <= numberOfFiles; n++) {
    const suffix = '-' + n + extension;
    const name = n === 0 ? original : stem.slice(0, Math.max(0, 120 - suffix.length)).replace(/[\uD800-\uDBFF]$/u, '') + suffix;
    if (!visibleName(name)) break;
    if (!lstatSync(join(folder, name), { throwIfNoEntry: false })) return name;
  }
  throw new RequestError('file_name_conflict');
}

function modifiedTime(date) {
  const pad = n => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

const typeByImage = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const textExtensions = new Set(['.txt', '.md', '.markdown', '.csv']);
const previewExtensions = new Set([...Object.keys(typeByImage), '.jpeg', '.pdf', '.html', '.htm', ...textExtensions]);

const uploadScript = `
const form = document.getElementById('upload');
const picker = form.elements.file;
const upload = form.querySelector('button');
const queue = document.getElementById('queue');
const status = document.getElementById('status');
let files = [];
let busy = false;

picker.addEventListener('change', () => {
  queue.replaceChildren();
  status.textContent = '';
  files = Array.from(picker.files, file => {
    const row = document.createElement('li');
    const label = document.createElement('label');
    const name = document.createElement('input');
    const message = document.createElement('small');
    label.textContent = form.dataset.filename + ' · ' + file.name;
    name.type = 'text';
    name.value = file.name;
    name.maxLength = 120;
    name.required = true;
    label.append(name);
    row.append(label, message);
    queue.append(row);
    return { file, name, message, saved: false };
  });
  upload.disabled = !files.length;
});

async function write(url, name, body, record) {
  const result = await fetch(url, {
    method: 'POST', redirect: 'error', body,
    headers: { 'X-WXBR-File': encodeURIComponent(name), 'X-WXBR-CSRF': form.dataset.csrf,
      ...(body && { 'Content-Type': 'application/octet-stream' }), ...(record && { 'X-WXBR-Record': record }) }
  });
  if (body && result.ok) return { name: await result.text() };
  return result.ok ? '' : await result.text() || (body ? form.dataset.failed : form.dataset.renameFailed);
}

async function refresh() {
  const result = await fetch(form.action, { redirect: 'error' });
  if (!result.ok) return;
  const html = new DOMParser().parseFromString(await result.text(), 'text/html');
  const records = html.getElementById('records');
  if (records) document.getElementById('records').replaceWith(records);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const pending = files.filter(item => !item.saved);
  if (!pending.length || busy) return;
  busy = picker.disabled = upload.disabled = true;
  pending.forEach(item => { item.name.disabled = true; });
  let succeeded = 0;
  for (const [index, item] of pending.entries()) {
    status.textContent = form.dataset.working + ' ' + (index + 1) + '/' + pending.length;
    item.message.textContent = '';
    try {
      const error = await write(form.action, item.name.value, item.file);
      if (typeof error === 'string') item.message.textContent = error;
      else {
        item.name.value = error.name;
        succeeded++;
        item.saved = true;
        item.message.textContent = form.dataset.uploaded;
      }
    } catch { item.message.textContent = form.dataset.failed; }
    item.name.disabled = item.saved;
  }
  status.textContent = form.dataset.result.replace('{saved}', succeeded).replace('{failed}', pending.length - succeeded);
  if (succeeded) await refresh().catch(() => {});
  busy = picker.disabled = false;
  upload.disabled = files.every(item => item.saved);
});

document.addEventListener('submit', async event => {
  const rename = event.target;
  if (!rename.matches('.rename')) return;
  event.preventDefault();
  const message = rename.querySelector('[role="status"]');
  if (busy) { message.textContent = form.dataset.busy; return; }
  const button = rename.querySelector('button');
  busy = button.disabled = true;
  message.textContent = '';
  try {
    const error = await write(rename.action, rename.elements.name.value, undefined, rename.dataset.record);
    if (error) message.textContent = error;
    else {
      message.textContent = form.dataset.renamed;
      await refresh().catch(() => {});
      status.textContent = form.dataset.renamed;
    }
  } catch { message.textContent = form.dataset.renameFailed; }
  finally { busy = button.disabled = false; }
});`;
const scriptHash = createHash('sha256').update(uploadScript).digest('base64');
const style = 'body{margin:0;background:#eef4f1;color:#162c20;font:16px system-ui,sans-serif}main{max-width:38rem;margin:auto;padding:1.3rem}' +
  'header{margin:1rem 0}h1{margin:0;font-size:1.8rem}p{line-height:1.5}section,li{background:#fff;border:1px solid #dce7e0;border-radius:.8rem;padding:1rem}' +
  '.workspace-back{display:inline-flex;align-items:center;padding:.6rem .9rem;border-radius:.7rem;background:white;border:1px solid #c3dbd1;text-decoration:none;font-weight:600}' +
  'form{display:grid;gap:.8rem}input{min-width:0}button{justify-self:start;background:#176246;color:white;border:0;border-radius:.5rem;padding:.65rem 1rem;font:inherit}' +
  'button:disabled{opacity:.6}ul{list-style:none;padding:0;display:grid;gap:.6rem}ul:empty{display:none}li{overflow-wrap:anywhere}li p{margin:.35rem 0 0}a{color:#135f46;margin-inline-end:1rem}small{color:#3f5a4c}' +
  'details{margin-top:.7rem}summary{cursor:pointer;color:#135f46}label input[type=text]{display:block;margin:.45rem 0;width:100%;box-sizing:border-box;padding:.5rem;font:inherit;border:1px solid #a3b8ac;border-radius:.4rem}';

function suppliedFileName(req) {
  try { return decodeURIComponent(req.headers['x-wxbr-file'] ?? ''); }
  catch { return undefined; }
}

function sameFile(info, identity) {
  return info?.isFile() && String(info.dev) === identity.device && String(info.ino) === identity.inode;
}

const fileStat = path => lstatSync(path, { throwIfNoEntry: false, bigint: true });

function safeFolder(root, key) {
  if (!root || !/^[a-f0-9]{64}$/u.test(key ?? '')) throw new Error('files_unavailable');
  if (!lstatSync(root).isDirectory() || relative(root, realpathSync(root))) throw new Error('files_unavailable');
  const folder = join(root, key);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory() || relative(folder, realpathSync(folder))) throw new Error('files_unavailable');
  return folder;
}

function fileId(name) {
  const id = hash(name).slice(0, 32);
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}

function listedFiles(folder, namespace) {
  const files = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !visibleName(entry.name)) continue;
    const info = lstatSync(join(folder, entry.name), { throwIfNoEntry: false });
    if (info?.isFile() && info.nlink === 1) {
      files.push({ name: entry.name, info, id: fileId(JSON.stringify([namespace, entry.name])) });
    }
  }
  return files;
}

function previewType(fd, extension) {
  if (!previewExtensions.has(extension)) return;
  if (extension==='.html'||extension==='.htm') return htmlType;
  if (textExtensions.has(extension)) return 'text/plain; charset=utf-8';
  const header = Buffer.alloc(16);
  readSync(fd, header, 0, header.length, 0);
  const image = imageSuffix(header);
  if (image === extension || (extension === '.jpeg' && image === '.jpg')) return typeByImage[image];
  if (extension === '.pdf' && header.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
}

function openListedFile(folder, file, maxFile) {
  const path = join(folder, file.name);
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.dev !== file.info.dev || info.ino !== file.info.ino ||
        info.size > maxFile || relative(path, realpathSync(path))) throw new Error('files_unavailable');
    return { path, fd, info };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function canPreview(folder, file, maxFile) {
  const extension = extname(file.name).toLowerCase();
  if (!previewExtensions.has(extension)) return false;
  let fd;
  try {
    ({ fd } = openListedFile(folder, file, maxFile));
    if (/[.]html?$/iu.test(file.name) && fstatSync(fd).size>mediaLimit) return false;
    return Boolean(previewType(fd, extension));
  } catch {
    return false;
  } finally { if (fd !== undefined) closeSync(fd); }
}

function readRange(value, size) {
  if (value === undefined) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const first = Number(match[1]), last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  if (!match[1]) return last ? { start: Math.max(0, size - last), end: size - 1 } : null;
  const end = match[2] ? Math.min(last, size - 1) : size - 1;
  return first <= end ? { start: first, end } : null;
}

function readableFile(req, res, folder, file, download, headers, maxFile) {
  let fd;
  try {
    const opened = openListedFile(folder, file, maxFile);
    const { path, info } = opened;
    fd = opened.fd;
    // Preview one immutable snapshot so the policy cannot be reused on a different byte range.
    if (!download && /[.]html?$/iu.test(file.name)) {
      if(info.size>mediaLimit) return res.writeHead(413,headers).end();
      const bytes=Buffer.alloc(info.size);
      for(let pos=0;pos<bytes.length;){
        const n=readSync(fd,bytes,pos,bytes.length-pos,pos);
        if(!n)throw Error('file_changed');
        pos+=n;
      }
      res.writeHead(200,{...headers,'content-type':htmlType,'content-disposition':'inline',
        'content-length':bytes.length,'content-security-policy':previewPolicy(bytes),
        'referrer-policy':'no-referrer','x-content-type-options':'nosniff','cache-control':'no-store'});
      return res.end(req.method==='HEAD'?undefined:bytes);
    }
    const etag = '"' + hash(JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs])).slice(0, 32) + '"';
    const requested = req.headers['if-range'] && req.headers['if-range'] !== etag ? undefined : req.headers.range;
    const range = readRange(requested, info.size);
    if (!range) return res.writeHead(416, { ...headers, 'accept-ranges': 'bytes', 'content-range': 'bytes */' + info.size }).end();
    const partial = requested !== undefined;
    const mime = download ? undefined : previewType(fd, extname(file.name).toLowerCase());
    const name = encodeURIComponent(file.name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
    res.setTimeout(filesIdleTimeout, () => res.destroy());
    res.writeHead(partial ? 206 : 200, { ...headers, 'content-type': mime ?? 'application/octet-stream',
      etag, 'accept-ranges': 'bytes', ...(partial && { 'content-range': 'bytes ' + range.start + '-' + range.end + '/' + info.size }),
      'content-disposition': (mime ? 'inline' : 'attachment') + "; filename*=UTF-8''" + name,
      'content-length': range.end - range.start + 1, 'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'" });
    if (req.method === 'HEAD' || info.size === 0) return res.end();
    const stream = createReadStream(path, { fd, ...range, highWaterMark: blockSize });
    fd = undefined;
    stream.on('error', () => res.destroy());
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  } catch {
    if (res.headersSent) res.destroy();
    else res.writeHead(404, headers).end();
  } finally { if (fd !== undefined) closeSync(fd); }
}

async function readDownloadedAttachment(path, size) {
  const invalid = () => new RequestError('attachment_download_failed');
  if (typeof path !== 'string' || !isAbsolute(path)) throw invalid();
  let file;
  try {
    if (relative(path, realpathSync(path))) throw invalid();
    file = await openFile(path, 'r');
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size !== size) throw invalid();
    const data = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(data, offset, size - offset, offset);
      if (!bytesRead) throw invalid();
      offset += bytesRead;
    }
    return data;
  } catch {
    throw invalid();
  } finally { await file?.close(); }
}

export function createMyFiles({ reviewDetail, root, byAccount, getShare, putShare, active, grantedFolders, language, headers,
  fileLimits, secret, getArchive, putArchive, getRename, putRename }) {
  const t = (chinese, english) => localize(language, chinese, english);
  const { maxFileMiB, quotaMiB } = resolveFileLimits(fileLimits);
  const maxFile = maxFileMiB * MiB, quota = quotaMiB * MiB;
  const maxLabel = maxFileMiB === 1024 ? '1 GiB' : maxFileMiB + ' MiB';
  const uploads = new Set();
  const title = t('我的文件', 'My files');
  const safeHeaders = { ...headers, 'x-content-type-options': 'nosniff' };
  const text = (res, status, message) => res.writeHead(status, {
    ...safeHeaders, 'content-type': 'text/plain; charset=utf-8'
  }).end(message);
  const denied = res => text(res, 403, t('请在原微信会话里重新获取「我的文件」链接。', 'Request a fresh My files link in the original WeChat chat.'));
  const base = share => '/w/' + share.libraryId;
  const csrf = (token, session = '') => createHmac('sha256', secret)
    .update(JSON.stringify(['my-files-csrf', token, session])).digest('hex');
  const validCsrf = (provided, expected) => typeof provided === 'string' && /^[a-f0-9]{64}$/u.test(provided) &&
    timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
  const scopedCookie = (name, path, value, expiresAt) => name + '=' + value + '; Path=' + path +
    '; Max-Age=' + Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) + '; Secure; HttpOnly; SameSite=Lax';
  const cookie = (share, value) => scopedCookie('wxbr_files', base(share), value, share.workbenchUntil ?? share.expiresAt);
  const deviceCookie = (value, expiresAt) => scopedCookie('wxbr_workbench', '/workbench', value, expiresAt);
  const pendingCookie = (value, expiresAt) => scopedCookie('wxbr_workbench_pending', '/workbench/profile', value, expiresAt);
  const remembered = share => share?.workbenchUntil > Date.now() && active({ ...share, expiresAt: share.workbenchUntil });
  const authenticated = (share, session) => Boolean(share?.sessionHash && session &&
    timingSafeEqual(Buffer.from(share.sessionHash, 'hex'), Buffer.from(hash(session), 'hex')));
  const redirect = (res, location, cookies) => res.writeHead(303, {
    ...safeHeaders, location, ...(cookies && { 'set-cookie': cookies })
  }).end();

  function duration(share) {
    return byAccount.get(share.account)?.loginDays?.(share.epoch) ?? defaultLoginDays;
  }
  function rememberLabel(share) {
    const n = duration(share);
    return t('授权此浏览器使用工作台（'+n+' 天，访问自动续期）','Authorize this browser ('+n+' days, renewed on each visit)');
  }
  function rememberCookies(token, session, share) {
    const workbenchUntil = Date.now() + duration(share) * 86400000;
    const updated = { ...share, workbenchUntil };
    const value = token + '.' + session;
    putShare(token, updated);
    return [cookie(updated, value), deviceCookie(value, workbenchUntil)];
  }

  function openWorkbenchEntry(req, res, token, share) {
    if (req.method !== 'GET' || !active(share) || share.sessionHash) return redirect(res, share.notices?'/workbench#notices-heading':'/workbench');
    return redirect(res, share.notices?'/workbench#wechat-notices':'/workbench#wechat', pendingCookie(token, share.expiresAt));
  }

  function connectWorkbench(req, res) {
    const token = pendingCredential.exec(req.headers.cookie ?? '')?.[1];
    const share = token && getShare(token);
    const clearPending = pendingCookie('', 0);
    if (!share?.workbenchEntry || !active(share) || share.sessionHash || !root ||
        !byAccount.get(share.account)?.libraryKey?.(share.epoch)) {
      return res.writeHead(401, { ...safeHeaders, 'set-cookie': clearPending }).end();
    }
    if (req.headers.origin !== share.origin) return denied(res);
    const session = randomBytes(32).toString('hex');
    const cookies = rememberCookies(token, session, { ...share, sessionHash: hash(session) });
    return res.writeHead(204, { ...safeHeaders, 'set-cookie': [...cookies, clearPending] }).end();
  }

  async function workbench(req, res, path) {
    if (path === '/workbench/profile' && req.method === 'POST' && req.headers['x-wxbr-connect'] === '1') {
      return connectWorkbench(req, res);
    }
    const auth = deviceCredential.exec(req.headers.cookie ?? '');
    const share = auth && getShare(auth[1]);
    const binding = share && byAccount.get(share.account);
    const connected = remembered(share) && authenticated(share, auth[2]) &&
      root && binding?.libraryKey?.(share.epoch);
    const json = (status, body) => res.writeHead(status, {
      ...safeHeaders, 'content-type': 'application/json; charset=utf-8'
    }).end(JSON.stringify(body));
    if (path === '/workbench/files') {
      if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { ...safeHeaders, allow: 'GET, HEAD' }).end();
      if (!connected) return redirect(res, '/workbench');
      return redirect(res, base(share) + '/form', req.method==='GET' ? rememberCookies(auth[1],auth[2],share) : cookie(share,auth[1]+'.'+auth[2]));
    }
    const key=/^\/workbench\/profile\?approval=(pending|history-[a-f0-9-]{36}|[0-9a-f]{48})$/.exec(req.url)?.[1];
    if(key){
      const send=(status,body)=>res.writeHead(status,{...safeHeaders,'content-type':htmlType,'cache-control':'private, no-store',
        'content-security-policy':"sandbox allow-forms allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        'referrer-policy':'same-origin'}).end(body);
      if(!connected)return send(401,'请先在原微信中打开「工作台」完成验证，再打开此链接。');
      const proof=createHmac('sha256',secret).update(JSON.stringify(['review-once',auth[1],auth[2],key,share.epoch])).digest('hex');
      try{
        const {reviewPage,reviewList,historyPage}=await import('./approval-page.mjs');
        const list=()=>reviewDetail?.(share.account,share.epoch,'pending')??{items:[],history:[]};
        if(key.startsWith('history-')){
          if(req.method!=='GET')return send(405,'历史记录只可查看。');
          const entry=reviewDetail?.(share.account,share.epoch,key);
          return entry?send(200,historyPage(entry)):send(404,'未找到此审批记录。');
        }
        if(key==='pending')return req.method==='GET'?send(200,reviewList(list())):send(405,'请打开具体申请。');
        if(req.method==='POST'){
          if(req.headers.origin!==share.origin||req.headers['content-type']?.split(';')[0]!==formContentType)
            return send(403,'来源验证失败，未提交决定。');
          let body='';
          for await(const chunk of req.iterator({destroyOnReturn:false})){
            if(body.length+chunk.length>128)return send(413,'请求过长。');
            body+=chunk.toString('utf8');
          }
          const fields=/^proof=([a-f0-9]{64})&choice=(allow|deny)$/.exec(body);
          if(!req.complete||!fields||!validCsrf(fields[1],proof))return send(403,'验证失败，未提交决定。');
          const latest=getShare(auth[1]);
          if(!remembered(latest)||!authenticated(latest,auth[2])||latest.account!==share.account||
             latest.epoch!==share.epoch||!binding.libraryKey(share.epoch))return send(403,'登录已失效。');
          const current=reviewDetail?.(share.account,share.epoch,key);
          if(!current?.decide?.(fields[2]))return send(409,'该申请已处理、已过期或已取消。未重复提交。');
          const result=fields[2]==='allow'?'允许一次':'拒绝';
          return send(200,reviewList(list(),{result,code:current.code}));
        }
        if(req.method!=='GET')return send(405,'无效操作。');

        const data=reviewDetail?.(share.account,share.epoch,key,true);
        const back=' <a href="/workbench/profile?approval=pending">我的审批</a>';
        if(data?.status==='confirming')return send(202,'正在确认微信投递。请稍后<a href="?approval='+key+'">刷新本页</a>。'+back);
        if(data?.status==='expired')return send(410,'微信审批已于电脑时间 '+new Date(data.expires).toLocaleTimeString('zh-CN',{hour12:false})+' 到期，请查看电脑原任务。'+back);
        if(data?.status==='ended')return send(410,'本次申请已结束，请查看审批记录。'+back);
        if(data?.status==='unavailable')return send(403,'暂不能审批，请核对原账号、线路和授权。'+back);
        return data?send(200,reviewPage(data,data.decide?proof:null,list().items)):send(403,'审批已失效或当前账号无权查看。<a href="/workbench/profile?approval=pending">我的审批</a>');
      }catch{return send(503,'无法确认审批结果，请查看原任务。')}
    }
    if (req.method === 'GET') {
      if (!connected) return json(401, { connected: false });
      if(req.url.includes('?')){
        const id=/^\/workbench\/profile\?report=([a-zA-Z0-9_-]{1,64})$/.exec(req.url)?.[1];
        if(!id)return json(404,{code:'not_found'});
        try{
          const report=binding.desk?.(share.epoch,id);
          if(!report)return json(403,{code:'forbidden'});
          const minutes=report.minutes ?? 0;
          const age=minutes<60?t(minutes+' 分钟前',minutes+' min ago'):t(Math.floor(minutes/60)+' 小时前',Math.floor(minutes/60)+' h ago');
          const warning=report.overdue?t('⚠ 报告可能已过期 · ','⚠ Report may be outdated · '):'';
          const stamp=new Date(report.stamp).toISOString().replace('T',' ').slice(0,19)+' UTC';
          const info='<nav style="padding:14px"><a href="/workbench" style="display:inline-block;padding:9px 14px;border:1px solid #c3dbd1;border-radius:10px;background:white;color:#135f46;text-decoration:none">‹ '+t('返回工作台','Back to workspace')+'</a></nav><aside style="padding:12px;background:#fff7df;color:#594b2d">'+(report.stale?report.stale+' · 上次成功版本 / Last available':'文件更新 / Updated')+' · '+warning+age+' · '+stamp+'</aside>';
          const anchor=/<(?:main|body)\b[^>]*>/i.test(report.body)?/<(?:main|body)\b[^>]*>/i:/<html\b[^>]*>/i;
          const body=Buffer.from(report.body.replace(anchor,m=>m+info));
          res.setHeader('set-cookie',rememberCookies(auth[1],auth[2],share));
          return res.writeHead(200,{...safeHeaders,'content-type':htmlType,'cache-control':'private, no-store',
            'content-security-policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
            'referrer-policy':'no-referrer'}).end(body);
        }catch{return json(503,{code:'report_unavailable'})}
      }
      try {
        const profile = binding.workbenchProfile?.(share.epoch) ?? { conversations: [] };
        let desk;
        try{desk=binding.desk?.(share.epoch)}catch{desk={error:true}}
        if(req.headers['x-wxbr-visit']==='1')res.setHeader('set-cookie',rememberCookies(auth[1],auth[2],share));
        return json(200, { ...profile, desk, connected: true, csrf: csrf(auth[1], auth[2]) });
      } catch {
        return json(503, { code: 'profile_unavailable' });
      }
    }
    if (req.method !== 'POST') return res.writeHead(405, { ...safeHeaders, allow: 'GET, POST' }).end();
    if (!connected || req.headers.origin !== share.origin ||
        !validCsrf(req.headers['x-wxbr-csrf'], csrf(auth[1], auth[2]))) return denied(res);
    const read=req.headers['x-wxbr-read-notices'];
    if(read!==undefined){
      if(!/^[1-9]\d{0,15}$/.test(read))return json(400,{code:'invalid_cursor'});
      try {
        if(!binding.readNotifications?.(share.epoch,Number(read)))return json(409,{code:'unavailable'});
        return res.writeHead(204,safeHeaders).end();
      } catch { return json(503,{code:'unavailable'}); }
    }
    const encodedRoute = req.headers['x-wxbr-select-route'];
    if (encodedRoute !== undefined) {
      if (typeof encodedRoute !== 'string' || !encodedRoute || encodedRoute.length > 720) {
        return json(400, { code: 'invalid_conversation' });
      }
      let name;
      try { name = decodeURIComponent(encodedRoute); }
      catch { return json(400, { code: 'invalid_conversation' }); }
      try {
        if (!binding.selectConversation?.(share.epoch, name)) return json(409, { code: 'conversation_unavailable' });
        return res.writeHead(204, safeHeaders).end();
      } catch { return json(503, { code: 'profile_unavailable' }); }
    }
    if (req.headers['x-wxbr-room-action'] === '1') {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 8192) return json(413, { code: 'payload_too_large' });
        chunks.push(chunk);
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return json(400, { code: 'invalid_arguments' }); }
      try {
        if (payload?.action === 'create') return json(403, { code: 'host_chat_required' });
        const result = binding.manageRoom?.(share.epoch, payload);
        if (!result?.ok) return json(400, { code: result?.code ?? 'room_action_failed' });
        return json(200, result);
      } catch { return json(503, { code: 'profile_unavailable' }); }
    }
    putShare(auth[1], { ...share, expiresAt: 0, workbenchUntil: 0, sessionHash: null });
    return res.writeHead(204, { ...safeHeaders, 'set-cookie': [deviceCookie('', 0), cookie({ ...share, workbenchUntil: 0 }, '')] }).end();
  }

  function open(res, token, share) {
    res.writeHead(303, { ...safeHeaders, location: base(share) + '/form',
      ...(!share.sessionHash && { 'set-cookie': cookie(share, token) }) }).end();
  }

  function page(res, body) {
    res.writeHead(200, { ...safeHeaders, 'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-" + scriptHash +
        "'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
    res.end('<!doctype html><html lang="' + language + '"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>' + title + '</title><style>' + style + '</style><main><header><h1>' + title + '</h1></header>' + body + '</main></html>');
  }

  function landing(res, share, nonce) {
    return page(res, '<section><form method="post" action="' + base(share) + '/form"><input type="hidden" name="_csrf" value="' + nonce + '"><p>' +
      t('打开后可以在本次会话里查看和上传文件。', 'Open this page to browse and upload files in this session.') +
      '</p><button>' + t('打开我的文件', 'Open My files') + '</button>' +
      '<button name="remember" value="1">' + rememberLabel(share) +
      '</button></form></section>');
  }

  function finishRename(folder, pending) {
    const from = join(folder, pending.from);
    const source = fileStat(from), destination = fileStat(join(folder, pending.name));
    if (source?.nlink === 2n && destination?.nlink === 2n && sameFile(source, pending) && sameFile(destination, pending)) {
      unlinkSync(from);
    }
  }

  function personalFolder(key) {
    const folder = safeFolder(root, key);
    const pending = getRename(key);
    if (pending) {
      finishRename(folder, pending);
      putRename(key, null);
    }
    return folder;
  }

  function folders(key) {
    const result = [{ name: title, folder: personalFolder(key), namespace: 'personal' }];
    for (const grant of grantedFolders(key)) {
      const info = lstatSync(grant.directory, { throwIfNoEntry: false });
      if (info?.isDirectory() && !relative(grant.directory, realpathSync(grant.directory))) {
        result.push({ name: grant.name, folder: grant.directory, namespace: ['grant', grant.name, grant.directory] });
      }
    }
    return result;
  }

  function index(res, share, key, nonce) {
    const url = base(share);
    const groups = folders(key).map(({ name, folder, namespace }, index) => {
      const items = listedFiles(folder, namespace)
        .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || a.name.localeCompare(b.name, language, { numeric: true }))
        .slice(0, numberOfFiles);
      const rows = items.map(file => {
        const link = url + '/records/' + file.id;
        let actions = t('文件超过 ' + maxLabel, 'File exceeds ' + maxLabel);
        if (file.info.size <= maxFile) {
          actions = '<a href="' + link + '?download=1">' + t('下载', 'Download') + '</a>';
          if (canPreview(folder, file, maxFile)) {
            actions = '<a href="' + link + '">' + t('预览', 'Preview') + '</a>' + actions;
          }
        }
        const rename = index === 0 ? '<details><summary>' + t('重命名', 'Rename') +
          '</summary><form class="rename" method="post" action="' + url + '/form" data-record="' + file.id + '"><label>' +
          t('新文件名（含扩展名）', 'New file name (with extension)') + '<input type="text" name="name" maxlength="120" required value="' +
          escape(file.name) + '"></label><button>' + t('保存名称', 'Save name') + '</button><small role="status"></small></form></details>' : '';
        return '<li><strong>' + escape(file.name) + '</strong><p><small>' + Math.ceil(file.info.size / 1024) +
          ' KiB · ' + t('修改时间 ', 'Modified ') + modifiedTime(file.info.mtime) + '</small></p><p>' + actions + '</p>' + rename + '</li>';
      }).join('');
      const heading = index === 0 ? t('个人文件夹', 'Personal folder') : escape(name) + ' · ' + t('只读', 'Read only');
      return '<h2>' + heading + '</h2>' + (rows ? '<ul>' + rows + '</ul>' : '<p>' + t('还没有文件。', 'No files yet.') + '</p>');
    }).join('');
    const workbenchLink = remembered(share)
      ? '<p><a class="workspace-back" href="/workbench">‹ ' + t('返回工作台', 'Back to workspace') + '</a></p>'
      : '<section><form method="post" action="' + url + '/form"><input type="hidden" name="_csrf" value="' + nonce +
        '"><button name="remember" value="1">' + rememberLabel(share) +
        '</button></form></section>';
    const labels = {
      filename: t('文件名（含扩展名）', 'File name (with extension)'),
      working: t('正在上传', 'Uploading'), uploaded: t('已上传', 'Uploaded'),
      result: t('成功 {saved} 个，失败 {failed} 个。', '{saved} uploaded, {failed} failed.'),
      failed: t('上传失败，请重试。', 'Upload failed. Try again.'),
      renamed: t('文件已重命名。', 'File renamed.'),
      'rename-failed': t('重命名失败，请重试。', 'Rename failed. Try again.'),
      busy: t('正在处理文件，请稍等。', 'A file operation is in progress.')
    };
    const data = Object.entries(labels).map(([name, label]) => ' data-' + name + '="' + escape(label) + '"').join('');
    return page(res, workbenchLink + '<section><form id="upload" action="' + url + '/form" data-csrf="' + nonce + '"' + data +
      '><label for="file">' + t('选择文件，可多选（每个不超过 ' + maxLabel + '）', 'Choose one or more files (up to ' + maxLabel + ' each)') +
      '</label><input id="file" name="file" type="file" multiple required><ul id="queue"></ul>' +
      '<button disabled>' + t('上传', 'Upload') + '</button><div id="status" role="status"></div></form></section>' +
      '<div id="records">' + groups + '</div><script>' + uploadScript + '</script>');
  }

  async function claim(req, res, token, existingSession) {
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 256) return res.writeHead(413, { ...safeHeaders, connection: 'close' }).end();
        chunks.push(chunk);
      }
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      if (!req.complete || !validCsrf(form.get('_csrf'), csrf(token, existingSession))) return denied(res);
      const share = getShare(token);
      if (existingSession) {
        if (!active(share) || !authenticated(share, existingSession) || form.get('remember') !== '1') return denied(res);
        return redirect(res, '/workbench', rememberCookies(token, existingSession, share));
      }
      if (!active(share) || share.sessionHash) return denied(res);
      const session = randomBytes(32).toString('hex');
      const claimed = { ...share, sessionHash: hash(session) };
      if (form.get('remember') === '1') return redirect(res, '/workbench', rememberCookies(token, session, claimed));
      putShare(token, claimed);
      return redirect(res, base(share) + '/form', cookie(share, token + '.' + session));
    } catch {
      if (!res.destroyed) return denied(res);
    }
  }

  function remaining(folder) {
    const files = listedFiles(folder);
    return files.length >= numberOfFiles ? 0 : quota - files.reduce((size, entry) => size + entry.info.size, 0);
  }

  function renameFile(req, res, key, id) {
    const name = suppliedFileName(req);
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) {
      return res.writeHead(400, { ...safeHeaders, connection: 'close' }).end();
    }
    if (!visibleName(name)) return text(res, 400, t('新文件名无效。', 'Invalid new file name.'));
    if (uploads.has(key)) return text(res, 429, t('正在处理文件，请稍等。', 'A file operation is in progress.'));
    const folder = personalFolder(key);
    const file = listedFiles(folder, 'personal').find(item => item.id === id);
    if (!file) return text(res, 404, t('找不到个人文件，请刷新文件列表。', 'Personal file not found. Refresh the file list.'));
    if (name === file.name) return res.writeHead(204, safeHeaders).end();

    const from = join(folder, file.name), to = join(folder, name);
    const info = fileStat(from);
    if (!info?.isFile() || info.nlink !== 1n || relative(from, realpathSync(from))) throw new Error('files_unavailable');
    const pending = { from: file.name, name, device: String(info.dev), inode: String(info.ino) };
    try {
      if (process.platform === 'win32' && name.toLowerCase() === file.name.toLowerCase() && sameFile(fileStat(to), pending)) {
        renameSync(from, to);
      } else {
        // Journal the exclusive destination link so a restart can finish the move.
        putRename(key, pending);
        try { linkSync(from, to); }
        catch (error) { putRename(key, null); throw error; }
        try { unlinkSync(from); }
        catch (error) {
          unlinkSync(to);
          putRename(key, null);
          throw error;
        }
        putRename(key, null);
      }
      return res.writeHead(204, safeHeaders).end();
    } catch (error) {
      if (error.code === 'EEXIST') return text(res, 409, t('同名文件已存在。', 'A file with that name already exists.'));
      return text(res, 503, t('暂时无法重命名文件。', 'The file could not be renamed.'));
    }
  }

  async function saveAttachment({ key, id, stillBound, download }) {
    if (!key || !root || !stillBound()) throw new RequestError('files_unavailable');
    if (uploads.has(key) || uploads.size >= 4) throw new RequestError('files_busy');
    uploads.add(key);
    let temporary;
    try {
      const folder = personalFolder(key);
      temporary = join(folder, '.save-' + id);
      // Discard an interrupted staging file, including the extra link after publication.
      await unlink(temporary).catch(err => { if (err.code !== 'ENOENT') throw err; });
      if (!stillBound()) throw new RequestError('files_unavailable');

      const receipt = getArchive(id);
      if (receipt) {
        const matches = info => sameFile(info, receipt) && info.nlink === 1n && info.size === BigInt(receipt.size);
        const previous = fileStat(join(folder, receipt.name));
        if (matches(previous) && (process.platform !== 'win32' || readdirSync(folder).includes(receipt.name))) {
          return { name: receipt.name, size: receipt.size };
        }
        const renamed = listedFiles(folder).find(item => matches(fileStat(join(folder, item.name))));
        if (renamed) {
          putArchive(id, { ...receipt, name: renamed.name });
          return { name: renamed.name, size: receipt.size };
        }
        if (previous) throw new RequestError('file_name_conflict');
      }

      const source = await download();
      const { size } = source;
      if (!Number.isSafeInteger(size) || size < 1 || (!source.copyTo && size > mediaLimit) || size > maxFile) {
        throw new RequestError('attachment_size_limit');
      }
      if (size > remaining(folder)) throw new RequestError('files_quota_exceeded');
      const originalName = visibleName(source.name) ? source.name : 'attachment.bin';
      const name = receipt?.name ?? availableName(folder, originalName);

      const data = source.copyTo ? undefined : await readDownloadedAttachment(source.path, size);
      const file = await openFile(temporary, 'wx', 0o600);
      let info;
      try {
        if (source.copyTo) await source.copyTo(file);
        else await file.writeFile(data);
        if ((await file.stat()).size !== size) throw new RequestError('changed_output');
        await file.sync();
        info = await file.stat({ bigint: true });
      } finally { await file.close(); }
      if (!stillBound()) throw new RequestError('files_unavailable');
      if (size > remaining(folder)) throw new RequestError('files_quota_exceeded');
      putArchive(id, { name, size, device: String(info.dev), inode: String(info.ino) });
      await link(temporary, join(safeFolder(root, key), name));
      await unlink(temporary);
      temporary = undefined;
      return { name, size };
    } catch (err) {
      if (err.code === 'EEXIST') throw new RequestError('file_name_conflict');
      throw err;
    } finally {
      if (temporary) await unlink(temporary).catch(() => {});
      uploads.delete(key);
    }
  }

  async function upload(req, res, share, key, token) {
    const name = suppliedFileName(req);
    const invalid = t('文件名或文件内容无效。', 'Invalid file name or contents.');
    const oversized = t('文件超过 ' + maxLabel + '。', 'The file exceeds ' + maxLabel + '.');
    const conflict = t('同名文件已存在，请改名后上传。', 'A file with that name already exists. Rename it and try again.');
    const bound = () => byAccount.get(share.account)?.libraryKey?.(share.epoch) === key &&
      getShare(token)?.sessionHash === share.sessionHash;
    if (!visibleName(name) || req.headers['content-type'] !== 'application/octet-stream') return text(res, 400, invalid);
    const announced = Number(req.headers['content-length'] ?? 0);
    if (announced > maxFile) {
      res.setHeader('Connection', 'close');
      return text(res, 413, oversized);
    }
    if (uploads.has(key) || uploads.size >= 4) return text(res, 429, t('已有上传正在处理，请稍后重试。', 'An upload is in progress. Try again shortly.'));
    uploads.add(key);
    req.setTimeout(filesIdleTimeout, () => req.destroy());
    let temporary, file;
    let reply;
    const respond = (status, message, close) => {
      reply = () => {
        if (close) res.setHeader('Connection', 'close');
        text(res, status, message);
      };
    };
    const full = () => respond(507, t('文件夹已满。', 'This folder is full.'), true);
    try {
      const folder = personalFolder(key);
      const target = availableName(folder, name);
      const available = remaining(folder);
      if (available <= 0 || announced > available) return full();
      temporary = join(folder, '.' + randomUUID());
      file = await openFile(temporary, 'wx', 0o600);
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > maxFile) return respond(413, oversized, true);
        if (bytes > available) return full();
        for (let offset = 0; offset < chunk.length;) {
          const length = Math.min(blockSize, chunk.length - offset);
          const { bytesWritten } = await file.write(chunk, offset, length);
          if (!bytesWritten) throw new Error('empty_file_write');
          offset += bytesWritten;
        }
      }
      if (!req.complete || !bytes) return respond(400, invalid);
      await file.sync();
      await file.close();
      file = undefined;
      if (!bound()) { reply = () => denied(res); return; }
      if (bytes > remaining(folder)) return full();
      await link(temporary, join(safeFolder(root, key), target));
      await unlink(temporary);
      temporary = undefined;
      return respond(201, target);
    } catch (err) {
      if (res.destroyed) return;
      return err.code === 'EEXIST'
        ? respond(409, conflict)
        : respond(503, t('暂时无法保存文件。', 'The file could not be saved.'));
    } finally {
      await file?.close().catch(() => {});
      if (temporary) await unlink(temporary).catch(() => {});
      uploads.delete(key);
      if (!res.destroyed) reply?.();
    }
  }

  function handle(req, res, path) {
    const match = route.exec(req.url ?? '');
    const auth = credential.exec(req.headers.cookie ?? '');
    const share = auth && getShare(auth[1]);
    if (!match || !share?.libraryId || base(share) !== path) return false;
    const key = byAccount.get(share.account)?.libraryKey?.(share.epoch);
    if (!(active(share) || remembered(share)) || !root || !key) { denied(res); return true; }
    const { route: resource, id, download } = match.groups;
    const isForm = resource === 'form' && !download;
    const from = req.headers.origin;
    if (req.method === 'POST' && from !== undefined && from !== 'null' && from !== share.origin) {
      denied(res);
      return true;
    }
    if (!share.sessionHash && !auth[2] && isForm) {
      if (req.method === 'GET') { landing(res, share, csrf(auth[1])); return true; }
      if (req.method === 'POST' && req.headers['content-type']?.split(';')[0] === formContentType) {
        req.setTimeout(15_000, () => req.destroy());
        void claim(req, res, auth[1]);
        return true;
      }
    }
    if (!authenticated(share, auth[2])) {
      denied(res);
      return true;
    }
    try {
      const nonce = csrf(auth[1], auth[2]);
      if (isForm && req.method === 'GET') {
        const device=deviceCredential.exec(req.headers.cookie??'');
        if(remembered(share)&&device?.[1]===auth[1]&&device[2]===auth[2])res.setHeader('set-cookie',rememberCookies(auth[1],auth[2],share));
        index(res, share, key, nonce);
      }
      else if (isForm && req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0] === formContentType) {
          req.setTimeout(15_000, () => req.destroy());
          void claim(req, res, auth[1], auth[2]);
        } else if (validCsrf(req.headers['x-wxbr-csrf'], nonce)) {
          const record = req.headers['x-wxbr-record'];
          if (record === undefined) void upload(req, res, share, key, auth[1]);
          else if (typeof record === 'string' && recordId.test(record)) renameFile(req, res, key, record);
          else res.writeHead(400, safeHeaders).end();
        } else denied(res);
      }
      else if (id && ['GET', 'HEAD'].includes(req.method)) {
        for (const { folder, namespace } of folders(key)) {
          const file = listedFiles(folder, namespace).find(item => item.id === id);
          if (file) { readableFile(req, res, folder, file, Boolean(download), safeHeaders, maxFile); return true; }
        }
        res.writeHead(404, safeHeaders).end();
      } else res.writeHead(404, safeHeaders).end();
    } catch {
      text(res, 503, t('暂时无法读取文件夹。', 'The folder is temporarily unavailable.'));
    }
    return true;
  }

  function readArchive(key,id){
    const receipt=getArchive(id);
    if(!receipt||receipt.size>mediaLimit)return;
    const folder=personalFolder(key);
    const item=listedFiles(folder).find(f=>sameFile(fileStat(join(folder,f.name)),receipt));
    if(!item)return;
    const {fd,info}=openListedFile(folder,item,mediaLimit);
    try{
      if(info.size!==receipt.size||!sameFile(fstatSync(fd,{bigint:true}),receipt))return;
      const data=Buffer.alloc(info.size);
      if(readSync(fd,data,0,data.length,0)===data.length)return data;
    }finally{closeSync(fd)}
  }
  return { open, openWorkbenchEntry, handle, workbench, title, saveAttachment, readArchive };
}
