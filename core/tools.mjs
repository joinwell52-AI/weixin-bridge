const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false
});
const id = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_.-]+$' };
const cursor = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const literal = value => ({ type: 'string', const: value });
const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const content = { oneOf: [
  object({ type: literal('text'), text: text(4000) }),
  object({ type: literal('link'), url: text(2048), title: text(160) }, ['type', 'url'])
] };
const account = { account_id: id };

export const tools = [
  ['weixin_channel_status', 'List your granted accounts and channel capabilities.', object({})],
  ['weixin_read_events', 'Read text events in cursor order. Omit cursor to resume from your acknowledged position.',
    object({ ...account, cursor, limit: { type: 'integer', minimum: 1, maximum: 100 } }, ['account_id'])],
  ['weixin_ack_events', 'Acknowledge that all events through this returned cursor were processed.',
    object({ ...account, cursor })],
  ['weixin_send_message', 'Queue text or an approved HTTPS link to an authorized conversation.',
    object({ ...account, conversation_id: id, request_id: id, reply_to: id, content },
      ['account_id', 'conversation_id', 'request_id', 'content'])],
  ['weixin_delivery_status', 'Read the delivery state by delivery ID.', object({ ...account, delivery_id: id })]
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

const schemas = new Map(tools.map(tool => [tool.name, tool.inputSchema]));
function matches(schema, value) {
  if (schema.oneOf) return schema.oneOf.some(option => matches(option, value));
  if (schema.type === 'object') return value && typeof value === 'object' && !Array.isArray(value) &&
    schema.required.every(key => Object.hasOwn(value, key)) &&
    Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties, key) && matches(schema.properties[key], item));
  if (schema.type === 'integer') return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum;
  return typeof value === 'string' && (schema.const === undefined || value === schema.const) &&
    (schema.minLength === undefined || value.length >= schema.minLength) &&
    (schema.maxLength === undefined || value.length <= schema.maxLength) &&
    (!schema.pattern || new RegExp(schema.pattern).test(value));
}

export function validArguments(name, args) {
  return schemas.has(name) && matches(schemas.get(name), args);
}
