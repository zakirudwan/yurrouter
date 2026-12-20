// Helper murni editor enabledModels + disabled UI (Batch D, 20 Des
// 2026). Satu sumber semantik editor legacy (EditConnectionModal) dan
// v2 (modelAllowlistDraft): parse teks, payload omit/null/value,
// ringkasan per koneksi anti-merge, dan pencocokan disabled
// ternormalisasi. Tanpa import berat — hanya modelAllowlist.js yang
// sama murninya (pelajaran mock Batch A).
//
// Anti-merge: enabledModels adalah milik SATU koneksi. Ringkasan
// provider hanya menghitung koneksi; union model antar koneksi tidak
// pernah dibuat di sini karena passthrough satu koneksi berarti
// provider bisa melayani model apa pun (explicitEnabledSet null).

import {
  validateEnabledModels,
  isAllowlistEnforcedProvider,
  normalizeModelIdForAllowlist,
  disabledSetFor,
} from "./modelAllowlist.js";

export const ENABLED_MODELS_MAX = 500;

/**
 * Parse teks editor: entri dipisah baris dan/atau koma, trim, kosong
 * diabaikan. Validasi persis backend (validateEnabledModels: maks 500
 * entri mentah, dedupe persis, verbatim trim saja — case/suffix/
 * prefix tidak diubah). count = entri mentah non-kosong (untuk N/500).
 */
export function parseEnabledModelsText(text) {
  const raw = String(text ?? "")
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const checked = validateEnabledModels(raw);
  if (!checked.ok) return { ok: false, error: checked.error, count: raw.length };
  return { ok: true, value: checked.value, count: raw.length };
}

/** Teks editor dari nilai tersimpan: hanya entri valid yang tampil. */
export function formatEnabledModelsText(value) {
  if (!Array.isArray(value)) return "";
  return value
    .filter((entry) => typeof entry === "string" && entry.trim())
    .map((entry) => entry.trim())
    .join("\n");
}

/**
 * Jumlah entri warisan tidak valid. Absen (undefined/null) = 0;
 * non-array yang hadir = 1 (daftar rusak); array = entri non-string/
 * kosong. Editor memperingatkan ini, tidak membuangnya diam-diam.
 */
export function countInvalidEnabledEntries(value) {
  if (value === undefined || value === null) return 0;
  if (!Array.isArray(value)) return 1;
  return value.filter(
    (entry) => typeof entry !== "string" || !entry.trim(),
  ).length;
}

function sameStringArray(a, b) {
  return Array.isArray(a) && Array.isArray(b)
    && a.length === b.length
    && a.every((entry, i) => entry === b[i]);
}

/**
 * Keputusan tulis editor: { ok:true, omit:true } (tidak mengirim
 * enabledModels), { ok:true, value:null } (clear eksplisit), 
 * { ok:true, value:[...] }, atau { ok:false, error }.
 * Mode "only" (Hanya model ini) kosong adalah ERROR — menulis []
 * berarti passthrough semua model, kebalikan maksud user.
 * Mode "all" (Semua model) dari explicit/warisan rusak = null;
 * dari absen/[] = omit (sudah passthrough, tidak ada yang diubah).
 * Mode "only" yang persis sama dengan tersimpan valid = omit.
 */
export function buildEnabledModelsUpdate({ mode, text, original } = {}) {
  if (mode === "all") {
    const explicit = Array.isArray(original)
      ? original.length > 0
      : original !== undefined && original !== null;
    return explicit ? { ok: true, value: null } : { ok: true, omit: true };
  }
  const parsed = parseEnabledModelsText(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.value.length === 0) {
    return {
      ok: false,
      error: "Daftar model kosong: isi minimal satu model, atau pilih Semua model.",
    };
  }
  if (sameStringArray(parsed.value, original)) return { ok: true, omit: true };
  return { ok: true, value: parsed.value };
}

/**
 * Gabung keputusan editor ke providerSpecificData cabang lain
 * (Azure/Cloudflare/AWS/region): omit mengembalikan PSD apa adanya
 * (termasuk undefined), value/null menimpa hanya kunci enabledModels.
 */
export function mergeEnabledModelsIntoPsd(psd, update) {
  if (!update || update.omit) return psd;
  return { ...(psd || {}), enabledModels: update.value };
}

/**
 * Ringkasan jujur SATU koneksi: passthrough (absen/[] = semua model),
 * enforced (provider scope Batch A: di luar daftar diblokir routing
 * chat), curation (provider lain: kurasi listing, searchViaChat/OCR
 * tetap menegakkan modelnya — teks penuh di banner kurasi), broken
 * (ada entri invalid warisan; semua invalid = 0 model diizinkan).
 */
export function connectionAllowlistSummary(connection, providerId) {
  const value = connection?.providerSpecificData?.enabledModels;
  if (value === undefined || value === null
    || (Array.isArray(value) && value.length === 0)) {
    return {
      kind: "passthrough", count: 0, invalidCount: 0,
      label: "Semua model (passthrough)",
    };
  }
  const invalidCount = countInvalidEnabledEntries(value);
  const valid = Array.isArray(value)
    ? value.filter((e) => typeof e === "string" && e.trim()).length
    : 0;
  if (invalidCount > 0) {
    return {
      kind: "broken", count: valid, invalidCount,
      label: valid === 0
        ? "Daftar model tidak valid — 0 model diizinkan, perbaiki di Edit"
        : `${valid} model, ${invalidCount} entri tidak valid — perbaiki di Edit`,
    };
  }
  if (isAllowlistEnforcedProvider(providerId)) {
    return {
      kind: "enforced", count: valid, invalidCount: 0,
      label: `Hanya ${valid} model — di luar daftar diblokir`,
    };
  }
  return {
    kind: "curation", count: valid, invalidCount: 0,
    label: `Kurasi ${valid} model (listing; search/OCR tetap menegakkan modelnya)`,
  };
}

