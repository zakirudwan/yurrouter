// YurRouter Fase S (item 18) — masking PII di pipeline proxy.
//
// OPT-IN, default MATI (settings.piiMaskingEnabled). Dipasang di handleChat
// setelah auth key + rate limit + key-access, SEBELUM routing/cache/
// logging/inspector. Masking MUTASI body in-place (seperti RTK —
// open-sse/AGENTS.md) supaya clientRawRequest.body (referensi sama) ikut
// termask: log, judge, cache upstream, dan provider hanya melihat teks
// bermask. Peta placeholder → nilai asli HANYA di memori selama request;
// respons di-unmask sebelum sampai ke klien (streaming: replacer stateful
// dengan tail-hold; non-streaming: replace pada JSON lengkap).
//
// Yang di-mask (teks saja): email, telepon Indonesia, NIK 16 digit,
// nomor kartu (validasi Luhn), NPWP, + daftar kustom user (nama/alamat,
// literal — bukan NER). Yang TIDAK di-mask: role, type blok, nama/id tool,
// tool_call_id, kunci JSON, UUID, URL/base64 gambar, definisi tool,
// dan isi tool_result Chat Completions (role:"tool" tetap verbatim supaya
// parsing JSON model/klien tidak rusak). Output tool Responses API
// (item `*_output`, `mcp_call`, `file_search_call`, `code_interpreter_call`)
// IKUT di-mask karena formatnya item terpisah dan tidak lewat `content`.
//
// Semua fungsi fail-open: error apa pun → teks dikembalikan apa adanya.

import crypto from "node:crypto";
import { detectPiiSpansNative, luhnValid } from "./native.js";

export const PII_TYPES = ["EMAIL", "PHONE", "NIK", "CARD", "NPWP", "CUSTOM"];
export const MAX_CUSTOM_PATTERNS = 20;
export const MAX_CUSTOM_PATTERN_LENGTH = 500;
export const MEMO_MAX_ENTRIES = 500;

// Regex terkompilasi SEKALI di level modul (bukan per request).
const EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
// Telepon Indonesia: +62/62/0 + 8 + 8-11 digit, spasi/dash di antaranya.
const PHONE_RE = /(?:\+62|62|0)[\s\-]?8\d[\d\s\-]{6,12}\d/g;
// NPWP format lama bertitik: 15 digit XX.XXX.XXX.X-XXX.XXX.
const NPWP_DOTTED_RE = /\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}/g;
// Rangkaian digit 8-20 digit, pemisah tunggal spasi/dash/titik di antaranya.
const DIGIT_RUN_RE = /\d(?:[.\s\-]?\d){7,19}/g;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Kunci JSON yang nilainya TIDAK boleh di-mask (id/kontrol/identitas).
const JSON_DENY_KEYS = new Set(["id", "tool_call_id", "tool_use_id", "uuid", "model", "role", "type"]);

/** Validasi Luhn (nomor kartu) — unit bindings native.js (R3). */
export { luhnValid };

function digitsOnly(s) {
  return String(s).replace(/\D/g, "");
}

function isGrouped4444(span) {
  return /^\d{4}[ \-]\d{4}[ \-]\d{4}[ \-]\d{4}$/.test(span.trim());
}

/**
 * Klasifikasi satu rangkaian digit → { type } atau null (jangan mask).
 * - 4-4-4-4 berkelompok: kandidat kartu → Luhn (gagal = biarkan).
 * - 16 digit kontinu: NIK.
 * - 15 digit: Amex (34/37 + Luhn) → CARD; kalau bukan → NPWP lama.
 * - 13/14/17/18/19 digit: CARD bila Luhn valid.
 * - 8-12 digit: terlalu pendek → biarkan (tahun, tanggal, nomor order).
 */
function classifyDigitRun(span) {
  const digits = digitsOnly(span);
  const len = digits.length;
  if (len < 13 || len > 19) return null;
  if (isGrouped4444(span)) {
    return luhnValid(digits) ? { type: "CARD" } : null;
  }
  if (len === 16) return { type: "NIK" };
  if (len === 15) {
    if ((digits.startsWith("34") || digits.startsWith("37")) && luhnValid(digits)) return { type: "CARD" };
    return { type: "NPWP" };
  }
  return luhnValid(digits) ? { type: "CARD" } : null;
}

