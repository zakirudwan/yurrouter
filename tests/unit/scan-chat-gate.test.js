// Scan2/4 A+D di jalur chat: strict hanya internal, combo strict 409,
// upstream gagal nol fallback akun lain, direct palsu 403
// model_masking_quarantine (override config + bypass internal),
// combo anggota palsu dibuang / semua palsu ditolak.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "scan-chat-gate-"));

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true, cooldownMs: 0 })),
  handleChatCore: vi.fn(),
  combos: [],
  aliases: {},
  nodes: [],
  settings: { requireApiKey: false, comboStrategy: "fallback" },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => mocks.settings,
  getModelAliases: async () => mocks.aliases,
  getComboByName: async (name) => mocks.combos.find((c) => c.name === name) || null,
  getCombos: async () => mocks.combos,
  getProviderNodes: async ({ type } = {}) => mocks.nodes.filter((n) => !type || n.type === type),
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => mocks.combos }));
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

const { handleChat, INTERNAL_CALL } = await import("../../src/sse/handlers/chat.js");
const yurRepo = await import("../../src/lib/db/repos/yurRepo.js");

const post = (body) => new Request("http://localhost/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer sk-test" },
  body: JSON.stringify({ stream: false, messages: [{ role: "user", content: "hi" }], ...body }),
});
const okCore = () => ({
  success: true,
  response: new Response(JSON.stringify({
    choices: [{ message: { content: "ok" } }],
  }), { status: 200, headers: { "Content-Type": "application/json" } }),
});
const failCore = (status = 429) => ({
  success: false, status, error: `HTTP ${status}`,
  response: new Response(JSON.stringify({ error: { message: `HTTP ${status}` } }),
    { status, headers: { "Content-Type": "application/json" } }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.combos = [];
  mocks.aliases = {};
  mocks.nodes = [];
  mocks.settings = { requireApiKey: false, comboStrategy: "fallback" };
  mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: true, cooldownMs: 0 });
  mocks.getProviderCredentials.mockResolvedValue({ connectionId: "a1", connectionName: "a1" });
  mocks.handleChatCore.mockResolvedValue(okCore());
});

