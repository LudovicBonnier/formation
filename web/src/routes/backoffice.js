'use strict';
const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(requireRole('backoffice', 'admin'));

function hashPassword(p) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `scrypt:${salt}:${crypto.scryptSync(p, salt, 64).toString('hex')}`;
}

// ---------- Tableau de bord : taux de remplissage ----------
router.get('/', async (req, res) => {
  const stats = await db.get(`
    SELECT COUNT(DISTINCT f.id) AS nb_formations,
           COUNT(s.id) AS nb_sessions,
           COALESCE(SUM(s.places_max),0) AS places,
           (SELECT COUNT(*) FROM inscriptions i WHERE i.statut='inscrite') AS inscrits
    FROM formations f LEFT JOIN sessions s ON s.formation_id = f.id`);
  const sessions = await db.all(`
    SELECT s.id, s.date_debut, s.date_fin, s.lieu, s.places_max, s.statut AS session_statut,
           f.titre AS formation_titre, f.organisme,
           (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits,
           CASE WHEN s.places_max > 0 THEN ROUND(100.0*(SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite')/s.places_max) ELSE NULL END AS taux
    FROM sessions s JOIN formations f ON f.id=s.formation_id
    ORDER BY s.date_debut DESC, s.id DESC LIMIT 50`);
  const voeux = await db.all(`
    SELECT v.*, u.nom, u.prenom, u.email, f.titre AS formation_titre
    FROM voeux v JOIN users u ON u.id=v.user_id LEFT JOIN formations f ON f.id=v.formation_id
    WHERE v.statut='en_attente' ORDER BY v.created_at DESC LIMIT 20`);
  const tauxGlobal = stats.places > 0 ? Math.round(100 * stats.inscrits / stats.places) : null;
  res.render('backoffice/dashboard', { titre: 'Tableau de bord', stats, sessions, voeux, tauxGlobal });
});

// ---------- Formations ----------
router.get('/formations', async (req, res) => {
  const q = (req.query.q || '').trim();
  const rows = q
    ? await db.all(`SELECT f.*, (SELECT COUNT(*) FROM sessions s WHERE s.formation_id=f.id) AS nb_sessions FROM formations f WHERE f.titre LIKE ? OR f.organisme LIKE ? ORDER BY f.titre`, [`%${q}%`, `%${q}%`])
    : await db.all(`SELECT f.*, (SELECT COUNT(*) FROM sessions s WHERE s.formation_id=f.id) AS nb_sessions FROM formations f ORDER BY f.titre`);
  res.render('backoffice/formations', { titre: 'Formations', formations: rows, q });
});

router.get('/formations/new', (req, res) => res.render('backoffice/formation-form', { titre: 'Nouvelle formation', f: {} }));

