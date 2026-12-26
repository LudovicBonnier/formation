'use strict';
/** Modules du portail applicatif interne (organigramme, recrutement). */
const express = require('express');
const db = require('../db/database');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

const STATUTS_CAND = ['recue', 'en_etude', 'entretien', 'proposition', 'embauche', 'refusee', 'retiree'];

// ============================ PARTIE PUBLIQUE ============================
// Dépôt de candidature externe (sans compte) sur une offre ouverte.
router.get('/recrutement/postuler/:offreId', async (req, res) => {
  const o = await db.get('SELECT id, titre, service, plateforme, lieu, type_contrat, statut FROM offres WHERE id=?', [req.params.offreId]);
  if (!o || o.statut !== 'ouverte') return res.status(404).render('error', { code: 404, message: 'Offre introuvable ou clôturée.' });
  res.render('portail/postuler', { titre: 'Postuler — ' + o.titre, o, c: {}, done: false });
});

router.post('/recrutement/postuler/:offreId', async (req, res) => {
  const o = await db.get('SELECT id, titre, statut FROM offres WHERE id=?', [req.params.offreId]);
  if (!o || o.statut !== 'ouverte') return res.status(404).render('error', { code: 404, message: 'Offre introuvable ou clôturée.' });
  const b = req.body;
  const email = String(b.email || '').trim().toLowerCase();
  if (!b.nom || !b.prenom || !email || !b.consentement) {
    return res.render('portail/postuler', { titre: 'Postuler — ' + o.titre, o, c: b, done: false, erreur: 'Merci de renseigner nom, prénom, email et d\'accepter le traitement de vos données (RGPD).' });
  }
  try {
    const r = await db.run(`INSERT INTO candidatures (offre_id, nom, prenom, email, telephone, lettre, interne, consentement, statut)
      VALUES (?,?,?,?,?,?,0,1,'recue')`,
      [o.id, String(b.nom).toUpperCase(), b.prenom, email, b.telephone || null, b.lettre || null]);
    await require('../audit').log(req, 'candidature_depot', 'candidature', r.lastID, { offre_id: o.id, email, externe: true });
    await require('../mail').notifyNouvelleCandidature(r.lastID).catch(() => {});
    res.render('portail/postuler', { titre: 'Postuler — ' + o.titre, o, c: {}, done: true, candId: r.lastID });
  } catch (e) {
    // doublon (offre+email) ou autre : on réaffiche avec un message
    res.render('portail/postuler', { titre: 'Postuler — ' + o.titre, o, c: b, done: false, erreur: 'Une candidature existe déjà avec cet email pour cette offre.' });
  }
});

