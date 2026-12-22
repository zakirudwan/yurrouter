// YurRouter — SSE native (R6) ter-wire tahap 1: port Rust
// rust/yur-native/src/sse.rs dengan fallback JS identik di file ini.
//
// Caller asli: open-sse/utils/streamHelpers.js formatSSE ->
// formatSse di sini (framing keluar semua jalur stream, jalur JS:
// bench 17 Des 2026 native formatSseJson hanya 0,4-0,8x JS pada
// chunk biasa karena stringify JS + parse/stringify Rust, dan
// parseSseLine native ~0,2x JS per baris — keduanya TIDAK
// didelegasikan, jalur panas per chunk tetap JS).
// Satu-satunya delegasi native: parseSseText teks utuh besar
// (>= 64 KiB), satu-satunya titik bench native menang: median
// 10 event/1,5 KB ~0,9x, 200 event/31 KB ~0,7-0,9x, 1000 event/
// 157 KB 1,2-2,0x JS antar-run (VM bersama, angka berisik;
// fallback JS
// membayar array per-karakter + clone state). Di bawah ambang
// hasil JS identik dan lebih cepat, jadi tidak menyeberang.
// Gerbang: SSE SENGAJA beda semantik dari config/usage/
// translator (yang default fallback, opt-in YUR_NATIVE_<UNIT>=1):
// di sini native default untuk teks >= 64 KiB karena hanya di
// titik itu bench native menang, dan env YUR_NATIVE_SSE=0
// mematikan delegasi (dicek per panggilan, tanpa restart);
// addon tidak ada/rusak/tidak menjawab
// hello(), fungsi native tidak ada, input tidak setia JSON /
// surrogate tunggal, atau native throw -> fallback JS di file ini,
// hasil identik, tidak pernah throw karena native. Loader meniru
// pola native.js: YUR_NATIVE_PATH eksklusif, lalu paket
// optionalDependencies, lalu build lokal rust/yur-native.
//
// Perilaku di-port dari logika SSE open-sse: sse.js/sseConstants,
// streamHelpers (parseSSELine, formatSSE, hasValuableContent,
// ensureStreamToolCallIds, fixInvalidId, buildStreamErrorBytes),
// inti murni stream.js (split buffer parsial, capture event:,
// normalisasi passthrough, [DONE], flush tail), responses
// stream helpers, qoder coalescer, emptyFailover inspect/scan,
// agregasi SSE->JSON, varian trae/perplexity/codex-image/regex
// blok, parser event stream WHATWG, dan decoder UTF-8
// inkremental WHATWG. Nilai yang aslinya dari Date.now()/
// Math.random()/estimasi usage masuk sebagai parameter supaya
// deterministik dan bisa dibuktikan paritasnya lawan Rust.
//
// Bentuk state/record sama persis dengan serialisasi JSON Rust
// (camelCase), jadi korpus yang sama bisa lewat kedua sisi.
// Fungsi murni: state/chunk masuk tidak dimutasi (di-clone),
// state baru dikembalikan. Varian *Js adalah fallback murni;
// nama tanpa akhiran adalah versi ter-wire (native atau fallback).

import { createRequire } from "node:module";

const HELLO = "hello from yur-native";

function platformTriple() {
  const { platform, arch } = process;
  if (platform === "linux") {
    let libc = "gnu";
    try {
      const header = process.report?.getReport?.()?.header;
      if (header && !header.glibcVersionRuntime) libc = "musl";
    } catch {
      // Default gnu; kandidat salah hanya gagal muat -> fallback.
    }
    return `linux-${arch}-${libc}`;
  }
  if (platform === "android") return `android-${arch}`;
  if (platform === "darwin") return `darwin-${arch}`;
  if (platform === "win32") return `win32-${arch}-msvc`;
  return `${platform}-${arch}`;
}

function candidates() {
  const override = process.env.YUR_NATIVE_PATH;
  if (override) return [override];
  const triple = platformTriple();
  return [
    `@yurrouter/yur-native-${triple}`,
    `../../../rust/yur-native/yur-native.${triple}.node`,
    "../../../rust/yur-native/yur-native.node",
  ];
}

let addon = null;
let loadError = null;

try {
  const require = createRequire(import.meta.url);
  const errors = [];
  for (const candidate of candidates()) {
    try {
      const loaded = require(candidate);
      if (typeof loaded?.hello !== "function" || loaded.hello() !== HELLO) {
        throw new Error(`addon ${candidate} tidak menjawab hello() yang diharapkan`);
      }
      addon = loaded;
      break;
    } catch (error) {
      errors.push(`${candidate}: ${error?.message || error}`);
    }
  }
  if (!addon) loadError = errors.join("; ");
} catch (error) {
  loadError = String(error?.message || error);
}

/** true bila delegasi native SSE aktif: addon termuat, punya
 * fungsi SSE ter-wire, dan YUR_NATIVE_SSE tidak mematikan. */
export function isSseNative() {
  return nativeEnabled()
    && addon !== null
    && typeof addon.parseSseTextJson === "function";
}

/** Alasan native tidak dipakai (null bila native aktif). Diagnostik:
 *  error muat addon lebih dulu (sebab sebenarnya), lalu status opt-in. */
export function sseNativeLoadError() {
  if (loadError) return loadError;
  if (!nativeEnabled()) return "native opt-in mati (default fallback); set YUR_NATIVE_SSE=1 untuk native";
  return null;
}

// Opt-in persis: hanya YUR_NATIVE_SSE=1 yang menyalakan. Bench 22 Des
// 2026 (VM ini): addon parseSseTextJson KALAH ~1,3–1,5x dari
// parseSseTextJs pada 57–126 KiB (napi+JSON envelope ikut dihitung) —
// gate 1,5x tidak lolos, jadi default MATI sesuai aturan PRD "kalah
// bench = tidak di-wire default" (sebelumnya default ON untuk ≥64 KiB,
// divergensi diperbaiki; ambang 64 KiB tetap berlaku bila di-opt-in).
function nativeEnabled() {
  return process.env.YUR_NATIVE_SSE === "1";
}

function nativeFn(name) {
  if (!nativeEnabled()) return null;
  return addon && typeof addon[name] === "function" ? addon[name] : null;
}