function validPhoneSpan(span, start, text) {
  // Jangan mask bila menempel digit lain (bagian dari angka yang lebih panjang).
  if (start > 0 && /\d/.test(text[start - 1])) return false;
  const end = start + span.length;
  if (end < text.length && /\d/.test(text[end])) return false;
  let d = digitsOnly(span);
  if (d.startsWith("0")) d = `62${d.slice(1)}`;
  return /^628\d{8,11}$/.test(d);
}

// Prioritas saat dua kandidat tumpang tindih (kecil = menang).
const TYPE_PRIORITY = { EMAIL: 1, PHONE: 2, NPWP: 3, CARD: 4, NIK: 4, CUSTOM: 5 };

function normalizeCustomPatterns(patterns) {
  if (!Array.isArray(patterns)) return [];
  const out = [];
  for (const p of patterns) {
    if (typeof p !== "string") continue;
    const t = p.trim();
    if (!t || t.length > MAX_CUSTOM_PATTERN_LENGTH) continue;
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
    if (out.length >= MAX_CUSTOM_PATTERNS) break;
  }
  return out;
}

// --- Memo LRU deteksi (per hash pesan + pola kustom) -----------------------
const memoCache = new Map(); // key → spans
function memoKey(text, customPatterns) {
  return crypto.createHash("sha256").update(text, "utf8").update("\0").update(customPatterns.join("\0"), "utf8").digest("hex");
}
function memoGet(key) {
  const v = memoCache.get(key);
  if (v === undefined) return null;
  memoCache.delete(key);
  memoCache.set(key, v);
  return v;
}
function memoSet(key, spans) {
  memoCache.set(key, spans);
  while (memoCache.size > MEMO_MAX_ENTRIES) {
    const first = memoCache.keys().next().value;
    memoCache.delete(first);
  }
}

/**
 * Deteksi semua span PII dalam satu teks (koordinat teks asli).
 * Mengembalikan [{ start, end, type, value }] yang sudah bebas tumpang tindih.
 */
export function detectPiiSpans(text, customPatternsInput) {
  const customPatterns = normalizeCustomPatterns(customPatternsInput);
  const key = memoKey(text, customPatterns);
  const cached = memoGet(key);
  if (cached) return cached;

  // R3: addon Rust bila ada (hasil identik, korpus native-r3);
  // null = fallback JS di bawah, perilaku tidak berubah.
  const nativeSpans = detectPiiSpansNative(text, customPatterns);
  if (nativeSpans) {
    memoSet(key, nativeSpans);
    return nativeSpans;
  }

  const candidates = [];
  const push = (start, end, type) => {
    if (end > start) candidates.push({ start, end, type, value: text.slice(start, end) });
  };

  for (const m of text.matchAll(EMAIL_RE)) push(m.index, m.index + m[0].length, "EMAIL");
  for (const m of text.matchAll(PHONE_RE)) {
    const span = m[0].replace(/[\s\-]+$/, "");
    if (validPhoneSpan(span, m.index, text)) push(m.index, m.index + span.length, "PHONE");
  }
  for (const m of text.matchAll(NPWP_DOTTED_RE)) push(m.index, m.index + m[0].length, "NPWP");
  // UUID: segmen digit di dalamnya (mis. 716-446655440000) bukan NIK/NPWP.
  const uuidSpans = [...text.matchAll(UUID_GLOBAL_RE)].map((m) => [m.index, m.index + m[0].length]);
  const insideUuid = (start, end) => uuidSpans.some(([s, e]) => start >= s && end <= e);
  for (const m of text.matchAll(DIGIT_RUN_RE)) {
    if (insideUuid(m.index, m.index + m[0].length)) continue;
    const cls = classifyDigitRun(m[0]);
    if (cls) push(m.index, m.index + m[0].length, cls.type);
  }
  // Pola kustom: literal, case-insensitive, maks 100 kemunculan per pola.
  // Lowercase teks SEKALI (dulu dihitung ulang tiap putaran pencarian:
  // O(temuan x panjang teks) alokasi sia-sia, hasil sama).
  const lowerText = customPatterns.length ? text.toLowerCase() : "";
  for (const pattern of customPatterns) {
    const needle = pattern.toLowerCase();
    let from = 0;
    let found = 0;
    while (found < 100) {
      const idx = lowerText.indexOf(needle, from);
      if (idx < 0) break;
      push(idx, idx + pattern.length, "CUSTOM");
      from = idx + pattern.length;
      found += 1;
    }
  }

  // Selesaikan tumpang tindih: urutkan (start, prioritas), ambil yang tidak
  // bersentuhan dengan span yang sudah diterima.
  candidates.sort((a, b) => a.start - b.start || TYPE_PRIORITY[a.type] - TYPE_PRIORITY[b.type] || (b.end - b.start) - (a.end - a.start));
  const accepted = [];
  let lastEnd = -1;
  for (const c of candidates) {
    if (c.start < lastEnd) continue;
    accepted.push(c);
    lastEnd = c.end;
  }
  memoSet(key, accepted);
  return accepted;
}

