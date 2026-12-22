'use strict';
/**
 * Annuaire AD (Active Directory) en lecture seule, pour alimenter la liste
 * des salariés à inscrire aux sessions.
 *
 * Config par variables d'environnement (voir .env.example) :
 *   LDAP_URL=ldaps://dc.adapei42.fr:636   (ou ldap://...:389)
 *   LDAP_BIND_DN=ADAPEI\svc-formation-read  (compte de service lecture seule)
 *   LDAP_BIND_PASSWORD=***
 *   LDAP_BASE_DN=OU=Utilisateurs,DC=adapei42,DC=fr
 *   LDAP_USER_FILTER=(&(objectClass=user)(objectCategory=person)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))
 *   LDAP_SEARCH_SIZE=2000                  (plafond de résultats)
 *
 * Si non configuré ou en erreur : listAdUsers() renvoie [] et l'UI retombe
 * sur les comptes locaux. Résultats mis en cache 5 minutes.
 */
const { Client } = require('ldapts');
const settings = require('./settings');

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, users: [] };

// Config : priorité au paramétrage admin (table settings), repli sur les variables d'env.
async function getConfig() {
  const g = async (k, envKey) => (await settings.get(k)) || process.env[envKey] || '';
  return {
    url: await g('ldap_url', 'LDAP_URL'),
    bindDn: await g('ldap_bind_dn', 'LDAP_BIND_DN'),
    bindPassword: await g('ldap_bind_password', 'LDAP_BIND_PASSWORD'),
    baseDn: await g('ldap_base_dn', 'LDAP_BASE_DN'),
    filter: (await g('ldap_user_filter', 'LDAP_USER_FILTER')) ||
      '(&(objectClass=user)(objectCategory=person)(mail=*)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))',
    sizeLimit: parseInt((await g('ldap_search_size', 'LDAP_SEARCH_SIZE')) || '2000', 10),
  };
}

async function configured() {
  const c = await getConfig();
  return !!(c.url && c.bindDn && c.baseDn);
}

function invalidateCache() { cache = { at: 0, users: [] }; }

async function listAdUsers() {
  const cfg = await getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) return [];
  const now = Date.now();
  if (cache.users.length && now - cache.at < CACHE_TTL_MS) return cache.users;
  const filter = cfg.filter;
  const attrs = ['mail', 'sn', 'givenName', 'department', 'company', 'title', 'telephoneNumber'];
  const client = new Client({
    url: cfg.url,
    timeout: 8000,
    connectTimeout: 8000,
    tlsOptions: { rejectUnauthorized: false }, // certificat AD interne auto-signé
  });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const limit = cfg.sizeLimit;
    const { searchEntries } = await client.search(cfg.baseDn, {
      filter,
      scope: 'sub',
      attributes: attrs,
      sizeLimit: limit,
    });
    const users = searchEntries
      .filter((e) => e.mail)
      .map((e) => ({
        email: String(e.mail).toLowerCase(),
        nom: String(e.sn || '').toUpperCase(),
        prenom: String(e.givenName || ''),
        etablissement: String(e.company || e.department || ''),
        fonction: String(e.title || ''),
      }))
      .filter((u) => u.email.includes('@'))
      .sort((a, b) => (a.nom + a.prenom).localeCompare(b.nom + b.prenom, 'fr'));
    cache = { at: now, users };
    return users;
  } catch (e) {
    console.error('[ldap] annuaire AD indisponible :', e.message);
    return cache.users; // dernier cache connu si dispo, sinon []
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
}

// Sonde de connexion (ne cache pas l'erreur) pour la page de test admin
async function probe() {
  const cfg = await getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) { const e = new Error('non configuré'); e.code = 'NOT_CONFIGURED'; throw e; }
  const client = new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const { searchEntries } = await client.search(cfg.baseDn, { filter: cfg.filter, scope: 'sub', attributes: ['mail'], sizeLimit: 5 });
    return { count: searchEntries.length, cfg };
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
}

module.exports = { configured, listAdUsers, invalidateCache, getConfig, probe };
