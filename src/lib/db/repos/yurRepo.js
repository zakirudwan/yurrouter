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

/**
 * Scan liveness TERAKHIR per provider — agregat di DB (GROUP BY provider
 * + MAX(id)), bukan potong LIMIT di JS. Dipakai badge "Semua Sehat"
 * (gamification.js): listScanResults({ limit: 200 }) bisa memotong
 * provider yang scan terakhirnya sudah lewat dari jendela, lalu badge
 * salah dihitung (provider terpotong = tidak terhitung = badge lolos
 * padahal ada provider yang gagal).
 */
export async function getLatestLivenessVerdicts() {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT * FROM yurScanResults
      WHERE kind = 'liveness'
        AND id IN (SELECT MAX(id) FROM yurScanResults WHERE kind = 'liveness' GROUP BY provider)
      ORDER BY provider`,
    []
  );
  return rows.map((r) => ({ ...r, tests: parseJson(r.tests, null) }));
}

// ─── Eval (Fase D, item 29) ─────────────────────────────────────────────
// Eval memakai ulang tabel yurScanResults dengan kind='eval' (lihat
// evals.js untuk alasan desain) — reader ini hanya menyaring kind itu,
// supaya halaman Evals tidak tercampur hasil scan liveness/masking.
export async function listEvalResults({ provider, model, limit = 50 } = {}) {
  const db = await getAdapter();
  const where = ["kind = 'eval'"];
  const params = [];
  if (provider) { where.push("provider = ?"); params.push(provider); }
  if (model) { where.push("model = ?"); params.push(model); }
  params.push(limit);
  const rows = db.all(
    `SELECT * FROM yurScanResults WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`,
    params
  );
  return rows.map((r) => ({ ...r, tests: parseJson(r.tests, null) }));
}

export async function getLatestEvalResult(provider, model) {
  return getLatestScanResult(provider, model, "eval");
}

// ─── Model health ─────────────────────────────────────────────────────────

export const HEALTH_STATUSES = ["healthy", "dead", "rate_limited", "quota_exhausted", "auth_failed", "error", "no_credentials"];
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

/** Hapus satu baris health (prune yatim/basi — lihat modelHealth.js). */
export async function deleteModelHealth(provider, model) {
  const db = await getAdapter();
  const info = db.run(`DELETE FROM yurModelHealth WHERE provider = ? AND model = ?`, [provider, model]);
  return (info.changes ?? 0) > 0;
}

/**
 * Bersihkan health + notifikasi aktif satu provider di dalam transaksi
 * pemanggil (koneksi terakhir / provider-node dihapus). Sinkron: memakai
 * adapter yang sama dengan transaksi penghapusan, bukan koneksi baru.
 */
export function deleteModelHealthForProviderSync(db, provider) {
  db.run(`DELETE FROM yurModelHealth WHERE provider = ?`, [provider]);
  db.run(
    `UPDATE yurNotifications SET status = 'recovered', resolvedAt = ? WHERE provider = ? AND status = 'active'`,
    [new Date().toISOString(), provider]
  );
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

// ─── Health rollup (Fase 0, item 19) ─────────────────────────────────────
// Satu baris per (provider, model, connectionId, bucketHour, source).
// Latensi disimpan sebagai histogram bucket (lihat LATENCY_BUCKETS di
// healthCollector.js) supaya p95 bisa diestimasi tanpa tiap sampel.

/** Nama kolom histogram untuk satu nilai latensi (null bila tidak diketahui). */
export function latencyBucketColumn(latencyMs) {
  if (!Number.isFinite(latencyMs) || latencyMs < 0) return null;
  if (latencyMs < 500) return "latLt500";
  if (latencyMs < 1000) return "latLt1000";
  if (latencyMs < 2000) return "latLt2000";
  if (latencyMs < 5000) return "latLt5000";
  if (latencyMs < 15000) return "latLt15000";
  return "latGte15000";
}

const ROLLUP_BUCKET_COLUMNS = ["latLt500", "latLt1000", "latLt2000", "latLt5000", "latLt15000", "latGte15000"];

/**
 * Bangun statement UPSERT satu sampel rollup (murni — tanpa DB — supaya
 * bisa dites tanpa membuka SQLite).
 * @returns {{ sql: string, params: unknown[] }}
 */
export function buildRollupUpsertSql({ provider, model, connectionId = "", bucketHour, source = "traffic", ok, latencyMs = null, errorKind = null, status = null }) {
  const bucketCol = latencyBucketColumn(latencyMs);
  const bucketValues = Object.fromEntries(ROLLUP_BUCKET_COLUMNS.map((c) => [c, c === bucketCol ? 1 : 0]));
  const hasLatency = Number.isFinite(latencyMs) && latencyMs >= 0;
  const sql = `INSERT INTO yurHealthRollup(provider, model, connectionId, bucketHour, source, requests, successes, failures, latencySumMs, latencyCount, latLt500, latLt1000, latLt2000, latLt5000, latLt15000, latGte15000, lastError, lastStatus, updatedAt)
    VALUES(?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, model, connectionId, bucketHour, source) DO UPDATE SET
      requests = requests + 1,
      successes = successes + excluded.successes,
      failures = failures + excluded.failures,
      latencySumMs = latencySumMs + excluded.latencySumMs,
      latencyCount = latencyCount + excluded.latencyCount,
      latLt500 = latLt500 + excluded.latLt500,
      latLt1000 = latLt1000 + excluded.latLt1000,
      latLt2000 = latLt2000 + excluded.latLt2000,
      latLt5000 = latLt5000 + excluded.latLt5000,
      latLt15000 = latLt15000 + excluded.latLt15000,
      latGte15000 = latGte15000 + excluded.latGte15000,
      lastError = COALESCE(excluded.lastError, lastError),
      lastStatus = excluded.lastStatus,
      updatedAt = excluded.updatedAt`;
  const params = [
    provider, model, connectionId || "", bucketHour, source,
    ok ? 1 : 0, ok ? 0 : 1,
    hasLatency ? Math.round(latencyMs) : 0, hasLatency ? 1 : 0,
    bucketValues.latLt500, bucketValues.latLt1000, bucketValues.latLt2000,
    bucketValues.latLt5000, bucketValues.latLt15000, bucketValues.latGte15000,
    ok ? null : (errorKind || "error"), ok ? "ok" : "error",
    new Date().toISOString(),
  ];
  return { sql, params };
}

/** Catat satu sampel (sukses/gagal + latensi) ke rollup jam berjalan. */
export async function upsertHealthRollup(sample) {
  const db = await getAdapter();
  const { sql, params } = buildRollupUpsertSql(sample);
  db.run(sql, params);
}

/** Baca baris rollup (untuk agregasi rentang waktu di healthCollector). */
export async function listHealthRollup({ provider = null, model = null, connectionId = null, sinceBucketHour = null, source = null } = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (provider) { where.push("provider = ?"); params.push(provider); }
  if (model) { where.push("model = ?"); params.push(model); }
  if (connectionId) { where.push("connectionId = ?"); params.push(connectionId); }
  if (sinceBucketHour !== null && sinceBucketHour !== undefined) { where.push("bucketHour >= ?"); params.push(sinceBucketHour); }
  if (source) { where.push("source = ?"); params.push(source); }
  return db.all(
    `SELECT * FROM yurHealthRollup${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY bucketHour ASC`,
    params
  );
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

// ─── Routing log (Fase 7: live + shadow) ──────────────────────────────────

const ROUTING_LOG_KEEP = 5000;

export async function saveRoutingDecision(d) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const info = db.run(
    `INSERT INTO yurRoutingLog(createdAt, mode, sessionId, apiKeyHash, promptChars, score, tier, strategy, reasons, steps, chosenModel, actualModel, candidates, escalations, outcome, latencyMs, costMicroUsd, shadowDiffers, judge)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      now, d.mode || "live", d.sessionId || null, d.apiKeyHash || null,
      d.promptChars ?? null, d.score ?? null, d.tier || null,
      d.strategy || null,
      d.reasons ? stringifyJson(d.reasons) : null,
      d.steps ? stringifyJson(d.steps) : null,
      d.chosenModel || null, d.actualModel || null,
      d.candidates ? stringifyJson(d.candidates) : null,
      d.escalations ? stringifyJson(d.escalations) : null,
      d.outcome || null, d.latencyMs ?? null, d.costMicroUsd ?? null,
      d.shadowDiffers ? 1 : 0,
      d.judge ? stringifyJson(d.judge) : null,
    ]
  );
  // Retensi: buang baris di luar 5000 terbaru (murah, satu DELETE sesekali).
  try {
    if (info.lastInsertRowid % 50 === 0) {
      db.run(`DELETE FROM yurRoutingLog WHERE id <= (SELECT MAX(id) - ? FROM yurRoutingLog)`, [ROUTING_LOG_KEEP]);
    }
  } catch { /* retensi gagal = non-fatal */ }
  return db.get(`SELECT * FROM yurRoutingLog WHERE id = ?`, [info.lastInsertRowid]);
}

