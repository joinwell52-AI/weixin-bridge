// 微信 MCP 与本地配套服务共享的纯声明和校验函数。
const uuidPattern = '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$';
const refPattern = '^[A-Za-z0-9_一-鿿][A-Za-z0-9_.一-鿿-]{0,127}$';
const uuid = { type: 'string', format: 'uuid', pattern: uuidPattern };
const reference = { type: 'string', pattern: refPattern };
const taskId = { type: 'string', pattern: '^TASK-[A-Za-z0-9][A-Za-z0-9._-]{0,255}$' };
const turnId = { type: 'string', pattern: '^[a-f0-9]{64}$' };
export const isTaskWindowId = value => typeof value === 'string' && new RegExp(taskId.pattern, 'u').test(value);

const objectSchema = (properties, required = []) => ({
  type: 'object', properties, required, additionalProperties: false
});
// 这里只接收结构化说明。文字交给宿主作为文本节点渲染，源数据、动作及授权需重新解析。
const plainPattern = String.raw`^(?=\s*\S)(?![\s\S]*(?:[<>\u0000-\u001F\u007F]|//|[Jj][Aa][Vv][Aa][Ss][Cc][Rr][Ii][Pp][Tt]:|[Dd][Aa][Tt][Aa]:|[Ff][Ii][Ll][Ee]:|[Mm][Aa][Ii][Ll][Tt][Oo]:|[Ww][Ww][Ww]\.))[^\r\n]+$`;
const plain = (maxLength) => ({ type: 'string', minLength: 1, maxLength, pattern: plainPattern });
const kind = (value) => ({ type: 'string', const: value });
const column = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$' };
const block = { oneOf: [
  objectSchema({ kind: kind('narrative'), text: plain(1000) }, ['kind', 'text']),
  objectSchema({ kind: kind('facts'), source_ref: reference }, ['kind', 'source_ref']),
  objectSchema({
    kind: kind('table'), source_ref: reference,
    columns: { type: 'array', items: column, minItems: 1, maxItems: 8, uniqueItems: true }
  }, ['kind', 'source_ref']),
  objectSchema({ kind: kind('input'), field_ref: reference }, ['kind', 'field_ref'])
] };
const action = objectSchema({
  kind: { type: 'string', enum: ['submit_task_draft', 'decide_approval', 'submit_response', 'ask_followup'] },
  reference
}, ['kind', 'reference']);
const specification = objectSchema({
  title: plain(80), purpose: plain(300),
  blocks: { type: 'array', items: block, minItems: 1, maxItems: 16 },
  actions: { type: 'array', items: action, minItems: 0, maxItems: 4 }
}, ['title', 'purpose', 'blocks', 'actions']);
const pageSchema = objectSchema({ specification, request_id: uuid }, ['specification', 'request_id']);
const cfmSpecification = { ...specification, properties: { ...specification.properties,
  actions: { ...specification.properties.actions, maxItems: 1 } } };
const scopedTurn = { task_id: taskId, turn_id: turnId, request_id: uuid };
const scopedTurnKeys = Object.keys(scopedTurn);
const readOnly = { readOnlyHint: true };

export const toolRoutes = new Map([
  ['weixin_channel_status', '/v1/channel/status'],
  ['weixin_publish_reply', '/v1/channel/reply'],
  ['weixin_request_page', '/v1/channel/page'],
  ['weixin_delivery_status', '/v1/channel/delivery'],
  ['weixin_cfm_get_task_context', '/v1/cfm/task/context'],
  ['weixin_cfm_publish_task_reply', '/v1/cfm/task/reply'],
  ['weixin_cfm_request_task_page', '/v1/cfm/task/page'],
  ['weixin_cfm_get_page_status', '/v1/cfm/task/page-status']
]);