function hasLoneSurrogate(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export const SSE_DONE = "data: [DONE]\n\n";

const clone = (value) => structuredClone(value);

// ─── Header (sseConstants.js) ────────────────────────────────────────────

export function sseHeaders(variant) {
  if (variant === "noBuffer") {
    return {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    };
  }
  if (variant === "cors") {
    return {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    };
  }
  return {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  };
}

// ─── Framing / serialisasi ───────────────────────────────────────────────

export function frameDataPayload(payload) {
  return `data: ${payload}\n\n`;
}

export function sseChunk(data) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

export function chatChunkSse({ id, created, model, delta, finishReason = null }) {
  return sseChunk({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
}

export function sanitizeFieldValue(value) {
  return String(value).replace(/[\r\n\0]/g, "");
}

export function splitLogicalLines(text) {
  return String(text).split(/\r\n|\r|\n/);
}

export function frameComment(text) {
  let out = "";
  for (const line of splitLogicalLines(text)) {
    out += line === "" ? ":\n" : `: ${line}\n`;
  }
  return out;
}

export function frameHeartbeat(text) {
  return frameComment(text) + "\n";
}

export function frameRetry(retryMs) {
  if (Number.isFinite(retryMs) && retryMs >= 0) {
    return `retry: ${String(Math.floor(retryMs))}\n\n`;
  }
  return "";
}

export function frameSseEvent(frame) {
  const { event = null, data = "", id = null, retryMs = null, comments = [] } = frame || {};
  let out = "";
  for (const comment of comments) out += frameComment(comment);
  if (event !== null && event !== undefined) {
    const clean = sanitizeFieldValue(event);
    if (clean !== "" && clean !== "message") out += `event: ${clean}\n`;
  }
  if (id !== null && id !== undefined) out += `id: ${sanitizeFieldValue(id)}\n`;
  if (retryMs !== null && retryMs !== undefined && Number.isFinite(retryMs) && retryMs >= 0) {
    out += `retry: ${String(Math.floor(retryMs))}\n`;
  }
  for (const line of splitLogicalLines(data)) {
    out += line === "" ? "data:\n" : `data: ${line}\n`;
  }
  out += "\n";
  return out;
}

export function normalizeDataPrefix(line) {
  if (line.startsWith("data:") && !line.startsWith("data: ")) {
    return "data: " + line.slice(5);
  }
  return line;
}

export function stripFrameNewlines(text) {
  return String(text).replace(/\r?\n/g, "");
}

// ─── Klasifikasi baris & field ───────────────────────────────────────────

export function parseSseFieldLine(line) {
  if (line === "") return { kind: "blank" };
  if (line.startsWith(":")) {
    const rest = line.slice(1);
    return { kind: "comment", comment: rest.startsWith(" ") ? rest.slice(1) : rest };
  }
  const colon = line.indexOf(":");
  if (colon === -1) return { kind: "field", field: line, value: "" };
  const rawValue = line.slice(colon + 1);
  return {
    kind: "field",
    field: line.slice(0, colon),
    value: rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue,
  };
}

export function dataPayloadTrim(line) {
  return line.slice(5).trim();
}

export function eventPayloadTrim(line) {
  return line.slice(6).trim();
}

export function isDoneDataLine(trimmed) {
  return trimmed.startsWith("data:") && trimmed.slice(5).trim() === "[DONE]";
}

export function isExactDoneLine(line) {
  return line === "data: [DONE]";
}

// parseSSELine streamHelpers.js apa adanya, termasuk cek huruf
// pertama saja ('d') yang meloloskan "datax{...}".
export function parseSseLine(line, format = null) {
  if (!line) return { kind: "null", warn: false };
  if (format === "ollama") {
    const trimmed = line.trim();
    if (trimmed.startsWith("{")) {
      try {
        return { kind: "json", value: JSON.parse(trimmed) };
      } catch {
        return { kind: "null", warn: false };
      }
    }
    return { kind: "null", warn: false };
  }
  if (line.charCodeAt(0) !== 100) return { kind: "null", warn: false };
  const data = line.slice(5).trim();
  if (data === "[DONE]") return { kind: "done" };
  try {
    return { kind: "json", value: JSON.parse(data) };
  } catch {
    return { kind: "null", warn: data.length > 0 && data.length < 1000 };
  }
}

export function canonicalJson(text) {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return null;
  }
}

// ─── Parser event stream WHATWG ──────────────────────────────────────────

export function createSseParserState() {
  return {
    buffer: "",
    data: "",
    eventType: "",
    lastEventId: "",
    retryMs: null,
    started: false,
    pendingCr: false,
  };
}

function processSpecLine(state, line, records) {
  const parsed = parseSseFieldLine(line);
  if (parsed.kind === "blank") {
    if (state.data === "") {
      state.eventType = "";
      return;
    }
    let data = state.data;
    state.data = "";
    if (data.endsWith("\n")) data = data.slice(0, -1);
    const event = state.eventType === "" ? "message" : state.eventType;
    state.eventType = "";
    records.push({
      kind: "event",
      event,
      data,
      id: state.lastEventId,
      retryMs: state.retryMs,
    });
    return;
  }
  if (parsed.kind === "comment") {
    records.push({ kind: "comment", comment: parsed.comment });
    return;
  }
  const { field, value } = parsed;
  if (field === "data") {
    state.data += value + "\n";
  } else if (field === "event") {
    state.eventType = value;
  } else if (field === "id") {
    if (!value.includes("\0")) {
      state.lastEventId = value;
      records.push({ kind: "id", id: value });
    }
  } else if (field === "retry") {
    if (value !== "" && /^[0-9]+$/.test(value)) {
      state.retryMs = Number(value);
      records.push({ kind: "retry", retryMs: state.retryMs });
    }
  } else {
    records.push({ kind: "unknown", field, value });
  }
}

export function feedSseChunk(stateIn, chunk) {
  const state = clone(stateIn);
  const records = [];
  let text = String(chunk);
  if (!state.started) {
    if (text === "") return { state, records };
    state.started = true;
    if (text.startsWith("\uFEFF")) text = text.slice(1);
  }
  let index = 0;
  const chars = [...text];
  if (state.pendingCr) {
    state.pendingCr = false;
    const line = state.buffer;
    state.buffer = "";
    processSpecLine(state, line, records);
    if (chars[index] === "\n") index += 1;
  }
  while (index < chars.length) {
    const c = chars[index];
    index += 1;
    if (c === "\r") {
      if (index >= chars.length) {
        state.pendingCr = true;
      } else {
        if (chars[index] === "\n") index += 1;
        const line = state.buffer;
        state.buffer = "";
        processSpecLine(state, line, records);
      }
    } else if (c === "\n") {
      const line = state.buffer;
      state.buffer = "";
      processSpecLine(state, line, records);
    } else {
      state.buffer += c;
    }
  }
  return { state, records };
}

export function flushSseParser(stateIn) {
  const state = clone(stateIn);
  const records = [];
  if (state.pendingCr) {
    state.pendingCr = false;
    const line = state.buffer;
    state.buffer = "";
    processSpecLine(state, line, records);
  }
  const discardedBuffer = state.buffer;
  const discardedData = state.data;
  const discardedEventType = state.eventType;
  state.buffer = "";
  state.data = "";
  state.eventType = "";
  return { state, records, discardedBuffer, discardedData, discardedEventType };
}

export function parseSseTextJs(text) {
  const fed = feedSseChunk(createSseParserState(), text);
  const flushed = flushSseParser(fed.state);
  return [...fed.records, ...flushed.records];
}

// Ambang delegasi parseSseText: di bawah ini overhead napi+JSON
// membuat native kalah dari JS (lihat bench di header).
export const SSE_NATIVE_MIN_BYTES = 65536;

/** Parser WHATWG teks utuh, ter-wire: native untuk teks besar. */
export function parseSseText(text) {
  const fn = nativeFn("parseSseTextJson");
  if (
    fn &&
    typeof text === "string" &&
    text.length >= SSE_NATIVE_MIN_BYTES &&
    !hasLoneSurrogate(text)
  ) {
    try {
      return JSON.parse(fn(text));
    } catch {
      // Native throw / hasil bukan JSON: fallback, jangan bocorkan.
    }
  }
  return parseSseTextJs(text);
}

// ─── Split buffer parsial gaya repo ──────────────────────────────────────

export function splitCompleteLines(buffer) {
  const lines = String(buffer).split("\n");
  const rest = lines.pop() || "";
  return { lines, rest };
}

export function splitCompleteBlocks(buffer) {
  const blocks = String(buffer).split("\n\n");
  const rest = blocks.pop() || "";
  return { blocks, rest };
}

// ─── Mode baris repo (stream.js translate) ───────────────────────────────

export function createRepoLineState() {
  return { buffer: "", currentEvent: null, doneSent: false, lineCount: 0, eventCounts: [] };
}

export function feedRepoChunk(stateIn, chunk, targetFormat = null) {
  const state = clone(stateIn);
  state.buffer += String(chunk);
  const { lines, rest } = splitCompleteLines(state.buffer);
  state.buffer = rest;
  const records = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) {
      state.lineCount += 1;
      if (trimmed.startsWith("event:")) {
        const evt = trimmed.slice(6).trim();
        const slot = state.eventCounts.find(([name]) => name === evt);
        if (slot) slot[1] += 1;
        else state.eventCounts.push([evt, 1]);
      }
    }
    if (!trimmed) {
      records.push({ line, trimmed, kind: "blank", eventName: null, parsed: null });
      continue;
    }
    if (trimmed.startsWith("event:")) {
      const eventName = trimmed.slice(6).trim();
      state.currentEvent = eventName;
      records.push({ line, trimmed, kind: "event", eventName, parsed: null });
      continue;
    }
    const parsed = parseSseLine(trimmed, targetFormat);
    if (parsed.kind === "done") {
      state.doneSent = true;
      const eventName = state.currentEvent;
      state.currentEvent = null;
      records.push({ line, trimmed, kind: "done", eventName, parsed });
    } else if (parsed.kind === "json") {
      const eventName = state.currentEvent;
      state.currentEvent = null;
      records.push({ line, trimmed, kind: "data", eventName, parsed });
    } else {
      records.push({ line, trimmed, kind: "other", eventName: state.currentEvent, parsed });
    }
  }
  return { state, records };
}

