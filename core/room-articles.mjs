import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { verifiedArticle } from '../adapters/conversation/offline-article.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const day = 86400000;

export function roomArticles(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_articles (digest TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS room_article_links (
      delivery_id TEXT PRIMARY KEY, digest TEXT NOT NULL, joined INTEGER NOT NULL,
      token_hash TEXT UNIQUE, expires INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS revoke_personal_article AFTER DELETE ON personal_routes BEGIN
      DELETE FROM room_article_links WHERE joined=-1 AND delivery_id IN (
        SELECT d.delivery_id FROM deliveries d JOIN events e ON e.id=d.reply AND e.epoch=d.epoch
        WHERE d.account_id=OLD.account_id AND json_extract(e.content,'$.route_key')=OLD.route_key);
    END;
    CREATE TRIGGER IF NOT EXISTS revoke_room_article AFTER DELETE ON room_members BEGIN
      DELETE FROM room_article_links WHERE delivery_id IN (
        SELECT d.delivery_id FROM deliveries d JOIN room_reply_deliveries r USING(delivery_id)
        WHERE r.room_id=OLD.room_id AND d.account_id=OLD.account_id);
    END;
  `);
  let relay, sweepAt = 0;
  function sweep() {
    if (sweepAt > Date.now()) return;
    db.prepare('DELETE FROM room_article_links WHERE expires<=?').run(Date.now());
    db.exec('DELETE FROM room_articles WHERE digest NOT IN (SELECT digest FROM room_article_links)');
    sweepAt = Date.now()+60000;
  }
  return {
    setRelay(origin, ttl = 3600) {
      if (!origin) { relay=undefined; return; }
      const url = new URL(origin);
      if (url.protocol!=='https:' || url.origin!==origin || !Number.isSafeInteger(ttl) || ttl<1) throw Error('invalid_article_relay');
      relay = {origin, ttl};
    },
    // Called inside the same transaction as the offline attachment.
    prepare(data) {
      if (!verifiedArticle(data)) return;
      const digest = hash(data);
      db.prepare('INSERT OR IGNORE INTO room_articles VALUES (?,?)').run(digest,data);
      return digest;
    },
    enqueue(digest, fileId, joined) {
      const id = randomUUID();
      db.prepare(`INSERT INTO deliveries SELECT ?,account_id,conversation_id,epoch,host,'online-'||request_id,
        ?,reply,'queued',NULL FROM deliveries WHERE delivery_id=?`).run(id,JSON.stringify({type:'room_article'}),fileId);
      for (const [table,fields] of [['room_reply_deliveries','room_id,assistant'],['room_ai_origin','event_id'],
        ['room_delegated_delivery_auth','authorization_id']]) {
        db.prepare('INSERT INTO '+table+' SELECT ?,'+fields+' FROM '+table+' WHERE delivery_id=?').run(id,fileId);
      }
      db.prepare('INSERT INTO room_article_links VALUES (?,?,?,NULL,?)').run(id,digest,joined,Date.now()+day);
    },
    origins: () => relay ? [relay.origin] : [],
    sweep,
    issue(id, title) {
      const link = db.prepare('SELECT expires FROM room_article_links WHERE delivery_id=?').get(id);
      if (!link || link.expires<=Date.now()) return;
      if (!relay) return null;
      const token = randomBytes(32).toString('hex');
      db.prepare('UPDATE room_article_links SET token_hash=?,expires=? WHERE delivery_id=?')
        .run(hash(token),Date.now()+relay.ttl*1000,id);
      return {type:'link', title, url:relay.origin+'/open/'+token};
    },
    read(token) {
      if (!relay || !/^[a-f0-9]{64}$/u.test(token)) return;
      const row=db.prepare(`SELECT a.data FROM room_article_links l JOIN room_articles a USING(digest)
        JOIN deliveries d USING(delivery_id) JOIN room_reply_deliveries r USING(delivery_id)
        JOIN accounts u ON u.id=d.account_id AND u.active=1 AND u.epoch=d.epoch
        JOIN room_members m ON m.room_id=r.room_id AND m.account_id=u.id AND m.joined_at=l.joined
        LEFT JOIN room_delegated_delivery_auth v USING(delivery_id)
        WHERE l.token_hash=? AND l.expires>? AND d.state IN ('sending','accepted','unknown')
        AND (v.authorization_id IS NULL OR EXISTS (SELECT 1 FROM room_personal_assistants
          WHERE authorization_id=v.authorization_id AND approved=1))`).get(hash(token),Date.now());
      if (row) return Buffer.from(row.data);
      // Personal articles are tied to the original live account and personal route.
      const personal=db.prepare(`SELECT a.data FROM room_article_links l JOIN room_articles a USING(digest)
        JOIN deliveries d USING(delivery_id) JOIN accounts u ON u.id=d.account_id AND u.active=1 AND u.epoch=d.epoch
        JOIN events e ON e.id=d.reply AND e.epoch=d.epoch
        JOIN personal_routes p ON p.route_key=json_extract(e.content,'$.route_key') AND p.account_id=u.id
        WHERE l.joined=-1 AND l.token_hash=? AND l.expires>? AND d.state IN ('sending','accepted','unknown')
        AND json_extract(e.content,'$.room_id') IS NULL`).get(hash(token),Date.now());
      return personal && Buffer.from(personal.data);
    }
  };
}
