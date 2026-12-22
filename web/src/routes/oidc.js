'use strict';
/**
 * Connexion OIDC via le portail LemonLDAP::NG d'ADAPEI 42 (auth.adapei42.fr).
 * Variables d'environnement (voir .env.example) :
 *   OIDC_ISSUER=https://auth.adapei42.fr
 *   OIDC_CLIENT_ID=formation
 *   OIDC_CLIENT_SECRET=...
 *   OIDC_REDIRECT_URI=https://formation.adapei42.fr/auth/callback  (defaut: BASE_URL + /auth/callback)
 *   OIDC_SCOPES="openid profile email"   (defaut)
 *   OIDC_ROLE_CLAIM=groups               (claim portant les groupes)
 *   OIDC_ADMIN_GROUPS=formation-admin    (groupes -> role admin, separes par |)
 *   OIDC_BACKOFFICE_GROUPS=formation-backoffice|rh
 *   OIDC_ONLY=1                          (desactive le login local par mot de passe)
 */
const express = require('express');
const crypto = require('crypto');
const { Issuer } = require('openid-client');
const db = require('../db/database');
const config = require('../config');

const router = express.Router();

const oidcEnabled = !!(process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET);
let clientPromise = null;

function getClient() {
  if (!clientPromise) {
    clientPromise = Issuer.discover(process.env.OIDC_ISSUER).then((issuer) => {
      return new issuer.Client({
        client_id: process.env.OIDC_CLIENT_ID,
        client_secret: process.env.OIDC_CLIENT_SECRET,
        redirect_uris: [process.env.OIDC_REDIRECT_URI || config.baseUrl + '/auth/callback'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
      });
    });
  }
  return clientPromise;
}

function roleFromClaims(claims) {
  const claim = process.env.OIDC_ROLE_CLAIM || 'groups';
  const raw = claims[claim];
  const groups = Array.isArray(raw) ? raw : String(raw || '').split(/[|,;]/);
  const adminGroups = String(process.env.OIDC_ADMIN_GROUPS || 'formation-admin').split('|');
  const boGroups = String(process.env.OIDC_BACKOFFICE_GROUPS || 'formation-backoffice').split('|');
  if (groups.some((g) => adminGroups.includes(g.trim()))) return 'admin';
  if (groups.some((g) => boGroups.includes(g.trim()))) return 'backoffice';
  return 'salarie';
}

function slug(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
}

// ---------- 1) Redirection vers le portail SSO ----------
router.get('/auth/oidc', async (req, res, next) => {
  if (!oidcEnabled) return res.status(404).render('error', { code: 404, message: 'SSO OIDC non configure.' });
  try {
    const client = await getClient();
    const state = crypto.randomBytes(16).toString('hex');
    const nonce = crypto.randomBytes(16).toString('hex');
    req.session.oidcState = state;
    req.session.oidcNonce = nonce;
    const url = client.authorizationUrl({
      scope: process.env.OIDC_SCOPES || 'openid profile email',
      response_type: 'code',
      state,
      nonce,
    });
    res.redirect(url);
  } catch (e) { next(e); }
});

// ---------- 2) Callback : échange du code, provisioning utilisateur ----------
router.get('/auth/callback', async (req, res, next) => {
  try {
    const client = await getClient();
    const params = client.callbackParams(req);
    if (params.state !== req.session.oidcState) {
      return res.status(400).render('error', { code: 400, message: 'State OIDC invalide (session expiree ? reessayez).' });
    }
    const redirectUri = process.env.OIDC_REDIRECT_URI || config.baseUrl + '/auth/callback';
    let tokenset;
    try {
      tokenset = await client.callback(redirectUri, params, { state: req.session.oidcState, nonce: req.session.oidcNonce });
    } catch (e) {
      console.error('[oidc] erreur callback:', e.error || e.message, e.error_description || '');
      return res.status(502).render('error', {
        code: 502,
        message: `Erreur du portail SSO (${e.error || e.message}). Si « invalid_client » : le OIDC_CLIENT_SECRET du .env de S-ORDO ne correspond pas au secret du client « formation » dans LemonNG — recopiez-le exactement.`,
      });
    }
    const claims = tokenset.claims();
    delete req.session.oidcState;
    delete req.session.oidcNonce;

    const email = String(claims.email || '').trim().toLowerCase();
    if (!email) return res.status(400).render('error', { code: 400, message: 'Le portail SSO n\'a pas retourne d\'email.' });

    let user = await db.get('SELECT * FROM users WHERE email = ?', [email]);
    if (!user) {
      // Provisionnement automatique du compte
      const role = roleFromClaims(claims);
      const nom = claims.family_name || claims.name || email.split('@')[0];
      const prenom = claims.given_name || '';
      const pwd = crypto.randomBytes(16).toString('hex');
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = `scrypt:${salt}:${crypto.scryptSync(pwd, salt, 64).toString('hex')}`;
      const r = await db.run(
        `INSERT INTO users (email, password_hash, nom, prenom, role, plateforme, etablissement) VALUES (?,?,?,?,?,?,?)`,
        [email, hash, String(nom).toUpperCase(), prenom, role, claims.plateforme || null, claims.etablissement || null]
      );
      user = await db.get('SELECT * FROM users WHERE id = ?', [r.lastID]);
      console.log(`[oidc] nouvel utilisateur provisionne: ${email} (role=${role})`);
    }
    if (!user.actif) return res.status(403).render('error', { code: 403, message: 'Ce compte est desactive. Contactez le back-office.' });

    req.session.userId = user.id;
    res.redirect('/');
  } catch (e) { next(e); }
});

router.oidcEnabled = oidcEnabled;
module.exports = router;