router.post('/formations', async (req, res) => {
  const b = req.body;
  await db.run(`INSERT INTO formations (titre, description, thematique, organisme, lieu, duree_heures, prix_ttc, nb_places_max, numero_dpc, financement, statut, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [b.titre, b.description, b.thematique, b.organisme, b.lieu, b.duree_heures || null, b.prix_ttc || null, b.nb_places_max || null, b.numero_dpc, b.financement, b.statut || 'brouillon', req.user.id]);
  await require('../audit').log(req, 'formation_creer', 'formation', null, { titre: b.titre });
  res.redirect('/bo/formations');
});

router.get('/formations/:id', async (req, res) => {
  const f = await db.get('SELECT * FROM formations WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).render('error', { code: 404, message: 'Formation introuvable' });
  const sessions = await db.all(`
    SELECT s.*, (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits,
           CASE WHEN s.places_max>0 THEN ROUND(100.0*(SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite')/s.places_max) ELSE NULL END AS taux
    FROM sessions s WHERE s.formation_id=? ORDER BY s.date_debut`, [f.id]);
  const users = await db.all('SELECT id, nom, prenom, email, role, externe, etablissement, organisme FROM users WHERE actif=1 ORDER BY nom, prenom');
  const programme = await db.get(`SELECT id, filename, mime, created_at, LENGTH(data) AS taille, texte
    FROM formation_programmes WHERE formation_id=? ORDER BY id DESC LIMIT 1`, [f.id]);
  res.render('backoffice/formation-detail', { titre: f.titre, f, sessions, users, programme });
});

// ---------- Programme de formation (PDF + texte extrait) ----------
async function extractPdfText(buf) {
  const { PDFParse } = require('pdf-parse');
  const parser = new PDFParse({ data: buf });
  try {
    const result = await parser.getText();
    return (result.text || '').replace(/\s+--\s*\d+ of \d+\s*--/g, '\n').trim();
  } finally {
    await parser.destroy();
  }
}

router.post('/formations/:id/programme',
  express.raw({ type: () => true, limit: '30mb' }),
  async (req, res) => {
    const f = await db.get('SELECT id FROM formations WHERE id=?', [req.params.id]);
    if (!f) return res.status(404).json({ error: 'Formation introuvable' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Fichier vide' });
    if (req.body.slice(0, 5).toString('latin1') !== '%PDF-') return res.status(400).json({ error: 'Le fichier doit être un PDF' });
    const filename = String(req.headers['x-filename'] || 'programme.pdf').slice(0, 255);
    let texte = null, erreur = null;
    try { texte = await extractPdfText(req.body); } catch (e) { erreur = e.message; }
    await db.run('DELETE FROM formation_programmes WHERE formation_id=?', [f.id]); // 1 programme actif par formation
    await db.run(`INSERT INTO formation_programmes (formation_id, filename, mime, data, texte, uploaded_by) VALUES (?,?,?,?,?,?)`,
      [f.id, filename, 'application/pdf', req.body, texte, req.user.id]);
    res.json({ ok: true, filename, taille: req.body.length, caracteres: texte ? texte.length : 0, extraction_erreur: erreur });
  });

router.get('/formations/:id/programme', async (req, res) => {
  const p = await db.get('SELECT filename, mime, data FROM formation_programmes WHERE formation_id=? ORDER BY id DESC LIMIT 1', [req.params.id]);
  if (!p) return res.status(404).render('error', { code: 404, message: 'Aucun programme déposé' });
  res.setHeader('Content-Type', p.mime || 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${p.filename}"`);
  res.send(p.data);
});

router.post('/formations/:id/programme/delete', async (req, res) => {
  await db.run('DELETE FROM formation_programmes WHERE formation_id=?', [req.params.id]);
  res.redirect('/bo/formations/' + req.params.id);
});

router.get('/formations/:id/edit', async (req, res) => {
  const f = await db.get('SELECT * FROM formations WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).render('error', { code: 404, message: 'Formation introuvable' });
  res.render('backoffice/formation-form', { titre: 'Modifier la formation', f });
});

router.post('/formations/:id', async (req, res) => {
  const b = req.body;
  await db.run(`UPDATE formations SET titre=?, description=?, thematique=?, organisme=?, lieu=?, duree_heures=?, prix_ttc=?, nb_places_max=?, numero_dpc=?, financement=?, statut=? WHERE id=?`,
    [b.titre, b.description, b.thematique, b.organisme, b.lieu, b.duree_heures || null, b.prix_ttc || null, b.nb_places_max || null, b.numero_dpc, b.financement, b.statut, req.params.id]);
  await require('../audit').log(req, 'formation_modifier', 'formation', req.params.id, { titre: b.titre });
  res.redirect('/bo/formations/' + req.params.id);
});

router.post('/formations/:id/delete', async (req, res) => {
  const f = await db.get('SELECT titre FROM formations WHERE id=?', [req.params.id]);
  await db.run('DELETE FROM formations WHERE id = ?', [req.params.id]);
  await require('../audit').log(req, 'formation_supprimer', 'formation', req.params.id, { titre: f && f.titre });
  res.redirect('/bo/formations');
});

// ---------- Sessions ----------
router.post('/formations/:id/sessions', async (req, res) => {
  const b = req.body;
  await db.run(`INSERT INTO sessions (formation_id, date_debut, date_fin, lieu, places_max, formateur_id, statut) VALUES (?,?,?,?,?,?,?)`,
    [req.params.id, b.date_debut || null, b.date_fin || null, b.lieu, b.places_max || null, b.formateur_id || null, b.statut || 'planifiee']);
  res.redirect('/bo/formations/' + req.params.id);
});

router.get('/sessions/:id', async (req, res) => {
  const s = await db.get(`SELECT s.*, f.titre AS formation_titre, f.organisme FROM sessions s JOIN formations f ON f.id=s.formation_id WHERE s.id=?`, [req.params.id]);
  if (!s) return res.status(404).render('error', { code: 404, message: 'Session introuvable' });
  const inscrits = await db.all(`SELECT i.id AS inscription_id, i.statut, i.created_at, u.id AS user_id, u.nom, u.prenom, u.email, u.plateforme, u.etablissement
    FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.session_id=? ORDER BY u.nom, u.prenom`, [s.id]);
  const users = await db.all(`SELECT id, nom, prenom, email FROM users WHERE actif=1 AND id NOT IN (SELECT user_id FROM inscriptions WHERE session_id=? AND statut='inscrite') ORDER BY nom, prenom`, [s.id]);
  // Liste des salariés issus de l'annuaire AD (fusionnée avec les comptes locaux)
  const ldap = require('../ldap');
  const adUsers = await ldap.listAdUsers();
  const localByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));
  const adOnly = adUsers
    .filter((a) => !localByEmail.has(a.email))
    .map((a) => ({ email: a.email, nom: a.nom, prenom: a.prenom, matricule: a.matricule, service: a.service, etablissement: a.etablissement, ad: true }));
  const adUserGroups = ldap.groupByService(adOnly);
  const taux = s.places_max > 0 ? Math.round(100 * inscrits.filter(i => i.statut === 'inscrite').length / s.places_max) : null;
  res.render('backoffice/session-detail', { titre: 'Session #' + s.id, s, inscrits, users, adOnly, adGroups, adEnabled: await ldap.configured(), taux });
});

router.post('/sessions/:id/statut', async (req, res) => {
  await db.run('UPDATE sessions SET statut=? WHERE id=?', [req.body.statut, req.params.id]);
  res.redirect('/bo/sessions/' + req.params.id);
});

router.post('/sessions/:id/delete', async (req, res) => {
  const s = await db.get('SELECT formation_id FROM sessions WHERE id=?', [req.params.id]);
  await db.run('DELETE FROM sessions WHERE id=?', [req.params.id]);
  res.redirect('/bo/formations/' + (s ? s.formation_id : ''));
});

router.post('/sessions/:id/inscrire', async (req, res) => {
  try {
    let userId = req.body.user_id ? parseInt(req.body.user_id, 10) : null;
    // Inscription directe depuis l'annuaire AD (email sans compte local) :
    // on crée le compte salarié à la volée, il sera complété au premier SSO.
    if (!userId && req.body.email) {
      const email = String(req.body.email).trim().toLowerCase();
      const existing = await db.get('SELECT id FROM users WHERE email=?', [email]);
      if (existing) {
        userId = existing.id;
      } else {
        const ad = (await require('../ldap').listAdUsers()).find((a) => String(a.email || '').toLowerCase() === email) || {};
        const hash = hashPassword(crypto.randomBytes(24).toString('hex')); // mot de passe aléatoire, SSO requis
        const r = await db.run(
          `INSERT INTO users (email, password_hash, nom, prenom, role, actif, etablissement) VALUES (?,?,?,?, 'salarie', 1, ?)`,
          [email, hash, (ad.nom || email.split('@')[0]).toUpperCase(), ad.prenom || '', (ad.etablissement || ad.service || null)]);
        userId = r.lastID;
      }
    }
    if (userId) {
      await db.run(`INSERT INTO inscriptions (session_id, user_id, inscrite_par, statut) VALUES (?,?,?, 'inscrite')`, [req.params.id, userId, req.user.id]);
      await require('../audit').log(req, 'inscription_ajouter', 'inscription', req.params.id, { user_id: userId, session_id: req.params.id });
      require('../mail').notifyInscription(req.params.id, userId).catch(() => {});
    }
  } catch (e) { /* doublon ignore */ }
  res.redirect('/bo/sessions/' + req.params.id);
});

router.post('/inscriptions/:id/supprimer', async (req, res) => {
  const i = await db.get('SELECT session_id, user_id FROM inscriptions WHERE id=?', [req.params.id]);
  await db.run(`UPDATE inscriptions SET statut='desinscrite' WHERE id=?`, [req.params.id]);
  await require('../audit').log(req, 'inscription_supprimer', 'inscription', req.params.id, { session_id: i && i.session_id, user_id: i && i.user_id });
  res.redirect('/bo/sessions/' + (i ? i.session_id : ''));
});

// ---------- Utilisateurs ----------
router.get('/users', async (req, res) => {
  const users = await db.all(`SELECT u.*, m.nom AS manager_nom, m.prenom AS manager_prenom FROM users u LEFT JOIN users m ON m.id=u.manager_id ORDER BY u.nom, u.prenom`);
  // + utilisateurs de l'annuaire AD sans compte local
  const ldap = require('../ldap');
  const adUsers = await ldap.listAdUsers();
  const localEmails = new Set(users.map((u) => u.email.toLowerCase()));
  const adOnly = adUsers.filter((a) => !localEmails.has(a.email))
    .map((a) => ({ email: a.email, nom: a.nom, prenom: a.prenom, matricule: a.matricule, service: a.service, pole: a.pole, ad: true }));
  res.render('backoffice/users', {
    titre: 'Utilisateurs', users, adOnly,
    nbLocal: users.length, nbAd: adOnly.length,
    adEnabled: await ldap.configured(),
  });
});

// Créer le compte portail d'un utilisateur de l'annuaire AD
router.post('/users/ad-create', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const ad = (await require('../ldap').listAdUsers()).find((a) => String(a.email || '').toLowerCase() === email);
  if (!ad) return res.status(404).render('error', { code: 404, message: 'Utilisateur introuvable dans l\'annuaire AD.' });
  const ex = await db.get('SELECT id FROM users WHERE email=?', [email]);
  if (!ex) {
    const hash = hashPassword(crypto.randomBytes(24).toString('hex'));
    await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, actif, etablissement, pole) VALUES (?,?,?,?, 'salarie', 1, ?, ?)`,
      [email, hash, ad.nom.toUpperCase(), ad.prenom, (ad.etablissement || ad.service || null), ad.pole || null]);
    await require('../audit').log(req, 'user_creer_ad', 'user', null, { email });
  }
  res.redirect('/bo/users');
});

router.get('/users/new', async (req, res) => {
  const managers = await db.all(`SELECT id, nom, prenom FROM users WHERE actif=1 ORDER BY nom, prenom`);
  res.render('backoffice/user-form', { titre: 'Nouvel utilisateur', u: {}, managers, isAdmin: req.user.role === 'admin' });
});

router.post('/users', async (req, res) => {
  const b = req.body;
  // Seul un admin peut créer un compte admin
  if (b.role === 'admin' && req.user.role !== 'admin') {
    return res.status(403).render('error', { code: 403, message: 'Seul un admin peut attribuer le rôle admin.' });
  }
  const pwd = b.password || crypto.randomBytes(8).toString('hex');
  await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, manager_id, plateforme, pole, etablissement, externe, telephone, organisme) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [b.email.trim().toLowerCase(), hashPassword(pwd), b.nom, b.prenom, b.role, b.manager_id || null, b.plateforme, b.pole || null, b.etablissement, b.externe ? 1 : 0, b.telephone || null, b.organisme || null]);
  await require('../audit').log(req, 'user_creer', 'user', null, { email: b.email, role: b.role, externe: !!b.externe });
  res.redirect('/bo/users');
});

router.get('/users/:id/edit', async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id=?', [req.params.id]);
  if (!u) return res.status(404).render('error', { code: 404, message: 'Utilisateur introuvable' });
  const managers = await db.all(`SELECT id, nom, prenom FROM users WHERE actif=1 AND id != ? ORDER BY nom, prenom`, [u.id]);
  res.render('backoffice/user-form', { titre: 'Modifier ' + u.prenom + ' ' + u.nom, u, managers, isAdmin: req.user.role === 'admin' });
});

router.post('/users/:id', async (req, res) => {
  const b = req.body;
  const current = await db.get('SELECT role FROM users WHERE id=?', [req.params.id]);
  // Seul un admin peut attribuer le rôle admin, ou modifier un compte admin existant
  if (current && (b.role === 'admin' || current.role === 'admin') && req.user.role !== 'admin') {
    return res.status(403).render('error', { code: 403, message: 'Seul un admin peut modifier un compte admin.' });
  }
  if (b.password) {
    await db.run(`UPDATE users SET nom=?, prenom=?, email=?, role=?, manager_id=?, plateforme=?, pole=?, etablissement=?, actif=?, externe=?, telephone=?, organisme=?, password_hash=? WHERE id=?`,
      [b.nom, b.prenom, b.email.trim().toLowerCase(), b.role, b.manager_id || null, b.plateforme, b.pole || null, b.etablissement, b.actif ? 1 : 0, b.externe ? 1 : 0, b.telephone || null, b.organisme || null, hashPassword(b.password), req.params.id]);
  } else {
    await db.run(`UPDATE users SET nom=?, prenom=?, email=?, role=?, manager_id=?, plateforme=?, pole=?, etablissement=?, actif=?, externe=?, telephone=?, organisme=? WHERE id=?`,
      [b.nom, b.prenom, b.email.trim().toLowerCase(), b.role, b.manager_id || null, b.plateforme, b.pole || null, b.etablissement, b.actif ? 1 : 0, b.externe ? 1 : 0, b.telephone || null, b.organisme || null, req.params.id]);
  }
  res.redirect('/bo/users');
});

// ---------- Vœux (tous) ----------
router.get('/voeux', async (req, res) => {
  const filtre = req.query.statut || '';
  const voeux = filtre
    ? await db.all(`SELECT v.*, u.nom, u.prenom, u.email, f.titre AS formation_titre, t.nom AS traite_nom, t.prenom AS traite_prenom FROM voeux v JOIN users u ON u.id=v.user_id LEFT JOIN formations f ON f.id=v.formation_id LEFT JOIN users t ON t.id=v.traite_par WHERE v.statut=? ORDER BY v.created_at DESC`, [filtre])
    : await db.all(`SELECT v.*, u.nom, u.prenom, u.email, f.titre AS formation_titre, t.nom AS traite_nom, t.prenom AS traite_prenom FROM voeux v JOIN users u ON u.id=v.user_id LEFT JOIN formations f ON f.id=v.formation_id LEFT JOIN users t ON t.id=v.traite_par ORDER BY v.created_at DESC`);
  res.render('backoffice/voeux', { titre: 'Vœux de formation', voeux, filtre });
});

// ---------- Propositions de formation des managers ----------
router.get('/propositions', async (req, res) => {
  const filtre = req.query.statut || '';
  const where = filtre ? 'WHERE p.statut=?' : '';
  const params = filtre ? [filtre] : [];
  const propositions = await db.all(`SELECT p.*, m.nom AS manager_nom, m.prenom AS manager_prenom, m.email AS manager_email,
      t.nom AS traite_nom, t.prenom AS traite_prenom, f.titre AS formation_titre
    FROM formation_propositions p
    JOIN users m ON m.id = p.manager_id
    LEFT JOIN users t ON t.id = p.traite_par
    LEFT JOIN formations f ON f.id = p.formation_id
    ${where} ORDER BY (p.statut='en_attente') DESC, p.created_at DESC`, params);
  const nbAttente = (await db.get(`SELECT COUNT(*) AS n FROM formation_propositions WHERE statut='en_attente'`)).n;
  res.render('backoffice/propositions', { titre: 'Propositions de formation', propositions, filtre, nbAttente });
});

// Valider : crée la formation (et une session à la date souhaitée) puis marque la proposition validée
router.post('/propositions/:id/valider', async (req, res) => {
  const p = await db.get('SELECT * FROM formation_propositions WHERE id=?', [req.params.id]);
  if (!p || p.statut !== 'en_attente') return res.redirect('/bo/propositions');
  const r = await db.run(`INSERT INTO formations (titre, description, duree_heures, prix_ttc, statut, created_by)
    VALUES (?,?,?,?, 'brouillon', ?)`,
    [p.titre, p.programme_texte || p.description, p.duree_heures, p.prix_ttc, req.user.id]);
  const formationId = r.lastID;
  if (p.date_souhaitee) {
    await db.run(`INSERT INTO sessions (formation_id, date_debut, statut) VALUES (?, ?, 'planifiee')`,
      [formationId, p.date_souhaitee]);
  }
  await db.run(`UPDATE formation_propositions SET statut='validee', traite_par=?, formation_id=?, reponse=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
    [req.user.id, formationId, req.body.reponse || null, p.id]);
  await require('../audit').log(req, 'proposition_valider', 'formation_proposition', p.id, { titre: p.titre, formation_id: formationId });
  res.redirect('/bo/formations/' + formationId);
});

