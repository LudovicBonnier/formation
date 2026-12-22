'use strict';
/**
 * Point d'entree de l'application web formation.adapei42.fr
 * Lance le serveur Express (HTTP). En production, nginx termine le TLS
 * (certificat wildcard) et proxy vers ce port (voir deploy/nginx/).
 */
const { createApp } = require('./src/app');
const config = require('./src/config');
const { ensureSchemaAndSeed } = require('./src/db/seed');

// Garde-fou : une erreur non gérée ne doit pas tuer le serveur (évite les « Proxy Error » Apache)
process.on('uncaughtException', (err) => console.error('[formation] uncaughtException:', err));
process.on('unhandledRejection', (err) => console.error('[formation] unhandledRejection:', err));

async function main() {
  await ensureSchemaAndSeed();
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`[formation] ${config.baseUrl} (ecoute sur le port ${config.port}, env=${config.env})`);
  });
}

main().catch((err) => {
  console.error('[formation] erreur au demarrage:', err);
  process.exit(1);
});
