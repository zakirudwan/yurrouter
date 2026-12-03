// YurRouter — grup provider free no-auth untuk pemilih Chat/Scan.
//
// Provider no-auth LLM (mis. opencode/OpenCode Free, devin-cli,
// pollinations) tidak punya baris koneksi di /api/providers, jadi grup
// yang hanya dibangun dari koneksi akan menghilangkan mereka — padahal
// backend sudah menyediakan koneksi virtual "noauth" untuk mereka
// (src/sse/services/auth.js, FREE_PROVIDERS) dan ModelSelectModal sudah
// memasukkannya lewat NO_AUTH_PROVIDER_IDS (selectableModels.js).
// Helper murni ini menutup celah yang sama untuk useProviderModels,
// tanpa React supaya bisa dites unit.
//
// Kriteria grup: noAuth, tidak hidden, serviceKinds memuat "llm", dan
// punya model statis LLM (getModelsByProviderId). Syarat model statis
// menyingkirkan provider lokal no-auth (lm-studio dkk., models: [] —
// mereka tetap butuh baris koneksi) dan syarat llm menyingkirkan
// provider media/search no-auth (edge-tts, searxng).
//
// Format requestModel mengikuti pola statis hook yang sudah ada:
// "providerId/modelId" (bukan alias oc/dv/pol). Routing menerima
// keduanya (parseModel di open-sse/services/model.js memetakan alias
// maupun id ke id provider), dan bentuk providerId persis sama dengan
// kunci binding persona provider ("opencode") dan model
// ("opencode/<model>") di halaman Providers, jadi persona inline
// tetap kena. Bentuknya juga tidak berubah bila user kelak menambah
// koneksi untuk provider yang sama.

import { getModelsByProviderId } from "@/shared/constants/models";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { getDeactivatedProviderIds } from "@/shared/utils/connectionStatus";

const isLlmModel = (m) => {
  const kind = m?.kind || m?.type;
  return !kind || kind === "llm";
};

/**
 * Bangun grup model untuk provider no-auth LLM yang belum terwakili
 * grup koneksi. Provider yang SEMUA koneksinya nonaktif (deactivated)
 * dihormati: tidak dimunculkan lagi sebagai grup free. Provider tanpa
 * baris koneksi sama sekali BUKAN deactivated (lihat
 * getDeactivatedProviderIds) — justru mereka yang ditambah di sini.
 *
 * @param {object} [input]
 * @param {Array} [input.allConnections] Semua koneksi (aktif + nonaktif)
 *   dari /api/providers, untuk deteksi deactivated.
 * @param {Iterable<string>} [input.existingProviderIds] Provider yang
 *   sudah punya grup dari koneksi aktif — jangan diduplikat.
 * @param {object} [input.providers] Peta provider (default AI_PROVIDERS);
 *   bisa disuntik untuk tes.
 * @param {Function} [input.getModels] (providerId) -> model statis;
 *   bisa disuntik untuk tes.
 * @returns {Array<{providerId: string, rawName: string, connections: Array,
 *   noAuth: true, models: Array}>} Grup siap gabung dengan grup koneksi
 *   useProviderModels (connections kosong = tidak ada akun untuk dipilih).
 */
export function buildNoAuthLlmGroups({
  allConnections = [],
  existingProviderIds = [],
  providers = AI_PROVIDERS,
  getModels = getModelsByProviderId,
} = {}) {
  const deactivated = getDeactivatedProviderIds(allConnections);
  const existing = new Set(existingProviderIds || []);
  const groups = [];

  for (const [providerId, provider] of Object.entries(providers || {})) {
    if (!provider?.noAuth || provider.hidden) continue;
    if (existing.has(providerId) || deactivated.has(providerId)) continue;
    const kinds = Array.isArray(provider.serviceKinds) && provider.serviceKinds.length > 0
      ? provider.serviceKinds
      : ["llm"];
    if (!kinds.includes("llm")) continue;

    const seen = new Set();
    const models = [];
    for (const m of getModels(providerId) || []) {
      if (!m?.id || seen.has(m.id) || !isLlmModel(m)) continue;
      seen.add(m.id);
      models.push({
        id: `${providerId}/${m.id}`,
        requestModel: `${providerId}/${m.id}`,
        name: m.name || m.id,
        providerId,
        source: "static",
        // Tanpa akun: model berlaku untuk grup ini apa adanya
        // (filterModelsByConnection memperlakukan null = semua akun).
        connectionIds: null,
      });
    }
    if (models.length === 0) continue;
    models.sort((a, b) => a.name.localeCompare(b.name));

    groups.push({
      providerId,
      // Nama registry sebagai fallback tampil; katalog tetap menang
      // di displayGroups useProviderModels.
      rawName: provider.name || "",
      connections: [],
      noAuth: true,
      models,
    });
  }
  return groups;
}

/**
 * Gabungkan grup koneksi aktif dengan grup no-auth, sekalian tentukan
 * pesan error pemilih: hanya-free BUKAN error ("Belum ada provider
 * terhubung" hanya bila benar-benar tidak ada grup apa pun dan tidak
 * ada koneksi aktif).
 *
 * @param {Array} connectedGroups Grup dari koneksi aktif (sudah ternormalisasi).
 * @param {object} [input] Diteruskan ke buildNoAuthLlmGroups, plus:
 * @param {boolean} [input.hasConnections] Ada koneksi aktif atau tidak.
 * @returns {{groups: Array, error: string}}
 */
export function mergeNoAuthLlmGroups(connectedGroups, { hasConnections = false, ...rest } = {}) {
  const connected = Array.isArray(connectedGroups) ? connectedGroups : [];
  const groups = [
    ...connected,
    ...buildNoAuthLlmGroups({
      ...rest,
      existingProviderIds: connected.map((g) => g.providerId),
    }),
  ];
  const error = groups.length > 0
    ? ""
    : hasConnections
      ? "Provider terhubung, tapi tidak ada model yang bisa dipakai."
      : "Belum ada provider terhubung. Tambah dulu di menu Providers.";
  return { groups, error };
}
