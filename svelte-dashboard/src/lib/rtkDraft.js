// Draft RTK per combo (v2) — logika murni picker, paritas legacy
// PipelineConfigCard.js: pipeline.rtk { enabled, style, maxLines,
// filters?, categories? } (backend normalizePipeline di
// src/lib/yur/pipelineSettings.js). Draft diangkat ke parent combos
// supaya bertahan saat <details> ditutup/dibuka (komponen picker
// dihancurkan {#if openRtk}).
//
// Semantik allowlist sama legacy/backend:
// - filters undefined = semua filter aktif.
// - categories hanya dari API/legacy; picker menulis satu dimensi
//   (filters), jadi categories HANYA dihapus bila filter benar-benar
//   diubah (filtersTouched) — mengubah enabled/style/maxLines saja
//   tidak boleh menghapus categories diam-diam.
// - filters + categories bersamaan = AND (intersection), sama runtime
//   isFilterEnabled backend: filter yang terfilter kategori TIDAK
//   aktif walau ada di daftar filters.
// - rtk:true = opt-in polos nyala (asSection/asConfigObject backend),
//   bukan mati.
//
// Draft adalah snapshot: draft yang tidak dirty TIDAK boleh disimpan
// di parent (cancel/toggle-balik menghapusnya) supaya pipeline yang
// berubah dari luar (legacy/tab lain) tidak jadi dirty palsu.

