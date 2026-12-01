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
