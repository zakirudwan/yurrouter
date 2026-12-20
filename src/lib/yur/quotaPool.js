// YurRouter Fase C (item 20) — quota pool bersama + reservasi atomik.
//
// Pool = satu (provider, model) di freeCatalog — batas kuotanya dari
// katalog, pemakaiannya dijumlahkan dari SEMUA koneksi (freeQuota),
// dan reservasi aktif mengurangi sisa. Strategi quota-share mengurutkan
// anggota combo menurut sisa pool (lihat strategies.js) dan mereservasi
// token SEBELUM tiap percobaan, supaya request paralel tidak
// over-commit pool yang sama.
//
// Reservasi dibuat dalam SATU transaksi sync (pola db.transaction()
// di usageRepo.js — better-sqlite3 sync, tanpa yield di tengah
// transaksi): cek sisa + insert terjadi atomik; dua request paralel
// tidak bisa sama-sama lolos bila sisanya hanya cukup untuk satu.
// Bila reservasi gagal (sisa kurang), pemanggil tetap lanjut TANPA
// reservasi (fail-open, dicatat sebagai peringatan) — reservasi adalah
// pelindung, bukan gerbang keras.
//
// TTL reservasi 10 menit: reservasi yang tidak dikonfirmasi/dilepas
// (mis. proses mati di tengah jalan) kedaluwarsa dan dibersihkan
// secara malas (lazy) pada reserve berikutnya.

import { getAdapter } from "@/lib/db/driver.js";
import { listFreeQuotaStates, listFreeCatalogEntries } from "@/lib/db/repos/freePoolRepo.js";
import { canonicalProviderId } from "@/sse/services/comboSteps.js";
import { collectSignals } from "./scorer.js";
import { getMaskingStatusMapSync } from "@/lib/db/index.js";
import { filterMaskedModelStrings } from "./scanGuard.js";

export const QUOTA_RESERVE_TTL_MS = 10 * 60 * 1000;

/** Kunci pool dari "provider/model" (provider dikanonikalisasi). */
export function poolKeyOf(modelStr) {
  const [provider, ...rest] = String(modelStr).split("/");
  return `${canonicalProviderId(provider)}/${rest.join("/")}`;
}

/** Estimasi token satu request chat (prompt + max_tokens). */
export function estimateRequestTokens(body) {
  const signals = collectSignals(body);
  const promptTokens = Math.max(1, Math.ceil((signals.totalChars || 0) / 4));
  const completionTokens = typeof body?.max_tokens === "number" ? body.max_tokens : 1024;
  return promptTokens + completionTokens;
}

/**
 * Sisa pool: { limit, used, reserved, remaining, remainingFrac }.
 * limit dari freeCatalog (satu baris per provider+model); used =
 * jumlah pemakaian semua koneksi; reserved = reservasi aktif.
 * null bila tidak ada data kuota sama sekali.
 */
export async function getPoolUsage(poolKey) {
  const [provider, ...rest] = String(poolKey).split("/");
  const modelId = rest.join("/");
  const [states, catalog] = await Promise.all([
    listFreeQuotaStates().catch(() => []),
    listFreeCatalogEntries({ provider }).catch(() => []),
  ]);
  const entry = (catalog || []).find((e) => e.modelId === modelId);
  if (!entry) return null;
  const mine = (states || []).filter((s) => s.provider === provider && s.modelId === modelId);
  if (!mine.length && !entry) return null;
  let used = 0;
  let limit = null;
  // Batas pool: metrik paling ketat yang diketahui (tpm lalu tpd).
  const tpmLimit = entry.tpmLimit ?? null;
  const tpdLimit = entry.tpdLimit ?? null;
  if (typeof tpmLimit === "number" && tpmLimit > 0) {
    limit = tpmLimit;
    used = mine.reduce((n, s) => n + (s.tpmUsed ?? 0), 0);
  } else if (typeof tpdLimit === "number" && tpdLimit > 0) {
    limit = tpdLimit;
    used = mine.reduce((n, s) => n + (s.tpdUsed ?? 0), 0);
  } else {
    return null; // tanpa limit yang diketahui, pool tidak terukur
  }
  const reservedMap = await getPoolReservedMap();
  const reserved = reservedMap.get(poolKey) ?? 0;
  const remaining = Math.max(0, limit - used - reserved);
  return { limit, used, reserved, remaining, remainingFrac: limit > 0 ? remaining / limit : null };
}

/** Peta poolKey -> token yang sedang direservasi (status active, belum kedaluwarsa). */
export async function getPoolReservedMap() {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const rows = db.all(
    `SELECT poolKey, COALESCE(SUM(tokens), 0) AS reserved FROM yurQuotaReservations WHERE status = 'active' AND expiresAt > ? GROUP BY poolKey`,
    [now]
  );
  return new Map(rows.map((r) => [r.poolKey, r.reserved ?? 0]));
}

/**
 * Reservasi token secara ATOMIK: dalam satu transaksi — bersihkan yang
 * kedaluwarsa, hitung sisa pool, insert hanya bila cukup.
 * @returns {Promise<{id, poolKey, tokens}|null>} null bila sisa kurang.
 */
