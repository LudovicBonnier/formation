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

## Prochaines étapes (partie fonctionnelle)

La structure technique est en place (auth, rôles, BDD, déploiement) ; les
fonctionnalités métier (catalogue, vœux, inscriptions, taux de
remplissage, émargement signé) seront développées ensuite.
