// YurRouter — loader addon Rust (R0 hello + R1 hitung token & sidik
// tokenizer + R2 hash cache/persentil/GCF-RTK/katalog, Fase 4,
// 2 Des 2026; R3 PII/liteText + R4 matematika freeScore/drift
// latensi, 3 Des 2026; R5 likelihood/XP/fairshare/keyRules/
// ladder, 4 Des 2026).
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
import { createHash } from "node:crypto";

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
 * Fase D: di-wire ke smartRouting.estimateTokens +
 * contextCompression.estimateTokens (keduanya re-export fungsi ini;
 * dulu dua salinan rumus yang sama). Bench jujur: panggilan napi
 * per-kali lebih lambat dari JS murni yang di-inline JIT (~15M vs
 * 100M+ ops/s di VM ini), absolutnya ~66 ns/kali dan pemanggilnya
 * hanya 2x per request — yang dibeli di sini satu sumber kebenaran
 * + bindings terbukti, bukan kecepatan per panggilan.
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

// ─── R2: hash kunci cache exact-match ────────────────────────────────────
//
// Inti SHA-256 buildResponseCacheKey (responseCache.js);
// stableStringify tetap di sana (semantik JSON JS), yang menyeberang
// hanya string akhirnya. Fallback = node:crypto persis kode asli.

/** SHA-256 hex dari teks UTF-8 (createHash("sha256") persis). */
export function sha256Hex(text) {
  const fn = nativeFn("sha256Hex");
  if (fn && typeof text === "string") {
    try {
      return fn(text);
    } catch {
      // Surrogate tunggal: node:crypto menggantinya U+FFFD; napi menolak.
    }
  }
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Kunci cache: baris tenant (bila tenant tidak kosong) + baris model
 * + JSON stabil field terpilih, di-hash SHA-256 hex. Persis urutan
 * update() buildResponseCacheKey asli.
 */
export function responseCacheKey(tenant, model, stableJson) {
  const fn = nativeFn("responseCacheKey");
  if (
    fn &&
    typeof tenant === "string" &&
    typeof model === "string" &&
    typeof stableJson === "string"
  ) {
    try {
      return fn(tenant, model, stableJson);
    } catch {
      // Surrogate tunggal di salah satu bagian: fallback di bawah.
    }
  }
  const hash = createHash("sha256");
  if (tenant) hash.update(`tenant:${tenant}\n`);
  hash.update(`model:${model}\n`);
  hash.update(stableJson);
  return hash.digest("hex");
}

// ─── R2: persentil latensi ───────────────────────────────────────────────

function percentileFallback(values, p) {
  const arr = (values || []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1));
  return arr[idx];
}

/**
 * Persentil p (0..100) nearest-rank (prometheus.js). Delegasi hanya
 * untuk array + p number; koersi lain (p string, values bukan array)
 * tetap jalur fallback persis aslinya. p NaN pada daftar tidak
 * kosong -> undefined, seperti arr[NaN] aslinya.
 */
export function percentile(values, p) {
  const fn = nativeFn("percentile");
  if (fn && Array.isArray(values) && typeof p === "number") {
    const finite = values.filter((v) => Number.isFinite(v));
    const result = fn(finite, p);
    return result === null || result === undefined ? undefined : result;
  }
  return percentileFallback(values, p);
}

// Kolom bucket latensi, urutan LATENCY_BUCKETS healthCollector.js.
const P95_BUCKET_COLS = ["latLt500", "latLt1000", "latLt2000", "latLt5000", "latLt15000", "latGte15000"];
const P95_BUCKET_MAX = [500, 1000, 2000, 5000, 15000, Infinity];

function estimateP95Fallback(buckets, latencyCount) {
  if (!latencyCount || latencyCount <= 0) return null;
  const target = Math.ceil(0.95 * latencyCount);
  let cumulative = 0;
  for (let i = 0; i < P95_BUCKET_COLS.length; i++) {
    cumulative += Number(buckets?.[P95_BUCKET_COLS[i]] || 0);
    if (cumulative >= target) {
      return P95_BUCKET_MAX[i] === Infinity ? 15000 : P95_BUCKET_MAX[i];
    }
  }
  return null;
}

/**
 * Estimasi p95 dari histogram bucket (healthCollector.js /
 * freeScore.js — dua salinan identik, sekarang satu unit di sini).
 * Gerbang dan koersi Number(...) persis aslinya di wrapper ini;
 * Rust menerima hitungan bersih.
 */
export function estimateP95FromBuckets(buckets, latencyCount) {
  const fn = nativeFn("estimateP95FromBuckets");
  if (fn) {
    if (!latencyCount || latencyCount <= 0) return null;
    const counts = P95_BUCKET_COLS.map((col) => Number(buckets?.[col] || 0));
    return fn(counts, Number(latencyCount)) ?? null;
  }
  return estimateP95Fallback(buckets, latencyCount);
}

// ─── R2: encode GCF ──────────────────────────────────────────────────────
//
// Fallback di bawah adalah encodeGcf gcf.js apa adanya. Jalur native
// menerima JSON.stringify(rows) dan meng-encode di Rust; hanya untuk
// baris yang setia JSON (lihat isJsonFaithful) — selain itu fallback,
// supaya undefined/NaN/BigInt/toJSON/surrogate tunggal berperilaku
// persis aslinya.

export const GCF_PROFILE_LINE = "GCF profile=generic";
const GCF_UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const gcfIsScalar = (v) => v === null || ["string", "number", "boolean"].includes(typeof v);

function gcfNeedsQuote(s) {
  if (s === "") return true;
  if (/[|,"']/.test(s) || s !== s.trim()) return true;
  if (/[\x00-\x1f]/.test(s)) return true;
  if (/^[~\-\^=]/.test(s) || s.startsWith(".[")) return true;
  if (s === "true" || s === "false") return true;
  return !Number.isNaN(Number(s)) && s.trim() !== "";
}

function gcfFormatScalar(v) {
  if (v === null) return "-";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    const s = String(v);
    return /[.eE]/.test(s) ? s : `${s}.0`;
  }
  return gcfNeedsQuote(v) ? JSON.stringify(v) : v;
}

function gcfFlattenValue(path, v, allowDescend, flat) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const keys = Object.keys(v).sort();
    if (!allowDescend || keys.length === 0) {
      flat.set(path, { kind: "attach", val: v });
      return;
    }
    for (const k of keys) {
      gcfFlattenValue(`${path}>${k}`, v[k], !GCF_UNSAFE_KEYS.has(k), flat);
    }
    return;
  }
  if (Array.isArray(v)) {
    flat.set(path, v.every(gcfIsScalar)
      ? { kind: "array", val: v }
      : { kind: "attach", val: v });
    return;
  }
  flat.set(path, gcfIsScalar(v) ? { kind: "scalar", val: v } : { kind: "attach", val: v });
}

