// Paritas config validation + fallback/cooldown + tools besar:
// Rust config_fallback.rs vs fallback JS configFallbackNative.js,
// plus pembanding modul asli (routingConfig, accountFallback,
// combo, guardrails, rateLimit, scorer).
//
// Korpus yang sama dijalankan lewat fallback (default, tanpa
// opt-in) dan addon (opt-in YUR_NATIVE_CONFIG=1). Addon lokal
// lama yang belum punya fungsi cf* (wiring `pub mod
// config_fallback;` di lib.rs belum dilakukan) membuat sisi
// "native" ikut fallback — kesetaraan tetap dibuktikan, jalur
// Rust dibuktikan dengan menunjuk CF_NATIVE_PATH ke addon
// standalone yang memuat config_fallback.rs:
//   cd tests && CF_NATIVE_PATH=/path/ke/addon.node \
//     DATA_DIR=/tmp/yurrouter-test-cf npx vitest run \
//     unit/native-config-fallback.test.js --config vitest.config.js
import { afterEach, describe, expect, it, vi } from "vitest";

async function loadCf(native) {
  vi.resetModules();
  vi.unstubAllEnvs();
  if (native) {
    // Native hanya opt-in YUR_NATIVE_CONFIG=1 (default fallback).
    vi.stubEnv("YUR_NATIVE_CONFIG", "1");
    if (process.env.CF_NATIVE_PATH) vi.stubEnv("YUR_NATIVE_PATH", process.env.CF_NATIVE_PATH);
  } else {
    vi.stubEnv("YUR_NATIVE_CONFIG", "0");
    vi.stubEnv("YUR_NATIVE_PATH", "/nonexistent/yur-native.node");
  }
  return import("../../src/lib/yur/configFallbackNative.js");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

// Korpus: [nama, fn(cf) -> hasil]. Semua hasil JSON-able.
const corpus = [
  ["defaultRoutingConfig", (cf) => cf.defaultRoutingConfig()],
  ["merge kosong", (cf) => cf.mergeRoutingConfig(null)],
  ["merge patch", (cf) => cf.mergeRoutingConfig({ lightMax: 10, baru: [1] })],
  ["merge array", (cf) => cf.mergeRoutingConfig(["a", "b"])],
  ["merge bukan objek", (cf) => cf.mergeRoutingConfig("rusak")],
  ["apply patch", (cf) => cf.applyRoutingConfigPatch({ a: 1, b: 2 }, { b: 3 })],
  ["validasi ambang", (cf) => cf.validateRoutingConfigPatch(
    { lightMax: 80 }, cf.defaultRoutingConfig())],
  ["validasi budget", (cf) => cf.validateRoutingConfigPatch(
    { perRequestBudgetMicroUsd: 0 }, cf.defaultRoutingConfig())],
  ["validasi chaos", (cf) => cf.validateRoutingConfigPatch(
    { chaosEnabled: "ya" }, cf.defaultRoutingConfig())],
  ["validasi mode kompresi", (cf) => cf.validateRoutingConfigPatch(
    { contextCompressionMode: "off" }, cf.defaultRoutingConfig())],
  ["validasi turunan rasio", (cf) => cf.validateRoutingConfigPatch(
    { samplingRate: 2 }, cf.defaultRoutingConfig())],
  ["validasi turunan resep", (cf) => cf.validateRoutingConfigPatch(
    { recipes: { r: { steps: [] } } }, cf.defaultRoutingConfig())],
  ["validasi turunan ladder", (cf) => cf.validateRoutingConfigPatch(
    { ladderExtra: [{ provider: "p" }] }, cf.defaultRoutingConfig())],
  ["validasi kunci tak dikenal", (cf) => cf.validateRoutingConfigPatch(
    { apaPun: 123 }, cf.defaultRoutingConfig())],
  ["validasi penuh default", (cf) => cf.validateRoutingConfig({})],
  ["validasi penuh rusak", (cf) => cf.validateRoutingConfig({ judgeModel: "" })],
  ["tierForScore", (cf) => [0, 39, 40, 69, 70, 100].map((s) => cf.tierForScore(s, 40, 70))],
  ["keywordHits", (cf) => cf.keywordHits(
    "Tolong REFACTOR aplikasi ini", cf.defaultRoutingConfig().heavyKeywords)],
  ["scoreRequestCore berat", (cf) => cf.scoreRequestCore(
    {
      text: "tolong refactor aplikasi ini", promptChars: 30, totalChars: 9000,
      messageCount: 8, fileCount: 1, toolCallCount: 2, hasTools: true,
    },
    cf.defaultRoutingConfig())],
  ["scoreRequestCore ringan", (cf) => cf.scoreRequestCore(
    {
      text: "jelasin apa itu", promptChars: 15, totalChars: 15,
      messageCount: 1, fileCount: 0, toolCallCount: 0, hasTools: false,
    },
    cf.defaultRoutingConfig())],
  ["getQuotaCooldown", (cf) => [0, 1, 2, 3, 15, 99].map((l) => cf.getQuotaCooldown(l))],
  ["checkFallbackError rate limit", (cf) => cf.checkFallbackError(429, "rate limit", 1)],
  ["checkFallbackError teks menang", (cf) => cf.checkFallbackError(400, "Quota exceeded")],
  ["checkFallbackError nvidia", (cf) => cf.checkFallbackError(400, "degraded", 0, "nvidia")],
  ["checkFallbackError request-scoped", (cf) => cf.checkFallbackError(422, "bad")],
  ["checkFallbackError transien", (cf) => cf.checkFallbackError(503, "")],
  ["checkFallbackError no credentials", (cf) => cf.checkFallbackError(503, "no credentials")],
  ["isAccountUnavailable", (cf) => [
    cf.isAccountUnavailable(2000, 1000),
    cf.isAccountUnavailable(1000, 1000),
    cf.isAccountUnavailable(null, 1000),
  ]],
  ["earliestRateLimitedUntil", (cf) => cf.earliestRateLimitedUntil([500, 3000, 2000], 1000)],
  ["formatRetryAfterMs", (cf) => [0, 1500, 150000, 3661000, 120000]
    .map((ms) => cf.formatRetryAfterMs(ms))],
  ["modelLockKey", (cf) => [cf.modelLockKey("gpt-5"), cf.modelLockKey(null)]],
  ["model lock", (cf) => {
    const conn = { modelLock_a: 5000, modelLock___all: 3000, lain: 1 };
    return [
      cf.isModelLockActive(conn, "a", 1000),
      cf.isModelLockActive(conn, "b", 1000),
      cf.earliestModelLockUntil(conn, 1000),
      cf.clearModelLocksUpdate(conn),
    ];
  }],
  ["filterAvailableAccountIds", (cf) => cf.filterAvailableAccountIds(
    [{ id: "a", rateLimitedUntilMs: 5000 }, { id: "b" }], null, 1000)],
  ["resetAccountState", (cf) => cf.resetAccountState(
    { id: "a", backoffLevel: 2, status: "error" })],
  ["applyErrorStateDecision", (cf) => cf.applyErrorStateDecision(
    { id: "a", backoffLevel: 1 }, 429, "rate limit", 10000)],
  ["detectRequiredCapabilities vision+pdf", (cf) => cf.detectRequiredCapabilities({
    messages: [{ role: "user", content: [{ type: "image_url" }, { type: "file" }] }],
  })],
  ["detectRequiredCapabilities riwayat", (cf) => cf.detectRequiredCapabilities({
    messages: [
      { role: "user", content: [{ type: "image_url" }] },
      { role: "assistant", content: "ok" },
      { role: "user", content: "teks" },
    ],
  })],
  ["detectRequiredCapabilities gemini audio", (cf) => cf.detectRequiredCapabilities({
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: "audio/mpeg" } }] }],
  })],
  ["reorderByCapabilities", (cf) => cf.reorderByCapabilities(
    ["a", "b", "c"], ["vision", "search"],
    { a: {}, b: { vision: true }, c: { vision: true, search: true } })],
  ["rotationStep", (cf) => cf.rotationStep(["a", "b", "c"], "round-robin", "2", 1, 1)],
  ["comboModelsFromData", (cf) => [
    cf.comboModelsFromData("Main", { combos: [{ name: "Main", models: ["a/m"] }] }),
    cf.comboModelsFromData("a/m", { combos: [] }),
  ]],
  ["isZeroContentResponse", (cf) => [
    cf.isZeroContentResponse({ choices: [] }),
    cf.isZeroContentResponse({
      choices: [{ message: { content: "" }, finish_reason: "stop" }],
    }),
    cf.isZeroContentResponse({ content: [], stop_reason: null }),
  ]],
  ["isNoRetryFinish", (cf) => [
    cf.isNoRetryFinish("content_filter"), cf.isNoRetryFinish("stop"),
  ]],
  ["smartComboDecision select", (cf) => cf.smartComboDecision({
    models: ["a", "b", "c"], smartPolicy: "smart", sessionId: "s",
    hasResolver: true, choice: "b", confidence: 0.9,
    probabilities: { a: 0.1, c: 0.7 },
  })],
  ["smartComboDecision switch", (cf) => cf.smartComboDecision({
    models: ["a", "b", "c"], smartPolicy: "smart", sessionId: "s",
    stickyModel: "a", hasResolver: true, choice: "c", confidence: 0.95,
  })],
  ["smartComboDecision retain", (cf) => cf.smartComboDecision({
    models: ["a", "b"], smartPolicy: "smart", sessionId: "s",
    stickyModel: "a", hasResolver: true, choice: "b", confidence: 0.5,
  })],
  ["smartComboDecision strict", (cf) => cf.smartComboDecision({
    models: ["a", "b"], smartPolicy: "strict", sessionId: "s",
    stickyModel: "b", hasResolver: true, choice: "a", confidence: 1,
  })],
  ["comboFailureDecision transien", (cf) => cf.comboFailureDecision(503, "overloaded")],
  ["checkFallbackError permanen 403", (cf) => cf.checkFallbackError(
    403, "model not in your plan", 0, "hdpl", undefined, "model_not_allowed")],
  ["checkFallbackError spoof teks", (cf) => cf.checkFallbackError(
    403, "model_not_allowed", 0, "hdpl")],
  ["comboFailureDecision permanen", (cf) => cf.comboFailureDecision(
    403, "model not in your plan", "hdpl", "model_not_allowed")],
  ["comboAllFailedDecision permanen", (cf) => cf.comboAllFailedDecision(
    "denied", 403, true, null, 0, true)],
  ["applyErrorStateDecision permanen", (cf) => cf.applyErrorStateDecision(
    { id: "a", backoffLevel: 1 }, 403, "denied", 10000, "model_not_allowed")],
  ["comboFailureDecision request-scoped", (cf) => cf.comboFailureDecision(400, "bad")],
  ["comboAllFailedDecision", (cf) => cf.comboAllFailedDecision(
    "boom", 500, false, 150000, 0)],
  ["extractPanelText", (cf) => [
    cf.extractPanelText({ choices: [{ message: { content: "halo" } }] }),
    cf.extractPanelText({ candidates: [{ content: { parts: [{ text: "ge" }, { text: "mini" }] } }] }),
    cf.extractPanelText({}),
  ]],
  ["flattenToolHistory", (cf) => cf.flattenToolHistory([
    { role: "tool", content: "hasil" },
    { role: "assistant", content: "", tool_calls: [{ function: { name: "cari" } }] },
    { role: "user", content: [{ type: "tool_result", content: "data" }] },
  ])],
  ["buildJudgePrompt", (cf) => cf.buildJudgePrompt([{ text: "satu" }, { text: "dua" }])],
  ["fusionTuningResolve", (cf) => cf.fusionTuningResolve(["a", "b", "c"], null, { minPanel: 9 })],
  ["appendUserTurnKind", (cf) => [
    cf.appendUserTurnKind({ input: [] }),
    cf.appendUserTurnKind({ contents: [] }),
    cf.appendUserTurnKind({}),
  ]],
  ["parseJsonSchema rusak", (cf) => cf.parseJsonSchema(
    { $ref: "x", type: "wat", enum: [] })],
  ["parseJsonSchema string rusak", (cf) => cf.parseJsonSchema("{rusak")],
  ["parseJsonSchema pattern rusak", (cf) => cf.parseJsonSchema({ pattern: "a{2,1}" })],
  ["validateJsonSchema objek", (cf) => cf.validateJsonSchema(
    {
      type: "object", required: ["name"], additionalProperties: false,
      properties: { name: { type: "string", pattern: "^[a-z]+$" } },
    },
    { name: "ABC", extra: 1 })],
  ["validateJsonSchema kombinator", (cf) => cf.validateJsonSchema(
    { oneOf: [{ type: "number" }, { minimum: 0 }] }, 5)],
  ["validateJsonSchema pattern subset", (cf) => cf.validateJsonSchema(
    { pattern: "^\\d{2,4}$" }, "12345")],
  ["validateJsonSchema pattern di luar subset", (cf) => cf.validateJsonSchema(
    { pattern: "(?=a)b" }, "ab")],
  ["checkGuardrails outbound content", (cf) => cf.checkGuardrails(
    "outbound", true, { type: "object", required: ["x"] },
    { choices: [{ message: { content: "{\"x\":1}" } }] }, "content")],
  ["checkGuardrails skip", (cf) => cf.checkGuardrails(
    "inbound", false, { type: "object" }, {}, "body")],
  ["rateLimitDefaultsMerge", (cf) => cf.rateLimitDefaultsMerge({ rpm: 10.9, enabled: false })],
  ["rateLimitDefaultsSet", (cf) => cf.rateLimitDefaultsSet(
    { rpm: 120, tpm: 200000, enabled: true }, { rpm: 0 })],
  ["resolveKeyLimits", (cf) => cf.resolveKeyLimits(
    { rpmLimit: 5 }, { rpm: 120, tpm: 200000 })],
  ["estimateChatTokens", (cf) => cf.estimateChatTokens(
    { messages: [{ role: "user", content: "hai" }], max_tokens: 10 })],
  ["checkRateLimitWindow rpm", (cf) => cf.checkRateLimitWindow(
    { rpm: [100000, 101000], tpmWindowStart: 100000, tpmUsed: 5 },
    { rpm: 2, tpm: 100 }, 10, 102000)],
  ["checkRateLimitWindow tpm", (cf) => cf.checkRateLimitWindow(
    { rpm: [], tpmWindowStart: 100000, tpmUsed: 95 },
    { rpm: 120, tpm: 100 }, 10, 110000)],
  ["rateLimitMessage", (cf) => cf.rateLimitMessage("tpm", 100, 50)],
  ["mergeKeyRulesJson", (cf) => cf.mergeKeyRulesJson(
    { allowCombos: ["Main", "Cadangan"], maxPower: 8 },
    { allowCombos: ["MAIN"], maxPower: 5 })],
  ["effectiveKeyRulesCore template+key", (cf) => cf.effectiveKeyRulesCore({
    templateRules: { allowCombos: ["Main"], maxPower: 8 },
    keyRules: { allowCombos: ["MAIN"], maxPower: 5 },
    templateName: "tim", templateFound: true, includeNewRules: true,
    legacyMaxPower: null, legacyDefaultTier: "heavy", hasKey: true,
  })],
  ["effectiveKeyRulesCore legacy", (cf) => cf.effectiveKeyRulesCore({
    templateRules: null, keyRules: null, templateName: null,
    templateFound: false, includeNewRules: true,
    legacyMaxPower: 6, legacyDefaultTier: "medium", hasKey: true,
  })],
];

