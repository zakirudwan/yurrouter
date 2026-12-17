// R6: port usage/pricing/quota aggregation ke Rust
// (rust/yur-native/src/usage.rs) dengan fallback JS identik di
// src/lib/yur/usageNative.js. Sumber: pricing.js (tabel +
// resolusi + biaya), agregasi usageRepo.js, inti quotaPool.js,
// inti freeRankings.js (+ quotaSummary strategies.js).
//
// Langkah "diff" rust-anything: korpus yang sama lewat fallback
// (default, tanpa opt-in) dan addon asli (opt-in
// YUR_NATIVE_USAGE=1). Tabel
// harga diperiksa PER-ENTRI lawan pricing.js asli. Float skor
// peringkat dibandingkan toleransi 1e-9 (ln/pow Rust vs V8 bisa
// beda ulp); sisanya persis (Object.is, termasuk NaN/-0).
//
// Binary native dicari dari YUR_USAGE_NATIVE_PATH (build
// standalone sebelum wiring lib.rs) atau build lokal
// rust/yur-native/*.node; binary lama tanpa fungsi usage*
// membuat blok native di-skip, fallback tetap dibuktikan lawan
// modul asli (pricing/freeScore/scorer).
//
//   cd tests && DATA_DIR=/tmp/yurrouter-test-usage npx vitest run \
//     unit/native-usage.test.js --config vitest.config.js
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MODEL_PRICING,
  PROVIDER_PRICING,
  PATTERN_PRICING,
  getPricingForModel as originalGetPricing,
  calculateCostFromTokens as originalCost,
  formatCost as originalFormatCost,
} from "../../open-sse/providers/pricing.js";
import {
  aggregateDecayedRollupRows as originalDecayed,
  scoreFreeModel as originalScore,
} from "../../src/lib/yur/freeScore.js";
import { collectSignals as originalSignals } from "../../src/lib/yur/scorer.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const triple =
  process.platform === "linux"
    ? `linux-${process.arch}-gnu`
    : `${process.platform}-${process.arch}`;
const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);

function findNativeBinary() {
  const candidates = [process.env.YUR_USAGE_NATIVE_PATH, localBinary].filter(Boolean);
  const require = createRequire(import.meta.url);
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const loaded = require(candidate);
      if (typeof loaded?.usageGetPricingForModel === "function") return candidate;
    } catch {
      // Binary rusak/platform lain: coba kandidat berikutnya.
    }
  }
  return null;
}
const nativeBinary = findNativeBinary();

async function loadUsage() {
  vi.resetModules();
  return import("../../src/lib/yur/usageNative.js");
}

async function loadFallback() {
  vi.stubEnv("YUR_NATIVE_USAGE", "0");
  vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  return loadUsage();
}

async function loadNative() {
  vi.stubEnv("YUR_NATIVE_USAGE", "1");
  vi.stubEnv("YUR_NATIVE_PATH", nativeBinary);
  return loadUsage();
}

afterEach(() => {
  vi.unstubAllEnvs();
});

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

// Jalankan korpus yang sama di fallback dan (bila ada) native,
// bandingkan hasil keduanya + oracle opsional.
async function parity(run, { close = false, oracle = null } = {}) {
  const fallback = await loadFallback();
  expect(fallback.isUsageNative()).toBe(false);
  const expected = run(fallback);
  if (oracle) {
    const oracleResult = oracle();
    if (close) expectCloseDeep(expected, oracleResult);
    else expectExactDeep(expected, oracleResult);
  }
  if (nativeBinary) {
    const native = await loadNative();
    expect(native.isUsageNative()).toBe(true);
    const actual = run(native);
    if (close) expectCloseDeep(actual, expected);
    else expectExactDeep(actual, expected);
  }
  return expected;
}

