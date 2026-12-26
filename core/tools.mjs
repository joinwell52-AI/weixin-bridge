const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false
});
const id = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_.-]+$' };
export const windowIdPattern = '^(?:[a-zA-Z0-9_.-]{1,128}|room:[0-9a-f-]{36})$';
const windowId = { ...id, pattern: windowIdPattern };
const cursor = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
export const maxEventWaitMs = 20_000;
const literal = value => ({ type: 'string', const: value });
const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const choices = (...values) => ({ type: 'string', enum: values });
const array = items => ({ type: 'array', items });
const content = { oneOf: [
  object({ type: literal('text'), text: text(4000) }),
  object({ type: literal('link'), url: text(2048), title: text(160) }, ['type', 'url']),
  object({ type: choices('image', 'file'), name: text(120) })
] };
const account = { account_id: id };
const scope = { ...account, conversation_id: id };
const attachment = object({ attachment_id: id, type: choices('image', 'file'), name: text(120) });
const deliveryState = choices('queued', 'sending', 'accepted', 'failed', 'unknown', 'expired');
const roomTurn = object({
  room_id: id, name: text(60), assistants: array(text(24)), mentions: array(text(24)), delegated: { type: 'boolean' },
  history: array(object({ sender: text(128), text: text(1200) }))
}, ['room_id', 'name', 'assistants', 'mentions', 'history']);
const event = object({
  ...scope, event_id: id, message_id: text(512), time_ms: cursor,
  content: { oneOf: [object({ type: literal('text'), text: text(16384) }), object({ type: literal('attachments') })] },
  can_reply: { type: 'boolean' }, attachments: array(attachment), preferred_name: text(24), room: roomTurn
}, ['account_id', 'conversation_id', 'event_id', 'message_id', 'time_ms', 'content', 'can_reply']);
const result = object({
  ...scope, delivery_id: id, request_id: id,
  state: deliveryState,
  resend_of: id, original_delivery_id: id, confirmation_id: id, requested_at: cursor, source: id,
  warning: text(400), my_files: text(160),
  attempts: array(object({delivery_id:id,state:deliveryState,resend_of:id,requested_at:cursor,source:id},['delivery_id','state'])),
  links: object({allowed:cursor, filtered:cursor, reasons:object({disabled:cursor, https_required:cursor,
    invalid_url:cursor, credentials:cursor, origin_denied:cursor},[])}),
  reconciliation: choices('unsupported', 'confirmed', 'unverified')
}, ['account_id', 'conversation_id', 'delivery_id', 'request_id', 'state']);
const status = object({
  accounts: array(object({
    ...scope, state: choices('unbound', 'binding', 'online', 'offline', 'expired', 'degraded', 'disabled'),
    welcome_state: deliveryState, preferred_name: text(24)
  }, ['account_id', 'state'])),
  receive_types: array(choices('text', 'image', 'file')), send_types: array(choices('text', 'link', 'image', 'file')), link_format: literal('text')
});
const errorResult = object({ code: { type: 'string', pattern: '^[a-z_]{1,64}$' } });

const windowTitle = { type: 'string', minLength: 1, maxLength: 140, pattern: '^[^<>\\x00-\\x1f\\x7f]+$' };

