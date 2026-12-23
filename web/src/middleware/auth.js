'use strict';
/** Middleware d'authentification et d'autorisation par role. */
const db = require('../db/database');

async function loadUser(req, res, next) {
  res.locals.user = null;
  if (req.session && req.session.userId) {
    const u = await db.get('SELECT id, email, nom, prenom, role, manager_id, plateforme, pole, etablissement FROM users WHERE id = ? AND actif = 1', [req.session.userId]);
    if (u) {
      req.user = u;
      res.locals.user = u;
      // Prise d'identité (impersonate) : la session voit l'utilisateur cible, le vrai compte reste en session
      if (req.session.impersonateEmail) {
        const target = await db.get('SELECT id, email, nom, prenom, role, manager_id, plateforme, pole, etablissement FROM users WHERE email = ? AND actif = 1', [req.session.impersonateEmail]);
        if (target) {
          req.user = target;
          res.locals.user = target;
          res.locals.impersonator = u; // vrai compte (admin/back-office)
        } else {
          delete req.session.impersonateEmail; // cible supprimée/désactivée : on sort du mode
        }
      }
      // Un manager = rôle manager/backoffice/admin, ou un utilisateur qui a au moins un subordonné.
      // Calculé sur l'utilisateur EFFECTIF (cible en cas d'impersonation, pas le compte qui a pris l'identité)
      const team = await db.get('SELECT COUNT(*) AS n FROM users WHERE manager_id = ? AND actif = 1', [req.user.id]);
      res.locals.isManager = ['manager', 'backoffice', 'admin'].includes(req.user.role) || (team && team.n > 0);
      res.locals.isAdmin = (req.user.role === 'admin');
    } else {
      req.session.destroy(() => {});
    }
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.redirect('/login');
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (!roles.includes(req.user.role)) {
      return res.status(403).render('error', { code: 403, message: 'Acces reserve au role : ' + roles.join(', ') });
    }
    next();
  };
}

module.exports = { loadUser, requireAuth, requireRole };
