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

function featureMenu(t,group,details,queue,workspace) {
  const lines=[];
  if (details) {
    lines.push(t('【试试这样说】','【Examples】'));
    const prefix=group?t('@小桥 ','@xiaoqiao '):'';
    for (const example of [
      t('查一下南京今天的天气','Find today’s weather in Nanjing'),
      t('画一张汽车租赁海报','Draw a car rental poster'),
      t('总结刚发的 PDF','Summarize the PDF I sent'),
      ...(queue?[t('生成 Excel 租车台账','Create an Excel rental log'),
        t('生成 HTML 图文报告，支持交互式计算','Make an HTML report with a calculator')]:[])
    ]) lines.push(prefix+example);
    if(queue)lines.push('',t('【回传格式】','【Output formats】'),
      t('图片　PNG、JPEG','Images  PNG, JPEG'),
      t('文档　PDF、Word、PPT','Documents  PDF, Word, PPT'),
      t('表格　Excel、CSV','Tables  Excel, CSV'),
      t('文本　Markdown、TXT','Text  Markdown, TXT'),
      t('文章　HTML 离线附件','Articles  Offline HTML'),
      t('单个文件最多 16 MiB','Up to 16 MiB per file'));
    if(queue && workspace)lines.push(t('工作台转发就绪后可附在线阅读链接','Online reading requires a live relay'));
  } else {
    lines.push(t('【AI 功能】','【AI features】'),
      t('问答写作 · 翻译润色','Chat, writing and translation'),
      t('联网搜索 · 资料整理','Web search and research'),
      t('识别图片 · 生成图片','Image analysis and generation'),
      t('总结文档 · 分析表格','Document summaries and spreadsheet analysis'),
      '',t('【微信桥功能】','【Bridge features】'),
      t('收发图文 · 传送文件','Messages, images and files'));
    if(queue)lines.push(t('生成图和文件自动回传','Automatic image and file delivery'),
      t('HTML 图文文章 · 交互式计算','HTML articles and calculators'));
    if(workspace)lines.push(t('工作台 · 我的文件 · 表单','Workspace, files and forms'));
    if(group)lines.push('',t('【群聊用法】','【Group commands】'),
      t('@小桥 提问','@xiaoqiao Ask a question'),
      t('@所有 分别回答','@all Separate answers'),
      t('@协作 分工汇总','@collab Team summary'));
    lines.push('',t('发「AI能力详情」看示例和格式','Send /capabilities details for examples'));
  }
  lines.push(t('AI 功能取决于当前模型和工具','AI features depend on the model and tools'));
  return lines;
}

export function capabilityReport(db,room,names,t,details=false,workspace=false) {
  const id=room.room_id;
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const exists=table=>get("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",table);
  let queue=false;
  const rows=names.map(name=>{
    const personal=get('SELECT * FROM room_personal_assistants WHERE room_id=? AND name=? AND approved=1',id,name);
    const route=personal?.route_key ?? (name==='小桥'?get('SELECT window_id FROM room_route_chat_ids WHERE room_id=?',id)?.window_id:null);
    const registered=route && (personal ? exists('codex_queue_routes') && get('SELECT 1 FROM codex_queue_routes q JOIN accounts a USING(epoch) WHERE q.route_key=? AND a.id=? AND a.active=1',route,personal.account_id)
      : exists('codex_group_queues') && get('SELECT 1 FROM codex_group_queues WHERE room_id=? AND window_id=?',id,route));
    const auth=personal?.authorization_id??'';
    const info=route && get('SELECT * FROM group_ai_usage WHERE room_id=? AND route=? AND auth=?',id,route,auth);
    if (registered) queue=true;
    return ['@'+name,info?.host,info?.model].filter(Boolean).join(' · ');
  });
  return [t('【'+room.name+' · AI能力】','【'+room.name+' · AI features】'),
    ...rows,'',...featureMenu(t,true,details,queue,workspace)].join('\n');
}

export function personalCapabilityReport(db,row,focus,t,details=false,workspace=false) {
  const key=focus.route_key;
  const info=db.prepare('SELECT host,model FROM personal_ai_usage WHERE epoch=? AND route=?').get(row.epoch,key);
  const registered=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='codex_queue_routes'").get()
    && db.prepare('SELECT 1 FROM codex_queue_routes WHERE epoch=? AND account_id=? AND route_key=?').get(row.epoch,row.id,key);
  const label=focus.label.replace(/\s+/gu,' ').trim();
  const title=info?.host && !label.startsWith(info.host) ? info.host+' · '+label : label;
  return [t('【个人线路 · AI能力】','【Personal · AI features】'),title,
    ...(info?.model?[t('最近模型　','Last model  ')+info.model]:[]),
    '',...featureMenu(t,false,details,registered,workspace)].join('\n');
}

export function observePersonal(db,row,target,active) {
  return ({model,search,image,drawing})=>{
    if (!active() || target.sessionId!==row.route_key) return;
    const host=['Codex','CodexMM'].includes(target.hostName)?target.hostName:'';
    const label=typeof model==='string' && /^[a-z0-9][a-z0-9._ /-]{0,79}$/iu.test(model)?model:'';
    db.prepare(`INSERT INTO personal_ai_usage VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(epoch,route) DO UPDATE SET host=excluded.host,model=excluded.model,
      search=max(search,excluded.search),image=max(image,excluded.image),drawing=max(drawing,excluded.drawing)`)
      .run(row.epoch,row.route_key,host,label,+!!search,+!!image,+!!drawing);
  };
}
