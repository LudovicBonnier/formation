'use strict';
/**
 * Initialisation de la base : applique le schema (SQLite local) puis
 * cree les comptes de demonstration si la table users est vide.
 * En production (MariaDB sur S-ORDO), le schema est applique via
 * les scripts sql/ ; ce seed ne cree que les comptes demo.
 */
const path = require('path');
const crypto = require('crypto');
const db = require('./database');
const config = require('../config');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

async function ensureSchemaAndSeed() {
  if (db.driver === 'sqlite') {
    await db.execFile(path.join(__dirname, '..', '..', '..', 'sql', 'sqlite', '001_schema.sql'));
  }
  // Migrations : tables ajoutees apres la creation initiale
  // ("key" est un mot reserve MySQL/MariaDB -> backticks pour MariaDB)
  const K = db.driver === 'sqlite' ? 'key' : '`key`';
  const sidType = db.driver === 'sqlite' ? 'TEXT' : 'VARCHAR(255)';
  const dataType = db.driver === 'sqlite' ? 'TEXT' : 'LONGTEXT';
  const expType = db.driver === 'sqlite' ? 'TEXT' : 'DATETIME';
  await db.run(`CREATE TABLE IF NOT EXISTS http_sessions (
    sid ${sidType} PRIMARY KEY,
    data ${dataType} NOT NULL,
    expires ${expType} NOT NULL
  )`);
  await db.run(`CREATE TABLE IF NOT EXISTS settings (
    ${K} ${db.driver === 'sqlite' ? 'TEXT' : 'VARCHAR(100)'} PRIMARY KEY,
    value TEXT
  )`);
  // Valeurs par défaut : insérées UNE SEULE FOIS (les réglages admin en base priment ensuite)
  const insertSetting = db.driver === 'sqlite'
    ? `INSERT INTO settings (${K}, value) VALUES (?,?) ON CONFLICT(${K}) DO NOTHING`
    : `INSERT INTO settings (${K}, value) VALUES (?,?) ON DUPLICATE KEY UPDATE ${K}=${K}`;
  for (const [k, v] of Object.entries({
    oidc_role_claim: 'groups',
    oidc_groups_admin: 'formation-admin',
    oidc_groups_formateur: '',
    oidc_groups_manager: '',
    oidc_backoffice_groups: 'formation-backoffice|rh',
  })) {
    await db.run(insertSetting, [k, v]);
  }
  // Table des groupes SSO découverts
  await db.run(`CREATE TABLE IF NOT EXISTS oidc_groups (name ${db.driver === 'sqlite' ? 'TEXT' : 'VARCHAR(191)'} PRIMARY KEY)`);
  // Migration du role 'manager' (MariaDB: ALTER, SQLite: recopie de table)
  if (db.driver === 'mariadb') {
    await db.run(`ALTER TABLE users MODIFY role ENUM('salarie','manager','formateur','backoffice','admin') NOT NULL DEFAULT 'salarie'`).catch(() => {});
    await db.run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS telephone VARCHAR(30) NULL`).catch(() => {});
    await db.run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS organisme VARCHAR(255) NULL`).catch(() => {});
    await db.run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS externe TINYINT(1) NOT NULL DEFAULT 0`).catch(() => {});
  } else {
    const cols = await db.all(`PRAGMA table_info(users)`);
    const names = cols.map((c) => c.name);
    if (!names.includes('telephone')) await db.run(`ALTER TABLE users ADD COLUMN telephone TEXT`);
    if (!names.includes('organisme')) await db.run(`ALTER TABLE users ADD COLUMN organisme TEXT`);
    if (!names.includes('externe')) await db.run(`ALTER TABLE users ADD COLUMN externe INTEGER NOT NULL DEFAULT 0`);
    const hasMgr = await db.get(`SELECT sql FROM sqlite_master WHERE name='users'`);
    if (hasMgr && !String(hasMgr.sql).includes("'manager'")) {
      await db.run(`CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
        nom TEXT NOT NULL, prenom TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'salarie' CHECK (role IN ('salarie','manager','formateur','backoffice','admin')),
        manager_id INTEGER REFERENCES users_new(id), plateforme TEXT, etablissement TEXT,
        actif INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
      await db.run(`INSERT INTO users_new SELECT * FROM users`);
      await db.run(`DROP TABLE users`);
      await db.run(`ALTER TABLE users_new RENAME TO users`);
    }
  }

  const count = await db.get('SELECT COUNT(*) AS n FROM users');
  if (count && count.n > 0) return;

  const demo = [
    ['admin@adapei42.fr',      'Admin',      'System',   'admin',      null],
    ['backoffice@adapei42.fr', 'Gestion',    'Formation','backoffice', 1],
    ['manager@adapei42.fr',    'Martin',     'Claire',   'salarie',    null], // manager de l'equipe demo
    ['salarie1@adapei42.fr',   'Durand',     'Sophie',   'salarie',    3],
    ['salarie2@adapei42.fr',   'Petit',      'Lucas',    'salarie',    3],
    ['formateur@adapei42.fr', 'Lefèvre',    'Nadia',    'formateur',  null],
  ];
  for (const [email, nom, prenom, role, managerId] of demo) {
    await db.run(
      'INSERT INTO users (email, password_hash, nom, prenom, role, manager_id, plateforme, etablissement) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [email, hashPassword('Demo1234!'), nom, prenom, role, managerId, 'Démo', 'UCP']
    );
  }
  console.log('[formation] comptes de demonstration crees (mot de passe : Demo1234!)');
}

module.exports = { ensureSchemaAndSeed, hashPassword };
