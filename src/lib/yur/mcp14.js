// YurRouter Fase 3 (kandidat 8) — MCP server 14 tools (JSON-RPC 2.0 HTTP).
//
// Pembanding: MCP YurRouter yang sudah ada adalah bridge plugin stdio<->SSE
// (src/lib/mcp/stdioSseBridge.js, /api/mcp/[plugin]) — itu MCP *client*
// untuk plugin eksternal, BUKAN server yang mengekspos YurRouter sendiri.
// Jadi 14 tools ini semuanya baru; tidak ada yang diduplikasi.
//
// Port perilaku 9RouterX internal/mcpserver (MIT): initialize/tools/list/
// tools/call, auth bearer token dibandingkan constant-time, token kosong =
// server mati (fail-closed). Di YurRouter ditambah gate flag `mcp14`
// (default OFF) di route. Token dari env YUR_MCP_TOKEN.
//
// Semua tool read-only kecuali backup_create (butuh passphrase >= 8 dan
// hanya mengembalikan envelope terenkripsi AES-256-GCM yang sudah ada).
// Nilai API key / secret koneksi TIDAK PERNAH keluar dari tool mana pun.

import { timingSafeEqual } from "node:crypto";
import { listSecurityEvents } from "./securityLog.js";
import { recordAuditEvent } from "./securityLog.js";

export const MCP14_PROTOCOL_VERSION = "2024-11-05";
export const MCP14_TOOL_NAMES = [
  "list_keys", "get_health", "list_models", "list_combos", "cache_stats",
  "usage_summary", "security_log", "notifications", "resilience_status",
  "team_usage", "backup_create", "quota_check", "list_providers", "get_settings",
];

const TOOL_DEFS = [
  ["list_keys", "Daftar API key (metadata saja, tanpa nilai key)"],
  ["get_health", "Kesehatan gateway: status, versi, hitungan dasar"],
  ["list_models", "Model kustom + alias model terdaftar"],
  ["list_combos", "Daftar combo beserta model anggotanya"],
  ["cache_stats", "Statistik response cache (bila aktif)"],
  ["usage_summary", "Ringkasan pemakaian (request/token/biaya)"],
  ["security_log", "Event log keamanan/audit terakhir", { limit: { type: "number" } }],
  ["notifications", "Notifikasi in-app terakhir + jumlah aktif"],
  ["resilience_status", "Status kesehatan model/provider terakhir"],
  ["team_usage", "Pemakaian per API key (single-user: tanpa tim)", { team_id: { type: "string" } }],
  ["backup_create", "Buat backup terenkripsi (wajib passphrase)", { passphrase: { type: "string" } }, ["passphrase"]],
  ["quota_check", "Keadaan kuota: notifikasi kuota aktif + free-pool"],
  ["list_providers", "Koneksi provider (metadata saja, tanpa secret)"],
  ["get_settings", "Subset settings aman (tanpa secret)"],
];

export function mcp14ToolDefinitions() {
  return TOOL_DEFS.map(([name, description, properties = {}, required = []]) => ({
    name,
    description,
    inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
  }));
}

