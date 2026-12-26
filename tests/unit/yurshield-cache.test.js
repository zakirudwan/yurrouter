// YurShield Batch 3 — cache bypass (pipeline + smart idempotency) dan
// aturan fallback trust combo.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/yur/routingConfig.js", () => ({
  getRoutingConfig: async () => ({
    routingVariantsEnabled: false,
    keyRoutingRulesEnabled: false,
    subscriptionFirstEnabled: false,
    monthlyBudgetMicroUsd: 100_000_000,
    monthlyWarnRatio: 0.8,
    lightMax: 40,
    heavyMin: 70,
    maxEscalations: 2,
    maxAttempts: 6,
    maxSidewaysPerTier: 2,
    smartStrategy: "smart-ladder",
  }),
}));
vi.mock("../../src/lib/yur/scorer.js", () => ({
  scoreRequest: () => ({
    score: 15,
    tier: "light",
    reasons: ["mock"],
    signals: {
      text: "halo",
      totalChars: 4,
      hasTools: false,
      toolCallCount: 0,
    },
    heavyHits: [],
    lightHits: [],
  }),
  tierOfPower: () => "light",
  TIER_LABEL: { light: "Ringan", medium: "Menengah", heavy: "Berat" },
}));
vi.mock("../../src/lib/yur/ladder.js", () => ({
  buildTierGroups: async () => ({
    groups: [{ tier: "light", models: ["openai/gpt-4o"] }],
    skippedUnhealthy: [],
    skippedMasking: [],
    skippedExcluded: [],
    excludedFailOpen: false,
    offlineOnly: false,
    subscriptionFirstApplied: false,
    total: 1,
  }),
  loadLadderEntries: async () => [
    { modelStr: "openai/gpt-4o", tier: "light", costIn: 1, costOut: 1 },
  ],
}));
vi.mock("../../src/lib/yur/capabilities.js", () => ({
  resolveCapabilities: async () => new Map([["chat", true]]),
  detectMediaNeeds: () => ({ caps: [], reasons: [] }),
  modelCovers: () => true,
}));
vi.mock("../../src/lib/yur/savings.js", () => ({
  getModelPricing: async () => null,
  priceTokensMicroUsd: () => 0,
}));
vi.mock("@/lib/db/index.js", () => ({
  saveRoutingDecision: async () => ({ id: 1 }),
  getRoutingBudget: async () => ({ spentMicroUsd: 0 }),
  addRoutingSpend: async () => {},
  getModelHealthMapSync: () => new Map(),
}));
vi.mock("../../src/lib/yur/judge.js", () => ({
  isGrayZone: () => false,
  classifyWithJudge: async () => null,
}));
vi.mock("../../src/lib/yur/sessionGrowth.js", () => ({
  checkMidSessionEscalation: () => null,
}));
vi.mock("../../src/lib/yur/sampling.js", () => ({
  maybeSampleTraffic: async () => {},
}));
vi.mock("open-sse/services/combo.js", () => ({
  detectRequiredCapabilities: () => new Set(),
}));

const { createChatPipeline } = await import("../../src/lib/yur/chatPipeline.js");
const { createResponseCache } = await import("../../src/lib/yur/responseCache.js");
const { handleSmartChat } = await import("../../src/lib/yur/smartRouting.js");
const { canFallbackYurShieldTrust } = await import("../../src/lib/yur/yurshield/policy.js");

const completion = (text = "halo") => ({
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1,
  model: "m",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: text },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
});

const bodyOf = (extra = {}) => ({
  model: "combo-a",
  temperature: 0,
  stream: false,
  messages: [{ role: "user", content: "hai" }],
  ...extra,
});

function makePipeline() {
  return createChatPipeline({
    flags: { responseCache: true },
    cache: createResponseCache({ enabled: true }),
  });
}

