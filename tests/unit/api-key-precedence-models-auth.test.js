// Batch 20 Des 2026 — (1) auth lokal /v1/models (+info/[...model]/v1beta)
// cermin chat requireApiKey; (2) precedence kandidat key: Bearer basi/salah
// tidak memblokir x-api-key valid (Claude Code 2.1.353); identitas
// keyAccess/rateLimit/quota ikut key valid pertama urutan lama
// (Bearer > x-api-key > x-goog-api-key > ?key=); (3) setup Claude menulis
// ANTHROPIC_API_KEY + ANTHROPIC_AUTH_TOKEN, reset menghapus keduanya +
// ANTHROPIC_DEFAULT_FABLE_MODEL.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const fx = vi.hoisted(() => ({
  requireApiKey: true,
  validKeys: new Set(["sk-valid", "sk-other", "sk-restricted"]),
  keys: {},
  connections: [],
  home: "/tmp/yur-claude-home-fixture",
}));
const mocks = vi.hoisted(() => ({
  nextResponse: Symbol("next"),
  jsonResponse: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getApiKeyByKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  dbGet: vi.fn(),
  saveRequestUsage: vi.fn(),
  handleChatCore: vi.fn(),
  handleEmbeddingsCore: vi.fn(),
  handleSystemoneCore: vi.fn(),
  handleImageGenerationCore: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => mocks.nextResponse),
    json: mocks.jsonResponse,
    redirect: vi.fn((url) => ({ status: 307, url })),
  },
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
  getProviderConnections: async ({ provider } = {}) =>
    fx.connections.filter((c) => !provider || c.provider === provider),
  getProviderConnectionById: async (id) => fx.connections.find((c) => c.id === id) || null,
  updateProviderConnection: async () => {},
  getProxyPools: async () => [],
  getCombos: async () => [],
  getComboByName: async () => null,
  getProviderNodes: async () => [],
  getCustomModels: async () => [],
  getModelAliases: async () => ({}),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: mocks.getApiKeyByKey }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/yurRepo.js", () => ({
  yurKv: { get: async () => null, set: async () => {} },
  recordRateLimitHit: async () => {},
}));
vi.mock("@/lib/db/driver.js", () => ({
  getAdapter: async () => ({ get: mocks.dbGet, run: vi.fn(), all: () => [] }),
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));
vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: async () => false,
  getDashboardAuthSession: async () => null,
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
vi.mock("open-sse/handlers/chatCore.js", () => ({ handleChatCore: mocks.handleChatCore }));
vi.mock("open-sse/handlers/embeddingsCore.js", () => ({ handleEmbeddingsCore: mocks.handleEmbeddingsCore }));
vi.mock("open-sse/handlers/systemoneCore.js", () => ({
  handleSystemoneCore: mocks.handleSystemoneCore,
  validateSystemonePayload: () => null,
}));
vi.mock("open-sse/handlers/imageGenerationCore.js", () => ({ handleImageGenerationCore: mocks.handleImageGenerationCore }));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: mocks.saveRequestUsage }));
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, default: { ...actual.default, homedir: () => fx.home }, homedir: () => fx.home };
});

const apiKeyAuth = await import("../../src/lib/yur/apiKeyAuth.js").catch(() => ({}));
const authSvc = await import("../../src/sse/services/auth.js");
const { proxy } = await import("../../src/dashboardGuard.js");
const keyAccess = await import("../../src/sse/services/keyAccess.js");
const rateLimit = await import("../../src/lib/yur/rateLimit.js");
const { enforceV1KeyQuota } = await import("../../src/lib/yur/keyQuota.js");
const { handleChat } = await import("../../src/sse/handlers/chat.js");
const { handleEmbeddings } = await import("../../src/sse/handlers/embeddings.js");
const { handleSystemone } = await import("../../src/sse/handlers/systemone.js");
const { handleImageGeneration } = await import("../../src/sse/handlers/imageGeneration.js");
const modelsRoute = await import("../../src/app/api/v1/models/route.js");
const modelsInfoRoute = await import("../../src/app/api/v1/models/info/route.js");
const modelsKindRoute = await import("../../src/app/api/v1/models/[...model]/route.js");
const v1betaModelsRoute = await import("../../src/app/api/v1beta/models/route.js");
const claudeSettingsRoute = await import("../../src/app/api/cli-tools/claude-settings/route.js");

