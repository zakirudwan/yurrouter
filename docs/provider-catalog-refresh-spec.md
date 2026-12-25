# Spec batch refresh katalog provider 6 jam — adopsi selektif 9Router v0.6.5

Referensi upstream: 9Router v0.6.5 CHANGELOG 2026-12-22
("Model catalog refreshes every six hours for supported providers using one
available account per provider. If a refresh fails, the last saved list stays
available."), `src/lib/modelCatalog/sync.js` (bagian `PROVIDER_SYNC_MS = 6h`,
`MAX_CONCURRENT_SYNCS = 4`, `SYNC_SCAN_MS = 60s`, pool `pending`/`retryAfter`/
`lastFailed`/`queue`/`running`) dan `src/shared/utils/selectableModels.js`
(`selectCatalogAccount`).

Di YurRouter padanan fitur ini adalah `src/lib/yur/providerModelSync.js`
(impor daftar model live per provider ke custom model `source="upstream"`),
bukan `src/lib/modelCatalog/sync.js` (katalog capabilities/harga models.dev).
Adaptasi mengikuti arsitektur YurRouter, bukan salin-tempel mentah.

## Tujuan dan batas

- Refresh otomatis daftar model provider berjalan tiap 6 jam per provider
  (sebelumnya 24 jam) dengan scan tiap 60 detik (sebelumnya 1 jam), maksimal
  4 sinkronisasi paralel, antrean FIFO, dedupe `pending` per provider, dan
  `retryAfter` 60 detik untuk provider tanpa akun tersedia / 30 menit untuk
  kegagalan lain.
- Pemilihan akun untuk refresh otomatis memakai satu akun tersedia per
  provider: buang akun nonaktif, `testStatus` error/expired/failed/invalid,
  rate-limit/cooldown, model lock aktif, dan OAuth kedaluwarsa tanpa
  `refreshToken`; prioritaskan `testStatus` `active`/`success`; rotasi ke akun
  berikutnya setelah akun yang terakhir gagal (`lastFailed`).
- Tetap **opt-in**: scheduler hanya memproses provider dengan
  `settings.providerModelSync[providerId].autoSync === true`. Tidak ada
  default auto-on.
- Kegagalan refresh tidak menghapus/mengubah model tersimpan; katalog terakhir
  tetap dipakai. `lastSyncedAt` tidak dimundurkan saat gagal; `lastSyncError`
  diisi pesan error yang sudah di-clamp 300 karakter.
- Di luar scope: label privasi Kilo, auto-on tanpa persetujuan user, perubahan
  UI, penegakan budget/quota per key, dan penghentian pemangkasan stale manual
  (`Delete All Models` tetap aksi destruktif eksplisit).

## Kontrak perilaku

### Konstanta (`src/lib/yur/providerModelSync.js`)

- `PROVIDER_MODEL_SYNC_INTERVAL_MS = 60_000` — interval scan scheduler.
- `PROVIDER_MODEL_SYNC_DUE_MS = 6 * 60 * 60 * 1000` — umur minimum
  `lastSyncedAt` agar provider dianggap jatuh tempo.
- `PROVIDER_MODEL_SYNC_MAX_CONCURRENT = 4` — batas sync paralel.
- `PROVIDER_MODEL_SYNC_UNAVAILABLE_RETRY_MS = 60_000` — `retryAfter` saat
  tidak ada akun tersedia.
- `PROVIDER_MODEL_SYNC_RETRY_MS = 30 * 60 * 1000` — `retryAfter` saat sync
  gagal (HTTP error, model kosong, dll).

### Pemilihan akun: `selectProviderModelSyncConnection(connections, lastFailedId, now)`

- Menolak `isActive === false`, `testStatus` di
  `{error, expired, failed, invalid}`, `rateLimitedUntil` di masa depan, model
  lock aktif (`modelLock_*`), dan koneksi tanpa `apiKey`/`refreshToken`
  dengan `expiresAt`/`tokenExpiresAt` <= `now`. Aturan rate-limit dan model
  lock setara `filterAvailableAccounts`/`getEarliestModelLockUntil` di
  `open-sse/services/accountFallback.js`, tetapi dievaluasi dengan parameter
  `now` yang sama agar deterministik dan konsisten dengan cek kedaluwarsa OAuth.
- Urutan: semua kandidat sehat (`testStatus` `active`/`success`) lebih dulu,
  sisanya mempertahankan urutan masukan (priority dari `getProviderConnections`).
- Rotasi: bila `lastFailedId` ada di urutan, ambil elemen setelahnya (wrap ke
  awal); bila tidak ada, ambil elemen pertama; tidak ada kandidat → `null`.
- Sync manual (`syncProviderModels(providerId, { connectionId })` dari tombol
  UI) tetap memilih koneksi persis `connectionId` bila diberikan, lalu koneksi
  aktif pertama, lalu koneksi pertama — perilaku lama tidak berubah.

### Pool dan penjadwalan

- State pool global `globalThis.__yurProviderModelSyncPool`
  (`pending`, `retryAfter`, `lastFailed`, `queue`, `running`).
