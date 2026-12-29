import test from 'node:test';
import assert from 'node:assert/strict';
import {createChannelServer} from './http.mjs';
import {openChannel} from './channel.mjs';
import {relayView} from './relay-view.mjs';
import {monitorActivity,observeRoute} from '../adapters/conversation/task-status.mjs';
import {once} from 'node:events';

test('monitor only available in managed settings with runnable inline script',()=>{
 for(const managed of [true,false]){
  const html=relayView('abc',managed);
  assert.equal(html.includes('id="monitorTab"'),managed);
  new Function(html.split('<script nonce="abc">')[1].split('</script>')[0]);
 }
});
test('account, epoch, idle and missing observations cannot leak elapsed time',()=>{
 const r=observeRoute('a','e','k');
 r.snapshot({turn:'1',active:true,startedAt:42,queued:true});
 assert.deepEqual(monitorActivity('a','e','k','running'),{startedAt:42,hasQueue:true});
 for(const a of [['b','e','k','running'],['a','x','k','running'],['a','e','k','idle']])assert.deepEqual(monitorActivity(...a),{});
 r.snapshot(null);
 assert.deepEqual(monitorActivity('a','e','k','running'),{});r.close();
});
test('monitor private endpoint blocks browser origins and non-local grants',async t=>{
 const channel=openChannel(':memory:');t.after(()=>channel.close());
 const server=createChannelServer(channel,new Map(['local','guest'].map(id=>[id,{id,secret:id,accounts:[]}])));
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const request=(id,h={})=>fetch('http://127.0.0.1:'+server.address().port+'/v1/task-monitor',{method:'POST',headers:{authorization:'Bearer '+id,'content-type':'application/json',...h},body:'{}'});
 assert.equal((await request('guest')).status,403);
 assert.equal((await request('local',{origin:'https://example.net'})).status,403);
 assert.deepEqual((await (await request('local')).json()).rows,[]);
});
