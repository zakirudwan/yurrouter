// Provider free no-auth LLM di dashboard v2 (opencode, devin-cli,
// pollinations): tidak punya baris koneksi, backend menyediakan
// koneksi virtual "noauth" (src/sse/services/auth.js), dan pemilih
// model bersama sudah memunculkannya (lib/modelPicker.js: noAuth
// selalu ditawarkan, lalu provider deactivated dibuang). Helper ini
// pola yang sama untuk permukaan v2 yang membangun daftarnya sendiri
// dari katalog API: Chat (loadGroups), Evals (preselect), CLI Tools
// (saran model).
//
// Kriteria persis src/lib/yur/freeNoAuth.js di server: kategori free,
// noAuth, tidak hidden, serviceKinds memuat "llm" (tanpa deklarasi =
// llm). Syarat kategori menyingkirkan provider lokal no-auth
// (lm-studio dkk. — tetap butuh baris koneksi), hidden menyingkirkan
// mimo-free, syarat llm menyingkirkan media/search no-auth. Model
// statis LLM-nya disaring pemanggil dari daftar modelnya sendiri,
// jadi provider tanpa model statis tidak menghasilkan grup/saran.
//
// Deactivated dihormati: provider yang SEMUA baris koneksinya
// nonaktif tidak dimunculkan lagi. Provider tanpa baris koneksi sama
// sekali BUKAN deactivated — justru mereka yang ditambah di sini.

import { getDeactivatedProviderIds } from "../../../src/shared/utils/connectionStatus.js";

/**
 * Entri katalog free no-auth LLM yang hidup.
 * @param {Array} catalog Katalog dari GET /api/providers?catalog=1.
 * @param {Array} connections Semua koneksi (aktif + nonaktif) untuk
 *   deteksi deactivated.
 * @returns {Array} Entri katalog apa adanya, urutan katalog.
 */
export function freeNoAuthCatalogEntries(catalog, connections) {
  const deactivated = getDeactivatedProviderIds(connections);
  return (Array.isArray(catalog) ? catalog : []).filter(
    (entry) =>
      entry?.id &&
      entry.category === "free" &&
      entry.noAuth &&
      !entry.hidden &&
      (entry.serviceKinds || ["llm"]).includes("llm") &&
      !deactivated.has(entry.id)
  );
}

/**
 * Kunci pencocokan model statis untuk provider free no-auth hidup:
 * id + alias katalog (baris GET /api/models dikunci alias registry,
 * mis. "oc"/"dv"/"pol", bukan id provider).
 */
export function freeNoAuthModelKeys(catalog, connections) {
  const keys = new Set();
  for (const entry of freeNoAuthCatalogEntries(catalog, connections)) {
    keys.add(entry.id);
    if (entry.alias) keys.add(entry.alias);
  }
  return keys;
}
