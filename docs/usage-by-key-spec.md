# Spec batch usage-by-key — adopsi selektif 9Router v0.6.5

Referensi upstream: 9Router v0.6.5 CHANGELOG 2026-12-22 (`#6229`),
`docs/usage-by-key.md`, `src/app/api/usage/usageQuery.js`,
`src/app/api/usage/keys/route.js`, `src/app/api/usage/stats/route.js`,
`src/lib/db/repos/usageRepo.js`, `tests/unit/usage-key-report.test.js`.
Adopsi diadaptasi ke storage YurRouter, bukan salin-tempel mentah.

## Tujuan dan batas

- Menambah laporan `GET /api/usage/keys` (semua key terkonfigurasi, termasuk
  key disabled/unused) dan filter `keyId` di `GET /api/usage/keys` serta
  `GET /api/usage/stats`.
- Tanpa `keyId`, perilaku `GET /api/usage/stats` dan
  `GET /api/usage/history` dipertahankan identik (termasuk ringkasan
  `usageDaily`, `pending`, `errorProvider`, `byApiKey` bucket hash).
- Rust sidecar (`YUR_API_RUST=1`) fail-closed: request `stats`/`history`
  yang menyertakan parameter `keyId` apa pun (kosong, berulang, ter-encode)
  diproxy utuh ke Node; `/api/usage/keys` didaftarkan sebagai path batch
  yang selalu diteruskan ke Node. Rust tidak pernah mengembalikan stats global
  untuk request ber-`keyId`.
- Di luar scope: penegakan budget/quota per key (tetap dilarang hidup tanpa
  keputusan eksplisit user, `docs/upstream-parity-ledger.md`), refresh
  katalog provider 6 jam, label privasi Kilo.

## Storage YurRouter (alasan tidak langsung memakai SQL upstream)

- `usageHistory.apiKey` menyimpan `sha256(rawKey).slice(0, 16)` (hex 16
  karakter) dan `null` untuk trafik tanpa key; ditulis oleh `saveRequestUsage`
  dan `aggregateEntryToDay` di `src/lib/db/repos/usageRepo.js`.
- `apiKeys` menyimpan `key` = `hash:<sha256>` untuk baris baru, `keyHash` =
  SHA-256 penuh, dan baris legacy plaintext dengan `keyHash` null.
- Helper internal baru `apiKeyUsageHash(row)` + `getApiKeyUsageTargets()` di
  `src/lib/db/repos/apiKeysRepo.js` menurunkan prefix 16 karakter yang cocok
  dengan `usageHistory.apiKey`: `keyHash.slice(0, 16)` bila ada,
  `key.slice(5).slice(0, 16)` untuk `hash:<sha256>`, atau
  `sha256(key).slice(0, 16)` untuk baris legacy. Raw key dan full hash tidak
  pernah dikembalikan ke route/pemanggil HTTP.
- `getApiKeys()` tetap `key: null` (tidak diubah); `apiKeyMap` di
  `getUsageStats` tetap seperti semula supaya output unfiltered identik.
- Tidak ada raw key di URL atau body respons; respons hanya berisi `keyId`
  (UUID publik), `keyName`, dan agregat.

## Kontrak HTTP

`parseUsageQuery(request)` di `src/app/api/usage/usageQuery.js`:

- `period` default `7d`; valid `today`, `24h`, `7d`, `30d`, `60d`, `all`.
  Period invalid → HTTP 400 `{ error: "Invalid period" }` (divalidasi lebih
  dulu dari `keyId`).
- `keyId` absen (`null`) → mode global. `keyId` kosong/whitespace-only atau
  muncul lebih dari sekali (`keyId=a&keyId=b`) → HTTP 400
  `{ error: "Invalid keyId" }`.
- KeyId tidak dikenal → HTTP 404 `{ error: "Unknown keyId" }` di kedua route.
- Key configured tapi tanpa pemakaian di period → tetap 200 (baris nol,
  `lastUsed: null`), bukan 404.

`GET /api/usage/keys?period=…&keyId=…` → 200:

```json
{
  "period": "7d",
  "keys": [
    {
      "keyId": "uuid",
      "keyName": "Team",
      "requests": 12,
      "promptTokens": 1200,
      "completionTokens": 300,
      "cost": 0.013,
      "lastUsed": "2026-10-15T09:24:30.000Z"
    }
  ]
}
```

- Satu baris per key terkonfigurasi (disabled ikut, urut `createdAt`, `id`),
  agregat lintas model/provider.
- Key dengan nama sama tetap terpisah karena grouping per `apiKeys.id`.
- Key terhapus (tidak ada lagi di `apiKeys`), trafik tanpa key, dan
  `usageDaily` tanpa `usageHistory` yang cocok tidak muncul.
- Period `today`/`7d`/`30d`/`60d` memakai hari kalender lokal mulai tengah
  malam; `24h` rolling; `all` tanpa batas bawah (`usageStart`).

