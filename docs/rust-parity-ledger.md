# Ledger paritas rewrite Rust YurRouter (gate Rust Anything)

Aturan (skill rust-anything, whole-app): rekam perilaku lama dulu
(record), putar ulang lawan port (replay/diff) wajib 100% sebelum
deploy/aktivasi unit mana pun. Mismatch = bug port, bukan bug
rekaman; rekaman hanya berubah dengan persetujuan user + alasan
tercatat (known-diffs). Fallback rate (porsi kasus yang masih
dijawab JS/Node) hanya boleh turun. Lift/single-binary ditolak
selama fallback > 0 atau ada unit gagal gate.

## Cara rekam-putar yang dipakai di repo ini
- API: `rust/yur-sidecar/scripts/golden-api.mjs` — korpus kasus
  direkam dari JS hidup (route asli diimpor apa adanya), diputar
  lawan sidecar Rust; jalan di CI (`.github/workflows/ci.yml`).
- yur-core: `rust/yur-core/scripts/golden-diff.mjs` + contoh golden.
- yur-db: `rust/yur-db/scripts/golden-diff.mjs` (DB WAL node:sqlite,
  JWT node:crypto).
- Executor/translator: golden fixture per format di crate masing-masing.
- Subset yang belum bisa dicerminkan persis TIDAK ditebak: fallback
  Node utuh di belakang flag (YUR_API_RUST / YUR_API_RUST_WRITE /
  YUR_SIDECAR / YUR_NATIVE_<UNIT>), default mati/opt-in.

## Angka paritas per batch (golden lawan JS hidup, dari commit)
| Commit | Golden | Paritas |
|---|---|---|
| 7d9cf82 | 39/39 | 100% |
| da514e2 | 76/76 | 100% |
| d6c3d16 | 96/96 | 100% |
| f5d2777 | 112/112 | 100% |
| e0a6057 | 142/142 | 100% |
| executor batch1 | 224/224 | 100% |
| translator pivot | 83/83, 82/82 | 100% |
| 2cfd158 | 217/217 | 100% |
| 9f83843 | 286/286 | 100% |
| c01f361 | 323/323 | 100% |
| b105b41 | 396/396 | 100% |
| d17401b | 447/447 | 100% |
| d538e85 | 518/518 | 100% |
| 9261a9d | 603/603 | 100% |
| 247d281 | 648/648 | 100% |
| 5b00828 | 695/695 | 100% |
| e19fd5a | 807/807 | 100% |
| 7fd0e23 | 879/879 | 100% |
| 18eba6f | 930/930 | 100% |
| 2b2fa28 | 959/959 | 100% |
| 7f40c64 | 1000/1000 | 100% |
| 9b5d8db | 1043/1043 | 100% |
| 1a1b1fb | 1087/1087 | 100% |
| 9073cad | 1146/1146 | 100% |
| a7077fc | 1208/1208 | 100% |
| a150ecb | 1242/1242 | 100% |
| f7ca557 | 1282/1282 | 100% |
| e8982a2 | 1320/1320 | 100% |
| 5871950 | 1373/1373 | 100% |
| 6f983bd (batch24) | 1393/1393 | 100% |
| e76d3fe (batch25 pxpipe/headroom) | golden batch ini BELUM jalan | gate BELUM lolos — tidak deploy/aktivasi |
| bcf7f7c (batch26 tunnel-status) | 1446/1446 | 100% |
| batch27 tags/search/presets + fix REVISE | 1488/1488 | 100% kasus terekam; preview/health/presets-POST tetap fallback Node |
| allowlist C2/C3 port disabled Rust (20 Des 2026, belum commit) | 1499/1499 | validasi tulis + trim/case GET/POST/DELETE disabled; DELETE multi-varian tetap fallback Node |
| SSRF2 masking port Rust + chart bracket (20 Des 2026, belum commit) | 1512/1512 | maskRelaySecret persis JS (userinfo/multi/case/encoded/hash/JSON/header) di maskPool+redactUrl, restore termasking bentuk apa pun fallback Node; chart referensi di-bracket now sebelum/sesudah request |

