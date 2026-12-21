/**
 * Korpus sintetis kompresi U2 — TEST-ONLY.
 *
 * 100% sintetis kosakata tertutup, generator deterministik seeded
 * (mulberry32; precedent seeded RNG tidak ada di repo selain ini —
 * dicek grep mulberry/xorshift/lcg 21 Des 2026, nol hasil di src).
 * Nol baca direktori data/usage/env/file user; nol sumber acak/waktu
 * sistem. Seed sama = korpus identik byte-per-byte.
 *
 * Korpus membuktikan arah saver asli dan menurunkan skenario gate.
 * Ia BUKAN data nyata: verdict dari korpus saja maksimum
 * CONDITIONAL_GO berlabel synthetic (gate U2 menegakkan itu).
 */
import { createHash } from "crypto";
import { compressMessages } from "../../open-sse/rtk/index.js";
import { buildCompressionShadowEvent } from "../../open-sse/rtk/compressionShadow.js";

export const COMPRESSION_CORPUS_SEED = 20261221;
export const CORPUS_RTK_CATEGORIES = Object.freeze([
  "git-diff", "git-status", "git-log", "grep", "find", "ls", "tree",
  "dedup-log", "smart-truncate", "read-numbered", "search-list", "build-output",
]);
export const CORPUS_SPECIAL_CATEGORIES = Object.freeze([
  "is-error-preserved", "noop-small", "json-document", "long-line",
  "unicode", "crlf", "empty",
]);
export const CORPUS_FORMATS = Object.freeze(["openai", "claude", "kiro", "cursor"]);

// Kosakata tertutup: hanya kata sintetis ini yang boleh muncul.
const WORDS = [
  "alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel",
  "india", "juliet", "kilo", "lima", "mike", "november", "oscar", "papa",
  "quebec", "romeo", "sierra", "tango", "uniform", "victor", "whiskey",
  "xray", "yankee", "zulu", "sintetis", "korpus", "modul", "berkas",
  "baris", "catatan", "contoh", "dummy", "sampel", "latihan",
];

export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const next = mulberry32(seed);
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    word: () => WORDS[Math.floor(next() * WORDS.length)],
    words: (n) => Array.from({ length: n }, () => WORDS[Math.floor(next() * WORDS.length)]).join(" "),
    hex: (n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(next() * 16)]).join(""),
  };
}

// Skala per varian: 0 kecil, 1 sedang, 2 besar (target kasar; pita
// ukuran akhir dihitung dari chars nyata teks tool result).
const SCALES = [1, 3, 7];

function genGitDiff(rng, scale) {
  const lines = [];
  const files = 2 + scale * 2;
  for (let f = 0; f < files; f++) {
    lines.push(`diff --git a/src/mod${f}.js b/src/mod${f}.js`);
    lines.push(`index ${rng.hex(7)}..${rng.hex(7)} 100644`);
    lines.push(`--- a/src/mod${f}.js`, `+++ b/src/mod${f}.js`);
    lines.push(`@@ -${rng.int(1, 90)},${10 * scale} +${rng.int(1, 90)},${10 * scale} @@ fungsi${f}`);
    for (let i = 0; i < 12 * scale; i++) {
      lines.push(` konteks ${rng.words(6)} ${i}`);
      lines.push(`-lama ${rng.words(6)} ${i}`);
      lines.push(`+baru ${rng.words(6)} ${i}`);
    }
  }
  return lines.join("\n");
}

function genGitStatus(rng, scale) {
  const lines = ["On branch sintetis-utama", "Changes not staged for commit:"];
  for (let i = 0; i < 25 * scale; i++) lines.push(`\tmodified:   src/mod${i % 40}/berkas${i}.js`);
  lines.push("Untracked files:");
  for (let i = 0; i < 15 * scale; i++) lines.push(`\tsampel/baru${i}.txt`);
  return lines.join("\n");
}

