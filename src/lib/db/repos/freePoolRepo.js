// Free-pool DB repo (YurRouter Fase 4): catalog entries, tombstones,
// per-key quota state, and feed state (kv scope "freePool").
//
// This repo is the ONLY writer to the freeCatalog / freeCatalogTombstones /
// freeQuota tables. It never touches providerConnections, the provider
// registry, or any endpoint/auth configuration — the feed guard is
// structural: there is no code path here that could write a base URL.

import { getAdapter, getAdapterSync } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const FEED_SCOPE = "freePool";

function rowToEntry(row) {
  if (!row) return null;
  return {
    provider: row.provider,
    modelId: row.modelId,
    displayName: row.displayName,
    source: row.source,
    status: row.status,
    sizeLabel: row.sizeLabel,
    intelligenceRank: row.intelligenceRank,
    speedRank: row.speedRank,
    rpmLimit: row.rpmLimit,
    rpdLimit: row.rpdLimit,
    tpmLimit: row.tpmLimit,
    tpdLimit: row.tpdLimit,
    monthlyTokenBudget: row.monthlyTokenBudget,
    contextWindow: row.contextWindow,
    capabilities: parseJson(row.capabilities, ["chat"]),
    power: row.power,
    powerSource: row.powerSource,
    routable: row.routable === 1 || row.routable === true ? 1 : 0,
    fetchedAt: row.fetchedAt,
    verifiedAt: row.verifiedAt,
    observedModelId: row.observedModelId,
    observedAt: row.observedAt,
    consecutiveFailures: row.consecutiveFailures || 0,
    lastError: row.lastError,
    lastSeenAt: row.lastSeenAt,
    overrideJson: parseJson(row.overrideJson, null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const ENTRY_COLUMNS = [
  "provider", "modelId", "displayName", "source", "status",
  "sizeLabel", "intelligenceRank", "speedRank",
  "rpmLimit", "rpdLimit", "tpmLimit", "tpdLimit",
  "monthlyTokenBudget", "contextWindow", "capabilities",
  "power", "powerSource", "routable",
  "fetchedAt", "verifiedAt", "observedModelId", "observedAt",
  "consecutiveFailures", "lastError", "lastSeenAt", "overrideJson",
];

export async function getFreeCatalogEntry(provider, modelId) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM freeCatalog WHERE provider = ? AND modelId = ?`, [provider, modelId]);
  return rowToEntry(row);
}

export async function listFreeCatalogEntries(filter = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (filter.provider) { where.push("provider = ?"); params.push(filter.provider); }
  if (filter.status) { where.push("status = ?"); params.push(filter.status); }
  if (filter.source) { where.push("source = ?"); params.push(filter.source); }
  const sql = `SELECT * FROM freeCatalog${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY provider ASC, modelId ASC`;
  return db.all(sql, params).map(rowToEntry);
}

export async function upsertFreeCatalogEntry(entry) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const existing = db.get(`SELECT createdAt FROM freeCatalog WHERE provider = ? AND modelId = ?`, [entry.provider, entry.modelId]);
  const values = {
    ...entry,
    capabilities: stringifyJson(Array.isArray(entry.capabilities) ? entry.capabilities : ["chat"]),
    overrideJson: entry.overrideJson ? stringifyJson(entry.overrideJson) : null,
    routable: entry.routable === 1 || entry.routable === true ? 1 : 0,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  const cols = [...ENTRY_COLUMNS, "createdAt", "updatedAt"];
  const placeholders = cols.map(() => "?").join(", ");
  const updates = cols.filter((c) => c !== "provider" && c !== "modelId").map((c) => `${c} = excluded.${c}`).join(", ");
  db.run(
    `INSERT INTO freeCatalog(${cols.join(", ")}) VALUES(${placeholders}) ON CONFLICT(provider, modelId) DO UPDATE SET ${updates}`,
    cols.map((c) => values[c] ?? null)
  );
  return getFreeCatalogEntry(entry.provider, entry.modelId);
}

export async function deleteFreeCatalogEntry(provider, modelId) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.transaction(() => {
    db.run(`DELETE FROM freeCatalog WHERE provider = ? AND modelId = ?`, [provider, modelId]);
    db.run(
      `INSERT INTO freeCatalogTombstones(provider, modelId, deletedAt) VALUES(?, ?, ?) ON CONFLICT(provider, modelId) DO UPDATE SET deletedAt = excluded.deletedAt`,
      [provider, modelId, now]
    );
  });
  return true;
}

export async function isFreeCatalogTombstoned(provider, modelId) {
  const db = await getAdapter();
  const row = db.get(`SELECT 1 AS x FROM freeCatalogTombstones WHERE provider = ? AND modelId = ?`, [provider, modelId]);
  return !!row;
}

export async function countFreeCatalogEntries() {
  const db = await getAdapter();
  return db.get(`SELECT COUNT(*) AS c FROM freeCatalog`)?.c ?? 0;
}

// ─── Per-key quota state ────────────────────────────────────────────────────

const QUOTA_COLUMNS = [
  "rpmUsed", "rpmWindowStart", "rpdUsed", "rpdWindowStart",
  "tpmUsed", "tpmWindowStart", "tpdUsed", "tpdWindowStart",
  "learnedRpm", "learnedRpd", "learnedTpm", "learnedTpd",
  "exhaustedUntil", "last429At",
];

export async function getFreeQuotaState(connectionId, provider, modelId) {
  const db = await getAdapter();
  const row = db.get(
    `SELECT * FROM freeQuota WHERE connectionId = ? AND provider = ? AND modelId = ?`,
    [connectionId, provider, modelId]
  );
  if (!row) return null;
  const out = { connectionId: row.connectionId, provider: row.provider, modelId: row.modelId, updatedAt: row.updatedAt };
  for (const c of QUOTA_COLUMNS) out[c] = row[c] ?? null;
  return out;
}

export async function listFreeQuotaStates() {
  const db = await getAdapter();
  return db.all(`SELECT * FROM freeQuota ORDER BY provider ASC, modelId ASC`).map((row) => {
    const out = { connectionId: row.connectionId, provider: row.provider, modelId: row.modelId, updatedAt: row.updatedAt };
    for (const c of QUOTA_COLUMNS) out[c] = row[c] ?? null;
    return out;
  });
}

export async function saveFreeQuotaState(connectionId, provider, modelId, state) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const cols = ["connectionId", "provider", "modelId", ...QUOTA_COLUMNS, "updatedAt"];
  const placeholders = cols.map(() => "?").join(", ");
  const updates = [...QUOTA_COLUMNS, "updatedAt"].map((c) => `${c} = excluded.${c}`).join(", ");
  const values = { connectionId, provider, modelId, updatedAt: now };
  for (const c of QUOTA_COLUMNS) values[c] = state?.[c] ?? null;
  db.run(
    `INSERT INTO freeQuota(${cols.join(", ")}) VALUES(${placeholders}) ON CONFLICT(connectionId, provider, modelId) DO UPDATE SET ${updates}`,
    cols.map((c) => values[c] ?? null)
  );
  return getFreeQuotaState(connectionId, provider, modelId);
}

// ─── Feed state (kv scope "freePool") ───────────────────────────────────────

export async function getFreePoolFeedState(key) {
  const db = await getAdapter();
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [FEED_SCOPE, key]);
  return row ? parseJson(row.value, null) : null;
}

export async function setFreePoolFeedState(key, value) {
  const db = await getAdapter();
  db.run(
    `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
    [FEED_SCOPE, key, stringifyJson(value)]
  );
  return value;
}

/** Synchronous store adapter for the pure catalog module (catalog.js). */
export function freePoolStoreSync() {
  const db = getAdapterSync();
  return {
    getEntry: (provider, modelId) => {
      const row = db.get(`SELECT * FROM freeCatalog WHERE provider = ? AND modelId = ?`, [provider, modelId]);
      return rowToEntry(row);
    },
    listEntries: (filter = {}) => {
      const where = [];
      const params = [];
      if (filter.provider) { where.push("provider = ?"); params.push(filter.provider); }
      if (filter.status) { where.push("status = ?"); params.push(filter.status); }
      const sql = `SELECT * FROM freeCatalog${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY provider ASC, modelId ASC`;
      return db.all(sql, params).map(rowToEntry);
    },
    upsertEntry: (entry) => {
      const now = new Date().toISOString();
      const existing = db.get(`SELECT createdAt FROM freeCatalog WHERE provider = ? AND modelId = ?`, [entry.provider, entry.modelId]);
      const values = {
        ...entry,
        capabilities: stringifyJson(Array.isArray(entry.capabilities) ? entry.capabilities : ["chat"]),
        overrideJson: entry.overrideJson ? stringifyJson(entry.overrideJson) : null,
        routable: entry.routable === 1 || entry.routable === true ? 1 : 0,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      const cols = [...ENTRY_COLUMNS, "createdAt", "updatedAt"];
      const placeholders = cols.map(() => "?").join(", ");
      const updates = cols.filter((c) => c !== "provider" && c !== "modelId").map((c) => `${c} = excluded.${c}`).join(", ");
      db.run(
        `INSERT INTO freeCatalog(${cols.join(", ")}) VALUES(${placeholders}) ON CONFLICT(provider, modelId) DO UPDATE SET ${updates}`,
        cols.map((c) => values[c] ?? null)
      );
    },
    isTombstoned: (provider, modelId) => !!db.get(`SELECT 1 AS x FROM freeCatalogTombstones WHERE provider = ? AND modelId = ?`, [provider, modelId]),
  };
}