describe("direct palsu gate", () => {
  it("request langsung model palsu = 403 model_masking_quarantine, upstream nol", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    const res = await handleChat(post({ model: "provx/fake-1" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });

  it("probe/scan internal bypass gerbang palsu", async () => {
    const body = { model: "provx/fake-1", stream: false, messages: [{ role: "user", content: "hi" }] };
    const req = new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const res = await handleChat(req, {
      [INTERNAL_CALL]: true, endpoint: "yur-scan", body, headers: {},
    });
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
  });

  it("config allowMaskedDirect=true membuka direct palsu", async () => {
    await yurRepo.yurKv.set("routing:config", { allowMaskedDirect: true });
    try {
      const res = await handleChat(post({ model: "provx/fake-1" }));
      expect(res.status).toBe(200);
    } finally {
      await yurRepo.yurKv.set("routing:config", { allowMaskedDirect: false });
    }
  });
});

describe("combo masking", () => {
  it("anggota palsu dibuang, anggota bersih melayani", async () => {
    mocks.combos = [{ name: "mixcombo", models: ["provx/fake-1", "provx/good-1"] }];
    const res = await handleChat(post({ model: "mixcombo" }));
    expect(res.status).toBe(200);
    const tried = mocks.getProviderCredentials.mock.calls.map((c) => c[2]);
    expect(tried).toEqual(["good-1"]);
  });

  it("semua anggota palsu = tolak 403, upstream nol", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-2", verdict: "palsu", score: 10 });
    mocks.combos = [{ name: "allfake", models: ["provx/fake-1", "provx/fake-2"] }];
    const res = await handleChat(post({ model: "allfake" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });
});

describe("strict pin di chat", () => {
  it("eksternal strictPreferredConnectionId diabaikan (pin Omni lama tetap)", async () => {
    const res = await handleChat(post({
      model: "provx/good-1", strictPreferredConnectionId: "a9",
      preferredConnectionId: "a1",
    }));
    expect(res.status).toBe(200);
    const opts = mocks.getProviderCredentials.mock.calls[0][3];
    expect(opts.strictPreferredConnectionId ?? null).toBeNull();
    expect(opts.preferredConnectionId).toBe("a1");
    // Field strict tidak diteruskan ke upstream body.
    expect(mocks.handleChatCore.mock.calls[0][0].body.strictPreferredConnectionId).toBeUndefined();
  });

  it("internal strict: upstream gagal nol fallback akun lain", async () => {
    mocks.handleChatCore.mockResolvedValue(failCore(429));
    const body = {
      model: "provx/good-1", stream: false,
      messages: [{ role: "user", content: "hi" }],
      strictPreferredConnectionId: "a1", preferredConnectionId: "a1",
    };
    const req = new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const res = await handleChat(req, {
      [INTERNAL_CALL]: true, endpoint: "yur-scan", body, headers: {},
    });
    expect(res.status).toBe(429);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
    expect(mocks.getProviderCredentials).toHaveBeenCalledTimes(1);
    expect(mocks.getProviderCredentials.mock.calls[0][3].strictPreferredConnectionId).toBe("a1");
  });

  it("internal strict + combo = 409 pinnedConnectionUnavailable", async () => {
    mocks.combos = [{ name: "mixcombo", models: ["provx/good-1"] }];
    const body = {
      model: "mixcombo", stream: false,
      messages: [{ role: "user", content: "hi" }],
      strictPreferredConnectionId: "a1",
    };
    const req = new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const res = await handleChat(req, {
      [INTERNAL_CALL]: true, endpoint: "yur-scan", body, headers: {},
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("pinnedConnectionUnavailable");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("pinnedUnavailable dari auth diteruskan 409 + kode", async () => {
    mocks.getProviderCredentials.mockResolvedValue({
      allRateLimited: true,
      pinnedUnavailable: { status: 409, code: "pinnedConnectionUnavailable", message: "pin mati" },
      retryAfter: null, retryAfterHuman: "", lastError: "pin mati",
    });
    const body = {
      model: "provx/good-1", stream: false,
      messages: [{ role: "user", content: "hi" }],
      strictPreferredConnectionId: "a1",
    };
    const req = new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const res = await handleChat(req, {
      [INTERNAL_CALL]: true, endpoint: "yur-scan", body, headers: {},
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("pinnedConnectionUnavailable");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });
});

describe("enforcement kanonik alias/prefix (P1)", () => {
  it("direct alias model ke model palsu = 403, upstream nol", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    mocks.aliases = { fakealias: "provx/fake-1" };
    const res = await handleChat(post({ model: "fakealias" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });

  it("direct prefix node ke provider kanonik palsu = 403, upstream nol", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "node-px", model: "fake-1", verdict: "palsu", score: 10 });
    mocks.nodes = [{ id: "node-px", prefix: "px", type: "openai-compatible" }];
    const res = await handleChat(post({ model: "px/fake-1" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });

  it("combo anggota alias+prefix palsu dibuang, anggota bersih melayani", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    await yurRepo.upsertMaskingStatus({ provider: "node-px", model: "fake-1", verdict: "palsu", score: 10 });
    mocks.aliases = { fakealias: "provx/fake-1" };
    mocks.nodes = [{ id: "node-px", prefix: "px", type: "openai-compatible" }];
    mocks.combos = [{ name: "canoncombo", models: ["fakealias", "px/fake-1", "provx/good-1"] }];
    const res = await handleChat(post({ model: "canoncombo" }));
    expect(res.status).toBe(200);
    const tried = mocks.getProviderCredentials.mock.calls.map((c) => `${c[0]}/${c[2]}`);
    expect(tried).toEqual(["provx/good-1"]);
  });

  it("combo semua anggota alias/prefix palsu = 403, upstream nol", async () => {
    mocks.aliases = { fakealias: "provx/fake-1" };
    mocks.nodes = [{ id: "node-px", prefix: "px", type: "openai-compatible" }];
    mocks.combos = [{ name: "canonallfake", models: ["fakealias", "px/fake-1"] }];
    const res = await handleChat(post({ model: "canonallfake" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("choke point: judge fusion alias palsu ditolak walau panel bersih", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    mocks.aliases = { fakealias: "provx/fake-1" };
    mocks.settings = {
      requireApiKey: false, comboStrategy: "fallback",
      comboStrategies: { fusioncombo: { fallbackStrategy: "fusion", judgeModel: "fakealias" } },
    };
    mocks.combos = [{ name: "fusioncombo", models: ["provx/good-1", "provx/good-2"] }];
    const res = await handleChat(post({ model: "fusioncombo" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    const tried = mocks.getProviderCredentials.mock.calls.map((c) => `${c[0]}/${c[2]}`);
    expect(tried.sort()).toEqual(["provx/good-1", "provx/good-2"]);
  });
});

describe("dashboard BasicChat bukan internal (P2)", () => {
  it("opts.internal dashboard tidak bypass masking direct palsu", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-1", verdict: "palsu", score: 10 });
    const res = await handleChat(post({ model: "provx/fake-1" }), null, { internal: true });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("model_masking_quarantine");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("strict eksternal lewat dashboard diabaikan konsisten", async () => {
    const res = await handleChat(post({
      model: "provx/good-1", strictPreferredConnectionId: "a9",
      preferredConnectionId: "a1",
    }), null, { internal: true });
    expect(res.status).toBe(200);
    const opts = mocks.getProviderCredentials.mock.calls[0][3];
    expect(opts.strictPreferredConnectionId ?? null).toBeNull();
    expect(opts.preferredConnectionId).toBe("a1");
    expect(mocks.handleChatCore.mock.calls[0][0].body.strictPreferredConnectionId).toBeUndefined();
  });

  it("auth-skip terpisah: skipApiKeyAuth lolos requireApiKey, internal:true tidak", async () => {
    mocks.settings = { requireApiKey: true, comboStrategy: "fallback" };
    const noKey = () => new Request("http://localhost/api/dashboard/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "provx/good-1", stream: false,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    const skipped = await handleChat(noKey(), null, { skipApiKeyAuth: true });
    expect(skipped.status).toBe(200);
    const notSkipped = await handleChat(noKey(), null, { internal: true });
    expect(notSkipped.status).toBe(401);
  });
});

describe("capacity-adapter solo (P2)", () => {
  it("adapter palsu dibuang, model asli bersih yang melayani", async () => {
    await yurRepo.upsertMaskingStatus({ provider: "provx", model: "fake-vision-1", verdict: "palsu", score: 10 });
    mocks.settings = {
      requireApiKey: false, comboStrategy: "fallback",
      capacityAdapter: { vision: { enabled: true, models: ["provx/fake-vision-1"] } },
    };
    const res = await handleChat(post({
      model: "provx/good-1",
      messages: [{ role: "user", content: [
        { type: "text", text: "apa ini" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
      ] }],
    }));
    expect(res.status).toBe(200);
    const tried = mocks.getProviderCredentials.mock.calls.map((c) => `${c[0]}/${c[2]}`);
    expect(tried).toEqual(["provx/good-1"]);
  });
});
