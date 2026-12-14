import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync } from 'node:fs';
import { unlink, writeFile, rename } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export const mediaLimit = 16 * 1024 * 1024;
const cdn = 'https://novac2c.cdn.weixin.qq.com/c2c/';

export const validFileName = name => typeof name === 'string' && name.length > 0 && name.length <= 120 &&
  !/[<>:"/\\|?*\x00-\x1f]|[ .]$|^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name);

export function mediaRoot(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('invalid_media_directory');
  const root = realpathSync(path);
  if (!lstatSync(root).isDirectory()) throw new Error('invalid_media_directory');
  return root;
}

function contained(root, path) {
  const child = relative(root, path);
  return child && !isAbsolute(child) && child !== '..' && !child.startsWith('../') && !child.startsWith('..\\');
}

function subdirectory(root, kind) {
  const requested = join(root, kind);
  mkdirSync(requested, { recursive: true, mode: 0o700 });
  const local = realpathSync(requested);
  if (relative(requested, local) || !contained(root, local)) throw new Error('invalid_media_directory');
  return local;
}

export function snapshotMedia(root, name) {
  if (!validFileName(name)) throw new Error('invalid_media_name');
  const directory = subdirectory(root, 'outgoing');
  const path = join(directory, name);
  if (!lstatSync(path).isFile() || !contained(directory, realpathSync(path))) throw new Error('attachment_unavailable');
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    if (size < 1 || size > mediaLimit) throw new Error('attachment_size_limit');
    const data = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const moved = readSync(fd, data, offset, size - offset, null);
      if (!moved) throw new Error('attachment_changed');
      offset += moved;
    }
    if (fstatSync(fd).size !== size) throw new Error('attachment_changed');
    return data;
  } finally { closeSync(fd); }
}

export function incomingAttachment(item) {
  const kind = item?.type === 2 ? 'image' : item?.type === 4 ? 'file' : null;
  if (!kind) return;
  const payload = item[kind + '_item'];
  const source = payload?.media;
  if (!source || !cdnUrl(source.full_url, 'download', source.encrypt_query_param)) return;
  const name = kind === 'file' && validFileName(payload.file_name) ? payload.file_name :
    kind === 'image' ? 'image' : 'attachment.bin';
  const key = (kind === 'image' ? payload.aeskey || source.aes_key : source.aes_key) || undefined;
  if (key === undefined && kind === 'file') return;
  if (key !== undefined) {
    if (typeof key !== 'string' || key.length > 64) return;
    try { unwrapKey(key); } catch { return; }
  }
  return { type: kind, name, ...(kind === 'file' && /^[a-f0-9]{32}$/iu.test(payload.md5) && { md5: payload.md5.toLowerCase() }), fullUrl: source.full_url, query: source.encrypt_query_param, key };
}

function cdnUrl(fullUrl, operation, query, fileKey) {
  if (typeof fullUrl === 'string' && fullUrl.length <= 8192 && fullUrl.trim()) {
    try {
      const url = new URL(fullUrl);
      if (url.protocol === 'https:' && url.hostname.endsWith('.cdn.weixin.qq.com') &&
          !url.username && !url.password && !url.port) return url;
    } catch { /* Try the scoped query parameter instead. */ }
  }
  if (typeof query !== 'string' || !query || query.length > 4096) return;
  const url = new URL(operation, cdn);
  url.searchParams.set('encrypted_query_param', query);
  if (fileKey) url.searchParams.set('filekey', fileKey);
  return url;
}

function unwrapKey(value) {
  if (/^[a-fA-F0-9]{32}$/.test(value)) return Buffer.from(value, 'hex');
  const key = Buffer.from(value, 'base64');
  if (key.length === 16) return key;
  if (key.length === 32 && /^[a-fA-F0-9]{32}$/.test(key.toString('ascii'))) return Buffer.from(key.toString('ascii'), 'hex');
  throw new Error('invalid_media_key');
}

export async function fetchMedia(attachment, request = fetch, observeCipher) {
  const url = cdnUrl(attachment.fullUrl, 'download', attachment.query);
  if (!url) throw new Error('invalid_media_url');
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok || Number(response.headers.get('content-length')) > mediaLimit + 16) {
    await response.body?.cancel();
    throw new Error('attachment_download_failed');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > mediaLimit + 16) throw new Error('attachment_size_limit');
    chunks.push(chunk);
  }
  let data = Buffer.concat(chunks, bytes);
  observeCipher?.(createHash('sha256').update(data).digest('hex'));
  if (attachment.key) {
    const decipher = createDecipheriv('aes-128-ecb', unwrapKey(attachment.key), null);
    try { data = Buffer.concat([decipher.update(data), decipher.final()]); }
    catch { throw new Error('attachment_decryption_failed'); }
    if (attachment.md5 && createHash('md5').update(data).digest('hex') !== attachment.md5) throw new Error('attachment_integrity_failed');
  }
  if (!data.length || data.length > mediaLimit) throw new Error('attachment_size_limit');
  return data;
}

export function imageSuffix(data) {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return '.png';
  if (data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return '.jpg';
  if (/^GIF8[79]a$/.test(data.subarray(0, 6).toString('ascii'))) return '.gif';
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  return '.bin';
}

export async function exportMedia(root, attachment, fetchAttachment) {
  const directory = subdirectory(root, 'incoming');
  const data = await fetchAttachment(attachment);
  const fileName = attachment.type === 'image' ? 'image' + imageSuffix(data) : attachment.name;
  if (!validFileName(fileName)) throw new Error('invalid_media_name');
  const path = join(directory, attachment.id + '-' + fileName);
  const staging = join(directory, '.' + randomUUID());
  try {
    await writeFile(staging, data, { flag: 'wx', mode: 0o600 });
    await rename(staging, path);
  } finally { await unlink(staging).catch(() => {}); }
  return { path, name: fileName, size: data.length };
}

export async function uploadItem({ data, name, type, peer }, getUploadUrl, request, signal) {
  if (type === 'image' && imageSuffix(data) === '.bin') throw new Error('unsupported_image');
  const key = randomBytes(16);
  const filekey = randomBytes(16).toString('hex');
  const cipher = createCipheriv('aes-128-ecb', key, null);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  const rawMd5 = createHash('md5').update(data).digest('hex');
  const response = await getUploadUrl({
    filekey, media_type: type === 'image' ? 1 : 3, to_user_id: peer,
    rawsize: data.length, rawfilemd5: rawMd5, filesize: ciphertext.length,
    no_need_thumb: true, aeskey: key.toString('hex')
  });
  const url = cdnUrl(response.upload_full_url, 'upload', response.upload_param, filekey);
  if (!url) throw new Error('invalid_media_upload');
  const uploaded = await request(url, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, redirect: 'error',
    body: ciphertext, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  });
  const query = uploaded.headers.get('x-encrypted-param');
  await uploaded.body?.cancel();
  if (!uploaded.ok || !query) throw new Error('attachment_upload_failed');
  const media = { encrypt_query_param: query, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 };
  return type === 'image' ? { type: 2, image_item: { media, mid_size: ciphertext.length } } :
    { type: 4, file_item: { media, file_name: name, md5: rawMd5, len: String(data.length) } };
}
