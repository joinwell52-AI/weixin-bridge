import {article} from './offline-article.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { once } from 'node:events';
import { link as hardLink, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const load = path => import(pathToFileURL(join(packageRoot, path)));
const { openStore } = await load('adapters/store.mjs');
const { createFormApi, createFormPublisher, listFormTools, resolveFormRelay } = await load('adapters/conversation/forms.mjs');
const { createPageClient } = await load('adapters/codeflowmu/page-client.mjs');
const { fileFolderScope, fileUserKey } = await load('adapters/conversation/file-folder-grants.mjs');

const origin = 'https://forms.example.test';
const relayOrigins = { free: origin, official: 'https://official.example.test' };
const secret = 'test-form-gateway-capability-do-not-use';
const form = (event, title) => ({ event, title, fields: [{ ref: 'item', label: '项目', type: 'text' }] });

test('微信表单工具公开文档附件选项', () => {
  const [create] = listFormTools('zh-CN');
  const columns = create.inputSchema.properties.fields.items.oneOf.find(field => field.properties.columns).properties.columns;
  assert.ok(columns.items.properties.accept.enum.includes('images_and_documents'));
});

test('我的文件按微信用户隔离，手机可上传下载，管理员授权即时生效且只读', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-my-files-'));
  const shared = join(directory, 'shared');
  const root = join(directory, 'users');
  await Promise.all([mkdir(root), mkdir(shared)]);
  await writeFile(join(shared, '指南.txt'), '授权文件');
  const store = openStore(':memory:');
  const delivered = new Map();
  const source = join(directory, 'inbound.txt');
  await writeFile(source, '微信附件');
  const downloads = [];
  const routeSelections = [];
  const attachment = { id: 'attachment-a', type: 'file' };
  const binding = (id, marker) => ({
    id, epoch: 'first-' + id, userKey: fileUserKey(id),
    pageService: { createAuthenticatedBrowserHandler: () => (_req, res) => res.writeHead(403).end() },
    allows(epoch) { return this.epoch === epoch; },
    libraryKey(epoch) { return this.allows(epoch) ? this.userKey : undefined; },
    workbenchProfile(epoch) {
      assert.equal(epoch, this.epoch);
      return { preferredName: '用户-' + id, conversations: [
        { name: id + '已登记对话', kind: 'codex-queue', selected: true }
      ], waitingWindows: id === 'a' ? [{ label: 'Cursor · 当前窗口' }] : [] };
    },
    selectConversation(epoch, name) {
      if (epoch !== this.epoch || name !== id + '已登记对话') return false;
      routeSelections.push([id, name]);
      return true;
    },
    find(code) {
      if (code === marker) return [{ id: this.epoch, epoch: this.epoch, conversation: 'chat-' + id }];
      if (id === 'a' && ['333333333333', '444444444444', '555555555555'].includes(code)) {
        const attachments = code === '444444444444' ? [attachment, { id: 'attachment-b', type: 'file' }] : [attachment];
        return [{ id: code, epoch: this.epoch, conversation: 'chat-a', attachments }];
      }
      return [];
    },
    async channel(tool, args) {
      if (tool === 'weixin_download_attachment') {
        downloads.push(args);
        return { type: 'file', name: '资料.txt', size: Buffer.byteLength('微信附件'), path: source, attachment_id: args.attachment_id };
      }
      assert.equal(tool, 'weixin_send_message');
      assert.equal(args.conversation_id, 'chat-' + id);
      assert.equal(args.reply_to, this.epoch);
      delivered.set(id, args.content.url);
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  });
  const a = binding('a', '111111111111'), b = binding('b', '222222222222');
  const publisher = createFormPublisher({ origin, secret, store, bindings: [a, b], filesRoot: root,
    reviewDetail:(id,epoch,key)=>id==='a'&&epoch==='first-a'&&key==='a'.repeat(48)?
      {detail:{kind:'文件修改',cwd:'/test',name:'apply_patch',scope:'test',body:'<script>demo</script>'},label:'test',code:'123456',expires:Date.now()+60000}:undefined,
    fileLimits: { maxFileMiB: 1, quotaMiB: 2 } });
  const api = createFormApi({ secret, openMyFiles: publisher.openMyFiles, openWorkbench: publisher.openWorkbench,
    saveMyFile: publisher.saveMyFile });
  for (const server of [publisher.browser, api]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(async () => {
    await Promise.all([publisher.browser, api].map(server => new Promise(done => server.close(done))));
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const issue = (marker, endpoint = '/v1/files/open') => fetch('http://127.0.0.1:' + api.address().port + endpoint, {
    method: 'POST', headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
    body: JSON.stringify({ event: marker })
  });
  const visit = (path, { method = 'GET', cookie, body, type, source = origin, filename, record, range, ifRange, csrf, connect, route, renew, roomAction } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: publisher.browser.address().port, path, method, headers: {
      host: new URL(origin).host, ...(cookie && { cookie }),
      ...(method === 'POST' && { ...(source !== null && { origin: source }), ...(type && { 'content-type': type }) }),
      ...(filename && { 'x-wxbr-file': encodeURIComponent(filename) }), ...(body && { 'content-length': Buffer.byteLength(body) }),
      ...(record && { 'x-wxbr-record': record }),
      ...(csrf && { 'x-wxbr-csrf': csrf }), ...(connect && { 'x-wxbr-connect': '1' }),
      ...(renew && {'x-wxbr-visit':'1'}),
      ...(roomAction && { 'x-wxbr-room-action': '1' }),
      ...(route && { 'x-wxbr-select-route': encodeURIComponent(route) }),
      ...(range && { range }), ...(ifRange && { 'if-range': ifRange })
    } }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', reject);
    req.end(body);
  });
  const publish = async (marker, id) => {
    const response = await issue(marker);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).state, 'accepted');
    return new URL(delivered.get(id)).pathname;
  };
  const codeCookie = response => response.headers['set-cookie'][0].split(';')[0];
  const claimNonce = html => html.match(/name="_csrf" value="([a-f0-9]{64})"/u)?.[1];
  const claim = async (link, cookie, source, previous) => {
    const nonce = previous ?? claimNonce((await visit(link, { cookie })).body);
    return visit(link, { method: 'POST', cookie, type: 'application/x-www-form-urlencoded', source,
      body: new URLSearchParams({ _csrf: nonce ?? '' }).toString() });
  };
  const started = Date.now();
  const issued = await issue('111111111111');
  assert.equal(issued.status, 200);
  const { state, expires_at } = await issued.json();
  assert.equal(state, 'accepted');
  const expiresAt = Date.parse(expires_at);
  assert.ok(expiresAt >= started + 60 * 60_000 && expiresAt <= Date.now() + 60 * 60_000);
  const url = new URL(delivered.get(a.id)).pathname;
  assert.equal(await publish('111111111111', a.id), url);
  const first = await visit(url);
  const link = first.headers.location;
  const pending = codeCookie(first);
  assert.equal((await visit(link)).status, 403);
  const landing = (await visit(link, { cookie: pending })).body;
  assert.match(landing, /打开我的文件/);
  assert.equal((await claim(link, pending, null, 'bad')).status, 403);
  assert.equal((await claim(link, pending, 'https://other.example')).status, 403);
  const claimed = await claim(link, pending, null);
  assert.equal(claimed.status, 303);
  const session = codeCookie(claimed);
  assert.equal((await claim(link, pending, null, claimNonce(landing))).status, 403);
  assert.equal((await visit(url)).headers['set-cookie'], undefined);
  const filesPage = await visit(link, { cookie: session });
  assert.match(filesPage.body, /type="file" multiple required/u);
  const script = filesPage.body.match(/<script>([\s\S]+)<\/script>/u)[1];
  assert.ok(filesPage.headers['content-security-policy'].includes('sha256-' + createHash('sha256').update(script).digest('base64')));
  const csrf = filesPage.body.match(/data-csrf="([a-f0-9]{64})"/u)[1];
  const upload = (filename, body, path = link, cookie = session) =>
    visit(path, { method: 'POST', cookie, body, filename, type: 'application/octet-stream', source: null, csrf });
  assert.equal((await visit(link, { method: 'POST', cookie: session, body: 'bad', filename: 'bad.txt',
    type: 'application/octet-stream', source: null })).status, 403);
  assert.equal((await upload('../outside.txt', 'forbidden')).status, 400);
  assert.equal((await upload('资料.txt', '手机上传')).status, 201);
  assert.equal((await upload('资料.txt', '不能覆盖')).status, 409);
  assert.equal(await readFile(join(root, a.userKey, '资料.txt'), 'utf8'), '手机上传');
  store.put(fileFolderScope, a.userKey, '指导资料', { name: '指导资料', directory: shared });
  const listing = await visit(link, { cookie: session });
  assert.match(listing.body, /指导资料 · 只读/);
  assert.match(listing.body, /指南.txt/);
  const [personalLink, grantedLink] = [...listing.body.matchAll(/href="([^"?]+)"/gu)].map(match => match[1]);
  assert.deepEqual([...listing.body.matchAll(/class="rename" method="post" action="[^"]+" data-record="([^"]+)"/gu)].map(match => match[1]),
    [basename(personalLink)]);
  const rename = (path, filename, options = {}) => visit(link, {
    method: 'POST', cookie: session, filename, csrf, record: basename(path), ...options
  });
  assert.equal((await rename(personalLink, '越界.txt', { csrf: undefined })).status, 403);
  assert.equal((await rename(personalLink, '越界.txt', { source: 'https://other.example' })).status, 403);
  assert.equal((await rename(personalLink, '../越界.txt')).status, 400);
  assert.equal((await rename(personalLink, 'NUL.txt')).status, 400);
  assert.equal((await rename(grantedLink, '改名.txt')).status, 404);
  const personalPreview = await visit(personalLink, { cookie: session });
  assert.equal(personalPreview.body, '手机上传');
  assert.equal(personalPreview.headers['content-type'], 'text/plain; charset=utf-8');
  assert.match(personalPreview.headers['content-disposition'], /^inline/u);
  const download = await visit(grantedLink + '?download=1', { cookie: session });
  assert.equal(download.body, '授权文件');
  assert.match(download.headers['content-disposition'], /^attachment/);
  const range = await visit(grantedLink, { cookie: session, range: 'bytes=0-5', ifRange: download.headers.etag });
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], 'bytes 0-5/12');
  assert.equal(range.body, '授权');
  assert.equal((await visit(grantedLink, { cookie: session, range: 'bytes=100-' })).status, 416);
  assert.equal((await visit(grantedLink, { cookie: session, range: 'bytes=0-5', ifRange: '"old"' })).body, '授权文件');
  assert.equal((await upload('指南.txt', '试图写入', grantedLink)).status, 404);
  assert.equal(await readFile(join(shared, '指南.txt'), 'utf8'), '授权文件');

  assert.equal((await upload('工作包.zip', 'zip contents')).status, 201);
  assert.equal((await upload('错误图片.png', 'not a PNG')).status, 201);
  assert.equal((await upload('资料.pdf', '%PDF-1.4\n')).status, 201);
  const allRows = (await visit(link, { cookie: session })).body;
  const row = filename => allRows.split('<li><strong>' + filename + '</strong>')[1].split('</li>')[0];
  for (const filename of ['工作包.zip', '错误图片.png']) {
    assert.doesNotMatch(row(filename), />预览</u);
    const downloadPath = row(filename).match(/href="([^"]+\?download=1)">下载/u)[1];
    const result = await visit(downloadPath, { cookie: session });
    assert.equal(result.status, 200);
    assert.match(result.headers['content-disposition'], /^attachment/u);
  }
  const pdfPath = row('资料.pdf').match(/href="([^"]+)">预览/u)[1];
  const pdf = await visit(pdfPath, { cookie: session });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(pdf.headers['content-disposition'], /^inline/u);
  assert.match(row('资料.pdf'), /\?download=1">下载/u);

  assert.equal((await upload('超限.bin', Buffer.alloc(1024 * 1024 + 1))).status, 413);
  assert.equal((await upload('数据一.bin', Buffer.alloc(1024 * 1024))).status, 201);
  assert.equal((await upload('数据二.bin', Buffer.alloc(1024 * 1024))).status, 507);
  assert.ok((await readdir(join(root, a.userKey))).every(name => !name.startsWith('.') && name !== '超限.bin' && name !== '数据二.bin'));
  const archive = async (args, authenticated = true) => {
    const response = await fetch('http://127.0.0.1:' + api.address().port + '/v1/files/save', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(authenticated && { authorization: 'Bearer ' + secret }) },
      body: JSON.stringify(args)
    });
    return { status: response.status, body: await response.json() };
  };
  const args = { event: '333333333333', account_id: 'a' };
  assert.equal((await archive(args, false)).status, 403);
  assert.equal((await archive({ ...args, account_id: 'b' })).body.code, 'original_wechat_event_not_found');
  assert.equal((await archive({ ...args, path: source })).body.code, 'invalid_file_arguments');
  assert.equal((await archive({ event: '111111111111' })).body.code, 'attachment_not_found');
  assert.equal((await archive({ event: '444444444444' })).body.code, 'attachment_selection_required');
  assert.equal((await archive({ ...args, attachment_id: 'unknown' })).body.code, 'attachment_not_found');
  const saved = await archive(args);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.size, Buffer.byteLength('微信附件'));
  assert.equal(saved.body.attachment_id, attachment.id);
  assert.match(saved.body.name, /^资料-[a-f0-9]{12}\.txt$/u);
  assert.equal(await readFile(join(root, a.userKey, saved.body.name), 'utf8'), '微信附件');
  assert.equal(await readFile(join(root, a.userKey, '资料.txt'), 'utf8'), '手机上传');
  assert.deepEqual(await archive(args), saved);
  const restarted = createFormPublisher({ origin, secret, store, bindings: [a, b], filesRoot: root });
  assert.deepEqual(await restarted.saveMyFile(args), saved.body);
  assert.deepEqual(downloads, [{ account_id: 'a', event_id: args.event, attachment_id: attachment.id }]);
  const fileLink = async filename => {
    const html = (await visit(link, { cookie: session })).body;
    return html.split('<li><strong>' + filename + '</strong>')[1].match(/href="([^"?]+)"/u)[1];
  };
  const raw='<html><script>alert(1)</script></html>';
  await writeFile(join(root,a.userKey,'网页.html'),raw);
  const htmlLink=await fileLink('网页.html');
  const staticPreview=await visit(htmlLink,{cookie:session,range:'bytes=0-5'});
  assert.equal(staticPreview.status,200);
  assert.match(staticPreview.headers['content-security-policy'],/^sandbox; default-src 'none'/);
  assert.equal(staticPreview.headers['content-type'],'text/html; charset=utf-8');
  assert.equal((await visit(htmlLink)).status,403);
  assert.match((await visit(htmlLink+'?download=1',{cookie:session})).headers['content-disposition'],/^attachment/);
  await rm(join(root,a.userKey,'网页.html'));
  const archivedLink = await fileLink(saved.body.name);
  assert.equal((await rename(archivedLink, '资料.txt')).status, 409);
  assert.equal((await visit(archivedLink, { cookie: session })).body, '微信附件');
  assert.equal((await rename(archivedLink, '微信归档.txt')).status, 204);
  assert.equal((await visit(archivedLink, { cookie: session })).status, 404);
  assert.equal(await readFile(join(root, a.userKey, '微信归档.txt'), 'utf8'), '微信附件');
  assert.deepEqual(await restarted.saveMyFile(args), { ...saved.body, name: '微信归档.txt' });
  const personalFolder = join(root, a.userKey);
  const beforeLink = await stat(join(personalFolder, '微信归档.txt'), { bigint: true });
  store.put('weixin-forms', 'personal-file-rename', a.userKey,
    { from: '微信归档.txt', name: '微信归档.TXT', device: String(beforeLink.dev), inode: String(beforeLink.ino) });
  const renamedLink = await fileLink('微信归档.txt');
  assert.equal((await rename(renamedLink, '微信归档.TXT')).status, 204);
  assert.ok((await readdir(join(root, a.userKey))).includes('微信归档.TXT'));
  assert.deepEqual(await restarted.saveMyFile(args), { ...saved.body, name: '微信归档.TXT' });
  assert.equal(downloads.length, 1);

  const beforeRestart = '微信归档.TXT', afterRestart = '恢复后的归档.txt';
  const info = await stat(join(personalFolder, beforeRestart), { bigint: true });
  store.put('weixin-forms', 'personal-file-rename', a.userKey,
    { from: beforeRestart, name: afterRestart, device: String(info.dev), inode: String(info.ino) });
  await hardLink(join(personalFolder, beforeRestart), join(personalFolder, afterRestart));
  assert.deepEqual(await restarted.saveMyFile(args), { ...saved.body, name: afterRestart });
  assert.ok(!(await readdir(personalFolder)).includes(beforeRestart));
  assert.equal(store.get('weixin-forms', 'personal-file-rename', a.userKey), null);
  assert.equal(downloads.length, 1);
  const selected = await archive({ event: '444444444444', attachment_id: 'attachment-b' });
  assert.equal(selected.status, 200);
  assert.equal(selected.body.attachment_id, 'attachment-b');
  a.epoch = 'temporarily_unbound';
  const originalFind = a.find;
  a.find = code => {
    const matches = originalFind.call(a, code);
    return matches.map(event => ({ ...event, epoch: 'first-a' }));
  };
  assert.equal((await archive({ event: '555555555555' })).body.code, 'files_unavailable');
  a.epoch = 'first-a';
  a.find = originalFind;
  assert.equal((await visit('/workbench/profile')).status, 401);
  assert.equal((await visit('/workbench/files')).headers.location, '/workbench');
  const remember = await visit(link, { method: 'POST', cookie: session, type: 'application/x-www-form-urlencoded',
    body: new URLSearchParams({ _csrf: csrf, remember: '1' }).toString() });
  assert.equal(remember.status, 303);
  assert.equal(remember.headers.location, '/workbench');
  const aDeviceHeader = remember.headers['set-cookie'].find(value => value.startsWith('wxbr_workbench='));
  assert.match(aDeviceHeader, /Path=\/workbench; Max-Age=864000; Secure; HttpOnly; SameSite=Lax/u);
  const aDevice = aDeviceHeader.split(';')[0];
  assert.equal((await visit('/workbench/profile', { cookie: session })).status, 401);
  const poll = await visit('/workbench/profile',{cookie:aDevice});
  assert.equal(poll.headers['set-cookie'],undefined);
  const own=JSON.parse(poll.body);
  const token=aDevice.split('=')[1].split('.')[0];
  const current=()=>store.get('weixin-forms','share',token);
  const expiry=current().expiresAt;
  a.loginDays=()=>2;
  const renewed=await visit('/workbench/profile',{cookie:aDevice,renew:true});
  assert.equal(renewed.headers['set-cookie'].length,2);
  for(const h of renewed.headers['set-cookie'])assert.match(h,/Max-Age=172800;/);
  assert.equal(current().expiresAt,expiry);
  assert.ok(Math.abs(current().workbenchUntil-Date.now()-172800000)<5000);
  delete a.loginDays;
  assert.deepEqual(own.conversations, [{ name: 'a已登记对话', kind: 'codex-queue', selected: true }]);
  assert.equal(own.preferredName, '用户-a');
  assert.deepEqual(own.waitingWindows, [{ label: 'Cursor · 当前窗口' }]);
  const chooseRoute = (cookie, csrf, name, source = origin) => visit('/workbench/profile', {
    method: 'POST', cookie, csrf, source, route: name
  });
  assert.equal((await chooseRoute(aDevice, own.csrf, 'a已登记对话', 'https://other.example')).status, 403);
  assert.equal((await chooseRoute(aDevice, own.csrf, 'b已登记对话')).status, 409);
  assert.equal((await chooseRoute(aDevice, own.csrf, 'a已登记对话')).status, 204);
  assert.deepEqual(routeSelections, [['a', 'a已登记对话']]);
  const entryFromWorkbench = await visit('/workbench/files', { cookie: aDevice });
  assert.equal(entryFromWorkbench.headers.location, link);
  const deskFilesPage=await visit(link,{cookie:codeCookie(entryFromWorkbench)});
  assert.match(deskFilesPage.body,/资料.txt/u);
  assert.ok(deskFilesPage.body.includes('class="workspace-back" href="/workbench">‹ 返回工作台'));
  const bEntry = await visit(await publish('222222222222', b.id));
  const bPending = codeCookie(bEntry);
  const bLanding = await visit(bEntry.headers.location, { cookie: bPending });
  const bPaired = await visit(bEntry.headers.location, { method: 'POST', cookie: bPending, source: 'null',
    type: 'application/x-www-form-urlencoded',
    body: new URLSearchParams({ _csrf: claimNonce(bLanding.body), remember: '1' }).toString() });
  assert.equal(bPaired.status, 303);
  assert.equal(bPaired.headers.location, '/workbench');
  const bSession = codeCookie(bPaired);
  assert.equal((await rename(personalLink, '跨账户改名.txt', { cookie: bSession })).status, 403);
  const bDevice = bPaired.headers['set-cookie'][1].split(';')[0];
  const detailUrl='/workbench/profile?approval='+'a'.repeat(48);
  assert.equal((await visit(detailUrl)).status,401);
  assert.equal((await visit(detailUrl,{cookie:bDevice})).status,403);
  const review=await visit(detailUrl,{cookie:aDevice});
  assert.equal(review.status,200);
  assert.match(review.headers['cache-control'],/no-store/);
  assert.match(review.body,/&lt;script&gt;demo/);
  assert.match(review.body,/允许一次 123456/);
  const other = JSON.parse((await visit('/workbench/profile', { cookie: bDevice })).body);
  const reportUrl='/workbench/profile?report=demo';
  const serveReport=(_,id)=>id==='demo'?{stamp:1,body:'<html><main>report data</main></html>'}:null;
  a.desk=serveReport;
  const report=await visit(reportUrl,{cookie:aDevice});
  assert.equal(report.status,200);
  assert.ok(report.body.includes('href="/workbench"'));
  assert.match(report.headers['content-security-policy'],/sandbox/);
  assert.match(report.headers['cache-control'],/no-store/);
  assert.equal((await visit(reportUrl)).status,401);
  assert.equal((await visit(reportUrl,{cookie:bDevice})).status,403);
  a.desk=()=>null;
  assert.equal((await visit(reportUrl,{cookie:aDevice})).status,403);
  assert.equal(other.preferredName, '用户-b');
  assert.deepEqual(other.conversations.map(target => target.name), ['b已登记对话']);
  assert.deepEqual(other.waitingWindows, []);
  assert.doesNotMatch((await visit(bEntry.headers.location, { cookie: bSession })).body, /资料.txt|资料-[a-f0-9]|指南.txt/u);
  assert.equal((await visit(grantedLink, { cookie: bSession })).status, 403);
  store.put(fileFolderScope, a.userKey, '指导资料', null);
  assert.equal((await visit(grantedLink, { cookie: session })).status, 404);
  const shareId = session.split('=')[1].split('.')[0];
  const connectedShare = store.get('weixin-forms', 'share', shareId);
  store.put('weixin-forms', 'share', shareId, { ...connectedShare, expiresAt: Date.now() - 1 });
  assert.equal((await visit(url)).status, 410);
  assert.equal((await visit('/workbench/profile', { cookie: aDevice })).status, 200);
  assert.equal((await visit(link, { cookie: session })).status, 200);
  assert.equal((await visit('/workbench/profile', { method: 'POST', cookie: aDevice, csrf: own.csrf, source: 'https://other.example' })).status, 403);
  assert.equal((await visit('/workbench/profile', { method: 'POST', cookie: aDevice })).status, 403);
  assert.equal((await visit('/workbench/profile', { method: 'POST', cookie: aDevice, csrf: own.csrf })).status, 204);
  assert.equal((await visit('/workbench/profile', { cookie: aDevice })).status, 401);
  a.desk=serveReport;
  assert.equal((await visit(reportUrl,{cookie:aDevice})).status,401);
  assert.equal((await visit('/workbench/profile', { cookie: bDevice })).status, 200);
  a.epoch = 'rebound-a';
  assert.equal((await visit(link, { cookie: session })).status, 403);
  const reopened = await visit(await publish('111111111111', a.id));
  assert.match((await visit(reopened.headers.location, {
    cookie: codeCookie(await claim(reopened.headers.location, codeCookie(reopened)))
  })).body, /资料.txt/);

  const workspace = await issue('111111111111', '/v1/workbench/open');
  assert.equal(workspace.status, 200);
  assert.equal((await workspace.json()).state, 'accepted');
  const workspacePage = await visit('/workbench');
  assert.equal(workspacePage.status, 200);
  assert.doesNotMatch(workspacePage.body, /create-room-form|new-room-name|新建群聊线路|action: 'create'/u);
  assert.match(workspacePage.body, /id="room-list"/u);
  assert.match(workspacePage.headers['content-security-policy'], /(?:^|; )img-src data:;/u);
  const brand = workspacePage.body.match(/<img class="brand" src="data:image\/jpeg;base64,([\w+/=]+)"[^>]+alt="微信桥 · Weixin Bridge">/u);
  assert.ok(brand);
  assert.deepEqual(Buffer.from(brand[1], 'base64'), await readFile(join(packageRoot, 'examples/assets/weixin-bridge-workbench-logo.jpg')));
  const workspacePath = new URL(delivered.get(a.id)).pathname;
  assert.notEqual(workspacePath, reopened.headers.location);
  const preview = await visit(workspacePath, { method: 'HEAD' });
  assert.equal(preview.headers.location, '/workbench');
  assert.equal(preview.headers['set-cookie'], undefined);
  const initialNavigation = await visit(workspacePath);
  assert.equal(initialNavigation.headers.location, '/workbench#wechat');
  const pendingWorkspace = codeCookie(initialNavigation);
  assert.match(pendingWorkspace, /^wxbr_workbench_pending=/u);
  assert.equal((await visit('/workbench/profile', { cookie: pendingWorkspace })).status, 401);
  assert.equal((await visit(workspacePath)).headers.location, '/workbench#wechat');
  const connect = (source = origin) => visit('/workbench/profile',
    { method: 'POST', cookie: pendingWorkspace, connect: true, source });
  assert.equal((await connect('https://other.example')).status, 403);
  const loggedIn = await connect();
  assert.equal(loggedIn.status, 204);
  const device = loggedIn.headers['set-cookie'][1].split(';')[0];
  assert.equal((await connect()).status, 401);
  assert.equal((await visit(workspacePath)).headers.location, '/workbench');
  const ownProfile = JSON.parse((await visit('/workbench/profile', { cookie: device })).body);
  assert.equal(ownProfile.preferredName, '用户-a');
  const staleCreate = await visit('/workbench/profile', {
    method: 'POST', cookie: device, csrf: ownProfile.csrf, roomAction: true, type: 'application/json',
    body: JSON.stringify({ action: 'create', name: 'old mobile page' })
  });
  assert.equal(staleCreate.status, 403);
  assert.equal(JSON.parse(staleCreate.body).code, 'host_chat_required');
  const ownFiles = await visit('/workbench/files', { cookie: device });
  assert.match((await visit(ownFiles.headers.location, { cookie: codeCookie(ownFiles) })).body, /资料.txt/u);
});

