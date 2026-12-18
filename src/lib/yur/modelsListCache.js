// Cache daftar GET /api/models 30 detik (batch API Rust
// #22, docs/rust-models-list-spec.md). Dipindah dari
// route.js ke modul bersama supaya route internal
// models-invalidate membersihkan instance yang sama
// sesudah PUT Rust commit (pola pricingRepo). Perilaku
// tidak berubah: TTL 30 detik, PUT route models
// membersihkan, route alias/disabled/custom tidak.

let cachedModels = null;
let cachedAt = 0;
const CACHE_TTL_MS = 30_000;

export function getCachedModelsList() {
  if (cachedModels && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedModels;
  }
  return null;
}

export function setCachedModelsList(models) {
  cachedModels = models;
  cachedAt = Date.now();
}

export function clearModelsListCache() {
  cachedModels = null;
}