function gcfRenderCell(cell) {
  if (cell.kind === "scalar") return gcfFormatScalar(cell.val);
  if (cell.kind === "array") {
    return `.[${cell.val.length}]:${cell.val.map(gcfFormatScalar).join(",")}`;
  }
  return `^${JSON.stringify(cell.val)}`;
}

function encodeGcfFallback(rows) {
  if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) {
    throw new TypeError("gcf: rows must be an array of objects");
  }
  const flats = rows.map((row) => {
    const flat = new Map();
    for (const k of Object.keys(row).sort()) {
      gcfFlattenValue(k, row[k], !GCF_UNSAFE_KEYS.has(k), flat);
    }
    return flat;
  });
  const cols = [];
  for (const flat of flats) {
    for (const col of flat.keys()) if (!cols.includes(col)) cols.push(col);
  }
  const lines = [
    GCF_PROFILE_LINE,
    `## [${rows.length}]{${cols.map((c) => gcfFormatScalar(c)).join(",")}}`,
    ...flats.map((flat) => cols.map((c) => (flat.has(c) ? gcfRenderCell(flat.get(c)) : "~")).join("|")),
  ];
  return lines.join("\n");
}

function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

// Setia JSON = JSON.parse(JSON.stringify(rows)) meng-encode sama
// dengan rows aslinya. Yang tidak setia jatuh ke fallback.
function isJsonFaithful(value, depth, seen) {
  if (depth > 400) return false;
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return !hasLoneSurrogate(value);
  if (typeof value !== "object") return false; // undefined/function/symbol/bigint
  if (typeof value.toJSON === "function") return false;
  if (seen.has(value)) return false; // siklus: stringify melempar, fallback juga
  seen.add(value);
  let ok = true;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && ok; i++) {
      // Lubang array jadi null di JSON, tapi sel array GCF asli
      // melewatkannya — tidak setia.
      if (!(i in value) || !isJsonFaithful(value[i], depth + 1, seen)) ok = false;
    }
  } else {
    for (const k of Object.keys(value)) {
      if (hasLoneSurrogate(k) || !isJsonFaithful(value[k], depth + 1, seen)) {
        ok = false;
        break;
      }
    }
  }
  seen.delete(value);
  return ok;
}

/** Encode rows (array of objects) -> blok GCF. Murni, tanpa flag. */
export function encodeGcf(rows) {
  const fn = nativeFn("encodeGcfJson");
  if (
    fn &&
    Array.isArray(rows) &&
    rows.every((r) => r && typeof r === "object" && !Array.isArray(r)) &&
    isJsonFaithful(rows, 0, new Set())
  ) {
    try {
      return fn(JSON.stringify(rows));
    } catch {
      // Parser Rust menolak (kedalaman dsb.): fallback memberi hasil asli.
    }
  }
  return encodeGcfFallback(rows);
}

// ─── R2: inti RTK ────────────────────────────────────────────────────────

function deduplicateLinesFallback(s) {
  const lines = String(s).split("\n");
  if (lines.length < 2) return { text: s, changed: false };
  const out = [];
  let changed = false;
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    const trimmed = cur.trim();
    let j = i + 1;
    while (j < lines.length && (lines[j] === cur || (trimmed !== "" && lines[j].trim() === trimmed))) j++;
    const count = j - i;
    out.push(cur);
    if (count >= 3) { out.push(`... (repeated ${count - 1} times)`); changed = true; }
    else if (count === 2) out.push(lines[i + 1]);
    i = j;
  }
  return { text: out.join("\n"), changed };
}

/** Ringkas baris berurutan yang berulang (rtk.js deduplicateLines). */
export function deduplicateLines(s) {
  const fn = nativeFn("deduplicateLines");
  if (fn && typeof s === "string") {
    try {
      const r = fn(s);
      return { text: r.text, changed: r.changed };
    } catch {
      // Surrogate tunggal: fallback.
    }
  }
  return deduplicateLinesFallback(s);
}

function normalizeCommandFallback(cmd) {
  const c = String(cmd || "").trim();
  if (!c.startsWith("git ")) return c;
  const fields = c.split(/\s+/);
  let i = 1;
  while (i < fields.length && fields[i].startsWith("-")) {
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix"].includes(fields[i])) i += 2;
    else i += 1;
  }
  if (i >= fields.length) return c;
  return "git " + fields.slice(i).join(" ");
}

/** "git -C /repo diff" -> "git diff" (rtk.js normalizeCommand). */
export function normalizeCommand(cmd) {
  const fn = nativeFn("normalizeCommand");
  if (fn) {
    try {
      return fn(String(cmd || ""));
    } catch {
      // Surrogate tunggal: fallback.
    }
  }
  return normalizeCommandFallback(cmd);
}

// ─── R2: urutan katalog free-pool ────────────────────────────────────────
//
// comparePoolOrder (open-sse/services/freePool/catalog.js) sebagai
// sort batch: satu penyeberangan untuk seluruh daftar, hasil indeks
// terurut. Normalisasi sizeOrder/speedRank persis ekspresi aslinya
// di wrapper ini (termasuk NaN dari sizeLabel "constructor" dsb.);
// perbandingan string UTF-16 dan komparator-NaN-dianggap-sama ada
// di Rust. Cermin SIZE_ORDER catalog.js — korpus diff menjaga
// keduanya tidak bergeser.

const POOL_SIZE_ORDER = { Frontier: 0, Large: 1, Medium: 2, Small: 3 };

function poolSizeOrder(entry) {
  return entry.sizeLabel && POOL_SIZE_ORDER[entry.sizeLabel] !== undefined
    ? POOL_SIZE_ORDER[entry.sizeLabel]
    : 4;
}

function poolSpeedRank(entry) {
  return typeof entry.speedRank === "number" ? entry.speedRank : 9999;
}

function comparePoolOrderFallback(a, b) {
  const sizeA = poolSizeOrder(a);
  const sizeB = poolSizeOrder(b);
  if (sizeA !== sizeB) return sizeA - sizeB;
  const speedA = poolSpeedRank(a);
  const speedB = poolSpeedRank(b);
  if (speedA !== speedB) return speedA - speedB;
  if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1;
  return a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0;
}