// ─── Mode trae ───────────────────────────────────────────────────────────

export function createTraeState() {
  return { buffer: "", event: null };
}

export function feedTraeChunk(stateIn, chunk) {
  const state = clone(stateIn);
  state.buffer += String(chunk);
  const { lines, rest } = splitCompleteLines(state.buffer);
  state.buffer = rest;
  const records = [];
  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, "");
    if (line.startsWith("event:")) {
      state.event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      const payload = line.slice(5).trim();
      let data;
      try {
        data = JSON.parse(payload);
      } catch {
        data = { _raw: payload };
      }
      records.push({ event: state.event, data });
    } else if (line === "") {
      state.event = null;
    }
  }
  return { state, records };
}

// ─── Mode blok (regex / codex-image / perplexity) ────────────────────────

// Tiruan manual /^field:\s*(.+)$/m yang sama dengan Rust,
// termasuk \s* yang melintasi baris dan backtrack whitespace.
export function matchBlockField(block, field) {
  const prefix = `${field}:`;
  const text = String(block);
  const isTerminator = (c) => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (isTerminator(text[i])) starts.push(i + 1);
  }
  for (const start of starts) {
    const rest = text.slice(start);
    if (!rest.startsWith(prefix)) continue;
    const suffix = rest.slice(prefix.length);
    const firstNonWs = suffix.search(/\S/);
    if (firstNonWs !== -1) {
      let capture = "";
      for (const c of suffix.slice(firstNonWs)) {
        if (isTerminator(c)) break;
        capture += c;
      }
      if (capture !== "") return capture;
      continue;
    }
    for (let i = suffix.length - 1; i >= 0; i -= 1) {
      if (!isTerminator(suffix[i]) && (i + 1 === suffix.length || isTerminator(suffix[i + 1]))) {
        return suffix[i];
      }
    }
  }
  return null;
}

export function parseBlockEventData(block) {
  if (!String(block).trim()) return null;
  const eventMatch = matchBlockField(block, "event");
  const dataMatch = matchBlockField(block, "data");
  if (eventMatch === null || dataMatch === null) return null;
  const event = eventMatch.trim();
  const dataText = dataMatch.trim();
  if (dataText === "[DONE]") return null;
  try {
    return { event, data: JSON.parse(dataText) };
  } catch {
    return null;
  }
}

export function parseBlockDataOnly(block) {
  if (!String(block).trim()) return null;
  const dataMatch = matchBlockField(block, "data");
  if (dataMatch === null) return null;
  const dataText = dataMatch.trim();
  if (dataText === "[DONE]") return null;
  try {
    return JSON.parse(dataText);
  } catch {
    return null;
  }
}

export function parseCodexImageBlock(block) {
  let event = null;
  let dataText = "";
  for (const line of String(block).split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataText += line.slice(5).trim();
  }
  return { event, dataText };
}

export function createPerplexityState() {
  return { buffer: "", dataLines: [], ended: false };
}

function perplexityFlush(dataLines) {
  const trimmed = dataLines.join("\n").trim();
  if (!trimmed || trimmed === "[DONE]") return { kind: "done" };
  try {
    return { kind: "json", value: JSON.parse(trimmed) };
  } catch {
    return { kind: "ignored" };
  }
}

