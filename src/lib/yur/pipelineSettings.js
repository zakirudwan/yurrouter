// YurRouter — normalisasi config pipeline per combo + fairshare untuk
// settings API dan UI legacy (Routing / API Keys).
//
// Bentuk yang disimpan (sudah ada, dibaca chatPipeline.js):
//   settings.comboStrategies[<namaCombo>].pipeline = {
//     cache:      { enabled, maxTemperature },
//     guardrails: { enabled, mode: "shadow"|"enforce",
//                   inboundSchema, outboundSchema,
//                   outboundTarget: "body"|"content" },
//     rtk:        { enabled, style, maxLines, filters?, categories? },
//     persona:    { enabled, presets, bindings, globalExcludes },
//     gcf:        { enabled },
//     webExecutors: { enabled, accountId: string|null },
//     promptCache:  { enabled },
//   }
//   settings.fairshare = { mode: "shadow"|"enforce",
//                          limitTokensPerWindow: number|null }
//
// Modul ini TIDAK menyalakan apa pun: flag env (featureFlags.js) tetap
// gerbang utama dan default OFF. Config di sini hanya opt-in per combo
// yang berlaku BILA flag servernya dinyalakan operator.
//
// Normalisasi bersifat whitelist + idempoten: PATCH /api/settings dari
// halaman Combo mengirim ulang seluruh comboStrategies, jadi hasil
// normalisasi harus stabil bila dinormalisasi lagi, dan field lain di
// entri combo (fallbackStrategy, contextCompression, dll.) tidak disentuh.

import { parseJsonSchema } from "./guardrails.js";
import { normalizePersonaPreset } from "./persona.js";

