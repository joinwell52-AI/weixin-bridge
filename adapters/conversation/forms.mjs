import {dashboardSchema,dashboardSpec} from './dashboard.mjs';
import {noticesCommand} from '../../core/chat-commands.mjs';
import {iconScript} from '../../core/desk-icons.mjs';
import { productRequest } from './products.mjs';
import { htmlType,previewPolicy,verifiedArticle } from './offline-article.mjs';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RequestError } from '../../core/channel.mjs';
import { validAlias, validHttpsOrigin } from '../../core/config.mjs';
import { defaultLanguage, localize } from '../../core/language.mjs';
import { imageSuffix, snapshotMedia, validFileName } from '../../core/media.mjs';
import { createMobilePageServer } from '../codeflowmu/mobile-pages.mjs';
import { exportReviewResult } from '../review-export.mjs';
import { createMyFiles, filesTransferTimeout } from './my-files.mjs';
import { fileFolderGrants } from './file-folder-grants.mjs';

const scope = 'weixin-forms';
const accessPath = /^\/open\/([a-f0-9]{64})$/u;
const browserPath = /^\/(w|p)\/([a-f0-9-]{36})(?:\/|$)/u;
const formPath = /^\/w\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/form$/u;
const reviewPath = /^\/p\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u;
const reviewAction = { kind: 'submit_response', reference: 'page-submit' };
const reviewPurpose = {
  'zh-CN': '请核对已填内容，需要更正可直接修改。确认无误后点「提交」保存。',
  en: 'Check the prefilled values and edit anything that needs correcting. When finished, select Submit to save.'
};
const formToken = /name="form_token" value="([a-f0-9-]{36}\.[A-Za-z0-9_-]{43})"/u;
const eventPattern = '^[a-f0-9]{12}$';
const eventMarker = new RegExp(eventPattern, 'u');
const attachmentPattern = '^[A-Za-z0-9_.-]{1,128}$';
const attachmentId = new RegExp(attachmentPattern, 'u');
const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow' };
const workbenchLogo = './assets/weixin-bridge-workbench-logo.jpg';
const workbenchLogoData = readFileSync(new URL('../../examples/' + workbenchLogo, import.meta.url)).toString('base64');
const workbench = readFileSync(new URL('../../examples/workbench.html', import.meta.url), 'utf8')
  .replace('/* DESK_ICON_SCRIPT */',()=>iconScript)
  .replace(/\r\n?/gu, '\n').replace(`src="${workbenchLogo}"`, `src="data:image/jpeg;base64,${workbenchLogoData}"`);
const inlineHash = tag => "'sha256-" + createHash('sha256')
  .update(workbench.match(new RegExp('<' + tag + '>([\\s\\S]+?)</' + tag + '>', 'u'))[1]).digest('base64') + "'";
const workbenchHeaders = {
  ...headers, 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff',
  'content-length': Buffer.byteLength(workbench),
  'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; " +
    "connect-src 'self'; img-src data:; style-src " + inlineHash('style') + '; script-src ' + inlineHash('script')
};
const error = code => new RequestError(code);
const hashFile = bytes => createHash('sha256').update(bytes).digest('hex');
const imageFormat = (mime, suffix) => ({ mime, inline: true, matches: bytes => imageSuffix(bytes) === suffix });
const jpeg = imageFormat('image/jpeg', '.jpg');
const wordPackage = Buffer.from('504b0304', 'hex');
const wordBinary = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const markdown = { mime: 'text/plain; charset=utf-8' };
const fileFormats = new Map([
  ['.png', imageFormat('image/png', '.png')], ['.jpg', jpeg], ['.jpeg', jpeg],
  ['.gif', imageFormat('image/gif', '.gif')], ['.webp', imageFormat('image/webp', '.webp')],
  ['.pdf', { mime: 'application/pdf', inline: true, matches: bytes => bytes.subarray(0, 5).toString('ascii') === '%PDF-' }],
  ['.html', {mime:htmlType,inline:true}],
  ['.md', markdown], ['.markdown', markdown],
  ['.doc', { mime: 'application/msword', matches: bytes => bytes.subarray(0, wordBinary.length).equals(wordBinary) }],
  ['.docx', { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    matches: bytes => bytes.subarray(0, wordPackage.length).equals(wordPackage) }]
]);

export function resolveFormRelay({ publicOrigin, relayMode, relayOrigins }) {
  if (publicOrigin !== undefined && !validHttpsOrigin(publicOrigin)) throw error('invalid_form_relay_origin');
  if (relayMode === undefined && relayOrigins === undefined && publicOrigin) return { origin: publicOrigin };
  if (relayMode !== 0 && relayMode !== 1) throw error('invalid_form_relay_mode');
  if (!relayOrigins || typeof relayOrigins !== 'object' || Array.isArray(relayOrigins)) {
    throw error('invalid_form_relay_origin');
  }
  const { free, official } = relayOrigins;
  const origin = relayMode === 0 ? free : official;
  if (origin === undefined || [free, official].some(value => value !== undefined && !validHttpsOrigin(value))) {
    throw error('invalid_form_relay_origin');
  }
  return { origin, legacyOrigin: publicOrigin };
}

