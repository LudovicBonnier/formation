# Portail de gestion des formations — formation.adapei42.fr

Application web de gestion des formations pour un organisme certifié **Qualiopi**,
hébergée sur le serveur **S-ORDO** (Debian 13), à côté de l'application web
existante (ordonnanceur, Apache/PHP + MariaDB `ordonnanceur`) — **sans la toucher** :
l'application formation a son propre code, sa propre base MariaDB dédiée
(`formation`) et ses propres vhosts Apache.

## Arborescence du dépôt (séparation Web / SQL / Déploiement)

```
formation-app/
├── web/                        # CODE de l'application web (Node.js / Express)
│   ├── server.js               # point d'entrée
│   ├── src/
│   │   ├── config.js           # configuration (env / .env)
│   │   ├── app.js              # construction de l'app Express
│   │   ├── db/                 # pilotes SQLite (local) et MariaDB (S-ORDO, mysql2)
│   │   ├── middleware/auth.js  # session + rôles (salarie, manager, backoffice, formateur, admin)
│   │   └── routes/             # routes d'authentification et portails
│   ├── views/                  # vues EJS (portails par rôle)
│   ├── public/                 # CSS / JS statiques servis par Apache
│   └── .env.example            # modèle de configuration (le .env n'est jamais commité)
├── sql/                        # PARTIE SQL dédiée
│   ├── 001_schema_mariadb.sql  # schéma de la base `formation` sur S-ORDO (MariaDB)
│   └── sqlite/001_schema.sql   # schéma équivalent SQLite (dev local)
└── deploy/                     # déploiement sur S-ORDO
    ├── apache/                 # vhosts Apache (HTTP -> HTTPS + wildcard *.adapei42.fr)
    ├── systemd/formation-app.service
    ├── install-server.sh       # installation one-time sur S-ORDO (Node 22, DB, vhosts...)
    └── deploy.sh               # deploiement du code (rsync + npm ci + restart)
```

## Rôles prévus

| Rôle | Accès |
|---|---|
| `salarie` | Portail salarié : catalogue, vœux de formation, inscriptions |
| manager | Vœux de l'équipe, inscriptions (détecté via le rattachement `manager_id`) |
| `backoffice` / `admin` | Tout : formations, sessions, taux de remplissage, utilisateurs, vœux |
| `formateur` | Ses sessions + feuille d'émargement électronique signée |

## Développement local

```bash
cd web
npm install
npm start          # http://localhost:3000 (SQLite local dans web/data/)
```

Comptes de démo : `admin@adapei42.fr`, `backoffice@adapei42.fr`,
`manager@adapei42.fr`, `salarie1@adapei42.fr`, `formateur@adapei42.fr`
— mot de passe `Demo1234!` (**à changer**).

## Déploiement sur S-ORDO (formation.adapei42.fr)

Prérequis : accès SSH `ssh s-ordo` (clé déposée), DNS `formation.adapei42.fr`
→ IP de S-ORDO, certificat wildcard `*.adapei42.fr`.

1. **Installation one-time sur le serveur** (Node.js 22, modules Apache
   `proxy`/`proxy_http`, base MariaDB `formation` + user + schéma, `.env`
   généré sur place, service systemd, vhosts) :
   ```bash
   ./deploy/deploy.sh s-ordo                 # 1er push du code
   ssh s-ordo "sudo bash /opt/formation-app/deploy/install-server.sh"
   ```
2. **Certificat wildcard** : déposer `cert.pem`, `key.pem`, `chain.pem`
   dans `/etc/ssl/formation/` sur S-ORDO, puis :
   ```bash
   ssh s-ordo "sudo a2ensite formation.adapei42.fr-ssl && sudo systemctl reload apache2"
   ```
3. **Mises à jour du code** :
   ```bash
   ./deploy/deploy.sh s-ordo
   ```
4. Vérifier : `https://formation.adapei42.fr/healthz`

## Fonctionnalités en place

- **4 portails** : salarié (catalogue + vœux), manager (validation + inscriptions),
  back-office (CRUD, taux de remplissage), formateur (émargement signé + **export PDF Qualiopi**)
- **Sessions persistantes** en base (`http_sessions`) — survivent aux redémarrages
- **SSO OIDC** LemonLDAP::NG (`auth.adapei42.fr`) — voir config ci-dessous
- **Notifications email** (nouveau vœu → manager/back-office, décision → salarié,
  inscription → salarié + manager) — SMTP ou log console si non configuré
- **Imports Excel** : `node scripts/import-formations.js` (catalogue) et
  `node scripts/import-inscriptions.js` (inscriptions) depuis `sql/*.json`

## Configuration SSO OIDC (LemonLDAP::NG)

1. Dans le manager LemonNG (`auth.adapei42.fr`), déclarer un client OIDC :
   - **redirect URI** : `https://formation.adapei42.fr/auth/callback`
   - scopes : `openid profile email` (+ `groups` pour le mapping de rôles)
2. Sur S-ORDO, ajouter dans `/opt/formation-app/web/.env` :
   ```env
   OIDC_ISSUER=https://auth.adapei42.fr
   OIDC_CLIENT_ID=<client_id>
   OIDC_CLIENT_SECRET=<secret>     # a ecrire directement sur le serveur, jamais dans le depot
   OIDC_REDIRECT_URI=https://formation.adapei42.fr/auth/callback
   OIDC_ROLE_CLAIM=groups
   OIDC_ADMIN_GROUPS=formation-admin
   OIDC_BACKOFFICE_GROUPS=formation-backoffice|rh
   # OIDC_ONLY=1 pour desactiver le login local
   ```
3. `sudo systemctl restart formation-app` — le bouton « SSO ADAPEI 42 »
   apparaît sur la page de connexion. Les comptes sont provisionnés
   automatiquement à la première connexion (rôle selon les groupes).

## Configuration email (SMTP)

Dans le même `.env` : `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`,
`MAIL_FROM`. Sans `SMTP_HOST`, les emails sont logués dans
`journalctl -u formation-app` (mode recette).

## Prochaines étapes possibles

Connexion annuaire pour les managers (rattachement auto), convocations,
exports statistiques Qualiopi, reset de mot de passe admin uniquement.