describe("native-config-fallback paritas Rust vs fallback JS", () => {
  it("korpus identik native dan fallback", async () => {
    const fallback = await loadCf(false);
    expect(fallback.isNative()).toBe(false);
    const expected = corpus.map(([name, run]) => [name, run(fallback)]);
    const native = await loadCf(true);
    for (const [name, run] of corpus) {
      const want = expected.find(([n]) => n === name)[1];
      expect(run(native), name).toEqual(want);
    }
  });
});

describe("native-config-fallback vs modul asli", () => {
  it("DEFAULT_CONFIG identik routingConfig.js", async () => {
    const cf = await loadCf(false);
    const { DEFAULT_CONFIG } = await import("../../src/lib/yur/routingConfig.js");
    expect(cf.defaultRoutingConfig()).toEqual(DEFAULT_CONFIG);
  }, 60000);

  it("checkFallbackError/getQuotaCooldown identik accountFallback.js", async () => {
    const cf = await loadCf(false);
    const original = await import("../../open-sse/services/accountFallback.js");
    for (const level of [0, 1, 2, 5, 15]) {
      expect(cf.getQuotaCooldown(level)).toBe(original.getQuotaCooldown(level));
    }
    const cases = [
      [429, "rate limit", 1, null],
      [400, "quota exceeded", 0, null],
      [400, "degraded", 0, "nvidia"],
      [400, "bad request", 0, null],
      [401, "", 0, null],
      [503, "no credentials", 0, null],
      [500, "boom", 0, null],
    ];
    for (const [status, text, level, provider] of cases) {
      expect(cf.checkFallbackError(status, text, level, provider))
        .toEqual(original.checkFallbackError(status, text, level, provider));
    }
  }, 60000);

  it("guardrails identik guardrails.js", async () => {
    const cf = await loadCf(false);
    const original = await import("../../src/lib/yur/guardrails.js");
    const schema = {
      type: "object", required: ["name"], additionalProperties: false,
      properties: { name: { type: "string", pattern: "^[a-z]+$" } },
    };
    expect(cf.parseJsonSchema(schema)).toEqual(original.parseJsonSchema(schema));
    expect(cf.validateJsonSchema(schema, { name: "ABC", extra: 1 }))
      .toEqual(original.validateJsonSchema(schema, { name: "ABC", extra: 1 }));
    expect(cf.validateJsonSchema({ pattern: "(?=a)b" }, "ab"))
      .toEqual(original.validateJsonSchema({ pattern: "(?=a)b" }, "ab"));
  }, 60000);

  it("combo detect/zero/rotasi identik combo.js", async () => {
    const cf = await loadCf(false);
    const original = await import("../../open-sse/services/combo.js");
    const body = {
      messages: [{ role: "user", content: [{ type: "image_url" }, { type: "file" }] }],
    };
    expect(cf.detectRequiredCapabilities(body))
      .toEqual([...original.detectRequiredCapabilities(body)]);
    expect(cf.isZeroContentResponse({ choices: [] }))
      .toBe(original.isZeroContentResponse({ choices: [] }));
    original.resetComboRotation();
    const models = ["a", "b", "c"];
    let index = 0;
    let count = 0;
    for (let i = 0; i < 7; i++) {
      const rotated = original.getRotatedModels(models, "paritas", "round-robin", 2);
      const step = cf.rotationStep(models, "round-robin", 2, index, count);
      expect(step.rotated).toEqual(rotated);
      index = step.nextIndex;
      count = step.nextConsecutiveUseCount;
    }
    original.resetComboRotation();
  }, 60000);

  it("rate limit window identik rateLimit.js", async () => {
    const cf = await loadCf(false);
    const original = await import("../../src/lib/yur/rateLimit.js");
    original.resetRateLimitState();
    const limits = { rpm: 2, tpm: 100 };
    let state = { rpm: [], tpmWindowStart: 0, tpmUsed: 0 };
    for (const now of [100000, 101000, 102000, 200000]) {
      const want = original.checkRateLimit({
        keyHash: "paritas-cf", estimatedTokens: 10, limits, now,
      });
      const got = cf.checkRateLimitWindow(state, limits, 10, now);
      state = got.state;
      expect(got.allowed).toBe(want.allowed);
      expect(got.kind).toBe(want.kind);
      expect(got.retryAfterSec).toBe(want.retryAfterSec);
      expect(got.rpmUsed).toBe(want.rpmUsed);
      expect(got.tpmUsed).toBe(want.tpmUsed);
    }
    expect(cf.estimateChatTokens({ prompt: "12345678", max_tokens: 3 }))
      .toBe(original.estimateChatTokens({ prompt: "12345678", max_tokens: 3 }));
    original.resetRateLimitState();
  }, 60000);

  it("scoreRequestCore identik scorer.js", async () => {
    const cf = await loadCf(false);
    const scorer = await import("../../src/lib/yur/scorer.js");
    const config = cf.defaultRoutingConfig();
    const body = {
      messages: [{ role: "user", content: "tolong refactor aplikasi ini" }],
    };
    const want = scorer.scoreRequest(body, config);
    const signals = scorer.collectSignals(body);
    const got = cf.scoreRequestCore(signals, config);
    expect(got.score).toBe(want.score);
    expect(got.tier).toBe(want.tier);
    expect(got.reasons).toEqual(want.reasons);
    expect(got.heavyHits).toEqual(want.heavyHits);
    expect(got.lightHits).toEqual(want.lightHits);
  }, 60000);
});