function genGitLog(rng, scale) {
  const lines = [];
  for (let i = 0; i < 18 * scale; i++) {
    lines.push(`commit ${rng.hex(40)}`);
    lines.push(`Author: Sintetis <sintetis@contoh.invalid>`);
    lines.push(`Date:   Mon Dec ${1 + (i % 28)} 10:00:00 2026 +0700`);
    lines.push("", `    ${rng.words(5)} ${i}`, "", `    ${rng.words(12)}`, "");
  }
  return lines.join("\n");
}

function genGrep(rng, scale) {
  const lines = [];
  for (let i = 0; i < 60 * scale; i++) {
    lines.push(`src/mod${i % 3}/berkas.js:${rng.int(1, 900)}:const ${rng.word()}${i} = "${rng.words(4)}";`);
  }
  return lines.join("\n");
}

function genFind(rng, scale) {
  const lines = [];
  for (let i = 0; i < 70 * scale; i++) {
    lines.push(`./src/mod${i % 4}/sub${i % 6}/berkas${i}.js`);
  }
  return lines.join("\n");
}

function genLs(rng, scale) {
  const lines = [`total ${40 * scale}`];
  for (let i = 0; i < 40 * scale; i++) {
    const dir = i % 9 === 0;
    lines.push(`${dir ? "drwxr-xr-x" : "-rw-r--r--"} 1 sintetis grup ${rng.int(100, 90000)} Dec ${1 + (i % 28)} 10:00 ${dir ? `folder${i}` : `berkas${i}.js`}`);
  }
  return lines.join("\n");
}

function genTree(rng, scale) {
  const lines = ["", "src"];
  const n = 45 * scale + 30;
  for (let i = 0; i < n; i++) {
    lines.push(`${i % 5 === 0 ? "├──" : "│   ├──"} mod${i % 8}/berkas${i}.js`);
  }
  lines.push(`└── selesai${rng.int(1, 9)}.js`);
  lines.push("", `${n} directories, ${n * 2} files`, "");
  return lines.join("\n");
}

function genDedupLog(rng, scale) {
  const lines = [];
  for (let i = 0; i < 14 * scale; i++) {
    const line = `INFO ${rng.words(5)} kode${i % 4}`;
    for (let r = 0; r < 6; r++) lines.push(line);
  }
  return lines.join("\n");
}

function genSmartTruncate(rng, scale) {
  const lines = [];
  const n = 270 + scale * 90;
  for (let i = 0; i < n; i++) lines.push(`catatan ${i} ${rng.words(5)}`);
  return lines.join("\n");
}

function genReadNumbered(rng, scale) {
  const lines = [];
  const n = 270 + scale * 90;
  for (let i = 1; i <= n; i++) lines.push(`${String(i).padStart(4)}|const ${rng.word()}${i} = ${i};`);
  return lines.join("\n");
}

function genSearchList(rng, scale) {
  const n = 60 * scale;
  const lines = [`Result of search in 'src' (total ${n} files):`];
  for (let i = 0; i < n; i++) lines.push(`- src/mod${i % 4}/berkas${i}.js`);
  return lines.join("\n");
}

function genBuildOutput(rng, scale) {
  const lines = [];
  for (let i = 0; i < 45 * scale; i++) lines.push(`   Compiling modul-sintetis-${i} v0.1.${i % 9}`);
  for (let i = 0; i < 20 * scale; i++) lines.push(` Downloading paket-sintetis-${i} v1.0.${i % 9}`);
  lines.push("warning: variabel tidak terpakai sintetis");
  lines.push("    Finished dev profile in 3.21s");
  return lines.join("\n");
}

const RTK_GENERATORS = {
  "git-diff": genGitDiff, "git-status": genGitStatus, "git-log": genGitLog,
  grep: genGrep, find: genFind, ls: genLs, tree: genTree,
  "dedup-log": genDedupLog, "smart-truncate": genSmartTruncate,
  "read-numbered": genReadNumbered, "search-list": genSearchList,
  "build-output": genBuildOutput,
};

