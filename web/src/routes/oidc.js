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
        // LemonNG accepte les deux ; client_secret_post fonctionne avec openid-client 5.7.1
        token_endpoint_auth_method: process.env.OIDC_TOKEN_AUTH_METHOD || 'client_secret_post',
      });
    });
  }
  return clientPromise;
}

// Groupes reçus dans un claim (tableau ou chaîne séparée)
function groupsOf(claims, claim) {
  const raw = claims[claim];
  return (Array.isArray(raw) ? raw : String(raw || '').split(/[|,;]/))
    .map((g) => String(g).trim()).filter(Boolean);
}

// Mapping de rôles lu en base (modifiable depuis le portail admin), fallback sur l'env.
// Précedence : admin > backoffice > formateur > manager > salarie (défaut)
function poleFromGroups(groups) {
  const g = (groups || []).find((x) => /^GU-/i.test(String(x)));
  if (!g) return null;
  // GU-Stephanois-NOA -> STEPHANOIS ; GU-POLE-X -> X (suffixe de rôle retiré)
  return String(g).replace(/^GU-(POLE-)?/i, '').replace(/-[A-Z]{2,4}$/, '').toUpperCase();
}

async function roleFromClaims(claims, extraGroups) {
  const settings = require('../settings');
  const claim = process.env.OIDC_ROLE_CLAIM || 'groups';
  const groups = groupsOf(claims, claim);
  // Groupes reçus + groupes parents trouvés dans l'AD (appartenance récursive)
  const all = [...groups, ...(extraGroups || []).filter((g) => !groups.includes(g))];
  const pick = async (key, envVar) =>
    String((await settings.get(key)) || process.env[envVar] || '').split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const g = all.map((x) => String(x).trim().toLowerCase());
  const admin = await pick('oidc_groups_admin', 'OIDC_ADMIN_GROUPS');
  const bo = await pick('oidc_backoffice_groups', 'OIDC_BACKOFFICE_GROUPS');
  const formateur = await pick('oidc_groups_formateur', 'OIDC_FORMATEUR_GROUPS');
  const manager = await pick('oidc_groups_manager', 'OIDC_MANAGER_GROUPS');
  if (g.some((x) => admin.includes(x))) return 'admin';
  if (g.some((x) => bo.includes(x))) return 'backoffice';
  if (g.some((x) => formateur.includes(x))) return 'formateur';
  // Manager : UNIQUEMENT via la corrélation admin (groupes cochés dans le profil Manager)
  if (g.some((x) => manager.includes(x))) return 'manager';
  return 'salarie';
}

// Enregistre les groupes vus (alimentent les listes déroulantes du portail admin)
async function recordGroups(groups) {
  const K = 'name';
  for (const g of groups) {
    if (!g) continue;
    if (db.driver === 'sqlite') {
      await db.run(`INSERT INTO oidc_groups (${K}) VALUES (?) ON CONFLICT(${K}) DO NOTHING`, [g]);
    } else {
      await db.run(`INSERT IGNORE INTO oidc_groups (${K}) VALUES (?)`, [g]);
    }
  }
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
    // LemonNG renvoie les claims custom (email, groups...) sur l'endpoint userinfo
    let claims = tokenset.claims();
    try {
      const userinfo = await client.userinfo(tokenset);
      claims = { ...claims, ...userinfo };
    } catch (e) { console.error('[oidc] userinfo en echec:', e.message); }
    const claimName = process.env.OIDC_ROLE_CLAIM || 'groups';
    const groups = groupsOf(claims, claimName);
    const email = String(claims.email || '').trim().toLowerCase();
    // Expansion récursive via l'AD : un groupe "chapeau" (GU-Pole-RA) matche même si le claim
    // ne contient que les sous-groupes directs (GU-Ondaine-Pilat-RA...)
    const ldap = require('../ldap');
    const ancestors = email ? await ldap.ancestorGroups(email).catch(() => []) : [];
    const allGroups = [...groups, ...ancestors.filter((g) => !groups.includes(g))];
    console.log(`[oidc] claims reçus pour ${email}: ${claimName}=${JSON.stringify(groups)} + parents AD=${JSON.stringify(ancestors)}`);
    await recordGroups(allGroups).catch(() => {});
    delete req.session.oidcState;
    delete req.session.oidcNonce;

    if (!email) return res.status(400).render('error', { code: 400, message: 'Le portail SSO n\'a pas retourne d\'email.' });

    let user = await db.get('SELECT * FROM users WHERE email = ?', [email]);
    // Met à jour le rôle à chaque connexion selon le mapping courant.
    // Un rôle "salarie" (défaut) ne rétrograde jamais un compte existant (ex. backoffice).
    const role = await roleFromClaims(claims, ancestors);
    // Jamais de rétrogradation d'un compte admin/back-office (ex. un admin membre d'un groupe manager)
    const protectedRole = user && (user.role === 'admin' || user.role === 'backoffice');
    if (user && role !== 'salarie' && user.role !== role && !(protectedRole && ['salarie', 'manager', 'formateur'].includes(role))) {
      const pole = poleFromGroups(groups);
      await db.run('UPDATE users SET role=?, pole=COALESCE(?, pole) WHERE id=?', [role, pole, user.id]);
      user.role = role;
      console.log(`[oidc] role de ${email} mis a jour: ${role}`);
    }
    if (!user) {
      // Provisionnement automatique du compte
      const nom = claims.family_name || claims.name || email.split('@')[0];
      const prenom = claims.given_name || '';
      const pwd = crypto.randomBytes(16).toString('hex');
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = `scrypt:${salt}:${crypto.scryptSync(pwd, salt, 64).toString('hex')}`;
      const r = await db.run(
        `INSERT INTO users (email, password_hash, nom, prenom, role, plateforme, pole, etablissement) VALUES (?,?,?,?,?,?,?,?)`,
        [email, hash, String(nom).toUpperCase(), prenom, role, claims.plateforme || null, poleFromGroups(groups), claims.etablissement || null]
      );
      user = await db.get('SELECT * FROM users WHERE id = ?', [r.lastID]);
      console.log(`[oidc] nouvel utilisateur provisionne: ${email} (role=${role})`);
    }
    if (!user.actif) return res.status(403).render('error', { code: 403, message: 'Ce compte est desactive. Contactez le back-office.' });

    req.session.userId = user.id;
    req.user = user;
    await require('../audit').log(req, 'login', 'session', user.id, { email, role: user.role, via: 'sso' });
    res.redirect('/');
  } catch (e) { next(e); }
});

router.oidcEnabled = oidcEnabled;
module.exports = router;
module.exports.roleFromClaims = roleFromClaims;
