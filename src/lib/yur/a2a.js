// YurRouter Fase 3 (kandidat 9) — A2A read-only (agent-to-agent).
//
// Port perilaku 9RouterX internal/a2a (MIT): Agent Card di
// /.well-known/agent.json + JSON-RPC POST /api/a2a (message/send,
// message/stream, tasks/get/list/cancel) dengan 6 skill READ-ONLY.
// Tidak ada skill yang merutekan chat / membelanjakan token.
//
// Gate (persis 9RouterX): flag `a2a` mati -> 503; flag nyala tapi token
// (env YUR_A2A_TOKEN) belum dikonfigurasi -> 401 fail-closed; token salah
// -> 401. Skill dijalankan di atas tool MCP14 yang sama supaya permukaan
// baca-nya satu, bukan dua implementasi.

import { timingSafeEqual } from "node:crypto";
import { executeMcp14Tool } from "./mcp14.js";

export const A2A_PROTOCOL_VERSION = "0.3";
export const A2A_TASK_TTL_MS = 5 * 60_000;

export const A2A_SKILLS = [
  { id: "list-keys", name: "List API Keys", description: "Daftar API key (metadata, tanpa secret)", tags: ["keys", "security"], examples: ["List my API keys"], tool: "list_keys" },
  { id: "health-check", name: "Health Check", description: "Kesehatan gateway, versi, hitungan dasar", tags: ["health"], examples: ["Check gateway health"], tool: "get_health" },
  { id: "list-models", name: "List Models", description: "Model kustom + alias terdaftar", tags: ["models", "discovery"], examples: ["What models are available?"], tool: "list_models" },
  { id: "list-combos", name: "List Combos", description: "Combo beserta model anggotanya", tags: ["combos", "routing"], examples: ["Show my combos"], tool: "list_combos" },
  { id: "usage-report", name: "Usage Report", description: "Ringkasan pemakaian gateway", tags: ["usage", "cost"], examples: ["Report usage"], tool: "usage_summary" },
  { id: "resilience-status", name: "Resilience Status", description: "Status kesehatan model/provider", tags: ["health", "resilience"], examples: ["Show resilience status"], tool: "resilience_status" },
];

export function a2aSkillIds() {
  return A2A_SKILLS.map((s) => s.id);
}

/** Agent Card (dokumen discovery publik saat flag nyala). */
export function buildAgentCard(baseUrl = "", version = null) {
  return {
    name: "YurRouter",
    description: "YurRouter read-only gateway agent: API keys, combos, models, usage and resilience state.",
    version: version || "1.0",
    url: `${String(baseUrl).replace(/\/$/, "")}/api/a2a`,
    protocolVersion: A2A_PROTOCOL_VERSION,
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true },
    authentication: { schemes: ["bearer"] },
    defaultInputModes: ["text"],
    defaultOutputModes: ["text", "data"],
    skills: A2A_SKILLS.map(({ tool, ...skill }) => skill),
    provider: { organization: "YurRouter" },
  };
}

/**
 * Keputusan gate A2A (murni).
 * @returns {{status: 200|401|503, error?: string}}
 */
export function a2aGate({ enabled, configuredToken, presentedToken } = {}) {
  const configured = String(configuredToken || "");
  const presented = String(presentedToken || "");
  if (!enabled) {
    // Mati: 503 — kecuali token terkonfigurasi dan yang disodorkan salah,
    // yang tetap 401 (tidak membocorkan keadaan flag ke token salah).
    if (configured && presented && !tokenEquals(configured, presented)) {
      return { status: 401, error: "Unauthorized" };
    }
    return { status: 503, error: "A2A endpoint is disabled (set YUR_FEATURE_A2A=1 to enable)" };
  }
  if (!configured) return { status: 401, error: "A2A token not configured" };
  if (!tokenEquals(configured, presented)) return { status: 401, error: "Unauthorized" };
  return { status: 200 };
}