// --- Konteks per-request ----------------------------------------------------
export function createMaskContext() {
  return { map: new Map(), reverse: new Map(), counters: {}, maxPlaceholderLen: 0 };
}

function placeholderFor(ctx, type, original) {
  const existing = ctx.reverse.get(original);
  if (existing) return existing;
  const n = (ctx.counters[type] || 0) + 1;
  ctx.counters[type] = n;
  const ph = `[${type}_${n}]`;
  ctx.map.set(ph, original);
  ctx.reverse.set(original, ph);
  if (ph.length > ctx.maxPlaceholderLen) ctx.maxPlaceholderLen = ph.length;
  return ph;
}

/** Mask satu teks memakai konteks request (span terdeteksi dimemoisasi). */
export function maskTextWithContext(text, customPatterns, ctx) {
  if (typeof text !== "string" || !text) return text;
  const spans = detectPiiSpans(text, customPatterns);
  if (!spans.length) return text;
  let out = "";
  let pos = 0;
  for (const s of spans) {
    out += text.slice(pos, s.start);
    out += placeholderFor(ctx, s.type, s.value);
    pos = s.end;
  }
  out += text.slice(pos);
  return out;
}

// Kunci JSON dalam arguments tool-call yang nilainya tidak di-mask.
function maskJsonValue(value, customPatterns, ctx) {
  if (typeof value === "string") {
    if (UUID_RE.test(value)) return value;
    return maskTextWithContext(value, customPatterns, ctx);
  }
  if (Array.isArray(value)) return value.map((v) => maskJsonValue(v, customPatterns, ctx));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = JSON_DENY_KEYS.has(k.toLowerCase()) ? v : maskJsonValue(v, customPatterns, ctx);
    }
    return out;
  }
  return value;
}

/** Mask nilai string dalam JSON arguments tool-call (kunci/struktur utuh). */
export function maskJsonString(jsonStr, customPatterns, ctx) {
  if (typeof jsonStr !== "string" || !jsonStr) return jsonStr;
  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return jsonStr;
  }
  try {
    return JSON.stringify(maskJsonValue(parsed, customPatterns, ctx));
  } catch {
    return jsonStr;
  }
}

const TEXT_PART_TYPES = new Set(["text", "input_text", "output_text", "summary_text", "reasoning_text"]);

function maskTextParts(parts, customPatterns, ctx) {
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    // tool_result / tool_use / image / audio: jangan sentuh.
    if (TEXT_PART_TYPES.has(part.type)) {
      if (typeof part.text === "string") part.text = maskTextWithContext(part.text, customPatterns, ctx);
    } else if (part.type === "refusal" && typeof part.refusal === "string") {
      part.refusal = maskTextWithContext(part.refusal, customPatterns, ctx);
    }
  }
}

// --- Output tool Responses API (adaptasi OmniRoute responsesToolOutput.ts) ---
// Item `*_output` menyimpan hasil di `output`; hosted tool calls di field
// khusus. Semua string teks di dalamnya di-mask, kecuali nilai opaque
// (media/base64) dan nama part pendek pada kunci `type`.
const HOSTED_RESULT_FIELDS = {
  mcp_call: ["output", "error"],
  file_search_call: ["results"],
  code_interpreter_call: ["outputs"],
};
const MAX_TOOL_OUTPUT_DEPTH = 100_000;
const MIN_BLOB_LENGTH = 256;
const BASE64_DATA_URL = /^data:[^,]*;base64,/i;
const NOT_BLOB = /[^A-Za-z0-9+/=]/;
const PART_NAME = /^[A-Za-z0-9][A-Za-z0-9_.+/-]{0,63}$/;

