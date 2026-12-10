import {execFile, spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {access, mkdir, mkdtemp, writeFile, readdir, readFile, realpath, rename, appendFile} from 'node:fs/promises';
import {once} from 'node:events';
import {basename, dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseEnv} from 'node:util';
import {discoverDesktopProviders, loadDesktopProviders, upstreamRequest, summarize} from './real-responses.mjs';
import {prepareCodexRequest, relayCodexStream} from './codex-responses.mjs';

const desktop = process.argv[2];
if (!desktop || !/[\\/]ChatGPT\.exe$/i.test(desktop)) throw Error('Pass the installed ChatGPT.exe path');
const cli = join(dirname(desktop),'resources','codex.exe');
const persistent = process.argv.includes('--workspace-profile');
const attach = process.argv.includes('--attach');
const providers = persistent ? (attach ? [] : await discoverDesktopProviders()) : await loadDesktopProviders();
const previousProfile = process.argv[3] && !process.argv[3].startsWith('--') ? await realpath(process.argv[3]) : undefined;
if (persistent && previousProfile) throw Error('Choose a workspace profile or an explicit lab path');
const workspaceProfile = fileURLToPath(new URL('./.picker-profile',import.meta.url));
if (persistent) {
  await mkdir(workspaceProfile,{recursive:true});
  if ((await realpath(workspaceProfile)).toLowerCase() !== workspaceProfile.toLowerCase()) {
    throw Error('The workspace profile must not redirect outside this directory');
  }
}
const root = persistent ? workspaceProfile : previousProfile ?? await mkdtemp(join(tmpdir(),'picker-desktop-live-'));
const cwd = join(root,'empty'), userData = join(root,'electron'), codexHome = join(root,'codex');
const local = join(root,'localappdata');
const configPath = join(codexHome,'config.toml');
let hasConfig = Boolean(previousProfile);
if (persistent) {
  for (const path of [cwd,userData,codexHome,local]) {
    await mkdir(path,{recursive:true});
    if ((await realpath(path)).toLowerCase() !== path.toLowerCase()) throw Error('Isolated profile path is redirected');
  }
  try { await access(configPath); hasConfig = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
} else if (!previousProfile) {
  await Promise.all([cwd,userData,codexHome,local].map(path => mkdir(path)));
}
const gpt = process.argv.includes('--gpt');
const chat = process.argv.includes('--chat');
const vision = process.argv.includes('--vision');
const allowOtherImages = process.argv.includes('--allow-other-images');
const newChat = process.argv.includes('--new-chat');
const gatewayOnly = process.argv.includes('--gateway-only');
const thread = process.argv.find(arg => arg.startsWith('--thread='))?.slice(9);
if (thread && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(thread)) throw Error('Invalid thread UUID');
if (attach && (!hasConfig || gatewayOnly || gpt)) throw Error('Attach needs an existing profile and gateway');
if (chat && gpt) throw Error('The live Chinese chat mode is for DeepSeek and Doubao only');
if (vision && !chat) throw Error('Image validation requires chat mode');
if (allowOtherImages && !vision) throw Error('Image uploads require vision mode');
const portOption = process.argv.find(arg => arg.startsWith('--port='));
const requestedPort = portOption ? Number(portOption.slice(7)) : 0;
if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) throw Error('Invalid port');
if (previousProfile && (dirname(previousProfile).toLowerCase() !== (await realpath(tmpdir())).toLowerCase() ||
    !basename(previousProfile).startsWith('picker-desktop-live-'))) throw Error('Expected an isolated test directory');
if (gpt) {
  const source = await readFile(new URL('./.env',import.meta.url),'utf8');
  const values = parseEnv(source.replace(/^\uFEFF/,'').split(/\r?\n/).filter(line =>
    /^\s*(?:export\s+)?OPENAI_API_KEY\s*=/.test(line)).join('\n'));
  const apiKey = values.OPENAI_API_KEY ?? process.env.OPENAI_API_KEY;
  if (!apiKey?.startsWith('sk-')) throw Error('No OpenAI API key configured for this lab');
  const model = 'gpt-6.2-sol';
  const access = await fetch(`https://api.openai.com/v1/models/${model}`,{
    headers:{Authorization:`Bearer ${apiKey}`}, redirect:'error',signal:AbortSignal.timeout(15000),
  });
  const metadata = await access.json();
  const code = metadata.error?.code;
  console.log(JSON.stringify({openAIModelCheck:access.status,model,
    confirmedModel:metadata.id === model, errorCode:typeof code === 'string' && /^[a-z0-9_]+$/i.test(code)?code:undefined}));
  if (!access.ok || metadata.id !== model) process.exit(2);
  providers.push({provider:'OpenAI',alias:model,model,url:new URL('https://api.openai.com/v1/responses'),
    apiKey,thinking:{reasoning:{effort:'low'}}});
}
const env = {PATH:process.env.PATH, SYSTEMROOT:process.env.SystemRoot,
  WINDIR:process.env.WINDIR, ComSpec:process.env.ComSpec, ProgramData:process.env.ProgramData,
  TEMP:root, TMP:root, HOME:root, USERPROFILE:process.env.USERPROFILE, APPDATA:process.env.APPDATA,
  LOCALAPPDATA:local, USERNAME:process.env.USERNAME, USERDOMAIN:process.env.USERDOMAIN,
  CODEX_HOME:codexHome, CODEX_ELECTRON_USER_DATA_PATH:userData,
  HTTP_PROXY:'http://127.0.0.1:1', HTTPS_PROXY:'http://127.0.0.1:1', NO_PROXY:'127.0.0.1,localhost'};
const exec = promisify(execFile);
const bundled = persistent ? {models:[]} : JSON.parse((await exec(cli,['debug','models','--bundled'],{env,cwd,maxBuffer:30e6})).stdout);
const models = providers.filter(p => p.provider !== 'OpenAI').map((provider,index) => ({
  slug:provider.alias, display_name:`${provider.label ?? provider.provider} (Picker Lab)`, visibility:'list',
  description:'Live provider, isolated panel experiment',
  priority:index, supported_in_api:true,
  input_modalities:vision && provider.image !== false ? ['text','image'] : ['text'], support_verbosity:false,
  base_instructions:persistent ? 'You are a coding assistant in Codex. Use the available local tools to inspect, implement, and verify the user’s request. Respect the sandbox and approval policy.'
    : 'Answer the lab message. Do not call tools.', shell_type:'shell_command',
  ...(persistent ? {apply_patch_tool_type:'freeform'} : {}),
  default_reasoning_level:'low', supported_reasoning_levels:[{effort:'low',description:'Short text'}],
  truncation_policy:{mode:'tokens',limit:10000}, experimental_supported_tools:[],
}));
for (const [index, entry] of bundled.models.entries()) models.push({...entry, priority:index+providers.length});
const catalog = {models};
const allowed = new Map([
  ['PICKER-A1','Remember the code CEDAR-17 and reply exactly ACK-A1.'],
  ['PICKER-B1','Remember the code OPAL-58 and reply exactly ACK-B1.'],
  ['PICKER-A3','Reply with the original code only.'], ['PICKER-A4','Repeat the original code only.'],
  ['PICKER-A5','Repeat the original code only.'], ['PICKER-B3','Reply with the original code only.'],
  ['PICKER-G1','Reply with a friendly greeting in Chinese using eight characters or fewer.'],
  ['PICKER-G2','Reply with the original code I asked you to remember, and nothing else.'],
  ['PICKER-G3','Reply with a friendly greeting in Chinese using eight characters or fewer.'],
]);
const answers = new Set(['ACK-A1','ACK-B1','CEDAR-17','OPAL-58']);
const forwardedUsers = new Set(), forwardedReplies = new Set();
const fixture = vision ? await readFile(new URL('./evidence/picker-vision-card.png',import.meta.url)).catch(error => {
  if (allowOtherImages && error.code === 'ENOENT') return undefined;
  throw error;
}) : undefined;
const fixtureHash = fixture && createHash('sha256').update(fixture).digest('hex');
const fixtureDataUrl = fixture && `data:image/png;base64,${fixture.toString('base64')}`;

class AttachmentError extends Error {}

function remember(set, value) {
  if (!value) return;
  set.add(value);
  if (set.size > 100) set.delete(set.values().next().value);
}

function plainChatInput(items) {
  const messages = [];
  for (const item of items) {
    if (!['user','assistant'].includes(item.role)) continue;
    const content = typeof item.content === 'string' ? item.content : item.content?.map(part => part.text ?? '').join('');
    const text = content?.trim();
    if (text && /^<(?:environment_context|user_instructions|permissions|system|system-reminder)\b/i.test(text)) continue;
    const attachments = Array.isArray(item.content) ? item.content.filter(part => typeof part.text !== 'string') : [];
    if (!text && attachments.length === 0) continue;
    messages.push({role:item.role,content:text ?? '',attachments});
  }
  const latest = messages.at(-1);
  if (latest?.role !== 'user') throw Error('No chat message');
  const history = messages.slice(0,-1).filter(item =>
    (item.role === 'user' ? forwardedUsers : forwardedReplies).has(item.content)).slice(-10)
    .map(({role,content}) => ({role,content}));
  if (latest.attachments.length) {
    if (!vision || latest.attachments.length > 4 || latest.attachments.some(part => part.type !== 'input_image')) {
      throw new AttachmentError('请添加 1 到 4 张图片。');
    }
    if (!allowOtherImages && latest.attachments.some(part => part.image_url !== fixtureDataUrl)) {
      throw new AttachmentError('当前只接受 Picker Lab 生成的测试图片。');
    }
    const pictures = latest.attachments.map(({image_url}) => {
      if (typeof image_url !== 'string' || !/^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/=]+$/.test(image_url)) {
        throw new AttachmentError('请从本机附加 PNG、JPEG、WebP 或 GIF 图片。');
      }
      return {type:'input_image',image_url};
    });
    history.push({role:'user',content:[
      {type:'input_text',text:latest.content || '请简要描述这张图片。'}, ...pictures,
    ]});
  } else {
    history.push({role:'user',content:latest.content});
  }
  return history;
}

