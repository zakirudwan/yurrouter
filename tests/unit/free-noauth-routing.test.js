/**
 * Provider free no-auth LLM (opencode, devin-cli, pollinations) di
 * tangga routing, semesta wildcard combo, dan /v1/models.
 *
 * Bug: ketiganya hanya melihat koneksi tersimpan aktif, jadi provider
 * tanpa baris koneksi tidak pernah jadi kandidat auto/smart, tidak
 * cocok wildcard combo, dan (saat belum ada koneksi aktif) /v1/models
 * jatuh ke daftar statis SEMUA provider termasuk yang hidden.
 *
 * Run: cd tests && npx vitest run free-noauth-routing.test.js
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  connections: [],
  catalog: [],
}));

vi.mock("@/lib/db/index.js", () => ({
  listFreeCatalogEntries: vi.fn(async () => state.catalog),
  getProviderConnections: vi.fn(async () => state.connections),
  getProviderNodes: vi.fn(async () => []),
  getModelHealthMapSync: vi.fn(() => new Map()),
  getMaskingStatusMapSync: vi.fn(() => new Map()),
  getModelHealth: vi.fn(async () => null),
  upsertModelHealth: vi.fn(async () => {}),
  findActiveNotification: vi.fn(async () => null),
  createNotification: vi.fn(async () => {}),
  resolveNotifications: vi.fn(async () => {}),
  getSettings: vi.fn(async () => ({})),
  yurKv: { get: vi.fn(async () => null), set: vi.fn(async () => {}) },
}));

vi.mock("@/lib/db/repos/pricingRepo.js", () => ({
  getPricing: vi.fn(async () => ({})),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: vi.fn(async () => state.connections),
  getCombos: vi.fn(async () => []),
  getComboByName: vi.fn(async () => null),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
  getProviderNodes: vi.fn(async () => []),
}));

vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => ({})),
}));

const { loadLadderEntries } = await import("@/lib/yur/ladder.js");
const { listLiveProviderModels, resolveWildcard, invalidateWildcardCache } =
  await import("@/sse/services/comboSteps.js");
const { buildModelsList } = await import("../../src/app/api/v1/models/route.js");

const CONFIG = { powerOverrides: {}, powerOverridesAuto: {}, ladderExtra: [] };

beforeEach(() => {
  state.connections = [];
  state.catalog = [];
  invalidateWildcardCache();
});

describe("loadLadderEntries — free no-auth tanpa koneksi", () => {
  it("model statis opencode/devin-cli/pollinations masuk tangga", async () => {
    const entries = await loadLadderEntries(CONFIG);
    const byProvider = (id) => entries.filter((e) => e.provider === id);
    expect(byProvider("opencode").length).toBeGreaterThan(0);
    expect(byProvider("devin-cli").length).toBeGreaterThan(0);
    expect(byProvider("pollinations").length).toBeGreaterThan(0);
    expect(entries.map((e) => e.modelStr)).toContain("opencode/muse-spark-1.3-contributor-free");
    expect(entries.map((e) => e.modelStr)).toContain("devin-cli/swe-1.6");
    expect(entries.map((e) => e.modelStr)).toContain("pollinations/openai");
    // Model non-LLM + provider hidden/lokal tidak ikut.
    expect(entries.map((e) => e.modelStr)).not.toContain("opencode/jev-1.13-free");
    expect(byProvider("mimo-free")).toHaveLength(0);
    expect(byProvider("lm-studio")).toHaveLength(0);
    for (const e of byProvider("opencode")) {
      expect(e.source).toBe("free-noauth");
      expect(e.power).toBeGreaterThanOrEqual(1);
      expect(e.power).toBeLessThanOrEqual(10);
    }
  });

  it("entri katalog free provider no-auth lolos walau tanpa koneksi, tanpa duplikat statis", async () => {
    state.catalog = [{
      provider: "oc", modelId: "muse-spark-1.3-contributor-free",
      status: "active", routable: 1, power: 9, capabilities: ["chat"],
    }];
    const entries = await loadLadderEntries(CONFIG);
    const matches = entries.filter(
      (e) => e.model === "muse-spark-1.3-contributor-free"
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].source).toBe("catalog");
    expect(matches[0].power).toBe(9);
  });

  it("provider yang semua koneksinya nonaktif tidak masuk tangga", async () => {
    state.connections = [{ provider: "opencode", isActive: false }];
    const entries = await loadLadderEntries(CONFIG);
    expect(entries.filter((e) => e.provider === "opencode")).toHaveLength(0);
    expect(entries.filter((e) => e.provider === "pollinations").length).toBeGreaterThan(0);
  });

  it("power override pemilik menang atas label/heuristik", async () => {
    const entries = await loadLadderEntries({
      ...CONFIG,
      powerOverrides: { "pollinations/openai": 2 },
    });
    const entry = entries.find((e) => e.modelStr === "pollinations/openai");
    expect(entry.power).toBe(2);
    expect(entry.source).toBe("override");
  });
});

describe("wildcard combo — semesta free no-auth", () => {
  it("listLiveProviderModels memuat model statis ketiga provider tanpa koneksi", async () => {
    const models = await listLiveProviderModels();
    expect(models).toContain("opencode/muse-spark-1.3-contributor-free");
    expect(models).toContain("devin-cli/swe-1.6");
    expect(models).toContain("pollinations/openai");
    expect(models).not.toContain("opencode/jev-1.13-free");
  });

  it("pola oc/* dan opencode/* cocok; deactivated tersingkir", async () => {
    const byAlias = await resolveWildcard("oc/*");
    expect(byAlias.total).toBeGreaterThan(0);
    expect(byAlias.matches.every((m) => m.startsWith("opencode/"))).toBe(true);

    state.connections = [{ provider: "opencode", isActive: false }];
    invalidateWildcardCache();
    const afterDeactivate = await resolveWildcard("oc/*");
    expect(afterDeactivate.total).toBe(0);
    const models = await listLiveProviderModels();
    expect(models.some((m) => m.startsWith("pollinations/"))).toBe(true);
  });
});

describe("/v1/models — free no-auth", () => {
  it("tanpa koneksi aktif: hanya free no-auth (+combo/custom), bukan semua provider", async () => {
    const models = await buildModelsList(["llm"]);
    const ids = models.map((m) => m.id);
    expect(ids).toContain("oc/muse-spark-1.3-contributor-free");
    expect(ids).toContain("dv/swe-1.6");
    expect(ids).toContain("pol/openai");
    // Hidden mimo-free tidak bocor; provider berbayar tanpa koneksi tidak tampil.
    expect(ids.some((id) => id.startsWith("mmf/"))).toBe(false);
    expect(ids.some((id) => id.startsWith("openai/"))).toBe(false);
    expect(ids.length).toBeLessThan(200);
  });

  it("provider no-auth yang semua koneksinya nonaktif tidak dimunculkan virtual", async () => {
    state.connections = [
      { provider: "opencode", isActive: false },
      { provider: "antigravity", isActive: true, providerSpecificData: {} },
    ];
    const models = await buildModelsList(["llm"]);
    const ids = models.map((m) => m.id);
    expect(ids.some((id) => id.startsWith("oc/"))).toBe(false);
    expect(ids).toContain("pol/openai");
  });
});
