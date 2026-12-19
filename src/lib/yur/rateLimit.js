// YurRouter Fase 9 — Rate limit /v1 per API key (rpm + tpm).
//
// - Sliding window 60 detik, in-memory per hash API key (state hilang saat
//   restart — batasnya perlindungan lonjakan, bukan kuota bulanan; kuota
//   per-key jangka panjang tetap di freeQuota Fase 4 / yurRoutingBudget
//   Fase 7). Pelanggaran dicatat persisten di yurRateLimitHits (audit).
// - rpm = request/menit. tpm = token/menit berdasarkan ESTIMASI token
//   request (prompt ≈ chars/4 + max_tokens bila ada) — token aktual
//   completion tidak diketahui sebelum request jalan, jadi tpm di sini
//   adalah penjaga pra-request; label "estimasi" dipakai di UI.
// - Default global di kv yur `rateLimit:defaults` { rpm, tpm, enabled };
//   override per key di kolom apiKeys.rpmLimit / tpmLimit (null = default).
// - Dashboard/login TIDAK PERNAH kena limit ini: enforcement hanya di
//   handler /v1 (sse handlers + /v1/models), bukan di proxy/dashboard.
// - Fail-open: bila DB/config gagal dibaca, request lolos (limit mati,
//   bukan layanan mati). Key yang tidak dikenal / tidak aktif tidak
//   di-limit di sini — lapisan auth yang menolaknya (401).

import crypto from "node:crypto";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { yurKv, recordRateLimitHit } from "@/lib/db/repos/yurRepo.js";
import { resolveValidApiKey } from "@/lib/yur/apiKeyAuth.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";

export const RATE_LIMIT_DEFAULTS = { rpm: 120, tpm: 200000, enabled: true };
export const RATE_LIMIT_WINDOW_MS = 60_000;

// keyHash -> { rpm: number[] (epoch ms), tpm: { windowStart, used } }
const windows = new Map();

let defaultsCache = { at: 0, value: null };

export function hashApiKeyForRateLimit(apiKey) {
  return crypto.createHash("sha256").update(String(apiKey || ""), "utf8").digest("hex");
}

export function resetRateLimitState() {
  windows.clear();
  defaultsCache = { at: 0, value: null };
}

export async function getRateLimitDefaults() {
  const now = Date.now();
  if (defaultsCache.value && now - defaultsCache.at < 60_000) return defaultsCache.value;
  let stored = null;
  try {
    stored = await yurKv.get("rateLimit:defaults");
  } catch {
    stored = null;
  }
  const merged = {
    rpm: Number.isFinite(stored?.rpm) && stored.rpm > 0 ? Math.floor(stored.rpm) : RATE_LIMIT_DEFAULTS.rpm,
    tpm: Number.isFinite(stored?.tpm) && stored.tpm > 0 ? Math.floor(stored.tpm) : RATE_LIMIT_DEFAULTS.tpm,
    enabled: stored?.enabled !== false,
  };
  defaultsCache = { at: now, value: merged };
  return merged;
}

export async function setRateLimitDefaults({ rpm, tpm, enabled } = {}) {
  const current = await getRateLimitDefaults();
  const next = {
    rpm: rpm === undefined || rpm === null ? current.rpm : Math.max(1, Math.floor(rpm)),
    tpm: tpm === undefined || tpm === null ? current.tpm : Math.max(1, Math.floor(tpm)),
    enabled: enabled === undefined ? current.enabled : enabled === true,
  };
  await yurKv.set("rateLimit:defaults", next);
  defaultsCache = { at: 0, value: null };
  return next;
}

export function resolveKeyLimits(apiKeyRecord, defaults) {
  return {
    rpm: Number.isFinite(apiKeyRecord?.rpmLimit) && apiKeyRecord.rpmLimit > 0
      ? Math.floor(apiKeyRecord.rpmLimit)
      : defaults.rpm,
    tpm: Number.isFinite(apiKeyRecord?.tpmLimit) && apiKeyRecord.tpmLimit > 0
      ? Math.floor(apiKeyRecord.tpmLimit)
      : defaults.tpm,
  };
}

/** Estimasi token chat: prompt ≈ chars/4 + max_tokens (bila ada). */
export function estimateChatTokens(body) {
  if (!body || typeof body !== "object") return 0;
  let chars = 0;
  const src = body.messages ?? body.input ?? body.prompt ?? "";
  try {
    chars = typeof src === "string" ? src.length : JSON.stringify(src).length;
  } catch {
    chars = 0;
  }
  const maxTokens = body.max_tokens ?? body.maxTokens ?? 0;
  return Math.ceil(chars / 4) + (Number.isFinite(maxTokens) ? Math.max(0, Math.floor(maxTokens)) : 0);
}

