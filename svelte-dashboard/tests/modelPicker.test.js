// ModelPicker: urutan provider = urutan registry persis (indeks
// katalog /api/providers?catalog=1) + cache di-revalidate terhadap
// perubahan model custom dari halaman lain.
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildModelGroups,
  invalidateModelPickerData,
  loadModelPickerData,
} from "../src/lib/modelPicker.js";

const entry = (id, extra = {}) => ({
  id,
  name: id,
  category: "apikey",
  serviceKinds: ["llm"],
  ...extra,
});
const conn = (provider) => ({ id: `c-${provider}`, provider, isActive: true });
const staticModel = (provider) => ({ provider, model: "m1", name: "M1" });

test("urutan grup = urutan katalog/registry, bukan kategori/priority/nama", () => {
  // Katalog sengaja melawan semua urutan lama: apikey dulu, oauth
  // belakangan, priority terbalik, nama terbalik.
  const catalog = [
    entry("zeta", { name: "Zeta", category: "apikey", priority: 1 }),
    entry("alpha", { name: "Alpha", category: "oauth", priority: 99 }),
    entry("midfree", { name: "Mid", category: "free", priority: 50, noAuth: true }),
    entry("beta", { name: "Beta", category: "webCookie", priority: 2 }),
    entry("gamma", { name: "Gamma", category: "freeTier", priority: 3 }),
  ];
  const { groups } = buildModelGroups({
    catalog,
    // Urutan koneksi juga diacak; midfree tanpa koneksi (noAuth).
    connections: [conn("gamma"), conn("beta"), conn("alpha"), conn("zeta")],
    staticModels: catalog.map((p) => staticModel(p.id)),
    customModels: [],
    providerNodes: [],
    combos: [],
  });
  assert.deepEqual(
    groups.map((g) => g.providerId),
    ["zeta", "alpha", "midfree", "beta", "gamma"]
  );
});

test("provider di luar registry di belakang, urutan kemunculan dipertahankan", () => {
  const catalog = [entry("zeta"), entry("alpha", { category: "oauth" })];
  const { groups } = buildModelGroups({
    catalog,
    connections: [
      conn("openai-compatible-1"),
      conn("ghost"),
      conn("alpha"),
      conn("zeta"),
    ],
    staticModels: [staticModel("zeta"), staticModel("alpha"), staticModel("ghost")],
    customModels: [{ providerAlias: "openai-compatible-1", id: "lokal" }],
    providerNodes: [{ id: "openai-compatible-1", name: "Node", prefix: "node" }],
    combos: [],
  });
  assert.deepEqual(
    groups.map((g) => g.providerId),
    ["zeta", "alpha", "openai-compatible-1", "ghost"]
  );
});

// ─── Cache + revalidate model custom ─────────────────────────────────

function stubFetch(server) {
  const counts = {};
  globalThis.fetch = async (path) => {
    counts[path] = (counts[path] || 0) + 1;
    if (server.failCustom && path === "/api/models/custom") {
      return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
    }
    const payloads = {
      "/api/providers?catalog=1": {
        connections: server.connections || [conn("zeta")],
        catalog: [entry("zeta")],
      },
      "/api/models": { models: [staticModel("zeta")] },
      "/api/combos": { combos: [] },
      "/api/provider-nodes": { nodes: server.nodes || [] },
      "/api/models/custom": { models: server.custom },
      "/api/models/disabled": { disabled: server.disabled || {} },
      "/api/models/alias": { aliases: {} },
    };
    assert.ok(path in payloads, `fetch tak terduga: ${path}`);
    return { ok: true, status: 200, json: async () => payloads[path] };
  };
  return counts;
}

test("cache: custom tak berubah -> probe saja; berubah -> muat ulang penuh", async () => {
  const server = { custom: [{ providerAlias: "zeta", id: "satu" }], failCustom: false };
  const counts = stubFetch(server);
  invalidateModelPickerData();

  const first = await loadModelPickerData();
  assert.equal(counts["/api/providers?catalog=1"], 1);
  assert.deepEqual(first.customModels.map((m) => m.id), ["satu"]);

  // Bukaan berikutnya, custom sama: hanya probe, tanpa muat penuh.
  const again = await loadModelPickerData();
  assert.equal(again, first);
  assert.equal(counts["/api/models/custom"], 2);
  // Probe Batch D ikut membaca providers (enabled) + disabled.
  assert.equal(counts["/api/providers?catalog=1"], 2);
  assert.equal(counts["/api/models/disabled"], 2);

  // Model custom ditambah dari halaman lain: muat ulang penuh dan
  // model baru muncul di grup pemilih.
  server.custom = [
    { providerAlias: "zeta", id: "satu" },
    { providerAlias: "zeta", id: "baru" },
  ];
  const reloaded = await loadModelPickerData();
  assert.notEqual(reloaded, first);
  assert.equal(counts["/api/providers?catalog=1"], 4);
  const values = buildModelGroups(reloaded).groups.flatMap((g) =>
    g.models.map((m) => m.value)
  );
  assert.ok(values.includes("zeta/baru"), values.join(","));

  // Dihapus dari halaman lain juga terdeteksi.
  server.custom = [{ providerAlias: "zeta", id: "satu" }];
  const afterDelete = await loadModelPickerData();
  assert.equal(counts["/api/providers?catalog=1"], 6);
  assert.deepEqual(afterDelete.customModels.map((m) => m.id), ["satu"]);
});

test("cache: probe custom gagal -> cache lama tetap dipakai", async () => {
  const server = { custom: [], failCustom: false };
  const counts = stubFetch(server);
  invalidateModelPickerData();
  const first = await loadModelPickerData();

  server.failCustom = true;
  server.custom = [{ providerAlias: "zeta", id: "baru" }];
  const again = await loadModelPickerData();
  assert.equal(again, first);
  // Probe paralel Batch D sempat membaca providers, tapi cache lama
  // tetap dipakai dan tidak ada muat ulang penuh.
  assert.equal(counts["/api/providers?catalog=1"], 2);
});

