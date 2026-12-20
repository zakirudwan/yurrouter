// YurRouter Scan2/4 — penjaga bersama scan: pin keras, lock kanonik,
// semaphore global, drain mapLimit, filter masking.
//
// Scan adalah fitur YurRouter sendiri (nol padanan upstream terbukti
// spec): pin trafik OmniRoute (preferredConnectionId/header) TIDAK
// diubah — strict hanya jalur internal scan/probe. Antre scan ditolak
// eksplisit (409 target sama / 429 cap global), tidak pernah antre
// diam-diam membakar kuota.

import { parseModel } from "open-sse/services/model.js";

export const MAX_CONCURRENT_SCANS = 2;
export const SCAN_RETRY_AFTER_SEC = 60;

export function scanError(status, code, message, extra = {}) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  Object.assign(e, extra);
  return e;
}

/**
 * connectionId absen (null/undefined) = rotasi normal. Hadir tapi
 * invalid (bukan string / kosong / whitespace / terlalu panjang)
 * = 400 — tidak pernah diam-diam jatuh ke rotasi.
 */
export function validateConnectionPin(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw scanError(400, "invalidConnectionId", "connectionId harus string");
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || /\s/.test(trimmed)) {
    throw scanError(400, "invalidConnectionId", "connectionId tidak valid");
  }
  return trimmed;
}

/**
 * Normalisasi target scan: trim, provider/model wajib, slash
 * pinggir dibuang. Model case DIPERTAHANKAN persis.
 */
export function normalizeScanTarget(provider, model) {
  if (typeof provider !== "string" || typeof model !== "string") {
    throw scanError(400, "invalidScanTarget", "provider dan model wajib diisi");
  }
  let p = provider.trim();
  let m = model.trim();
  // Provider yang ikut membawa slash ("ag/gemini") menyatu:
  // segmen pertama provider, sisanya awalan model.
  if (p.includes("/")) {
    const i = p.indexOf("/");
    const rest = p.slice(i + 1).replace(/^\/+|\/+$/g, "");
    p = p.slice(0, i);
    if (rest) m = m ? `${rest}/${m.replace(/^\/+/, "")}` : rest;
  }
  p = p.replace(/^\/+|\/+$/g, "").trim();
  m = m.replace(/^\/+/, "").trim();
  if (!p || !m) {
    throw scanError(400, "invalidScanTarget", "provider dan model wajib diisi");
  }
  return { provider: p, model: m };
}

/**
 * Resolusi kanonik lewat getModelInfo(provider/model): alias,
 * prefix node, dan case provider menyatu ke satu kunci
 * `provider\0model`. Resolve gagal = 503 fail-closed (scan tidak
 * jalan dengan kunci tebakan yang bisa lolos lock ganda).
 */
export async function resolveCanonicalScanTarget(provider, model, { getModelInfo = null } = {}) {
  const norm = normalizeScanTarget(provider, model);
  const resolve = getModelInfo || (await import("@/sse/services/model.js")).getModelInfo;
  let info = null;
  try {
    info = await resolve(`${norm.provider}/${norm.model}`);
    // Case provider: "AG/..." tidak dikenal resolver alias huruf
    // kecil — coba bentuk lowercase, pakai bila ter-resolve.
    if ((!info?.provider || info.provider === norm.provider)
      && norm.provider !== norm.provider.toLowerCase()) {
      const lower = await resolve(`${norm.provider.toLowerCase()}/${norm.model}`);
      if (lower?.provider && lower.provider !== norm.provider.toLowerCase()) info = lower;
      else if (lower?.provider) info = { provider: norm.provider.toLowerCase(), model: norm.model };
    }
  } catch {
    throw scanError(503, "scanTargetUnresolved",
      `Target scan ${norm.provider}/${norm.model} tidak bisa diresolusi`);
  }
  if (!info?.provider || typeof info.provider !== "string" || !info.provider.trim()) {
    throw scanError(503, "scanTargetUnresolved",
      `Target scan ${norm.provider}/${norm.model} tidak bisa diresolusi`);
  }
  const canonProvider = info.provider.trim();
  // Model case dipertahankan dari input ternormalisasi.
  return {
    provider: canonProvider,
    model: norm.model,
    key: `${canonProvider}\0${norm.model}`,
  };
}