export async function listRoutingDecisions({ mode = null, limit = 100, offset = 0, since = null, until = null, provider = null, model = null, status = null } = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (mode) { where.push("mode = ?"); params.push(mode); }
  if (since) { where.push("createdAt >= ?"); params.push(since); }
  if (until) { where.push("createdAt <= ?"); params.push(until); }
  // H5 (audit 2026-12-02): filter provider/model/status untuk export log.
  // yurRoutingLog tidak punya kolom provider — provider adalah prefix dari
  // chosenModel/actualModel ("provider/model"). Model dicocokkan persis ke
  // chosenModel/actualModel, status persis ke outcome (semantik sama dengan
  // filter JS di GET /api/yur/traffic). connectionId tidak diterapkan di sini:
  // baris routing tidak punya konsep connection.
  if (provider) { where.push("(chosenModel LIKE ? OR actualModel LIKE ?)"); params.push(`${provider}/%`, `${provider}/%`); }
  if (model) { where.push("(chosenModel = ? OR actualModel = ?)"); params.push(model, model); }
  if (status) { where.push("outcome = ?"); params.push(status); }
  params.push(limit);
  // YurRouter Fase D (item 37): offset/until opsional untuk export log.
  const offsetClause = offset ? ` OFFSET ?` : "";
  if (offset) params.push(offset);
  const rows = db.all(
    `SELECT * FROM yurRoutingLog${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?${offsetClause}`,
    params
  );
  return rows.map((r) => ({
    ...r,
    reasons: parseJson(r.reasons, []),
    steps: parseJson(r.steps, []),
    candidates: parseJson(r.candidates, []),
    escalations: parseJson(r.escalations, []),
    judge: parseJson(r.judge, null),
  }));
}

