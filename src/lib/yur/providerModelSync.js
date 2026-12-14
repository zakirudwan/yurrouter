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

import {
  addCustomModel,
  getCustomModels,
  getProviderConnections,
  getSettings,
  updateSettings,
} from "@/lib/localDb";
import { getProviderAlias } from "@/shared/constants/providers.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";

const CLI_TOKEN_SALT = "9r-cli-auth";
export const PROVIDER_MODEL_SYNC_INTERVAL_MS = 60 * 60 * 1000;
export const PROVIDER_MODEL_SYNC_DUE_MS = 24 * 60 * 60 * 1000;

let schedulerTimer = null;
let syncRunning = false;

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

export async function updateProviderModelSyncSettings(providerId, patch) {
  const settings = await getSettings();
  const current = settings.providerModelSync || {};
  const next = {
    ...current,
    [providerId]: { ...(current[providerId] || {}), ...patch },
  };
  await updateSettings({ providerModelSync: next });
  return next[providerId];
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

export async function runDueProviderModelSyncs({ now = Date.now(), limit = 5 } = {}) {
  if (syncRunning) return { ran: 0, skipped: true };
  syncRunning = true;
  let ran = 0;
  try {
    const settings = await getSettings();
    const entries = Object.entries(settings.providerModelSync || {})
      .filter(([, config]) => config?.autoSync === true)
      .filter(([, config]) => {
        const last = config.lastSyncedAt ? new Date(config.lastSyncedAt).getTime() : 0;
        return !Number.isFinite(last) || now - last >= PROVIDER_MODEL_SYNC_DUE_MS;
      })
      .slice(0, limit);
    for (const [providerId] of entries) {
      try {
        await syncProviderModels(providerId);
        ran += 1;
      } catch (error) {
        await updateProviderModelSyncSettings(providerId, {
          lastSyncError: String(error?.message || error).slice(0, 300),
        }).catch(() => {});
      }
    }
    return { ran };
  } finally {
    syncRunning = false;
  }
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
