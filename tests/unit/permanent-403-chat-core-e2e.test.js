// REVISE P0 e2e (19 Des 2026): jalur produksi hdpl utuh —
// handleChat (src) + auth/karantina asli + handleChatCore asli +
// DefaultExecutor asli (parseError warisan BaseExecutor, tanpa code).
// Hanya upstream (executor.execute) dan DB yang distub.
// Turn 1: upstream 403 model_not_allowed -> klien 403 + kode apa
// adanya (bukan 503/lock), tanpa refresh-token retry.
// Turn 2: terkarantina -> 403 + kode, upstream NOL kali lagi.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  connections: [], upstreamCalls: 0, refreshCalls: 0,
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, comboStrategy: "fallback" }),
  getModelAliases: async () => ({}),
  getComboByName: async () => null,
  getProviderNodes: async () => [],
  getCombos: async () => [],
  getCustomModels: async () => [],
  getProviderConnections: async ({ provider } = {}) =>
    state.connections.filter((c) => !provider || c.provider === provider),
  getProviderConnectionById: async (id) =>
    state.connections.find((c) => c.id === id) || null,
  updateProviderConnection: async (id, data) => {
    const conn = state.connections.find((c) => c.id === id);
    Object.assign(conn, data);
    return conn;
  },
  validateApiKey: async () => true,
  getProxyPools: async () => [],
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/lib/usageDb.js", () => ({
  saveRequestUsage: vi.fn(),
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
  // Pintu tunggal refresh: stub menjalankan refreshFn apa adanya
  // (permanent denial tidak boleh sampai memanggilnya sama sekali).
  refreshConnectionCredentials: async (_p, c, opts) => {
    const r = await opts.refreshFn(c);
    return r?.accessToken || r?.copilotToken
      ? { refreshed: true, credentials: { ...c, ...r } }
      : { refreshed: false, credentials: c };
  },
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(), logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(), logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(), logError: vi.fn(),
  }),
}));
vi.mock("open-sse/services/freePool/service.js", () => ({
  FREE_POOL_COMBO: "auto/free",
  recordFreePoolUpstreamError: vi.fn(async () => {}),
}));
vi.mock("@/lib/yur/modelHealth.js", () => ({
  recordModelFailure: vi.fn(async () => {}),
  recordModelSuccess: vi.fn(async () => {}),
}));
// Executor ASLI; hanya execute (upstream) yang distub, parseError dan
// refreshCredentials tetap warisan Base/Default apa adanya.
vi.mock("../../open-sse/executors/index.js", async () => {
  const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
  const executor = new DefaultExecutor("hdpl");
  const realRefresh = executor.refreshCredentials.bind(executor);
  executor.refreshCredentials = async (...args) => {
    state.refreshCalls++;
    return realRefresh(...args);
  };
  executor.execute = async () => {
    state.upstreamCalls++;
    return {
      response: new Response(JSON.stringify({
        error: { message: "model not in your plan", code: "model_not_allowed" },
      }), {
        status: 403,
        headers: {
          "Content-Type": "application/json",
          "retry-after": "120",
          "anthropic-ratelimit-unified-reset": "1790000000",
        },
      }),
      url: "https://hdpl.example/v1/chat/completions",
      headers: {},
      transformedBody: null,
    };
  };
  return { getExecutor: () => executor };
});

const { handleChat } = await import("../../src/sse/handlers/chat.js");

const post = () => new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer test" },
  body: JSON.stringify({
    model: "hdpl/qwen4-35b-obliterated", stream: false,
    messages: [{ role: "user", content: "hi" }],
  }),
});

beforeEach(() => {
  vi.clearAllMocks();
  state.upstreamCalls = 0;
  state.refreshCalls = 0;
  state.connections = [{
    id: "hdpl-1", provider: "hdpl", name: "bansos", isActive: true,
    apiKey: "key-hdpl",
    providerSpecificData: { baseUrl: "https://hdpl.example/v1" },
  }];
});

// Timeout eksplisit: jalur ini menyentuh banyak modul; default 5 detik
// flaky di CI berbeban (dan dulu refresh-retry 403 menambah ~3 detik).
describe("e2e chatCore 403 permanen executor asli", { timeout: 30000 }, () => {
  it("upstream 403 -> klien 403+karantina; turn berikut upstream nol", async () => {
    const first = await handleChat(post());
    expect(first.status).toBe(403);
    expect(first.headers.get("retry-after")).toBeNull();
    expect(first.headers.get("anthropic-ratelimit-unified-reset")).toBeNull();
    const firstBody = await first.json();
    expect(firstBody.error.code).toBe("model_not_allowed");
    expect(firstBody.error.message).toContain("model not in your plan");
    expect(state.upstreamCalls).toBe(1);
    // Penolakan permanen bukan masalah token: tidak ada refresh retry.
    expect(state.refreshCalls).toBe(0);
    // Karantina tersimpan, nol lock sementara 120 detik.
    expect(state.connections[0]["modelQuarantine_qwen4-35b-obliterated"])
      .toBeTruthy();
    expect(Object.keys(state.connections[0])
      .some((k) => k.startsWith("modelLock_"))).toBe(false);

    const second = await handleChat(post());
    expect(second.status).toBe(403);
    expect(second.headers.get("retry-after")).toBeNull();
    expect((await second.json()).error.code).toBe("model_not_allowed");
    expect(state.upstreamCalls).toBe(1);
  });
});
