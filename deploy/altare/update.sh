#!/usr/bin/env bash
# YurRouter — update ke HEAD branch rebuild terbaru (deploy atomik).
#
# CARA PAKAI: jalankan sebagai root DI DALAM VPS (konsol web Altare).
#   bash /opt/yurrouter/current/deploy/altare/update.sh
#
# Alur: clone HEAD terbaru ke direktori rilis baru -> npm ci -> build ->
# flip symlink /opt/yurrouter/current -> restart service -> verifikasi
# /api/health + systemd active. Rilis lama tetap di disk (3 terakhir)
# untuk rollback: flip symlink balik + restart (lihat panduan).
# Build yang GAGAL tidak pernah menyentuh rilis aktif (set -e berhenti
# sebelum flip symlink). TIDAK PERNAH mencetak rahasia.
set -euo pipefail

REPO_URL="https://github.com/zakirudwan/yurrouter.git"
BRANCH="rebuild"
APP_USER="yurrouter"
INSTALL_ROOT="/opt/yurrouter"
DATA_DIR="/var/lib/yurrouter"
KEEP_RELEASES=3

log() { printf '[update] %s\n' "$*"; }
die() { printf '[update] GALAT: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || die "jalankan sebagai root (di konsol VPS)."
[ -L "$INSTALL_ROOT/current" ] || die "$INSTALL_ROOT/current bukan symlink — instalasi awal belum jalan?"

HEAD_SHA="$(git ls-remote "$REPO_URL" "refs/heads/$BRANCH" | awk '{print $1}')"
[ -n "$HEAD_SHA" ] || die "tidak bisa membaca HEAD branch $BRANCH."
CURRENT="$(readlink "$INSTALL_ROOT/current")"
if [ "$CURRENT" = "$INSTALL_ROOT/releases/"* ] && [ "${CURRENT##*-}" = "${HEAD_SHA:0:12}" ]; then
  log "sudah di HEAD terbaru ($HEAD_SHA) — tidak ada yang di-update."
  exit 0
fi

STAMP="$(date -u +%Y%m%d-%H%M%S)"
RELEASE="$INSTALL_ROOT/releases/${STAMP}-${HEAD_SHA:0:12}"
log "rilis baru: $RELEASE (HEAD $HEAD_SHA)"
sudo -u "$APP_USER" git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$RELEASE"
cd "$RELEASE"
log "npm ci..."
sudo -u "$APP_USER" npm ci --ignore-scripts
log "build..."
sudo -u "$APP_USER" npm run build
sudo -u "$APP_USER" node scripts/copy-standalone-assets.mjs
chown -R "$APP_USER:$APP_USER" "$RELEASE"

# Flip symlink atomik + restart. DATA_DIR tidak disentuh (di luar rilis),
# jadi yur-master-secret + DB tetap — kredensial tidak perlu dibuka ulang.
ln -sfn "$RELEASE" "$INSTALL_ROOT/current"
systemctl restart yurrouter.service
sleep 5
systemctl is-active --quiet yurrouter.service \
  || { systemctl status yurrouter.service --no-pager; die "service tidak aktif setelah update — rollback: ln -sfn <rilis-lama> $INSTALL_ROOT/current && systemctl restart yurrouter"; }
for i in 1 2 3 4 5 6; do
  if curl -fsS "http://127.0.0.1:20129/api/health" >/dev/null 2>&1; then
    log "health OK setelah update."
    break
  fi
  [ "$i" = "6" ] && die "api/health tidak menjawab — rollback ke rilis lama (lihat panduan)."
  sleep 5
done
curl -fsS "http://127.0.0.1:20129/api/version" || true
echo

# Prune rilis lama (simpan KEEP_RELEASES terakhir, jangan hapus yang aktif).
# shellcheck disable=SC2012
ls -dt "$INSTALL_ROOT/releases/"*/ 2>/dev/null | tail -n +$((KEEP_RELEASES + 1)) \
  | while read -r old; do
      [ "$old" = "$CURRENT/" ] && continue
      log "hapus rilis lama: $old"
      rm -rf "$old"
    done

log "SELESAI. Rilis aktif: $(readlink "$INSTALL_ROOT/current")"
log "Verifikasi dari luar (ganti bila domain berbeda):"
log "  curl -i https://router.yurxz.my.id:26085/api/version"
