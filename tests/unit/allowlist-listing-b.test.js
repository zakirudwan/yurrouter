// Batch B allowlist listing (20 Des 2026): /v1/models, picker
// (selectableModels), dan /v1beta/models harus mencerminkan routing
// Batch A — union kandidat SEMUA koneksi aktif per provider (bukan
// koneksi pertama saja), custom/alias hanya bila ternormalisasi ada
// di union saat semua koneksi explicit, disabledModels ternormalisasi
// dengan kunci providerId/staticAlias/outputAlias/semua prefix node,
// explicit semua-invalid = nol model + nol dynamic fetch, picker
// hanya menyaring enabled bila SEMUA koneksi explicit, dan v1beta
// diturunkan dari buildModelsList + filter key yang sama dengan /v1.
// RED murni disabled: tes disabled tanpa enabledModels supaya
// penolakan allowlist tidak menutupi bypass disabled.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  connections: [],
  combos: [],
  customModels: [],
  modelAliases: {},
  disabled: {},
  disabledFails: false,
  connectionsFail: false,
  keyCtx: null,
  fetchCalls: [],
  fetchModels: [],
}));

const db = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(),
  getCustomModels: vi.fn(),
  getModelAliases: vi.fn(),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
}));

vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => {
    if (state.disabledFails) throw new Error("db down");
    return state.disabled;
  }),
}));
// keyAccess di-mock di batas modulnya: yang diuji di sini wiring
// v1beta memakai filter yang sama dengan /v1, bukan isi keyAccess
// (itu dicakup tes key-access sendiri).
vi.mock("@/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => state.keyCtx),
  filterModelsListForKey: vi.fn(async (ctx, list) =>
    !ctx ? list : list.filter((m) => ctx.allow.includes(m.id))),
}));

const { buildModelsList } = await import("../../src/app/api/v1/models/route.js");
const v1beta = await import("../../src/app/api/v1beta/models/route.js");
const { buildModelGroups } = await import("../../src/shared/utils/selectableModels.js");

const conn = (id, provider, psd = {}) => ({
  id, provider, isActive: true, apiKey: `key-${id}`,
  providerSpecificData: psd,
});
const compat = (id, psd = {}) => conn(id, "openai-compatible-abc", {
  prefix: "myprefix", baseUrl: "https://upstream.example/v1", ...psd,
});
const idsWith = (models, prefix) =>
  models.map((m) => m.id).filter((id) => id.startsWith(`${prefix}/`));

beforeEach(() => {
  vi.clearAllMocks();
  state.connections = [];
  state.combos = [];
  state.customModels = [];
  state.modelAliases = {};
  state.disabled = {};
  state.disabledFails = false;
  state.connectionsFail = false;
  state.keyCtx = null;
  state.fetchCalls = [];
  state.fetchModels = [];
  db.getProviderConnections.mockImplementation(async () => {
    if (state.connectionsFail) throw new Error("db down");
    return state.connections;
  });
  db.getCombos.mockImplementation(async () => state.combos);
  db.getCustomModels.mockImplementation(async () => state.customModels);
  db.getModelAliases.mockImplementation(async () => state.modelAliases);
  db.getSettings.mockResolvedValue({ requireApiKey: false });
  db.validateApiKey.mockResolvedValue(true);
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    state.fetchCalls.push(String(url));
    return {
      ok: true,
      json: async () => ({ data: state.fetchModels.map((id) => ({ id })) }),
    };
  }));
});

