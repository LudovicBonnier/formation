'use strict';
const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const map = { salarie: '/portail/salarie', formateur: '/portail/formateur', backoffice: '/portail/backoffice', admin: '/portail/backoffice' };
  res.redirect(map[req.user.role] || '/portail/salarie');
});

// Portail salarie : chaque utilisateur connecte y accede (formateur aussi pour son propre suivi)
router.get('/portail/salarie', requireAuth, (req, res) => res.redirect('/portail/salarie/'));
router.use('/portail/salarie', require('./salarie'));

// Portail manager : accessible si l'utilisateur manage une equipe (ou backoffice/admin)
router.get('/portail/manager', requireAuth, (req, res, next) => {
  if (!res.locals.isManager) return next();
  res.redirect('/portail/manager/');
}, requireRole('backoffice', 'admin'));
router.use('/portail/manager', require('./manager'));

// Back-office : gestionnaires de formation
router.get('/portail/backoffice', requireRole('backoffice', 'admin'), (req, res) => res.redirect('/bo'));
router.use('/bo', require('./backoffice'));

// Portail formateur : feuille d'emargement electronique
router.get('/portail/formateur', requireRole('formateur', 'backoffice', 'admin'), (req, res) => res.redirect('/portail/formateur/'));
router.use('/portail/formateur', require('./formateur'));

module.exports = router;
