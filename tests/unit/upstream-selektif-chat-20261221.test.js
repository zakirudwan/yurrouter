// Slice3 wiring chat: excludedProxyPoolIds per request diteruskan ke
// getProviderCredentials; pool hasil rotasi yang gagal masuk set,
// binding (rotated=false) tidak. Mock hanya boundary auth/chatCore.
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

const post = () => new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer sk-test" },
  body: JSON.stringify({
    model: "hdpl/qwen4-35b-obliterated", stream: false,
    messages: [{ role: "user", content: "hi" }],
  }),
});

beforeEach(() => { vi.clearAllMocks(); });

describe("slice3 chat: exclusion pool per turn", { timeout: 20000 }, () => {
  it.each([
    ["hasil rotasi masuk set", true, ["p1"]],
    ["binding tidak masuk set", false, []],
  ])("%s", async (_label, rotated, expectedExcluded) => {
    const queue = [
      {
        connectionId: "hdpl-1", connectionName: "satu",
        providerSpecificData: {
          connectionProxyPoolId: "p1", connectionProxyPoolRotated: rotated,
        },
      },
      {
        connectionId: "hdpl-2", connectionName: "dua",
        providerSpecificData: {
          connectionProxyPoolId: "p2", connectionProxyPoolRotated: true,
        },
      },
    ];
    const seenExcluded = [];
    mocks.getProviderCredentials.mockImplementation(async (...args) => {
      seenExcluded.push([...args[3].excludeProxyPoolIds]);
      return queue.shift();
    });
    mocks.handleChatCore
      .mockResolvedValueOnce({
        success: false, status: 500, error: "upstream 500",
        response: new Response(JSON.stringify({ error: { message: "upstream 500" } }),
          { status: 500, headers: { "Content-Type": "application/json" } }),
      })
      .mockResolvedValueOnce({
        success: true, status: 200,
        response: new Response(JSON.stringify({
          choices: [{ message: { role: "assistant", content: "ok" } }],
        }), { status: 200, headers: { "Content-Type": "application/json" } }),
      });
    mocks.markAccountUnavailable.mockResolvedValue({
      shouldFallback: true, cooldownMs: 0,
    });

    const res = await handleChat(post());
    expect(res.status).toBe(200);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(2);
    expect(seenExcluded[0]).toEqual([]);
    expect(seenExcluded[1]).toEqual(expectedExcluded);
  });
});