describe("listing union semua koneksi aktif", { timeout: 20000 }, () => {
  it("union disjoint: kandidat koneksi kedua tidak hilang (bukan first-conn saja)", async () => {
    state.connections = [
      compat("oc-a", { enabledModels: ["model-a"] }),
      compat("oc-b", { enabledModels: ["model-b", " model-a "] }),
    ];
    const models = await buildModelsList(["llm"]);
    expect(idsWith(models, "myprefix")).toEqual([
      "myprefix/model-a", "myprefix/model-b",
    ]);
    expect(state.fetchCalls.filter((u) => u.includes("upstream.example"))).toEqual([]);
  });

  it("explicit + passthrough dua urutan: union explicit dan katalog passthrough", async () => {
    state.fetchModels = ["dyn-1"];
    for (const conns of [
      [compat("oc-a", { enabledModels: ["model-a"] }), compat("oc-b", {})],
      [compat("oc-b", {}), compat("oc-a", { enabledModels: ["model-a"] })],
    ]) {
      state.connections = conns;
      state.fetchCalls = [];
      const models = await buildModelsList(["llm"]);
      expect(idsWith(models, "myprefix").sort()).toEqual([
        "myprefix/dyn-1", "myprefix/model-a",
      ]);
    }
  });

  it("kurasi enabled provider non-allowlist dipertahankan + union antar koneksi", async () => {
    state.connections = [
      conn("cc-a", "claude", { enabledModels: ["claude-haiku-5-5"] }),
      conn("cc-b", "claude", { enabledModels: ["claude-sonnet-5-5"] }),
    ];
    const models = await buildModelsList(["llm"]);
    expect(idsWith(models, "cc").sort()).toEqual([
      "cc/claude-haiku-5-5", "cc/claude-sonnet-5-5",
    ]);
  });

  it("custom/alias: hanya yang ternormalisasi di dalam union saat semua explicit", async () => {
    state.connections = [
      compat("oc-a", { enabledModels: ["model-a[1m](high)", "model-c(high)"] }),
      compat("oc-b", { enabledModels: ["myprefix/model-b"] }),
    ];
    state.customModels = [
      { id: "model-a", providerAlias: "myprefix" },
      { id: "model-z", providerAlias: "myprefix" },
    ];
    state.modelAliases = {
      "alias-b": "myprefix/model-b",
      "alias-y": "myprefix/model-y",
    };
    const models = await buildModelsList(["llm"]);
    const ids = idsWith(models, "myprefix");
    expect(ids).toContain("myprefix/model-a[1m](high)");
    // Suffix enabled dipertahankan verbatim sebagai kandidat.
    expect(ids).toContain("myprefix/model-c(high)");
    expect(ids).toContain("myprefix/model-b");
    expect(ids).not.toContain("myprefix/model-z");
    expect(ids).not.toContain("myprefix/model-y");
  });

  it("custom/alias bebas lagi bila ada koneksi passthrough (explicitSet null)", async () => {
    state.fetchModels = ["dyn-1"];
    state.connections = [
      compat("oc-a", { enabledModels: ["model-a"] }),
      compat("oc-b", {}),
    ];
    state.customModels = [{ id: "model-z", providerAlias: "myprefix" }];
    state.modelAliases = { "alias-y": "myprefix/model-y" };
    const models = await buildModelsList(["llm"]);
    const ids = idsWith(models, "myprefix");
    expect(ids).toContain("myprefix/model-z");
    expect(ids).toContain("myprefix/model-y");
  });

  it("explicit semua invalid ([\"\"]/[123]): nol model, nol dynamic fetch", async () => {
    state.fetchModels = ["dyn-1"];
    state.connections = [
      compat("oc-a", { enabledModels: [""] }),
      compat("oc-b", { enabledModels: [123] }),
    ];
    const models = await buildModelsList(["llm"]);
    expect(idsWith(models, "myprefix")).toEqual([]);
    expect(state.fetchCalls.filter((u) => u.includes("upstream.example"))).toEqual([]);
  });
});

describe("listing disabled ternormalisasi (RED murni, tanpa enabledModels)", { timeout: 20000 }, () => {
  it("kunci prefix node + entri prefix/suffix dua urutan menutup; vendor/model kontrol tetap", async () => {
    state.fetchModels = ["model-a", "model-b", "vendor/model-b", "model-c"];
    state.connections = [compat("oc-a", {})];

    // Kunci prefix node.
    state.disabled = { myprefix: ["model-b"] };
    let ids = idsWith(await buildModelsList(["llm"]), "myprefix");
    expect(ids).not.toContain("myprefix/model-b");
    expect(ids).toContain("myprefix/vendor/model-b");
    expect(ids).toContain("myprefix/model-a");

    // Entri bentuk prefix/model + suffix [1m](high) di kunci providerId.
    state.disabled = { "openai-compatible-abc": ["myprefix/model-a[1m](high)"] };
    ids = idsWith(await buildModelsList(["llm"]), "myprefix");
    expect(ids).not.toContain("myprefix/model-a");
    expect(ids).toContain("myprefix/model-b");

    // Suffix urutan sebaliknya (high)[1m] di kunci prefix.
    state.disabled = { myprefix: ["model-c(high)[1m]"] };
    ids = idsWith(await buildModelsList(["llm"]), "myprefix");
    expect(ids).not.toContain("myprefix/model-c");
    expect(ids).toContain("myprefix/model-a");

    // Entri vendor/model hanya menutup dirinya, bukan model-b polos.
    state.disabled = { myprefix: ["vendor/model-b"] };
    ids = idsWith(await buildModelsList(["llm"]), "myprefix");
    expect(ids).not.toContain("myprefix/vendor/model-b");
    expect(ids).toContain("myprefix/model-b");
  });

  it("baca disabled gagal = fail-open seperti asal", async () => {
    state.fetchModels = ["model-a"];
    state.connections = [compat("oc-a", {})];
    state.disabledFails = true;
    const ids = idsWith(await buildModelsList(["llm"]), "myprefix");
    expect(ids).toContain("myprefix/model-a");
  });

  it("cabang DB-gagal: cek disabled ternormalisasi sama, termasuk custom", async () => {
    state.connectionsFail = true;
    state.disabled = { cx: ["gpt-6.3-astra[1m](high)", "custom-x(high)"] };
    state.customModels = [
      { id: "custom-x", providerAlias: "cx" },
      { id: "custom-y", providerAlias: "cx" },
    ];
    const models = await buildModelsList(["llm"]);
    const ids = models.map((m) => m.id);
    expect(ids).not.toContain("cx/gpt-6.3-astra");
    expect(ids).toContain("cx/gpt-6.2-sol");
    expect(ids).not.toContain("cx/custom-x");
    expect(ids).toContain("cx/custom-y");
  });
});

