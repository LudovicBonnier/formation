'use strict';
const express = require('express');
const db = require('../db/database');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(requireRole('formateur', 'backoffice', 'admin'));

// ---------- Mes sessions ----------
router.get('/', async (req, res) => {
  const isBO = ['backoffice', 'admin'].includes(req.user.role);
  const sessions = isBO
    ? await db.all(`SELECT s.*, f.titre AS formation_titre, u.nom AS formateur_nom, u.prenom AS formateur_prenom,
         (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits
       FROM sessions s JOIN formations f ON f.id=s.formation_id LEFT JOIN users u ON u.id=s.formateur_id
       ORDER BY s.date_debut DESC`)
    : await db.all(`SELECT s.*, f.titre AS formation_titre,
         (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits
       FROM sessions s JOIN formations f ON f.id=s.formation_id
       WHERE s.formateur_id=? ORDER BY s.date_debut DESC`, [req.user.id]);
  res.render('formateur/accueil', { titre: 'Mes sessions', sessions, isBO });
});

// ---------- Feuille d'émargement ----------
router.get('/sessions/:id/emargement', async (req, res) => {
  const s = await db.get(`SELECT s.*, f.titre AS formation_titre FROM sessions s JOIN formations f ON f.id=s.formation_id WHERE s.id=?`, [req.params.id]);
  if (!s) return res.status(404).render('error', { code: 404, message: 'Session introuvable' });
  if (s.formateur_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).render('error', { code: 403, message: 'Cette session ne vous est pas attribuée.' });
  }
  const inscrits = await db.all(`SELECT i.id AS inscription_id, u.id AS user_id, u.nom, u.prenom, u.email, u.plateforme, u.etablissement
    FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.session_id=? AND i.statut='inscrite' ORDER BY u.nom, u.prenom`, [s.id]);
  const date = (req.query.date || new Date().toISOString().slice(0, 10));
  const emargements = await db.all(`SELECT user_id, present, signature FROM emargements WHERE session_id=? AND date=?`, [s.id, date]);
  const map = {};
  emargements.forEach(e => { map[e.user_id] = e; });
  res.render('formateur/emargement', { titre: 'Émargement', s, inscrits, date, map, today: new Date().toISOString().slice(0, 10) });
});

// ---------- Enregistrer l'émargement (JSON) ----------
router.post('/sessions/:id/emargement', async (req, res) => {
  const s = await db.get('SELECT formateur_id FROM sessions WHERE id=?', [req.params.id]);
  if (!s) return res.status(404).json({ error: 'Session introuvable' });
  if (s.formateur_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Non autorisé' });
  }
  const { date, lignes } = req.body; // lignes: [{user_id, present, signature}]
  if (!date || !Array.isArray(lignes)) return res.status(400).json({ error: 'Payload invalide' });
  const upsert = db.driver === 'sqlite'
    ? `INSERT INTO emargements (session_id, user_id, date, present, signature, saisi_par)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(session_id, user_id, date) DO UPDATE SET
         present=excluded.present, signature=excluded.signature, saisi_par=excluded.saisi_par, created_at=CURRENT_TIMESTAMP`
    : `INSERT INTO emargements (session_id, user_id, date, present, signature, saisi_par)
       VALUES (?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE present=VALUES(present), signature=VALUES(signature), saisi_par=VALUES(saisi_par), created_at=CURRENT_TIMESTAMP`;
  for (const l of lignes) {
    await db.run(upsert, [req.params.id, l.user_id, date, l.present ? 1 : 0, l.signature || null, req.user.id]);
    // met à jour le statut de l'inscription
    await db.run(`UPDATE inscriptions SET statut=? WHERE session_id=? AND user_id=?`,
      [l.present ? 'presente' : 'absente', req.params.id, l.user_id]);
  }
  res.json({ ok: true, saved: lignes.length });
});

module.exports = router;
