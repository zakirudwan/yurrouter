// Free-pool service (YurRouter Fase 4) — orchestration.
//
// Wires the pure pieces together against the real database:
//   quota.js    — per-key quota math
//   snapshot.js — signed FreeLLMAPI monthly snapshot
//   catalog.js  — catalog apply / liveness / quarantine / pool resolution
//   updater.js  — per-provider /v1/models refresh
//
// The pool is exposed to clients as ONE combo: `auto/free` (kind
// "freepool", empty static member list — members resolve dynamically from
// the catalog at request time, filtered by live connection + quota).
//
// All public functions are fail-open: a free-pool failure must never break
// a chat request. Hooks log and swallow their own errors.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAdapter } from "@/lib/db/driver.js";
import {
  getFreeCatalogEntry, listFreeCatalogEntries, freePoolStoreSync,
  listFreeQuotaStates, recordFreePoolUsageAtomic, recordFreePoolRateLimitAtomic,
  getFreePoolFeedState, setFreePoolFeedState, countFreeCatalogEntries,
} from "@/lib/db/index.js";
import { getProviderConnections, getComboByName, createCombo } from "@/lib/localDb.js";
import {
  createQuotaState, deserializeState,
  isExhausted, parseRateLimitHeaders, MAX_COOLDOWN_MS,
} from "./quota.js";
import { fetchVerifiedSnapshot, convertSnapshot, buildProviderIndex } from "./snapshot.js";
import { applyEntries, applySeed, markLiveness, recordObservedModelId, resolvePoolMembers } from "./catalog.js";
import { refreshAllProviders } from "./updater.js";

export const FREE_POOL_COMBO = "auto/free";
export const FREE_POOL_KIND = "freepool";

// Snapshot refresh: daily (the monthly snapshot changes ~monthly; daily
// keeps the lag visible in the feed state without hammering the host).
export const SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;
// Live /v1/models refresh: every 6 h, rare enough not to burn free quota.
export const LIVE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 30 * 1000;

let timers = [];
let ensurePromise = null;

function log(...args) {
  console.log("[free-pool]", ...args);
}

function seedCandidates() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = [];
  if (process.env.FREEPOOL_SEED_FILE) out.push(process.env.FREEPOOL_SEED_FILE);
  // Repo root (dev / `node custom-server.js` from the repo).
  out.push(path.resolve(process.cwd(), "scripts", "freellmapi-seed.json"));
  // Standalone root: open-sse/services/freePool/ -> ../../../scripts/…
  out.push(path.resolve(here, "..", "..", "..", "scripts", "freellmapi-seed.json"));
  return [...new Set(out)];
}

export function loadSeedFile() {
  for (const candidate of seedCandidates()) {
    try {
      if (fs.existsSync(candidate)) return JSON.parse(fs.readFileSync(candidate, "utf8"));
    } catch (err) {
      log(`seed file ${candidate} unreadable: ${err?.message || err}`);
    }
  }
  return null;
}

/**
 * First-boot setup: apply the committed seed when the catalog is empty,
 * and make sure the `auto/free` combo exists. Idempotent; safe to call
 * on every boot. Returns { seeded, combo }.
 */
