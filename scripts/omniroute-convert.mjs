#!/usr/bin/env node
/**
 * omniroute-convert.mjs — Port OmniRoute provider registry → 9Router registry format.
 *
 * Fase 3 YurRouter (Fitur 1 plan v3.8). READ-ONLY wrt the OmniRoute checkout;
 * writes generated registry files under open-sse/providers/registry/, regenerates
 * open-sse/providers/registry/index.js, and writes scripts/omniroute-report.json.
 *
 * Usage:
 *   node scripts/omniroute-convert.mjs --dry-run   # report only, write nothing
 *   node scripts/omniroute-convert.mjs             # write files + report
 *
 * Sources (read-only):
 *   - <goal>/hidden_files/omniroute-ref/open-sse/config/providers/registry/<provider>/index.ts
 *       transport: id, alias, format, baseUrl, authType, models[] (+ capability
 *       flags supportsReasoning/supportsVision/supportsAudio/supportsVideo),
 *       passthroughModels, modelsUrl, anonymousApiKey.
 *   - <goal>/hidden_files/omniroute-ref/open-sse/config/providers/shared.ts
 *       CHAT_OPENAI_COMPAT_MODELS.* shared model lists.
 *   - <goal>/hidden_files/omniroute-ref/src/shared/constants/providers/<category>/*.ts
 *       display data: name, icon, color, textIcon, website, apiHint.
 *
 * Labels (YurRouter `yur` field, per model — see docs in the generated files):
 *   - capabilities: plan vocabulary [chat, thinking, vision, image, video, tts,
 *     coding]. Vendor flags first (supportsReasoning/supportsVision/...), tight
 *     name patterns only where the vendor declares nothing. PROVISIONAL until
 *     the Fase 6 capability scan verifies them live; the dashboard (Fase 7) can
 *     correct them per model.
 *   - power 1-10: from 9Router pricing.js (getPricingForModel, $/1M tokens)
 *     when a price is known (powerSource "price"), else a documented
 *     family-tier heuristic (powerSource "heuristic"), else 5 ("unknown").
 *     Free-tier (price 0) models use the heuristic with powerSource "price-free".
 *
 * Portability rules (every skip is recorded in the report with a reason):
 *   - id already in the 9Router registry → skip (existing provider keeps working).
 *   - format outside {openai, claude, gemini, openai-responses} → skip (needs a
 *     custom executor that Fase 3 does not port).
 *   - authType oauth → skip (needs an OAuth flow; Fase 3 ports API-key providers).
 *   - id ends with "-web", or baseUrl is not http(s) → skip (web-session / CLI /
 *     local providers, not API endpoints).
 *   - format openai + baseUrl not ending in /chat/completions (or /v1, /api/v1
 *     roots where /chat/completions is appended) → skip (endpoint shape unknown).
 *   - format claude + baseUrl not ending in /messages (or /v1 root) → skip.
 *   - format gemini + baseUrl not the generativelanguage models root → skip.
 *   - no models AND no modelsUrl AND no passthroughModels → skip (dead entry).
 *   - authType "optional" ports as a normal apikey provider, EXCEPT pollinations
 *     (OmniRoute documents keyless free models, verified live 2026-07-20) which
 *     ports as category "free" + noAuth so it works without a key.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DRY = process.argv.includes("--dry-run");

const OMNI_REF = resolve(
  process.env.HOME,
  "workspace/goals/own-router-on-altare-vps/hidden_files/omniroute-ref"
);
const OMNI_REGISTRY = join(OMNI_REF, "open-sse/config/providers/registry");
const OMNI_SHARED = join(OMNI_REF, "open-sse/config/providers/shared.ts");
const OMNI_DISPLAY_DIR = join(OMNI_REF, "src/shared/constants/providers");
const REGISTRY_DIR = join(ROOT, "open-sse/providers/registry");
const REPORT_PATH = join(ROOT, "scripts/omniroute-report.json");

const SNAPSHOT_DATE = "2026-12-01";

// ── small parsing helpers ──────────────────────────────────────────────────
// Brace-aware scan: returns the substring from the opening brace at `start`
// to its matching close (strings skipped so braces inside "..." don't count).
// Strip // and /* */ comments, respecting string/template literals
// (URLs contain "//" — a naive strip would corrupt them).
function stripComments(src) {
  let out = "", quote = null, esc = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && src[i + 1] === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i++; continue; }
    if (c === '"' || c === "'" || c === "`") quote = c;
    out += c;
  }
  return out;
}
function braceBlock(src, start) {
  let depth = 0, i = start, quote = null, esc = false;
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}
function bracketBlock(src, start) {
  let depth = 0, i = start, quote = null, esc = false;
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "[") depth++;
    else if (c === "]") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}