/**
 * Indeks entries terurut menurut comparePoolOrder katalog.
 * Delegasi hanya bila provider/modelId semua string (bentuk nyata
 * entri katalog); selain itu sort fallback dengan komparator asli.
 */
export function sortPoolOrderIndices(entries) {
  const fn = nativeFn("sortPoolOrder");
  if (
    fn &&
    Array.isArray(entries) &&
    entries.every(
      (e) => e && typeof e.provider === "string" && typeof e.modelId === "string",
    )
  ) {
    try {
      return fn(
        entries.map(poolSizeOrder),
        entries.map(poolSpeedRank),
        entries.map((e) => e.provider),
        entries.map((e) => e.modelId),
      );
    } catch {
      // Surrogate tunggal di provider/modelId: fallback.
    }
  }
  return entries
    .map((_, i) => i)
    .sort((ia, ib) => comparePoolOrderFallback(entries[ia], entries[ib]));
}

// ─── R3: deteksi PII + liteText kompresi konteks ─────────────────────────
//
// Berbeda dari R1/R2, fallback kedua unit ini TIDAK disalin ke sini:
// fallback-nya adalah implementasi asli di piiMasking.js /
// contextCompression.js (yang juga pemilik memo, normalisasi pola,
// dan aturan pesan). Fungsi di bawah mengembalikan null bila addon
// tidak ada / tidak punya fungsi R3 / input di luar gerbang —
// pemanggil lalu memakai jalur JS aslinya. Hasil native dan JS
// dibuktikan identik lewat korpus diff tests/unit/native-r3.test.js.

// İ (U+0130): toLowerCase JS jadi 2 code unit; Σ (U+03A3):
// lowercase JS tergantung posisi kata (σ/ς), Rust selalu σ.
// Keduanya membuat pencarian pola kustom case-insensitive bisa
// bergeser, jadi teks/pola yang memuatnya tidak menyeberang.
const PII_NATIVE_GATE_RE = /[İΣ]/;

/**
 * Span PII dari addon Rust, atau null (pakai fallback JS).
 * `patterns` wajib sudah ternormalisasi pemanggil
 * (normalizeCustomPatterns piiMasking.js).
 */
export function detectPiiSpansNative(text, patterns) {
  const fn = nativeFn("detectPiiSpans");
  if (!fn || typeof text !== "string" || !Array.isArray(patterns)) return null;
  if (PII_NATIVE_GATE_RE.test(text)) return null;
  if (patterns.some((p) => typeof p !== "string" || PII_NATIVE_GATE_RE.test(p))) return null;
  try {
    return fn(text, patterns);
  } catch {
    // Surrogate tunggal: napi menolak, fallback JS menangani.
    return null;
  }
}

