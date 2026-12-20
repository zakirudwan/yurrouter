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
  listModelHealth, deleteModelHealth, getProviderConnections, getProviderNodes,
} from "@/lib/db/index.js";
import { getModelInfo } from "@/sse/services/model.js";
import { emitYurEvent } from "./webhookBus.js";

export const HEALTH_FAILURE_THRESHOLD = 3;
export const TRANSIENT_SKIP_MS = 30 * 60 * 1000;
// Fix B (19 Des 2026): health lama / provider yang sudah tidak ada tidak
// boleh tampil merah aktif selamanya. Baris >24 jam tanpa cek ulang =
// stale (ditandai, timestamp scan tetap tampil). Prune konservatif:
// yatim (provider tidak dikenal lagi) >24 jam, merah transien >7 hari,
// dead >30 hari. Sehat lama hanya ditandai stale, tidak dihapus.
export const HEALTH_STALE_MS = 24 * 60 * 60 * 1000;
export const ORPHAN_HEALTH_PRUNE_MS = 24 * 60 * 60 * 1000;
export const UNHEALTHY_HEALTH_PRUNE_MS = 7 * 24 * 60 * 60 * 1000;
export const DEAD_HEALTH_PRUNE_MS = 30 * 24 * 60 * 60 * 1000;
// Status dead memblokir routing, tapi tidak selamanya: setelah 7 hari
// model boleh dicoba lagi (sukses memulihkan, gagal mencatat ulang) —
// tanpa expiry, satu 404 lama mem-poison model permanen.
export const DEAD_HEALTH_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
export const NO_CREDENTIALS = "no_credentials";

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
  no_credentials: "tanpa API key — tidak dites",
};

/**
 * Klasifikasi error upstream jadi kind kesehatan.
 * @param {{status?: number|null, message?: string}} err
 * @returns {"dead"|"rate_limited"|"quota_exhausted"|"auth_failed"|"error"}
 */