test('页面转发模式选择指定的 HTTPS 入口并兼容旧配置', () => {
  assert.equal(resolveFormRelay({ relayMode: 0, relayOrigins }).origin, relayOrigins.free);
  assert.equal(resolveFormRelay({ relayMode: 1, relayOrigins }).origin, relayOrigins.official);
  assert.equal(resolveFormRelay({ publicOrigin: origin }).origin, origin);
  assert.equal(resolveFormRelay({ relayMode: 1, relayOrigins: { official: relayOrigins.official },
    publicOrigin: origin }).legacyOrigin, origin);
  for (const relayMode of [2, '0', null]) {
    assert.throws(() => resolveFormRelay({ relayMode, relayOrigins }), /invalid_form_relay_mode/);
  }
  assert.throws(() => resolveFormRelay({ relayMode: 0, relayOrigins: { official: origin } }), /invalid_form_relay_origin/);
  for (const free of ['http://example.test', 'https://example.test/path', 'https://user@example.test']) {
    assert.throws(() => resolveFormRelay({ relayMode: 0, relayOrigins: { free } }), /invalid_form_relay_origin/);
  }
});

test('工作表发布按微信原事件投递，隔离另一账号并在绑定撤销后关闭旧链接', async t => {
  const store = openStore(':memory:');
  const pdfDirectory = await mkdtemp(join(tmpdir(), 'wxbr-pdf-'));
  const deliveries = [];
  const binding = (id, marker, packageId) => ({
    id, live: true, identity: { principal: id },
    pageService: { createAuthenticatedBrowserHandler({ authenticate }) {
      return (req, res) => res.writeHead(authenticate(req) ? 200 : 403).end();
    } },
    pages: { async openPackage() {
      return { form_url: 'http://localhost/w/' + packageId + '/form', list_url: 'http://localhost/w/' + packageId + '/records' };
    } },
    allows(epoch) { return this.live && epoch === id; },
    find: token => token === marker ? [{ id: 'event-' + id, conversation: 'chat-' + id, epoch: id }] : [],
    async channel(_name, args) {
      deliveries.push(args);
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  });
  const a = binding('one', '111111111111', '10000000-0000-4000-8000-000000000001');
  const b = binding('two', '222222222222', '10000000-0000-4000-8000-000000000002');
  const publisherOptions = { secret, store, bindings: [a, b], pdfDirectory, formLinkTtlSeconds: 7200 };
  const { publish, browser } = createFormPublisher({ ...resolveFormRelay({ relayMode: 0, relayOrigins }), ...publisherOptions });
  const switched = createFormPublisher({
    ...resolveFormRelay({ relayMode: 1, relayOrigins, publicOrigin: origin }), ...publisherOptions, formLinkTtlSeconds: 1800, language: 'en'
  });
  const api = createFormApi({ publish, secret });
  const servers = [browser, api, switched.browser];
  t.after(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    store.close();
    await rm(pdfDirectory, { recursive: true, force: true });
  });
  for (const server of servers) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }

  const first = await publish(form('111111111111', '第一张表'));
  assert.deepEqual(await publish(form('111111111111', '第一张表')), first);
  await publish(form('222222222222', '第二张表'));
  assert.deepEqual(deliveries.map(item => [item.account_id, item.conversation_id, item.reply_to]),
    [['one', 'chat-one', 'event-one'], ['one', 'chat-one', 'event-one'], ['two', 'chat-two', 'event-two']]);
  assert.equal(deliveries[0].content.url, deliveries[1].content.url);
  assert.notEqual(deliveries[0].content.url, deliveries[2].content.url);
  await assert.rejects(publish(form('333333333333', '未知消息')), /original_wechat_event_not_found/);

  const get = (path, cookie, { server = browser, requestedOrigin = origin } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path,
      headers: { host: new URL(requestedOrigin).host, ...(cookie && { cookie }) } }, res => {
      res.resume();
      resolve(res);
    });
    req.on('error', reject);
    req.end();
  });
  const pathA = new URL(deliveries[0].content.url).pathname;
  const pathB = new URL(deliveries[2].content.url).pathname;
  const firstEntry = await get(pathA);
  const secondEntry = await get(pathB);
  assert.equal(firstEntry.statusCode, 303);
  assert.equal(secondEntry.statusCode, 303);
  const maxAge = Number(/Max-Age=(\d+)/u.exec(firstEntry.headers['set-cookie'][0])[1]);
  assert.ok(maxAge >= 7190 && maxAge <= 7200);
  const cookieA = firstEntry.headers['set-cookie'][0].split(';')[0];
  assert.equal((await get(firstEntry.headers.location, cookieA)).statusCode, 200);
  assert.equal((await get(secondEntry.headers.location, cookieA)).statusCode, 403);
  const csvA = firstEntry.headers.location.replace(/\/form$/u, '/records.csv');
  const csvB = secondEntry.headers.location.replace(/\/form$/u, '/records.csv');
  assert.equal((await get(csvA, cookieA)).statusCode, 200);
  assert.equal((await get(csvB, cookieA)).statusCode, 403);
  assert.equal((await get(csvA)).statusCode, 403);
  const attachment = '/records/10000000-0000-4000-8000-000000000003/attachments/10000000-0000-4000-8000-000000000004';
  const imageA = firstEntry.headers.location.replace(/\/form$/u, attachment);
  const imageB = secondEntry.headers.location.replace(/\/form$/u, attachment);
  assert.equal((await get(imageA, cookieA)).statusCode, 200);
  assert.equal((await get(imageB, cookieA)).statusCode, 403);
  assert.equal((await get(imageA)).statusCode, 403);
  assert.equal((await get('/v1/forms', cookieA)).statusCode, 404);

  const pdfCode = 'a'.repeat(64);
  const pdfName = '说明书.pdf';
  const bytes = Buffer.from('%PDF-1.7\nsynthetic fixture');
  const outgoing = join(pdfDirectory, 'outgoing');
  await mkdir(outgoing);
  const pdfPath = join(outgoing, pdfName);
  await writeFile(pdfPath, bytes);
  store.put('weixin-forms', 'share', pdfCode, { account: a.id, epoch: a.id, expiresAt: Date.now() + 60_000,
    pdf: { name: pdfName, sha256: createHash('sha256').update(bytes).digest('hex') } });
  const pdf = await get('/open/' + pdfCode);
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.equal(Number(pdf.headers['content-length']), bytes.length);
  assert.match(pdf.headers['content-disposition'], /^inline;/u);
  await writeFile(pdfPath, Buffer.from('%PDF-1.7\nchanged'));
  assert.equal((await get('/open/' + pdfCode)).statusCode, 404);
  await writeFile(pdfPath, bytes);

  assert.deepEqual(await switched.publish(form('111111111111', '第一张表')), first);
  assert.equal(deliveries.at(-1).content.url, deliveries[0].content.url);
  const afterRestart = await get(pathA, undefined, { server: switched.browser, requestedOrigin: relayOrigins.official });
  const originalMaxAge = Number(/Max-Age=(\d+)/u.exec(afterRestart.headers['set-cookie'][0])[1]);
  assert.ok(originalMaxAge >= 7190 && originalMaxAge <= 7200);
  const firstCode = pathA.slice('/open/'.length);
  const preUpgradeShare = store.get('weixin-forms', 'share', firstCode);
  delete preUpgradeShare.origin;
  store.put('weixin-forms', 'share', firstCode, preUpgradeShare);
  assert.deepEqual(await switched.publish(form('111111111111', '第一张表')), first);
  assert.equal(deliveries.at(-1).content.url, deliveries[0].content.url);

  b.find = marker => marker === '444444444444' ? [{ id: 'new-event', conversation: 'chat-two', epoch: 'two' }] : [];
  await switched.publish(form('444444444444', '切换后的表'));
  const newLink = new URL(deliveries.at(-1).content.url);
  assert.equal(newLink.origin, relayOrigins.official);
  assert.equal((await get(newLink.pathname, null, { server: switched.browser })).statusCode, 404);
  assert.equal((await get(newLink.pathname, null, { server: switched.browser, requestedOrigin: newLink.origin })).statusCode, 303);
  assert.equal((await get('/open/' + pdfCode, null,
    { server: switched.browser, requestedOrigin: newLink.origin })).statusCode, 200);

  a.live = false;
  assert.equal((await get(pathA)).statusCode, 410);
  assert.equal((await get(firstEntry.headers.location, cookieA)).statusCode, 403);
  assert.equal((await get('/open/' + pdfCode)).statusCode, 410);

  const privateUrl = 'http://127.0.0.1:' + api.address().port + '/v1/forms';
  const denied = await fetch(privateUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(form('222222222222', '不能授权')) });
  assert.equal(denied.status, 403);
  await denied.body?.cancel();
});

