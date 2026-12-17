// Resolusi target Relay Probe dari connection tersimpan (server-only).
// User cukup pilih provider/akun/model yang sudah ada; base URL + key
// diambil dari DB di server, tidak pernah dikirim ke browser/log.
// Hanya jalur OpenAI-compatible yang bisa diprobe (probe bicara
// /chat/completions + /models): custom compatible node, atau provider
// registry yang baseUrl-nya berakhir /chat/completions.

export function normalizeProbeBaseUrl(raw) {
  const base = String(raw || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  return base.replace(/\/chat\/completions$/, "");
}

// connection: baris providerConnections (sudah terdekripsi).
// registryEntry: PROVIDERS[connection.provider] bila provider bawaan.
// model: pilihan user (id upstream, boleh berprefix node) — fallback
// defaultModel connection.
export function resolveProbeTarget({ connection, registryEntry, model } = {}) {
  if (!connection) return { error: "Connection tidak ditemukan" };
  const psd = connection.providerSpecificData || {};
  const provider = String(connection.provider || "");
  if (provider.startsWith("anthropic-compatible-") || provider.startsWith("custom-embedding-") || psd.apiType === "responses") {
    return { error: "Provider ini bukan OpenAI-compatible (format API beda) — pakai Tes Masking di atas" };
  }
  const customBase = psd.baseUrl;
  const registryBase = registryEntry?.baseUrl || registryEntry?.transport?.baseUrl;
  const baseUrl = normalizeProbeBaseUrl(customBase || registryBase);
  if (/[{}]/.test(baseUrl)) return { error: "Base URL provider ini template ber-placeholder — pakai mode manual" };
  if (!baseUrl) {
    return { error: "Provider ini tidak punya base URL OpenAI-compatible tersimpan — pakai mode manual" };
  }
  if (!customBase && registryBase && !/\/chat\/completions\/?$/.test(String(registryBase).trim())) {
    return { error: "Provider ini bukan OpenAI-compatible (format API beda) — pakai Tes Masking di atas" };
  }
  const apiKey = connection.apiKey || connection.accessToken || "";
  if (!apiKey) return { error: "Connection ini tidak punya API key tersimpan" };
  let claimed = String(model || connection.defaultModel || "").trim();
  const prefix = String(psd.prefix || "").trim();
  if (prefix && claimed.startsWith(`${prefix}/`)) claimed = claimed.slice(prefix.length + 1);
  if (!claimed) return { error: "Pilih model dulu" };
  return { baseUrl, apiKey, model: claimed };
}