// Label field (image_url/data/...) tidak menentukan: yang menentukan isinya.
// String panjang yang seluruhnya base64 → dianggap blob opaque dan dilewati;
// nilai pendek berlabel media tetap dianggap teks dan di-mask.
function isOpaqueValue(value) {
  if (typeof value !== "string" || !value) return false;
  if (BASE64_DATA_URL.test(value)) return true;
  if (value.length < MIN_BLOB_LENGTH) return false;
  const compact = value.replace(/\s+/g, "");
  if (compact.length < MIN_BLOB_LENGTH) return false;
  return !NOT_BLOB.test(compact);
}

function maskToolString(value, customPatterns, ctx) {
  if (typeof value !== "string" || isOpaqueValue(value)) return value;
  return maskTextWithContext(value, customPatterns, ctx);
}

function maskResponsesToolValue(root, customPatterns, ctx) {
  if (typeof root === "string") return maskToolString(root, customPatterns, ctx);
  if (!root || typeof root !== "object") return root;
  const visited = new WeakSet();
  const queue = [{ node: root, depth: 0 }];
  for (let qi = 0; qi < queue.length; qi += 1) {
    const { node, depth } = queue[qi];
    if (depth > MAX_TOOL_OUTPUT_DEPTH || visited.has(node)) continue;
    visited.add(node);
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        const v = node[i];
        if (typeof v === "string") {
          node[i] = maskToolString(v, customPatterns, ctx);
        } else if (v && typeof v === "object") {
          queue.push({ node: v, depth: depth + 1 });
        }
      }
      continue;
    }
    for (const [key, v] of Object.entries(node)) {
      if (typeof v === "string") {
        if (key === "type" && PART_NAME.test(v)) continue;
        node[key] = maskToolString(v, customPatterns, ctx);
      } else if (v && typeof v === "object") {
        queue.push({ node: v, depth: depth + 1 });
      }
    }
  }
  return root;
}

// custom_tool_call_output kadang berupa wrapper JSON `{"output": "..."}`.
// Bila valid dan punya `output` string, mask objek hasil parse lalu serialisasi
// ulang; bila rusak, mask string aslinya (fail-open).
function maskCustomToolOutput(output, customPatterns, ctx) {
  if (typeof output !== "string") return maskResponsesToolValue(output, customPatterns, ctx);
  if (output.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(output);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.output === "string") {
        const before = JSON.stringify(parsed);
        const masked = maskResponsesToolValue(parsed, customPatterns, ctx);
        const after = JSON.stringify(masked);
        // Tidak ada PII → kembalikan string asli (jangan ubah format).
        return after === before ? output : after;
      }
    } catch { /* wrapper rusak → mask string asli */ }
  }
  return maskResponsesToolValue(output, customPatterns, ctx);
}

function toolOutputFields(item) {
  if (typeof item?.type === "string" && item.type.endsWith("_output")) return ["output"];
  return HOSTED_RESULT_FIELDS[item?.type] || null;
}

/**
 * Mask body request IN-PLACE (mutasi — seperti RTK). Mengembalikan konteks
 * (peta placeholder) bila ada yang ter-mask, atau null bila tidak ada.
 * Mencakup: messages[] (user/system/assistant; tool dilewati), input[]
 * Responses API, contents[] Gemini, system top-level, instructions,
 * dan string JSON arguments tool-call.
 */
