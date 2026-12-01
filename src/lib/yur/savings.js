// YurRouter Fase 6 — penghematan smart routing + rupiah (Fitur 7.1).
//
// BUKAN dashboard baru: angka ini ditampilkan di halaman Usage yang sama.
// Perhitungan dari ledger biaya (yurCostLedger), cermin 1:1 usageHistory:
// - Biaya AKTUAL = semua baris includeInSavings=1 (termasuk percobaan gagal
//   yang tercatat, eskalasi, dan penilai — tiap percobaan adalah satu baris).
//   Compare (source='compare') DIKECUALIKAN dari penghematan (7.3).
// - Dua baseline (v3.4): (a) semua-model-termahal, (b) model default yang
//   bisa diatur pemilik (kv 'yur' -> savingsDefaultModel).
// - Biaya disimpan integer micro-USD; konversi ke rupiah hanya saat tampil.
// - Harga tak diketahui (costMicroUsd NULL) tampil "—", bukan Rp 0; baris itu
//   dikeluarkan dari penjumlahan dan dihitung terpisah (unknownRows).
// - Angka ini "estimasi" (bukan tagihan provider) — label itu milik UI.

import { listCostLedger, yurKv } from "@/lib/db/index.js";
import { getPricingForModel } from "@/lib/db/repos/pricingRepo.js";
import { getFxRate } from "./fxRate.js";

export const DEFAULT_MODEL_KEY = "savingsDefaultModel";
export const COMPARE_BUDGET_KEY = "compareBudgetMicroUsd";
export const DEFAULT_COMPARE_BUDGET_MICRO_USD = 500_000; // $0.50 per Compare

export const PERIODS = {
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  all: null,
};

function periodRange(period) {
  const ms = PERIODS[period] ?? PERIODS["30d"];
  const end = new Date();
  const start = ms ? new Date(end.getTime() - ms) : null;
  return {
    startIso: start ? start.toISOString() : null,
    endIso: end.toISOString(),
    label: period === "all" ? "Semua" : period === "7d" ? "7 hari terakhir" : "30 hari terakhir",
  };
}

/**
 * Harga termahal yang dikenal: max input & max output per 1jt token di
 * seluruh tabel harga (konstanta + override pemilik). Dipakai sebagai
 * baseline (a). Mengembalikan null bila tidak ada harga sama sekali.
 */
export async function getMostExpensivePricing() {
  const { getPricing } = await import("@/lib/db/repos/pricingRepo.js");
  const all = await getPricing();
  let maxInput = 0;
  let maxOutput = 0;
  let found = false;
  for (const models of Object.values(all || {})) {
    for (const p of Object.values(models || {})) {
      if (!p || typeof p !== "object") continue;
      if (typeof p.input === "number" && p.input > 0) { maxInput = Math.max(maxInput, p.input); found = true; }
      if (typeof p.output === "number" && p.output > 0) { maxOutput = Math.max(maxOutput, p.output); found = true; }
    }
  }
  if (!found) return null;
  return { input: maxInput, output: maxOutput, label: "model termahal" };
}

/** Harga satu model ("provider/model"); null bila tidak diketahui. */
export async function getModelPricing(modelStr) {
  if (!modelStr || typeof modelStr !== "string") return null;
  const i = modelStr.indexOf("/");
  const provider = i > 0 ? modelStr.slice(0, i) : null;
  const model = i > 0 ? modelStr.slice(i + 1) : modelStr;
  const p = await getPricingForModel(provider, model);
  if (!p || typeof p !== "object") return null;
  if (typeof p.input !== "number" || typeof p.output !== "number") return null;
  return { input: p.input, output: p.output, label: modelStr };
}

export function priceTokensMicroUsd(pricing, promptTokens, completionTokens) {
  if (!pricing) return null;
  const usd = (promptTokens * pricing.input + completionTokens * pricing.output) / 1_000_000;
  return Math.round(usd * 1_000_000);
}