export function feedPerplexityChunk(stateIn, chunk) {
  const state = clone(stateIn);
  if (state.ended) return { state, yielded: [], ended: true };
  state.buffer += String(chunk);
  const { lines, rest } = splitCompleteLines(state.buffer);
  state.buffer = rest;
  const yielded = [];
  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      const flushed = perplexityFlush(state.dataLines);
      state.dataLines = [];
      if (flushed.kind === "done") {
        state.ended = true;
        return { state, yielded, ended: true };
      }
      if (flushed.kind === "json") yielded.push(flushed.value);
      continue;
    }
    if (line.startsWith("data:")) state.dataLines.push(line.slice(5).trimStart());
    if (line === "event: end_of_stream") {
      state.ended = true;
      return { state, yielded, ended: true };
    }
  }
  return { state, yielded, ended: false };
}

export function flushPerplexity(stateIn) {
  const state = clone(stateIn);
  if (state.ended) return { state, yielded: [] };
  const tail = state.buffer.trim();
  state.buffer = "";
  if (tail.startsWith("data:")) state.dataLines.push(tail.slice(5).trimStart());
  const flushed = perplexityFlush(state.dataLines);
  state.dataLines = [];
  state.ended = true;
  return { state, yielded: flushed.kind === "json" ? [flushed.value] : [] };
}

// ─── formatSSE & cleanUsagePayload ───────────────────────────────────────

// Shallow persis implementasi lama streamHelpers (jalur panas per
// chunk): tanpa structuredClone (regresi ~6,6x dan throw pada
// payload berisi function), tanpa JSON.stringify pembanding.
// Objek yang tidak berubah dikembalikan apa adanya (identitas sama);
// hanya cabang usage/response yang dibersihkan yang disalin dangkal,
// jadi function/Symbol di payload lolos ke JSON.stringify seperti dulu.
export function cleanUsagePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }

  let cleaned = payload;

  if ("usage" in cleaned) {
    if (cleaned.usage === null) {
      const { usage, ...payloadWithoutUsage } = cleaned;
      cleaned = payloadWithoutUsage;
    } else if (typeof cleaned.usage === "object" && cleaned.usage.perf_metrics === null) {
      const { perf_metrics, ...usageWithoutPerf } = cleaned.usage;
      cleaned = { ...cleaned, usage: usageWithoutPerf };
    }
  }

  if (cleaned.response && typeof cleaned.response === "object" && !Array.isArray(cleaned.response)) {
    const cleanedResponse = cleanUsagePayload(cleaned.response);
    if (cleanedResponse !== cleaned.response) {
      cleaned = { ...cleaned, response: cleanedResponse };
    }
  }

  return cleaned;
}

export function formatSseJs(data, sourceFormat = null) {
  if (data === null || data === undefined) return "data: null\n\n";
  if (data && data.done) return SSE_DONE;
  if (data && data.event && data.data) {
    return `event: ${data.event}\ndata: ${JSON.stringify(cleanUsagePayload(data.data))}\n\n`;
  }
  const cleaned = cleanUsagePayload(data);
  if (sourceFormat === "claude" && cleaned && cleaned.type) {
    return `event: ${cleaned.type}\ndata: ${JSON.stringify(cleaned)}\n\n`;
  }
  return `data: ${JSON.stringify(cleaned)}\n\n`;
}

/**
 * Framing SSE keluar untuk caller open-sse (streamHelpers.formatSSE).
 * Sengaja jalur JS: bench native formatSseJson kalah dari JS pada
 * chunk biasa (lihat header), jadi tidak ada delegasi di sini;
 * YUR_NATIVE_SSE=0 tidak mengubah fungsi ini.
 */
export function formatSse(data, sourceFormat = null) {
  return formatSseJs(data, sourceFormat);
}

// ─── Frame error ─────────────────────────────────────────────────────────

const ERROR_TYPES = {
  400: { type: "invalid_request_error", code: "bad_request" },
  401: { type: "authentication_error", code: "invalid_api_key" },
  402: { type: "billing_error", code: "payment_required" },
  403: { type: "permission_error", code: "insufficient_quota" },
  404: { type: "invalid_request_error", code: "model_not_found" },
  406: { type: "invalid_request_error", code: "model_not_supported" },
  429: { type: "rate_limit_error", code: "rate_limit_exceeded" },
  500: { type: "server_error", code: "internal_server_error" },
  502: { type: "server_error", code: "bad_gateway" },
  503: { type: "server_error", code: "service_unavailable" },
  504: { type: "server_error", code: "gateway_timeout" },
};

const DEFAULT_ERROR_MESSAGES = {
  400: "Bad request",
  401: "Invalid API key provided",
  402: "Payment required",
  403: "You exceeded your current quota",
  404: "Model not found",
  406: "Model not supported",
  429: "Rate limit exceeded",
  500: "Internal server error",
  502: "Bad gateway - upstream provider error",
  503: "Service temporarily unavailable",
  504: "Gateway timeout",
};

export function errorTypeForStatus(statusCode) {
  return (
    ERROR_TYPES[statusCode] ||
    (statusCode >= 500
      ? { type: "server_error", code: "internal_server_error" }
      : { type: "invalid_request_error", code: "" })
  );
}

export function defaultErrorMessage(statusCode) {
  return DEFAULT_ERROR_MESSAGES[statusCode] ?? null;
}

export function buildErrorBody(statusCode, message = null, errorCode = null) {
  const errorInfo = errorTypeForStatus(statusCode);
  return {
    error: {
      message: message || DEFAULT_ERROR_MESSAGES[statusCode] || "An error occurred",
      type: errorInfo.type,
      code: typeof errorCode === "string" && errorCode ? errorCode : errorInfo.code,
    },
  };
}

export function buildStreamErrorFrame(statusCode, message = null, clientFormat = null, errorCode = null) {
  const { error } = buildErrorBody(statusCode, message, errorCode);
  return clientFormat === "claude"
    ? formatSseJs({ type: "error", error }, "claude")
    : formatSseJs({ error }, clientFormat) + SSE_DONE;
}

// ─── Responses API framing ───────────────────────────────────────────────

export const OPENAI_RESPONSES_TERMINAL_EVENTS = [
  "response.completed",
  "response.done",
  "response.failed",
  "error",
];

export function responsesEventName(eventName, chunk) {
  if (eventName) return eventName;
  if (chunk && typeof chunk.type === "string") return chunk.type;
  return null;
}

export function isResponsesTerminalEvent(eventName, chunk) {
  const type = responsesEventName(eventName, chunk);
  if (OPENAI_RESPONSES_TERMINAL_EVENTS.includes(type)) return true;
  const status = chunk?.response?.status;
  return status === "completed" || status === "failed";
}

