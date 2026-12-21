// Combo embeddings failover: a combo name posted to /v1/embeddings must
// expand through the same combo machinery as TTS/image (getComboModels +
// handleComboChat) instead of dying as 400 "Invalid model format".
// Real wiring: handler + model.js + keyAccess.js + combo.js; mocks only at
// system boundaries (localDb/repos, auth credentials, embeddings core,
// rate-limit/quota, usage persistence).
import { beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  combos: [
    { id: "c1", name: "EmbCombo", models: ["openai/emb-a", "gemini/emb-b"] },
  ],
  keys: {},
  settings: { requireApiKey: false, comboStrategy: "fallback", comboStrategies: {}, comboStickyRoundRobinLimit: 1 },
}));
const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: false })),
  clearAccountError: vi.fn(),
  handleEmbeddingsCore: vi.fn(),
  saveRequestUsage: vi.fn(async () => {}),
  enforceV1RateLimit: vi.fn(async () => null),
  enforceV1KeyQuota: vi.fn(async () => null),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => fx.settings,
  getModelAliases: async () => ({}),
  getComboByName: async (name) => fx.combos.find((c) => c.name === name) || null,
  getProviderNodes: async () => [],
  getCombos: async () => fx.combos,
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
  validateApiKey: async (k) => !!fx.keys[k],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => fx.combos }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async (k) => fx.keys[k] || null }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: mocks.saveRequestUsage }));
vi.mock("@/lib/yur/rateLimit.js", () => ({ enforceV1RateLimit: mocks.enforceV1RateLimit }));
vi.mock("@/lib/yur/keyQuota.js", () => ({ enforceV1KeyQuota: mocks.enforceV1KeyQuota }));
vi.mock("../../src/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: mocks.clearAccountError,
  extractApiKey: (request) => {
    const a = request.headers.get("Authorization");
    return a?.startsWith("Bearer ") ? a.slice(7) : request.headers.get("x-api-key");
  },
  resolveValidApiKey: async (request) => {
    const a = request.headers.get("Authorization");
    const k = a?.startsWith("Bearer ") ? a.slice(7) : request.headers.get("x-api-key");
    return k && fx.keys[k] ? { key: k } : null;
  },
}));
vi.mock("../../src/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
  refreshConnectionCredentials: async (_p, credentials) => ({ credentials, refreshed: false, casApplied: null }),
}));
vi.mock("open-sse/handlers/embeddingsCore.js", () => ({
  handleEmbeddingsCore: mocks.handleEmbeddingsCore,
}));
// Virtual-combo catalogs (system boundaries): members EXIST, so a handler
// that wrongly expands a cross-modality virtual name would reach the core.
vi.mock("@/lib/yur/smartRouting.js", () => ({
  getColorfulModels: async () => ["openai/emb-a"],
}));
vi.mock("open-sse/services/freePool/service.js", () => ({
  FREE_POOL_COMBO: "auto/free",
  getFreePoolModels: async () => ["openai/emb-a"],
}));
vi.mock("@/lib/yur/quotaPool.js", () => ({
  resolveQuotaSharedMembers: async () => ["openai/emb-a"],
}));
vi.mock("../../src/sse/utils/logger.js", () => ({
  request: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn(),
  maskKey: vi.fn(() => "***"),
}));

const { handleEmbeddings } = await import("../../src/sse/handlers/embeddings.js");
const { resetComboRotation } = await import("../../open-sse/services/combo.js");

const post = (body, key, extraHeaders = {}) => new Request("http://localhost/v1/embeddings", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...extraHeaders,
  },
  body: JSON.stringify(body),
});

const okCore = (provider) => ({
  success: true,
  usage: { prompt_tokens: 7, total_tokens: 7 },
  response: Response.json({
    object: "list",
    data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
    model: provider,
    usage: { prompt_tokens: 7, total_tokens: 7 },
  }),
});
const failCore = (status, message) => ({
  success: false,
  status,
  error: message,
  response: Response.json({ error: { message } }, { status }),
});

beforeEach(() => {
  vi.clearAllMocks();
  fx.combos = [
    { id: "c1", name: "EmbCombo", models: ["openai/emb-a", "gemini/emb-b"] },
  ];
  fx.keys = {
    "sk-open": { id: "o", name: "open", isActive: true, access: { restricted: false, allow: [] } },
    "sk-combo": { id: "c", name: "combo", isActive: true, access: { restricted: true, allow: ["EmbCombo"] } },
    "sk-member": { id: "m", name: "member", isActive: true, access: { restricted: true, allow: ["openai/emb-a"] } },
  };
  fx.settings = { requireApiKey: false, comboStrategy: "fallback", comboStrategies: {}, comboStickyRoundRobinLimit: 1 };
  mocks.getProviderCredentials.mockImplementation(async (provider) => ({
    connectionId: `conn-${provider}`,
    connectionName: provider,
    apiKey: "upstream-key",
  }));
  mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: false });
  mocks.saveRequestUsage.mockResolvedValue(undefined);
  mocks.enforceV1RateLimit.mockResolvedValue(null);
  mocks.enforceV1KeyQuota.mockResolvedValue(null);
});

