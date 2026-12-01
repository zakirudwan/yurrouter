#!/usr/bin/env bash
# YurRouter — instalasi pertama di VPS Altare (muse-vps).
#
# CARA PAKAI (dibaca dulu, jangan asal jalan):
#   Dijalankan SEKALI sebagai root DI DALAM VPS, lewat konsol web Altare
#   (https://console.altare.gg/server/62872ec3-d70b-4e3b-aee7-62e46e2659d7).
#   SSH dari VM Muse ke VPS ini TIDAK BISA (sandbox VM memblokir IP privat
#   + egress proxy menutup CONNECT) — jadi instalasi dilakukan dari konsol.
#
#   1. Di konsol VPS (sebagai root), unduh file ini + repo:
#        apt-get update && apt-get install -y curl git ca-certificates
#        git clone --branch rebuild --depth 1 \
#          https://github.com/zakirudwan/yurrouter.git /tmp/yurrouter-install
#        bash /tmp/yurrouter-install/deploy/altare/install.sh
#   2. Skrip ini: pasang Node 24 + Caddy (dengan plugin DNS Cloudflare),
#      clone repo ke /opt/yurrouter/releases/<tanggal>-<sha>, build, pasang
#      systemd unit + Caddyfile, lalu nyalakan kedua service.
#   3. SESUDAH skrip selesai, pemilik masih harus (lihat
#      docs/deploy-altare.md §Sesudah install):
#        a. Buat record A DNS-only router.yurxz.my.id -> 172.31.29.148
#           (di Cloudflare, grey cloud — BUKAN proxied).
#        b. Buat token Cloudflare "Edit zone DNS" untuk yurxz.my.id, tulis
#           ke /etc/caddy/cloudflare.env, lalu jalankan install.sh LAGI
#           (idempotent: ia akan mengganti Caddyfile self-signed dengan
#           Caddyfile DNS-01 + reload Caddy). Sampai langkah ini selesai,
#           endpoint memakai sertifikat self-signed (labeli jujur!).
#        c. Ganti password dashboard default (123456) dari mesin lokal
#           lewat SSH tunnel, lalu buat API key dari dashboard.
#        d. Verifikasi dari jaringan LUAR (HP, data seluler):
#           curl -i https://router.yurxz.my.id:26085/v1/models
#           (tanpa key -> 401; itu BUKTI port 26085 tembus + TLS jalan).
#
# Skrip ini idempotent: aman dijalankan ulang (langkah yang sudah selesai
# dilewati). TIDAK PERNAH mencetak rahasia apa pun ke log.
set -euo pipefail

REPO_URL="https://github.com/zakirudwan/yurrouter.git"
BRANCH="rebuild"
APP_USER="yurrouter"
INSTALL_ROOT="/opt/yurrouter"
DATA_DIR="/var/lib/yurrouter"
NODE_MAJOR="24"

log() { printf '[install] %s\n' "$*"; }
die() { printf '[install] GALAT: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || die "jalankan sebagai root (di konsol VPS)."
command -v curl >/dev/null || die "curl belum ada: apt-get install -y curl git ca-certificates"
command -v git >/dev/null || die "git belum ada: apt-get install -y curl git ca-certificates"

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64)  CADDY_ARCH="amd64" ;;
  aarch64) CADDY_ARCH="arm64" ;;
  *) die "arsitektur tidak dikenal: $ARCH (hanya amd64/arm64)" ;;
esac

# ── 1. Node.js 24 ────────────────────────────────────────────────────────
if command -v node >/dev/null && [ "$(node --version | cut -d. -f1 | tr -d v)" -ge 20 ]; then
  log "node sudah ada: $(node --version)"
else
  log "memasang Node.js $NODE_MAJOR (NodeSource)..."
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" -o /tmp/nodesetup.sh
  bash /tmp/nodesetup.sh
  apt-get install -y nodejs
  log "node terpasang: $(node --version)"