function luhnValidFallback(digits) {
  let sum = 0;
  let doubleIt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (doubleIt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleIt = !doubleIt;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

/** Validasi Luhn (piiMasking.js); fallback identik di atas. */
export function luhnValid(digits) {
  const fn = nativeFn("luhnValid");
  if (fn && typeof digits === "string") {
    try {
      return fn(digits);
    } catch {
      // Surrogate tunggal: fallback.
    }
  }
  return luhnValidFallback(digits);
}

/**
 * liteText dari addon Rust, atau null (pakai fallback JS di
 * contextCompression.js). Input wajib string; koersi String(...)
 * tetap di pemanggil seperti kode aslinya.
 */
export function liteTextNative(text) {
  const fn = nativeFn("liteText");
  if (!fn || typeof text !== "string") return null;
  try {
    return fn(text);
  } catch {
    return null;
  }
}

// ─── R4: matematika freeScore ────────────────────────────────────────────
//
// wilsonLowerBound/latencyScore/timeDecayWeight + inti kombinasi
// scoreFreeModel (normalisasi ulang bobot + penyusutan) dari
// freeScore.js. Fallback di bawah rumus aslinya apa adanya;
// konstanta cermin freeScore.js + free_score.rs — korpus paritas
// tests/unit/native-r4.test.js menjaga ketiganya tidak bergeser.
// Koersi Number(...)/|| 0 tetap di wrapper/pemanggil supaya Rust
// menerima angka bersih dan tepinya (NaN, null, string angka)
// sama persis. Delegasi per fungsi: addon lama tanpa fungsi R4
// tetap dipakai untuk unit lain, R4-nya jatuh ke fallback.

const FREE_SCORE_WEIGHTS = { s: 0.35, l: 0.2, a: 0.2, q: 0.15, c: 0.1 };
const FREE_SCORE_PRIOR = 0.5;
const FREE_SCORE_CONFIDENCE_K = 10;
const FREE_SCORE_MIN_SAMPLES = 20;
const FREE_SCORE_WILSON_Z = 1.96;
const FREE_SCORE_LATENCY_REF_MS = 500;
const FREE_SCORE_LATENCY_MAX_MS = 20000;

function wilsonLowerBoundFallback(successes, total, z) {
  const n = Number(total);
  const k = Number(successes);
  if (!Number.isFinite(n) || !Number.isFinite(k) || n <= 0) return null;
  const p = Math.max(0, Math.min(1, k / n));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.max(0, Math.min(1, (centre - margin) / denom));
}

/**
 * Batas bawah interval Wilson (freeScore.js). z bukan angka
 * (mis. string "2", yang di JS tetap terkoersi oleh perkalian)
 * tetap jalur fallback persis aslinya.
 */
export function wilsonLowerBound(successes, total, z = FREE_SCORE_WILSON_Z) {
  const fn = nativeFn("wilsonLowerBound");
  if (fn && typeof z === "number") {
    return fn(Number(successes), Number(total), z) ?? null;
  }
  return wilsonLowerBoundFallback(successes, total, z);
}

function latencyScoreFallback(p95Ms) {
  const p95 = Number(p95Ms);
  if (!Number.isFinite(p95) || p95 <= 0) return null;
  const raw =
    1 -
    Math.log(p95 / FREE_SCORE_LATENCY_REF_MS) /
      Math.log(FREE_SCORE_LATENCY_MAX_MS / FREE_SCORE_LATENCY_REF_MS);
  return Math.max(0, Math.min(1, raw));
}

/** Skor latensi dari p95 ms (freeScore.js); null bila tak diketahui. */
export function latencyScore(p95Ms) {
  const fn = nativeFn("latencyScore");
  if (fn) return fn(Number(p95Ms)) ?? null;
  return latencyScoreFallback(p95Ms);
}

function timeDecayWeightFallback(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1;
  return Math.pow(0.5, ageMs / (12 * 3600 * 1000));
}

/**
 * Bobot peluruhan waktu 0.5^(umur/12 jam) (freeScore.js).
 * Aslinya TIDAK mengoersi: umur bukan angka ("100", null) -> 1,
 * jadi delegasi hanya untuk angka.
 */
export function timeDecayWeight(ageMs) {
  const fn = nativeFn("timeDecayWeight");
  if (fn && typeof ageMs === "number") return fn(ageMs);
  return timeDecayWeightFallback(ageMs);
}

function combineFreeScoreFallback(breakdown, n, gated) {
  const weights = {};
  let wSum = 0;
  for (const k of Object.keys(FREE_SCORE_WEIGHTS)) {
    weights[k] = breakdown[k] === null ? 0 : FREE_SCORE_WEIGHTS[k];
    wSum += weights[k];
  }
  if (wSum > 0) {
    for (const k of Object.keys(weights)) weights[k] /= wSum;
  }
  let raw = null;
  if (wSum > 0) {
    raw = 0;
    for (const k of Object.keys(FREE_SCORE_WEIGHTS)) {
      raw += weights[k] * (breakdown[k] ?? 0);
    }
  }
  const confidence = n / (n + FREE_SCORE_CONFIDENCE_K);
  const score =
    gated || raw === null
      ? null
      : 100 * (confidence * raw + (1 - confidence) * FREE_SCORE_PRIOR);
  const ranked = !gated && raw !== null && n >= FREE_SCORE_MIN_SAMPLES;
  return { score, confidence, ranked, raw, weights };
}

/**
 * Inti kombinasi scoreFreeModel: breakdown {s,l,a,q,c} (nilai
 * 0..1 atau null; NaN yang "ada" tetap berbobot dan meracuni
 * raw, persis JS), n sampel efektif, gated verdict palsu.
 * Mengembalikan {score, confidence, ranked, raw, weights}.
 */
export function combineFreeScore(breakdown, n, gated) {
  const fn = nativeFn("combineFreeScore");
  const clean =
    typeof n === "number" &&
    ["s", "l", "a", "q", "c"].every(
      (k) => breakdown[k] === null || typeof breakdown[k] === "number",
    );
  if (fn && clean) {
    const r = fn(
      breakdown.s,
      breakdown.l,
      breakdown.a,
      breakdown.q,
      breakdown.c,
      n,
      gated,
    );
    return {
      score: r.score ?? null,
      confidence: r.confidence,
      ranked: r.ranked,
      raw: r.raw ?? null,
      weights: {
        s: r.weightS,
        l: r.weightL,
        a: r.weightA,
        q: r.weightQ,
        c: r.weightC,
      },
    };
  }
  return combineFreeScoreFallback(breakdown, n, gated);
}

// ─── R4: inti drift latensi ──────────────────────────────────────────────
//
// Keputusan detectLatencyDrift + rata-rata jalan baseline dari
// latency.js. String reason tetap dibangun di latency.js dari
// rasio mentah yang ikut dikembalikan di sini. Fallback rumus
// aslinya; konstanta cermin latency.js + latency.rs.

const LATENCY_DRIFT_RATIO = 1.5;
const LATENCY_DRIFT_MIN_SAMPLES = 3;

function detectLatencyDriftFallback(
  hasBaseline,
  samples,
  currentOk,
  baselineTtftMs,
  baselineTokensPerSec,
  currentTtftMs,
  currentTokensPerSec,
) {
  if (!hasBaseline || samples < LATENCY_DRIFT_MIN_SAMPLES || !currentOk) {
    return {
      drift: false,
      ttftRatio: null,
      tpsRatio: null,
      ttftRatioRaw: null,
      tpsRatioRaw: null,
    };
  }
  const ttftRatio = currentTtftMs / baselineTtftMs;
  const tpsRatio = baselineTokensPerSec / currentTokensPerSec;
  const drift =
    ttftRatio > LATENCY_DRIFT_RATIO ||
    ttftRatio < 1 / LATENCY_DRIFT_RATIO ||
    tpsRatio > LATENCY_DRIFT_RATIO ||
    tpsRatio < 1 / LATENCY_DRIFT_RATIO;
  return {
    drift,
    ttftRatio: Math.round(ttftRatio * 100) / 100,
    tpsRatio: Math.round(tpsRatio * 100) / 100,
    ttftRatioRaw: ttftRatio,
    tpsRatioRaw: tpsRatio,
  };
}

/**
 * Inti detectLatencyDrift (latency.js) atas angka primitif;
 * nilai bukan-angka tetap jalur fallback persis aslinya.
 * Mengembalikan {drift, ttftRatio,
 * tpsRatio, ttftRatioRaw, tpsRatioRaw}; rasio null bila belum
 * bisa dinilai.
 */
export function detectLatencyDriftCore(
  hasBaseline,
  samples,
  currentOk,
  baselineTtftMs,
  baselineTokensPerSec,
  currentTtftMs,
  currentTokensPerSec,
) {
  const fn = nativeFn("detectLatencyDrift");
  const clean = [
    samples,
    baselineTtftMs,
    baselineTokensPerSec,
    currentTtftMs,
    currentTokensPerSec,
  ].every((v) => typeof v === "number");
  if (fn && clean) {
    const r = fn(
      hasBaseline,
      samples,
      currentOk,
      baselineTtftMs,
      baselineTokensPerSec,
      currentTtftMs,
      currentTokensPerSec,
    );
    return {
      drift: r.drift,
      ttftRatio: r.ttftRatio ?? null,
      tpsRatio: r.tpsRatio ?? null,
      ttftRatioRaw: r.ttftRatioRaw ?? null,
      tpsRatioRaw: r.tpsRatioRaw ?? null,
    };
  }
  return detectLatencyDriftFallback(
    hasBaseline,
    samples,
    currentOk,
    baselineTtftMs,
    baselineTokensPerSec,
    currentTtftMs,
    currentTokensPerSec,
  );
}

function updateLatencyBaselineFallback(
  hasBaseline,
  prevSamples,
  prevTtftMs,
  prevTokensPerSec,
  measuredTtftMs,
  measuredTokensPerSec,
) {
  const samples = prevSamples + 1;
  if (!hasBaseline) {
    return { samples, ttftMs: measuredTtftMs, tokensPerSec: measuredTokensPerSec };
  }
  return {
    samples,
    ttftMs: Math.round((prevTtftMs * (samples - 1) + measuredTtftMs) / samples),
    tokensPerSec:
      Math.round(((prevTokensPerSec * (samples - 1) + measuredTokensPerSec) / samples) * 10) /
      10,
  };
}

/**
 * Rata-rata jalan baseline latensi (latency.js
 * measureAndRecordLatency) atas angka primitif; nilai
 * bukan-angka tetap jalur fallback persis aslinya.
 * Mengembalikan {samples, ttftMs, tokensPerSec}.
 */
export function updateLatencyBaseline(
  hasBaseline,
  prevSamples,
  prevTtftMs,
  prevTokensPerSec,
  measuredTtftMs,
  measuredTokensPerSec,
) {
  const fn = nativeFn("updateLatencyBaseline");
  const clean =
    typeof prevSamples === "number" &&
    typeof measuredTtftMs === "number" &&
    typeof measuredTokensPerSec === "number" &&
    (!hasBaseline ||
      (typeof prevTtftMs === "number" && typeof prevTokensPerSec === "number"));
  if (fn && clean) {
    const b = fn(
      hasBaseline,
      prevSamples,
      prevTtftMs ?? 0,
      prevTokensPerSec ?? 0,
      measuredTtftMs,
      measuredTokensPerSec,
    );
    return { samples: b.samples, ttftMs: b.ttftMs, tokensPerSec: b.tokensPerSec };
  }
  return updateLatencyBaselineFallback(
    hasBaseline,
    prevSamples,
    prevTtftMs,
    prevTokensPerSec,
    measuredTtftMs,
    measuredTokensPerSec,
  );
}

// ─── R5: likelihood-ratio + kalibrasi ROC ────────────────────────────────
//
// combineEvidence/calibrateRocThreshold likelihood.js. Fallback
// di bawah rumus aslinya apa adanya; tabel LR cermin TEST_LR
// likelihood.js + likelihood.rs — korpus paritas
// tests/unit/native-r5.test.js menjaga ketiganya tidak bergeser.
// Delegasi hanya untuk bentuk bersih: entri tes objek dengan
// lrKey string/null (lrKey warisan prototipe seperti
// "constructor" menemukan Object.prototype di JS, jadi jatuh
// ke fallback), prior angka, baris ROC objek. Nama tes disalin
// dari entri asal lewat indeks kontribusi.

const TEST_LR = {
  benchmark: { lrPlus: 8, lrMinus: 0.2 },
  tokenizer: { lrPlus: 6, lrMinus: 0.25 },
  identity: { lrPlus: 2, lrMinus: 0.5 },
  leak: { lrPlus: 10, lrMinus: 0.9 },
  cutoff: { lrPlus: 3, lrMinus: 0.4 },
  refusal: { lrPlus: 2.5, lrMinus: 0.6 },
  consistency: { lrPlus: 3, lrMinus: 0.5 },
  indonesian: { lrPlus: 3, lrMinus: 0.5 },
};

function combineEvidenceFallback(tests, priorFake) {
  const priorOdds = priorFake / (1 - priorFake);
  let logLR = 0;
  const contributions = [];
  for (const t of tests || []) {
    const lr = TEST_LR[t.lrKey];
    if (!lr) continue;
    if (t.result === "fail") {
      logLR += Math.log(lr.lrPlus);
      contributions.push({ test: t.name, result: "fail", lr: lr.lrPlus });
    } else if (t.result === "pass") {
      logLR += Math.log(lr.lrMinus);
      contributions.push({ test: t.name, result: "pass", lr: lr.lrMinus });
    }
  }
  const posteriorOdds = priorOdds * Math.exp(logLR);
  const posteriorFake = posteriorOdds / (1 + posteriorOdds);
  return {
    logLikelihoodRatio: Math.round(logLR * 100) / 100,
    priorFake,
    posteriorFake: Math.round(posteriorFake * 1000) / 1000,
    evidenceCount: contributions.length,
    contributions,
  };
}

/** Gabungkan bukti tes -> posterior "model ini palsu" (likelihood.js). */
export function combineEvidence(tests, priorFake = 0.2) {
  const fn = nativeFn("combineEvidence");
  const clean =
    Array.isArray(tests) &&
    typeof priorFake === "number" &&
    tests.every(
      (t) =>
        t &&
        typeof t === "object" &&
        (t.lrKey === null ||
          t.lrKey === undefined ||
          (typeof t.lrKey === "string" &&
            !(t.lrKey in TEST_LR && !Object.hasOwn(TEST_LR, t.lrKey)))),
    );
  if (fn && clean) {
    try {
      const r = fn(
        tests.map((t) => (typeof t.lrKey === "string" ? t.lrKey : "")),
        tests.map((t) => (typeof t.result === "string" ? t.result : "")),
        priorFake,
      );
      const contributions = r.contributionIndices.map((index, i) => ({
        test: tests[index].name,
        result: r.contributionResults[i],
        lr: r.contributionLrs[i],
      }));
      return {
        logLikelihoodRatio: r.logLikelihoodRatio,
        priorFake: r.priorFake,
        posteriorFake: r.posteriorFake,
        evidenceCount: contributions.length,
        contributions,
      };
    } catch {
      // Surrogate tunggal di lrKey/result: fallback.
    }
  }
  return combineEvidenceFallback(tests, priorFake);
}

function calibrateRocThresholdFallback(labeled) {
  const rows = (labeled || []).filter((r) => typeof r.score === "number" && typeof r.fake === "boolean");
  const nFake = rows.filter((r) => r.fake).length;
  const nGenuine = rows.length - nFake;
  if (nFake === 0 || nGenuine === 0) return null;
  const thresholds = [...new Set(rows.map((r) => r.score))].sort((a, b) => a - b);
  const candidates = [0, ...thresholds, 100];
  let best = null;
  const rocPoints = [];
  for (const th of candidates) {
    const tp = rows.filter((r) => r.fake && r.score < th).length;
    const fp = rows.filter((r) => !r.fake && r.score < th).length;
    const tpr = tp / nFake;
    const fpr = fp / nGenuine;
    rocPoints.push({ th, tpr, fpr });
    const j = tpr - fpr;
    if (!best || j > best.youdenJ || (j === best.youdenJ && th > best.threshold)) {
      best = { threshold: th, tpr: Math.round(tpr * 1000) / 1000, fpr: Math.round(fpr * 1000) / 1000, youdenJ: Math.round(j * 1000) / 1000 };
    }
  }
  const sorted = [...rocPoints].sort((a, b) => a.fpr - b.fpr || a.tpr - b.tpr);
  let auc = 0;
  for (let i = 1; i < sorted.length; i++) {
    const dx = sorted[i].fpr - sorted[i - 1].fpr;
    const avgY = (sorted[i].tpr + sorted[i - 1].tpr) / 2;
    auc += dx * avgY;
  }
  return { ...best, auc: Math.round(Math.max(0, Math.min(1, auc)) * 1000) / 1000, nFake, nGenuine };
}

/** Kalibrasi ambang ROC dari korpus berlabel (likelihood.js). */
export function calibrateRocThreshold(labeled) {
  const fn = nativeFn("calibrateRocThreshold");
  const clean =
    labeled === null ||
    labeled === undefined ||
    (Array.isArray(labeled) && labeled.every((r) => r && typeof r === "object"));
  if (fn && clean) {
    const rows = (labeled || []).filter(
      (r) => typeof r.score === "number" && typeof r.fake === "boolean",
    );
    const r = fn(
      rows.map((row) => row.score),
      rows.map((row) => row.fake),
    );
    if (!r) return null;
    return {
      threshold: r.threshold,
      tpr: r.tpr,
      fpr: r.fpr,
      youdenJ: r.youdenJ,
      auc: r.auc,
      nFake: r.nFake,
      nGenuine: r.nGenuine,
    };
  }
  return calibrateRocThresholdFallback(labeled);
}

// ─── R5: mesin XP/level ──────────────────────────────────────────────────
//
// gamificationXp.js (sistem OmniRoute, MIT). Fallback rumus
// aslinya; delegasi hanya untuk angka (level "10" yang terkoersi
// JS tetap jalur fallback persis aslinya).

function xpForLevelFallback(level) {
  if (level <= 1) return 0;
  // n*sqrt(n), bukan Math.pow(n,1.5): pow V8 beda 1 ulp antar
  // versi (Node22 vs 24 di level raksasa), sqrt IEEE persis sama
  // dengan Rust. Nilai identik untuk level <= 100000.
  return Math.floor(100 * level * Math.sqrt(level));
}

function cumulativeXpForLevelFallback(level) {
  if (level <= 1) return 0;
  let total = 0;
  for (let i = 2; i <= level; i++) {
    total += xpForLevelFallback(i);
  }
  return total;
}

function calculateLevelFallback(totalXp) {
  if (!Number.isFinite(totalXp) || totalXp <= 0) return 1;
  const boundedXp = Math.min(totalXp, Number.MAX_SAFE_INTEGER);
  let level = Math.max(1, Math.floor(Math.pow((boundedXp * 2.5) / 100, 0.4)));
  while (level > 1 && cumulativeXpForLevelFallback(level) > boundedXp) {
    level -= 1;
  }
  while (cumulativeXpForLevelFallback(level + 1) <= boundedXp) {
    level += 1;
  }
  return level;
}

function xpToNextLevelFallback(totalXp) {
  const boundedXp = Number.isFinite(totalXp) ? Math.min(totalXp, Number.MAX_SAFE_INTEGER) : 0;
  const currentLevel = calculateLevelFallback(boundedXp);
  const nextLevelXp = cumulativeXpForLevelFallback(currentLevel + 1);
  return nextLevelXp - boundedXp;
}

function getLevelTitleFallback(level) {
  if (level >= 76) return "Legend";
  if (level >= 51) return "Master";
  if (level >= 26) return "Expert";
  if (level >= 11) return "Explorer";
  return "Beginner";
}

function getLevelTierFallback(level) {
  if (level >= 76) return "diamond";
  if (level >= 51) return "platinum";
  if (level >= 26) return "gold";
  if (level >= 11) return "silver";
  return "bronze";
}

/** XP delta untuk naik ke level ini (gamificationXp.js). */
export function xpForLevel(level) {
  const fn = nativeFn("xpForLevel");
  if (fn && typeof level === "number") return fn(level);
  return xpForLevelFallback(level);
}

/** XP kumulatif untuk mencapai level ini (gamificationXp.js). */
export function cumulativeXpForLevel(level) {
  const fn = nativeFn("cumulativeXpForLevel");
  if (fn && typeof level === "number") return fn(level);
  return cumulativeXpForLevelFallback(level);
}

/** Level persis dari total XP (gamificationXp.js). */
export function calculateLevel(totalXp) {
  const fn = nativeFn("calculateLevel");
  if (fn && typeof totalXp === "number") return fn(totalXp);
  return calculateLevelFallback(totalXp);
}

/** XP tersisa menuju level berikutnya (gamificationXp.js). */
export function xpToNextLevel(totalXp) {
  const fn = nativeFn("xpToNextLevel");
  if (fn && typeof totalXp === "number") return fn(totalXp);
  return xpToNextLevelFallback(totalXp);
}

/** Judul level (gamificationXp.js). */
export function getLevelTitle(level) {
  const fn = nativeFn("levelTitle");
  if (fn && typeof level === "number") return fn(level);
  return getLevelTitleFallback(level);
}

/** Tier lencana level (gamificationXp.js). */
export function getLevelTier(level) {
  const fn = nativeFn("levelTier");
  if (fn && typeof level === "number") return fn(level);
  return getLevelTierFallback(level);
}

// ─── R5: inti matematika fairshare ───────────────────────────────────────
//
// Ledger bergulir fairshare.js atas array epoch/token slot;
// state Map/LRU, hash kunci, dan flag tetap di fairshare.js.
// Fallback di bawah semantik aslinya atas array (termasuk token
// string yang terkonkatenasi dan indeks slot NaN); delegasi
// hanya untuk angka bersih.

const allNumbers = (arr) =>
  Array.isArray(arr) && arr.every((v) => typeof v === "number");

function fairshareWindowSumFallback(epochs, tokens, t, bucketMs, bucketCount) {
  const cur = Math.floor(t / bucketMs);
  let total = 0;
  for (let i = 0; i < epochs.length; i++) {
    if (epochs[i] > cur - bucketCount && epochs[i] <= cur) total += tokens[i];
  }
  return total;
}

/** Jumlah token jendela bergulir fairshare pada waktu t. */
export function fairshareWindowSum(epochs, tokens, t, bucketMs, bucketCount) {
  const fn = nativeFn("fairshareWindowSum");
  if (
    fn &&
    allNumbers(epochs) &&
    allNumbers(tokens) &&
    typeof t === "number" &&
    typeof bucketMs === "number" &&
    typeof bucketCount === "number"
  ) {
    return fn(epochs, tokens, t, bucketMs, bucketCount);
  }
  return fairshareWindowSumFallback(epochs, tokens, t, bucketMs, bucketCount);
}

function fairshareAddSlotFallback(epochs, tokens, t, bucketMs, bucketCount, addTokens) {
  const epoch = Math.floor(t / bucketMs);
  const slotIndex = ((epoch % bucketCount) + bucketCount) % bucketCount;
  const base = epochs[slotIndex] === epoch ? tokens[slotIndex] : 0;
  const slotTokens = base + addTokens;
  let windowSum = 0;
  for (let i = 0; i < epochs.length; i++) {
    const e = i === slotIndex ? epoch : epochs[i];
    const tok = i === slotIndex ? slotTokens : tokens[i];
    if (e > epoch - bucketCount && e <= epoch) windowSum += tok;
  }
  return { slotIndex, slotEpoch: epoch, slotTokens, windowSum };
}

/**
 * Inti kredit fairshare: {slotIndex, slotEpoch, slotTokens,
 * windowSum} — pemanggil menulis slotnya ke ledger. t tidak
 * finite tetap fallback (di JS aslinya slot NaN melempar saat
 * ditulis pemanggil).
 */
export function fairshareAddSlot(epochs, tokens, t, bucketMs, bucketCount, addTokens) {
  const fn = nativeFn("fairshareAddSlot");
  if (
    fn &&
    allNumbers(epochs) &&
    allNumbers(tokens) &&
    Number.isFinite(t) &&
    typeof bucketMs === "number" &&
    typeof bucketCount === "number" &&
    typeof addTokens === "number"
  ) {
    const r = fn(epochs, tokens, t, bucketMs, bucketCount, addTokens);
    return {
      slotIndex: r.slotIndex,
      slotEpoch: r.slotEpoch,
      slotTokens: r.slotTokens,
      windowSum: r.windowSum,
    };
  }
  return fairshareAddSlotFallback(epochs, tokens, t, bucketMs, bucketCount, addTokens);
}

function fairshareCheckCoreFallback(enabled, current, estimatedTokens, limit) {
  if (!enabled || !Number.isFinite(limit) || limit <= 0) {
    return { allowed: true, share: current, limit: null, remaining: null };
  }
  const remaining = Math.max(0, limit - current);
  return {
    allowed: current + Math.max(0, estimatedTokens || 0) <= limit,
    share: current,
    limit,
    remaining,
  };
}

/** Keputusan check() fairshare atas angka primitif. */
export function fairshareCheckCore(enabled, current, estimatedTokens, limit) {
  const fn = nativeFn("fairshareCheckCore");
  const clean =
    typeof current === "number" &&
    typeof estimatedTokens === "number" &&
    (limit === null || limit === undefined || typeof limit === "number");
  if (fn && clean) {
    const r = fn(Boolean(enabled), current, estimatedTokens, limit ?? null);
    return {
      allowed: r.allowed,
      share: r.share,
      limit: r.limit ?? null,
      remaining: r.remaining ?? null,
    };
  }
  return fairshareCheckCoreFallback(enabled, current, estimatedTokens, limit);
}

/** Indeks terurut share terkecil dulu (orderByShare fairshare). */
export function fairshareOrderByShare(shares) {
  const fn = nativeFn("fairshareOrderByShare");
  if (fn && allNumbers(shares)) return fn(shares);
  return shares
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.i);
}

/** Indeks terurut share terbesar dulu (snapshot fairshare). */
export function fairshareSnapshotOrder(shares) {
  const fn = nativeFn("fairshareSnapshotOrder");
  if (fn && allNumbers(shares)) return fn(shares);
  return shares
    .map((_, i) => i)
    .sort((a, b) => shares[b] - shares[a]);
}

// ─── R5: validasi + gabungan aturan kunci ────────────────────────────────
//
// validateRoutingRules/mergeKeyRules keyRules.js; baca DB dan
// hash kunci tetap di sana. Fallback di bawah aslinya apa
// adanya. Delegasi hanya untuk bentuk bersih: daftar string,
// maxPower angka, skalar string; daftar irisan non-ASCII jatuh
// ke fallback (lowercase Unicode JS vs Rust bisa bergeser).

const KEY_RULE_TIERS = ["light", "medium", "heavy"];

function validateRoutingRulesFallback(input) {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "aturan routing harus berupa objek" };
  }
  const out = {};
  for (const field of ["allowCombos", "allowModels"]) {
    const v = input[field];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.some((e) => typeof e !== "string" || !e.trim())) {
      return { ok: false, error: `${field} harus berupa daftar string` };
    }
    out[field] = [...new Set(v.map((e) => e.trim()))];
  }
  if (input.allowTiers !== undefined && input.allowTiers !== null) {
    if (!Array.isArray(input.allowTiers) || input.allowTiers.some((t) => !KEY_RULE_TIERS.includes(t))) {
      return { ok: false, error: "allowTiers hanya boleh berisi light/medium/heavy" };
    }
    out.allowTiers = [...new Set(input.allowTiers)];
  }
  if (input.maxPower !== undefined && input.maxPower !== null) {
    const p = Number(input.maxPower);
    if (!Number.isFinite(p) || p < 1 || p > 10) {
      return { ok: false, error: "maxPower harus 1-10" };
    }
    out.maxPower = Math.floor(p);
  }
  if (input.defaultTier !== undefined && input.defaultTier !== null) {
    if (!KEY_RULE_TIERS.includes(input.defaultTier)) {
      return { ok: false, error: "defaultTier harus light/medium/heavy" };
    }
    out.defaultTier = input.defaultTier;
  }
  if (input.contextCompression !== undefined && input.contextCompression !== null) {
    if (!["off", "lite", "dedup", "trim"].includes(input.contextCompression)) {
      return { ok: false, error: "contextCompression harus off/lite/dedup/trim" };
    }
    out.contextCompression = input.contextCompression;
  }
  if (input.chaosMode !== undefined && input.chaosMode !== null) {
    if (!["off", "timeout", "error-500", "slow", "garbage"].includes(input.chaosMode)) {
      return { ok: false, error: "chaosMode harus off/timeout/error-500/slow/garbage" };
    }
    out.chaosMode = input.chaosMode;
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}

