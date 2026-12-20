// YurRouter Fase 6 — probe lewat jalur proxy produksi (in-process).
//
// Chat/Scan dashboard TIDAK memakai jalur khusus: request dibangun sebagai
// Request HTTP lalu dilempar ke handleChat() yang sama dengan /v1 —
// translator, executor, rotasi akun, combo, dan pencatatan usage yang sama.
// Satu-satunya pembeda: endpoint clientRawRequest ("yur-chat" /
// "yur-compare" / "yur-scan") supaya usage bisa dibedakan sumbernya, dan
// API key router yang dilampirkan server-side (admin sudah login dashboard;
// key diambil dari DB, bukan dari browser).
//
// Timeout: tiap probe/chat dibatasi AbortController supaya route dashboard
// tidak menggantung bila upstream macet.

import { handleChat, INTERNAL_CALL } from "@/sse/handlers/chat.js";
import { initTranslators } from "open-sse/translator/index.js";
import "open-sse/index.js";
import { getApiKeys } from "@/lib/db/index.js";
import { ROUTER_USAGE_BUFFER_TOKENS } from "open-sse/utils/usageTracking.js";
import { AsyncLocalStorage } from "node:async_hooks";
const pinAls = new AsyncLocalStorage();
// Pin akun untuk seluruh scan (semua probe di dalam fn memakai akun ini).
// Scan2/4: pin scan bersifat STRICT (internal saja) — akun terpin
// tidak eligible/gagal = berhenti, nol rotasi ke akun lain.
export function withPreferredConnection(connectionId, fn, { strict = true } = {}) {
  return connectionId ? pinAls.run({ connectionId, strict }, fn) : fn();
}
export function getPreferredConnectionPin() {
  const store = pinAls.getStore();
  if (!store) return null;
  return typeof store === "string" ? { connectionId: store, strict: true } : store;
}

let translatorsReady = false;

async function ensureTranslators() {
  if (!translatorsReady) {
    await initTranslators();
    translatorsReady = true;
  }
}

/** API key router pertama yang aktif + tidak restricted (untuk jalur internal). */
export async function getInternalApiKey() {
  try {
    const keys = await getApiKeys();
    // getApiKeys() mengembalikan access: { restricted, allow } (bukan kolom
    // mentah) — key restricted dengan allow-list kosong menolak semua model.
    const usable = (keys || []).find((k) => k.isActive !== false && k.access?.restricted !== true);
    return usable?.key || null;
  } catch {
    return null;
  }
}

function extractAssistantText(body) {
  if (!body || typeof body !== "object") return "";
  const choice = body.choices?.[0];
  const msg = choice?.message;
  if (typeof msg?.content === "string") return msg.content;
  if (Array.isArray(msg?.content)) {
    return msg.content.map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
  }
  if (typeof body.output_text === "string") return body.output_text;
  if (typeof body.text === "string") return body.text;
  // Bentuk Claude: { content: [{ type: "text", text }] }
  if (Array.isArray(body.content)) {
    return body.content.map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
  }
  return "";
}

function extractUsage(body) {
  const u = body?.usage;
  if (!u || typeof u !== "object") return null;
  let out = null;
  if (typeof u.prompt_tokens === "number" || typeof u.completion_tokens === "number") {
    out = { prompt_tokens: u.prompt_tokens || 0, completion_tokens: u.completion_tokens || 0 };
  } else if (typeof u.input_tokens === "number" || typeof u.output_tokens === "number") {
    out = { prompt_tokens: u.input_tokens || 0, completion_tokens: u.output_tokens || 0 };
  } else {
    const meta = u.usageMetadata || body?.response?.usageMetadata;
    if (meta) {
      out = { prompt_tokens: meta.promptTokenCount || 0, completion_tokens: meta.candidatesTokenCount || 0 };
    }
  }
  if (!out) return null;
  // Respons klien selalu membawa buffer +2000 token prompt (keselamatan
  // context window, addBufferToUsage) — bukan token yang ditagih upstream.
  // Kembalikan ke angka provider yang sebenarnya supaya biaya Compare dan
  // sidik tokenizer memakai angka yang sama dengan ledger (usageHistory).
  // Delta tokenizer tidak berubah (buffer sama di kedua probe).
  out.prompt_tokens = Math.max(0, out.prompt_tokens - ROUTER_USAGE_BUFFER_TOKENS);
  return out;
}

/**
 * Satu panggilan chat non-streaming lewat handleChat.
 * preferredConnectionId (opsional, item 3): akun yang dicoba DULU —
 * getProviderCredentials sudah mendukungnya dan fail-open ke rotasi
 * normal bila id tak dikenal / akun tak tersedia; fallback antar-akun
 * tetap jalan bila akun pilihan gagal.
 * @returns {Promise<{ok, status, text, usage, latencyMs, model, error, errorStatus}>}
 */
export async function probeChat({ model, messages, temperature = 0, maxTokens = 64, endpoint = "yur-scan", timeoutMs = 60000, preferredConnectionId = null, strictPreferredConnectionId = null } = {}) {
  const alsPin = getPreferredConnectionPin();
  preferredConnectionId = preferredConnectionId || alsPin?.connectionId || null;
  strictPreferredConnectionId = strictPreferredConnectionId
    || (alsPin?.strict ? alsPin.connectionId : null);
  await ensureTranslators();
  const started = Date.now();
  const apiKey = await getInternalApiKey();
  const body = { model, messages, temperature, max_tokens: maxTokens, stream: false };
  if (preferredConnectionId) body.preferredConnectionId = preferredConnectionId;
  // Field strict hanya bermakna bersama INTERNAL_CALL di handleChat;
  // klien eksternal yang mengirimnya diabaikan di sana.
  if (strictPreferredConnectionId) body.strictPreferredConnectionId = strictPreferredConnectionId;
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const req = new Request("http://127.0.0.1/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const res = await handleChat(req, {
      [INTERNAL_CALL]: true,
      endpoint,
      body,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), k === "Authorization" ? "Bearer ***" : v])),
    });
    const latencyMs = Date.now() - started;
    const status = res.status;
    let parsed = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    if (!res.ok || !parsed) {
      const msg = parsed?.error?.message || parsed?.error || parsed?.message || `HTTP ${status}`;
      const errorCode = parsed?.error?.code || null;
      // Pin strict mati di tengah scan: berhenti keras (409), bukan
      // verdict inconclusive dari akun yang salah / rotasi diam.
      if (strictPreferredConnectionId && status === 409
        && errorCode === "pinnedConnectionUnavailable") {
        const e = new Error(String(msg));
        e.status = 409;
        e.code = errorCode;
        throw e;
      }
      return { ok: false, status, text: "", usage: null, latencyMs, model: parsed?.model || null, error: String(msg), errorStatus: status, errorCode };
    }
    return {
      ok: true,
      status,
      text: extractAssistantText(parsed),
      usage: extractUsage(parsed),
      latencyMs,
      model: parsed?.model || null,
      error: null,
      errorStatus: null,
    };
  } catch (e) {
    if (e?.code === "pinnedConnectionUnavailable") throw e;
    const latencyMs = Date.now() - started;
    const aborted = e?.name === "AbortError";
    return {
      ok: false, status: null, text: "", usage: null, latencyMs, model: null,
      error: aborted ? `timeout after ${timeoutMs}ms` : String(e?.message || e),
      errorStatus: null, timeout: aborted,
    };
  } finally {
    clearTimeout(timer);
  }
}
