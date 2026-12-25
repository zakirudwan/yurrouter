# Spec batch katalog Kiro per plan — adopsi selektif OmniRoute

Referensi upstream: `open-sse/services/kiroModels.ts` dan
`tests/unit/kiro-catalog-follows-plan.test.ts` di OmniRoute
`0142b3e6173411bf0ed62642c018145af95e7498` (delta "katalog Kiro per plan"
di `docs/upstream-parity-ledger.md`). Adopsi diadaptasi ke arsitektur
YurRouter, bukan salin mentah.

## Tujuan dan batas

- Katalog live `ListAvailableModels` Kiro mengikuti isi plan/akun yang sedang
  login: endpoint sesuai region profil, fallback `us-east-1`, profil ARN yang
  benar per jenis auth, header auth-method, dan seluruh halaman `nextToken`.
- Model yang diekspansi tidak lagi mengarang context window `200_000` saat
  upstream tidak mengirim `tokenLimits`; hanya angka upstream yang dipakai,
  supaya `contextLength` tidak menimpa jendela registry/models.dev (mis.
  model 1M).
- Metadata live `outputTokenLimit` dan `promptCaching` ikut dibawa sampai
  endpoint dashboard provider.
- Cache dipisah per koneksi + auth method (+ egress key opsional), dan
  401 tetap lewat pintu refresh tunggal yang sudah ada.
- Di luar scope: mengubah katalog statis `providerModels.js`, menghidupkan
  auto-sync katalog setelah plan berubah (tetap await keputusan user
  kebijakan auto-on refresh katalog), menambah scheduler baru, mengubah
  executor/usage/translator Kiro, atau menyentuh Rust sidecar.
- Explicit refresh manual lewat
  `GET /api/providers/:connectionId/models?refresh=true` diteruskan sebagai
  `forceRefresh: true` agar operator bisa membaca ulang katalog setelah plan
  berubah tanpa menunggu TTL 5 menit.

## Celah perilaku sebelum batch ini

`open-sse/services/kiroModels.js` saat ini:

1. Region hanya dari `profileArn`; `providerSpecificData.region` diabaikan dan
   tidak ada fallback `us-east-1`.
2. Tanpa `profileArn` tersimpan, login OAuth/sosial tidak memakai default
   Kiro profile ARN; sebaliknya belum ada aturan eksplisit bahwa auth
   account-bound (`api_key`/`idc`/`external_idp`) tidak boleh meminjam default
   tersebut.
3. Hanya membaca halaman pertama (`data.models`); `nextToken` tidak diikuti dan
   shape lama `availableModels` tidak diterima.
4. Header tidak membawa `TokenType: API_KEY` / `TokenType: EXTERNAL_IDP`.
5. Cache key memakai `profileArn`/`clientId` lebih dulu tanpa `connectionId`
   atau `authMethod`, sehingga dua koneksi/egress dengan profil sama bisa
   berbagi katalog plan yang berbeda.
6. Setiap model diberi `contextLength: 200_000` bila upstream tidak mengirim
   `maxInputTokens`; `outputTokenLimit` dan `promptCaching` dibuang.

## Kontrak perilaku

### Profil ARN dan region

- `providerSpecificData.profileArn` non-kosong (di-trim) menang.
- Bila kosong:
  - `authMethod` `api_key`, `idc`, atau `external_idp` → **tanpa** profileArn
    (tidak meminjam default bersama yang milik akun lain).
  - selain itu → `resolveDefaultProfileArn(authMethod)` (default Builder ID,
    atau social untuk Google/GitHub), sama dengan translator/usage Kiro.
- Region katalog: region valid dari `profileArn` (`parts[3]`),
  lalu `providerSpecificData.region` yang valid, lalu `us-east-1`. Bentuk
  region wajib `^[a-z]{2}(-[a-z]+)+-\d$` sebelum diinterpolasi ke host (guard
  SSRF; huruf kecil).
- Endpoint: `https://q.<region>.amazonaws.com/ListAvailableModels`, lalu
  `https://q.us-east-1.amazonaws.com/ListAvailableModels` bila region bukan
  `us-east-1`.

### Urutan percobaan

Urutan attempt, berhenti pada attempt pertama yang sukses mengembalikan
minimal satu model:

1. Bila ada profileArn: endpoint region + `profileArn=<arn>`.
2. Untuk setiap endpoint (region, lalu fallback `us-east-1` bila berbeda):
   query `origin=AI_EDITOR` tanpa `profileArn`.

Aturan error:

- HTTP **401** menghentikan seluruh percobaan katalog dan melempar error
  berstatus 401 ke jalur refresh yang sudah ada di `resolveKiroModels`
  (satu fetch per attempt; tidak ada fallback endpoint sebelum refresh).
- Error HTTP lain / jaringan, atau respons 200 tanpa model, membuat attempt
  gagal dan lanjut ke attempt berikutnya. Bila semua attempt gagal karena
  error, error pertama dilempar (lalu `resolveKiroModels` mengembalikan
  `null` dan mencatat warning). Bila semua attempt 200 tanpa model,
  `resolveKiroModels` mengembalikan `null` dan **tidak** meng-cache katalog
  kosong.
- Kegagalan satu halaman menggagalkan seluruh attempt; tidak ada katalog
  parsial yang dikembalikan.

### Request halaman

- Query: `origin=AI_EDITOR`, `profileArn` bila attempt memakai ARN,
  `nextToken` dari halaman sebelumnya bila ada.
- Header: identitas Kiro runtime (`buildKiroIdentityHeaders`), `Authorization:
  Bearer <accessToken>`, `x-amzn-kiro-agent-mode: vibe`,
  `x-amzn-codewhisperer-optout: true`, `amz-sdk-request: attempt=1; max=1`,
  `amz-sdk-invocation-id` baru per halaman, `Accept: application/json`.
- `api_key` → `TokenType: API_KEY`; `external_idp` → `TokenType:
  EXTERNAL_IDP`; auth lain tanpa `TokenType`.
- Maksimal 10 halaman (batas yang sama dengan Kiro IDE / OmniRoute
  `KIRO_CATALOG_MAX_PAGES`). Tiap halaman memakai `fetchOAuth` dengan cap
  `{ maxBytes: 8 * 1024 * 1024, timeoutMs: 30000 }`, timeout 30 detik, dan
  forward `options.signal`.
- Item halaman diambil dari `data.models` bila array, else
  `data.availableModels` bila array. `nextToken` hanya string non-kosong.

### Cache

- Key = SHA-256 dari
  `kiro:<authMethod|unknown>:<connectionId|profileArn|clientId|accessToken|anonymous>:<egressKey>`
  (`connectionId` diutamakan; `egressKey` dari `options.egressKey`).
- `invalidateKiroModelCache(credentials, { egressKey }?)` menghapus key yang
  sama; `clearKiroModelCache()` mengosongkan seluruh cache.
- TTL 5 menit. `options.forceRefresh` melewati cache dan menulis hasil baru.

### Ekspansi model

Untuk tiap model upstream dengan id `modelId` atau `id`:

- Nama display tetap `Kiro <nama>`; rate multiplier selain 1.0 tampil
  `(N.Nx credit)`.
- Varian dipertahankan seperti YurRouter sekarang: `{id}` dan
  `{id}-thinking` selalu; `{id}-agentic` dan `{id}-thinking-agentic` untuk
  semua model kecuali `auto`.
- `contextLength` hanya disertakan bila `tokenLimits.maxInputTokens` finite
  dan > 0; TIDAK ada default `200_000`.
- `outputTokenLimit` hanya disertakan bila `tokenLimits.maxOutputTokens`
  finite dan > 0.
- `rateMultiplier` finite dari upstream atau `1.0`; `upstreamModelId`; 
  `description` string atau `""`.
- `promptCaching` hanya bila objek punya boolean
  `supportsPromptCaching`: `{ supportsPromptCaching,
  minimumTokensPerCacheCheckpoint: integer >= 0 | null,
  maximumCacheCheckpointsPerRequest: integer >= 0 | null }`.
- Id upstream duplikat dan id varian duplikat diambil yang pertama.

### Caller

- `src/app/api/providers/[id]/models/route.js` meneruskan `forceRefresh`
  dari query `?refresh=true`, dan memetakan `outputTokenLimit` +
  `promptCaching` di samping field Kiro yang sudah ada. `withModelCapabilities`
  tetap mengisi `contextLength` dari katalog statis hanya bila live kosong.
- `src/app/api/v1/models/route.js` memakai resolver yang sama (tanpa
  perubahan kontrak); daftar id katalog live sudah mengikuti plan koneksi.
- 401 setelah refresh tetap mengikuti perilaku lama: satu flight refresh,
  adopsi pemenang CAS, retry terbatas (2 flight / 3 fetch katalog).

## Daftar edge case

1. Halaman pertama ber-`nextToken` → halaman kedua ikut diambil, item
   digabung; query halaman kedua membawa `nextToken` yang sama.