function intersectListsFallback(a, b) {
  if (!a) return b ? [...b] : undefined;
  if (!b) return [...a];
  const setB = new Set(b.map((e) => String(e).toLowerCase()));
  return a.filter((e) => setB.has(String(e).toLowerCase()));
}

function mergeKeyRulesFallback(templateRules, keyRules) {
  const t = templateRules || null;
  const k = keyRules || null;
  if (!t && !k) return null;
  const out = {};
  const combos = intersectListsFallback(t?.allowCombos, k?.allowCombos);
  if (combos) out.allowCombos = combos;
  const models = intersectListsFallback(t?.allowModels, k?.allowModels);
  if (models) out.allowModels = models;
  const tiers = intersectListsFallback(t?.allowTiers, k?.allowTiers);
  if (tiers) out.allowTiers = tiers;
  const powers = [t?.maxPower, k?.maxPower].filter((p) => typeof p === "number");
  if (powers.length) out.maxPower = Math.min(...powers);
  out.defaultTier = k?.defaultTier ?? t?.defaultTier ?? undefined;
  if (out.defaultTier === undefined) delete out.defaultTier;
  out.contextCompression = k?.contextCompression ?? t?.contextCompression ?? undefined;
  if (out.contextCompression === undefined) delete out.contextCompression;
  out.chaosMode = k?.chaosMode ?? t?.chaosMode ?? undefined;
  if (out.chaosMode === undefined) delete out.chaosMode;
  return Object.keys(out).length ? out : null;
}