function genSpecial(rng, category, scale, marker) {
  switch (category) {
    case "is-error-preserved": {
      const lines = [`Error: kegagalan sintetis ${marker}`];
      for (let i = 0; i < 40 * scale; i++) {
        lines.push(`    at fungsi${i} (src/mod${i % 5}.js:${rng.int(1, 400)}:${rng.int(1, 60)}) ${rng.words(3)}`);
      }
      lines.push(`penanda unik ${marker} jangan hilang`);
      return lines.join("\n");
    }
    case "noop-small":
      return `hasil kecil ${rng.words(8)}`;
    case "json-document": {
      const obj = { sintetis: true, items: [] };
      for (let i = 0; i < 30 * scale; i++) obj.items.push({ id: i, nama: rng.word(), nilai: rng.int(1, 999) });
      return JSON.stringify(obj, null, 2);
    }
    case "long-line":
      return `barispanjang ${rng.words(220 * scale)} selesai`;
    case "unicode": {
      const lines = [];
      for (let i = 0; i < 16 * scale; i++) {
        const line = `catatan ünïcödé 日本語 ${rng.word()} ✓ kode${i % 3}`;
        for (let r = 0; r < 5; r++) lines.push(line);
      }
      return lines.join("\n");
    }
    case "crlf": {
      const lines = [];
      for (let i = 0; i < 16 * scale; i++) {
        const line = `INFO crlf ${rng.words(4)} kode${i % 3}`;
        for (let r = 0; r < 5; r++) lines.push(line);
      }
      return lines.join("\r\n");
    }
    case "empty":
      return scale === 1 ? "" : "   \n\n  ";
    default:
      return rng.words(20);
  }
}

function bodyFor(format, text, toolId, isError) {
  if (format === "openai") {
    const toolMsg = { role: "tool", tool_call_id: toolId, content: text };
    if (isError) toolMsg.is_error = true;
    return { messages: [
      { role: "user", content: "tolong periksa sintetis" },
      { role: "assistant", content: null, tool_calls: [
        { id: toolId, type: "function", function: { name: "alat_sintetis", arguments: "{}" } }] },
      toolMsg,
    ] };
  }
  if (format === "kiro") {
    const tr = { toolUseId: toolId, content: [{ text }] };
    if (isError) tr.status = "error";
    return { conversationState: {
      history: [{ userInputMessage: { content: "tolong periksa sintetis",
        userInputMessageContext: { toolResults: [tr] } } }],
      currentMessage: { userInputMessage: { content: "lanjut sintetis" } },
    } };
  }
  // claude + cursor: blok tool_result (cursor RTK jalan pre-translate
  // di produksi; shape yang dikompresi sama).
  const block = { type: "tool_result", tool_use_id: toolId, content: text };
  if (isError) block.is_error = true;
  return { messages: [
    { role: "user", content: "tolong periksa sintetis" },
    { role: "assistant", content: [{ type: "tool_use", id: toolId, name: "alat_sintetis", input: {} }] },
    { role: "user", content: [block] },
  ] };
}

export function extractCaseText(body, format) {
  if (!body || typeof body !== "object") return "";
  if (format === "kiro") {
    return body.conversationState?.history?.[0]?.userInputMessage
      ?.userInputMessageContext?.toolResults?.[0]?.content?.[0]?.text ?? "";
  }
  for (const msg of body.messages || []) {
    if (msg?.role === "tool" && typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg?.content)) {
      for (const block of msg.content) {
        if (block?.type === "tool_result" && typeof block.content === "string") return block.content;
      }
    }
  }
  return "";
}

function sizeBand(chars) {
  if (chars < 2000) return "small";
  if (chars < 9000) return "medium";
  return "large";
}

const SPECIAL_COUNTS = {
  "is-error-preserved": 16, "noop-small": 12, "json-document": 12,
  "long-line": 8, unicode: 8, crlf: 8, empty: 8,
};
const SPECIAL_DIRECTION = {
  "is-error-preserved": "preserve", "noop-small": "noop",
  "json-document": "preserve", "long-line": "preserve",
  unicode: "shrink", crlf: "shrink", empty: "noop",
};

/**
 * 240 kasus: 12 kategori RTK x14 + khusus 72. Format berputar
 * openai/claude/kiro/cursor; skala berputar kecil/sedang/besar.
 */