// Split a [...] / {...} body into top-level comma-separated items.
function splitTopLevel(body) {
  const items = [];
  let depth = 0, quote = null, esc = false, cur = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && body[i + 1] === "/") { while (i < body.length && body[i] !== "\n") i++; continue; }
    if (c === "/" && body[i + 1] === "*") { i += 2; while (i < body.length && !(body[i] === "*" && body[i + 1] === "/")) i++; i++; continue; }
    if (c === '"' || c === "'" || c === "`") { quote = c; cur += c; continue; }
    if (c === "{" || c === "[") depth++;
    if (c === "}" || c === "]") depth--;
    if (c === "," && depth === 0) { if (cur.trim()) items.push(cur); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) items.push(cur);
  return items;
}
const strField = (src, key) => {
  const m = src.match(new RegExp(`\\b${key}:\\s*"([^"]*)"`));
  return m ? m[1] : null;
};
// Top-level-only string field: the FIRST `key: "..."` at brace depth 0.
// (strField above matches inside nested blocks too — e.g. `format: "claude"`
// inside `alternateFormats: [{...}]` shadows a builder file's default openai
// format. Only `format` needs this; other fields are top-level in practice.)
function topLevelStrField(src, key) {
  const re = new RegExp(`\\b${key}:\\s*"([^"]*)"`, "g");
  let m;
  while ((m = re.exec(src)) !== null) {
    let depth = 0, quote = null, esc = false;
    for (let i = 0; i < m.index; i++) {
      const c = src[i];
      if (quote) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
      if (c === "{") depth++;
      else if (c === "}") depth--;
    }
    if (depth === 0) return m[1];
  }
  return null;
}
// Resolve a string const by name: plain "..." / '...' / `...` literal, or a
// template literal `${OTHER}/suffix` whose refs resolve recursively (same file
// first, then one import hop). Cycle-safe, depth-capped. Returns null when the
// value cannot be reduced to a static string (e.g. function calls).
function resolveConstString(name, srcText, file, seen = new Set(), depth = 0) {
  // Cycle guard is keyed by file+name: the same const name legitimately
  // recurs across an import chain (shared.ts re-exports MARITALK_DEFAULT_BASE_URL).
  if (!name || seen.has(`${file}::${name}`) || depth > 3) return null;
  seen.add(`${file}::${name}`);
  const defM = srcText.match(
    new RegExp(`const\\s+${name}\\s*(?::[^=]+)?=\\s*(?:"([^"]*)"|'([^']*)'|\`([^\`]*)\`)`)
  );
  if (defM) {
    const raw = defM[1] ?? defM[2] ?? defM[3] ?? "";
    if (!raw.includes("${")) return raw;
    let out = raw, ok = true;
    for (const rm of raw.matchAll(/\$\{([A-Za-z0-9_]+)\}/g)) {
      const sub = resolveConstString(rm[1], srcText, file, seen, depth + 1);
      if (sub === null) { ok = false; break; }
      out = out.replace(rm[0], sub);
    }
    return ok && !out.includes("${") ? out : null;
  }
  // Imported const: follow the import one level and resolve in that file.
  const imp = srcText.match(
    new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"([^"]+)"`)
  );
  if (imp && file) {
    const target = resolve(dirname(file), imp[1] + (imp[1].endsWith(".ts") ? "" : ".ts"));
    if (existsSync(target)) {
      return resolveConstString(name, stripComments(readFileSync(target, "utf8")), target, seen, depth + 1);
    }
  }
  return null;
}
const boolField = (src, key) => new RegExp(`\\b${key}:\\s*true\\b`).test(src);
const numField = (src, key) => {
  const m = src.match(new RegExp(`\\b${key}:\\s*([0-9][0-9_]*)`));
  return m ? Number(m[1].replace(/_/g, "")) : null;
};
function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === "index.ts") out.push(p);
  }
  return out;
}

// ── 9Router side: existing ids/aliases + pricing + name derivation ───────
const require = createRequire(import.meta.url);
const registryIndex = await import(join(ROOT, "open-sse/providers/registry/index.js"));
const EXISTING = registryIndex.default;
const existingIds = new Set(EXISTING.map((e) => e.id));
const existingAliases = new Set([
  ...EXISTING.flatMap((e) => [e.alias || e.id, e.uiAlias || e.id, ...(e.aliases || [])]),
  ...existingIds, // an alias must not collide with an existing provider id either
]);
const { getPricingForModel } = await import(join(ROOT, "open-sse/providers/pricing.js"));
const { deriveModelName } = await import(join(ROOT, "open-sse/providers/models/namePatterns.js"));

