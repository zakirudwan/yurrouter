// R5: port likelihood.js (likelihood-ratio + kalibrasi ROC),
// gamificationXp.js (mesin XP/level), inti matematika
// fairshare.js (jendela bergulir/kredit/check/urutan),
// validate+merge keyRules.js, dan powerFromModelId ladder.js
// ke Rust (likelihood.rs, gamification_xp.rs, fairshare.rs,
// key_rules.rs, ladder.rs) dengan fallback JS identik di
// native.js. State/DB/registry/localeCompare tetap JS.
//
// Langkah "diff" rust-anything: korpus yang sama lewat fallback
// (YUR_NATIVE_PATH ke path tidak ada) dan addon asli. Float
// likelihood/ROC dibandingkan toleransi 1e-9 (ln/exp Rust vs V8
// bisa beda ulp); XP/fairshare/keyRules/power persis (Object.is,
// termasuk NaN dan -0). Tanpa binary Rust hanya fallback yang
// dibuktikan. ladder.js sendiri tidak diimpor (menarik
// DB/registry); powerFromModelId dibuktikan lewat native.js.
//
// JALANKAN DENGAN DATA_DIR EKSPLISIT (keyRules menarik modul DB):
//   DATA_DIR=/tmp/yurrouter-test-r5 npx vitest run \
//     tests/unit/native-r5.test.js --config tests/vitest.config.js
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
const hasBinary = existsSync(localBinary);

async function loadModules() {
  vi.resetModules();
  const [likelihood, xp, fairshare, keyRules, native] = await Promise.all([
    import("../../src/lib/yur/likelihood.js"),
    import("../../src/lib/yur/gamificationXp.js"),
    import("../../src/lib/yur/fairshare.js"),
    import("../../src/lib/yur/keyRules.js"),
    import("../../src/lib/yur/native.js"),
  ]);
  return { likelihood, xp, fairshare, keyRules, native };
}

async function loadNative() {
  vi.unstubAllEnvs();
  return loadModules();
}

