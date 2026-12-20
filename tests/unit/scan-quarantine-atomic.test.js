// Scan2/4 D: karantina atomik + enforcement palsu/curiga.
// Break yang ditangkap: masking/katalog/audit terpisah (satu sukses
// satu gagal = gerbang setengah terbuka); onboarding lepas katalog
// walau masking asli ditolak; tier semua palsu fail-open; quotaShared
// melayani model palsu; quarantined legacy "1"/true lolos.
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "scan-atomic-"));
const yurRepo = await import("../../src/lib/db/repos/yurRepo.js");
const freePoolRepo = await import("../../src/lib/db/repos/freePoolRepo.js");
const { buildTierGroups } = await import("../../src/lib/yur/ladder.js");
const { resolveQuotaSharedMembers } = await import("../../src/lib/yur/quotaPool.js");
const { isMaskingBlocked } = await import("../../src/lib/yur/modelHealth.js");

let n = 0;
const fresh = () => `m${++n}`;

async function seedCatalog(provider, modelId, status = "quarantine") {
  return freePoolRepo.upsertFreeCatalogEntry({
    provider, modelId, displayName: modelId, source: "test", status,
    capabilities: ["chat"], power: 5, routable: status === "active" ? 1 : 0,
  });
}

describe("applyScanVerdictAtomic", () => {
  it("asli onboarding: masking + katalog + audit satu transaksi", async () => {
    const model = fresh();
    await seedCatalog("prov", model, "quarantine");
    const out = await yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, verdict: "asli", score: 92, catalogRelease: true,
      audit: { provider: "prov", model, kind: "masking-full", verdict: "asli", score: 92, tests: [], latencyMs: 5 },
    });
    expect(out.maskingApplied).toBe(true);
    expect(out.catalogReleased).toBe(true);
    expect(out.audit?.kind).toBe("masking-full");
    const entry = await freePoolRepo.getFreeCatalogEntry("prov", model);
    expect(entry.status).toBe("active");
    expect(entry.routable).toBe(1);
    expect((await yurRepo.getMaskingStatus("prov", model)).verdict).toBe("asli");
  });

  it("masking asli ditolak (skor invalid) -> katalog TIDAK lepas", async () => {
    const model = fresh();
    await seedCatalog("prov", model, "quarantine");
    const out = await yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, verdict: "asli", score: 10, catalogRelease: true,
      audit: { provider: "prov", model, kind: "masking-full", verdict: "asli", score: 10, tests: [] },
    });
    expect(out.maskingApplied).toBe(false);
    expect(out.catalogReleased).toBe(false);
    expect((await freePoolRepo.getFreeCatalogEntry("prov", model)).status).toBe("quarantine");
  });

  it("curiga/palsu tidak melepas katalog; palsu mengkarantina masking", async () => {
    const model = fresh();
    await seedCatalog("prov", model, "quarantine");
    const out = await yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, verdict: "palsu", score: 20, catalogRelease: true,
      audit: { provider: "prov", model, kind: "masking-full", verdict: "palsu", score: 20, tests: [] },
    });
    expect(out.catalogReleased).toBe(false);
    const row = await yurRepo.getMaskingStatus("prov", model);
    expect(row.verdict).toBe("palsu");
    expect(row.quarantined).toBe(1);
    expect((await freePoolRepo.getFreeCatalogEntry("prov", model)).status).toBe("quarantine");
  });

  it("audit gagal -> rollback masking + katalog", async () => {
    const model = fresh();
    await seedCatalog("prov", model, "quarantine");
    const circular = {};
    circular.self = circular;
    await expect(yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, verdict: "asli", score: 95, catalogRelease: true,
      audit: { provider: "prov", model, kind: "masking-full", verdict: "asli", score: 95, tests: circular },
    })).rejects.toThrow();
    expect(await yurRepo.getMaskingStatus("prov", model)).toBeNull();
    expect((await freePoolRepo.getFreeCatalogEntry("prov", model)).status).toBe("quarantine");
    expect(await yurRepo.getLatestScanResult("prov", model)).toBeNull();
  });

  it("lepas manual membuka dua gerbang + audit; audit gagal rollback dua-duanya", async () => {
    const model = fresh();
    await seedCatalog("prov", model, "quarantine");
    await yurRepo.upsertMaskingStatus({ provider: "prov", model, verdict: "palsu", score: 10 });
    const circular = {};
    circular.self = circular;
    await expect(yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, manualRelease: true,
      audit: { provider: "prov", model, kind: "quarantine-release", verdict: "released-owner", tests: circular },
    })).rejects.toThrow();
    expect((await freePoolRepo.getFreeCatalogEntry("prov", model)).status).toBe("quarantine");
    expect((await yurRepo.getMaskingStatus("prov", model)).quarantined).toBe(1);

    const out = await yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, manualRelease: true,
      audit: { provider: "prov", model, kind: "quarantine-release", verdict: "released-owner", tests: [] },
    });
    expect(out.released).toBe(true);
    expect((await freePoolRepo.getFreeCatalogEntry("prov", model)).status).toBe("active");
    const row = await yurRepo.getMaskingStatus("prov", model);
    expect(row.quarantined).toBe(0);
    expect(isMaskingBlocked("prov", model, new Map([[`prov/${model}`, row]]))).toBe(false);
    // Gerbang sudah terbuka: lepas lagi = no-op tanpa audit baru.
    const again = await yurRepo.applyScanVerdictAtomic({
      provider: "prov", model, manualRelease: true,
      audit: { provider: "prov", model, kind: "quarantine-release", verdict: "released-owner", tests: [] },
    });
    expect(again.released).toBe(false);
  });

  it("quarantined legacy \"1\"/true tetap memblokir", () => {
    for (const q of [1, "1", true]) {
      const map = new Map([["p/m", { verdict: "asli", quarantined: q }]]);
      expect(isMaskingBlocked("p", "m", map), String(q)).toBe(true);
    }
    const map = new Map([["p/m", { verdict: "asli", quarantined: 0 }]]);
    expect(isMaskingBlocked("p", "m", map)).toBe(false);
  });
});