const req = (path, headers = {}) =>
  new Request(`http://localhost${path}`, { headers });
const STALE = { Authorization: "Bearer sk-stale" };
const VALID_X = { "x-api-key": "sk-valid" };

beforeEach(() => {
  vi.clearAllMocks();
  fx.requireApiKey = true;
  fx.validKeys = new Set(["sk-valid", "sk-other", "sk-restricted"]);
  fx.keys = {
    "sk-valid": { id: "k-valid", name: "valid", isActive: true, access: { restricted: false, allow: [] }, rpmLimit: null, tpmLimit: null },
    "sk-other": { id: "k-other", name: "other", isActive: true, access: { restricted: false, allow: [] }, rpmLimit: null, tpmLimit: null },
    "sk-restricted": { id: "k-restricted", name: "restricted", isActive: true, access: { restricted: true, allow: ["Main"] }, rpmLimit: null, tpmLimit: null },
    "sk-inactive": { id: "k-inactive", name: "inactive", isActive: false, access: { restricted: true, allow: ["Main"] }, rpmLimit: null, tpmLimit: null },
  };
  mocks.getSettings.mockImplementation(async () => ({
    requireApiKey: fx.requireApiKey,
    requireLogin: true,
    comboStrategy: "fallback",
  }));
  mocks.validateApiKey.mockImplementation(async (k) => fx.validKeys.has(k));
  mocks.getApiKeyByKey.mockImplementation(async (k) => fx.keys[k] || null);
  mocks.getConsistentMachineId.mockResolvedValue("cli-token");
  mocks.dbGet.mockReturnValue(null);
  fx.connections = [];
  mocks.saveRequestUsage.mockResolvedValue(undefined);
  mocks.handleChatCore.mockResolvedValue({ success: true, response: Response.json({ ok: true }) });
  mocks.handleEmbeddingsCore.mockResolvedValue({
    success: true,
    usage: { prompt_tokens: 12, total_tokens: 12 },
    response: Response.json({ data: [] }),
  });
  mocks.handleSystemoneCore.mockResolvedValue({
    success: true,
    usage: { prompt_tokens: 5, completion_tokens: 2 },
    response: Response.json({ ok: true }),
  });
  mocks.handleImageGenerationCore.mockImplementation(async (args) => {
    args.onUsage?.({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
    return { success: true, response: Response.json({ data: [] }) };
  });
  rateLimit.resetRateLimitState();
  process.env.YURROUTER_PEER_TOKEN = "peer-token-fixture";
});

describe("kandidat key: urutan lama, dedupe, kosong dilewati", () => {
  it("extractApiKeyCandidates Bearer > x-api-key > x-goog > ?key, dedupe", () => {
    const r = req("/v1/models?key=sk-valid", {
      Authorization: "Bearer sk-other",
      "x-api-key": "sk-valid",
      "x-goog-api-key": "sk-other",
    });
    expect(apiKeyAuth.extractApiKeyCandidates(r)).toEqual(["sk-other", "sk-valid"]);
  });

  it("Bearer kosong tidak memblokir x-api-key", () => {
    const r = req("/v1/models", { Authorization: "Bearer ", "x-api-key": "sk-valid" });
    expect(apiKeyAuth.extractApiKeyCandidates(r)).toEqual(["sk-valid"]);
    expect(authSvc.extractApiKey(r)).toBe("sk-valid");
  });

  it("extractApiKey sinkron tetap kandidat pertama (kompat handler lama)", () => {
    expect(authSvc.extractApiKey(req("/v1/x", { ...STALE, ...VALID_X }))).toBe("sk-stale");
    expect(authSvc.extractApiKey(req("/v1/x"))).toBeNull();
  });
});

describe("resolveValidApiKey (auth.js): semua kandidat divalidasi", () => {
  it("Bearer basi + x-api-key valid lolos, identitas key valid", async () => {
    const resolved = await authSvc.resolveValidApiKey(req("/v1/chat/completions", { ...STALE, ...VALID_X }));
    expect(resolved?.key).toBe("sk-valid");
  });

  it("dua-duanya valid: yang pertama urutan lama menang", async () => {
    const resolved = await authSvc.resolveValidApiKey(
      req("/v1/x", { Authorization: "Bearer sk-other", ...VALID_X }),
    );
    expect(resolved?.key).toBe("sk-other");
    // Kandidat sesudah yang valid pertama tidak perlu divalidasi.
    expect(mocks.validateApiKey).not.toHaveBeenCalledWith("sk-valid");
  });

  it("semua salah / tidak ada key -> null", async () => {
    expect(await authSvc.resolveValidApiKey(req("/v1/x", { ...STALE, "x-api-key": "sk-nope" }))).toBeNull();
    expect(await authSvc.resolveValidApiKey(req("/v1/x"))).toBeNull();
  });

  it("nilai sama di dua header hanya divalidasi sekali (dedupe)", async () => {
    await authSvc.resolveValidApiKey(
      req("/v1/x", { Authorization: "Bearer sk-valid", "x-api-key": "sk-valid" }),
    );
    expect(mocks.validateApiKey.mock.calls.filter(([k]) => k === "sk-valid")).toHaveLength(1);
  });

  it("cache per request: resolve kedua tidak validasi ulang", async () => {
    const r = req("/v1/x", { ...STALE, ...VALID_X });
    await authSvc.resolveValidApiKey(r);
    const calls = mocks.validateApiKey.mock.calls.length;
    const again = await authSvc.resolveValidApiKey(r);
    expect(again?.key).toBe("sk-valid");
    expect(mocks.validateApiKey.mock.calls.length).toBe(calls);
  });

  it("x-goog dan ?key juga dicoba sesudah Bearer/x-api-key salah", async () => {
    const r1 = req("/v1beta/models", { ...STALE, "x-api-key": "sk-nope", "x-goog-api-key": "sk-valid" });
    expect((await authSvc.resolveValidApiKey(r1))?.key).toBe("sk-valid");
    const r2 = req("/v1beta/models?key=sk-valid", STALE);
    expect((await authSvc.resolveValidApiKey(r2))?.key).toBe("sk-valid");
  });
});

describe("handler chat: precedence + requireApiKey", () => {
  const chatReq = (headers) => new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });

  it("Bearer basi + x-api-key valid: lolos auth (400 missing model, bukan 401)", async () => {
    const res = await handleChat(chatReq({ ...STALE, ...VALID_X }));
    expect(res.status).toBe(400);
  });

  it("tanpa key / semua salah: 401", async () => {
    expect((await handleChat(chatReq({}))).status).toBe(401);
    expect((await handleChat(chatReq({ ...STALE, "x-api-key": "sk-nope" }))).status).toBe(401);
  });
});

