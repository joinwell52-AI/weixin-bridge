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
