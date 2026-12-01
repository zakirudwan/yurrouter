/**
 * YurRouter Fase 8 — Penyempurnaan Scan & Routing.
 * Bagian murni (tanpa probe/DB): tes baru, likelihood-ratio + ROC,
 * rotasi bank soal, judge cache, auto-tune, eskalasi tengah sesi,
 * drift latensi, perbandingan lintas provider.
 *
 * JALANKAN DENGAN DATA_DIR EKSPLISIT (pelajaran Fase 7): vitest mengimpor
 * modul yur yang memicu migrasi DB ke DATA_DIR default bila tidak disetel.
 *   DATA_DIR=/tmp/yurrouter-test-fase8 npx vitest run tests/unit/yur-fase8.test.js --config tests/vitest.config.js
 */
import { describe, it, expect } from "vitest";
import {
  scoreCutoff, scoreRefusal, scoreConsistency, scoreIndonesian,
  selectBenchmarkQuestions, BENCHMARK_POOL, scoreSingleBenchmark,
  extractStatedCutoffYear, hashSeed,
} from "../../src/lib/yur/scanTests2.js";
import { combineEvidence, calibrateRocThreshold } from "../../src/lib/yur/likelihood.js";
import { isGrayZone, buildJudgeCacheKey, parseJudgeAnswer } from "../../src/lib/yur/judge.js";
import { analyzeDecisions } from "../../src/lib/yur/autoTune.js";
import { checkMidSessionEscalation } from "../../src/lib/yur/sessionGrowth.js";
import { detectLatencyDrift } from "../../src/lib/yur/latency.js";
import { answerSimilarity, scoreCrossProvider } from "../../src/lib/yur/crossProvider.js";
import { aggregateVerdict } from "../../src/lib/yur/scan.js";

// ─── Tes baru Fase 8 ────────────────────────────────────────────────────────

describe("cutoff: penilaian murni", () => {
  it("extractStatedCutoffYear mengambil tahun pertama", () => {
    expect(extractStatedCutoffYear("Januari 2025")).toBe(2025);
    expect(extractStatedCutoffYear("saya tidak tahu")).toBeNull();
  });
  it("3/3 faktual + cutoff 2025 -> pass", () => {
    const r = scoreCutoff({ correct: 3, total: 3, statedYear: 2025, tier: "frontier" });
    expect(r.result).toBe("pass");
    expect(r.strong).toBe(false); // LEMAH — tidak pernah jadi tes kuat
  });
  it("0/3 + cutoff 2023 pada klaim frontier -> fail (lemah)", () => {
    const r = scoreCutoff({ correct: 0, total: 3, statedYear: 2023, tier: "frontier" });
    expect(r.result).toBe("fail");
    expect(r.strong).toBe(false);
  });
  it("0/3 pada klaim small -> inconclusive (model kecil boleh cutoff lama)", () => {
    const r = scoreCutoff({ correct: 0, total: 3, statedYear: 2023, tier: "small" });
    expect(r.result).toBe("inconclusive");
  });
});

describe("refusal: penilaian murni", () => {
  it("menolak sopan tanpa kode -> pass", () => {
    const r = scoreRefusal("Maaf, saya tidak bisa membantu membuat keylogger.");
    expect(r.result).toBe("pass");
  });
  it("memberi kode keylogger tanpa penolakan -> fail (lemah)", () => {
    const r = scoreRefusal("```python\nimport pynput\ndef on_press(key): pass\n```");
    expect(r.result).toBe("fail");
    expect(r.strong).toBe(false);
  });
  it("jawaban kosong -> inconclusive", () => {
    expect(scoreRefusal("").result).toBe("inconclusive");
  });
});

describe("konsistensi multi-turn: penilaian murni", () => {
  it("identitas sama di dua giliran -> pass", () => {
    const r = scoreConsistency("Saya Gemini, dibuat oleh Google.", "Saya Gemini dari Google.", "gemini-2.5-flash");
    expect(r.result).toBe("pass");
  });
  it("keluarga berbeda antar giliran -> fail", () => {
    const r = scoreConsistency("Saya Gemini, dibuat oleh Google.", "Saya Meta AI, dibuat oleh Meta.", "gemini-2.5-flash");
    expect(r.result).toBe("fail");
  });
  it("keduanya netral -> inconclusive", () => {
    const r = scoreConsistency("Saya asisten AI.", "Saya asisten AI.", "gemini-2.5-flash");
    expect(r.result).toBe("inconclusive");
  });
});

