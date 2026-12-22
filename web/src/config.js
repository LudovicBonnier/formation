'use strict';
/**
 * Configuration centrale, surchargeable par variables d'environnement
 * (ou fichier .env a la racine de web/). Voir .env.example.
 */
const path = require('path');
const fs = require('fs');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[1] && !process.env[m[1]] && !m[2].startsWith('#')) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  baseUrl: process.env.BASE_URL || 'http://localhost:3000',
  sessionSecret: process.env.SESSION_SECRET || 'dev-only-secret-change-me',
  // Base dediee : si DATABASE_URL est defini (mysql://... -> MariaDB sur
  // S-ORDO) ; sinon SQLite local pour le developpement.
  dbUrl: process.env.DATABASE_URL || '',
  dbPath: path.resolve(__dirname, '..', process.env.DATABASE_PATH || 'data/formation.db'),
  // OIDC (LemonLDAP::NG auth.adapei42.fr) — actif si OIDC_ISSUER + OIDC_CLIENT_ID + OIDC_CLIENT_SECRET
  oidc: {
    enabled: !!(process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET),
    only: process.env.OIDC_ONLY === '1',
    issuer: process.env.OIDC_ISSUER || '',
  },
};