// Surrogate tunggal tidak menyeberang: napi menggantinya
// U+FFFD, padahal JS mempertahankannya apa adanya.
const isStringListOrAbsent = (v) =>
  v === undefined ||
  v === null ||
  (Array.isArray(v) &&
    v.every((e) => typeof e === "string" && !hasLoneSurrogate(e)));
const isStringOrAbsent = (v) =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && !hasLoneSurrogate(v));

// Rakit objek aturan dari hasil datar Rust, urutan field sama
// dengan aslinya; present false = null.
function keyRulesFromOut(out) {
  if (!out.present) return null;
  const rules = {};
  if (out.allowCombos != null) rules.allowCombos = out.allowCombos;
  if (out.allowModels != null) rules.allowModels = out.allowModels;
  if (out.allowTiers != null) rules.allowTiers = out.allowTiers;
  if (out.maxPower != null) rules.maxPower = out.maxPower;
  if (out.defaultTier != null) rules.defaultTier = out.defaultTier;
  if (out.contextCompression != null) rules.contextCompression = out.contextCompression;
  if (out.chaosMode != null) rules.chaosMode = out.chaosMode;
  return rules;
}

/** Validasi skema aturan routing v1 (keyRules.js). */
export function validateRoutingRules(input) {
  const fn = nativeFn("validateRoutingRules");
  const clean =
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    isStringListOrAbsent(input.allowCombos) &&
    isStringListOrAbsent(input.allowModels) &&
    isStringListOrAbsent(input.allowTiers) &&
    (input.maxPower === undefined ||
      input.maxPower === null ||
      typeof input.maxPower === "number") &&
    isStringOrAbsent(input.defaultTier) &&
    isStringOrAbsent(input.contextCompression) &&
    isStringOrAbsent(input.chaosMode);
  if (fn && clean) {
    try {
      const r = fn({
        present: true,
        allowCombos: input.allowCombos ?? null,
        allowModels: input.allowModels ?? null,
        allowTiers: input.allowTiers ?? null,
        maxPower: input.maxPower ?? null,
        defaultTier: input.defaultTier ?? null,
        contextCompression: input.contextCompression ?? null,
        chaosMode: input.chaosMode ?? null,
      });
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, value: keyRulesFromOut(r.value) };
    } catch {
      // Surrogate tunggal di daftar/skalar: fallback.
    }
  }
  return validateRoutingRulesFallback(input);
}

