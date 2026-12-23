/**
 * Provider free no-auth LLM (opencode, devin-cli, pollinations, kilo-gateway) di
 * permukaan statistik: helper server freeNoAuth.js, universe
 * free-rankings, dan Radar.
 *
 * Bug: permukaan yang hanya melihat baris koneksi / katalog free /
 * rollup menghilangkan ketiga provider ini walau backend menyediakan
 * koneksi virtual noauth dan pemilih dashboard sudah memunculkannya.
 *
 * Run: cd tests && npx vitest run free-noauth-surfaces.test.js
 */
import { describe, expect, it } from "vitest";
import {
  listFreeNoAuthLlmProviders,
  freeNoAuthLlmProviderIds,
  withFreeNoAuthProviders,
  deactivatedProviderIds,
} from "@/lib/yur/freeNoAuth.js";
import { buildFreeRankings } from "@/lib/yur/freeRankings.js";
import { buildRadarData } from "@/lib/yur/radar.js";

describe("listFreeNoAuthLlmProviders — registry asli", () => {
  it("tanpa koneksi: tepat opencode, devin-cli, pollinations, kilo-gateway + model LLM statis", () => {
    const providers = listFreeNoAuthLlmProviders({ allConnections: [] });
    expect(providers.map((p) => p.id).sort()).toEqual(["devin-cli", "kilo-gateway", "opencode", "pollinations"]);
    for (const p of providers) {
      expect(p.models.length, p.id).toBeGreaterThan(0);
      for (const m of p.models) {
        expect(!m.kind || m.kind === "llm", `${p.id}/${m.id}`).toBe(true);
      }
    }
    const opencode = providers.find((p) => p.id === "opencode");
    expect(opencode.models.map((m) => m.id)).toContain("big-pickle"); // drift b6bcc111
    // jev systemone bukan LLM chat.
    expect(opencode.models.map((m) => m.id)).not.toContain("jev-1.13-free");
  });

  it("hidden (mimo-free), media/search no-auth, lokal no-auth tidak ikut", () => {
    const ids = freeNoAuthLlmProviderIds({ allConnections: [] });
    expect(ids.has("mimo-free")).toBe(false);
    expect(ids.has("searxng")).toBe(false);
    expect(ids.has("edge-tts")).toBe(false);
    expect(ids.has("lm-studio")).toBe(false);
  });

  it("provider yang semua koneksinya nonaktif tersingkir; yang punya koneksi aktif tetap", () => {
    const ids = freeNoAuthLlmProviderIds({
      allConnections: [
        { provider: "opencode", isActive: false },
        { provider: "pollinations", isActive: false },
        { provider: "pollinations", isActive: true },
      ],
    });
    expect(ids.has("opencode")).toBe(false);
    expect(ids.has("pollinations")).toBe(true);
    expect(ids.has("devin-cli")).toBe(true);
  });

  it("kriteria kategori free + noAuth + llm + model statis (registry suntikan)", () => {
    const registry = [
      { id: "a", category: "free", noAuth: true, models: [{ id: "m1" }] },
      { id: "b", category: "apikey", noAuth: true, models: [{ id: "m1" }] },
      { id: "c", category: "free", noAuth: false, models: [{ id: "m1" }] },
      { id: "d", category: "free", noAuth: true, hidden: true, models: [{ id: "m1" }] },
      { id: "e", category: "free", noAuth: true, serviceKinds: ["tts"], models: [{ id: "m1" }] },
      { id: "f", category: "free", noAuth: true, models: [] },
      { id: "g", category: "free", noAuth: true, models: [{ id: "img", kind: "image" }] },
    ];
    expect(listFreeNoAuthLlmProviders({ registry }).map((p) => p.id)).toEqual(["a"]);
  });

  it("withFreeNoAuthProviders menggabung tanpa mengubah input", () => {
    const live = new Set(["antigravity"]);
    const merged = withFreeNoAuthProviders(live, [{ provider: "opencode", isActive: false }]);
    expect([...merged].sort()).toEqual(["antigravity", "devin-cli", "kilo-gateway", "pollinations"]);
    expect([...live]).toEqual(["antigravity"]);
  });

  it("deactivatedProviderIds: tanpa koneksi bukan deactivated", () => {
    expect([...deactivatedProviderIds([])]).toEqual([]);
    expect([...deactivatedProviderIds([{ provider: "x", isActive: false }])]).toEqual(["x"]);
    expect([...deactivatedProviderIds([
      { provider: "x", isActive: false },
      { provider: "x" },
    ])]).toEqual([]);
  });
});

