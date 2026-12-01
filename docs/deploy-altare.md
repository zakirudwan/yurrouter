# Deploy YurRouter ke VPS Altare (muse-vps)

Panduan deploy Fase 10. Target: VPS Altare **muse-vps** — Stockholm
(se-sto07), Ubuntu 26.04, 1,25 vCPU / 4 GiB RAM / 40 GiB disk, Always Free.
Repo: `zakirudwan/yurrouter`, branch **`rebuild`**.

> **Status jujur (1 Des 2026):** paket deploy di repo ini (Caddyfile,
> systemd unit, `install.sh`, `update.sh`, gate mode publik) sudah ditulis
> + diuji lokal di VM Muse, TAPI **deploy live ke VPS belum bisa dilakukan
> dari VM Muse**: SSH dari VM ke `172.31.29.148:26609` **diblokir** — TCP
> langsung ditolak sandbox ("Operation not permitted", IP privat) dan
> CONNECT lewat egress proxy langsung ditutup proxy. Password root hanya
> ada di Secure Vault (tidak bisa dibaca balik) dan tidak ada SSH key
> untuk Altare di VM. Jadi instalasi pertama HARUS dijalankan pemilik
> (atau agen dengan akses konsol) lewat **konsol web Altare** —
> https://console.altare.gg/server/62872ec3-d70b-4e3b-aee7-62e46e2659d7 —
> mengikuti §Instalasi di bawah. Setelah instalasi pertama jalan,
> update berikutnya tetap lewat konsol (atau SSH dari mesin yang memang
> bisa menjangkau VPS).

## Arsitektur deploy

```
Internet
   │  https://router.yurxz.my.id:26085/v1/*   (TLS, hanya API LLM)
   ▼
Caddy :26085 (TLS berhenti di sini, DNS-01 Cloudflare)
   │  hanya /v1/*, /v1beta/*, /api/v1/*, /codex/*, /responses/*,
   │  /api/health, /api/version  — sisanya 404 DI EDGE
   │  header x-yur-public: 1 (nilai kiriman klien dihapus dulu)
   ▼
YurRouter 127.0.0.1:20129 (YUR_PUBLIC_MODE=1, loopback saja)
   │  DATA_DIR=/var/lib/yurrouter (di luar direktori rilis)
   │
   └─► Admin: SSH tunnel ke 127.0.0.1:20129 (tanpa header) + auth JWT
       ssh -L 20129:127.0.0.1:20129 root@172.31.29.148 -p 26609
       lalu buka http://127.0.0.1:20129/dashboard
```

* **Satu proses, dua jalur masuk.** Jalur publik tidak pernah melihat
  dashboard — bukan sekadar label: Caddy memblokir di edge DAN middleware
  aplikasi (`YUR_PUBLIC_MODE=1`, `src/dashboardGuard.js` +
  `src/proxy.js`) menjawab 404 untuk request bertanda header yang bukan
  jalur API publik. Request tanpa tanda header = admin loopback/SSH
  tunnel, perilaku normal (dashboard butuh login JWT).
* **Deploy atomik.** Rilis tinggal di `/opt/yurrouter/releases/<tanggal>-<sha>/`,
  symlink `/opt/yurrouter/current` menunjuk rilis aktif, DATA_DIR di luar
  rilis. Update = rilis baru + flip symlink + restart; rollback = flip
  symlink balik + restart. Tiga rilis terakhir disimpan.
* **Sumber daya.** VPS 1,25 vCPU / 4 GiB: heap Node dibatasi 1536 MB
  (`NODE_OPTIONS` di unit), log ke journald dengan retensi 500 MB
  (atur `SystemMaxUse=500M` di `/etc/systemd/journald.conf`).
* **Fresh install, bukan migrasi.** Deploy memakai DATA_DIR kosong;
  koneksi provider + API key dibuat pemilik dari dashboard. TIDAK ada
  data tes berisi kredensial yang dipindah dari VM. (Alasan + cara
  migrasi bila suatu hari dibutuhkan: §Backup & migrasi.)

## Prasyarat

* VPS muse-vps Running (konsol Altare).
* Domain `router.yurxz.my.id` — record **A DNS-only (grey cloud)**
  ke `172.31.29.148`. WAJIB DNS-only: edge Cloudflare tidak bisa
  menjangkau IP privat Altare, jadi mode proxied (orange cloud) membuat
  domain tidak bisa diakses sama sekali.