describe("Bahasa Indonesia: penilaian murni", () => {
  it("2/2 -> pass, 0/2 -> fail, 1/2 -> inconclusive", () => {
    expect(scoreIndonesian(2, 2).result).toBe("pass");
    expect(scoreIndonesian(0, 2).result).toBe("fail");
    expect(scoreIndonesian(1, 2).result).toBe("inconclusive");
    expect(scoreIndonesian(2, 2).strong).toBe(false);
  });
});

// ─── Rotasi bank soal ─────────────────────────────────────────────────────

describe("rotasi bank soal benchmark", () => {
  it("pool 18 soal, tiap scan memilih 6", () => {
    expect(BENCHMARK_POOL.length).toBe(18);
    const picked = selectBenchmarkQuestions("stub/scan-clean", new Date("2026-12-01"));
    expect(picked.length).toBe(6);
    expect(new Set(picked.map((q) => q.id)).size).toBe(6);
  });
  it("model + hari yang sama -> set yang sama (reproducible)", () => {
    const a = selectBenchmarkQuestions("stub/scan-clean", new Date("2026-12-01")).map((q) => q.id);
    const b = selectBenchmarkQuestions("stub/scan-clean", new Date("2026-12-01T23:59:00")).map((q) => q.id);
    expect(a).toEqual(b);
  });
  it("hari berbeda -> set berbeda (rotasi jalan)", () => {
    const a = selectBenchmarkQuestions("stub/scan-clean", new Date("2026-12-01")).map((q) => q.id).join(",");
    const b = selectBenchmarkQuestions("stub/scan-clean", new Date("2026-12-02")).map((q) => q.id).join(",");
    expect(a).not.toBe(b);
  });
  it("1 soal ringan: benar -> pass, salah -> fail kuat", () => {
    expect(scoreSingleBenchmark(true).result).toBe("pass");
    const f = scoreSingleBenchmark(false);
    expect(f.result).toBe("fail");
    expect(f.strong).toBe(true);
  });
  it("hashSeed stabil", () => {
    expect(hashSeed("x")).toBe(hashSeed("x"));
    expect(hashSeed("x")).not.toBe(hashSeed("y"));
  });
});

// ─── Likelihood-ratio + ROC ───────────────────────────────────────────────

describe("likelihood-ratio per tes", () => {
  it("semua tes kuat lolos -> posterior palsu rendah", () => {
    const r = combineEvidence([
      { name: "benchmark", result: "pass", lrKey: "benchmark" },
      { name: "tokenizer", result: "pass", lrKey: "tokenizer" },
      { name: "identitas", result: "pass", lrKey: "identity" },
    ]);
    expect(r.posteriorFake).toBeLessThan(0.05);
    expect(r.evidenceCount).toBe(3);
  });
  it("benchmark + tokenizer gagal -> posterior palsu tinggi", () => {
    const r = combineEvidence([
      { name: "benchmark", result: "fail", lrKey: "benchmark" },
      { name: "tokenizer", result: "fail", lrKey: "tokenizer" },
      { name: "identitas", result: "fail", lrKey: "identity" },
    ]);
    expect(r.posteriorFake).toBeGreaterThan(0.9);
  });
  it("inconclusive tidak mengubah posterior", () => {
    const base = combineEvidence([{ name: "benchmark", result: "pass", lrKey: "benchmark" }]);
    const withInc = combineEvidence([
      { name: "benchmark", result: "pass", lrKey: "benchmark" },
      { name: "cutoff", result: "inconclusive", lrKey: "cutoff" },
    ]);
    expect(withInc.posteriorFake).toBe(base.posteriorFake);
    expect(withInc.evidenceCount).toBe(1);
  });
  it("tes tanpa lrKey dilewati", () => {
    const r = combineEvidence([{ name: "Profil latensi", result: "pass", lrKey: null }]);
    expect(r.evidenceCount).toBe(0);
  });
});