export function maskRequestBody(body, customPatternsInput) {
  if (!body || typeof body !== "object") return null;
  const customPatterns = normalizeCustomPatterns(customPatternsInput);
  const ctx = createMaskContext();
  try {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    for (const msg of messages) {
      if (!msg || typeof msg !== "object") continue;
      if (msg.role === "tool") continue;
      if (typeof msg.content === "string") {
        msg.content = maskTextWithContext(msg.content, customPatterns, ctx);
      } else if (Array.isArray(msg.content)) {
        maskTextParts(msg.content, customPatterns, ctx);
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const args = tc?.function?.arguments;
          if (typeof args === "string") tc.function.arguments = maskJsonString(args, customPatterns, ctx);
        }
      }
      if (typeof msg.refusal === "string") {
        msg.refusal = maskTextWithContext(msg.refusal, customPatterns, ctx);
      }
    }
    // Responses API: input string atau input[] (message / function_call /
    // custom_tool_call / reasoning / tool output items) + instructions.
    if (typeof body.input === "string") {
      body.input = maskTextWithContext(body.input, customPatterns, ctx);
    } else if (Array.isArray(body.input)) {
      for (const item of body.input) {
        if (!item || typeof item !== "object") continue;
        const itemType = item.type || (item.role ? "message" : null);
        if (itemType === "message") {
          if (typeof item.content === "string") {
            item.content = maskTextWithContext(item.content, customPatterns, ctx);
          } else if (Array.isArray(item.content)) {
            maskTextParts(item.content, customPatterns, ctx);
          }
          if (typeof item.refusal === "string") {
            item.refusal = maskTextWithContext(item.refusal, customPatterns, ctx);
          }
        } else if (itemType === "function_call") {
          if (typeof item.arguments === "string") {
            item.arguments = maskJsonString(item.arguments, customPatterns, ctx);
          }
        } else if (itemType === "custom_tool_call") {
          if (typeof item.input === "string") {
            item.input = maskTextWithContext(item.input, customPatterns, ctx);
          }
        } else if (itemType === "reasoning") {
          if (Array.isArray(item.summary)) maskTextParts(item.summary, customPatterns, ctx);
          if (Array.isArray(item.content)) maskTextParts(item.content, customPatterns, ctx);
        }
        const outputFields = toolOutputFields(item);
        if (outputFields) {
          for (const field of outputFields) {
            if (!(field in item)) continue;
            const value = item[field];
            if (itemType === "custom_tool_call_output" && field === "output") {
              item[field] = maskCustomToolOutput(value, customPatterns, ctx);
            } else if (typeof value === "string" || (value && typeof value === "object")) {
              item[field] = maskResponsesToolValue(value, customPatterns, ctx);
            }
          }
        }
      }
    }
    if (typeof body.instructions === "string") {
      body.instructions = maskTextWithContext(body.instructions, customPatterns, ctx);
    }
    // Claude messages API: system top-level (string / array blok).
    if (typeof body.system === "string") {
      body.system = maskTextWithContext(body.system, customPatterns, ctx);
    } else if (Array.isArray(body.system)) {
      maskTextParts(body.system, customPatterns, ctx);
    }
    // Gemini: contents[].parts[].text.
    if (Array.isArray(body.contents)) {
      for (const c of body.contents) {
        if (c && Array.isArray(c.parts)) maskTextParts(c.parts, customPatterns, ctx);
      }
    }
  } catch {
    // Fail-open: sebagian termask tetap dipakai; error tidak menggagalkan request.
  }
  return ctx.map.size > 0 ? ctx : null;
}

// --- Unmask (respons) -------------------------------------------------------
// Konteks request ↔ body: WeakMap supaya tanpa ubah signature combo/smart.
const bodyContexts = new WeakMap();
export function setMaskContext(body, ctx) {
  bodyContexts.set(body, ctx);
}
export function getMaskContext(body) {
  return body ? bodyContexts.get(body) || null : null;
}

function jsonEscape(s) {
  return JSON.stringify(s).slice(1, -1);
}

/**
 * Kembalikan placeholder ke nilai asli. Placeholder terpanjang dulu
 * ([EMAIL_11] sebelum [EMAIL_1]) supaya tidak terpotong. Nilai di-escape
 * JSON karena respons umumnya JSON — untuk email/telepon/NIK (tanpa
 * `"`, `\`, kontrol) escape adalah no-op.
 */
export function unmaskText(text, ctx) {
  if (!ctx || ctx.map.size === 0 || typeof text !== "string" || !text) return text;
  const entries = [...ctx.map.entries()].sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [ph, original] of entries) {
    if (out.includes(ph)) out = out.split(ph).join(jsonEscape(original));
  }
  return out;
}

/**
 * TransformStream untuk unmask SSE streaming: placeholder bisa terbelah
 * di batas chunk — ekor yang berpotensi jadi awalan placeholder ditahan
 * sampai chunk berikut / flush.
 */