export function generateCompressionCorpus(opts = {}) {
  const seed = Number.isInteger(opts?.seed) ? opts.seed : COMPRESSION_CORPUS_SEED;
  const rng = makeRng(seed);
  const cases = [];
  let idx = 0;
  const push = (category, text, direction, marker) => {
    const format = CORPUS_FORMATS[idx % CORPUS_FORMATS.length];
    const toolId = `tool-sintetis-${idx}`;
    const isError = category === "is-error-preserved";
    cases.push({
      id: `case-${String(idx).padStart(3, "0")}`,
      category,
      format,
      sizeBand: sizeBand(text.length),
      chars: text.length,
      expect: marker
        ? { direction, preservedMarker: marker }
        : { direction },
      body: bodyFor(format, text, toolId, isError),
    });
    idx++;
  };
  for (const category of CORPUS_RTK_CATEGORIES) {
    for (let i = 0; i < 14; i++) {
      const scale = SCALES[i % SCALES.length];
      push(category, RTK_GENERATORS[category](rng, scale), "shrink");
    }
  }
  for (const category of CORPUS_SPECIAL_CATEGORIES) {
    for (let i = 0; i < SPECIAL_COUNTS[category]; i++) {
      const scale = SCALES[i % SCALES.length];
      const marker = category === "is-error-preserved" ? `MARKER-SINTETIS-${i}` : null;
      push(category, genSpecial(rng, category, scale, marker), SPECIAL_DIRECTION[category], marker);
    }
  }
  return cases;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
    return out;
  }
  return value;
}

export function canonicalCorpusSha256(cases) {
  return createHash("sha256").update(JSON.stringify(canonical(cases))).digest("hex");
}

export function corpusManifest(cases, seed = COMPRESSION_CORPUS_SEED) {
  const byCategory = {};
  const byFormat = {};
  let totalChars = 0;
  for (const c of cases || []) {
    byCategory[c.category] = (byCategory[c.category] || 0) + 1;
    byFormat[c.format] = (byFormat[c.format] || 0) + 1;
    totalChars += c.chars || 0;
  }
  return {
    v: 1,
    seed,
    counts: { total: (cases || []).length, byCategory, byFormat },
    totalChars,
    sha256: canonicalCorpusSha256(cases || []),
  };
}

// Epoch tetap sintetis (bukan waktu sistem): sebaran 48 jam supaya
// skenario clean memenuhi span>=24jam + >=2 hari kalender UTC.
export const CORPUS_BASE_TS = 1766016000000; // 2025-12-18T00:00:00Z tetap

/**
 * Turunkan event shadow + baris usage sintetis dari korpus lewat
 * compressMessages + builder ASLI. promptTokens = finalTokensEst
 * (kalibrasi sempurna sintetis; skenario bias dibuat di tes gate).
 */