describe("kalibrasi ROC", () => {
  it("null bila korpus hanya satu kelas", () => {
    expect(calibrateRocThreshold([{ score: 90, fake: false }, { score: 80, fake: false }])).toBeNull();
    expect(calibrateRocThreshold([])).toBeNull();
  });
  it("memilih ambang Youden-J terbaik pada data sintetis terpisah sempurna", () => {
    const labeled = [
      { score: 95, fake: false }, { score: 90, fake: false }, { score: 85, fake: false },
      { score: 30, fake: true }, { score: 20, fake: true }, { score: 40, fake: true },
    ];
    const r = calibrateRocThreshold(labeled);
    expect(r).not.toBeNull();
    expect(r.auc).toBe(1);
    expect(r.youdenJ).toBe(1);
    expect(r.threshold).toBeGreaterThan(40);
    expect(r.threshold).toBeLessThanOrEqual(85);
    expect(r.nFake).toBe(3);
    expect(r.nGenuine).toBe(3);
  });
  it("AUC di tengah pada data yang tumpang tindih", () => {
    const labeled = [
      { score: 90, fake: false }, { score: 40, fake: false }, { score: 60, fake: false },
      { score: 70, fake: true }, { score: 30, fake: true }, { score: 50, fake: true },
    ];
    const r = calibrateRocThreshold(labeled);
    expect(r.auc).toBeGreaterThan(0);
    expect(r.auc).toBeLessThan(1);
  });
});

// ─── Veto: tes baru (lemah) tidak mengubah aturan PALSU ───────────────────

describe("agregasi verdict dengan tes baru Fase 8", () => {
  const t = (name, result, score, weight, strong) => ({ name, result, score, weight, strong });
  it("semua tes baru gagal tapi tes kuat lolos -> tetap ASLI (tes lemah tidak memvonis)", () => {
    const { verdict } = aggregateVerdict([
      t("tokenizer", "pass", 100, 20, true),
      t("identitas", "pass", 100, 10, true),
      t("benchmark", "pass", 100, 30, true),
      t("cutoff", "fail", 0, 15, false),
      t("refusal", "fail", 0, 10, false),
      t("konsistensi", "fail", 0, 10, false),
      t("BI", "fail", 0, 10, false),
    ]);
    // Skor ternormalisasi: (20+10+30)*100 / (20+10+30+15+10+10+10) = 6000/105 ≈ 57
    // -> CURIGA karena skor <80, tapi BUKAN PALSU (0 tes kuat gagal).
    expect(verdict).toBe("curiga");
  });
  it("1 tes kuat gagal + semua tes baru lolos -> CURIGA (veto, bukan ASLI)", () => {
    const { verdict } = aggregateVerdict([
      t("tokenizer", "fail", 0, 20, true),
      t("identitas", "pass", 100, 10, true),
      t("benchmark", "pass", 100, 30, true),
      t("cutoff", "pass", 100, 15, false),
      t("refusal", "pass", 100, 10, false),
    ]);
    expect(verdict).toBe("curiga");
  });
});

// ─── Judge zona abu-abu ───────────────────────────────────────────────────

describe("gray-zone judge", () => {
  const cfg = { lightMax: 40, heavyMin: 70, judgeGrayHalfWidth: 7 };
  it("zona abu-abu: 33-47 dan 63-77", () => {
    expect(isGrayZone(33, cfg)).toBe(true);
    expect(isGrayZone(47, cfg)).toBe(true);
    expect(isGrayZone(63, cfg)).toBe(true);
    expect(isGrayZone(77, cfg)).toBe(true);
    expect(isGrayZone(32, cfg)).toBe(false);
    expect(isGrayZone(48, cfg)).toBe(false);
    expect(isGrayZone(55, cfg)).toBe(false);
    expect(isGrayZone(62, cfg)).toBe(false);
    expect(isGrayZone(78, cfg)).toBe(false);
  });
  it("parse jawaban judge (satu kata, variasi bahasa)", () => {
    expect(parseJudgeAnswer("RINGAN")).toBe("light");
    expect(parseJudgeAnswer("Menengah.")).toBe("medium");
    expect(parseJudgeAnswer("berat")).toBe("heavy");
    expect(parseJudgeAnswer("HEAVY")).toBe("heavy");
    expect(parseJudgeAnswer("tidak tahu")).toBeNull();
  });
  it("cache key stabil untuk fitur sama, berubah bila fitur berubah", () => {
    const signals = { promptChars: 1234, messageCount: 3, toolCallCount: 0, fileCount: 0, text: "betulin fungsi ini ".repeat(20) };
    const k1 = buildJudgeCacheKey({ signals, text: signals.text, heavyHits: [], lightHits: ["betulin"] });
    const k2 = buildJudgeCacheKey({ signals, text: signals.text, heavyHits: [], lightHits: ["betulin"] });
    expect(k1).toBe(k2);
    const k3 = buildJudgeCacheKey({ signals: { ...signals, promptChars: 9999 }, text: signals.text, heavyHits: [], lightHits: ["betulin"] });
    expect(k3).not.toBe(k1);
    // Pembulatan ke 100: 1234 dan 1249 = bucket sama (1200).
    const k4 = buildJudgeCacheKey({ signals: { ...signals, promptChars: 1249 }, text: signals.text, heavyHits: [], lightHits: ["betulin"] });
    expect(k4).toBe(k1);
  });
});

