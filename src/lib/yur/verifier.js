// YurRouter Fase 7 — verifier output (Fitur 5, definisi "gagal" Claude).
//
// Timeout / HTTP error mudah dideteksi di jalur transport; kegagalan MUTU
// butuh verifier. Yang ini hanya untuk respons NON-streaming (body JSON
// lengkap bisa dibaca). Streaming hanya bisa dicek "kosong / tidak ada
// konten" lewat peek sebelum commit (lihat smartRouting.peekStream).
//
// Verifier TIDAK menilai benar/salah isi jawaban — hanya kerusakan yang
// bisa dideteksi mesin: kosong, refusal, JSON tak valid (bila client minta
// JSON), dan output yang mencurigakan pendeknya.

import { classifyPermanentModelError } from "open-sse/services/accountFallback.js";

const REFUSAL_PATTERNS = [
  /maaf,?\s+(saya|aku)\s+tidak\s+bisa/i,
  /maaf,?\s+(saya|aku)\s+tidak\s+dapat/i,
  /i'?m sorry,?\s+i can'?t/i,
  /i cannot (help|assist|comply)/i,
  /as an ai (language )?model,?\s+i (can'?t|cannot)/i,
  /sebagai (model )?ai,?\s+(saya|aku)\s+tidak\s+bisa/i,
  /saya tidak (dapat|bisa) membantu/i,
];

/** Ambil teks asisten dari body respons yang sudah diterjemahkan ke format klien. */
export function extractAssistantTextFromResponse(json) {
  if (!json || typeof json !== "object") return "";
  const choice = json.choices?.[0];
  if (choice) {
    const msg = choice.message ?? choice.delta ?? {};
    const c = msg.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
    if (typeof choice.text === "string") return choice.text;
  }
  if (Array.isArray(json.content)) {
    return json.content.map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
  }
  const parts = json.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) return parts.map((p) => p?.text || "").join("");
  if (Array.isArray(json.output)) {
    return json.output
      .flatMap((o) => (Array.isArray(o.content) ? o.content.map((c) => c?.text || "") : []))
      .join("");
  }
  if (typeof json.output_text === "string") return json.output_text;
  return "";
}

function hasToolCalls(json) {
  const msg = json?.choices?.[0]?.message ?? json?.choices?.[0]?.delta ?? {};
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) return true;
  if (msg.function_call) return true;
  if (Array.isArray(json?.content) && json.content.some((c) => c?.type === "tool_use")) return true;
  return false;
}

/**
 * @param {{json, text?, expectsJson?: boolean, promptChars?: number}} args
 * @returns {{ok: boolean, failures: string[], text: string}}
 */
export function verifyChatOutput({ json, text, expectsJson = false, promptChars = 0 } = {}) {
  const failures = [];
  const out = typeof text === "string" ? text : extractAssistantTextFromResponse(json);
  const trimmed = out.trim();
  const toolCalls = hasToolCalls(json);

  if (!trimmed && !toolCalls) {
    failures.push("output kosong");
  } else {
    if (trimmed.length < 5 && promptChars > 200 && !toolCalls) {
      failures.push(`output terlalu pendek (${trimmed.length} karakter untuk prompt ${promptChars} karakter)`);
    }
    for (const re of REFUSAL_PATTERNS) {
      if (re.test(trimmed)) {
        failures.push("model menolak (refusal terdeteksi)");
        break;
      }
    }
    if (expectsJson && trimmed) {
      try {
        JSON.parse(trimmed);
      } catch {
        failures.push("output bukan JSON valid padahal client minta JSON mode");
      }
    }
  }
  return { ok: failures.length === 0, failures, text: out };
}

/** Klasifikasi kegagalan transport/HTTP ke arah eskalasi (Claude review). */
export function classifyAttemptFailure({ status = null, timeout = false, verifierFailures = [], errorText = "", errorCode = null } = {}) {
  if (timeout) return { kind: "timeout", direction: "up", reason: "timeout upstream" };
  // Penolakan permanen model (403 + kode terstruktur): kandidat ini
  // tidak akan pernah melayani model itu — menyamping ke kandidat
  // lain, bukan stop seperti auth generik.
  if (classifyPermanentModelError(status, errorCode)) {
    return { kind: "permanent_model_denied", direction: "sideways", reason: `HTTP 403 ${errorCode}` };
  }
  if (typeof status === "number") {
    if (status === 429) return { kind: "rate_limited", direction: "sideways", reason: "HTTP 429 rate limit" };
    if (status >= 500) return { kind: "server_error", direction: "sideways", reason: `HTTP ${status} upstream` };
    if (status === 404) return { kind: "dead", direction: "sideways", reason: "HTTP 404 model tidak ditemukan" };
    if (status === 401 || status === 403) return { kind: "auth", direction: "stop", reason: `HTTP ${status} auth gagal` };
    if (status === 400) return { kind: "request", direction: "stop", reason: "HTTP 400 request ditolak upstream" };
    if (status >= 400) return { kind: "client_error", direction: "stop", reason: `HTTP ${status}` };
  }
  if (verifierFailures.length) {
    return { kind: "quality", direction: "up", reason: `verifier: ${verifierFailures.join("; ")}` };
  }
  if (/empty|zero usable content/i.test(errorText || "")) {
    return { kind: "empty", direction: "up", reason: "output kosong" };
  }
  return { kind: "error", direction: "up", reason: errorText || "error tak dikenal" };
}