function tokenEquals(configured, presented) {
  if (!configured || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(configured);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Ambil token dari Authorization: Bearer / X-A2A-Token. */
export function a2aPresentedToken(headers) {
  const get = (name) =>
    typeof headers?.get === "function" ? headers.get(name) : headers?.[name] || headers?.[name.toLowerCase()];
  const auth = String(get("authorization") || "");
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  return String(get("x-a2a-token") || "").trim();
}

// ---- Task store in-memory berbatas TTL ----

export function createA2aTaskStore(ttlMs = A2A_TASK_TTL_MS) {
  const tasks = new Map();
  let seq = 0;
  function sweep(now = Date.now()) {
    for (const [id, t] of tasks) {
      if (now - t.createdAtMs > ttlMs) tasks.delete(id);
    }
  }
  return {
    create(skill, now = Date.now()) {
      sweep(now);
      const task = {
        id: `task-${++seq}-${now.toString(36)}`,
        skill,
        status: { state: "working", timestamp: new Date(now).toISOString() },
        artifacts: [],
        createdAtMs: now,
      };
      tasks.set(task.id, task);
      return task;
    },
    complete(task, data, now = Date.now()) {
      task.status = { state: "completed", timestamp: new Date(now).toISOString() };
      task.artifacts = [{ parts: [{ kind: "data", data }] }];
      return task;
    },
    fail(task, message, now = Date.now()) {
      task.status = { state: "failed", timestamp: new Date(now).toISOString(), message };
      return task;
    },
    get(id, now = Date.now()) {
      sweep(now);
      return tasks.get(id) || null;
    },
    list(limit = 50, now = Date.now()) {
      sweep(now);
      return [...tasks.values()].slice(-Math.min(Math.max(1, limit), 200)).reverse();
    },
    cancel(id, now = Date.now()) {
      const task = this.get(id, now);
      if (!task) return null;
      if (task.status.state === "working") {
        task.status = { state: "canceled", timestamp: new Date(now).toISOString() };
      }
      return task;
    },
    count() {
      return tasks.size;
    },
  };
}

const defaultStore = createA2aTaskStore();
export const a2aTaskStore = defaultStore;

function publicTask(task) {
  if (!task) return null;
  const { createdAtMs, ...rest } = task;
  return rest;
}

const RPC = { parse: -32700, invalid: -32600, notFound: -32601, invalidParams: -32602, internal: -32603, disabled: -32000 };

/**
 * Proses satu request JSON-RPC A2A (gate sudah lolos di route).
 * deps: {store, executeTool, now} — di-inject di test.
 * Untuk message/stream, hasil berisi `events` (route yang menulis SSE).
 */
export async function handleA2aRpc(body, deps = {}) {
  const store = deps.store || defaultStore;
  const executeTool = deps.executeTool || ((tool, args) => executeMcp14Tool(tool, args, deps.toolDeps || null));
  const id = body?.id ?? null;
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (!body || typeof body !== "object" || typeof body.method !== "string") {
    return fail(RPC.invalid, "invalid JSON-RPC request");
  }
  if (body.jsonrpc && body.jsonrpc !== "2.0") return fail(RPC.invalid, 'jsonrpc must be "2.0"');

  if (body.method === "message/send" || body.method === "message/stream") {
    const skillId = body.params?.skill || body.params?.metadata?.skill;
    if (!skillId) return fail(RPC.invalidParams, "skill is required");
    const skill = A2A_SKILLS.find((s) => s.id === skillId);
    if (!skill) return fail(RPC.notFound, `unknown skill: ${skillId}`);
    const task = store.create(skillId, deps.now);
    try {
      const data = await executeTool(skill.tool, body.params?.metadata || {});
      store.complete(task, data, deps.now);
    } catch (e) {
      store.fail(task, String(e?.message || e), deps.now);
    }
    const result = publicTask(task);
    if (body.method === "message/stream") {
      return {
        jsonrpc: "2.0", id,
        result: {
          events: [
            { kind: "status-update", taskId: task.id, status: { state: "working" }, final: false },
            { kind: "artifact-update", taskId: task.id, artifact: task.artifacts[0] || null, final: false },
            { kind: "status-update", taskId: task.id, status: task.status, final: true },
          ],
          task: result,
        },
      };
    }
    return { jsonrpc: "2.0", id, result };
  }

  if (body.method === "tasks/get") {
    const task = store.get(body.params?.id, deps.now);
    if (!task) return fail(RPC.invalidParams, "task not found");
    return { jsonrpc: "2.0", id, result: publicTask(task) };
  }
  if (body.method === "tasks/list") {
    const tasks = store.list(body.params?.limit || 50, deps.now).map(publicTask);
    return { jsonrpc: "2.0", id, result: { tasks, total: tasks.length } };
  }
  if (body.method === "tasks/cancel") {
    const task = store.cancel(body.params?.id, deps.now);
    if (!task) return fail(RPC.invalidParams, "task not found");
    return { jsonrpc: "2.0", id, result: publicTask(task) };
  }
  return fail(RPC.notFound, `unknown method: ${body.method}`);
}

export { RPC as A2A_RPC_ERRORS };
