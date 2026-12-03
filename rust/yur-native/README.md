# yur-native

Addon napi-rs YurRouter. End state: **bindings** — caller JS selalu
mengimpor lewat `src/lib/yur/native.js`, yang memakai addon ini bila
ada dan fallback JS identik bila tidak. Addon tidak pernah wajib.

Status: **R5** (4 Des 2026) — R4 di bawah plus
`likelihood.js` (`likelihood.rs`: likelihood-ratio +
kalibrasi ROC), mesin XP `gamificationXp.js`
(`gamification_xp.rs`), inti matematika `fairshare.js`
(`fairshare.rs`: jendela bergulir/kredit/check/urutan;
state Map/flag tetap JS), validate+merge `keyRules.js`
(`key_rules.rs`; DB tetap JS), dan `powerFromModelId`
`ladder.js` (`ladder.rs`; DB/registry/localeCompare tetap
JS). Fallback identik di `native.js`, korpus + fuzz ROC di
`tests/unit/native-r5.test.js`, `cargo test` 60/60.

Sebelumnya **R4** (3 Des 2026) — R3 di bawah plus matematika
`freeScore.js` (`free_score.rs`: batas bawah Wilson, skor latensi
log-linear, peluruhan waktu, inti kombinasi `scoreFreeModel` —
normalisasi ulang bobot + penyusutan; verdict/koersi tetap JS)
dan inti murni `latency.js` (`latency.rs`: keputusan drift
terhadap baseline + rata-rata jalan baseline; string reason dan
pengukuran tetap JS). Fallback identik di `native.js`, korpus +
fuzz deterministik di `tests/unit/native-r4.test.js`, `cargo
test` 43/43. Selisih float native vs JS terukur maks 2,2e-16
(1 ulp) di 60 ribu kasus acak-terbatas. `intentClassifier.js`
sengaja belum di-port: semantik regex JS-nya (`\b` ASCII,
folding case Unicode) tidak punya padanan persis tanpa risiko
geser perilaku.

Sebelumnya **R3** (3 Des 2026) — R2 di bawah plus
`detectPiiSpans`/`luhnValid` (deteksi PII `piiMasking.js`, scanner
tangan tanpa crate regex, offset UTF-16; gerbang İ/Σ + surrogate
tunggal jatuh ke fallback JS) dan `liteText` (kompresi konteks
`contextCompression.js`). Fallback R3 adalah implementasi asli di
modul pemiliknya (bukan salinan di `native.js`); korpus + fuzz
deterministik di `tests/unit/native-r3.test.js`, `cargo test`
30/30. Bench VM: `detectPiiSpans` ~2 KB native ~3.700 vs fallback
~2.200 ops/s (~1,7x), `liteText` ~3 KB beberapa kali lebih cepat
(noise VM besar). LTO `fat` diukur dan ditolak: build 4,4→37,8 dtk,
ukuran binary identik.

Sebelumnya **R2 + wiring estimateTokens** (Fase 4 + Fase D, 2 Des 2026) —
`hello()` (R0),
`estimateTokens`/`familyOfClaim`/`tokenizerFingerprint` (R1, inti
sidik tokenizer Scan; di-wire ke `scan.js`; Fase D `estimateTokens`
juga di-wire ke `smartRouting.js` + `contextCompression.js`, yang
kini re-export unit ini — bukan dua salinan rumus lagi), plus R2:
`sha256Hex`/`responseCacheKey` (hash kunci cache exact-match,
di-wire ke `responseCache.js`; `stableStringify` tetap JS),
`percentile`/`estimateP95FromBuckets` (di-wire ke `prometheus.js`,
`healthCollector.js`, `freeScore.js`), `encodeGcf` (teks JSON
menyeberang, di-wire ke `gcf.js`; decode tetap JS),
`deduplicateLines`/`normalizeCommand` (inti RTK, di-wire ke
`rtk.js`; filter regex tetap JS), dan `sortPoolOrderIndices`
(sort batch katalog free-pool, di-wire ke
`open-sse/services/freePool/catalog.js`; `comparePoolOrder`
tunggal tetap JS). Korpus JS-vs-Rust identik dibuktikan di
`tests/unit/native-tokenizer.test.js` (R1) dan
`tests/unit/native-r2.test.js` (R2); `cargo test` 21/21.
Benchmark VM (`bench.mjs`, dua proses native vs fallback; VM
bersama sangat berisik, baca orde besaran): native konsisten
lebih cepat untuk `deduplicateLines` (~2-3,5x), `normalizeCommand`
(~1,9-2,8x), `encodeGcf` 100 baris (~1,2-2,5x), kunci cache kecil
(~1,5x), sort katalog 5000 (~1,2-1,3x); konsisten lebih lambat
untuk `estimateP95FromBuckets` (~0,1-0,2x — fungsi sangat kecil,
biaya napi mendominasi, absolutnya ~3-5 µs) dan `estimateTokens`
Fase D (native ~17,4 jt panggilan/dtk vs fallback ~264 jt/dtk,
~0,07x — JS murni di-inline JIT, absolut native ~57 ns/panggilan,
pemanggilnya 2x per request; yang dibeli satu sumber kebenaran,
bukan kecepatan per panggilan); sisanya campur/seri
dalam noise. Seperti R1: bukti bindings + kebenaran dulu,
kecepatan per unit dilaporkan apa adanya. `rust-anything gate`
tidak bisa jalan di crate ini (dibangun manual sejak R0, tidak
ada `rust-anything.json` hasil `bridge`); rustfmt/clippy tidak
terinstall di toolchain VM ini.

## Build lokal (tanpa @napi-rs/cli)

```sh
cd rust/yur-native
cargo test
cargo build --release
# Linux x64 glibc:
cp target/release/libyur_native.so yur-native.linux-x64-gnu.node
```

Loader mencari `yur-native.<triple>.node` di direktori ini
(triple napi-rs: `linux-x64-gnu`, `linux-arm64-gnu`, `darwin-arm64`,
`win32-x64-msvc`, `android-arm64`, …), atau path eksplisit dari env
`YUR_NATIVE_PATH`. File `.node` dan `target/` di-gitignore
(`rust/.gitignore`) — binary tidak disimpan di repo.

## Rancangan rilis (belum diterbitkan)

Pola napi-rs standar: satu paket per platform sebagai
`optionalDependencies` paket utama, masing-masing dengan `os`/`cpu`
(dan `libc` untuk linux) supaya npm hanya mengunduh binary yang cocok:

| Paket | os | cpu | libc |
|---|---|---|---|
| `@yurrouter/yur-native-linux-x64-gnu` | linux | x64 | glibc |
| `@yurrouter/yur-native-linux-arm64-gnu` | linux | arm64 | glibc |
| `@yurrouter/yur-native-darwin-arm64` | darwin | arm64 | — |
| `@yurrouter/yur-native-darwin-x64` | darwin | x64 | — |
| `@yurrouter/yur-native-win32-x64-msvc` | win32 | x64 | — |
| `@yurrouter/yur-native-android-arm64` | android | arm64 | — |

Catatan Termux: Node di Termux melaporkan `process.platform ===
"android"`, `arch === "arm64"`, jadi paket `android-arm64` yang akan
terpilih npm (bila `os: ["android"]`). Binary-nya harus dibangun untuk
target `aarch64-linux-android` (NDK) — **belum terbukti di HP**;
selama belum ada binary itu, Termux memakai fallback JS, yang memang
kontraknya. Detail + kebutuhan `package.json` utama ada di
`docs/baseline-2026-12-02.md`.
