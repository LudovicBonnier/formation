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
  const audit = require('../audit');
  const { email, password } = req.body;
  const mail = String(email || '').trim().toLowerCase();
  const u = await db.get('SELECT * FROM users WHERE email = ? AND actif = 1', [mail]);
  if (!u || !verifyPassword(String(password || ''), u.password_hash)) {
    await audit.log(req, 'login_echec', 'session', null, { email: mail });
    return res.status(401).render('login', { error: 'Identifiants invalides.' });
  }
  req.session.userId = u.id;
  req.user = u;
  await audit.log(req, 'login', 'session', u.id, { email: mail, role: u.role, via: 'local' });
  res.redirect('/');
});

router.get('/logout', async (req, res) => {
  const audit = require('../audit');
  if (req.user) await audit.log(req, 'logout', 'session', req.user.id, { email: req.user.email });
  req.session.destroy(() => res.redirect('/login'));
});

module.exports = router;
