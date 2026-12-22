'use strict';
const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');

const router = express.Router();

function verifyPassword(password, stored) {
  const [algo, salt, hash] = String(stored).split(':');
  if (algo !== 'scrypt') return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  const config = require('../config');
  res.render('login', { error: null, oidcEnabled: config.oidc.enabled, oidcOnly: config.oidc.only });
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  const u = await db.get('SELECT * FROM users WHERE email = ? AND actif = 1', [String(email || '').trim().toLowerCase()]);
  if (!u || !verifyPassword(String(password || ''), u.password_hash)) {
    return res.status(401).render('login', { error: 'Identifiants invalides.' });
  }
  req.session.userId = u.id;
  res.redirect('/');
});

router.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

module.exports = router;