// Cerminan STYLE_DIRECTIVES di rtk.js (label saja; teks directive tetap
// milik rtk.js — modul ini tidak mengimpor rtk.js yang membawa JSON filter).
export const RTK_STYLES = Object.freeze([
  "caveman-lite",
  "caveman",
  "caveman-ultra",
  "terse",
  "terse-ultra",
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

// true -> {} (opt-in polos), object -> object, selain itu null (mati/absen).
function asSection(value) {
  if (value === true) return {};
  if (isPlainObject(value)) return value;
  return null;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeMode(value) {
  return value === "enforce" ? "enforce" : "shadow";
}

function normalizeSchema(value, label) {
  if (value === undefined || value === null || value === "") {
    return { schema: null, error: null };
  }
  const parsed = parseJsonSchema(value);
  if (!parsed.ok) {
    return { schema: null, error: `${label} tidak valid: ${parsed.errors.join("; ")}` };
  }
  return { schema: parsed.schema, error: null };
}

/**
 * Normalisasi satu objek pipeline. Mengembalikan { value, error }:
 * value = pipeline bersih (hanya seksi aktif), atau null bila tidak ada
 * seksi aktif (pemanggil membuang kunci pipeline). error = pesan siap
 * tampil bila config ditolak (mis. schema guardrails rusak).
 */
export function normalizePipeline(raw) {
  if (raw === undefined || raw === null) return { value: null, error: null };
  if (!isPlainObject(raw)) return { value: null, error: "pipeline harus object" };
  const out = {};

  const cache = asSection(raw.cache);
  if (cache && cache.enabled !== false) {
    out.cache = {
      enabled: true,
      maxTemperature: clampNumber(cache.maxTemperature, 0, 2, 0),
    };
  }

  const guardrails = asSection(raw.guardrails);
  if (guardrails && guardrails.enabled !== false) {
    const inbound = normalizeSchema(guardrails.inboundSchema, "Schema inbound guardrails");
    if (inbound.error) return { value: null, error: inbound.error };
    const outbound = normalizeSchema(guardrails.outboundSchema, "Schema outbound guardrails");
    if (outbound.error) return { value: null, error: outbound.error };
    out.guardrails = {
      enabled: true,
      mode: normalizeMode(guardrails.mode),
      inboundSchema: inbound.schema,
      outboundSchema: outbound.schema,
      outboundTarget: guardrails.outboundTarget === "content" ? "content" : "body",
    };
  }

  const rtk = asSection(raw.rtk);
  if (rtk && rtk.enabled !== false) {
    out.rtk = {
      enabled: true,
      style: RTK_STYLES.includes(rtk.style) ? rtk.style : null,
      maxLines: Math.trunc(clampNumber(rtk.maxLines, 0, 10000, 0)),
    };
    if (Array.isArray(rtk.filters)) out.rtk.filters = rtk.filters;
    if (Array.isArray(rtk.categories)) out.rtk.categories = rtk.categories;
  }

  const persona = asSection(raw.persona);
  if (persona && persona.enabled !== false) {
    const presets = (Array.isArray(persona.presets) ? persona.presets : [])
      .map(normalizePersonaPreset)
      .filter(Boolean)
      .slice(0, 50);
    out.persona = {
      enabled: true,
      presets,
      bindings: isPlainObject(persona.bindings) ? persona.bindings : {},
      globalExcludes: Array.isArray(persona.globalExcludes) ? persona.globalExcludes : [],
    };
  }

  const gcf = asSection(raw.gcf);
  if (gcf && gcf.enabled !== false) {
    out.gcf = { enabled: true };
  }

  const webExecutors = asSection(raw.webExecutors);
  if (webExecutors && webExecutors.enabled !== false) {
    const accountId = typeof webExecutors.accountId === "string"
      ? webExecutors.accountId.trim().slice(0, 128)
      : "";
    out.webExecutors = { enabled: true, accountId: accountId || null };
  }

  const promptCache = asSection(raw.promptCache);
  if (promptCache && promptCache.enabled !== false) {
    out.promptCache = { enabled: true };
  }

  return { value: Object.keys(out).length > 0 ? out : null, error: null };
}

/**
 * Normalisasi seluruh settings.comboStrategies: hanya subkunci
 * .pipeline tiap entri yang dibersihkan; field lain dipertahankan apa
 * adanya. Entri bukan object dibiarkan (perilaku lama settings API).
 */
export function normalizeComboStrategies(raw) {
  if (!isPlainObject(raw)) {
    return { value: null, error: "comboStrategies harus object" };
  }
  const out = {};
  for (const [name, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry) || !("pipeline" in entry)) {
      out[name] = entry;
      continue;
    }
    const { value, error } = normalizePipeline(entry.pipeline);
    if (error) return { value: null, error: `Combo "${name}": ${error}` };
    const next = { ...entry };
    if (value) next.pipeline = value;
    else delete next.pipeline;
    out[name] = next;
  }
  return { value: out, error: null };
}

/**
 * Normalisasi settings.fairshare. Batas berlaku PER API key (share
 * dihitung per key di fairshare.js); mode/limit-nya global. Kunci tak
 * dikenal dipertahankan supaya ekstensi berikutnya tidak terhapus.
 */
export function normalizeFairshare(raw) {
  if (raw === undefined || raw === null) return { value: null, error: null };
  if (!isPlainObject(raw)) return { value: null, error: "fairshare harus object" };
  const limitRaw = raw.limitTokensPerWindow;
  let limit = null;
  if (limitRaw !== undefined && limitRaw !== null && limitRaw !== "") {
    const n = Number(limitRaw);
    if (!Number.isFinite(n) || n <= 0) {
      return { value: null, error: "limitTokensPerWindow fairshare harus angka positif atau kosong" };
    }
    limit = Math.trunc(n);
  }
  return {
    value: { ...raw, mode: normalizeMode(raw.mode), limitTokensPerWindow: limit },
    error: null,
  };
}

/**
 * Pasang pipeline hasil normalisasi ke peta comboStrategies tanpa
 * menyentuh field lain entri combo itu / combo lain. Pipeline null =
 * buang kunci pipeline; entri yang jadi kosong ikut dibuang.
 */
export function applyPipelineToComboStrategies(strategies, comboName, pipeline) {
  const base = isPlainObject(strategies) ? strategies : {};
  const out = { ...base };
  const entry = isPlainObject(out[comboName]) ? { ...out[comboName] } : {};
  if (pipeline) entry.pipeline = pipeline;
  else delete entry.pipeline;
  if (Object.keys(entry).length === 0) delete out[comboName];
  else out[comboName] = entry;
  return out;
}

// ─── Bentuk form UI ──────────────────────────────────────────────────────
// Form memakai string untuk angka + textarea JSON supaya input setengah
// jadi tidak hilang; konversi ke/dari bentuk simpan murni di sini.

export function pipelineFormFromPipeline(pipeline) {
  const p = isPlainObject(pipeline) ? pipeline : {};
  const cache = asSection(p.cache);
  const guardrails = asSection(p.guardrails);
  const rtk = asSection(p.rtk);
  const persona = asSection(p.persona);
  const gcf = asSection(p.gcf);
  const webExecutors = asSection(p.webExecutors);
  const promptCache = asSection(p.promptCache);
  const jsonText = (v) => (v === null || v === undefined ? "" : JSON.stringify(v, null, 2));
  return {
    cacheEnabled: Boolean(cache && cache.enabled !== false),
    cacheMaxTemperature: String(cache?.maxTemperature ?? 0),
    guardrailsEnabled: Boolean(guardrails && guardrails.enabled !== false),
    guardrailsMode: normalizeMode(guardrails?.mode),
    guardrailsOutboundTarget: guardrails?.outboundTarget === "content" ? "content" : "body",
    guardrailsInboundSchema: jsonText(guardrails?.inboundSchema),
    guardrailsOutboundSchema: jsonText(guardrails?.outboundSchema),
    rtkEnabled: Boolean(rtk && rtk.enabled !== false),
    rtkStyle: RTK_STYLES.includes(rtk?.style) ? rtk.style : "",
    rtkMaxLines: String(rtk?.maxLines ?? 0),
    personaEnabled: Boolean(persona && persona.enabled !== false),
    personaPresets: jsonText(Array.isArray(persona?.presets) ? persona.presets : []),
    // bindings/globalExcludes tidak diedit UI ini; dipertahankan apa adanya.
    personaBindings: isPlainObject(persona?.bindings) ? persona.bindings : {},
    personaGlobalExcludes: Array.isArray(persona?.globalExcludes) ? persona.globalExcludes : [],
    rtkFilters: Array.isArray(rtk?.filters) ? rtk.filters : undefined,
    rtkCategories: Array.isArray(rtk?.categories) ? rtk.categories : undefined,
    gcfEnabled: Boolean(gcf && gcf.enabled !== false),
    webExecutorsEnabled: Boolean(webExecutors && webExecutors.enabled !== false),
    webExecutorsAccountId: typeof webExecutors?.accountId === "string" ? webExecutors.accountId : "",
    promptCacheEnabled: Boolean(promptCache && promptCache.enabled !== false),
  };
}

/** Form -> { value, error } sama seperti normalizePipeline. */
export function pipelineFromForm(form) {
  const f = isPlainObject(form) ? form : {};
  const parseJsonField = (text, label) => {
    const trimmed = String(text || "").trim();
    if (!trimmed) return { value: null, error: null };
    try {
      return { value: JSON.parse(trimmed), error: null };
    } catch (err) {
      return { value: null, error: `${label} bukan JSON valid: ${err.message}` };
    }
  };

  const raw = {};
  if (f.cacheEnabled) {
    raw.cache = { enabled: true, maxTemperature: Number(f.cacheMaxTemperature) };
  }
  if (f.guardrailsEnabled) {
    const inbound = parseJsonField(f.guardrailsInboundSchema, "Schema inbound guardrails");
    if (inbound.error) return { value: null, error: inbound.error };
    const outbound = parseJsonField(f.guardrailsOutboundSchema, "Schema outbound guardrails");
    if (outbound.error) return { value: null, error: outbound.error };
    raw.guardrails = {
      enabled: true,
      mode: f.guardrailsMode,
      outboundTarget: f.guardrailsOutboundTarget,
      inboundSchema: inbound.value,
      outboundSchema: outbound.value,
    };
  }
  if (f.rtkEnabled) {
    raw.rtk = {
      enabled: true,
      style: f.rtkStyle || null,
      maxLines: Number(f.rtkMaxLines),
      filters: f.rtkFilters,
      categories: f.rtkCategories,
    };
  }
  if (f.personaEnabled) {
    const presets = parseJsonField(f.personaPresets, "Preset persona");
    if (presets.error) return { value: null, error: presets.error };
    if (presets.value !== null && !Array.isArray(presets.value)) {
      return { value: null, error: "Preset persona harus array JSON" };
    }
    raw.persona = {
      enabled: true,
      presets: presets.value || [],
      bindings: f.personaBindings,
      globalExcludes: f.personaGlobalExcludes,
    };
  }
  if (f.gcfEnabled) raw.gcf = { enabled: true };
  if (f.webExecutorsEnabled) {
    raw.webExecutors = { enabled: true, accountId: String(f.webExecutorsAccountId || "") };
  }
  if (f.promptCacheEnabled) raw.promptCache = { enabled: true };
  return normalizePipeline(raw);
}