* Token Cloudflare **Edit zone DNS** untuk zona `yurxz.my.id` (untuk
  TLS DNS-01). Dibuat pemilik di dashboard Cloudflare → API Tokens →
  "Edit zone DNS" template, batasi ke zona `yurxz.my.id`.
  Bila belum ada, instalasi tetap bisa jalan dengan sertifikat
  self-signed sementara (lihat §TLS) — tapi labeli jujur.
* **Port 26085 dari internet BELUM terverifikasi.** Alokasi ekstra 26085
  dibeli 28 Nov 2026, tapi belum pernah dibuktikan dari luar bahwa
  `172.31.29.148:26085` tembus. Verifikasi pertama setelah install
  adalah §Verifikasi dari jaringan luar — bila tidak tembus, baca
  §Troubleshooting (kemungkinan: alokasi hanya untuk SSH, atau mapping
  port internal bukan 26085).

## Instalasi pertama (di konsol VPS, sebagai root)

```bash
apt-get update && apt-get install -y curl git ca-certificates
git clone --branch rebuild --depth 1 \
  https://github.com/zakirudwan/yurrouter.git /tmp/yurrouter-install
bash /tmp/yurrouter-install/deploy/altare/install.sh
```

Yang dilakukan `install.sh` (idempotent, aman dijalankan ulang):

1. Node.js 24 (NodeSource) bila belum ada / < 20.18.1 (syarat `engines`
   di `package.json`).
2. Caddy + plugin DNS Cloudflare (binary resmi caddyserver.com).
   Unit `caddy.service` + user `caddy`.
3. User sistem `yurrouter`, `DATA_DIR=/var/lib/yurrouter` (mode 700),
   `/etc/yurrouter/env` (mode 600, opsional).
4. Clone branch `rebuild` ke rilis baru, `npm ci --ignore-scripts`
   (hindari postinstall tak terverifikasi, mitigasi O5 Fase 1),
   `npm run build`, `node scripts/copy-standalone-assets.mjs`
   (`postbuild` tidak jalan otomatis — catatan Fase 0-9).
5. Symlink `/opt/yurrouter/current`, unit `yurrouter.service`,
   `systemctl enable` + start kedua service.
6. Caddyfile: **DNS-01** bila `/etc/caddy/cloudflare.env` berisi
   `CLOUDFLARE_API_TOKEN`, **self-signed** bila belum. `caddy validate`
   sebelum reload — Caddyfile salah tidak akan mematikan service lama.
7. Verifikasi lokal: `systemctl is-active` kedua service +
   `curl http://127.0.0.1:20129/api/health` → `{"ok":true}`.

## Sesudah install (pemilik)

1. **DNS.** Buat record A DNS-only `router.yurxz.my.id` →
   `172.31.29.148` (Cloudflare, grey cloud).
2. **Token TLS.** Bila instalasi memakai self-signed, buat token
   Cloudflare "Edit zone DNS" lalu:
   ```bash
   printf 'CLOUDFLARE_API_TOKEN=<token>\n' > /etc/caddy/cloudflare.env
   chmod 600 /etc/caddy/cloudflare.env
   bash /tmp/yurrouter-install/deploy/altare/install.sh   # ganti Caddyfile + reload
   ```
   Token HANYA ditulis ke file itu di server — jangan pernah dikirim
   lewat chat / disimpan di repo.
3. **Ganti password dashboard.** Password awal instalasi fresh adalah
   default `123456` (atau `INITIAL_PASSWORD` bila di-set di
   `/etc/yurrouter/env`). Login dari mesin lokal lewat SSH tunnel
   (lihat §Admin) dan ganti password dari dashboard — JANGAN pakai
   default di server publik. Catatan keamanan Fase 9: JWT secret acak
   dibuat otomatis di DATA_DIR; password default yang dibiarkan adalah
   celah kelas CVE-2026-56679.
4. **Buat API key** dari dashboard (Settings → API Keys), satu key per
   klien. Key inilah yang dipakai klien di header
   `Authorization: Bearer <key>` ke `/v1/*`.
5. **Tambah koneksi provider** dari dashboard (API key / OAuth provider
   masing-masing). Kredensial tersimpan terenkripsi per koneksi (Fase 9,
   AES-256-GCM + master secret di DATA_DIR).

## TLS