describe("identitas hilir handler ikut key valid (usage/chatCore), Bearer basi", () => {
  const seedConnection = () => {
    fx.connections = [{
      id: "conn-1", provider: "openai", name: "A", isActive: true,
      apiKey: "sk-upstream", providerSpecificData: {},
    }];
  };
  const post = (path, body, headers) => new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const usageKeys = () => mocks.saveRequestUsage.mock.calls.map(([arg]) => arg.apiKey);

  it("chat: apiKey ke chatCore (usage) = key valid, bukan Bearer basi", async () => {
    seedConnection();
    const res = await handleChat(post("/v1/chat/completions",
      { model: "openai/gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
      { ...STALE, ...VALID_X }));
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "sk-valid" }));
  });

  it("chat requireApiKey mati: tetap resolve, identitas key valid", async () => {
    fx.requireApiKey = false;
    seedConnection();
    const res = await handleChat(post("/v1/chat/completions",
      { model: "openai/gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
      { ...STALE, ...VALID_X }));
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "sk-valid" }));
  });

  it("embeddings: usage tercatat key valid walau Bearer basi + requireApiKey mati", async () => {
    fx.requireApiKey = false;
    seedConnection();
    const res = await handleEmbeddings(post("/v1/embeddings",
      { model: "openai/text-embedding-3-small", input: "hello" },
      { ...STALE, ...VALID_X }));
    expect(res.status).toBe(200);
    expect(usageKeys()).toEqual(["sk-valid"]);
  });

  it("systemone: usage tercatat key valid walau Bearer basi", async () => {
    seedConnection();
    const res = await handleSystemone(post("/v1/systemone",
      { model: "openai/jev-1", state: { q: "x" } },
      { ...STALE, ...VALID_X }));
    expect(res.status).toBe(200);
    expect(usageKeys()).toEqual(["sk-valid"]);
  });

  it("imageGeneration: usage tercatat key valid walau Bearer basi + requireApiKey mati", async () => {
    fx.requireApiKey = false;
    seedConnection();
    const res = await handleImageGeneration(post("/v1/images/generations",
      { model: "openai/dall-e-3", prompt: "cat" },
      { ...STALE, ...VALID_X }));
    expect(res.status).toBe(200);
    expect(usageKeys()).toEqual(["sk-valid"]);
  });

  it("semua kandidat salah + requireApiKey mati: usage tanpa identitas basi (null)", async () => {
    fx.requireApiKey = false;
    seedConnection();
    const res = await handleEmbeddings(post("/v1/embeddings",
      { model: "openai/text-embedding-3-small", input: "hello" },
      { ...STALE, "x-api-key": "sk-nope" }));
    expect(res.status).toBe(200);
    expect(usageKeys()).toEqual([null]);
  });
});