// ── OmniRoute shared model lists ───────────────────────────────────────────
const sharedSrc = readFileSync(OMNI_SHARED, "utf8");
const sharedModels = {}; // key -> [modelId, ...]
{
  const m = sharedSrc.match(/export const CHAT_OPENAI_COMPAT_MODELS[^=]*=\s*\{/);
  if (m) {
    const block = braceBlock(sharedSrc, sharedSrc.indexOf("{", m.index));
    for (const item of splitTopLevel(block.slice(1, -1))) {
      const km = item.match(/^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_$-]+))\s*:\s*(buildModels\(\s*\[|\[)/);
      if (!km) continue;
      const key = km[1] || km[2] || km[3];
      const arrStart = item.indexOf("[", item.indexOf(":"));
      const arr = bracketBlock(item, arrStart);
      if (!arr) continue;
      // Values are either buildModels(["id", ...]) or a raw array of model
      // objects (possibly with ...buildModels([...]) spreads inside).
      sharedModels[key] = parseModelListText(arr.slice(1, -1), sharedSrc);
    }
  }
}

// ── OmniRoute display data ─────────────────────────────────────────────────
// Ikon upstream yang BUKAN nama Material Symbols valid (tampil sebagai teks
// mentah di dashboard) -> pengganti valid terdekat, sudah ada di subset font.
// Tanpa peta ini, regenerasi mengembalikan ikon invalid ke registry.
const ICON_FIXUPS = {
  openference: "hub",
  unorouter: "router",
  vector_polygon: "diamond",
  server: "dns",
};
const displayById = {}; // provider id -> {name, icon, color, textIcon, website, apiKeyUrl, hasFree}
{
  const files = [];
  (function w(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) w(p);
      else if (e.name.endsWith(".ts")) files.push(p);
    }
  })(OMNI_DISPLAY_DIR);
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    // Entries look like:  key: { id: "...", name: "...", ... },
    for (const m of src.matchAll(/\bid:\s*"([^"]+)"/g)) {
      const id = m[1];
      if (displayById[id]) continue;
      // find enclosing object: scan back to the nearest "key: {" start
      let open = -1;
      for (let i = m.index; i >= 0; i--) {
        if (src[i] === "{") { open = i; break; }
        if (src[i] === "}" || src[i] === ";") break;
      }
      if (open < 0) continue;
      const block = braceBlock(src, open);
      if (!block) continue;
      const name = strField(block, "name");
      if (!name) continue;
      const apiHint = strField(block, "apiHint") || "";
      const urlInHint = apiHint.match(/https?:\/\/[^\s)"']+/);
      displayById[id] = {
        name,
        icon: ICON_FIXUPS[strField(block, "icon")] || strField(block, "icon") || "router",
        color: strField(block, "color") || "#6366F1",
        textIcon: strField(block, "textIcon") || id.slice(0, 2).toUpperCase(),
        website: strField(block, "website") || null,
        apiKeyUrl: urlInHint ? urlInHint[0].replace(/[.,)]$/, "") : null,
        hasFree: boolField(block, "hasFree"),
      };
    }
  }
}

// ── label derivation ───────────────────────────────────────────────────────
const THINKING_NAME = /(reasoner|reasoning|thinking|-r1([.-]|$)|^o[134]([.-]|$)|deepseek-reasoner)/i;
const VISION_NAME = /(vision|[-_]vl([-_.]|$)|multimodal|llava|qwen\d?-vl|internvl)/i;
const VIDEO_NAME = /(video|veo|sora|seedance|kling|runway)/i;
const AUDIO_OUT_NAME = /(audio|tts|voice|speech)/i;
const CODING_NAME = /(^|[-_/])(code|coder|coding|codex|devstral|codestral|starcode)([-_./]|$)|deepseek-coder|qwen.*-coder|copilot|aider/i;
const IMAGE_OUT_NAME = /^(gpt-image|imagen|dall-e|flux|stable-diffusion)/i;

function capabilitiesFor(model) {
  const id = model.id;
  const caps = ["chat"];
  if (model.supportsReasoning || model.alwaysReasons || THINKING_NAME.test(id)) caps.push("thinking");
  if (model.supportsVision || VISION_NAME.test(id)) caps.push("vision");
  if (IMAGE_OUT_NAME.test(id)) caps.push("image");
  if (model.supportsVideo || VIDEO_NAME.test(id)) caps.push("video");
  if (model.supportsAudio && AUDIO_OUT_NAME.test(id)) caps.push("tts");
  if (CODING_NAME.test(id)) caps.push("coding");
  return caps;
}

const TIER_9 = /(opus|fable|gpt-5\.4|gemini-4|claude-opus|[-_.]max([-_.]|$)|ultra|supermax)/i;
const TIER_8 = /(sonnet|gpt-5([.-]|$)|gemini-3-pro|deepseek-v4-pro|glm-5|kimi-k3|qwen.*[-.]max|120b|235b|405b)/i;
const TIER_7 = /(gemini-2\.5-pro|gemini-pro|deepseek-v4|glm-4|qwen.*(32b|70b|72b)|llama.*70b|mistral-large|[-_.]pro([-_.]|$))/i;
const TIER_6 = /(flash(?!-lite)|air|[-_.]plus([-_.]|$)|medium|27b|32b)/i;
const TIER_4 = /(^|[-_.])(mini|lite|nano|small)([-_.]|$)|[79]b|8b|13b|14b/i;
const TIER_3 = /(^|[-_.])(tiny|micro|pico)([-_.]|$)|[124]b|3b/i;
function tierPower(id, caps) {
  // Order matters: small-tier tokens (mini/lite/...) are checked before the
  // big-tier patterns so "gpt-5-mini" / "gemini-flash-lite" don't inherit a
  // flagship score from their family name. Token-aware patterns avoid
  // substring false positives ("max" in "minimax", "mini" in "gemini").
  if (TIER_9.test(id)) return 9;
  if (TIER_4.test(id)) return 4;
  if (TIER_3.test(id)) return 3;
  if (TIER_8.test(id)) return 8;
  if (TIER_7.test(id)) return 7;
  if (TIER_6.test(id)) return 6;
  return 5;
}
function powerFor(providerId, model, caps) {
  let pricing = null;
  try { pricing = getPricingForModel(providerId, model.id) || null; } catch { pricing = null; }
  const hasPrice = pricing && (pricing.input > 0 || pricing.output > 0);
  const isFree = pricing && pricing.input === 0 && pricing.output === 0;
  const thinkBonus = caps.includes("thinking") ? 1 : 0;
  if (hasPrice) {
    const blended = pricing.input + pricing.output;
    let base = blended <= 0.6 ? 3 : blended <= 1.5 ? 4 : blended <= 4 ? 5
      : blended <= 8 ? 6 : blended <= 15 ? 7 : blended <= 30 ? 8 : blended <= 60 ? 9 : 10;
    return {
      power: Math.min(10, base + thinkBonus),
      powerSource: "price",
      priceIn: pricing.input, priceOut: pricing.output,
    };
  }
  const tier = tierPower(model.id, caps);
  if (isFree) {
    return { power: tier, powerSource: "price-free", priceIn: 0, priceOut: 0 };
  }
  return { power: tier, powerSource: tier === 5 ? "unknown" : "heuristic" };
}