// Upload du CV (PDF) d'une candidature publique, via fetch en raw (comme les programmes de formation)
router.post('/recrutement/candidatures/:id/cv',
  express.raw({ type: () => true, limit: '30mb' }),
  async (req, res) => {
    const c = await db.get('SELECT id FROM candidatures WHERE id=?', [req.params.id]);
    if (!c) return res.status(404).json({ error: 'Candidature introuvable' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Fichier vide' });
    if (req.body.slice(0, 5).toString('latin1') !== '%PDF-') return res.status(400).json({ error: 'Le CV doit être un PDF' });
    const filename = String(req.headers['x-filename'] || 'cv.pdf').slice(0, 255);
    await db.run('UPDATE candidatures SET cv_filename=?, cv_mime=?, cv_data=? WHERE id=?', [filename, 'application/pdf', req.body, c.id]);
    await require('../audit').log(req, 'candidature_cv', 'candidature', c.id, { filename });
    res.json({ ok: true, filename, taille: req.body.length });
  });

// ============================ PARTIE CONNECTEE ============================
router.use(requireAuth);

// ---------- Organigramme ----------
router.get('/organigramme', async (req, res) => {
  const ldap = require('../ldap');
  const vue = ['arbre', 'plateformes', 'liste'].includes(req.query.vue) ? req.query.vue : 'arbre';
  let org = null, adEnabled = await ldap.configured();
  try { org = await ldap.listAdOrg(); } catch (e) { adEnabled = false; }
  res.render('portail/organigramme', { titre: 'Organigramme', org, vue, adEnabled });
});

// ---------- Recrutement : accueil (offres ouvertes + mes candidatures) ----------
router.get('/recrutement', async (req, res) => {
  const offres = await db.all(`SELECT o.*, (SELECT COUNT(*) FROM candidatures c WHERE c.offre_id=o.id) AS nb_cand
    FROM offres o WHERE o.statut='ouverte' ORDER BY o.date_pub DESC, o.id DESC`);
  const mesCand = await db.all(`SELECT c.*, o.titre AS offre_titre FROM candidatures c JOIN offres o ON o.id=c.offre_id
    WHERE c.user_id=? ORDER BY c.created_at DESC`, [req.user.id]);
  const nbEnAttente = req.user.role === 'backoffice' || req.user.role === 'admin'
    ? (await db.get(`SELECT COUNT(*) AS n FROM candidatures WHERE statut IN ('recue','en_etude','entretien')`)).n : 0;
  res.render('portail/recrutement', { titre: 'Recrutement', offres, mesCand, nbEnAttente, isRh: ['backoffice', 'admin'].includes(req.user.role) });
});

// ---------- Détail d'une offre + postuler (interne) ----------
router.get('/recrutement/offres/:id', async (req, res) => {
  const o = await db.get(`SELECT o.*, u.prenom AS createur_prenom, u.nom AS createur_nom
    FROM offres o LEFT JOIN users u ON u.id=o.created_by WHERE o.id=?`, [req.params.id]);
  if (!o) return res.status(404).render('error', { code: 404, message: 'Offre introuvable' });
  const maCand = await db.get('SELECT id, statut FROM candidatures WHERE offre_id=? AND user_id=?', [o.id, req.user.id]);
  const nbCand = (await db.get('SELECT COUNT(*) AS n FROM candidatures WHERE offre_id=?', [o.id])).n;
  res.render('portail/offre-detail', { titre: o.titre, o, maCand, nbCand, isRh: ['backoffice', 'admin'].includes(req.user.role) });
});

// Postuler en interne (compte portail) : identité reprise du profil, lettre facultative
router.post('/recrutement/offres/:id/postuler', async (req, res) => {
  const o = await db.get('SELECT id, titre, statut FROM offres WHERE id=?', [req.params.id]);
  if (!o || o.statut !== 'ouverte') return res.redirect('/recrutement');
  try {
    const r = await db.run(`INSERT INTO candidatures (offre_id, user_id, nom, prenom, email, telephone, lettre, interne, consentement, statut)
      VALUES (?,?,?,?,?,?,?,1,1,'recue')`,
      [o.id, req.user.id, req.user.nom, req.user.prenom, req.user.email, req.user.telephone || null, req.body.lettre || null]);
    await require('../audit').log(req, 'candidature_depot', 'candidature', r.lastID, { offre_id: o.id, email: req.user.email, interne: true });
    await require('../mail').notifyNouvelleCandidature(r.lastID).catch(() => {});
  } catch (e) { /* doublon ignoré */ }
  res.redirect('/recrutement/offres/' + o.id);
});

// Retirer sa candidature
router.post('/recrutement/candidatures/:id/retirer', async (req, res) => {
  const c = await db.get('SELECT offre_id, user_id FROM candidatures WHERE id=?', [req.params.id]);
  if (c && c.user_id === req.user.id) {
    await db.run(`UPDATE candidatures SET statut='retiree', updated_at=CURRENT_TIMESTAMP WHERE id=?`, [c.id]);
    await require('../audit').log(req, 'candidature_retrait', 'candidature', c.id, { offre_id: c.offre_id });
  }
  res.redirect('/recrutement');
});

// ---------- Espace RH (back-office + admin) ----------
const rh = requireRole('backoffice', 'admin');

router.get('/recrutement/admin', rh, async (req, res) => {
  const offres = await db.all(`SELECT o.*, (SELECT COUNT(*) FROM candidatures c WHERE c.offre_id=o.id) AS nb_cand,
      (SELECT COUNT(*) FROM candidatures c WHERE c.offre_id=o.id AND c.statut IN ('recue','en_etude','entretien')) AS nb_a_traiter
    FROM offres o ORDER BY (o.statut='ouverte') DESC, o.updated_at DESC, o.id DESC`);
  const recues = await db.all(`SELECT c.id, c.statut, c.created_at, c.nom, c.prenom, c.email, c.interne, o.titre AS offre_titre, o.id AS offre_id
    FROM candidatures c JOIN offres o ON o.id=c.offre_id
    WHERE c.statut IN ('recue','en_etude','entretien') ORDER BY c.created_at DESC LIMIT 30`);
  const stats = await db.get(`SELECT COUNT(*) AS nb_offres, SUM(statut='ouverte') AS nb_ouvertes FROM offres`);
  const candStats = await db.get(`SELECT COUNT(*) AS nb_cand, SUM(statut='recue') AS nb_recues FROM candidatures`);
  res.render('portail/recrutement-admin', { titre: 'Recrutement — espace RH', offres, recues, stats, candStats });
});

router.get('/recrutement/admin/offres/new', rh, (req, res) => res.render('portail/offre-form', { titre: 'Nouvelle offre', o: {} }));

router.post('/recrutement/admin/offres', rh, async (req, res) => {
  const b = req.body;
  const r = await db.run(`INSERT INTO offres (titre, service, plateforme, lieu, type_contrat, temps_travail, description, competences, remuneration, nb_postes, statut, date_pub, date_cloture, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [b.titre, b.service, b.plateforme, b.lieu, b.type_contrat, b.temps_travail, b.description, b.competences, b.remuneration,
     parseInt(b.nb_postes || '1', 10) || 1, b.statut || 'brouillon',
     b.statut === 'ouverte' ? (b.date_pub || new Date().toISOString().slice(0, 16)) : (b.date_pub || null),
     b.date_cloture || null, req.user.id]);
  await require('../audit').log(req, 'offre_creer', 'offre', r.lastID, { titre: b.titre });
  res.redirect('/recrutement/admin');
});

router.get('/recrutement/admin/offres/:id/edit', rh, async (req, res) => {
  const o = await db.get('SELECT * FROM offres WHERE id=?', [req.params.id]);
  if (!o) return res.status(404).render('error', { code: 404, message: 'Offre introuvable' });
  res.render('portail/offre-form', { titre: 'Modifier l\'offre', o });
});

router.post('/recrutement/admin/offres/:id', rh, async (req, res) => {
  const b = req.body;
  await db.run(`UPDATE offres SET titre=?, service=?, plateforme=?, lieu=?, type_contrat=?, temps_travail=?, description=?, competences=?, remuneration=?, nb_postes=?, statut=?, date_pub=?, date_cloture=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
    [b.titre, b.service, b.plateforme, b.lieu, b.type_contrat, b.temps_travail, b.description, b.competences, b.remuneration,
     parseInt(b.nb_postes || '1', 10) || 1, b.statut, b.date_pub || null, b.date_cloture || null, req.params.id]);
  await require('../audit').log(req, 'offre_modifier', 'offre', req.params.id, { titre: b.titre, statut: b.statut });
  res.redirect('/recrutement/admin');
});

router.post('/recrutement/admin/offres/:id/supprimer', rh, async (req, res) => {
  await db.run('DELETE FROM offres WHERE id=?', [req.params.id]);
  await require('../audit').log(req, 'offre_supprimer', 'offre', req.params.id, {});
  res.redirect('/recrutement/admin');
});

// Liste de toutes les candidatures (filtres)
router.get('/recrutement/admin/candidatures', rh, async (req, res) => {
  const f = { offre: req.query.offre || '', statut: req.query.statut || '' };
  let where = '1=1'; const params = [];
  if (f.offre) { where += ' AND c.offre_id=?'; params.push(f.offre); }
  if (f.statut) { where += ' AND c.statut=?'; params.push(f.statut); }
  const candidatures = await db.all(`SELECT c.*, o.titre AS offre_titre, u.prenom AS createur_prenom, u.nom AS createur_nom,
      (SELECT COUNT(*) FROM entretiens e WHERE e.candidature_id=c.id) AS nb_entretiens
    FROM candidatures c JOIN offres o ON o.id=c.offre_id LEFT JOIN users u ON u.id=c.user_id
    WHERE ${where} ORDER BY c.created_at DESC`, params);
  const offres = await db.all('SELECT id, titre, statut FROM offres ORDER BY updated_at DESC');
  res.render('portail/candidatures-admin', { titre: 'Candidatures', candidatures, offres, f, statuts: STATUTS_CAND });
});

// Détail candidature (RH) : entretiens, CV, changement de statut
router.get('/recrutement/admin/candidatures/:id', rh, async (req, res) => {
  const c = await db.all(`SELECT c.*, o.titre AS offre_titre, o.id AS offre_id FROM candidatures c JOIN offres o ON o.id=c.offre_id WHERE c.id=?`, [req.params.id]);
  if (!c.length) return res.status(404).render('error', { code: 404, message: 'Candidature introuvable' });
  const entretiens = await db.all(`SELECT e.*, u.prenom AS createur_prenom, u.nom AS createur_nom FROM entretiens e LEFT JOIN users u ON u.id=e.created_by WHERE e.candidature_id=? ORDER BY e.date_debut DESC, e.id DESC`, [req.params.id]);
  res.render('portail/candidature-detail', { titre: 'Candidature', c: c[0], entretiens, statuts: STATUTS_CAND });
});

router.post('/recrutement/admin/candidatures/:id/statut', rh, async (req, res) => {
  await db.run(`UPDATE candidatures SET statut=?, commentaire_rh=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
    [req.body.statut, req.body.commentaire_rh || null, req.params.id]);
  await require('../audit').log(req, 'candidature_statut', 'candidature', req.params.id, { statut: req.body.statut });
  await require('../mail').notifyCandidatureStatut(req.params.id).catch(() => {});
  res.redirect('/recrutement/admin/candidatures/' + req.params.id);
});

router.post('/recrutement/admin/candidatures/:id/entretien', rh, async (req, res) => {
  const b = req.body;
  const r = await db.run(`INSERT INTO entretiens (candidature_id, date_debut, lieu, participants, compte_rendu, created_by) VALUES (?,?,?,?,?,?)`,
    [req.params.id, b.date_debut || null, b.lieu || null, b.participants || null, b.compte_rendu || null, req.user.id]);
  if (b.date_debut) await db.run(`UPDATE candidatures SET statut='entretien', updated_at=CURRENT_TIMESTAMP WHERE id=? AND statut IN ('recue','en_etude')`, [req.params.id]);
  await require('../audit').log(req, 'entretien_ajouter', 'candidature', req.params.id, { entretien_id: r.lastID });
  res.redirect('/recrutement/admin/candidatures/' + req.params.id);
});

router.get('/recrutement/admin/candidatures/:id/cv', rh, async (req, res) => {
  const c = await db.get('SELECT cv_filename, cv_mime, cv_data FROM candidatures WHERE id=?', [req.params.id]);
  if (!c || !c.cv_data) return res.status(404).render('error', { code: 404, message: 'Aucun CV déposé' });
  res.setHeader('Content-Type', c.cv_mime || 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${c.cv_filename || 'cv.pdf'}"`);
  res.send(c.cv_data);
});

// Suppression RGPD (droit à l'oubli)
router.post('/recrutement/admin/candidatures/:id/supprimer', rh, async (req, res) => {
  await db.run('DELETE FROM candidatures WHERE id=?', [req.params.id]);
  await require('../audit').log(req, 'candidature_supprimer_rgpd', 'candidature', req.params.id, {});
  res.redirect('/recrutement/admin/candidatures');
});

module.exports = router;
