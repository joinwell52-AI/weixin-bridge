/* 仅用于本机演示的合成数据。引用由本机服务解释。 */
export const facts = new Map([
  ['fleet-summary', [['核查车辆', '7 辆'], ['待补照片', '3 辆'], ['涉及门店', '2 家']]],
  ['quote-terms', [['比较周期', '30 天'], ['取车地点', '南京'], ['计价条件', '里程 < 800 公里 & 市内交车']]],
]);
export const tables = new Map([
  ['fleet-gaps', {
    title: '照片缺项',
    columns: { branch: '门店', vehicle: '车辆编号', missing: '待补部位' },
    rows: [
      { branch: '城南店', vehicle: '演示车 01', missing: '右后门' },
      { branch: '城南店', vehicle: '演示车 03', missing: '仪表盘' },
      { branch: '江北店', vehicle: '演示车 05', missing: '交车全景' },
    ],
  }],
  ['vendor-quotes', {
    title: '两份报价',
    columns: { provider: '方案', fee: '月租报价', delivery: '送车时间', deposit: '押金' },
    rows: [
      { provider: '方案甲', fee: '3,600 元', delivery: '次日', deposit: '1,000 元' },
      { provider: '方案乙', fee: '3,850 元', delivery: '当天', deposit: '500 元' },
    ],
  }],
]);
export const fields = new Map([
  ['inspection-note', '补拍安排'],
  ['quote-question', '向供应商进一步核对的问题'],
]);
export const actions = new Map([
  ['note-draft', { kind: 'submit_response', label: '预览补拍安排' }],
  ['question-draft', { kind: 'ask_followup', label: '预览追问' }],
]);
export const examples = [
  {
    title: '交车照片核查', purpose: '查看各门店待补照片，填写本次补拍安排。',
    blocks: [
      { kind: 'facts', source_ref: 'fleet-summary' },
      { kind: 'table', source_ref: 'fleet-gaps', columns: ['branch', 'vehicle', 'missing'] },
      { kind: 'input', field_ref: 'inspection-note' },
    ],
    actions: [{ kind: 'submit_response', reference: 'note-draft' }],
  },
  {
    title: '短租报价比较', purpose: '比较两份报价与交车条件，整理下一步要核对的问题。',
    blocks: [
      { kind: 'narrative', text: '采购要求本月用车，优先比较总租金和车辆到店时间。' },
      { kind: 'table', source_ref: 'vendor-quotes', columns: ['provider', 'fee', 'deposit', 'delivery'] },
      { kind: 'facts', source_ref: 'quote-terms' },
      { kind: 'input', field_ref: 'quote-question' },
    ],
    actions: [{ kind: 'ask_followup', reference: 'question-draft' }],
  },
];