export function formatIncompleteResponsesFailure(nowMs) {
  return formatSse(
    {
      event: "response.failed",
      data: {
        type: "response.failed",
        response: {
          id: `resp_${nowMs}`,
          status: "failed",
          error: {
            type: "stream_error",
            code: "stream_disconnected",
            message: "stream closed before response.completed",
          },
        },
      },
    },
    "openai-responses",
  );
}

export function buildAbortedResponsesTerminalFrame(nowMs) {
  return formatIncompleteResponsesFailure(nowMs) + SSE_DONE;
}

// ─── Inspeksi chunk ──────────────────────────────────────────────────────

export function hasValuableContent(chunk, format = null) {
  if (format === "openai" && chunk?.choices?.[0]?.delta) {
    const delta = chunk.choices[0].delta;
    return Boolean(
      (delta.content && delta.content !== "") ||
        (delta.reasoning_content && delta.reasoning_content !== "") ||
        (delta.tool_calls && delta.tool_calls.length > 0) ||
        chunk.choices[0].finish_reason ||
        delta.role,
    );
  }
  if (format === "claude") {
    const isContentBlockDelta = chunk?.type === "content_block_delta";
    const hasText = chunk?.delta?.text && chunk.delta.text !== "";
    const hasThinking = chunk?.delta?.thinking && chunk.delta.thinking !== "";
    const hasInputJson = chunk?.delta?.partial_json && chunk.delta.partial_json !== "";
    if (isContentBlockDelta && !hasText && !hasThinking && !hasInputJson) return false;
    return true;
  }
  return true;
}

export function fixInvalidId(chunkIn, nowMs) {
  const chunk = clone(chunkIn);
  if (chunk && typeof chunk === "object" && chunk.id &&
      (chunk.id === "chat" || chunk.id === "completion" || chunk.id.length < 8)) {
    const fallbackId =
      chunk.extend_fields?.requestId || chunk.extend_fields?.traceId || nowMs.toString(36);
    chunk.id = `chatcmpl-${fallbackId}`;
    return { chunk, changed: true };
  }
  return { chunk, changed: false };
}

export function fallbackToolCallId(index, nowMs) {
  return index === undefined ? `call_${nowMs}` : `call_${index}_${nowMs}`;
}

export function ensureStreamToolCallIds(chunkIn, seenIn, nowMs) {
  const chunk = clone(chunkIn);
  const seen = clone(seenIn || {});
  let changed = false;
  if (!chunk?.choices?.length) return { chunk, seenToolCallIds: seen, changed };
  for (const choice of chunk.choices) {
    const calls = choice?.delta?.tool_calls;
    if (!Array.isArray(calls)) continue;
    for (const tc of calls) {
      if (!tc || typeof tc !== "object") continue;
      if (typeof tc.id === "string" && tc.id.length > 0) {
        if (tc.index !== undefined) seen[String(tc.index)] = tc.id;
        continue;
      }
      const known = tc.index !== undefined ? seen[String(tc.index)] : undefined;
      const id = known || fallbackToolCallId(tc.index, nowMs);
      tc.id = id;
      if (tc.index !== undefined) seen[String(tc.index)] = id;
      changed = true;
    }
  }
  return { chunk, seenToolCallIds: seen, changed };
}

// ─── Reasoning alias ─────────────────────────────────────────────────────

export function extractTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((c) => c?.type === "text")
      .map((c) => c.text)
      .join("");
  }
  return "";
}

export function extractReasoningText(delta) {
  if (!delta || typeof delta !== "object") return "";
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
    return delta.reasoning_content;
  }
  if (typeof delta.reasoning === "string" && delta.reasoning) return delta.reasoning;
  const details = delta.reasoning_details;
  if (Array.isArray(details)) {
    return details
      .map((d) => (typeof d === "string" ? d : d?.text || d?.content || ""))
      .join("");
  }
  if (Array.isArray(delta.content)) {
    return delta.content
      .filter((part) => part?.type === "thinking")
      .map((part) => extractTextContent(part.thinking))
      .join("");
  }
  return "";
}

export function liftReasoningAliases(deltaIn) {
  const delta = clone(deltaIn);
  if (!delta || typeof delta !== "object") return { delta, changed: false };
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
    return { delta, changed: false };
  }
  const text = extractReasoningText(delta);
  if (!text) return { delta, changed: false };
  return { delta: { ...delta, reasoning_content: text }, changed: true };
}

// ─── Deteksi stream kosong ───────────────────────────────────────────────

export function deltaHasClientContent(delta) {
  if (!delta || typeof delta !== "object") return false;
  const c = delta.content;
  if (typeof c === "string" && c.length > 0) return true;
  if (Array.isArray(c) && c.length > 0) return true;
  if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
  if (typeof delta.output_text === "string" && delta.output_text.length > 0) return true;
  return false;
}

export function claudeStopToOpenaiFinish(reason) {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return "stop";
  }
}

const nonEmptyString = (s) => typeof s === "string" && s.length > 0;

function inspectClaudeEvent(obj) {
  let content = false;
  let finishReason = null;
  if (obj.type === "content_block_delta") {
    const d = obj.delta || {};
    if (d.type === "text_delta" && nonEmptyString(d.text)) content = true;
    if (d.type === "input_json_delta" && nonEmptyString(d.partial_json)) content = true;
  } else if (obj.type === "content_block_start") {
    const b = obj.content_block || {};
    if (b.type === "tool_use") content = true;
    if (b.type === "text" && nonEmptyString(b.text)) content = true;
  } else if (obj.type === "message_delta" && obj.delta?.stop_reason) {
    finishReason = claudeStopToOpenaiFinish(obj.delta.stop_reason);
  }
  return { content, finishReason };
}

function inspectResponsesEvent(obj) {
  let content = false;
  let finishReason = null;
  switch (obj.type) {
    case "response.output_text.delta":
    case "response.function_call_arguments.delta":
    case "response.custom_tool_call_input.delta":
      content = nonEmptyString(obj.delta);
      break;
    case "response.output_text.done":
      content = nonEmptyString(obj.text);
      break;
    case "response.output_item.added":
    case "response.output_item.done":
      content = obj.item?.type === "function_call" || obj.item?.type === "custom_tool_call";
      break;
    case "response.completed":
      finishReason = "stop";
      break;
    case "response.incomplete": {
      const reason = obj.response?.incomplete_details?.reason;
      finishReason =
        reason === "content_filter"
          ? "content_filter"
          : reason === "max_output_tokens"
            ? "length"
            : "incomplete";
      break;
    }
    case "response.failed":
      finishReason = "failed";
      break;
    default:
      break;
  }
  return { content, finishReason };
}