test('文件链接按原账号投递，图片可预览，文档只能下载，已修改的文件不再提供', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wxbr-file-links-'));
  const store = openStore(':memory:');
  const deliveries = [];
  const a = {
    id: 'one', live: true, mediaDirectory: join(root, 'one'),
    pageService: { createAuthenticatedBrowserHandler: () => () => assert.fail('file link reached the page handler') },
    find: marker => marker === '111111111111' ? [{ id: 'event-one', conversation: 'chat-one', epoch: 'one' }] : [],
    allows(epoch) { return this.live && epoch === this.id; },
    async channel(name, args) {
      assert.equal(name, 'weixin_send_message');
      deliveries.push(args);
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  };
  const b = { ...a, id: 'two', mediaDirectory: join(root, 'two'),
    find: marker => marker === '222222222222' ? [{ id: 'event-two', conversation: 'chat-two', epoch: 'two' }] : [] };
  const { browser, publishFile } = createFormPublisher({ origin, secret, store, bindings: [a, b] });
  const api = createFormApi({ publishFile, secret });
  t.after(async () => {
    await Promise.all([browser, api].map(server => new Promise(resolve => server.close(resolve))));
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  for (const server of [browser, api]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  const outgoing = join(a.mediaDirectory, 'outgoing');
  await mkdir(outgoing, { recursive: true });
  await mkdir(b.mediaDirectory);
  const files = [
    { name: '照片.png', bytes: Buffer.from('89504e470d0a1a0a', 'hex'), mime: 'image/png', disposition: 'inline' },
    { name: '说明.md', bytes: Buffer.from('# 标题\n示例内容'), mime: 'text/plain; charset=utf-8', disposition: 'attachment' },
    { name:'报告.html',bytes:article({title:'测试',sections:[{heading:'一',text:'正文'}]}),mime:'text/html; charset=utf-8',disposition:'inline' },
    { name: '资料.doc', bytes: Buffer.from('d0cf11e0a1b11ae1', 'hex'), mime: 'application/msword', disposition: 'attachment' },
    { name: '资料.docx', bytes: Buffer.from('504b0304', 'hex'),
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', disposition: 'attachment' }
  ];
  for (const { name, bytes } of files) await writeFile(join(outgoing, name), bytes);
  await writeFile(join(outgoing, '页面.html'), 'not available through this origin');
  await writeFile(join(outgoing, '不是真图片.png'), 'invalid image bytes');

  const args = name => ({ event: '111111111111', name });
  const privateUrl = 'http://127.0.0.1:' + api.address().port + '/v1/files/share';
  const send = (name, authenticated = true) => fetch(privateUrl, { method: 'POST', headers: {
    'content-type': 'application/json', ...(authenticated && { authorization: 'Bearer ' + secret })
  }, body: JSON.stringify(args(name)) });
  const visit = (path, method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: browser.address().port, path, method,
      headers: { host: new URL(origin).host } }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end();
  });

  const denied = await send(files[0].name, false);
  assert.equal(denied.status, 403);
  await denied.body?.cancel();
  assert.equal((await visit('/v1/files/share', 'POST')).status, 404);
  assert.equal((await visit('/outgoing/' + encodeURIComponent(files[0].name))).status, 404);
  for (const [name, code] of [['页面.html', 'unsupported_file_type'], ['不是真图片.png', 'file_type_mismatch'],
    ['../照片.png', 'invalid_file_arguments']]) {
    await assert.rejects(publishFile(args(name)), new RegExp(code, 'u'));
  }
  await assert.rejects(publishFile({ event: '222222222222', name: files[0].name }), /file_unavailable/u);

  const paths = [];
  for (const file of files) {
    const issued = await send(file.name);
    assert.equal(issued.status, 200);
    assert.equal((await issued.json()).state, 'accepted');
    const message = deliveries.at(-1);
    assert.equal(message.account_id, 'one');
    assert.equal(message.conversation_id, 'chat-one');
    assert.equal(message.reply_to, 'event-one');
    const link = new URL(message.content.url);
    assert.equal(link.origin, origin);
    assert.match(link.pathname, /^\/open\/[a-f0-9]{64}$/u);
    paths.push(link.pathname);
    const downloaded = await visit(link.pathname);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers['content-type'], file.mime);
    assert.ok(downloaded.headers['content-disposition'].startsWith(file.disposition + ';'));
    assert.match(downloaded.headers['content-disposition'], /filename\*=UTF-8''/u);
    assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');
    if(file.name.endsWith('.html'))assert.match(downloaded.headers['content-security-policy'],/^sandbox allow-scripts;.*script-src 'sha256-/);
    assert.deepEqual(downloaded.body, file.bytes);
    assert.equal((await visit(link.pathname, 'HEAD')).body.length, 0);
  }
  assert.equal(new Set(paths).size, files.length);
  const firstDelivery = deliveries[0];
  const repeated = await publishFile(args(files[0].name));
  assert.equal(repeated.delivery_id, firstDelivery.request_id);
  assert.deepEqual(deliveries.at(-1), firstDelivery);
  await writeFile(join(outgoing, files[1].name), 'changed');
  assert.equal((await visit(paths[1])).status, 404);
  a.live = false;
  assert.equal((await visit(paths[0])).status, 410);
});

const ipmEntry = process.env.WX_TEST_IPM_ENTRY;
test('真实即页支持预填核对、登记册修订及按原账号回读', { skip: !ipmEntry }, async t => {
  const { createPageService } = await import(pathToFileURL(resolve(dirname(ipmEntry), '../src/service.mjs')));
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-review-'));
  const contextFile = join(directory, 'context.json');
  const identity = { principal: 'one', workspace: 'weixin-codex', task: 'mobile-forms' };
  await writeFile(contextFile, JSON.stringify({ ...identity, fields: {}, actions: {}, facts: {}, tables: {} }));
  const pageService = createPageService({ directory: join(directory, 'pages'), contextFile, capability: secret });
  const store = openStore(join(directory, 'wx.sqlite'));
  const event = { id: randomUUID(), conversation: 'original', epoch: 'first' };
  const dashEvent={...event,id:randomUUID()};
  const followup = { ...event, id: randomUUID() };
  const registration = { ...event, id: randomUUID() };
  const own = '111111111111', later = '222222222222', other = '333333333333', register = '444444444444';
  const events = new Map([[own, event], [later, followup], [register, registration]]);
  const pages = createPageClient({ entry: ipmEntry, port: String(await pageService.listen()), capability: secret });
  let link;
  const binding = {
    id: 'one', pageService, pages, identity, live: true,
    resultDirectory: join(directory, 'results'),
    allows(epoch) { return this.live && epoch === event.epoch; },
    find: marker => events.has(marker) ? [events.get(marker)] : [],
    async channel(name, args) {
      assert.equal(name, 'weixin_send_message');
      const expected = new Map([['经营看板',dashEvent.id],['旧表单', followup.id], ['车辆登记册', registration.id]]);
      assert.equal(args.reply_to, expected.get(args.content.title) ?? event.id);
      assert.equal(args.account_id, 'one');
      assert.equal(args.conversation_id, 'original');
      link = args.content.url;
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  };
  const foreign = { ...binding, id: 'two', find: marker => marker === other ? [{ ...event, epoch: 'second' }] : [] };
  const publisherOptions = { origin, secret, store, bindings: [binding, foreign] };
  const { browser, publish, readResult, idle } = createFormPublisher({ ...publisherOptions, language: 'en' });
  const api = createFormApi({ publish, readResult, secret });
  t.after(async () => {
    await Promise.all([browser, api].map(server => new Promise(resolve => server.close(resolve))));
    await idle();
    await pageService.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const server of [browser, api]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }

  const config = { ...form(own, '登记资料核对'), initial_values: { item: '原始值' } };
  const result = await publish(config);
  const { page_id } = result;
  assert.deepEqual(await publish(config), result);
  const restarted = createFormPublisher({ ...publisherOptions, language: 'zh-CN' });
  assert.deepEqual(await restarted.publish(config), result);
  assert.deepEqual(await readResult({ event: own }), { page_id, state: 'open' });
  await assert.rejects(readResult({ event: other, page_id }), /review_not_found/);
  const visit = (path, cookie, body, { source = origin, type = 'application/x-www-form-urlencoded' } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: browser.address().port, path,
      method: body ? 'POST' : 'GET', headers: { host: new URL(origin).host, ...(cookie && { cookie }),
        ...(body && { origin: source, 'content-type': type }) } }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, html: Buffer.concat(chunks).toString('utf8') });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(body);
  });
  const entry = await visit(new URL(link).pathname);
  const path = '/p/' + page_id;
  assert.equal(entry.headers.location, path);
  assert.equal((await visit(path)).status, 403);
  const cookie = entry.headers['set-cookie'][0].split(';')[0];
  const opened = await visit(path, cookie);
  assert.match(opened.html, /<html lang="en">/);
  assert.match(opened.html, /Check the prefilled values/);
  assert.match(opened.html, /data-ipm-zh="请核对已填内容/u);
  assert.match(opened.html, /name="field\.item"[^>]*value="原始值"/u);
  const token = /name="form_token" value="([^"]+)"/u.exec(opened.html)[1];
  const body = new URLSearchParams({ form_token: token, action: 'page-submit', 'field.item': '修改后的值' });
  for (let i = 0; i < 2; i++) assert.equal((await visit(path + '/submit', cookie, body.toString())).status, 303);
  await idle();
  const resultFiles = await readdir(binding.resultDirectory);
  assert.equal(resultFiles.length, 1);
  assert.match(resultFiles[0], /登记资料核对-[a-f0-9]{8}\.json$/u);
  const exported = JSON.parse(await readFile(join(binding.resultDirectory, resultFiles[0]), 'utf8'));
  assert.equal(exported.page_id, page_id);
  assert.deepEqual(exported.values, { item: '修改后的值' });
  const receipt = (await visit(path, cookie)).html;
  assert.match(receipt, /role="status"/u);
  assert.match(receipt, /<output\b[^>]*>修改后的值<\/output>/u);
  assert.match(receipt, /href="\/p\/[a-f0-9-]+\/next"/u);
  assert.equal((await visit(path + '/next')).status, 403);
  assert.equal((await visit(path + '/next', cookie, 'ignored=1')).status, 404);
  const continuation = await visit(path + '/next', cookie);
  assert.equal(continuation.status, 303);
  const nextPath = continuation.headers.location;
  assert.match(nextPath, /^\/p\/[a-f0-9-]{36}$/u);
  assert.notEqual(nextPath, path);
  const nextCookieHeader = continuation.headers['set-cookie'][0];
  assert.ok(nextCookieHeader.includes('Path=' + nextPath + ';'));
  const nextCookie = nextCookieHeader.split(';')[0];
  assert.equal((await visit(nextPath, cookie)).status, 403);
  assert.equal((await visit(path, nextCookie)).status, 403);
  const next = await visit(nextPath, nextCookie);
  assert.equal(next.status, 200);
  const nextToken = /name="form_token" value="([^"]+)"/u.exec(next.html)[1];
  const nextBody = new URLSearchParams({ form_token: nextToken, action: 'page-submit', 'field.item': '第二次核对' });
  assert.equal((await visit(nextPath + '/submit', nextCookie, nextBody.toString())).status, 303);
  assert.deepEqual((await readResult({ event: own, page_id: nextPath.slice(3) })).values, { item: '第二次核对' });
  const apiUrl = 'http://127.0.0.1:' + api.address().port + '/v1/forms/result';
  const response = await fetch(apiUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify({ event: later, page_id }) });
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.state, 'submitted');
  assert.deepEqual(saved.values, { item: '修改后的值' });
  assert.equal(dirname(saved.saved_file), binding.resultDirectory);
  assert.equal(basename(saved.saved_file), resultFiles[0]);
  const legacyArgs = { ...form(later, '旧表单'), initial_values: { item: '未保存投递的表单' } };
  const legacyPage = await pages.generate({ request_id: followup.id, specification: {
    title: legacyArgs.title, purpose: '请核对已填内容，需要更正可直接修改。确认无误后点「提交」保存。',
    fields: legacyArgs.fields, initial_values: legacyArgs.initial_values,
    blocks: [{ kind: 'input', field_ref: 'item' }], actions: [{ kind: 'submit_response', reference: 'page-submit' }]
  } });
  events.set('555555555555',dashEvent);
  const dash={event:'555555555555',title:'经营看板',dashboard:{theme:'glass',purpose:'模拟数据',blocks:[
    {kind:'chart',title:'租金',type:'bar',items:[{label:'机场店',value:32.6}]},
    {kind:'rows',title:'门店',columns:['门店','租金'],rows:[['机场店','32.6']]}]}};
  await assert.rejects(publish({...dash,fields:[]}),/invalid_form_arguments/);
  await assert.rejects(publish({...dash,dashboard:{...dash.dashboard,theme:'unknown'}}),/invalid_form_arguments/);
  const report=await publish(dash);
  assert.deepEqual(await publish(dash),report);
  const reportEntry=await visit(new URL(link).pathname);
  assert.equal(reportEntry.headers.location,'/p/'+report.page_id);
  assert.equal((await visit(reportEntry.headers.location)).status,403);
  const reportView=await visit(reportEntry.headers.location,reportEntry.headers['set-cookie'][0].split(';')[0]);
  assert.equal(reportView.status,200);
  assert.match(reportView.html,/ipm-column-/);
  assert.match(reportView.html,/机场店/);
  assert.doesNotMatch(reportView.html,/<form/);

  const recovered = await publish(legacyArgs);
  assert.equal(recovered.page_id, legacyPage.page_id);
  assert.deepEqual(await restarted.publish(legacyArgs), recovered);

  await publish({ event: register, title: '车辆登记册', fields: [{ ref: 'cars', label: '车辆', type: 'table', columns: [
    { ref: 'plate', label: '车牌', type: 'text', required: true },
    { ref: 'photo', label: '车辆附件', type: 'image', accept: 'images_and_documents', multiple: true }
  ] }] });
  const registerEntry = await visit(new URL(link).pathname);
  const registerPath = registerEntry.headers.location;
  const registerCookie = registerEntry.headers['set-cookie'][0].split(';')[0];
  const readToken = html => /name="form_token" value="([^"]+)"/u.exec(html)?.[1];
  const multipart = async (path, fields) => {
    const request = new Request(origin + path, { method: 'POST', body: fields });
    return { type: request.headers.get('content-type'), payload: Buffer.from(await request.arrayBuffer()) };
  };
  const makeRow = (token, plate) => {
    const row = new FormData();
    row.set('form_token', token);
    row.set('field.cars[0].plate', plate);
    return row;
  };
  const registerPage = await visit(registerPath, registerCookie);
  assert.match(registerPage.html, /name="field\.cars\[0\]\.photo"[^>]*accept="[^"]*text\/markdown[^"]*\.docx[^"]*"/u);
  const createToken = readToken(registerPage.html);
  assert.ok(createToken);
  const initial = await multipart(registerPath, makeRow(createToken, '苏A11111'));
  assert.equal((await visit(registerPath, registerCookie, initial.payload, { type: initial.type })).status, 303);
  const recordPath = token => registerPath.replace(/\/form$/u, '/records/' + token.split('.')[0]);
  const plainEditPath = recordPath(createToken) + '/edit';
  const plainEdit = await visit(plainEditPath, registerCookie);
  assert.equal(plainEdit.status, 200);
  const plainToken = readToken(plainEdit.html);
  assert.ok(plainToken);
  const plainPatch = await multipart(plainEditPath, makeRow(plainToken, '苏A33333'));
  assert.equal((await visit(plainEditPath, registerCookie, plainPatch.payload, { type: plainPatch.type })).status, 303);
  assert.match((await visit(recordPath(createToken), registerCookie)).html, /苏A33333/u);

  const imageToken = readToken((await visit(registerPath, registerCookie)).html);
  assert.ok(imageToken);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4s8AAAAASUVORK5CYII=', 'base64');
  const photo = new Blob([png], { type: 'image/png' });
  const firstPhotoPage = await visit(plainEditPath, registerCookie);
  const firstPhotoToken = readToken(firstPhotoPage.html);
  assert.ok(firstPhotoToken);
  const firstPhoto = makeRow(firstPhotoToken, '苏A44444');
  firstPhoto.set('field.cars[0].photo', photo, '首次车照.png');
  const markdown = '# 交车说明\n保留 Markdown 原文';
  firstPhoto.append('field.cars[0].photo', new Blob([markdown], { type: 'text/markdown' }), '交车说明.md');
  const firstUpload = await multipart(plainEditPath, firstPhoto);
  assert.equal((await visit(plainEditPath, registerCookie, firstUpload.payload, { type: firstUpload.type })).status, 303);
  const promoted = await visit(recordPath(createToken), registerCookie);
  assert.equal(promoted.status, 200);
  assert.match(promoted.html, /苏A44444/u);
  const promotedImage = /(?:href|src)="([^"]+\/attachments\/[a-f0-9-]{36})"/u.exec(promoted.html)?.[1];
  assert.ok(promotedImage);
  assert.equal((await visit(promotedImage, registerCookie)).status, 200);
  const markdownPath = /<a\b[^>]*data-ipm-att-href="([^"]+)"[^>]*>交车说明\.md<\/a>/u.exec(promoted.html)?.[1];
  assert.ok(markdownPath);
  assert.equal((await visit(markdownPath, cookie)).status, 403);
  const preview = await visit(markdownPath, registerCookie);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(preview.html, markdown);

  const row = makeRow(imageToken, '苏A11111');
  row.set('field.cars[0].photo', photo, '原车照.png');
  const imageInitial = await multipart(registerPath, row);
  const created = await visit(registerPath, registerCookie, imageInitial.payload, { type: imageInitial.type });
  assert.equal(created.status, 303);
  const detailPath = recordPath(imageToken);
  const editPath = detailPath + '/edit';
  assert.match((await visit(detailPath, registerCookie)).html, /\/edit"/u);
  const edit = await visit(editPath, registerCookie);
  assert.equal(edit.status, 200);
  const editToken = readToken(edit.html);
  assert.ok(editToken);
  assert.match(edit.html, /苏A11111/u);
  const patch = makeRow(editToken, '苏A22222');
  patch.set('field.cars[0].photo', photo, '修订车照.png');
  const { type, payload } = await multipart(editPath, patch);
  assert.equal((await visit(editPath, undefined, payload, { type })).status, 403);
  assert.equal((await visit(editPath, cookie, payload, { type })).status, 403);
  assert.equal((await visit(editPath, registerCookie, payload, { type, source: 'https://other.example.test' })).status, 403);
  assert.equal((await visit(detailPath, registerCookie, payload, { type })).status, 404);
  assert.equal((await visit(editPath, registerCookie, payload, { type })).status, 303);
  const detail = await visit(detailPath, registerCookie);
  assert.match(detail.html, /苏A22222/u);
  const imagePath = /(?:href|src)="([^"]+\/attachments\/[a-f0-9-]{36})"/u.exec(detail.html)?.[1];
  assert.ok(imagePath);
  const image = await visit(imagePath, registerCookie);
  assert.equal(image.status, 200);
  assert.equal(image.headers['content-type'], 'image/png');

  binding.live = false;
  assert.equal((await visit(path, cookie)).status, 403);
  assert.equal((await visit(nextPath, nextCookie)).status, 403);
  assert.equal((await visit(editPath, registerCookie)).status, 403);
  await assert.rejects(readResult({ event: later, page_id }), /review_not_found/);
});

