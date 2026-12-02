// YurRouter Fase 3 (item 19 akhir) — RTK token-saver per-tool + style
// directives, port perilaku dari 9RouterX internal/tokensaver (MIT, lihat
// LICENSE-9ROUTERX). Data 55 filter ada di rtkFilters.json (field `tests`
// dari sumber dibuang; sisanya apa adanya).
//
// STATUS: mesin ini NYATA dan teruji (tests/unit/fase3-rest-rtk.test.js),
// ter-wire Fase 4 lewat chatPipeline.js (flag `rtk` + opt-in per combo;
// saat aktif untuk combo itu, RTK lama open-sse dimatikan per-request
// supaya tidak kompresi ganda). Jalur chat lama memakai
// open-sse/rtk (11 filter JS + caveman, digerbang setting rtkEnabled yang
// default-nya true di settingsRepo). Modul ini digerbang flag `rtk`
// (default OFF) + opt-in per combo; wiring Fase 4 mematikan RTK lama
// per-request saat mesin ini aktif, karena dua mesin kompresi bertumpuk
// = output tool terpotong dua kali.
//
// Guard (sama seperti sumbernya):
//   - Dokumen JSON utuh TIDAK PERNAH di-rewrite filter baris-per-baris.
//   - Pesan tool_calls/function_call tidak disentuh; hanya isi teks hasil
//     tool (role "tool" / blok tool_result) yang boleh dikompres.
//   - Filter bernama-command hanya dipilih lewat command-nya; bila command
//     diketahui dan tak ada filter yang mengklaimnya, teks tidak di-rewrite
//     berdasarkan isi saja (kecuali generic-output).

import { isEnabled } from "./featureFlags.js";
import RAW_FILTERS from "./rtkFilters.json" with { type: "json" };

export function rtkEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("rtk", opts);
}

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const SEVERITY_RE = /(error|failed|failure|exception|traceback|fail|ts\d{4}|✖|fatal|panic|critical)/i;

export function normalizeFilterCategory(cat) {
  switch (String(cat || "").trim().toLowerCase()) {
    case "git": return "git";
    case "build": return "build";
    case "test": return "test";
    case "package": return "package";
    case "docker": case "cloud": case "infra": return "docker";
    default: return "system"; // system/shell/generic/lainnya
  }
}

function compileSafe(pat) {
  if (!pat) return null;
  try { return new RegExp(pat, "im"); } catch { /* pola Go RE2 yang tak valid di JS */ }
  try { return new RegExp(pat); } catch { return null; }
}
const compileList = (pats) => (pats || []).map(compileSafe).filter(Boolean);

let compiled = null;
export function loadRtkFilters() {
  if (compiled) return compiled;
  compiled = RAW_FILTERS.map((raw) => ({
    id: raw.id,
    label: raw.label || raw.id,
    description: raw.description || "",
    rawCategory: raw.category || "",
    category: normalizeFilterCategory(raw.category),
    priority: raw.priority || 0,
    commands: compileList(raw.match?.commands),
    patterns: compileList(raw.match?.patterns),
    includePatterns: compileList(raw.rules?.includePatterns),
    dropPatterns: compileList(raw.rules?.dropPatterns),
    collapsePatterns: compileList(raw.rules?.collapsePatterns),
    matchOutputs: (raw.rules?.matchOutput || [])
      .map((mo) => ({ pattern: compileSafe(mo.pattern), message: mo.message, unless: compileSafe(mo.unless) }))
      .filter((mo) => mo.pattern),
    errorPatterns: compileList(raw.preserve?.errorPatterns),
    summaryPatterns: compileList(raw.preserve?.summaryPatterns),
    stripAnsi: !!raw.rules?.stripAnsi,
    deduplicate: !!raw.rules?.deduplicate,
    maxLines: raw.rules?.maxLines || 0,
    headLines: raw.rules?.headLines || 0,
    tailLines: raw.rules?.tailLines || 0,
    onEmpty: raw.rules?.onEmpty || "",
  })).sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return compiled;
}

