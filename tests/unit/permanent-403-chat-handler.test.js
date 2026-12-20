// Fix A: handler chat meneruskan 403 permanen apa adanya ke klien
// (bukan 503 unavailable + retry-after), termasuk turn berikutnya saat
// model+koneksi sudah terkarantina (upstream tidak dicoba lagi).
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  handleChatCore: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, comboStrategy: "fallback" }),
  getModelAliases: async () => ({}),
  getComboByName: async () => null,
  getProviderNodes: async () => [],
  getCombos: async () => [],
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: vi.fn() }));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: vi.fn(),
  extractApiKey: (request) => request.headers.get("Authorization")?.slice(7) || null,
  isValidApiKey: async () => true,
  resolveValidApiKey: async () => ({ key: "sk-test" }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
  refreshConnectionCredentials: async (_p, c, opts) => {
    const r = await opts.refreshFn(c);
    return r?.accessToken || r?.copilotToken
      ? { refreshed: true, credentials: { ...c, ...r } }
      : { refreshed: false, credentials: c };
  },
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({
  handleChatCore: mocks.handleChatCore,
}));

const { handleChat } = await import("../../src/sse/handlers/chat.js");

const post = (model) => new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer sk-x" },
  body: JSON.stringify({
    model, stream: false, messages: [{ role: "user", content: "hi" }],
  }),
});

const permanentDenied = {
  allRateLimited: true,
  permanentDenied: {
    status: 403, code: "model_not_allowed",
    message: "[403]: model not in your plan",
  },
  lastError: "[403]: model not in your plan",
  lastErrorCode: 403,
  retryAfter: null,
  retryAfterHuman: "",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("chat handler 403 permanen", { timeout: 20000 }, () => {
  it("turn berikut (terkarantina): 403 + kode, upstream nol kali", async () => {
    mocks.getProviderCredentials.mockResolvedValue(permanentDenied);
    const res = await handleChat(post("hdpl/qwen4-35b-obliterated"));
    expect(res.status).toBe(403);
    expect(res.headers.get("retry-after")).toBeNull();
    expect((await res.json()).error.code).toBe("model_not_allowed");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("turn pertama: upstream 403 permanen diteruskan, bukan 503", async () => {
    mocks.getProviderCredentials
      .mockResolvedValueOnce({ connectionId: "hdpl-1", connectionName: "bansos" })
      .mockResolvedValue(permanentDenied);
    mocks.handleChatCore.mockResolvedValue({
      success: false, status: 403, error: "[403]: model not in your plan",
      errorCode: "model_not_allowed",
      response: new Response(JSON.stringify({
        error: { message: "[403]: model not in your plan", code: "model_not_allowed" },
      }), { status: 403, headers: { "Content-Type": "application/json" } }),
    });
    mocks.markAccountUnavailable.mockResolvedValue({
      shouldFallback: true, cooldownMs: 0, permanent: true,
      errorCode: "model_not_allowed",
    });
    const res = await handleChat(post("hdpl/qwen4-35b-obliterated"));
    expect(res.status).toBe(403);
    expect(res.headers.get("retry-after")).toBeNull();
    expect((await res.json()).error.code).toBe("model_not_allowed");
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
    expect(mocks.markAccountUnavailable).toHaveBeenCalledWith(
      "hdpl-1", 403, "[403]: model not in your plan", "hdpl",
      "qwen4-35b-obliterated", undefined, "model_not_allowed");
  });
});
