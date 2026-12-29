import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {hostRegistry,stillSelected} from './host-registry.mjs';
import {configureDefaultProfile} from './setup.mjs';
import {openChannel} from './channel.mjs';
import {openRelaySettings} from './relay-settings.mjs';
import {reservePersonalRoute,createHostGroup} from '../adapters/conversation/workbench-rooms.mjs';

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'wxbr-hosts-'));
 const sessions=[];
 t.after(()=>{for(const r of sessions)r.close();rmSync(root,{force:true,recursive:true})});
 function start(name,profile){
   const r=hostRegistry({LOCALAPPDATA:root,WX_MCP_DATA_DIR:profile});
   sessions.push(r);r.attach(name);return r;
 }
 return {root,start};
}
test('共享目录，接管后台不改变管理权，离线转移及全局二次确认',async t=>{
 const {start,root}=fixture(t);
 const a=start('Codex'),b=start('Cursor',join(root,'Weixin-Bridge-Fresh-Other'));
 assert.equal(a.directory,b.directory);
 assert.equal(b.status().manager,'Codex');
 assert.throws(()=>b.management('host-transfer',{revision:1,target:'Cursor'}));
 await assert.rejects(b.reset({revision:1,confirm:'初始化整个微信桥'}));
 await assert.rejects(a.reset({revision:1}));
 a.close();
 assert.equal(b.status().manager,'Codex');
 b.management('host-transfer',{revision:1,target:'Cursor'});
 assert.equal(b.status().manager,'Cursor');
 await assert.rejects(a.reset({revision:1,confirm:'初始化整个微信桥'}));
 const next=await b.reset({revision:2,confirm:'初始化整个微信桥'});
 assert.equal(stillSelected(a.file,a.directory),false);
 assert.equal(b.current(),false);
 const c=start('Antigravity IDE',a.directory);
 assert.equal(c.directory,next.directory);
 assert.equal(c.status().manager,'Cursor');
});
test('多套历史目录必须选择，接入端不能重置全局或更改转发',async t=>{
 const {start,root}=fixture(t);
 for(const name of ['Weixin-Bridge','Weixin-Bridge-Setup'])await configureDefaultProfile({WX_MCP_DATA_DIR:join(root,name)});
 const a=start('Codex');
 assert.equal(a.directory,null);
 assert.throws(()=>a.management('host-select',{revision:1,directory:root}));
 a.management('host-select',{revision:1,directory:join(root,'Weixin-Bridge')});
 const b=start('Cursor');
 assert.equal(b.status().manager,'Codex');
 const page=await openRelaySettings({directory:b.directory,registry:b,open:false});
 try{
 const html=await (await fetch(page.url)).text();
 const [,nonce,js]=html.match(/<script nonce="(\w+)">([^]*?)<\/script>/);
 new Function(js);
 assert.match(html,/<div class="tabs">[^]*?链接管理<\/button><button id="monitorTab" aria-pressed="false">任务监控<\/button><button id="deskTab" aria-pressed="false">个人工作台<\/button><button id="hostTab" aria-pressed="false">宿主管理<\/button><button id="queueTab" aria-pressed="false">续聊诊断<\/button><\/div>/);
 assert.match(html,/<section id="hostPanel" hidden>/);
 const elements={};
 const get=id=>elements[id]??={setAttribute(k,v){this[k]=v}};
 const change=new Function('$',js.slice(js.indexOf('function switchTab(on)'),js.indexOf("$('relayTab').onclick"))+'; return switchTab')(get);
 for(const [tab,id] of [['monitor','monitorPanel'],['queue','queuePanel'],['hosts','hostPanel'],['desk','deskPanel'],[true,'notice'],['links','linksPanel'],[false,'relayPanel']]){
   change(tab);
   assert.deepEqual(['monitorPanel','queuePanel','hostPanel','deskPanel','notice','linksPanel','relayPanel'].filter(key=>!get(key).hidden),[id]);
   assert.equal(get('hostTab')['aria-pressed'],String(tab==='hosts'));
 }
 for(const action of ['queue-diagnostics','host-global','save','host-transfer','desk-accounts','desk-list','desk-save','desk-grant']){
 const res=await fetch(page.url,{method:'POST',headers:{origin:new URL(page.url).origin,'content-type':'application/json','x-wxbr':nonce},
 body:JSON.stringify({action,config:{revision:2,target:'Cursor',relayMode:0,confirm:'初始化整个微信桥'}})});
 assert.equal(res.status,400,action);
 }
 }finally{page.close()}
});
test('按聊天和宿主重置，保留其他宿主、历史线路、群成员和微信绑定',async t=>{
 const {start}=fixture(t);
 const a=start('Codex'),b=start('Cursor');
 await configureDefaultProfile({WX_MCP_DATA_DIR:a.directory});
 const file=join(a.directory,'channel.sqlite');
 const channel=openChannel(file);
 channel.bind('weixin','bot','peer');
 const db=new DatabaseSync(file);
 try{
 const account=db.prepare('select id,epoch from accounts where active=1').get();
 for(const [key,host] of [['a','Codex'],['b','Cursor'],['c','Cursor'],['legacy',undefined]])assert.equal(reservePersonalRoute(db,'weixin',key,host),undefined);
 assert.equal(reservePersonalRoute(db,'weixin','a','Cursor'),'route_type_conflict');
 assert.equal(createHostGroup(db,account,{name:'测试群',windowId:'room1',host:'Cursor'}).ok,true);
 assert.equal(b.routes('b').count,3);
 assert.throws(()=>b.routes('a','chat'));
 b.routes('b','chat');
 assert.equal(b.routes('c').count,2);
 b.routes(null,'host');
 assert.equal(a.routes('a').count,1);
 assert.equal(db.prepare('select count(*) n from personal_routes').get().n,2);
 assert.equal(db.prepare('select count(*) n from room_members').get().n,1);
 assert.equal(db.prepare('select count(*) n from accounts where active=1').get().n,1);
 }finally{db.close();channel.close()}
});

test('真实 MCP 握手时 Cursor 自动加入 Codex，初始化菜单只给创建者第三项',async t=>{
 const {root}=fixture(t);
 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
 const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
 const {fileURLToPath}=await import('node:url');
 async function menu(name,path){
   const client=new Client({name,version:'1'});
   try{
     await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./server.mjs',import.meta.url))],
       env:{LOCALAPPDATA:root,WX_MCP_DATA_DIR:join(root,path),WX_BRIDGE_NO_BROWSER:'1'}}));
     return (await client.callTool({name:'weixin_initialize',arguments:{}})).structuredContent;
   }finally{await client.close()}
 }
 const a=await menu('Codex','Weixin-Bridge-Fresh-A');
 const b=await menu('Cursor','Weixin-Bridge');
 assert.equal(a.manager,'Codex');
 assert.equal(b.manager,'Codex');
 assert.equal(b.host,'Cursor');
 assert.deepEqual(a.scopes,['chat','host','global']);
 assert.deepEqual(b.scopes,['chat','host']);
 assert.equal(a.profile_directory,b.profile_directory);
});
