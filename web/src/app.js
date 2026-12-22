'use strict';
const path = require('path');
const express = require('express');
const session = require('express-session');
const config = require('./config');
const { loadUser } = require('./middleware/auth');
const DbSessionStore = require('./db/session-store');

function createApp() {
  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.disable('x-powered-by');
  app.locals.appVersion = require('../package.json').version; // cache-busting des assets
  // Derriere le reverse proxy Apache (X-Forwarded-Proto/Host) :
  // Express doit se fier à ces en-têtes (req.secure, req.protocol, redirects en https)
  app.set('trust proxy', true);

  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use(session({
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    store: new DbSessionStore(),   // sessions persistantes en base
    cookie: {
      httpOnly: true,
      secure: config.baseUrl.startsWith('https://'),
      sameSite: 'lax',
      maxAge: 8 * 3600 * 1000,
    },
  }));

  app.use(loadUser);

  // Helper de formatage des dates (SQLite -> string, MariaDB -> Date)
  app.locals.fmtDate = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    return isNaN(dt.getTime()) ? String(d).slice(0, 10) : dt.toISOString().slice(0, 10);
  };
  app.locals.fmtDateTime = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    return isNaN(dt.getTime()) ? String(d).slice(0, 16) : dt.toISOString().slice(0, 16).replace('T', ' ');
  };

  // Journalisation minimale des requetes
  app.use((req, res, next) => {
    if (req.path !== '/healthz') console.log(`[formation] ${req.method} ${req.path} - user=${res.locals.user ? res.locals.user.email : 'anon'}`);
    next();
  });

  app.get('/healthz', (req, res) => res.json({ status: 'ok', app: 'formation', env: config.env }));

  app.use('/', require('./routes/oidc'));
  app.use('/', require('./routes/auth'));
  app.use('/', require('./routes/index'));

  // 404
  app.use((req, res) => res.status(404).render('error', { code: 404, message: 'Page introuvable' }));

  return app;
}

module.exports = { createApp };
