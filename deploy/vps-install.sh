#!/usr/bin/env bash
# RotaMail - 7/24 Ucretsiz VPS Kurulum Betigi (Oracle Cloud Always Free / Google Cloud Always Free / Ubuntu)
# Kullanim: sudo bash deploy/vps-install.sh [opsiyonel-alan-adin.com]
set -euo pipefail

DOMAIN="${1:-}"
APP_DIR="/opt/rotamail"

echo "=== 1/4: Docker ve Caddy kuruluyor ==="
apt-get update -y
apt-get install -y ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https

if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y && apt-get install -y caddy
fi

echo "=== 2/4: RotaMail dosyalari hazirlaniyor ==="
mkdir -p "$APP_DIR"
cp -r . "$APP_DIR/"
mkdir -p "$APP_DIR/data"
chown -R 1000:1000 "$APP_DIR/data"
cd "$APP_DIR"

echo "=== 3/4: Docker ile 7/24 servis baslatiliyor ==="
docker compose up -d --build

echo "=== 4/4: Otomatik HTTPS (PWA icin gerekli) ayarlaniyor ==="
if [ -n "$DOMAIN" ]; then
  cat >/etc/caddy/Caddyfile <<EOF
$DOMAIN {
    reverse_proxy 127.0.0.1:3847
}
EOF
  systemctl restart caddy
  echo "Kurulum tamam! PWA adresin: https://$DOMAIN"
else
  echo "Kurulum tamam! Sunucu 3847 portunda 7/24 calisiyor."
  echo "Alan adin varsa HTTPS ve PWA icin: sudo bash deploy/vps-install.sh mail.alanadin.com"
fi
