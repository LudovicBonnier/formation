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
    groupPrefix: (await g('ldap_group_prefix', 'LDAP_GROUP_PREFIX')) || 'GU-',
    emailDomain: (await g('ldap_email_domain', 'LDAP_EMAIL_DOMAIN')) || 'adapei42.fr',
    sizeLimit: parseInt((await g('ldap_search_size', 'LDAP_SEARCH_SIZE')) || '2000', 10),
  };
}

// Échappement d'une valeur pour un filtre LDAP (RFC 4515)
function escFilter(v) {
  return String(v).replace(/\\/g, '\\5c').replace(/\(/g, '\\28').replace(/\)/g, '\\29').replace(/\*/g, '\\2a').replace(/\0/g, '\\00');
}

// Filtre « membres d'un groupe dont le CN commence par le préfixe » :
// memberOf ne supporte pas les jokers -> on cherche d'abord les groupes GU-*,
// puis on construit un OU (memberOf:1.2.840.113556.1.4.1941:=<DN du groupe>)
async function buildUserFilter(client, cfg) {
  const prefix = (cfg.groupPrefix || '').trim();
  const base = cfg.filter;
  if (!prefix) return base;
  const { searchEntries: groups } = await client.search(cfg.baseDn, {
    filter: `(&(objectClass=group)(cn=${escFilter(prefix)}*))`,
    scope: 'sub',
    attributes: ['dn', 'cn'],
    sizeLimit: 500,
  });
  if (!groups.length) return '(&(objectClass=user)(cn=__aucun_groupe__))'; // aucun groupe GU-* -> aucun résultat
  const memberOf = groups
    .map((g) => `(memberOf:1.2.840.113556.1.4.1941:=${escFilter(g.dn)})`)
    .join('');
  // on injecte le OU des memberOf dans le filtre de base : (&<inner>(|<memberOf...>))
  let inner = base.startsWith('(') && base.endsWith(')') ? base.slice(1, -1) : base;
  if (inner.startsWith('&') || inner.startsWith('|')) inner = inner.slice(1);
  return `(&${inner}(|${memberOf}))`;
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
  const attrs = ['mail', 'sn', 'givenName', 'department', 'company', 'title', 'telephoneNumber', 'employeeID', 'memberOf'];
  const client = new Client({
    url: cfg.url,
    timeout: 8000,
    connectTimeout: 8000,
    tlsOptions: { rejectUnauthorized: false }, // certificat AD interne auto-signé
  });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const limit = cfg.sizeLimit;
    const filter = await buildUserFilter(client, cfg);
    const { searchEntries } = await client.search(cfg.baseDn, {
      filter,
      scope: 'sub',
      attributes: attrs,
      sizeLimit: limit,
    });
    const users = searchEntries
      .filter((e) => e.mail)
      .map((e) => {
        const groups = Array.isArray(e.memberOf) ? e.memberOf : (e.memberOf ? [e.memberOf] : []);
        // pôle = groupe GU-<Pôle> situé dans l'OU "Poles", ou groupe GU-POLE-<...>
        const dn = String(e.dn || '');
        let pole = '';
        const gInPoles = groups.find((x) => /,OU=Poles,/i.test(String(x)) && /^CN=GU-/i.test(String(x)));
        if (gInPoles) pole = String(gInPoles).split(',')[0].replace(/^CN=GU-/i, '');
        else {
          const gPole = groups.find((x) => /^CN=GU-POLE-/i.test(String(x)));
          if (gPole) pole = String(gPole).replace(/^CN=GU-POLE-/i, '').split(',')[0];
        }
        return {
          email: String(e.mail).toLowerCase(),
          nom: String(e.sn || '').toUpperCase(),
          prenom: String(e.givenName || ''),
          service: String(e.department || ''),          // attribut AD « Service »
          etablissement: String(e.company || ''),
          fonction: String(e.title || ''),
          matricule: String(e.employeeID || ''),        // attribut AD « matricule »
          pole: pole.toUpperCase(),
        };
      })
      .filter((u) => u.email.includes('@'))
      // ne garder que les vrais salariés du domaine (évite les contacts externes type abicom.fr)
      .filter((u) => !cfg.emailDomain || u.email.endsWith('@' + cfg.emailDomain.toLowerCase()))
      // tri alphabétique : NOM, puis Prénom, puis matricule
      .sort((a, b) =>
        a.nom.localeCompare(b.nom, 'fr') ||
        a.prenom.localeCompare(b.prenom, 'fr') ||
        a.matricule.localeCompare(b.matricule));
    cache = { at: now, users };
    return users;
  } catch (e) {
    console.error('[ldap] annuaire AD indisponible :', e.message);
    return cache.users; // dernier cache connu si dispo, sinon []
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
}

