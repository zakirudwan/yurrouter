# Spec batch: push channel Pushover / DingTalk / ServerChan

Tanggal: 25 Desember 2026
Repo: `/home/boxd/projects/yurrouter` (branch `gentcode/rust-sse-optin`)
Referensi upstream: 9RouterX commit `cd4f7a418a2c2e5e56125b9003b43b6f32bf0faf`
("port(magpie): add pushover, dingtalk and serverchan push channels", MIT).

## Tujuan

Menambah tiga tipe target push pada sistem alert multi-target YurRouter tanpa
membuat jalur fetch baru: semua pengiriman tetap lewat `deliverWebhookOnce`
(SSRF guard terpin per hop, redirect manual, timeout, batas payload).

`ALERT_TARGET_TYPES` menjadi:

```
telegram, discord, slack, generic, pushover, dingtalk, serverchan
```

## Perilaku per channel

| Channel | Konfigurasi URL | Request | Batas |
|---|---|---|---|
| Pushover | `https://api.pushover.net/1/messages.json?token=…&user=…` | `POST` form-urlencoded; `token` dan `user` diambil dari query lalu dihapus dari URL tujuan; body `token`, `user`, `title`, `message` | title 250 byte UTF-8, message 1024 byte UTF-8; pesan = `title\nbody` (atau `title` bila body kosong) |
| DingTalk | `https://oapi.dingtalk.com/robot/send?access_token=…[&secret=…]` | `POST` JSON `{ "msgtype": "text", "text": { "content": … } }`. Bila query `secret` ada: param dihapus, ditambah `timestamp` (ms) dan `sign = base64(HMAC-SHA256(secret, "${timestamp}\n${secret}"))` | content 4096 byte UTF-8 |
| ServerChan | `https://sctapi.ftqq.com/<SendKey>.send` | `POST` query `title` + `desp`, body kosong, tanpa header `Content-Type` | title 32 byte UTF-8, desp 32 KiB byte UTF-8; desp = `title\nbody` (atau `title` bila body kosong) |

Semua tipe tetap melalui normalisasi target yang sama (URL http/https valid),
pilihan event per target, dedupe 1/tipe/menit, dan flag `telegramAlerts`
(default OFF).

## Keamanan

- Tidak ada fetch baru: `dispatchAlerts` memanggil `deliverWebhookOnce`
  dengan transport terpin (`requirePublicInitial`, `pinPublicHops`), sehingga
  host target/hop redirect wajib publik, userinfo ditolak, downgrade
  https→http ditolak.
- `deliverWebhookOnce` mendapat opsi aditif `contentType`:
  `undefined` = `application/json` (perilaku lama), string = header itu,
  `null` = tanpa header `Content-Type`. Bila `contentType` null dan body
  kosong (ServerChan), property `body` tidak dikirim sama sekali agar runtime
  (undici) tidak menambahkan `Content-Type: text/plain` otomatis. Signature
  HMAC (bila kolom secret target diisi) tetap atas body string yang dikirim.
- Opsi aditif `crossOriginCredentialBody` diteruskan ke guard SSRF. Target
  Pushover/DingTalk/ServerChan memakai `"reject"`: redirect cross-origin yang
  akan memutar ulang body berkredensial (301/302/307/308 saat body
  dipertahankan) ditolak sebelum token/user/access_token/secret dikirim ke
  host lain. Daftar kunci body kredensial di guard mencakup `token`, `user`,
  `secret`.
- Kredensial yang menempel di URL tidak keluar dari API:
  - `src/lib/yur/alertTargetSecrets.js` meredaksi query `token`/`user`
    (Pushover), query `access_token`/`secret` (DingTalk), dan segmen
    `<SendKey>.send` (ServerChan).
  - Redaksi fail-closed: URL yang tidak bisa di-parse tidak pernah
    dikembalikan mentah (menjadi `"***"`), dan `username`/`password`
    (userinfo) URL diredaksi untuk semua tipe target. `normalizeAlertTarget`
    menolak userinfo dan menolak placeholder `***<8hex>` tersimpan.
  - Dipakai oleh `GET /api/yur/alerts` (`redactAlertTarget`) dan
    `GET/PATCH /api/settings` (`redactSettingsForResponse`).
  - Bentuk redaksi memuat 8 hex SHA-256 dari URL asli sehingga dua target
    berbeda tidak tertukar saat merge.
  - `mergeAlertTargets` mengenali URL teredaksi — persis maupun hasil edit
    parsial yang masih membawa marker hash target tersimpan (mis. menambah
    `&sound=siren`) — dan memulihkan URL asli + secret HMAC tersimpan; URL
    baru eksplisit tetap menggantikan yang lama.
- Pesan error Pushover tidak menyertakan token/user. Hasil `dispatchAlerts`
  hanya memuat tipe, status, dan pesan error.