test('商品展示、核价、确认、幂等和跨账号隔离', { skip: !ipmEntry }, async t => {
  const { createPageService } = await import(pathToFileURL(resolve(dirname(ipmEntry), '../src/service.mjs')));
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-review-'));
  const contextFile = join(directory, 'context.json');
  const identity = { principal: 'one', workspace: 'weixin-codex', task: 'mobile-forms' };
  await writeFile(contextFile, JSON.stringify({ ...identity, fields: {}, actions: {}, facts: {}, tables: {} }));
  const {productSource} = await import('./products.mjs');
  const dir = join(directory,'products','first');
  await mkdir(dir,{recursive:true});
  const save = (price,revision='v1') => writeFile(join(dir,'catalog.json'),JSON.stringify({scope:identity,products:{
    bag:{label:'测试背包',description:'仅演示',revision,currency:'CNY',attributes:[],unit:'件',media:{},max_qty:5,
      variants:['红','蓝'].map((color,i)=>({match:{color},sku_id:'bag'+i,images:[],available:true,unit_price_minor:price+i}))}
  }}));
  await save(3000);
  const product = await productSource({directory,identity,epoch:'first',root:resolve(dirname(ipmEntry),'..')});
  const pageService = createPageService({ productCatalog:product.productCatalog, directory: join(directory, 'pages'), contextFile, capability: secret });
  const store = openStore(join(directory, 'wx.sqlite'));
  const event = { id: randomUUID(), conversation: 'original', epoch: 'first' };
  const followup = { ...event, id: randomUUID() };
  const registration = { ...event, id: randomUUID() };
  const own = '111111111111', later = '222222222222', other = '333333333333', register = '444444444444';
  const events = new Map([[own, event], [later, followup], [register, registration]]);
  const pages = createPageClient({ entry: ipmEntry, port: String(await pageService.listen()), capability: secret });
  let link;
  const binding = {
    ...product, id: 'one', pageService, pages, identity, live: true,
    resultDirectory: join(directory, 'results'),
    allows(epoch) { return this.live && epoch === event.epoch; },
    find: marker => events.has(marker) ? [events.get(marker)] : [],
    async channel(name, args) {
      assert.equal(name, 'weixin_send_message');
      const expected = new Map([['旧表单', followup.id], ['车辆登记册', registration.id]]);
      assert.equal(args.reply_to, expected.get(args.content.title) ?? event.id);
      assert.equal(args.account_id, 'one');
      assert.equal(args.conversation_id, 'original');
      link = args.content.url;
      return { delivery_id: args.request_id, state: 'accepted' };
    }
  };
  const foreign = { ...binding, id: 'two', find: marker => marker === other ? [{ ...event, epoch: 'second' }] : [] };
  const publisherOptions = { origin, secret, store, bindings: [binding, foreign] };
  const { browser, publish, readResult, idle } = createFormPublisher({ ...publisherOptions, language: 'en' });
  const api = createFormApi({ publish, readResult, secret });
  t.after(async () => {
    await Promise.all([browser, api].map(server => new Promise(resolve => server.close(resolve))));
    await idle();
    await pageService.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const server of [browser, api]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }

  const config = {event:own,product_ref:'bag'};
  assert.equal((await publish({event:own,list_products:true})).products[0].source_ref,'bag');
  assert.equal(link,undefined);
  await assert.rejects(publish({...config,price:1}),/invalid_form_arguments/);
  await assert.rejects(publish({...config,event:other}),/product_catalog_unavailable/);
  event.group=true;
  await assert.rejects(publish(config),/product_catalog_unavailable/);
  event.group=false;
  const result = await publish(config);
  const { page_id } = result;
  assert.deepEqual(await publish(config), result);
  assert.deepEqual(await readResult({ event: own }), { page_id, state: 'open' });
  await assert.rejects(readResult({ event: other, page_id }), /review_not_found/);
  const visit = (path, cookie, body, { source = origin, type = 'application/x-www-form-urlencoded' } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: browser.address().port, path,
      method: body ? 'POST' : 'GET', headers: { host: new URL(origin).host, ...(cookie && { cookie }),
        ...(body && { origin: source, 'content-type': type }) } }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, html: Buffer.concat(chunks).toString('utf8') });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(body);
  });
  const entry = await visit(new URL(link).pathname);
  const path = '/p/' + page_id;
  assert.equal(entry.headers.location, path);
  assert.equal((await visit(path)).status, 403);
  const cookie = entry.headers['set-cookie'][0].split(';')[0];
  const opened = await visit(path, cookie);

  assert.match(opened.html,/测试背包/);
  const post = (html,stage,extra={}) => {
    const params = {action:'interest',product_stage:stage,'field.color':'蓝','field.qty':'2',...extra};
    for (const [,key,value] of html.matchAll(/name="(form_token|product_confirmation)" value="([^"]+)"/gu)) params[key]=value;
    return visit(path+'/submit',cookie,new URLSearchParams(params).toString());
  };
  assert.equal((await post(opened.html,'preview',{'field.qty':'6'})).status,400);
  const preview = await post(opened.html,'preview');
  assert.equal(preview.status,200);
  assert.equal((await readResult({event:own})).state,'open');
  for(const [price,version] of [[3500,'v1'],[3000,'v2']]){
    await save(price,version);
    assert.ok((await post(preview.html,'confirm')).status>=400);
    assert.equal((await readResult({event:own})).state,'open');
  }
  await save(3000);
  for(let i=0;i<2;i++) assert.equal((await post(preview.html,'confirm')).status,303);
  await idle();
  const receipt = await readResult({event:later,page_id});
  assert.equal(receipt.product_selection.total_minor,6002);
  assert.equal(receipt.product_selection.sku_id,'bag1');
  assert.equal(receipt.values.color,'蓝');
  assert.deepEqual(JSON.parse(await readFile(receipt.saved_file,'utf8')).product_selection,receipt.product_selection);
  await assert.rejects(readResult({event:other,page_id}),/review_not_found/);
});