test("cache: revalidateCustom:false memakai cache apa adanya; invalidate memuat penuh", async () => {
  const server = { custom: [], failCustom: false };
  const counts = stubFetch(server);
  invalidateModelPickerData();
  const first = await loadModelPickerData();

  server.custom = [{ providerAlias: "zeta", id: "baru" }];
  assert.equal(await loadModelPickerData({ revalidateCustom: false }), first);
  assert.equal(counts["/api/models/custom"], 1);

  invalidateModelPickerData();
  const fresh = await loadModelPickerData();
  assert.notEqual(fresh, first);
  assert.deepEqual(fresh.customModels.map((m) => m.id), ["baru"]);
  assert.equal(counts["/api/providers?catalog=1"], 2);
});

// ─── Batch D: allowlist picker v2 paritas legacy Batch B ─────────────

const allowConn = (provider, enabledModels, extra = {}) => ({
  id: `c-${provider}-${Math.random()}`,
  provider,
  isActive: true,
  providerSpecificData: enabledModels === undefined ? {} : { enabledModels },
  ...extra,
});
const codexData = (connections, extra = {}) => ({
  catalog: [entry("codex", { alias: "cx" })],
  connections,
  staticModels: [
    { provider: "cx", model: "m1", name: "M1" },
    { provider: "cx", model: "m2", name: "M2" },
  ],
  customModels: [],
  providerNodes: [],
  combos: [],
  disabledModels: {},
  modelAliases: {},
  ...extra,
});
const valuesOf = (data) =>
  buildModelGroups(data).groups.flatMap((g) => g.models.map((m) => m.value));

test("allowlist: satu koneksi passthrough = anti-merge, semua model tampil", () => {
  const data = codexData([
    allowConn("codex", ["m1"]),
    allowConn("codex", undefined),
  ]);
  assert.deepEqual(valuesOf(data).sort(), ["cx/m1", "cx/m2"]);
});

test("allowlist: semua explicit menyaring case/suffix/prefix + kandidat non-katalog", () => {
  const data = codexData([
    allowConn("codex", ["CX/M1[1m]", "baru(high)"]),
    allowConn("codex", ["m1"]),
  ]);
  // Union kandidat kedua koneksi explicit; m2 di luar daftar hilang,
  // kandidat non-katalog "baru(high)" tetap bisa dipilih verbatim.
  assert.deepEqual(valuesOf(data).sort(), ["cx/baru(high)", "cx/m1"]);
});

test("allowlist: disabled ternormalisasi kunci providerId+alias+prefix node", () => {
  const data = {
    catalog: [],
    connections: [allowConn("openai-compatible-1", undefined, {
      providerSpecificData: { prefix: "node" },
    })],
    staticModels: [],
    customModels: [
      { providerAlias: "openai-compatible-1", id: "lokal" },
      { providerAlias: "openai-compatible-1", id: "aman" },
    ],
    providerNodes: [{ id: "openai-compatible-1", name: "Node", prefix: "node" }],
    combos: [],
    disabledModels: { NODE: ["lokal[1m]"] },
    modelAliases: {},
  };
  assert.deepEqual(valuesOf(data), ["node/aman"]);
  // Kunci providerId varian case + entri ber-prefix juga menyaring.
  const byProvider = codexData([allowConn("codex", undefined)], {
    disabledModels: { Codex: ["cx/M2(high)"] },
  });
  assert.deepEqual(valuesOf(byProvider), ["cx/m1"]);
});

test("allowlist: explicit semua invalid = nol model, placeholder tidak tampil", () => {
  const data = {
    catalog: [],
    connections: [allowConn("openai-compatible-1", ["", 123])],
    staticModels: [],
    customModels: [],
    providerNodes: [{ id: "openai-compatible-1", name: "Node", prefix: "node" }],
    combos: [],
    disabledModels: {},
    modelAliases: {},
  };
  assert.deepEqual(buildModelGroups(data).groups, []);
});

test("cache: disabled/enabled berubah di halaman lain -> muat ulang", async () => {
  const server = { custom: [], failCustom: false, disabled: {}, connections: [conn("zeta")] };
  const counts = stubFetch(server);
  invalidateModelPickerData();
  const first = await loadModelPickerData();
  assert.deepEqual(first.disabledModels, {});

  server.disabled = { zeta: ["m1"] };
  const afterDisabled = await loadModelPickerData();
  assert.notEqual(afterDisabled, first);
  assert.deepEqual(afterDisabled.disabledModels, { zeta: ["m1"] });

  server.connections = [allowConn("zeta", ["m1"])];
  const afterEnabled = await loadModelPickerData();
  assert.notEqual(afterEnabled, afterDisabled);
  assert.deepEqual(
    afterEnabled.connections[0].providerSpecificData.enabledModels,
    ["m1"],
  );
  assert.ok(counts["/api/models/disabled"] >= 3);
});

test("cache: provider-nodes berubah (prefix node) -> muat ulang", async () => {
  const server = { custom: [], failCustom: false, nodes: [] };
  const counts = stubFetch(server);
  invalidateModelPickerData();
  const first = await loadModelPickerData();
  assert.deepEqual(first.providerNodes, []);
  server.nodes = [{ id: "openai-compatible-1", name: "Node", prefix: "node" }];
  const reloaded = await loadModelPickerData();
  assert.notEqual(reloaded, first);
  assert.deepEqual(reloaded.providerNodes.map((n) => n.prefix), ["node"]);
  assert.ok(counts["/api/provider-nodes"] >= 3);
});