`GET /api/usage/stats?period=…&keyId=…` → 200 objek stats yang sama dengan
stats global tetapi semua totals/breakdown (`byProvider`, `byModel`,
`byAccount`, `byApiKey`, `byEndpoint`), `recentRequests`, dan bucket
`last10Minutes` hanya berasal dari key tersebut; `pending` =
`{ byAccount: {}, byModel: {} }`, `activeRequests` = `[]`,
`errorProvider` = `""` karena sinyal itu global. Filter selalu membaca
`usageHistory` langsung (tidak memakai `usageDaily`), sehingga konsisten dengan
laporan per key.

## Perilaku Rust sidecar

- `GET /api/usage/stats` / `GET /api/usage/history` dengan `keyId` hadir
  (termasuk `keyId=`, `keyId=a&keyId=b`, `%6BeyId=a`) → fallback proxy utuh
  ke Node sebelum fetch state internal, jadi tidak pernah mengembalikan angka
  global untuk request yang dimaksudkan terfilter.
- Anonim tetap 401 dari guard; mode publik tetap 404; period invalid tetap
  400 sebelum fallback bila tanpa `keyId`.
- `GET /api/usage/keys` ditambahkan ke daftar route, `API_BATCH_PATHS`, dan
  `API_BATCH2_PATHS`; guard Rust (auth/publik) lalu fallback ke Node (Node
  pemilik implementasi).
- Subpath `/api/usage/keys/...` dan varian kapital/trailing slash yang
  mencapai handler Next yang sama diteruskan ke Node; traversal backslash
  tetap 404.

## Daftar edge case

1. `keyId` kosong (`keyId=`), whitespace (`keyId=%20`), berulang
   (`keyId=a&keyId=b`) → 400 `Invalid keyId`, kedua route.
2. `period=invalid` dengan `keyId` kosong/valid → 400 `Invalid period`
   (period dicek dulu).
3. `keyId` tidak dikenal → 404 `Unknown keyId`, kedua route.
4. Key configured tetapi nol request di period → baris nol (`requests: 0`,
   `promptTokens: 0`, `completionTokens: 0`, `cost: 0`, `lastUsed: null`).
5. Key disabled (`isActive = 0`) tetap muncul dan terfilter.
6. Key terhapus tidak muncul walau `usageHistory` masih menyimpan hash prefix.
7. Trafik tanpa key (`apiKey IS NULL`) dan trafik model/provider lain hanya
   muncul di mode global.
8. Key dengan nama sama tidak tergabung.
9. Baris legacy plaintext (`key` = raw, `keyHash` null) cocok lewat hash;
   baris `hash:<sha256>` tanpa `keyHash` cocok lewat prefix.
10. Raw key dan full hash SHA-256 tidak ada di respons JSON mana pun.
11. `usageDaily` tanpa `usageHistory` cocok tidak ikut laporan per key.
12. Unfiltered stats/history (tanpa `keyId`) identik dengan perilaku lama.
13. `pending`/`activeRequests`/`errorProvider` kosong saat terfilter; global
    tetap hidup.
14. Rust sidecar never computes keyId stats; fallback terjadi sebelum fetch
    state Node dan tanpa notify/audit.
15. Period `all` mencakup entry lama (2000-01-01); period lain tidak.

## Rencana tes

- `tests/unit/usage-key-report.test.js` (adaptasi test upstream, mocked
  adapter + apiKeysRepo): agregasi lintas model, key unused/disabled/
  same-name/legacy/deleted/keyless, semua period, filter stats (totals,
  breakdown, recent, last10, pending/active/error), unfiltered totals, 400/404,
  tidak ada bocornya raw key/full hash.
- `tests/unit/usage-key-report-db.test.js` (integrasi DB sungguhan lewat
  `initDb`, `createApiKey`, `saveRequestUsage`, `updateApiKey`,
  `deleteApiKey`): membuktikan helper hash asli, key disabled tetap dihitung,
  key terhapus hilang, legacy baris hash cocok, dan `getUsageStats`/`getKeyUsage`
  konsisten.
- `rust/yur-sidecar/src/main.rs` unit tests: `is_proxy_path` untuk
  `/api/usage/keys` + varian/traversal, deteksi `keyId` di `query_param`
  (kosong/berulang/ter-encode).
- `rust/yur-sidecar/scripts/golden-api.mjs`: source assertions route/query/repo
  baru; fallback untuk `stats`/`history`/`keys` ber-`keyId`; guard anon 401;
  mode publik 404; hitungan fallback tepat; output unfiltered tetap sama.
- Perintah verifikasi:
  - `cd tests && npx vitest run unit/usage-key-report.test.js unit/usage-key-report-db.test.js unit/usage-api-key-attribution.test.js unit/security-audit.test.js`
  - `npx eslint src/app/api/usage/usageQuery.js src/app/api/usage/keys/route.js src/app/api/usage/stats/route.js src/lib/db/repos/usageRepo.js src/lib/db/repos/apiKeysRepo.js src/lib/db/index.js src/lib/usageDb.js tests/unit/usage-key-report.test.js tests/unit/usage-key-report-db.test.js`
  - `cargo test --manifest-path rust/yur-sidecar/Cargo.toml`
  - build sidecar + `node rust/yur-sidecar/scripts/golden-api.mjs`
  - `git diff --check`, `node scripts/check-workflow-pins.mjs`, `npm run build`