test('个人 Queue 大文件自动存入我的文件，单入口下载、重试去重及账号隔离', async t=>{
  const {createConversationBridge}=await import('./bridge.mjs');
  const directory=await mkdtemp(join(tmpdir(),'wxbr-large-'));
  const root=join(directory,'users');
  await mkdir(root);
  const store=openStore(':memory:'),links=[],replies=[],sent=[];
  const marker=id=>createHash('sha256').update(id).digest('hex').slice(0,12);
  const binding=id=>({
    id,allows:epoch=>epoch===id,libraryKey:epoch=>epoch===id?fileUserKey(id):undefined,
    pageService:{createAuthenticatedBrowserHandler:()=>()=>{}},
    find:code=>code===marker(id)?[{id,epoch:id,conversation:'chat'}]:[],
    async channel(_,args){links.push(args.content.url);return {state:'accepted',delivery_id:randomUUID()};}
  });
  const publisher=createFormPublisher({origin,secret,store,bindings:[binding('a'),binding('b')],filesRoot:root,
    fileLimits:{maxFileMiB:18,quotaMiB:34}});
  const {browser}=publisher;
  browser.listen(0,'127.0.0.1');
  await once(browser,'listening');
  t.after(async()=>{await new Promise(r=>browser.close(r));store.close();await rm(directory,{recursive:true,force:true});});
  const bytes=Buffer.alloc(16*1024*1024+1,0);
  const archive=(id,source)=>publisher.saveOutput({account:'a',epoch:'a',active:()=>true,id,source});
  const proof={account:'b',epoch:'b',id:'same',name:'result.txt'};
  await publisher.saveOutput({...proof,active:()=>true,source:{name:proof.name,size:3,copyTo:h=>h.writeFile('abc')}});
  assert.equal(publisher.readOutput(proof).toString(),'abc');
  assert.equal(publisher.readOutput({...proof,epoch:'a'}),undefined);
  await rm(join(root,fileUserKey('b'),'result.txt'));
  assert.equal(publisher.readOutput(proof),undefined);
  let source;
  const bridge=createConversationBridge({store,account:'a',conversation:'chat',initialTarget:'test',
    targets:[{name:'test',sessionId:'own',kind:'codex-queue',workspace:directory}],
    async ask(_,input,{deliveryHint}){
      const dir=join(directory,deliveryHint.match(/outputs\/wxbr-[a-f0-9]{64}/u)[0]);
      await mkdir(dir,{recursive:true});
      await writeFile(join(dir,'big.unknown'),bytes);
      await writeFile(join(dir,'NO_EXTENSION'),bytes);
      await writeFile(join(dir,'small.txt'),'small');
      return '已完成';
    },
    saveOutput(id,item){if(item.name==='big.unknown') source=item;return archive(id,item);},
    openMyFiles:publisher.openMyFiles,
    sendGenerated(args){sent.push(args.content.name);return {delivery_id:randomUUID(),state:'accepted'};},
    async channel(_,args){replies.push(args.content.text);return {state:'accepted',delivery_id:randomUUID()};}
  });
  bridge.receive({event_id:'a',account_id:'a',conversation_id:'chat',can_reply:true,content:{type:'text',text:'生成文件'}});
  await bridge.tick();await bridge.idle();
  assert.deepEqual(sent,['small.txt'],replies.join(' '));
  assert.equal(links.length,1,replies.join(' '));
  assert.match(replies.at(-1),/我的文件/);
  assert.equal((await archive('a',source)).name,'big.unknown');
  await assert.rejects(archive('extra',source),/files_quota_exceeded/);
  await assert.rejects(archive('huge',{...source,size:19*1024*1024}),/attachment_size_limit/);
  await assert.rejects(publisher.saveOutput({account:'a',epoch:'b',active:()=>true,id:'x',source}),/files_unavailable/);
  assert.equal((await readdir(join(root,fileUserKey('a')))).length,2);
  const visit = (path, { method = 'GET', cookie, body, type, source = origin, filename, record, range, ifRange, csrf, connect, route, roomAction } = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: browser.address().port, path, method, headers: {
      host: new URL(origin).host, ...(cookie && { cookie }),
      ...(method === 'POST' && { ...(source !== null && { origin: source }), ...(type && { 'content-type': type }) }),
      ...(filename && { 'x-wxbr-file': encodeURIComponent(filename) }), ...(body && { 'content-length': Buffer.byteLength(body) }),
      ...(record && { 'x-wxbr-record': record }),
      ...(csrf && { 'x-wxbr-csrf': csrf }), ...(connect && { 'x-wxbr-connect': '1' }),
      ...(roomAction && { 'x-wxbr-room-action': '1' }),
      ...(route && { 'x-wxbr-select-route': encodeURIComponent(route) }),
      ...(range && { range }), ...(ifRange && { 'if-range': ifRange })
    } }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', reject);
    req.end(body);
  });
  const codeCookie = response => response.headers['set-cookie'][0].split(';')[0];
  const claimNonce = html => html.match(/name="_csrf" value="([a-f0-9]{64})"/u)?.[1];
  const claim = async (link, cookie, source, previous) => {
    const nonce = previous ?? claimNonce((await visit(link, { cookie })).body);
    return visit(link, { method: 'POST', cookie, type: 'application/x-www-form-urlencoded', source,
      body: new URLSearchParams({ _csrf: nonce ?? '' }).toString() });
  };

  async function enter(url){
    const first=await visit(new URL(url).pathname);
    const link=first.headers.location;
    const cookie=codeCookie(await claim(link,codeCookie(first),null));
    return {cookie,html:(await visit(link,{cookie})).body};
  }
  const own=await enter(links[0]);
  const path=own.html.match(/href="([^"]+[?]download=1)"/u)[1];
  const data=await visit(path,{cookie:own.cookie});
  assert.equal(data.status,200);
  assert.ok(Buffer.from(data.body).equals(bytes));
  await publisher.openMyFiles({event:marker('b')});
  const other=await enter(links[1]);
  assert.doesNotMatch(other.html,/big.unknown|NO_EXTENSION/);
  assert.equal((await visit(path,{cookie:other.cookie})).status,403);
});