describe("native-usage pricing", () => {
  it("seluruh tabel harga per-entri identik dengan pricing.js", async () => {
    await parity(
      (u) => {
        const out = [];
        for (const model of Object.keys(MODEL_PRICING)) {
          out.push(u.getPricingForModel(null, model));
          out.push(u.getPricingForModel("provider-apa-pun", model));
          out.push(u.getPricingForModel(null, `vendor/${model}`));
        }
        for (const [provider, models] of Object.entries(PROVIDER_PRICING)) {
          for (const model of Object.keys(models)) {
            out.push(u.getPricingForModel(provider, model));
          }
        }
        for (const { pattern } of PATTERN_PRICING) {
          const sample = pattern.replaceAll("*", "zzz");
          out.push(u.matchPattern(pattern, sample));
          out.push(u.getPricingForModel(null, sample));
          out.push(u.getPricingForModel(null, sample.toUpperCase()));
        }
        return out;
      },
      {
        oracle: () => {
          const out = [];
          for (const model of Object.keys(MODEL_PRICING)) {
            out.push(originalGetPricing(null, model));
            out.push(originalGetPricing("provider-apa-pun", model));
            out.push(originalGetPricing(null, `vendor/${model}`));
          }
          for (const [provider, models] of Object.entries(PROVIDER_PRICING)) {
            for (const model of Object.keys(models)) {
              out.push(originalGetPricing(provider, model));
            }
          }
          for (const { pattern } of PATTERN_PRICING) {
            const sample = pattern.replaceAll("*", "zzz");
            out.push(true);
            out.push(originalGetPricing(null, sample));
            out.push(originalGetPricing(null, sample.toUpperCase()));
          }
          return out;
        },
      },
    );
  });

  it("rantai resolusi + tepi prototipe/free/unknown", async () => {
    const cases = [
      [null, "cline-free/deepseek-v4.1-flash"],
      ["tokenrouter", "cline-free/deepseek-v4.1-flash"],
      [null, "CLINE-FREE/apa-pun"],
      [null, "model-tak-dikenal-xyz"],
      [null, ""],
      [null, null],
      [undefined, undefined],
      ["gh", "gpt-5.3-codex"],
      [null, "constructor"],
      ["constructor", "gpt-5"],
      [null, "__proto__"],
      [null, "vendor/constructor"],
      [null, "gpt-9-codex-high"],
      [null, "MINIMAX-zzz"],
      [null, "deepseek/deepseek-chat"],
      [null, "a/b/claude-sonnet-4-6"],
    ];
    await parity((u) => cases.map(([p, m]) => u.getPricingForModel(p, m)), {
      oracle: () => cases.map(([p, m]) => originalGetPricing(p, m)),
    });
    await parity((u) =>
      ["cline-free/x", "deepseek-chat", "", null, undefined, 42].map((m) => u.isFreeModel(m)),
    );
    await parity((u) =>
      [
        ["gpt-5*", "GPT-5.2"],
        ["*-codex", "a-b-codex"],
        ["deepseek-*reasoner*", "deepseek-v3-reasoner-x"],
        ["gpt-5.2", "gpt-5x2"],
        ["*", ""],
        ["a*b*c", "acb"],
      ].map(([p, m]) => u.matchPattern(p, m)),
    );
  });

  it("formatCost + biaya token + tier", async () => {
    const costs = [0, -0, 1.005, 2.675, 0.125, -0.004, 1234.567, NaN, Infinity, -Infinity, 1e21, null, undefined];
    await parity((u) => costs.map((c) => u.formatCost(c)), {
      oracle: () => costs.map((c) => originalFormatCost(c)),
    });
    const tokenCases = [
      [{ prompt_tokens: 1000000, cached_tokens: 200000, cache_creation_input_tokens: 100000, completion_tokens: 500000, reasoning_tokens: 100000 }, MODEL_PRICING["claude-sonnet-4-6"]],
      [{ input_tokens: 1000000, output_tokens: 0, cached_tokens: 1000000 }, { input: 2, output: 8 }],
      [{ prompt_tokens: "100000", completion_tokens: "50000" }, { input: 1, output: 2, cached: 0 }],
      [{ prompt_tokens: 0, input_tokens: 700, completion_tokens: 0, output_tokens: 300 }, { input: 1, output: 1 }],
      [null, { input: 1, output: 1 }],
      [{ prompt_tokens: 100 }, null],
      [{ prompt_tokens: 100, completion_tokens: 100 }, {}],
      [{ prompt_tokens: 100, cached_tokens: 500 }, { input: 3, output: 9, cached: null }],
    ];
    await parity(
      (u) => tokenCases.map(([t, p]) => u.calculateCostFromTokens(t, p)),
      { oracle: () => tokenCases.map(([t, p]) => originalCost(t, p)) },
    );
    await parity((u) => [
      u.calculateCost("ag", "gemini-2.5-flash", { prompt_tokens: 100000, completion_tokens: 50000 }),
      u.calculateCost(null, "gemini-2.5-flash", { prompt_tokens: 1 }),
      u.calculateCost("ag", "tak-dikenal", { prompt_tokens: 1 }),
      u.calculateCost("ag", "cline-free/x", { prompt_tokens: 1000000 }),
    ]);
    await parity((u) => [0, 1, 4, 5, 7, 8, 10, NaN, "8", null].map((p) => u.tierOfPower(p)));
  });
});

