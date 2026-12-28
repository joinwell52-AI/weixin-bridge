import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export const linkSchema = `
  CREATE TABLE IF NOT EXISTS link_policy(epoch TEXT PRIMARY KEY, mode TEXT NOT NULL, origins TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS link_report(delivery_id TEXT PRIMARY KEY, report TEXT NOT NULL, source TEXT, digest TEXT);
`;
const defaults = {mode:'https', origins:[]};
export function linkPolicy(db, epoch, host) {
  const row = db.prepare("SELECT * FROM link_policy WHERE epoch IN (?, '*') ORDER BY epoch=? DESC LIMIT 1").get(epoch,epoch);
  const policy = row ? {mode:row.mode, origins:JSON.parse(row.origins)} : defaults;
  return {...policy, origins:new Set([...policy.origins,...(host?.origins ?? [])])};
}

export function linkError(raw, policy) {
  if (policy.mode === 'off') return 'disabled';
  if (!/^https:\/\//i.test(raw)) return 'https_required';
  if (raw.length > 2048 || /[\s\\\x00-\x1f\x7f<>"]/u.test(raw) || !/^https:\/\/[^/?#]/i.test(raw)) return 'invalid_url';
  const tail = raw.slice(8);
  if (/\b(?:javascript|vbscript|data):/i.test(tail)) return 'invalid_url';
  // Validate nested HTTPS targets without interpreting a path like metadata:schema as a scheme.
  for (const match of tail.matchAll(/:\/\//g)) {
    const start = match.index - 5;
    if (start < 1 || !/[/?#=&]/.test(tail[start-1]) || tail.slice(start,match.index).toLowerCase() !== 'https')
      return 'invalid_url';
    const nested = tail.slice(start);
    const target = URL.parse(nested);
    if (!target || !/^https:\/\/[^/?#]/i.test(nested)) return 'invalid_url';
    if (target.username || target.password || /^https:\/\/[^/?#]*@/i.test(nested)) return 'credentials';
    if (policy.mode !== 'https' && !policy.origins.has(target.origin)) return 'origin_denied';
  }
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:') return 'invalid_url';
  if (url.username || url.password || /^https:\/\/[^/?#]*@/i.test(raw)) return 'credentials';
  if (policy.mode !== 'https' && !policy.origins.has(url.origin)) return 'origin_denied';
}

// Keep sentence punctuation outside the URL. Do not split query strings on "&" or "=".
const candidate = /(?:[a-z][a-z0-9+.\-]{0,31}:\/\/|\b(?:javascript|vbscript|data|file|mailto|tel|blob|shell|intent|weixin|https?|ftp):(?=\S)|\bwww\.)[^\s<>"`，。！？；、（）【】「」“”]*/giu;
export function filterLinks(input, policy, previous) {
  const reasons = {...previous?.reasons};
  let allowed = 0, filtered = previous?.filtered ?? 0;
  const text = input.replace(candidate, token => {
    // Preserve list separators when two complete links share a line without spaces.
    return token.split(/(?<=[,;|])(?=https?:\/\/)/iu).map(check).join('');
  });
  function check(token) {
    let raw = token.replace(/[.,;!?|]+$/u,'');
    let balance = 0;
    for (const ch of raw) balance += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    while (balance < 0 && raw.endsWith(')')) { raw = raw.slice(0,-1); balance++; }
    const reason = linkError(raw,policy);
    if (!reason) { allowed++; return token; }
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    filtered++;
    return '[×]' + token.slice(raw.length);
  }
  return {text, report: allowed || filtered ? {allowed, filtered, reasons} : undefined};
}

function invalid(userMessage) { throw Object.assign(Error(userMessage),{userMessage}); }
export function linkSettings(directory, action, input) {
  const file=join(directory,'channel.sqlite');
  if (!existsSync(file)) invalid('请先连接微信。');
  const db = new DatabaseSync(file,{readOnly:action==='links-list'});
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='link_policy'").get())
      invalid('请先更新并启动微信桥通道。');
    const accounts = db.prepare(`SELECT a.id,a.epoch,p.preferred_name FROM accounts a
      LEFT JOIN chat_preferences p USING(epoch) WHERE active=1`).all();
    if (action === 'links-save') {
      const {epoch,mode,origins} = input ?? {};
      if (epoch !== '*' && !accounts.some(a => a.epoch === epoch)) invalid('账号已变化，请重新打开设置。');
      if (mode === 'inherit' && epoch !== '*') db.prepare('DELETE FROM link_policy WHERE epoch=?').run(epoch);
      else {
        if (!['off','allowlist','https'].includes(mode) || !Array.isArray(origins) || origins.length > 100) invalid('请检查权限模式和来源数量。');
        const normalized = origins.map(raw => {
          if (typeof raw !== 'string' || linkError(raw,{mode:'https'}) || !/^https:\/\/[^/?#*]+\/?$/i.test(raw))
            invalid('每行填写一个 HTTPS 来源，不含路径、通配符、凭据或参数。');
          return new URL(raw).origin;
        });
        db.prepare('INSERT OR REPLACE INTO link_policy VALUES (?,?,?)').run(epoch,mode,JSON.stringify([...new Set(normalized)]));
      }
    }
    return {profiles:[{epoch:'*',id:'全局默认'},...accounts].map(a => {
      const row = db.prepare('SELECT * FROM link_policy WHERE epoch=?').get(a.epoch);
      return {...a,...(row ? {mode:row.mode,origins:JSON.parse(row.origins)} : a.epoch==='*'?defaults:{mode:'inherit',origins:[]})};
    })};
  } finally { db.close(); }
}
