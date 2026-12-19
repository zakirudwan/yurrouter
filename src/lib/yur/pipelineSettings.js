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
//   settings.persona = { presets, globalExcludes,
//                        bindings: { combo: {[namaCombo]: {enabled, presetId}},
//                                    provider: {[providerId]: {...}},
//                                    model: {["provider/model"]: {...}} } }
//     (persona scoped per model/provider/combo, prioritas
//      combo > provider > model — lihat resolveScopedPersona di
//      persona.js; diatur dari kartu Persona di Pengaturan/Profile)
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
import {
  CHAT_SCRIPT_CAPS,
  PERSONA_SCOPES,
  normalizeChatScript,
  ownBinding,
  normalizePersonaPreset,
  normalizePersonaRules,
} from "./persona.js";

export { PERSONA_SCOPES };

/** Tulis binding sebagai own property walau kunci "__proto__" (P2-4):
 *  assignment biasa mengubah prototype map, bukan menyimpan binding. */
function setOwnBinding(map, key, value) {
  Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true });
}

// Cerminan STYLE_DIRECTIVES di rtk.js (label saja; teks directive tetap
// milik rtk.js — modul ini tidak mengimpor rtk.js yang membawa JSON filter).
export const RTK_STYLES = Object.freeze([
  "caveman-lite",
  "caveman",
  "caveman-ultra",
  "terse",
  "terse-ultra",
]);

// Cerminan id 55 filter mesin B (rtk.js/rtkFilters.json) + kategori
// ternormalisasi; modul ini tidak mengimpor rtk.js (JSON filter).
// Tes mengunci cerminan ini persis sama dengan katalog hidup.
export const RTK_FILTER_IDS = Object.freeze(["git-status", "git-branch", "git-diff", "build-typescript", "test-vitest", "test-cargo", "test-go", "test-jest", "test-pytest", "build-eslint", "terraform-plan", "tofu-plan", "playwright", "build-webpack", "docker-logs", "npm-audit", "build-vite", "docker-build", "golangci-lint", "mypy", "ruff", "shell-grep", "biome", "shell-find", "prettier", "dotnet", "gradle", "kubectl", "make", "systemctl-status", "aws", "nx", "turbo", "gcloud", "rubocop", "rsync", "pip", "poetry-install", "ssh", "uv-sync", "bundle-install", "curl", "error-stacktrace", "gh", "git-log", "json-output", "wget", "ps", "df", "du", "composer", "npm-install", "docker-ps", "shell-ls", "generic-output"]);
export const RTK_CATEGORIES = Object.freeze(["git", "build", "test", "package", "docker", "system"]);
// Alias kategori mentah dari data filter -> kategori ternormalisasi.
export const RTK_CATEGORY_ALIASES = Object.freeze({ cloud: "docker", infra: "docker", shell: "system", generic: "system" });

/**
 * Normalisasi allowlist filter/kategori RTK: trim + lowercase +
 * alias kategori + dedupe, id tak dikenal = error. Dipakai settings
 * (normalizePipeline) DAN query katalog GET /api/yur/rtk/filters
 * supaya keduanya konsisten persis.
 */
