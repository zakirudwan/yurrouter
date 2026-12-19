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

export const CHAT_SCRIPT_CAPS = Object.freeze({ maxTurns: 20, maxTurnChars: 8000, maxTotalChars: 64000 });
let chatScriptTruncateWarned = false;

/**
 * Normalisasi script chat-script. Role/content tidak sah = [].
 * Preset LAMA melebihi cap (dulu slice diam-diam 20/8000): potong-sekali
 * ke cap + console.warn sekali per proses (tanpa isi script), bukan
 * hilang diam-diam; hasil ternormalisasi yang tersimpan berikutnya
 * sudah di dalam cap. Simpan-baru lewat form ditolak eksplisit
 * (personaSettingsFromForm) — trunkasi hanya jalur migrasi baca.
 */
export function normalizeChatScript(raw) {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const { maxTurns, maxTurnChars, maxTotalChars } = CHAT_SCRIPT_CAPS;
  let truncated = raw.length > maxTurns;
  const turns = [];
  for (const t of raw.slice(0, maxTurns)) {
    // Ketat: hanya user/assistant + content string. Role lain (system/tool)
    // dulu diam-diam jadi "user" dan content object jadi "[object Object]".
    if (!t || typeof t !== "object" || (t.role !== "user" && t.role !== "assistant")) return [];
    if (typeof t.content !== "string") return [];
    const trimmed = t.content.trim();
    if (!trimmed) return [];
    if (trimmed.length > maxTurnChars) truncated = true;
    turns.push({ role: t.role, content: trimmed.slice(0, maxTurnChars) });
  }
  if (turns[0].role !== "user" || turns[turns.length - 1].role !== "assistant") return [];
  for (let i = 1; i < turns.length; i++) if (turns[i].role === turns[i - 1].role) return [];
  // Total >cap: buang pasangan terakhir utuh sampai muat.
  while (turns.length > 2
    && turns.reduce((a, t) => a + t.content.length, 0) > maxTotalChars) {
    turns.splice(-2); truncated = true;
  }
  if (truncated && !chatScriptTruncateWarned) {
    chatScriptTruncateWarned = true;
    console.warn(`[persona] chat-script preset lama melebihi cap (${maxTurns} turn/${maxTurnChars} char per turn/${maxTotalChars} total) — dipotong sekali ke cap; periksa preset di Profile > Persona`);
  }
  return turns;
}

/** Binding hanya dari own property: kunci "__proto__"/"constructor"
 *  tanpa binding nyata tidak boleh membaca Object.prototype (P2-4). */
