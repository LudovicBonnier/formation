'use strict';
const express = require('express');
const db = require('../db/database');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);
// Accès réservé aux managers (utilisateur avec au moins un subordonné) et back-office/admin
router.use((req, res, next) => {
  if (!res.locals.isManager) return res.status(403).render('error', { code: 403, message: 'Accès réservé aux managers.' });
  next();
});

// ---------- Accueil manager ----------
router.get('/', async (req, res) => {
  const equipe = await db.all(`SELECT id, nom, prenom, email, plateforme, pole, etablissement, role FROM users WHERE (manager_id=? OR pole=?) AND actif=1 ORDER BY nom, prenom`, [req.user.id, req.user.pole || '']);
  const voeux = await db.all(`SELECT v.*, u.nom, u.prenom, u.email, f.titre AS formation_titre, s.date_debut, t.nom AS traite_nom, t.prenom AS traite_prenom
    FROM voeux v JOIN users u ON u.id=v.user_id LEFT JOIN formations f ON f.id=v.formation_id LEFT JOIN sessions s ON s.id=v.session_id LEFT JOIN users t ON t.id=v.traite_par
    WHERE u.manager_id=? ORDER BY (v.statut='en_attente') DESC, v.created_at DESC`, [req.user.id]);
  const sessions = await db.all(`SELECT s.id, s.date_debut, s.date_fin, s.lieu, s.places_max, s.statut, f.titre AS formation_titre,
      (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits,
      CASE WHEN s.places_max>0 THEN ROUND(100.0*(SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite')/s.places_max) ELSE NULL END AS taux
    FROM sessions s JOIN formations f ON f.id=s.formation_id
    WHERE s.statut IN ('planifiee','ouverte') ORDER BY s.date_debut LIMIT 30`);
  res.render('manager/accueil', { titre: 'Portail manager', equipe, voeux, sessions });
});

// ---------- Traiter un vœu ----------
router.post('/voeux/:id/traiter', async (req, res) => {
  const v = await db.get(`SELECT v.*, u.manager_id FROM voeux v JOIN users u ON u.id=v.user_id WHERE v.id=?`, [req.params.id]);
  if (!v || (v.manager_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role))) {
    return res.status(403).render('error', { code: 403, message: 'Vœu hors de votre équipe.' });
  }
  await db.run(`UPDATE voeux SET statut=?, reponse=?, traite_par=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
    [req.body.statut, req.body.reponse || null, req.user.id, req.params.id]);
  require('../mail').notifyVoeuTraite(req.params.id).catch(() => {});
  res.redirect('/portail/manager/');
});

// ---------- Détail session : inscrire des membres de l'équipe ----------
router.get('/sessions/:id', async (req, res) => {
  const s = await db.get(`SELECT s.*, f.titre AS formation_titre FROM sessions s JOIN formations f ON f.id=s.formation_id WHERE s.id=?`, [req.params.id]);
  if (!s) return res.status(404).render('error', { code: 404, message: 'Session introuvable' });
  const inscrits = await db.all(`SELECT i.id AS inscription_id, i.statut, u.id AS user_id, u.nom, u.prenom, u.email, u.pole
    FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.session_id=? ORDER BY u.nom`, [s.id]);
  const monPole = req.user.pole || null;
  // Par défaut : uniquement les salariés du même pôle (groupe AD GU-POLE-*) que le manager,
  // plus les membres rattachés manager_id (équipe historique).
  const equipe = await db.all(`SELECT id, nom, prenom, email, plateforme, pole FROM users
    WHERE actif=1 AND id NOT IN (SELECT user_id FROM inscriptions WHERE session_id=? AND statut='inscrite')
      AND (pole = ? OR manager_id = ?) ORDER BY nom, prenom`, [s.id, monPole, req.user.id]);
  // « Autres salariés » : tous les autres actifs non inscrits (affichés via le bouton dédié)
  const autres = await db.all(`SELECT id, nom, prenom, email, plateforme, pole FROM users
    WHERE actif=1 AND id NOT IN (SELECT user_id FROM inscriptions WHERE session_id=? AND statut='inscrite')
      AND NOT (pole = ? OR manager_id = ?) ORDER BY nom, prenom`, [s.id, monPole, req.user.id]);
  const taux = s.places_max > 0 ? Math.round(100 * inscrits.filter(i => i.statut === 'inscrite').length / s.places_max) : null;
  res.render('manager/session-detail', { titre: 'Session #' + s.id, s, inscrits, equipe, autres, monPole, taux });
});

router.post('/sessions/:id/inscrire', async (req, res) => {
  // Autorisé si : membre de l'équipe (manager_id) OU même pôle (GU-POLE-*) que le manager,
  // OU tout salarié actif si le manager a explicitement ouvert « Autres salariés » (autres=1).
  const cible = await db.get('SELECT id, manager_id, pole FROM users WHERE id=? AND actif=1', [req.body.user_id]);
  const ok = cible && ['backoffice', 'admin'].includes(req.user.role)
    || cible && (cible.manager_id === req.user.id || (req.user.pole && cible.pole === req.user.pole))
    || cible && req.body.autres === '1';
  if (!ok) {
    return res.status(403).render('error', { code: 403, message: 'Cet utilisateur n\'est ni dans votre équipe ni dans votre pôle.' });
  }
  try {
    await db.run(`INSERT INTO inscriptions (session_id, user_id, inscrite_par, statut) VALUES (?,?,?, 'inscrite')`, [req.params.id, req.body.user_id, req.user.id]);
    require('../mail').notifyInscription(req.params.id, req.body.user_id).catch(() => {});
  } catch (e) { /* doublon ignoré */ }
  res.redirect('/portail/manager/sessions/' + req.params.id);
});

router.post('/inscriptions/:id/annuler', async (req, res) => {
  const i = await db.get(`SELECT i.session_id, u.manager_id FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.id=?`, [req.params.id]);
  if (!i) return res.redirect('/portail/manager/');
  if (i.manager_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).render('error', { code: 403, message: 'Inscription hors de votre équipe.' });
  }
  await db.run(`UPDATE inscriptions SET statut='annulee' WHERE id=?`, [req.params.id]);
  res.redirect('/portail/manager/sessions/' + i.session_id);
});

module.exports = router;
