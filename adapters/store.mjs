import { DatabaseSync } from 'node:sqlite';

export function openStore(file, { readOnly = false } = {}) {
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    if (!readOnly) db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS records (
      scope TEXT NOT NULL, category TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(scope, category, id)
    );
  `);
    const get = db.prepare('SELECT data FROM records WHERE scope=? AND category=? AND id=?');
    const all = db.prepare('SELECT id,data FROM records WHERE scope=? AND category=? ORDER BY rowid');
    const put = readOnly ? undefined : db.prepare(`INSERT INTO records VALUES (?,?,?,?)
    ON CONFLICT(scope, category, id) DO UPDATE SET data=excluded.data`);
    function transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        work();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return {
      get: (scope, category, id) => JSON.parse(get.get(scope, category, id)?.data ?? 'null'),
      all: (scope, category) => all.all(scope, category).map(({ id, data }) => [id, JSON.parse(data)]),
      ...(!readOnly && { put: (scope, category, id, data) => put.run(scope, category, id, JSON.stringify(data)), transaction }),
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
