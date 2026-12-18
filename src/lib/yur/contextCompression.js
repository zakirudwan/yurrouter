// YurRouter Fase F (item 34) — kompresi konteks minimal (lossless/eksplisit).
//
// Tiga mode, semuanya OPT-IN dan default MATI (flag global
// `contextCompressionEnabled` di routing:config; mode default `lite`).
// Mode bersifat KUMULATIF — tiap mode mencakup mode di bawahnya:
//   lite  — rapikan whitespace + gabung baris kosong berulang (tanpa
//           mengubah satu kata pun).
//   dedup — lite + ganti blok identik BESAR yang berulang (mis. hasil tool
//           yang sama muncul berkali-kali) dengan referensi eksplisit
//           `[duplikat dari pesan #N — <ringkasan 1 baris>]`.
//   trim  — dedup + potong bagian TENGAH hasil tool yang sangat panjang,
//           simpan head+tail + penanda eksplisit
//           `[... N karakter dipotong ...]`.
//
// ATURAN KESELAMATAN (dijamin modul ini, diuji di
// tests/unit/yur-context-compression.test.js):
//   1. System prompt (role system/developer) TIDAK PERNAH disentuh.
//   2. N giliran terakhir TIDAK PERNAH disentuh — N = 4 pesan terakhir
//      (PROTECTED_TAIL_MESSAGES), apa pun role-nya.
//   3. Blok kode fenced (```...```) TIDAK PERNAH disentuh — lite hanya
//      bekerja pada segmen di luar fence; dedup/trim melewatkan pesan
//      yang mengandung fence.
//   4. Argumen JSON tool call dan id tool call TIDAK PERNAH disentuh:
//      pesan dengan `tool_calls`/`function_call` dilewatkan utuh, dan
//      isi tool yang parse sebagai JSON dilewatkan utuh (hanya isi tool
//      teks biasa yang boleh di-trim/dedup). Pesan dengan content
//      non-string (array parts) dilewatkan utuh.
//   5. Hanya pesan user/assistant/tool yang LAMA yang disentuh.
//
// DETERMINISME + CACHE PREFIX: semua fungsi di sini murni dan
// deterministik (input sama → output sama, selalu; tanpa waktu/acakan).
// TAPI klaim lama bahwa prefix cache "tidak rusak" itu SALAH: mengubah
// pesan lama mana pun membatalkan cache prefix provider untuk SEMUA
// pesan sesudahnya — cache hanya bertahan sampai pesan pertama yang
// berubah. System prompt + N giliran terakhir memang tidak pernah
// disentuh, tapi itu tidak menyelamatkan cache di belakang pesan lama
// yang dikompres. Kompresi = hemat token dengan harga cache miss dari
// titik perubahan pertama; itu trade-off yang sadar, bukan gratis.
//
// Estimasi token memakai rumus yang sama dengan smartRouting.js
// (chars/4) dan SELALU dilabeli "estimasi" di log — bukan hitungan
// tokenizer provider.
//
// Semua fungsi fail-open: input bukan array / pesan malformed dilewatkan
// apa adanya; error apa pun di pemanggil harus ditangkap dan request
// dilanjutkan tanpa kompresi (lihat hook di src/sse/handlers/chat.js).

import { estimateTokens, liteTextNative } from "./native.js";
import { isTokenSaverBypassed } from "open-sse/config/runtimeConfig.js";

export const CONTEXT_COMPRESSION_MODES = ["lite", "dedup", "trim"];
export const CONTEXT_COMPRESSION_DEFAULT_MODE = "lite";

/** Jumlah pesan terakhir yang tidak pernah disentuh (aturan #2). */
export const PROTECTED_TAIL_MESSAGES = 4;

/** Blok paragraf minimal (karakter) yang boleh di-dedup (aturan dedup). */
export const DEDUP_MIN_BLOCK_CHARS = 200;

/** Isi tool di atas ambang ini boleh di-trim bagian tengahnya. */
export const TRIM_THRESHOLD_CHARS = 4000;
/** Karakter head/tail yang dipertahankan saat trim. */
export const TRIM_HEAD_CHARS = 1500;
export const TRIM_TAIL_CHARS = 1000;

/**
 * Estimasi token dari karakter (~4 karakter/token; sama dengan
 * smartRouting.estimateTokens). Fase D: satu unit bindings di
 * native.js — addon Rust bila ada, fallback JS identik bila tidak.
 */
export { estimateTokens };

/** Mode valid ("lite"|"dedup"|"trim") atau null bila bukan mode. */
export function normalizeCompressionMode(value) {
  return CONTEXT_COMPRESSION_MODES.includes(value) ? value : null;
}

/** Level kumulatif mode: lite=1, dedup=2, trim=3. */
function modeLevel(mode) {
  return { lite: 1, dedup: 2, trim: 3 }[mode] || 0;
}