export function rtkFilterCatalog(opts = {}) {
  return loadRtkFilters().map((f) => ({
    id: f.id, label: f.label, category: f.category,
    description: f.description, priority: f.priority,
    enabled: isFilterEnabled(f, opts),
  }));
}

function isFilterEnabled(f, opts = {}) {
  if (opts.filters && Object.prototype.hasOwnProperty.call(opts.filters, f.id)) {
    return !!opts.filters[f.id];
  }
  if (opts.categories && Object.prototype.hasOwnProperty.call(opts.categories, f.category)) {
    return !!opts.categories[f.category];
  }
  return true;
}

/** Dokumen JSON utuh? (guard utama — jangan rewrite JSON per baris) */
export function isStructuredJson(text) {
  const t = String(text || "").trim();
  if (!/^[[{][\s\S]*[\]}]$/.test(t)) return false;
  try { JSON.parse(t); return true; } catch { return false; }
}

/** "git -C /repo diff" -> "git diff" (flag global git dibuang). */
export function normalizeCommand(cmd) {
  const c = String(cmd || "").trim();
  if (!c.startsWith("git ")) return c;
  const fields = c.split(/\s+/);
  let i = 1;
  while (i < fields.length && fields[i].startsWith("-")) {
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix"].includes(fields[i])) i += 2;
    else i += 1;
  }
  if (i >= fields.length) return c;
  return "git " + fields.slice(i).join(" ");
}

export function matchRtkFilter(text, command, opts = {}) {
  if (isStructuredJson(text)) return null;
  const filters = loadRtkFilters();
  const cmd = normalizeCommand(command);
  if (cmd) {
    for (const f of filters) {
      if (!isFilterEnabled(f, opts)) continue;
      if (f.commands.some((re) => re.test(cmd))) return f;
    }
  }
  for (const f of filters) {
    if (f.id === "generic-output" || !isFilterEnabled(f, opts)) continue;
    if (cmd && f.commands.length > 0) continue;
    if (f.patterns.some((re) => re.test(text))) return f;
  }
  const generic = filters.find((f) => f.id === "generic-output");
  return generic && isFilterEnabled(generic, opts) ? generic : null;
}

export function deduplicateLines(s) {
  const lines = String(s).split("\n");
  if (lines.length < 2) return { text: s, changed: false };
  const out = [];
  let changed = false;
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    const trimmed = cur.trim();
    let j = i + 1;
    while (j < lines.length && (lines[j] === cur || (trimmed !== "" && lines[j].trim() === trimmed))) j++;
    const count = j - i;
    out.push(cur);
    if (count >= 3) { out.push(`... (repeated ${count - 1} times)`); changed = true; }
    else if (count === 2) out.push(lines[i + 1]);
    i = j;
  }
  return { text: out.join("\n"), changed };
}

function preservedDiagnosticLines(middle, kept, f) {
  const keptSet = new Set(kept);
  return middle.filter((line) =>
    !keptSet.has(line) &&
    (SEVERITY_RE.test(line) ||
      f.errorPatterns.some((re) => re.test(line)) ||
      f.summaryPatterns.some((re) => re.test(line))));
}

