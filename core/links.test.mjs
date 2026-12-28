import {validSuccess} from './tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openChannel} from './channel.mjs';
import {filterLinks,linkSettings} from './links.mjs';
import {openRelaySettings} from './relay-settings.mjs';

const policy = {mode:'allowlist',origins:new Set(['https://github.com'])};
test('issue 3: HTTPS archive, redirect and metadata paths retain link policy',()=>{
  const urls='https://web.archive.org/web/2026/https://example.com/ https://example.com/login?next=https://example.com/a https://example.org/metadata:schema';
  assert.equal(filterLinks(urls,{mode:'https'}).text,urls);
  for (const target of ['http://github.com','https://other.test','https://user@github.com','data:text/html','javascript:run()'])
    assert.equal(filterLinks('https://github.com/?next='+target,policy).text,'[×]');
});

const brief = '微信桥每日推广简报\n\n项目主页\nhttps://github.com/joinwell52-AI/weixin-bridge\n\n投稿\nhttps://github.com/ruanyf/weekly/issues/15742\nGitHubDaily\nhttps://github.com/GitHubDaily/GitHubDaily/issues/1749';
test('逐条校验 HTTPS，保留原段落、标点和重复链接',()=>{
 const urls=brief+'。再看（https://github.com/a?q=b&lang=en#tab），见 https://github.com/a(b).';
 assert.deepEqual(filterLinks(urls,policy),{text:urls,report:{allowed:5,filtered:0,reasons:{}}});
 assert.equal(filterLinks('Data: 42 https://github.com/a,https://bad.test',policy).text,'Data: 42 https://github.com/a,[×]');
 const input=brief+'\nhttp://x.test https://github.com.evil.test/x https://github.com:8443 https://a:b@github.com javascript:alert(1) www.bad.test';
 const {text,report}=filterLinks(input,policy);
 assert.equal(text,brief+'\n[×] [×] [×] [×] [×] [×]');
 assert.deepEqual(report,{allowed:3,filtered:6,reasons:{origin_denied:2,credentials:1,https_required:3}});
 assert.equal(filterLinks(input,{mode:'https'}).report.filtered,4);
 assert.equal(filterLinks(input,{mode:'off'}).report.filtered,9);
});

test('设置页本机授权、按账号覆盖，主动通知与回复回执幂等，投递前撤权',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'wxbr-links-'));
 const ch=openChannel(join(directory,'channel.sqlite'));
 const page=await openRelaySettings({directory,open:false});
 t.after(()=>{page.close();ch.close();rmSync(directory,{recursive:true,force:true})});
 const host={id:'demo',accounts:['one','two'],allowProactive:true,origins:['https://example.org']};
 const grants=new Map([[host.id,host]]);
 for(const id of host.accounts){
  ch.bind(id,'bot-'+id,id);
  ch.commitBatch(id,'','next',[{id:'in-'+id,peer:id,text:'hi',token:'test',time:1}]);
 }
 const html=await (await fetch(page.url)).text();
 assert.match(html,/允许所有 HTTPS 链接（默认）/);
 assert.equal(linkSettings(directory,'links-list').profiles[0].mode,'https');
 const account=ch.account('one');
 const queued=ch.invoke(host,'weixin_send_message',{account_id:'one',conversation_id:account.conversation,
  request_id:'default',notification_type:'scheduled',content:{type:'text',text:brief+'\nhttp://example.org https://user:pass@example.org'}});
 assert.deepEqual(queued.links,{allowed:3,filtered:2,reasons:{https_required:1,credentials:1}});
 const received=[];
 await ch.drain('one',{send:async item=>{received.push(item.body);return 'accepted'}},grants);
 assert.deepEqual(received,[brief+'\n[×] [×]']);
 const nonce=html.match(/script nonce="([a-f0-9]+)"/u)[1];
 const save=(config,key=nonce)=>fetch(page.url,{method:'POST',headers:{origin:new URL(page.url).origin,'content-type':'application/json','x-wxbr':key},body:JSON.stringify({action:'links-save',config})});
 const config={epoch:'*',mode:'allowlist',origins:['https://github.com']};
 assert.equal((await save(config,'bad')).status,403);
 assert.equal((await save({...config,origins:['https://user:pass@github.com']})).status,400);
 assert.equal((await save(config)).status,200);
 const two={epoch:ch.account('two').epoch,mode:'https',origins:[]};
 assert.equal((await save(two)).status,200);
 const send=(id,text,request_id='daily')=>{
  const [event]=ch.invoke(host,'weixin_read_events',{account_id:id}).events;
  return ch.invoke(host,'weixin_send_message',{account_id:id,conversation_id:event.conversation_id,
   ...(id==='two'?{reply_to:event.event_id}:{notification_type:'scheduled'}),request_id,content:{type:'text',text}});
 };
 const input=brief+'\n另见 https://other.test/news';
 const first=send('one',input);
 assert.ok(validSuccess('weixin_send_message',first));
 assert.deepEqual(first.links,{allowed:3,filtered:1,reasons:{origin_denied:1}});
 assert.deepEqual(send('one',input),first);
 assert.throws(()=>send('one',input+'2'),/conflict/);
 assert.equal(send('two',input).links.allowed,4);
 linkSettings(directory,'links-save',{...two,mode:'off'});
 const delivered=[];
 for(const id of host.accounts) await ch.drain(id,{send:async item=>{delivered.push(item.body);return 'accepted'}},grants);
 assert.equal(delivered[0],brief+'\n另见 [×]');
 assert.doesNotMatch(delivered[1],/https/);
 const receipt=ch.invoke(host,'weixin_delivery_status',{account_id:'two',delivery_id:send('two',input).delivery_id});
 assert.ok(validSuccess('weixin_delivery_status',receipt));
 assert.equal(receipt.state,'accepted');
 assert.equal(receipt.links.reasons.disabled,4);
});