/**
 * Ringkasan provider: HANYA hitungan koneksi + peringatan passthrough.
 * Sengaja tidak memuat union model — chip model selalu per koneksi.
 */
export function providerAllowlistSummary(connections, providerId) {
  const conns = Array.isArray(connections) ? connections : [];
  let explicit = 0;
  let passthrough = 0;
  let broken = 0;
  for (const conn of conns) {
    const kind = connectionAllowlistSummary(conn, providerId).kind;
    if (kind === "passthrough") passthrough += 1;
    else if (kind === "broken") { broken += 1; explicit += 1; }
    else explicit += 1;
  }
  const parts = [`${explicit} dari ${conns.length} koneksi dibatasi daftar model`];
  if (passthrough > 0 && explicit > 0) {
    parts.push(`${passthrough} koneksi passthrough (semua model) — provider tetap bisa melayani model di luar daftar koneksi lain`);
  }
  if (broken > 0) parts.push(`${broken} koneksi daftarnya tidak valid`);
  return {
    total: conns.length, explicit, passthrough, broken,
    label: parts.join("; "),
  };
}

/** Kunci disabled dikenal: dedupe trim, urutan pertama. */
export function knownDisabledKeys(keys) {
  const seen = new Set();
  const out = [];
  for (const key of Array.isArray(keys) ? keys : []) {
    if (typeof key !== "string" || !key.trim()) continue;
    const trimmed = key.trim();
    if (seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    out.push(trimmed);
  }
  return out;
}

/**
 * Apakah model dinonaktifkan untuk UI: ternormalisasi (case, [1m],
 * suffix (level), prefix dikenal) di bawah semua kunci dikenal —
 * persis disabledSetFor backend/picker. disabledByAlias dari
 * GET /api/models/disabled tanpa alias (peta utuh).
 */
export function isModelDisabledForUi(modelId, disabledByAlias, keys, prefixes = keys) {
  const normalized = normalizeModelIdForAllowlist(modelId, prefixes);
  if (!normalized) return false;
  return disabledSetFor(disabledByAlias, keys, prefixes).has(normalized);
}

/**
 * Entri tersimpan yang cocok ternormalisasi dengan modelId, sebagai
 * { key, id } verbatim — DELETE per entri ini mengaktifkan model di
 * semua kunci dikenal tanpa clear-all kunci lain.
 */
export function matchingDisabledEntries(disabledByAlias, keys, modelId, prefixes = keys) {
  const normalized = normalizeModelIdForAllowlist(modelId, prefixes);
  if (!normalized || !disabledByAlias || typeof disabledByAlias !== "object") return [];
  const known = new Set(knownDisabledKeys(keys).map((k) => k.toLowerCase()));
  const out = [];
  for (const [key, entries] of Object.entries(disabledByAlias)) {
    if (!known.has(key.trim().toLowerCase()) || !Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (normalizeModelIdForAllowlist(entry, prefixes) === normalized) {
        out.push({ key, id: entry });
      }
    }
  }
  return out;
}

/**
 * Nama kunci tersimpan (varian case apa adanya) yang dikenal dan
 * ber-entri — target aktifkan-semua. Kunci provider lain tidak ikut.
 */
export function disabledKeysWithEntries(disabledByAlias, keys) {
  if (!disabledByAlias || typeof disabledByAlias !== "object") return [];
  const known = new Set(knownDisabledKeys(keys).map((k) => k.toLowerCase()));
  return Object.entries(disabledByAlias)
    .filter(([key, entries]) => known.has(key.trim().toLowerCase())
      && Array.isArray(entries) && entries.length > 0)
    .map(([key]) => key);
}

/** Pecah ids jadi chunk <=500 (batas POST /api/models/disabled). */
export function chunkDisabledIds(ids, size = ENABLED_MODELS_MAX) {
  const list = Array.isArray(ids) ? ids : [];
  const chunks = [];
  for (let i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
  return chunks;
}

/**
 * Rencana nonaktifkan-semua: lewati yang sudah disabled ternormalisasi
 * dan duplikat ternormalisasi, lalu chunk <=500. ids verbatim pertama.
 */
export function planDisableAll(ids, disabledByAlias, keys, prefixes = keys) {
  const disabled = disabledSetFor(disabledByAlias, keys, prefixes);
  const seen = new Set();
  const planned = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    if (typeof id !== "string" || !id.trim()) continue;
    const normalized = normalizeModelIdForAllowlist(id, prefixes);
    if (!normalized || disabled.has(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    planned.push(id.trim());
  }
  return { ids: planned, chunks: chunkDisabledIds(planned) };
}

/** Kelompok entri yang duplikat sesudah normalisasi (peringatan lunak). */
export function normalizedDuplicateGroups(entries, prefixes = []) {
  const byNormalized = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const normalized = normalizeModelIdForAllowlist(entry, prefixes);
    if (!normalized) continue;
    if (!byNormalized.has(normalized)) byNormalized.set(normalized, []);
    byNormalized.get(normalized).push(entry);
  }
  return [...byNormalized.values()].filter((group) => group.length > 1);
}

/** defaultModel koneksi di luar daftar terbatas (peringatan lunak). */
export function defaultModelOutsideList(defaultModel, entries, prefixes = []) {
  if (typeof defaultModel !== "string" || !defaultModel.trim()) return false;
  const list = Array.isArray(entries) ? entries : [];
  if (list.length === 0) return false;
  const normalized = normalizeModelIdForAllowlist(defaultModel, prefixes);
  if (!normalized) return false;
  return !list.some(
    (entry) => normalizeModelIdForAllowlist(entry, prefixes) === normalized,
  );
}