/**
 * Unmask respons STREAMING (SSE) — sadar event.
 *
 * Masalah: model men-tokenisasi placeholder jadi dua potong ("[EMAIL" lalu
 * "_1]") yang tiba sebagai DUA event SSE dengan framing JSON di antaranya,
 * jadi tail-hold level-byte tidak pernah melihat placeholder utuh. Fungsi
 * ini mem-parse tiap event, meng-unmask string kontennya
 * (OpenAI choices[].delta.content / reasoning_content / message.content,
 * Claude delta.text / content_block.text, dan event SSE Responses API:
 * response.output_text.delta/done, response.content_part.done,
 * response.output_item.done, response.completed, reasoning_summary_text,
 * refusal, function_call_arguments, custom_tool_call_input), dan menahan
 * fragmen placeholder yang terbelah antar-event (pending per channel) sampai
 * potongan berikutnya tiba.
 *
 * Event "delta" bersambung (fragmen placeholder ditahan per channel);
 * event "done"/"completed" berisi teks lengkap sehingga menggantikan delta
 * dan membersihkan pending channel itu. Channel berbeda (output_text vs
 * reasoning_summary vs refusal vs arguments) tidak saling mencemari pending.
 *
 * Event yang tidak dikenali / JSON rusak dilewatkan apa adanya (fail-open).
 * Log requestDetails tidak lewat sini (accumulatedContent di stream.js
 * dibangun SEBELUM wrapper ini) sehingga log tetap berisi placeholder.
 *
 * Batasan yang diketahui: bila model BERHENTI persis di tengah placeholder
 * (token terakhir "[EMAIL" tanpa kelanjutan) dan [DONE] sudah terkirim,
 * fragmen itu hilang — klien sudah selesai membaca. Praktis tidak terjadi
 * (model tidak berhenti di tengah token placeholder).
 */