export const maxFormLinkTtlSeconds = 34_560_000;
export function resolveFormLinkTtl(seconds = 3600) {
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > maxFormLinkTtlSeconds) {
    throw error('invalid_form_link_ttl');
  }
  return seconds;
}

export function listFormTools(language) {
  const t = (chinese, english) => localize(language, chinese, english);
  const scalarTypes = ['text', 'textarea', 'number', 'date', 'select'];
  const fieldProperties = {
    ref: { type: 'string', description: t('稳定的 ASCII 字段标识，例如 vehicle_model。', 'Stable ASCII identifier, e.g. vehicle_model.') },
    label: { type: 'string' }, required: { type: 'boolean' },
    min: { type: 'number' }, max: { type: 'number' }, integer: { type: 'boolean' },
    max_length: { type: 'integer', minimum: 1 }, options: { type: 'array', items: { type: 'string' } }
  };
  const field = properties => ({ type: 'object', additionalProperties: false, required: ['ref', 'label', 'type'],
    properties: { ...fieldProperties, ...properties } });
  const tableColumns = { type: 'array', minItems: 1, maxItems: 20, items: field({
    type: { enum: [...scalarTypes, 'image'] }, readonly: { type: 'boolean' }, highlight: { type: 'boolean' },
    summary: { enum: ['sum', 'count'] },
    accept: { enum: ['images', 'images_and_pdf', 'images_and_documents'],
      description: t('需要上传 Markdown、TXT、CSV 或 Office 文件时用 images_and_documents，同时接受图片和 PDF。',
        'Use images_and_documents for Markdown, TXT, CSV, or Office files as well as images and PDFs.') },
    multiple: { type: 'boolean' }, max_files: { type: 'integer', minimum: 1, maximum: 10 },
    compute: { type: 'object', additionalProperties: false, required: ['op', 'refs'], properties: {
      op: { enum: ['mul', 'add'] }, refs: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 },
      precision: { type: 'integer', minimum: 0, maximum: 6 }
    } }
  }) };
  return [{
    name: 'weixin_create_form',
    description: t('只读看板传 event、title、dashboard（purpose、theme、blocks），明细用 rows 区块。个人商品页先传 event 和 list_products:true，再用同一 event 和 product_ref 发购买意向页，不传价格。调用即页创建手机表单并发回原微信。自动计算金额时，用 table 字段，在数字列设置 compute（例如 mul：单价 × 数量），并用 summary: sum 做汇总。新建登记册时省略 initial_values。',
      'For a read-only dashboard send event, title and dashboard (purpose, theme, blocks). Use rows for details. For products use event + list_products:true, then the same event + product_ref, never prices. Create an Instant Page form and send it to the original WeChat chat. For calculated totals, use a table field with a numeric compute column (for example, mul for price × quantity) and summary: sum. Omit initial_values for a new record list.'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['event'],
      properties: {
        dashboard: dashboardSchema,
        product_ref: {type:'string', minLength:1, maxLength:128},
        list_products: {type:'boolean', const:true},
        event: { type: 'string', pattern: eventPattern, description: t('原微信消息末尾或旧版标题中 WXBR 后的 12 位事件码。',
          'The 12-character code after WXBR at the end of the original WeChat message or in its legacy header.') },
        title: { type: 'string', minLength: 1, maxLength: 120 },
        initial_record: { type: 'object', additionalProperties: { type: 'string' },
          description: t('按字段 ref 提供初始记录，保存到即页后打开记录列表。',
            'Optional values keyed by field ref. Save through Instant Page and open the record list.') },
        initial_values: { type: 'object', additionalProperties: { type: ['string', 'number'] },
          description: t('预填可修改的核对结果。与 initial_record 互斥。',
            'Prefill a review form for editing and confirmation. Mutually exclusive with initial_record.') },
        fields: { type: 'array', minItems: 1, maxItems: 20, items: { oneOf: [
          field({ type: { enum: scalarTypes } }),
          { ...field({ type: { const: 'table' }, columns: tableColumns,
            initial_rows: { type: 'integer', minimum: 1, maximum: 50 },
            min_rows: { type: 'integer', minimum: 0, maximum: 50 },
            max_rows: { type: 'integer', minimum: 1, maximum: 100 },
            row_numbers: { type: 'boolean' }, allow_add_remove: { type: 'boolean' } }), required: ['ref', 'label', 'type', 'columns'] }
        ] } }
      }
    }
  }, {
    name: 'weixin_get_form_result',
    description: t('读取即页核对表最终保存的值。事件必须来自原微信账号。后续消息还需传入 weixin_create_form 返回的 page_id。',
      'Read the final values saved in an editable Instant Page form. Use an event from the original WeChat account. For a follow-up, also pass page_id from weixin_create_form.'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['event'], properties: {
        event: { type: 'string', pattern: eventPattern },
        page_id: { type: 'string', format: 'uuid' }
      }
    }
  }, {
    name: 'weixin_share_file_link',
    description: t('将已放入此账号发件目录的图片、PDF、微信桥 HTML 文章、Markdown 或 Word 文件以限时 HTTPS 链接发回原微信会话。此工具不支持 Excel 链接。Excel 直接发 .xlsx 原文件，微信可预览。除非用户明确要求 PDF，不要转 PDF，也不要因链接不支持而改格式。',
      'Send an expiring HTTPS link for a staged image, PDF, WXBR HTML article, Markdown or Word file to the original WeChat conversation. Stage it in the original account’s outgoing folder under the forms data directory. Excel links are unsupported. Send the original .xlsx attachment for WeChat preview. Never convert it to PDF unless explicitly requested, even if link sharing is unavailable.'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['event', 'name'], properties: {
        event: { type: 'string', pattern: eventPattern },
        name: { type: 'string', minLength: 1, maxLength: 120, description: t('含扩展名的文件名，不含目录或路径。',
          'File name with extension, without a directory or path.') }
      }
    }
  }, {
    name: 'weixin_open_my_files',
    description: t('向原微信会话发送「我的文件」入口。用户可打开、上传、预览和下载本机个人文件。',
      'Send a My files link to the original WeChat chat. The user can upload, preview and download their personal files.'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['event'],
      properties: {
        event: { type: 'string', pattern: eventPattern },
        account_id: { type: 'string', description: t('限制为指定微信账号。', 'Require this WeChat account alias.') }
      }
    }
  }, {
    name: 'weixin_save_my_file',
    description: t('把原微信消息的附件保存到该用户的「我的文件」。同一附件重复调用只保存一份。',
      'Save an attachment from the original WeChat message to its sender’s My files folder. Saving the same attachment again keeps one copy.'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['event'], properties: {
        event: { type: 'string', pattern: eventPattern, description: t('含附件的原微信消息事件码。',
          'Event marker of the original WeChat message containing the attachment.') },
        account_id: { type: 'string', description: t('限制为指定微信账号别名。', 'Require this WeChat account alias.') },
        attachment_id: { type: 'string', pattern: attachmentPattern, description: t('原消息有多个附件时，指定一个附件 ID。',
          'Select one attachment ID when the original message contains multiple attachments.') }
      }
    }
  }, {
    name: 'weixin_open_workbench',
    description: t('在原微信会话发送专属工作台入口。打开后可直接查看该用户的对话列表和个人文件。',
      'Send a private workspace sign-in link to the original WeChat chat to open that user’s conversations and files.'),
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['event'], properties: {
        event: { type: 'string', pattern: eventPattern },
        account_id: { type: 'string', description: t('限制为指定微信账号。', 'Require this WeChat account alias.') }
      }
    }
  }];
}

