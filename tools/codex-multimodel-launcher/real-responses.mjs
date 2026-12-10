import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {pathToFileURL} from 'node:url';
import {listActivatedArkModels} from './ark-activations.mjs';

const specifications = [
  {provider:'DeepSeek', prefix:'DEEPSEEK', host:'api.deepseek.com', basePath:'', alias:'lab-real/deepseek', thinking:{reasoning:{effort:'none'}}},
  {provider:'豆包', prefix:'ARK', host:'ark.cn-beijing.volces.com', basePath:'/api/v3', alias:'lab-real/doubao', thinking:{thinking:{type:'disabled'}}},
];

async function readProviderSettings() {
  const source = await readFile(new URL('./.env', import.meta.url), 'utf8');
  const entries = source.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line =>
    /^\s*(?:export\s+)?(?:(?:DEEPSEEK|ARK)_(?:API_KEY|BASE_URL|MODEL_ID)|(?:ARK_)?(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY))\s*=/.test(line));
  return parseEnv(entries.join('\n'));
}

function arkAccessKeys(values) {
  const explicit = Boolean(values.ARK_ACCESS_KEY_ID || values.ARK_SECRET_ACCESS_KEY);
  return {
    accessKeyId:explicit ? values.ARK_ACCESS_KEY_ID : values.ACCESS_KEY_ID,
    secretKey:explicit ? values.ARK_SECRET_ACCESS_KEY : values.SECRET_ACCESS_KEY,
  };
}

export async function missingDesktopKeys() {
  const values = await readProviderSettings();
  const {accessKeyId, secretKey} = arkAccessKeys(values);
  return Object.entries({DEEPSEEK_API_KEY:values.DEEPSEEK_API_KEY, ARK_API_KEY:values.ARK_API_KEY,
    ARK_ACCESS_KEY_ID:accessKeyId, ARK_SECRET_ACCESS_KEY:secretKey})
    .filter(([,key]) => !key?.trim()).map(([name]) => name);
}

export async function loadProviders() {
  const values = await readProviderSettings();
  return specifications.map(spec => {
    const apiKey = values[`${spec.prefix}_API_KEY`];
    const model = values[`${spec.prefix}_MODEL_ID`];
    const base = values[`${spec.prefix}_BASE_URL`];
    if (!apiKey || !model || !base) throw Error(`${spec.provider} missing test settings`);
    const url = new URL(base);
    const basePath = url.pathname.replace(/\/+$/, '');
    if (url.origin !== `https://${spec.host}` || basePath !== spec.basePath ||
        url.username || url.password || url.search || url.hash) {
      throw Error(`${spec.provider} endpoint differs from its verified official URL`);
    }
    url.pathname = `${basePath}/responses`;
    if (spec.prefix === 'DEEPSEEK') return {...spec, model, url, apiKey};
    return {...spec, model, url, apiKey, ...arkAccessKeys(values)};
  });
}

export async function loadDesktopProviders() {
  const [deepseek,ark] = await loadProviders();
  const configured = JSON.parse(await readFile(new URL('./ark-picker-models.json',import.meta.url),'utf8'));
  if (!Array.isArray(configured)) throw Error('Invalid Doubao picker list');
  const seen = new Set();
  for (const entry of configured) {
    if (!/^doubao-[a-z0-9-]+$/.test(entry.model) || !entry.label?.trim() || seen.has(entry.model)) {
      throw Error('Each Doubao picker entry requires a unique model ID and display name');
    }
    seen.add(entry.model);
  }
  const defaultEntry = configured.find(entry => entry.model === ark.model);
  const listed = configured.filter(entry => entry.model !== ark.model).map(entry => ({
    ...ark, model:entry.model, label:entry.label, image:entry.image === true, alias:`lab-real/${entry.model}`,
  }));
  return [deepseek,{...ark,label:defaultEntry?.label ?? `豆包 (${ark.model})`,image:defaultEntry?.image === true},...listed];
}

