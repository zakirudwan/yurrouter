// YurRouter Fase 6 — kesehatan model + notifikasi (Fitur 7.2).
//
// Sumber sinyal: scan liveness (eksplisit) + traffic nyata (hook di
// chatCore: sukses di saveUsageStats, gagal di cabang error).
//
// Aturan (plan v3.4 + review Claude ronde 2):
// - Bedakan mati / rate limit sementara / kuota habis / auth gagal / error.
// - Hysteresis: notifikasi baru muncul setelah 3 gagal berturut-turut.
// - Dedup: satu notifikasi aktif per (provider, model, kind).
// - Pulih: sukses pertama setelah bermasalah menutup notifikasi aktif dan
//   mencatat satu entri "pulih".
// - Sisa kuota HANYA bila provider mengeksposnya; selain itu "tidak diketahui".
// - Payload notifikasi TIDAK PERNAH berisi token atau potongan prompt —
//   lastError hanya kelas error (status HTTP / timeout), bukan body.
// - Routing melewati model bermasalah (lihat isRoutable): mati / kuota habis /
//   auth gagal selalu dilewati; rate limit / error dilewati selama 30 menit
//   setelah kegagalan terakhir (sementara, bisa pulih sendiri).
// - Semua fungsi fail-open: kegagalan bookkeeping tidak boleh merusak request.

import {
  getModelHealth, upsertModelHealth, getModelHealthMapSync,
  findActiveNotification, createNotification, resolveNotifications,
} from "@/lib/db/index.js";
import { getModelInfo } from "@/sse/services/model.js";
import { emitYurEvent } from "./webhookBus.js";

export const HEALTH_FAILURE_THRESHOLD = 3;
export const TRANSIENT_SKIP_MS = 30 * 60 * 1000;

/**
 * Fase 0 (item 19) — kirim satu sampel ke collector health matrix.
 * Fire-and-forget + fail-open: dynamic import supaya modul ini tidak
 * menarik lapisan DB baru saat dimuat statis, dan error di sini tidak
 * pernah merusak pencatatan kesehatan utama.
 */
function recordHealthSampleFireAndForget(sample) {
  import("@/lib/yur/healthCollector.js")
    .then((m) => m.recordHealthSample(sample))
    .catch(() => {});
}

const KIND_LABEL = {
  dead: "mati",
  rate_limited: "kena rate limit",
  quota_exhausted: "kuota habis",
  auth_failed: "auth gagal",
  error: "error",
};

/**
 * Klasifikasi error upstream jadi kind kesehatan.
 * @param {{status?: number|null, message?: string}} err
 * @returns {"dead"|"rate_limited"|"quota_exhausted"|"auth_failed"|"error"}
 */
export function classifyUpstreamError(err = {}) {
  const status = typeof err.status === "number" ? err.status : null;
  const msg = String(err.message || "").toLowerCase();
  const quotaWords = /quota|insufficient_quota|billing|payment required|exhausted|out of credit|balance/;
  if (status === 402 || (status === 400 && quotaWords.test(msg))) return "quota_exhausted";
  if (status === 401 || status === 403) return "auth_failed";
  if (status === 429) return quotaWords.test(msg) ? "quota_exhausted" : "rate_limited";
  if (status === 404 || /model not found|not_found|no such model|unknown model/.test(msg)) return "dead";
  return "error";
}

/** Kelas error yang aman disimpan/ditampilkan (tanpa body, tanpa token). */
export function errorClass(err = {}) {
  const status = typeof err.status === "number" ? err.status : null;
  if (status) return `HTTP ${status}`;
  const msg = String(err.message || "");
  if (/timeout|timed out|abort/i.test(msg)) return "timeout";
  if (/econnrefused|enotfound|eai_again|network/i.test(msg)) return "network error";
  return "error";
}

/** Pisah "provider/model" -> { provider, model }. */
export function splitModelId(modelStr) {
  const s = String(modelStr || "");
  const i = s.indexOf("/");
  if (i <= 0) return { provider: s || "unknown", model: s };
  return { provider: s.slice(0, i), model: s.slice(i + 1) };
}