export async function ensureFreePool() {
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    await getAdapter();
    const store = freePoolStoreSync();
    let seeded = 0;
    const count = await countFreeCatalogEntries();
    if (count === 0) {
      const seed = loadSeedFile();
      if (seed) {
        try {
          const applied = applySeed(store, seed);
          seeded = applied.inserted;
          await setFreePoolFeedState("seed", {
            source: seed.meta?.source || "freellmapi-snapshot",
            snapshotVersion: seed.meta?.snapshotVersion || null,
            snapshotGeneratedAt: seed.meta?.snapshotGeneratedAt || null,
            appliedAt: new Date().toISOString(),
            entries: seed.entries?.length || 0,
          });
          log(`seeded ${applied.inserted} catalog entries from ${seed.meta?.snapshotVersion || "bundled seed"}`);
        } catch (err) {
          log(`seed apply failed: ${err?.message || err}`);
        }
      } else {
        log("no seed file found — catalog stays empty until a snapshot sync runs");
      }
    }
    let combo = await getComboByName(FREE_POOL_COMBO).catch(() => null);
    if (!combo) {
      combo = await createCombo({ name: FREE_POOL_COMBO, kind: FREE_POOL_KIND, models: [] });
      log(`created combo ${FREE_POOL_COMBO} (kind ${FREE_POOL_KIND})`);
    }
    return { seeded, combo: !!combo };
  })();
  try {
    return await ensurePromise;
  } finally {
    ensurePromise = null;
  }
}

/** First active connection per provider (router priority order). */
async function activeConnectionsByProvider() {
  const connections = await getProviderConnections({ isActive: true });
  const byProvider = new Map();
  for (const conn of connections) {
    if (!byProvider.has(conn.provider)) byProvider.set(conn.provider, conn);
  }
  return byProvider;
}

/**
 * Resolve the pool's current members for routing: "provider/modelId" in
 * try order (best-first, quota-exhausted members skipped). Returns [] when
 * the catalog is empty or no pool provider has a live connection.
 */
export async function getFreePoolModels() {
  try {
    await getAdapter();
    const store = freePoolStoreSync();
    const byProvider = await activeConnectionsByProvider();
    const quotaRows = await listFreeQuotaStates();
    const quotaByKey = new Map(quotaRows.map((r) => [`${r.connectionId}|${r.provider}|${r.modelId}`, r]));
    // YurRouter Fase 6: model yang ditandai bermasalah (mati / kuota habis /
    // auth gagal / rate limit segar) dilewati pool sampai sehat lagi.
    let healthMap = null;
    try {
      const { getModelHealthMapSync } = await import("@/lib/db/index.js");
      const { isRoutable } = await import("@/lib/yur/modelHealth.js");
      healthMap = { map: getModelHealthMapSync(), isRoutable };
    } catch { healthMap = null; }
    const catalogMembers = resolvePoolMembers(store, {
      providersWithConnection: new Set(byProvider.keys()),
      connectionIdFor: (provider) => byProvider.get(provider)?.id || null,
      isExhausted: (entry, connectionId) => {
        if (healthMap && !healthMap.isRoutable(entry.provider, entry.modelId, healthMap.map)) return true;
        if (!connectionId) return false;
        const row = quotaByKey.get(`${connectionId}|${entry.provider}|${entry.modelId}`);
        if (!row) return false;
        const state = deserializeState(row);
        const { exhausted } = isExhausted(state, {
          rpm: entry.rpmLimit, rpd: entry.rpdLimit, tpm: entry.tpmLimit, tpd: entry.tpdLimit,
        });
        return exhausted;
      },
    });
    // Provider no-auth tidak punya baris koneksi, jadi katalog berbasis
    // koneksi bisa kosong walau model gratisnya bisa langsung dipakai.
    // Selalu sediakan fallback ini agar auto/free tidak jatuh ke
    // "Invalid model format" hanya karena belum ada provider berkoneksi.
    const noAuthFallback = [
      "oc/big-pickle",
      "oc/mimo-v2.6-flash-free",
      "oc/deepseek-v4.1-flash-free",
      "pol/openai-fast",
    ];
    const members = [...new Set([...catalogMembers, ...noAuthFallback])];
    // Scan2/4 D: palsu/quarantined dibuang dari pool DAN fallback
    // noAuth; curiga turun ke belakang. Semua palsu = kosong
    // (nol fail-open ke model palsu).
    try {
      const { getMaskingStatusMapSync } = await import("@/lib/db/index.js");
      const { filterMaskedModelStrings } = await import("@/lib/yur/scanGuard.js");
      const { kept, suspect } = filterMaskedModelStrings(members, getMaskingStatusMapSync());
      const suspectSet = new Set(suspect);
      return [...kept.filter((m) => !suspectSet.has(m)), ...kept.filter((m) => suspectSet.has(m))];
    } catch {
      return members;
    }
  } catch (err) {
    log(`pool resolve failed: ${err?.message || err}`);
    // Fallback darurat tetap menghormati karantina masking bila
    // map-nya terbaca; hanya bila itu pun gagal, perilaku lama.
    try {
      const { getMaskingStatusMapSync } = await import("@/lib/db/index.js");
      const { filterMaskedModelStrings } = await import("@/lib/yur/scanGuard.js");
      return filterMaskedModelStrings(
        ["oc/big-pickle", "pol/openai-fast"], getMaskingStatusMapSync()).kept;
    } catch {
      return ["oc/big-pickle", "pol/openai-fast"];
    }
  }
}