async function loadFallback() {
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return loadModules();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

function expectCloseDeep(actual, expected, at = "root") {
  if (typeof expected === "number") {
    expect(typeof actual, at).toBe("number");
    if (Number.isNaN(expected)) {
      expect(Number.isNaN(actual), at).toBe(true);
    } else if (!Number.isFinite(expected)) {
      expect(actual, at).toBe(expected);
    } else {
      expect(Math.abs(actual - expected), `${at}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
        1e-9 * Math.max(1, Math.abs(expected)),
      );
    }
    return;
  }
  if (expected === null || typeof expected !== "object") {
    expect(actual, at).toBe(expected);
    return;
  }
  expect(actual, at).not.toBeNull();
  expect(Object.keys(actual).sort(), at).toEqual(Object.keys(expected).sort());
  for (const k of Object.keys(expected)) {
    expectCloseDeep(actual[k], expected[k], `${at}.${k}`);
  }
}

function expectExactDeep(actual, expected, at = "root") {
  if (typeof expected === "number" || expected === null || typeof expected !== "object") {
    expect(Object.is(actual, expected), `${at}: ${actual} vs ${expected}`).toBe(true);
    return;
  }
  expect(actual, at).not.toBeNull();
  expect(Object.keys(actual), at).toEqual(Object.keys(expected));
  for (const k of Object.keys(expected)) {
    expectExactDeep(actual[k], expected[k], `${at}.${k}`);
  }
}

const EVIDENCE_CORPUS = [
  [[], undefined],
  [null, undefined],
  [[{ name: "benchmark", result: "fail", lrKey: "benchmark" }], undefined],
  [
    [
      { name: "benchmark", result: "fail", lrKey: "benchmark" },
      { name: "tokenizer", result: "pass", lrKey: "tokenizer" },
      { name: "bocoran", result: "inconclusive", lrKey: "leak" },
      { name: "Profil latensi", result: "pass", lrKey: null },
    ],
    undefined,
  ],
  [
    ["benchmark", "tokenizer", "identity", "leak", "cutoff", "refusal", "consistency", "indonesian"].map(
      (lrKey) => ({ name: lrKey, result: "fail", lrKey }),
    ),
    0.5,
  ],
  [
    ["benchmark", "tokenizer", "identity", "leak", "cutoff", "refusal", "consistency", "indonesian"].map(
      (lrKey) => ({ name: lrKey, result: "pass", lrKey }),
    ),
    0.9,
  ],
  [[{ name: "x", result: "fail", lrKey: "tak-ada" }], 0.2],
  // lrKey warisan prototipe: JS menemukan Object.prototype.
  [[{ name: "x", result: "fail", lrKey: "constructor" }], 0.2],
  [[{ name: "x", result: "fail", lrKey: "__proto__" }], 0.2],
  [[{ name: 42, result: "fail", lrKey: "leak" }], 0],
  [[{ name: "x", result: "fail", lrKey: "leak" }], 1],
  [[{ name: "x", result: "pass", lrKey: "identity" }], NaN],
  [[{ name: "x", result: "FAIL", lrKey: "benchmark" }], "0.2"],
];

const ROC_CORPUS = [
  [],
  null,
  [{ score: 90, fake: false }, { score: 80, fake: false }],
  [
    ...Array.from({ length: 10 }, (_, i) => ({ score: 10 + i * 5, fake: true })),
    ...Array.from({ length: 10 }, (_, i) => ({ score: 60 + i * 4, fake: false })),
  ],
  [
    { score: 90, fake: true },
    { score: 10, fake: false },
    { score: 50, fake: true },
    { score: 50, fake: false },
  ],
  [{ score: 0, fake: true }, { score: 100, fake: false }],
  [{ score: NaN, fake: true }, { score: 10, fake: false }],
  [{ score: 10, fake: true }, { score: Infinity, fake: false }],
  [{ score: -5.5, fake: true }, { score: 3.25, fake: false }],
  // Baris tidak lolos saringan typeof dibuang di kedua jalur.
  [
    { score: "10", fake: true },
    { score: 20, fake: "ya" },
    { score: 30, fake: true },
    { score: 80, fake: false },
    {},
  ],
];

function fuzzRoc(count) {
  let seed = 0x2f6e2b1;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  return Array.from({ length: count }, () => {
    const n = 2 + Math.floor(rnd() * 40);
    return Array.from({ length: n }, () => ({
      score: Math.floor(rnd() * 120) - 10,
      fake: rnd() < 0.5,
    }));
  });
}

const XP_LEVELS = [0, 1, 2, 2.5, 3, 10, 11, 25, 26, 50, 51, 75, 76, 100, 1000, -5, NaN, Infinity, "10", null, undefined];
const XP_TOTALS = [0, 1, 281, 282, 283, 5000, 14164, 100000, 4049979, -100, NaN, Infinity, "5000", null];
// Titik di mana floor(100*n^1.5) beda dari floor(100*n*sqrt(n)):
// powf Rust wajib cocok dengan Math.pow V8 di sini.
const XP_POW_POINTS = [360004, 455631, 939022, 1356542];

function runXp(xp) {
  return {
    forLevel: XP_LEVELS.map((l) => xp.xpForLevel(l)),
    cumulative: XP_LEVELS.filter((l) => typeof l !== "number" || l <= 1000).map((l) =>
      xp.cumulativeXpForLevel(l),
    ),
    powPoints: XP_POW_POINTS.map((l) => xp.xpForLevel(l)),
    level: XP_TOTALS.map((t) => xp.calculateLevel(t)),
    toNext: XP_TOTALS.map((t) => xp.xpToNextLevel(t)),
    title: XP_LEVELS.map((l) => xp.getLevelTitle(l)),
    tier: XP_LEVELS.map((l) => xp.getLevelTier(l)),
  };
}

function runFairshare(fairshare) {
  const out = [];
  let now = 0;
  const fs = fairshare.createFairShare({
    enabled: true,
    bucketCount: 4,
    bucketMs: 1000,
    maxKeys: 3,
    limitTokensPerWindow: 100,
    now: () => now,
  });
  out.push(fs.windowMs, fs.size);
  out.push(fs.add("kunci-a", 40), fs.add("kunci-b", 10), fs.share("kunci-a"));
  now = 1500;
  out.push(fs.add("kunci-a", 30), fs.share("kunci-a"), fs.share("kunci-b"));
  out.push(fs.check("kunci-a", { estimatedTokens: 30 }));
  out.push(fs.check("kunci-a", { estimatedTokens: 31 }));
  out.push(fs.admit("kunci-b", 95));
  out.push(fs.admit("kunci-b", 5));
  out.push(fs.orderByShare(["kunci-a", "kunci-b", "kunci-c"]));
  out.push(fs.snapshot());
  now = 10000; // semua bucket lama kedaluwarsa
  out.push(fs.share("kunci-a"), fs.snapshot());
  out.push(fs.add("kunci-a", 5), fs.snapshot());
  // LRU maxKeys=3: kunci ke-4 mengusir yang paling lama disentuh.
  fs.add("kunci-c", 1);
  fs.add("kunci-d", 1);
  fs.add("kunci-e", 1);
  out.push(fs.size, fs.orderByShare(["kunci-a", "kunci-c", "kunci-d", "kunci-e"]));
  fs.reset();
  out.push(fs.size, fs.share("kunci-a"));
  // Token string terkonkatenasi di JS asli; jalur fallback sama.
  const fs2 = fairshare.createFairShare({ enabled: true, now: () => 0 });
  out.push(fs2.add("k", "5"), fs2.share("k"), fs2.check("k", { estimatedTokens: "10", limit: 100 }));
  out.push(fs2.orderByShare(["k", "lain"]));
  // Flag mati = fail-open.
  const fsOff = fairshare.createFairShare({ enabled: false, limitTokensPerWindow: 1 });
  out.push(fsOff.add("k", 50), fsOff.share("k"), fsOff.check("k", { estimatedTokens: 50 }));
  // Tanpa batas keras.
  const fsFree = fairshare.createFairShare({ enabled: true, now: () => 0 });
  fsFree.add("k", 999999);
  out.push(fsFree.check("k", { estimatedTokens: 999999 }));
  return out;
}

const VALIDATE_CORPUS = [
  null,
  undefined,
  {},
  [],
  "aturan",
  42,
  { allowCombos: [" Main ", "Main", "cadangan"], allowModels: ["ag/gemini"], allowTiers: ["light", "light", "heavy"], maxPower: 7.9, defaultTier: "medium", contextCompression: "lite", chaosMode: "slow" },
  { allowCombos: [] },
  { allowCombos: ["ok", "  "] },
  { allowCombos: ["ok", 42] },
  { allowModels: "ag/gemini" },
  { allowTiers: ["light", "ultra"] },
  { allowTiers: "light" },
  { maxPower: 0 },
  { maxPower: 10.5 },
  { maxPower: 10 },
  { maxPower: "7" },
  { maxPower: true },
  { maxPower: NaN },
  { defaultTier: "ultra" },
  { defaultTier: 3 },
  { contextCompression: "zip" },
  { chaosMode: "hapus-data" },
  { chaosMode: "garbage" },
  { allowCombos: ["\u00A0Main\uFEFF", "Main"] },
  { allowCombos: ["\uD800"] },
  { unknownField: "diabaikan" },
];

const MERGE_CORPUS = [
  [null, null],
  [{}, {}],
  [{ chaosMode: "timeout" }, { chaosMode: "slow" }],
  [{ chaosMode: "timeout" }, null],
  [
    { allowCombos: ["Main", "Cadangan", "main"], allowTiers: ["light", "medium", "heavy"], maxPower: 8, defaultTier: "light" },
    { allowCombos: ["MAIN", "lain"], allowTiers: ["medium"], maxPower: 5 },
  ],
  [{ allowModels: [] }, null],
  [{ allowCombos: ["Main"] }, { allowCombos: [] }],
  [{ maxPower: NaN }, { maxPower: 5 }],
  [{ maxPower: "8" }, { maxPower: 5 }],
  [{ defaultTier: 3 }, null],
  [{ allowCombos: ["Köln"] }, { allowCombos: ["KÖLN"] }],
  ["bukan-objek", null],
  [0, { maxPower: 3 }],
];

const POWER_CORPUS = [
  "claude-opus-4", "gpt-5-max", "model-xhigh", "llama-120b", "gemini-2.5-pro",
  "gemini-2.5-flash", "claude-haiku-4", "gpt-5-mini", "claude-sonnet-4",
  "model-turbo", "model-xyz", "", "opus-flash", "flash-pro", "sonnet-flash",
  "CLAUDE-OPUS", "promax-1", "proton", null, undefined, 42, "mödél-opus",
];

describe("R5 native vs fallback: likelihood/XP/fairshare/keyRules/ladder", () => {
  it("combineEvidence + calibrateRocThreshold identik di korpus + fuzz ROC", async () => {
    const fuzz = fuzzRoc(200);
    const fallback = await loadFallback();
    expect(fallback.native.isNative()).toBe(false);
    const expectedEvidence = EVIDENCE_CORPUS.map(([tests, prior]) =>
      fallback.likelihood.combineEvidence(tests, prior),
    );
    const expectedRoc = ROC_CORPUS.map((l) => fallback.likelihood.calibrateRocThreshold(l));
    const expectedFuzz = fuzz.map((l) => fallback.likelihood.calibrateRocThreshold(l));

    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    EVIDENCE_CORPUS.forEach(([tests, prior], i) =>
      expectCloseDeep(native.likelihood.combineEvidence(tests, prior), expectedEvidence[i], `evidence[${i}]`),
    );
    ROC_CORPUS.forEach((l, i) =>
      expectCloseDeep(native.likelihood.calibrateRocThreshold(l), expectedRoc[i], `roc[${i}]`),
    );
    fuzz.forEach((l, i) =>
      expectCloseDeep(native.likelihood.calibrateRocThreshold(l), expectedFuzz[i], `rocFuzz[${i}]`),
    );
    // Korpus+fuzz ROC berat di VM bersama; timeout default 5s kurang.
  }, 30000);

  it("mesin XP identik persis di korpus", async () => {
    const fallback = await loadFallback();
    const expected = runXp(fallback.xp);
    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    expectExactDeep(runXp(native.xp), expected, "xp");
  });

  it("fairshare identik persis di skenario ledger", async () => {
    const fallback = await loadFallback();
    const expected = runFairshare(fallback.fairshare);
    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    expectExactDeep(runFairshare(native.fairshare), expected, "fairshare");
  });

  it("validate/merge keyRules identik persis di korpus", async () => {
    const fallback = await loadFallback();
    const expectedValidate = VALIDATE_CORPUS.map((i) => fallback.keyRules.validateRoutingRules(i));
    const expectedMerge = MERGE_CORPUS.map(([t, k]) => fallback.keyRules.mergeKeyRules(t, k));
    const expectedHash = [null, "", "sk-rahasia", 42].map((k) => fallback.keyRules.hashRawKey(k));
    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    VALIDATE_CORPUS.forEach((input, i) =>
      expectExactDeep(native.keyRules.validateRoutingRules(input), expectedValidate[i], `validate[${i}]`),
    );
    MERGE_CORPUS.forEach(([t, k], i) =>
      expectExactDeep(native.keyRules.mergeKeyRules(t, k), expectedMerge[i], `merge[${i}]`),
    );
    [null, "", "sk-rahasia", 42].forEach((k, i) =>
      expect(native.keyRules.hashRawKey(k)).toBe(expectedHash[i]),
    );
  });

  it("powerFromModelId identik persis di korpus", async () => {
    const fallback = await loadFallback();
    const expected = POWER_CORPUS.map((m) => fallback.native.powerFromModelId(m));
    if (!hasBinary) return;
    const native = await loadNative();
    expect(native.native.isNative()).toBe(true);
    POWER_CORPUS.forEach((m, i) =>
      expect(native.native.powerFromModelId(m), `power[${i}]`).toBe(expected[i]),
    );
  });
});