export async function getRoutingDecision(id) {
  const db = await getAdapter();
  const r = db.get(`SELECT * FROM yurRoutingLog WHERE id = ?`, [id]);
  if (!r) return null;
  return {
    ...r,
    reasons: parseJson(r.reasons, []),
    steps: parseJson(r.steps, []),
    candidates: parseJson(r.candidates, []),
    escalations: parseJson(r.escalations, []),
    judge: parseJson(r.judge, null),
  };
}

export async function countRoutingDecisions({ mode = null } = {}) {
  const db = await getAdapter();
  const row = mode
    ? db.get(`SELECT COUNT(*) AS c FROM yurRoutingLog WHERE mode = ?`, [mode])
    : db.get(`SELECT COUNT(*) AS c FROM yurRoutingLog`);
  return row?.c ?? 0;
}

/**
 * Jumlah request smart/auto-routing — agregat COUNT di DB, cermin
 * isSmartRoutingDecision di gamification.js (mode live, strategy terisi,
 * bukan shadow/chaos). Dipakai badge "Rute Cerdas" + poin tanpa memuat
 * ribuan baris log ke JS.
 */
export async function countSmartRoutingDecisions() {
  const db = await getAdapter();
  const row = db.get(
    `SELECT COUNT(*) AS c FROM yurRoutingLog
      WHERE mode = 'live'
        AND strategy IS NOT NULL AND strategy <> ''
        AND strategy <> 'shadow'
        AND strategy NOT LIKE 'chaos:%'`
  );
  return row?.c ?? 0;
}

/**
 * Jumlah keputusan routing live per chosenModel — agregat GROUP BY di DB.
 * Dipakai leaderboard combo (gamification.js) tanpa memuat ribuan baris
 * log ke JS. Baris tanpa chosenModel tidak dihitung.
 */