const validValues = (fields, values, accepts) => values === undefined || (values && typeof values === 'object' &&
  !Array.isArray(values) && Object.keys(values).length > 0 && Object.entries(values).every(([ref, value]) =>
    accepts(value) && fields.some(field => field.ref === ref)));

const validArgs = args => args && typeof args === 'object' && !Array.isArray(args) &&
  Object.keys(args).every(key => ['event', 'title', 'fields', 'initial_record', 'initial_values'].includes(key)) &&
  typeof args.event === 'string' && eventMarker.test(args.event) &&
  typeof args.title === 'string' && args.title.trim() && args.title.length <= 120 &&
  !/[\r\n]|:\/\/|\bwww\./i.test(args.title) && Array.isArray(args.fields) &&
  args.fields.length > 0 && args.fields.length <= 20 && args.fields.every(field =>
    field && typeof field === 'object' && !Array.isArray(field) && typeof field.ref === 'string') &&
  !(args.initial_record && args.initial_values) &&
  validValues(args.fields, args.initial_record, value => typeof value === 'string') &&
  validValues(args.fields, args.initial_values, value => typeof value === 'string' || Number.isFinite(value));

const cookie = req => /(?:^|;\s*)wxbr_form=([a-f0-9]{64})(?:;|$)/u.exec(req.headers.cookie ?? '')?.[1];
const routeScope = share => share.pageId ? '/p/' + share.pageId : '/w/' + share.packageId;

function readSharedFile(directory, name) {
  if (!directory || !validFileName(name) || !name.isWellFormed()) throw error('file_unavailable');
  const extension = extname(name).toLowerCase();
  const format = fileFormats.get(extension);
  if (!format) throw error('unsupported_file_type');
  let bytes;
  try { bytes = snapshotMedia(directory, name); }
  catch { throw error('file_unavailable'); }
  if (format.mime===htmlType && !verifiedArticle(bytes)) throw error('unsupported_file_type');
  if (format.matches && !format.matches(bytes)) throw error('file_type_mismatch');
  return { bytes, extension, format };
}