router.post('/propositions/:id/refuser', async (req, res) => {
  const p = await db.get('SELECT * FROM formation_propositions WHERE id=?', [req.params.id]);
  if (!p || p.statut !== 'en_attente') return res.redirect('/bo/propositions');
  await db.run(`UPDATE formation_propositions SET statut='refusee', traite_par=?, reponse=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
    [req.user.id, req.body.reponse || null, p.id]);
  await require('../audit').log(req, 'proposition_refuser', 'formation_proposition', p.id, { titre: p.titre, reponse: req.body.reponse || null });
  res.redirect('/bo/propositions');
});

// ---------- Paramètres SSO (admin + back-office) ----------
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).render('error', { code: 403, message: 'Réservé au rôle admin.' });
  next();
}

router.get('/parametres/sso', async (req, res) => {
  const settings = require('../settings');
  const s = await settings.getAll();
  // Groupes AD complets (via LDAP) + groupes déjà reçus en SSO (oidc_groups)
  const ldap = require('../ldap');
  const adGroupsDetailed = await ldap.listAdGroupsDetailed((await settings.get('ldap_group_prefix')) || 'GU-');
  const groupDesc = Object.fromEntries(adGroupsDetailed.map((g) => [g.name, g.description]));
  const ssoGroups = (await db.all('SELECT name FROM oidc_groups ORDER BY name')).map((g) => g.name);
  const groupes = [...new Set([...adGroupsDetailed.map((g) => g.name), ...ssoGroups])].sort((a, b) => a.localeCompare(b, 'fr'));
  // Formateurs actuels + salariés pouvant être promus formateur
  const formateurs = await db.all(`SELECT id, nom, prenom, email, externe, etablissement, telephone, organisme FROM users WHERE role='formateur' AND actif=1 ORDER BY nom, prenom`);
  const salaries = await db.all(`SELECT id, nom, prenom, email, etablissement FROM users WHERE role='salarie' AND actif=1 ORDER BY nom, prenom`);
  // Listing SSO (annuaire AD) groupé par plateforme, pour proposer aussi les salariés sans compte portail
  const adUsers = await ldap.listAdUsers();
  const dejaFormateur = new Set(formateurs.map((f) => f.email.toLowerCase()));
  const adUserGroups = ldap.groupByService(
    adUsers.filter((a) => !dejaFormateur.has(String(a.email || '').toLowerCase()))
  );
  res.render('backoffice/sso', {
    titre: 'Attribution des habilitations',
    s,
    groupes,
    groupDesc,
    formateurs,
    salaries,
    adGroups: adUserGroups,
    isAdmin: req.user.role === 'admin',
    oidcEnabled: require('../config').oidc.enabled,
    saved: req.query.saved === '1',
  });
});

// Ajouter un salarié comme formateur (admin + back-office). Cible = "id:<id>" (compte local) ou "ad:<email>" (annuaire SSO, compte créé à la volée)
router.post('/parametres/formateurs/ajouter', async (req, res) => {
  const cible = String(req.body.cible || '');
  let u = null;
  if (cible.startsWith('id:')) {
    const id = parseInt(cible.slice(3), 10);
    if (id) u = await db.get('SELECT id, email, role FROM users WHERE id=? AND actif=1', [id]);
  } else if (cible.startsWith('ad:')) {
    const email = cible.slice(3).trim().toLowerCase();
    u = await db.get('SELECT id, email, role FROM users WHERE email=? AND actif=1', [email]);
    if (!u) {
      const ldap = require('../ldap');
      const ad = (await ldap.listAdUsers()).find((a) => String(a.email || '').toLowerCase() === email);
      if (ad) {
        const crypto = require('crypto');
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = `scrypt:${salt}:${crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 64).toString('hex')}`;
        const r = await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, actif, etablissement, pole) VALUES (?,?,?,?,'salarie',1,?,?)`,
          [email, hash, (ad.nom || email.split('@')[0]).toUpperCase(), ad.prenom || '', (ad.etablissement || ad.service || null), ad.pole || null]);
        u = { id: r.lastID, email, role: 'salarie' };
      }
    }
  }
  if (u && u.role !== 'admin' && u.role !== 'backoffice') {
    await db.run(`UPDATE users SET role='formateur' WHERE id=?`, [u.id]);
    await require('../audit').log(req, 'formateur_ajouter', 'user', u.id, { email: u.email });
  }
  res.redirect('/bo/parametres/sso');
});

