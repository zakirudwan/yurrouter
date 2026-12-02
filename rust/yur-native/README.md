# yur-native

Addon napi-rs YurRouter. End state: **bindings** — caller JS selalu
mengimpor lewat `src/lib/yur/native.js`, yang memakai addon ini bila
ada dan fallback JS identik bila tidak. Addon tidak pernah wajib.

Status: **R1** (Fase 4, 2 Des 2026) — `hello()` (R0) +
`estimateTokens(chars)`, `familyOfClaim(claimed)`, dan
`tokenizerFingerprint(delta, claimed)` (inti sidik tokenizer Scan;
di-wire ke `scan.js` `scoreTokenizer`, evidence tetap di JS).
Korpus JS-vs-Rust identik dibuktikan di
`tests/unit/native-tokenizer.test.js`. Benchmark VM: `familyOfClaim`
native lebih cepat, `estimateTokens`/`tokenizerFingerprint` lebih
lambat dari fallback JS (biaya menyeberang napi + objek) — unit ini
bukti bindings + kebenaran, bukan kemenangan kecepatan; sidik hanya
dipanggil sekali per scan. `rust-anything gate` tidak bisa jalan di
crate ini (dibangun manual sejak R0, tidak ada `rust-anything.json`
hasil `bridge`).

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
