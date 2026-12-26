-- ============================================================
-- Schema MariaDB DEDIE pour l'application formation
-- Cible : serveur S-ORDO, base `formation` (separee de la base
-- `ordonnanceur` de l'app web existante).
-- Application : mariadb formation < sql/001_schema_mariadb.sql
-- ============================================================

CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  email         VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  nom           VARCHAR(100) NOT NULL,
  prenom        VARCHAR(100) NOT NULL,
  role          ENUM('salarie','manager','formateur','backoffice','admin') NOT NULL DEFAULT 'salarie',
  manager_id    INT NULL REFERENCES users(id),
  plateforme    VARCHAR(100),
  pole          VARCHAR(100),
  etablissement VARCHAR(100),
  telephone     VARCHAR(30),
  organisme     VARCHAR(255),
  actif         TINYINT(1) NOT NULL DEFAULT 1,
  externe       TINYINT(1) NOT NULL DEFAULT 0,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS formations (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  titre         VARCHAR(500) NOT NULL,
  description   TEXT,
  thematique    VARCHAR(255),
  organisme     VARCHAR(255),
  lieu          VARCHAR(255),
  duree_heures  DOUBLE,
  prix_ttc      DOUBLE,
  nb_places_max INT,
  numero_dpc    VARCHAR(100),
  financement   VARCHAR(100),
  statut        ENUM('brouillon','planifiee','ouverte','cloturee','annulee') NOT NULL DEFAULT 'brouillon',
  created_by    INT NULL REFERENCES users(id),
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  formation_id  INT NOT NULL REFERENCES formations(id) ON DELETE CASCADE,
  date_debut    DATETIME,
  date_fin      DATETIME,
  lieu          VARCHAR(255),
  places_max    INT,
  formateur_id  INT NULL REFERENCES users(id),
  statut        ENUM('planifiee','ouverte','complete','cloturee','annulee') NOT NULL DEFAULT 'planifiee',
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS voeux (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  user_id       INT NOT NULL REFERENCES users(id),
  formation_id  INT NULL REFERENCES formations(id),
  session_id    INT NULL REFERENCES sessions(id),
  commentaire   TEXT,
  statut        ENUM('en_attente','valide','refuse') NOT NULL DEFAULT 'en_attente',
  traite_par    INT NULL REFERENCES users(id),
  reponse       TEXT,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS inscriptions (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  session_id    INT NOT NULL REFERENCES sessions(id),
  user_id       INT NOT NULL REFERENCES users(id),
  statut        ENUM('inscrite','annulee','desinscrite','presente','absente') NOT NULL DEFAULT 'inscrite',
  inscrite_par  INT NULL REFERENCES users(id),
  voeu_id       INT NULL REFERENCES voeux(id),
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inscription (session_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS emargements (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  session_id    INT NOT NULL REFERENCES sessions(id),
  user_id       INT NOT NULL REFERENCES users(id),
  date          DATE NOT NULL,
  present       TINYINT(1) NOT NULL DEFAULT 1,
  signature     LONGTEXT,               -- image PNG signee, encodee en data URL
  saisi_par     INT NULL REFERENCES users(id),
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_emargement (session_id, user_id, date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_sessions_formation  ON sessions(formation_id);
CREATE INDEX idx_voeux_user          ON voeux(user_id);
CREATE INDEX idx_voeux_statut        ON voeux(statut);
CREATE INDEX idx_inscriptions_session ON inscriptions(session_id);
CREATE INDEX idx_emargements_session ON emargements(session_id);

-- Sessions HTTP persistantes (store express-session)
CREATE TABLE IF NOT EXISTS http_sessions (
  sid    VARCHAR(255) PRIMARY KEY,
  data   LONGTEXT NOT NULL,
  expires DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Parametres applicatifs (cle/valeur), modifiables depuis le portail admin
CREATE TABLE IF NOT EXISTS settings (
  `key` VARCHAR(100) PRIMARY KEY,
  value TEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Groupes AD découverts via les connexions SSO ( alimentent les listes du portail admin )
CREATE TABLE IF NOT EXISTS oidc_groups (
  name VARCHAR(191) PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Scans des feuilles d'émargement signées sur papier (upload formateur / back-office)
CREATE TABLE IF NOT EXISTS session_scans (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  session_id    INT NOT NULL REFERENCES sessions(id),
  date          DATE NOT NULL,
  filename      VARCHAR(255) NOT NULL,
  mime          VARCHAR(100) NOT NULL,
  data          LONGBLOB NOT NULL,
  uploaded_by   INT NULL REFERENCES users(id),
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX idx_session_scans_session ON session_scans(session_id);

-- Programmes de formation (PDF deposé par le back-office, texte extrait automatiquement)
CREATE TABLE IF NOT EXISTS formation_programmes (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  formation_id  INT NOT NULL REFERENCES formations(id),
  filename      VARCHAR(255) NOT NULL,
  mime          VARCHAR(100) NOT NULL DEFAULT 'application/pdf',
  data          LONGBLOB NOT NULL,
  texte         LONGTEXT,
  uploaded_by   INT NULL REFERENCES users(id),
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX idx_formation_programmes_f ON formation_programmes(formation_id);

-- Audit des prises d'identité (impersonate) par admin/back-office
CREATE TABLE IF NOT EXISTS impersonations (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  admin_id    INT NOT NULL REFERENCES users(id),
  target_email VARCHAR(255) NOT NULL,
  started_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at    TIMESTAMP NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Journal de tracabilité (connexions, créations, inscriptions, annulations...)
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  ts         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  user_id    INT NULL REFERENCES users(id),
  user_email VARCHAR(255),
  action     VARCHAR(100) NOT NULL,
  entity     VARCHAR(50),
  entity_id  VARCHAR(50),
  detail     TEXT,
  ip         VARCHAR(45),
  user_agent VARCHAR(255)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX idx_audit_ts ON audit_logs(ts);
CREATE INDEX idx_audit_action ON audit_logs(action);

-- Propositions de formation soumises par les managers, à valider par le back-office
CREATE TABLE IF NOT EXISTS formation_propositions (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  manager_id      INT NOT NULL REFERENCES users(id),
  titre           VARCHAR(500) NOT NULL,
  description     TEXT,
  date_souhaitee  DATETIME,
  duree_heures    DOUBLE,
  prix_ttc        DOUBLE,
  programme_texte TEXT,
  statut          ENUM('en_attente','validee','refusee') NOT NULL DEFAULT 'en_attente',
  traite_par      INT NULL REFERENCES users(id),
  formation_id    INT NULL REFERENCES formations(id),
  reponse         TEXT,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX idx_prop_statut ON formation_propositions(statut);
CREATE INDEX idx_prop_manager ON formation_propositions(manager_id);

-- ===== Module Recrutement =====
CREATE TABLE IF NOT EXISTS offres (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  titre         VARCHAR(300) NOT NULL,
  service       VARCHAR(255),
  plateforme    VARCHAR(100),
  lieu          VARCHAR(255),
  type_contrat  VARCHAR(50),
  temps_travail VARCHAR(50),
  description   TEXT,
  competences   TEXT,
  remuneration  VARCHAR(255),
  nb_postes     INT NOT NULL DEFAULT 1,
  statut        ENUM('brouillon','ouverte','cloturee','pourvue') NOT NULL DEFAULT 'brouillon',
  date_pub      DATETIME,
  date_cloture  DATETIME,
  created_by    INT NULL REFERENCES users(id),
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS candidatures (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  offre_id      INT NOT NULL REFERENCES offres(id) ON DELETE CASCADE,
  user_id       INT NULL REFERENCES users(id),
  nom           VARCHAR(100) NOT NULL,
  prenom        VARCHAR(100) NOT NULL,
  email         VARCHAR(255) NOT NULL,
  telephone     VARCHAR(30),
  cv_filename   VARCHAR(255),
  cv_mime       VARCHAR(100),
  cv_data       LONGBLOB,
  lettre        TEXT,
  interne       TINYINT(1) NOT NULL DEFAULT 0,
  consentement  TINYINT(1) NOT NULL DEFAULT 0,
  statut        ENUM('recue','en_etude','entretien','proposition','embauche','refusee','retiree') NOT NULL DEFAULT 'recue',
  commentaire_rh TEXT,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_cand (offre_id, email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS entretiens (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  candidature_id INT NOT NULL REFERENCES candidatures(id) ON DELETE CASCADE,
  date_debut     DATETIME,
  lieu           VARCHAR(255),
  participants   VARCHAR(255),
  compte_rendu   TEXT,
  created_by     INT NULL REFERENCES users(id),
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX idx_cand_offre ON candidatures(offre_id);
CREATE INDEX idx_cand_statut ON candidatures(statut);
CREATE INDEX idx_entretien_cand ON entretiens(candidature_id);
