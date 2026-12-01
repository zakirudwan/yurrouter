// YurRouter Fase A (item 4) — helper murni nilai model.
//
// Dipakai ModelPicker + halaman yang memigrasikannya (item 3).
// Nilai model kanonis = "alias/model-id" (atau nama combo tanpa "/").
// Alias ≠ id provider (83 entri registry punya uiAlias) — pemetaan
// alias -> id HANYA lewat katalog API (resolveProviderFromCatalog),
// jangan ditebak dari string.

export function humanize(value = "") {
  return String(value)
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim() || "Unknown";
}

/**
 * Pecah nilai model "alias/model-id" (atau nama combo tanpa "/").
 * @returns {{ provider: string|null, model: string, label: string }}
 */
export function parseModelValue(value) {
  const raw = String(value || "").trim();
  if (!raw) return { provider: null, model: "", label: "" };
  const i = raw.indexOf("/");
  if (i <= 0) return { provider: null, model: raw, label: raw };
  return { provider: raw.slice(0, i), model: raw.slice(i + 1), label: raw.slice(i + 1) };
}

/** Cari entri katalog berdasarkan alias ATAU id provider. */
export function resolveProviderFromCatalog(catalog, providerPart) {
  if (!providerPart || !Array.isArray(catalog)) return null;
  return catalog.find((p) => p?.alias === providerPart || p?.id === providerPart) || null;
}

const EMAIL_LIKE = /@/;

/**
 * Nama tampil provider untuk grup di pemilih (item 3): NAMA REGISTRY,
 * bukan nama koneksi. Nama koneksi akun OAuth adalah email — itulah
 * sumber bug "provider bernama email". Fallback: nama koneksi non-email
 * (label node kustom buatan user), lalu humanize(providerId).
 */
export function resolveProviderDisplayName(catalog, providerId, rawName) {
  const entry = resolveProviderFromCatalog(catalog, providerId);
  if (entry?.name) return entry.name;
  if (typeof rawName === "string" && rawName.trim() && !EMAIL_LIKE.test(rawName)) return rawName.trim();
  return humanize(providerId);
}

/**
 * Saring daftar model grup ke satu akun (item 3). Model statis berlaku
 * untuk semua akun provider itu (connectionIds null); model live hanya
 * untuk akun sumbernya. Tanpa connectionId -> semua model.
 */
export function filterModelsByConnection(models, connectionId) {
  if (!connectionId || !Array.isArray(models)) return models || [];
  return models.filter((m) => !m?.connectionIds || m.connectionIds.includes(connectionId));
}
