// Free-pool live updater (YurRouter Fase 4).
//
// Refreshes the catalog from each provider's own public /v1/models — the
// fast path for models the monthly snapshot has not seen yet (or has
// retired). /v1/models only yields IDs, so this updater can only:
//   - confirm an entry is alive (reset its failure counter),
//   - notice an entry is gone (a "not found" liveness signal), and
//   - quarantine a brand-new id (never route it until the Fase 6 scan).
// It NEVER learns prices, context windows, or quotas from /v1/models —
// those stay unknown (NULL) until the snapshot or the owner supplies them.
//
// FEED SAFETY (plan v3.4): the URLs fetched here come from the provider
// REGISTRY (modelsFetcher / transport.baseUrl, shipped in repo code) or the
// connection's owner-configured baseUrl — never from catalog/feed data.
// The updater writes ONLY freeCatalog rows (via catalog.applyLiveModelIds);
// it cannot change a provider's base URL or auth host.

import { applyLiveModelIds } from "./catalog.js";

export const LIVE_FETCH_TIMEOUT_MS = 8_000;

/**
 * Build the /v1/models URL for a provider.
 * Prefers the registry modelsFetcher URL; falls back to the transport or
 * connection base URL with /chat/completions stripped to /models.
 * Returns null when no URL can be derived.
 */
export function modelsListUrl(registryEntry, connection) {
  const fetcherUrl = registryEntry?.modelsFetcher?.url;
  if (typeof fetcherUrl === "string" && fetcherUrl.trim()) return fetcherUrl.trim();
  const base = (typeof connection?.providerSpecificData?.baseUrl === "string" && connection.providerSpecificData.baseUrl.trim())
    || (typeof registryEntry?.transport?.baseUrl === "string" ? registryEntry.transport.baseUrl : "");
  const clean = String(base).trim().replace(/\/$/, "");
  if (!clean) return null;
  if (clean.endsWith("/chat/completions")) return clean.slice(0, -"/chat/completions".length) + "/models";
  if (clean.endsWith("/messages")) return clean.slice(0, -"/messages".length) + "/models";
  return `${clean}/models`;
}

/**
 * Fetch one provider's live model ids. Keyless when the provider needs no
 * auth (many free /v1/models endpoints are public); Bearer apiKey when the
 * connection has one. Returns { ids } or { error } — never throws.
 */
export async function fetchProviderModelIds({ registryEntry, connection, fetchImpl = globalThis.fetch, timeoutMs = LIVE_FETCH_TIMEOUT_MS }) {
  const url = modelsListUrl(registryEntry, connection);
  if (!url) return { error: "no-models-url" };
  const headers = { accept: "application/json" };
  if (connection?.apiKey) headers.Authorization = `Bearer ${connection.apiKey}`;
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { error: `http-${res.status}` };
    const data = await res.json();
    const raw = Array.isArray(data) ? data : (data?.data || data?.models || data?.results || []);
    const ids = [...new Set(
      (Array.isArray(raw) ? raw : [])
        .map((m) => m?.id || m?.name || m?.model)
        .filter((id) => typeof id === "string" && id.trim() !== "")
    )];
    return { ids };
  } catch (err) {
    return { error: err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : (err?.message || "fetch-failed") };
  }
}

/**
 * Refresh one provider's catalog entries from its live /v1/models.
 * Returns { provider, ok, summary|error }.
 */
export async function refreshProviderCatalog(store, provider, { registryEntry, connection, fetchImpl, nowIso = new Date().toISOString() } = {}) {
  const { ids, error } = await fetchProviderModelIds({ registryEntry, connection, fetchImpl });
  if (error) return { provider, ok: false, error };
  const summary = applyLiveModelIds(store, provider, ids, nowIso);
  return { provider, ok: true, liveIds: ids.length, summary };
}

/**
 * Refresh every provider that has catalog entries AND an active connection.
 * Sequential with a small gap (free endpoints are rate-limited too).
 * Returns a per-provider summary; one provider failing never aborts the rest.
 */
export async function refreshAllProviders(store, { registryById, connections, fetchImpl, gapMs = 500, nowIso = new Date().toISOString() } = {}) {
  const byProvider = new Map();
  for (const conn of connections || []) {
    if (!conn?.provider || conn.isActive === false) continue;
    if (!byProvider.has(conn.provider)) byProvider.set(conn.provider, conn);
  }
  const providers = [...new Set(store.listEntries().map((e) => e.provider))]
    .filter((p) => byProvider.has(p));
  const results = [];
  for (const provider of providers) {
    const r = await refreshProviderCatalog(store, provider, {
      registryEntry: registryById?.get?.(provider),
      connection: byProvider.get(provider),
      fetchImpl,
      nowIso,
    });
    results.push(r);
    if (gapMs > 0) await new Promise((resolve) => setTimeout(resolve, gapMs));
  }
  return results;
}