describe("native-usage usageRepo aggregation", () => {
  it("mask, bucket, kunci tanggal", async () => {
    await parity((u) => [
      u.maskApiKey("  abc  "),
      u.maskApiKey("sk-1234567890abcdef"),
      u.maskApiKey(""),
      u.maskApiKey(null),
      u.maskApiKey(42),
      u.apiKeyBucketKey("secret-key", "gpt-5", null),
      u.apiKeyBucketKey("secret-key", "gpt-5", "ag"),
      u.apiKeyBucketKey("secret-key2", null, ""),
      u.dateKeyAtOffset(Date.UTC(2026, 11, 4), 420),
      u.dateKeyAtOffset(Date.UTC(2026, 11, 4) - 1, 0),
      u.dateKeyAtOffset(NaN, 0),
      u.dateKeyAtOffset(0, -300),
    ]);
  });

  it("aggregateEntryToDay berurutan", async () => {
    const entries = [
      { provider: "ag", model: "gemini-2.5-flash", connectionId: "c1", apiKey: "sk-abcdefghijklmnop", endpoint: "/v1/chat", cost: 0.5, tokens: { prompt_tokens: 100, completion_tokens: 50, cached_tokens: 10 } },
      { model: "m2", tokens: { input_tokens: 7, output_tokens: 3 } },
      { provider: "ag", model: "gemini-2.5-flash", connectionId: "c1", apiKey: "sk-abcdefghijklmnop", endpoint: "/v1/chat", cost: 0.25, tokens: { prompt_tokens: 10, completion_tokens: 5, cache_read_input_tokens: 2 } },
      { provider: "constructor", model: "m3", tokens: { prompt_tokens: 1, completion_tokens: 1 } },
    ];
    await parity((u) => {
      let day = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
      for (const entry of entries) day = u.aggregateEntryToDay(day, entry);
      return day;
    });
  });

  const statsDailyInput = {
    period: "7d",
    dayRows: [
      {
        dateKey: "2026-12-02",
        data: {
          promptTokens: 100, completionTokens: 50, cachedTokens: 10, cost: 1.5,
          byProvider: { ag: { requests: 2, promptTokens: 100, completionTokens: 50, cachedTokens: 10, cost: 1.5 } },
          byModel: { "gemini|ag": { requests: 2, promptTokens: 100, completionTokens: 50, cachedTokens: 10, cost: 1.5, rawModel: "gemini", provider: "ag" } },
          byAccount: { "conn-123456789": { requests: 2, promptTokens: 100, completionTokens: 50, cachedTokens: 10, cost: 1.5, rawModel: "gemini", provider: "ag" } },
          byApiKey: {
            "sk-abcdefghijklmnop|gemini|ag": { requests: 1, promptTokens: 60, completionTokens: 30, cachedTokens: 10, cost: 1, rawModel: "gemini", provider: "ag", apiKey: "sk-abcdefghijklmnop" },
            "local-no-key|gemini|ag": { requests: 1, promptTokens: 40, completionTokens: 20, cachedTokens: 0, cost: 0.5, rawModel: "gemini", provider: "ag", apiKey: null },
          },
          byEndpoint: { "/v1/chat|gemini|ag": { requests: 2, promptTokens: 100, completionTokens: 50, cachedTokens: 10, cost: 1.5, endpoint: "/v1/chat", rawModel: "gemini", provider: "ag" } },
        },
      },
      {
        dateKey: "2026-12-03",
        data: {
          promptTokens: 10, completionTokens: 5, cachedTokens: 0, cost: 0.25,
          byProvider: { ag: { requests: 1, promptTokens: 10, completionTokens: 5, cachedTokens: 0, cost: 0.25 } },
          byModel: { "gemini|ag": { requests: 1, promptTokens: 10, completionTokens: 5, cachedTokens: 0, cost: 0.25, rawModel: "gemini", provider: "ag" } },
          byAccount: {},
          byApiKey: { "local-no-key|model-lain|ag": { requests: 1, promptTokens: 10, completionTokens: 5, cachedTokens: 0, cost: 0.25, rawModel: "model-lain", provider: "ag", apiKey: null } },
          byEndpoint: {},
        },
      },
    ],
    overlayRows: [
      { timestamp: "2026-12-03T10:00:00.000Z", provider: "ag", model: "gemini", connectionId: "conn-123456789", apiKey: "sk-abcdefghijklmnop", endpoint: "/v1/chat" },
    ],
    connectionMap: { "conn-123456789": "Akun A" },
    providerNodeNameMap: { ag: "Antigravity" },
    apiKeyMap: { "sk-abcdefghijklmnop": { name: "Kunci Utama", id: "k1" } },
  };

  const statsLiveInput = {
    period: "24h",
    liveRows: [
      { timestamp: "2026-12-04T01:00:00.000Z", provider: "ag", model: "gemini", connectionId: "conn-123456789", apiKey: " sk-abcdefghijklmnop ", endpoint: null, promptTokens: 9, completionTokens: 9, cost: 0.25, tokens: { prompt_tokens: 10, completion_tokens: 5, cached_tokens: 2 } },
      { timestamp: "2026-12-04T02:00:00.000Z", provider: null, model: "model-x", connectionId: null, apiKey: null, endpoint: "/v1/embed", promptTokens: 3, completionTokens: 0, cost: 0, tokens: {} },
      { timestamp: "2026-12-04T03:00:00.000Z", provider: "ag", model: "gemini", connectionId: "conn-123456789", apiKey: null, endpoint: "/v1/chat", promptTokens: 0, completionTokens: 0, cost: 0.1, tokens: { input_tokens: 4, output_tokens: 2 } },
    ],
    connectionMap: { "conn-123456789": "Akun A" },
    providerNodeNameMap: { ag: "Antigravity" },
    apiKeyMap: { "sk-abcdefghijklmnop": { name: "Kunci Utama", id: "k1" } },
  };

  it("aggregateUsageStatsCore harian + live", async () => {
    const daily = await parity((u) => u.aggregateUsageStatsCore(statsDailyInput));
    expect(daily.totalRequests).toBe(3);
    expect(daily.byModel["gemini (ag)"].lastUsed).toBe("2026-12-03T10:00:00.000Z");
    // Bucket local-no-key menggabungkan dua model (perilaku asli).
    expect(daily.byApiKey["local-no-key"].requests).toBe(2);
    const live = await parity((u) => u.aggregateUsageStatsCore(statsLiveInput));
    expect(live.totalPromptTokens).toBe(17);
    await parity((u) => u.aggregateUsageStatsCore({ period: "all", dayRows: [] }));
  });

  it("last10, recent, active, chart, persentil", async () => {
    const now = Date.UTC(2026, 11, 4, 12, 30);
    await parity((u) =>
      u.last10Minutes(
        [
          { timestamp: "2026-12-04T12:29:30.000Z", promptTokens: 5, completionTokens: 2, cost: 0.1 },
          { timestamp: "2026-12-04T12:21:00.000Z", promptTokens: 1, completionTokens: 1, cost: 0.01 },
          { timestamp: "2026-12-04T12:00:00.000Z", promptTokens: 99, completionTokens: 99, cost: 9 },
        ],
        now,
      ),
    );
    const recentRows = [
      { timestamp: "2026-12-04T12:29:30.000Z", model: "m", provider: "p", status: "ok", tokens: { prompt_tokens: 5, completion_tokens: 2, cached_tokens: 1 } },
      { timestamp: "2026-12-04T12:29:10.000Z", model: "m", provider: "p", status: "ok", tokens: { prompt_tokens: 5, completion_tokens: 2 } },
      { timestamp: "2026-12-04T12:28:00.000Z", model: "m", provider: "p", tokens: { prompt_tokens: 0, completion_tokens: 0 } },
      { timestamp: "2026-12-04T12:27:00.000Z", model: "m2", provider: null, tokens: { input_tokens: 3, output_tokens: 4 } },
    ];
    await parity((u) => u.recentRequests(recentRows, true));
    await parity((u) => u.recentRequests(recentRows, false));
    await parity((u) =>
      u.activeRequests(
        { "conn-1": { "gemini (ag)": 2, plain: 1, "mati (x)": 0, "a (b) (c)": 3 } },
        { "conn-1": "Akun A" },
      ),
    );
    const dayRows = [
      { dateKey: "2026-12-01", data: { promptTokens: 10, completionTokens: 5, cost: 0.5, requests: 3 } },
      { dateKey: "2026-12-04", data: { promptTokens: 20, completionTokens: 5, cost: 0.25, requests: 2 } },
    ];
    for (const period of ["7d", "30d", "60d", "all", "periode-aneh"]) {
      await parity((u) => u.chartDataCore({ period, todayKey: "2026-12-04", dayRows }));
    }
    const chartRows = [
      { timestamp: "2026-12-04T01:30:00.000Z", promptTokens: 10, completionTokens: 5, cost: 0.1 },
      { timestamp: "2026-12-04T23:30:00.000Z", promptTokens: 1, completionTokens: 1, cost: 0.01 },
    ];
    await parity((u) =>
      u.chartDataCore({
        period: "today",
        nowMs: Date.UTC(2026, 11, 4, 12, 0),
        startOfDayMs: Date.UTC(2026, 11, 3, 17, 0),
        tzOffsetMinutes: 420,
        rows: chartRows,
      }),
    );
    await parity((u) =>
      u.chartDataCore({
        period: "24h",
        nowMs: Date.UTC(2026, 11, 4, 12, 0),
        tzOffsetMinutes: 420,
        rows: chartRows,
      }),
    );
    await parity((u) => [
      u.percentile([10, 20, 30, 40], 50),
      u.percentile([], 95),
      u.percentile([1], NaN),
      u.percentile([5, "x", null, 15], 100),
      u.estimateP95FromBuckets({ latLt500: 90, latLt1000: 10 }, 100),
      u.estimateP95FromBuckets({ latGte15000: 100 }, 100),
      u.estimateP95FromBuckets({}, 0),
      u.estimateP95FromBuckets(null, 10),
    ]);
  });
});