// Lock per target kanonik + semaphore global. Cek+add SINKRON
// (tanpa await di antaranya) sesudah resolusi kanonik selesai:
// dua pemanggil bersamaan tidak bisa sama-sama lolos. Pin/claim/
// kind tidak masuk kunci — light/full/onboarding/liveness/sampling
// target sama selalu 409, masking beda target maks 2 bersamaan.
const activeKeys = new Set();
let activeCount = 0;

export async function acquireScanSlot({ provider, model, kind = "masking", getModelInfo = null } = {}) {
  const canon = await resolveCanonicalScanTarget(provider, model, { getModelInfo });
  // ── blok sinkron: jangan sisipkan await di sini ──
  if (activeKeys.has(canon.key)) {
    throw scanError(409, "scanAlreadyRunning",
      `Scan ${canon.provider}/${canon.model} sedang berjalan — tunggu selesai.`);
  }
  if (activeCount >= MAX_CONCURRENT_SCANS) {
    throw scanError(429, "scanCapacityExceeded",
      `Scan bersamaan sudah ${MAX_CONCURRENT_SCANS} — coba lagi nanti.`,
      { retryAfterSec: SCAN_RETRY_AFTER_SEC });
  }
  activeKeys.add(canon.key);
  activeCount += 1;
  // ── akhir blok sinkron ──
  let released = false;
  return {
    ...canon,
    kind,
    release() {
      if (released) return;
      released = true;
      activeKeys.delete(canon.key);
      activeCount -= 1;
    },
  };
}

export async function withScanSlot(opts, fn) {
  const slot = await acquireScanSlot(opts);
  try {
    return await fn(slot);
  } finally {
    slot.release();
  }
}

/**
 * mapLimit yang men-drain: kegagalan satu tugas menghentikan
 * tugas BARU, tapi semua yang sudah jalan ditunggu selesai
 * (allSettled) sebelum error pertama dilempar ulang — nol probe
 * yatim yang menulis hasil sesudah scan dinyatakan gagal.
 */
export async function mapLimitDrain(tasks, limit = 2) {
  const out = new Array(tasks.length);
  // limit NaN/bukan angka = default 2 (bukan nol worker yang pulang
  // dengan lubang undefined); pecahan dibulatkan ke bawah, min 1.
  const n = Number(limit);
  const cap = Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 2;
  let i = 0;
  let stopped = false;
  let hasError = false;
  let firstError = null;
  const workers = Array.from(
    { length: Math.min(cap, tasks.length) },
    async () => {
      while (!stopped && i < tasks.length) {
        const idx = i;
        i += 1;
        try {
          out[idx] = await tasks[idx]();
        } catch (e) {
          // hasError terpisah: throw null/0/"" tetap error pertama
          // yang wajib dilempar ulang persis, bukan tertelan truthiness.
          if (!hasError) { hasError = true; firstError = e; }
          stopped = true;
        }
      }
    },
  );
  await Promise.allSettled(workers);
  if (hasError) throw firstError;
  return out;
}

// ─── Masking enforcement bersama ──────────────────────────────────────────

/** quarantined legacy "1"/true sama otoritatifnya dengan 1. */
export function isQuarantinedValue(value) {
  return value === 1 || value === "1" || value === true;
}

export function isMaskingBlockedRow(row) {
  if (!row) return false;
  return row.verdict === "palsu" || isQuarantinedValue(row.quarantined);
}

export function isMaskingSuspectRow(row) {
  return !!row && row.verdict === "curiga" && !isMaskingBlockedRow(row);
}

/** Baris masking untuk "provider/model" (alias provider dikanonikkan). */
export function maskingRowFor(modelStr, maskingMap) {
  if (!maskingMap || typeof modelStr !== "string") return null;
  const direct = maskingMap.get(modelStr);
  if (direct) return direct;
  const parsed = parseModel(modelStr);
  if (parsed?.provider && parsed?.model) {
    return maskingMap.get(`${parsed.provider}/${parsed.model}`) || null;
  }
  return null;
}

/**
 * Saring daftar "provider/model": palsu/quarantined dibuang,
 * curiga dipertahankan tapi ditandai (turun prioritas di pemanggil).
 */
export function filterMaskedModelStrings(models, maskingMap) {
  const kept = [];
  const dropped = [];
  const suspect = [];
  for (const m of models || []) {
    const row = maskingRowFor(m, maskingMap);
    if (isMaskingBlockedRow(row)) dropped.push(m);
    else {
      kept.push(m);
      if (isMaskingSuspectRow(row)) suspect.push(m);
    }
  }
  return { kept, dropped, suspect };
}
