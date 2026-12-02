// YurRouter Fase D (item 29) — Evals: penilaian kualitas model berkala.
//
// SATU runner probe bersama item 19 (health) + scan keaslian (scan.js):
// eval memakai ulang `probeChat` (probe.js) + bank soal benchmark privat
// (selectBenchmarkQuestions, pool 18 soal, rotasi 6 via hash model+tanggal)
// + grading deterministik `gradeAnswer` (scan.js). TIDAK ADA runner/probe
// baru, TIDAK ADA soal baru, TIDAK ADA model judge — judge membakar kuota
// dua kali, jadi skor dihitung murni dari jawaban benar/total.
//
// Penyimpanan (keputusan desain — opsi (a) dari item 29): pakai ulang
// tabel `yurScanResults` dengan `kind='eval'`. Alasan: bentuk datanya
// MUAT persis di kolom yang sudah ada (provider, model, kind, verdict,
// score, tests JSON, latencyMs, error, createdAt); satu store + satu
// reader dengan scan (listScanResults); tidak ada skema/migrasi baru;
// halaman Scan dan Evals bisa membaca riwayat yang sama bila perlu.
// Verdict eval: "baik" (skor ≥80) | "cukup" (50–79) | "kurang" (<50) |
// "gagal" (kurang dari separuh soal terjawab — termasuk tidak ada soal
// terjawab sama sekali / probe semua gagal). Skor = benar/total soal
// (tak terjawab dihitung salah, bukan dikeluarkan dari penyebut —
// perbaikan H4: penyebut lama hanya soal terjawab sehingga skor bisa
// 100 walau 5 dari 6 probe gagal).
//
// Anggaran + jadwal: config di routing config (ikuti pola sampling):
// `evalEnabled` (default false — eval HANYA manual, tidak disambungkan
// ke scanSchedule auto-tick), `evalBudgetTokens` per run (default 2000),
// `evalMaxQuestions` (default 6, sesuai rotasi scan). Estimasi per soal
// ~120 token (prompt ±60 + maxTokens 60); bila estimasi melebihi anggaran,
// eval MENOLAK berjalan sebelum satu probe pun dikirim — bukan diam-diam
// menghabiskan kuota. Bila pemakaian nyata melampaui anggaran di tengah
// jalan, eval berhenti dan menyimpan hasil parsial dengan penanda
// budgetExceeded (bukan lanjut sampai habis).

import { probeChat } from "./probe.js";
import { gradeAnswer } from "./scan.js";
import { selectBenchmarkQuestions } from "./scanTests2.js";
import { saveScanResult } from "@/lib/db/index.js";
import { getRoutingConfig } from "./routingConfig.js";

export const EVAL_KIND = "eval";

/** Estimasi token per soal (prompt ±60 + maxTokens 60). */
export const EVAL_TOKENS_PER_QUESTION = 120;

/** Ambang skor verdict eval. */
export const EVAL_GOOD_MIN = 80;
export const EVAL_FAIR_MIN = 50;

/** Estimasi token satu run eval (jumlah soal × per-soal). */
export function estimateEvalTokens(maxQuestions) {
  const n = Math.max(1, Math.min(18, Math.round(Number(maxQuestions) || 6)));
  return n * EVAL_TOKENS_PER_QUESTION;
}

/**
 * Penegakan anggaran + flag sebelum eval jalan (murni — tanpa network/DB).
 * @returns {{ ok: boolean, estimatedTokens: number, budgetTokens: number, reason?: string, message?: string }}
 */
export function checkEvalBudget({ config, maxQuestions }) {
  const cfg = config || {};
  const count = Math.max(1, Math.min(18, Math.round(Number(maxQuestions) || Number(cfg.evalMaxQuestions) || 6)));
  const budgetTokens = Number(cfg.evalBudgetTokens) || 2000;
  const estimatedTokens = estimateEvalTokens(count);
  if (cfg.evalEnabled !== true) {
    return {
      ok: false, estimatedTokens, budgetTokens,
      reason: "eval-disabled",
      message: "Eval dimatikan (evalEnabled=false). Nyalakan dulu dari halaman Evals sebelum menjalankan eval.",
    };
  }
  if (estimatedTokens > budgetTokens) {
    return {
      ok: false, estimatedTokens, budgetTokens,
      reason: "budget-exceeded",
      message: `Anggaran eval terlampaui: estimasi ${estimatedTokens} token untuk ${count} soal melebihi batas ${budgetTokens} token per run. Naikkan evalBudgetTokens atau turunkan evalMaxQuestions.`,
    };
  }
  return { ok: true, estimatedTokens, budgetTokens };
}

/**
 * Agregasi deterministik hasil per soal (murni — tanpa network).
 * details: [{ id, correct, answered, answer, expected }].
 * Skor = benar / TOTAL soal (tak terjawab dihitung salah); verdict
 * "gagal" bila kurang dari separuh soal terjawab. Skor null hanya bila
 * tidak ada soal sama sekali (total 0).
 * @returns {{ correct, answered, total, score, verdict }}
 */
export function aggregateEvalResults(details) {
  const list = Array.isArray(details) ? details : [];
  const total = list.length;
  const answered = list.filter((d) => d.answered).length;
  const correct = list.filter((d) => d.answered && d.correct).length;
  const score = total > 0 ? Math.round((correct / total) * 100) : null;
  let verdict;
  if (total === 0 || answered < total / 2) verdict = "gagal";
  else if (score >= EVAL_GOOD_MIN) verdict = "baik";
  else if (score >= EVAL_FAIR_MIN) verdict = "cukup";
  else verdict = "kurang";
  return { correct, answered, total, score, verdict };
}