describe("native-usage quotaPool", () => {
  it("pool key, sinyal body, estimasi token", async () => {
    const bodies = [
      { messages: [{ role: "system", content: "sistem" }, { role: "user", content: "halo dunia" }, { role: "assistant", content: "jawaban" }], max_tokens: 100 },
      { messages: [{ role: "user", content: [{ type: "text", text: "blok" }, { type: "image_url" }] }], tools: [{ type: "function" }] },
      { contents: [{ role: "user", parts: [{ text: "gemini" }] }] },
      { prompt: "prompt langsung" },
      {},
      null,
      { messages: [{ role: "tool", content: "hasil", tool_calls: [{ id: "1" }] }] },
    ];
    await parity(
      (u) => bodies.map((b) => u.collectSignals(b)),
      { oracle: () => bodies.map((b) => originalSignals(b)) },
    );
    await parity((u) => bodies.map((b) => u.estimateRequestTokens(b)));
    await parity((u) => bodies.map((b) => u.extractPromptText(b)));
    await parity((u) => [
      u.splitPoolKey("ag/gemini-2.5-flash"),
      u.splitPoolKey("tanpa-slash"),
      u.poolKeyOf("antigravity", "ag/gemini-2.5-flash"),
      u.normalizeFreeRankingKey("antigravity", " gemini "),
      u.normalizePoolKey("antigravity", "ag/gemini"),
      u.normalizePoolKey("antigravity", "  polos  "),
    ]);
  });

  it("pool usage, keputusan reservasi, reserved, anggota, summary", async () => {
    await parity((u) => [
      u.poolUsageCore({ tpmLimit: 1000, tpdLimit: 100000 }, [{ tpmUsed: 300 }, { tpmUsed: 200 }], 100),
      u.poolUsageCore({ tpdLimit: 10000 }, [{ tpdUsed: 2500 }], 500),
      u.poolUsageCore({}, [], 0),
      u.poolUsageCore(null, [], 0),
      u.reserveQuotaDecision({ tpmLimit: 1000 }, 900, 0, 50, 100),
      u.reserveQuotaDecision({ tpmLimit: 1000 }, 900, 0, 50, 50),
      u.reserveQuotaDecision({}, 0, 0, 0, 10),
      u.reserveQuotaDecision(null, 0, 0, 0, 10),
    ]);
    await parity((u) =>
      u.sumReservedByPool(
        [
          { poolKey: "ag/m", tokens: 10, status: "active", expiresAt: "2026-12-04T13:00:00.000Z" },
          { poolKey: "ag/m", tokens: 5, status: "released", expiresAt: "2026-12-04T13:00:00.000Z" },
          { poolKey: "ag/m", tokens: 7, status: "active", expiresAt: "2026-12-04T11:00:00.000Z" },
          { poolKey: "ag/lain", tokens: 3, status: "active", expiresAt: "2026-12-04T13:00:00.000Z" },
        ],
        "2026-12-04T12:00:00.000Z",
      ),
    );
    await parity((u) => [
      u.quotaSharedMembers(
        [
          { provider: "ag", modelId: "m1", routable: 1 },
          { provider: "ag", modelId: "m2", routable: 0 },
          { provider: "ag", modelId: "m3", routable: true },
        ],
        null,
      ),
      u.quotaSharedMembers([{ provider: "ag", modelId: "m1", routable: 1 }], "m1"),
    ]);
    const now = Date.UTC(2026, 11, 4, 12, 0);
    await parity((u) => [
      u.quotaSummary(
        [{ tpmUsed: 250, tpdUsed: 1000, rpmUsed: 5, tpmWindowStart: now - 30000 }],
        { tpmLimit: 1000, tpdLimit: 10000, rpmLimit: 10 },
        250,
        now,
      ),
      u.quotaSummary([{ exhaustedUntil: now + 3600000, tpmUsed: 1000 }], { tpmLimit: 1000 }, 0, now),
      u.quotaSummary([], { tpmLimit: 1000 }, 0, now),
      u.quotaSummary([{ rpmUsed: 1 }], null, 0, now),
    ]);
  });
});