- `runDueProviderModelSyncs({ now = Date.now(), limit = 5 } = {})`:
  - Ambil semua entri `providerModelSync` dengan `autoSync === true`.
  - Lewati entri dengan `retryAfter > now` atau `lastSyncedAt` masih segar
    (`now - lastSyncedAt < 6 jam`). `lastSyncedAt` absen/invalid = jatuh tempo.
  - Ambil maksimal `limit` entri, enqueue ke pool; `Promise.all` menunggu
    selesai. Mengembalikan `{ ran, queued }` (`ran` = sync sukses).
  - Provider yang sama tidak pernah punya dua sync berjalan bersamaan
    (`pending` mengembalikan promise yang sama).
- `startProviderModelSyncScheduler()` memanggil
  `runDueProviderModelSyncs()` tiap `PROVIDER_MODEL_SYNC_INTERVAL_MS` dan
  `.unref()` timer.
- Update settings (`updateProviderModelSyncSettings`) diserialisasi dalam
  proses agar beberapa sync yang selesai bersamaan tidak saling menimpa
  `lastSyncedAt`/`lastSyncError`.

### Hasil sync

- Sukses: `syncProviderModels` menulis `lastSyncedAt`, `lastSyncError: null`,
  `lastSyncCount = imported + updated`; pool menghapus `lastFailed` dan
  `retryAfter` untuk provider itu.
- Gagal: model custom yang sudah ada tidak dihapus/ditimpa; `lastSyncedAt`
  tetap nilai terakhir yang sukses; `lastSyncError` = pesan error (<= 300
  karakter); `retryAfter = Date.now() + 30 menit`.
- Tidak ada akun tersedia: `lastSyncError = "No available account for model
  sync."`; `retryAfter = Date.now() + 60 detik`; tidak ada fetch ke upstream.

## Daftar edge case

1. `autoSync` false/tidak ada, walau `lastSyncedAt` lama → tidak dijalankan.
2. `lastSyncedAt` 5 jam lalu → belum jatuh tempo; 6 jam lalu → jatuh tempo.
3. `lastSyncedAt` tidak valid (bukan tanggal) → dianggap jatuh tempo.
4. Semua akun nonaktif / `testStatus: "error"` → tidak ada akun tersedia,
   `retryAfter` 60 detik, tidak ada fetch, model lama utuh.
5. Akun pertama sehat gagal → percobaan berikutnya memakai akun sehat
   berikutnya (rotasi `lastFailed`), dan kembali ke akun pertama setelah wrap.
6. Akun sehat `active` diprioritaskan di atas akun sehat tanpa status walau
   urutan input terbalik; akun error tidak pernah dipilih.
7. OAuth kedaluwarsa tanpa `refreshToken` dan tanpa `apiKey` tidak dipilih;
   dengan `refreshToken` atau `apiKey` tetap dipilih.
8. Dua pemanggilan `runDueProviderModelSyncs` bersamaan untuk provider yang
   sama hanya menghasilkan satu fetch (dedupe `pending`).
9. 6 provider jatuh tempo → maksimal 4 fetch berjalan bersamaan; sisanya
   antre FIFO dan selesai sesudahnya.
10. Sync gagal → model upstream lama tetap ada, `lastSyncedAt` tidak berubah,
    `lastSyncError` terisi, scan berikutnya dalam 30 menit dilewati.
11. Sync sukses → model baru ditambahkan, `lastSeenAt` diperbarui, stale row
    tidak dihapus otomatis, `lastSyncError` kembali `null`.

## Rencana tes

- `tests/unit/provider-model-sync-pool.test.js` dengan `vi.mock("@/lib/localDb")`
  untuk settings/connections/custom models dan mock `globalThis.fetch`:
  - unit `selectProviderModelSyncConnection` seluruh rule di atas memakai jam
    injeksi (tidak bergantung jam dinding);
  - opt-in, due 6 jam, invalid `lastSyncedAt`;
  - dedupe pending, concurrency <= 4 + urutan antrean FIFO, rotasi akun gagal;
  - `retryAfter` 60 detik (unavailable) dan 30 menit (gagal), clamp
    `lastSyncError` 300 karakter, dan tidak ada secret/token di settings;
  - fallback katalog tersimpan saat gagal (custom model lama utuh,
    `lastSyncedAt` tidak berubah, `lastSyncError` diisi) dan sukses
    (model baru, `lastSeenAt`, stale tidak dihapus);
  - kompatibilitas sync manual (`connectionId`, fallback koneksi aktif/pertama,
    `dryRun` tanpa menulis).
- `tests/unit/provider-model-sync-db.test.js` dengan database SQLite nyata:
  sync sukses menyimpan custom model + settings tanpa membocorkan `apiKey`/token;
  refresh gagal mempertahankan katalog tersimpan dan `lastSyncedAt`.
- Regression: `npx vitest run unit/provider-detail-systems.test.js
  unit/model-catalog-scope.test.js`, ESLint file terkait, `npm run build`.