function getWindow(keyHash) {
  let w = windows.get(keyHash);
  if (!w) {
    w = { rpm: [], tpm: { windowStart: 0, used: 0 } };
    windows.set(keyHash, w);
  }
  return w;
}

/**
 * Cek + catat pemakaian. Murni (tanpa DB) bila `limits` diberikan — dipakai
 * tes. Bila `limits` kosong, baca default global (async).
 * Mengembalikan { allowed, kind?, limit?, retryAfterSec?, rpmUsed?, tpmUsed? }.
 */
export function checkRateLimit({ keyHash, estimatedTokens = 0, limits, now = Date.now() }) {
  const rpmLimit = limits?.rpm ?? RATE_LIMIT_DEFAULTS.rpm;
  const tpmLimit = limits?.tpm ?? RATE_LIMIT_DEFAULTS.tpm;
  const w = getWindow(keyHash);
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  w.rpm = w.rpm.filter((t) => t > windowStart);
  if (w.tpm.windowStart <= windowStart) {
    w.tpm = { windowStart: now, used: 0 };
  }
  if (w.rpm.length >= rpmLimit) {
    const retryAfterSec = Math.max(1, Math.ceil((w.rpm[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, kind: "rpm", limit: rpmLimit, retryAfterSec, rpmUsed: w.rpm.length, tpmUsed: w.tpm.used };
  }
  const est = Math.max(0, Math.floor(estimatedTokens || 0));
  if (est > 0 && w.tpm.used + est > tpmLimit) {
    const retryAfterSec = Math.max(1, Math.ceil((w.tpm.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, kind: "tpm", limit: tpmLimit, retryAfterSec, rpmUsed: w.rpm.length, tpmUsed: w.tpm.used };
  }
  w.rpm.push(now);
  w.tpm.used += est;
  return { allowed: true, rpmUsed: w.rpm.length, tpmUsed: w.tpm.used };
}

/**
 * Penjaga untuk handler /v1. Mengembalikan Response 429 bila limit
 * terlampaui, atau null bila request boleh jalan. Key yang tidak ada /
 * tidak dikenal / tidak aktif -> null (lapisan auth yang memutuskan).
 * Pencatatan hit 429 fire-and-forget (tidak memblokir response).
 */
export async function enforceV1RateLimit(request, { endpoint = "v1", estimatedTokens = 0 } = {}) {
  // Identitas = key valid pertama dari semua kandidat (Bearer basi
  // tidak menggeser hitungan dari x-api-key valid; cache per request
  // dibagi dengan lapisan auth/keyAccess).
  let resolved = null;
  try {
    resolved = await resolveValidApiKey(request, { loadRecord: getApiKeyByKey });
  } catch {
    return null; // fail-open: DB gagal -> jangan blokir layanan
  }
  if (!resolved) return null;
  const apiKey = resolved.key;
  const record = resolved.record;
  if (!record || record.isActive === false) return null;
  let defaults;
  try {
    defaults = await getRateLimitDefaults();
  } catch {
    defaults = RATE_LIMIT_DEFAULTS;
  }
  if (defaults.enabled === false) return null;
  const limits = resolveKeyLimits(record, defaults);
  const keyHash = hashApiKeyForRateLimit(apiKey);
  const result = checkRateLimit({ keyHash, estimatedTokens, limits });
  if (result.allowed) return null;
  recordRateLimitHit({
    apiKeyHash: keyHash,
    apiKeyName: record.name || null,
    endpoint,
    kind: result.kind,
    limitValue: result.limit,
    retryAfterSec: result.retryAfterSec,
  }).catch(() => {});
  const msg =
    result.kind === "tpm"
      ? `Rate limit terlampaui (token/menit, batas ${result.limit} token estimasi). Coba lagi setelah ${result.retryAfterSec} detik.`
      : `Rate limit terlampaui (request/menit, batas ${result.limit}). Coba lagi setelah ${result.retryAfterSec} detik.`;
  return errorResponse(HTTP_STATUS.RATE_LIMITED || 429, msg, {
    "Retry-After": String(result.retryAfterSec),
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": "0",
    "X-RateLimit-Reset": String(result.retryAfterSec),
  });
}
