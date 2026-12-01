// YurRouter Fase 6 — data layer: chat dashboard, hasil scan, kesehatan
// model, notifikasi, dan ledger biaya. Satu-satunya penulis ke tabel yur*.
//
// Aturan:
// - Notifikasi TIDAK PERNAH menyimpan token atau potongan prompt.
// - Ledger biaya: costMicroUsd NULL = harga tidak diketahui (bukan Rp 0).

import { getAdapter, getAdapterSync } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";

export const yurKv = makeKv("yur");

// ─── Chat sessions ────────────────────────────────────────────────────────

export async function listChatSessions(limit = 50) {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT s.*, (SELECT COUNT(*) FROM yurChatMessages m WHERE m.sessionId = s.id) AS messageCount
     FROM yurChatSessions s ORDER BY s.updatedAt DESC LIMIT ?`,
    [limit]
  );
  return rows;
}

export async function getChatSession(id) {
  const db = await getAdapter();
  const session = db.get(`SELECT * FROM yurChatSessions WHERE id = ?`, [id]);
  if (!session) return null;
  session.messages = db.all(
    `SELECT * FROM yurChatMessages WHERE sessionId = ? ORDER BY id ASC`,
    [id]
  );
  return session;
}

export async function upsertChatSession({ id, title, provider, model }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const existing = db.get(`SELECT id, title FROM yurChatSessions WHERE id = ?`, [id]);
  if (existing) {
    db.run(
      `UPDATE yurChatSessions SET title = COALESCE(?, title), provider = ?, model = ?, updatedAt = ? WHERE id = ?`,
      [title || null, provider || null, model || null, now, id]
    );
  } else {
    db.run(
      `INSERT INTO yurChatSessions(id, title, provider, model, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [id, title || "Percakapan baru", provider || null, model || null, now, now]
    );
  }
  return db.get(`SELECT * FROM yurChatSessions WHERE id = ?`, [id]);
}

export async function addChatMessage({ sessionId, role, content, model, latencyMs, promptTokens, completionTokens }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const info = db.run(
    `INSERT INTO yurChatMessages(sessionId, role, content, model, latencyMs, promptTokens, completionTokens, createdAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    [sessionId, role, content, model || null, latencyMs ?? null, promptTokens ?? null, completionTokens ?? null, now]
  );
  db.run(`UPDATE yurChatSessions SET updatedAt = ? WHERE id = ?`, [now, sessionId]);
  return db.get(`SELECT * FROM yurChatMessages WHERE id = ?`, [info.lastInsertRowid]);
}

export async function deleteChatSession(id) {
  const db = await getAdapter();
  db.transaction(() => {
    db.run(`DELETE FROM yurChatMessages WHERE sessionId = ?`, [id]);
    db.run(`DELETE FROM yurChatSessions WHERE id = ?`, [id]);
  });
  return true;
}

// ─── Scan results ─────────────────────────────────────────────────────────

export async function saveScanResult({ provider, model, claimedModel, kind, verdict, score, tests, latencyMs, error }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const info = db.run(
    `INSERT INTO yurScanResults(provider, model, claimedModel, kind, verdict, score, tests, latencyMs, error, createdAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      provider, model, claimedModel || null, kind, verdict, score ?? null,
      tests ? stringifyJson(tests) : null, latencyMs ?? null, error || null, now,
    ]
  );
  return db.get(`SELECT * FROM yurScanResults WHERE id = ?`, [info.lastInsertRowid]);
}

export async function listScanResults({ provider, model, limit = 50 } = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (provider) { where.push("provider = ?"); params.push(provider); }
  if (model) { where.push("model = ?"); params.push(model); }
  params.push(limit);
  const rows = db.all(
    `SELECT * FROM yurScanResults${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
    params
  );
  return rows.map((r) => ({ ...r, tests: parseJson(r.tests, null) }));
}

export async function getLatestScanResult(provider, model, kind = null) {
  const db = await getAdapter();
  const row = kind
    ? db.get(`SELECT * FROM yurScanResults WHERE provider = ? AND model = ? AND kind = ? ORDER BY id DESC LIMIT 1`, [provider, model, kind])
    : db.get(`SELECT * FROM yurScanResults WHERE provider = ? AND model = ? ORDER BY id DESC LIMIT 1`, [provider, model]);
  if (!row) return null;
  row.tests = parseJson(row.tests, null);
  return row;
}

// ─── Model health ─────────────────────────────────────────────────────────

export const HEALTH_STATUSES = ["healthy", "dead", "rate_limited", "quota_exhausted", "auth_failed", "error"];
export const UNHEALTHY_STATUSES = ["dead", "rate_limited", "quota_exhausted", "auth_failed", "error"];

export async function getModelHealth(provider, model) {
  const db = await getAdapter();
  return db.get(`SELECT * FROM yurModelHealth WHERE provider = ? AND model = ?`, [provider, model]) || null;
}

export async function listModelHealth({ status = null } = {}) {
  const db = await getAdapter();
  const rows = status
    ? db.all(`SELECT * FROM yurModelHealth WHERE status = ? ORDER BY lastCheckedAt DESC`, [status])
    : db.all(`SELECT * FROM yurModelHealth ORDER BY lastCheckedAt DESC`);
  return rows;
}

/** Synchronous map provider/model -> health row (dipakai jalur routing). */
export function getModelHealthMapSync() {
  const db = getAdapterSync();
  const rows = db.all(`SELECT * FROM yurModelHealth`);
  const map = new Map();
  for (const r of rows) map.set(`${r.provider}/${r.model}`, r);
  return map;
}

export async function upsertModelHealth({ provider, model, status, consecutiveFailures, lastError, quotaRemaining }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const existing = db.get(`SELECT * FROM yurModelHealth WHERE provider = ? AND model = ?`, [provider, model]);
  if (existing) {
    db.run(
      `UPDATE yurModelHealth SET status = ?, consecutiveFailures = ?, lastError = ?, lastCheckedAt = ?, quotaRemaining = COALESCE(?, quotaRemaining) WHERE provider = ? AND model = ?`,
      [status, consecutiveFailures ?? existing.consecutiveFailures ?? 0, lastError ?? existing.lastError ?? null, now, quotaRemaining ?? null, provider, model]
    );
  } else {
    db.run(
      `INSERT INTO yurModelHealth(provider, model, status, consecutiveFailures, lastError, lastCheckedAt, quotaRemaining)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [provider, model, status, consecutiveFailures ?? 0, lastError || null, now, quotaRemaining ?? null]
    );
  }
  return getModelHealth(provider, model);
}

