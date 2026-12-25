// Adaptasi OmniRoute 0a6415cf89: nama model > 512 karakter ditolak 400,
// baik di body.model maupun header X-Route-Model.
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

const PREFIX = "openai/";
const nameOf = (length) => PREFIX + "m".repeat(length - PREFIX.length);

function post(model, headers = {}) {
  return new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer sk-test",
      ...headers,
    },
    body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "hi" }] }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getProviderCredentials.mockResolvedValue({ connectionId: "c1", connectionName: "akun" });
  mocks.handleChatCore.mockResolvedValue({
    success: true,
    status: 200,
    response: new Response(JSON.stringify({
      id: "x",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }),
  });
});

describe("batas panjang nama model 512 karakter", { timeout: 20000 }, () => {
  it("nama model tepat 512 karakter diteruskan ke upstream", async () => {
    const res = await handleChat(post(nameOf(512)));
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
  });

  it("body.model 513 karakter ditolak 400 sebelum kredensial/upstream dipakai", async () => {
    const res = await handleChat(post(nameOf(513)));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("model: Expected at most 512 characters");
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("header X-Route-Model 513 karakter ditolak 400", async () => {
    const res = await handleChat(post("openai/gpt-4.1", { "x-route-model": nameOf(513) }));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("model: Expected at most 512 characters");
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("body.model non-string ditolak 400 sebelum kredensial/upstream dipakai", async () => {
    for (const model of [["openai/" + "m".repeat(600)], { x: "m" }, 123]) {
      const res = await handleChat(post(model));
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("model: Expected a string");
      expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
      expect(mocks.handleChatCore).not.toHaveBeenCalled();
    }
  });
});