export function deriveGateScenario(cases, scenario = "clean") {
  const list = Array.isArray(cases) ? cases : [];
  const events = [];
  const usageRows = [];
  list.forEach((c, i) => {
    const body = JSON.parse(JSON.stringify(c.body));
    const baselineChars = JSON.stringify(body).length;
    compressMessages(body, true);
    const afterRtkChars = JSON.stringify(body).length;
    const requestId = `req-sintetis-${i}`;
    const ts = CORPUS_BASE_TS + Math.floor((i / Math.max(1, list.length - 1)) * 47 * 3600_000);
    const ev = buildCompressionShadowEvent({
      ts,
      requestId: scenario === "keyless" && i < 30 ? null : requestId,
      attemptSeq: 1,
      provider: `prov-sintetis-${i % 3}`,
      model: `model-sintetis-${i % 4}`,
      format: c.format,
      notes: ["rtk_pipeline_pre_dispatch_not_measured", "gcf_pre_dispatch_not_measured",
        "persona_pre_dispatch_not_measured", "rtk_cursor_pre_translate_not_measured"],
      snapshots: { baselineChars, afterRtkChars, afterHeadroomChars: afterRtkChars,
        afterInjectionsChars: afterRtkChars, afterPxpipeChars: afterRtkChars },
      applied: { rtk: true, headroom: false, injections: false, pxpipe: false },
    });
    events.push(ev);
    const skipUsage = (scenario === "keyless" && i < 30)
      || (scenario === "no_usage_flood" && i < 150);
    if (!skipUsage) {
      usageRows.push({
        requestId,
        attemptSeq: scenario === "missing_fallback" && i < 30 ? 2 : 1,
        provider: ev.provider, model: ev.model, format: c.format,
        promptTokens: ev.finalTokensEst,
        timestamp: new Date(ts).toISOString(),
        ts,
      });
    }
  });
  if (scenario === "orphan_burst") {
    for (let i = 0; i < 30; i++) {
      usageRows.push({ requestId: `req-yatim-${i}`, attemptSeq: 1,
        provider: "prov-sintetis-0", model: "model-sintetis-0", format: "openai",
        promptTokens: 100, ts: CORPUS_BASE_TS + i * 1000 });
    }
  }
  if (scenario === "legacy_window") {
    for (let i = 0; i < 30; i++) {
      usageRows.push({ requestId: null, attemptSeq: null,
        provider: "prov-sintetis-0", model: "model-sintetis-0",
        promptTokens: 100, ts: CORPUS_BASE_TS + i * 1000 });
    }
  }
  if (scenario === "duplicate") {
    for (let i = 0; i < 30; i++) events.push({ ...events[i] });
  }
  return { events, usageRows };
}

/**
 * Sesi multi-turn sintetis untuk replay dedup L4: tool result yang
 * sama terkirim ulang di turn berikutnya (riwayat). Sesi kontrol
 * negatif: semua teks unik, dedup tidak boleh menghemat apa pun.
 * Sesi is_error berulang: tidak boleh di-dedup (trace dipertahankan).
 */
export function buildCorpusSessions(cases) {
  const shrink = (cases || []).filter((c) => c.expect?.direction === "shrink" && c.chars >= 1500);
  const sessions = [];
  for (let s = 0; s < 60; s++) {
    const a = shrink[s % shrink.length];
    const b = shrink[(s + 37) % shrink.length];
    const textA = extractCaseText(a.body, a.format);
    const textB = extractCaseText(b.body, b.format);
    sessions.push({
      id: `session-sintetis-${s}`,
      negativeControl: false,
      turns: [
        { kind: "user", text: `pertanyaan sintetis sesi ${s}` },
        { kind: "tool_use", id: `tu-${s}-a`, text: "alat_sintetis" },
        { kind: "tool_result", id: `tu-${s}-a`, text: textA },
        { kind: "assistant", text: `jawaban sintetis ${s} alpha` },
        { kind: "user", text: `lanjutan sintetis sesi ${s}` },
        { kind: "tool_use", id: `tu-${s}-b`, text: "alat_sintetis" },
        { kind: "tool_result", id: `tu-${s}-b`, text: textB },
        { kind: "assistant", text: `jawaban sintetis ${s} bravo` },
        // Riwayat terkirim ulang: tool result A muncul lagi persis.
        { kind: "tool_use", id: `tu-${s}-a2`, text: "alat_sintetis" },
        { kind: "tool_result", id: `tu-${s}-a2`, text: textA },
        { kind: "assistant", text: `jawaban sintetis ${s} charlie` },
      ],
    });
  }
  for (let s = 0; s < 12; s++) {
    const turns = [{ kind: "user", text: `kontrol negatif sintetis ${s}` }];
    for (let t = 0; t < 4; t++) {
      const c = shrink[(s * 4 + t) % shrink.length];
      turns.push({ kind: "tool_use", id: `tu-neg-${s}-${t}`, text: "alat_sintetis" });
      turns.push({ kind: "tool_result", id: `tu-neg-${s}-${t}`,
        text: `${extractCaseText(c.body, c.format)}\nunik-kontrol-${s}-${t}` });
      turns.push({ kind: "assistant", text: `jawaban kontrol ${s} ${t}` });
    }
    sessions.push({ id: `session-kontrol-${s}`, negativeControl: true, turns });
  }
  return sessions;
}