/**
 * Pemetaan hasil eval ke baris yurScanResults kind='eval' (murni).
 * tests[] menyimpan ringkasan + per-soal supaya halaman bisa menampilkan
 * detail jawaban tanpa tabel baru.
 */
export function mapEvalToScanRow({ provider, model, agg, details, latencyMs, tokensUsed, budgetExceeded = false, error = null }) {
  const tests = [
    {
      name: "Eval kualitas model (mini-benchmark)",
      weight: 100,
      strong: false,
      lrKey: null,
      tokensUsed: tokensUsed ?? null,
      result: agg.verdict === "gagal" ? "fail" : agg.verdict === "baik" ? "pass" : "inconclusive",
      score: agg.score,
      answered: agg.answered,
      total: agg.total,
      evidence: agg.total > 0
        ? `Benar ${agg.correct}/${agg.total} soal (terjawab ${agg.answered}/${agg.total}) dari ${agg.total} soal (rotasi pool benchmark).`
        : "Tidak ada soal terjawab (semua probe gagal) — tidak cukup bukti.",
      details: (details || []).map((d) => ({ id: d.id, correct: !!d.correct, answer: d.answer || "", expected: d.expected || "" })),
      budgetExceeded: !!budgetExceeded,
    },
  ];
  return {
    provider, model, claimedModel: `${provider}/${model}`, kind: EVAL_KIND,
    verdict: agg.verdict, score: agg.score, tests,
    latencyMs: latencyMs ?? null,
    error: budgetExceeded
      ? `Anggaran token eval terlampaui di tengah jalan (dipakai ${tokensUsed ?? "?"} token) — hasil parsial ${agg.correct}/${agg.total} soal (terjawab ${agg.answered}/${agg.total}).`
      : error,
  };
}

/**
 * Jalankan satu eval terhadap SATU model: soal benchmark dirotasi, tiap
 * jawaban di-probe via probeChat (temperature 0, maxTokens 60) lalu
 * dinilai deterministik. Disimpan sebagai yurScanResults kind='eval'.
 *
 * @param {object} opts
 * @param {Function} [opts.probeFn] — injeksi probe (default probeChat).
 * @param {Function} [opts.saveFn] — injeksi simpan (default saveScanResult).
 * @param {object} [opts.configOverride] — config routing (default dibaca).
 * @param {Date} [opts.date] — tanggal rotasi soal (default hari ini).
 * @returns hasil tersimpan + detail + info anggaran.
 */
export async function runEval({ provider, model, maxQuestions, date = new Date(), probeFn = probeChat, saveFn = saveScanResult, configOverride = null } = {}) {
  if (!provider || !model) throw new Error("provider dan model wajib diisi");
  const config = configOverride || (await getRoutingConfig().catch(() => ({})));
  const count = Math.max(1, Math.min(18, Math.round(Number(maxQuestions) || Number(config.evalMaxQuestions) || 6)));
  const budget = checkEvalBudget({ config, maxQuestions: count });
  if (!budget.ok) {
    const err = new Error(budget.message);
    err.code = budget.reason;
    err.estimatedTokens = budget.estimatedTokens;
    err.budgetTokens = budget.budgetTokens;
    throw err;
  }
  const modelStr = `${provider}/${model}`;
  const questions = selectBenchmarkQuestions(modelStr, date, count);
  const started = Date.now();
  const details = [];
  let tokensUsed = 0;
  let budgetExceeded = false;
  for (const q of questions) {
    const r = await probeFn({
      model: modelStr,
      messages: [{ role: "user", content: q.q }],
      temperature: 0, maxTokens: 60, endpoint: "yur-eval",
    });
    // Bila provider tidak mengembalikan usage, pakai estimasi per soal
    // (EVAL_TOKENS_PER_QUESTION) supaya cek anggaran tengah jalan tetap
    // bisa terpicu — tanpa ini pemakaian tercatat 0 dan eval jalan terus
    // sampai habis walau kuota nyata sudah terlampaui (perbaikan L9).
    if (r?.usage) tokensUsed += (r.usage.prompt_tokens || 0) + (r.usage.completion_tokens || 0);
    else tokensUsed += EVAL_TOKENS_PER_QUESTION;
    if (r?.ok) {
      const ok = gradeAnswer(q, r.text);
      details.push({ id: q.id, correct: ok, answered: true, answer: (r.text || "").slice(0, 80), expected: q.expect });
    } else {
      details.push({ id: q.id, correct: false, answered: false, answer: `(probe gagal: ${r?.error || "error"})`, expected: q.expect });
    }
    // Anggaran nyata terlampaui di tengah jalan: berhenti, jangan lanjut
    // membakar kuota — simpan hasil parsial dengan penanda.
    if (tokensUsed > budget.budgetTokens) {
      budgetExceeded = true;
      break;
    }
  }
  const agg = aggregateEvalResults(details);
  const row = mapEvalToScanRow({
    provider, model, agg, details,
    latencyMs: Date.now() - started, tokensUsed, budgetExceeded,
  });
  const saved = await saveFn(row);
  return {
    ...saved, tests: row.tests, details, ...agg,
    tokensUsed, budgetExceeded,
    estimatedTokens: budget.estimatedTokens, budgetTokens: budget.budgetTokens,
  };
}

/** Config eval dari routing config (untuk API + halaman). */
export async function getEvalConfig() {
  const cfg = await getRoutingConfig().catch(() => ({}));
  return {
    evalEnabled: cfg?.evalEnabled === true,
    evalBudgetTokens: Number(cfg?.evalBudgetTokens) || 2000,
    evalMaxQuestions: Number(cfg?.evalMaxQuestions) || 6,
  };
}