## Status gate keseluruhan (18 Des 2026)
- Paritas kasus terekam: 1512/1512 = 100% (SSRF2 masking port Rust; batch25 pxpipe/headroom belum punya kasus golden, gate-nya tetap belum lolos).
- Batch fondasi RTK (18 Des 2026): total golden-api dikunci persis
  1512 di script-nya; filter regex RTK sengaja TIDAK diport ke Rust
  batch ini (risiko paritas/ReDoS regex belum bergolden per filter)
  — fondasi cap JS + golden dedup/normalize native existing dulu.
  Belum ada modul 9router-rs teradopsi (tabel registry adopsi di
  docs/rust-9router-rs-adoption.md masih kosong — itu tabel
  pencatatan, bukan modul kode).
- Fallback rate: BELUM nol — ±192 route-method asli belum tersentuh
  (dari 244 file route.js), executor/translator penuh belum,
  switch penulis DB belum, tunnel state proses Node belum.
- Aktivasi produksi: TIDAK. Semua flag default mati/opt-in;
  pale-tide/hermes-orkut menjalankan Node/JS.
- Syarat aktivasi per unit: golden batch itu 100% + reviewer +
  CI hijau. Syarat lift: fallback 0 + semua gate lolos + tes
  HP/Termux + pale-tide + hermes-orkut.

## Batch system-inject (21 Des 2026)
- Unit: `injectSystemPrompt` (open-sse/rtk/systemInject.js) ->
  plan Rust 0/1 op (rust/yur-native/src/system_inject.rs) dari
  proyeksi field napi (tanpa body utuh; content hanya
  system/developer), JS apply ke referensi asli. Flag
  YUR_NATIVE_SYSTEM_INJECT=1 persis, default mati/JS asli.
  Fallback JS asli sekali bila proyeksi/addon/envelope tidak layak
  (getter/proxy/non-polos/lone-surrogate/cap 1MiB/10000 item);
  apply throw fail-open tanpa fallback ganda.
  CLAUDE_SYSTEM_PROMPT dipasok JS di proyeksi.
- Golden: 375 kasus direkam JS hidup
  (rust/yur-native/scripts/gen-system-inject-golden.mjs ->
  fixtures/system-inject-golden.json; dispatch/chat/responses/
  claude/gemini/kiro/unicode/tool-urutan), replay Rust 375/375 +
  vitest differential flag on/off identik JSON+identitas
  (tests/unit/native-system-inject.test.js, masuk allowlist CI).
- Bench (scripts/bench-system-inject.mjs, warmup sekuensial):
  L1 plan murni dan L2 penuh (proyeksi+envelope+apply) KALAH gate
  1.5x lawan JS di semua ukuran (kecil L2 0.18x, sedang 0.16x,
  besar 0.05x, claude-array 0.01x; angka VM 21 Des 2026).
  Kesimpulan jujur: TIDAK di-wire default; flag tetap opt-in,
  default injector JS asli. Envelope JSON memang lebih mahal
  daripada mutasi JS langsung untuk unit sekecil ini.
- REVISE reviewer (21 Des 2026): proyeksi sadar-dispatch (P2) —
  nilai tak terpakai tidak menyeberang: input string tag saja
  tanpa nilai, Kiro content hanya target pertama (item sesudah
  target + currentMessage tidak dibaca), system/gemini/messages/
  input content hanya cabang terpilih (Gemini hanya holder+key
  terpilih, snake dari kepemilikan hasOwnProperty), sniff
  tag/keberadaan/enum (role/type/format/position). Getter/huge/
  lone-surrogate di cabang tak terpakai tidak lagi memicu
  fallback. P3: hole array berproto (nilai warisan
  Array.prototype[i]) -> fallback JS asli; bench nol ukuran
  gate -> kesimpulan non-gate, tidak klaim lulus. Golden 375
  diregen dari JS hidup (expected tidak berubah, total byte
  proyeksi 240523 -> 202783), replay Rust + differential
  flag on/off + fuzz 20000 kasus mismatch 0. Bench ulang tetap
  KALAH gate 1.5x di 4/4 ukuran gate (L2 kecil 0.17x, sedang
  0.06x, besar 0.11x, claude-array 0.05x; VM 21 Des 2026):
  flag tetap opt-in, default injector JS asli.
