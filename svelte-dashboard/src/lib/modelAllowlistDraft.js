// Draft allowlist per koneksi v2 (Batch D) — pola RTK (rtkDraft.js):
// draft diangkat ke parent per conn.id supaya bertahan saat editor
// unmount, logika murni di sini supaya bisa dites tanpa render Svelte.
// Semantik satu sumber dengan legacy: validate/warning/enforced dari
// src/shared/utils/modelAllowlist.js, parse/payload/ringkasan dari
// enabledModelsEditor.js — tidak ada salinan aturan di v2.

import {
  validateEnabledModels,
  enabledModelsCurationWarning,
  isAllowlistEnforcedProvider,
  normalizeModelIdForAllowlist,
} from "../../../src/shared/utils/modelAllowlist.js";
import {
  providerAllowlistSummary,
  matchingDisabledEntries,
  disabledKeysWithEntries,
  planDisableAll,
  knownDisabledKeys,
  normalizedDuplicateGroups,
  defaultModelOutsideList,
  parseEnabledModelsText,
  formatEnabledModelsText,
  countInvalidEnabledEntries,
  buildEnabledModelsUpdate,
  connectionAllowlistSummary,
  isModelDisabledForUi,
} from "../../../src/shared/utils/enabledModelsEditor.js";

export {
  providerAllowlistSummary,
  matchingDisabledEntries,
  disabledKeysWithEntries,
  planDisableAll,
  knownDisabledKeys,
  normalizedDuplicateGroups,
  defaultModelOutsideList,
  validateEnabledModels,
  enabledModelsCurationWarning,
  isAllowlistEnforcedProvider,
  parseEnabledModelsText,
  formatEnabledModelsText,
  countInvalidEnabledEntries,
};

/** Draft awal dari koneksi tersimpan. */
export function draftFromConnection(connection) {
  const value = connection?.providerSpecificData?.enabledModels;
  const explicit = Array.isArray(value)
    ? value.length > 0
    : value !== undefined && value !== null;
  if (!explicit) return { mode: "all", text: "" };
  return { mode: "only", text: formatEnabledModelsText(value) };
}

/** Dirty semantik vs tersimpan (bukan keberadaan draft). */
export function isAllowlistDraftDirty(draft, connection) {
  if (!draft) return false;
  const saved = draftFromConnection(connection);
  if (draft.mode !== saved.mode) return true;
  if (draft.mode === "all") return false;
  const parsed = parseEnabledModelsText(draft.text);
  const original = connection?.providerSpecificData?.enabledModels;
  // Teks invalid/kosong pada mode only selalu dirty (blokir simpan,
  // bukan diam-diam kembali ke tersimpan).
  if (!parsed.ok || parsed.value.length === 0) return true;
  return !(
    Array.isArray(original)
    && original.length === parsed.value.length
    && original.every((entry, i) => entry === parsed.value[i])
  );
}

/**
 * Payload simpan HANYA { providerSpecificData: { enabledModels } }
 * (omit = payload null, tidak ada yang dikirim; kosong mode only =
 * error). Kunci PSD lain tidak disentuh — backend merge per kunci.
 */
export function buildAllowlistPayload(draft, connection) {
  const update = buildEnabledModelsUpdate({
    mode: draft?.mode,
    text: draft?.text,
    original: connection?.providerSpecificData?.enabledModels,
  });
  if (!update.ok) return { ok: false, error: update.error };
  if (update.omit) return { ok: true, omit: true, payload: null };
  return {
    ok: true,
    payload: { providerSpecificData: { enabledModels: update.value } },
  };
}

/** Label chip per koneksi (anti-merge) + penanda draft. */
export function allowlistChipLabel(connection, draft) {
  const base = draft && isAllowlistDraftDirty(draft, connection)
    ? (() => {
        const parsed = parseEnabledModelsText(draft.text);
        return draft.mode === "all"
          ? "Semua model (passthrough)"
          : `Hanya ${parsed.ok ? parsed.value.length : 0} model`;
      })()
    : connectionAllowlistSummary(connection, connection?.provider).label;
  return draft && isAllowlistDraftDirty(draft, connection)
    ? `${base} · belum tersimpan`
    : base;
}

