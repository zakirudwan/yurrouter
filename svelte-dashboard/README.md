# Dashboard Svelte YurRouter (v2)

Shell SvelteKit (adapter-static, `ssr=false`, `paths.base=/v2`) yang
disajikan Next satu origin di `/v2` oleh `src/app/v2/[[...path]]/route.js`.
Cookie sesi dan fetch `/api/...` sama dengan dashboard lama; dashboard
lama tidak disentuh. Rollback: buka `/v2?ui=legacy` atau tautan
"Dashboard lama" di sidebar/topbar.

## Perintah

```bash
npm --prefix svelte-dashboard install
npm --prefix svelte-dashboard run build   # hasil: svelte-dashboard/build/
npm --prefix svelte-dashboard test        # unit test helper murni
npm --prefix svelte-dashboard run dev     # dev di :5174/v2 (API butuh proxy manual)
```

## Sumber tunggal

- Menu: diimpor langsung dari `../src/shared/navigation.js`
  (lihat `src/lib/nav.js`) — jangan salin daftar menu ke sini.
- Token warna/radius/animasi: dihasilkan `scripts/sync-tokens.mjs`
  dari `../src/app/globals.css` ke `src/lib/tokens.css` setiap
  build/dev. Jangan edit `tokens.css` manual.
- Ikon: SVG per-ikon `@material-symbols/svg-400` (Apache-2.0),
  nama sama dengan ligature Sidebar React.
- Logo/maskot: `/logo-y.svg` dan `/mascot.webp` dari `public/` lama.

## Status

Shell (sidebar grup Utilitas di atas System, chip soft, badge, mode
rapat termasuk drawer HP, lonceng + panel notifikasi
`/api/yur/notifications` setara legacy — badge, poll 60 dtk, gabung
notifikasi lokal, tandai/bersihkan semua — tema gelap sinkron
dengan dashboard lama) + halaman v2 berikut:

- **API Keys** (`/v2/api-keys/`): baca + mutasi penuh lewat API yang
  sama dengan legacy — buat key (POST /api/keys), jeda/lanjutkan dan
  batas akses (PUT /api/keys/:id), hapus dengan konfirmasi
  (DELETE /api/keys/:id), toggle wajib API key (PATCH /api/settings).
  Nama key tidak bisa diubah server (sama seperti legacy); perbaikan
  satu ketukan key terblokir (panel diff, konfirmasi eksplisit) sama
  seperti legacy. Grup/templat/aturan routing per key masih di
  dashboard lama.
- **Usage** (`/v2/usage/`, ringkasan): periode, kartu ringkasan,
  grafik token, model/provider teratas, request terakhir, unduh
  CSV/JSON. Detail per request, batas provider, dan penghematan
  rupiah masih di dashboard lama.
- **Routing** (`/v2/routing/`): konfigurasi aktif + edit dasar
  (ambang, shadow mode, budget, judge, strategi, keyword) lewat PUT
  yang sama, tangga model, log keputusan. Preset/power/label/job
  masih di dashboard lama.
- **Providers** (`/v2/providers/` + detail `?id=`): daftar per
  kategori dari katalog yang sama, cari + filter terhubung; detail
  dasar berisi koneksi tersimpan, tambah kunci API/cookie tab
  Tunggal/Tambah Massal (nama bebas tabrakan, format Cloudflare,
  validasi opsional — disembunyikan untuk kredensial AWS Bedrock),
  impor massal akun Codex/Grok CLI (tempel JSON, Grok CLI juga unggah
  .json), impor otomatis Command Code CLI, aktif/nonaktif, uji
  koneksi, hapus dengan konfirmasi, dan daftar model live per
  koneksi (on-demand). OAuth interaktif, node compatible baru, model
  kustom/alias, dan proxy pool masih di dashboard lama.
- **Endpoint** (`/v2/endpoint/`): alamat API lokal, Cloudflare Tunnel
  dan Tailscale (aktif/matikan), gerbang keamanan, toggle wajib API
  key; API Keys tetap di `/v2/api-keys/`. Instalasi Tailscale dan
  polling reachable masih di dashboard lama.
- **Settings** (`/v2/settings/`, dasar): wajib login, wajib API key,
  strategi fallback/combo + sticky, ganti kata sandi, proxy keluar
  (+uji), keluar. SSO/OIDC/SAML, TOTP, masking PII, webhook, backup,
  dan database masih di dashboard lama.
- **Scan** (`/v2/scan/`): liveness, masking, onboarding, banding
  lintas provider, notifikasi, kesehatan model, karantina, jadwal
  berkala, profil latensi/sampling, referensi, riwayat. Model diisi
  manual (pemilih model legacy belum pindah).
- **Radar** (`/v2/radar/`), **Peringkat Gratis**
  (`/v2/free-rankings/`), **Log Keamanan** (`/v2/security-log/`,
  termasuk kosongkan log): setara halaman legacy-nya.

Halaman lain tetap di dashboard lama sampai fase migrasi berikutnya.
Rollback per halaman: `?ui=legacy`.
