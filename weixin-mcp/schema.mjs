// 微信 MCP 与本地配套服务共享的纯声明和校验函数。
const uuidPattern = '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[1-8][0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$';
const refPattern = '^[A-Za-z0-9_一-鿿][A-Za-z0-9_.一-鿿-]{0,127}$';
const uuid = { type: 'string', format: 'uuid', pattern: uuidPattern };
const reference = { type: 'string', pattern: refPattern, description: '宿主提供的业务引用标识。' };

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

export const tools = [
  { name: 'weixin_channel_status', description: '查询当前授权范围的微信连接状态。', inputSchema: objectSchema({}) },
  { name: 'weixin_publish_reply', description: '投递当前任务中已保存的一条 PM 公开回复，引用由宿主验证。服务按同一回复去重。', inputSchema: objectSchema({ reference, request_id: uuid }, ['reference', 'request_id']) },
  { name: 'weixin_request_page', description: '仅当当前对话需要页面时，组合说明、事实、表格和输入块，申请为绑定接收方生成本次页面。数据及语义动作引用须经宿主核对，用户在页面确认后方可提交。相同请求使用同一 request_id。', inputSchema: pageSchema },
  { name: 'weixin_delivery_status', description: '查询当前授权范围内指定投递请求的状态。accepted 表示平台受理。', inputSchema: objectSchema({ request_id: uuid }, ['request_id']) }
];
export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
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