/**
 * Record one served (2xx) chat request against the pool key that served it.
 * No-op for models outside the catalog. Fire-and-forget safe.
 */
export async function recordFreePoolUsage({ provider, model, connectionId, promptTokens = 0, completionTokens = 0, responseModel = null } = {}) {
  try {
    if (!provider || !model || !connectionId) return;
    const entry = await getFreeCatalogEntry(provider, model);
    if (!entry) return;
    await getAdapter();
    const store = freePoolStoreSync();
    markLiveness(store, provider, model, "ok");
    if (responseModel) recordObservedModelId(store, provider, model, responseModel);
    // M2: increment atomik (satu UPSERT) — bukan lagi get → mutate → save,
    // supaya dua request bersamaan tidak saling menimpa pemakaian.
    await recordFreePoolUsageAtomic({ connectionId, provider, modelId: model, promptTokens, completionTokens });
  } catch (err) {
    log(`usage record failed: ${err?.message || err}`);
  }
}

/**
 * Record a 429 (or 503-with-Retry-After) for the pool key that hit it.
 * Learns the provider's limits from the response headers and parks the
 * key until reset, so the next request routes around it.
 */
export async function recordFreePoolRateLimit({ provider, model, connectionId, status, headers = null, bodyText = "" } = {}) {
  try {
    if (!provider || !model || !connectionId) return;
    if (status !== 429 && status !== 503) return;
    const entry = await getFreeCatalogEntry(provider, model);
    if (!entry) return;
    await getAdapter();
    const store = freePoolStoreSync();
    markLiveness(store, provider, model, "rate_limited");
    const signals = parseRateLimitHeaders(headers, bodyText);
    // M2: parkir atomik (satu UPSERT, MAX(exhaustedUntil, ?)) — bukan lagi
    // get → mutate → save. Hitung `until` seperti recordRateLimit() di
    // quota.js: reset instant provider > Retry-After > parkir singkat 60 dtk
    // untuk 429 tanpa info waktu; cap 24 jam. MAX() di repo menjaga parkir
    // yang sudah ada tidak pernah diperpendek.
    const nowMs = Date.now();
    let until = null;
    if (typeof signals.resetAtMs === "number" && signals.resetAtMs > nowMs) until = signals.resetAtMs;
    else if (typeof signals.retryAfterMs === "number" && signals.retryAfterMs > 0) until = nowMs + signals.retryAfterMs;
    if (until !== null) until = Math.min(until, nowMs + MAX_COOLDOWN_MS);
    else until = nowMs + 60_000;
    const row = await recordFreePoolRateLimitAtomic({
      connectionId, provider, modelId: model,
      learnedRpm: signals.rpmLimit, learnedRpd: signals.rpdLimit,
      learnedTpm: signals.tpmLimit, learnedTpd: signals.tpdLimit,
      exhaustedUntil: until, last429At: nowMs,
    });
    log(`rate-limited ${provider}/${model} (conn ${String(connectionId).slice(0, 8)}…): parked until ${row?.exhaustedUntil ? new Date(row.exhaustedUntil).toISOString() : "?"}`);
  } catch (err) {
    log(`rate-limit record failed: ${err?.message || err}`);
  }
}