export async function countRoutingDecisionsByModel({ mode = "live" } = {}) {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT chosenModel, COUNT(*) AS c FROM yurRoutingLog
      WHERE mode = ? AND chosenModel IS NOT NULL AND chosenModel <> ''
      GROUP BY chosenModel`,
    [mode]
  );
  return rows.map((r) => ({ chosenModel: r.chosenModel, requests: r.c ?? 0 }));
}

// ─── Capability labels (Fase 7: bertingkat 1-10 + detail media) ──────────

export async function listCapabilityLabels({ provider = null, model = null, capability = null } = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if (provider) { where.push("provider = ?"); params.push(provider); }
  if (model) { where.push("model = ?"); params.push(model); }
  if (capability) { where.push("capability = ?"); params.push(capability); }
  const rows = db.all(
    `SELECT * FROM yurCapabilityLabels${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY provider, model, capability`,
    params
  );
  return rows.map((r) => ({ ...r, details: parseJson(r.details, {}) }));
}

export async function getCapabilityLabels(provider, model) {
  return listCapabilityLabels({ provider, model });
}

export async function setCapabilityLabel({ provider, model, capability, level, details = {}, source = "owner" }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const lvl = Math.max(1, Math.min(10, Math.round(Number(level) || 5)));
  db.run(
    `INSERT INTO yurCapabilityLabels(provider, model, capability, level, details, source, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, model, capability) DO UPDATE SET level = excluded.level, details = excluded.details, source = excluded.source, updatedAt = excluded.updatedAt`,
    [provider, model, capability, lvl, stringifyJson(details || {}), source, now]
  );
  return db.get(`SELECT * FROM yurCapabilityLabels WHERE provider = ? AND model = ? AND capability = ?`, [provider, model, capability]);
}

export async function deleteCapabilityLabel({ provider, model, capability }) {
  const db = await getAdapter();
  db.run(`DELETE FROM yurCapabilityLabels WHERE provider = ? AND model = ? AND capability = ?`, [provider, model, capability]);
  return true;
}

// ─── Budget routing per key per bulan (Fase 7) ────────────────────────────

export async function getRoutingBudget(apiKeyHash, month) {
  const db = await getAdapter();
  return db.get(`SELECT * FROM yurRoutingBudget WHERE apiKeyHash = ? AND month = ?`, [apiKeyHash, month]) || null;
}

export async function addRoutingSpend({ apiKeyHash, month, microUsd = 0 }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO yurRoutingBudget(apiKeyHash, month, spentMicroUsd, requests, updatedAt)
     VALUES(?, ?, ?, 1, ?)
     ON CONFLICT(apiKeyHash, month) DO UPDATE SET
       spentMicroUsd = spentMicroUsd + excluded.spentMicroUsd,
       requests = requests + 1, updatedAt = excluded.updatedAt`,
    [apiKeyHash, month, Math.max(0, Math.round(microUsd || 0)), now]
  );
  return getRoutingBudget(apiKeyHash, month);
}

// ─── Hit rate limit per key (Fase 9) ──────────────────────────────────────
// Hanya request yang DITOLAK 429 yang dicatat (audit, bukan penghitung).
// apiKeyHash = sha256(key) — TIDAK PERNAH menyimpan key aslinya.

