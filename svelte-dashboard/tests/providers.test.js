import assert from "node:assert/strict";
import test from "node:test";
import {
  canAddApiKey,
  connectionBadge,
  groupProviders,
  providerEntries,
  providerStats,
  providersSummary,
} from "../src/lib/providers.js";

const catalog = [
  { id: "claude", name: "Claude", category: "oauth", priority: 1, serviceKinds: ["llm"] },
  { id: "openrouter", name: "OpenRouter", category: "apikey", priority: 2, serviceKinds: ["llm"] },
  { id: "dual", name: "Dual Auth", category: "oauth", authModes: ["oauth", "apikey"], serviceKinds: ["llm"] },
  { id: "freebie", name: "Freebie", category: "free", noAuth: true, serviceKinds: ["llm"] },
  { id: "hidden-one", name: "Hidden", category: "apikey", hidden: true, serviceKinds: ["llm"] },
  { id: "img", name: "Image Only", category: "apikey", serviceKinds: ["image"] },
];
const nodes = [
  { id: "openai-compatible-1", name: "Node Saya", type: "openai-compatible", baseUrl: "https://x.test/v1" },
  { id: "embedding-1", name: "Embed", type: "custom-embedding" },
];
const connections = [
  { id: "c1", provider: "openrouter", authType: "apikey", testStatus: "active", isActive: true },
  { id: "c2", provider: "openrouter", authType: "apikey", testStatus: "error", isActive: true },
  { id: "c3", provider: "claude", authType: "oauth", testStatus: "unavailable", isActive: false },
];

test("providerEntries membuang hidden + node embedding, node compatible masuk", () => {
  const entries = providerEntries(catalog, nodes);
  assert.deepEqual(
    entries.map((e) => e.id),
    ["claude", "openrouter", "dual", "freebie", "img", "openai-compatible-1"]
  );
  assert.equal(entries.at(-1).kind, "compatible");
});

test("canAddApiKey mengikuti aturan POST /api/providers", () => {
  const entries = providerEntries(catalog, nodes);
  const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
  assert.equal(canAddApiKey(byId.openrouter), true);
  assert.equal(canAddApiKey(byId.dual), true);
  assert.equal(canAddApiKey(byId["openai-compatible-1"]), true);
  assert.equal(canAddApiKey(byId.claude), false);
  assert.equal(canAddApiKey(byId.freebie), false);
  assert.equal(canAddApiKey(null), false);
});

test("providerStats + summary menghitung terhubung/error", () => {
  assert.deepEqual(providerStats(connections, "openrouter"), {
    connected: 1,
    error: 1,
    total: 2,
    allDisabled: false,
  });
  assert.equal(providerStats(connections, "claude").allDisabled, true);
  const summary = providersSummary(providerEntries(catalog, nodes), connections);
  assert.equal(summary.configured, 2);
  assert.equal(summary.connections, 3);
  // "unavailable" tanpa cooldown dihitung aktif (aturan legacy), jadi
  // hanya c2 yang error.
  assert.equal(summary.error, 1);
});

test("groupProviders mengelompokkan + filter cari/terhubung", () => {
  const entries = providerEntries(catalog, nodes);
  const groups = groupProviders(entries, connections);
  assert.deepEqual(groups.map((g) => g.id), ["oauth", "free", "apikey", "compatible", "media"]);
  const searched = groupProviders(entries, connections, { query: "openrouter" });
  assert.deepEqual(searched.flatMap((g) => g.items.map((i) => i.entry.id)), ["openrouter"]);
  const configured = groupProviders(entries, connections, { configuredOnly: true });
  assert.deepEqual(
    configured.flatMap((g) => g.items.map((i) => i.entry.id)).sort(),
    ["claude", "freebie", "openrouter"]
  );
});

test("connectionBadge memetakan status", () => {
  assert.equal(connectionBadge({ isActive: false, testStatus: "active" }).label, "Nonaktif");
  assert.equal(connectionBadge({ isActive: true, testStatus: "active" }).tone, "ok");
  assert.equal(connectionBadge({ isActive: true, testStatus: "expired" }).label, "Kedaluwarsa");
  assert.equal(connectionBadge({ isActive: true }).label, "Belum diuji");
});