/**
 * Kanonikalisasi provider+model ke kunci yang dipakai traffic hook
 * (getModelInfo: alias "ag" -> "antigravity", prefix provider-node "stub"
 * -> id node). WAJIB dipakai di semua jalur baca/tulis kesehatan: tanpa ini
 * filter routing mencari "ag/..." di map yang kuncinya "antigravity/..."
 * dan model mati lolos (terbukti live 2026-12-01, combo tes-fase6-skip-mati2).
 * Fail-open: bila resolusi gagal, kembalikan apa adanya.
 */
export async function canonicalProviderModel(provider, model) {
  try {
    const full = model && String(model).includes("/") ? model : `${provider}/${model}`;
    const info = await getModelInfo(full);
    if (info?.provider && info?.model) return { provider: info.provider, model: info.model };
  } catch { /* fall through */ }
  return { provider, model };
}

async function notify(kind, provider, model, errorCls) {
  const dedupKey = `${provider}|${model}|${kind}`;
  try {
    const existing = await findActiveNotification(dedupKey);
    if (existing) return existing;
    const title = `Model ${KIND_LABEL[kind] || kind}: ${provider}/${model}`;
    const message =
      kind === "dead"
        ? `Model ${provider}/${model} tidak ditemukan (404) 3x berturut-turut. Model ini dilewati routing sampai sehat lagi.`
        : kind === "quota_exhausted"
          ? `Kuota ${provider}/${model} habis. Model ini dilewati routing sampai kuota pulih.`
          : kind === "auth_failed"
            ? `Auth ${provider}/${model} gagal (${errorCls}). Periksa key/token akun ini. Model dilewati routing.`
            : kind === "rate_limited"
              ? `Model ${provider}/${model} kena rate limit (${errorCls}) 3x berturut-turut. Dilewati routing sementara.`
              : `Model ${provider}/${model} error (${errorCls}) 3x berturut-turut. Dilewati routing sementara.`;
    const row = await createNotification({ kind, provider, model, title, message, dedupKey });
    // Fase D (item 36): SATU event bus — notifikasi baru mengalir ke webhook.
    // Fire-and-forget: jangan pernah menunda / menggagalkan pencatatan health.
    void emitYurEvent({ event: `model.${kind}`, kind, provider, model, title, message, status: "active", dedupKey });
    return row;
  } catch {
    return null;
  }
}

/**
 * Catat satu kegagalan traffic/scan untuk satu model.
 * @returns {Promise<object|null>} baris health terbaru
 */
export async function recordModelFailure({ provider, model, kind, error, quotaRemaining = null, latencyMs = null, connectionId = null, source = "traffic" } = {}) {
  if (!provider || !model) return null;
  try {
    ({ provider, model } = await canonicalProviderModel(provider, model));
    const resolvedKind = kind || classifyUpstreamError(error || {});
    const errorCls = errorClass(error || {});
    const current = (await getModelHealth(provider, model)) || { consecutiveFailures: 0, status: "healthy" };
    const failures = (current.consecutiveFailures || 0) + 1;
    const row = await upsertModelHealth({
      provider, model,
      status: resolvedKind,
      consecutiveFailures: failures,
      lastError: errorCls,
      quotaRemaining,
    });
    // Fase 0 (item 19): sampel rollup kesehatan (sumber traffic/probe).
    recordHealthSampleFireAndForget({ provider, model, connectionId, ok: false, latencyMs, errorKind: resolvedKind, source });
    if (failures >= HEALTH_FAILURE_THRESHOLD) {
      await notify(resolvedKind, provider, model, errorCls);
    }
    return row;
  } catch {
    return null;
  }
}

/**
 * Catat satu keberhasilan untuk satu model: reset kegagalan beruntun;
 * bila sebelumnya bermasalah, tutup notifikasi aktif + catat "pulih".
 */
