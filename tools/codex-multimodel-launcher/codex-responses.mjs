const nativeFunctions = new Set(['shell_command', 'exec_command', 'write_stdin', 'update_plan', 'view_image', 'apply_patch']);

export function prepareCodexRequest(body, provider) {
  const tools = (body.tools ?? []).flatMap(tool => {
    if (tool.type === 'function' && nativeFunctions.has(tool.name)) return [tool];
    if (tool.type !== 'custom' || tool.name !== 'apply_patch') return [];
    return [{type:'function', name:'apply_patch', description:tool.description,
      parameters:{type:'object', properties:{input:{type:'string', description:'The patch from *** Begin Patch through *** End Patch.'}},
        required:['input'], additionalProperties:false}}];
  });
  const wrapPatch = (body.tools ?? []).some(tool => tool.type === 'custom' && tool.name === 'apply_patch');
  const items = Array.isArray(body.input) ? body.input : [{type:'message', role:'user', content:body.input}];
  const isCall = item => ['function_call','custom_tool_call'].includes(item.type) && nativeFunctions.has(item.name);
  const isOutput = item => ['function_call_output','custom_tool_call_output'].includes(item.type);
  const outputs = new Set(items.filter(isOutput).map(item => item.call_id));
  const calls = new Set(items.filter(item => isCall(item) && outputs.has(item.call_id)).map(item => item.call_id));
  const input = items.flatMap(item => {
    if (isCall(item) && calls.has(item.call_id)) {
      const args = item.type === 'custom_tool_call' ? JSON.stringify({input:item.input}) : item.arguments;
      return [{type:'function_call', name:item.name, call_id:item.call_id, arguments:args}];
    }
    if (isOutput(item) && calls.has(item.call_id)) {
      const output = Array.isArray(item.output) ? item.output.filter(part =>
        part.type === 'input_text' || (provider.image !== false && part.type === 'input_image')) : item.output;
      return [{type:'function_call_output',call_id:item.call_id,output:Array.isArray(output) && !output.length ? '' : output}];
    }
    if (item.type && item.type !== 'message') return [];
    if (!['user','assistant','developer','system'].includes(item.role)) return [];
    const content = Array.isArray(item.content) ? item.content.filter(part => {
      if (['input_text','output_text'].includes(part.type)) return typeof part.text === 'string';
      return provider.image !== false && part.type === 'input_image' && typeof part.image_url === 'string' &&
        /^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/=]+$/.test(part.image_url);
    }) : item.content;
    if (!content?.length) return [];
    return [{type:'message',role:item.role,content}];
  });
  return {input, tools, wrapPatch, instructions:typeof body.instructions === 'string' ? body.instructions : undefined};
}

function asCustomPatch(item) {
  if (item?.type !== 'function_call' || item.name !== 'apply_patch') return item;
  const {arguments:args, ...rest} = item;
  let input = '';
  try { input = JSON.parse(args).input ?? ''; } catch { /* Incomplete arguments are replaced on the done event. */ }
  return {...rest, type:'custom_tool_call', input:typeof input === 'string' ? input : ''};
}

export async function relayCodexStream(upstream, downstream, wrapPatch) {
  const reader = upstream.body.pipeThrough(new TextDecoderStream());
  const patchItems = new Set();
  const toolNames = new Set();
  let terminalEvent, actualModel, responseId, pending = '';
  function forward(frame) {
    const lines = frame.split(/\r?\n/);
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === 'response.output_item.done' && event.item?.name) toolNames.add(event.item.name);
    if (['response.completed','response.incomplete','response.failed','error'].includes(event.type)) {
      terminalEvent = event.type;
      actualModel = event.response?.model;
      responseId = event.response?.id;
    }
    if (wrapPatch && event.item) {
      const normalized = asCustomPatch(event.item);
      if (normalized !== event.item) patchItems.add(event.item.id);
      event.item = normalized;
    }
    if (wrapPatch && event.type?.startsWith('response.function_call_arguments.') && patchItems.has(event.item_id)) return;
    if (wrapPatch && Array.isArray(event.response?.output)) event.response.output = event.response.output.map(asCustomPatch);
    downstream.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  for await (const text of reader) {
    if (downstream.destroyed) break;
    const frames = (pending + text).split(/\r?\n\r?\n/);
    pending = frames.pop();
    for (const frame of frames) forward(frame);
  }
  if (pending && !downstream.destroyed) forward(pending);
  return {terminalEvent, actualModel, responseId, toolNames:[...toolNames]};
}
