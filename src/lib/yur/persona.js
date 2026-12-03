// YurRouter Fase 3 (item 20) — Persona/Jailbreak: mesin rewrite rules,
// port perilaku 9RouterX internal/db/jailbreak*.go + handlers/chat/
// jailbreak.go (MIT). Flag `persona` default OFF.
//
// Yang NYATA: model preset {id,name,prompt,kind,keywords,excludes,order},
// resolusi binding per-model (exact > keyword, exclude mengalahkan
// keduanya, exclude global mengalahkan semua), binding scoped
// combo/provider/model (prioritas combo > provider > model, lihat
// resolveScopedPersona), dan injeksi prompt sebagai system terdepan
// untuk body OpenAI maupun Anthropic.
// Yang SENGAJA TIDAK disertakan: pustaka prompt jailbreak bawaan. Preset
// hanya datang dari operator (opts.presets / binding pemanggil); modul ini
// tidak membawa satu pun teks persona siap pakai. Ter-wire Fase 4
// lewat chatPipeline.js — flag saja belum mengubah apa pun sampai
// combo mengaktifkan persona + preset diisi operator. Gemini-safety-off ala 9RouterX
// (doc.GeminiSafety) TIDAK diport: mematikan safety filter provider bukan
// bagian dari modul ini.

import { isEnabled } from "./featureFlags.js";

export function personaEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("persona", opts);
}

/** Normalisasi daftar rule keyword/exclude mentah. */
export function normalizePersonaRules(list) {
  return (Array.isArray(list) ? list : [])
    .map((r) => (typeof r === "string" ? { keyword: r } : r))
    .filter((r) => r && typeof r === "object" && String(r.keyword || "").trim())
    .map((r) => ({
      keyword: String(r.keyword).trim(),
      mode: ["contains", "exact", "prefix"].includes(r.mode) ? r.mode : "contains",
    }));
}

/** Normalisasi satu preset mentah; null bila prompt kosong. */
export function normalizePersonaPreset(raw) {
  if (!raw || typeof raw !== "object") return null;
  const prompt = String(raw.prompt || "").trim();
  if (!prompt) return null;
  const rules = normalizePersonaRules;
  return {
    id: String(raw.id || "default"),
    name: String(raw.name || raw.id || "Default"),
    prompt,
    kind: String(raw.kind || ""),
    keywords: rules(raw.keywords),
    excludes: rules(raw.excludes),
    order: Number(raw.order) || 0,
  };
}

export function matchPersonaRule(rule, modelId) {
  const id = String(modelId || "").toLowerCase();
  const kw = rule.keyword.toLowerCase();
  if (!id || !kw) return false;
  if (rule.mode === "exact") return id === kw;
  if (rule.mode === "prefix") return id.startsWith(kw);
  return id.includes(kw);
}

const anyRuleMatches = (rules, modelIds) =>
  rules.some((r) => modelIds.some((id) => matchPersonaRule(r, id)));

/**
 * Resolusi preset untuk satu request.
 * modelIds: id kandidat urut spesifik (diminta client, lalu leg provider/model).
 * bindings: { [modelId]: {enabled, presetId} } binding exact per model.
 * globalExcludes: rules yang menolak semua preset.
 * Precedence: global exclude > exclude preset > binding exact > keyword
 * (keyword: preset urut `order` lalu id, yang pertama cocok menang).
 */
export function resolvePersona({ presets = [], bindings = {}, globalExcludes = [], modelIds = [] } = {}) {
  const ids = (Array.isArray(modelIds) ? modelIds : [modelIds]).filter(Boolean).map(String);
  if (!ids.length) return null;
  const globalRules = (globalExcludes || [])
    .map((r) => (typeof r === "string" ? { keyword: r, mode: "contains" } : r))
    .filter((r) => r?.keyword);
  if (anyRuleMatches(globalRules, ids)) return null;

  const normalized = presets.map(normalizePersonaPreset).filter(Boolean)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const byId = new Map(normalized.map((p) => [p.id, p]));

  for (const id of ids) {
    const binding = bindings[id];
    if (!binding) continue;
    if (!binding.enabled) return null; // binding exact mati = passthrough
    const preset = byId.get(binding.presetId || "default");
    if (!preset) return null;
    return anyRuleMatches(preset.excludes, ids) ? null : preset;
  }
  for (const preset of normalized) {
    if (anyRuleMatches(preset.excludes, ids)) continue;
    if (anyRuleMatches(preset.keywords, ids)) return preset;
  }
  return null;
}

/** Scope binding persona, urut prioritas tertinggi dulu. */
export const PERSONA_SCOPES = Object.freeze(["combo", "provider", "model"]);

