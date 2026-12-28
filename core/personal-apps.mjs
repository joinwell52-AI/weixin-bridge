import { legacyDesk, convertLegacy } from './desk-migration.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join, basename, isAbsolute, relative, resolve, extname } from 'node:path';
import {
  existsSync,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  lstatSync,
  realpathSync,
  constants,
} from 'node:fs';
import { fileUserKey } from '../adapters/conversation/file-folder-grants.mjs';
import { linkError, linkPolicy } from './links.mjs';

export const defaults = ['chat', 'files', 'notifications', 'members', 'approvals'].map((target, i) => ({
  id: target,
  kind: 'builtin',
  target,
  label: ['AI 对话', '我的文件', '我的通知', '成员与群聊', '我的审批'][i],
  group: 'work',
  icon: ['💬', '📁', '🔔', '👥', '📝'][i],
  enabled: true,
}));
export const icons = [
  ...defaults.map((x) => x.icon),
  '📊',
  '🗞️',
  '🚙',
  '🪪',
  '📌',
  '🎮',
  '🌐',
  '📈',
  '📚',
  '💼',
  '⭐',
];
const keyRE = /^[a-zA-Z0-9_-]{1,64}$/;
function fail(userMessage) {
  throw Object.assign(Error('invalid_desk'), { userMessage });
}
export const defaultLoginDays = 10;
function daysFor(db, owner) {
  return db.prepare('SELECT days FROM desk_login WHERE owner=?').get(owner)?.days ?? defaultLoginDays;
}
export function loginDays(directory, channel, account, epoch) {
  const { owner } = identity(channel, account, epoch);
  if (!existsSync(join(directory, 'personal-apps.sqlite'))) return defaultLoginDays;
  return storage(directory, (db) => daysFor(db, owner));
}
const schema =
  'CREATE TABLE IF NOT EXISTS desk_login(owner TEXT PRIMARY KEY,days INTEGER CHECK(days BETWEEN 1 AND 365));' +
  'CREATE TABLE IF NOT EXISTS desk_changes(owner TEXT,item TEXT,at INTEGER,PRIMARY KEY(owner,item));' +
  'CREATE TABLE IF NOT EXISTS desks(owner TEXT PRIMARY KEY,rev TEXT,data TEXT);' +
  'CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,label TEXT,path TEXT,last TEXT,stamp INTEGER);' +
  'CREATE TABLE IF NOT EXISTS grants(owner TEXT,source TEXT,PRIMARY KEY(owner,source));' +
  'CREATE TABLE IF NOT EXISTS imported(id INTEGER PRIMARY KEY,owner TEXT);' +
  'CREATE TABLE IF NOT EXISTS audit(at INTEGER,actor TEXT,account TEXT,action TEXT,result TEXT);';