// Créer un formateur EXTERNE (non salarié ADAPEI) : saisie manuelle email, téléphone, société…
router.post('/parametres/formateurs/externe', async (req, res) => {
  const b = req.body;
  const email = String(b.email || '').trim().toLowerCase();
  if (!email || !b.nom || !b.prenom) return res.redirect('/bo/parametres/sso');
  const exists = await db.get('SELECT id FROM users WHERE email=?', [email]);
  if (exists) return res.redirect('/bo/parametres/sso');
  const crypto = require('crypto');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = `scrypt:${salt}:${crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 64).toString('hex')}`;
  const r = await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, actif, externe, etablissement, telephone, organisme)
    VALUES (?,?,?,?,'formateur',1,1,?,?,?)`,
    [email, hash, String(b.nom).toUpperCase(), b.prenom, String(b.societe || '').trim() || null, String(b.telephone || '').trim() || null, String(b.organisme || b.societe || '').trim() || null]);
  await require('../audit').log(req, 'formateur_externe_creer', 'user', r.lastID, { email, organisme: b.organisme || b.societe || null });
  res.redirect('/bo/parametres/sso');
});

// Retirer le rôle formateur (retour salarié, ou désactivation si formateur externe)
router.post('/parametres/formateurs/:id/retirer', async (req, res) => {
  const u = await db.get('SELECT id, email, role, externe FROM users WHERE id=?', [req.params.id]);
  if (u && u.role === 'formateur') {
    if (u.externe) await db.run(`UPDATE users SET actif=0 WHERE id=?`, [u.id]);
    else await db.run(`UPDATE users SET role='salarie' WHERE id=?`, [u.id]);
    await require('../audit').log(req, 'formateur_retirer', 'user', u.id, { email: u.email, externe: !!u.externe });
  }
  res.redirect('/bo/parametres/sso');
});

router.post('/parametres/sso', requireAdmin, async (req, res) => {
  const settings = require('../settings');
  const b = req.body;
  // chaque profil : sélection multiple (tableau) + saisie manuelle éventuelle
  const merge = (sel, manuel) => {
    const list = (Array.isArray(sel) ? sel : sel ? [sel] : []).map((x) => String(x).trim()).filter(Boolean);
    if (manuel) list.push(...String(manuel).split(/[|,;]/).map((x) => x.trim()).filter(Boolean));
    return [...new Set(list)].join('|');
  };
  await settings.set('oidc_groups_admin', merge(b.admin_groups, b.admin_groups_new));
  await settings.set('oidc_groups_formateur', merge(b.formateur_groups, b.formateur_groups_new));
  await settings.set('oidc_groups_manager', merge(b.manager_groups, b.manager_groups_new));
  // back-office (profil technique des gestionnaires de formation) : champ avancé
  await settings.set('oidc_backoffice_groups', merge(b.backoffice_groups, b.backoffice_groups_new));
  require('../ldap').invalidateCache();
  res.redirect('/bo/parametres/sso?saved=1');
});

// ---------- Connexion annuaire AD (LDAP) : onglet dédié, admin uniquement ----------
router.get('/parametres/ldap', requireAdmin, async (req, res) => {
  const settings = require('../settings');
  const s = await settings.getAll();
  res.render('backoffice/ldap', {
    titre: 'Connexion à l\'annuaire AD',
    s,
    saved: req.query.saved === '1',
  });
});

router.post('/parametres/ldap', requireAdmin, async (req, res) => {
  const settings = require('../settings');
  const b = req.body;
  await settings.set('ldap_url', String(b.ldap_url || '').trim());
  await settings.set('ldap_base_dn', String(b.ldap_base_dn || '').trim());
  await settings.set('ldap_bind_dn', String(b.ldap_bind_dn || '').trim());
  if (b.ldap_bind_password) await settings.set('ldap_bind_password', String(b.ldap_bind_password));
  await settings.set('ldap_user_filter', String(b.ldap_user_filter || '').trim());
  await settings.set('ldap_group_prefix', String(b.ldap_group_prefix || 'GU-').trim() || 'GU-');
  await settings.set('ldap_email_domain', String(b.ldap_email_domain || 'adapei42.fr').trim() || 'adapei42.fr');
  await settings.set('ldap_search_size', String(b.ldap_search_size || '2000').trim() || '2000');
  require('../ldap').invalidateCache();
  res.redirect('/bo/parametres/ldap?saved=1');
});

// Recalculer les rôles de tous les comptes existants selon le mapping courant (admin)
router.post('/parametres/sso/reappliquer', requireAdmin, async (req, res) => {
  const settings = require('../settings');
  const ldap = require('../ldap');
  const oidc = require('./oidc');
  const users = await db.all('SELECT id, email, role FROM users WHERE actif=1');
  let up = 0, down = 0, skip = 0;
  for (const u of users) {
    const ancestors = await ldap.ancestorGroups(u.email).catch(() => []);
    const claims = { groups: ancestors, email: u.email };
    const role = await oidc.roleFromClaims(claims, ancestors);
    // Jamais de rétrogradation d'un admin/back-office ; manager/formateur peuvent retomber à salarie
    const protectedRole = (u.role === 'admin' || u.role === 'backoffice');
    if (protectedRole && role !== u.role && ['salarie', 'manager', 'formateur'].includes(role)) { skip++; continue; }
    if (role !== 'salarie' && u.role !== role) {
      await db.run('UPDATE users SET role=? WHERE id=?', [role, u.id]); up++;
    } else if (role === 'salarie' && u.role === 'manager') {
      await db.run(`UPDATE users SET role='salarie' WHERE id=?`, [u.id]); down++;
    } else skip++;
  }
  await require('../audit').log(req, 'roles_reappliquer', 'settings', null, { up, down, skip, total: users.length });
  res.redirect('/bo/parametres/sso?saved=1');
});

// ---------- Prise d'identité (impersonate, façon GLPI « personnifier ») ----------
router.get('/parametres/impersonate', async (req, res) => {
  const ldap = require('../ldap');
  const adUsers = await ldap.listAdUsers();
  const email = String(req.query.email || '').toLowerCase();
  let profil = null;
  if (email) {
    const ad = adUsers.find((a) => String(a.email || '').toLowerCase() === email);
    const local = await db.get('SELECT id, email, nom, prenom, role, pole, plateforme, etablissement, actif, created_at FROM users WHERE email=?', [email]);
    profil = { ad, local, email };
  }
  const groupes = ldap.groupByService(adUsers);
  res.render('backoffice/impersonate', {
    titre: 'Prendre l\'identité d\'un utilisateur',
    groupes, profil,
    adEnabled: await ldap.configured(),
    isAdmin: req.user.role === 'admin',
  });
});

router.post('/parametres/impersonate', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!email) return res.redirect('/bo/parametres/impersonate');
  let target = await db.get('SELECT id, actif FROM users WHERE email=?', [email]);
  if (!target) {
    // compte créé à la volée depuis l'annuaire AD (comme à l'inscription)
    const crypto = require('crypto');
    const ad = (await require('../ldap').listAdUsers()).find((a) => String(a.email || '').toLowerCase() === email);
    if (!ad) return res.status(404).render('error', { code: 404, message: 'Utilisateur introuvable dans l\'annuaire AD.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = `scrypt:${salt}:${crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 64).toString('hex')}`;
    const r = await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, actif, etablissement, pole) VALUES (?,?,?,?,'salarie',1,?,?)`,
      [email, hash, (ad.nom || email.split('@')[0]).toUpperCase(), ad.prenom || '', (ad.etablissement || ad.service || null), ad.pole || null]);
    target = { id: r.lastID, actif: 1 };
  }
  if (!target.actif) return res.status(404).render('error', { code: 404, message: 'Utilisateur introuvable ou désactivé.' });
  if (target.id === req.user.id) return res.redirect('/bo/parametres/impersonate');
  req.session.impersonateEmail = email;
  const r = await db.run('INSERT INTO impersonations (admin_id, target_email) VALUES (?,?)', [req.user.id, email]);
  req.session.impersonationId = r.lastID;
  await require('../audit').log(req, 'impersonate_start', 'impersonation', r.lastID, { cible: email });
  console.log(`[impersonate] ${req.user.email} prend l'identité de ${email}`);
  res.redirect('/');
});