export const tools = [
  ['weixin_channel_status', 'List your granted accounts and channel capabilities. Show preferred_name, account_id and state when choosing accounts.', object({}), status],
  ['weixin_read_events', 'Read events in cursor order. Omit cursor to resume from your acknowledged position. Set wait_ms to wait for a message when the queue is empty. Pass window_title to bind the personal chat. For a group chat, use a separate chat and its exact room:<ID> as window_id.',
    object({ ...account, cursor, limit: { type: 'integer', minimum: 1, maximum: 100 },
      wait_ms: { type: 'integer', minimum: 0, maximum: maxEventWaitMs },
      window_id: windowId,
      window_title: windowTitle }, ['account_id']),
    object({ next_cursor: cursor, events: array(event) })],
  ['weixin_ack_events', 'Acknowledge that all events through this returned cursor were processed.',
    object({ ...account, cursor, window_id: windowId, window_title: windowTitle }, ['account_id', 'cursor']), object({ cursor })],
  ['weixin_send_message', 'Text may contain multiple HTTPS URLs. Check links.allowed, links.filtered and links.reasons in receipts. Queue text, an approved HTTPS link, an image or a file to an authorized conversation. Reuse request_id to retry. For authorized notifications omit reply_to and specify notification_type (completion, scheduled, alert, approval or progress). Pass notification_route with the registered source route ID for automatic attribution. Send the original .xlsx attachment for WeChat preview. Never convert it to PDF unless explicitly requested, even if link sharing is unavailable.',
    object({ ...scope, request_id: id, reply_to: id, notification_type: choices('completion','scheduled','alert','approval','progress'), notification_route: text(256), room_assistant: text(24), content },
      ['account_id', 'conversation_id', 'request_id', 'content']), result],
  ['weixin_resend_message', 'Only after explicit user confirmation. Resend an existing personal delivery without rerunning work. Pass the latest delivery_id as resend_of and reuse one confirmation_id for duplicate clicks. Unknown may already have arrived. Check My files first.',
    object({...scope,resend_of:id,confirmation_id:id}),result],
  ['weixin_delivery_status', 'Read the delivery state by delivery ID. Accepted means upstream accepted the send.',
    object({ ...account, delivery_id: id }), result],
  ['weixin_download_attachment', 'Download an authorized inbound attachment by its event and attachment IDs.',
    object({ ...account, event_id: id, attachment_id: id }),
    object({ ...attachment.properties, path: text(4096), size: cursor })]
].map(([name, description, inputSchema, success]) => ({
  name, description, inputSchema, outputSchema: { type: 'object', oneOf: [success, errorResult] }
}));

const chineseDescriptions = {
  weixin_resend_message: '仅在用户明确确认补发后调用。先查投递状态，未知可能已送达，有原件优先提示「我的文件」。resend_of 填最后一次个人投递 ID，同一次确认重试沿用 confirmation_id。不得重跑原任务。',
  weixin_channel_status: '列出已授权的微信账号和通道能力。选择账号时展示称呼（preferred_name）、账号编号和状态，未设置称呼时标明未设置。',
  weixin_read_events: '按游标读取消息和已授权的附件引用。省略 cursor 可从上次确认的位置继续。设置 wait_ms 可静默等待。个人聊天传 window_title。群聊请使用独立聊天窗口，并传该群聊的 room:<ID> 作为 window_id。',
  weixin_ack_events: '确认已处理到指定游标的全部消息。',
  weixin_send_message: '正文可直接包含多个 HTTPS 网址，按账号逐条校验。回执 links 含 allowed、filtered、reasons。向已授权的会话投递文字、已授权的 HTTPS 链接、图片或文件。重试沿用相同 request_id。获授权的主动通知省略 reply_to，传 notification_type（completion 任务完成、scheduled 定时、alert 异常、approval 待确认、progress 进度）。传 notification_route 为已登记的来源线路 ID，微信桥自动标注来源，勿猜测 ID。Excel 直接发 .xlsx 原文件，微信可预览。除非用户明确要求 PDF，不要转 PDF，也不要因链接不支持而改格式。',
  weixin_delivery_status: '按投递 ID 查询状态。accepted 表示微信平台已受理。',
  weixin_download_attachment: '按事件和附件 ID 下载已授权的入站附件。'
};

export const listTools = language => language === 'en' ? tools :
  tools.map(tool => ({ ...tool, description: chineseDescriptions[tool.name] }));

const schemas = new Map(tools.map(tool => [tool.name, tool]));
function matches(schema, value) {
  if (schema.oneOf) return schema.oneOf.some(option => matches(option, value));
  if (schema.type === 'object') return value && typeof value === 'object' && !Array.isArray(value) &&
    schema.required.every(key => Object.hasOwn(value, key)) &&
    Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties, key) && matches(schema.properties[key], item));
  if (schema.type === 'integer') return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum;
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'array') return Array.isArray(value) && value.every(item => matches(schema.items, item));
  return typeof value === 'string' && (schema.const === undefined || value === schema.const) &&
    (!schema.enum || schema.enum.includes(value)) &&
    (schema.minLength === undefined || value.length >= schema.minLength) &&
    (schema.maxLength === undefined || value.length <= schema.maxLength) &&
    (!schema.pattern || new RegExp(schema.pattern).test(value));
}

export function validArguments(name, args) {
  return schemas.has(name) && matches(schemas.get(name).inputSchema, args);
}

export function validSuccess(name, data) {
  return schemas.has(name) && matches(schemas.get(name).outputSchema.oneOf[0], data);
}

export function validError(data) {
  return matches(errorResult, data);
}