export function createFormPublisher({ reviewDetail, readRoomArticle, origin, legacyOrigin = origin, secret, store, bindings, pdfDirectory, filesRoot, relayProbe, fileLimits,
  language = defaultLanguage,
  ttlSeconds = 3600, formLinkTtlSeconds = ttlSeconds, reportExportError = () => {} }) {
  const publicUrl = new URL(origin);
  const byAccount = new Map(bindings.map(binding => [binding.id, binding]));
  const pendingExports = new Map();
  const getShare = token => token && store.get(scope, 'share', token);
  const languageFor = (token, existing) => {
    const saved = store.get(scope, 'language', token);
    if (saved === 'legacy') return undefined;
    if (saved || existing) return saved;
    // Persist before calling Instant Page so retries keep the same specification.
    store.put(scope, 'language', token, language);
    return language;
  };
  const active = share => share && share.expiresAt > Date.now() && byAccount.get(share.account)?.allows(share.epoch);
  const formCookie = (token, share) => 'wxbr_form=' + token + '; Path=' + routeScope(share) +
    '; Max-Age=' + Math.ceil((share.expiresAt - Date.now()) / 1000) + '; Secure; HttpOnly; SameSite=Lax';
  const shareToken = (binding, event, name) => createHmac('sha256', secret)
    .update(JSON.stringify(name === undefined ? [binding.id, event.id] : [binding.id, event.id, 'file', name])).digest('hex');
  const myFiles = createMyFiles({ reviewDetail, root: filesRoot, byAccount, getShare, active, language, headers, fileLimits, secret,
    putShare: (token, share) => store.put(scope, 'share', token, share),
    grantedFolders: key => fileFolderGrants(store, key),
    getArchive: id => store.get(scope, 'saved-attachment', id),
    putArchive: (id, receipt) => store.put(scope, 'saved-attachment', id, receipt),
    getRename: key => store.get(scope, 'personal-file-rename', key),
    putRename: (key, pending) => store.put(scope, 'personal-file-rename', key, pending) });
  const browsers = new Map(bindings.map(binding => [binding.id, createMobilePageServer({
    origin, pageService: binding.pageService,
    authenticate(req, resource) {
      const share = getShare(cookie(req));
      return active(share) && !share.pending && share.account === binding.id &&
        (share.pageId ? share.pageId === resource?.pageId : share.packageId === resource?.packageId)
        ? binding.identity : null;
    }
  })]));

  const browser = createServer({ requestTimeout: filesTransferTimeout, headersTimeout: 10_000 }, (req, res) => {
    if (req.headers.host !== publicUrl.host) return res.writeHead(404, headers).end();
    const readable = req.method === 'GET' || req.method === 'HEAD';
    const pathOnly = req.url?.split('?', 1)[0];
    if (pathOnly === '/workbench') {
      if (!readable) return res.writeHead(405, { ...headers, allow: 'GET, HEAD' }).end();
      return res.writeHead(200, workbenchHeaders).end(req.method === 'HEAD' ? undefined : workbench);
    }
    if (pathOnly === '/workbench/profile' || pathOnly === '/workbench/files') return myFiles.workbench(req, res, pathOnly);
    const entry = readable && accessPath.exec(req.url ?? '');
    if (entry) {
      if (relayProbe?.respond(req, res, entry[1], headers)) return;
      const bytes = readRoomArticle?.(entry[1]);
      if (bytes) {
        res.writeHead(200,{...headers,'content-type':htmlType,'content-security-policy':previewPolicy(bytes),
          'x-content-type-options':'nosniff','content-disposition':'inline','content-length':bytes.length});
        return res.end(req.method==='HEAD'?undefined:bytes);
      }
      const share = getShare(entry[1]);
      if (!share) return res.writeHead(404, headers).end();
      if (share.workbenchEntry) return myFiles.openWorkbenchEntry(req, res, entry[1], share);
      if (!active(share) || share.pending) return res.writeHead(410, {
        ...headers, 'content-type': 'text/plain; charset=utf-8'
      }).end(localize(language, '链接已过期', 'Link expired'));
      if (share.file) return serveFile(req, res, share.file, byAccount.get(share.account).mediaDirectory);
      if (share.pdf) return /\.pdf$/iu.test(share.pdf.name) ? serveFile(req, res, share.pdf, pdfDirectory)
        : res.writeHead(404, headers).end();
      if (req.method !== 'GET') return res.writeHead(404, headers).end();
      if (share.libraryId) return myFiles.open(res, entry[1], share);
      return res.writeHead(303, { ...headers, location: share.formPath,
        'set-cookie': formCookie(entry[1], share) }).end();
    }
    const path = browserPath.exec(req.url ?? '');
    if (!path) return res.writeHead(404, headers).end();
    const pageRoute = '/' + path[1] + '/' + path[2];
    if (path[1] === 'w' && myFiles.handle(req, res, pageRoute)) return;
    const token = cookie(req);
    const share = getShare(token);
    if (!active(share) || share.pending || routeScope(share) !== pageRoute) {
      return res.writeHead(403, headers).end();
    }
    if (req.method === 'POST') {
      const timer = setTimeout(() => req.destroy(), 15_000);
      res.once('close', () => clearTimeout(timer));
    }
    const binding = byAccount.get(share.account);
    if (share.pageId && req.method === 'GET' && req.url === pageRoute + '/next') {
      attachNextPageCookie(res, token, share);
    }
    if (binding.resultDirectory && share.pageId && req.method === 'POST' && req.url === `/p/${share.pageId}/submit`) {
      res.once('finish', () => {
        if (res.statusCode !== 303 || pendingExports.has(share.pageId)) return;
        const task = readReview(binding, share).catch(reportExportError).finally(() => pendingExports.delete(share.pageId));
        pendingExports.set(share.pageId, task);
      });
    }
    return browsers.get(share.account).emit('request', req, res);
  });

  function attachNextPageCookie(res, token, parent) {
    const writeHead = res.writeHead.bind(res);
    res.writeHead = (status, responseHeaders) => {
      if (status !== 303) return writeHead(status, responseHeaders);
      const nextPath = responseHeaders?.location;
      const pageId = typeof nextPath === 'string' && reviewPath.exec(nextPath)?.[1];
      if (!pageId || pageId === parent.pageId || !active(parent)) return writeHead(403, headers);
      const nextToken = createHmac('sha256', secret).update(JSON.stringify(['review-next', token, pageId])).digest('hex');
      const next = { ...parent, pageId, formPath: nextPath, createdAt: Date.now() };
      store.put(scope, 'share', nextToken, next);
      return writeHead(303, { ...responseHeaders, 'set-cookie': formCookie(nextToken, next) });
    };
  }

  function serveFile(req, res, { name, sha256 }, directory) {
    let file;
    try { file = readSharedFile(directory, name); } catch { return res.writeHead(404, headers).end(); }
    const { bytes, extension, format } = file;
    if (hashFile(bytes) !== sha256) return res.writeHead(404, headers).end();
    const encodedName = encodeURIComponent(name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16));
    const disposition = format.inline ? 'inline' : 'attachment';
    res.writeHead(200, { ...headers, 'x-content-type-options': 'nosniff', 'content-type': format.mime,
      'content-security-policy': format.mime===htmlType ? previewPolicy(bytes) : "default-src 'none'; frame-ancestors 'none'", 'content-length': bytes.length,
      'content-disposition': `${disposition}; filename="download${extension}"; filename*=UTF-8''${encodedName}` });
    return res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  function originalEvent(marker) {
    const matches = bindings.flatMap(binding => binding.find(marker).map(event => ({ binding, event })));
    if (matches.length !== 1) throw error('original_wechat_event_not_found');
    return matches[0];
  }

  async function publish(args) {
    const productMode = args && (Object.hasOwn(args,'product_ref') || Object.hasOwn(args,'list_products'));
    const dashboardMode=args && Object.hasOwn(args,'dashboard');
    if (dashboardMode ? (typeof args.event!=='string'||!eventMarker.test(args.event)||typeof args.title!=='string'||/[\r\n]|:\/\/|\bwww\./i.test(args.title)||!dashboardSpec(args)) : productMode ? (Object.keys(args).length !== 2 || typeof args.event !== 'string' || !eventMarker.test(args.event) ||
        !(args.list_products === true || (typeof args.product_ref === 'string' && args.product_ref.length > 0 && args.product_ref.length <= 128)))
      : !validArgs(args)) throw error('invalid_form_arguments');
    const { binding, event } = originalEvent(args.event);
    if (productMode) {
      const selection = productRequest(binding,event,args,language);
      if (args.list_products) return selection;
      args = {event:args.event, ...selection};
    }
    const token = shareToken(binding, event);
    const package_ref = 'form-' + token.slice(0, 28);
    const title = args.title.trim();
    const createdAt = Date.now();
    const base = { account: binding.id, epoch: event.epoch, origin, title, createdAt, expiresAt: createdAt + formLinkTtlSeconds * 1000 };
    const existing = getShare(token);
    if (existing && (existing.productRef !== args.product?.source_ref || Boolean(existing.pageId) !== Boolean(args.initial_values || dashboardMode) || Boolean(existing.dashboard) !== Boolean(dashboardMode))) throw error('form_request_conflict');
    if (existing && !active(existing)) throw error('form_link_expired');
    const pageLanguage = languageFor(token, existing);
    const prepare = locale => dashboardMode || args.initial_values
      ? prepareReview(binding, event, args, title, base, existing, locale)
      : prepareRegister(binding, args, title, package_ref, base, existing, token, locale);
    let share;
    try { share = await prepare(pageLanguage); }
    catch (failure) {
      // An older bridge may have created the form before saving its share record.
      // Only an explicit specification conflict warrants checking the original contract.
      if (existing || !pageLanguage || failure.cause?.message !== 'page_specification_conflict') throw failure;
      share = await prepare(undefined);
      store.put(scope, 'language', token, 'legacy');
    }
    if (!active(share)) throw error('form_link_expired');
    // Retries must keep the URL that was paired with the original delivery request ID.
    share.origin ??= legacyOrigin;
    share.title ??= title;
    store.put(scope, 'share', token, share);
    const delivery = await deliverLink(binding, event, 'form-' + package_ref, title, share.origin + '/open/' + token);
    return { ...(share.pageId ? { page_id: share.pageId } : { package_ref }), ...delivery };
  }

  async function publishFile(args) {
    if (!args || typeof args.event !== 'string' || !eventMarker.test(args.event) || !validFileName(args.name) ||
        Object.keys(args).some(key => key !== 'event' && key !== 'name')) throw error('invalid_file_arguments');
    const { name } = args;
    const { binding, event } = originalEvent(args.event);
    const token = shareToken(binding, event, name);
    let share = getShare(token);
    if (!share) {
      const { bytes } = readSharedFile(binding.mediaDirectory, name);
      languageFor(token, share);
      share = { account: binding.id, epoch: event.epoch, origin, expiresAt: Date.now() + ttlSeconds * 1000,
        file: { name, sha256: hashFile(bytes) } };
      store.put(scope, 'share', token, share);
    }
    if (!active(share)) throw error('file_link_expired');
    const prefix = localize(languageFor(token, share), '文件 · ', 'File · ');
    return deliverLink(binding, event, 'file-' + token.slice(0, 48), prefix + name.replace(/\bwww\./giu, 'www．'),
      share.origin + '/open/' + token);
  }

  function fileEntryEvent(args) {
    if (!args || typeof args.event !== 'string' || !eventMarker.test(args.event) ||
        Object.keys(args).some(key => key !== 'event' && key !== 'account_id') ||
        (args.account_id !== undefined && !validAlias(args.account_id))) throw error('invalid_file_arguments');
    const { binding, event } = originalEvent(args.event);
    if (args.account_id !== undefined && args.account_id !== binding.id) throw error('original_wechat_event_not_found');
    return { binding, event };
  }

  // In-process only. The public API accepts neither paths nor output streams.
  async function saveOutput({ account, epoch, active: current, id: eventId, source }) {
    const binding = bindings.find(b => b.id === account);
    const key = binding?.libraryKey?.(epoch);
    if (!key || !current()) throw error('files_unavailable');
    const id = createHash('sha256').update(JSON.stringify(['output',key,epoch,eventId,source.name])).digest('hex');
    return myFiles.saveAttachment({ key, id, stillBound: () => current() && binding.libraryKey(epoch) === key,
      download: async () => source });
  }

  function readOutput({account,epoch,id,name}){
    const key=bindings.find(b=>b.id===account)?.libraryKey?.(epoch);
    if(!key)return;
    const archive=createHash('sha256').update(JSON.stringify(['output',key,epoch,id,name])).digest('hex');
    return myFiles.readArchive(key,archive);
  }

  async function openMyFiles(args) {
    const { binding, event } = fileEntryEvent(args);
    if (!filesRoot || !binding.libraryKey?.(event.epoch)) throw error('files_unavailable');
    const token = createHmac('sha256', secret).update(JSON.stringify([binding.id, event.id, 'my-files'])).digest('hex');
    let share = getShare(token);
    if (!share) {
      share = { account: binding.id, epoch: event.epoch, origin, libraryId: randomUUID(), title: myFiles.title,
        expiresAt: Date.now() + Math.min(ttlSeconds, 3600) * 1000 };
      store.put(scope, 'share', token, share);
    }
    if (!active(share)) throw error('file_link_expired');
    const delivery = await deliverLink(binding, event, 'my-files-' + token.slice(0, 48), share.title, share.origin + '/open/' + token);
    return { ...delivery, expires_at: new Date(share.expiresAt).toISOString() };
  }

  async function openWorkbench(args) {
    const { binding, event } = fileEntryEvent(args);
    if (!filesRoot || !binding.libraryKey?.(event.epoch)) throw error('files_unavailable');
    const notices = noticesCommand.test(event.text?.trim() ?? '');
    const key = [binding.id, event.id, 'workbench'];
    const originalToken = createHmac('sha256', secret).update(JSON.stringify(key)).digest('hex');
    const originalShare = getShare(originalToken);
    const token = originalShare && originalShare.origin !== origin
      ? createHmac('sha256', secret).update(JSON.stringify([...key, origin])).digest('hex') : originalToken;
    let share = token === originalToken ? originalShare : getShare(token);
    if (!share) {
      share = { account: binding.id, epoch: event.epoch, origin, libraryId: randomUUID(), workbenchEntry: true,
        notices, title: notices ? localize(language,'打开我的通知','Open my notifications') : localize(language, '打开我的工作台', 'Open my workspace'),
        expiresAt: Date.now() + Math.min(ttlSeconds, 600) * 1000 };
      store.put(scope, 'share', token, share);
    }
    if (!active(share)) throw error('file_link_expired');
    const delivery = await deliverLink(binding, event, 'workbench-' + token.slice(0, 48), share.title,
      share.origin + '/open/' + token);
    return { ...delivery, expires_at: new Date(share.expiresAt).toISOString() };
  }

  async function saveMyFile(args) {
    if (!args || typeof args.event !== 'string' || !eventMarker.test(args.event) ||
        Object.keys(args).some(key => !['event', 'attachment_id', 'account_id'].includes(key)) ||
        (args.account_id !== undefined && !validAlias(args.account_id)) ||
        (args.attachment_id !== undefined && (typeof args.attachment_id !== 'string' || !attachmentId.test(args.attachment_id)))) {
      throw error('invalid_file_arguments');
    }
    const { binding, event } = originalEvent(args.event);
    if (args.account_id !== undefined && args.account_id !== binding.id) throw error('original_wechat_event_not_found');
    const attachments = event.attachments ?? [];
    if (args.attachment_id === undefined && attachments.length > 1) throw error('attachment_selection_required');
    const attachment = args.attachment_id === undefined ? attachments[0] :
      attachments.find(item => item.id === args.attachment_id);
    if (!attachment) throw error('attachment_not_found');
    const key = binding.libraryKey?.(event.epoch);
    const id = createHash('sha256').update(JSON.stringify([key, event.id, attachment.id])).digest('hex');
    const result = await myFiles.saveAttachment({
      key, id, stillBound: () => binding.libraryKey?.(event.epoch) === key,
      async download() {
        let file;
        try {
          file = await binding.channel('weixin_download_attachment', {
            account_id: binding.id, event_id: event.id, attachment_id: attachment.id
          });
        } catch {
          throw error('attachment_download_failed');
        }
        if (file?.attachment_id !== attachment.id || file.type !== attachment.type) throw error('attachment_download_failed');
        return file;
      }
    });
    return { ...result, attachment_id: attachment.id };
  }

  async function deliverLink(binding, event, request_id, title, url) {
    await relayProbe?.ensure(new URL(url).origin);
    let delivery = await binding.channel('weixin_send_message', {
      account_id: binding.id, conversation_id: event.conversation, reply_to: event.id, request_id,
      content: { type: 'link', title, url }
    });
    for (let retry = 0; retry < 6 && ['queued', 'sending'].includes(delivery.state); retry++) {
      await delay(230);
      try {
        delivery = await binding.channel('weixin_delivery_status', { account_id: binding.id, delivery_id: delivery.delivery_id });
      } catch {
        break;
      }
    }
    return { delivery_id: delivery.delivery_id, state: delivery.state };
  }
  async function readResult(args) {
    if (!args || typeof args.event !== 'string' || !eventMarker.test(args.event) ||
        Object.keys(args).some(key => key !== 'event' && key !== 'page_id') ||
        (args.page_id !== undefined && (typeof args.page_id !== 'string' || !reviewPath.test('/p/' + args.page_id)))) {
      throw error('invalid_form_arguments');
    }
    const { binding, event } = originalEvent(args.event);
    let share = getShare(shareToken(binding, event));
    if (args.page_id && share?.pageId !== args.page_id) {
      share = store.all(scope, 'share').map(([, record]) => record).find(record => record.pageId === args.page_id &&
        record.account === binding.id && record.epoch === event.epoch);
    }
    if (!share || share.account !== binding.id || share.epoch !== event.epoch || !binding.allows(share.epoch)) {
      throw error('review_not_found');
    }
    if (share.productRef && event.group) throw error('review_not_found');
    if (share.pageId) return readReview(binding, share);
    if (!share.packageId || args.page_id) throw error('review_not_found');
    const records = (await binding.readPackageRecords?.(share.packageId)) ?? [];
    const latest = records[0];
    return {
      package_id: share.packageId,
      ...(share.packageRef && { package_ref: share.packageRef }),
      ...(share.title && { title: share.title }),
      state: latest ? 'submitted' : 'open',
      count: records.length,
      ...(latest && { record_id: latest.record_id, values: latest.values, submitted_at: latest.submitted_at }),
      records
    };
  }

  async function readReview(binding, share) {
    const result = await binding.pages.result(share.pageId);
    if (result?.page_id !== share.pageId || !['open', 'submitted'].includes(result.state) ||
        (result.state === 'submitted' && !result.submission)) throw error('instant_page_invalid_result');
    const { submission } = result;
    const selection = submission?.product_selection;
    if (submission && share.productRef && (selection?.source_ref !== share.productRef ||
        !Number.isSafeInteger(selection.total_minor) || selection.total_minor !== selection.unit_price_minor * selection.quantity))
      throw error('instant_page_invalid_result');
    let saved_file;
    if (submission && binding.resultDirectory) {
      try {
        saved_file = exportReviewResult({ directory: binding.resultDirectory, pageId: share.pageId, title: share.title,
          createdAt: share.createdAt ?? share.expiresAt - ttlSeconds * 1000, submission });
      } catch { reportExportError(); }
    }
    return { page_id: share.pageId, state: result.state,
      ...(submission && { values: submission.values, submitted_at: submission.submitted_at, ...(selection && {product_selection:selection}) }), ...(saved_file && { saved_file }) };
  }

  return { browser, publish, publishFile, readOutput, saveOutput, openMyFiles, openWorkbench, saveMyFile, readResult, idle: () => Promise.allSettled(pendingExports.values()) };

  async function prepareReview(binding, event, args, title, base, existing, pageLanguage) {
    let page;
    try {
      page = await binding.pages.generate({ request_id: event.id, specification: args.dashboard ? dashboardSpec(args,pageLanguage) : {
        title, purpose: args.product ? (language === 'en' ? 'Confirm interest only. No order or payment.' : '请预览并确认购买意向，不下单、不收款。') : reviewPurpose[pageLanguage ?? defaultLanguage],
        ...(args.product && pageLanguage && {appearance:{locale:pageLanguage}}),
        ...(!args.product && pageLanguage && { appearance: { locale: pageLanguage, translations: { purpose: reviewPurpose } } }),
        fields: args.fields, initial_values: args.initial_values,
        blocks: [...(args.product ? [args.product] : []), ...args.fields.map(({ ref }) => ({ kind: 'input', field_ref: ref }))],
        actions: [args.product ? {kind:'submit_response',reference:'interest',label:language === 'en' ? 'Confirm interest' : '登记购买意向'} : reviewAction]
      } });
    } catch (cause) {
      throw new RequestError('instant_page_rejected_form', { cause });
    }
    const path = URL.parse(page?.url)?.pathname;
    if (!path || !page.page_id || reviewPath.exec(path)?.[1] !== page.page_id) {
      throw error('instant_page_invalid_result');
    }
    if (existing && existing.pageId !== page.page_id) throw error('form_request_conflict');
    return existing ?? { ...base, ...(args.dashboard && {dashboard:true}), ...(args.product && {productRef:args.product.source_ref}), pageId: page.page_id, formPath: path };
  }

  async function prepareRegister(binding, args, title, package_ref, base, existing, token, pageLanguage) {
    let page;
    try {
      page = await binding.pages.openPackage({ package_ref, definition: { label: title, fields: args.fields,
        ...(pageLanguage && { appearance: { locale: pageLanguage } }) } });
    } catch (cause) {
      throw new RequestError('instant_page_rejected_form', { cause });
    }
    const path = URL.parse(page?.form_url)?.pathname;
    const match = path && formPath.exec(path);
    if (!match) throw error('instant_page_invalid_result');
    const listPath = '/w/' + match[1] + '/records';
    if (URL.parse(page?.list_url)?.pathname !== listPath) {
      throw error('instant_page_invalid_result');
    }
    const initial = args.initial_record;
    const share = existing ?? {
      ...base, packageId: match[1], formPath: initial ? listPath : path, ...(initial && { pending: true })
    };
    if (share.packageId !== match[1]) throw error('form_request_conflict');
    if (Boolean(initial) !== (share.formPath === listPath)) throw error('form_request_conflict');
    if (initial) {
      await saveInitialRecord({ page, initial, share, token });
    }
    return share;
  }

  async function saveInitialRecord({ page, initial, share, token }) {
    const localUrl = URL.parse(page.form_url);
    if (localUrl?.protocol !== 'http:' || localUrl.hostname !== '127.0.0.1' || !localUrl.port) {
      throw error('instant_page_invalid_result');
    }
    const values = Object.entries(initial).sort(([left], [right]) => left.localeCompare(right));
    const fingerprint = createHmac('sha256', secret).update(JSON.stringify(values)).digest('hex');
    if (share.recordFingerprint && share.recordFingerprint !== fingerprint) throw error('form_request_conflict');
    if (!share.pending) return;
    if (!share.formToken) {
      const response = await fetch(localUrl, { redirect: 'error', signal: AbortSignal.timeout(3000) });
      const proof = response.ok && formToken.exec(await response.text())?.[1];
      if (!proof) throw error('instant_page_invalid_result');
      const previous = getShare(token);
      if (previous?.recordFingerprint && previous.recordFingerprint !== fingerprint) throw error('form_request_conflict');
      share.formToken = previous?.formToken ?? proof;
      share.recordFingerprint = fingerprint;
      store.put(scope, 'share', token, share);
    }
    const body = new URLSearchParams([['form_token', share.formToken]]);
    for (const [ref, value] of values) body.set('field.' + ref, value);
    const result = await fetch(localUrl, { method: 'POST', headers: { origin: localUrl.origin }, body,
      redirect: 'manual', signal: AbortSignal.timeout(3000) });
    await result.body?.cancel();
    if (result.status !== 303) throw error('instant_page_rejected_initial_record');
    delete share.pending;
  }
}