describe("picker selectableModels", { timeout: 20000 }, () => {
  const picker = (conns, disabledModels = {}) => buildModelGroups({
    connections: conns, allConnections: conns, disabledModels,
  });

  it("semua explicit: union ternormalisasi + kandidat enabled non-statis ditambah", () => {
    const groups = picker([
      conn("cx-a", "codex", { enabledModels: ["gpt-6.3-astra[1m](high)"] }),
      conn("cx-b", "codex", { enabledModels: ["cx/custom-picker-model"] }),
    ]);
    const values = (groups.codex?.models || []).map((m) => m.value);
    expect(values).toContain("cx/gpt-6.3-astra");
    expect(values).toContain("cx/custom-picker-model");
    expect(values).not.toContain("cx/gpt-6.2-sol");
  });

  it("explicit + passthrough: tanpa saringan enabled (passthrough bisa melayani semua)", () => {
    for (const conns of [
      [conn("cx-a", "codex", { enabledModels: ["gpt-6.3-astra"] }),
       conn("cx-b", "codex", {})],
      [conn("cx-b", "codex", {}),
       conn("cx-a", "codex", { enabledModels: ["gpt-6.3-astra"] })],
    ]) {
      const groups = picker(conns);
      const values = (groups.codex?.models || []).map((m) => m.value);
      expect(values).toContain("cx/gpt-6.3-astra");
      expect(values).toContain("cx/gpt-6.2-sol");
    }
  });

  it("disabled prefix/suffix ternormalisasi menutup picker (tanpa enabledModels)", () => {
    const groups = picker(
      [conn("cx-a", "codex", {})],
      { codex: ["cx/gpt-6.2-sol[1m](high)"] },
    );
    const values = (groups.codex?.models || []).map((m) => m.value);
    expect(values).not.toContain("cx/gpt-6.2-sol");
    expect(values).toContain("cx/gpt-6.3-astra");
  });
});

describe("/v1beta/models diturunkan dari listing routable + filter key", { timeout: 20000 }, () => {
  const req = () => new Request("http://localhost/v1beta/models");

  it("hanya model routable (explicit union), bare gemini dipertahankan", async () => {
    state.connections = [
      conn("gm-a", "gemini", { enabledModels: ["gemini-3.8-flash"] }),
      conn("cx-a", "codex", { enabledModels: ["gpt-6.3-astra"] }),
    ];
    const res = await v1beta.GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.models.map((m) => m.name);
    expect(names).toContain("models/gemini/gemini-3.8-flash");
    expect(names).toContain("models/gemini-3.8-flash");
    expect(names).toContain("models/cx/gpt-6.3-astra");
    // Statis tapi tidak routable (di luar explicit) tidak lagi bocor.
    expect(names).not.toContain("models/gemini/gemini-4-hydrogen");
    expect(names).not.toContain("models/gemini-4-hydrogen");
    expect(names).not.toContain("models/cx/gpt-6.2-sol");
  });

  it("filter key yang sama dengan /v1 membatasi v1beta", async () => {
    state.connections = [
      conn("gm-a", "gemini", { enabledModels: ["gemini-3.8-flash"] }),
      conn("cx-a", "codex", { enabledModels: ["gpt-6.3-astra"] }),
    ];
    state.keyCtx = { allow: ["cx/gpt-6.3-astra"] };
    const res = await v1beta.GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.models.map((m) => m.name);
    expect(names).toContain("models/cx/gpt-6.3-astra");
    expect(names).not.toContain("models/gemini/gemini-3.8-flash");
    expect(names).not.toContain("models/gemini-3.8-flash");
  });
});

describe("listing search/fetch disabled kanonik (C3)", { timeout: 20000 }, () => {
  it("{alias}/search|fetch disaring disabledSet yang sama", async () => {
    state.connections = [
      conn("tv-a", "tavily"),
      conn("ex-a", "exa"),
      conn("fc-a", "firecrawl"),
    ];
    state.disabled = { tavily: ["search"], firecrawl: ["fetch"] };
    const models = await buildModelsList(["webSearch", "webFetch"]);
    const ids = models.map((m) => m.id);
    expect(ids).not.toContain("tavily/search");
    expect(ids).toContain("exa/search");
    expect(ids).not.toContain("firecrawl/fetch");
  });
  it("tanpa disabled: search/fetch tetap tampil", async () => {
    state.connections = [conn("tv-a", "tavily"), conn("fc-a", "firecrawl")];
    const ids = (await buildModelsList(["webSearch", "webFetch"]))
      .map((m) => m.id);
    expect(ids).toContain("tavily/search");
    expect(ids).toContain("firecrawl/fetch");
  });
});
