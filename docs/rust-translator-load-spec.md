# Batch #48: GET /api/translator/load (Rust sidecar)

Status: opt-in `YUR_API_RUST`, default-off. Read-only GET only; every other
method stays on Node through the existing fallback.

## Konteks + pilihan batch

Di atas `d1812572` (Batch #47 all-statuses, golden 3006/3006). Endpoint
`GET /api/translator/load`
(`src/app/api/translator/load/route.js`) membaca salah satu dari 8 file log
translator di bawah `<cwd>/logs/translator/` berdasarkan query `file`.
Batch ini mem-port route kecil read-only itu ke sidecar Rust dengan status dan
body JSON persis route JS.

## Referensi JS

- `src/app/api/translator/load/route.js`:
  - `GET(request)` (`route.js:5-45`).
  - `const { searchParams } = new URL(request.url); const file =
    searchParams.get("file");` (`route.js:7-8`).
  - Allowlist persis 8 nama (`route.js:15-24`):
    1. `1_req_client.json`
    2. `2_req_source.json`
    3. `3_req_openai.json`
    4. `4_req_target.json`
    5. `5_res_provider.txt`
    6. `6_res_openai.txt`
    7. `7_res_client.txt`
    8. `7_res_client.json`
  - `path.join(process.cwd(), "logs", "translator")` (`route.js:30`).
  - `fs.existsSync(filePath)` (`route.js:34`), lalu
    `fs.readFileSync(filePath, "utf-8")` (`route.js:38`).
- Guard: `src/dashboardGuard.js` (`PROTECTED_API_PATHS` memuat
  `"/api/translator"` di baris 183; `/api/translator/load` **tidak**
  terdaftar di `LOCAL_ONLY_PATHS` baris 188-218).

## Semantik route

| Kondisi | Status | Body (urutan kunci persis) |
|---|---:|---|
| `file` tidak ada / kosong / `file` tanpa `=` | 400 | `{"success":false,"error":"File parameter required"}` |
| `file` tidak termasuk allowlist 8 nama persis | 400 | `{"success":false,"error":"Invalid file name"}` |
| File di allowlist tetapi `<cwd>/logs/translator/<file>` tidak ada | 404 | `{"success":false,"error":"File not found"}` |
| File ada dan terbaca UTF-8 | 200 | `{"success":true,"content":"<isi file>"}` |
| Error baca lain (mis. direktori / EISDIR) | 500 | `{"success":false,"error":"<error.message JS>"}` — di Rust fallback Node utuh |

Catatan decode query:

- `searchParams.get("file")` mengambil nilai **pertama**; duplikat `file=` yang
  kedua diabaikan.
- `+` di query menjadi spasi, `%XX` di-decode; kunci `%66ile` juga dikenali.
- Fragmen `#...` dibuang sebelum query diparse (perilaku `new URL()` JS dan
  `http::Uri` Hyper sama — diverifikasi golden).
- Nama allowlist dibandingkan case-sensitive dan tanpa normalisasi trailing
  slash; traversal (`../`), path absolut, `%00`, dsb. ditolak 400 oleh
  allowlist sebelum menyentuh filesystem.
- Nama file di luar allowlist ditolak 400 sebelum filesystem disentuh (tidak
  pernah dibaca). Seperti route JS, bila path allowlist itu sendiri merupakan
  symlink, target symlink diikuti (`existsSync`/`readFileSync` JS dan
  `fs::metadata`/`fs::read` Rust sama-sama mengikuti symlink; tidak ada
  canonicalization di kedua sisi).

## Implementasi Rust

`rust/yur-sidecar/src/translator_load.rs`:

- `ALLOWED_FILES: [&str; 8]` — urutan dan isi persis `allowedFiles` JS.
- `error_response(status, message)` dan `success_response(content)` membangun
  `serde_json::Map` dengan urutan kunci eksplisit `success` lalu `error` /
  `success` lalu `content` (`Cargo.toml` mengaktifkan feature `preserve_order`
  untuk `serde_json`).
- `response_in(base: &Path, file: Option<&str>) -> Option<(u16, Value)>`:
  - `None`/string kosong -> 400 `File parameter required`.
  - Bukan anggota `ALLOWED_FILES` -> 400 `Invalid file name`.
  - `std::fs::metadata(base/logs/translator/file)` gagal (termasuk EACCES,
    sama dengan `fs.existsSync` yang mengembalikan false) -> 404
    `File not found`.
  - Path ada tetapi bukan file biasa (mis. direktori) -> `None` (fallback Node
    agar pesan error 500 EISDIR persis OS/Node).
  - `std::fs::read` gagal atau byte bukan UTF-8 valid -> `None` (fallback
    Node; Rust tidak menebak penggantian karakter `readFileSync("utf-8")`).
  - Sukses -> 200 `{success:true, content}`.
- `route_response(file: Option<&str>)`: mengambil `std::env::current_dir()`;
  cwd gagal atau non-UTF8 -> `None` (fallback Node). Kontrak fallback: `None`
  di `api_batch2` menjadi `Batch2::Fallback` sehingga Node melayani route
  penuh. Tidak pernah menulis/menghapus file.

## Wiring `main.rs`

- `mod translator_load;` (`rust/yur-sidecar/src/main.rs:48`).
- Route `.route("/api/translator/load", any(api_route))`
  (`main.rs:378`).
- Masuk `API_BATCH_PATHS` (`main.rs:531`) dan `API_BATCH2_PATHS`
  (`main.rs:1094`), subpath `is_api_batch_path` (`main.rs:620`), daftar
  pre-public duplicate-header fallback (`main.rs:5379`).
- Variant baru `Batch2::Reply(StatusCode, serde_json::Value)`
  (`main.rs:1376`) dirender di `api_batch2` (`main.rs:2351-2356`) dan
  helper Batch2 lain (`main.rs:4379-4384`) sebagai `json_response` + status
  sesuai + header `Vary: Origin`.
- Dispatch arm `api_batch2` (`main.rs:1448-1462`): memanggil
  `query_param(query, "file")` lalu `translator_load::route_response`;
  `Some((status, v))` -> `Batch2::Reply`, `None` -> `Batch2::Fallback`.
- `is_proxy_path` memakai `is_api_batch_path`; unit test `is_proxy_path`
  (`main.rs:5777-5785`) menguji path persis, kapital + trailing slash,
  subpath, traversal, `%2e%2e`, tetangga `load-other`, dan `/api/translator/save`.
- Unit test modul: allowlist/urutan, 400 kosong/hilang, 400 nama invalid,
  404 file tidak ada, 200 urutan kunci + isi UTF-8, file kosong -> content
  `""`, direktori/non-UTF8 -> `None`.

## Guard/auth (security notes)

- `/api/translator/load` berada di bawah `PROTECTED_API_PATHS`
  `/api/translator` (`src/dashboardGuard.js:183`), **bukan**
  `LOCAL_ONLY_PATHS`:
  - tanpa kredensial -> 401 `{"error":"Unauthorized"}` + `Vary: Origin`;
  - `x-9r-cli-token` sah -> 200 di mana pun;
  - cookie sesi valid (termasuk klaim non-lokal) -> 200;
  - `requireLogin=false` -> hanya request lokal murni yang 200; Origin asing
    tetap 401;
  - mode publik (`YUR_PUBLIC_MODE=1`) -> 404 `{"error":"Not found"}`.
- Input `file` tidak pernah dipakai langsung sebagai path: hanya 8 string
  konstan di allowlist; path absolut/traversal/`%00`/kasing beda ditolak 400
  sebelum `fs::metadata`/`fs::read`.
- **Catatan keamanan (perilaku JS yang dipertahankan persis):** symlink pada
  salah satu dari 8 path allowlist akan diikuti ke targetnya, sama seperti
  route JS (`route.js:34-38`); Rust tidak melakukan canonicalization atau
  pembatasan target symlink karena itu akan menyimpang dari referensi.
  Risiko ini hanya bisa dikendalikan oleh siapa yang bisa menulis ke
  `<cwd>/logs/translator` (filesystem server sendiri). Ada juga jendela TOCTOU
  antar `metadata` dan `read` yang sama seperti JS; bila `read` gagal, Rust
  fallback ke Node yang memutuskan status akhir. Tidak ada perubahan auth/guard
  atau izin filesystem dibanding route JS.
- Hanya GET yang dilayani; POST/PUT/DELETE/HEAD, varian path (kapital,
  trailing slash, subpath, persen-encode), dan header `x-yur-public` ganda
  fallback Node lewat proxy.
- Tidak ada perubahan auth/guard, `custom-server.js`, atau penanganan
  `X-Forwarded-For`.
- Seperti route JS aslinya, respons 200 memuat isi file log translator
  (dapat berisi prompt/respons)； dilindungi guard yang sama dengan route JS.

## File yang diubah/ditambah

- `rust/yur-sidecar/src/translator_load.rs` (baru): allowlist, `response_in`,
  `route_response`, 7 unit test.
- `rust/yur-sidecar/src/main.rs`: mod, route, daftar batch, subpath,
  `Batch2::Reply`, dispatch, unit test `is_proxy_path`.
- `rust/yur-sidecar/scripts/golden-api.mjs`: opsi `cwd` pada `startSidecar`,
  `path.resolve(bin)`, blok golden Batch #48 (68 check baru),
  `EXPECTED_GOLDEN_TOTAL = 3074`.
- `rust/yur-sidecar/scripts/bench-batch48-fixture.mjs`,
  `bench-batch48.mjs`, `bench-batch48-results-20261226.json`.
- `docs/rust-translator-load-spec.md`, `docs/rust-parity-ledger.md`,
  `CHANGELOG.md`.

## Rencana uji (golden diferensial)

Referensi = `src/app/api/translator/load/route.js` asli diimpor lewat `jiti`
(alias `@` -> `src`, `open-sse` -> `open-sse`) dengan `process.chdir(cwd)`
sama seperti child sidecar. Sidecar dijalankan dengan `cwd` temp berisi
`logs/translator`.

1. Source assert `route.js` (import, pesan error, path join, console.error)
   dan `dashboardGuard.js` (`/api/translator` ada, `/api/translator/load`
   tidak local-only) + allowlist diparse dari sumber = 8 nama.
2. 8 file allowlist masing-masing: 200, `Vary: Origin`, body byte-identik
   referensi JS, kunci `["success","content"]`; termasuk isi UTF-8 multi-byte,
   `\r\n`, tab, NUL, U+2028/U+2029, BOM, dan file kosong. Tanpa fallback.
3. Parameter tidak ada / `file=` / `file` tanpa `=`: 400 body persis.
4. Nama invalid (di luar allowlist, traversal, trailing slash, path absolut,
   huruf besar, `%00`, plus/spasi): 400 body persis; file terlarang berisi
   sentinel tidak pernah muncul di respons.
5. File di allowlist yang tidak ada: 404 body persis; cwd tanpa direktori
   `logs/translator`: 404 (bukan fallback).
6. Decode query: `%2E`, kunci `%66ile`, query lain, duplikat `file` (pertama
   menang; pertama invalid -> 400), fragmen `#frag` diabaikan.
7. Guard/auth: anon 401, CLI token 200, sesi non-lokal 200 (bukan
   local-only), `requireLogin=false` lokal 200 / Origin asing 401, mode
   publik 404.
8. Kasus tak tercerminkan -> fallback Node utuh: path berupa direktori dan
   file non-UTF8 (lalu pulih setelah dikembalikan), POST/PUT/DELETE, kapital,
   trailing slash, subpath, persen-encode path, HEAD, header `x-yur-public`
   ganda.

## Bench Node vs Rust (26 Des 2026)

Perintah:
`node rust/yur-sidecar/scripts/bench-batch48.mjs --node-port 20297 --node-pid 1808812 --sidecar-port 20298 --sidecar-pid 1809139 --rounds 5 --out rust/yur-sidecar/scripts/bench-batch48-results-20261226.json`

Setup: fixture `bench-batch48-fixture.mjs` (DB SQLite `requireLogin=false`,
`sessionVersion=3`, 8 file allowlist di `<cwd>/logs/translator`), Node
24.22.3 `.next/standalone/custom-server.js` vs release sidecar dengan
`YUR_API_RUST=1`; kedua proses memakai cwd yang sama (Next standalone chdir ke
direktori `custom-server.js`). 5 run interleaved, warmup 50, N=2000 (c=1) /
N=3000 (c=8), HTTP hop penuh, `/proc/<pid>` untuk CPU/RSS. Respons kedua
target byte-identik 225 B sha256
`56e9cfc3e887d5c2142298b93b40cd1e71202717b9f24ec62866593a0fac31dd`.

| Skenario | Node median rps | Rust median rps | Rasio rps | p95 Node ms | p95 Rust ms | Rasio p95 | CPU/req Node ms | CPU/req Rust ms | RSS median Node MB | RSS median Rust MB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| c=1 | 1109,51 | 4808,22 | 4,33x | 1,105 | 0,254 | 0,23x | 1,215 | 0,130 | 527,7 | 12,3 |
| c=8 | 1216,55 | 19231,16 | 15,81x | 10,859 | 0,884 | 0,08x | 0,940 | 0,100 | 599,2 | 12,3 |

- CPU/req ratio 0,11x di c=1 dan c=8.
- `finalStats`: Node RSS 626.316 KB, peak 628.352 KB (~613,6 MB); Rust RSS
  13.144 KB, peak 13.144 KB (~12,8 MB) — ~48x lebih kecil.
- Hasil mentah:
  `rust/yur-sidecar/scripts/bench-batch48-results-20261226.json`.

## Verifikasi

- `cargo fmt -- --check` -> 0
- `cargo clippy --offline --all-targets -- -D warnings` -> 0
- `cargo test --offline` -> `233 passed; 0 failed`
- `cargo build --offline --release` -> 0
- Golden release:
  `node rust/yur-sidecar/scripts/golden-api.mjs rust/yur-sidecar/target/release/yur-sidecar`
  -> `golden-api: 3074/3074 pass`
- `git diff --check` -> 0
