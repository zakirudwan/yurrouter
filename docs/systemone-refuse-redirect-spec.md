# Spec batch SystemOne refuse-redirect — adopsi selektif OmniRoute

Referensi upstream: delta OmniRoute `0142b3e6` yang tercatat di
`docs/upstream-parity-ledger.md` sebagai "guard URL custom node SystemOne +
refuse redirect", item ditunda dengan alasan "butuh pemetaan jalur custom node
YurRouter dulu". Spec ini memetakan jalur itu dan menetapkan kontrak
refuse-redirect.

## Tujuan dan batas

- Semua panggilan System One ke URL provider (registry baseUrl atau override
  `providerSpecificData.baseUrl` pada connection/custom node) menolak setiap
  respons redirect pada hop pertama, tanpa mengikuti ke target redirect mana
  pun (termasuk same-origin dan downgrade).
- Menambah opsi opt-in `refuseRedirects` pada guard (`fetchConfiguredTransport`
  dan `fetchConfiguredGuarded`); default `false` sehingga pemanggil lain tidak
  berubah.
- Di luar scope: mengubah URL base bawaan provider, mengubah guard URL saat
  simpan (`assertPublicUrlResolved` di route providers), jalur ping internal
  `/api/v1/systemone`, Rust sidecar (tidak ada executor SystemOne di Rust;
  permintaan tetap ditangani Node), dan pembatasan akses lain di luar
  redirect.

## Pemetaan jalur System One di YurRouter

1. `POST /v1/systemone` → `src/app/api/v1/systemone/route.js` →
   `src/sse/handlers/systemone.js` (`handleSystemone`) →
   `open-sse/handlers/systemoneCore.js` (`handleSystemoneCore`).
2. Combo smart router → `src/sse/services/systemoneRouter.js`
   (`resolveSmartChoice`) → `handleSystemoneCore` yang sama.
3. `handleSystemoneCore` satu-satunya pemanggil upstream System One:
   - URL dibentuk `buildSystemoneUrl(credentials?.providerSpecificData?.baseUrl, cfg)`
     dengan `cfg = PROVIDER_MEDIA[provider]?.systemoneConfig`; placeholder
     `{accountId}` dan `{model}` diisi; tanpa override memakai `cfg.baseUrl`.
   - Request dikirim lewat `fetchConfiguredGuarded(targetUrl, init, options)`
     dari `src/shared/utils/ssrfGuard.js` dengan `proxyOptions`,
     `maxBytes: CAP_JSON_BYTES`, `timeoutMs: 60000`, dan (baru)
     `refuseRedirects: true`.
4. `src/app/api/models/test/ping.js` (kind `systemone`) menguji lewat
   `${baseUrl}/api/v1/systemone` milik server YurRouter sendiri, bukan URL
   custom node; panggilan ke provider tetap terjadi di `handleSystemoneCore`
   sehingga ikut menolak redirect.

## Guard yang sudah ada (tidak diubah)

`fetchConfiguredGuarded` (kelas B, baseUrl registry/admin boleh privat untuk
self-hosted seperti Ollama Local):
- `assertHttpUrl` menolak skema selain http/https, userinfo, dan metadata host.
- `assertPublicForPublicProxy` mewajibkan DNS publik bila proxy publik aktif.
- `guardedTransport` memasang `connectGuard` (`non-metadata` untuk literal
  lokal/privat, `public-only` untuk hostname non-lokal) dan menandai hop beda
  origin `directFallback: "error"`.
- Redirect manual (default maks 5): hop keluar origin wajib publik, header
  kredensial dan query kredensial dicabut cross-origin, `307/308` dengan
  header/body kredensial cross-origin ditolak, downgrade `https → http`
  cross-origin ditolak.

## Perubahan perilaku

### `src/shared/utils/ssrfGuard.js`

- `fetchConfiguredTransport(..., { refuseRedirects = false })`:
  setelah response hop diterima dan `location` terdeteksi pada status yang
  diikuti (`301, 302, 303, 307, 308`; `preservePostOnRedirect` membatasi ke
  `301, 302, 307, 308`), bila `refuseRedirects` bernilai `true`:
  - menutup pinned dispatcher bila ada;
  - membatalkan body respons redirect (`res.body.cancel()`);
  - melempar `blockedUrlError("redirect refused", "redirect_refused")` —
    pesan `Blocked URL: redirect refused`, `code: "redirect_refused"`,
    `nonRetryable: true`;
  - tidak pernah melakukan hop kedua.
- `fetchConfiguredGuarded(..., { refuseRedirects = false })` meneruskan opsi
  ke `fetchConfiguredTransport`.
- Default `false` mempertahankan seluruh perilaku lama (termasuk
  `maxRedirects`).

### `open-sse/handlers/systemoneCore.js`

- Memanggil `fetchConfiguredGuarded` dengan `refuseRedirects: true`.
- Error fetch yang dilempar guard masuk jalur `catch` yang sudah ada →
  `formatProviderError` → `createErrorResult(HTTP_STATUS.BAD_GATEWAY, …,
  error.code)` (HTTP 502, `error.code` menjadi `redirect_refused` untuk
  penolakan redirect). Bila `error.nonRetryable === true` (seperti
  `blockedUrlError`), hasil error membawa `nonRetryable: true`.

