'use strict';
/**
 * Store de sessions express-session persistant en base (SQLite ou MariaDB).
 * Les sessions survivent aux redemarrages du service.
 */
const { Store } = require('express-session');
const db = require('./database');

class DbSessionStore extends Store {
  async get(sid, callback) {
    try {
      const row = await db.get('SELECT data, expires FROM http_sessions WHERE sid = ?', [sid]);
      if (!row) return callback(null, null);
      if (row.expires && new Date(row.expires).getTime() < Date.now()) {
        await this.destroy(sid).catch(() => {});
        return callback(null, null);
      }
      callback(null, JSON.parse(row.data));
    } catch (e) { callback(e); }
  }

  async set(sid, session, callback) {
    try {
      const maxAge = (session.cookie && session.cookie.maxAge) || 8 * 3600 * 1000;
      const expires = new Date(Date.now() + maxAge);
      const data = JSON.stringify(session);
      if (db.driver === 'sqlite') {
        await db.run(`INSERT INTO http_sessions (sid, data, expires) VALUES (?,?,?)
          ON CONFLICT(sid) DO UPDATE SET data=excluded.data, expires=excluded.expires`, [sid, data, expires.toISOString()]);
      } else {
        await db.run(`INSERT INTO http_sessions (sid, data, expires) VALUES (?,?,?)
          ON DUPLICATE KEY UPDATE data=VALUES(data), expires=VALUES(expires)`, [sid, data, expires]);
      }
      callback(null);
    } catch (e) { callback(e); }
  }

  async destroy(sid, callback) {
    try { await db.run('DELETE FROM http_sessions WHERE sid = ?', [sid]); callback(null); }
    catch (e) { callback(e); }
  }

  async touch(sid, session, callback) {
    try {
      const maxAge = (session.cookie && session.cookie.maxAge) || 8 * 3600 * 1000;
      const expires = new Date(Date.now() + maxAge);
      await db.run('UPDATE http_sessions SET expires = ? WHERE sid = ?', [db.driver === 'sqlite' ? expires.toISOString() : expires, sid]);
      callback(null);
    } catch (e) { callback(e); }
  }

  async clearExpired() {
    await db.run('DELETE FROM http_sessions WHERE expires < ?', [db.driver === 'sqlite' ? new Date().toISOString() : new Date()]);
  }
}

module.exports = DbSessionStore;
