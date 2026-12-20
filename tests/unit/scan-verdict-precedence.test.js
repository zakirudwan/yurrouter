// Scan3 precedence: verdict lemah tidak menimpa vonis kuat.
// asli≈palsu > curiga > lolos-ringan > belum-terverifikasi.
// curiga tidak menimpa asli/palsu; lolos-ringan hanya mengisi
// kosong/lolos-ringan; verdict asing + skor invalid ditolak.
import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "scan-precedence-"));
const load = () => import("../../src/lib/db/repos/yurRepo.js");
let n = 0;
const fresh = () => `m${++n}`;

describe("upsertMaskingStatus precedence", () => {
  it("matriks transisi 5x5 + kosong", async () => {
    const { upsertMaskingStatus } = await load();
    // [existing, incoming, expected]
    const cases = [
      [null, "asli", "asli"], [null, "palsu", "palsu"],
      [null, "curiga", "curiga"], [null, "lolos-ringan", "lolos-ringan"],
      [null, "belum-terverifikasi", null],
      ["asli", "asli", "asli"], ["asli", "palsu", "palsu"],
      ["asli", "curiga", "asli"], ["asli", "lolos-ringan", "asli"],
      ["asli", "belum-terverifikasi", "asli"],
      ["palsu", "asli", "asli"], ["palsu", "palsu", "palsu"],
      ["palsu", "curiga", "palsu"], ["palsu", "lolos-ringan", "palsu"],
      ["palsu", "belum-terverifikasi", "palsu"],
      ["curiga", "asli", "asli"], ["curiga", "palsu", "palsu"],
      ["curiga", "curiga", "curiga"], ["curiga", "lolos-ringan", "curiga"],
      ["curiga", "belum-terverifikasi", "curiga"],
      ["lolos-ringan", "asli", "asli"], ["lolos-ringan", "palsu", "palsu"],
      ["lolos-ringan", "curiga", "curiga"],
      ["lolos-ringan", "lolos-ringan", "lolos-ringan"],
      ["lolos-ringan", "belum-terverifikasi", "lolos-ringan"],
    ];
    for (const [existing, incoming, expected] of cases) {
      const model = fresh();
      if (existing) await upsertMaskingStatus({ provider: "p", model, verdict: existing, score: 90 });
      const row = await upsertMaskingStatus({ provider: "p", model, verdict: incoming, score: 80 });
      expect(row?.verdict ?? null, `${existing} -> ${incoming}`).toBe(expected);
      if (expected === "palsu") expect(row.quarantined).toBe(1);
      if (expected && expected !== "palsu") expect(row.quarantined).toBe(0);
    }
  });

  it("verdict asing ditolak, baris lama utuh", async () => {
    const { upsertMaskingStatus } = await load();
    const model = fresh();
    await upsertMaskingStatus({ provider: "p", model, verdict: "asli", score: 95 });
    for (const bad of ["ASLI", "unknown", "", null, undefined, 42]) {
      const row = await upsertMaskingStatus({ provider: "p", model, verdict: bad, score: 10 });
      expect(row.verdict).toBe("asli");
      expect(row.score).toBe(95);
    }
    const m2 = fresh();
    expect(await upsertMaskingStatus({ provider: "p", model: m2, verdict: "asing", score: 10 })).toBeNull();
  });

  it("skor invalid ditolak; positif wajib skor 0-100", async () => {
    const { upsertMaskingStatus } = await load();
    for (const score of [null, undefined, NaN, Infinity, -1, 101, "90"]) {
      const model = fresh();
      expect(await upsertMaskingStatus({ provider: "p", model, verdict: "asli", score })).toBeNull();
      expect(await upsertMaskingStatus({ provider: "p", model, verdict: "lolos-ringan", score })).toBeNull();
    }
    for (const score of [NaN, Infinity, -5, 200, "x"]) {
      const model = fresh();
      expect(await upsertMaskingStatus({ provider: "p", model, verdict: "curiga", score })).toBeNull();
      expect(await upsertMaskingStatus({ provider: "p", model, verdict: "palsu", score })).toBeNull();
    }
    // positif wajib >=80 (aggregateVerdict tidak pernah di bawah itu)
    for (const score of [0, 79, 79.9]) {
      const model = fresh();
      expect(await upsertMaskingStatus({ provider: "p", model, verdict: "asli", score })).toBeNull();
      expect(await upsertMaskingStatus({ provider: "p", model, verdict: "lolos-ringan", score })).toBeNull();
    }
    const m = fresh();
    expect((await upsertMaskingStatus({ provider: "p", model: m, verdict: "asli", score: 80 })).verdict).toBe("asli");
    const m2 = fresh();
    expect((await upsertMaskingStatus({ provider: "p", model: m2, verdict: "palsu", score: null })).verdict).toBe("palsu");
  });

  it("legacy belum/asing ditimpa lolos-ringan; q=1 tidak dibersihkan verdict lemah", async () => {
    const { upsertMaskingStatus } = await load();
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const db = await getAdapter();
    const seed = (model, verdict, quarantined) => db.run(
      `INSERT INTO yurMaskingStatus(provider, model, verdict, score, lastScanAt, quarantined) VALUES('p', ?, ?, 90, '2026-01-01', ?)`,
      [model, verdict, quarantined]);
    for (const legacy of ["belum-terverifikasi", "asing", "ASLI", ""]) {
      const model = fresh(); seed(model, legacy, 0);
      const row = await upsertMaskingStatus({ provider: "p", model, verdict: "lolos-ringan", score: 85 });
      expect(row.verdict, `legacy ${legacy}`).toBe("lolos-ringan");
    }
    for (const weak of ["curiga", "lolos-ringan"]) {
      const model = fresh(); seed(model, "asing", 1);
      const row = await upsertMaskingStatus({ provider: "p", model, verdict: weak, score: 85 });
      expect(row.verdict, `q1 vs ${weak}`).toBe("asing");
      expect(row.quarantined).toBe(1);
    }
    // provider/model invalid ditolak tanpa throw
    for (const bad of [{ provider: "", model: "x" }, { provider: "p", model: "" },
      { provider: null, model: "x" }, { provider: "p", model: 123 }, { provider: {}, model: "x" },
      { provider: " ", model: "x" }, { provider: " p", model: "x" },
      { provider: "p", model: "x " }, { provider: "p", model: " x" }]) {
      expect(await upsertMaskingStatus({ ...bad, verdict: "asli", score: 90 })).toBeNull();
    }
    expect(await upsertMaskingStatus()).toBeNull();
    expect(await upsertMaskingStatus(null)).toBeNull();
  });
});
