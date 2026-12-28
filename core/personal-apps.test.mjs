import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openChannel } from './channel.mjs';
import { loginDays, adminDesk, mobileDesk, defaults, normalizeDesk } from './personal-apps.mjs';
import { exportDesk } from './desk-migration.mjs';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-')),
    path = join(dir, 'channel.sqlite');
  const ch = openChannel(path),
    db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    ch.close();
    rmSync(dir, { recursive: true, force: true });
  });
  ch.bind('a', 'bot-a', 'peer-a');
  ch.bind('b', 'bot-b', 'peer-b');
  const [a, b] = adminDesk(dir, 'Codex', 'desk-accounts').accounts;
  const run = (x, action, args = {}, file) =>
    adminDesk(dir, 'Codex', 'desk-' + action, { account: x.id, epoch: x.epoch, ...args }, file);
  const view = (x, id) => mobileDesk(dir, db, x.id, x.epoch, id);
  return { dir, db, run, view, a, b };
}
const web = {
  id: 'app',
  kind: 'web',
  label: 'Test',
  group: 'apps',
  enabled: true,
  url: 'https://example.org/demo/',
};
test('personal desk: isolated accounts, stale editor, rebind and link safety', (t) => {
  const { a, b, db, run, view } = setup(t);
  assert.deepEqual(normalizeDesk(defaults.slice(0,4)), defaults);
  assert.deepEqual(view(a).items, defaults);
  for (const url of [
    'http://example.org',
    'https://me:pw@example.org/',
    'https://example.org/open/a',
    'https://example.org/?code=a',
    'https://example.org/#a',
    'javascript:alert(1)',
  ])
    assert.throws(() => normalizeDesk([...defaults, { ...web, url }]));
  const items = [web, ...defaults.map((x, i) => (i ? x : { ...x, enabled: false }))];
  const saved = run(a, 'save', { revision: 'initial', items });
  assert.equal(view(a).items[0].url, web.url);
  assert.deepEqual(view(b).items, defaults);
  assert.throws(() => run(a, 'save', { revision: 'initial', items }));
  assert.equal(run(a, 'list').revision, saved.revision);
  db.exec("UPDATE accounts SET peer='peer-a' WHERE id='b'");
  assert.deepEqual(view(b).items, defaults);
  db.exec("UPDATE accounts SET peer='other',epoch='other' WHERE id='a'");
  assert.throws(() => view(a));
  assert.throws(() => run(a, 'list'));
  assert.deepEqual(view({ ...a, epoch: 'other' }).items, defaults);
});
test('personal desk: explicit migration, live reads, stale fallback and revocation', (t) => {
  const { a, b, dir, run, view } = setup(t);
  const html = join(dir, 'live.html'),
    brief = join(dir, 'brief.html');
  const register = (label, file) =>
    run(a, 'register', { label }, file).sources.find((x) => x.label === label).id;
  writeFileSync(html, '<html><script></script></html>');
  assert.throws(() => register('bad', html));
  writeFileSync(html, '<html>v1</html>');
  linkSync(html, brief);
  assert.throws(() => register('bad', brief));
  unlinkSync(brief);
  writeFileSync(brief, '<html>brief</html>');
  const board = register('board', html),
    short = register('brief', brief);
  const args = { board, brief: short, confirm: a.id, revision: 'initial' };
  exportDesk(
    dir,
    Array.from({ length: 12 }, (_, id) => ({ id, name: String(id), enabled: id !== 9, url: web.url + id })),
  );
  assert.throws(() => run(a, 'import', args));
  for (const sourceId of [board, short]) run(a, 'grant', { allow: true, sourceId });
  assert.equal(run(a, 'import', args).items.length, 13);
  assert.throws(() => run(a, 'import', args));
  assert.equal(view(a).items.length, 12);
  assert.equal(view(b, board), null);
  assert.equal(view(a, short).body, '<html>brief</html>');
  assert.ok(!JSON.stringify(view(a)).includes('live.html'));
  writeFileSync(html, '<html>v2</html>');
  assert.equal(view(a, board).body, '<html>v2</html>');
  unlinkSync(html);
  assert.ok(view(a, board).stale);
  assert.equal(view(a, board).body, '<html>v2</html>');
  writeFileSync(html, '<html>v3</html>');
  assert.equal(view(a, board).body, '<html>v3</html>');
  run(a, 'grant', { sourceId: board, allow: false });
  assert.equal(view(a, board), null);
  assert.equal(view(a).items.length, 11);
});