- URL target Pushover/DingTalk/ServerChan tidak ditulis ke log; log webhook
  hanya hostname + error (`warnQueueFailure`).
- Antrean webhook menyimpan `contentType` dan `crossOriginCredentialBody` per
  job sehingga opsi tidak tercampur antar job.

## Batas / catatan

- DingTalk mode bertanda tangan mengikuti upstream: secret ada di parameter
  query `secret` URL robot. Kolom "Secret HMAC" tetap untuk signature header
  `X-YurRouter-Signature` (opsional, tidak dipakai DingTalk).
- Clip teks per code point sehingga potongan tidak menghasilkan byte UTF-8
  rusak.
- Browser UI (`YurAlertTargetsCard`) menampilkan tipe baru, placeholder/hint
  URL per channel, dan memberi tahu bila field URL sedang berupa bentuk
  teredaksi.

## File

- `src/lib/yur/alerts.js` — tipe baru, payload, parser Pushover, signer
  DingTalk, delivery per channel.
- `src/lib/yur/alertTargetSecrets.js` (baru) — redaksi URL push + helper
  respons API.
- `src/lib/settingsSecrets.js` — memakai helper redaksi bersama.
- `src/lib/yur/webhookDispatch.js` — opsi aditif `contentType`,
  `crossOriginCredentialBody`, body kosong tidak dikirim untuk
  `contentType: null`, opsi per job antrean.
- `src/shared/utils/ssrfGuard.js` — guard replay body kredensial pada redirect
  cross-origin (termasuk 301/302 saat `preservePostOnRedirect`) + kunci body
  `token`/`user`/`secret`.
- `src/app/(dashboard)/dashboard/profile/YurAlertTargetsCard.js` — pilihan
  tipe + hint/placeholder URL + pemberitahuan bentuk teredaksi.
- `src/lib/db/repos/settingsRepo.js` — komentar daftar tipe.
- `tests/unit/push-channels-20261225.test.js` (baru) — payload, redaksi,
  merge, wiring `dispatchAlerts → deliverWebhookOnce`, wire-level ServerChan,
  redirect cross-origin.
- `tests/unit/push-channels-routes.test.js` (baru) — round-trip route
  `GET /api/settings`, `GET /api/yur/alerts`, `PATCH /api/settings`.

## Rencana tes dan hasil

Perintah:

```bash
cd tests && npx vitest run unit/push-channels-20261225.test.js
cd tests && npx vitest run \
  unit/push-channels-20261225.test.js \
  unit/fase3-alerts-targets.test.js \
  unit/fase3-alerts-security-sidebar.test.js \
  unit/fase3-alerts-mcp-a2a.test.js \
  unit/faseb-flag-config.test.js \
  unit/settings-secret-redact.test.js \
  unit/webhook.test.js \
  unit/webhook-ssrf-pinning-1b.test.js \
  unit/webhook-test-route.test.js
```

Cakupan tes baru:

1. Daftar tipe dan bentuk payload Pushover/DingTalk/ServerChan.
2. `clipAlertText` memotong per byte UTF-8 tanpa memutus karakter; batas tiap
   channel.
3. Pushover: token/user dipindah dari query ke body form, URL tujuan bersih,
   `contentType` form-urlencoded, validasi token+user, pesan error tanpa nilai.
4. DingTalk: JSON teks, URL `secret` dihapus lalu `timestamp` + `sign`
   HMAC-SHA256 base64; tanpa secret URL tidak berubah.
5. ServerChan: SendKey di path, `title`/`desp` di query, body kosong,
   `contentType: null`.
6. Normalisasi tipe baru + penolakan tipe/URL tidak valid, userinfo, dan
   placeholder redaksi.
7. Redaksi API untuk tiga channel; bentuk target lama tetap; `secret`/token
   tidak bocor; `redactSettingsForResponse` konsisten; URL malformed
   fail-closed; userinfo diredaksi.
8. Merge mewarisi URL + secret HMAC asli dari bentuk teredaksi (persis dan
   edit parsial), dua target sejenis tidak tertukar, URL baru menang, marker
   tak dikenal tidak pernah tersimpan.
9. Wiring produksi `dispatchAlerts → deliverWebhookOnce` (DNS/fetch mock):
   URL, header, dan body nyata untuk tiga channel; target gagal tidak
   memblokir target lain; hasil tidak membocorkan kredensial; redirect
   cross-origin Pushover ditolak untuk 301/302/307/308; ServerChan wire-level
   tanpa `Content-Type`.
10. Route-level: `GET /api/settings` dan `GET /api/yur/alerts` tidak
    membocorkan kredensial; `PATCH /api/settings` toggle/edit parsial
    memulihkan URL + secret asli; target marker tak dikenal/userinfo dibuang.
