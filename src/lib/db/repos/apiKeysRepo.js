import { v4 as uuidv4 } from "uuid";
import { createHash, randomBytes } from "node:crypto";
const QUOTA=["quotaTokenDaily","quotaTokenMonthly","quotaUsdDailyMicro","quotaUsdMonthlyMicro","quotaIdrDaily","quotaIdrMonthly"];
export const hashApiKeyValue=(k)=>createHash("sha256").update(String(k)).digest("hex");

// Prefix 16 karakter SHA-256 yang disimpan di usageHistory.apiKey
// (lihat saveRequestUsage/aggregateEntryToDay di usageRepo.js).
// Internal saja: raw key dan hash penuh tidak boleh keluar ke route.
export function apiKeyUsageHash(row) {
  if (!row) return null;
  if (row.keyHash && typeof row.keyHash === "string") return row.keyHash.slice(0, 16);
  const key = row.key;
  if (!key || typeof key !== "string") return null;
  if (key.startsWith("hash:")) {
    const raw = key.slice(5);
    return raw ? raw.slice(0, 16) : null;
  }
  return hashApiKeyValue(key).slice(0, 16);
}

// Tujuan agregasi usage-by-key: id/nama publik + prefix hash untuk
// mencocokkan usageHistory.apiKey. Raw key/full keyHash tidak pernah
// dikembalikan ke pemanggil.
export async function getApiKeyUsageTargets() {
  const db = await getAdapter();
  const rows = db.all(`SELECT id, name, createdAt, key, keyHash FROM apiKeys ORDER BY createdAt ASC, id ASC`);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    keyHashPrefix: apiKeyUsageHash(row),
  }));
}
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { recordAuditEvent } from "@/lib/yur/securityLog.js";


function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: null,
    name: row.name,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
    // Fase 9 — batas rate per key (null = default global).
    rpmLimit: row.rpmLimit ?? null,
    tpmLimit: row.tpmLimit ?? null,
    // Fase C (item 28+30) — grup + templat + aturan routing per key.
    keyGroup: row.keyGroup || null,
    keyTemplate: row.keyTemplate || null,
    routingRules: parseJson(row.routingRules, null),
    ...Object.fromEntries(QUOTA.map(f=>[f,row[f]??null])),
     keyPrefix: row.keyPrefix||(row.key&&!String(row.key).startsWith("hash:")?String(row.key).slice(0,12):null), mustRotate: row.mustRotate===1,
  };
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

// Used by the /v1 handlers to read the presented key's access settings.
export async function getApiKeyByKey(key) {
  if (!key || String(key).startsWith("hash:")) return null;
  const db = await getAdapter();
  const hash=hashApiKeyValue(key);
  let row = db.get(`SELECT * FROM apiKeys WHERE keyHash = ?`, [hash]);
  if(row) return rowToKey(row);
  row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [key]);
  if(!row) return null;
  // Dual-read legacy plaintext -> hash-kan + hapus plaintext, tandai rotasi.
  try{db.run(`UPDATE apiKeys SET keyHash=?, keyPrefix=?, mustRotate=1, key=? WHERE id=?`,[hash,String(key).slice(0,12),`hash:${hash}`,row.id]); row={...row,keyHash:hash,keyPrefix:String(key).slice(0,12),mustRotate:1,key:`hash:${hash}`};}catch{}
  return rowToKey(row);
}

export async function createApiKey(name, machineId) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const result = { key: `sk-yur-${randomBytes(32).toString("base64url")}` };
  const apiKey = {
    id: uuidv4(),
    name,
    key: result.key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    access: { restricted: false, allow: [] },
    rpmLimit: null,
    tpmLimit: null,
  };
  const cols = keyAccessToColumns(KEY_ACCESS_UNRESTRICTED);
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, rpmLimit, tpmLimit, keyHash, keyPrefix) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [apiKey.id, `hash:${hashApiKeyValue(apiKey.key)}`, apiKey.name, apiKey.machineId, 1, apiKey.createdAt, cols.accessRestricted, cols.accessAllow, null, null, hashApiKeyValue(apiKey.key), apiKey.key.slice(0,12)]
  );
  recordAuditEvent({ type: "api_key.created", actor: "dashboard", detail: { id: apiKey.id, name: apiKey.name } });
  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data };
    const cols = keyAccessToColumns(merged.access);
    db.run(
      `UPDATE apiKeys SET name = ?, machineId = ?, isActive = ?, accessRestricted = ?, accessAllow = ?, rpmLimit = ?, tpmLimit = ?, keyGroup = ?, keyTemplate = ?, routingRules = ?, quotaTokenDaily=?, quotaTokenMonthly=?, quotaUsdDailyMicro=?, quotaUsdMonthlyMicro=?, quotaIdrDaily=?, quotaIdrMonthly=? WHERE id = ?`,
      [merged.name, merged.machineId, merged.isActive ? 1 : 0, cols.accessRestricted, cols.accessAllow, merged.rpmLimit ?? null, merged.tpmLimit ?? null, merged.keyGroup || null, merged.keyTemplate || null, merged.routingRules ? stringifyJson(merged.routingRules) : null, ...QUOTA.map(f=>merged[f]??null), id]
    );
    result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
  });
  if (result) recordAuditEvent({ type: "api_key.updated", actor: "dashboard", detail: { id, fields: Object.keys(data || {}) } });
  return result;
}

/**
 * Cari key dari hash 16-karakter (sha256, sama dengan hashApiKey di
 * smartRouting.js). Dipakai jalur smart yang hanya membawa hash, bukan
 * key mentah. Key sedikit (<100) — pemindaian linear cukup.
 */
export async function findApiKeyByHash(hash) {
  if (!hash || hash === "local") return null;
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys`);
  for (const row of rows) {
    if (!row.key) continue;
    const h = row.keyHash ? row.keyHash.slice(0,16) : createHash("sha256").update(String(row.key)).digest("hex").slice(0, 16);
    if (h === hash) return rowToKey(row);
  }
  return null;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  try{db.run(`DELETE FROM apiKeyQuotaUsage WHERE apiKeyId = ?`, [id]);}catch{}
  const res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
  const deleted = (res?.changes ?? 0) > 0;
  if (deleted) recordAuditEvent({ type: "api_key.deleted", actor: "dashboard", detail: { id } });
  return deleted;
}

export async function validateApiKey(key) {
  if(!key||String(key).startsWith("hash:"))return false;
  const db = await getAdapter();
  const row = db.get(`SELECT isActive FROM apiKeys WHERE keyHash = ? OR key = ?`, [hashApiKeyValue(key), key]);
  if (!row) return false;
  return row.isActive === 1 || row.isActive === true;
}