2. `nextToken` setelah halaman ke-10 diabaikan (maks 10 halaman).
3. Respons memakai `availableModels` (shape lama) → tetap terbaca.
4. Halaman kedua gagal → attempt gagal total, tidak ada model halaman
   pertama yang bocor ke hasil/fallback.
5. `profileArn` ada → attempt pertama memakai ARN; bila 400/200 kosong →
   attempt origin-only di region yang sama, lalu `us-east-1`.
6. `profileArn` tidak ada, OAuth builder-id/social → memakai default ARN
   resmi dari `resolveDefaultProfileArn`.
7. `api_key`/`idc`/`external_idp` tanpa `profileArn` tersimpan → query tanpa
   `profileArn`; `TypeError`/default ARN milik akun lain tidak pernah
   dikirim.
8. `api_key` mengirim `TokenType: API_KEY`; `external_idp` mengirim
   `TokenType: EXTERNAL_IDP`; builder-id tidak mengirim `TokenType`.
9. `providerSpecificData.region` valid (`eu-central-1`) tanpa ARN profil →
   host `q.eu-central-1.amazonaws.com` lalu fallback
   `q.us-east-1.amazonaws.com`; region tidak valid (`evil.example/x` atau
   kosong) → `us-east-1`.
10. Region dari `profileArn` menang atas `providerSpecificData.region`.
11. HTTP 401 → satu fetch per attempt, tidak lanjut fallback, error diteruskan
    ke refresh gate lama (perilaku refresh/CAS tidak berubah).
12. 200 dengan `models: []` di attempt pertama → coba attempt berikutnya;
    semua kosong → `resolveKiroModels` `null`, tidak di-cache; panggilan
    berikutnya mencoba fetch lagi.
13. Cache: koneksi berbeda dengan `profileArn` sama → fetch terpisah; panggilan
    berulang koneksi yang sama → cache hit; `invalidateKiroModelCache`
    menghapus; `egressKey` berbeda → entri berbeda.
14. Upstream tanpa `tokenLimits` → `contextLength` tidak ada (bukan 200000);
    dengan `maxInputTokens`/`maxOutputTokens` → angka upstream dipakai.
15. `promptCaching` valid dinormalisasi; `supportsPromptCaching` bukan boolean
    → field tidak dikirim.
16. Model `auto` → 2 varian; model lain → 4 varian; duplikat id upstream
    dihitung sekali.
17. Route dashboard `?refresh=true` → `resolveKiroModels` dipanggil dengan
    `forceRefresh: true` walau cache masih segar; tanpa query → tidak.

## Rencana tes

- Unit baru `tests/unit/kiro-plan-catalog.test.js` (mock boundary `fetchOAuth`
  seperti `kiro-version-gate-5613.test.js`):
  - pagination 2 halaman + `availableModels` + batas 10 halaman;
  - profileArn/origin fallback, region validation/fallback, prefer region ARN;
  - default ARN vs account-bound no-ARN, `TokenType` API_KEY/EXTERNAL_IDP;
  - 401 satu fetch tanpa fallback; halaman gagal = attempt gagal tanpa parsial;
  - 200 kosong → fallback / null tanpa cache kosong;
  - cache per `connectionId`, `authMethod`, `egressKey`, dan invalidasi;
  - ekspansi: tanpa default 200k, `contextLength`/`outputTokenLimit` upstream,
    `promptCaching` valid/invalid, dedupe upstream/variant, jumlah varian;
  - `fetchOAuth` tetap menerima `{ maxBytes: 8*1024*1024, timeoutMs: 30000 }`.
- Route-level baru `tests/unit/kiro-plan-catalog-route.test.js` (temp
  `DATA_DIR`, koneksi Kiro seed, mock `fetchOAuth`): katalog live reach
  dashboard dengan `contextLength`/`outputTokenLimit`/`promptCaching`,
  `?refresh=true` membaca ulang setelah plan berubah, tanpa refresh memakai
  cache, dan token tidak bocor.
- Regresi: `kiro-version-gate-5613`, `kiro-profile-arn`,
  `oauth-refresh-models-bound`, `kiro-api-key-endpoint-routing`, serta
  seluruh `tests/unit/*kiro*.test.js`; ESLint; `git diff --check`;
  `npm run build`.
- Performance: benchmark cached-path `resolveKiroModels` (dan ekspansi katalog
  50 model) sebelum vs sesudah perubahan pada VM yang sama, harga 20–50
  iterasi setelah warmup; catat median/p95 dan delta. Perubahan ini fitur,
  bukan optimasi, jadi minimal tidak boleh regresi berarti (>5% lambat pada
  cached path).
