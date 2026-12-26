-- ============================================================
-- Schema SQLite (developpement local) - application formation
-- Equivalent PostgreSQL pour S-ORDO : sql/001_schema_postgres.sql
-- ============================================================

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nom           TEXT NOT NULL,
  prenom        TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'salarie'
                CHECK (role IN ('salarie','manager','formateur','backoffice','admin')),
  manager_id    INTEGER REFERENCES users(id),
  plateforme    TEXT,
  pole          TEXT,
  etablissement TEXT,
  telephone     TEXT,
  organisme     TEXT,
  actif         INTEGER NOT NULL DEFAULT 1,
  externe       INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS formations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  titre         TEXT NOT NULL,
  description   TEXT,
  thematique    TEXT,
  organisme     TEXT,
  lieu          TEXT,
  duree_heures  REAL,
  prix_ttc      REAL,
  nb_places_max INTEGER,
  numero_dpc    TEXT,
  financement   TEXT,
  statut        TEXT NOT NULL DEFAULT 'brouillon'
                CHECK (statut IN ('brouillon','planifiee','ouverte','cloturee','annulee')),
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  formation_id  INTEGER NOT NULL REFERENCES formations(id) ON DELETE CASCADE,
  date_debut    TEXT,
  date_fin      TEXT,
  lieu          TEXT,
  places_max    INTEGER,
  formateur_id  INTEGER REFERENCES users(id),
  statut        TEXT NOT NULL DEFAULT 'planifiee'
                CHECK (statut IN ('planifiee','ouverte','complete','cloturee','annulee')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS voeux (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  formation_id  INTEGER REFERENCES formations(id),
  session_id    INTEGER REFERENCES sessions(id),
  commentaire   TEXT,
  statut        TEXT NOT NULL DEFAULT 'en_attente'
                CHECK (statut IN ('en_attente','valide','refuse')),
  traite_par     INTEGER REFERENCES users(id),
  reponse       TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inscriptions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES sessions(id),
  user_id       INTEGER NOT NULL REFERENCES users(id),
  statut        TEXT NOT NULL DEFAULT 'inscrite'
                CHECK (statut IN ('inscrite','annulee','desinscrite','presente','absente')),
  inscrite_par  INTEGER REFERENCES users(id),
  voeu_id       INTEGER REFERENCES voeux(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, user_id)
);

CREATE TABLE IF NOT EXISTS emargements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES sessions(id),
  user_id       INTEGER NOT NULL REFERENCES users(id),
  date          TEXT NOT NULL,
  present       INTEGER NOT NULL DEFAULT 1,
  signature     TEXT,               -- image PNG signee, encodee en data URL
  saisi_par     INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, user_id, date)
);

-- Sessions HTTP persistantes (store express-session)
CREATE TABLE IF NOT EXISTS http_sessions (
  sid     TEXT PRIMARY KEY,
  data    TEXT NOT NULL,
  expires TEXT NOT NULL
);

-- Parametres applicatifs (cle/valeur)
CREATE TABLE IF NOT EXISTS settings (
  `key` TEXT PRIMARY KEY,
  value TEXT
);

-- Groupes AD découverts via SSO
CREATE TABLE IF NOT EXISTS oidc_groups (
  name TEXT PRIMARY KEY
);

-- Scans des feuilles d'émargement signées sur papier (upload formateur / back-office)
CREATE TABLE IF NOT EXISTS session_scans (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    INTEGER NOT NULL REFERENCES sessions(id),
  date          TEXT NOT NULL,
  filename      TEXT NOT NULL,
  mime          TEXT NOT NULL,
  data          BLOB NOT NULL,
  uploaded_by   INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_session_scans_session ON session_scans(session_id);

-- Programmes de formation (PDF deposé par le back-office, texte extrait automatiquement)
CREATE TABLE IF NOT EXISTS formation_programmes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  formation_id  INTEGER NOT NULL REFERENCES formations(id),
  filename      TEXT NOT NULL,
  mime          TEXT NOT NULL DEFAULT 'application/pdf',
  data          BLOB NOT NULL,
  texte         TEXT,
  uploaded_by   INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_formation_programmes_f ON formation_programmes(formation_id);

-- Audit des prises d'identité (impersonate) par admin/back-office
CREATE TABLE IF NOT EXISTS impersonations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id    INTEGER NOT NULL REFERENCES users(id),
  target_email TEXT NOT NULL,
  started_at  TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at    TEXT
);

-- Journal de tracabilité (connexions, créations, inscriptions, annulations...)
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL DEFAULT (datetime('now')),
  user_id    INTEGER REFERENCES users(id),
  user_email TEXT,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  detail     TEXT,
  ip         TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);

-- Propositions de formation soumises par les managers, à valider par le back-office
CREATE TABLE IF NOT EXISTS formation_propositions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  manager_id      INTEGER NOT NULL REFERENCES users(id),
  titre           TEXT NOT NULL,
  description     TEXT,
  date_souhaitee  TEXT,
  duree_heures    REAL,
  prix_ttc        REAL,
  programme_texte TEXT,
  statut          TEXT NOT NULL DEFAULT 'en_attente',
  traite_par      INTEGER REFERENCES users(id),
  formation_id    INTEGER REFERENCES formations(id),
  reponse         TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_prop_statut ON formation_propositions(statut);
CREATE INDEX IF NOT EXISTS idx_prop_manager ON formation_propositions(manager_id);

-- ===== Module Recrutement =====
CREATE TABLE IF NOT EXISTS offres (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  titre         TEXT NOT NULL,
  service       TEXT, plateforme TEXT, lieu TEXT,
  type_contrat  TEXT, temps_travail TEXT,
  description   TEXT, competences TEXT, remuneration TEXT,
  nb_postes     INTEGER NOT NULL DEFAULT 1,
  statut        TEXT NOT NULL DEFAULT 'brouillon',
  date_pub      TEXT, date_cloture  TEXT,
  created_by    INTEGER REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS candidatures (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  offre_id      INTEGER NOT NULL REFERENCES offres(id) ON DELETE CASCADE,
  user_id       INTEGER REFERENCES users(id),
  nom           TEXT NOT NULL, prenom TEXT NOT NULL,
  email         TEXT NOT NULL, telephone TEXT,
  cv_filename   TEXT, cv_mime TEXT, cv_data BLOB,
  lettre        TEXT,
  interne       INTEGER NOT NULL DEFAULT 0,
  consentement  INTEGER NOT NULL DEFAULT 0,
  statut        TEXT NOT NULL DEFAULT 'recue',
  commentaire_rh TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (offre_id, email)
);
CREATE TABLE IF NOT EXISTS entretiens (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  candidature_id INTEGER NOT NULL REFERENCES candidatures(id) ON DELETE CASCADE,
  date_debut     TEXT, lieu TEXT, participants TEXT, compte_rendu TEXT,
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cand_offre ON candidatures(offre_id);
CREATE INDEX IF NOT EXISTS idx_cand_statut ON candidatures(statut);
CREATE INDEX IF NOT EXISTS idx_entretien_cand ON entretiens(candidature_id);
