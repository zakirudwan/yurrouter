// Batch C2 allowlist (20 Des 2026): kurasi enabledModels provider
// non-scope DIPERTAHANKAN (bukan perluas enforcement, bukan strip),
// tapi penulisan divalidasi + warning. Helper murni
// validateEnabledModels; POST/PUT /api/providers, bulk-import
// codex+grok-cli, dan POST/DELETE /api/models/disabled menolak
// bentuk invalid 400 tanpa mengubah data lama.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  connections: [], nodes: {}, disabled: {}, created: [],
}));
const models = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  getProviderNodeById: vi.fn(),
  getProviderNodes: vi.fn(),
  getProxyPoolById: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  deleteProviderConnection: vi.fn(),
}));
vi.mock("@/models", () => models);
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => true }));
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => state.disabled),
  disableModels: vi.fn(async (alias, ids) => {
    state.disabled[alias] = [...new Set([...(state.disabled[alias] || []), ...ids])];
  }),
  enableModels: vi.fn(async (alias, ids) => {
    if (!ids.length) delete state.disabled[alias];
    else state.disabled[alias] = (state.disabled[alias] || [])
      .filter((id) => !ids.includes(id));
  }),
}));
vi.mock("@/lib/oauth/providers", () => ({
  extractCodexAccountInfo: vi.fn(() => ({})),
}));
vi.mock("@/lib/oauth/providerHelpers", () => ({
  decodeXaiIdTokenEmail: vi.fn(() => null),
  extractEmailFromAccessToken: vi.fn(() => null),
}));

const { validateEnabledModels, enabledModelsCurationWarning } =
  await import("../../src/shared/utils/modelAllowlist.js");
const providersRoute = await import("../../src/app/api/providers/route.js");
const providerIdRoute =
  await import("../../src/app/api/providers/[id]/route.js");
const disabledRoute = await import("../../src/app/api/models/disabled/route.js");
const codexBulk =
  await import("../../src/app/api/oauth/codex/bulk-import/route.js");
const grokBulk =
  await import("../../src/app/api/oauth/grok-cli/bulk-import/route.js");

const req = (url, body, method = "POST") => new Request(url, {
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  state.connections = [];
  state.nodes = {
    "openai-compatible-abc": {
      id: "openai-compatible-abc", prefix: "myprefix",
      apiType: "chat", baseUrl: "https://up.example/v1", name: "Node",
    },
  };
  state.disabled = {};
  state.created = [];
  models.getProviderConnections.mockImplementation(async () => state.connections);
  models.getProviderNodes.mockResolvedValue(Object.values(state.nodes));
  models.getProviderNodeById.mockImplementation(async (id) => state.nodes[id] || null);
  models.getProxyPoolById.mockResolvedValue(null);
  models.createProviderConnection.mockImplementation(async (data) => {
    const conn = { id: `c${state.created.length + 1}`, isActive: true, ...data };
    state.created.push(conn);
    state.connections.push(conn);
    return conn;
  });
  models.getProviderConnectionById.mockImplementation(async (id) =>
    state.connections.find((c) => c.id === id) || null);
  models.updateProviderConnection.mockImplementation(async (id, data) => {
    const conn = state.connections.find((c) => c.id === id);
    if (conn) Object.assign(conn, data);
    return conn;
  });
  models.deleteProviderConnection.mockResolvedValue(true);
});

describe("validateEnabledModels (helper murni)", { timeout: 20000 }, () => {
  it("sah: trim saja, verbatim selain itu, dedupe persis urutan pertama, [] sah", () => {
    expect(validateEnabledModels([" model-a ", "Model-A", "model-a", "vendor/Model-B[1m]"]))
      .toEqual({ ok: true, value: ["model-a", "Model-A", "vendor/Model-B[1m]"] });
    expect(validateEnabledModels([])).toEqual({ ok: true, value: [] });
  });
  it("invalid: bukan array, entri non-string/kosong, >500", () => {
    for (const bad of ["model-a", 123, null, {}, ["ok", ""], ["ok", "  "],
      ["ok", 123], [null],
      Array.from({ length: 501 }, (_, i) => `m${i}`)]) {
      expect(validateEnabledModels(bad).ok).toBe(false);
    }
    expect(validateEnabledModels(
      Array.from({ length: 500 }, (_, i) => `m${i}`)).ok).toBe(true);
  });
});

describe("enabledModelsCurationWarning (P2 revise)", { timeout: 20000 }, () => {
  it("non-scope: tidak memblokir routing chat, tapi searchViaChat/OCR menegakkan modelnya", () => {
    const warning = enabledModelsCurationWarning("perplexity", ["sonar"]);
    expect(warning).toMatch(/tidak memblokir routing chat/);
    expect(warning).toMatch(/searchViaChat/);
    expect(warning).toMatch(/OCR/);
    expect(warning).toMatch(/sertakan model itu/);
    expect(warning).toMatch(/disabledModels/);
    // Frasa lama menyesatkan: searchViaChat (defaultModel registry)
    // dan OCR (enforcementModel) memang memblokir di luar daftar.
    expect(warning).not.toMatch(/tidak memblokir routing;/);
    expect(warning).not.toMatch(/hanya kurasi listing, tidak/);
  });
  it("provider scope / daftar kosong: tanpa warning", () => {
    expect(enabledModelsCurationWarning("codex", ["gpt-a"])).toBeNull();
    expect(enabledModelsCurationWarning("openai", [])).toBeNull();
  });
});

