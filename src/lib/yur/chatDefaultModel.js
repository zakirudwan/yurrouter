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
 * Gabungkan model statis + live satu grup provider berdasarkan id.
 *
 * Entri pertama dipertahankan untuk nama/requestModel, tetapi source
 * "live" harus menang bila duplikat live ditemukan. Tanpa ini, model
 * statis yang ditambahkan sebelum katalog live membuat grup terlihat
 * tidak punya katalog live sama sekali, sehingga resolveRestoredModel
 * mempercayai model sesi lama yang sudah dicabut upstream.
 * connectionIds null (statis = semua akun) tetap menang untuk
 * ketersediaan; daftar akun live digabung bila tidak ada null.
 */
export function dedupeModels(models) {
  const map = new Map();
  for (const model of Array.isArray(models) ? models : []) {
    if (!model?.id) continue;
    const connectionIds = Array.isArray(model.connectionIds)
      ? [...model.connectionIds]
      : null;
    if (!map.has(model.id)) {
      map.set(model.id, { ...model, connectionIds });
      continue;
    }
    const prev = map.get(model.id);
    if (prev.source !== "live" && model.source === "live") {
      prev.source = "live";
    }
    if (prev.connectionIds === null || connectionIds === null) {
      prev.connectionIds = null;
    } else {
      prev.connectionIds = [...new Set([...prev.connectionIds, ...connectionIds])];
    }
  }
  return Array.from(map.values());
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

/**
 * Apakah entri model ini ada di katalog live grupnya — dicocokkan
 * lewat bagian id (id live bisa telanjang "x" sementara id statis
 * berprefix "provider/x").
 */
function isModelLive(model, models) {
  const part = modelIdPart(model?.id);
  if (!part) return false;
  return (Array.isArray(models) ? models : []).some(
    (m) => m?.source === "live" && modelIdPart(m?.id) === part
  );
}

/**
 * Validasi model sesi tersimpan saat halaman dimuat / sesi diganti.
 *
 * AKAR BUG (2 Des 2026): sesi tersimpan di localStorage dipulihkan
 * apa adanya — `modelIndex.has(session.modelId)` benar karena registry
 * STATIS masih mencantumkan model itu — padahal upstream sudah
 * mencabutnya, jadi default mati (claude-opus-4-6-thinking) bertahan
 * di semua reload dan pickDefaultModel tidak pernah dipanggil.
 *
 * Aturan: bila grup provider punya katalog live (fetch live berhasil)
 * dan model sesi TIDAK ada di katalog live itu, model dianggap basi
 * (upstream mencabutnya; memanggilnya pasti 404) -> kembalikan null
 * supaya pemanggil memakai pickDefaultModel. Bila grup TIDAK punya
 * katalog live (fetch gagal / provider tidak mendukung), model statis
 * tetap dipercaya — jangan menghukum provider tanpa katalog live.
 *
 * @param {string} modelId modelId sesi tersimpan
 * @param {Map<string, object>} modelIndex indeks model (id -> entri,
 *   entri membawa providerId grupnya)
 * @param {Array<{providerId: string, models: Array}>} providerGroups
 * @returns {object|null} entri model bila masih valid, null bila basi
 *   / tidak dikenal (pemanggil lalu memakai pickDefaultModel).
 */
export function resolveRestoredModel(modelId, modelIndex, providerGroups) {
  const entry = modelId ? modelIndex?.get?.(modelId) : null;
  if (!entry) return null;
  const group = (Array.isArray(providerGroups) ? providerGroups : [])
    .find((g) => g.providerId === entry.providerId);
  const models = group?.models || [];
  const hasLive = models.some((m) => m?.source === "live");
  if (hasLive && !isModelLive(entry, models)) return null;
  return entry;
}

/**
 * Validasi model sesi tersimpan halaman Basic Chat (/dashboard/basic-chat).
 *
 * Bentuk id sesi bisa alias ("ag/gemini-4-hydrogen-low"), id provider
 * penuh ("antigravity/claude-opus-4-6-thinking"), atau id live telanjang.
 * Bila grup providernya punya katalog live dan model sesi tidak ada di
 * katalog live itu, model dianggap basi -> kembalikan default grup
 * (pickDefaultModel). Model yang masih valid dikembalikan apa adanya
 * (entri katalognya), pilihan manual yang valid tidak ditimpa. Bila
 * grup tidak dikenal / belum termuat, kembalikan null supaya pemanggil
 * mempertahankan nilai sesi apa adanya.
 *
 * @param {string} modelId model sesi tersimpan
 * @param {Array<{providerId: string, models: Array}>} providerGroups
 * @param {Record<string,string>} aliasToId peta alias provider -> id
 * @returns {object|null} entri model valid / default, atau null
 */
export function resolveStoredChatModel(modelId, providerGroups, aliasToId = {}) {
  const raw = String(modelId || "");
  if (!raw) return null;
  const groups = Array.isArray(providerGroups) ? providerGroups : [];
  if (groups.length === 0) return null;

  const slash = raw.indexOf("/");
  const prefix = slash >= 0 ? raw.slice(0, slash) : "";
  const part = slash >= 0 ? raw.slice(slash + 1) : raw;
  const providerId = (prefix && aliasToId?.[prefix]) || prefix;
  const group = groups.find((g) => g.providerId === providerId)
    || groups.find((g) => (g.models || []).some((m) => m.id === raw));
  if (!group) return null;

  const models = group.models || [];
  const hasLive = models.some((m) => m?.source === "live");
  const liveEntry = models.find(
    (m) => m?.source === "live" && modelIdPart(m.id) === part
  );
  if (hasLive && !liveEntry) {
    const fallback = pickDefaultModel(group.providerId, models);
    return fallback ? { ...fallback, providerId: group.providerId } : null;
  }
  const entry = models.find((m) => m.id === raw)
    || liveEntry
    || models.find((m) => modelIdPart(m.id) === part);
  return entry
    ? { ...entry, providerId: entry.providerId || group.providerId }
    : { id: raw, requestModel: raw, name: part, providerId: group.providerId };
}
