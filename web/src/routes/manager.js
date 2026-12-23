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
  // Candidats à rattacher : annuaire AD uniquement (groupés par Service).
  // Par défaut : même pôle/plateforme que le manager ; bouton pour tout dérouler.
  const ldap = require('../ldap');
  const adUsers = await ldap.listAdUsers();
  const mapAd = (a) => ({ email: a.email, nom: a.nom, prenom: a.prenom, matricule: a.matricule, service: a.service, pole: a.pole });
  const monPole = (req.user.pole || '').toUpperCase();
  const maPlateforme = (req.user.plateforme || '').toUpperCase();
  // Plateforme du manager = son groupe GU-Pole-* (récursif) ; repli sur comparaison texte du pôle
  const poleGroup = await ldap.poleGroupOf(req.user.email);
  let mineEmails;
  if (poleGroup) {
    mineEmails = await ldap.membersOfGroupRecursive(poleGroup);
  } else {
    mineEmails = new Set(adUsers.filter((a) => monPole && (a.pole || '').toUpperCase() === monPole
      || maPlateforme && (a.service || '').toUpperCase().includes(maPlateforme)).map((a) => String(a.email || '').toLowerCase()));
  }
  const memePole = adUsers.filter((a) => mineEmails.has(String(a.email || '').toLowerCase()));
  res.render('manager/accueil', {
    titre: 'Portail manager', equipe, voeux, sessions,
    monPole: poleGroup || monPole,
    mineEmailsArr: [...mineEmails],
    poleGroups: ldap.groupByService(memePole.map(mapAd)),
    allGroups: ldap.groupByService(adUsers.map(mapAd)),
    nbPole: memePole.length, nbAll: adUsers.length,
    adEnabled: await ldap.configured(),
  });
});

