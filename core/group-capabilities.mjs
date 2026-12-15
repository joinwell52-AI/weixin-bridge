// Observations come from completed public turns only. Never persist prompts, tool arguments or file paths.
export function turnEvidence(items) {
  return {
    search: items.some(i=>i.type==='webSearch' && i.status==='completed'),
    image: items.some(i=>i.type==='imageView' && (!i.status || i.status==='completed')),
    drawing: items.some(i=>i.type==='imageGeneration' && i.status==='completed')
  };
}

export function observeGroup(db,roomId,target,valid,context) {
  return ({model,search,image,drawing})=>{
    if (!valid()) return;
    const session=target.sessionId;
    const auth=db.prepare('SELECT authorization_id FROM room_personal_assistants WHERE room_id=? AND route_key=? AND approved=1').get(roomId,session);
    if (!auth && !db.prepare('SELECT 1 FROM room_route_chat_ids WHERE room_id=? AND window_id=?').get(roomId,session)) return;
    const host=['Codex','CodexMM'].includes(target.hostName)?target.hostName:'';
    const label=typeof model==='string' && /^[a-z0-9][a-z0-9._ /-]{0,79}$/iu.test(model) ? model : '';
    let preview=false;
    if(typeof context==='string' && context.includes('直接阅读 excerpt 正文')) {
      try { preview=JSON.parse(context.split('\n').at(-1)).some(x=>x.excerpt?.trim()); } catch { /* no verified preview */ }
    }
    db.prepare('INSERT INTO group_ai_usage VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(room_id,route,auth) DO UPDATE SET host=excluded.host,model=excluded.model,search=max(search,excluded.search),image=max(image,excluded.image),drawing=max(drawing,excluded.drawing),preview=max(preview,excluded.preview)')
      .run(roomId,session,auth?.authorization_id??'',host,label,+!!search,+!!image,+!!drawing,+preview);
  };
}

export function capabilityReport(db,room,names,t) {
  const id=room.room_id;
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const exists=table=>get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",table);
  const rows=names.map(name=>{
    const personal=get('SELECT * FROM room_personal_assistants WHERE room_id=? AND name=? AND approved=1',id,name);
    const route=personal?.route_key ?? (name==='小桥'?get('SELECT window_id FROM room_route_chat_ids WHERE room_id=?',id)?.window_id:null);
    const registered=route && (personal ? exists('codex_queue_routes') && get('SELECT 1 FROM codex_queue_routes q JOIN accounts a USING(epoch) WHERE q.route_key=? AND a.id=? AND a.active=1',route,personal.account_id)
      : exists('codex_group_queues') && get('SELECT 1 FROM codex_group_queues WHERE room_id=? AND window_id=?',id,route));
    const auth=personal?.authorization_id??'';
    const info=route && get('SELECT * FROM group_ai_usage WHERE room_id=? AND route=? AND auth=?',id,route,auth);
    const media=route ? db.prepare("SELECT DISTINCT json_extract(d.body,'$.type') kind FROM room_reply_deliveries r JOIN deliveries d USING(delivery_id) LEFT JOIN room_delegated_delivery_auth a USING(delivery_id) WHERE r.room_id=? AND r.assistant=? AND coalesce(a.authorization_id,'')=? AND d.state='accepted' AND (d.request_id LIKE 'room-file-%' OR d.request_id LIKE 'room-image-%' OR (json_extract(d.body,'$.type')='text' AND EXISTS (SELECT 1 FROM room_ai_origin o WHERE o.delivery_id=d.delivery_id)))").all(id,name,auth) : [];
    const used=[media.some(m=>m.kind==='text')&&t('文字回传','Text delivery'),info?.search&&t('联网搜索','Web search'),info?.image&&t('看图工具','Image viewer'),info?.preview&&t('文件正文传入','Document excerpt supplied'),info?.drawing&&t('生成图片','Image generation'),
      media.some(m=>m.kind==='image')&&t('图片回传','Image delivery'),media.some(m=>m.kind==='file')&&t('文件回传','File delivery')].filter(Boolean);
    return [['@'+name,info?.host,info?.model].filter(Boolean).join(' · '),
      registered?t('队列已登记','Queue registered'):t('队列未确认','Queue unverified'),
      used.length?t('实测 · ','Observed · ')+used.join(t('、',', ')):t('暂无实测记录','No observations yet')].join('\n');
  });
  return [t('【'+room.name+' · AI能力】','【'+room.name+' · AI capabilities】'),...rows,
    t('【微信桥 · 群聊文章】\nHTML 图文生成、离线文件下载、互动计算器\n在线阅读链接需工作台转发就绪。','【WXBR · Group articles】\nIllustrated HTML, offline downloads and interactive calculators\nOnline reading links require a working workspace relay.'),
    t('按本群历史记录展示。模型为最近一次记录。未列出的能力尚未验证。回传以平台受理为准。','Group history only. Model shown is the last observed. Unlisted skills are unverified. Delivery means platform acceptance.')].join('\n\n');
}