export function createPiiUnmaskStream(ctx) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const placeholders = [...ctx.map.keys()];
  let eventBuf = "";
  // Fragmen placeholder tertahan per channel (delta bersambung).
  const pendingByChannel = new Map();
  let sawDone = false;
  // Template event konten terakhir PER channel (payload + path) — dipakai
  // bila stream tutup tanpa [DONE] sementara fragmen placeholder masih
  // tertahan. Per channel supaya pending channel lain tidak ikut hilang.
  const lastContentEvents = new Map();

  const holdLen = (text) => {
    if (!placeholders.length) return 0;
    const max = Math.min(text.length, ctx.maxPlaceholderLen - 1);
    for (let len = max; len > 0; len -= 1) {
      const suffix = text.slice(-len);
      if (placeholders.some((p) => p.startsWith(suffix))) return len;
    }
    return 0;
  };

  // Untuk string DELTA bersambung: gabungkan fragmen channel yang sama,
  // unmask, tahan suffix yang mungkin awal placeholder.
  const unmaskDelta = (channel, content) => {
    if (!placeholders.length) return content;
    const pending = pendingByChannel.get(channel) || "";
    const unmasked = unmaskText(pending + content, ctx);
    const hold = holdLen(unmasked);
    if (hold) pendingByChannel.set(channel, unmasked.slice(unmasked.length - hold));
    else pendingByChannel.delete(channel);
    return hold ? unmasked.slice(0, unmasked.length - hold) : unmasked;
  };

  // Untuk string LENGKAP (done/completed): teks penuh menggantikan delta,
  // jadi fragmen tertahan di channel itu dibuang; tidak perlu tail-hold.
  const unmaskComplete = (channel, text) => {
    if (!placeholders.length) return text;
    pendingByChannel.delete(channel);
    return unmaskText(text, ctx);
  };

  // Terapkan unmask ke field konten yang dikenal di satu event JSON.
  // Mengembalikan true bila ada field yang berubah (perlu serialisasi ulang);
  // false = event dilewatkan apa adanya (format asli terjaga).
  const unmaskEventJson = (obj) => {
    let touched = false;
    const applyDelta = (channel, holder, key) => {
      if (!holder || typeof holder[key] !== "string") return;
      const out = unmaskDelta(channel, holder[key]);
      if (out !== holder[key]) { holder[key] = out; touched = true; }
    };
    const applyComplete = (channel, holder, key) => {
      if (!holder || typeof holder[key] !== "string") return;
      const out = unmaskComplete(channel, holder[key]);
      if (out !== holder[key]) { holder[key] = out; touched = true; }
    };
    const applyParts = (parts) => {
      if (!Array.isArray(parts)) return;
      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        const channel = part.type === "summary_text"
          ? "reasoning_summary"
          : part.type === "reasoning_text"
            ? "reasoning_text"
            : part.type === "refusal" ? "refusal" : "output_text";
        if (typeof part.text === "string") {
          const out = unmaskComplete(channel, part.text);
          if (out !== part.text) { part.text = out; touched = true; }
        }
        if (typeof part.refusal === "string") {
          const out = unmaskComplete("refusal", part.refusal);
          if (out !== part.refusal) { part.refusal = out; touched = true; }
        }
      }
    };
    const applyItem = (item) => {
      if (!item || typeof item !== "object") return;
      if (Array.isArray(item.content)) applyParts(item.content);
      else if (typeof item.content === "string") {
        const channel = item.type === "reasoning" ? "reasoning_summary" : "output_text";
        const out = unmaskComplete(channel, item.content);
        if (out !== item.content) { item.content = out; touched = true; }
      }
      if (Array.isArray(item.summary)) applyParts(item.summary);
      if (typeof item.refusal === "string") {
        const out = unmaskComplete("refusal", item.refusal);
        if (out !== item.refusal) { item.refusal = out; touched = true; }
      }
      if (item.type === "function_call" && typeof item.arguments === "string") {
        const out = unmaskComplete("function_call_arguments", item.arguments);
        if (out !== item.arguments) { item.arguments = out; touched = true; }
      }
      if (item.type === "custom_tool_call" && typeof item.input === "string") {
        const out = unmaskComplete("custom_tool_call_input", item.input);
        if (out !== item.input) { item.input = out; touched = true; }
      }
    };

    // Chat Completions / Claude (perilaku lama).
    if (Array.isArray(obj.choices)) {
      for (const ch of obj.choices) {
        if (ch?.delta && typeof ch.delta.content === "string") applyDelta("main", ch.delta, "content");
        if (ch?.delta && typeof ch.delta.reasoning_content === "string") applyDelta("main", ch.delta, "reasoning_content");
        if (ch?.message && typeof ch.message.content === "string") applyComplete("main", ch.message, "content");
        if (ch?.message && typeof ch.message.refusal === "string") applyComplete("refusal", ch.message, "refusal");
      }
    }
    if (obj?.delta && typeof obj.delta.text === "string") applyDelta("main", obj.delta, "text");
    if (obj?.content_block && typeof obj.content_block.text === "string") applyComplete("main", obj.content_block, "text");

    // Responses API.
    const type = typeof obj?.type === "string" ? obj.type : "";
    if (type.startsWith("response.")) {
      if (obj.response && typeof obj.response === "object") {
        // response.completed / incomplete / failed: objek Response penuh.
        if (Array.isArray(obj.response.output)) {
          for (const item of obj.response.output) applyItem(item);
        }
        if (typeof obj.response.output_text === "string") applyComplete("output_text", obj.response, "output_text");
        if (typeof obj.response.refusal === "string") applyComplete("refusal", obj.response, "refusal");
      }
      if (obj.item) applyItem(obj.item);
      if (obj.part) applyParts([obj.part]);
      switch (type) {
        case "response.output_text.delta":
          applyDelta("output_text", obj, "delta");
          break;
        case "response.output_text.done":
          applyComplete("output_text", obj, "text");
          break;
        case "response.reasoning_summary_text.delta":
          applyDelta("reasoning_summary", obj, "delta");
          break;
        case "response.reasoning_summary_text.done":
          applyComplete("reasoning_summary", obj, "text");
          break;
        case "response.reasoning_text.delta":
          applyDelta("reasoning_text", obj, "delta");
          break;
        case "response.reasoning_text.done":
          applyComplete("reasoning_text", obj, "text");
          break;
        case "response.refusal.delta":
          applyDelta("refusal", obj, "delta");
          break;
        case "response.refusal.done":
          applyComplete("refusal", obj, "refusal");
          applyComplete("refusal", obj, "text");
          break;
        case "response.function_call_arguments.delta":
          applyDelta("function_call_arguments", obj, "delta");
          break;
        case "response.function_call_arguments.done":
          applyComplete("function_call_arguments", obj, "arguments");
          break;
        case "response.custom_tool_call_input.delta":
          applyDelta("custom_tool_call_input", obj, "delta");
          break;
        case "response.custom_tool_call_input.done":
          applyComplete("custom_tool_call_input", obj, "input");
          break;
        default:
          if (typeof obj.delta === "string" && type.endsWith(".delta")) {
            applyDelta("output_text", obj, "delta");
          }
      }
    }
    return touched;
  };

  const processEventText = (eventText) => {
    const lines = eventText.split("\n");
    let changed = false;
    const outLines = lines.map((line) => {
      if (!line.startsWith("data:")) return line;
      const payload = line.slice(5).replace(/^ /, "");
      if (payload === "[DONE]") { sawDone = true; return line; }
      let parsed;
      try { parsed = JSON.parse(payload); } catch { return line; }
      if (!unmaskEventJson(parsed)) return line;
      changed = true;
      // Simpan template per channel untuk flush: field konten pertama yang dikenal.
      const target = findContentTarget(parsed);
      if (target) lastContentEvents.set(target.channel, { payload, path: target.path });
      return `data: ${JSON.stringify(parsed)}`;
    });
    return changed ? outLines.join("\n") : eventText;
  };

  return new TransformStream({
    transform(chunk, controller) {
      eventBuf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = eventBuf.indexOf("\n\n")) !== -1) {
        const eventText = eventBuf.slice(0, idx);
        eventBuf = eventBuf.slice(idx + 2);
        if (!eventText) continue;
        controller.enqueue(encoder.encode(`${processEventText(eventText)}\n\n`));
      }
    },
    flush(controller) {
      if (eventBuf) {
        const out = eventBuf.includes("data:")
          ? processEventText(eventBuf)
          : unmaskText(eventBuf, ctx);
        if (out) controller.enqueue(encoder.encode(out));
        eventBuf = "";
      }
      if (!sawDone) {
        // Stream tutup tanpa [DONE] sementara fragmen placeholder tertahan:
        // kirim pending SEMUA channel sebagai event konten terakhir masing-
        // masing (klien menggabungkannya ke pesan; tidak ada event palsu
        // setelah [DONE]).
        for (const [channel, p] of [...pendingByChannel.entries()]) {
          pendingByChannel.delete(channel);
          const template = lastContentEvents.get(channel);
          if (!p || !template) continue;
          try {
            const parsed = JSON.parse(template.payload);
            setByPath(parsed, template.path, p);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(parsed)}\n\n`));
          } catch { /* fragmen hilang — lebih baik daripada crash */ }
        }
      }
    },
  });
}

// Path field konten pertama yang dikenal + channel pending-nya, mis.
// { path: ["choices", 0, "delta", "content"], channel: "main" } atau
// { path: ["delta"], channel: "output_text" }.
function findContentTarget(obj) {
  if (Array.isArray(obj.choices)) {
    for (let i = 0; i < obj.choices.length; i += 1) {
      const ch = obj.choices[i];
      if (ch?.delta && typeof ch.delta.content === "string") return { path: ["choices", i, "delta", "content"], channel: "main" };
      if (ch?.delta && typeof ch.delta.reasoning_content === "string") return { path: ["choices", i, "delta", "reasoning_content"], channel: "main" };
      if (ch?.message && typeof ch.message.content === "string") return { path: ["choices", i, "message", "content"], channel: "main" };
    }
  }
  if (obj?.delta && typeof obj.delta.text === "string") return { path: ["delta", "text"], channel: "main" };
  if (obj?.content_block && typeof obj.content_block.text === "string") return { path: ["content_block", "text"], channel: "main" };
  if (obj && typeof obj.type === "string" && obj.type.startsWith("response.") && typeof obj.delta === "string") {
    const channel = obj.type === "response.reasoning_summary_text.delta"
      ? "reasoning_summary"
      : obj.type === "response.reasoning_text.delta"
        ? "reasoning_text"
        : obj.type === "response.refusal.delta"
          ? "refusal"
          : obj.type === "response.function_call_arguments.delta"
            ? "function_call_arguments"
            : obj.type === "response.custom_tool_call_input.delta"
              ? "custom_tool_call_input"
              : "output_text";
    return { path: ["delta"], channel };
  }
  return null;
}

function setByPath(obj, path, value) {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i += 1) cur = cur[path[i]];
  cur[path[path.length - 1]] = value;
}