describe("native-usage freeRankings", () => {
  it("round, verdict, decayed, score lawan freeScore asli", async () => {
    await parity((u) => [
      u.roundRankingValue(1.25, 1),
      u.roundRankingValue(null, 1),
      u.roundRankingValue(Infinity, 3),
      u.roundRankingValue(0.12345, 3),
      u.mapAuthenticityVerdict("asli"),
      u.mapAuthenticityVerdict("palsu"),
      u.mapAuthenticityVerdict(null),
      u.mapAuthenticityVerdict("aneh"),
    ]);
    const now = Date.UTC(2026, 11, 4, 12, 0);
    const bucketHour = now / 3600000;
    const rows = [
      { source: "traffic", bucketHour, requests: 100, successes: 90, failures: 10, latencySumMs: 50000, latencyCount: 100, latLt500: 95, latLt1000: 5, lastStatus: "ok" },
      { source: "traffic", bucketHour: bucketHour - 12, requests: 100, successes: 50, failures: 50, latencySumMs: 200000, latencyCount: 100, latLt2000: 100, lastError: "timeout" },
      { source: "chaos", bucketHour, requests: 999, successes: 0, failures: 999 },
    ];
    await parity((u) => u.aggregateDecayedRollupRows(rows, now), {
      close: true,
      oracle: () => originalDecayed(rows, now),
    });
    const statsCases = [
      { successes: 90, failures: 10, p95LatencyMs: 500, probesOk: 9, probesTotal: 10, authenticityVerdict: "asli", quotaHeadroom: 0.8 },
      { successes: 3, failures: 0, p95LatencyMs: null, probesOk: 0, probesTotal: 0, authenticityVerdict: null, quotaHeadroom: null },
      { successes: 90, failures: 10, authenticityVerdict: "palsu" },
      { successes: 0, failures: 0 },
    ];
    await parity((u) => statsCases.map((s) => u.scoreFreeModel(s)), {
      close: true,
      oracle: () => statsCases.map((s) => originalScore(s)),
    });
  });

  it("buildFreeRankingsCore utuh", async () => {
    const now = Date.UTC(2026, 11, 4, 12, 0);
    const bucketHour = now / 3600000;
    const row = (key, source, successes, failures) => ({
      key,
      provider: key.split("/")[0],
      model: key.split("/").slice(1).join("/"),
      source,
      bucketHour,
      requests: successes + failures,
      successes,
      failures,
      latencySumMs: (successes + failures) * 400,
      latencyCount: successes + failures,
      latLt500: successes + failures,
    });
    const input = {
      nowMs: now,
      range: "24h",
      rows: [
        row("ag/model-a", "traffic", 95, 5),
        row("ag/model-a", "probe", 10, 0),
        row("ag/model-b", "traffic", 50, 50),
        row("ag/model-c", "traffic", 3, 0),
        row("ag/model-palsu", "traffic", 99, 1),
        row("ag/model-chaos", "chaos", 0, 99),
        row("provider-bayar/model-x", "traffic", 99, 1),
      ],
      catalog: [
        { key: "ag/model-a", provider: "ag", modelId: "model-a", status: "active", displayName: "Model A", tpmLimit: 1000 },
        { key: "ag/model-nonaktif", provider: "ag", modelId: "model-nonaktif", status: "inactive" },
      ],
      maskingRows: [
        { key: "ag/model-palsu", provider: "ag", model: "model-palsu", verdict: "palsu" },
        { key: "ag/model-a", provider: "ag", model: "model-a", verdict: "asli" },
      ],
      quotaStates: [{ key: "ag/model-a", provider: "ag", modelId: "model-a", tpmUsed: 250 }],
      reservedByKey: { "ag/model-a": 250 },
      freeProviders: ["ag"],
      noAuthModels: [{ key: "opencode/model-gratis", provider: "opencode", model: "model-gratis", displayName: "Gratis" }],
    };
    const out = await parity((u) => u.buildFreeRankingsCore(input), { close: true });
    expect(out.summary).toEqual({
      total: 5,
      rankedCount: 2,
      insufficientCount: 2,
      excludedCount: 1,
    });
    expect(out.rankings[0].model).toBe("model-a");
    expect(out.rankings[0].rank).toBe(1);
    expect(out.rankings[0].quotaHeadroom).toBe(0.5);
    expect(out.excluded[0].model).toBe("model-palsu");
    expect(out.checkedAt).toBe("2026-12-04T12:00:00.000Z");
  });

  it("gerbang: kunci prototipe / numerik string / kunci ranking uppercase jatuh ke fallback", async () => {
    // Hasil harus sama fallback vs native (native menggerbang),
    // bukan melempar atau menyimpang.
    await parity((u) =>
      u.aggregateEntryToDay(
        { requests: 0 },
        { provider: "constructor", model: "m", tokens: { prompt_tokens: "5", completion_tokens: 1 } },
      ),
    );
    const now = Date.UTC(2026, 11, 4, 12, 0);
    await parity(
      (u) =>
        u.buildFreeRankingsCore({
          nowMs: now,
          range: "24h",
          rows: [
            {
              key: "ag/MiniMax-M2.5",
              provider: "ag",
              model: "MiniMax-M2.5",
              source: "traffic",
              bucketHour: now / 3600000,
              requests: 30,
              successes: 29,
              failures: 1,
              latencyCount: 30,
              latLt500: 30,
            },
          ],
          catalog: [],
          maskingRows: [],
          quotaStates: [],
          reservedByKey: {},
          freeProviders: ["ag"],
          noAuthModels: [],
        }),
      { close: true },
    );
  });
});


