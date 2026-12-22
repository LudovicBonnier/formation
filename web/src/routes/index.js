'use strict';
const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const map = { salarie: '/portail/salarie', formateur: '/portail/formateur', backoffice: '/portail/backoffice', admin: '/portail/backoffice' };
  res.redirect(map[req.user.role] || '/portail/salarie');
});

// Portail salarie : chaque utilisateur connecte y accede (formateur aussi pour son propre suivi)
router.get('/portail/salarie', requireAuth, (req, res) => {
  res.render('portail/salarie', { titre: 'Portail salarie' });
});

// Portail manager : accessible si l'utilisateur manage une equipe (ou backoffice/admin)
router.get('/portail/manager', requireAuth, (req, res, next) => {
  if (!res.locals.isManager) return next();
  res.render('portail/manager', { titre: 'Portail manager' });
}, requireRole('backoffice', 'admin'));

// Back-office : gestionnaires de formation
router.get('/portail/backoffice', requireRole('backoffice', 'admin'), (req, res) => {
  res.render('portail/backoffice', { titre: 'Back-office formation' });
});

// Portail formateur : feuille d'emargement electronique
router.get('/portail/formateur', requireRole('formateur', 'backoffice', 'admin'), (req, res) => {
  res.render('portail/formateur', { titre: 'Portail formateur' });
});

module.exports = router;
