// Free-pool catalog (YurRouter Fase 4).
//
// The catalog is DATA. Provider endpoints (base URL, auth host) are trusted
// configuration edited by hand — this module never reads, writes, or even
// accepts an endpoint value. A feed entry that carries one has it dropped
// upstream (scripts/freellmapi-seed.mjs allow-list) and, if one ever slips
// through, it is dropped again here: applyEntry() copies only the fields
// in CATALOG_FIELDS.
//
// Statuses:
// - active: in the pool, routable when a connection exists and quota allows.
// - quarantine: newly discovered (live /v1/models) — NOT routable until the
//   Fase 6 onboarding scan passes (verifyQuarantineEntry). The scan hook
//   exists here; Fase 6 fills the scan itself.
// - disabled: turned off by the owner (feed updates never re-enable it).
// - dead: N consecutive "not found" signals (absent from the provider's
//   live /v1/models, or HTTP 404 on a real request). A later success revives.
//
// Provenance (plan v3.4): every entry carries source / fetched_at /
// verified_at, plus a manual-override layer (overrideJson) that automatic
// updates never overwrite. Unknown values are NULL, never 0.
// Liveness distinguishes 404 (model gone) from 401/429/geo-block: only
// 404-class signals count toward death.

import { verifySeedChecksum } from "./snapshot.js";
import { sortPoolOrderIndices } from "../../../src/lib/yur/native.js";

export const DEAD_AFTER_CONSECUTIVE_FAILURES = 3;

// The ONLY fields a feed update may set on a catalog entry. Anything else
// on an incoming object (baseUrl, endpoint, authUrl, apiKey, …) is ignored.
export const CATALOG_FIELDS = [
  "displayName", "sizeLabel", "intelligenceRank", "speedRank",
  "rpmLimit", "rpdLimit", "tpmLimit", "tpdLimit",
  "monthlyTokenBudget", "contextWindow",
  "capabilities", "power", "powerSource", "routable",
];

const SIZE_ORDER = { Frontier: 0, Large: 1, Medium: 2, Small: 3 };

function capabilitiesOf(seedEntry) {
  const caps = ["chat"];
  if (seedEntry?.supportsVision === true) caps.push("vision");
  if (seedEntry?.supportsTools === true) caps.push("tools");
  return caps;
}

function toEntry(seedEntry, source) {
  const limits = seedEntry?.limits && typeof seedEntry.limits === "object" ? seedEntry.limits : {};
  const numOrNull = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : null);
  return {
    provider: seedEntry.provider,
    modelId: seedEntry.modelId,
    displayName: typeof seedEntry.displayName === "string" ? seedEntry.displayName : seedEntry.modelId,
    source,
    status: "active",
    sizeLabel: typeof seedEntry.sizeLabel === "string" ? seedEntry.sizeLabel : null,
    intelligenceRank: numOrNull(seedEntry.intelligenceRank),
    speedRank: numOrNull(seedEntry.speedRank),
    rpmLimit: numOrNull(limits.rpm),
    rpdLimit: numOrNull(limits.rpd),
    tpmLimit: numOrNull(limits.tpm),
    tpdLimit: numOrNull(limits.tpd),
    monthlyTokenBudget: typeof seedEntry.monthlyTokenBudget === "string" ? seedEntry.monthlyTokenBudget : null,
    contextWindow: numOrNull(seedEntry.contextWindow),
    capabilities: capabilitiesOf(seedEntry),
    power: numOrNull(seedEntry.power),
    powerSource: typeof seedEntry.powerSource === "string" ? seedEntry.powerSource : null,
    routable: seedEntry.routable === true ? 1 : 0,
  };
}

function applyOverrides(entry, override) {
  if (!override || typeof override !== "object") return entry;
  const out = { ...entry };
  for (const field of CATALOG_FIELDS) {
    if (Object.hasOwn(override, field) && override[field] !== undefined) {
      out[field] = override[field];
    }
  }
  if (typeof override.status === "string") out.status = override.status;
  return out;
}

/**
 * Apply one feed entry to the catalog.
 * - Tombstoned (owner-deleted) entries stay deleted.
 * - Owner-disabled entries keep their status; metadata still refreshes
 *   unless the owner overrode that field.
 * - Owner overrides win per-field, forever, until the owner clears them.
 * Returns "inserted" | "updated" | "skipped-tombstone" | "skipped-disabled"?.
 */
