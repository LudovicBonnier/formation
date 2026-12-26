'use strict';
const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  // Portail applicatif : tuiles des modules (le module Formation mène à l'espace selon le rôle)
  const map = { salarie: '/portail/salarie', manager: '/portail/manager', formateur: '/portail/formateur', backoffice: '/portail/backoffice', admin: '/portail/backoffice' };
  res.render('portail/home', { titre: 'Portail interne', formationHome: map[req.user.role] || '/portail/salarie' });
});

// Module Formation : alias /formation/* vers les espaces existants
router.get('/formation', requireAuth, (req, res) => {
  const map = { salarie: '/portail/salarie', manager: '/portail/manager', formateur: '/portail/formateur', backoffice: '/bo', admin: '/bo' };
  res.redirect(map[req.user.role] || '/portail/salarie');
});
router.use('/formation/portail/salarie', require('./salarie'));
router.use('/formation/portail/manager', require('./manager'));
router.use('/formation/portail/formateur', require('./formateur'));
router.use('/formation/bo', require('./backoffice'));

// Nouveaux modules du portail
router.use('/', require('./modules'));

// Portail salarie : chaque utilisateur connecte y accede (formateur aussi pour son propre suivi)
router.use('/portail/salarie', require('./salarie'));

// Portail manager : accessible si l'utilisateur manage une equipe (ou backoffice/admin)
router.use('/portail/manager', require('./manager'));

// Back-office : gestionnaires de formation
router.get('/portail/backoffice', requireRole('backoffice', 'admin'), (req, res) => res.redirect('/bo'));
router.use('/bo', require('./backoffice'));

// Portail formateur : feuille d'emargement electronique
router.use('/portail/formateur', require('./formateur'));

// Pages legales publiques (sans connexion)
router.use('/legal', require('./legal'));

// Arrêt de la prise d'identité : accessible même en étant "personnifié" (pas de contrôle de rôle)
router.post('/impersonate/stop', requireAuth, async (req, res) => {
  const db = require('../db/database');
  const target = req.user ? req.user.email : null;
  if (req.session.impersonationId) {
    await db.run('UPDATE impersonations SET ended_at=CURRENT_TIMESTAMP WHERE id=?', [req.session.impersonationId]);
    delete req.session.impersonationId;
  }
  delete req.session.impersonateEmail;
  await require('../audit').log(req, 'impersonate_stop', 'impersonation', null, { cible: target });
  console.log(`[impersonate] arrêt de la prise d'identité (cible: ${target || '?'})`);
  res.redirect('/');
});

module.exports = router;