describe("dashboardGuard remote: precedence, guard tidak dilemahkan", () => {
  const remote = (headers) => ({
    nextUrl: { pathname: "/v1/chat/completions", searchParams: new URLSearchParams() },
    headers: new Headers({ host: "router.example.com", ...headers }),
    cookies: { get: () => undefined },
    url: "http://router.example.com/v1/chat/completions",
    method: "POST",
  });

  it("Bearer basi + x-api-key valid lolos remote", async () => {
    expect(await proxy(remote({ ...STALE, ...VALID_X }))).toBe(mocks.nextResponse);
  });

  it("semua salah / tanpa key tetap 401 remote", async () => {
    expect((await proxy(remote({ ...STALE, "x-api-key": "sk-nope" }))).status).toBe(401);
    expect((await proxy(remote({}))).status).toBe(401);
  });
});

describe("identitas keyAccess/rateLimit/quota ikut key valid pertama", () => {
  it("Bearer basi + x-api-key restricted: konteks restricted key itu", async () => {
    const ctx = await keyAccess.getKeyAccessContext(
      req("/v1/chat/completions", { ...STALE, "x-api-key": "sk-restricted" }),
    );
    expect(ctx?.keyId).toBe("k-restricted");
    expect(ctx?.allow).toEqual(["Main"]);
  });

  it("Bearer valid unrestricted + x-api-key restricted: konteks null (pertama menang)", async () => {
    const ctx = await keyAccess.getKeyAccessContext(
      req("/v1/chat/completions", { Authorization: "Bearer sk-valid", "x-api-key": "sk-restricted" }),
    );
    expect(ctx).toBeNull();
  });

  it("Bearer key nonaktif + x-api-key valid: identitas key valid", async () => {
    const identity = await keyAccess.getApiKeyIdentity(
      req("/v1/x", { Authorization: "Bearer sk-inactive", ...VALID_X }),
    );
    expect(identity?.keyId).toBe("k-valid");
  });

  it("rateLimit menghitung key valid, bukan Bearer basi", async () => {
    fx.keys["sk-valid"].rpmLimit = 1;
    const first = await rateLimit.enforceV1RateLimit(req("/v1/chat/completions", { ...STALE, ...VALID_X }), { endpoint: "chat" });
    expect(first).toBeNull();
    const second = await rateLimit.enforceV1RateLimit(req("/v1/chat/completions", { ...STALE, ...VALID_X }), { endpoint: "chat" });
    expect(second?.status).toBe(429);
  });

  it("quota key valid tetap ditegakkan walau Bearer basi", async () => {
    fx.keys["sk-valid"].quotaTokenDaily = 10;
    mocks.dbGet.mockReturnValue({ tokensUsed: 10, costMicroUsdUsed: 0, costIdrMicroUsed: 0, requests: 1 });
    const res = await enforceV1KeyQuota(req("/v1/chat/completions", { ...STALE, ...VALID_X }));
    expect(res?.status).toBe(429);
  });
});