/** Hapus draft hanya bila identik referensinya (pola RTK). */
export function clearAllowlistDraftIfSame(drafts, connectionId, draft) {
  if (!drafts || drafts[connectionId] !== draft) return drafts;
  const rest = { ...drafts };
  delete rest[connectionId];
  return rest;
}

/**
 * Pangkas draft basi sesudah koneksi segar dimuat: draft tidak dirty
 * vs tersimpan terbaru dan draft koneksi hilang dibuang; draft dirty
 * dipertahankan. connectionsById: { [conn.id]: connection }.
 */
export function pruneAllowlistDrafts(drafts, connectionsById) {
  const out = {};
  for (const [id, draft] of Object.entries(drafts || {})) {
    const connection = connectionsById?.[id];
    if (!draft || !connection) continue;
    if (isAllowlistDraftDirty(draft, connection)) out[id] = draft;
  }
  return out;
}

/**
 * Kunci tulis disabledModels: node compatible memakai providerId
 * mentah (sama legacy providerStorageAlias), provider lain alias
 * registry. Prefix node hanya kunci baca/pencocokan, bukan tulis.
 */
export function disabledStorageAlias({ providerId, alias, isCompatible } = {}) {
  if (isCompatible) return providerId;
  return alias || providerId;
}

/**
 * Kunci disabled dikenal selain kunci tulis yang ber-entri — tampil
 * read-only di panel (menghapusnya lewat aktifkan-semua/per-model,
 * bukan edit langsung per kunci).
 */
export function otherDisabledKeys(disabledByAlias, keys, storageAlias) {
  if (!disabledByAlias || typeof disabledByAlias !== "object") return [];
  const known = new Set(knownDisabledKeys(keys).map((k) => k.toLowerCase()));
  const storage = String(storageAlias || "").trim().toLowerCase();
  return Object.entries(disabledByAlias)
    .filter(([key, entries]) => known.has(key.trim().toLowerCase())
      && key.trim().toLowerCase() !== storage
      && Array.isArray(entries) && entries.length > 0)
    .map(([key, ids]) => ({ key, ids: [...ids] }));
}

/**
 * Baris panel disabled per-provider (semua koneksi provider ini):
 * model katalog + entri disabled yatim (orphan, tidak ada di katalog)
 * + entri kanonik search/fetch. disabled ternormalisasi semua kunci.
 */
export function disabledPanelRows({ modelIds = [], disabledByAlias = {}, keys = [] } = {}) {
  const prefixes = keys;
  const catalogNormalized = new Set(
    modelIds.map((id) => normalizeModelIdForAllowlist(id, prefixes)).filter(Boolean),
  );
  const rows = modelIds.map((id) => ({
    id,
    disabled: isModelDisabledForUi(id, disabledByAlias, keys, prefixes),
    orphan: false,
    searchFetch: id === "search" || id === "fetch",
  }));
  const known = new Set(knownDisabledKeys(keys).map((k) => k.toLowerCase()));
  const seenOrphan = new Set();
  for (const [key, entries] of Object.entries(disabledByAlias || {})) {
    if (!known.has(key.trim().toLowerCase()) || !Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry !== "string" || !entry.trim()) continue;
      const normalized = normalizeModelIdForAllowlist(entry, prefixes);
      if (!normalized || catalogNormalized.has(normalized) || seenOrphan.has(normalized)) continue;
      seenOrphan.add(normalized);
      rows.push({
        id: entry.trim(),
        disabled: true,
        orphan: true,
        searchFetch: normalized === "search" || normalized === "fetch",
      });
    }
  }
  return rows;
}
