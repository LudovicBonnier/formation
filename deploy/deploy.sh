#!/usr/bin/env bash
# ============================================================================
# Deploiement du CODE de l'application formation sur S-ORDO
# Usage : ./deploy/deploy.sh [s-ordo]     (prealable : install-server.sh)
# ============================================================================
set -euo pipefail

SRV="${1:-s-ordo}"
APP_DIR="/opt/formation-app"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo "==> Synchronisation du code vers ${SRV}:${APP_DIR}"
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude 'web/node_modules' \
  --exclude '.git' \
  --exclude '.env' \
  --exclude 'web/data' \
  --exclude 'web/.env' \
  "${REPO_DIR}/" "${SRV}:${APP_DIR}/"

echo "==> Dependances + redemarrage du service"
ssh "${SRV}" "sudo mkdir -p ${APP_DIR}/web/data && cd ${APP_DIR}/web && sudo npm ci --omit=dev && sudo chown -R www-data:www-data ${APP_DIR}/web && sudo systemctl restart formation-app && sleep 1 && sudo systemctl is-active formation-app && curl -s http://127.0.0.1:3000/healthz"

echo "==> OK. Verifier https://formation.adapei42.fr/healthz"