export async function recordModelSuccess({ provider, model, quotaRemaining = null, latencyMs = null, connectionId = null, source = "traffic" } = {}) {
  if (!provider || !model) return null;
  try {
    ({ provider, model } = await canonicalProviderModel(provider, model));
    const current = await getModelHealth(provider, model);
    if (!current) {
      // Fase 0 (item 19): sampel rollup kesehatan (sumber traffic/probe).
      recordHealthSampleFireAndForget({ provider, model, connectionId, ok: true, latencyMs, source });
      return await upsertModelHealth({ provider, model, status: "healthy", consecutiveFailures: 0, lastError: null, quotaRemaining });
    }
    const wasUnhealthy = current.status !== "healthy" || (current.consecutiveFailures || 0) > 0;
    const row = await upsertModelHealth({
      provider, model, status: "healthy", consecutiveFailures: 0, lastError: null, quotaRemaining,
    });
    // Fase 0 (item 19): sampel rollup kesehatan (sumber traffic/probe).
    recordHealthSampleFireAndForget({ provider, model, connectionId, ok: true, latencyMs, source });
    if (wasUnhealthy && current.status !== "healthy") {
      await resolveNotifications({ provider, model });
      try {
        const title = `Model pulih: ${provider}/${model}`;
        const message = `Model ${provider}/${model} sudah merespons lagi dan kembali dipakai routing.`;
        const dedupKey = `${provider}|${model}|recovered|${Date.now()}`;
        await createNotification({ kind: "recovered", provider, model, title, message, dedupKey });
        // Fase D (item 36): event pulih ke webhook (fire-and-forget).
        void emitYurEvent({ event: "model.recovered", kind: "recovered", provider, model, title, message, status: "recovered", dedupKey });
      } catch { /* notifikasi pulih boleh gagal diam-diam */ }
    }
    return row;
  } catch {
    return null;
  }
}

/**
 * Apakah model ini boleh dipakai routing sekarang?
 * - mati: TIDAK, sampai ada sukses yang memulihkan.
 * - kuota habis / auth gagal / rate limit / error: TIDAK selama 30 menit
 *   sejak cek terakhir (scope koneksi, bukan model — #269).
 * - sehat / tidak ada data: YA.
 */
export function isRoutable(provider, model, healthMap = null) {
  const row = healthMap ? healthMap.get(`${provider}/${model}`) : null;
  if (!row) return true;
  if (row.status === "healthy") return true;
  if (row.status === "dead") return false;
  // 9RouterX #269: auth_failed / quota_exhausted are usually scoped to one
  // connection/key, not the model — blocking forever poisons sibling
  // accounts and can never recover (skipped models never succeed). Treat
  // them as transient like rate_limited; the per-connection modelLock in
  // auth.js still rests the offending credential immediately.
  const last = row.lastCheckedAt ? Date.parse(row.lastCheckedAt) : 0;
  if (Number.isFinite(last) && Date.now() - last < TRANSIENT_SKIP_MS) return false;
  return true;
}

/**
 * Fase 8 — Apakah model ini diblokir karena MASKING (bukan kesehatan)?
 * Hanya verdict "palsu" (atau quarantined=1) yang memblokir keras.
 * "Curiga" TIDAK memblokir — routing tetap boleh memakai bila tidak ada
 * alternatif, tapi dicatat sebagai peringatan di log keputusan.
 * Tanpa data masking = boleh (fail-open).
 */
export function isMaskingBlocked(provider, model, maskingMap = null) {
  const row = maskingMap ? maskingMap.get(`${provider}/${model}`) : null;
  if (!row) return false;
  return row.verdict === "palsu" || row.quarantined === 1;
}

export function isMaskingSuspect(provider, model, maskingMap = null) {
  const row = maskingMap ? maskingMap.get(`${provider}/${model}`) : null;
  return !!row && row.verdict === "curiga";
}

/**
 * Saring daftar model "provider/model" ke yang routable.
 * Fail-open: bila health tidak bisa dibaca, kembalikan daftar apa adanya.
 * Bila SEMUA tersaring, kembalikan daftar apa adanya (lebih baik mencoba
 * daripada menolak mentah-mentah) — pemanggil mencatatnya di log.
 */
export async function filterUnhealthyModels(models) {
  if (!Array.isArray(models) || models.length === 0) return models;
  try {
    const map = getModelHealthMapSync();
    const kept = [];
    for (const m of models) {
      const { provider, model } = splitModelId(m);
      const canon = await canonicalProviderModel(provider, model);
      if (isRoutable(canon.provider, canon.model, map)) kept.push(m);
    }
    return kept.length > 0 ? kept : models;
  } catch {
    return models;
  }
}
