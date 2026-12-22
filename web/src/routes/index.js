'use strict';
const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const map = { salarie: '/portail/salarie', manager: '/portail/manager', formateur: '/portail/formateur', backoffice: '/portail/backoffice', admin: '/portail/backoffice' };
  res.redirect(map[req.user.role] || '/portail/salarie');
});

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

module.exports = router;