function okResult() {
  return {
    success: true,
    status: 200,
    response: new Response(JSON.stringify(completion()), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  };
}

async function runPipeline(pipeline, { bypass = false, dispatch = async () => okResult() } = {}) {
  const body = bodyOf();
  const ctx = pipeline.begin({
    body,
    comboName: "combo-a",
    comboStrategies: { "combo-a": { pipeline: { cache: true } } },
    apiKey: "key-1",
    stream: false,
    yurshieldBypassCache: bypass,
  });
  expect(ctx).not.toBeNull();
  if (ctx.cacheHit) {
    return { cacheHit: true, ctx, response: ctx.cachedResponse(), dispatched: false };
  }
  const result = await ctx.tryTarget(
    { targetKey: "openai/gpt-4o", modelIds: ["combo-a"], body },
    dispatch
  );
  const response = result.response ? await ctx.finish(result.response) : null;
  return { cacheHit: false, ctx, response, dispatched: true };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("pipeline response cache + yurshieldBypassCache", () => {
  it("default (tanpa bypass): respons pertama disimpan, kedua cache hit tanpa dispatch", async () => {
    const pipeline = makePipeline();
    let calls = 0;
    const dispatch = async () => {
      calls += 1;
      return okResult();
    };
    const first = await runPipeline(pipeline, { dispatch });
    expect(first.cacheHit).toBe(false);
    expect(first.dispatched).toBe(true);
    expect(calls).toBe(1);
    expect(first.ctx.yurshieldBypassCache).toBe(false);

    const second = await runPipeline(pipeline, { dispatch });
    expect(second.cacheHit).toBe(true);
    expect(second.dispatched).toBe(false);
    expect(calls).toBe(1);
    const text = await second.response.text();
    expect(text).toContain("halo");
    expect(second.response.headers.get("x-yur-cache")).toBe("hit");
  });

  it("yurshieldBypassCache true: lookup dilewati dan respons tidak disimpan", async () => {
    const pipeline = makePipeline();
    let calls = 0;
    const dispatch = async () => {
      calls += 1;
      return okResult();
    };
    const first = await runPipeline(pipeline, { bypass: true, dispatch });
    expect(first.cacheHit).toBe(false);
    expect(first.dispatched).toBe(true);
    expect(first.ctx.yurshieldBypassCache).toBe(true);
    expect(calls).toBe(1);

    const second = await runPipeline(pipeline, { bypass: true, dispatch });
    expect(second.cacheHit).toBe(false);
    expect(second.dispatched).toBe(true);
    expect(calls).toBe(2);

    // Tidak ada entri yang tersimpan: request tanpa bypass pun miss.
    const third = await runPipeline(pipeline, { dispatch });
    expect(third.cacheHit).toBe(false);
    expect(third.dispatched).toBe(true);
    expect(calls).toBe(3);
  });

  it("bypass setelah cache terisi: request bypass tidak menyajikan cache lama", async () => {
    const pipeline = makePipeline();
    let calls = 0;
    const dispatch = async () => {
      calls += 1;
      return okResult();
    };
    await runPipeline(pipeline, { dispatch });
    expect(calls).toBe(1);
    const bypassed = await runPipeline(pipeline, { bypass: true, dispatch });
    expect(bypassed.cacheHit).toBe(false);
    expect(bypassed.dispatched).toBe(true);
    expect(calls).toBe(2);
  });
});

describe("canFallbackYurShieldTrust (combo)", () => {
  it("hanya trusted → non-trusted yang dilarang", () => {
    expect(canFallbackYurShieldTrust("trusted", "trusted")).toBe(true);
    expect(canFallbackYurShieldTrust("trusted", "unknown")).toBe(false);
    expect(canFallbackYurShieldTrust("trusted", "bansos")).toBe(false);
    expect(canFallbackYurShieldTrust("unknown", "trusted")).toBe(true);
    expect(canFallbackYurShieldTrust("unknown", "unknown")).toBe(true);
    expect(canFallbackYurShieldTrust("unknown", "bansos")).toBe(true);
    expect(canFallbackYurShieldTrust("bansos", "trusted")).toBe(true);
    expect(canFallbackYurShieldTrust("bansos", "unknown")).toBe(true);
    expect(canFallbackYurShieldTrust("bansos", "bansos")).toBe(true);
    expect(canFallbackYurShieldTrust(null, "trusted")).toBe(true);
    expect(canFallbackYurShieldTrust(undefined, "unknown")).toBe(true);
  });
});

describe("handleSmartChat idempotency + yurshieldBypassCache", () => {
  function makeRequest(idemKey) {
    return new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idemKey,
      },
    });
  }

  function makeCallModel() {
    let calls = 0;
    const callModel = async () => {
      calls += 1;
      return new Response(JSON.stringify(completion(`hasil-${calls}`)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };
    return { callModel, count: () => calls };
  }

  it("bypass true: Idempotency-Key tidak memutar ulang respons dan tidak disimpan", async () => {
    const { callModel, count } = makeCallModel();
    const body = { ...bodyOf(), model: "auto/smart" };
    const first = await handleSmartChat({
      body,
      request: makeRequest("idem-bypass"),
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      apiKey: "key-1",
      callModel,
      yurshieldBypassCache: true,
    });
    expect(first.status).toBe(200);
    expect(count()).toBe(1);

    const second = await handleSmartChat({
      body,
      request: makeRequest("idem-bypass"),
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      apiKey: "key-1",
      callModel,
      yurshieldBypassCache: true,
    });
    expect(second.status).toBe(200);
    expect(second.headers.get("x-yurrouter-idempotent-replay")).toBeNull();
    expect(count()).toBe(2);
  });

  it("tanpa bypass: respons sukses disimpan dan diputar ulang dengan Idempotency-Key yang sama", async () => {
    const { callModel, count } = makeCallModel();
    const body = { ...bodyOf(), model: "auto/smart" };
    const first = await handleSmartChat({
      body,
      request: makeRequest("idem-cache"),
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      apiKey: "key-1",
      callModel,
    });
    expect(first.status).toBe(200);
    expect(count()).toBe(1);
    // cacheIdempotent menulis entri secara async (fire-and-forget).
    await new Promise((resolve) => setTimeout(resolve, 10));

    const second = await handleSmartChat({
      body,
      request: makeRequest("idem-cache"),
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      apiKey: "key-1",
      callModel,
    });
    expect(second.status).toBe(200);
    expect(second.headers.get("x-yurrouter-idempotent-replay")).toBe("true");
    expect(count()).toBe(1);
    const json = await second.json();
    expect(json.choices[0].message.content).toBe("hasil-1");
  });
});
