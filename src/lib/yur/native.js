// YurRouter — loader addon Rust (R0, Fase 4, 2 Des 2026).
//
// End state: bindings. Caller mengimpor dari sini untuk selamanya;
// di belakangnya bisa addon napi-rs (rust/yur-native) atau fallback JS
// dengan perilaku identik. Addon TIDAK pernah wajib: platform tanpa
// binary (mis. Termux sebelum paket android-arm64 terbukti), binary
// rusak, atau hasil hello() tidak cocok → fallback, tanpa throw.
//
// Urutan kandidat:
//   1. Env YUR_NATIVE_PATH — override eksplisit (dev/test). Kalau env
//      ini diset, HANYA path itu yang dicoba: gagal = fallback, tidak
//      diam-diam memakai binary lain.
//   2. Paket optionalDependencies `@yurrouter/yur-native-<triple>`
//      (rancangan rilis; belum diterbitkan — lihat
//      docs/baseline-2026-12-02.md).
//   3. Build lokal `rust/yur-native/yur-native.<triple>.node`
//      (hasil cargo + salin manual, atau @napi-rs/cli nanti).
//
// Server-only. Belum di-wire ke route mana pun di R0; saat nanti
// diimpor dari kode yang di-bundle Next, require dinamis ini mungkin
// perlu perlakuan eksternal (serverExternalPackages / webpackIgnore
// seperti open-sse/services/lazyRuntime.js) — buktikan saat wiring,
// jangan diasumsikan.

import { createRequire } from "module";

const HELLO = "hello from yur-native";

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    // napi-rs membedakan glibc/musl di nama paket linux.
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Abaikan: default gnu, kandidat yang salah hanya gagal muat
      // lalu jatuh ke fallback.
    }
    return `linux-${arch}-${libc}`;
  }
  if (platform === "android") return `android-${arch}`;
  if (platform === "darwin") return `darwin-${arch}`;
  if (platform === "win32") return `win32-${arch}-msvc`;
  return `${platform}-${arch}`;
}

function candidates() {
  const override = process.env.YUR_NATIVE_PATH;
  if (override) return [override];
  const triple = platformTriple();
  return [
    `@yurrouter/yur-native-${triple}`,
    `../../../rust/yur-native/yur-native.${triple}.node`,
    "../../../rust/yur-native/yur-native.node",
  ];
}

let addon = null;
let loadError = null;

try {
  const require = createRequire(import.meta.url);
  const errors = [];
  for (const candidate of candidates()) {
    try {
      const loaded = require(candidate);
      if (typeof loaded?.hello !== "function" || loaded.hello() !== HELLO) {
        throw new Error(`addon ${candidate} tidak menjawab hello() yang diharapkan`);
      }
      addon = loaded;
      break;
    } catch (error) {
      errors.push(`${candidate}: ${error?.message || error}`);
    }
  }
  if (!addon) loadError = errors.join("; ");
} catch (error) {
  // createRequire sendiri gagal (mis. dibundle untuk browser): fallback.
  loadError = String(error?.message || error);
}

/** true bila addon Rust termuat dan lolos validasi hello(). */
export function isNative() {
  return addon !== null;
}

/** Alasan addon tidak dipakai (null bila native aktif). Buat diagnostik. */
export function nativeLoadError() {
  return loadError;
}

/** R0: bukti binding hidup. Hasil identik native maupun fallback. */
export function hello() {
  return addon ? addon.hello() : HELLO;
}