/**
 * Record any upstream error for a pool member (called from chatCore's
 * error path). Dispatches by status:
 * - 429/503 → quota path above (learn limits, park the key);
 * - 404 → "not found" liveness (death after N consecutive);
 * - 401/403 → transient auth signal (never counts toward death).
 * Non-pool models are ignored.
 */
export async function recordFreePoolUpstreamError({ provider, model, connectionId, status, headers = null, bodyText = "" } = {}) {
  try {
    if (!provider || !model || !connectionId) return;
    if (status === 429 || status === 503) {
      await recordFreePoolRateLimit({ provider, model, connectionId, status, headers, bodyText });
      return;
    }
    if (status !== 404 && status !== 401 && status !== 403) return;
    const entry = await getFreeCatalogEntry(provider, model);
    if (!entry) return;
    await getAdapter();
    const store = freePoolStoreSync();
    markLiveness(store, provider, model, status === 404 ? "not_found" : "auth");
  } catch (err) {
    log(`upstream-error record failed: ${err?.message || err}`);
  }
}

/** Pull the signed monthly snapshot and apply it. Returns a summary. */
export async function refreshFreePoolSnapshot({ fetchImpl } = {}) {
  await getAdapter();
  const store = freePoolStoreSync();
  const startedAt = Date.now();
  try {
    const snapshot = await fetchVerifiedSnapshot({ fetchImpl });
    const providerIndex = await buildProviderIndex();
    const { entries, skipped } = convertSnapshot(snapshot, providerIndex);
    const counts = applyEntries(store, entries, "freellmapi-snapshot");
    const state = {
      version: snapshot.version, generatedAt: snapshot.generatedAt, tier: snapshot.tier,
      appliedAt: new Date().toISOString(), durationMs: Date.now() - startedAt,
      entries: entries.length, skipped: skipped.length, ...counts, lastError: null,
    };
    await setFreePoolFeedState("snapshot", state);
    log(`snapshot ${snapshot.version} applied: +${counts.inserted} ~${counts.updated} (skipped ${skipped.length})`);
    return { ok: true, ...state };
  } catch (err) {
    const message = err?.message || String(err);
    await setFreePoolFeedState("snapshot", { lastError: message, attemptedAt: new Date().toISOString() }).catch(() => {});
    log(`snapshot refresh failed: ${message}`);
    return { ok: false, error: message };
  }
}

/** Refresh every pool provider's live /v1/models list. Returns a summary. */
export async function refreshFreePoolLive({ fetchImpl } = {}) {
  await getAdapter();
  const store = freePoolStoreSync();
  const [{ default: registry }] = await Promise.all([
    import("open-sse/providers/registry/index.js"),
  ]);
  const registryById = new Map(registry.map((p) => [p.id, p]));
  const connections = await getProviderConnections({ isActive: true });
  const startedAt = Date.now();
  const results = await refreshAllProviders(store, { registryById, connections, fetchImpl });
  const state = {
    at: new Date().toISOString(), durationMs: Date.now() - startedAt,
    providers: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).map((r) => ({ provider: r.provider, error: r.error })),
    quarantined: results.reduce((n, r) => n + (r.summary?.quarantined || 0), 0),
    died: results.reduce((n, r) => n + (r.summary?.died || 0), 0),
  };
  await setFreePoolFeedState("live", state);
  log(`live refresh: ${state.ok}/${state.providers} providers ok, ${state.quarantined} quarantined, ${state.died} died`);
  return { ok: true, ...state, results };
}