describe("enforcement ladder + quotaShared", () => {
  const entry = (model, power = 3) => ({
    provider: "prov", providerCanon: "prov", model, modelStr: `prov/${model}`,
    power, tier: "light", capabilities: ["chat"], contextWindow: null,
    costIn: 0, costOut: 0, priceKnown: true, source: "catalog",
  });

  it("tier semua palsu = kosong (nol fail-open), palsu tercatat skipped", async () => {
    const masking = new Map([
      ["prov/a", { verdict: "palsu", quarantined: 1 }],
      ["prov/b", { verdict: "asli", quarantined: "1" }],
    ]);
    const out = await buildTierGroups({
      startTier: "light", config: {}, entries: [entry("a"), entry("b")],
      healthMap: new Map(), maskingMap: masking,
    });
    expect(out.total).toBe(0);
    expect(out.groups).toEqual([]);
    expect(out.skippedMasking.sort()).toEqual(["prov/a", "prov/b"]);
  });

  it("curiga turun prioritas di belakang yang bersih + ditandai", async () => {
    const masking = new Map([["prov/sus", { verdict: "curiga", quarantined: 0 }]]);
    const out = await buildTierGroups({
      startTier: "light", config: {},
      entries: [entry("sus"), entry("clean")],
      healthMap: new Map(), maskingMap: masking,
    });
    expect(out.groups[0].models).toEqual(["prov/clean", "prov/sus"]);
    expect(out.suspectMasking).toEqual(["prov/sus"]);
  });

  it("quotaShared membuang anggota palsu/quarantined", async () => {
    const good = fresh();
    const bad = fresh();
    await seedCatalog("qprov", good, "active");
    await seedCatalog("qprov", bad, "active");
    await yurRepo.upsertMaskingStatus({ provider: "qprov", model: bad, verdict: "palsu", score: 5 });
    const members = await resolveQuotaSharedMembers("qprov");
    expect(members).toContain(`qprov/${good}`);
    expect(members).not.toContain(`qprov/${bad}`);
  });
});

describe("sampling ikut lock kanonik", () => {
  it("probe gagal = audit tercatat, masking tidak ditulis, slot lepas", { timeout: 30000 }, async () => {
    const { runSamplingProbe } = await import("../../src/lib/yur/sampling.js");
    const model = fresh();
    const out = await runSamplingProbe({ provider: "prov-sampling", model });
    expect(out.kind).toBe("sampling-probe");
    expect(out.verdict).toBe("belum-terverifikasi");
    expect(await yurRepo.getMaskingStatus("prov-sampling", model)).toBeNull();
    const again = await runSamplingProbe({ provider: "prov-sampling", model });
    expect(again.skipped).toBeUndefined();
  });
});
