// YurRouter — loader addon Rust (R0 hello + R1 hitung token & sidik
// tokenizer, Fase 4, 2 Des 2026).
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
// Server-only. R1 di-wire ke scan.js (sidik tokenizer); require
// dinamis ini mungkin perlu perlakuan eksternal saat di-bundle Next
// (serverExternalPackages / webpackIgnore seperti
// open-sse/services/lazyRuntime.js) — buktikan di build, jangan
// diasumsikan. Fallback JS di bawah identik dengan Rust, jadi
// kegagalan muat addon tidak pernah mengubah hasil.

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

// ─── R1: hitung token + sidik tokenizer ───────────────────────────────────
//
// Port rust-anything satu unit: perilaku asli direkam dari
// smartRouting/contextCompression.estimateTokens dan inti murni
// scan.js scoreTokenizer, lalu dibuktikan identik lewat korpus
// JS-vs-Rust (tests/unit/native-tokenizer.test.js). Normalisasi
// input JS (koersi `|| 0`, `String(...)`, `Number(...)`) tinggal di
// wrapper ini supaya Rust menerima tipe bersih dan hasil tepinya
// (NaN, null, string angka, surrogate tunggal) sama persis.
// Delegasi per fungsi: addon lama yang belum punya fungsi R1 tetap
// dipakai untuk hello(), fungsi barunya jatuh ke fallback.

function nativeFn(name) {
  return addon && typeof addon[name] === "function" ? addon[name] : null;
}

/**
 * Estimasi token dari karakter (~4 karakter/token, heuristik umum).
 * Sama persis dengan smartRouting.estimateTokens /
 * contextCompression.estimateTokens — wiring ke sana menyusul,
 * R1 hanya menyediakan unitnya di sini.
 */
export function estimateTokens(chars) {
  const n = chars || 0;
  const fn = nativeFn("estimateTokens");
  if (fn && typeof n === "number") return fn(n);
  return Math.max(1, Math.ceil(n / 4));
}

// Keluarga model -> kata kunci identitas (tes identitas + bocoran di
// scan.js memakai tabel yang sama). Urutan pemeriksaan menentukan
// hasil bila klaim menyebut dua keluarga: yang lebih dulu menang.
// Cermin Rust: FAMILIES di rust/yur-native/src/lib.rs.
export const FAMILY_KEYWORDS = {
  claude: ["claude", "anthropic"],
  gpt: ["gpt", "openai", "chatgpt"],
  gemini: ["gemini", "google"],
  deepseek: ["deepseek"],
  llama: ["llama", "meta ai"],
  qwen: ["qwen", "alibaba"],
  kimi: ["kimi", "moonshot"],
  mistral: ["mistral"],
  grok: ["grok", "xai"],
};

function familyOfClaimFallback(claimed) {
  const s = claimed.toLowerCase();
  for (const [family, keywords] of Object.entries(FAMILY_KEYWORDS)) {
    if (keywords.some((k) => s.includes(k))) return family;
  }
  return null;
}

/** Keluarga yang diklaim dari id/nama model (null bila tak dikenali). */
export function familyOfClaim(claimed) {
  const s = String(claimed || "");
  const fn = nativeFn("familyOfClaim");
  if (fn) {
    try {
      return fn(s);
    } catch {
      // napi String menolak surrogate tunggal yang sah di JS —
      // fallback memberi hasil yang sama dengan kode asli.
    }
  }
  return familyOfClaimFallback(s);
}

// Referensi delta prompt_tokens (probe B - A) per keluarga, diukur
// langsung. Keluarga yang belum terukur tidak ada di tabel (tes jadi
// "tidak dapat disimpulkan", bukan gagal).
export const TOKENIZER_REFERENCE = {
  // gemini: 19 — diukur live 2026-12-01 via Antigravity (ag/gemini-2.5-flash),
  //   2x run: A=2115, B=2134 (termasuk buffer +2000 router; delta stabil 19).
  gemini: 19,
  // llama: 38 — diukur live 2026-12-01 via AI Horde anon key
  //   (aihorde/koboldcpp/L3-8B-Stheno-v3.2-Q5_K_M), 2x run: A=2040, B=2078.
  llama: 38,
};

function tokenizerFingerprintFallback(delta, claimed) {
  const family = familyOfClaimFallback(claimed);
  const reference = family ? TOKENIZER_REFERENCE[family] : null;
  if (reference === null || reference === undefined) {
    return { family, reference: null, tolerance: null, diff: null, result: "inconclusive" };
  }
  const tolerance = Math.max(3, Math.round(Math.abs(reference) * 0.2));
  const diff = Math.abs(delta - reference);
  return {
    family,
    reference,
    tolerance,
    diff,
    result: diff <= tolerance ? "pass" : "fail",
  };
}

/**
 * Keputusan sidik tokenizer: delta terukur vs referensi keluarga
 * yang diklaim. Inti murni scan.js scoreTokenizer (string evidence
 * tetap dibangun di sana). Delta NaN -> diff NaN -> "fail", persis
 * kode asli; keluarga tanpa referensi -> "inconclusive".
 */
export function tokenizerFingerprint(delta, claimedModel) {
  const d = Number(delta);
  const s = String(claimedModel || "");
  const fn = nativeFn("tokenizerFingerprint");
  if (fn) {
    try {
      const fp = fn(d, s);
      // napi menghilangkan field None (undefined), fallback memakai
      // null — normalisasi supaya bentuk objeknya identik.
      return {
        family: fp.family ?? null,
        reference: fp.reference ?? null,
        tolerance: fp.tolerance ?? null,
        diff: fp.diff ?? null,
        result: fp.result,
      };
    } catch {
      // Surrogate tunggal di klaim: lihat familyOfClaim.
    }
  }
  return tokenizerFingerprintFallback(d, s);
}
