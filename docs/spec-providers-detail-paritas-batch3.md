# Spec Batch 3 — Paritas Detail Provider v2 (nol fitur hilang)> Ditulis gentcode (deepseek-v4-pro), Senin 21 Des 2026 malam WIB, branch
> `gentcode/dashboard-look-v2`. ACC user: port paritas detail provider v2,
> nol fitur hilang. UI oleh gpt-6.3-astra, verifikasi build/tes gentcode,
> review deepseek-reasoner.

## 1. Tujuan
Halaman detail provider v2 (`svelte-dashboard/src/routes/providers/detail/+page.svelte`)
hari ini cuma punya: Koneksi, Nonaktifkan model, Tambah koneksi (bukti
dump DOM 21 Des 2026: heading identik untuk anthropic dan node custom).
Dashboard lama punya pengaturan lebih banyak. Batch ini memindahkan yang
hilang ke v2 — **untuk semua jenis provider**, plus bagian khusus node
compatible — tanpa menghilangkan fitur apa pun.

## 2. Lingkup yang dikerjakan (grounding API existing, TANPA API baru)

| # | Fitur | API existing (dipakai legacy) | Catatan |
|---|---|---|---|
| P1 | Edit koneksi: nama, prioritas, defaultModel, aktif/nonaktif | `PUT /api/providers/[id]` | BUKAN edit key (milik alur orkut) |
| P2 | Retry delay per provider | `providerStrategies[providerId].retryDelayMs` via `PUT/PATCH /api/settings` (legacy `saveProviderStrategy`) | default "auto" = 2 |
| P3 | Proxy pool assignment koneksi | `GET/POST /api/providers/proxy-assignments`, `GET /api/proxy-pools` | |
| P4 | Auto-ping schedule | `AUTO_PING_SETTINGS_KEYS` via `/api/settings` | hanya bila provider punya key |
| P5 | Tambah model kustom | `POST /api/models/custom` | |
| P6 | Khusus node compatible: sinkron/import daftar model upstream | `POST /api/providers/model-sync` (action sync/import/preview + settings autoFetch/autoSync/autoHideFailed) | bagian "Compatible Models" legacy |
| P7 | Test model / pricing ringkas (bila mudah) | `/api/models/test`, `/api/models/pricing-summary` | opsional, tidak wajib batch ini |

**TIDAK dikerjakan di batch ini (milik Telegram orkut, jangan tabrak):**
edit key koneksi, alur add provider, edit node (nama/prefix/baseUrl/apiType)
via `PUT /api/provider-nodes/[id]`, hapus node. Bila pengaturan P6 butuh
node identity, cukup tampilkan nilai (read-only) tanpa form edit.

**Dilarang**: menyentuh budget-per-key/keyQuota; menampilkan secret; ubah
tokens.css/accents.css; ubah branding.

## 3. File map
- Edit: `svelte-dashboard/src/routes/providers/detail/+page.svelte`
  (panel-panel baru di bawah yang ada; struktur komponen kecil per panel).
- Baru (bila perlu): komponen panel di `svelte-dashboard/src/lib/components/`
  (mis. `ConnectionEditRow.svelte`, `ProviderSettingsPanel.svelte`,
  `CompatibleModelsPanel.svelte`) — hanya jika halaman terlalu besar.
- Edit: `svelte-dashboard/src/lib/api.js` (helper fetch baru bila belum ada).
- CSS: `page.css` (tambah bila butuh, token existing).

## 4. Edge case (wajib dites)
1. Provider tanpa koneksi: panel P1–P3 tampil nonaktif/kosong dengan
   keterangan, tidak error.
2. Proxy pool kosong: dropdown "—" + teks "belum ada pool".
3. Retry delay "auto" vs angka: simpan keduanya tanpa nol tersembunyi.
4. Auto-ping provider tanpa key/settings: baris "tidak berlaku" (bukan
   hilang diam).
5. Node compatible tanpa koneksi: P6 tampil tombol sinkron nonaktif +
   alasan; sync gagal (upstream down) → pesan error di panel, halaman
   tidak crash.
6. Custom model duplikat → pesan dari API ditampilkan apa adanya.
7. HP 360px: semua panel baru tanpa scroll horizontal, tombol ≥32px.
8. Perubahan satu panel tidak menimpa state panel lain (refetch selektif).

## 5. Test plan
1. Unit lib baru (bila ada) via `svelte-dashboard/tests/*.test.js`
   (node --test, pola repo): parsing settings autoPing/retry, payload PUT
   koneksi (tanpa key), kondisi panel P6.
2. Build `svelte-dashboard` hijau.
3. Eval DOM live (instance dev terisolasi 20134): heading baru tampil
   untuk registry (anthropic) DAN node custom (tes node); 360px tanpa
   overflow; tombol kecil tidak bertambah.
4. Screenshot sebelum/sesudah (1280 + 360).
5. Mutation: satu field wajib dihapus → build/tes merah → revert.
6. Review deepseek-reasoner atas diff sebelum commit final.

## 6. Bukti laporan
- Tabel paritas sebelum/sesudah (fitur → ada di v2? untuk registry /
  custom / legacy).
- Hash commit, hasil build + tes, screenshot path, waktu WIB.
- Nol fitur hilang: setiap baris tabel legacy harus berakhir "ada di v2"
  atau "milik orkut (tercatat)".

---

# Lampiran: Batch 4 — Polesan Premium khas YurRouter (list+plan, belum coding)

> Arah user 21 Des 2026 malam WIB: "bagus banget, nggak pasaran, nggak
> slop, nggak jelek, tetap keren, warna-warni semua. Naikkan visual
> premium khas YurRouter." Urutan: batch 3 selesai dulu, lalu ini.

## Arah visual (diusulkan, menunggu ACC rinci)
1. **Identitas Y**: biru `#2F6BFF` sebagai aktor utama (logo, state aktif,
   tombol primer, selection, focus ring) — sudah ada, dipertajam.
2. **Hime pink `#FFA8C5`** sebagai aksen tanda tangan: highlight CTA,
   momen maskot, chip khusus — bukan teks di atas putih (kontras), pakai
   pola `-soft` + `--yr-accent-ink` (color-mix) yang sudah ada.
3. **Pastel per menu tetap warna-warni** (user suka): kohesif lewat
   border tinted `--yr-accent-border`, shadow lembut `--shadow-warm`,
   chip rounded penuh — premium tanpa gradien mencolok (arah desain
   "tanpa hero/gradien" app.css tetap dijaga, kedalaman dari shadow +
   tint, bukan gradient-rainbow).
4. **Anti-slop wajib**: baca + pakai skill `design/antislop` dan
   `design/avoid-ai-design` (Muse) sebelum coding; tidak ada purple
   gradient/Inter-hero/rounded-bombastik generik.
5. Bukti: screenshot sebelum/sesudah 1280 + 360 tiap halaman yang
   disentuh; eval overflow + tombol; review reasoner; build hijau;
   commit per batch.

## Kandidat permukaan (diurut)
1. Halaman depan /v2 (kartu fitur) → kartu premium khas Y.
2. Sidebar (logo chip + item aktif) → identitas Y biru tegas.
3. Providers list (kartu provider + status) — lanjut batch 1.
4. Header halaman (eyebrow + accent) seragam premium.
5. Hime pink masuk di momen brand: footer/maskot/CTA utama.

