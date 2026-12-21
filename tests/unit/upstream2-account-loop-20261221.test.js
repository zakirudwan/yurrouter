// Batch upstream2 slice6: loop akun chat.js berhenti pada marker
// no-replay TANPA markAccountUnavailable/cooldown. Mock boundary:
// localDb/auth/tokenRefresh/chatCore (pola permanent-403-chat-handler).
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
  refreshConnectionCredentials: async () => ({ refreshed: false, credentials: null }),
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({ handleChatCore: mocks.handleChatCore }));

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const { markNoReplay } = await import("../../open-sse/utils/noReplay.js");

const post = (model) => new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer sk-test" },
  body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "hi" }] }),
});
beforeEach(() => { vi.clearAllMocks(); });

describe("slice6 loop akun no-replay", { timeout: 20000 }, () => {
  it("marker -> berhenti akun pertama, markAccountUnavailable NOL", async () => {
    mocks.getProviderCredentials.mockResolvedValue({ connectionId: "acc-1", connectionName: "satu" });
    const response = markNoReplay(new Response(JSON.stringify({ error: { message: "reset" } }), {
      status: 502, headers: { "Content-Type": "application/json" },
    }));
    mocks.handleChatCore.mockResolvedValue({ success: false, status: 502, error: "reset", response });
    const res = await handleChat(post("openai-compatible-chat-uuid/m1"));
    expect(res.status).toBe(502);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });
  it("tanpa marker -> fallback akun berikut preservasi", async () => {
    mocks.getProviderCredentials
      .mockResolvedValueOnce({ connectionId: "acc-1", connectionName: "satu" })
      .mockResolvedValueOnce({ connectionId: "acc-2", connectionName: "dua" });
    mocks.handleChatCore
      .mockResolvedValueOnce({
        success: false, status: 503, error: "overloaded",
        response: new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503, headers: { "Content-Type": "application/json" } }),
      })
      .mockResolvedValueOnce({
        success: true, status: 200,
        response: new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200, headers: { "Content-Type": "application/json" } }),
      });
    mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true, cooldownMs: 0 });
    const res = await handleChat(post("openai-compatible-chat-uuid/m1"));
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(2);
    expect(mocks.markAccountUnavailable).toHaveBeenCalledTimes(1);
  });
});
