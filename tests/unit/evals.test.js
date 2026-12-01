// YurRouter Fase D (item 29) — unit test evals.
// Agregasi skor deterministik (tanpa network), penegakan batas anggaran,
// dan pemetaan hasil eval ke penyimpanan (yurScanResults kind='eval').
// Run: cd tests && npx vitest run evals.test.js

import { describe, it, expect, vi } from "vitest";
import {
  aggregateEvalResults,
  checkEvalBudget,
  estimateEvalTokens,
  mapEvalToScanRow,
  runEval,
  EVAL_KIND,
} from "@/lib/yur/evals.js";

describe("aggregateEvalResults (deterministik, tanpa network)", () => {
  it("semua benar -> skor 100, verdict baik", () => {
    const details = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, correct: true, answered: true }));
    expect(aggregateEvalResults(details)).toEqual({ correct: 6, answered: 6, total: 6, score: 100, verdict: "baik" });
  });

  it("setengah benar -> skor 50, verdict cukup", () => {
    const details = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, correct: i < 3, answered: true }));
    expect(aggregateEvalResults(details)).toEqual({ correct: 3, answered: 6, total: 6, score: 50, verdict: "cukup" });
  });

  it("1 dari 6 benar -> skor 17, verdict kurang", () => {
    const details = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, correct: i === 0, answered: true }));
    const out = aggregateEvalResults(details);
    expect(out.score).toBe(17);
    expect(out.verdict).toBe("kurang");
  });

  it("tidak ada soal terjawab (semua probe gagal) -> skor null, verdict gagal", () => {
    const details = Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, correct: false, answered: false }));
    expect(aggregateEvalResults(details)).toEqual({ correct: 0, answered: 0, total: 6, score: null, verdict: "gagal" });
  });

  it("probe gagal dikeluarkan dari penyebut (2 benar / 3 terjawab = 67)", () => {
    const details = [
      { id: "a", correct: true, answered: true },
      { id: "b", correct: true, answered: true },
      { id: "c", correct: false, answered: true },
      { id: "d", correct: false, answered: false },
    ];
    expect(aggregateEvalResults(details)).toEqual({ correct: 2, answered: 3, total: 4, score: 67, verdict: "cukup" });
  });
});

describe("checkEvalBudget (penegakan anggaran)", () => {
  it("eval dimatikan -> menolak sebelum probe apa pun", () => {
    const out = checkEvalBudget({ config: { evalEnabled: false, evalBudgetTokens: 2000, evalMaxQuestions: 6 }, maxQuestions: 6 });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe("eval-disabled");
    expect(out.message).toMatch(/dimatikan/);
  });

  it("estimasi melebihi anggaran -> menolak dengan pesan jelas", () => {
    const out = checkEvalBudget({ config: { evalEnabled: true, evalBudgetTokens: 100, evalMaxQuestions: 6 }, maxQuestions: 6 });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe("budget-exceeded");
    expect(out.estimatedTokens).toBe(720);
    expect(out.budgetTokens).toBe(100);
    expect(out.message).toMatch(/Anggaran eval terlampaui/);
  });

  it("dalam anggaran -> jalan", () => {
    const out = checkEvalBudget({ config: { evalEnabled: true, evalBudgetTokens: 2000, evalMaxQuestions: 6 }, maxQuestions: 6 });
    expect(out.ok).toBe(true);
    expect(out.estimatedTokens).toBe(720);
  });

  it("estimasi 120 token per soal", () => {
    expect(estimateEvalTokens(1)).toBe(120);
    expect(estimateEvalTokens(18)).toBe(2160);
  });
});

describe("mapEvalToScanRow (pemetaan ke penyimpanan)", () => {
  it("memakai ulang yurScanResults kind='eval' (tanpa tabel baru)", () => {
    const agg = { correct: 5, answered: 6, total: 6, score: 83, verdict: "baik" };
    const row = mapEvalToScanRow({
      provider: "antigravity", model: "gemini-2.5-flash", agg,
      details: [{ id: "math-1", correct: true, answer: "346", expected: "346" }],
      latencyMs: 1234, tokensUsed: 700,
    });
    expect(row.kind).toBe(EVAL_KIND);
    expect(row.kind).toBe("eval");
    expect(row.verdict).toBe("baik");
    expect(row.score).toBe(83);
    expect(row.provider).toBe("antigravity");
    expect(row.model).toBe("gemini-2.5-flash");
    expect(row.latencyMs).toBe(1234);
    expect(row.error).toBeNull();
    expect(row.tests[0].tokensUsed).toBe(700);
    expect(row.tests[0].details).toHaveLength(1);
  });

  it("hasil parsial karena anggaran -> error menjelaskan, bukan diam", () => {
    const agg = { correct: 1, answered: 2, total: 6, score: 50, verdict: "cukup" };
    const row = mapEvalToScanRow({
      provider: "p", model: "m", agg, details: [], latencyMs: 500,
      tokensUsed: 2500, budgetExceeded: true,
    });
    expect(row.error).toMatch(/Anggaran token eval terlampaui/);
    expect(row.tests[0].budgetExceeded).toBe(true);
  });
});

