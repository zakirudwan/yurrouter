// Public API barrel — all DB functions
import { getAdapter } from "./driver.js";
import { stringifyJson, parseJson } from "./helpers/jsonCol.js";
import { encryptConnectionData } from "@/lib/yur/connCrypto.js";
import { getProviderConnections } from "./repos/connectionsRepo.js";
import { keyAccessFromColumns, keyAccessToColumns, validateKeyAccessInput } from "@/shared/utils/keyAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { stripForeignSettingsSecrets } from "@/lib/settingsSecrets.js";

// Settings
export {
  getSettings, updateSettings, isCloudEnabled, getCloudUrl, exportSettings,
} from "./repos/settingsRepo.js";

// Provider connections
export {
  getProviderConnections, getProviderConnectionById,
  createProviderConnection, updateProviderConnection,
  updateProviderConnectionIfRefreshTokenMatches,
  deleteProviderConnection, deleteProviderConnectionsByProvider,
  reorderProviderConnections, cleanupProviderConnections,
  getConnectionEncryptionStatus, migrateConnectionSecrets,
} from "./repos/connectionsRepo.js";

// Provider nodes
export {
  getProviderNodes, getProviderNodeById,
  createProviderNode, updateProviderNode, deleteProviderNode,
} from "./repos/nodesRepo.js";

// Proxy pools
export {
  getProxyPools, getProxyPoolById,
  createProxyPool, updateProxyPool, deleteProxyPool,
} from "./repos/proxyPoolsRepo.js";

// API keys
export {
  getApiKeys, getApiKeyById, getApiKeyByKey, createApiKey, updateApiKey, deleteApiKey, validateApiKey,
  findApiKeyByHash,
} from "./repos/apiKeysRepo.js";

// Key templates (Fase C item 28+30)
export {
  listKeyTemplates, getKeyTemplateByName, getKeyTemplateById,
  createKeyTemplate, updateKeyTemplate, deleteKeyTemplate,
} from "./repos/keyTemplatesRepo.js";

// Combos
export {
  getCombos, getComboById, getComboByName,
  createCombo, updateCombo, deleteCombo,
} from "./repos/combosRepo.js";

// Aliases (model + custom + mitm)
export {
  getModelAliases, setModelAlias, deleteModelAlias,
  getCustomModels, addCustomModel, deleteCustomModel, deleteCustomModelsByProvider,
  getMitmAlias, setMitmAliasAll,
} from "./repos/aliasRepo.js";

// Pricing
export {
  getPricing, getPricingForModel, updatePricing, resetPricing, resetAllPricing,
} from "./repos/pricingRepo.js";

// Disabled models
export {
  getDisabledModels, getDisabledByProvider, disableModels, enableModels,
} from "./repos/disabledModelsRepo.js";

// Free pool (YurRouter Fase 4)
export {
  getFreeCatalogEntry, listFreeCatalogEntries, upsertFreeCatalogEntry,
  deleteFreeCatalogEntry, isFreeCatalogTombstoned, countFreeCatalogEntries,
  getFreeQuotaState, listFreeQuotaStates, saveFreeQuotaState,
  recordFreePoolUsageAtomic, recordFreePoolRateLimitAtomic,
  getFreePoolFeedState, setFreePoolFeedState, freePoolStoreSync,
} from "./repos/freePoolRepo.js";

// YurRouter Fase 6 — chat, scan, health, notifikasi, ledger biaya
export {
  yurKv,
  listChatSessions, getChatSession, upsertChatSession, addChatMessage, deleteChatSession,
  saveScanResult, listScanResults, getLatestScanResult, getLatestLivenessVerdicts,
  listEvalResults, getLatestEvalResult,
  getModelHealth, listModelHealth, getModelHealthMapSync, upsertModelHealth, deleteModelHealth,
  latencyBucketColumn, buildRollupUpsertSql, upsertHealthRollup, listHealthRollup,
  listNotifications, countActiveNotifications, findActiveNotification,
  createNotification, resolveNotifications, dismissNotification, dismissAllNotifications,
  recordCostLedger, listCostLedger,
} from "./repos/yurRepo.js";

// YurRouter Fase 7 — log keputusan routing, label capability, budget
export {
  saveRoutingDecision, listRoutingDecisions, getRoutingDecision, countRoutingDecisions,
  countSmartRoutingDecisions, countRoutingDecisionsByModel,
  listCapabilityLabels, getCapabilityLabels, setCapabilityLabel, deleteCapabilityLabel,
  getRoutingBudget, addRoutingSpend,
} from "./repos/yurRepo.js";

// YurRouter Fase 9 — hit rate limit per API key (audit 429)
export {
  recordRateLimitHit, listRateLimitHits,
} from "./repos/yurRepo.js";