export function inspectSseLine(line) {
  const parsed = parseSseLine(String(line).trimStart());
  if (parsed.kind !== "json" || parsed.value?.done) {
    return { content: false, finishReason: null };
  }
  const obj = parsed.value;
  if (typeof obj?.type === "string" && !Array.isArray(obj.choices)) {
    return obj.type.startsWith("response.")
      ? inspectResponsesEvent(obj)
      : inspectClaudeEvent(obj);
  }
  let content = false;
  let finishReason = null;
  for (const choice of obj?.choices || []) {
    if (deltaHasClientContent(choice?.delta || choice?.message || {})) content = true;
    if (choice?.finish_reason) finishReason = choice.finish_reason;
  }
  return { content, finishReason };
}

export function createScanSseState() {
  return { sawContent: false, finishReason: null, pending: "" };
}

export function scanSseBuffer(text, stateIn = createScanSseState()) {
  const state = clone(stateIn);
  const lines = String(text).split("\n");
  state.pending = lines.pop();
  for (const line of lines) {
    const info = inspectSseLine(line);
    if (info.content) state.sawContent = true;
    if (info.finishReason) state.finishReason = info.finishReason;
  }
  return state;
}

export function isNoRetryFinish(finishReason) {
  if (!finishReason) return false;
  return String(finishReason).toLowerCase() === "content_filter";
}

// ─── Qoder ───────────────────────────────────────────────────────────────

function qoderNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function canonicalizeQoderUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const prompt = qoderNum(usage.prompt_tokens ?? usage.input_tokens);
  const completion = qoderNum(usage.completion_tokens ?? usage.output_tokens);
  if (prompt == null && completion == null) return null;
  const details =
    usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object"
      ? { ...usage.prompt_tokens_details }
      : {};
  const cached = qoderNum(
    details.cached_tokens ??
      usage.cached_tokens ??
      usage.prompt_cache_hit_tokens ??
      usage.cache_read_input_tokens,
  );
  const cacheCreation = qoderNum(
    details.cache_creation_tokens ?? usage.cache_creation_input_tokens,
  );
  const promptTokens = prompt || 0;
  const completionTokens = completion || 0;
  const out = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: qoderNum(usage.total_tokens) ?? promptTokens + completionTokens,
  };
  if (cached != null) {
    out.cached_tokens = cached;
    details.cached_tokens = cached;
  }
  if (cacheCreation != null) details.cache_creation_tokens = cacheCreation;
  if (Object.keys(details).length) out.prompt_tokens_details = details;
  if (
    usage.completion_tokens_details &&
    typeof usage.completion_tokens_details === "object"
  ) {
    out.completion_tokens_details = clone(usage.completion_tokens_details);
  }
  const reasoning = qoderNum(
    usage.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens,
  );
  if (reasoning != null) out.reasoning_tokens = reasoning;
  return out;
}

export function qoderFinishReasonOf(parsed) {
  const choice = parsed?.choices?.[0];
  return choice?.finish_reason || choice?.delta?.finish_reason || parsed?.finish_reason || null;
}

export function qoderHasValuableDelta(parsed) {
  const delta = parsed?.choices?.[0]?.delta;
  if (!delta || typeof delta !== "object") return false;
  if (typeof delta.content === "string" && delta.content.length > 0) return true;
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
    return true;
  }
  if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) return true;
  if (delta.role) return true;
  return false;
}

export function parseQoderInner(inner) {
  if (inner == null || inner === "") return { kind: "empty" };
  if (inner === "[DONE]") return { kind: "done" };
  if (typeof inner !== "string") {
    if (typeof inner === "object") return { kind: "parsed", value: clone(inner) };
    return { kind: "raw", text: String(inner) };
  }
  try {
    return { kind: "parsed", value: JSON.parse(inner) };
  } catch {
    return { kind: "raw", text: inner };
  }
}

export function createQoderCoalescerState(model) {
  return {
    model,
    pendingFinish: null,
    pendingUsage: null,
    lastId: null,
    lastCreated: null,
    lastModel: null,
    doneEmitted: false,
    finishAlreadyForwarded: false,
  };
}

function qoderEmitJson(obj) {
  return `data: ${stripFrameNewlines(JSON.stringify(obj))}\n\n`;
}

function qoderEmitRaw(text) {
  return `data: ${stripFrameNewlines(String(text))}\n\n`;
}

function qoderEmitTerminal(state, nowMs) {
  if (!state.pendingFinish && !state.pendingUsage) return null;
  const frame = qoderEmitJson({
    id: state.lastId || `qoder-${nowMs}`,
    object: "chat.completion.chunk",
    created: state.lastCreated || Math.floor(nowMs / 1000),
    model: state.lastModel || state.model,
    choices: [
      { index: 0, delta: {}, finish_reason: state.pendingFinish || "stop" },
    ],
    ...(state.pendingUsage ? { usage: state.pendingUsage } : {}),
  });
  state.pendingFinish = null;
  state.pendingUsage = null;
  return frame;
}

function qoderFlushFrames(state, nowMs) {
  if (state.doneEmitted) return [];
  const frames = [];
  if (state.pendingUsage || (state.pendingFinish && !state.finishAlreadyForwarded)) {
    const terminal = qoderEmitTerminal(state, nowMs);
    if (terminal) frames.push(terminal);
  }
  frames.push(SSE_DONE);
  state.doneEmitted = true;
  return frames;
}

export function qoderHandleInner(stateIn, inner, nowMs) {
  const state = clone(stateIn);
  if (state.doneEmitted) return { state, frames: [], terminal: true };
  const parsedInner = parseQoderInner(inner);
  if (parsedInner.kind === "done") {
    return { state, frames: qoderFlushFrames(state, nowMs), terminal: true };
  }
  if (parsedInner.kind === "raw") {
    return { state, frames: [qoderEmitRaw(parsedInner.text)], terminal: false };
  }
  if (parsedInner.kind === "empty") return { state, frames: [], terminal: false };
  const parsed = parsedInner.value;
  if (!parsed || typeof parsed !== "object") return { state, frames: [], terminal: false };
  if (typeof parsed.id === "string" && parsed.id) state.lastId = parsed.id;
  if (typeof parsed.created === "number") state.lastCreated = parsed.created;
  if (typeof parsed.model === "string" && parsed.model) state.lastModel = parsed.model;
  const usage = canonicalizeQoderUsage(parsed.usage);
  if (usage) state.pendingUsage = usage;
  const finish = qoderFinishReasonOf(parsed);
  const frames = [];
  if (qoderHasValuableDelta(parsed)) {
    frames.push(qoderEmitRaw(typeof inner === "string" ? inner : JSON.stringify(parsed)));
    if (finish) {
      state.finishAlreadyForwarded = true;
      state.pendingFinish = state.pendingUsage ? finish : null;
    }
    if (state.pendingFinish && state.pendingUsage) {
      const terminal = qoderEmitTerminal(state, nowMs);
      if (terminal) frames.push(terminal);
      frames.push(SSE_DONE);
      state.doneEmitted = true;
      return { state, frames, terminal: true };
    }
    return { state, frames, terminal: false };
  }
  if (finish) state.pendingFinish = finish;
  if ((state.pendingFinish || state.finishAlreadyForwarded) && state.pendingUsage) {
    if (!state.pendingFinish) state.pendingFinish = "stop";
    const terminal = qoderEmitTerminal(state, nowMs);
    if (terminal) frames.push(terminal);
    frames.push(SSE_DONE);
    state.doneEmitted = true;
    return { state, frames, terminal: true };
  }
  return { state, frames, terminal: false };
}