/**
 * Resolusi setelan efektif kompresi.
 * Precedence (yang paling spesifik menang): per-combo > per-key > global.
 * Nilai "off" di level mana pun mematikan kompresi untuk request itu.
 * Header bypass token-saver ("off") mengalahkan semuanya: kompresi
 * konteks adalah token saver, kontraknya bypass SEMUA.
 * @param {{config?: object|null, comboName?: string|null, comboStrategies?: object|null, keyRules?: object|null, headers?: object|null, tokenSaverBypassed?: boolean|null}} opts
 * @returns {{enabled: boolean, mode: string, source: "combo"|"key"|"global"|"off"|"bypass"}}
 */
export function resolveContextCompression({ config = null, comboName = null, comboStrategies = null, keyRules = null, headers = null, tokenSaverBypassed = null } = {}) {
  const bypassed = tokenSaverBypassed != null
    ? Boolean(tokenSaverBypassed) : isTokenSaverBypassed(headers);
  if (bypassed) return { enabled: false, mode: CONTEXT_COMPRESSION_DEFAULT_MODE, source: "bypass" };
  const comboValue = comboName ? comboStrategies?.[comboName]?.contextCompression : undefined;
  if (comboValue === "off") return { enabled: false, mode: CONTEXT_COMPRESSION_DEFAULT_MODE, source: "off" };
  const comboMode = normalizeCompressionMode(comboValue);
  if (comboMode) return { enabled: true, mode: comboMode, source: "combo" };

  const keyValue = keyRules?.contextCompression;
  if (keyValue === "off") return { enabled: false, mode: CONTEXT_COMPRESSION_DEFAULT_MODE, source: "off" };
  const keyMode = normalizeCompressionMode(keyValue);
  if (keyMode) return { enabled: true, mode: keyMode, source: "key" };

  const enabled = config?.contextCompressionEnabled === true;
  const mode = normalizeCompressionMode(config?.contextCompressionMode) || CONTEXT_COMPRESSION_DEFAULT_MODE;
  return { enabled, mode, source: "global" };
}

/** Apakah pesan ini boleh disentuh (aturan #1, #2, #4). */
function isCompressibleMessage(msg, index, total) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.role === "system" || msg.role === "developer") return false;
  if (!["user", "assistant", "tool"].includes(msg.role)) return false;
  if (typeof msg.content !== "string") return false;
  // N pesan terakhir tidak pernah disentuh.
  if (index >= total - PROTECTED_TAIL_MESSAGES) return false;
  // Pesan dengan tool call (argumen JSON + id) dilewatkan utuh.
  if (msg.tool_calls || msg.function_call) return false;
  return true;
}

/** Pecah teks menjadi segmen {fenced, text} di sekitar blok ``` (aturan #3). */
export function splitFenced(text) {
  const parts = String(text).split(/(```[\s\S]*?(?:```|$))/g);
  return parts.filter((p) => p !== "").map((p) => ({
    fenced: p.startsWith("```"),
    text: p,
  }));
}

function hasFence(text) {
  return text.includes("```");
}

