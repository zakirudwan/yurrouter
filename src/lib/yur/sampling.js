// YurRouter Fase 8 — Sampling acak di traffic nyata (Masking Fase 3).
//
// Satu-satunya cara menangkap bait-and-switch (provider melayani model ASLI
// saat di-probe, model murah saat traffic biasa) adalah menguji ulang
// diam-diam sebagian kecil traffic nyata. ~1 dari 100 request chat nyata
// yang sukses diprobe ringan (tokenizer + identitas, prompt TETAP — bukan
// prompt user, supaya tidak ada data user yang bocor ke probe) tanpa
// mengganggu jawaban user (fire-and-forget, hasil tercatat sebagai scan
// kind "sampling-probe").
//
// Kill-switch: config.samplingEnabled = false mematikan semuanya;
// samplingRate = 0 juga mematikan. Bila sampling menemukan PALSU, status
// masking model diperbarui (karantina) + satu notifikasi dibuat.

import { testTokenizer, scoreTokenizer, testIdentity } from "./scan.js";
import { aggregateVerdict } from "./scan.js";
import { saveScanResult, upsertMaskingStatus, createNotification, countSamplingProbes } from "@/lib/db/index.js";
import { getRoutingConfig } from "./routingConfig.js";
import { canonicalProviderModel } from "./modelHealth.js";

export async function getSamplingConfig() {
  const cfg = await getRoutingConfig().catch(() => null);
  return {
    enabled: cfg?.samplingEnabled !== false,
    rate: typeof cfg?.samplingRate === "number" ? cfg.samplingRate : 0.01,
  };
}

/** Acak: sample bila Math.random() < rate. Murni, bisa diuji dengan rate 0/1. */
export function shouldSample(rate) {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return false;
  if (r >= 1) return true;
  return Math.random() < r;
}

/**
 * Verdict efektif sampling: light tidak pernah berlabel palsu (curiga =
 * eskalasi), tapi sampling tidak punya eskalasi — 2 tes kuat gagal =
 * karantina palsu. SATU verdict ini yang disimpan ke scan result,
 * ditulis ke status masking, dan dikembalikan, supaya statistik
 * byVerdict tidak menghitung "curiga" untuk model yang dikarantina
 * sebagai "palsu".
 */
export function resolveSamplingVerdict(verdict, strongFails) {
  const quarantine = verdict === "palsu" || strongFails >= 2;
  return { quarantine, effectiveVerdict: quarantine ? "palsu" : verdict };
}

/**
 * Probe ringan untuk satu model (tokenizer + identitas). Hasil disimpan
 * sebagai scan kind "sampling-probe". Bila PALSU → karantina + notifikasi.
 */
export async function runSamplingProbe({ provider, model, claimedModel } = {}) {
  const modelStr = `${provider}/${model}`;
  const claim = claimedModel || modelStr;
  try {
    const tokenizerRaw = await testTokenizer(modelStr);
    const tokenizer = scoreTokenizer(tokenizerRaw, claim);
    const identity = await testIdentity(modelStr, claim);
    const tests = [tokenizer, identity];
    const { verdict, score, strongFails } = aggregateVerdict(tests, { light: true });
    const { quarantine, effectiveVerdict } = resolveSamplingVerdict(verdict, strongFails);
    // Status masking ditulis ke kunci kanonik (alias ag -> antigravity,
    // node stub -> id node) — routing membaca kunci kanonik.
    const canon = await canonicalProviderModel(provider, model).catch(() => ({ provider, model }));
    const saved = await saveScanResult({
      provider, model, claimedModel: claim, kind: "sampling-probe",
      verdict: effectiveVerdict, score, tests, latencyMs: null, error: null,
    });
    if (quarantine) {
      await upsertMaskingStatus({ provider: canon.provider, model: canon.model, verdict: "palsu", score }).catch(() => {});
      const title = `Sampling menemukan model PALSU: ${provider}/${model}`;
      const message = `Probe acak di traffic nyata menemukan indikasi masking pada ${provider}/${model} (skor ${score ?? "—"}). Model ini dikarantina dari routing sampai pemilik meninjau.`;
      const dedupKey = `sampling|${canon.provider}|${canon.model}|palsu`;
      await createNotification({ kind: "masking", provider, model, title, message, dedupKey }).catch(() => {});
      // Fase D (item 36): event masking ke webhook (fire-and-forget).
      import("./webhookBus.js").then((m) => m.emitYurEvent({
        event: "model.masking", kind: "masking", provider, model, title, message, status: "active", dedupKey,
      })).catch(() => {});
    } else if (effectiveVerdict === "lolos-ringan") {
      await upsertMaskingStatus({ provider: canon.provider, model: canon.model, verdict: "lolos-ringan", score }).catch(() => {});
    }
    return { ...saved, tests, verdict: effectiveVerdict, score, strongFails };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/**
 * Dipanggil fire-and-forget SETELAH request chat nyata sukses. Mengembalikan
 * true bila sampling dipicu (probe jalan di background).
 * @param {object} opts.config — boleh config routing mentah (samplingEnabled/
 *   samplingRate) ATAU null (dibaca lewat getSamplingConfig).
 */
export async function maybeSampleTraffic({ modelStr, config = null } = {}) {
  try {
    // BUG yang pernah ada (1 Des 2026, ketahuan saat verifikasi live):
    // config routing mentah memakai kunci samplingEnabled/samplingRate,
    // sementara getSamplingConfig() memetakan ke {enabled, rate}. Membaca
    // cfg.enabled dari config mentah selalu undefined -> sampling tidak
    // pernah jalan. Normalisasi di sini supaya kedua bentuk diterima.
    let enabled;
    let rate;
    if (config) {
      enabled = config.samplingEnabled !== false;
      rate = typeof config.samplingRate === "number" ? config.samplingRate : 0.01;
    } else {
      const cfg = await getSamplingConfig();
      enabled = cfg.enabled;
      rate = cfg.rate;
    }
    if (!enabled) return false;
    if (!shouldSample(rate)) return false;
    if (!modelStr || !String(modelStr).includes("/")) return false;
    const i = String(modelStr).indexOf("/");
    const provider = String(modelStr).slice(0, i);
    const model = String(modelStr).slice(i + 1);
    // Fire-and-forget: jangan pernah memperlambat / menggagalkan jawaban user.
    runSamplingProbe({ provider, model }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Statistik sampling 30 hari terakhir (untuk dashboard). */
export async function getSamplingStats(days = 30) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = await countSamplingProbes(since).catch(() => []);
  const cfg = await getSamplingConfig();
  const total = rows.reduce((n, r) => n + (r.c || 0), 0);
  const byVerdict = {};
  for (const r of rows) byVerdict[r.verdict] = r.c;
  return { enabled: cfg.enabled, rate: cfg.rate, total, byVerdict, days };
}
