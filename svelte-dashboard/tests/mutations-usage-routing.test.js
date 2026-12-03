import assert from "node:assert/strict";
import test from "node:test";
import { nextAccess, replaceKey, validateKeyName } from "../src/lib/keys.js";
import { chartBars, isEmptyUsage, modelName, overview, topRows } from "../src/lib/usage.js";
import { configRows, decisionSummary, ladderCounts, sortedLadder } from "../src/lib/routing.js";
import { NAV, isActive } from "../src/lib/nav.js";

test("validateKeyName menolak kosong, memangkas spasi", () => {
  assert.equal(validateKeyName("  ").ok, false);
  assert.deepEqual(validateKeyName("  Key Produksi "), { ok: true, name: "Key Produksi" });
});

test("nextAccess: tambah menyalakan batas, duplikat ditolak, hapus terakhir tetap terbatas", () => {
  const open = { access: { restricted: false, allow: [] } };
  assert.deepEqual(nextAccess(open, { type: "add", entry: " combo-a " }), {
    ok: true,
    access: { restricted: true, allow: ["combo-a"] },
  });
  const restricted = { access: { restricted: true, allow: ["Combo-A"] } };
  assert.equal(nextAccess(restricted, { type: "add", entry: "combo-a" }).ok, false);
  assert.deepEqual(nextAccess(restricted, { type: "remove", entry: "Combo-A" }).access, {
    restricted: true,
    allow: [],
  });
  // Matikan batas mempertahankan daftar (perilaku KeyAccessControls legacy).
  assert.deepEqual(nextAccess(restricted, { type: "unrestrict" }).access, {
    restricted: false,
    allow: ["Combo-A"],
  });
  assert.equal(nextAccess(open, { type: "add", entry: " " }).ok, false);
});

test("replaceKey mengganti di tempat tanpa mengubah urutan", () => {
  const keys = [{ id: "1", name: "A" }, { id: "2", name: "B", isActive: true }];
  const next = replaceKey(keys, { id: "2", isActive: false });
  assert.deepEqual(next.map((k) => k.id), ["1", "2"]);
  assert.equal(next[1].isActive, false);
  assert.equal(next[1].name, "B");
  assert.equal(replaceKey(keys, null), keys);
});

test("overview usage: empat angka + sub cached/biaya", () => {
  const cards = overview({
    totalRequests: 12,
    totalPromptTokens: 1000,
    totalCachedTokens: 250,
    totalCompletionTokens: 500,
    totalCost: 0.123,
  });
  assert.deepEqual(cards.map((c) => c.id), ["requests", "in", "out", "cost"]);
  assert.match(cards[1].sub, /250 cached/);
  assert.equal(cards[3].value, "~$0.12");
  assert.equal(isEmptyUsage({ totalRequests: 0 }), true);
  assert.equal(isEmptyUsage(null), true);
});

test("topRows urut request terbanyak + chartBars aman saat kosong", () => {
  const rows = topRows(
    {
      a: { rawModel: "m-a", provider: "p1", requests: 2, promptTokens: 10, completionTokens: 5, cost: 0.01 },
      b: { rawModel: "m-b", provider: "p2", requests: 9, promptTokens: 1, completionTokens: 1, cost: 0.02 },
    },
    modelName
  );
  assert.deepEqual(rows.map((r) => r.name), ["m-b · p2", "m-a · p1"]);
  assert.deepEqual(chartBars([]), []);
  assert.deepEqual(chartBars([{ label: "x", tokens: 0, requests: 0 }])[0].heightPct, 0);
  assert.equal(chartBars([{ label: "x", tokens: 50 }, { label: "y", tokens: 100 }])[1].heightPct, 100);
});

test("routing: baris konfigurasi, hitungan tangga, urutan power, ringkasan keputusan", () => {
  const rows = configRows({
    routingPreset: "smart",
    lightMax: 30,
    heavyMin: 70,
    shadowMode: true,
    perRequestBudgetMicroUsd: 100000,
    monthlyBudgetMicroUsd: 5000000,
    judgeEnabled: true,
    smartStrategy: "smart-ladder",
  });
  assert.equal(rows.find((r) => r.label === "Anggaran per permintaan").value, "$0.10");
  assert.equal(rows.find((r) => r.label === "Shadow mode").value, "Nyala");
  const ladder = [
    { modelStr: "p/berat", power: 9, tier: "heavy" },
    { modelStr: "p/ringan", power: 2, tier: "light" },
    { modelStr: "p/sedang", power: 6, tier: "medium" },
  ];
  assert.deepEqual(ladderCounts(ladder), { total: 3, light: 1, medium: 1, heavy: 1 });
  assert.deepEqual(sortedLadder(ladder).map((e) => e.power), [2, 6, 9]);
  const summary = decisionSummary({
    id: 7,
    createdAt: "2026-12-02T08:00:00.000Z",
    score: 42,
    tier: "medium",
    chosenModel: "p/sedang",
    mode: "shadow",
    actualModel: "p/berat",
    shadowDiffers: true,
    outcome: "success",
  });
  assert.match(summary, /#7/);
  assert.match(summary, /Menengah/);
  assert.match(summary, /berbeda/);
});

test("nav: Usage + Routing + Providers pindah ke v2", () => {
  const all = NAV.flatMap((g) => g.items);
  const usage = all.find((i) => i.label === "Penggunaan");
  const routing = all.find((i) => i.label === "Routing");
  const providers = all.find((i) => i.label === "Penyedia");
  assert.equal(usage.href, "/v2/usage/");
  assert.equal(usage.badge, "v2");
  assert.equal(routing.href, "/v2/routing/");
  assert.equal(routing.badge, "v2");
  assert.equal(providers.href, "/v2/providers/");
  assert.equal(providers.badge, "v2");
  assert.equal(isActive(usage, "/v2/usage/"), true);
  assert.equal(isActive(routing, "/v2/routing/"), true);
  assert.equal(isActive(usage, "/v2/routing/"), false);
});