export function applyRtkFilter(f, text, maxLinesLimit = 0) {
  const techniques = [f.id];
  let curr = String(text);
  if (f.stripAnsi) curr = curr.replace(ANSI_RE, "");
  for (const mo of f.matchOutputs) {
    if (mo.pattern.test(curr) && !(mo.unless && mo.unless.test(curr))) {
      return { text: mo.message, techniques: [...techniques, `${f.id}:match-output`] };
    }
  }
  const origCount = curr.split("\n").length;
  let lines = curr.split("\n");
  if (f.dropPatterns.length) {
    lines = lines.filter((l) => !f.dropPatterns.some((re) => re.test(l)));
  }
  if (f.includePatterns.length) {
    const kept = lines.filter((l) =>
      f.includePatterns.some((re) => re.test(l)) || SEVERITY_RE.test(l));
    if (kept.length > 0) { lines = kept; techniques.push(`${f.id}:include`); }
  }
  if (f.collapsePatterns.length) {
    const seen = new Set();
    lines = lines.filter((l) => {
      if (!f.collapsePatterns.some((re) => re.test(l))) return true;
      const key = l.trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (f.deduplicate) {
    const d = deduplicateLines(lines.join("\n"));
    if (d.changed) { lines = d.text.split("\n"); techniques.push(`${f.id}:deduplicate`); }
  }
  let effMax = f.maxLines;
  if (effMax <= 0 || (maxLinesLimit > 0 && maxLinesLimit < effMax)) effMax = maxLinesLimit;
  if (effMax > 0 && lines.length > effMax) {
    let headCount = f.headLines > 0 ? f.headLines : Math.floor(effMax / 2);
    let tailCount = f.tailLines > 0 ? f.tailLines : Math.floor(effMax / 2);
    // head/tail filter bisa jauh melebihi batas efektif (generic: 120/60
    // vs maxLines 10) — skalakan proporsional supaya truncasi benar-benar
    // memotong, bukan menyusun ulang semua baris + marker.
    if (headCount + tailCount > effMax) {
      const scale = effMax / (headCount + tailCount);
      headCount = Math.max(1, Math.floor(headCount * scale));
      tailCount = Math.max(0, effMax - headCount);
    }
    if (headCount + tailCount >= lines.length) {
      headCount = Math.floor(lines.length / 2);
      tailCount = lines.length - headCount;
    }
    const head = lines.slice(0, headCount);
    const tail = tailCount > 0 ? lines.slice(lines.length - tailCount) : [];
    const middle = lines.slice(headCount, lines.length - tailCount);
    const preserved = preservedDiagnosticLines(middle, [...head, ...tail], f);
    const dropped = middle.length - preserved.length;
    lines = [...head, `... (${dropped} lines truncated by ${f.id})`, ...preserved, ...tail];
    techniques.push(`${f.id}:truncate`);
  }
  let out = lines.join("\n");
  if (out.trim() === "" && f.onEmpty) out = f.onEmpty;
  if (lines.length < origCount) techniques.push(`${f.id}:filter`);
  return { text: out, techniques };
}

/**
 * Kompres satu output tool. Flag OFF (default) = passthrough utuh.
 * opts: { enabled, command, maxLines, filters:{id:bool}, categories:{cat:bool} }
 */
export function compressToolOutput(text, opts = {}) {
  const input = String(text ?? "");
  const base = { text: input, filterId: null, techniques: [], changed: false, savedChars: 0 };
  if (!rtkEnabled(opts)) return { ...base, reason: "flag-off" };
  if (!input) return { ...base, reason: "empty" };
  if (isStructuredJson(input)) return { ...base, reason: "json-guard" };
  const f = matchRtkFilter(input, opts.command || "", opts);
  if (!f) return { ...base, reason: "no-filter" };
  const { text: out, techniques } = applyRtkFilter(f, input, opts.maxLines || 0);
  // Jangan pernah mengembalikan hasil yang lebih panjang dari aslinya.
  if (out.length >= input.length) return { ...base, filterId: f.id, reason: "no-saving" };
  return {
    text: out, filterId: f.id, techniques,
    changed: out !== input, savedChars: input.length - out.length, reason: "ok",
  };
}

/**
 * Kompres isi hasil tool di daftar pesan (OpenAI role:"tool" string content,
 * Anthropic blok tool_result teks). Pesan tool_calls/function_call dan isi
 * JSON dilewatkan utuh. Mengembalikan salinan; input tidak dimutasi.
 */
export function compressToolMessages(messages, opts = {}) {
  if (!Array.isArray(messages) || !rtkEnabled(opts)) {
    return { messages, changedCount: 0, savedChars: 0 };
  }
  let changedCount = 0;
  let savedChars = 0;
  const out = messages.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    if (msg.tool_calls || msg.function_call) return msg; // guard tool-call
    if (msg.role === "tool" && typeof msg.content === "string") {
      const r = compressToolOutput(msg.content, { ...opts, enabled: true });
      if (!r.changed) return msg;
      changedCount++; savedChars += r.savedChars;
      return { ...msg, content: r.text };
    }
    if (Array.isArray(msg.content)) {
      let touched = false;
      const content = msg.content.map((block) => {
        if (!block || block.type !== "tool_result") return block;
        if (typeof block.content === "string") {
          const r = compressToolOutput(block.content, { ...opts, enabled: true });
          if (!r.changed) return block;
          touched = true; changedCount++; savedChars += r.savedChars;
          return { ...block, content: r.text };
        }
        if (Array.isArray(block.content)) {
          const inner = block.content.map((b) => {
            if (!b || b.type !== "text" || typeof b.text !== "string") return b;
            const r = compressToolOutput(b.text, { ...opts, enabled: true });
            if (!r.changed) return b;
            touched = true; changedCount++; savedChars += r.savedChars;
            return { ...b, text: r.text };
          });
          return { ...block, content: inner };
        }
        return block;
      });
      return touched ? { ...msg, content } : msg;
    }
    return msg;
  });
  return { messages: out, changedCount, savedChars };
}

// ── Style directives ────────────────────────────────────────────────────
// Teks ditulis sendiri (ringkas); konsepnya dari caveman/terse 9RouterX.
// open-sse/rtk/cavemanPrompts.js yang sudah hidup TIDAK diganti modul ini.
export const STYLE_DIRECTIVES = Object.freeze({
  "caveman-lite": "Answer tersely: drop filler and pleasantries, keep full sentences, keep all technical detail exact.",
  "caveman": "Answer like a terse caveman: short fragments, no filler, no pleasantries. Technical substance, code, and numbers stay exact. Drop the style for security warnings and irreversible actions.",
  "caveman-ultra": "Answer in minimal fragments. Abbreviate prose, never code, identifiers, or numbers. No filler at all. Drop the style for security warnings.",
  "terse": "Be terse: lead with the answer, no preamble, no recap, no closing offer. Prefer short sentences and lists over paragraphs.",
  "terse-ultra": "Be extremely terse: answer only, fewest words that stay unambiguous. No preamble, no recap.",
});

const STYLE_MARKER = "[yur-style]";

/** Sisipkan directive gaya ke body OpenAI/Anthropic. Idempoten, flag-gated. */
export function injectStyleDirective(body, style, opts = {}) {
  if (!body || typeof body !== "object" || !rtkEnabled(opts)) return { body, applied: false };
  const directive = STYLE_DIRECTIVES[style];
  if (!directive) return { body, applied: false };
  const text = `${STYLE_MARKER} ${directive}`;
  const clone = { ...body };
  if (typeof clone.system === "string") {
    if (clone.system.includes(STYLE_MARKER)) return { body, applied: false };
    clone.system = `${text}\n\n${clone.system}`;
    return { body: clone, applied: true };
  }
  if (Array.isArray(clone.system)) {
    if (clone.system.some((b) => typeof b?.text === "string" && b.text.includes(STYLE_MARKER))) {
      return { body, applied: false };
    }
    clone.system = [{ type: "text", text }, ...clone.system];
    return { body: clone, applied: true };
  }
  const msgs = Array.isArray(clone.messages) ? clone.messages : [];
  if (msgs.some((m) => typeof m?.content === "string" && m.content.includes(STYLE_MARKER))) {
    return { body, applied: false };
  }
  clone.messages = [{ role: "system", content: text }, ...msgs];
  return { body: clone, applied: true };
}