describe("auth lokal models cermin chat (requireApiKey)", () => {
  it("GET /v1/models: tanpa key 401, key salah 401, valid 200, precedence 200", async () => {
    expect((await modelsRoute.GET(req("/v1/models"))).status).toBe(401);
    expect((await modelsRoute.GET(req("/v1/models", STALE))).status).toBe(401);
    expect((await modelsRoute.GET(req("/v1/models", VALID_X))).status).toBe(200);
    expect((await modelsRoute.GET(req("/v1/models", { ...STALE, ...VALID_X }))).status).toBe(200);
  });

  it("GET /v1/models requireApiKey mati operator: tanpa key lolos", async () => {
    fx.requireApiKey = false;
    expect((await modelsRoute.GET(req("/v1/models"))).status).toBe(200);
  });

  it("GET /v1/models/info: tanpa/salah 401, valid bukan 401, mati lolos", async () => {
    const path = "/v1/models/info?id=openai/dall-e-3";
    expect((await modelsInfoRoute.GET(req(path))).status).toBe(401);
    expect((await modelsInfoRoute.GET(req(path, STALE))).status).toBe(401);
    expect((await modelsInfoRoute.GET(req(path, { ...STALE, ...VALID_X }))).status).not.toBe(401);
    fx.requireApiKey = false;
    expect((await modelsInfoRoute.GET(req(path))).status).not.toBe(401);
  });

  it("GET /v1/models/[...model]: tanpa/salah 401, valid 200, mati lolos", async () => {
    const call = (headers) => modelsKindRoute.GET(req("/v1/models/image", headers), { params: { model: ["image"] } });
    expect((await call({})).status).toBe(401);
    expect((await call(STALE)).status).toBe(401);
    expect((await call({ ...STALE, ...VALID_X })).status).toBe(200);
    fx.requireApiKey = false;
    expect((await call({})).status).toBe(200);
  });

  it("GET /v1beta/models: tanpa/salah 401, valid 200, mati lolos", async () => {
    expect((await v1betaModelsRoute.GET(req("/v1beta/models"))).status).toBe(401);
    expect((await v1betaModelsRoute.GET(req("/v1beta/models", STALE))).status).toBe(401);
    expect((await v1betaModelsRoute.GET(req("/v1beta/models", { ...STALE, ...VALID_X }))).status).toBe(200);
    fx.requireApiKey = false;
    expect((await v1betaModelsRoute.GET(req("/v1beta/models"))).status).toBe(200);
  });
});