### `src/sse/handlers/systemone.js`

- Bila `result.nonRetryable`, respons error dikembalikan langsung: tidak
  memanggil `markAccountUnavailable` (tidak ada lock akun/model 30 detik) dan
  tidak mencoba akun lain. Error lain tetap mengikuti jalur fallback lama.

## Daftar edge case

1. `301/302/303/307/308` dengan `Location` (same-origin maupun cross-origin)
   → ditolak pada hop pertama, transport hanya dipanggil satu kali, body
   redirect di-cancel.
2. Redirect ke host publik sah → tetap ditolak (bukan hanya redirect privat).
3. Redirect `https → http` → ditolak dengan pesan `redirect refused`.
4. `refuseRedirects: true` + `maxRedirects: 5` → penolakan tetap terjadi
   sebelum hitungan `maxRedirects`.
5. Respons non-redirect (`200`, `400`, `500`, bahkan bila membawa header
   `Location`) → tidak ditolak oleh opsi ini.
6. Tanpa opsi `refuseRedirects` (pemanggil lain) → redirect tetap diikuti
   seperti sebelumnya.
7. Override `providerSpecificData.baseUrl` (mis. custom node/gateway) dan
   baseUrl registry (`cloudflare-ai`, `nace`, `ollama-local`, `v1m`, dst.)
   sama-sama melewati `handleSystemoneCore` → sama-sama menolak redirect.
8. Combo smart router memakai `handleSystemoneCore` → redirect membuat
   evaluasi gagal dan `resolveSmartChoice` fail-open `null` (tidak
   mengikuti redirect, tidak membocorkan Authorization/body ke target).
9. Header `Authorization: Bearer <token>` hanya terkirim ke URL System One
   yang dikonfigurasi pada hop pertama; tidak pernah ke target redirect.
10. `handleSystemone` menerima hasil `nonRetryable: true` → mengembalikan
    respons 502 apa adanya, tanpa `markAccountUnavailable` (tanpa lock akun)
    dan tanpa memanggil `getProviderCredentials` kedua kali.
11. Redirect tanpa header `Location` → respons dikembalikan normal (tidak ada
    yang diikuti); status non-followed (`300/304/305/306`) ber-`Location`
    tidak ditolak oleh opsi ini.
12. Pesan error/body tidak memuat token Authorization maupun URL target
    redirect.
13. Wire error membawa `error.code: "redirect_refused"` (handler, core, dan
    guard error `.code`), sementara error blocked URL lain tidak berubah.

## Rencana tes

- Unit baru `tests/unit/systemone-refuse-redirect.test.js` (17 tes):
  - `fetchConfiguredGuarded` + `refuseRedirects: true` untuk kelima status
    redirect: error `Blocked URL: redirect refused`, `nonRetryable`, satu
    panggilan transport, body di-cancel, pesan tanpa token/Location;
  - `fetchConfiguredTransport` langsung: `refuseRedirects: true` menolak dan
    default tetap mengikuti; redirect tanpa `Location` dikembalikan normal;
    status `300/304/305/306` ber-`Location` tidak ditolak;
  - same-origin redirect ditolak; default tanpa opsi tetap mengikuti
    redirect (dua panggilan, target akhir benar); `refuseRedirects: true`
    menolak sebelum `maxRedirects`; respons `200/400/500` ber-`Location`
    tidak ditolak;
  - jalur produksi `handleSystemoneCore` dengan guard asli + mock
    `proxyAwareFetch`: override `providerSpecificData.baseUrl` dapat 302 →
    hasil `success: false`, status 502 (`result.status` dan
    `result.response.status`), `nonRetryable: true`, body mengandung
    `redirect refused` tanpa token/Location, hanya satu fetch ke URL System
    One dan nol fetch ke target redirect; registry `cloudflare-ai` dengan
    307 → sama; respons 200 normal tetap sukses;
  - `handleSystemone` dengan guard asli + mock `proxyAwareFetch` 302 →
    respons 502, `markAccountUnavailable` tidak dipanggil,
    `getProviderCredentials` hanya satu kali;
  - combo smart router (`resolveSmartChoice`) dengan connection custom
    baseUrl yang memberi 302 → fail-open `null`, hanya satu fetch ke URL
    System One, nol fetch ke target redirect.
- Tes yang sudah ada diperbarui agar mengunci opsi baru:
  `tests/unit/cloudflare-systemone.test.js`,
  `tests/unit/nace-systemone-provider.test.js`,
  `tests/unit/ollama-systemone.test.js` (objek options
  `fetchConfiguredGuarded` kini termasuk `refuseRedirects: true`).
- Regresi: suite System One + SSRF (`cloudflare-systemone`,
  `nace-systemone-provider`, `ollama-systemone`, `v1m-systemone-provider`,
  `ssrf3c-guarded`, `ssrf-guard-hardening`), ESLint file terkait, dan
  `npm run build`.