const isAsciiStringListOrAbsent = (v) =>
  isStringListOrAbsent(v) &&
  (!Array.isArray(v) || v.every((e) => /^[\x00-\x7F]*$/.test(e)));

function mergeSideClean(side) {
  if (side === null || side === undefined) return true;
  if (typeof side !== "object" || Array.isArray(side)) return false;
  return (
    isAsciiStringListOrAbsent(side.allowCombos) &&
    isAsciiStringListOrAbsent(side.allowModels) &&
    isAsciiStringListOrAbsent(side.allowTiers) &&
    isStringOrAbsent(side.defaultTier) &&
    isStringOrAbsent(side.contextCompression) &&
    isStringOrAbsent(side.chaosMode)
  );
}

function mergeSideArg(side) {
  if (!side) return { present: false };
  return {
    present: true,
    allowCombos: side.allowCombos ?? null,
    allowModels: side.allowModels ?? null,
    allowTiers: side.allowTiers ?? null,
    // powers asli menyaring typeof number saja.
    maxPower: typeof side.maxPower === "number" ? side.maxPower : null,
    defaultTier: side.defaultTier ?? null,
    contextCompression: side.contextCompression ?? null,
    chaosMode: side.chaosMode ?? null,
  };
}

/** Gabung aturan templat + key (keyRules.js). */
export function mergeKeyRules(templateRules, keyRules) {
  const fn = nativeFn("mergeKeyRules");
  if (fn && mergeSideClean(templateRules) && mergeSideClean(keyRules)) {
    try {
      const out = fn(mergeSideArg(templateRules), mergeSideArg(keyRules));
      return keyRulesFromOut(out);
    } catch {
      // Surrogate tunggal: fallback.
    }
  }
  return mergeKeyRulesFallback(templateRules, keyRules);
}

// ─── R5: heuristik power tangga model ────────────────────────────────────
//
// powerFromModelId ladder.js; sisanya (DB/registry/localeCompare)
// tetap JS. Delegasi hanya id ASCII.

function powerFromModelIdFallback(modelId) {
  const s = String(modelId || "").toLowerCase();
  if (/(opus|max|xhigh|ultra|thinking|120b)/.test(s)) return 8;
  if (/pro/.test(s)) return 7;
  if (/(flash|lite|mini|low|haiku|nano)/.test(s)) return 4;
  if (/(medium|turbo|sonnet)/.test(s)) return 6;
  return 5;
}

/** Power 1-10 heuristik dari id model (ladder.js). */
export function powerFromModelId(modelId) {
  const fn = nativeFn("powerFromModelId");
  const s = String(modelId || "");
  if (fn && /^[\x00-\x7F]*$/.test(s)) return fn(s);
  return powerFromModelIdFallback(modelId);
}
