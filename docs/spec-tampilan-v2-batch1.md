# Spec Tampilan Dashboard v2 — Batch 1 (Ide A+C gabungan)

> Ditulis gentcode (deepseek-v4-pro), Senin 21 Des 2026 malam WIB, branch
> `gentcode/dashboard-look-v2`. Implementasi UI oleh gpt-6.3-astra,
> verifikasi build/screenshot oleh gentcode, review deepseek-reasoner.
> Keputusan user: Ide A+C digabung (konsistensi + kesederhanaan), Ide B
> (kartu lembut/grid rapi) jadi polesan akhir sesudah A+C beres.

## Prinsip (wajib, tidak ditawar)
1. Branding TIDAK diubah: logo Y biru `#2F6BFF` utama, maskot hime
   pink `#FFA8C5` aksen, pastel per menu (token `--yr-menu-*`) apa
   adanya. Dashboard tidak semua biru.
2. Bahasa Indonesia untuk teks baru; nama fitur asli boleh tetap.
3. "Satu halaman = satu tugas": ringkasan status satu baris →
   aksi utama → detail di bawahnya.
4. Warna status WAJIB berlabel teks (legenda), bukan warna doang.
5. `tokens.css` adalah file generated (`scripts/sync-tokens.mjs`) —
   JANGAN diedit. Gaya baru masuk `page.css` memakai token yang ada.
6. Jangan sentuh: alur refresh/add-provider/edit-key (milik Telegram
   orkut), `OAuthModal.js`, `accents.css`, file di luar daftar di bawah.

## Bukti audit yang melandasi
- 360px: lima halaman tanpa scroll horizontal (bukti eval scrollWidth),
  sidebar jadi drawer. Tombol <32px: usage 7, combos 2 (batch lain).
- Kontras token status lolos AA; yang kurang: legenda global + angka
  berwarna tanpa penjelas.

## Batch 1 — komponen bersama + halaman Providers sebagai percontohan

### 1. Komponen baru `svelte-dashboard/src/lib/components/StatusLegend.svelte`
- Props: `let { items = null } = $props();`
- Default items (bila null): 4 entri tone+label bahasa Indonesia:
  - `ok` → "Lolos / aktif"
  - `warn` → "Cooldown / perhatian"
  - `bad` → "Error"
  - `off` (netral) → "Belum diuji"
- Render: satu baris `div.yr-status-legend` berisi per entri
  `span.yr-legend-item` = `span.yr-dot {tone}` + teks label. Kelas dot
  memakai pola `yr-dot` yang sudah ada di page.css (tone ok/warn/bad).
- Tone `off`/`""` → dot abu netral (tanpa kelas tone).

### 2. `svelte-dashboard/src/lib/components/StatCard.svelte` (edit kecil)
- Tambah prop `toneLabel = ""`. Bila `toneLabel` terisi, di samping
  label stat muncul teks kecil `yr-stat-tonelabel` berisi toneLabel
  (contoh: label "koneksi error" + tone "bad" + toneLabel "error").
- Tanpa toneLabel → render persis seperti sekarang (tak ada regresi).

### 3. `svelte-dashboard/src/routes/providers/+page.svelte` (edit)
- Di bawah `PageHeader` (sebelum panel ringkasan), tambah satu baris
  ringkasan status: `yr-summary-strip` berisi pill bertone untuk
  "X terhubung" (ok), "Y error" (bad, hanya bila >0), "Z belum diuji"
  (netral), plus `<StatusLegend />` di sisi kanan baris.
- Ringkasan memakai angka dari `summary` yang sudah dihitung.
- Struktur kartu provider TIDAK diubah (batch 1 murni tambahan baris
  ringkasan + legenda).

### 4. `svelte-dashboard/src/lib/page.css` (edit, tambah di bawah blok status)
- `.yr-status-legend`: flex, wrap, gap 10px, font-size 12px,
  color `var(--color-text-muted)`, align-items center.
- `.yr-legend-item`: flex, gap 6px, align-items center.
- `.yr-summary-strip`: flex, wrap, gap 8px, align-items center,
  justify-content space-between, margin 14px 0 0.
- Dot 8px pakai token `--yr-status-*` (bg/fg) pola `.yr-dot` existing
  (kelas tone di item: `yr-legend-item.ok/.warn/.bad` → color token).
- Media query `max-width: 480px`: `.yr-stat-grid` jadi 2 kolom
  (`repeat(2, minmax(0, 1fr))`) — temuan audit: 4 kartu stat satu
  kolom menghabiskan ±330px layar HP; 2×2 lebih ringkas.

## Batch 2 (audit paritas — perintah user 21 Des 2026)
- **Audit**: halaman detail provider v2 (`routes/providers/detail/+page.svelte`)
  provider CUSTOM (node compatible) vs provider BIASA (registry):
  bandingkan bagian yang dirender, **list pengaturan yang hilang/kurang**
  di custom (bandingkan juga dengan dashboard lama bila perlu).
- **Fix paritas: nol fitur hilang** — bagian yang ada di provider biasa
  harus tersedia untuk custom kecuali memang tidak berlaku (dan kalau
  tidak berlaku, tampil dengan keterangan, bukan hilang diam-diam).
- Bukti: tabel perbandingan sebelum/sesudah di laporan; tes UI tetap.

## Bukti wajib (dilaporkan gentcode)
1. `svelte-dashboard` build hijau.
2. Screenshot sebelum (sudah ada: `v2-providers-1280.png`,
   `v2-providers-360.png`) vs sesudah (1280 + 360).
3. Eval 360px: scrollWidth ≤ 360, tombol kecil tidak bertambah.
4. Commit lokal per batch, tanpa push.