fi
NODE_BIN="$(command -v node)"
[ -n "$NODE_BIN" ] || die "node tidak ditemukan setelah instalasi."

# ── 2. Caddy + plugin DNS Cloudflare ─────────────────────────────────────
# Binary resmi dari caddyserver.com yang sudah berisi plugin
# github.com/caddy-dns/cloudflare (dibutuhkan untuk DNS-01 — tanpa plugin
# ini Caddy tidak bisa mendapatkan sertifikat tanpa port 80/443).
if command -v caddy >/dev/null && caddy list-modules 2>/dev/null | grep -q "dns.providers.cloudflare"; then
  log "caddy + plugin cloudflare sudah ada: $(caddy version)"
else
  log "mengunduh Caddy (dengan plugin DNS Cloudflare)..."
  CADDY_URL="https://caddyserver.com/api/download?os=linux&arch=${CADDY_ARCH}&p=github.com%2Fcaddy-dns%2Fcloudflare"
  curl -fsSL "$CADDY_URL" -o /tmp/caddy
  chmod +x /tmp/caddy
  mv /tmp/caddy /usr/local/bin/caddy
  /usr/local/bin/caddy version
  /usr/local/bin/caddy list-modules | grep -q "dns.providers.cloudflare" \
    || die "plugin DNS Cloudflare tidak ada di binary Caddy yang diunduh."
  # User + grup khusus Caddy (pola instalasi resmi).
  id -u caddy >/dev/null 2>&1 || useradd --system --home /var/lib/caddy \
    --shell /usr/sbin/nologin caddy
  mkdir -p /etc/caddy /var/lib/caddy /var/log/caddy
  chown -R caddy:caddy /var/lib/caddy /var/log/caddy
  chmod 755 /etc/caddy
  # Unit caddy standar (menjalankan `caddy run --config /etc/caddy/Caddyfile`).
  cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
Description=Caddy web server (YurRouter public TLS :26085)
Documentation=https://caddyserver.com/docs/
After=network-online.target
Wants=network-online.target

[Service]
Type=notify
User=caddy
Group=caddy
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --force
TimeoutStopSec=5s
LimitNOFILE=1048576
PrivateTmp=true
ProtectSystem=full
AmbientCapabilities=CAP_NET_BIND_SERVICE
# Token Cloudflare untuk DNS-01 (dibuat pemilik, lihat panduan).
EnvironmentFile=-/etc/caddy/cloudflare.env

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  log "caddy terpasang."
fi

# ── 3. User aplikasi + direktori ─────────────────────────────────────────
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" \
  --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$INSTALL_ROOT/releases" "$DATA_DIR" /etc/yurrouter
chown "$APP_USER:$APP_USER" "$DATA_DIR"
chmod 700 "$DATA_DIR"
chown -R "$APP_USER:$APP_USER" "$INSTALL_ROOT"
[ -f /etc/yurrouter/env ] || { touch /etc/yurrouter/env; chmod 600 /etc/yurrouter/env; }

# ── 4. Rilis: clone branch rebuild → build ───────────────────────────────
HEAD_SHA="$(git ls-remote "$REPO_URL" "refs/heads/$BRANCH" | awk '{print $1}')"
[ -n "$HEAD_SHA" ] || die "tidak bisa membaca HEAD branch $BRANCH dari $REPO_URL"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
RELEASE="$INSTALL_ROOT/releases/${STAMP}-${HEAD_SHA:0:12}"
if [ -L "$INSTALL_ROOT/current" ] && [ "$(readlink "$INSTALL_ROOT/current")" = "$RELEASE" ]; then
  log "rilis $RELEASE sudah aktif — lewati build."
else
  log "clone branch $BRANCH ($HEAD_SHA) ke $RELEASE ..."
  sudo -u "$APP_USER" git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$RELEASE"
  cd "$RELEASE"
  log "npm ci (567 paket, ~3 menit)..."
  sudo -u "$APP_USER" npm ci --ignore-scripts
  log "build..."
  sudo -u "$APP_USER" npm run build
  sudo -u "$APP_USER" node scripts/copy-standalone-assets.mjs
  chown -R "$APP_USER:$APP_USER" "$RELEASE"
  ln -sfn "$RELEASE" "$INSTALL_ROOT/current"
  log "rilis aktif: $RELEASE"
