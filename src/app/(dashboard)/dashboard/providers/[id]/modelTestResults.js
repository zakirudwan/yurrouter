// YurRouter — masa hidup tanda hasil tes model (centang OK / error) di
// kartu model halaman provider. Tanda ini hanya umpan balik sesaat:
// tampil selama scan berjalan, lalu hilang beberapa detik setelah hasil
// terakhir/scan selesai. Ia TIDAK diturunkan dari record tes persisten
// server, jadi keluar provider / server mati / muat ulang tidak
// membuatnya menempel lagi (record persisten tetap bisa dilihat di
// menu gear model sebagai "Last test").

/** Berapa lama tanda hasil tes bertahan setelah hasil/scan selesai. */
export const MODEL_TEST_RESULT_TTL_MS = 8000;

/**
 * Buang hasil tes untuk modelIds dari peta { [modelId]: "ok"|"error" }.
 * Mengembalikan peta yang sama (referensi identik) bila tidak ada yang
 * berubah, supaya setState tidak memicu render sia-sia.
 */
export function expireModelTestResults(results, modelIds) {
  const base = results && typeof results === "object" ? results : {};
  const ids = (Array.isArray(modelIds) ? modelIds : [modelIds]).filter(
    (id) => id != null && Object.prototype.hasOwnProperty.call(base, id),
  );
  if (ids.length === 0) return base;
  const next = { ...base };
  for (const id of ids) delete next[id];
  return next;
}
