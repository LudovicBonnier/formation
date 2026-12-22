'use strict';
const express = require('express');

const router = express.Router();

// Pages legales publiques (accessibles sans connexion)
router.get('/mentions-legales', (req, res) => res.render('legal/mentions-legales', { titre: 'Mentions légales' }));
router.get('/confidentialite', (req, res) => res.render('legal/confidentialite', { titre: 'Politique de confidentialité' }));
router.get('/cgu', (req, res) => res.render('legal/cgu', { titre: "Conditions d'utilisation" }));
router.get('/accessibilite', (req, res) => res.render('legal/accessibilite', { titre: 'Accessibilité' }));

module.exports = router;