export function applyEntry(store, seedEntry, source, nowIso = new Date().toISOString()) {
  const provider = seedEntry?.provider;
  const modelId = seedEntry?.modelId;
  if (typeof provider !== "string" || !provider || typeof modelId !== "string" || !modelId) {
    return "skipped-invalid";
  }
  if (store.isTombstoned?.(provider, modelId)) return "skipped-tombstone";
  const incoming = toEntry(seedEntry, source);
  const existing = store.getEntry(provider, modelId);
  if (!existing) {
    store.upsertEntry({ ...incoming, fetchedAt: nowIso, verifiedAt: null, observedModelId: null, observedAt: null, consecutiveFailures: 0, lastError: null, lastSeenAt: null, overrideJson: null });
    return "inserted";
  }
  const override = existing.overrideJson && typeof existing.overrideJson === "object" ? existing.overrideJson : null;
  const merged = applyOverrides({ ...existing, ...incoming, status: existing.status, fetchedAt: nowIso }, override);
  // A feed update never re-enables a model the owner disabled, and never
  // revives a dead one on metadata alone (only a live success revives).
  merged.status = existing.status;
  store.upsertEntry(merged);
  return "updated";
}

/** Apply a whole snapshot/seed. Returns counts per outcome. */
export function applyEntries(store, seedEntries, source, nowIso = new Date().toISOString()) {
  const counts = { inserted: 0, updated: 0, skippedTombstone: 0, skippedInvalid: 0 };
  for (const e of seedEntries || []) {
    const r = applyEntry(store, e, source, nowIso);
    if (r === "inserted") counts.inserted++;
    else if (r === "updated") counts.updated++;
    else if (r === "skipped-tombstone") counts.skippedTombstone++;
    else counts.skippedInvalid++;
  }
  return counts;
}

/** Apply the committed seed file (checksum-verified) to an empty catalog. */
export function applySeed(store, seed, nowIso = new Date().toISOString()) {
  if (!verifySeedChecksum(seed)) {
    throw new Error("[free-pool] seed checksum mismatch — refusing to apply");
  }
  return applyEntries(store, seed.entries, "freellmapi-snapshot", nowIso);
}

/**
 * Record a liveness observation for one catalog entry.
 * outcome: "ok" | "not_found" | "auth" | "rate_limited" | "error"
 * Only "not_found" (HTTP 404, or absent from the provider's live
 * /v1/models) counts toward death; 401/429/5xx are transient and never
 * kill a model. Death needs DEAD_AFTER_CONSECUTIVE_FAILURES in a row.
 */
export function markLiveness(store, provider, modelId, outcome, nowIso = new Date().toISOString()) {
  const entry = store.getEntry(provider, modelId);
  if (!entry) return null;
  const next = { ...entry, lastError: outcome === "ok" ? null : outcome };
  if (outcome === "ok") {
    next.consecutiveFailures = 0;
    next.lastSeenAt = nowIso;
    if (next.status === "dead") next.status = "active";
  } else if (outcome === "not_found") {
    next.consecutiveFailures = (entry.consecutiveFailures || 0) + 1;
    if (next.consecutiveFailures >= DEAD_AFTER_CONSECUTIVE_FAILURES) next.status = "dead";
  }
  // auth / rate_limited / error: transient — record, don't count.
  store.upsertEntry(next);
  return next;
}

/**
 * Apply a provider's live /v1/models id list.
 * - Ids present: seen-alive (failures reset, lastSeenAt set).
 * - Ids absent from the live list: a "not found" observation (death after N).
 * - Ids in the live list but not in the catalog: new QUARANTINE entries —
 *   visible in the dashboard, never routed until the Fase 6 onboarding
 *   scan passes them.
 */