describe("POST /api/providers", { timeout: 20000 }, () => {
  it("compatible: enabledModels sah disuntikkan ke PSD node (tidak terbuang), tanpa warning", async () => {
    const res = await providersRoute.POST(req("http://x/api/providers", {
      provider: "openai-compatible-abc", apiKey: "k", name: "N",
      providerSpecificData: { enabledModels: [" model-a ", "model-a"] },
    }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.warnings ?? []).toEqual([]);
    expect(state.created[0].providerSpecificData).toMatchObject({
      prefix: "myprefix", enabledModels: ["model-a"],
    });
  });
  it("compatible invalid: 400, koneksi tidak tercipta", async () => {
    const res = await providersRoute.POST(req("http://x/api/providers", {
      provider: "openai-compatible-abc", apiKey: "k", name: "N",
      providerSpecificData: { enabledModels: "model-a" },
    }));
    expect(res.status).toBe(400);
    expect(state.created).toEqual([]);
  });
  it("non-scope + enabledModels non-kosong: tersimpan (kurasi) + warnings kurasi listing/disabledModels", async () => {
    const res = await providersRoute.POST(req("http://x/api/providers", {
      provider: "openai", apiKey: "k", name: "N",
      providerSpecificData: { enabledModels: ["gpt-a"] },
    }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(state.created[0].providerSpecificData.enabledModels).toEqual(["gpt-a"]);
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings[0]).toMatch(/kurasi listing/);
    expect(body.warnings[0]).toMatch(/disabledModels/);
  });
  it("non-scope [] / absen: tanpa warning; invalid tetap 400", async () => {
    const empty = await providersRoute.POST(req("http://x/api/providers", {
      provider: "openai", apiKey: "k", name: "N1",
      providerSpecificData: { enabledModels: [] },
    }));
    expect((await empty.json()).warnings ?? []).toEqual([]);
    const bad = await providersRoute.POST(req("http://x/api/providers", {
      provider: "openai", apiKey: "k", name: "N2",
      providerSpecificData: { enabledModels: [123] },
    }));
    expect(bad.status).toBe(400);
    expect(state.created).toHaveLength(1);
  });
});

describe("PUT /api/providers/[id]", { timeout: 20000 }, () => {
  const seed = (provider = "openai-compatible-abc", psd = {}) => {
    state.connections = [{
      id: "c1", provider, authType: "apikey", name: "N",
      providerSpecificData: { prefix: "myprefix", enabledModels: ["model-a"], ...psd },
    }];
  };
  const put = (body) => providerIdRoute.PUT(
    req("http://x/api/providers/c1", body, "PUT"),
    { params: Promise.resolve({ id: "c1" }) });

  it("invalid: 400 dan PSD lama utuh", async () => {
    seed();
    const res = await put({ providerSpecificData: { enabledModels: [""] } });
    expect(res.status).toBe(400);
    expect(state.connections[0].providerSpecificData.enabledModels)
      .toEqual(["model-a"]);
    expect(models.updateProviderConnection).not.toHaveBeenCalled();
  });
  it("null = clear kunci; [] passthrough tersimpan", async () => {
    seed();
    expect((await put({ providerSpecificData: { enabledModels: null } })).status)
      .toBe(200);
    expect("enabledModels" in state.connections[0].providerSpecificData)
      .toBe(false);
    expect((await put({ providerSpecificData: { enabledModels: [] } })).status)
      .toBe(200);
    expect(state.connections[0].providerSpecificData.enabledModels).toEqual([]);
  });
  it("sah ternormalisasi trim/dedupe; non-scope non-kosong dapat warnings", async () => {
    seed("openai", {});
    const res = await put({
      providerSpecificData: { enabledModels: [" gpt-a ", "gpt-a"] },
    });
    expect(res.status).toBe(200);
    expect(state.connections[0].providerSpecificData.enabledModels)
      .toEqual(["gpt-a"]);
    const body = await res.json();
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings[0]).toMatch(/disabledModels/);
  });
  it("tanpa enabledModels: PSD lama dipertahankan, tanpa warning", async () => {
    seed("openai", {});
    const res = await put({ name: "Baru" });
    expect(res.status).toBe(200);
    expect(state.connections[0].providerSpecificData.enabledModels)
      .toEqual(["model-a"]);
    expect((await res.json()).warnings ?? []).toEqual([]);
  });
});

describe("bulk-import codex + grok-cli", { timeout: 20000 }, () => {
  it("codex: item invalid gagal berpesan, item lain lanjut; sah ternormalisasi", async () => {
    const res = await codexBulk.POST(req("http://x/bulk", [
      { accessToken: "t1", email: "a@x", providerSpecificData: { enabledModels: [" gpt-a ", "gpt-a"] } },
      { accessToken: "t2", email: "b@x", providerSpecificData: { enabledModels: "gpt-b" } },
      { accessToken: "t3", email: "c@x" },
    ]));
    const body = await res.json();
    expect(body.success).toBe(2);
    expect(body.failed).toBe(1);
    expect(body.results[1]).toMatchObject({ index: 1, ok: false });
    expect(body.results[1].error).toMatch(/enabledModels/);
    expect(state.created[0].providerSpecificData.enabledModels).toEqual(["gpt-a"]);
  });
  it("grok-cli: item invalid gagal berpesan, item lain lanjut", async () => {
    const res = await grokBulk.POST(req("http://x/bulk", [
      { accessToken: "t1", email: "a@x", providerSpecificData: { enabledModels: [42] } },
      { accessToken: "t2", email: "b@x", providerSpecificData: { enabledModels: ["grok-a"] } },
    ]));
    const body = await res.json();
    expect(body.success).toBe(1);
    expect(body.failed).toBe(1);
    expect(body.results[0].error).toMatch(/enabledModels/);
    expect(state.created[0].providerSpecificData.enabledModels).toEqual(["grok-a"]);
  });
});

describe("POST/DELETE /api/models/disabled", { timeout: 20000 }, () => {
  it("POST sah: alias+ids trim/dedupe; kunci tak dikenal diterima", async () => {
    const res = await disabledRoute.POST(req("http://x/disabled", {
      providerAlias: " kunci-aneh ", ids: [" model-a ", "model-a", "Model-A"],
    }));
    expect(res.status).toBe(200);
    expect(state.disabled).toEqual({ "kunci-aneh": ["model-a", "Model-A"] });
  });
  it("POST invalid: 400 dan kv utuh", async () => {
    state.disabled = { openai: ["lama"] };
    for (const body of [
      { providerAlias: "  ", ids: ["a"] },
      { providerAlias: 123, ids: ["a"] },
      { providerAlias: "openai", ids: "a" },
      { providerAlias: "openai", ids: ["a", ""] },
      { providerAlias: "openai", ids: [123] },
      { providerAlias: "openai", ids: Array.from({ length: 501 }, (_, i) => `m${i}`) },
    ]) {
      expect((await disabledRoute.POST(req("http://x/disabled", body))).status)
        .toBe(400);
    }
    expect(state.disabled).toEqual({ openai: ["lama"] });
  });
  it("DELETE: id trim; tanpa id clear-all asal; alias kosong 400", async () => {
    state.disabled = { openai: ["model-a", "model-b"] };
    const one = await disabledRoute.DELETE(
      req("http://x/disabled?providerAlias=%20openai%20&id=%20model-a%20", undefined, "DELETE"));
    expect(one.status).toBe(200);
    expect(state.disabled.openai).toEqual(["model-b"]);
    const all = await disabledRoute.DELETE(
      req("http://x/disabled?providerAlias=openai", undefined, "DELETE"));
    expect(all.status).toBe(200);
    expect(state.disabled.openai).toBeUndefined();
    const bad = await disabledRoute.DELETE(
      req("http://x/disabled?providerAlias=%20%20", undefined, "DELETE"));
    expect(bad.status).toBe(400);
  });
  it("GET alias case-insensitive: gabung kunci varian case, dedupe persis", async () => {
    state.disabled = { OpenAI: ["Model-A"], openai: ["model-b", "Model-A"], other: ["x"] };
    const res = await disabledRoute.GET(
      req("http://x/disabled?providerAlias=OPENAI", undefined, "GET"));
    expect(res.status).toBe(200);
    expect((await res.json()).ids).toEqual(["Model-A", "model-b"]);
    const none = await disabledRoute.GET(
      req("http://x/disabled?providerAlias=tidak-ada", undefined, "GET"));
    expect((await none.json()).ids).toEqual([]);
  });
  it("DELETE id case-insensitive alias+id di semua kunci varian, kunci lain utuh", async () => {
    state.disabled = {
      OpenAI: ["Model-A", "model-b"], openai: ["MODEL-A", "model-c"],
      other: ["model-a"],
    };
    const res = await disabledRoute.DELETE(
      req("http://x/disabled?providerAlias=OPENAI&id=model-a", undefined, "DELETE"));
    expect(res.status).toBe(200);
    expect(state.disabled).toEqual({
      OpenAI: ["model-b"], openai: ["model-c"], other: ["model-a"],
    });
  });
  it("DELETE tanpa id: clear-all semua kunci varian case alias itu saja", async () => {
    state.disabled = { OpenAI: ["a"], openai: ["b"], other: ["c"] };
    const res = await disabledRoute.DELETE(
      req("http://x/disabled?providerAlias=OPENAI", undefined, "DELETE"));
    expect(res.status).toBe(200);
    expect(state.disabled).toEqual({ other: ["c"] });
  });
});
