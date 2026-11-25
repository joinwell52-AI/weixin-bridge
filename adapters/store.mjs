import { DatabaseSync } from 'node:sqlite';

export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS records (
      scope TEXT NOT NULL, category TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(scope, category, id)
    );
  `);
  const get = db.prepare('SELECT data FROM records WHERE scope=? AND category=? AND id=?');
  const all = db.prepare('SELECT id,data FROM records WHERE scope=? AND category=? ORDER BY rowid');
  const put = db.prepare(`INSERT INTO records VALUES (?,?,?,?)
    ON CONFLICT(scope, category, id) DO UPDATE SET data=excluded.data`);
  return {
    get: (scope, category, id) => JSON.parse(get.get(scope, category, id)?.data ?? 'null'),
    all: (scope, category) => all.all(scope, category).map(({ id, data }) => [id, JSON.parse(data)]),
    put: (scope, category, id, data) => put.run(scope, category, id, JSON.stringify(data)),
    close: () => db.close()
  };
}
