// Provider model import/auto-sync adapted from OmniRoute's
// provider-detail Available Models controls (MIT License,
// Copyright (c) 2026 Cheaper Inference - Diego Souza;
// see LICENSE-OMNIROUTE).
//
// YurRouter implementation:
// - Import from /models and Auto Sync both resolve the live catalog
//   through the existing GET /api/providers/[connectionId]/models route
//   (internal CLI-token call), then upsert LLM models as custom models
//   with source="upstream" and lastSeenAt.
// - Auto-fetch means the detail page refreshes that import when opened.
// - Auto-sync means the server scheduler repeats it periodically.
// - Stale upstream rows are not pruned automatically; Delete All Models
//   is the explicit destructive action.
//
// Auto-sync pool adapted from 9Router v0.6.5 model catalog refresh
// (MIT License; see LICENSE): refresh every 6 hours per
// provider using one available account, max 4 concurrent syncs,
// per-provider pending dedupe, retry backoff, and fallback to the
// last saved list on failure. Still opt-in via autoSync === true.

import {
  addCustomModel,
  getCustomModels,
  getProviderConnections,
  getSettings,
  updateSettings,
} from "@/lib/localDb";
import { MODEL_LOCK_PREFIX } from "open-sse/services/accountFallback.js";
import { getProviderAlias } from "@/shared/constants/providers.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";

const CLI_TOKEN_SALT = "9r-cli-auth";
export const PROVIDER_MODEL_SYNC_INTERVAL_MS = 60 * 1000;
export const PROVIDER_MODEL_SYNC_DUE_MS = 6 * 60 * 60 * 1000;
export const PROVIDER_MODEL_SYNC_MAX_CONCURRENT = 4;
export const PROVIDER_MODEL_SYNC_UNAVAILABLE_RETRY_MS = 60 * 1000;
export const PROVIDER_MODEL_SYNC_RETRY_MS = 30 * 60 * 1000;

const BAD_CONNECTION_STATUSES = new Set(["error", "expired", "failed", "invalid"]);

let schedulerTimer = null;

function getSyncPool() {
  return (globalThis.__yurProviderModelSyncPool ??= {
    pending: new Map(),
    retryAfter: new Map(),
    lastFailed: new Map(),
    queue: [],
    running: 0,
    settingsWriteChain: Promise.resolve(),
  });
}

// Select one available account for an automatic catalog refresh.
// Mirrors 9Router v0.6.5 selectCatalogAccount: drop inactive, bad
// status, rate-limited, model-locked, and expired OAuth accounts
// without a refresh token or API key; prefer healthy accounts and
// rotate after the last failed connection.
export function selectProviderModelSyncConnection(connections, lastFailedId = null, now = Date.now()) {
  const list = Array.isArray(connections) ? connections : [];
  const available = list.filter((conn) => {
    if (!conn) return false;
    if (conn.isActive === false) return false;
    if (BAD_CONNECTION_STATUSES.has(conn.testStatus)) return false;
    // Same rules as filterAvailableAccounts + getEarliestModelLockUntil,
    // evaluated against the injected clock so callers/tests share one time.
    if (conn.rateLimitedUntil && new Date(conn.rateLimitedUntil).getTime() > now) return false;
    const hasActiveModelLock = Object.entries(conn).some(([key, value]) => (
      key.startsWith(MODEL_LOCK_PREFIX) && value
      && new Date(value).getTime() > now
    ));
    if (hasActiveModelLock) return false;
    const expiresAt = conn.expiresAt || conn.tokenExpiresAt;
    if (!conn.apiKey && !conn.refreshToken && expiresAt && new Date(expiresAt).getTime() <= now) return false;
    return true;
  });
  const healthy = (conn) => conn.testStatus === "active" || conn.testStatus === "success";
  const ordered = [...available.filter(healthy), ...available.filter((conn) => !healthy(conn))];
  const index = ordered.findIndex((conn) => conn.id === lastFailedId);
  return ordered[index + 1] || ordered[0] || null;
}

export function normalizeUpstreamModelId(providerId, providerAlias, rawId) {
  const id = String(rawId || "").trim();
  if (!id) return "";
  for (const prefix of [providerId, providerAlias]) {
    if (prefix && id.startsWith(`${prefix}/`)) return id.slice(prefix.length + 1);
  }
  return id;
}