export const tools = [
  { name: 'weixin_channel_status', description: '查询当前授权范围的微信连接状态。', inputSchema: objectSchema({}) },
  { name: 'weixin_publish_reply', description: '投递当前任务中已保存的一条 PM 公开回复，引用由宿主验证。服务按同一回复去重。', inputSchema: objectSchema({ reference, request_id: uuid }, ['reference', 'request_id']) },
  { name: 'weixin_request_page', description: '仅当当前对话需要页面时，组合说明、事实、表格和输入块，申请为绑定接收方生成本次页面。数据及语义动作引用须经宿主核对，用户在页面确认后方可提交。相同请求使用同一 request_id。', inputSchema: pageSchema },
  { name: 'weixin_delivery_status', description: '查询当前授权范围内指定投递请求的状态。accepted 表示平台受理。', inputSchema: objectSchema({ request_id: uuid }, ['request_id']) },
  { name: 'weixin_cfm_get_task_context', description: '读取此 MCP 能力值绑定的 CodeFlowMu 根任务、工作区和微信通道状态。',
    inputSchema: objectSchema({}), annotations: readOnly },
  { name: 'weixin_cfm_publish_task_reply', description: '按根任务号和原微信轮次投递已保存的 PM 公开回复。宿主验证回复引用。',
    inputSchema: objectSchema({ ...scopedTurn, reference }, [...scopedTurnKeys, 'reference']) },
  { name: 'weixin_cfm_request_task_page', description: '为指定根任务和原微信轮次请求进度展示、交车填写或审批确认页面。由宿主验证资料和动作引用。',
    inputSchema: objectSchema({ ...scopedTurn, specification: cfmSpecification }, [...scopedTurnKeys, 'specification']) },
  { name: 'weixin_cfm_get_page_status', description: '按根任务和页面请求号查询页面处理状态、正式业务回执、链接及结果的微信投递状态。',
    inputSchema: objectSchema({ task_id: taskId, request_id: uuid }, ['task_id', 'request_id']), annotations: readOnly }
];

const englishDescriptions = {
  weixin_channel_status: 'Check the WeChat connection within the current authorization scope.',
  weixin_publish_reply: 'Send one public PM reply saved in the current task. The host validates the reference and duplicate sends are suppressed.',
  weixin_request_page: 'When the current conversation needs a page, combine text, facts, tables and inputs for the bound recipient. The host verifies references and the user confirms before submitting. Reuse request_id for retries.',
  weixin_delivery_status: 'Check a delivery request within the current authorization scope. Accepted means the platform accepted the send.',
  weixin_cfm_get_task_context: 'Read the CodeFlowMu root task and workspace bound to this MCP capability and check the WeChat channel state.',
  weixin_cfm_publish_task_reply: 'Deliver a stored public PM reply for the specified root task and original WeChat turn. The host verifies the reply reference.',
  weixin_cfm_request_task_page: 'Request a progress, handover, or approval page for the specified root task and original WeChat turn. The host verifies data and action references.',
  weixin_cfm_get_page_status: 'Read page progress, the authoritative business receipt, and the WeChat delivery states for the page link and result.'
};

export const listTools = language => language === 'en' ?
  tools.map(tool => ({ ...tool, description: englishDescriptions[tool.name] })) : tools;

export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const channelStates = ['unbound', 'binding', 'online', 'offline', 'expired', 'degraded', 'disabled'];
export const deliveryStates = ['queued', 'sending', 'accepted', 'failed', 'unknown', 'expired'];
export const businessStates = ['created', 'approved', 'rejected', 'stale', 'saved'];
export const pageStates = ['queued', 'preparing', 'read_only', 'awaiting_submission', 'submission_received', 'expired', 'revoked', 'processed'];
// 本实现仅解释本文件实际使用的 JSON Schema 子集；枚举、属性和长度均来自对外公布的同一份规则。
const toolSchemas = new Map(tools.map(tool => [tool.name, tool.inputSchema]));
function matches(schema, value) {
  if (schema.oneOf) return schema.oneOf.filter(variant => matches(variant, value)).length === 1;
  if (schema.type === 'object') {
    return isObject(value) && schema.required.every(key => Object.hasOwn(value, key)) &&
      Object.keys(value).every(key => Object.hasOwn(schema.properties, key) && matches(schema.properties[key], value[key]));
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems &&
      (!schema.uniqueItems || new Set(value).size === value.length) && value.every(item => matches(schema.items, item));
  }
  if (schema.type !== 'string' || typeof value !== 'string') return false;
  const length = [...value].length;
  return (schema.const === undefined || value === schema.const) &&
    (!schema.enum || schema.enum.includes(value)) &&
    (schema.minLength === undefined || length >= schema.minLength) &&
    (schema.maxLength === undefined || length <= schema.maxLength) &&
    (!schema.pattern || new RegExp(schema.pattern, 'u').test(value));
}

export function validToolArguments(name, args) {
  const schema = toolSchemas.get(name);
  return schema !== undefined && matches(schema, args);
}
export function validPageSpecification(value) {
  return matches(specification, value);
}
