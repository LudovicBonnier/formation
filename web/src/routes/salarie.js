'use strict';
const express = require('express');
const db = require('../db/database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// ---------- Accueil salarié ----------
router.get('/', async (req, res) => {
  const mesVoeux = await db.all(`SELECT v.*, f.titre AS formation_titre, s.date_debut, t.nom AS traite_nom, t.prenom AS traite_prenom
    FROM voeux v LEFT JOIN formations f ON f.id=v.formation_id LEFT JOIN sessions s ON s.id=v.session_id LEFT JOIN users t ON t.id=v.traite_par
    WHERE v.user_id=? ORDER BY v.created_at DESC`, [req.user.id]);
  const mesInscriptions = await db.all(`SELECT i.*, s.date_debut, s.date_fin, s.lieu, s.id AS session_id, f.titre AS formation_titre, f.organisme
    FROM inscriptions i JOIN sessions s ON s.id=i.session_id JOIN formations f ON f.id=s.formation_id
    WHERE i.user_id=? AND i.statut='inscrite' ORDER BY s.date_debut`, [req.user.id]);
  res.render('salarie/accueil', { titre: 'Mon espace', mesVoeux, mesInscriptions });
});

// ---------- Catalogue des formations ----------
router.get('/formations', async (req, res) => {
  const q = (req.query.q || '').trim();
  const formations = q
    ? await db.all(`SELECT f.*, (SELECT COUNT(*) FROM sessions s WHERE s.formation_id=f.id AND s.statut IN ('planifiee','ouverte')) AS nb_sessions_ouvertes
       FROM formations f WHERE f.statut IN ('planifiee','ouverte') AND (f.titre LIKE ? OR f.organisme LIKE ? OR f.thematique LIKE ?) ORDER BY f.titre`, [`%${q}%`, `%${q}%`, `%${q}%`])
    : await db.all(`SELECT f.*, (SELECT COUNT(*) FROM sessions s WHERE s.formation_id=f.id AND s.statut IN ('planifiee','ouverte')) AS nb_sessions_ouvertes
       FROM formations f WHERE f.statut IN ('planifiee','ouverte') ORDER BY f.titre`);
  res.render('salarie/formations', { titre: 'Catalogue des formations', formations, q });
});

// ---------- Détail formation + sessions ouvertes ----------
router.get('/formations/:id', async (req, res) => {
  const f = await db.get('SELECT * FROM formations WHERE id=?', [req.params.id]);
  if (!f) return res.status(404).render('error', { code: 404, message: 'Formation introuvable' });
  const sessions = await db.all(`SELECT s.*,
      (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits,
      CASE WHEN s.places_max>0 THEN ROUND(100.0*(SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite')/s.places_max) ELSE NULL END AS taux,
      EXISTS(SELECT 1 FROM voeux v WHERE v.session_id=s.id AND v.user_id=? AND v.statut='en_attente') AS deja_voeu,
      EXISTS(SELECT 1 FROM inscriptions i WHERE i.session_id=s.id AND i.user_id=? AND i.statut='inscrite') AS deja_inscrit
    FROM sessions s WHERE s.formation_id=? AND s.statut IN ('planifiee','ouverte') ORDER BY s.date_debut`, [req.user.id, req.user.id, f.id]);
  const programme = await db.get(`SELECT id, filename, texte FROM formation_programmes WHERE formation_id=? ORDER BY id DESC LIMIT 1`, [f.id]);
  res.render('salarie/formation-detail', { titre: f.titre, f, sessions, programme });
});

// ---------- Télécharger le programme PDF d'une formation ----------
router.get('/formations/:id/programme', async (req, res) => {
  const f = await db.get('SELECT id FROM formations WHERE id=?', [req.params.id]);
  if (!f) return res.status(404).render('error', { code: 404, message: 'Formation introuvable' });
  const p = await db.get('SELECT filename, mime, data FROM formation_programmes WHERE formation_id=? ORDER BY id DESC LIMIT 1', [f.id]);
  if (!p) return res.status(404).render('error', { code: 404, message: 'Aucun programme disponible' });
  res.setHeader('Content-Type', p.mime || 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${p.filename}"`);
  res.send(p.data);
});

// ---------- Vœux ----------
router.post('/voeux', async (req, res) => {
  const { formation_id, session_id, commentaire } = req.body;
  const r = await db.run(`INSERT INTO voeux (user_id, formation_id, session_id, commentaire, statut) VALUES (?,?,?,?, 'en_attente')`,
    [req.user.id, formation_id || null, session_id || null, commentaire || null]);
  await require('../audit').log(req, 'voeu_creer', 'voeu', r.lastID, { formation_id, session_id });
  require('../mail').notifyNouveauVoeu(r.lastID).catch(() => {});
  res.redirect('/portail/salarie/voeux');
});

router.get('/voeux', async (req, res) => {
  const mesVoeux = await db.all(`SELECT v.*, f.titre AS formation_titre, s.date_debut, t.nom AS traite_nom, t.prenom AS traite_prenom
    FROM voeux v LEFT JOIN formations f ON f.id=v.formation_id LEFT JOIN sessions s ON s.id=v.session_id LEFT JOIN users t ON t.id=v.traite_par
    WHERE v.user_id=? ORDER BY v.created_at DESC`, [req.user.id]);
  res.render('salarie/voeux', { titre: 'Mes vœux', mesVoeux });
});

router.post('/voeux/:id/annuler', async (req, res) => {
  await db.run(`DELETE FROM voeux WHERE id=? AND user_id=? AND statut='en_attente'`, [req.params.id, req.user.id]);
  await require('../audit').log(req, 'voeu_annuler', 'voeu', req.params.id, {});
  res.redirect('/portail/salarie/voeux');
});

module.exports = router;
