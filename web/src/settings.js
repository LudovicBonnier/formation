'use strict';
/** Paramètres applicatifs stockés en base (modifiables depuis le portail admin). */
const db = require('./db/database');

const DEFAULTS = {
  oidc_role_claim: 'groups',
  oidc_groups_admin: 'formation-admin',
  oidc_groups_formateur: '',
  oidc_groups_manager: '',
  oidc_backoffice_groups: 'formation-backoffice|rh',
};

async function get(key, fallback) {
  const row = await db.get('SELECT value FROM settings WHERE `key` = ?', [key]);
  if (row && row.value != null) return row.value;
  if (fallback !== undefined) return fallback;
  return DEFAULTS[key] !== undefined ? DEFAULTS[key] : null;
}

async function set(key, value) {
  if (db.driver === 'sqlite') {
    await db.run('INSERT INTO settings (`key`, value) VALUES (?,?) ON CONFLICT(`key`) DO UPDATE SET value=excluded.value', [key, value]);
  } else {
    await db.run('INSERT INTO settings (`key`, value) VALUES (?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)', [key, value]);
  }
}

async function getAll() {
  const rows = await db.all('SELECT `key`, value FROM settings');
  const out = { ...DEFAULTS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

module.exports = { get, set, getAll, DEFAULTS };