// Traduction des erreurs AD courantes (retour 0x31, data 5xx)
function explainLdapError(msg) {
  const m = String(msg || '');
  const data = (m.match(/data ([0-9a-f]+)/i) || [])[1] || '';
  const map = {
    '525': "le compte de service n'existe pas (vérifier le bind DN, ex. ADAPEI\\compte ou compte@adapei42.asso.fr)",
    '52e': 'mot de passe du compte de service incorrect',
    '52f': 'identifiants refusés par le contrôleur de domaine (mot de passe incorrect ou restriction de connexion sur le compte : compte désactivé, « doit changer son mot de passe », restriction de poste/heure)',
    '530': 'connexion non autorisée à cette heure (restriction horaire du compte)',
    '531': 'connexion non autorisée depuis ce serveur (restriction « Se connecter à » du compte)',
    '532': 'le mot de passe du compte de service a expiré',
    '533': 'le compte de service est désactivé',
    '701': 'le compte de service a expiré',
    '773': 'le compte doit changer son mot de passe à la prochaine ouverture de session',
  };
  let out = m;
  if (map[data]) out += ` — ${map[data]}`;
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|certificate|self[- ]signed/i.test(m)) {
    out += ' — hôte/certificat injoignable : vérifier l\'URL (ldaps://…:636), le pare-feu et que le certificat du DC est accepté (rejectUnauthorized désactivé côté app)';
  }
  return out;
}

// Sonde de connexion (ne cache pas l'erreur) pour la page de test admin
async function probe() {
  const cfg = await getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) { const e = new Error('non configuré'); e.code = 'NOT_CONFIGURED'; throw e; }
  const client = new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const filter = await buildUserFilter(client, cfg);
    const { searchEntries } = await client.search(cfg.baseDn, { filter, scope: 'sub', attributes: ['mail'], sizeLimit: 5 });
    return { count: searchEntries.length, cfg };
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
}

// Liste des groupes AD dont le CN commence par un préfixe (ex. GU-), pour
// alimenter les cases à cocher du paramétrage (complète la table oidc_groups).
async function listAdGroups(prefix) {
  const cfg = await getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) return [];
  const p = (prefix || 'GU-').trim() || 'GU-';
  const client = new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const { searchEntries } = await client.search(cfg.baseDn, {
      filter: `(&(objectClass=group)(cn=${escFilter(p)}*))`,
      scope: 'sub',
      attributes: ['cn'],
      sizeLimit: 500,
    });
    return searchEntries.map((e) => String(e.cn)).sort((a, b) => a.localeCompare(b, 'fr'));
  } catch (e) {
    console.error('[ldap] liste des groupes indisponible :', e.message);
    return [];
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
}

// Regroupe les utilisateurs AD par « Service » (tri alphabétique des services)
function groupByService(users) {
  const map = new Map();
  for (const u of users) {
    const s = u.service || '(sans service)';
    if (!map.has(s)) map.set(s, []);
    map.get(s).push(u);
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0], 'fr'))
    .map(([service, list]) => ({ service, users: list }));
}

module.exports = { configured, listAdUsers, listAdGroups, invalidateCache, getConfig, probe, explainLdapError, groupByService };
