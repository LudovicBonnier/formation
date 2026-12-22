'use strict';
/**
 * Selection du moteur de base de donnees :
 *  - DATABASE_URL=mysql://...     -> MariaDB (base DEDIEE `formation` sur S-ORDO)
 *  - sinon                        -> SQLite local (developpement)
 * Les requetes applicatives utilisent des placeholders `?` (natifs mysql2
 * et node:sqlite).
 */
const config = require('../config');

if (config.dbUrl.startsWith('mysql://')) {
  module.exports = require('./mariadb');
} else {
  module.exports = require('./sqlite');
}