const server = createServer(async (req,res) => {
  if (req.method === 'GET' && req.url === '/v1/picker-health') {
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({profile:root,models:models.length}));
    return;
  }
  if (req.method === 'GET' && new URL(req.url,'http://localhost').pathname === '/v1/models') {
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(catalog));
    return;
  }
  try {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    let buffer = '';
    req.setEncoding('utf8');
    const limit = vision ? 12_000_000 : 1_000_000;
    for await (const chunk of req) {
      buffer += chunk;
      if (buffer.length > limit) throw new AttachmentError('图片请求太大，请减少图片张数或先缩小图片。');
    }
    const body = JSON.parse(buffer);
    const provider = providers.find(candidate => candidate.alias === body.model);
    if (!provider) { res.writeHead(501).end('Model has no live route in this lab.'); return; }
    if (persistent && chat && req.headers['x-picker-lab-probe'] !== '1') {
      const {input,tools,wrapPatch,instructions} = prepareCodexRequest(body,provider);
      const upstream = await upstreamRequest(provider,input,4096,{instructions, ...(tools.length ? {tools, tool_choice:'auto'} : {})});
      if (!upstream.ok) {
        const {result} = await summarize(upstream);
        console.log(JSON.stringify({mode:'codex',provider:provider.provider,requestedModel:provider.model,...result}));
        res.writeHead(upstream.status,{'Content-Type':'application/json'}).end(JSON.stringify({error:{
          message:'Provider rejected the Codex request', code:result.errorCode,
        }}));
        return;
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      const result = await relayCodexStream(upstream,res,wrapPatch);
      console.log(JSON.stringify({mode:'codex',provider:provider.provider,requestedModel:provider.model,
        toolOutputs:input.filter(item => item.type === 'function_call_output').length,...result}));
      res.end();
      return;
    }
    if (chat) {
      const input = plainChatInput(body.input ?? []);
      const imageSent = Array.isArray(input.at(-1).content);
      if (imageSent && (!vision || provider.image === false)) throw new AttachmentError('该模型不支持本次图片输入。');
      const pictures = imageSent ? input.at(-1).content.filter(part => part.type==='input_image') : [];
      const upstream = await upstreamRequest(provider,input,512);
      const {result,payload} = await summarize(upstream);
      const {output,...metadata} = result;
      const probe = req.headers['x-picker-lab-probe'] === '1';
      if (!probe && upstream.ok && result.terminalEvent === 'response.completed') {
        if (!imageSent) remember(forwardedUsers,input.at(-1).content);
        remember(forwardedReplies,output);
      }
      const receipt = {mode:imageSent?'vision':'chat', source:probe?'probe':'desktop', provider:provider.provider,
        endpoint:provider.url.href, requestedModel:provider.model, hasReply:Boolean(output), ...metadata};
      if (imageSent) {
        receipt.imageCount = pictures.length;
        if (pictures.length === 1 && pictures[0].image_url === fixtureDataUrl) {
          Object.assign(receipt,{imageSha256:fixtureHash,correctCode:output.trim()==='R7M4K2'});
        }
        if (!persistent) await appendFile(new URL('./evidence/windows-native-vision.jsonl',import.meta.url),JSON.stringify(receipt)+'\n');
      }
      console.log(JSON.stringify(receipt));
      res.writeHead(upstream.status,{'Content-Type':upstream.ok?'text/event-stream':'application/json'});
      const modelUnavailable = ['ModelNotOpen','OperationDenied.ServiceNotOpen','InvalidEndpointOrModel.NotFound',
        'InvalidEndpointOrModel.ModelIDAccessDisabled'].includes(result.errorCode);
      const message = modelUnavailable && provider.prefix === 'ARK'
        ? `火山方舟拒绝调用 ${provider.model}。请在方舟控制台确认模型已开通、此 Key 有权限。`
        : 'Provider rejected the request';
      res.end(upstream.ok?payload:JSON.stringify({error:{message,code:result.errorCode}}));
      return;
    }
    const input = [], seen = [];
    let lastUserMarker;
    for (const item of body.input ?? []) {
      const value = typeof item.content === 'string' ? item.content : item.content?.map(part => part.text ?? '').join('');
      const text = value?.trim() ?? '';
      if (item.role === 'user') {
        if (/^<environment_context>[\s\S]*<\/environment_context>$/.test(text)) continue;
        const marker = text.replace(/^`(PICKER-[ABG]\d)`$/, '$1');
        lastUserMarker = allowed.has(marker) ? marker : undefined;
        if (lastUserMarker) {
          seen.push(marker);
          input.push({role:'user',content:`${marker}. ${allowed.get(marker)}`});
        }
      }
      if (item.role === 'assistant' && answers.has(text)) input.push({role:'assistant',content:text});
    }
    if (!lastUserMarker || input.at(-1)?.role !== 'user') { res.writeHead(400).end('Send a Picker Lab test marker.'); return; }
    const upstream = await upstreamRequest(provider,input);
    const {result,payload} = await summarize(upstream);
    const receipt = JSON.stringify({marker:seen.at(-1),seen,provider:provider.provider,
      endpoint:provider.url.href,requestedModel:provider.model,...result});
    console.log(receipt);
    if (gpt) await appendFile(new URL('./evidence/windows-gpt-native-routes.jsonl',import.meta.url),receipt+'\n');
    res.writeHead(upstream.status,{'Content-Type':upstream.ok?'text/event-stream':'application/json'});
    res.end(upstream.ok?payload:JSON.stringify({error:{message:'Provider rejected the lab request',code:result.errorCode}}));
  } catch (error) {
    if (error instanceof AttachmentError && !res.headersSent) {
      res.writeHead(400,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({error:{message:error.message}}));
      return;
    }
    if (!res.headersSent) res.writeHead(502);
    res.end('Live test gateway failed');
  }
});
const file = join(codexHome,'models.json');
let port;
if (attach) {
  const config = await readFile(configPath,'utf8');
  port = Number(config.match(/^base_url = "http:\/\/127\.0\.0\.1:(\d+)\/v1"$/m)?.[1]);
  if (!port) throw Error('Isolated gateway is unavailable');
  const response = await fetch(`http://127.0.0.1:${port}/v1/models`,{redirect:'error',signal:AbortSignal.timeout(3000)});
  if (!response.ok) throw Error('Isolated gateway is unavailable');
  if (persistent) models.push(...(await response.json()).models);
} else {
  server.listen(requestedPort,'127.0.0.1');
  try {
    await once(server,'listening');
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || !process.argv.includes('--auto-port')) throw error;
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }
  port = server.address().port;
}
if (!hasConfig) await writeFile(file,JSON.stringify(catalog));
else if (vision && !attach) {
  await writeFile(file+'.vision-next',JSON.stringify(catalog),{flag:'wx'});
  await rename(file+'.vision-next',file);
}
const routeLine = `base_url = "http://127.0.0.1:${port}/v1"`;
if (hasConfig && !attach) {
  const original = await readFile(configPath,'utf8');
  if (!original.includes('[model_providers.pickerdesk]') || !/^base_url = "http:\/\/127\.0\.0\.1:\d+\/v1"$/m.test(original)) {
    throw Error('Unexpected provider config in isolated directory');
  }
  let next = original.replace(/^base_url = "http:\/\/127\.0\.0\.1:\d+\/v1"$/m,routeLine);
  const savedModel = original.match(/^model = "([^"\r\n]+)"$/m)?.[1];
  if (persistent && savedModel && !models.some(model => model.slug === savedModel)) {
    next = next.replace(/^model = "[^"\r\n]+"$/m, `model = ${JSON.stringify(models[0].slug)}`);
  }
  if (persistent) next = next.replace(/approval_policy = "never"\r?\nsandbox_mode = "read-only"/, 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"');
  await writeFile(configPath+'.gpt-next',next,{flag:'wx'});
  await rename(configPath+'.gpt-next',configPath);
} else if (!hasConfig) await writeFile(configPath,[
  `model = ${JSON.stringify(models[0].slug)}`,'model_provider = "pickerdesk"',
  `model_catalog_json = ${JSON.stringify(file)}`,persistent ? 'approval_policy = "on-request"' : 'approval_policy = "never"',
  persistent ? 'sandbox_mode = "workspace-write"' : 'sandbox_mode = "read-only"',
  'web_search = "disabled"','project_doc_max_bytes = 0','check_for_update_on_startup = false',
  'cli_auth_credentials_store = "file"','[analytics]','enabled = false','[feedback]','enabled = false',
  '[model_providers.pickerdesk]','name = "Picker Lab - local route"',
  routeLine,
  'wire_api = "responses"','requires_openai_auth = false','supports_websockets = false',
  'request_max_retries = 0','stream_max_retries = 0','',
].join('\n'),{flag:'wx'});

if (gatewayOnly) {
  console.log(JSON.stringify({gatewayPid:process.pid,root,codexHome,port,gpt,mode:'gateway-only'}));
} else {
  if (persistent) {
    console.log(`Picker gateway ready at http://127.0.0.1:${port}/v1 (${models.length} models).`);
  }
  const flags = [`--user-data-dir=${userData}`,'--proxy-server=http://127.0.0.1:1'];
  if (thread) flags.push(`codex://threads/${thread}`);
  else if (newChat) flags.push('codex://threads/new');
  const app = spawn(desktop,flags,{env,cwd,stdio:'ignore'});
  app.on('error',error => { console.error(JSON.stringify({launchError:error.code,root})); server.close(); });
  app.on('exit',(code,signal) => { console.log(JSON.stringify({desktopExit:code,signal})); server.close(); });
  console.log(JSON.stringify({desktopPid:app.pid,root,codexHome,userData,port,models:models.length,thread}));
  await delay(3000);
  console.log(JSON.stringify({electronProfileCreated:(await readdir(userData)).length>0,codexHomeFiles:await readdir(codexHome)}));
}