/** Lite pada satu segmen non-fence: rapikan whitespace, kata tidak berubah. */
function liteSegment(text) {
  return text
    .split("\n")
    .map((line) => {
      // Leading whitespace (indentasi) TIDAK PERNAH disentuh — merapikannya
      // merusak indentasi kode/teks terstruktur di luar fence. Hanya spasi
      // ganda di tengah baris yang dirapikan + trailing whitespace dibuang.
      const m = /^[ \t]*/.exec(line);
      const leading = m ? m[0] : "";
      const rest = line
        .slice(leading.length)
        .replace(/[ \t]+$/g, "")
        .replace(/[ \t]{2,}/g, " ");
      return leading + rest;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

/** Lite: hanya segmen di luar fence yang dirapikan. R3: addon Rust
 * bila ada (hasil identik, korpus native-r3), fallback JS di bawah. */
export function liteText(text) {
  const native = liteTextNative(String(text));
  if (native !== null) return native;
  return splitFenced(text)
    .map((seg) => (seg.fenced ? seg.text : liteSegment(seg.text)))
    .join("");
}

/** Ringkasan 1 baris (maks 80 karakter) untuk referensi dedup. */
function oneLineSummary(text) {
  const one = String(text).replace(/\s+/g, " ").trim();
  return one.length > 80 ? `${one.slice(0, 77)}...` : one;
}

/** Apakah teks ini JSON utuh (objek/array) — bila ya, jangan disentuh. */
function isJsonText(text) {
  const t = String(text).trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return false;
  try {
    const v = JSON.parse(t);
    return v !== null && typeof v === "object";
  } catch {
    return false;
  }
}

/**
 * Dedup: paragraf (dipisah baris kosong) ≥ DEDUP_MIN_BLOCK_CHARS yang
 * muncul identik persis ≥2 kali di seluruh pesan yang dikompres —
 * kemunculan pertama dipertahankan, kemunculan berikutnya diganti
 * referensi eksplisit ke pesan pertama. Pesan ber-fence / ber-JSON
 * dilewatkan.
 */
function dedupMessages(messages) {
  const total = messages.length;
  const isOld = (i) => i < total - PROTECTED_TAIL_MESSAGES;
  const firstSeen = new Map(); // paragraf -> { msgIndex, summary }
  // Pass 1: catat kemunculan pertama tiap paragraf besar (urut pesan).
  for (let i = 0; i < messages.length; i++) {
    if (!isOld(i)) continue; // pesan terakhir tidak pernah jadi sumber/target dedup
    const text = messages[i].content;
    if (hasFence(text) || isJsonText(text)) continue;
    for (const para of text.split(/\n{2,}/)) {
      if (para.length >= DEDUP_MIN_BLOCK_CHARS && !firstSeen.has(para)) {
        firstSeen.set(para, { msgIndex: i, summary: oneLineSummary(para.split("\n")[0] || para) });
      }
    }
  }
  const seenCount = new Map();
  let changed = false;
  const out = messages.map((msg, i) => {
    if (!isOld(i)) return msg; // pesan terakhir tidak pernah disentuh
    const text = msg.content;
    if (hasFence(text) || isJsonText(text)) return msg;
    const paras = text.split(/\n{2,}/);
    let touched = false;
    const next = paras.map((para) => {
      if (para.length < DEDUP_MIN_BLOCK_CHARS) return para;
      const first = firstSeen.get(para);
      if (!first) return para;
      const n = (seenCount.get(para) || 0) + 1;
      seenCount.set(para, n);
      if (n === 1) return para; // kemunculan pertama dipertahankan
      touched = true;
      return `[duplikat dari pesan #${first.msgIndex + 1} — ${first.summary}]`;
    });
    if (!touched) return msg;
    changed = true;
    return { ...msg, content: next.join("\n\n") };
  });
  return { messages: out, changed };
}

/** Trim: potong tengah isi tool teks biasa yang sangat panjang. */
function trimMessage(msg) {
  const text = msg.content;
  if (msg.role !== "tool") return msg;
  if (text.length <= TRIM_THRESHOLD_CHARS) return msg;
  if (hasFence(text) || isJsonText(text)) return msg;
  const cut = text.length - TRIM_HEAD_CHARS - TRIM_TAIL_CHARS;
  return {
    ...msg,
    content:
      `${text.slice(0, TRIM_HEAD_CHARS)}\n\n[... ${cut.toLocaleString("en-US")} karakter dipotong ...]\n\n${text.slice(text.length - TRIM_TAIL_CHARS)}`,
  };
}

function totalChars(messages) {
  return messages.reduce((n, m) => n + (typeof m?.content === "string" ? m.content.length : 0), 0);
}

/**
 * Kompres daftar pesan (tidak memutasi input — kembalikan array baru).
 * @param {Array} messages
 * @param {{mode?: string}} opts
 * @returns {{messages: Array, changed: boolean, stats: {mode, charsBefore, charsAfter, savedChars, estTokensBefore, estTokensAfter}}}
 */
export function compressMessages(messages, { mode = CONTEXT_COMPRESSION_DEFAULT_MODE } = {}) {
  const validMode = normalizeCompressionMode(mode) || CONTEXT_COMPRESSION_DEFAULT_MODE;
  const level = modeLevel(validMode);
  const stats = { mode: validMode, charsBefore: 0, charsAfter: 0, savedChars: 0, estTokensBefore: 0, estTokensAfter: 0 };
  if (!Array.isArray(messages)) return { messages, changed: false, stats };
  stats.charsBefore = totalChars(messages);
  stats.estTokensBefore = estimateTokens(stats.charsBefore);
  let changed = false;
  // Lite pada pesan lama yang boleh disentuh; pesan lain disalin apa adanya.
  let out = messages.map((msg, i) => {
    if (!isCompressibleMessage(msg, i, messages.length)) return msg;
    const next = liteText(msg.content);
    if (next !== msg.content) {
      changed = true;
      return { ...msg, content: next };
    }
    return msg;
  });
  if (level >= 2) {
    const r = dedupMessages(out);
    out = r.messages;
    changed = changed || r.changed;
  }
  if (level >= 3) {
    const next = out.map((msg, i) => {
      if (!isCompressibleMessage(msg, i, messages.length)) return msg;
      const t = trimMessage(msg);
      if (t !== msg) {
        changed = true;
        return t;
      }
      return msg;
    });
    out = next;
  }
  stats.charsAfter = totalChars(out);
  stats.estTokensAfter = estimateTokens(stats.charsAfter);
  stats.savedChars = Math.max(0, stats.charsBefore - stats.charsAfter);
  return { messages: out, changed, stats };
}

/**
 * Kompres body chat in-place (seperti masking PII): body.messages diganti
 * dengan hasil kompresi bila berubah. Body tanpa array messages = no-op.
 */
export function compressChatBody(body, { mode = CONTEXT_COMPRESSION_DEFAULT_MODE } = {}) {
  const empty = {
    changed: false,
    stats: { mode: normalizeCompressionMode(mode) || CONTEXT_COMPRESSION_DEFAULT_MODE, charsBefore: 0, charsAfter: 0, savedChars: 0, estTokensBefore: 0, estTokensAfter: 0 },
  };
  if (!body || typeof body !== "object" || !Array.isArray(body.messages)) return empty;
  const res = compressMessages(body.messages, { mode });
  if (res.changed) body.messages = res.messages;
  return res;
}
