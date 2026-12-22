#!/usr/bin/env bash
# ============================================================================
# Installation ONE-TIME sur S-ORDO (Debian 13) pour formation.adapei42.fr
# A executer UNE FOIS sur le serveur :  sudo bash deploy/install-server.sh
# (depuis la racine du depot, ex: /opt/formation-app)
# - installe Node.js 22 (NodeSource)
# - active les modules Apache proxy
# - cree la base MariaDB DEDIEE `formation` + user + schema
# - ecrit web/.env (secrets generes, jamais commites)
# - installe le service systemd et les vhosts Apache
# ============================================================================
set -euo pipefail

APP_DIR="/opt/formation-app"
DB_NAME="formation"
DB_USER="formation"
CERT_DIR="/etc/ssl/formation"

echo "==> 1/5 Node.js 22 (NodeSource)"
if ! command -v node >/dev/null || [ "$(node -v | cut -dv -f2 | cut -d. -f1)" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> 2/5 Modules Apache proxy"
a2enmod proxy proxy_http

echo "==> 3/5 Base MariaDB dediee '${DB_NAME}' + user + schema"
DB_PASS="$(openssl rand -hex 20)"
mariadb -e "CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
mariadb -e "CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASS}';"
mariadb -e "GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost'; FLUSH PRIVILEGES;"
mariadb "${DB_NAME}" < "${APP_DIR}/sql/001_schema_mariadb.sql"

echo "==> 4/5 web/.env (secrets generes localement sur le serveur)"
SESSION_SECRET="$(openssl rand -hex 32)"
cat > "${APP_DIR}/web/.env" <<EOF
NODE_ENV=production
PORT=3000
BASE_URL=https://formation.adapei42.fr
SESSION_SECRET=${SESSION_SECRET}
DATABASE_URL=mysql://${DB_USER}:${DB_PASS}@127.0.0.1:3306/${DB_NAME}
EOF
chmod 600 "${APP_DIR}/web/.env"
chown -R www-data:www-data "${APP_DIR}/web"

echo "==> 5/5 Service systemd + vhosts Apache"
cp "${APP_DIR}/deploy/systemd/formation-app.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable formation-app

cp "${APP_DIR}/deploy/apache/formation.adapei42.fr.conf"     /etc/apache2/sites-available/
a2ensite formation.adapei42.fr

if [ -f "${CERT_DIR}/cert.pem" ] && [ -f "${CERT_DIR}/key.pem" ]; then
  cp "${APP_DIR}/deploy/apache/formation.adapei42.fr-ssl.conf" /etc/apache2/sites-available/
  a2ensite formation.adapei42.fr-ssl
  echo "==> Certificat wildcard present : vhost SSL active."
else
  echo "!! Wildcard absent de ${CERT_DIR}/ : vhost SSL NON active."
  echo "!! Deposez cert.pem/key.pem/chain.pem (wildcard *.adapei42.fr) puis :"
  echo "!!   sudo a2ensite formation.adapei42.fr-ssl && sudo systemctl reload apache2"
fi

apache2ctl configtest
systemctl reload apache2
echo "==> Installation terminee. Deployez le code : ./deploy/deploy.sh s-ordo"