// ---------- Gérer mon équipe : ajouter / retirer un salarié ----------
router.post('/equipe/ajouter', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body.user_id) ? req.body.user_id : [req.body.user_id]).filter(Boolean).map((x) => parseInt(x, 10));
    const emails = String(req.body.emails || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
    for (const userId of ids) {
      if (userId) await db.run('UPDATE users SET manager_id=? WHERE id=? AND actif=1', [req.user.id, userId]);
    }
    for (const email of emails) {
      let u = await db.get('SELECT id FROM users WHERE email=?', [email]);
      if (!u) {
        const crypto = require('crypto');
        const ad = (await require('../ldap').listAdUsers()).find((a) => String(a.email || '').toLowerCase() === email) || {};
        const salt = crypto.randomBytes(16).toString('hex');
        const hash = `scrypt:${salt}:${crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 64).toString('hex')}`;
        const r = await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, actif, etablissement, manager_id) VALUES (?,?,?,?, 'salarie', 1, ?, ?)`,
          [email, hash, (ad.nom || email.split('@')[0]).toUpperCase(), ad.prenom || '', (ad.etablissement || ad.service || null), req.user.id]);
        u = { id: r.lastID };
      }
      if (u) await db.run('UPDATE users SET manager_id=? WHERE id=? AND actif=1', [req.user.id, u.id]);
    }
  } catch (e) {
    console.error('[manager] equipe/ajouter en erreur:', e.message);
    await require('../audit').log(req, 'equipe_ajouter_erreur', 'user', null, { erreur: e.message, emails: req.body.emails || '' }).catch(() => {});
  }
  await require('../audit').log(req, 'equipe_ajouter', 'user', null, { emails: String(req.body.emails || ''), ids: String(req.body.user_id || '') }).catch(() => {});
  res.redirect('/portail/manager/');
});

router.post('/equipe/:id/retirer', async (req, res) => {
  await db.run('UPDATE users SET manager_id=NULL WHERE id=? AND manager_id=?', [req.params.id, req.user.id]);
  res.redirect('/portail/manager/');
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
  // Listes 100 % annuaire AD : par défaut uniquement la même plateforme (groupe GU-Pole-*, récursif) que le manager,
  // non encore inscrits à cette session (par email).
  const ldap = require('../ldap');
  const adUsers = await ldap.listAdUsers();
  const inscritEmails = new Set(inscrits.filter((i) => i.statut === 'inscrite').map((i) => i.email.toLowerCase()));
  const dispo = adUsers.filter((a) => !inscritEmails.has(a.email));
  const poleGroup = await ldap.poleGroupOf(req.user.email);
  let mineEmails;
  if (poleGroup) {
    mineEmails = await ldap.membersOfGroupRecursive(poleGroup);
  } else {
    mineEmails = new Set(dispo.filter((a) => monPole && a.pole === monPole).map((a) => String(a.email || '').toLowerCase()));
  }
  const equipe = dispo.filter((a) => mineEmails.has(String(a.email || '').toLowerCase()));
  const autres = dispo.filter((a) => !mineEmails.has(String(a.email || '').toLowerCase()));
  const taux = s.places_max > 0 ? Math.round(100 * inscrits.filter(i => i.statut === 'inscrite').length / s.places_max) : null;
  res.render('manager/session-detail', {
    titre: 'Session #' + s.id, s, inscrits, monPole: poleGroup || monPole, taux,
    equipe, autres,
    equipeGroups: ldap.groupByService(equipe),
    autresGroups: ldap.groupByService(autres),
    adEnabled: await ldap.configured(),
  });
});

router.post('/sessions/:id/inscrire', async (req, res) => {
  // Sélection multiple : user_id peut être un tableau ; emails AD séparés par des virgules.
  const ids = (Array.isArray(req.body.user_id) ? req.body.user_id : [req.body.user_id]).filter(Boolean);
  const emails = String(req.body.emails || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const cibles = await db.all(`SELECT id, email, manager_id, pole FROM users WHERE id IN (${ids.map(() => '?').join(',') || '0'}) AND actif=1`, ids);
  const ldap = require('../ldap');
  const poleGroup = await ldap.poleGroupOf(req.user.email);
  const mineEmails = poleGroup ? await ldap.membersOfGroupRecursive(poleGroup) : null;
  for (const c of cibles) {
    const ok = ['backoffice', 'admin'].includes(req.user.role)
      || c.manager_id === req.user.id
      || (req.user.pole && c.pole === req.user.pole)
      || (mineEmails && mineEmails.has(String(c.email || '').toLowerCase()))
      || req.body.autres === '1';
    if (!ok) return res.status(403).render('error', { code: 403, message: 'Un des salariés sélectionnés n\'est ni dans votre équipe ni dans votre plateforme.' });
  }
  for (const uid of cibles.map((c) => c.id)) {
    try {
      await db.run(`INSERT INTO inscriptions (session_id, user_id, inscrite_par, statut) VALUES (?,?,?, 'inscrite')`, [req.params.id, uid, req.user.id]);
      await require('../audit').log(req, 'inscription_ajouter', 'inscription', req.params.id, { user_id: uid, session_id: req.params.id });
      require('../mail').notifyInscription(req.params.id, uid).catch(() => {});
    } catch (e) { /* doublon ignoré */ }
  }
  for (const email of emails) {
    let u = await db.get('SELECT id FROM users WHERE email=?', [email]);
    if (!u) {
      const crypto = require('crypto');
      const ad = (await require('../ldap').listAdUsers()).find((a) => String(a.email || '').toLowerCase() === email) || {};
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = `scrypt:${salt}:${crypto.scryptSync(crypto.randomBytes(24).toString('hex'), salt, 64).toString('hex')}`;
      const r = await db.run(`INSERT INTO users (email, password_hash, nom, prenom, role, actif, etablissement) VALUES (?,?,?,?, 'salarie', 1, ?)`,
        [email, hash, (ad.nom || email.split('@')[0]).toUpperCase(), ad.prenom || '', (ad.etablissement || ad.service || null)]);
      u = { id: r.lastID };
    }
    try {
      await db.run(`INSERT INTO inscriptions (session_id, user_id, inscrite_par, statut) VALUES (?,?,?, 'inscrite')`, [req.params.id, u.id, req.user.id]);
      require('../mail').notifyInscription(req.params.id, u.id).catch(() => {});
    } catch (e) { /* doublon ignoré */ }
  }
  res.redirect('/portail/manager/sessions/' + req.params.id);
});

router.post('/inscriptions/:id/annuler', async (req, res) => {
  const i = await db.get(`SELECT i.session_id, u.manager_id FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.id=?`, [req.params.id]);
  if (!i) return res.redirect('/portail/manager/');
  if (i.manager_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).render('error', { code: 403, message: 'Inscription hors de votre équipe.' });
  }
  await db.run(`UPDATE inscriptions SET statut='annulee' WHERE id=?`, [req.params.id]);
  await require('../audit').log(req, 'inscription_annuler', 'inscription', req.params.id, { session_id: i.session_id });
  res.redirect('/portail/manager/sessions/' + i.session_id);
});

// ---------- Propositions de formation (à valider par le back-office) ----------
router.get('/propositions', async (req, res) => {
  const rows = await db.all(`SELECT p.*, t.nom AS traite_nom, t.prenom AS traite_prenom, f.titre AS formation_titre
    FROM formation_propositions p
    LEFT JOIN users t ON t.id = p.traite_par
    LEFT JOIN formations f ON f.id = p.formation_id
    WHERE p.manager_id = ?
    ORDER BY (p.statut='en_attente') DESC, p.created_at DESC`, [req.user.id]);
  res.render('manager/propositions', { titre: 'Mes propositions de formation', propositions: rows });
});

router.get('/propositions/new', (req, res) => {
  res.render('manager/proposition-form', { titre: 'Proposer une formation', p: {} });
});

router.post('/propositions', async (req, res) => {
  const b = req.body;
  if (!b.titre || !b.titre.trim()) return res.redirect('/portail/manager/propositions/new');
  const r = await db.run(`INSERT INTO formation_propositions
    (manager_id, titre, description, date_souhaitee, duree_heures, prix_ttc, programme_texte, statut)
    VALUES (?,?,?,?,?,?,?,'en_attente')`,
    [req.user.id, b.titre.trim(), b.description || null, b.date_souhaitee || null,
     b.duree_heures ? parseFloat(b.duree_heures) : null,
     b.prix_ttc ? parseFloat(b.prix_ttc) : null,
     b.programme_texte || null]);
  await require('../audit').log(req, 'proposition_creer', 'formation_proposition', r.lastID, { titre: b.titre.trim() });
  res.redirect('/portail/manager/propositions');
});

module.exports = router;