export function ownBinding(map, key) {
  if (!map || typeof map !== "object" || key == null) return undefined;
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}
export function normalizePersonaPreset(raw) {
  if (!raw || typeof raw !== "object") return null;
  const prompt = String(raw.prompt || "").trim().slice(0,32000);
  const script = normalizeChatScript(raw.script);
  const mode = raw.mode==="chat-script" && script.length ? "chat-script" : "system";
  if (!prompt && mode!=="chat-script") return null;
  const rules = normalizePersonaRules;
  return {
    id: String(raw.id || "default"),
    name: String(raw.name || raw.id || "Default"),
    prompt,
    kind: String(raw.kind || ""),
    keywords: rules(raw.keywords),
    excludes: rules(raw.excludes),
    order: Number(raw.order) || 0,
    position: raw.position==="append" ? "append" : "prepend",
    mode, script,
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
    const binding = ownBinding(bindings, id);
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
export const PERSONA_SCOPES = Object.freeze(["combo", "provider", "model", "apiKey", "global"]);
export const PERSONA_STACK_ORDER = Object.freeze(["global","apiKey","combo","provider","model"]);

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
  keyId = null,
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

  const keys = { combo: comboName, provider: providerId, model: modelId, apiKey: keyId, global: "*" };
  const wanted = new Set(Array.isArray(scopes) ? scopes : PERSONA_SCOPES);
  for (const scope of PERSONA_SCOPES) {
    if (!wanted.has(scope)) continue;
    const key = keys[scope];
    if (!key) continue;
    const binding = ownBinding(bindings?.[scope], key);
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

/**
 * Prompt injection Pro-style (perilaku giienew/9router-pro, MIT; implementasi
 * sendiri): stacking OFF (default) = satu pemenang prioritas tertinggi
 * combo>provider>model>apiKey>global>keyword. Stacking ON = semua lapis
 * global->apiKey->combo->provider->model disisipkan berurutan.
 * Plan {prepend,append,script}; preset operator saja, tanpa teks bawaan.
 */
export function resolvePersonaStack({presets=[],bindings={},globalExcludes=[],comboName=null,providerId=null,modelId=null,keyId=null,stacking=false,chatScriptEnabled=false,scopeEnabled=null,legacyPreset=null}={}) {
  const empty={prepend:[],append:[],script:null,scopes:[]};
  const ids=[comboName,modelId,providerId].filter(Boolean).map(String);
  if(ids.length && anyRuleMatches(normalizePersonaRules(globalExcludes),ids)) return empty;
  const normalized=(Array.isArray(presets)?presets:[]).map(normalizePersonaPreset).filter(Boolean);
  const byId=new Map(normalized.map(p=>[p.id,p]));
  const keys={global:"*",apiKey:keyId,combo:comboName,provider:providerId,model:modelId};
  const picked=[];
  if(!stacking){
    const scopesOn=PERSONA_SCOPES.filter(sc=>scopeEnabled?.[sc]!==false);
    const comboStage=resolveScopedPersona({presets,bindings,globalExcludes,comboName,providerId,modelId,keyId,scopes:scopesOn.filter(x=>x==="combo"),keywordFallback:false});
    if(comboStage.preset) picked.push({preset:comboStage.preset,scope:"combo"});
    else if(!comboStage.decided && legacyPreset && scopeEnabled?.combo!==false){const lp=normalizePersonaPreset(legacyPreset); if(lp) picked.push({preset:lp,scope:"combo"});}
    else if(!comboStage.decided){const r=resolveScopedPersona({presets,bindings,globalExcludes,comboName,providerId,modelId,keyId,scopes:scopesOn.filter(x=>x!=="combo")}); if(r.preset) picked.push({preset:r.preset,scope:r.scope});}
  } else {
    // Binding disabled yang cocok = opt-out eksplisit: mengalahkan semua
    // lapis stacking + legacy + keyword (bukan sekadar scope itu dilewati).
    for(const scope of PERSONA_STACK_ORDER){ if(scopeEnabled?.[scope]===false) continue;
      const key=keys[scope]; if(!key) continue;
      const b=ownBinding(bindings?.[scope],key);
      if(b && typeof b==="object" && !b.enabled) return empty;
    }
    const exclusives=[];
    let comboBindingPresent=false;
    for(const scope of PERSONA_STACK_ORDER){ if(scopeEnabled?.[scope]===false) continue;
      const key=keys[scope]; if(!key) continue;
      const b=ownBinding(bindings?.[scope],key); if(!b||typeof b!=="object"||!b.enabled) continue;
      if(scope==="combo") comboBindingPresent=true;
      const preset=byId.get(b.presetId||"default"); if(!preset) continue;
      if(anyRuleMatches(preset.excludes,ids)) continue;
      if(b.exclusive){exclusives.push({preset,scope});continue;}
      picked.push({preset,scope});
    }
    if(exclusives.length){
      // Exclusive menang sendiri; bila beberapa, prioritas scope tertinggi.
      exclusives.sort((a,b)=>PERSONA_SCOPES.indexOf(a.scope)-PERSONA_SCOPES.indexOf(b.scope));
      picked.length=0; picked.push(exclusives[0]);
    } else {
      // Legacy (preset per combo lama) masuk di posisi combo dalam urutan
      // stack — sesudah global/apiKey, sebelum provider/model — walau
      // lapis lain sudah terisi. Hanya bila tak ada binding combo.
      if(legacyPreset && scopeEnabled?.combo!==false && !comboBindingPresent && !picked.some(x=>x.scope==="combo")){
        const lp=normalizePersonaPreset(legacyPreset);
        if(lp && !anyRuleMatches(lp.excludes,ids)){
          const at=picked.findIndex(x=>PERSONA_STACK_ORDER.indexOf(x.scope)>PERSONA_STACK_ORDER.indexOf("combo"));
          picked.splice(at===-1?picked.length:at,0,{preset:lp,scope:"combo"});
        }
      }
      // Keyword ikut stacking sebagai lapis terakhir (prioritas terendah),
      // kecuali presetnya sudah terpilih lewat binding/legacy.
      if(ids.length){
        const sorted=[...normalized].sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id));
        for(const preset of sorted){
          if(picked.some(x=>x.preset.id===preset.id)) continue;
          if(anyRuleMatches(preset.excludes,ids)) continue;
          if(anyRuleMatches(preset.keywords,ids)){picked.push({preset,scope:"keyword"});break;}
        }
      }
    }
  }
  const plan={prepend:[],append:[],script:null,scopes:[]}; const seenId=new Set(),seenText=new Set(); let total=0;
  for(const {preset,scope} of picked){
    if(seenId.has(preset.id)) continue; seenId.add(preset.id);
    if(preset.mode==="chat-script"){
      if(chatScriptEnabled && !plan.script) {plan.script={presetId:preset.id,scope,turns:preset.script};plan.scopes.push(scope);}
      continue;
    }
    if(!preset.prompt||seenText.has(preset.prompt)) continue;
    if(total+preset.prompt.length>64000) continue;
    seenText.add(preset.prompt); total+=preset.prompt.length;
    plan[preset.position].push({presetId:preset.id,scope,text:preset.prompt}); plan.scopes.push(scope);
  }
  return plan;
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