// YurRouter Fase 8 — status masking, jadwal scan, profil latensi, referensi
export {
  upsertMaskingStatus, applyScanVerdictAtomic, getMaskingStatus, listMaskingStatus, getMaskingStatusMapSync,
  listScanSchedules, upsertScanSchedule, getDueScanSchedules, updateScanScheduleAfterRun, deferScanSchedule,
  getLatencyProfile, listLatencyProfiles, upsertLatencyProfile,
  saveReferenceFingerprint, listReferenceFingerprints, getReferenceFingerprint,
  deleteReferenceFingerprint, countSamplingProbes,
} from "./repos/yurRepo.js";

// Usage
export {
  statsEmitter, trackPendingRequest, getActiveRequests,
  saveRequestUsage, getUsageHistory, getUsageHistoryPage, getUsageHistoryById, getUsageStats, getKeyUsage, getChartData,
  appendRequestLog, getRecentLogs,
} from "./repos/usageRepo.js";

// Request details
export {
  saveRequestDetail, getRequestDetails, getRequestDetailById, getDistinctProviders,
} from "./repos/requestDetailsRepo.js";

// Export/import full DB
export async function exportDb() {
  const db = await getAdapter();
  const { exportSettings } = await import("./repos/settingsRepo.js");

  // Fase 9: koneksi diekspor dalam bentuk TERDEKRIPSI (seperti sebelum
  // enkripsi at-rest) — backup Fase 6 mengenkripsi SELURUH payload dengan
  // passphrase, jadi rahasia tetap tidak pernah keluar sebagai teks polos
  // dari jalur backup. Import mengenkripsi ulang di bawah master secret
  // instance tujuan (lihat importDb). `encryptionState`/`encryptionError`
  // adalah metadata baca — bukan bagian data koneksi.
  const providerConnections = (await getProviderConnections()).map((c) => {
    const { encryptionState, encryptionError, ...rest } = c;
    return rest;
  });

  const out = {
    // 4 kunci secret asing (jwtSecret/apiKeySecret/initialPassword/
    // masterKey) tidak ikut export; password/oidc/webhook/mitm
    // tetap supaya restore utuh (backup terenkripsi/password-gated).
    settings: stripForeignSettingsSecrets(await exportSettings()),
    providerConnections,
    providerNodes: db.all(`SELECT * FROM providerNodes`).map((r) => ({ ...parseJson(r.data, {}), id: r.id, type: r.type, name: r.name, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    proxyPools: db.all(`SELECT * FROM proxyPools`).map((r) => ({ ...parseJson(r.data, {}), id: r.id, isActive: r.isActive === 1, testStatus: r.testStatus, createdAt: r.createdAt, updatedAt: r.updatedAt })),
    apiKeys: db.all(`SELECT * FROM apiKeys`).map((r) => ({ id: r.id, key: r.keyHash?null:r.key, keyHash: r.keyHash||null, keyPrefix: r.keyPrefix||null, mustRotate: r.mustRotate===1, name: r.name, machineId: r.machineId, isActive: r.isActive === 1, createdAt: r.createdAt, access: keyAccessFromColumns(r.accessRestricted, r.accessAllow), rpmLimit: r.rpmLimit ?? null, tpmLimit: r.tpmLimit ?? null, keyGroup:r.keyGroup||null,keyTemplate:r.keyTemplate||null,routingRules:parseJson(r.routingRules,null),quotaTokenDaily:r.quotaTokenDaily??null,quotaTokenMonthly:r.quotaTokenMonthly??null,quotaUsdDailyMicro:r.quotaUsdDailyMicro??null,quotaUsdMonthlyMicro:r.quotaUsdMonthlyMicro??null,quotaIdrDaily:r.quotaIdrDaily??null,quotaIdrMonthly:r.quotaIdrMonthly??null })),
    combos: db.all(`SELECT * FROM combos`).map((r) => ({ id: r.id, name: r.name, kind: r.kind, models: parseJson(r.models, []), createdAt: r.createdAt, updatedAt: r.updatedAt })),
    modelAliases: {},
    customModels: [],
    mitmAlias: {},
    pricing: {},
  };

  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'modelAliases'`)) out.modelAliases[r.key] = parseJson(r.value);
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'customModels'`)) out.customModels.push(parseJson(r.value));
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'mitmAlias'`)) out.mitmAlias[r.key] = parseJson(r.value);
  for (const r of db.all(`SELECT key, value FROM kv WHERE scope = 'pricing'`)) out.pricing[r.key] = parseJson(r.value);

  return out;
}

/**
 * Upsert koneksi provider (tanpa transaksi sendiri — pemanggil yang
 * membungkus). Dipakai importDb (full restore, di dalam transaksi wipe)
 * dan restore OAuth (merge tanpa wipe, item 12). Satu jalur penulisan
 * supaya enkripsi-ulang rahasia tidak bercabang dua.
 */
export function upsertProviderConnections(db, connections) {
  for (const c of connections || []) {
    const { id, provider, authType, name, email, priority, isActive, createdAt, updatedAt, encryptionState, encryptionError, ...rest } = c;
    // Fase 9: rahasia plaintext dari backup diekripsi ulang di bawah master
    // secret instance ini; envelope lama (backup dari instance yang sama)
    // dipertahankan apa adanya oleh encryptConnectionData.
    const { data: cleaned, envelope } = encryptConnectionData(rest, id);
    if (envelope) cleaned._yurEnc = envelope;
    db.run(
      `INSERT OR REPLACE INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, provider, authType || "oauth", name || null, email || null, priority || null, isActive === false ? 0 : 1, stringifyJson(cleaned), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
    );
  }
}