export function applyLiveModelIds(store, provider, liveModelIds, nowIso = new Date().toISOString()) {
  const live = new Set((liveModelIds || []).filter((id) => typeof id === "string"));
  const summary = { seen: 0, missed: 0, quarantined: 0, died: 0 };
  for (const entry of store.listEntries({ provider })) {
    if (live.has(entry.modelId)) {
      markLiveness(store, provider, entry.modelId, "ok", nowIso);
      summary.seen++;
    } else {
      const before = entry.status;
      const next = markLiveness(store, provider, entry.modelId, "not_found", nowIso);
      summary.missed++;
      if (next && next.status === "dead" && before !== "dead") summary.died++;
    }
  }
  for (const id of live) {
    if (!store.getEntry(provider, id)) {
      store.upsertEntry({
        provider, modelId: id, displayName: id, source: "live-models",
        status: "quarantine", sizeLabel: null, intelligenceRank: null, speedRank: null,
        rpmLimit: null, rpdLimit: null, tpmLimit: null, tpdLimit: null,
        monthlyTokenBudget: null, contextWindow: null, capabilities: ["chat"],
        power: null, powerSource: null, routable: 0,
        fetchedAt: nowIso, verifiedAt: null, observedModelId: null, observedAt: null,
        consecutiveFailures: 0, lastError: null, lastSeenAt: nowIso, overrideJson: null,
      });
      summary.quarantined++;
    }
  }
  return summary;
}

/**
 * Quarantine gate for the Fase 6 onboarding scan. The scan calls this with
 * its verdict; until then the entry stays quarantined and unroutable.
 * pass=true promotes to active (verifiedAt set); pass=false keeps quarantine
 * and records the reason as lastError.
 */
export function verifyQuarantineEntry(store, provider, modelId, pass, reason = null, nowIso = new Date().toISOString()) {
  const entry = store.getEntry(provider, modelId);
  if (!entry || entry.status !== "quarantine") return null;
  const next = { ...entry, verifiedAt: pass ? nowIso : entry.verifiedAt, lastError: pass ? null : (reason || "scan-failed") };
  if (pass) {
    next.status = "active";
    next.routable = 1;
  }
  store.upsertEntry(next);
  return next;
}

/**
 * Pin the model id the provider actually returned (alias drift guard).
 * When a provider answers "model": "gpt-4o-2024-08-06" to a request for
 * "gpt-4o" (or silently swaps the weights behind an alias), the observed
 * id is recorded with a timestamp instead of trusting the requested id.
 */
export function recordObservedModelId(store, provider, modelId, observedId, nowIso = new Date().toISOString()) {
  if (typeof observedId !== "string" || !observedId || observedId === modelId) return null;
  const entry = store.getEntry(provider, modelId);
  if (!entry) return null;
  const next = { ...entry, observedModelId: observedId, observedAt: nowIso };
  store.upsertEntry(next);
  return next;
}

export function comparePoolOrder(a, b) {
  const sizeA = a.sizeLabel && SIZE_ORDER[a.sizeLabel] !== undefined ? SIZE_ORDER[a.sizeLabel] : 4;
  const sizeB = b.sizeLabel && SIZE_ORDER[b.sizeLabel] !== undefined ? SIZE_ORDER[b.sizeLabel] : 4;
  if (sizeA !== sizeB) return sizeA - sizeB;
  const speedA = typeof a.speedRank === "number" ? a.speedRank : 9999;
  const speedB = typeof b.speedRank === "number" ? b.speedRank : 9999;
  if (speedA !== speedB) return speedA - speedB;
  if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1;
  return a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0;
}

/**
 * Resolve the pool's routable members, in try order.
 * @param {object} store
 * @param {object} opts - { providersWithConnection:Set<string>, isExhausted:(entry, connectionId)=>boolean, connectionIdFor:(provider)=>string|null }
 * @returns {string[]} model strings "provider/modelId" in try order.
 */
export function resolvePoolMembers(store, opts = {}) {
  const { providersWithConnection = new Set(), isExhausted = null, connectionIdFor = null } = opts;
  const entries = store.listEntries({ status: "active" })
    .filter((e) => e.routable === 1 && providersWithConnection.has(e.provider));
  // Sort batch unit Rust R2 (native.js, fallback JS identik dengan
  // comparePoolOrder di atas); satu penyeberangan untuk seluruh daftar.
  const sorted = sortPoolOrderIndices(entries).map((i) => entries[i]);
  entries.length = 0;
  entries.push(...sorted);
  const out = [];
  for (const e of entries) {
    if (typeof isExhausted === "function") {
      const connectionId = typeof connectionIdFor === "function" ? connectionIdFor(e.provider) : null;
      if (isExhausted(e, connectionId)) continue;
    }
    out.push(`${e.provider}/${e.modelId}`);
  }
  return out;
}