test('issue 3: report prose, active attributes and per-account age limits', async t=>{
  const { dir, run, view, a, b } = setup(t);
  const path=join(dir,'status.html');
  for(const html of ['<p onclick="x">','<img/onerror=x>', '<p title=">" onfocus=x>']){
    writeFileSync(path,'<html>'+html+'</html>');
    assert.throws(()=>run(a,'register',{label:'Status'},path));
  }
  writeFileSync(path,'<html><p>workers online = 4</p><p>one = 1 run</p></html>');
  const when=new Date(Date.now()-9*3600000);
  (await import('node:fs')).utimesSync(path,when,when);
  const sourceId=run(a,'register',{label:'Status'},path).registered;
  for(const recipient of [a,b]) run(a,'grant',{sourceId,recipient,allow:true});
  const save=warnHours=>run(a,'save',{revision:'initial',items:[...defaults,{id:'live',kind:'report',label:'Live',sourceId,enabled:true,group:'work',warnHours}]});
  assert.throws(()=>save(-1));
  save(8);
  assert.ok(view(a,sourceId).minutes>=540);
  assert.equal(view(a,sourceId).overdue,true);
  assert.equal(view(b,sourceId).overdue,false);
});

test('desktop report configuration: replace source locally and manage grants independently', (t) => {
  const { dir, run, view, a, b } = setup(t);
  function source(name) {
    const path = join(dir, name + '.html');
    writeFileSync(path, '<html>' + name + '</html>');
    return run(a, 'register', { label: name }, path).registered;
  }
  const first = source('first'),
    next = source('next');
  const grant = (sourceId, recipient, allow) => run(a, 'grant', { sourceId, recipient, allow });
  grant(first, a, true);
  assert.throws(() => grant(first, { id: b.id, epoch: 'expired' }, true));
  const data = grant(first, b, true);
  const src = data.sources.find((x) => x.id === first);
  assert.deepEqual(src.authorized.sort(), [a.id, b.id].sort());
  assert.equal(src.path, join(dir, 'first.html'));
  assert.ok(src.stamp);
  const save = (id, revision) =>
    run(a, 'save', {
      revision,
      items: [
        ...defaults,
        { id: 'live', kind: 'report', label: 'Live', sourceId: id, enabled: true, group: 'work' },
      ],
    });
  const old = save(first, 'initial');
  assert.ok(old.changes.live);
  assert.throws(() => save(next, old.revision));
  grant(next, a, true);
  save(next, old.revision);
  assert.equal(view(a).items.at(-1).sourceId, next);
  assert.equal(view(b, next), null);
  assert.match(view(b, first).body, /first/);
  grant(first, b, false);
  assert.equal(view(b, first), null);
  assert.equal(view(a, next).stale, undefined);
  assert.ok(!JSON.stringify(view(a)).includes('authorized'));
});

test('workspace login duration follows verified account and revision', (t) => {
  const { dir, db, a, b, run } = setup(t);
  const days = (x) => loginDays(dir, db, x.id, x.epoch);
  assert.equal(days(a), 10);
  const save = (loginDays) => run(a, 'save', { items: defaults, loginDays, revision: 'initial' });
  for (const n of [0, 366, 1.5, '20']) assert.throws(() => save(n));
  assert.equal(save(25).loginDays, 25);
  assert.equal(days(a), 25);
  assert.equal(days(b), 10);
  assert.throws(() => save(1));
  assert.equal(days(a), 25);
});