function storage(directory, fn) {
  const db = new DatabaseSync(join(directory, 'personal-apps.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3500;' + schema + 'BEGIN IMMEDIATE');
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}
function label(s) {
  if (typeof s !== 'string' || !s.trim() || Array.from(s.trim()).length > 20 || /[\x00-\x1f\x7f]/.test(s))
    fail('名称须为 1 至 20 个字符。');
  return s.trim();
}
function address(url) {
  if (typeof url !== 'string' || url.length > 512 || linkError(url, { mode: 'https' }) || /[?#]/.test(url))
    fail('请输入不带参数、凭据和片段的 HTTPS 首页。');
  const u = new URL(url);
  if (
    /%|(?:^|\/)(?:open|w|s|p|scan|settings|workbench|login|auth|token|oauth|callback)(?:\/|$)|[a-z0-9_-]{32,}/i.test(
      u.pathname,
    )
  )
    fail('临时入口不能保存。码流微信任务请在已绑定聊天发送「CFM工作台」。');
  return u.href;
}
export function normalizeDesk(items) {
  if (!Array.isArray(items) || items.length > 41) fail('最多 41 个入口。');
  const ids = new Set(),
    targets = new Set();
  const clean = items.map((x) => {
    if (
      !x ||
      typeof x.id !== 'string' ||
      !keyRE.test(x.id) ||
      ids.has(x.id) ||
      !['work', 'apps'].includes(x.group) ||
      typeof x.enabled !== 'boolean'
    )
      fail('入口编号或分组有误。');
    ids.add(x.id);
    const out = {
      id: x.id,
      label: label(x.label),
      kind: x.kind,
      group: x.group,
      enabled: x.enabled,
      icon: icons.includes(x.icon) ? x.icon : '📌',
    };
    if (x.kind === 'builtin' && defaults.some((b) => b.target === x.target && x.id === b.id))
      out.target = x.target;
    else if (x.kind === 'web') out.url = address(x.url);
    else if (x.kind === 'report' && typeof x.sourceId === 'string' && keyRE.test(x.sourceId)) {
      out.sourceId = x.sourceId;
      if (x.warnHours !== undefined) {
        if (!Number.isSafeInteger(x.warnHours) || x.warnHours < 0 || x.warnHours > 8760)
          fail('过期提醒请填写 0 至 8760 的整数小时。');
        out.warnHours = x.warnHours;
      }
    } else fail('请选择有效的入口类型和来源。');
    const target = out.url || out.target || out.sourceId;
    if (targets.has(target)) fail('相同的应用或报告已添加。');
    targets.add(target);
    return out;
  });
  if (!ids.has('approvals')) clean.push({ ...defaults.find(x => x.target === 'approvals') });
  if (defaults.some((b) => !clean.some((x) => x.kind === 'builtin' && x.id === b.id)))
    fail('内置功能可以隐藏，不能删除。');
  return clean;
}
function load(db, owner) {
  const row = db.prepare('SELECT * FROM desks WHERE owner=?').get(owner);
  return { revision: row?.rev || 'initial', items: row ? normalizeDesk(JSON.parse(row.data)) : defaults };
}
function identity(db, account, epoch) {
  const row = db.prepare('SELECT peer,epoch FROM accounts WHERE id=? AND active=1').get(account);
  if (!row?.peer || row.epoch !== epoch) fail('微信绑定已变化，请重新选择账号。');
  return { owner: JSON.stringify([account, fileUserKey(row.peer)]), policy: linkPolicy(db, row.epoch) };
}
// Only inspect markup. Keep quoted '>' inside a tag, and reject malformed open tags.
function hasEventAttribute(body) {
  const start = /<[a-z]/ig;
  const attribute = /on\w+\s*=/iy;
  while (start.exec(body)) {
    let quote = '';
    let i = start.lastIndex;
    for (; i < body.length; i++) {
      const ch = body[i];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '>') break;
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '/' || /\s/.test(ch)) {
        attribute.lastIndex = i + 1;
        if (attribute.test(body)) return true;
      }
    }
    if (i === body.length) return true;
    start.lastIndex = i + 1;
  }
  return false;
}
function readReport(path) {
  if (
    typeof path !== 'string' ||
    path.split(/[\\/]/).includes('..') ||
    !isAbsolute(path) ||
    path.startsWith('\\\\') ||
    path.startsWith('//') ||
    relative(resolve(path), realpathSync(path)) ||
    !/^\.html?$/i.test(extname(path)) ||
    !lstatSync(path).isFile()
  )
    fail('需要选择本地非链接 HTML 文件。');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const st = fstatSync(fd);
    if (
      st.nlink !== 1 ||
      !st.isFile() ||
      st.size > 4 * 1024 * 1024 ||
      st.ino !== lstatSync(path).ino ||
      relative(path, realpathSync(path))
    )
      fail('文件超出范围或超过 4 MiB。');
    const body = readFileSync(fd, 'utf8');
    if (
      !/<html\b/i.test(body) ||
      !/<\/html>\s*$/i.test(body) ||
      body.includes('\ufffd') ||
      /<(?:script|iframe|object|embed|form|base|svg|math)\b|<meta[^>]+http-equiv/i.test(body) ||
      /<[a-z][^<>]*[\s/]on\w+\s*=/i.test(body) || hasEventAttribute(body)
    )
      fail('报告须为完整 UTF-8 静态 HTML，不允许脚本、表单或嵌入网页。');
    return { body, stamp: Math.floor(st.mtimeMs) };
  } finally {
    closeSync(fd);
  }
}
function allowed(db, owner, id) {
  return !!db.prepare('SELECT 1 FROM grants WHERE owner=? AND source=?').get(owner, id);
}
function status(db, owner, item, policy) {
  if (item.kind === 'report') {
    if (!allowed(db, owner, item.sourceId)) return '未授权';
    const src = db.prepare('SELECT path FROM reports WHERE id=?').get(item.sourceId);
    try {
      readReport(src.path);
    } catch {
      return '来源不可用';
    }
  }
  if (item.kind === 'web' && linkError(item.url, policy)) return '链接权限禁止';
  return item.enabled ? '已显示' : '已隐藏';
}
export function adminDesk(directory, actor, action, c = {}, picked) {
  const channel = new DatabaseSync(join(directory, 'channel.sqlite'), { readOnly: true });
  try {
    if (action === 'desk-accounts')
      return {
        defaults,
        icons,
        accounts: channel
          .prepare(
            'SELECT a.id,a.epoch,p.preferred_name AS name FROM accounts a LEFT JOIN chat_preferences p USING(epoch) WHERE a.active=1 AND a.peer IS NOT NULL ORDER BY a.id',
          )
          .all(),
      };
    const { owner, policy } = identity(channel, c.account, c.epoch);
    const recipient =
      action === 'desk-grant' && c.recipient ? c.recipient : { id: c.account, epoch: c.epoch };
    const audit = (db, result) =>
      db.prepare('INSERT INTO audit VALUES(?,?,?,?,?)').run(Date.now(), actor, recipient.id, action, result);
    try {
      return storage(directory, (db) => {
        let registered;
        if (action === 'desk-register') {
          const current = readReport(picked);
          const existing = db.prepare('SELECT id FROM reports WHERE path=?').get(picked);
          registered = existing?.id || randomUUID();
          if (!existing)
            db.prepare('INSERT INTO reports VALUES(?,?,?,?,?)').run(
              registered,
              label(c.label),
              picked,
              current.body,
              current.stamp,
            );
        } else if (action === 'desk-grant') {
          if (!db.prepare('SELECT 1 FROM reports WHERE id=?').get(c.sourceId)) fail('来源不存在。');
          db.prepare(
            c.allow === true
              ? 'INSERT OR IGNORE INTO grants VALUES(?,?)'
              : 'DELETE FROM grants WHERE owner=? AND source=?',
          ).run(identity(channel, recipient.id, recipient.epoch).owner, c.sourceId);
        } else if (action === 'desk-save' || action === 'desk-import') {
          const old = load(db, owner);
          if (c.revision !== old.revision) fail('另一页面已修改，请先备份当前编辑再重新加载。');
          let input = c.items;
          if (action === 'desk-import') {
            if (
              old.revision !== 'initial' ||
              c.confirm !== c.account ||
              db.prepare('SELECT 1 FROM imported').get()
            )
              fail('已经导入或存在个性化配置，未覆盖。');
            const legacy = legacyDesk(directory);
            if (!legacy) fail('未找到旧版清单。');
            input = convertLegacy(legacy, c.board, c.brief);
            db.prepare('INSERT INTO imported VALUES(1,?)').run(owner);
          }
          if (c.loginDays !== undefined) {
            if (!Number.isSafeInteger(c.loginDays) || c.loginDays < 1 || c.loginDays > 365)
              fail('登录有效期请填写 1 至 365 的整数。');
            db.prepare('INSERT OR REPLACE INTO desk_login VALUES(?,?)').run(owner, c.loginDays);
          }
          const items = normalizeDesk(input);
          for (const x of items) {
            const unchanged = old.items.some(
              (y) =>
                x.id === y.id &&
                x.kind === y.kind &&
                x.url === y.url &&
                x.sourceId === y.sourceId &&
                (!x.enabled || y.enabled),
            );
            if (!unchanged && x.kind === 'report' && !allowed(db, owner, x.sourceId)) fail('请先授权报告。');
            if (!unchanged && x.kind === 'web' && linkError(x.url, policy))
              fail('链接管理禁止此网址，请核对账号权限。');
          }
          const mark = db.prepare('INSERT OR REPLACE INTO desk_changes VALUES(?,?,?)');
          items.forEach((item, i) => {
            if (action === 'desk-import' || JSON.stringify(old.items[i]) !== JSON.stringify(item))
              mark.run(owner, item.id, Date.now());
          });
          db.prepare('INSERT OR REPLACE INTO desks VALUES(?,?,?)').run(
            owner,
            randomUUID(),
            JSON.stringify(items),
          );
        } else if (action !== 'desk-list') fail('未知操作。');
        if (action !== 'desk-list') audit(db, 'ok');
        const data = load(db, owner);
        let legacyCount = 0;
        if (data.revision === 'initial' && !db.prepare('SELECT 1 FROM imported').get()) {
          try {
            legacyCount = legacyDesk(directory)?.length || 0;
          } catch {
            legacyCount = -1;
          }
        }
        const identities = channel
          .prepare('SELECT id,peer FROM accounts WHERE active=1 AND peer IS NOT NULL')
          .all();
        const imported = db
          .prepare(
            "SELECT at FROM audit WHERE action='desk-import' AND result='ok' AND account=? AND EXISTS (SELECT 1 FROM imported WHERE owner=?) ORDER BY at DESC LIMIT 1",
          )
          .get(c.account, owner)?.at;
        const times = new Map(
          db
            .prepare('SELECT item,at FROM desk_changes WHERE owner=?')
            .all(owner)
            .map((x) => [x.item, x.at]),
        );
        return {
          ...data,
          loginDays: daysFor(db, owner),
          registered,
          changes: Object.fromEntries(data.items.map((x) => [x.id, times.get(x.id) || imported || null])),
          legacyCount,
          sources: db
            .prepare('SELECT id,label,path,stamp FROM reports ORDER BY label')
            .all()
            .map((s) => {
              let stamp;
              try {
                stamp = readReport(s.path).stamp;
              } catch {}
              const authorized = identities
                .filter((a) => allowed(db, JSON.stringify([a.id, fileUserKey(a.peer)]), s.id))
                .map((a) => a.id);
              return {
                id: s.id,
                label: s.label,
                file: basename(s.path),
                path: s.path,
                stamp: stamp ?? s.stamp,
                stale: stamp === undefined,
                authorized,
                allowed: authorized.includes(c.account),
              };
            }),
          states: Object.fromEntries(data.items.map((x) => [x.id, status(db, owner, x, policy)])),
        };
      });
    } catch (e) {
      if (action !== 'desk-list') storage(directory, (db) => audit(db, 'error'));
      throw e;
    }
  } finally {
    channel.close();
  }
}
export function mobileDesk(directory, channel, account, epoch, reportId) {
  const { owner, policy } = identity(channel, account, epoch);
  if (!existsSync(join(directory, 'personal-apps.sqlite'))) return reportId ? null : { items: defaults };
  return storage(directory, (db) => {
    if (reportId) {
      if (!keyRE.test(reportId) || !allowed(db, owner, reportId)) return null;
      const src = db.prepare('SELECT * FROM reports WHERE id=?').get(reportId);
      if (!src) return null;
      const warnHours = load(db, owner).items.find(x => x.kind === 'report' && x.sourceId === reportId)?.warnHours;
      const age = stamp => {
        const minutes = Math.max(0, Math.floor((Date.now() - stamp) / 60000));
        return { minutes, overdue: !!warnHours && minutes >= warnHours * 60 };
      };
      try {
        const current = readReport(src.path);
        if (current.stamp !== src.stamp || current.body !== src.last)
          db.prepare('UPDATE reports SET last=?,stamp=? WHERE id=?').run(
            current.body,
            current.stamp,
            reportId,
          );
        return { ...current, ...age(current.stamp) };
      } catch (e) {
        return {
          body: src.last,
          stamp: src.stamp,
          ...age(src.stamp),
          stale: e.code === 'ENOENT' ? '文件未生成或已移动' : '报告损坏或不可读取',
        };
      }
    }
    const data = load(db, owner);
    return {
      items: data.items.filter(
        (x) =>
          x.enabled &&
          (x.kind !== 'web' || !linkError(x.url, policy)) &&
          (x.kind !== 'report' || allowed(db, owner, x.sourceId)),
      ),
    };
  });
}