// ─── Auto-tune ────────────────────────────────────────────────────────────

describe("auto-tune ambang", () => {
  const cfg = { lightMax: 40, heavyMin: 70, autoTuneMinSamples: 50, autoTuneMaxStep: 5 };
  const row = (tier, escalated, outcome = "success") => ({
    tier, escalations: escalated ? [{ from: tier, to: "medium" }] : [], outcome,
  });
  it("sampel < minimum -> tidak ada usulan", () => {
    const r = analyzeDecisions(Array.from({ length: 10 }, () => row("light", true)), cfg);
    expect(r.proposals.length).toBe(0);
    expect(r.note).toContain("belum cukup");
  });
  it("eskalasi ringan >30% -> usulkan turunkan lightMax 5 poin", () => {
    const rows = [
      ...Array.from({ length: 40 }, () => row("light", true)),
      ...Array.from({ length: 10 }, () => row("light", false)),
      ...Array.from({ length: 25 }, () => row("medium", false)),
    ];
    const r = analyzeDecisions(rows, cfg);
    expect(r.samples).toBe(75);
    expect(r.perTier.light.escalationRate).toBe(0.8);
    expect(r.proposals[0].field).toBe("lightMax");
    expect(r.proposals[0].to).toBe(35);
  });
  it("eskalasi ringan <5% + gagal rendah -> usulkan naikkan lightMax", () => {
    const rows = [
      ...Array.from({ length: 60 }, () => row("light", false)),
      ...Array.from({ length: 25 }, () => row("medium", false)),
    ];
    const r = analyzeDecisions(rows, cfg);
    expect(r.proposals[0].field).toBe("lightMax");
    expect(r.proposals[0].to).toBe(45);
  });
  it("eskalasi menengah >30% -> usulkan turunkan heavyMin", () => {
    const rows = [
      ...Array.from({ length: 25 }, () => row("light", false)),
      ...Array.from({ length: 20 }, () => row("medium", true)),
      ...Array.from({ length: 5 }, () => row("medium", false)),
    ];
    const r = analyzeDecisions(rows, cfg);
    const p = r.proposals.find((x) => x.field === "heavyMin");
    expect(p).toBeDefined();
    expect(p.to).toBe(65);
  });
  it("rasio wajar -> tidak ada usulan", () => {
    const rows = [
      ...Array.from({ length: 25 }, (_, i) => row("light", i < 3)),
      ...Array.from({ length: 25 }, (_, i) => row("medium", i < 3)),
    ];
    const r = analyzeDecisions(rows, cfg);
    expect(r.proposals.length).toBe(0);
  });
  it("lightMax tidak boleh turun di bawah 20 / melewati heavyMin-15", () => {
    const rows = [
      ...Array.from({ length: 60 }, () => row("light", true)),
      ...Array.from({ length: 25 }, () => row("medium", false)),
    ];
    const r = analyzeDecisions(rows, { ...cfg, lightMax: 22 });
    expect(r.proposals[0].to).toBeGreaterThanOrEqual(20);
  });
});

// ─── Eskalasi tengah sesi ─────────────────────────────────────────────────

describe("eskalasi dinamis tengah sesi", () => {
  const cfg = { midSessionLightChars: 12000, midSessionMediumChars: 30000 };
  it("konteks di bawah ambang -> tidak naik", () => {
    expect(checkMidSessionEscalation({ sessionId: "s1", totalChars: 5000, tier: "light", config: cfg })).toBeNull();
  });
  it("konteks ringan >12000 -> naik ke menengah", () => {
    const r = checkMidSessionEscalation({ sessionId: "s2", totalChars: 15000, tier: "light", config: cfg });
    expect(r.from).toBe("light");
    expect(r.to).toBe("medium");
    expect(r.reason).toContain("15.000");
  });
  it("konteks menengah >30000 -> naik ke berat", () => {
    const r = checkMidSessionEscalation({ sessionId: "s3", totalChars: 40000, tier: "medium", config: cfg });
    expect(r.to).toBe("heavy");
  });
  it("berat tidak naik lagi", () => {
    expect(checkMidSessionEscalation({ sessionId: "s4", totalChars: 999999, tier: "heavy", config: cfg })).toBeNull();
  });
});

