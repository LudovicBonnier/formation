'use strict';
/**
 * Import du catalogue de formations depuis sql/formations-import.json
 * (exporte du fichier Excel "Suivi formation INTER 27.xlsx").
 * Usage : node scripts/import-formations.js
 *  - insere les formations (ignore les titres deja presents)
 *  - cree une session pour chaque formation ayant des dates
 */
const path = require('path');
const fs = require('fs');
const db = require('../src/db/database');

async function main() {
  const file = path.join(__dirname, '..', '..', 'sql', 'formations-import.json');
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  let nbFormations = 0, nbSessions = 0;

  for (const r of rows) {
    const existing = await db.get('SELECT id FROM formations WHERE titre = ?', [r.titre]);
    let formationId;
    if (existing) {
      formationId = existing.id;
    } else {
      const res = await db.run(
        `INSERT INTO formations (titre, description, organisme, lieu, duree_heures, prix_ttc, nb_places_max, statut)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ouverte')`,
        [r.titre, r.commentaire, r.organisme, r.lieu, r.duree_heures, r.prix_ttc, r.nb_places_max]
      );
      formationId = res.lastID;
      nbFormations++;
    }
    // Une session par ligne datee (une meme formation peut avoir plusieurs sessions)
    if (r.date_debut) {
      await db.run(
        `INSERT INTO sessions (formation_id, date_debut, date_fin, lieu, places_max, statut)
         VALUES (?, ?, ?, ?, ?, 'ouverte')`,
        [formationId, r.date_debut + ' 09:00:00', r.date_fin ? r.date_fin + ' 17:00:00' : null, r.lieu, r.nb_places_max]
      );
      nbSessions++;
    }
  }
  console.log(`Import termine : ${nbFormations} formations inserees, ${nbSessions} sessions creees (sur ${rows.length} lignes).`);
  await db.close && db.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
