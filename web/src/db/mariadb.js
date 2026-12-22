'use strict';
/**
 * Pilote MariaDB - base DEDIEE `formation` sur S-ORDO (via DATABASE_URL).
 * Le schema est applique via sql/001_schema_mariadb.sql (voir deploy/).
 * Les placeholders `?` sont natifs avec mysql2.
 */
const mysql = require('mysql2/promise');
const config = require('../config');

const pool = mysql.createPool({
  uri: config.dbUrl,
  connectionLimit: 10,
  namedPlaceholders: false,
});

module.exports = {
  driver: 'mariadb',
  async run(sql, params = []) {
    const [r] = await pool.query(sql, params);
    return { lastID: r.insertId, changes: r.affectedRows };
  },
  async get(sql, params = []) {
    const [rows] = await pool.query(sql, params);
    return rows[0] || null;
  },
  async all(sql, params = []) {
    const [rows] = await pool.query(sql, params);
    return rows;
  },
  async execFile() {
    throw new Error('Sous MariaDB, appliquer le schema via : mariadb formation < sql/001_schema_mariadb.sql');
  },
  async close() {
    await pool.end();
  },
};
