# Spec batch: Proxy pool health sweeper

Tanggal: 25 Desember 2026
Repo: `/home/boxd/projects/yurrouter` (branch `gentcode/rust-sse-optin`)
Referensi upstream: 9RouterX commit
`204e6d5d55ba2de8168b4c0b6b8c3c8c69cadb4d` ("feat(proxy-pools): sweep pool
health behind PROXY_HEALTH_SWEEPER", MIT).

## Tujuan

Menambah pemantau kesehatan berkala untuk proxy pool YurRouter, default
**OFF**, sehingga operator bisa memilih menyalakan sweep yang:
- memeriksa semua pool aktif secara berkala,
- mencatat hasil ke field yang sudah dipakai UI/database (`testStatus`,
  `lastTestedAt`, `lastError`),
- menghitung kegagalan beruntun (`healthFailures`),
- menonaktifkan pool (`isActive: false`) setelah kegagalan beruntun mencapai
  ambang batas.

Tidak mengganti "Health Check" manual di dashboard (tombol itu tetap memanggil
`POST /api/proxy-pools/:id/test` per pool dan menonaktifkan pada kegagalan
pertama secara eksplisit).

## Kontrak environment

Sama dengan upstream, ditambah guard interval agar aman untuk timer Node:

| Variabel | Default | Arti |
|---|---|---|
| `PROXY_HEALTH_SWEEPER` | OFF | Aktif hanya bila nilai trim+lowercase adalah `1`, `true`, `yes`, atau `on`. Nilai lain (termasuk kosong/absen) = tidak start, tidak membaca pool, tidak menulis apa pun. |
| `PROXY_HEALTH_INTERVAL` | `30m` | Durasi format Go (`30m`, `1h30m`, `90s`, `500ms`, `1.5h`). Nilai tidak valid, nol, negatif, di bawah 1 ms, atau di atas batas timer Node (`2^31-1` ms) → default 30 menit. Sweep pertama menunggu satu interval penuh. |
| `PROXY_HEALTH_THRESHOLD` | `3` | Integer ≥ 1. Nilai tidak valid atau < 1 → default 3. |

Config dibaca saat `startProxyHealthSweeper()` dipanggil dari
`src/instrumentation.js` saat boot server Node.

## Ruang lingkup probe

Satu sweep:
1. `getProxyPools()` dari `src/lib/db/repos/proxyPoolsRepo.js`.
2. Pool yang diprobe hanya pool dengan:
   - `id` string non-kosong,
   - `isActive === true`,
   - `autoHealth !== false` (opt-out per pool; field kompatibel dengan
     upstream, dibaca dari baris tersimpan/import — belum ada jalur tulis
     lewat API/UI, hanya import DB atau update langsung),
   - `proxyUrl` bertipe string dan non-kosong setelah trim (nilai non-string
     seperti `{}`/angka dilewati).
3. Pool non-aktif, pool yang opt-out, dan pool tanpa URL dilewati tanpa
   probe dan tanpa update.
4. Probe paralel maksimum **8 worker**, timeout **12 detik** per request.
5. Probe standar (non-relay): `testProxyUrl` dengan `method: "GET"`,
   `localCaller: false` (target publik strict DNS), target utama
   `https://www.google.com/generate_204`, lalu target sekunder
   `https://cloudflare.com/cdn-cgi/trace` hanya bila target utama gagal.
   Proxy dianggap hidup bila salah satu memberi status 2xx (`res.ok`).
6. Probe relay (`type` salah satu `vercel`, `cloudflare`, `deno`,
   `netlify`): request `GET` ke endpoint relay tanpa parameter
   `relay_secret` di URL, header `x-relay-target: https://httpbin.org`,
   `x-relay-path: /get`, dan `x-relay-secret` bila ada, dengan
   `redirect: "error"`. Seperti test route yang sudah ada, tetapi timeout
   12 detik dan tanpa menulis secret ke log/DB.

## Transisi status per pool

`healthFailures` dinormalisasi: angka finite > 0 → `Math.floor`, selain itu 0.

- **Sukses**:
  - Bila `testStatus === "active"`, `lastError` null/undefined, dan
    `healthFailures === 0`: tidak ada update (tidak ada churn `updatedAt`).
  - Selain itu update:
    ```json
    { "testStatus": "active", "lastTestedAt": "<ISO now>",
      "lastError": null, "healthFailures": 0 }
    ```
- **Gagal**:
  - `nextFailures = healthFailures + 1`.
  - `error` = pesan probe yang sudah di-mask dengan `maskRelaySecret`
    (fallback `Proxy test failed with status <status>`), sehingga
    `relay_secret`/userinfo di pesan error tidak pernah tersimpan/terbaca.
  - Update selalu:
    ```json
    { "testStatus": "error", "lastTestedAt": "<ISO now>",
      "lastError": "<masked error>", "healthFailures": <nextFailures> }
    ```
  - Bila `nextFailures >= threshold`, tambahkan `"isActive": false`
    (pool dinonaktifkan). Pool yang sudah non-aktif tidak diprobe lagi sampai
    operator mengaktifkannya kembali atau menjalankan test manual (test manual
    yang sukses juga mengaktifkan kembali pool).

Kegagalannya berurutan: sukses mereset `healthFailures` ke 0. Ambang hanya
menonaktifkan, tidak pernah menghapus pool.

Sebelum menulis hasil, sweep membaca ulang daftar pool: bila snapshot pool
berubah selama probe (mis. `proxyUrl` diperbaiki, pool diaktifkan lagi,
`autoHealth` dimatikan, atau status diubah manual), update untuk pool itu
dilewati agar hasil probe lama tidak menimpa state baru. Update yang
mengembalikan `null` (baris sudah hilang) tidak dihitung sebagai `updated`.

## Logging dan keamanan

- Log hanya berisi jumlah dan id pool (`proxy health sweep: update pool <id>
  failed`, `proxy health sweep: pools=… probed=… updated=… disabled=…`),
  tidak pernah `proxyUrl`, kredensial, atau teks error dari URL proxy.
  Kegagalan list/start juga hanya dicatat generik tanpa pesan error mentah.
- Error yang ditulis ke `lastError` selalu melalui `maskRelaySecret`.
- Probe berjalan di server, tidak membuka endpoint baru; route proxy-pools
  yang ada tidak berubah.
- `sweepProxyPools` menangkap error daftar/update/probe per pool sehingga
  kegagalan sweep tidak pernah melempar keluar atau memblokir request.
- Overlap dicegah (`sweepInFlight`): tick yang datang saat sweep sebelumnya
  masih berjalan dilewati. Ini penjaga per-proses; deployment multi-proses
  yang berbagi DB yang sama belum punya lock lintas-proses.
- Timer memakai `.unref()` supaya tidak menahan proses. Memanggil
  `startProxyHealthSweeper()` dengan config disabled saat timer aktif akan
  menghentikan timer lama dan mengembalikan `null`; panggilan enabled kedua
  mengembalikan config aktif pertama tanpa membuat timer baru.
- Field baru di dalam kolom JSON `proxyPools.data` (`healthFailures`,
  `autoHealth`) tetap melewati mirror Rust sidecar (`api::pool_row`
  pass-through; `nodes_pools_mut` mengizinkan extra key non-secret).
  Tidak ada perubahan Rust.

## File

- `src/lib/network/proxyHealthSweeper.js` — config, parser durasi, probe,
  transisi, sweep, timer start/stop.
- `src/lib/network/proxyTest.js` — opsi aditif `method` (`HEAD` default,
  `GET` untuk sweeper) + pembatalan body respons sebelum return.
- `src/instrumentation.js` — panggil `startProxyHealthSweeper()` saat boot
  (fail-open).
- `.env.example` — dokumentasi tiga env var.
- `CHANGELOG.md` — catatan rilis fitur.
- `docs/upstream-parity-ledger.md` — catat adopsi dan item ditunda yang
  tersisa.
- `tests/unit/proxy-health-sweeper.test.js` — tes perilaku config, parser,
  filter, threshold, reset, mask, concurrency, relay/non-relay probe,
  start/stop gate, tidak ada update/churn saat sehat.