// ─── Wiring: opt-in flag + throw/garbage->fallback + caller usageRepo ──
// Stub addon: semua fungsi usage* dicatat; mode "throw" melempar,
// mode "ok" mengembalikan sentinel untuk calculateCostFromTokens
// (fungsi lain tidak dipakai dalam mode ok di tes ini).
const USAGE_NATIVE_FNS = [
  "usageIsFreeModel", "usageMatchPattern", "usageGetPricingForModel",
  "usageFormatCost", "usageCalculateCostFromTokens", "usageCalculateCost",
  "usageTierOfPower", "usageMaskApiKey", "usageApiKeyBucketKey",
  "usageDateKeyAtOffset", "usageAggregateEntryToDay",
  "usageAggregateUsageStatsCore", "usageLast10Minutes", "usageRecentRequests",
  "usageActiveRequests", "usageChartDataCore", "usagePercentile",
  "usageEstimateP95FromBuckets", "usageSplitPoolKey", "usagePoolKeyOf",
  "usageExtractPromptText", "usageCollectSignals", "usageEstimateRequestTokens",
  "usagePoolUsageCore", "usageReserveQuotaDecision", "usageSumReservedByPool",
  "usageQuotaSharedMembers", "usageQuotaSummary", "usageRoundRankingValue",
  "usageMapAuthenticityVerdict", "usageAggregateDecayedRollupRows",
  "usageScoreFreeModel", "usageNormalizeFreeRankingKey", "usageNormalizePoolKey",
  "usageBuildFreeRankingsCore",
];
const STUB_SOURCE = `
exports.hello = () => "hello from yur-native";
for (const name of ${JSON.stringify(USAGE_NATIVE_FNS)}) {
  exports[name] = (...args) => {
    (globalThis.__usageStubCalls ??= []).push({ name, args });
    if (process.env.YUR_USAGE_STUB_MODE === "throw") throw new Error("stub native boom");
    if (process.env.YUR_USAGE_STUB_MODE === "garbage-string") return "0.424242";
    if (process.env.YUR_USAGE_STUB_MODE === "garbage-null") return null;
    if (process.env.YUR_USAGE_STUB_MODE === "garbage-object") return { cost: 0.424242 };
    if (name === "usageCalculateCostFromTokens") return 0.424242;
    if (name === "usageCalculateCost") return 0.424242;
    return null;
  };
}
`;

function writeStubAddon() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "yur-usage-stub-"));
  const file = path.join(dir, "stub-addon.cjs");
  writeFileSync(file, STUB_SOURCE);
  return file;
}

async function loadWithStub(mode = "ok") {
  globalThis.__usageStubCalls = [];
  vi.stubEnv("YUR_NATIVE_USAGE", "1");
  vi.stubEnv("YUR_NATIVE_PATH", writeStubAddon());
  vi.stubEnv("YUR_USAGE_STUB_MODE", mode);
  return loadUsage();
}

