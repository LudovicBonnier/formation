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

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, users: [] };

function configured() {
  return !!(process.env.LDAP_URL && process.env.LDAP_BIND_DN && process.env.LDAP_BASE_DN);
}

async function listAdUsers() {
  if (!configured()) return [];
  const now = Date.now();
  if (cache.users.length && now - cache.at < CACHE_TTL_MS) return cache.users;
  const filter = process.env.LDAP_USER_FILTER ||
    '(&(objectClass=user)(objectCategory=person)(mail=*)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))';
  const attrs = ['mail', 'sn', 'givenName', 'department', 'company', 'title', 'telephoneNumber'];
  const client = new Client({
    url: process.env.LDAP_URL,
    timeout: 8000,
    connectTimeout: 8000,
    tlsOptions: { rejectUnauthorized: false }, // certificat AD interne auto-signé
  });
  try {
    await client.bind(process.env.LDAP_BIND_DN, process.env.LDAP_BIND_PASSWORD || '');
    const limit = parseInt(process.env.LDAP_SEARCH_SIZE || '2000', 10);
    const { searchEntries } = await client.search(process.env.LDAP_BASE_DN, {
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

module.exports = { configured, listAdUsers };