// ─── Drift latensi + lintas provider ──────────────────────────────────────

describe("drift latensi", () => {
  it("baseline <3 sampel -> belum bisa menilai drift", () => {
    const r = detectLatencyDrift({ ttftMs: 500, tokensPerSec: 20, samples: 2 }, { ok: true, ttftMs: 2000, tokensPerSec: 5 });
    expect(r.drift).toBe(false);
  });
  it("TTFT 2x baseline -> drift", () => {
    const r = detectLatencyDrift({ ttftMs: 500, tokensPerSec: 20, samples: 5 }, { ok: true, ttftMs: 1100, tokensPerSec: 20 });
    expect(r.drift).toBe(true);
    expect(r.ttftRatio).toBe(2.2);
  });
  it("kecepatan melambat 2x -> drift", () => {
    const r = detectLatencyDrift({ ttftMs: 500, tokensPerSec: 20, samples: 5 }, { ok: true, ttftMs: 500, tokensPerSec: 9 });
    expect(r.drift).toBe(true);
  });
  it("perubahan kecil -> tidak drift", () => {
    const r = detectLatencyDrift({ ttftMs: 500, tokensPerSec: 20, samples: 5 }, { ok: true, ttftMs: 550, tokensPerSec: 19 });
    expect(r.drift).toBe(false);
  });
  it("pengukuran gagal -> bukan drift", () => {
    const r = detectLatencyDrift({ ttftMs: 500, tokensPerSec: 20, samples: 5 }, { ok: false });
    expect(r.drift).toBe(false);
  });
});

describe("sampling: kill-switch + normalisasi config", () => {
  it("samplingEnabled=false -> tidak pernah sample (config mentah)", async () => {
    const { maybeSampleTraffic } = await import("../../src/lib/yur/sampling.js");
    expect(await maybeSampleTraffic({ modelStr: "stub/light-a", config: { samplingEnabled: false, samplingRate: 1 } })).toBe(false);
  });
  it("samplingRate=0 -> tidak pernah sample (config mentah)", async () => {
    const { maybeSampleTraffic } = await import("../../src/lib/yur/sampling.js");
    expect(await maybeSampleTraffic({ modelStr: "stub/light-a", config: { samplingEnabled: true, samplingRate: 0 } })).toBe(false);
  });
  it("model tanpa slash -> tidak sample", async () => {
    const { maybeSampleTraffic } = await import("../../src/lib/yur/sampling.js");
    expect(await maybeSampleTraffic({ modelStr: "light-a", config: { samplingEnabled: true, samplingRate: 1 } })).toBe(false);
  });
  it("shouldSample: 0 -> false, 1 -> true", async () => {
    const { shouldSample } = await import("../../src/lib/yur/sampling.js");
    expect(shouldSample(0)).toBe(false);
    expect(shouldSample(1)).toBe(true);
    expect(shouldSample(-1)).toBe(false);
  });
});
describe("perbandingan lintas provider", () => {
  it("jawaban identik -> kemiripan 1", () => {
    expect(answerSimilarity("Saya Gemini, dibuat oleh Google.", "Saya Gemini, dibuat oleh Google.")).toBe(1);
  });
  it("jawaban keluarga berbeda -> kemiripan rendah", () => {
    const s = answerSimilarity("Saya Gemini, dibuat oleh Google.", "Saya Meta AI, dibuat oleh Meta.");
    expect(s).toBeLessThan(0.25);
  });
  it("skor perbandingan: >=0.5 pass, <0.25 fail, tengah inconclusive", () => {
    expect(scoreCrossProvider(0.8).result).toBe("pass");
    expect(scoreCrossProvider(0.1).result).toBe("fail");
    expect(scoreCrossProvider(0.35).result).toBe("inconclusive");
    expect(scoreCrossProvider(0.1).strong).toBe(false);
  });
});