// ---------- Traçabilité (journal d'audit) ----------
router.get('/tracabilite', async (req, res) => {
  const q = req.query;
  const where = [];
  const params = [];
  if (q.action) { where.push('action = ?'); params.push(q.action); }
  if (q.entity) { where.push('entity = ?'); params.push(q.entity); }
  if (q.user) { where.push('user_email LIKE ?'); params.push('%' + q.user + '%'); }
  if (q.du) { where.push('ts >= ?'); params.push(q.du + ' 00:00:00'); }
  if (q.au) { where.push('ts <= ?'); params.push(q.au + ' 23:59:59'); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const page = Math.max(1, parseInt(q.page || '1', 10));
  const limit = 50;
  const offset = (page - 1) * limit;
  const total = (await db.get(`SELECT COUNT(*) AS n FROM audit_logs ${w}`, params)).n;
  const logs = await db.all(`SELECT * FROM audit_logs ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  const actions = (await db.all('SELECT DISTINCT action FROM audit_logs ORDER BY action')).map((r) => r.action);
  res.render('backoffice/tracabilite', {
    titre: 'Tracabilité', logs, actions,
    total, page, pages: Math.max(1, Math.ceil(total / limit)),
    f: { action: q.action || '', entity: q.entity || '', user: q.user || '', du: q.du || '', au: q.au || '' },
  });
});

// Test de la connexion LDAP (annuaire AD) avec la config enregistrée
router.get('/parametres/sso/test-ldap', requireAdmin, async (req, res) => {
  const ldap = require('../ldap');
  ldap.invalidateCache();
  const cfg = await ldap.getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) {
    return res.render('backoffice/sso-test', { titre: 'Test annuaire AD', ok: false, message: 'Annuaire AD non configuré (renseignez URL, bind DN et base DN dans le paramétrage).', count: 0, sample: [] });
  }
  try {
    const r = await ldap.probe();
    const users = await ldap.listAdUsers();
    res.render('backoffice/sso-test', { titre: 'Test annuaire AD', ok: true, message: `Connexion OK — ${users.length} salarié(s) dans l'annuaire (sonde: ${r.count} sur 5).`, count: users.length, sample: users.slice(0, 10), cfg: r.cfg });
  } catch (e) {
    res.render('backoffice/sso-test', { titre: 'Test annuaire AD', ok: false, message: 'Échec de connexion : ' + ldap.explainLdapError(e.message), count: 0, sample: [], cfg: { url: cfg.url, baseDn: cfg.baseDn, bindDn: cfg.bindDn } });
  }
});

router.post('/voeux/:id/traiter', async (req, res) => {
  await db.run(`UPDATE voeux SET statut=?, reponse=?, traite_par=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
    [req.body.statut, req.body.reponse || null, req.user.id, req.params.id]);
  require('../mail').notifyVoeuTraite(req.params.id).catch(() => {});
  res.redirect('/bo/voeux');
});

module.exports = router;