describe("combo embeddings failover", () => {
  it("tracer: seat A 429 falls over to seat B 200, core called twice in order", async () => {
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) =>
      modelInfo.provider === "openai" ? failCore(429, "rate limited") : okCore(modelInfo.provider));

    const res = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model).toBe("gemini");
    expect(mocks.handleEmbeddingsCore).toHaveBeenCalledTimes(2);
    expect(mocks.handleEmbeddingsCore.mock.calls.map(([arg]) => `${arg.modelInfo.provider}/${arg.modelInfo.model}`))
      .toEqual(["openai/emb-a", "gemini/emb-b"]);
  });

  it("restricted key allowed the combo keeps failover; usage names the winner seat", async () => {
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) =>
      modelInfo.provider === "openai" ? failCore(429, "rate limited") : okCore(modelInfo.provider));

    const res = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }, "sk-combo"));

    expect(res.status).toBe(200);
    expect(mocks.handleEmbeddingsCore).toHaveBeenCalledTimes(2);
    expect(mocks.saveRequestUsage).toHaveBeenCalledTimes(1);
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      provider: "gemini",
      model: "emb-b",
      connectionId: "conn-gemini",
      apiKey: "sk-combo",
      endpoint: "/v1/embeddings",
      tokens: { prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 },
    }));
    // Rate limit / quota run once per request, not per seat.
    expect(mocks.enforceV1RateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.enforceV1KeyQuota).toHaveBeenCalledTimes(1);
  });

  it("restricted key without the combo is 403 before credentials or core", async () => {
    // sk-member may call openai/emb-a directly, but that does not grant the combo.
    const res = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }, "sk-member"));

    expect(res.status).toBe(403);
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
    expect(mocks.handleEmbeddingsCore).not.toHaveBeenCalled();
  });

  it("all seats 429 returns the last seat error, never 400", async () => {
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) =>
      failCore(429, `limited-${modelInfo.provider}`));

    const res = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }));

    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.message).toContain("limited-gemini");
    expect(mocks.handleEmbeddingsCore).toHaveBeenCalledTimes(2);
    expect(mocks.saveRequestUsage).not.toHaveBeenCalled();
  });

  it("all seats rate-limited at credential level preserves retry-after", async () => {
    const retryAfter = new Date(Date.now() + 120_000).toISOString();
    mocks.getProviderCredentials.mockResolvedValue({
      allRateLimited: true,
      lastError: "quota exhausted",
      lastErrorCode: 429,
      retryAfter,
      retryAfterHuman: "2m",
    });

    const res = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }));

    expect(res.status).toBe(429);
    const header = Number(res.headers.get("retry-after"));
    expect(header).toBeGreaterThan(0);
    expect(header).toBeLessThanOrEqual(120);
    expect(mocks.handleEmbeddingsCore).not.toHaveBeenCalled();
  });

  it("single provider/model regression: direct model still served once", async () => {
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) => okCore(modelInfo.provider));

    const res = await handleEmbeddings(post({ model: "openai/emb-a", input: "hello" }, "sk-member"));

    expect(res.status).toBe(200);
    expect(mocks.handleEmbeddingsCore).toHaveBeenCalledTimes(1);
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      provider: "openai", model: "emb-a", connectionId: "conn-openai",
    }));
  });

  it("pinned connection from header reaches every seat credential lookup", async () => {
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) =>
      modelInfo.provider === "openai" ? failCore(429, "rate limited") : okCore(modelInfo.provider));

    const res = await handleEmbeddings(post(
      { model: "EmbCombo", input: "hello" }, null, { "x-yurrouter-connection": "conn-pin" }));

    expect(res.status).toBe(200);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(2);
    for (const call of mocks.getProviderCredentials.mock.calls) {
      expect(call[3]).toEqual({ preferredConnectionId: "conn-pin" });
    }
  });

  it("account fallback inside a seat still rotates accounts before failing over", async () => {
    let openaiLookups = 0;
    mocks.getProviderCredentials.mockImplementation(async (provider) => {
      if (provider !== "openai") return { connectionId: `conn-${provider}`, connectionName: provider, apiKey: "k" };
      openaiLookups++;
      return { connectionId: `conn-openai-${openaiLookups}`, connectionName: "openai", apiKey: "k" };
    });
    mocks.markAccountUnavailable.mockResolvedValueOnce({ shouldFallback: true });
    let coreCalls = 0;
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) => {
      coreCalls++;
      return coreCalls === 1 ? failCore(429, "account limited") : okCore(modelInfo.provider);
    });

    const res = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }));

    expect(res.status).toBe(200);
    expect(mocks.handleEmbeddingsCore.mock.calls.map(([arg]) => arg.modelInfo.provider))
      .toEqual(["openai", "openai"]);
    // Second lookup excludes the failed account.
    expect([...mocks.getProviderCredentials.mock.calls[1][1]]).toEqual(["conn-openai-1"]);
    expect(mocks.saveRequestUsage).toHaveBeenCalledWith(expect.objectContaining({
      provider: "openai", connectionId: "conn-openai-2",
    }));
  });

  it("per-combo strategy override round-robin rotates the starting seat", async () => {
    resetComboRotation("EmbCombo");
    fx.settings = {
      ...fx.settings,
      comboStrategies: { EmbCombo: { fallbackStrategy: "round-robin" } },
      comboStickyRoundRobinLimit: 1,
    };
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) => okCore(modelInfo.provider));

    const first = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }));
    const second = await handleEmbeddings(post({ model: "EmbCombo", input: "hello" }));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(mocks.handleEmbeddingsCore.mock.calls.map(([arg]) => arg.modelInfo.provider))
      .toEqual(["openai", "gemini"]);
    resetComboRotation("EmbCombo");
  });

  // Cross-modality virtual combos (auto/image, auto/tts, auto/free,
  // quotaShared-*) must NOT expand on embeddings even though their catalogs
  // have members: only a plain combo name (no "/", not quotaShared-*)
  // enters the combo branch. Single-model path preserves the old 400.
  it.each(["auto/image", "auto/tts", "auto/free", "quotaShared-openai/emb-a"])(
    "virtual combo %s is not expanded: single 400, core never called",
    async (model) => {
      // Only the would-be combo seat (openai) has credentials in this
      // fixture world: wrongful expansion reaches the core and returns
      // 200, the preserved single-model path returns 400.
      mocks.getProviderCredentials.mockImplementation(async (provider) =>
        provider === "openai"
          ? { connectionId: `conn-${provider}`, connectionName: provider, apiKey: "upstream-key" }
          : null);
      mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) => okCore(modelInfo.provider));

      const res = await handleEmbeddings(post({ model, input: "hello" }));

      expect(res.status).toBe(400);
      expect(mocks.handleEmbeddingsCore).not.toHaveBeenCalled();
    },
  );

  it("plain quotaShared-* is not expanded into its chat-pool seats", async () => {
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) => okCore(modelInfo.provider));

    const res = await handleEmbeddings(post({ model: "quotaShared-openai", input: "hello" }));

    // Preserved single-model alias path (provider inferred from the name),
    // never the quota-pool seat openai/emb-a.
    expect(res.status).toBe(200);
    expect(mocks.handleEmbeddingsCore).toHaveBeenCalledTimes(1);
    expect(mocks.handleEmbeddingsCore.mock.calls[0][0].modelInfo)
      .toEqual({ provider: "openai", model: "quotaShared-openai" });
  });

  it("nested combo-ref to a combo the key may not use is 403 before credentials or core", async () => {
    fx.combos = [
      { id: "o1", name: "OuterEmb", models: [{ type: "combo-ref", combo: "InnerEmb" }] },
      { id: "i1", name: "InnerEmb", models: ["openai/emb-a"] },
    ];
    fx.keys["sk-outer"] = {
      id: "ou", name: "outer", isActive: true, access: { restricted: true, allow: ["OuterEmb"] },
    };
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) => okCore(modelInfo.provider));

    const res = await handleEmbeddings(post({ model: "OuterEmb", input: "hello" }, "sk-outer"));

    expect(res.status).toBe(403);
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
    expect(mocks.handleEmbeddingsCore).not.toHaveBeenCalled();
  });

  it("nested combo-ref with both combos allowed still fails over", async () => {
    fx.combos = [
      { id: "o1", name: "OuterEmb", models: [{ type: "combo-ref", combo: "InnerEmb" }, "gemini/emb-b"] },
      { id: "i1", name: "InnerEmb", models: ["openai/emb-a"] },
    ];
    fx.keys["sk-both"] = {
      id: "bo", name: "both", isActive: true, access: { restricted: true, allow: ["OuterEmb", "InnerEmb"] },
    };
    mocks.handleEmbeddingsCore.mockImplementation(async ({ modelInfo }) =>
      modelInfo.provider === "openai" ? failCore(429, "rate limited") : okCore(modelInfo.provider));

    const res = await handleEmbeddings(post({ model: "OuterEmb", input: "hello" }, "sk-both"));

    expect(res.status).toBe(200);
    expect(mocks.handleEmbeddingsCore.mock.calls.map(([arg]) => `${arg.modelInfo.provider}/${arg.modelInfo.model}`))
      .toEqual(["openai/emb-a", "gemini/emb-b"]);
  });
});