fi

# ── 5. systemd unit aplikasi ─────────────────────────────────────────────
sed "s|__NODE_BIN__|$NODE_BIN|" \
  "$INSTALL_ROOT/current/deploy/altare/yurrouter.service" \
  > /etc/systemd/system/yurrouter.service
systemctl daemon-reload
systemctl enable yurrouter.service >/dev/null

# ── 6. Caddyfile: DNS-01 bila token ada, self-signed bila belum ──────────
CLOUDFLARE_ENV="/etc/caddy/cloudflare.env"
TOKEN_PRESENT=0
if [ -f "$CLOUDFLARE_ENV" ] && grep -q "^CLOUDFLARE_API_TOKEN=.\+" "$CLOUDFLARE_ENV" 2>/dev/null; then
  TOKEN_PRESENT=1
fi
if [ "$TOKEN_PRESENT" = "1" ]; then
  cp "$INSTALL_ROOT/current/deploy/altare/Caddyfile" /etc/caddy/Caddyfile
  log "Caddyfile DNS-01 (Cloudflare) dipasang — sertifikat publik."
else
  cp "$INSTALL_ROOT/current/deploy/altare/Caddyfile.selfsigned" /etc/caddy/Caddyfile
  log "PERHATIAN: token Cloudflare belum ada — Caddyfile SELF-SIGNED dipasang."
  log "Endpoint akan terenkripsi tapi sertifikat TIDAK dipercaya klien."
  log "Buat token + tulis ke $CLOUDFLARE_ENV lalu jalankan skrip ini lagi."
fi
chown caddy:caddy /etc/caddy/Caddyfile
chmod 644 /etc/caddy/Caddyfile
/usr/local/bin/caddy validate --config /etc/caddy/Caddyfile \
  || die "Caddyfile tidak valid — periksa di atas."
systemctl enable caddy.service >/dev/null

# ── 7. Nyalakan + verifikasi lokal ────────────────────────────────────────
systemctl restart yurrouter.service
systemctl restart caddy.service
sleep 5
systemctl is-active --quiet yurrouter.service \
  || { systemctl status yurrouter.service --no-pager; die "yurrouter.service tidak aktif."; }
systemctl is-active --quiet caddy.service \
  || { systemctl status caddy.service --no-pager; die "caddy.service tidak aktif."; }
for i in 1 2 3 4 5 6; do
  if curl -fsS "http://127.0.0.1:20129/api/health" >/dev/null 2>&1; then
    log "health lokal OK: http://127.0.0.1:20129/api/health"
    break
  fi
  [ "$i" = "6" ] && die "api/health tidak menjawab setelah 30 dtk — cek journalctl -u yurrouter."
  sleep 5
done

echo
log "SELESAI. Ringkasan:"
log "  rilis aktif : $(readlink "$INSTALL_ROOT/current")"
log "  DATA_DIR    : $DATA_DIR (termasuk yur-master-secret — ikut di-backup!)"
log "  app         : http://127.0.0.1:20129 (loopback saja, YUR_PUBLIC_MODE=1)"
log "  publik      : https://router.yurxz.my.id:26085/v1 (via Caddy)"
if [ "$TOKEN_PRESENT" = "0" ]; then
  log "  TLS         : SELF-SIGNED (sementara) — pasang token Cloudflare lalu jalankan lagi skrip ini."
else
  log "  TLS         : DNS-01 Cloudflare (sertifikat publik)."
fi
log "Langkah pemilik berikutnya ada di docs/deploy-altare.md §Sesudah install"
log "(DNS A record, ganti password dashboard 123456, buat API key, verifikasi dari jaringan luar)."