export async function reserveQuota(poolKey, tokens) {
  const db = await getAdapter();
  const key = poolKeyOf(poolKey);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + QUOTA_RESERVE_TTL_MS).toISOString();
  let reservation = null;
  db.transaction(() => {
    db.run(`UPDATE yurQuotaReservations SET status = 'expired' WHERE status = 'active' AND expiresAt <= ?`, [nowIso]);
    const [provider, ...rest] = key.split("/");
    const modelId = rest.join("/");
    const catalog = db.get(`SELECT tpmLimit, tpdLimit FROM freeCatalog WHERE provider = ? AND modelId = ?`, [provider, modelId]);
    if (!catalog) return; // tanpa entri katalog, pool tidak terukur — jangan reservasi
    let limit = null;
    let used = 0;
    if (typeof catalog.tpmLimit === "number" && catalog.tpmLimit > 0) {
      limit = catalog.tpmLimit;
      used = db.get(`SELECT COALESCE(SUM(tpmUsed), 0) AS u FROM freeQuota WHERE provider = ? AND modelId = ?`, [provider, modelId])?.u ?? 0;
    } else if (typeof catalog.tpdLimit === "number" && catalog.tpdLimit > 0) {
      limit = catalog.tpdLimit;
      used = db.get(`SELECT COALESCE(SUM(tpdUsed), 0) AS u FROM freeQuota WHERE provider = ? AND modelId = ?`, [provider, modelId])?.u ?? 0;
    } else {
      return;
    }
    const reserved = db.get(
      `SELECT COALESCE(SUM(tokens), 0) AS r FROM yurQuotaReservations WHERE poolKey = ? AND status = 'active' AND expiresAt > ?`,
      [key, nowIso]
    )?.r ?? 0;
    if (limit - used - reserved < tokens) return; // sisa kurang — tanpa baris
    const info = db.run(
      `INSERT INTO yurQuotaReservations(poolKey, tokens, status, createdAt, expiresAt) VALUES(?, ?, 'active', ?, ?)`,
      [key, tokens, nowIso, expiresIso]
    );
    reservation = { id: info.lastInsertRowid, poolKey: key, tokens };
  });
  return reservation;
}

/** Lepas reservasi (percobaan gagal) — kuota kembali ke pool. */
export async function releaseQuota(id) {
  const db = await getAdapter();
  db.run(`UPDATE yurQuotaReservations SET status = 'released' WHERE id = ? AND status = 'active'`, [id]);
}

/** Konfirmasi reservasi (percobaan sukses) — pemakaian nyata dicatat terpisah oleh free-pool. */
export async function confirmQuota(id) {
  const db = await getAdapter();
  db.run(`UPDATE yurQuotaReservations SET status = 'confirmed' WHERE id = ? AND status = 'active'`, [id]);
}

/**
 * Resolusi combo virtual quotaShared-*.
 * Slug = provider ("quotaShared-antigravity") atau provider/model
 * ("quotaShared-antigravity/gemini-2.5-flash"). Anggota = entri
 * freeCatalog yang aktif + routable untuk provider itu (batas kuota
 * pool dibaca dari katalog yang sama).
 */
export async function resolveQuotaSharedMembers(slug) {
  if (!slug) return [];
  const [rawProvider, ...rest] = String(slug).split("/");
  const provider = canonicalProviderId(rawProvider);
  const modelFilter = rest.join("/") || null;
  const entries = await listFreeCatalogEntries({ provider, status: "active" }).catch(() => []);
  const members = (entries || [])
    .filter((e) => (e.routable === 1 || e.routable === true) && (!modelFilter || e.modelId === modelFilter))
    .map((e) => `${e.provider}/${e.modelId}`);
  // Scan2/4 D: anggota palsu/quarantined tidak pernah melayani.
  try {
    return filterMaskedModelStrings(members, getMaskingStatusMapSync()).kept;
  } catch {
    return members;
  }
}

/**
 * Bungkus handler percobaan combo dengan reservasi kuota pool.
 * Dipakai cabang combo (chat.js) bila strategi efektif quota-share:
 * reservasi SEBELUM mencoba model, konfirmasi bila respons ok,
 * lepas bila gagal/error. Reservasi gagal = lanjut tanpa reservasi
 * (fail-open) + peringatan log.
 */
export function withQuotaReservation(handleSingleModel, { body, comboName, log }) {
  const estTokens = estimateRequestTokens(body);
  return async (b, modelStr) => {
    let reservation = null;
    try {
      reservation = await reserveQuota(modelStr, estTokens);
    } catch { reservation = null; }
    if (!reservation && log) {
      log.warn("CHAT", `Combo "${comboName}" quota-share: reservasi ${estTokens} token untuk ${modelStr} gagal (sisa pool kurang / tanpa data kuota) — lanjut tanpa reservasi`);
    }
    let res;
    try {
      res = await handleSingleModel(b, modelStr);
    } catch (e) {
      if (reservation) await releaseQuota(reservation.id).catch(() => {});
      throw e;
    }
    if (reservation) {
      if (res?.ok) await confirmQuota(reservation.id).catch(() => {});
      else await releaseQuota(reservation.id).catch(() => {});
    }
    return res;
  };
}
