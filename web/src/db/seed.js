'use strict';
/**
 * Initialisation de la base : applique le schema (SQLite local) puis
 * cree les comptes de demonstration si la table users est vide.
 * En production (PostgreSQL sur S-ORDO), le schema est applique via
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
  // Migration : table des sessions persistantes (si base existante)
  await db.run(`CREATE TABLE IF NOT EXISTS http_sessions (
    sid ${db.driver === 'sqlite' ? 'TEXT' : 'VARCHAR(255)'} PRIMARY KEY,
    data ${db.driver === 'sqlite' ? 'TEXT' : 'LONGTEXT'} NOT NULL,
    expires ${db.driver === 'sqlite' ? 'TEXT' : 'DATETIME'} NOT NULL
  )`);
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
