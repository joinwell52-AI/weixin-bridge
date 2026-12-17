// Only an explicit operator setting enables a local packet ceiling.
export function quotaLimit(value=process.env.WX_GROUP_PACKET_LIMIT) {
  const n=Number(value);
  return Number.isSafeInteger(n) && n>=2 && n<=100 ? n : Infinity;
}
export function groupBudget(db,epoch,reply,limit=quotaLimit()) {
  if(!reply) return {used:0,remaining:0,paused:true};
  const {used,blocked}=db.prepare(`SELECT count(CASE WHEN d.state IN ('accepted','unknown','sending') THEN 1 END) used,
    max(d.reconciliation='room_rejected_-2') blocked FROM deliveries d
    WHERE d.epoch=? AND d.reply=? AND NOT EXISTS(SELECT 1 FROM room_packet_parts p WHERE p.delivery_id=d.delivery_id)`).get(epoch,reply);
  const remaining=blocked ? 0 : Number.isFinite(limit) ? Math.max(0,limit-used) : null;
  return {used,remaining,paused:remaining===0,blocked:Boolean(blocked)};
}
export function collaborationPlan(raw,available) {
  let question=raw.trim();
  const selected=[];
  while (/^[@＠]/u.test(question)) {
    const match=/^[@＠]\s*([\p{L}\p{M}\p{N}_-]+)(?=$|[\s,，、:：])/u.exec(question);
    if(!match) return {error:true};
    const name=match[1].toLowerCase();
    if(!['所有','all','小桥','xiaoqiao'].includes(name)){
      const p=available.find(a=>a.name.toLowerCase()===name);
      if(!p)return {error:true};
      if(!selected.includes(p))selected.push(p);
    }
    question=question.slice(match[0].length).replace(/^[\s,，、:：]+/u,'');
  }
  if(!question)return {error:true};
  const roles=/图片|看图|读图|识别|文件|附件|pdf|excel|image|document/iu.test(question)?
    ['提取可见信息并说明依据','复核容易误读的细节和缺失内容','交叉核对关键数字和疑点']:
    /淘汰|排名|推荐|选择|投票|选谁|比较|pick|rank/iu.test(question)?
    ['给出明确选择及理由','独立选择并检查反例和风险','核对评价依据，给出自己的选择']:
    ['提出可执行的方案并说明依据','检查风险、反例和前提条件','独立核对关键事实和数字，指出分歧并给出备选方案'];
  return {question,people:(selected.length?selected:available).map((p,i)=>({...p,role:roles[i%roles.length]}))};
}
export const answerRules='先回答当前问题，再给出依据。要求投票、推荐或排名时，有依据就明确表态，可独立反对或自我批评。依据不足时说清缺什么，不虚构结论。';
export function progressText(progress) {
  return ['协作状态 · '+progress.phase,...progress.lines].join('\n');
}