/** Dashboard view: catalog + quota state joined per (provider, model). */
export async function getFreePoolQuotaView() {
  await getAdapter();
  const entries = await listFreeCatalogEntries();
  const quotaRows = await listFreeQuotaStates();
  const byProvider = await activeConnectionsByProvider();
  const quotaByKey = new Map();
  for (const r of quotaRows) quotaByKey.set(`${r.provider}|${r.modelId}`, r);
  const nowMs = Date.now();
  return entries.map((e) => {
    const connectionId = byProvider.get(e.provider)?.id || null;
    const row = quotaByKey.get(`${e.provider}|${e.modelId}`);
    const state = row ? deserializeState(row) : createQuotaState();
    const limits = { rpm: e.rpmLimit, rpd: e.rpdLimit, tpm: e.tpmLimit, tpd: e.tpdLimit };
    // isExhausted rolls expired windows forward; display the rolled counts
    // so "used" and "exhausted" never disagree on the same render.
    const display = { ...state };
    const check = isExhausted(display, limits, nowMs);
    return {
      provider: e.provider, modelId: e.modelId, displayName: e.displayName,
      status: e.status, source: e.source, routable: e.routable === 1,
      connected: !!connectionId, connectionId,
      limits: {
        rpm: e.rpmLimit ?? null, rpd: e.rpdLimit ?? null,
        tpm: e.tpmLimit ?? null, tpd: e.tpdLimit ?? null,
      },
      learned: {
        rpm: state.learnedRpm ?? null, rpd: state.learnedRpd ?? null,
        tpm: state.learnedTpm ?? null, tpd: state.learnedTpd ?? null,
      },
      used: {
        rpm: display.rpmUsed, rpd: display.rpdUsed, tpm: display.tpmUsed, tpd: display.tpdUsed,
      },
      exhausted: check.exhausted, exhaustedReason: check.reason, resetAtMs: check.resetAtMs,
      contextWindow: e.contextWindow ?? null,
      capabilities: e.capabilities || ["chat"],
      power: e.power ?? null,
      fetchedAt: e.fetchedAt, verifiedAt: e.verifiedAt,
      observedModelId: e.observedModelId, observedAt: e.observedAt,
      consecutiveFailures: e.consecutiveFailures || 0, lastError: e.lastError,
      lastSeenAt: e.lastSeenAt,
    };
  });
}

export async function getFreePoolStatus() {
  await getAdapter();
  const [count, snapshot, live, seed] = await Promise.all([
    countFreeCatalogEntries(),
    getFreePoolFeedState("snapshot"),
    getFreePoolFeedState("live"),
    getFreePoolFeedState("seed"),
  ]);
  const byStatus = {};
  for (const e of await listFreeCatalogEntries()) byStatus[e.status] = (byStatus[e.status] || 0) + 1;
  return { entries: count, byStatus, snapshot, live, seed };
}

// Recurring sync. Disable entirely with FREEPOOL_SYNC=off.
export function startFreePoolSync() {
  if (timers.length) return;
  if (String(process.env.FREEPOOL_SYNC || "").toLowerCase() === "off") return;
  const schedule = (fn, delay, interval) => {
    const t = setTimeout(async function tick() {
      try { await fn(); } catch (err) { log(`scheduled sync failed: ${err?.message || err}`); }
      const next = setTimeout(tick, interval);
      next.unref?.();
      timers.push(next);
    }, delay);
    t.unref?.();
    timers.push(t);
  };
  // Seed + combo on boot (delayed so the server serves first requests).
  schedule(() => ensureFreePool(), STARTUP_DELAY_MS, 60 * 60 * 1000);
  schedule(() => refreshFreePoolSnapshot(), STARTUP_DELAY_MS + 60_000, SNAPSHOT_INTERVAL_MS);
  schedule(() => refreshFreePoolLive(), STARTUP_DELAY_MS + 120_000, LIVE_INTERVAL_MS);
}

export function stopFreePoolSync() {
  for (const t of timers) clearTimeout(t);
  timers = [];
}
