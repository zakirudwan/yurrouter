// YurRouter Fase 6 — cermin usageHistory -> yurCostLedger.
//
// Dipanggil fire-and-forget dari saveRequestUsage() setelah satu baris
// usage tercatat. Satu baris usage = satu baris ledger (1:1, jadi angka
// penghematan bisa dihitung ulang dari log).
//
// - costMicroUsd: integer micro-USD; NULL bila harga model tidak diketahui
//   (bukan Rp 0). Model gratis yang dikenal (ZERO_PRICING) = 0, sah.
// - source dari endpoint: yur-compare -> 'compare' (DIKECUALIKAN dari
//   penghematan), yur-scan -> 'scan', yur-chat -> 'chat', lainnya 'api'.
// - fxRateMicro + fxDate: kurs saat transaksi (cache memori; null bila kurs
//   belum pernah berhasil diambil — tidak ditebak).

import { recordCostLedger } from "@/lib/db/index.js";
import { getPricingForModel } from "@/lib/db/repos/pricingRepo.js";
import { getFxRateSync, rateToMicro } from "./fxRate.js";

export function sourceFromEndpoint(endpoint) {
  if (endpoint === "yur-compare") return "compare";
  if (endpoint === "yur-scan" || endpoint === "yur-scan-liveness") return "scan";
  if (endpoint === "yur-chat") return "chat";
  return "api";
}

export async function recordLedgerFromUsage(entry) {
  try {
    const promptTokens = entry.tokens?.prompt_tokens ?? entry.tokens?.input_tokens ?? 0;
    const completionTokens = entry.tokens?.completion_tokens ?? entry.tokens?.output_tokens ?? 0;
    const source = sourceFromEndpoint(entry.endpoint);
    let costMicroUsd = null;
    const costUsd = typeof entry.cost === "number" ? entry.cost : 0;
    if (costUsd > 0) {
      costMicroUsd = Math.round(costUsd * 1_000_000);
    } else {
      // cost 0: gratis yang dikenal, atau harga tak diketahui?
      let pricing = null;
      try {
        pricing = await getPricingForModel(entry.provider, entry.model);
      } catch { pricing = null; }
      let isFree = false;
      try {
        const { isFreeModel } = await import("open-sse/providers/pricing.js");
        isFree = isFreeModel(entry.model);
      } catch { isFree = false; }
      costMicroUsd = pricing || isFree ? 0 : null;
    }
    const fx = getFxRateSync();
    await recordCostLedger({
      timestamp: entry.timestamp || new Date().toISOString(),
      provider: entry.provider,
      model: entry.model,
      source,
      promptTokens,
      completionTokens,
      costMicroUsd,
      fxRateMicro: fx ? rateToMicro(fx.rate) : null,
      fxDate: fx ? fx.date : null,
      includeInSavings: source !== "compare",
    });
  } catch {
    // Ledger tidak boleh merusak pencatatan usage.
  }
}