// ── parse one OmniRoute registry file ──────────────────────────────────────
// Two-phase local-const resolution (cycle-safe): first collect the raw array
// text of every `const NAME = [...]` in the file, then resolve on demand.
const _localArrayTextsCache = new Map();
function localArrayTexts(src) {
  if (_localArrayTextsCache.has(src)) return _localArrayTextsCache.get(src);
  const out = {};
  for (const m of src.matchAll(/const\s+([A-Za-z0-9_]+)\s*(?::[^=]+)?=\s*(?:buildModels\()?(\[)/g)) {
    const arr = bracketBlock(src, m.index + m[0].length - 1);
    if (arr) out[m[1]] = arr.slice(1, -1);
  }
  _localArrayTextsCache.set(src, out);
  return out;
}
function resolveLocalModels(src, name, seen = new Set()) {
  if (!src || seen.has(name)) return [];
  const texts = localArrayTexts(src);
  if (!(name in texts)) return null;
  seen.add(name);
  return parseModelListText(texts[name], src, seen);
}
function parseModelListText(inner, fullSrc, seen = new Set()) {
  const models = [];
  for (const item of splitTopLevel(inner)) {
    const t = item.trim();
    if (!t) continue;
    if (t.startsWith("{")) {
      const m = parseModelObject(braceBlock(t, 0) || t);
      if (m) models.push(m);
    } else if (t.startsWith('"') || t.startsWith("'")) {
      const id = t.slice(1, -1);
      if (id) models.push({ id, name: null });
    } else if (t.startsWith("...")) {
      const ref = t.slice(3).trim();
      if (ref.startsWith("buildModels(")) {
        const ai = ref.indexOf("[");
        const arr = ai >= 0 ? bracketBlock(ref, ai) : null;
        if (arr) for (const idm of arr.matchAll(/"([^"]+)"/g)) models.push({ id: idm[1], name: null });
      } else if (fullSrc) {
        const resolved = resolveLocalModels(fullSrc, ref.split(".")[0], seen);
        if (resolved) models.push(...resolved);
      }
    }
  }
  return models;
}
function parseModelObject(text) {
  const id = strField(text, "id");
  if (!id) return null;
  return {
    id,
    name: strField(text, "name") || null,
    supportsReasoning: boolField(text, "supportsReasoning"),
    alwaysReasons: boolField(text, "alwaysReasons"),
    supportsVision: boolField(text, "supportsVision"),
    supportsAudio: boolField(text, "supportsAudio"),
    supportsVideo: boolField(text, "supportsVideo"),
    toolCalling: boolField(text, "toolCalling"),
    contextLength: numField(text, "contextLength"),
    maxOutputTokens: numField(text, "maxOutputTokens"),
  };
}
function parseEntryFields(inner, srcText, file) {
  const entry = {
    id: strField(inner, "id"),
    alias: strField(inner, "alias"),
    // Top-level only: a `format:` inside `alternateFormats: [{...}]` must not
    // shadow the entry's default format (hcnsec/helixmind: default openai,
    // alternate claude — the old strField read "claude" and the entry was
    // skipped as claude-base-url-not-messages).
    format: topLevelStrField(inner, "format"),
    baseUrl: strField(inner, "baseUrl"),
    modelsUrl: strField(inner, "modelsUrl"),
    authType: strField(inner, "authType"),
    authHeader: strField(inner, "authHeader"),
    passthroughModels: boolField(inner, "passthroughModels"),
    anonymousApiKey: strField(inner, "anonymousApiKey"),
    defaultContextLength: numField(inner, "defaultContextLength"),
    models: [],
    modelsUnresolved: false,
    inner,
  };
  // baseUrl/modelsUrl may be a template literal (`${API_ROOT}/chat/completions`)
  // or a const reference (baseUrl: SOME_URL) — resolve through same-file and
  // imported string consts (atlascloud, poe, maritalk, kimi-coding-apikey).
  for (const key of ["baseUrl", "modelsUrl"]) {
    if (!entry[key]) {
      const tmplM = inner.match(new RegExp(`\\b${key}:\\s*\`([^\`]*)\``));
      if (tmplM) {
        const raw = tmplM[1];
        let out = raw, ok = true;
        for (const rm of raw.matchAll(/\$\{([A-Za-z0-9_]+)\}/g)) {
          const sub = resolveConstString(rm[1], srcText, file);
          if (sub === null) { ok = false; break; }
          out = out.replace(rm[0], sub);
        }
        if (ok && !out.includes("${")) entry[key] = out;
      }
      if (!entry[key]) {
        const refM = inner.match(new RegExp(`\\b${key}:\\s*([A-Za-z0-9_]+)`));
        if (refM) {
          const resolved = resolveConstString(refM[1], srcText, file);
          if (resolved !== null) entry[key] = resolved;
        }
      }
    }
  }
  // models: [...] | CHAT_OPENAI_COMPAT_MODELS.key | LOCAL_CONST[.map(...)] | []
  const mi = inner.search(/\bmodels:\s*/);
  if (mi >= 0) {
    const after = inner.slice(mi);
    const arrIdx = after.indexOf("[");
    const refM = after.match(/^\s*models:\s*([A-Za-z0-9_.]+)/);
    if (arrIdx >= 0 && (refM === null || arrIdx < after.indexOf(refM[1]))) {
      const arr = bracketBlock(after, arrIdx);
      entry.models = parseModelListText(arr.slice(1, -1), srcText);
    } else if (refM) {
      const ref = refM[1];
      const bracketM = after.match(/^\s*models:\s*CHAT_OPENAI_COMPAT_MODELS\[["']([^"']+)["']\]/);
      if (bracketM) {
        entry.models = (sharedModels[bracketM[1]] || []).map((m) => ({ ...m }));
        if (!sharedModels[bracketM[1]]) entry.modelsUnresolved = true;
      } else if (ref.startsWith("CHAT_OPENAI_COMPAT_MODELS.")) {
        const key = ref.slice("CHAT_OPENAI_COMPAT_MODELS.".length);
        entry.models = (sharedModels[key] || []).map((m) => ({ ...m }));
        if (!sharedModels[key]) entry.modelsUnresolved = true;
      } else {
        const base = ref.split(".")[0];
        let resolved = resolveLocalModels(srcText, base);
        if (resolved === null && file) resolved = resolveImportedModels(base, srcText, file);
        if (ref.includes(".map(")) {
          // Narrow handler: the map must preserve ids (id: model.id) and only
          // set literal flags / copy boolean fields (supportsVision: model.vision
          // === true). Anything else → unresolved.
          const mapBody = after.slice(after.indexOf(".map("));
          const baseModels = resolved || [];
          entry.models = applyMapBody(baseModels, mapBody);
          if (entry.models === null) entry.modelsUnresolved = true;
        } else if (resolved) entry.models = resolved;
        else entry.modelsUnresolved = true;
      }
    } else {
      entry.modelsUnresolved = true;
    }
  }
  return entry;
}
// Resolve a top-level `...SHARED` spread: first a const object defined in the
// SAME file (kimi-coding's ...KIMI_CODING_SHARED), else follow the import to
// its file and parse the named const's object (one level; the shared object is
// a partial RegistryEntry whose fields the entry's own fields override).
function resolveSpread(name, cleanSrc, file) {
  const same = cleanSrc.match(new RegExp(`(?:export\\s+)?const\\s+${name}\\s*(?::[^=]+)?=\\s*\\{`));
  if (same) {
    const bi = cleanSrc.indexOf("{", same.index);
    const block = braceBlock(cleanSrc, bi);
    if (block) return parseEntryFields(block.slice(1, -1), cleanSrc, file);
  }
  const imp = cleanSrc.match(new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"([^"]+)"`));
  if (!imp) return null;
  const target = resolve(dirname(file), imp[1] + (imp[1].endsWith(".ts") ? "" : ".ts"));
  if (!existsSync(target)) return null;
  const tsrc = stripComments(readFileSync(target, "utf8"));
  const m = tsrc.match(new RegExp(`(?:export\\s+)?const\\s+${name}\\s*(?::[^=]+)?=\\s*\\{`));
  if (!m) return null;
  const bi = tsrc.indexOf("{", m.index);
  const block = braceBlock(tsrc, bi);
  if (!block) return null;
  return parseEntryFields(block.slice(1, -1), tsrc, target);
}
// Resolve `models: NAME` where NAME is imported from another file.
function resolveImportedModels(name, cleanSrc, file) {
  const imp = cleanSrc.match(new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"([^"]+)"`));
  if (!imp) return null;
  const target = resolve(dirname(file), imp[1] + (imp[1].endsWith(".ts") ? "" : ".ts"));
  if (!existsSync(target)) return null;
  const tsrc = stripComments(readFileSync(target, "utf8"));
  const texts = localArrayTexts(tsrc);
  if (!(name in texts)) return null;
  return parseModelListText(texts[name], tsrc);
}
// Apply a simple `.map((m) => ({ id: m.id, name: m.name, <flags> }))` over a
// resolved base list. Returns null when the map transforms ids or does
// anything beyond literal flags / boolean-field copies.
function applyMapBody(baseModels, mapBody) {
  // ids must be preserved verbatim (id: model.id); anything else → unsupported
  const idAssigns = [...mapBody.matchAll(/\bid:\s*([^\n,}]+)/g)].map((m) => m[1].trim());
  if (!idAssigns.length || idAssigns.some((a) => a !== "model.id")) return null;
  const FIELD_MAP = { vision: "supportsVision", thinking: "supportsReasoning", audio: "supportsAudio", video: "supportsVideo" };
  return baseModels.map((m) => {
    const out = { ...m };
    for (const [flag, re] of [
      ["toolCalling", /toolCalling:\s*(true|false)/],
      ["supportsReasoning", /supportsReasoning:\s*(true|false)/],
      ["supportsVision", /supportsVision:\s*(true|false)/],
      ["supportsAudio", /supportsAudio:\s*(true|false)/],
      ["supportsVideo", /supportsVideo:\s*(true|false)/],
    ]) {
      const lm = mapBody.match(re);
      if (lm) out[flag] = lm[1] === "true";
    }
    for (const [field, flag] of Object.entries(FIELD_MAP)) {
      const fm = mapBody.match(new RegExp(`${flag}:\\s*model\\.${field}\\s*===\\s*true`));
      if (fm) out[flag] = m[field] === true;
    }
    // base lists may carry vision/thinking under their own names
    if (out.supportsVision === undefined && m.vision !== undefined) out.supportsVision = m.vision === true;
    if (out.supportsReasoning === undefined && m.thinking !== undefined) out.supportsReasoning = m.thinking === true;
    return out;
  });
}
function parseRegistryFile(file) {
  const src = readFileSync(file, "utf8");
  const clean = stripComments(src);
  const isBuilderFile = /buildOpenAiCompatibleRegistryEntry\s*\(/.test(clean);
  const starts = [];
  for (const m of clean.matchAll(/buildOpenAiCompatibleRegistryEntry\s*\(|export const [A-Za-z0-9_]+(?::\s*RegistryEntry)?\s*=\s*\{/g)) {
    starts.push(m.index);
  }
  for (const st of starts) {
    const braceIdx = clean.indexOf("{", st);
    if (braceIdx < 0) continue;
    const block = braceBlock(clean, braceIdx);
    if (!block) continue;
    const bag = parseEntryFields(block.slice(1, -1), clean, file);
    if (!bag.id) continue;
    if (isBuilderFile && !bag.format) bag.format = "openai";
    if (isBuilderFile && !bag.authType) bag.authType = "apikey";
    if (isBuilderFile && !bag.authHeader) bag.authHeader = "bearer";
    // Top-level spread (e.g. ...KIMI_CODING_SHARED): base fields fill gaps.
    const spreadM = bag.inner.match(/\.\.\.([A-Za-z0-9_]+)/);
    if (spreadM) {
      const base = resolveSpread(spreadM[1], clean, file);
      if (base) {
        for (const k of ["format", "baseUrl", "modelsUrl", "authType", "authHeader", "alias"]) {
          if (!bag[k] && base[k]) bag[k] = base[k];
        }
        if (!bag.passthroughModels && base.passthroughModels) bag.passthroughModels = true;
        if (!bag.models.length && !bag.modelsUnresolved && base.models?.length) bag.models = base.models;
        if (bag.modelsUnresolved && base.models?.length) { bag.models = base.models; bag.modelsUnresolved = false; }
      }
    }
    bag.file = file.replace(OMNI_REGISTRY + "/", "");
    delete bag.inner;
    return bag;
  }
  return { error: "no-registry-entry" };
}

// ── convert ────────────────────────────────────────────────────────────────
const omniCommit = (() => {
  try {
    const { execSync } = require("node:child_process");
    return execSync("git -C " + OMNI_REF + " rev-parse HEAD", { encoding: "utf8" }).trim();
  } catch { return "unknown"; }
})();

const files = walk(OMNI_REGISTRY);
const report = {
  source: { repo: "https://github.com/cheaper-inference/OmniRoute", commit: omniCommit, snapshotDate: SNAPSHOT_DATE },
  counts: { omniRegistryFiles: files.length },
  added: [], skipped: [], collisions: [],
};
const seenIds = new Set();
for (const file of files.sort()) {
  const e = parseRegistryFile(file);
  if (e.error) { report.skipped.push({ id: null, file: file.replace(OMNI_REGISTRY + "/", ""), reason: e.error }); continue; }
  if (seenIds.has(e.id)) { report.collisions.push({ id: e.id, file: e.file, reason: "duplicate-id-in-omniroute" }); continue; }
  seenIds.add(e.id);
  const skip = (reason) => report.skipped.push({ id: e.id, file: e.file, reason });
  // Re-runnable: a provider this script generated before is regenerated in
  // place (labels refreshed); a hand-written 9Router provider is never touched.
  const generatedPath = join(REGISTRY_DIR, `${e.id}.js`);
  const isRegenerated = existingIds.has(e.id)
    && existsSync(generatedPath)
    && readFileSync(generatedPath, "utf8").includes("Generated by scripts/omniroute-convert.mjs");
  if (existingIds.has(e.id) && !isRegenerated) { skip("already-in-9router"); continue; }
  if (!e.format || !["openai", "claude", "gemini", "openai-responses"].includes(e.format)) { skip("format-needs-custom-executor:" + (e.format || "unknown")); continue; }
  if (e.authType === "oauth") { skip("oauth-flow-not-ported"); continue; }
  if (e.id.endsWith("-web")) { skip("web-session-provider"); continue; }
  if (!e.baseUrl || !/^https?:\/\//.test(e.baseUrl)) { skip("no-http-base-url"); continue; }
  // endpoint shape per format
  let baseUrl = e.baseUrl;
  if (e.format === "openai") {
    if (baseUrl.endsWith("/chat/completions")) { /* as-is */ }
    else if (/\/v1$/.test(baseUrl) || /\/api\/v1$/.test(baseUrl)) baseUrl += "/chat/completions";
    else { skip("openai-base-url-not-chat-completions:" + baseUrl); continue; }
  } else if (e.format === "claude") {
    if (baseUrl.endsWith("/messages")) { /* as-is */ }
    else if (/\/v1$/.test(baseUrl)) baseUrl += "/messages";
    else { skip("claude-base-url-not-messages:" + baseUrl); continue; }
  } else if (e.format === "gemini") {
    if (!/generativelanguage\.googleapis\.com\/v1beta\/models$/.test(baseUrl)) { skip("gemini-base-url-unexpected:" + baseUrl); continue; }
  }
  if (e.models.length === 0 && !e.modelsUrl && !e.passthroughModels) { skip("no-models-and-no-live-catalog"); continue; }
  if (e.modelsUnresolved) { skip("models-reference-unresolved"); continue; }

  // alias: omni alias if free in BOTH namespaces (alias + id), else the id
  // itself if free; if both are taken the provider already exists under
  // another id (e.g. OmniRoute "qianfan" == 9Router "baidu" alias "qianfan")
  // and must be skipped, never shadowed.
  let alias = null;
  if (isRegenerated) {
    // A regenerated entry keeps the alias its generated file already has.
    const old = readFileSync(generatedPath, "utf8").match(/^\s*alias:\s*"([^"]+)"/m);
    alias = old ? old[1] : e.id;
  } else if (e.alias && !existingAliases.has(e.alias)) alias = e.alias;
  else if (!existingAliases.has(e.id)) alias = e.id;
  if (!alias) { skip("alias-collision-already-present"); continue; }
  existingAliases.add(alias);

  const isPollinations = e.id === "pollinations";
  const noAuth = isPollinations; // only verified-keyless provider ports as noAuth
  const category = noAuth ? "free" : "apikey";
  const disp = displayById[e.id];
  const display = disp ? {
    name: disp.name, icon: disp.icon, color: disp.color, textIcon: disp.textIcon,
    website: disp.website,
    ...(disp.apiKeyUrl ? { notice: { apiKeyUrl: disp.apiKeyUrl } } : {}),
  } : {
    name: e.id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    icon: "router", color: "#6366F1",
    textIcon: e.id.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase() || "OR",
    website: null,
  };
  if (disp?.hasFree && !noAuth) { /* hasFree shown by dashboard via display; keep flag on entry */ }

  const models = e.models.map((m) => {
    const caps = capabilitiesFor(m);
    const { power, powerSource, priceIn, priceOut } = powerFor(e.id, m, caps);
    const yur = { capabilities: caps, power, powerSource };
    if (priceIn !== undefined) yur.priceIn = priceIn;
    if (priceOut !== undefined) yur.priceOut = priceOut;
    return { id: m.id, name: m.name || deriveModelName(m.id), yur };
  });

  report.added.push({
    id: e.id, alias, file: e.file, baseUrl, format: e.format, category,
    noAuth, models: models.length, passthroughModels: e.passthroughModels,
    modelsUrl: e.modelsUrl || null, displaySource: disp ? "omniroute" : "generated",
    ...(isRegenerated ? { regenerated: true } : {}),
  });

  if (DRY) continue;
  const header = `// Generated by scripts/omniroute-convert.mjs — DO NOT HAND-EDIT.\n` +
    `// Source: OmniRoute ${omniCommit.slice(0, 12)} (snapshot ${SNAPSHOT_DATE}), ${e.file}.\n` +
    `// License: MIT (OmniRoute). Per-model \`yur\` labels (capabilities/power) are\n` +
    `// YurRouter additions: provisional, owner-correctable from the dashboard.\n` +
    (e.anonymousApiKey
      ? `// NOTE: OmniRoute documents anonymous key "${e.anonymousApiKey}" for this provider;\n// YurRouter has no anonymous-key field — paste it as the API key when connecting.\n`
      : "") +
    (isPollinations
      ? `// NOTE: keyless free models verified live by OmniRoute 2026-07-20; premium\n// models need a key from https://enter.pollinations.ai — ported as noAuth.\n`
      : "");
  const body = null; // (registry source is built manually below for stable key order)
  void body;
  const modelsSrc = models.map((m) => {
    const yurSrc = `{ capabilities: ${JSON.stringify(m.yur.capabilities)}, power: ${m.yur.power}, powerSource: ${JSON.stringify(m.yur.powerSource)}` +
      (m.yur.priceIn !== undefined ? `, priceIn: ${m.yur.priceIn}, priceOut: ${m.yur.priceOut}` : "") + ` }`;
    return `    { id: ${JSON.stringify(m.id)}, name: ${JSON.stringify(m.name)}, yur: ${yurSrc} },`;
  }).join("\n");
  const displaySrc = `    name: ${JSON.stringify(display.name)},\n` +
    `    icon: ${JSON.stringify(display.icon)},\n` +
    `    color: ${JSON.stringify(display.color)},\n` +
    `    textIcon: ${JSON.stringify(display.textIcon)},` +
    (display.website ? `\n    website: ${JSON.stringify(display.website)},` : "") +
    (display.notice ? `\n    notice: { apiKeyUrl: ${JSON.stringify(display.notice.apiKeyUrl)} },` : "");
  const out = `${header}export default {\n` +
    `  id: ${JSON.stringify(e.id)},\n` +
    `  alias: ${JSON.stringify(alias)},\n` +
    `  display: {\n${displaySrc}\n  },\n` +
    `  category: ${JSON.stringify(category)},\n` +
    (noAuth ? `  noAuth: true,\n` : "") +
    (disp?.hasFree ? `  hasFree: true,\n` : "") +
    `  transport: {\n    baseUrl: ${JSON.stringify(baseUrl)},` +
    (e.format !== "openai" ? `\n    format: ${JSON.stringify(e.format)},` : "") +
    (noAuth ? `\n    noAuth: true,` : "") +
    `\n  },\n` +
    (e.modelsUrl ? `  modelsFetcher: { url: ${JSON.stringify(e.modelsUrl)}, type: "openai" },\n` : "") +
    (e.passthroughModels ? `  passthroughModels: true,\n` : "") +
    `  models: [\n${modelsSrc}\n  ],\n` +
    `  origin: "omniroute",\n` +
    `};\n`;
  writeFileSync(join(REGISTRY_DIR, `${e.id}.js`), out);
}

report.counts.addedProviders = report.added.length; // providers this snapshot yields (new + regenerated)
report.counts.newProviders = report.added.filter((p) => !p.regenerated).length;
report.counts.regeneratedProviders = report.added.filter((p) => p.regenerated).length;
report.counts.addedModels = report.added.reduce((a, p) => a + p.models, 0);
report.counts.newModels = report.added.filter((p) => !p.regenerated).reduce((a, p) => a + p.models, 0);
report.counts.regeneratedModels = report.added.filter((p) => p.regenerated).reduce((a, p) => a + p.models, 0);
report.counts.skippedProviders = report.skipped.length;
report.counts.collisionProviders = report.collisions.length;
report.counts.skipReasons = {};
for (const s of report.skipped) {
  const k = s.reason.split(":")[0];
  report.counts.skipReasons[k] = (report.counts.skipReasons[k] || 0) + 1;
}
report.powerFormula = "price: getPricingForModel $/1M (input+output) bands <=0.6→3, <=1.5→4, <=4→5, <=8→6, <=15→7, <=30→8, <=60→9, else 10; +1 if thinking (cap 10). price-free: tier heuristic, priceIn/Out 0. heuristic/unknown: tier keywords 9 opus/fable/max/ultra, 8 sonnet/gpt-5/gemini-3-pro/deepseek-v4-pro/glm-5/kimi-k3/120b+, 7 gemini-2.5-pro/deepseek-v4/glm-4/70b/pro, 6 flash/air/plus, 4 mini/lite/nano/small/7-14b, 3 tiny/micro/1-4b, else 5.";
report.capabilityRules = "chat always; thinking from supportsReasoning/alwaysReasons or reasoner/reasoning/thinking/-r1/o1-o4 names; vision from supportsVision or vision/-vl/multimodal names; image from gpt-image/imagen/dall-e/flux names; video from supportsVideo or veo/sora/seedance names; tts from supportsAudio + audio/tts/voice/speech names; coding from code/coder/coding/codex/devstral/codestral names. Labels are PROVISIONAL until the Fase 6 capability scan verifies them live.";

if (!DRY) {
  // ── regenerate registry/index.js (preserve existing order/comments) ──
  const indexPath = join(REGISTRY_DIR, "index.js");
  const indexSrc = readFileSync(indexPath, "utf8");
  const importLines = indexSrc.split("\n").filter((l) => l.startsWith("import p"));
  const usedNums = importLines.map((l) => Number(l.match(/import p(\d+z?)/)[1].replace("z", ""))).filter(Number.isFinite);
  let next = (usedNums.length ? Math.max(...usedNums) : 0) + 1;
  // keep p68z-style gaps: new imports use plain numbers from 200 up
  next = Math.max(next, 200);
  const addedSorted = [...report.added].filter((p) => !p.regenerated).sort((a, b) => a.id.localeCompare(b.id));
  const newImports = addedSorted.map((p) => {
    const v = `p${next++}`;
    p._var = v;
    return `import ${v} from "./${p.id}.js";`;
  });
  const arrayStart = indexSrc.indexOf("export default [");
  const arrayEnd = indexSrc.indexOf("];", arrayStart);
  const arrayBody = indexSrc.slice(arrayStart, arrayEnd);
  const entryLines = arrayBody.split("\n").filter((l) => /^\s*p\d+z?,?\s*$/.test(l) || /^\s*\/\/.*$/.test(l));
  const lastEntry = entryLines.filter((l) => /^\s*p\d+z?,?\s*$/.test(l)).pop();
  const newEntries = addedSorted.map((p) => `  ${p._var},`);
  const newIndex = indexSrc.slice(0, arrayStart)
    + `export default [\n`
    + entryLines.map((l) => (l.endsWith(",") || l.trim().startsWith("//") ? l : l + ",")).join("\n")
    + "\n" + newEntries.join("\n") + "\n"
    + indexSrc.slice(arrayEnd);
  // insert imports before "export default [" — after the last existing import line
  const lines = newIndex.split("\n");
  const lastImportIdx = lines.reduce((acc, l, i) => (l.startsWith("import p") ? i : acc), -1);
  lines.splice(lastImportIdx + 1, 0, ...newImports);
  writeFileSync(indexPath, lines.join("\n"));
  report.counts.registryIndexNewImports = newImports.length;
  for (const p of report.added) delete p._var;
}

if (!DRY) writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report.counts, null, 2));
console.log(DRY ? "DRY RUN — nothing written." : `Wrote ${report.added.length} registry files (${report.counts.regeneratedProviders} regenerated) + report → ${REPORT_PATH}`);
