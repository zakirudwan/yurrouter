// YurRouter — default model untuk halaman Evals (perbaikan 2 Des 2026).
//
// Masalah: pemilih model Evals mulai kosong (""), jadi tombol
// "Jalankan eval" tetap nonaktif walau checkbox persetujuan sudah
// dicentang — pengguna harus memilih model manual dulu.
//
// Aturan default (dipakai EvalsPageClient setelah daftar model
// tersedia):
//   1) model eval terakhir dari riwayat, bila masih ada di daftar
//      model yang ditawarkan pemilih;
//   2) bila tidak, model pertama yang tersedia;
//   3) bila daftar kosong, "" (pemilih tetap manual).
//
// Riwayat menyimpan provider apa adanya (id ATAU alias: "antigravity"
// dan "gc" sama-sama muncul), sementara nilai pemilih memakai alias
// ("ag/...", "gc/..."). Perbandingan dikanonisasi lewat
// resolveProviderId (ALIAS_TO_ID) supaya "antigravity/x" cocok dengan
// "ag/x". Nilai yang dikembalikan selalu nilai ASLI dari daftar
// (format pemilih), bukan nilai riwayat.

/**
 * Gabung daftar nilai model (urut dipertahankan, tanpa duplikat).
 * Dipakai pemuatan bertahap: daftar statis dipasang dulu, lalu hasil
 * live digabung saat tiba — tanpa menunggu fetch live terlambat.
 */
export function mergeModelValues(existing, additions) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(out);
  for (const list of Array.isArray(additions) ? additions : []) {
    for (const v of Array.isArray(list) ? list : []) {
      if (v && !seen.has(v)) { seen.add(v); out.push(v); }
    }
  }
  return out;
}

/**
 * Keputusan preselect berikutnya (murni, untuk efek di EvalsPageClient).
 *
 * AKAR BUG (2 Des 2026): daftar model dipasang SEKALI setelah SEMUA
 * fetch live selesai (Promise.all + satu setAvailableModels). Satu
 * koneksi lambat (gemini-cli ~7,4 dtk di data preview) menahan
 * preselect — halaman sempat dibaca sebelum jendela itu tertutup dan
 * pemilih tetap "Pilih model…". Perbaikan: daftar dipasang bertahap
 * (statis dulu, live digabung saat tiba), dan efek ini boleh
 * MENINGKATKAN nilai yang dipasangnya sendiri bila daftar bertambah
 * (mis. model eval terakhir tadinya hanya ada di katalog live) —
 * pilihan MANUAL pengguna tidak pernah ditimpa.
 *
 * @param {{modelValue: string, autoAppliedValue: string|null,
 *   availableModels: string[], lastEval: {provider: string, model: string}|null,
 *   resolveProviderId: (aliasOrId: string) => string}} args
 * @returns {string|null} nilai yang harus dipasang, atau null bila
 *   tidak ada perubahan.
 */
export function nextEvalPreselect({ modelValue, autoAppliedValue, availableModels, lastEval, resolveProviderId }) {
  const list = Array.isArray(availableModels) ? availableModels.filter(Boolean) : [];
  if (list.length === 0) return null;
  if (modelValue && modelValue !== autoAppliedValue) return null;
  const next = resolveEvalDefaultModel(lastEval, list, resolveProviderId);
  if (!next || next === modelValue) return null;
  return next;
}

/**
 * @param {{provider: string, model: string}|null} lastEval baris riwayat
 *   terbaru (atau null bila belum ada riwayat).
 * @param {string[]} available nilai model dari pemilih ("alias/id").
 * @param {(aliasOrId: string) => string} [resolveProviderId] alias/id ->
 *   id kanonis provider (default: identitas).
 * @returns {string} nilai model default ("" bila tidak ada yang tersedia).
 */
export function resolveEvalDefaultModel(lastEval, available, resolveProviderId) {
  const list = Array.isArray(available) ? available.filter(Boolean) : [];
  if (list.length === 0) return "";
  const resolve = typeof resolveProviderId === "function" ? resolveProviderId : (p) => p;
  if (lastEval?.provider && lastEval?.model) {
    const wantProvider = resolve(lastEval.provider);
    const found = list.find((v) => {
      const i = v.indexOf("/");
      if (i <= 0) return false;
      return resolve(v.slice(0, i)) === wantProvider && v.slice(i + 1) === lastEval.model;
    });
    if (found) return found;
  }
  return list[0];
}
