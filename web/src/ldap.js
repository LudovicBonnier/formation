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

const USER_ATTRS = ['mail', 'sn', 'givenName', 'department', 'company', 'title', 'telephoneNumber', 'employeeID', 'memberOf'];

// Échappement d'une valeur pour un filtre LDAP (RFC 4515)
function escFilter(v) {
  return String(v).replace(/\\/g, '\\5c').replace(/\(/g, '\\28').replace(/\)/g, '\\29').replace(/\*/g, '\\2a').replace(/\0/g, '\\00');
}

// Groupe de membres « CN commence par le préfixe » : memberOf ne supporte pas
// les jokers -> on cherche les groupes GU-*, puis leurs membres.
// Le filtre OU est découpé en paquets (limite de taille de filtre côté AD).
async function searchUsersByGroupPrefix(client, cfg) {
  const prefix = (cfg.groupPrefix || '').trim();
  const base = cfg.filter;
  let inner = base.startsWith('(') && base.endsWith(')') ? base.slice(1, -1) : base;
  if (inner.startsWith('&') || inner.startsWith('|')) inner = inner.slice(1);
  if (!prefix) {
    const { searchEntries } = await client.search(cfg.baseDn, { filter: `(&${inner})`, scope: 'sub', attributes: USER_ATTRS, sizeLimit: cfg.sizeLimit });
    return searchEntries;
  }
  const { searchEntries: groups } = await client.search(cfg.baseDn, {
    filter: `(&(objectClass=group)(cn=${escFilter(prefix)}*))`,
    scope: 'sub',
    attributes: ['dn', 'cn'],
    sizeLimit: 2000,
  });
  if (!groups.length) return [];
  const seen = new Set();
  const out = [];
  const CHUNK = 20;
  for (let i = 0; i < groups.length; i += CHUNK) {
    const chunk = groups.slice(i, i + CHUNK);
    const or = chunk.map((g) => `(memberOf:1.2.840.113556.1.4.1941:=${escFilter(g.dn)})`).join('');
    const { searchEntries } = await client.search(cfg.baseDn, {
      filter: `(&${inner}(|${or}))`,
      scope: 'sub',
      attributes: USER_ATTRS,
      sizeLimit: cfg.sizeLimit,
    });
    for (const e of searchEntries) {
      const mail = String(e.mail || '').toLowerCase();
      if (mail && !seen.has(mail)) { seen.add(mail); out.push(e); }
    }
  }
  return out;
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
  const client = new Client({
    url: cfg.url,
    timeout: 8000,
    connectTimeout: 8000,
    tlsOptions: { rejectUnauthorized: false }, // certificat AD interne auto-signé
  });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const searchEntries = await searchUsersByGroupPrefix(client, cfg);
    const users = searchEntries
      .filter((e) => e.mail)
      .map((e) => {
        const groups = Array.isArray(e.memberOf) ? e.memberOf : (e.memberOf ? [e.memberOf] : []);
        return {
          email: String(e.mail).toLowerCase(),
          nom: String(e.sn || '').toUpperCase(),
          prenom: String(e.givenName || ''),
          service: String(e.department || ''),          // attribut AD « Service »
          etablissement: String(e.company || ''),
          fonction: String(e.title || ''),
          matricule: String(e.employeeID || ''),        // attribut AD « matricule »
          pole: poleFromGroups(groups),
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
    const entries = await searchUsersByGroupPrefix(client, cfg);
    return { count: entries.length, cfg };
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
    .map(([service, list]) => {
      list.sort((a, b) => String(a.nom || '').localeCompare(String(b.nom || ''), 'fr')
        || String(a.prenom || '').localeCompare(String(b.prenom || ''), 'fr'));
      const pole = (list.find((u) => u.pole) || {}).pole || '';
      return { service, pole, users: list };
    })
    // classement : d'abord par plateforme (pole), puis par service, ordre alphabétique
    .sort((a, b) => a.pole.localeCompare(b.pole, 'fr') || a.service.localeCompare(b.service, 'fr'));
}

// Tous les groupes (y compris parents, appartenance récursive) d'un utilisateur AD, via la règle IN_CHAIN.
// Permet de matcher un groupe "chapeau" (ex. GU-Pole-RA) même si l'utilisateur n'est membre direct
// que d'un sous-groupe (ex. GU-Ondaine-Pilat-RA) et que le claim SSO ne contient que les groupes directs.
async function ancestorGroups(email) {
  try {
    const cfg = await getConfig();
    if (!(cfg.url && cfg.bindDn && cfg.baseDn)) return [];
    const client = new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const { searchEntries: u } = await client.search(cfg.baseDn, {
      filter: `(&(objectClass=user)(mail=${escFilter(String(email || '').toLowerCase())}))`,
      scope: 'sub', attributes: ['dn'],
    });
    if (!u.length) { await client.unbind(); return []; }
    const { searchEntries: grps } = await client.search(cfg.baseDn, {
      filter: `(&(objectClass=group)(member:1.2.840.113556.1.4.1941:=${escFilter(u[0].dn)}))`,
      scope: 'sub', attributes: ['cn'], sizeLimit: 500,
    });
    await client.unbind();
    return grps.map((g) => g.cn).filter(Boolean);
  } catch (e) {
    console.error('[ldap] ancestorGroups:', e.message);
    return [];
  }
}

// Groupe "plateforme" (GU-Pole-*) de l'utilisateur, trouvé dans ses groupes parents (récursif)
async function poleGroupOf(email) {
  const anc = await ancestorGroups(email);
  return anc.find((g) => /^GU-Pole-.+/i.test(String(g))) || null;
}

// Emails des membres (récursif, IN_CHAIN) d'un groupe AD — ex. tous les salariés de la plateforme GU-Pole-DP
async function membersOfGroupRecursive(groupCn) {
  try {
    const cfg = await getConfig();
    if (!(cfg.url && cfg.bindDn && cfg.baseDn)) return new Set();
    const client = new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const { searchEntries: grp } = await client.search(cfg.baseDn, {
      filter: `(&(objectClass=group)(cn=${escFilter(groupCn)}))`, scope: 'sub', attributes: ['dn'],
    });
    if (!grp.length) { await client.unbind(); return new Set(); }
    const { searchEntries } = await client.search(cfg.baseDn, {
      filter: `(&(objectClass=user)(mail=*)(memberOf:1.2.840.113556.1.4.1941:=${escFilter(grp[0].dn)}))`,
      scope: 'sub', attributes: ['mail'], sizeLimit: cfg.sizeLimit || 2000,
    });
    await client.unbind();
    return new Set(searchEntries.map((e) => String(e.mail || '').toLowerCase()).filter(Boolean));
  } catch (e) {
    console.error('[ldap] membersOfGroupRecursive:', e.message);
    return new Set();
  }
}

// Groupes AD avec leur description (pour infobulle dans l'UI)
async function listAdGroupsDetailed(prefix) {
  const cfg = await getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) return [];
  const p = (prefix || 'GU-').trim() || 'GU-';
  const client = new Client({ url: cfg.url, timeout: 8000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const { searchEntries } = await client.search(cfg.baseDn, {
      filter: `(&(objectClass=group)(cn=${escFilter(p)}*))`,
      scope: 'sub',
      attributes: ['cn', 'description'],
      sizeLimit: 500,
    });
    return searchEntries
      .map((e) => ({ name: String(e.cn), description: e.description ? String(e.description) : '' }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  } catch (e) {
    console.error('[ldap] liste des groupes indisponible :', e.message);
    return [];
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
}

// Extrait la plateforme (pole) depuis les groupes memberOf :
// groupe GU-<Pôle>[-<Rôle>] de l'OU "Poles", ou groupe GU-POLE-<...>
function poleFromGroups(groups) {
  const gInPoles = groups.find((x) => /,OU=Poles,/i.test(String(x)) && /^CN=GU-/i.test(String(x)));
  const gPole = groups.find((x) => /^CN=GU-POLE-/i.test(String(x)));
  const cn = (gInPoles || gPole || '').split(',')[0].replace(/^CN=GU-(POLE-)?/i, '');
  return cn.replace(/-[A-Z]{2,4}$/, '').toUpperCase();
}

// Organigramme depuis l'AD, groupé par plateforme :
// responsables = membres (récursif) des groupes GU-*-CS / GU-*-RA / GU-Pole-DIR / GU-Pole-RA / GU-Pole-DP,
// puis le reste du personnel groupé par service.
async function listAdHierarchy() {
  const cfg = await getConfig();
  if (!(cfg.url && cfg.bindDn && cfg.baseDn)) return [];
  const users = await listAdUsers();
  if (!users.length) return [];
  const client = new Client({ url: cfg.url, timeout: 15000, connectTimeout: 8000, tlsOptions: { rejectUnauthorized: false } });
  const respEmails = new Set();
  try {
    await client.bind(cfg.bindDn, cfg.bindPassword);
    const { searchEntries: respGroups } = await client.search(cfg.baseDn, {
      filter: '(&(objectClass=group)(|(cn=GU-*-CS)(cn=GU-*-RA)(cn=GU-*-DIR)(cn=GU-Pole-DIR)(cn=GU-Pole-RA)(cn=GU-Pole-DP)))',
      scope: 'sub', attributes: ['dn'], sizeLimit: 100,
    });
    for (const g of respGroups) {
      const { searchEntries } = await client.search(cfg.baseDn, {
        filter: `(&(objectClass=user)(mail=*)(memberOf:1.2.840.113556.1.4.1941:=${escFilter(g.dn)}))`,
        scope: 'sub', attributes: ['mail'], sizeLimit: 500,
      });
      searchEntries.forEach((e) => e.mail && respEmails.add(String(e.mail).toLowerCase()));
    }
  } catch (e) {
    console.error('[ldap] responsables organigramme:', e.message);
  } finally {
    try { await client.unbind(); } catch (_) { /* ignore */ }
  }
  const byPole = new Map();
  for (const u of users) {
    const pole = u.pole || 'SANS PLATEFORME';
    if (!byPole.has(pole)) byPole.set(pole, []);
    byPole.get(pole).push(u);
  }
  return Array.from(byPole.entries()).map(([pole, list]) => {
    const responsables = list.filter((u) => respEmails.has(u.email));
    const autres = list.filter((u) => !respEmails.has(u.email));
    const byService = new Map();
    for (const u of autres) {
      const sv = u.service || '(sans service)';
      if (!byService.has(sv)) byService.set(sv, []);
      byService.get(sv).push(u);
    }
    const services = Array.from(byService.entries())
      .map(([service, us]) => ({ service, users: us }))
      .sort((a, b) => a.service.localeCompare(b.service, 'fr'));
    return { pole, total: list.length, responsables, services };
  }).sort((a, b) => a.pole.localeCompare(b.pole, 'fr'));
}

module.exports = { configured, listAdUsers, listAdGroups, invalidateCache, getConfig, probe, explainLdapError, groupByService, ancestorGroups, poleGroupOf, membersOfGroupRecursive, listAdGroupsDetailed, listAdHierarchy, poleFromGroups };