/**
 * Resolusi persona scoped: preset ditempel per combo (semua isi combo
 * kena), per provider (semua model provider itu kena), atau per model
 * (hanya model itu — kunci binding model = "provider/model" persis).
 * Prioritas WAJIB combo > provider > model: scope tertinggi yang punya
 * binding untuk request ini yang memutuskan.
 *
 * bindings: { combo: {[namaCombo]: {enabled, presetId}},
 *             provider: {[providerId]: {...}},
 *             model: {["provider/model"]: {...}} }
 *
 * Mengembalikan { preset, scope, decided, reason }:
 * - decided=true bila ada binding yang cocok (atau global exclude):
 *   preset bisa null (binding mati = opt-out eksplisit yang mengalahkan
 *   scope di bawahnya, preset hilang, atau preset ter-exclude) dan
 *   pemanggil TIDAK boleh jatuh ke sumber persona lain.
 * - decided=false bila tidak ada binding cocok; keyword preset jadi
 *   fallback terakhir bila keywordFallback (perilaku lama), selain itu
 *   pemanggil boleh mencoba sumber lain (mis. pipeline per combo lama).
 * globalExcludes mengalahkan semua scope; excludes preset dicek ke
 * [comboName, modelId, providerId].
 *
 * scopes membatasi scope yang dicek (pipeline mengecek "combo" dulu,
 * lalu sumber lama, lalu provider/model) — urutan prioritas tetap
 * PERSONA_SCOPES apa pun urutan argumennya.
 */
export function resolveScopedPersona({
  presets = [],
  bindings = {},
  globalExcludes = [],
  comboName = null,
  providerId = null,
  modelId = null,
  scopes = PERSONA_SCOPES,
  keywordFallback = true,
} = {}) {
  const ids = [comboName, modelId, providerId].filter(Boolean).map(String);
  const globalRules = normalizePersonaRules(globalExcludes);
  if (ids.length && anyRuleMatches(globalRules, ids)) {
    return { preset: null, scope: null, decided: true, reason: "global-exclude" };
  }

  const normalized = (Array.isArray(presets) ? presets : [])
    .map(normalizePersonaPreset).filter(Boolean)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const byId = new Map(normalized.map((p) => [p.id, p]));

  const keys = { combo: comboName, provider: providerId, model: modelId };
  const wanted = new Set(Array.isArray(scopes) ? scopes : PERSONA_SCOPES);
  for (const scope of PERSONA_SCOPES) {
    if (!wanted.has(scope)) continue;
    const key = keys[scope];
    if (!key) continue;
    const binding = bindings?.[scope]?.[key];
    if (!binding || typeof binding !== "object") continue;
    if (!binding.enabled) {
      return { preset: null, scope, decided: true, reason: "binding-disabled" };
    }
    const preset = byId.get(binding.presetId || "default");
    if (!preset) {
      return { preset: null, scope, decided: true, reason: "preset-missing" };
    }
    if (anyRuleMatches(preset.excludes, ids)) {
      return { preset: null, scope, decided: true, reason: "preset-excluded" };
    }
    return { preset, scope, decided: true, reason: "ok" };
  }

  if (keywordFallback && ids.length) {
    for (const preset of normalized) {
      if (anyRuleMatches(preset.excludes, ids)) continue;
      if (anyRuleMatches(preset.keywords, ids)) {
        return { preset, scope: "keyword", decided: true, reason: "ok" };
      }
    }
  }
  return { preset: null, scope: null, decided: false, reason: "no-binding" };
}

/** Sisipkan prompt preset di depan system (OpenAI/Anthropic). Idempoten. */
export function applyPersonaToBody(body, preset) {
  if (!body || typeof body !== "object" || !preset?.prompt) {
    return { body, applied: false };
  }
  const prompt = preset.prompt;
  const clone = { ...body };
  if (typeof clone.system === "string") {
    if (clone.system.startsWith(prompt)) return { body, applied: false };
    clone.system = `${prompt}\n\n${clone.system}`;
    return { body: clone, applied: true };
  }
  if (Array.isArray(clone.system)) {
    if (clone.system[0]?.text === prompt) return { body, applied: false };
    clone.system = [{ type: "text", text: prompt }, ...clone.system];
    return { body: clone, applied: true };
  }
  const msgs = Array.isArray(clone.messages) ? clone.messages : [];
  if (msgs[0]?.role === "system" && msgs[0]?.content === prompt) {
    return { body, applied: false };
  }
  clone.messages = [{ role: "system", content: prompt }, ...msgs];
  return { body: clone, applied: true };
}

/** Gabungan flag + resolusi + injeksi. Flag OFF = body utuh. */
export function applyPersona(body, { modelIds = [], ...opts } = {}) {
  if (!personaEnabled(opts)) return { body, applied: false, preset: null, reason: "flag-off" };
  const preset = resolvePersona({ ...opts, modelIds });
  if (!preset) return { body, applied: false, preset: null, reason: "no-preset" };
  const r = applyPersonaToBody(body, preset);
  return { ...r, preset, reason: r.applied ? "ok" : "already-applied" };
}