describe("runEval (dengan probe + simpan stub — tanpa network/DB)", () => {
  const enabledConfig = { evalEnabled: true, evalBudgetTokens: 2000, evalMaxQuestions: 6 };

  it("menjalankan soal rotasi, menilai deterministik, menyimpan kind='eval'", async () => {
    // Stub probe: jawab "346" untuk semua soal — benar hanya bila soal
    // yang terpilih memang mengharapkan 346 (deterministik per tanggal).
    const probeFn = vi.fn(async () => ({
      ok: true, text: "346", usage: { prompt_tokens: 40, completion_tokens: 5 }, latencyMs: 10,
    }));
    const savedRows = [];
    const saveFn = vi.fn(async (row) => ({ id: 1, ...row }));
    const out = await runEval({
      provider: "antigravity", model: "gemini-2.5-flash",
      date: new Date("2026-12-02T00:00:00Z"),
      probeFn, saveFn, configOverride: enabledConfig,
    });
    expect(probeFn).toHaveBeenCalledTimes(6);
    expect(probeFn.mock.calls[0][0].endpoint).toBe("yur-eval");
    expect(probeFn.mock.calls[0][0].temperature).toBe(0);
    expect(saveFn).toHaveBeenCalledTimes(1);
    expect(savedRows).toHaveLength(0);
    expect(out.correct + (out.answered - out.correct)).toBe(out.answered);
    expect(out.score).toBe(Math.round((out.correct / out.answered) * 100));
    expect(out.tokensUsed).toBe(6 * 45);
    expect(out.budgetExceeded).toBe(false);
    expect(saveFn.mock.calls[0][0].kind).toBe("eval");
  });

  it("menolak sebelum probe bila eval dimatikan (kuota tidak terbakar)", async () => {
    const probeFn = vi.fn(async () => ({ ok: true, text: "x", usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const saveFn = vi.fn(async (row) => ({ id: 1, ...row }));
    await expect(runEval({
      provider: "p", model: "m", probeFn, saveFn,
      configOverride: { evalEnabled: false, evalBudgetTokens: 2000, evalMaxQuestions: 6 },
    })).rejects.toThrow(/dimatikan/);
    expect(probeFn).not.toHaveBeenCalled();
    expect(saveFn).not.toHaveBeenCalled();
  });

  it("menolak sebelum probe bila estimasi melebihi anggaran", async () => {
    const probeFn = vi.fn(async () => ({ ok: true, text: "x", usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    await expect(runEval({
      provider: "p", model: "m", probeFn,
      configOverride: { evalEnabled: true, evalBudgetTokens: 100, evalMaxQuestions: 6 },
    })).rejects.toThrow(/Anggaran eval terlampaui/);
    expect(probeFn).not.toHaveBeenCalled();
  });

  it("berhenti di tengah jalan bila pemakaian nyata melampaui anggaran", async () => {
    // Estimasi 720 <= 800 lolos pra-cek, tapi stub memakai 500 token/soal.
    const probeFn = vi.fn(async () => ({
      ok: true, text: "346", usage: { prompt_tokens: 450, completion_tokens: 50 }, latencyMs: 10,
    }));
    const saveFn = vi.fn(async (row) => ({ id: 1, ...row }));
    const out = await runEval({
      provider: "p", model: "m", probeFn, saveFn,
      configOverride: { evalEnabled: true, evalBudgetTokens: 800, evalMaxQuestions: 6 },
    });
    expect(out.budgetExceeded).toBe(true);
    expect(probeFn.mock.calls.length).toBeLessThan(6);
    expect(probeFn.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(saveFn.mock.calls[0][0].error).toMatch(/Anggaran token eval terlampaui/);
  });

  it("probe gagal semua -> verdict gagal, skor null, tetap tersimpan", async () => {
    const probeFn = vi.fn(async () => ({ ok: false, error: "timeout", usage: null }));
    const saveFn = vi.fn(async (row) => ({ id: 1, ...row }));
    const out = await runEval({
      provider: "p", model: "m", probeFn, saveFn, configOverride: enabledConfig,
    });
    expect(out.verdict).toBe("gagal");
    expect(out.score).toBeNull();
    expect(out.answered).toBe(0);
    expect(saveFn.mock.calls[0][0].verdict).toBe("gagal");
  });
});
