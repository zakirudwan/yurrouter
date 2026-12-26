// YurShield Batch 2 — override store: single-use, TTL 5 menit, 128-bit.
//
// Token hanya dikembalikan SEKALI saat dibuat; yang disimpan di memori
// hanya hash sha256-nya. Override tidak pernah melonggarkan masking: data
// tetap dikirim bermask; override hanya menurunkan blok yang bisa di-mask
// (credential) menjadi `masked` + lanjut. `yurshieldAllowRawOverride`
// selalu false dan tidak bisa diaktifkan.
//
// Pemakaian: token dikirim klien di header
// `x-yurrouter-yurshield-override` (HEADER_OVERRIDE).

import crypto from "node:crypto";
import { HEADER_OVERRIDE } from "./constants.js";

export const YURSHIELD_OVERRIDE_TTL_MS = 5 * 60 * 1000; // 5 menit
export const YURSHIELD_OVERRIDE_TOKEN_BYTES = 16; // 128-bit
export const YURSHIELD_OVERRIDE_TOKEN_HEX_LENGTH = YURSHIELD_OVERRIDE_TOKEN_BYTES * 2;
export const YURSHIELD_OVERRIDE_MAX_ENTRIES = 1000;
export const YURSHIELD_OVERRIDE_HEADER = HEADER_OVERRIDE;

const TOKEN_RE = new RegExp(`^[0-9a-f]{${YURSHIELD_OVERRIDE_TOKEN_HEX_LENGTH}}$`);

/** @type {Map<string, {createdAt:number, expiresAt:number, reason:string, providerId:string|null, model:string|null}>} */
const overrides = new Map();

function hashToken(token) {
  return crypto.createHash("sha256").update(`yurshield-override:${token}`).digest("hex");
}

function pruneExpiredOverrides(now) {
  for (const [key, rec] of overrides) {
    if (rec.expiresAt <= now) overrides.delete(key);
  }
}

function clampText(value, max) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

/**
 * Buat satu override baru.
 * @param {{ reason?: string, providerId?: string|null, model?: string|null,
 *           now?: number, ttlMs?: number }} [opts]
 * @returns {{ token: string, expiresAt: string, ttlMs: number, singleUse: true,
 *             header: string }}
 */
export function createYurShieldOverride(opts = {}) {
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const ttlMs =
    typeof opts.ttlMs === "number" && Number.isFinite(opts.ttlMs) && opts.ttlMs > 0
      ? Math.min(Math.floor(opts.ttlMs), YURSHIELD_OVERRIDE_TTL_MS)
      : YURSHIELD_OVERRIDE_TTL_MS;
  pruneExpiredOverrides(now);
  while (overrides.size >= YURSHIELD_OVERRIDE_MAX_ENTRIES) {
    const oldest = overrides.keys().next().value;
    overrides.delete(oldest);
  }
  const token = crypto.randomBytes(YURSHIELD_OVERRIDE_TOKEN_BYTES).toString("hex");
  const expiresAt = now + ttlMs;
  overrides.set(hashToken(token), {
    createdAt: now,
    expiresAt,
    reason: clampText(opts.reason, 500) || "",
    providerId: clampText(opts.providerId, 160),
    model: clampText(opts.model, 200),
  });
  return {
    token,
    expiresAt: new Date(expiresAt).toISOString(),
    ttlMs,
    singleUse: true,
    header: HEADER_OVERRIDE,
  };
}

/**
 * Konsumsi token override (single-use: setiap percobaan menghapus token,
 * valid atau tidak, supaya tidak bisa di-replay). Mengembalikan record
 * non-rahasia bila valid, atau null.
 *
 * @param {string|null|undefined} token
 * @param {{ now?: number, providerId?: string|null, model?: string|null }} [opts]
 */
export function consumeYurShieldOverride(token, opts = {}) {
  if (typeof token !== "string") return null;
  const trimmed = token.trim().toLowerCase();
  if (!TOKEN_RE.test(trimmed)) return null;
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  const key = hashToken(trimmed);
  const rec = overrides.get(key);
  if (!rec) return null;
  overrides.delete(key);
  if (rec.expiresAt <= now) return null;
  if (rec.providerId && opts.providerId && rec.providerId !== opts.providerId) return null;
  if (rec.model && opts.model && rec.model !== opts.model) return null;
  return {
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    reason: rec.reason,
    providerId: rec.providerId,
    model: rec.model,
  };
}

/** Apakah token ada dan masih berlaku (tanpa mengonsumsi). */
export function peekYurShieldOverride(token, opts = {}) {
  if (typeof token !== "string") return false;
  const trimmed = token.trim().toLowerCase();
  if (!TOKEN_RE.test(trimmed)) return false;
  const rec = overrides.get(hashToken(trimmed));
  if (!rec) return false;
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  return rec.expiresAt > now;
}

export function countActiveYurShieldOverrides(now = Date.now()) {
  pruneExpiredOverrides(now);
  return overrides.size;
}

export function clearYurShieldOverridesForTest() {
  overrides.clear();
}

/** Ambil token override dari Headers/objek header (null bila tidak ada). */
export function extractYurShieldOverrideToken(request) {
  const headers = request?.headers;
  if (!headers) return null;
  let value = null;
  if (typeof headers.get === "function") {
    value = headers.get(HEADER_OVERRIDE);
  } else if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === HEADER_OVERRIDE) {
        value = Array.isArray(v) ? v[0] : v;
        break;
      }
    }
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}