export function normalizeRtkAllowlist(value, label, known, alias = {}) {
  if (value === undefined) return { value: undefined, error: null };
  if (!Array.isArray(value)) return { value: null, error: `${label} RTK harus array` };
  const out = [];
  for (const raw of value) {
    const normalized = String(raw).trim().toLowerCase();
    const id = alias[normalized] || normalized;
    if (!known.includes(id)) {
      return { value: null, error: `${label} RTK tidak dikenal: "${raw}" (lihat GET /api/yur/rtk/filters)` };
    }
    if (!out.includes(id)) out.push(id);
  }
  // [] eksplisit dipertahankan: allowlist kosong = tidak ada filter
  // yang aktif, BUKAN "semua filter".
  return { value: out, error: null };
}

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
  if (rtk) {
    // enabled:false dipertahankan supaya pilihan filter picker tidak
    // hilang saat toggle dimatikan lalu dinyalakan lagi.
    out.rtk = {
      enabled: rtk.enabled !== false,
      style: RTK_STYLES.includes(rtk.style) ? rtk.style : null,
      maxLines: Math.trunc(clampNumber(rtk.maxLines, 0, 10000, 0)),
    };
    const filters = normalizeRtkAllowlist(rtk.filters, "Filter", RTK_FILTER_IDS);
    if (filters.error) return { value: null, error: filters.error };
    if (filters.value !== undefined) out.rtk.filters = filters.value;
    const categories = normalizeRtkAllowlist(rtk.categories, "Kategori", RTK_CATEGORIES, RTK_CATEGORY_ALIASES);
    if (categories.error) return { value: null, error: categories.error };
    if (categories.value !== undefined) out.rtk.categories = categories.value;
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

/** Bentuk kosong settings.persona (default + hasil "hapus semua"). */
export function emptyPersonaSettings() {
  return {
    presets: [],
    bindings: { combo: {}, provider: {}, model: {}, apiKey: {}, global: {} },
    globalExcludes: [], stacking: false, chatScriptEnabled: false, scopeEnabled: {global:true,apiKey:true,combo:true,provider:true,model:true},
  };
}

function normalizePersonaBindings(raw) {
  const bindings = { combo: {}, provider: {}, model: {}, apiKey: {}, global: {} };
  if (!isPlainObject(raw)) return bindings;
  for (const scope of PERSONA_SCOPES) {
    const map = raw[scope];
    if (!isPlainObject(map)) continue;
    for (const [rawKey, rawBinding] of Object.entries(map).slice(0, 200)) {
      const key = String(rawKey || "").trim().slice(0, 256);
      if (!key || !isPlainObject(rawBinding)) continue;
      setOwnBinding(bindings[scope], key, {
        enabled: rawBinding.enabled !== false,
        presetId: String(rawBinding.presetId || "default").trim().slice(0, 128) || "default",
        ...(rawBinding.exclusive ? { exclusive: true } : {}),
      });
    }
  }
  return bindings;
}

/**
 * Normalisasi settings.persona (persona scoped). Whitelist + idempoten
 * seperti normalisasi lain di modul ini: preset tanpa prompt dibuang,
 * id preset duplikat yang pertama menang, binding hanya scope
 * combo/provider/model dengan {enabled, presetId}. Binding yang
 * menunjuk preset tak dikenal DIPERTAHANKAN (preset bisa ditambah
 * belakangan; resolusi memperlakukannya sebagai tidak ada persona).
 * Nilai kosong/null = persona scoped dimatikan (bentuk kosong).
 */
export function normalizePersonaSettings(raw) {
  if (raw === undefined || raw === null) {
    return { value: emptyPersonaSettings(), error: null };
  }
  if (!isPlainObject(raw)) return { value: null, error: "persona harus object" };
  const seen = new Set();
  const presets = (Array.isArray(raw.presets) ? raw.presets : [])
    .map(normalizePersonaPreset)
    .filter((preset) => {
      if (!preset || seen.has(preset.id)) return false;
      seen.add(preset.id);
      return true;
    })
    .slice(0, 50);
  return {
    value: {
      presets,
      bindings: normalizePersonaBindings(raw.bindings),
      globalExcludes: normalizePersonaRules(raw.globalExcludes).slice(0, 100),
      stacking: raw.stacking === true,
      chatScriptEnabled: raw.chatScriptEnabled === true,
      scopeEnabled: Object.fromEntries(PERSONA_SCOPES.map(sc=>[sc, raw.scopeEnabled?.[sc] !== false])),
    },
    error: null,
  };
}

/** Ada binding scoped apa pun? (syarat persona scoped dianggap aktif) */
export function personaSettingsHasBindings(persona) {
  const bindings = persona?.bindings;
  if (!isPlainObject(bindings)) return false;
  return PERSONA_SCOPES.some(
    (scope) => isPlainObject(bindings[scope]) && Object.keys(bindings[scope]).length > 0,
  );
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
  if (f.rtkEnabled || f.rtkFilters !== undefined || f.rtkCategories !== undefined || f.rtkStyle || Number(f.rtkMaxLines) > 0) {
    raw.rtk = {
      enabled: Boolean(f.rtkEnabled),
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

// ─── Bentuk form Persona scoped (kartu Pengaturan legacy + Svelte) ───
// Form memakai baris array supaya UI bisa tambah/hapus baris:
//   { presets: [{id, name, prompt, keywords, excludes, kind, order}],
//     bindings: { combo: [{key, presetId, enabled}], provider: [...],
//                 model: [...] },
//     globalExcludes }
// keywords/excludes/kind/order/globalExcludes tidak diedit UI kartu;
// dipertahankan apa adanya supaya config dari API tidak hilang.

export function personaFormFromSettings(persona) {
  const { value } = normalizePersonaSettings(persona);
  const rows = (scope) => Object.entries(value.bindings[scope])
    .map(([key, binding]) => ({ key, presetId: binding.presetId, enabled: binding.enabled, ...(binding.exclusive ? { exclusive: true } : {}) }));
  return {
    presets: value.presets.map((preset) => ({ ...preset })),
    bindings: { combo: rows("combo"), provider: rows("provider"), model: rows("model"), apiKey: rows("apiKey"), global: rows("global") },
    globalExcludes: value.globalExcludes, stacking: value.stacking, chatScriptEnabled: value.chatScriptEnabled, scopeEnabled: value.scopeEnabled,
  };
}

/**
 * Form -> { value, error } sama seperti normalizePersonaSettings, tapi
 * kesalahan isian manusia ditolak dengan pesan (bukan dibuang diam-diam):
 * preset tanpa prompt, id preset duplikat, binding tanpa kunci, kunci
 * duplikat dalam satu scope, binding ke preset yang tidak ada.
 * Baris yang benar-benar kosong dilewati. Id preset kosong dibuat dari
 * nama (slug) atau "preset-N".
 */
export function personaSettingsFromForm(form) {
  const f = isPlainObject(form) ? form : {};
  const presets = [];
  const seenIds = new Set();
  const presetRows = Array.isArray(f.presets) ? f.presets : [];
  for (let i = 0; i < presetRows.length; i += 1) {
    const row = isPlainObject(presetRows[i]) ? presetRows[i] : {};
    const name = String(row.name || "").trim();
    const prompt = String(row.prompt || "").trim();
    let id = String(row.id || "").trim();
    if (!name && !prompt && !id && !row.script) continue; // baris kosong
    if (row.mode === "chat-script") {
      const script = Array.isArray(row.script) ? row.script : [];
      const oversize = script.length > CHAT_SCRIPT_CAPS.maxTurns
        || script.some(t => typeof t?.content === "string" && t.content.trim().length > CHAT_SCRIPT_CAPS.maxTurnChars)
        || script.reduce((a, t) => a + (typeof t?.content === "string" ? t.content.trim().length : 0), 0) > CHAT_SCRIPT_CAPS.maxTotalChars;
      if (oversize || !normalizeChatScript(row.script).length) {
        return { value: null, error: `Preset persona "${name || id || i + 1}": script harus JSON array bergantian user/assistant, mulai user, berakhir assistant, maks 20 turn, maks 8000 char per turn, maks 64000 char total.` };
      }
    }
    if (!prompt && row.mode !== "chat-script") {
      return { value: null, error: `Preset persona "${name || id || i + 1}" belum ada prompt-nya.` };
    }
    if (!id) {
      id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
        || `preset-${i + 1}`;
    }
    if (seenIds.has(id)) {
      return { value: null, error: `Id preset persona "${id}" dipakai dua kali.` };
    }
    seenIds.add(id);
    presets.push({ ...row, id, name: name || id, prompt });
  }

  const bindings = { combo: {}, provider: {}, model: {}, apiKey: {}, global: {} };
  for (const scope of PERSONA_SCOPES) {
    const rows = Array.isArray(f.bindings?.[scope]) ? f.bindings[scope] : [];
    for (const row of rows) {
      const r = isPlainObject(row) ? row : {};
      const key = String(r.key || "").trim();
      const presetId = String(r.presetId || "").trim();
      if (!key && !presetId) continue; // baris kosong
      if (!key) {
        return { value: null, error: `Binding persona ${scope}: kunci (nama ${scope}) belum diisi.` };
      }
      if (ownBinding(bindings[scope], key)) {
        return { value: null, error: `Binding persona ${scope} "${key}" dipakai dua kali.` };
      }
      if (!seenIds.has(presetId)) {
        return {
          value: null,
          error: `Binding persona ${scope} "${key}" menunjuk preset "${presetId || "(kosong)"}" yang tidak ada.`,
        };
      }
      setOwnBinding(bindings[scope], key, { enabled: r.enabled !== false, presetId, ...(r.exclusive?{exclusive:true}:{}) });
    }
  }

  return normalizePersonaSettings({
    presets,
    bindings,
    globalExcludes: Array.isArray(f.globalExcludes) ? f.globalExcludes : [],
    stacking: f.stacking === true, chatScriptEnabled: f.chatScriptEnabled === true, scopeEnabled: f.scopeEnabled,
  });
}

// ─── Persona inline (gear model / header provider / samping Sunting combo) ───
// Kontrol inline hanya mengubah SATU binding di settings.persona yang
// sudah ada; preset, binding scope lain, dan globalExcludes dipertahankan
// apa adanya. Prioritas resolusi tetap combo > provider > model
// (resolveScopedPersona) — helper ini tidak mengubah urutan itu.

/** Binding persona untuk satu scope+kunci, atau null bila tidak ada. */
export function getPersonaBinding(persona, scope, key) {
  if (!PERSONA_SCOPES.includes(scope)) return null;
  const { value } = normalizePersonaSettings(persona);
  return ownBinding(value.bindings[scope], String(key || "").trim()) || null;
}

/**
 * Pasang/ubah/hapus satu binding persona inline.
 * binding null = hapus binding scope+kunci itu.
 * binding { presetId, enabled } = tempel preset yang sudah ada.
 * newPreset { name, prompt } (opsional, bersama binding) = buat preset
 * baru sekalian lalu tempel; id dibuat dari slug nama dan wajib unik.
 * Mengembalikan { value, error } bentuk settings.persona ternormalisasi.
 */
export function applyPersonaBinding(persona, scope, key, binding, newPreset = null) {
  if (!PERSONA_SCOPES.includes(scope)) {
    return { value: null, error: `Scope persona "${scope}" tidak dikenal.` };
  }
  const bindingKey = String(key || "").trim();
  if (!bindingKey) {
    return { value: null, error: `Kunci binding persona ${scope} kosong.` };
  }
  const { value } = normalizePersonaSettings(persona);
  const presets = [...value.presets];
  const bindings = Object.fromEntries(PERSONA_SCOPES.map(sc=>[sc,{...value.bindings[sc]}]));

  if (binding == null) {
    delete bindings[scope][bindingKey];
    return normalizePersonaSettings({ presets, bindings, globalExcludes: value.globalExcludes, stacking: value.stacking, chatScriptEnabled: value.chatScriptEnabled, scopeEnabled: value.scopeEnabled });
  }

  let presetId = String(binding.presetId || "").trim();
  if (newPreset != null) {
    const name = String(newPreset.name || "").trim();
    const prompt = String(newPreset.prompt || "").trim();
    if (!prompt) return { value: null, error: "Preset persona baru belum ada prompt-nya." };
    presetId = (name || "preset").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
      || "preset";
    if (presets.some((p) => p.id === presetId)) {
      return { value: null, error: `Id preset persona "${presetId}" sudah dipakai — pakai nama lain.` };
    }
    presets.push({ id: presetId, name: name || presetId, prompt });
  }
  if (!presets.some((p) => p.id === presetId)) {
    return { value: null, error: `Preset persona "${presetId || "(kosong)"}" tidak ada.` };
  }
  setOwnBinding(bindings[scope], bindingKey, {
    enabled: binding.enabled !== false, presetId,
    ...((binding.exclusive ?? ownBinding(bindings[scope], bindingKey)?.exclusive) ? { exclusive: true } : {}),
  });
  return normalizePersonaSettings({ presets, bindings, globalExcludes: value.globalExcludes, stacking: value.stacking, chatScriptEnabled: value.chatScriptEnabled, scopeEnabled: value.scopeEnabled });
}