// Korpus yang menyentuh SETIAP fungsi ekspor usageNative dengan
// input yang lolos gerbang delegasi (native benar-benar dicoba).
function usageCorpus(u) {
  const now = Date.UTC(2026, 11, 4, 12, 0);
  return [
    u.isFreeModel("cline-free/x"),
    u.matchPattern("gpt-5*", "GPT-5.2"),
    u.getPricingForModel(null, "claude-sonnet-4-6"),
    u.formatCost(1.005),
    u.calculateCostFromTokens({ prompt_tokens: 1000, completion_tokens: 500 }, { input: 3, output: 15 }),
    u.calculateCost("ag", "gemini-2.5-flash", { prompt_tokens: 1000, completion_tokens: 500 }),
    u.tierOfPower(8),
    u.maskApiKey("sk-1234567890abcdef"),
    u.apiKeyBucketKey("secret-key", "gpt-5", "ag"),
    u.dateKeyAtOffset(now, 420),
    u.aggregateEntryToDay(
      { requests: 0 },
      { provider: "ag", model: "m", apiKey: "sk-abcdefghijklmnop", cost: 0.5, tokens: { prompt_tokens: 10, completion_tokens: 5 } },
    ),
    u.aggregateUsageStatsCore({ period: "all", dayRows: [] }),
    u.last10Minutes([{ timestamp: "2026-12-04T12:29:30.000Z", promptTokens: 5, completionTokens: 2, cost: 0.1 }], now),
    u.recentRequests([{ timestamp: "2026-12-04T12:29:30.000Z", model: "m", provider: "p", tokens: { prompt_tokens: 5, completion_tokens: 2 } }]),
    u.activeRequests({ "conn-1": { "gemini (ag)": 2 } }, { "conn-1": "Akun A" }),
    u.chartDataCore({ period: "7d", todayKey: "2026-12-04", dayRows: [] }),
    u.percentile([10, 20, 30, 40], 50),
    u.estimateP95FromBuckets({ latLt500: 90, latLt1000: 10 }, 100),
    u.splitPoolKey("ag/gemini-2.5-flash"),
    u.poolKeyOf("antigravity", "ag/gemini-2.5-flash"),
    u.extractPromptText({ messages: [{ role: "user", content: "halo" }] }),
    u.collectSignals({ messages: [{ role: "user", content: "halo" }] }),
    u.estimateRequestTokens({ messages: [{ role: "user", content: "halo" }], max_tokens: 100 }),
    u.poolUsageCore({ tpmLimit: 1000 }, [{ tpmUsed: 300 }], 100),
    u.reserveQuotaDecision({ tpmLimit: 1000 }, 900, 0, 50, 100),
    u.sumReservedByPool(
      [{ poolKey: "ag/m", tokens: 10, status: "active", expiresAt: "2026-12-04T13:00:00.000Z" }],
      "2026-12-04T12:00:00.000Z",
    ),
    u.quotaSharedMembers([{ provider: "ag", modelId: "m1", routable: 1 }], null),
    u.quotaSummary([{ tpmUsed: 250 }], { tpmLimit: 1000 }, 0, now),
    u.roundRankingValue(1.25, 1),
    u.mapAuthenticityVerdict("asli"),
    u.aggregateDecayedRollupRows(
      [{ source: "traffic", bucketHour: now / 3600000, requests: 10, successes: 9, failures: 1, latencySumMs: 4000, latencyCount: 10, latLt500: 10 }],
      now,
    ),
    u.scoreFreeModel({ successes: 90, failures: 10, p95LatencyMs: 500, probesOk: 9, probesTotal: 10, authenticityVerdict: "asli", quotaHeadroom: 0.8 }),
    u.normalizeFreeRankingKey("antigravity", " gemini "),
    u.normalizePoolKey("antigravity", "ag/gemini"),
    u.buildFreeRankingsCore({
      nowMs: now, range: "24h", rows: [], catalog: [], maskingRows: [],
      quotaStates: [], reservedByKey: {}, freeProviders: ["ag"], noAuthModels: [],
    }),
  ];
}