describe("setup Claude: ANTHROPIC_API_KEY + AUTH_TOKEN, reset bersih", () => {
  const settingsPath = () => join(fx.home, ".claude", "settings.json");
  const seed = (env) => {
    mkdirSync(join(fx.home, ".claude"), { recursive: true });
    writeFileSync(settingsPath(), JSON.stringify({ env }, null, 2));
  };
  const readEnv = () => JSON.parse(readFileSync(settingsPath(), "utf8")).env || {};
  const post = (env) => claudeSettingsRoute.POST(new Request("http://localhost/api/cli-tools/claude-settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ env }),
  }));

  beforeEach(() => {
    fx.home = mkdtempSync(join(tmpdir(), "yur-claude-"));
  });

  it("POST menulis API_KEY sama nilai dengan AUTH_TOKEN yang dikirim", async () => {
    seed({});
    const res = await post({ ANTHROPIC_BASE_URL: "http://localhost:20129", ANTHROPIC_AUTH_TOKEN: "sk-new" });
    expect(res.status).toBe(200);
    expect(readEnv().ANTHROPIC_AUTH_TOKEN).toBe("sk-new");
    expect(readEnv().ANTHROPIC_API_KEY).toBe("sk-new");
  });

  it("POST dengan AUTH_TOKEN lama basi: suppliedKey menimpa AUTH_TOKEN lama, dua-duanya baru", async () => {
    seed({ ANTHROPIC_AUTH_TOKEN: "sk-stale" });
    await post({ ANTHROPIC_BASE_URL: "http://localhost:20129", ANTHROPIC_AUTH_TOKEN: "sk-new" });
    expect(readEnv().ANTHROPIC_AUTH_TOKEN).toBe("sk-new");
    expect(readEnv().ANTHROPIC_API_KEY).toBe("sk-new");
  });

  it("rotasi: seed lama dua-duanya -> POST baru -> AUTH_TOKEN dan API_KEY sama-sama baru", async () => {
    seed({ ANTHROPIC_AUTH_TOKEN: "sk-old", ANTHROPIC_API_KEY: "sk-old" });
    await post({
      ANTHROPIC_BASE_URL: "http://localhost:20129",
      ANTHROPIC_AUTH_TOKEN: "sk-new",
      ANTHROPIC_API_KEY: "sk-new",
    });
    expect(readEnv().ANTHROPIC_AUTH_TOKEN).toBe("sk-new");
    expect(readEnv().ANTHROPIC_API_KEY).toBe("sk-new");
  });

  it("POST tanpa key baru: token lama dipertahankan + API_KEY dilengkapi dari token lama", async () => {
    seed({ ANTHROPIC_AUTH_TOKEN: "sk-old" });
    await post({ ANTHROPIC_BASE_URL: "http://localhost:20129" });
    expect(readEnv().ANTHROPIC_AUTH_TOKEN).toBe("sk-old");
    expect(readEnv().ANTHROPIC_API_KEY).toBe("sk-old");
  });

  it("DELETE reset menghapus AUTH_TOKEN + API_KEY + FABLE, sisanya utuh", async () => {
    seed({
      ANTHROPIC_BASE_URL: "http://localhost:20129/v1",
      ANTHROPIC_AUTH_TOKEN: "sk-x",
      ANTHROPIC_API_KEY: "sk-x",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "cc/claude-fable-5",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/opus",
      OTHER_KEEP: "keep",
    });
    const res = await claudeSettingsRoute.DELETE();
    expect(res.status).toBe(200);
    const env = readEnv();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBeUndefined();
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
    expect(env.OTHER_KEEP).toBe("keep");
  });

  it("ClaudeToolCard apply + manual config menulis dua-duanya", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const src = readFileSync(join(root, "src/app/(dashboard)/dashboard/cli-tools/components/ClaudeToolCard.js"), "utf8");
    expect(src).toContain("env.ANTHROPIC_API_KEY = keyToUse");
    expect(src).toContain("ANTHROPIC_API_KEY: keyToUse");
    // Restore dari file: API_KEY (nilai terbaru setup) menang atas
    // AUTH_TOKEN lama yang mungkin basi.
    expect(src).toContain("env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN");
  });

  it("docs/README setup Claude Code 2.1.353 menyebut API_KEY + x-api-key + 401", () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    for (const rel of ["README.md", "gitbook/content/id/integration/claude-code.md", "gitbook/content/en/integration/claude-code.md"]) {
      const text = readFileSync(join(root, rel), "utf8");
      expect(text, rel).toContain("ANTHROPIC_API_KEY");
      expect(text, rel).toContain("ANTHROPIC_AUTH_TOKEN");
      expect(text, rel).toContain("2.1.353");
      expect(text, rel).toContain("x-api-key");
    }
  });
});