// ─── Notifications ────────────────────────────────────────────────────────

export async function listNotifications({ status = null, limit = 100 } = {}) {
  const db = await getAdapter();
  const rows = status
    ? db.all(`SELECT * FROM yurNotifications WHERE status = ? ORDER BY id DESC LIMIT ?`, [status, limit])
    : db.all(`SELECT * FROM yurNotifications ORDER BY id DESC LIMIT ?`, [limit]);
  return rows;
}

export async function countActiveNotifications() {
  const db = await getAdapter();
  return db.get(`SELECT COUNT(*) AS c FROM yurNotifications WHERE status = 'active'`)?.c ?? 0;
}

export async function findActiveNotification(dedupKey) {
  const db = await getAdapter();
  return db.get(
    `SELECT * FROM yurNotifications WHERE dedupKey = ? AND status = 'active' ORDER BY id DESC LIMIT 1`,
    [dedupKey]
  ) || null;
}

export async function createNotification({ kind, provider, model, title, message, dedupKey }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const info = db.run(
    `INSERT INTO yurNotifications(kind, provider, model, title, message, status, dedupKey, createdAt)
     VALUES(?, ?, ?, ?, ?, 'active', ?, ?)`,
    [kind, provider || null, model || null, title, message, dedupKey || null, now]
  );
  return db.get(`SELECT * FROM yurNotifications WHERE id = ?`, [info.lastInsertRowid]);
}

export async function resolveNotifications({ provider, model, kind = null }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const params = [now, provider, model];
  let sql = `UPDATE yurNotifications SET status = 'recovered', resolvedAt = ? WHERE provider = ? AND model = ? AND status = 'active'`;
  if (kind) { sql += ` AND kind = ?`; params.push(kind); }
  const info = db.run(sql, params);
  return info.changes ?? 0;
}

export async function dismissNotification(id) {
  const db = await getAdapter();
  db.run(`UPDATE yurNotifications SET status = 'dismissed', resolvedAt = ? WHERE id = ?`, [new Date().toISOString(), id]);
  return true;
}

export async function dismissAllNotifications() {
  const db = await getAdapter();
  db.run(`UPDATE yurNotifications SET status = 'dismissed', resolvedAt = ? WHERE status = 'active'`, [new Date().toISOString()]);
  return true;
}

// ─── Cost ledger ──────────────────────────────────────────────────────────

export async function recordCostLedger({ timestamp, provider, model, source, promptTokens, completionTokens, costMicroUsd, fxRateMicro, fxDate, includeInSavings }) {
  const db = await getAdapter();
  const info = db.run(
    `INSERT INTO yurCostLedger(timestamp, provider, model, source, promptTokens, completionTokens, costMicroUsd, fxRateMicro, fxDate, includeInSavings)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      timestamp || new Date().toISOString(), provider || null, model || null, source || "api",
      promptTokens ?? 0, completionTokens ?? 0,
      costMicroUsd ?? null, fxRateMicro ?? null, fxDate || null, includeInSavings ? 1 : 0,
    ]
  );
  return info.lastInsertRowid;
}

export async function listCostLedger({ startIso, endIso, includeInSavings = null } = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (startIso) { where.push("timestamp >= ?"); params.push(startIso); }
  if (endIso) { where.push("timestamp <= ?"); params.push(endIso); }
  if (includeInSavings !== null) { where.push("includeInSavings = ?"); params.push(includeInSavings ? 1 : 0); }
  const sql = `SELECT * FROM yurCostLedger${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id ASC`;
  return db.all(sql, params);
}
