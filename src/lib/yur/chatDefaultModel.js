// YurRouter — default model untuk BasicChat (perbaikan 2 Des 2026).
//
// Masalah: default lama = models[0] (pertama alfabetis) dari katalog
// STATIS yang digabung tanpa filter. Untuk Antigravity itu "Claude Opus
// 4.6 (Thinking)" (claude-opus-4-6-thinking) — sudah tidak ada di
// upstream (HTTP 404 saat chat, 2 Des 2026) dan tidak ada di katalog
// live akun (fetchAvailableModels, 15 model, semuanya Gemini).
//
// Urutan pilih default:
//   1) model preferensi provider, bila ada di daftar (bukti: ada di
//      katalog live + sudah dites user di browser dan menjawab).
//   2) model live pertama (katalog akun = kebenaran per-akun; model
//      statis bisa basi bila upstream mencabut model).
//   3) model pertama (perilaku lama, fallback bila tanpa live).
// Pilihan tersimpan pengguna (sesi/model terakhir) TIDAK diganggu:
// helper ini hanya dipakai untuk fallback saat tidak ada pilihan
// tersimpan — lihat BasicChatPageClient (activeModel + init + ganti
// provider).

// Model default per provider (id model, tanpa prefix provider).
// Antigravity -> gemini-4-hydrogen-low: ada di katalog live akun
// (fetchAvailableModels 2 Des 2026) dan terbukti menjawab di browser
// ("Halo! Ada yang bisa saya bantu hari ini?", 2 Des 2026 ~12:05 WIB).
export const PREFERRED_DEFAULT_MODELS = {
  antigravity: "gemini-4-hydrogen-low",
};

/** Bagian id model setelah "/" terakhir ("ag/x" -> "x", "x" -> "x"). */
function modelIdPart(id) {
  const raw = String(id || "");
  const i = raw.lastIndexOf("/");
  return i >= 0 ? raw.slice(i + 1) : raw;
}

/**
 * Pilih model default dari daftar model satu grup provider (daftar
 * sudah diurutkan alfabetis berdasarkan nama, seperti di BasicChat).
 * @param {string} providerId id provider grup (mis. "antigravity")
 * @param {Array<{id: string, source?: string}>} models daftar model grup
 * @returns {object|null} model terpilih, atau null bila daftar kosong.
 */
export function pickDefaultModel(providerId, models) {
  const list = Array.isArray(models) ? models : [];
  if (list.length === 0) return null;
  const preferred = PREFERRED_DEFAULT_MODELS[providerId];
  if (preferred) {
    const found = list.find((m) => modelIdPart(m?.id) === preferred);
    if (found) return found;
  }
  return list.find((m) => m?.source === "live") || list[0];
}