export async function importDb(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Invalid database payload");
  }
  const db = await getAdapter();

  db.transaction(() => {
    // Wipe all tables (keep _meta)
    db.run(`DELETE FROM settings`);
    db.run(`DELETE FROM providerConnections`);
    db.run(`DELETE FROM providerNodes`);
    db.run(`DELETE FROM proxyPools`);
    db.run(`DELETE FROM apiKeys`);
    db.run(`DELETE FROM combos`);
    db.run(`DELETE FROM kv WHERE scope IN ('modelAliases', 'customModels', 'mitmAlias', 'pricing')`);

    // Settings
    if (payload.settings) {
      db.run(`INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, [stringifyJson(stripForeignSettingsSecrets(payload.settings))]);
    }

    upsertProviderConnections(db, payload.providerConnections);
    for (const n of payload.providerNodes || []) {
      const { id, type, name, createdAt, updatedAt, ...rest } = n;
      db.run(
        `INSERT OR REPLACE INTO providerNodes(id, type, name, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
        [id, type || null, name || null, stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
      );
    }
    for (const p of payload.proxyPools || []) {
      const { id, isActive, testStatus, createdAt, updatedAt, ...rest } = p;
      db.run(
        `INSERT OR REPLACE INTO proxyPools(id, isActive, testStatus, data, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
        [id, isActive === false ? 0 : 1, testStatus || "unknown", stringifyJson(rest), createdAt || new Date().toISOString(), updatedAt || new Date().toISOString()]
      );
    }
    for (const k of payload.apiKeys || []) {
      // Per-key access: a backup without `access` (older version) restores
      // unrestricted, exactly as before; a malformed `access` is refused.
      let access = KEY_ACCESS_UNRESTRICTED;
      if (k.access !== undefined) {
        const checked = validateKeyAccessInput(k.access);
        if (!checked.ok) throw new Error(`apiKeys ${k.id}: ${checked.error}`);
        access = checked.value;
      }
      const cols = keyAccessToColumns(access);
      db.run(
        `INSERT OR REPLACE INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, rpmLimit, tpmLimit, keyHash, keyPrefix, mustRotate, keyGroup, keyTemplate, routingRules, quotaTokenDaily, quotaTokenMonthly, quotaUsdDailyMicro, quotaUsdMonthlyMicro, quotaIdrDaily, quotaIdrMonthly) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [k.id, k.keyHash?`hash:${k.keyHash}`:k.key, k.name || null, k.machineId || null, k.isActive === false ? 0 : 1, k.createdAt || new Date().toISOString(), cols.accessRestricted, cols.accessAllow, k.rpmLimit ?? null, k.tpmLimit ?? null, k.keyHash||null, k.keyPrefix||null, k.mustRotate?1:0, k.keyGroup||null,k.keyTemplate||null,k.routingRules?stringifyJson(k.routingRules):null,k.quotaTokenDaily??null,k.quotaTokenMonthly??null,k.quotaUsdDailyMicro??null,k.quotaUsdMonthlyMicro??null,k.quotaIdrDaily??null,k.quotaIdrMonthly??null]
      );
    }
    for (const c of payload.combos || []) {
      db.run(
        `INSERT OR REPLACE INTO combos(id, name, kind, models, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
        [c.id, c.name, c.kind || null, stringifyJson(c.models || []), c.createdAt || new Date().toISOString(), c.updatedAt || new Date().toISOString()]
      );
    }
    for (const [a, m] of Object.entries(payload.modelAliases || {})) {
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('modelAliases', ?, ?)`, [a, stringifyJson(m)]);
    }
    for (const m of payload.customModels || []) {
      const k = `${m.providerAlias}|${m.id}|${m.type || "llm"}`;
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, stringifyJson(m)]);
    }
    for (const [tool, mappings] of Object.entries(payload.mitmAlias || {})) {
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('mitmAlias', ?, ?)`, [tool, stringifyJson(mappings || {})]);
    }
    for (const [provider, models] of Object.entries(payload.pricing || {})) {
      db.run(`INSERT OR REPLACE INTO kv(scope, key, value) VALUES('pricing', ?, ?)`, [provider, stringifyJson(models || {})]);
    }
  });

  return await exportDb();
}

// Eager init helper (optional)
export async function initDb() {
  await getAdapter();
}
