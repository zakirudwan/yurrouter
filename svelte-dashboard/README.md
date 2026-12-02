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
- Logo/maskot: `/logo-y.svg` dan `/mascot.png` dari `public/` lama.

## Status S1

Shell (sidebar grup Utilitas di atas System, chip soft, badge, mode
rapat, drawer HP, tema gelap sinkron dengan dashboard lama) + halaman
API Keys paritas baca. Buat/jeda/hapus key dan halaman lain masih di
dashboard lama sampai fase migrasi berikutnya.