/** Banding token constant-time; token terkonfigurasi kosong = selalu tolak. */
export function mcp14Authorize(configuredToken, presentedToken) {
  const configured = String(configuredToken || "");
  const presented = String(presentedToken || "");
  if (!configured || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Ambil token dari header Authorization: Bearer / X-MCP-Token. */
export function mcp14PresentedToken(headers) {
  const get = (name) =>
    typeof headers?.get === "function" ? headers.get(name) : headers?.[name] || headers?.[name.toLowerCase()];
  const auth = String(get("authorization") || "");
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  return String(get("x-mcp-token") || "").trim();
}

// Buang field mirip rahasia dari objek hasil tool (lapis kedua; tool di
// bawah sudah memilih field secara eksplisit).
const SECRET_KEY_RE = /^(key|apiKey|apiKeyKey|accessToken|refreshToken|clientSecret|password|secret|token|webhookSecret|oidcClientSecret)$/;
export function stripMcpSecrets(value, depth = 0) {
  if (value == null || depth > 6) return value ?? null;
  if (Array.isArray(value)) return value.map((v) => stripMcpSecrets(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k)) continue;
      out[k] = stripMcpSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

async function defaultDeps() {
  const db = await import("@/lib/db/index.js");
  return {
    getApiKeys: db.getApiKeys,
    getCombos: db.getCombos,
    getCustomModels: db.getCustomModels,
    getModelAliases: db.getModelAliases,
    getProviderConnections: db.getProviderConnections,
    getSettings: db.getSettings,
    getUsageStats: db.getUsageStats,
    listNotifications: db.listNotifications,
    countActiveNotifications: db.countActiveNotifications,
    listModelHealth: db.listModelHealth,
    listFreeQuotaStates: db.listFreeQuotaStates,
    createBackup: async (args) => {
      const { createBackup } = await import("./backup.js");
      return createBackup(args);
    },
    version: process.env.npm_package_version || null,
  };
}

/**
 * Jalankan satu tool. deps di-inject di test; default membaca DB asli.
 * Melempar Error untuk tool tak dikenal / argumen wajib hilang.
 */
export async function executeMcp14Tool(name, args = {}, deps = null) {
  const d = deps || (await defaultDeps());
  switch (name) {
    case "list_keys": {
      const keys = await d.getApiKeys();
      const out = (keys || []).map((k) => ({
        id: k.id, name: k.name ?? null, isActive: k.isActive === true,
        createdAt: k.createdAt ?? null, keyGroup: k.keyGroup ?? null,
        rpmLimit: k.rpmLimit ?? null, tpmLimit: k.tpmLimit ?? null,
      }));
      return { keys: out, total: out.length };
    }
    case "get_health": {
      const [keys, combos, conns] = await Promise.all([
        d.getApiKeys().catch(() => []),
        d.getCombos().catch(() => []),
        d.getProviderConnections().catch(() => []),
      ]);
      return {
        status: "ok", name: "YurRouter", version: d.version ?? null,
        apiKeys: keys?.length ?? 0, combos: combos?.length ?? 0,
        providerConnections: conns?.length ?? 0,
      };
    }
    case "list_models": {
      const [custom, aliases] = await Promise.all([
        d.getCustomModels().catch(() => []),
        d.getModelAliases().catch(() => ({})),
      ]);
      return {
        customModels: stripMcpSecrets(custom || []),
        aliases: aliases || {},
        note: "Katalog live lengkap: GET /v1/models",
      };
    }
    case "list_combos": {
      const combos = await d.getCombos();
      const out = (combos || []).map((c) => ({
        id: c.id, name: c.name, kind: c.kind ?? null,
        models: Array.isArray(c.models) ? c.models : [],
      }));
      return { combos: out, total: out.length };
    }
    case "cache_stats": {
      if (d.cacheStats) return d.cacheStats();
      const rc = await import("./responseCache.js").catch(() => null);
      if (!rc) return { enabled: false, note: "Response cache belum tersedia" };
      return { enabled: rc.isResponseCacheEnabled(), ...rc.responseCacheStats() };
    }
    case "usage_summary": {
      const stats = await d.getUsageStats(args.period || "all");
      return stripMcpSecrets({
        totalRequests: stats?.totalRequests ?? 0,
        totalPromptTokens: stats?.totalPromptTokens ?? null,
        totalCompletionTokens: stats?.totalCompletionTokens ?? null,
        totalCost: stats?.totalCost ?? null,
        byProvider: stats?.byProvider ?? {},
      });
    }
    case "security_log": {
      const limit = Math.min(Math.max(1, Math.floor(args.limit) || 50), 500);
      const events = listSecurityEvents({ limit });
      return { events, total: events.length };
    }
    case "notifications": {
      const [list, unread] = await Promise.all([
        d.listNotifications({ limit: 20 }),
        d.countActiveNotifications(),
      ]);
      return { notifications: list || [], unread: unread ?? 0 };
    }
    case "resilience_status": {
      const rows = await d.listModelHealth();
      const byStatus = {};
      for (const r of rows || []) byStatus[r.status || "unknown"] = (byStatus[r.status || "unknown"] || 0) + 1;
      const cb = d.breakerStatuses
        ? { enabled: true, breakers: d.breakerStatuses() }
        : await import("./circuitBreaker.js")
            .then((m) => ({ enabled: m.isCircuitBreakerEnabled(), breakers: m.allBreakerStatuses() }))
            .catch(() => ({ enabled: false, breakers: [] }));
      return { models: (rows || []).length, byStatus, circuitBreaker: cb };
    }
    case "team_usage": {
      // YurRouter single-user: tidak ada tim. Kembalikan pemakaian per key
      // (nama key saja) supaya tool tetap berguna tanpa mengarang tim.
      const stats = await d.getUsageStats("all");
      const perKey = Object.values(stats?.byApiKey || {}).map((v) => ({
        keyName: v.keyName ?? null, requests: v.requests ?? 0,
        promptTokens: v.promptTokens ?? 0, completionTokens: v.completionTokens ?? 0,
        cost: v.cost ?? 0,
      }));
      return { teamId: args.team_id || null, singleUser: true, perKey };
    }
    case "backup_create": {
      const passphrase = String(args.passphrase || "");
      if (passphrase.length < 8) throw new Error("passphrase wajib, minimal 8 karakter");
      const backup = await d.createBackup({ passphrase, includeSecrets: true });
      recordAuditEvent({ type: "mcp.backup_create", actor: "mcp", detail: { via: "mcp14" } });
      return { created: true, backup };
    }
    case "quota_check": {
      const [notifs, freeStates] = await Promise.all([
        d.listNotifications({ status: "active", limit: 50 }).catch(() => []),
        d.listFreeQuotaStates().catch(() => []),
      ]);
      const quotaNotifs = (notifs || []).filter((n) => /quota/i.test(`${n.kind || ""} ${n.title || ""}`));
      return {
        activeQuotaNotifications: quotaNotifs.length,
        notifications: quotaNotifs,
        freePoolStates: stripMcpSecrets(freeStates || []),
      };
    }
    case "list_providers": {
      const conns = await d.getProviderConnections();
      const out = (conns || []).map((c) => ({
        id: c.id, provider: c.provider, name: c.name ?? null,
        isActive: c.isActive === true || c.isActive === 1,
      }));
      return { providers: out, total: out.length };
    }
    case "get_settings": {
      const s = await d.getSettings();
      return {
        requireLogin: s.requireLogin ?? null,
        requireApiKey: s.requireApiKey ?? null,
        comboStrategy: s.comboStrategy ?? null,
        webhookEnabled: s.webhookEnabled === true,
        rtkEnabled: s.rtkEnabled ?? null,
        note: "Settings lengkap: GET /api/settings (dashboard)",
      };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

const RPC_ERRORS = { parse: -32700, invalid: -32600, notFound: -32601, internal: -32603 };

/**
 * Proses satu request JSON-RPC MCP. Murni selain eksekusi tool (deps inject).
 * @returns objek respons JSON-RPC, atau null untuk notifikasi (tanpa id).
 */
export async function handleMcp14Rpc(body, deps = null) {
  if (!body || typeof body !== "object" || typeof body.method !== "string") {
    return { jsonrpc: "2.0", id: body?.id ?? null, error: { code: RPC_ERRORS.invalid, message: "invalid JSON-RPC request" } };
  }
  const id = body.id ?? null;
  if (body.method.startsWith("notifications/")) return null;
  try {
    if (body.method === "initialize") {
      return {
        jsonrpc: "2.0", id,
        result: {
          protocolVersion: MCP14_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "YurRouter", version: "1.0" },
        },
      };
    }
    if (body.method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: mcp14ToolDefinitions() } };
    }
    if (body.method === "tools/call") {
      const name = body.params?.name;
      if (!MCP14_TOOL_NAMES.includes(name)) {
        return { jsonrpc: "2.0", id, error: { code: RPC_ERRORS.invalid, message: `unknown tool: ${name}` } };
      }
      const result = await executeMcp14Tool(name, body.params?.arguments || {}, deps);
      return {
        jsonrpc: "2.0", id,
        result: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result },
      };
    }
    return { jsonrpc: "2.0", id, error: { code: RPC_ERRORS.notFound, message: `unknown method: ${body.method}` } };
  } catch (e) {
    return { jsonrpc: "2.0", id, error: { code: RPC_ERRORS.internal, message: String(e?.message || e) } };
  }
}
