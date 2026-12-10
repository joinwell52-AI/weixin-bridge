import {createHash, createHmac} from 'node:crypto';

const host = 'ark.cn-beijing.volcengineapi.com';
const query = 'Action=ListModelActivations&Version=2024-01-01';
const signedHeaders = 'content-type;host;x-content-sha256;x-date';
const hash = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();

async function fetchPage(accessKeyId, secretKey, names, pageNumber, signal) {
  const body = JSON.stringify({
    PageNumber:pageNumber, PageSize:20, SortBy:'FoundationModelName', SortOrder:'Asc',
    Filter:{FoundationModelNames:names, States:['Available'], IncludeDeprecatedModels:false},
  });
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const shortDate = date.slice(0,8);
  const digest = hash(body);
  const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-content-sha256:${digest}\nx-date:${date}\n`;
  const request = ['POST', '/', query, canonicalHeaders, signedHeaders, digest].join('\n');
  const scope = `${shortDate}/cn-beijing/ark/request`;
  const toSign = ['HMAC-SHA256', date, scope, hash(request)].join('\n');
  const key = hmac(hmac(hmac(hmac(secretKey, shortDate), 'cn-beijing'), 'ark'), 'request');
  const signature = hmac(key, toSign).toString('hex');
  const response = await fetch(`https://${host}/?${query}`, {
    method:'POST', redirect:'error', signal, body,
    headers:{
      'Content-Type':'application/json', 'X-Content-Sha256':digest, 'X-Date':date,
      Authorization:`HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  });
  if (!response.ok) throw Error(`activation lookup HTTP ${response.status}`);
  const {Result:result, ResponseMetadata:metadata} = await response.json();
  if (metadata?.Error) {
    const code = metadata.Error.Code;
    throw Error(/^[a-z0-9_.-]{1,80}$/i.test(code ?? '') ? `activation lookup: ${code}` : 'activation lookup rejected');
  }
  if (!Array.isArray(result?.Items) || !Number.isInteger(result.TotalCount)) throw Error('invalid activation list');
  return result;
}

export async function listActivatedArkModels(accessKeyId, secretKey, foundationNames) {
  if (!/^[a-z0-9]+$/i.test(accessKeyId ?? '') || !secretKey) throw Error('missing Ark Access Key ID or Secret Access Key');
  const names = [...new Set(foundationNames)];
  const active = new Map();
  if (!names.length) return active;

  const signal = AbortSignal.timeout(12000);
  let pageNumber = 1;
  let seen = 0;
  while (true) {
    const {Items, TotalCount} = await fetchPage(accessKeyId, secretKey, names, pageNumber, signal);
    for (const item of Items) {
      if (item.State === 'Available' && !item.IsDeprecated && names.includes(item.FoundationModelName)) {
        active.set(item.FoundationModelName, item.DisplayName || item.FoundationModelName);
      }
    }
    seen += Items.length;
    if (seen >= TotalCount) return active;
    if (!Items.length) throw Error('incomplete activation list');
    pageNumber++;
  }
}