export async function recordRateLimitHit({ apiKeyHash, apiKeyName, endpoint, kind, limitValue, retryAfterSec }) {
  try {
    const db = await getAdapter();
    db.run(
      `INSERT INTO yurRateLimitHits(createdAt, apiKeyHash, apiKeyName, endpoint, kind, limitValue, retryAfterSec)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [new Date().toISOString(), apiKeyHash || "", apiKeyName || null, endpoint || "v1", kind || "rpm", limitValue ?? null, retryAfterSec ?? null]
    );
  } catch {
    // Fail-open: pencatatan audit tidak boleh menggagalkan request.
  }
}

export async function listRateLimitHits(limit = 20) {
  const db = await getAdapter();
  return db.all(`SELECT * FROM yurRateLimitHits ORDER BY id DESC LIMIT ?`, [Math.max(1, Math.min(100, limit || 20))]);
}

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

// ─── Fase 8 — status masking, jadwal scan, profil latensi, referensi ─────

const MASKING_VERDICTS = new Set(["asli", "palsu", "curiga", "lolos-ringan", "belum-terverifikasi"]);

function maskingInputValid(provider, model) {
  return typeof provider === "string" && provider.trim() && provider.trim() === provider
    && typeof model === "string" && model.trim() && model.trim() === model;
}

// Inti precedence Scan3 di dalam transaksi pemanggil. Mengembalikan
// {applied, row}: applied=false = verdict ditolak precedence/invalid,
// baris lama utuh.
function applyMaskingInTx(db, { provider, model, verdict, score }) {
  const existing = db.get(`SELECT * FROM yurMaskingStatus WHERE provider = ? AND model = ?`, [provider, model]);
  const reject = { applied: false, row: existing || null };
  if (!MASKING_VERDICTS.has(verdict)) return reject;
  if (verdict === "belum-terverifikasi") return reject;
  const scoreOk = typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100;
  if ((verdict === "asli" || verdict === "lolos-ringan") && (!scoreOk || score < 80)) return reject;
  if ((verdict === "curiga" || verdict === "palsu") && score !== null && score !== undefined && !scoreOk) return reject;
  const ev = existing?.verdict;
  if (verdict === "curiga" && (ev === "asli" || ev === "palsu")) return reject;
  if (verdict === "lolos-ringan" && (ev === "asli" || ev === "palsu" || ev === "curiga")) return reject;
  if ((verdict === "curiga" || verdict === "lolos-ringan") && existing?.quarantined) return reject;
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO yurMaskingStatus(provider, model, verdict, score, lastScanAt, quarantined)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, model) DO UPDATE SET verdict = excluded.verdict, score = excluded.score, lastScanAt = excluded.lastScanAt, quarantined = excluded.quarantined`,
    [provider, model, verdict, score ?? null, now, verdict === "palsu" ? 1 : 0]
  );
  return {
    applied: true,
    row: db.get(`SELECT * FROM yurMaskingStatus WHERE provider = ? AND model = ?`, [provider, model]),
  };
}

function insertScanAuditInTx(db, audit) {
  if (!audit) return null;
  const now = new Date().toISOString();
  const info = db.run(
    `INSERT INTO yurScanResults(provider, model, claimedModel, kind, verdict, score, tests, latencyMs, error, createdAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      audit.provider, audit.model, audit.claimedModel || null, audit.kind,
      audit.verdict, audit.score ?? null,
      audit.tests ? stringifyJson(audit.tests) : null,
      audit.latencyMs ?? null, audit.error || null, now,
    ]
  );
  return db.get(`SELECT * FROM yurScanResults WHERE id = ?`, [info.lastInsertRowid]);
}

export async function upsertMaskingStatus(input) {
  const { provider, model, verdict, score } = input || {};
  if (!maskingInputValid(provider, model)) return null;
  const db = await getAdapter();
  // Precedence Scan3 (pertahanan terakhir di repo, atomik satu transaksi):
  // asli≈palsu > curiga > lolos-ringan > belum-terverifikasi.
  let result = null;
  db.transaction(() => {
    result = applyMaskingInTx(db, { provider, model, verdict, score }).row;
  });
  return result;
}

/**
 * Scan2/4 D — satu transaksi: masking (precedence) + katalog
 * kondisional + audit scan result. Gagal di mana pun (termasuk
 * audit) = rollback semuanya, gerbang tidak pernah setengah terbuka.
 * - catalogRelease: katalog karantina hanya lepas bila masking
 *   "asli" BENAR-BENAR terterapkan (onboarding).
 * - manualRelease: keputusan pemilik membuka DUA gerbang
 *   (katalog karantina + masking palsu/quarantined) + audit;
 *   tanpa gerbang tertutup = no-op tanpa audit.
 */
export async function applyScanVerdictAtomic(input) {
  const {
    provider, model, verdict, score,
    catalogRelease = false, manualRelease = false, audit = null,
  } = input || {};
  if (!maskingInputValid(provider, model)) {
    throw new Error("applyScanVerdictAtomic: provider/model tidak valid");
  }
  const db = await getAdapter();
  let out = {
    masking: null, maskingApplied: false,
    catalogReleased: false, released: false, audit: null,
  };
  db.transaction(() => {
    const now = new Date().toISOString();
    if (manualRelease) {
      const entry = db.get(
        `SELECT * FROM freeCatalog WHERE provider = ? AND modelId = ?`, [provider, model]);
      const masking = db.get(
        `SELECT * FROM yurMaskingStatus WHERE provider = ? AND model = ?`, [provider, model]);
      const catalogGate = entry?.status === "quarantine";
      const maskingGate = !!masking
        && (masking.verdict === "palsu" || masking.quarantined === 1
          || masking.quarantined === "1" || masking.quarantined === true);
      out.masking = masking || null;
      if (!catalogGate && !maskingGate) return;
      if (catalogGate) {
        db.run(
          `UPDATE freeCatalog SET status = 'active', routable = 1, verifiedAt = ?, updatedAt = ?
           WHERE provider = ? AND modelId = ? AND status = 'quarantine'`,
          [now, now, provider, model]);
        out.catalogReleased = true;
      }
      if (maskingGate) {
        db.run(
          `UPDATE yurMaskingStatus SET verdict = 'released-owner', score = NULL,
             lastScanAt = ?, quarantined = 0 WHERE provider = ? AND model = ?`,
          [now, provider, model]);
        out.masking = db.get(
          `SELECT * FROM yurMaskingStatus WHERE provider = ? AND model = ?`, [provider, model]);
        out.maskingApplied = true;
      }
      out.released = true;
      out.audit = insertScanAuditInTx(db, audit);
      return;
    }
    if (verdict) {
      const applied = applyMaskingInTx(db, { provider, model, verdict, score });
      out.masking = applied.row;
      out.maskingApplied = applied.applied;
      if (catalogRelease && verdict === "asli" && applied.applied) {
        const info = db.run(
          `UPDATE freeCatalog SET status = 'active', routable = 1, verifiedAt = ?, updatedAt = ?
           WHERE provider = ? AND modelId = ? AND status = 'quarantine'`,
          [now, now, provider, model]);
        out.catalogReleased = (info?.changes ?? 0) > 0;
        out.released = out.catalogReleased;
      }
    }
    out.audit = insertScanAuditInTx(db, audit);
  });
  return out;
}

export async function getMaskingStatus(provider, model) {
  const db = await getAdapter();
  return db.get(`SELECT * FROM yurMaskingStatus WHERE provider = ? AND model = ?`, [provider, model]) || null;
}

export async function listMaskingStatus() {
  const db = await getAdapter();
  return db.all(`SELECT * FROM yurMaskingStatus ORDER BY lastScanAt DESC`);
}

/** Map sinkron provider/model -> baris masking (dipakai jalur routing). */
export function getMaskingStatusMapSync() {
  const db = getAdapterSync();
  const rows = db.all(`SELECT * FROM yurMaskingStatus`);
  const map = new Map();
  for (const r of rows) map.set(`${r.provider}/${r.model}`, r);
  return map;
}

export async function listScanSchedules() {
  const db = await getAdapter();
  return db.all(`SELECT * FROM yurScanSchedule ORDER BY nextRunAt ASC`);
}

export async function upsertScanSchedule({ provider, model, kind, claimedModel, intervalDays, nextRunAt, enabled = 1 }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO yurScanSchedule(provider, model, kind, claimedModel, intervalDays, lastRunAt, nextRunAt, lastVerdict, lastScore, lastError, enabled, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?, ?)
     ON CONFLICT(provider, model, kind) DO UPDATE SET claimedModel = COALESCE(excluded.claimedModel, claimedModel), intervalDays = excluded.intervalDays, enabled = excluded.enabled, updatedAt = excluded.updatedAt`,
    [provider, model, kind, claimedModel || null, intervalDays, nextRunAt, enabled ? 1 : 0, now, now]
  );
  return db.get(`SELECT * FROM yurScanSchedule WHERE provider = ? AND model = ? AND kind = ?`, [provider, model, kind]);
}

export async function getDueScanSchedules(nowIso, limit = 5) {
  const db = await getAdapter();
  return db.all(
    `SELECT * FROM yurScanSchedule WHERE enabled = 1 AND nextRunAt <= ? ORDER BY nextRunAt ASC LIMIT ?`,
    [nowIso, limit]
  );
}

export async function updateScanScheduleAfterRun({ provider, model, kind, verdict, score, nextRunAt, error }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.run(
    `UPDATE yurScanSchedule SET lastRunAt = ?, nextRunAt = ?, lastVerdict = ?, lastScore = ?, lastError = ?, updatedAt = ? WHERE provider = ? AND model = ? AND kind = ?`,
    [now, nextRunAt, verdict || null, score ?? null, error || null, now, provider, model, kind]
  );
  return db.get(`SELECT * FROM yurScanSchedule WHERE provider = ? AND model = ? AND kind = ?`, [provider, model, kind]);
}

/** Tunda jadwal (409/429 scan): hanya nextRunAt + error, verdict/skor/lastRunAt utuh. */
export async function deferScanSchedule({ provider, model, kind, nextRunAt, error }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.run(
    `UPDATE yurScanSchedule SET nextRunAt = ?, lastError = ?, updatedAt = ? WHERE provider = ? AND model = ? AND kind = ?`,
    [nextRunAt, error || null, now, provider, model, kind]
  );
  return db.get(`SELECT * FROM yurScanSchedule WHERE provider = ? AND model = ? AND kind = ?`, [provider, model, kind]);
}

export async function getLatencyProfile(provider, model) {
  const db = await getAdapter();
  return db.get(`SELECT * FROM yurLatencyProfile WHERE provider = ? AND model = ?`, [provider, model]) || null;
}

export async function listLatencyProfiles() {
  const db = await getAdapter();
  return db.all(`SELECT * FROM yurLatencyProfile ORDER BY lastMeasuredAt DESC`);
}

export async function upsertLatencyProfile({ provider, model, ttftMs, tokensPerSec, samples, driftFlag = 0, driftRatio = null }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO yurLatencyProfile(provider, model, ttftMs, tokensPerSec, samples, lastMeasuredAt, driftFlag, driftRatio)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, model) DO UPDATE SET ttftMs = excluded.ttftMs, tokensPerSec = excluded.tokensPerSec, samples = excluded.samples, lastMeasuredAt = excluded.lastMeasuredAt, driftFlag = excluded.driftFlag, driftRatio = excluded.driftRatio`,
    [provider, model, ttftMs ?? null, tokensPerSec ?? null, samples ?? 0, now, driftFlag ? 1 : 0, driftRatio ?? null]
  );
  return db.get(`SELECT * FROM yurLatencyProfile WHERE provider = ? AND model = ?`, [provider, model]);
}

export async function saveReferenceFingerprint({ provider, model, claimedModel, family, tokenizerDelta, identityAnswers, benchmarkScore, latencyProfile, source = "scan-asli" }) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO yurReferenceFingerprints(provider, model, claimedModel, family, tokenizerDelta, identityAnswers, benchmarkScore, latencyProfile, verifiedAt, source, createdAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, model) DO UPDATE SET claimedModel = excluded.claimedModel, family = excluded.family, tokenizerDelta = excluded.tokenizerDelta, identityAnswers = excluded.identityAnswers, benchmarkScore = excluded.benchmarkScore, latencyProfile = excluded.latencyProfile, verifiedAt = excluded.verifiedAt, source = excluded.source`,
    [
      provider, model, claimedModel || null, family || null,
      tokenizerDelta ?? null, identityAnswers || null, benchmarkScore ?? null,
      latencyProfile ? stringifyJson(latencyProfile) : null, now, source, now,
    ]
  );
  return db.get(`SELECT * FROM yurReferenceFingerprints WHERE provider = ? AND model = ?`, [provider, model]);
}

export async function listReferenceFingerprints() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM yurReferenceFingerprints ORDER BY verifiedAt DESC`);
  return rows.map((r) => ({ ...r, latencyProfile: parseJson(r.latencyProfile, null) }));
}

export async function getReferenceFingerprint(provider, model) {
  const db = await getAdapter();
  const r = db.get(`SELECT * FROM yurReferenceFingerprints WHERE provider = ? AND model = ?`, [provider, model]);
  if (!r) return null;
  return { ...r, latencyProfile: parseJson(r.latencyProfile, null) };
}

export async function deleteReferenceFingerprint(provider, model) {
  const db = await getAdapter();
  db.run(`DELETE FROM yurReferenceFingerprints WHERE provider = ? AND model = ?`, [provider, model]);
  return true;
}

/** Hitung probe sampling per verdict sejak tanggal tertentu. */
export async function countSamplingProbes(sinceIso) {
  const db = await getAdapter();
  return db.all(
    `SELECT verdict, COUNT(*) AS c FROM yurScanResults WHERE kind = 'sampling-probe' AND createdAt >= ? GROUP BY verdict`,
    [sinceIso]
  );
}