export function classifyUpstreamError(err = {}) {
  const status = typeof err.status === "number" ? err.status : null;
  const msg = String(err.message || "").toLowerCase();
  // Fix C: probe tanpa kredensial sama sekali bukan kegagalan model.
  // Frasa persis dari router sendiri (chat.js/auth.js), dicek SEBELUM
  // 404->dead / 401->auth_failed supaya tidak jadi merah palsu.
  if (/no (active )?credentials for( provider)?:/.test(msg) || /^missing api key\.?$/.test(msg.trim())) return NO_CREDENTIALS;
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
/** Nilai kredensial benar-benar ada (string non-kosong / objek non-kosong). */
function credentialPresent(value) {
  if (typeof value === "string") return value.trim().length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

/**
 * Ada koneksi aktif yang benar-benar membawa kredensial untuk provider ini?
 * Bentuk sah bukan cuma apiKey/accessToken/refreshToken: mimoPassToken
 * (Xiaomi MiMo sesi), copilotToken (GitHub), idToken (OIDC/Codex/Grok,
 * top-level atau providerSpecificData), dan storageState (ChatGPT web,
 * objek cookie atau string JSON-nya) juga kredensial tersimpan sah.
 */
export function hasUsableCredential(connections = []) {
  const fields = [
    "apiKey", "accessToken", "refreshToken",
    "mimoPassToken", "copilotToken", "idToken", "storageState",
  ];
  return (connections || []).some((c) => {
    if (!c || c.isActive === false) return false;
    const psd = c.providerSpecificData || {};
    return fields.some((f) => credentialPresent(c[f]) || credentialPresent(psd[f]));
  });
}

export async function recordModelFailure({ provider, model, kind, error, quotaRemaining = null, latencyMs = null, connectionId = null, source = "traffic" } = {}) {
  if (!provider || !model) return null;
  try {
    ({ provider, model } = await canonicalProviderModel(provider, model));
    let resolvedKind = kind || classifyUpstreamError(error || {});
    // Fix C: probe/scan yang ditolak 401/403 padahal TIDAK ADA API key
    // tersimpan aktif (mis. provider no-auth, model premium butuh key)
    // = tidak dites, bukan auth_failed. Key tersimpan yang ditolak
    // upstream tetap auth_failed; traffic tidak diubah.
    // P2-2: frasa persis "Missing API key" terklasifikasi no_credentials,
    // tapi bila key tersimpan aktif ADA, frasa itu berarti key tersebut
    // ditolak/tidak terkirim — tetap auth_failed, bukan netral. Frasa
    // router "No active credentials for provider: ..." adalah pernyataan
    // router sendiri (tidak ada yang aktif) — tetap no_credentials
    // walau ada baris koneksi berkredensial.
    const exactMissingApiKey = /^missing api key\.?$/i.test(String(error?.message || "").trim());
    if ((resolvedKind === "auth_failed" && source === "probe")
      || (resolvedKind === NO_CREDENTIALS && exactMissingApiKey)) {
      try {
        const conns = await getProviderConnections({ provider });
        const usable = hasUsableCredential(conns);
        if (resolvedKind === "auth_failed" && !usable) resolvedKind = NO_CREDENTIALS;
        else if (resolvedKind === NO_CREDENTIALS && usable) resolvedKind = "auth_failed";
      } catch { /* gagal cek = pertahankan label awal (fail-closed) */ }
    }
    if (resolvedKind === NO_CREDENTIALS) {
      // Netral: bukan kegagalan — tidak menaikkan hitungan gagal, tidak
      // notifikasi, tidak sampel health matrix. Notifikasi merah lama
      // untuk model ini ditutup (sudah terbukti palsu/basi).
      const row = await upsertModelHealth({
        provider, model, status: NO_CREDENTIALS, consecutiveFailures: 0,
        lastError: "tanpa API key — tidak dites", quotaRemaining,
      });
      await resolveNotifications({ provider, model }).catch(() => {});
      return row;
    }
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
  if (row.status === "healthy" || row.status === NO_CREDENTIALS) return true;
  if (row.status === "dead") {
    const lastDead = row.lastCheckedAt ? Date.parse(row.lastCheckedAt) : NaN;
    // Expiry dead: blokir kedaluwarsa setelah DEAD_HEALTH_EXPIRY_MS.
    return Number.isFinite(lastDead) && Date.now() - lastDead >= DEAD_HEALTH_EXPIRY_MS;
  }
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
  // quarantined legacy "1"/true sama otoritatifnya dengan 1.
  return row.verdict === "palsu"
    || row.quarantined === 1 || row.quarantined === "1" || row.quarantined === true;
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

// ─── Fix B: stale / yatim / prune ─────────────────────────────────────────

function healthAgeMs(row, now) {
  const last = row?.lastCheckedAt ? Date.parse(row.lastCheckedAt) : NaN;
  return Number.isFinite(last) ? now - last : null;
}

/**
 * Anotasi satu baris health untuk tampilan (murni, tanpa DB).
 * ctx.activeProviders: provider yang bisa melayani sekarang (koneksi
 * aktif / no-auth tersedia). ctx.knownProviders: provider yang masih
 * dikenal (koneksi tersimpan walau nonaktif, provider-node, no-auth).
 * stale = yatim, tidak aktif, atau >24 jam tanpa cek ulang.
 * displayStatus "stale" beda jelas dari merah aktif; status asli +
 * lastCheckedAt tetap terbawa untuk label "STALE · AUTH GAGAL · <waktu>".
 */
export function annotateHealthRow(row, { now = Date.now(), activeProviders = new Set(), knownProviders = new Set() } = {}) {
  const orphan = !knownProviders.has(row.provider);
  const ageMs = healthAgeMs(row, now);
  const stale = orphan || !activeProviders.has(row.provider) || ageMs === null || ageMs > HEALTH_STALE_MS;
  const displayStatus = row.status === NO_CREDENTIALS ? NO_CREDENTIALS : stale ? "stale" : row.status;
  return { ...row, orphan, stale, ageMs, displayStatus };
}

/** Prune konservatif (murni): hanya baris yang terbukti basi/yatim. */
export function shouldPruneHealthRow(row, ctx = {}) {
  const { now = Date.now(), knownProviders = new Set() } = ctx;
  const ageMs = healthAgeMs(row, now);
  const orphan = !knownProviders.has(row.provider);
  if (orphan && (ageMs === null || ageMs > ORPHAN_HEALTH_PRUNE_MS)) return true;
  if (ageMs === null) return false;
  if (row.status === "dead") return ageMs > DEAD_HEALTH_PRUNE_MS;
  if (row.status !== "healthy" && row.status !== NO_CREDENTIALS) {
    return ageMs > UNHEALTHY_HEALTH_PRUNE_MS;
  }
  return false;
}

/**
 * Daftar health untuk dashboard: prune yatim/basi konservatif (sekali
 * per muat halaman Scan), sisanya teranotasi stale/orphan/displayStatus.
 * Provider no-auth free dianggap hidup persis seperti jalur virtual
 * auth.js (FREE_PROVIDERS noAuth, kecuali semua koneksi tersimpan
 * nonaktif = deactivated). Fail-open: gagal baca konteks = baris apa
 * adanya teranotasi umur saja, tanpa prune.
 */
export async function listAnnotatedModelHealth({ now = Date.now() } = {}) {
  const rows = await listModelHealth();
  let activeProviders = new Set();
  let knownProviders = new Set();
  let contextOk = false;
  try {
    const [connections, nodes] = await Promise.all([getProviderConnections(), getProviderNodes()]);
    const storedByProvider = new Map();
    for (const c of connections || []) {
      if (!c?.provider) continue;
      knownProviders.add(c.provider);
      if (c.isActive !== false) activeProviders.add(c.provider);
      const stats = storedByProvider.get(c.provider) || { total: 0, active: 0 };
      stats.total += 1;
      if (c.isActive !== false) stats.active += 1;
      storedByProvider.set(c.provider, stats);
    }
    for (const n of nodes || []) if (n?.id) knownProviders.add(n.id);
    const { FREE_PROVIDERS } = await import("@/shared/constants/providers.js");
    for (const [id, entry] of Object.entries(FREE_PROVIDERS || {})) {
      if (!entry?.noAuth) continue;
      const stored = storedByProvider.get(id);
      if (stored && stored.active === 0) continue; // deactivated
      knownProviders.add(id);
      activeProviders.add(id);
    }
    contextOk = true;
  } catch { /* fail-open di bawah */ }
  const ctx = { now, activeProviders, knownProviders };
  const kept = [];
  let pruned = 0;
  for (const row of rows || []) {
    if (contextOk && shouldPruneHealthRow(row, ctx)) {
      try {
        await deleteModelHealth(row.provider, row.model);
        await resolveNotifications({ provider: row.provider, model: row.model }).catch(() => {});
        pruned += 1;
        continue;
      } catch { /* gagal prune = tampilkan teranotasi, jangan hilang diam-diam */ }
    }
    kept.push(contextOk ? annotateHealthRow(row, ctx) : annotateHealthRow(row, {
      now,
      activeProviders: new Set([row.provider]),
      knownProviders: new Set([row.provider]),
    }));
  }
  return { rows: kept, pruned };
}
