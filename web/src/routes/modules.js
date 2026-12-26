'use strict';
/** Nouveaux modules du portail applicatif interne (hors formation). */
const express = require('express');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth);

// ---------- Module Organigramme (données AD : manager + pôles) ----------
router.get('/organigramme', async (req, res) => {
  const ldap = require('../ldap');
  let arbre = [], adEnabled = await ldap.configured();
  try {
    arbre = await ldap.listAdHierarchy();
  } catch (e) {
    console.error('[organigramme] erreur AD:', e.message);
    adEnabled = false;
  }
  res.render('portail/organigramme', { titre: 'Organigramme', arbre, adEnabled });
});

// ---------- Module Recrutement (en construction) ----------
router.get('/recrutement', (req, res) => {
  res.render('portail/recrutement', { titre: 'Recrutement' });
});

module.exports = router;
