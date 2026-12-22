'use strict';
/** Pilote SQLite (node:sqlite, natif Node >= 22.5) - developpement local. */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

module.exports = {
  driver: 'sqlite',
  async run(sql, params = []) {
    const stmt = db.prepare(sql);
    const info = stmt.run(...params);
    return { lastID: Number(info.lastInsertRowid), changes: info.changes };
  },
  async get(sql, params = []) {
    return db.prepare(sql).get(...params) || null;
  },
  async all(sql, params = []) {
    return db.prepare(sql).all(...params);
  },
  async execFile(file) {
    db.exec(fs.readFileSync(file, 'utf8'));
  },
};