export async function getSavingsSettings() {
  const [defaultModel, compareBudget] = await Promise.all([
    yurKv.get(DEFAULT_MODEL_KEY, null),
    yurKv.get(COMPARE_BUDGET_KEY, DEFAULT_COMPARE_BUDGET_MICRO_USD),
  ]);
  return {
    defaultModel: typeof defaultModel === "string" && defaultModel ? defaultModel : null,
    compareBudgetMicroUsd: typeof compareBudget === "number" && compareBudget > 0
      ? compareBudget
      : DEFAULT_COMPARE_BUDGET_MICRO_USD,
  };
}

export async function setSavingsSettings({ defaultModel, compareBudgetMicroUsd }) {
  if (defaultModel !== undefined) {
    if (defaultModel) await yurKv.set(DEFAULT_MODEL_KEY, String(defaultModel));
    else await yurKv.remove(DEFAULT_MODEL_KEY);
  }
  if (compareBudgetMicroUsd !== undefined) {
    const v = Math.round(Number(compareBudgetMicroUsd));
    if (Number.isFinite(v) && v > 0) await yurKv.set(COMPARE_BUDGET_KEY, v);
  }
  return getSavingsSettings();
}

/**
 * Hitung penghematan untuk satu periode. Semua angka biaya dalam micro-USD
 * (integer); rupiah dihitung di lapisan tampil dari fxRate yang sama.
 */
export async function computeSavings(period = "30d") {
  const { startIso, endIso, label } = periodRange(period);
  const rows = await listCostLedger({ startIso, endIso, includeInSavings: 1 });
  const settings = await getSavingsSettings();
  const [expensive, defaultPricing] = await Promise.all([
    getMostExpensivePricing(),
    settings.defaultModel ? getModelPricing(settings.defaultModel) : Promise.resolve(null),
  ]);
  const fx = await getFxRate();

  let actualMicroUsd = 0;
  let baselineExpensiveMicroUsd = 0;
  let baselineDefaultMicroUsd = 0;
  let requests = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let unknownRows = 0;
  let unknownPromptTokens = 0;
  let unknownCompletionTokens = 0;

  for (const r of rows) {
    requests += 1;
    promptTokens += r.promptTokens || 0;
    completionTokens += r.completionTokens || 0;
    if (r.costMicroUsd === null || r.costMicroUsd === undefined) {
      unknownRows += 1;
      unknownPromptTokens += r.promptTokens || 0;
      unknownCompletionTokens += r.completionTokens || 0;
      continue;
    }
    actualMicroUsd += r.costMicroUsd;
    const bExp = priceTokensMicroUsd(expensive, r.promptTokens || 0, r.completionTokens || 0);
    if (bExp !== null) baselineExpensiveMicroUsd += bExp;
    const bDef = priceTokensMicroUsd(defaultPricing, r.promptTokens || 0, r.completionTokens || 0);
    if (bDef !== null) baselineDefaultMicroUsd += bDef;
  }

  const toIdr = (microUsd) => (fx.rate && microUsd !== null ? Math.round((microUsd / 1_000_000) * fx.rate) : null);

  return {
    period,
    periodLabel: label,
    startIso,
    endIso,
    requests,
    promptTokens,
    completionTokens,
    unknownRows,
    unknownPromptTokens,
    unknownCompletionTokens,
    actualMicroUsd,
    actualIdr: toIdr(actualMicroUsd),
    baselineExpensive: expensive
      ? { pricing: expensive, microUsd: baselineExpensiveMicroUsd, idr: toIdr(baselineExpensiveMicroUsd), savingsMicroUsd: baselineExpensiveMicroUsd - actualMicroUsd, savingsIdr: toIdr(baselineExpensiveMicroUsd - actualMicroUsd) }
      : null,
    baselineDefault: settings.defaultModel
      ? {
          model: settings.defaultModel,
          pricing: defaultPricing,
          microUsd: defaultPricing ? baselineDefaultMicroUsd : null,
          idr: defaultPricing ? toIdr(baselineDefaultMicroUsd) : null,
          savingsMicroUsd: defaultPricing ? baselineDefaultMicroUsd - actualMicroUsd : null,
          savingsIdr: defaultPricing ? toIdr(baselineDefaultMicroUsd - actualMicroUsd) : null,
        }
      : null,
    fxRate: fx.rate,
    fxDate: fx.date,
    fxSource: fx.source,
    estimated: true,
  };
}
