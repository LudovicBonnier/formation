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
      // Un manager = rôle manager/backoffice/admin, ou un utilisateur qui a au moins un subordonné
      const team = await db.get('SELECT COUNT(*) AS n FROM users WHERE manager_id = ? AND actif = 1', [u.id]);
      res.locals.isManager = ['manager', 'backoffice', 'admin'].includes(u.role) || (team && team.n > 0);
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
