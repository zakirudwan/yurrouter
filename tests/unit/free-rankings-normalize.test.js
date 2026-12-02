// Audit D4 — join free-rankings harus menormalisasi provider/alias:
// katalog bisa menyimpan alias ("ag"), rollup/masking/kuota id kanonis
// ("antigravity"). Tanpa normalisasi model yang sama pecah dua entri dan
// data kesehatan tidak bertemu katalog/masking/kuota.
import { describe, expect, it } from "vitest";

import { buildFreeRankings, normalizeFreeRankingKey } from "@/lib/yur/freeRankings.js";

describe("normalizeFreeRankingKey (audit D4)", () => {
  it("alias provider menjadi id kanonis", () => {
    expect(normalizeFreeRankingKey("ag", "gemini-x")).toBe("antigravity/gemini-x");
    expect(normalizeFreeRankingKey("antigravity", "gemini-x")).toBe("antigravity/gemini-x");
  });

  it("provider tak dikenal dan model dipertahankan apa adanya", () => {
    expect(normalizeFreeRankingKey("provider-asing", "Model/A")).toBe("provider-asing/Model/A");
  });
});

describe("buildFreeRankings join alias vs kanonis (audit D4)", () => {
  it("katalog alias bertemu rollup+masking+kuota kanonis dalam satu entri", () => {
    const nowMs = Date.now();
    const bucketHour = Math.floor(nowMs / 3600000);
    const out = buildFreeRankings({
      rows: [{
        provider: "antigravity", model: "gemini-x", source: "traffic",
        bucketHour, requests: 100, successes: 95, failures: 5,
        latencySumMs: 50000, latencyCount: 100, latLt1000: 100,
      }],
      catalog: [{
        provider: "ag", modelId: "gemini-x", status: "active",
        displayName: "Gemini X", tpmLimit: 1000,
      }],
      maskingRows: [{ provider: "antigravity", model: "gemini-x", verdict: "asli" }],
      quotaStates: [{ provider: "antigravity", modelId: "gemini-x", tpmUsed: 100 }],
      reservedMap: new Map([["ag/gemini-x", 100]]),
      freeProviders: new Set(["antigravity"]),
      nowMs,
      range: "24h",
    });
    expect(out.rankings).toHaveLength(1);
    const item = out.rankings[0];
    expect(item.provider).toBe("antigravity");
    expect(item.inCatalog).toBe(true);
    expect(item.displayName).toBe("Gemini X");
    expect(item.requests).toBeGreaterThan(90);
    expect(item.authenticityVerdict).toBe("asli");
    // Kuota: limit tpm 1000, terpakai 100, reservasi (kunci alias) 100.
    expect(item.quotaHeadroom).toBeCloseTo(0.8);
  });

  it("model berdata provider gratis alias tidak dobel dengan entri katalog", () => {
    const nowMs = Date.now();
    const out = buildFreeRankings({
      rows: [{
        provider: "ag", model: "gemini-y", source: "traffic",
        bucketHour: Math.floor(nowMs / 3600000), requests: 10, successes: 10, failures: 0,
      }],
      catalog: [{ provider: "antigravity", modelId: "gemini-y", status: "active" }],
      maskingRows: [],
      quotaStates: [],
      reservedMap: new Map(),
      freeProviders: new Set(["antigravity"]),
      nowMs,
      range: "24h",
    });
    expect(out.rankings).toHaveLength(1);
    expect(out.rankings[0].provider).toBe("antigravity");
    expect(out.rankings[0].inCatalog).toBe(true);
  });
});