export function qoderFlush(stateIn, nowMs) {
  const state = clone(stateIn);
  return { state, frames: qoderFlushFrames(state, nowMs), terminal: true };
}

// ─── Transform passthrough & flush ───────────────────────────────────────

export function hasValidUsage(usage) {
  if (!usage || typeof usage !== "object") return false;
  const tokenFields = [
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
    "input_tokens",
    "output_tokens",
    "promptTokenCount",
    "candidatesTokenCount",
  ];
  return tokenFields.some(
    (field) => typeof usage[field] === "number" && usage[field] > 0,
  );
}

export function isGeminiFamilyProvider(provider) {
  return provider === "antigravity" || provider === "gemini" || provider === "vertex";
}

export function passthroughLine(line, seenIn, options = {}) {
  const {
    nowSec = 0,
    nowMs = 0,
    liftAliases = false,
    currentEvent = null,
    estimatedUsage = null,
    bufferedUsage = null,
  } = options;
  const trimmed = line.trim();
  const result = {
    action: "forward",
    output: null,
    doneSent: isDoneDataLine(trimmed),
    seenToolCallIds: clone(seenIn || {}),
    content: null,
    reasoning: null,
    finishReason: null,
    responsesTerminal: false,
    parsed: null,
    rewritten: false,
  };
  const isData = trimmed.startsWith("data:") && !result.doneSent;
  if (!isData) {
    result.output = normalizeDataPrefix(line) + "\n";
    return result;
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed.slice(5).trim());
  } catch {
    result.action = "skip";
    return result;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    result.parsed = parsed;
    result.output = normalizeDataPrefix(line) + "\n";
    return result;
  }
  const fixed = fixInvalidId(parsed, nowMs);
  parsed = fixed.chunk;
  const withIds = ensureStreamToolCallIds(parsed, result.seenToolCallIds, nowMs);
  parsed = withIds.chunk;
  result.seenToolCallIds = withIds.seenToolCallIds;

  let fieldsInjected = false;
  if (parsed.choices !== undefined) {
    if (!parsed.object) {
      parsed.object = "chat.completion.chunk";
      fieldsInjected = true;
    }
    if (!parsed.created) {
      parsed.created = Math.floor(nowSec);
      fieldsInjected = true;
    }
  }
  if (parsed.prompt_filter_results !== undefined) {
    delete parsed.prompt_filter_results;
    fieldsInjected = true;
  }
  if (Array.isArray(parsed?.choices)) {
    for (const choice of parsed.choices) {
      if (choice && typeof choice === "object" && choice.content_filter_results !== undefined) {
        delete choice.content_filter_results;
        fieldsInjected = true;
      }
    }
  }
  if (liftAliases && Array.isArray(parsed?.choices)) {
    for (const choice of parsed.choices) {
      if (choice?.delta) {
        const lifted = liftReasoningAliases(choice.delta);
        if (lifted.changed) {
          choice.delta = lifted.delta;
          fieldsInjected = true;
        }
      }
    }
  }
  if (Array.isArray(parsed?.choices)) {
    for (const choice of parsed.choices) {
      if (
        choice?.delta?.tool_calls &&
        Array.isArray(choice.delta.tool_calls) &&
        choice.delta.tool_calls.length === 0
      ) {
        delete choice.delta.tool_calls;
        fieldsInjected = true;
      }
    }
  }
  if (!hasValuableContent(parsed, "openai")) {
    result.action = "skip";
    result.parsed = parsed;
    return result;
  }
  const delta = parsed.choices?.[0]?.delta;
  if (typeof delta?.content === "string" && delta.content) result.content = delta.content;
  if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) {
    result.reasoning = delta.reasoning_content;
  }
  result.responsesTerminal = isResponsesTerminalEvent(currentEvent, parsed);
  result.finishReason = parsed.choices?.[0]?.finish_reason || null;

  const isFinish = Boolean(result.finishReason);
  if (isFinish && !hasValidUsage(parsed.usage)) {
    if (estimatedUsage !== null && estimatedUsage !== undefined) {
      parsed.usage = clone(estimatedUsage);
      result.rewritten = true;
    }
  } else if (isFinish && bufferedUsage !== null && bufferedUsage !== undefined) {
    parsed.usage = clone(bufferedUsage);
    result.rewritten = true;
  }
  if (fixed.changed || fieldsInjected || withIds.changed) result.rewritten = true;
  result.output = result.rewritten
    ? `data: ${JSON.stringify(parsed)}\n`
    : normalizeDataPrefix(line) + "\n";
  result.parsed = parsed;
  return result;
}

export function passthroughFlush(buffer, doneSent, provider = null) {
  const outputs = [];
  const tail = String(buffer).trim();
  const tailIsDone = isDoneDataLine(tail);
  if (!tailIsDone && buffer) outputs.push(normalizeDataPrefix(String(buffer)));
  let sent = doneSent;
  if (!sent && !isGeminiFamilyProvider(provider)) {
    outputs.push(SSE_DONE);
    sent = true;
  }
  return { outputs, doneSent: sent };
}

export function shouldReemitDone(sourceFormat, targetFormat, doneSent) {
  const keepsResponses =
    targetFormat === "openai-responses" && sourceFormat === "openai-responses";
  return (keepsResponses || sourceFormat === "openai") && !doneSent;
}

export function shouldFlushDone(sourceFormat, targetFormat, doneSent, responsesDoneSent) {
  if (doneSent) return false;
  const keepsResponses =
    targetFormat === "openai-responses" && sourceFormat === "openai-responses";
  if (keepsResponses) return !responsesDoneSent;
  return sourceFormat === "openai";
}

export function isDoneSentinel(parsed, targetFormat = null) {
  if (!parsed) return false;
  if (parsed.kind === "done") return targetFormat !== "ollama";
  if (parsed.kind === "json") {
    return Boolean(parsed.value?.done) && targetFormat !== "ollama";
  }
  return false;
}

