'use strict';
/**
 * Import des inscriptions depuis sql/inscriptions-import.json
 * (exporte du fichier Excel "Inscriptions INTER 27.xlsx").
 * - retrouve la formation par son titre (normalise)
 * - cree l'utilisateur s'il n'existe pas (email prenom.nom@adapei42.fr)
 * - si une session de la formation correspond aux dates -> inscription
 * - sinon -> vœu "en_attente" sur la formation (liste d'attente)
 * Usage : node scripts/import-inscriptions.js
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const db = require('../src/db/database');

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function slug(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
}
function hashPassword(p) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt:${salt}:${crypto.scryptSync(p, salt, 64).toString('hex')}`;
}

async function main() {
  const file = path.join(__dirname, '..', '..', 'sql', 'inscriptions-import.json');
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const formations = await db.all('SELECT id, titre FROM formations');
  const byNorm = new Map(formations.map((f) => [norm(f.titre), f.id]));

  let nbUsers = 0, nbInscriptions = 0, nbVoeux = 0, nbIgnored = 0;

  for (const r of rows) {
    // 1) formation
    let formationId = byNorm.get(norm(r.formation_titre));
    if (!formationId) {
      // correspondance partielle
      const n = norm(r.formation_titre);
      for (const [key, id] of byNorm) {
        if (key.includes(n) || n.includes(key)) { formationId = id; break; }
      }
    }
    if (!formationId) { nbIgnored++; console.log(`  !! formation introuvable: "${r.formation_titre}" (${r.prenom} ${r.nom})`); continue; }

    // 2) utilisateur
    const email = `${slug(r.prenom)}.${slug(r.nom)}@adapei42.fr`;
    let user = await db.get('SELECT id FROM users WHERE email = ?', [email]);
    if (!user) {
      const u = await db.get('SELECT id FROM users WHERE LOWER(nom)=? AND LOWER(prenom)=?', [r.nom.toLowerCase(), r.prenom.toLowerCase()]);
      if (u) user = u;
    }
    if (!user) {
      const res = await db.run(
        `INSERT INTO users (email, password_hash, nom, prenom, role, plateforme, etablissement) VALUES (?,?,?,?, 'salarie', ?, ?)`,
        [email, hashPassword(crypto.randomBytes(12).toString('hex')), r.nom.toUpperCase(), r.prenom, r.pole || null, r.etablissement || null]
      );
      user = { id: res.lastID };
      nbUsers++;
    }

    // 3) session correspondante ?
    if (r.session_debut) {
      const sess = await db.get('SELECT id FROM sessions WHERE formation_id=? AND DATE(date_debut)=?', [formationId, r.session_debut]);
      if (sess) {
        try {
          await db.run(`INSERT INTO inscriptions (session_id, user_id, statut) VALUES (?,?, 'inscrite')`, [sess.id, user.id]);
          nbInscriptions++;
        } catch (e) { nbInscriptions++; /* doublon */ }
        continue;
      }
    }
    // 4) sinon : vœu (liste d'attente)
    await db.run(`INSERT INTO voeux (user_id, formation_id, commentaire, statut) VALUES (?,?,?, 'en_attente')`,
      [user.id, formationId, `Import Excel « Inscriptions INTER 27 »${r.csp ? ' — CSP: ' + r.csp : ''}`]);
    nbVoeux++;
  }
  console.log(`Import inscriptions termine : ${nbUsers} utilisateurs crees, ${nbInscriptions} inscriptions, ${nbVoeux} vœux (liste d'attente), ${nbIgnored} ignores.`);
  if (db.close) await db.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