export function isSyncableUpstreamModel(model) {
  const kind = model?.kind || model?.type || "llm";
  return kind === "llm" || kind === "chat";
}

async function internalModelsUrl(connectionId) {
  const port = process.env.PORT || "20129";
  return `http://127.0.0.1:${port}/api/providers/${encodeURIComponent(connectionId)}/models`;
}

export async function getProviderModelSyncSettings(providerId) {
  const settings = await getSettings();
  return (settings.providerModelSync || {})[providerId] || {};
}

export function updateProviderModelSyncSettings(providerId, patch) {
  // Serialize read-merge-write across concurrent provider syncs and
  // dashboard toggles so one provider's lastSyncedAt/lastSyncError is
  // never clobbered by another provider's write. Kept on the
  // process-wide pool because the server may bundle this module into
  // more than one chunk.
  const pool = getSyncPool();
  const write = pool.settingsWriteChain.then(async () => {
    const settings = await getSettings();
    const current = settings.providerModelSync || {};
    const next = {
      ...current,
      [providerId]: { ...(current[providerId] || {}), ...patch },
    };
    await updateSettings({ providerModelSync: next });
    return next[providerId];
  });
  pool.settingsWriteChain = write.then(() => {}, () => {});
  return write;
}

export async function syncProviderModels(providerId, { connectionId = null, dryRun = false } = {}) {
  const connections = await getProviderConnections({ provider: providerId });
  const connection =
    connections.find((candidate) => candidate.id === connectionId) ||
    connections.find((candidate) => candidate.isActive !== false) ||
    connections[0];
  if (!connection) {
    throw new Error("Add an active connection first");
  }

  const token = await getConsistentMachineId(CLI_TOKEN_SALT);
  const response = await fetch(await internalModelsUrl(connection.id), {
    headers: { "x-9r-cli-token": token },
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Model fetch failed (HTTP ${response.status})`);
  }
  const upstreamModels = Array.isArray(data.models) ? data.models : [];
  if (upstreamModels.length === 0) {
    throw new Error(data.warning || "No models returned");
  }

  const providerAlias = getProviderAlias(providerId);
  // 9RouterX #271/#272: diff against existing custom models before sync
  // (new vs missing IDs for preview) and preserve operator-set names.
  const existing = (await getCustomModels().catch(() => []))
    .filter((m) => m.providerAlias === providerAlias && (m.type || "llm") === "llm");
  const existingById = new Map(existing.map((m) => [m.id, m]));
  const upstreamIds = new Set();
  for (const model of upstreamModels) {
    if (!isSyncableUpstreamModel(model)) continue;
    const id = normalizeUpstreamModelId(providerId, providerAlias, model?.id || model?.slug || model?.model || model?.name);
    if (id) upstreamIds.add(id);
  }
  const newModels = [...upstreamIds].filter((id) => !existingById.has(id)).slice(0, 100);
  const missingModels = existing
    .filter((m) => m.source === "upstream" && !upstreamIds.has(m.id))
    .map((m) => m.id).slice(0, 100);
  if (dryRun) {
    return { providerId, connectionId: connection.id, total: upstreamModels.length,
      dryRun: true, newModels, missingModels, existing: existing.length };
  }
  const now = new Date().toISOString();
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  for (const model of upstreamModels) {
    if (!isSyncableUpstreamModel(model)) {
      skipped += 1;
      continue;
    }
    const rawId = model?.id || model?.slug || model?.model || model?.name;
    const id = normalizeUpstreamModelId(providerId, providerAlias, rawId);
    if (!id) {
      skipped += 1;
      continue;
    }
    const added = await addCustomModel({
      providerAlias,
      id,
      type: "llm",
      // Preserve an operator-renamed custom model (#272).
      name: existingById.get(id)?.name || model.name || model.displayName || id,
      ...(model.upstreamModelId ? { upstreamModelId: model.upstreamModelId } : {}),
      source: "upstream",
      lastSeenAt: now,
    });
    if (added) imported += 1;
    else updated += 1;
  }

  const result = {
    providerId,
    connectionId: connection.id,
    total: upstreamModels.length,
    imported,
    updated,
    skipped,
    newModels,
    missingModels,
    syncedAt: now,
  };
  await updateProviderModelSyncSettings(providerId, {
    lastSyncedAt: now,
    lastSyncError: null,
    lastSyncCount: imported + updated,
  }).catch(() => {});
  return result;
}

function isPoolSyncDue(providerId, config, now) {
  const pool = getSyncPool();
  if ((pool.retryAfter.get(providerId) || 0) > now) return false;
  const last = config?.lastSyncedAt ? new Date(config.lastSyncedAt).getTime() : 0;
  return !Number.isFinite(last) || now - last >= PROVIDER_MODEL_SYNC_DUE_MS;
}

function runNextQueuedSync() {
  const pool = getSyncPool();
  if (pool.running >= PROVIDER_MODEL_SYNC_MAX_CONCURRENT || !pool.queue.length) return;
  pool.running += 1;
  const { task, resolve, reject } = pool.queue.shift();
  Promise.resolve().then(task).then(resolve, reject).finally(() => {
    pool.running -= 1;
    runNextQueuedSync();
  });
}

function enqueueSyncTask(task) {
  return new Promise((resolve, reject) => {
    const pool = getSyncPool();
    pool.queue.push({ task, resolve, reject });
    runNextQueuedSync();
  });
}

async function refreshProviderForPool(providerId) {
  const pool = getSyncPool();
  try {
    const connections = await getProviderConnections({ provider: providerId });
    const connection = selectProviderModelSyncConnection(connections, pool.lastFailed.get(providerId));
    if (!connection) {
      pool.retryAfter.set(providerId, Date.now() + PROVIDER_MODEL_SYNC_UNAVAILABLE_RETRY_MS);
      await updateProviderModelSyncSettings(providerId, {
        lastSyncError: "No available account for model sync.",
      }).catch(() => {});
      return { providerId, ran: false, unavailable: true };
    }
    pool.lastFailed.set(providerId, connection.id);
    const result = await syncProviderModels(providerId, { connectionId: connection.id });
    pool.lastFailed.delete(providerId);
    pool.retryAfter.delete(providerId);
    return { ...result, ran: true };
  } catch (error) {
    const message = String(error?.message || error);
    pool.retryAfter.set(providerId, Date.now() + PROVIDER_MODEL_SYNC_RETRY_MS);
    await updateProviderModelSyncSettings(providerId, {
      lastSyncError: message.slice(0, 300),
    }).catch(() => {});
    return { providerId, ran: false, error: message };
  }
}

function syncProviderForPool(providerId) {
  const pool = getSyncPool();
  const existing = pool.pending.get(providerId);
  if (existing) return existing;
  const task = enqueueSyncTask(() => refreshProviderForPool(providerId))
    .finally(() => {
      if (pool.pending.get(providerId) === task) pool.pending.delete(providerId);
    });
  pool.pending.set(providerId, task);
  return task;
}

export async function runDueProviderModelSyncs({ now = Date.now(), limit = 5 } = {}) {
  const settings = await getSettings();
  const pool = getSyncPool();
  const autoSyncProviders = Object.entries(settings.providerModelSync || {})
    .filter(([, config]) => config?.autoSync === true)
    .map(([providerId]) => providerId);
  const autoSyncSet = new Set(autoSyncProviders);
  // Drop stale retry/rotation state for providers that are no longer enabled.
  for (const map of [pool.retryAfter, pool.lastFailed]) {
    for (const providerId of map.keys()) {
      if (!autoSyncSet.has(providerId)) map.delete(providerId);
    }
  }
  const entries = autoSyncProviders
    .map((providerId) => [providerId, settings.providerModelSync[providerId]])
    .filter(([providerId, config]) => isPoolSyncDue(providerId, config, now));
  const batch = entries.slice(0, limit);
  if (!batch.length) return { ran: 0, queued: 0 };
  const results = await Promise.all(batch.map(([providerId]) => syncProviderForPool(providerId)));
  return {
    ran: results.filter((result) => result?.ran).length,
    queued: batch.length,
  };
}

export function startProviderModelSyncScheduler() {
  if (schedulerTimer) return schedulerTimer;
  schedulerTimer = setInterval(() => {
    runDueProviderModelSyncs().catch((error) =>
      console.log("[provider-model-sync] scheduler failed:", error?.message || error),
    );
  }, PROVIDER_MODEL_SYNC_INTERVAL_MS);
  schedulerTimer.unref?.();
  return schedulerTimer;
}