export function isDoneSentinelLine(line, targetFormat = null) {
  return isDoneSentinel(parseSseLine(String(line).trim(), targetFormat), targetFormat);
}

// ─── Agregasi SSE -> JSON ────────────────────────────────────────────────

export function parseSseToOpenaiResponse(rawSse, fallbackModel = null, nowMs = 0) {
  const chunks = [];
  let streamError = null;
  for (const line of String(rawSse || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const chunk = JSON.parse(payload);
      if (chunk?.error) streamError = chunk.error;
      else chunks.push(chunk);
    } catch {
      // Baris rusak diabaikan, seperti aslinya.
    }
  }
  if (streamError) return { error: streamError };
  if (chunks.length === 0) return null;
  const first = chunks[0];
  const contentParts = [];
  const reasoningParts = [];
  const toolCallMap = new Map();
  let finishReason = "stop";
  let usage = null;
  for (const chunk of chunks) {
    const choice = chunk?.choices?.[0];
    const delta = choice?.delta || {};
    if (typeof delta.content === "string" && delta.content.length > 0) {
      contentParts.push(delta.content);
    }
    const reasoningText = extractReasoningText(delta);
    if (reasoningText.length > 0) reasoningParts.push(reasoningText);
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk?.usage && typeof chunk.usage === "object") usage = chunk.usage;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCallMap.has(idx)) {
          toolCallMap.set(idx, { id: tc.id || "", type: "function", function: { name: "", arguments: "" } });
        }
        const existing = toolCallMap.get(idx);
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.function.name += tc.function.name;
        if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
      }
    }
  }
  const message = {
    role: "assistant",
    content: contentParts.join("") || (toolCallMap.size > 0 ? null : ""),
  };
  if (reasoningParts.length > 0) message.reasoning_content = reasoningParts.join("");
  if (toolCallMap.size > 0) {
    message.tool_calls = [...toolCallMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => tc);
  }
  const result = {
    id: first.id || `chatcmpl-${nowMs}`,
    object: "chat.completion",
    created: first.created || Math.floor(nowMs / 1000),
    model: first.model || fallbackModel || "unknown",
    choices: [{ index: 0, message, finish_reason: finishReason }],
  };
  if (usage) result.usage = usage;
  return result;
}

export function createResponsesToJsonState(nowSec) {
  return {
    responseId: "",
    created: Math.floor(nowSec),
    status: "in_progress",
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    items: [],
  };
}

export function processResponsesBlock(stateIn, block) {
  const state = clone(stateIn);
  const blockEvent = parseBlockEventData(block);
  if (!blockEvent) return state;
  const { event, data: parsed } = blockEvent;
  if (event === "response.created") {
    state.responseId = parsed.response?.id || state.responseId;
    state.created = parsed.response?.created_at || state.created;
  } else if (event === "response.output_item.done") {
    const index = parsed.output_index ?? 0;
    const slot = state.items.find(([seen]) => seen === index);
    if (slot) slot[1] = parsed.item ?? null;
    else state.items.push([index, parsed.item ?? null]);
  } else if (event === "response.completed" || event === "response.done") {
    state.status = "completed";
    if (parsed.response?.usage) {
      state.usage.input_tokens = parsed.response.usage.input_tokens || 0;
      state.usage.output_tokens = parsed.response.usage.output_tokens || 0;
      state.usage.total_tokens = parsed.response.usage.total_tokens || 0;
    }
  } else if (event === "response.failed") {
    state.status = "failed";
  }
  return state;
}

export function finalizeResponsesToJson(state, nowMs, randomSuffix) {
  const maxIndex = state.items.length > 0 ? Math.max(...state.items.map(([i]) => i)) : -1;
  const output = [];
  for (let i = 0; i <= maxIndex; i += 1) {
    const slot = state.items.find(([seen]) => seen === i);
    output.push(slot ? slot[1] : { type: "message", content: [], role: "assistant" });
  }
  return {
    id: state.responseId || `resp_${nowMs}_${randomSuffix}`,
    object: "response",
    created_at: state.created,
    status: state.status || "completed",
    output,
    usage: clone(state.usage),
  };
}

// ─── Decoder UTF-8 inkremental WHATWG ────────────────────────────────────

export function createUtf8DecoderState() {
  return {
    codePoint: 0,
    bytesSeen: 0,
    bytesNeeded: 0,
    lowerBoundary: 0x80,
    upperBoundary: 0xbf,
  };
}

function utf8Reset(state) {
  state.codePoint = 0;
  state.bytesSeen = 0;
  state.bytesNeeded = 0;
  state.lowerBoundary = 0x80;
  state.upperBoundary = 0xbf;
}

export function feedUtf8Chunk(stateIn, bytes) {
  const state = clone(stateIn);
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  let out = "";
  let index = 0;
  while (index < input.length) {
    const byte = input[index];
    if (state.bytesNeeded === 0) {
      if (byte <= 0x7f) {
        out += String.fromCodePoint(byte);
        index += 1;
      } else if (byte >= 0xc2 && byte <= 0xdf) {
        state.bytesNeeded = 1;
        state.codePoint = byte & 0x1f;
        index += 1;
      } else if (byte >= 0xe0 && byte <= 0xef) {
        if (byte === 0xe0) state.lowerBoundary = 0xa0;
        if (byte === 0xed) state.upperBoundary = 0x9f;
        state.bytesNeeded = 2;
        state.codePoint = byte & 0x0f;
        index += 1;
      } else if (byte >= 0xf0 && byte <= 0xf4) {
        if (byte === 0xf0) state.lowerBoundary = 0x90;
        if (byte === 0xf4) state.upperBoundary = 0x8f;
        state.bytesNeeded = 3;
        state.codePoint = byte & 0x07;
        index += 1;
      } else {
        out += "\uFFFD";
        index += 1;
      }
      continue;
    }
    if (byte < state.lowerBoundary || byte > state.upperBoundary) {
      utf8Reset(state);
      out += "\uFFFD";
      continue;
    }
    state.lowerBoundary = 0x80;
    state.upperBoundary = 0xbf;
    state.codePoint = (state.codePoint << 6) | (byte & 0x3f);
    state.bytesSeen += 1;
    index += 1;
    if (state.bytesSeen === state.bytesNeeded) {
      out += String.fromCodePoint(state.codePoint);
      utf8Reset(state);
    }
  }
  return { state, text: out };
}

export function flushUtf8Decoder(stateIn) {
  const state = clone(stateIn);
  if (state.bytesNeeded !== 0) {
    utf8Reset(state);
    return { state, text: "\uFFFD" };
  }
  return { state, text: "" };
}