describe("buildFreeRankings — seed model statis free no-auth", () => {
  const base = {
    rows: [], catalog: [], maskingRows: [], quotaStates: [],
    reservedMap: new Map(), freeProviders: new Set(),
    nowMs: Date.now(), range: "24h",
  };

  it("model no-auth terdaftar walau data kosong (belum cukup, bukan hilang)", () => {
    const out = buildFreeRankings({
      ...base,
      noAuthModels: [
        { provider: "opencode", model: "muse-spark-1.3-contributor-free", displayName: "Muse Spark 1.3" },
        { provider: "pollinations", model: "openai", displayName: "OpenAI (Pollinations)" },
      ],
    });
    expect(out.rankings).toHaveLength(2);
    for (const item of out.rankings) {
      expect(item.ranked).toBe(false);
      expect(item.requests).toBe(0);
      expect(item.inCatalog).toBe(false);
    }
    expect(out.rankings.find((r) => r.provider === "opencode").displayName).toBe("Muse Spark 1.3");
    expect(out.summary.total).toBe(2);
  });

  it("seed no-auth tidak menduplikat entri katalog model yang sama", () => {
    const out = buildFreeRankings({
      ...base,
      catalog: [{ provider: "oc", modelId: "muse-spark-1.3-contributor-free", status: "active", displayName: "Dari Katalog" }],
      noAuthModels: [
        { provider: "opencode", model: "muse-spark-1.3-contributor-free", displayName: "Statis" },
      ],
    });
    expect(out.rankings).toHaveLength(1);
    expect(out.rankings[0].inCatalog).toBe(true);
    expect(out.rankings[0].displayName).toBe("Dari Katalog");
  });

  it("tanpa noAuthModels perilaku lama (universe kosong)", () => {
    const out = buildFreeRankings({ ...base });
    expect(out.rankings).toHaveLength(0);
  });
});

describe("buildRadarData — provider free no-auth terdaftar", () => {
  it("connectedProviders + setup memasukkan no-auth walau tanpa koneksi", () => {
    const out = buildRadarData({
      combos: [], presets: [], rankings: [], connections: [],
      noAuthProviders: ["opencode", "devin-cli", "pollinations"],
      scanResults: [], catalog: [], ladderCount: 3,
    });
    expect(out.intel.connectedProviders).toEqual(["devin-cli", "opencode", "pollinations"]);
    expect(out.intel.connectedCount).toBe(3);
    const step = out.setup.steps.find((s) => s.id === "provider");
    expect(step.done).toBe(true);
  });

  it("no-auth tidak menduplikat provider yang sudah terhubung", () => {
    const out = buildRadarData({
      combos: [], presets: [], rankings: [],
      connections: [{ provider: "opencode", isActive: true }],
      noAuthProviders: ["opencode", "pollinations"],
      scanResults: [], catalog: [], ladderCount: 0,
    });
    expect(out.intel.connectedProviders).toEqual(["opencode", "pollinations"]);
  });

  it("tanpa noAuthProviders perilaku lama", () => {
    const out = buildRadarData({
      combos: [], presets: [], rankings: [], connections: [],
      scanResults: [], catalog: [], ladderCount: 0,
    });
    expect(out.intel.connectedProviders).toEqual([]);
    expect(out.setup.steps.find((s) => s.id === "provider").done).toBe(false);
  });
});