describe("native-usage wiring opt-in flag + throw + garbage", () => {
  it("addon melempar di semua fungsi -> fallback JS identik", async () => {
    const fallback = await loadFallback();
    const expected = usageCorpus(fallback);
    const mod = await loadWithStub("throw");
    expect(mod.isUsageNative()).toBe(true);
    expect(usageCorpus(mod)).toEqual(expected);
    // Setiap fungsi native benar-benar dicoba (bukan diam-diam fallback).
    const tried = new Set(globalThis.__usageStubCalls.map((c) => c.name));
    expect([...tried].sort()).toEqual([...USAGE_NATIVE_FNS].sort());
  });

  it("default fallback; hanya YUR_NATIVE_USAGE=1 yang native", async () => {
    const fallback = await loadFallback();
    const expected = usageCorpus(fallback);
    const mod = await loadWithStub("ok");
    // Default (flag dicabut): fallback, addon tidak dipanggil.
    delete process.env.YUR_NATIVE_USAGE;
    expect(mod.isUsageNative()).toBe(false);
    expect(mod.usageNativeLoadError()).toMatch(/YUR_NATIVE_USAGE=1/);
    expect(usageCorpus(mod)).toEqual(expected);
    expect(globalThis.__usageStubCalls).toHaveLength(0);
    // Nilai selain "1" persis tetap fallback.
    for (const value of ["0", "", "true", "yes"]) {
      process.env.YUR_NATIVE_USAGE = value;
      expect(mod.isUsageNative(), value).toBe(false);
      expect(
        mod.calculateCostFromTokens({ prompt_tokens: 1 }, { input: 3, output: 15 }),
      ).not.toBe(0.424242);
    }
    expect(globalThis.__usageStubCalls).toHaveLength(0);
    // Opt-in "1" -> native, tanpa reload modul.
    process.env.YUR_NATIVE_USAGE = "1";
    expect(mod.isUsageNative()).toBe(true);
    expect(mod.usageNativeLoadError()).toBeNull();
    expect(
      mod.calculateCostFromTokens({ prompt_tokens: 1 }, { input: 3, output: 15 }),
    ).toBe(0.424242);
    expect(globalThis.__usageStubCalls).toHaveLength(1);
  });

  it("hasil garbage calculateCostFromTokens/calculateCost -> fallback", async () => {
    const mod = await loadWithStub("ok");
    const tokens = { prompt_tokens: 100000, completion_tokens: 50000 };
    const pricing = { input: 10, output: 20 };
    const expected = originalCost(tokens, pricing);
    for (const mode of ["garbage-string", "garbage-null", "garbage-object"]) {
      vi.stubEnv("YUR_USAGE_STUB_MODE", mode);
      expect(mod.calculateCostFromTokens(tokens, pricing), mode).toBe(expected);
      expect(
        mod.calculateCost("anthropic", "claude-sonnet-4-6", tokens),
        mode,
      ).toBe(originalCost(tokens, originalGetPricing("anthropic", "claude-sonnet-4-6")));
    }
    // Addon benar-benar dicoba di tiap mode garbage.
    expect(globalThis.__usageStubCalls).toHaveLength(6);
  });

  it("caller usageRepo: harga kustom pricingRepo DB, math default/opt-in/flag/throw", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "yurrouter-usage-wire-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tempDir;
    try {
      globalThis.__usageStubCalls = [];
      delete process.env.YUR_NATIVE_USAGE;
      vi.stubEnv("YUR_NATIVE_PATH", writeStubAddon());
      vi.stubEnv("YUR_USAGE_STUB_MODE", "ok");
      vi.resetModules();
      const db = await import("@/lib/db/index.js");
      await db.initDb();
      // Harga kustom DB beda dari tabel pricing.js (input 3 -> 10).
      await db.updatePricing({
        anthropic: { "claude-sonnet-4-6": { input: 10, output: 20, cached: 1, reasoning: 20, cache_creation: 12 } },
      });
      const tokens = { prompt_tokens: 100000, completion_tokens: 50000 };
      const fallbackCost = (100000 * 10 + 50000 * 20) / 1_000_000; // = 2
      const save = (ts) =>
        db.saveRequestUsage({
          timestamp: ts, provider: "anthropic", model: "claude-sonnet-4-6",
          connectionId: "c-wire", apiKey: "sk-wire-secret-key-1234",
          tokens, endpoint: "/v1/messages", status: "ok",
        });
      const costAt = async (ts) => {
        const hist = await db.getUsageHistory({ provider: "anthropic" });
        return hist.find((h) => h.timestamp === ts)?.cost;
      };

      // Default (tanpa opt-in): fallback JS harga DB, addon tak dipanggil.
      await save("2026-12-04T00:00:00.000Z");
      expect(await costAt("2026-12-04T00:00:00.000Z")).toBeCloseTo(fallbackCost, 12);
      expect(globalThis.__usageStubCalls).toHaveLength(0);

      // Opt-in =1: sentinel stub, pricing yang dikirim = harga DB.
      vi.stubEnv("YUR_NATIVE_USAGE", "1");
      await save("2026-12-04T01:00:00.000Z");
      expect(await costAt("2026-12-04T01:00:00.000Z")).toBeCloseTo(0.424242, 12);
      expect(globalThis.__usageStubCalls.map((c) => c.name)).toEqual([
        "usageCalculateCostFromTokens",
      ]);
      expect(JSON.parse(globalThis.__usageStubCalls[0].args[1]).input).toBe(10);

      // Flag 0: fallback JS dengan harga DB yang sama, addon tak dipanggil.
      vi.stubEnv("YUR_NATIVE_USAGE", "0");
      await save("2026-12-04T02:00:00.000Z");
      expect(await costAt("2026-12-04T02:00:00.000Z")).toBeCloseTo(fallbackCost, 12);
      expect(globalThis.__usageStubCalls).toHaveLength(1);

      // Throw saat opt-in: fallback JS, bukan cost 0.
      vi.stubEnv("YUR_NATIVE_USAGE", "1");
      vi.stubEnv("YUR_USAGE_STUB_MODE", "throw");
      await save("2026-12-04T03:00:00.000Z");
      expect(await costAt("2026-12-04T03:00:00.000Z")).toBeCloseTo(fallbackCost, 12);
      expect(globalThis.__usageStubCalls).toHaveLength(2);

      // aggregateEntryToDay TIDAK di-wire: apiKey mentah tak bocor ke stats.
      const stats = await db.getUsageStats("7d");
      expect(JSON.stringify(stats)).not.toContain("sk-wire-secret-key-1234");
    } finally {
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 60000);
});