async function discoverModels(provider) {
  const url = new URL(provider.url);
  url.pathname = url.pathname.replace(/\/responses$/, '/models');
  const response = await fetch(url, {
    headers:{Authorization:`Bearer ${provider.apiKey}`}, redirect:'error', signal:AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  const {data} = await response.json();
  if (!Array.isArray(data)) throw Error('invalid model list');

  const isDeepSeek = provider.prefix === 'DEEPSEEK';
  const idPattern = isDeepSeek ? /^deepseek-[a-z0-9.-]+$/ : /^doubao-[a-z0-9.-]+$/;
  const eligible = data.filter(item => {
    if (typeof item?.id !== 'string' || !idPattern.test(item.id)) return false;
    const input = isDeepSeek ? item.input_modalities : item.modalities?.input_modalities;
    const output = isDeepSeek ? item.output_modalities : item.modalities?.output_modalities;
    return (isDeepSeek || (item.status === 'Published' && item.api_supported?.responses === true)) &&
      Array.isArray(input) && input.includes('text') && Array.isArray(output) && output.includes('text');
  });
  const activated = isDeepSeek ? null : await listActivatedArkModels(provider.accessKeyId, provider.secretKey,
    eligible.map(item => item.name).filter(name => typeof name === 'string' && idPattern.test(name)));
  const latest = new Map();
  for (const item of eligible) {
    if (activated && !activated.has(item.name)) continue;
    const family = isDeepSeek ? item.id : item.name;
    const saved = latest.get(family);
    if (!saved || item.id === provider.model || (saved.id !== provider.model && item.created > saved.created)) {
      latest.set(family, item);
    }
  }
  const models = [...latest.values()].sort((a,b) => Number(b.id === provider.model) - Number(a.id === provider.model)).map(item => {
    const displayName = isDeepSeek ? item.name : activated.get(item.name);
    return {...provider, model:item.id,
      label:typeof displayName === 'string' && /^[\p{L}\p{N}._ -]{1,100}$/u.test(displayName) ? displayName : item.id,
      alias:item.id === provider.model ? provider.alias : `lab-real/${item.id}`,
      image:(isDeepSeek ? item.input_modalities : item.modalities.input_modalities).includes('image'),
    };
  });
  if (models.length === 0) throw Error('no compatible chat models in the API list');
  return models;
}

export async function discoverDesktopProviders() {
  const providers = await loadProviders();
  const results = await Promise.allSettled(providers.map(discoverModels));
  const models = [];
  for (const [index, result] of results.entries()) {
    const {prefix} = providers[index];
    if (result.status === 'fulfilled') {
      models.push(...result.value);
      console.log(`${prefix} model catalog refreshed (${result.value.length} models).`);
    } else {
      const cause = result.reason?.message;
      const detail = /^(?:HTTP \d{3}|invalid model list|no compatible chat models in the API list|missing Ark Access Key ID or Secret Access Key|activation lookup HTTP \d{3}|activation lookup: [\w.-]+|activation lookup rejected|(?:invalid|incomplete) activation list)$/.test(cause ?? '') ? cause : 'request failed';
      console.warn(`${prefix} model catalog unavailable (${detail}).`);
    }
  }
  if (models.length === 0) throw Error('Could not load any chat models. Check the API keys and your connection.');
  return models;
}

export function upstreamRequest(provider, input, maxOutputTokens=64, options = {}) {
  return fetch(provider.url, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(25000),
    headers:{Authorization:`Bearer ${provider.apiKey}`, 'Content-Type':'application/json', Accept:'text/event-stream'},
    body:JSON.stringify({model:provider.model, input, stream:true, store:false, max_output_tokens:maxOutputTokens,
      ...provider.thinking, ...options}),
  });
}

function safeId(value) {
  return typeof value === 'string' && /^[a-z0-9_.:-]{1,160}$/i.test(value) ? value : undefined;
}

export async function summarize(response) {
  const payload = await response.text();
  const requestId = safeId(response.headers.get('x-request-id') ?? response.headers.get('x-tt-logid'));
  const result = {httpStatus:response.status, requestId};
  if (!response.ok) {
    try {
      const data = JSON.parse(payload);
      result.errorCode = safeId(String(data.error?.code ?? data.code ?? 'unknown'));
      result.errorType = safeId(data.error?.type);
    } catch { result.errorCode = 'non-json-error'; }
    return {result, payload};
  }
  const events = payload.split(/\r?\n/).filter(line => line.startsWith('data: ')).flatMap(line => {
    try { return [JSON.parse(line.slice(6))]; } catch { return []; }
  });
  const terminal = events.findLast(event => ['response.completed','response.incomplete','response.failed','error'].includes(event.type));
  const value = terminal?.response;
  const output = value?.output?.flatMap(item => item.content ?? [])
    .filter(content => content.type === 'output_text').map(content => content.text).join('') ||
    events.filter(event => event.type === 'response.output_text.delta').map(event => event.delta).join('');
  Object.assign(result, {
    responseId:safeId(value?.id), actualModel:safeId(value?.model), terminalEvent:terminal?.type,
    responseStatus:value?.status, output:output.trim(),
    usage:Object.fromEntries(['input_tokens','output_tokens','total_tokens'].filter(key =>
      Number.isInteger(value?.usage?.[key])).map(key => [key, value.usage[key]])),
  });
  return {result, payload};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const providers = await loadProviders();
    const greeting = process.argv.includes('--greeting');
    const results = await Promise.all(providers.map(async provider => {
      const target = {provider:provider.provider, endpoint:provider.url.href, requestedModel:provider.model};
      const start = performance.now();
      try {
        const ack = `ACK-${provider.prefix}`;
        const prompt = greeting ? '你好，在吗？请用一句简短的中文回答。' : `Reply with exactly ${ack} and nothing else.`;
        const upstream = await upstreamRequest(provider, prompt);
        const {result} = await summarize(upstream);
        return {...target, ...result, durationMs:Math.round(performance.now()-start),
          pass:result.httpStatus === 200 && result.terminalEvent === 'response.completed' &&
            Boolean(result.actualModel) && (greeting ? /\p{Script=Han}/u.test(result.output) : result.output === ack)};
      } catch (error) {
        return {...target, pass:false, failure:safeId(error.cause?.code) ?? error.name};
      }
    }));
    console.log(JSON.stringify({scope:'Direct live provider Responses API over HTTPS; synthetic test prompts only',
      test:greeting?'short Mandarin greeting':'exact acknowledgement',results}, null, 2));
    if (results.some(result => !result.pass)) process.exitCode = 1;
  } catch (error) {
    console.error('Live test setup failed:', error instanceof TypeError ? 'invalid configuration' : error.message);
    process.exitCode = 1;
  }
}
