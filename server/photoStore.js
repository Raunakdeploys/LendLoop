import { db } from './db.js';

// PhotoStore interface backed by SQLite BLOB table (Gate G1 fallback design)
export const photoStore = {
  put(key, buffer, contentType) {
    db.prepare(`
      INSERT INTO photos (key, content_type, data, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        content_type = excluded.content_type,
        data = excluded.data,
        created_at = excluded.created_at
    `).run(key, contentType, new Uint8Array(buffer), Date.now());
    return key;
  },

  get(key) {
    const row = db.prepare('SELECT content_type, data FROM photos WHERE key = ?').get(key);
    if (!row) return null;
    return {
      contentType: row.content_type,
      data: Buffer.from(row.data),
    };
  },

  delete(key) {
    db.prepare('DELETE FROM photos WHERE key = ?').run(key);
  },
};