export function createFormApi({ publish, publishFile, openMyFiles, openWorkbench, saveMyFile, readResult, secret }) {
  const expected = Buffer.from('Bearer ' + secret);
  const routes = new Map([['/v1/forms', publish], ['/v1/forms/result', readResult], ['/v1/files/share', publishFile],
    ['/v1/files/open', openMyFiles], ['/v1/files/save', saveMyFile], ['/v1/workbench/open', openWorkbench]]);
  return createServer({ requestTimeout: 10_000 }, async (req, res) => {
    const send = (status, data) => res.writeHead(status, { ...headers, 'content-type': 'application/json' }).end(JSON.stringify(data));
    const handle = routes.get(req.url);
    if (req.method !== 'POST' || !handle) return send(404, { code: 'not_found' });
    const provided = Buffer.from(req.headers.authorization ?? '');
    if (req.headers.origin || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return send(403, { code: 'scope_denied' });
    }
    if (req.headers['content-type'] !== 'application/json') return send(400, { code: 'invalid_form_arguments' });
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 32768) return send(413, { code: 'invalid_form_arguments' });
        chunks.push(chunk);
      }
      return send(200, await handle(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
    } catch (err) {
      if (err instanceof RequestError) return send(err.message === 'relay_unavailable' ? 503 : 400, { code: err.message });
      if (err instanceof SyntaxError) return send(400, { code: 'invalid_form_arguments' });
      return send(503, { code: 'form_service_unavailable' });
    }
  });
}