// Cerminan RTK_STYLES backend pipelineSettings.js (tes mengunci sama).
export const RTK_STYLES = Object.freeze([
  "caveman-lite",
  "caveman",
  "caveman-ultra",
  "terse",
  "terse-ultra",
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

// Section rtk tersimpan: true -> {} (opt-in polos), object -> object,
// selain itu null (absen/mati) — sama asSection backend.
function rtkSection(pipeline) {
  const rtk = pipeline?.rtk;
  if (rtk === true) return {};
  return isPlainObject(rtk) ? rtk : null;
}

// categories tersimpan: undefined = tidak ada dimensi kategori;
// array = daftar kategori; selain itu (string/object/angka, hanya
// bisa masuk direct-DB — PATCH menolak) = null penanda tidak valid,
// tidak boleh crash dan tidak boleh diklaim sebagai kategori apa pun.
function savedCategories(pipeline) {
  const rtk = rtkSection(pipeline);
  if (!rtk || rtk.categories === undefined) return undefined;
  return Array.isArray(rtk.categories) ? rtk.categories.map(String) : null;
}

export function clampRtkMaxLines(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.trunc(Math.min(10000, Math.max(0, n)));
}

function normalizeStyle(style) {
  return RTK_STYLES.includes(style) ? style : null;
}

/**
 * Draft awal dari pipeline tersimpan. Tanpa section rtk = default mati
 * (enabled false, tanpa style, maxLines 0, semua filter) supaya membuka
 * picker tidak menyalakan apa pun. filtersTouched selalu false di awal:
 * categories-only terbaca apa adanya, tidak disentuh sampai user
 * mengubah pilihan filter.
 */
export function draftFromPipeline(pipeline) {
  const rtk = rtkSection(pipeline);
  if (!rtk) {
    return { enabled: false, style: null, maxLines: 0, filters: undefined, filtersTouched: false };
  }
  return {
    // Section ada = opt-in; hanya enabled:false eksplisit yang mati
    // (sama normalizePipeline backend). rtk:true ikut nyala di sini.
    enabled: rtk.enabled !== false,
    style: normalizeStyle(rtk.style),
    maxLines: clampRtkMaxLines(rtk.maxLines),
    filters: Array.isArray(rtk.filters) ? [...rtk.filters] : undefined,
    filtersTouched: false,
  };
}

/**
 * Pilihan filter efektif TERSIMPAN: null = semua aktif, selain itu Set
 * id aktif. filters + categories bersamaan = intersection AND (sama
 * runtime backend). catalogFilters = [{id, category}] untuk menurunkan
 * dimensi kategori; tanpa katalog, kategori tidak bisa diturunkan jadi
 * hanya dimensi filters yang terbaca (chip menyebut kategorinya
 * terpisah). categories [] = tidak ada filter aktif. categories
 * non-array tidak valid: dimensi diabaikan di sini (runtime backend
 * juga tidak membatasi untuk skalar) dan chip menyebutnya tidak valid.
 */
export function savedRtkSelection(pipeline, catalogFilters = []) {
  const rtk = rtkSection(pipeline);
  if (!rtk) return null;
  const categories = savedCategories(pipeline);
  const byFilter = Array.isArray(rtk.filters) ? new Set(rtk.filters) : null;
  let byCategory = null;
  if (Array.isArray(categories)) {
    byCategory = new Set(
      (catalogFilters || []).filter((f) => categories.includes(f.category)).map((f) => f.id),
    );
  }
  if (byFilter && byCategory) return new Set([...byFilter].filter((id) => byCategory.has(id)));
  return byFilter || byCategory || null;
}

/**
 * Pilihan yang ditampilkan picker: HANYA dari draft bila filter
 * benar-benar disentuh (filtersTouched); selain itu turunan tersimpan
 * (intersection filters∩categories). Snapshot draft.filters tidak
 * boleh membypass kategori — toggle dari tampilan ini tidak akan
 * menyalakan filter yang sebelumnya mati via kategori.
 */
export function effectiveRtkSelection(draft, pipeline, catalogFilters = []) {
  if (draft?.filtersTouched) {
    return draft.filters === undefined ? null : new Set(draft.filters);
  }
  return savedRtkSelection(pipeline, catalogFilters);
}

// Normalisasi pilihan filter untuk perbandingan semantik: undefined
// (semua) dan daftar manual berisi seluruh katalog = sama-sama "semua".
function normalizeSelection(filters, allIds) {
  if (filters === undefined) return null;
  const set = new Set(filters);
  if (allIds.length > 0 && set.size === allIds.length && allIds.every((id) => set.has(id))) {
    return null;
  }
  return set;
}

function sameSelection(a, b, allIds) {
  const na = normalizeSelection(a, allIds);
  const nb = normalizeSelection(b, allIds);
  if (na === null || nb === null) return na === nb;
  return na.size === nb.size && [...na].every((id) => nb.has(id));
}

/**
 * Dirty = beda semantik dari tersimpan, bukan keberadaan draft:
 * toggle bolak-balik / pilih-semua-manual = tidak dirty; tanpa section
 * + draft default mati = tidak dirty (simpan no-op tidak boleh membuat
 * section/menyalakan RTK). Filter hanya dibandingkan bila disentuh;
 * menyentuh filter pada categories-only selalu dirty karena representasi
 * berubah (categories terhapus saat simpan).
 */
export function isRtkDraftDirty(draft, pipeline, allIds = []) {
  if (!draft) return false;
  const saved = draftFromPipeline(pipeline);
  if (Boolean(draft.enabled) !== saved.enabled) return true;
  if (normalizeStyle(draft.style) !== saved.style) return true;
  if (clampRtkMaxLines(draft.maxLines) !== saved.maxLines) return true;
  if (!draft.filtersTouched) return false;
  if (savedCategories(pipeline) !== undefined) return true;
  return !sameSelection(draft.filters, saved.filters, allIds || []);
}

/**
 * Gabung draft ke rtk tersimpan -> objek rtk baru. enabled/style/
 * maxLines selalu dari draft (style kosong/invalid = null, maxLines
 * clamp trunc 0..10000 sama backend). filters + categories hanya
 * diubah bila filtersTouched; selain itu dipertahankan apa adanya.
 * savedRtk true (opt-in polos) diperlakukan {}.
 */
export function applyRtkDraft(savedRtk, draft) {
  const out = { ...(savedRtk === true ? {} : isPlainObject(savedRtk) ? savedRtk : {}) };
  out.enabled = Boolean(draft?.enabled);
  out.style = normalizeStyle(draft?.style);
  out.maxLines = clampRtkMaxLines(draft?.maxLines);
  if (draft?.filtersTouched) {
    delete out.categories;
    if (draft.filters === undefined) delete out.filters;
    else out.filters = [...draft.filters];
  }
  return out;
}

/**
 * Hapus draft satu combo HANYA bila yang tersimpan di parent identik
 * (referensi sama) dengan draft yang baru selesai disimpan — edit baru
 * yang masuk saat simpan berjalan tidak boleh terhapus save pertama.
 */
export function clearRtkDraftIfSame(drafts, comboId, draft) {
  if (!drafts || drafts[comboId] !== draft) return drafts;
  const rest = { ...drafts };
  delete rest[comboId];
  return rest;
}

/**
 * Pangkas draft basi sesudah strategies segar dimuat: draft yang sudah
 * tidak dirty terhadap pipeline terbaru (berubah dari legacy/tab lain)
 * dibuang supaya tidak jadi dirty palsu/chip bohong; draft combo yang
 * sudah tidak ada ikut dibuang. Draft dirty dipertahankan.
 * pipelineByComboId: { [comboId]: pipeline|null } untuk combo yang ada.
 */
export function pruneRtkDrafts(drafts, pipelineByComboId, allIds = []) {
  const out = {};
  for (const [comboId, draft] of Object.entries(drafts || {})) {
    if (!draft || !(comboId in (pipelineByComboId || {}))) continue;
    if (isRtkDraftDirty(draft, pipelineByComboId[comboId] || null, allIds || [])) {
      out[comboId] = draft;
    }
  }
  return out;
}

/**
 * Label chip status RTK di summary <details>: jujur soal mati/nyala,
 * kedua dimensi allowlist (filters + categories bersamaan disebut
 * dua-duanya; dengan katalog hitungannya efektif intersection, tanpa
 * katalog tanpa klaim efektif), categories [] = 0 filter, categories
 * non-array = tidak valid, style, maxLines > 0, flag global mati, dan
 * draft belum tersimpan. Draft hanya menang untuk dimensi yang
 * disentuhnya; filter belum disentuh membaca tersimpan.
 */
export function rtkChipLabel({ pipeline = null, draft = null, globalRtkEnabled = null, allCount = 0, catalogFilters = [], dirty = false } = {}) {
  const effective = draft || draftFromPipeline(pipeline);
  const parts = [effective.enabled ? "RTK nyala" : "RTK mati"];
  const catalog = Array.isArray(catalogFilters) ? catalogFilters : [];
  const total = catalog.length > 0 ? catalog.length : allCount;
  if (effective.filtersTouched) {
    if (effective.filters === undefined) {
      parts.push(total > 0 ? `semua filter (${total})` : "semua filter");
    } else {
      parts.push(total > 0 ? `${effective.filters.length} dari ${total} filter` : `${effective.filters.length} filter`);
    }
  } else {
    const rtk = rtkSection(pipeline);
    const categories = savedCategories(pipeline);
    const savedFilters = rtk && Array.isArray(rtk.filters) ? rtk.filters : undefined;
    if (categories === null) {
      // Non-array: tidak crash, disebut tidak valid apa adanya.
      if (savedFilters !== undefined) {
        parts.push(total > 0 ? `${savedFilters.length} dari ${total} filter` : `${savedFilters.length} filter`);
      }
      parts.push("kategori tidak valid");
    } else if (Array.isArray(categories) && categories.length === 0) {
      parts.push("0 filter (kategori kosong)");
    } else if (Array.isArray(categories) && savedFilters !== undefined) {
      // Kedua dimensi: AND. Dengan katalog, hitungan efektif jujur.
      if (catalog.length > 0) {
        const count = savedRtkSelection(pipeline, catalog)?.size ?? 0;
        parts.push(`${count} dari ${total} filter ∩ kategori ${categories.join(", ")}`);
      } else {
        parts.push(`${savedFilters.length} filter ∩ kategori ${categories.join(", ")}`);
      }
    } else if (Array.isArray(categories)) {
      if (catalog.length > 0) {
        const count = savedRtkSelection(pipeline, catalog)?.size ?? 0;
        parts.push(`${count} dari ${total} filter (kategori ${categories.join(", ")})`);
      } else {
        parts.push(`kategori ${categories.join(", ")}`);
      }
    } else if (savedFilters !== undefined) {
      parts.push(total > 0 ? `${savedFilters.length} dari ${total} filter` : `${savedFilters.length} filter`);
    } else {
      parts.push(total > 0 ? `semua filter (${total})` : "semua filter");
    }
  }
  const style = normalizeStyle(effective.style);
  if (style) parts.push(style);
  const maxLines = clampRtkMaxLines(effective.maxLines);
  if (maxLines > 0) parts.push(`maks ${maxLines} baris`);
  if (globalRtkEnabled === false) parts.push("flag global mati");
  if (dirty) parts.push("belum tersimpan");
  return parts.join(" · ");
}