| Opsi | Cara | Status |
|---|---|---|
| **DNS-01 Cloudflare (dipakai)** | Caddy + plugin `caddy-dns/cloudflare`, `tls { dns cloudflare {env.CLOUDFLARE_API_TOKEN} }` untuk `router.yurxz.my.id:26085` | Sertifikat publik valid (Let's Encrypt), tanpa perlu port 80/443 inbound. |
| Self-signed (fallback) | `Caddyfile.selfsigned`, `tls internal` | Terenkripsi tapi **TIDAK dipercaya klien** (peringatan sertifikat / butuh `--insecure`). Jangan pernah disebut "TLS valid". Segera ganti ke DNS-01. |

Kenapa bukan HTTP-01 / TLS-ALPN: Altare tidak memberi port 80/443
(publik hanya 26085) — challenge HTTP tidak mungkin. Kenapa bukan
TLS di aplikasi (Next.js): standalone Next tidak melayani TLS sendiri;
Caddy adalah tempat yang benar untuk terminasi TLS.

## Pemisahan dashboard (bukti + cara verifikasi)

Yang ditegakkan (bukan label):

1. **Caddy** (`deploy/altare/Caddyfile`): `@public path` hanya
   `/v1`, `/v1beta`, `/api/v1`, `/api/v1beta`, `/codex`, `/responses`,
   `/api/health`, `/api/version`. Selain itu → `respond 404` di edge,
   tidak pernah sampai ke aplikasi.
2. **Aplikasi** (`YUR_PUBLIC_MODE=1`): middleware
   (`src/dashboardGuard.js` + lapis kedua di `src/proxy.js`, sebelum
   cabang mimo login) — request bertanda `x-yur-public: 1` yang bukan
   jalur di atas → `404 {"error":"Not found"}`. `/v1/*` tetap butuh
   API key (401 tanpa key — auth tidak dilonggarkan).
3. **Admin** hanya lewat loopback: aplikasi bind `127.0.0.1:20129`;
   dashboard dicapai lewat SSH tunnel + login JWT biasa.

Verifikasi dari jaringan luar (setelah DNS + TLS beres):

```bash
# Tanpa key -> 401 (API hidup, auth jalan):
curl -i https://router.yurxz.my.id:26085/v1/models
# Dengan key -> 200 (daftar model):
curl -s https://router.yurxz.my.id:26085/v1/models \
  -H "Authorization: Bearer <API-KEY>" | head -c 300
# Dashboard TIDAK terekspos di jalur publik -> 404 semua:
for p in / /login /dashboard /dashboard/chat /api/settings /api/keys /api/auth/login; do
  echo -n "$p -> "; curl -s -o /dev/null -w "%{http_code}\n" "https://router.yurxz.my.id:26085$p"
done
# Health + version BOLEH lewat (sengaja, untuk monitoring + cek update):
curl -s https://router.yurxz.my.id:26085/api/health    # {"ok":true}
curl -s https://router.yurxz.my.id:26085/api/version
```

Verifikasi yang SUDAH dilakukan di VM Muse (1 Des 2026, server tes
port 20130, DATA_DIR fresh, `YUR_PUBLIC_MODE=1` — Caddy disimulasikan
dengan header `x-yur-public: 1` via curl; Caddy asli belum teruji
karena VPS belum terjangkau): matriks lengkap di atas lolos — /dashboard,
/login, /, /api/settings, /api/keys, /api/auth/login → 404 dengan
header, → redirect login tanpa header (jalur admin utuh); /v1/models
tanpa key → 401, dengan key tes → 200; /api/health + /api/version →
200. Unit test: `tests/unit/yur-public-mode.test.js` 10/10, tetangga
`dashboard-guard` 24/24 + `local-request-peer-trust` 20/20.

Catatan: jalur `/_next/static`, `/_next/image`, `favicon.ico` tidak
melewati middleware Next (matcher) — di jalur publik merekalah yang
DIANDALKAN pada Caddy untuk memblokir. Jangan jalankan aplikasi tanpa
Caddy di depan di server publik.

## Admin lewat SSH tunnel

```bash
ssh -L 20129:127.0.0.1:20129 root@172.31.29.148 -p 26609
# di browser lokal: http://127.0.0.1:20129/dashboard  (login seperti biasa)
```

## Update (git pull + rebuild + restart)

Jalankan di konsol VPS sebagai root (atau SSH dari mesin yang bisa
menjangkau VPS):

```bash
bash /opt/yurrouter/current/deploy/altare/update.sh
```

Alur: clone HEAD `rebuild` terbaru ke rilis baru → `npm ci
--ignore-scripts` → build → copy-standalone-assets → flip symlink
`/opt/yurrouter/current` → `systemctl restart yurrouter` → verifikasi
`/api/health` 200 + service active. Build gagal = rilis aktif tidak
tersentuh (skrip berhenti sebelum flip symlink). Tiga rilis terakhir
disimpan.

**Rollback:**

```bash
ls -dt /opt/yurrouter/releases/*/      # lihat rilis lama
ln -sfn /opt/yurrouter/releases/<rilis-lama> /opt/yurrouter/current
systemctl restart yurrouter
curl -fsS http://127.0.0.1:20129/api/health
```

**Bukti update path:** secara lokal di VM, rebuild + restart sudah
terbukti memungut kode baru (server tes 20130: gate mode publik hanya
muncul setelah build ulang + restart). Update path DI VPS sendiri
belum sempat dibuktikan (butuh akses VPS) — jalankan `update.sh`
sekali setelah instalasi pertama dan catat hasilnya.

## Backup & migrasi DATA_DIR

DATA_DIR: `/var/lib/yurrouter`. Isi yang penting:

* `*.db` / `*.sqlite` — database (koneksi, key, combo, katalog, log).
* **`yur-master-secret`** (mode 0600) — master secret Fase 9.
  **Dibuat otomatis saat koneksi provider pertama disimpan, BUKAN saat
  instalasi pertama** (terbukti live 1 Des 2026: DATA_DIR fresh tanpa
  koneksi → `GET /api/yur/security` melaporkan `masterSecret.exists:
  false`; berkas muncul begitu ada koneksi berkredensial). **TANPA
  berkas ini, kredensial provider terenkripsi TIDAK BISA dibuka lagi**
  (Q-F9-4). WAJIB ikut di setiap backup/migrasi begitu ia ada. Bila
  `YUR_MASTER_SECRET` di-set lewat env (`/etc/yurrouter/env`), yang
  berlaku adalah env — catat dari mana secret berasal.
* `jwt-secret` — secret sesi dashboard (dibuat otomatis di DATA_DIR).

**Backup (saat service jalan, SQLite — jangan copy file mentah saat
ditulis; pakai online backup API):**

```bash
systemctl stop yurrouter
cp -a /var/lib/yurrouter /root/backup-yurrouter-$(date -u +%Y%m%d)
# ATAU tanpa stop, via sqlite3 (bila sqlite3 terpasang):
#   sqlite3 /var/lib/yurrouter/<nama-db>.db ".backup /root/backup.db"
#   + cp -a /var/lib/yurrouter/yur-master-secret /root/backup-.../
systemctl start yurrouter
# Verifikasi: ls -l /root/backup-.../ | grep -E "yur-master-secret|\.db"
```

**Migrasi ke server lain:** pindahkan SELURUH isi DATA_DIR (termasuk
`yur-master-secret`) + `YUR_MASTER_SECRET` bila via env, lalu start
service di tempat baru. Jangan pernah memindahkan DB tanpa
`yur-master-secret` — koneksi akan gagal dekripsi (fail-closed per
koneksi, koneksi lain tetap jalan, tapi kredensial yang hilang itu
tidak bisa dipulihkan — harus dihubungkan ulang).

**Keputusan Fase 10: fresh install.** Deploy Altare memakai DATA_DIR
kosong; tidak ada data tes dari VM yang dipindah. Koneksi + key dibuat
pemilik dari dashboard.

## Operasional harian

```bash
systemctl status yurrouter caddy --no-pager
journalctl -u yurrouter -n 100 --no-pager        # log aplikasi
journalctl -u caddy -n 100 --no-pager            # log Caddy
curl -fsS http://127.0.0.1:20129/api/health      # {"ok":true}
curl -fsS http://127.0.0.1:20129/api/version
```

* **VM/VPS restart:** kedua service `enable`d — naik sendiri saat boot.
  `Restart=always` bila proses mati.
* **Log membengkak:** journald `SystemMaxUse=500M`; jangan simpan isi
  prompt di log (Claude review §deploy).
* **Zona waktu:** VPS UTC; reset kuota provider mengikuti zona waktu
  mereka — semua timestamp router disimpan UTC.

## Troubleshooting

| Gejala | Kemungkinan + langkah |
|---|---|
| `https://router.yurxz.my.id:26085/v1/models` tidak connect dari luar | (1) Cek DNS: `dig router.yurxz.my.id` harus jawab `172.31.29.148`. (2) Cek dari VPS: `ss -ltnp \| grep 26085` (Caddy listen?) + `curl -k https://127.0.0.1:26085/api/health` — bila dari VPS bisa tapi dari luar tidak, **mapping port 26085 belum/tidak tembus** (temuan yang belum terverifikasi sejak awal). Alternatif: SSH port forwarding (`ssh -L 26085:127.0.0.1:20129 ...` — pemakaian sendiri) atau tunnel (Pinggy/Cloudflare Tunnel dari VPS — butuh agen di VPS). Laporkan ke koordinator bila ini terjadi. |
| Caddy gagal dapat sertifikat | `journalctl -u caddy` — biasanya token Cloudflare salah / tidak punya izin Edit zone DNS, atau record A belum DNS-only. Periksa isi `/etc/caddy/cloudflare.env` (jangan dicetak ke chat). Sementara: fallback self-signed (`Caddyfile.selfsigned`) + labeli jujur. |
| `yurrouter.service` tidak aktif | `journalctl -u yurrouter -n 100` — biasanya build gagal (cek log build di rilis) atau DATA_DIR tidak writable (`chown yurrouter:yurrouter /var/lib/yurrouter; chmod 700`). |
| Chat 401 dari klien | Key salah / restricted dengan allow-list kosong (lihat Q23 progress: Default Key restricted + allow-list kosong → `/v1/models` []). Buat key baru unrestricted dari dashboard. |
| Koneksi provider gagal dekripsi | `yur-master-secret` hilang/beda (Q-F9-4) atau `YUR_MASTER_SECRET` env berubah. Pulihkan dari backup; bila tidak ada backup, hubungkan ulang provider dari dashboard. |
| SSH dari VM Muse ke VPS ditolak | Diketahui + diharapkan: sandbox VM memblokir IP privat, egress proxy menutup CONNECT. Bukan bug deploy — pakai konsol web Altare atau SSH dari mesin lain (HP/laptop pemilik). |
| Dashboard bisa diakses dari jalur publik | DARURAT: cek (1) Caddyfile yang aktif benar `Caddyfile` (bukan hasil edit manual), (2) `YUR_PUBLIC_MODE=1` di unit (`systemctl cat yurrouter`), (3) aplikasi sudah restart setelah perubahan. Bila masih bocor, stop Caddy sementara (`systemctl stop caddy`) dan laporkan. |

## Pertanyaan terbuka (Fase 10)

* **Q-F10-1 — Akses VPS dari VM Muse: BLOKIR.** SSH langsung
  "Operation not permitted", via egress proxy CONNECT ditutup. Password
  root hanya di Vault (tidak bisa dibaca balik), tidak ada SSH key
  Altare di VM. Opsi ke depan: (a) instalasi tetap lewat konsol web
  Altare (jalur yang didokumentasikan di sini); (b) pemilik menambahkan
  SSH key VM (`~/.ssh/id_ed25519.pub`) ke `authorized_keys` VPS lewat
  konsol — setelah itu SSH dari VM mungkin tetap keblokir di sisi
  jaringan (bukan auth), jadi opsi ini belum tentu menyelesaikan;
  (c) Tailscale di VPS — alamat privat tim VPS `100.80.93.152` ada di
  rentang CGNAT `100.64.0.0/10`, tapi belum dibuktikan apakah VPS itu
  anggota tailnet user; bila ya, SSH lewat tunnel proxy Tailscale bisa
  jadi jalur (tetap butuh password/key — lihat butir auth).
* **Q-F10-2 — Port 26085 dari internet belum terverifikasi.** Alokasi
  ada, mapping 26085→26085 diasumsikan dari formulir Altare (tidak ada
  kolom port internal). Verifikasi pertama dari jaringan luar adalah
  langkah paling penting setelah install.
* **Q-F10-3 — TLS DNS-01 belum teruji live.** Caddy + plugin
  Cloudflare + token adalah jalur yang benar di atas kertas, tapi belum
  pernah dijalankan di VPS ini. Bila gagal, fallback self-signed
  terdokumentasi — labeli jujur, jangan klaim valid.
* **Q-F10-4 — Update path + chat e2e lewat endpoint publik belum
  terbukti live.** Butuh VPS jalan + upstream yang merespons. Chat e2e
  lokal lewat server tes memakai stub upstream (Fase 7/8) — bukan
  provider asli dari jaringan VPS.
* **Q-F10-5 — `ProtectSystem=strict` di unit sengaja TIDAK dipakai.**
  Next `next start` masih bisa menulis cache di bawah direktori rilis;
  menguncinya butuh uji live. Hardening systemd lanjutan ditunda
  sampai ada akses VPS.
* **Q-F10-6 — User service `yurrouter` vs root.** Deploy memakai user
  khusus `yurrouter` (bukan root) untuk proses aplikasi. Caddy jalan
  sebagai user `caddy` dengan `CAP_NET_BIND_SERVICE` (butuh bind
  :26085 — di atas 1024, sebenarnya tidak butuh capability itu; dibiarkan
  mengikuti pola unit resmi Caddy).
