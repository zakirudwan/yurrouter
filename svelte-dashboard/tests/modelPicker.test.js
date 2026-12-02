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
        connections: [conn("zeta")],
        catalog: [entry("zeta")],
      },
      "/api/models": { models: [staticModel("zeta")] },
      "/api/combos": { combos: [] },
      "/api/provider-nodes": { nodes: [] },
      "/api/models/custom": { models: server.custom },
      "/api/models/disabled": { disabled: {} },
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
  assert.equal(counts["/api/providers?catalog=1"], 1);

  // Model custom ditambah dari halaman lain: muat ulang penuh dan
  // model baru muncul di grup pemilih.
  server.custom = [
    { providerAlias: "zeta", id: "satu" },
    { providerAlias: "zeta", id: "baru" },
  ];
  const reloaded = await loadModelPickerData();
  assert.notEqual(reloaded, first);
  assert.equal(counts["/api/providers?catalog=1"], 2);
  const values = buildModelGroups(reloaded).groups.flatMap((g) =>
    g.models.map((m) => m.value)
  );
  assert.ok(values.includes("zeta/baru"), values.join(","));

  // Dihapus dari halaman lain juga terdeteksi.
  server.custom = [{ providerAlias: "zeta", id: "satu" }];
  const afterDelete = await loadModelPickerData();
  assert.equal(counts["/api/providers?catalog=1"], 3);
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
  assert.equal(counts["/api/providers?catalog=1"], 1);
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
