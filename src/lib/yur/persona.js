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
/** Alasan dropped tertutup (tepat 13) — observabilitas aditif lokal. */
export const PERSONA_DROPPED_REASONS = Object.freeze([
  "global-exclude", "scope-disabled", "binding-disabled", "preset-missing",
  "preset-invalid", "preset-excluded", "exclusive-suppressed", "superseded",
  "duplicate-preset", "duplicate-text", "chat-script-disabled",
  "chat-script-slot-taken", "total-cap-exceeded",
]);
const DROPPED_CAP = 20;
const sanitizePresetId = (id) => {
  if (id == null) return null;
  const clean = String(id).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 128);
  return clean || null;
};
const partOf = (preset) => (preset.mode === "chat-script" ? "script" : preset.position);

/**
 * Agregasi entri dropped identik (count), urutan deterministik stabil
 * (scope urutan stack, keyword terakhir; lalu source, presetId, reason,
 * tiebreak part prepend<append<script, byScope urutan stack, byPresetId),
 * cap 20 entri; droppedTotal = total kandidat sebelum cap.
 * Entri privacy-safe: hanya {presetId,scope,source,reason,count,part?,
 * byScope?,byPresetId?} — nol prompt/script/name/keywords/excludes/
 * binding-key/keyId/hash.
 */
function finalizeDropped(candidates) {
  const scopeRank = (s) => {
    const i = PERSONA_STACK_ORDER.indexOf(s);
    return i === -1 ? PERSONA_STACK_ORDER.length : i;
  };
  const sourceRank = { binding: 0, legacy: 1, keyword: 2 };
  const byKey = new Map();
  let total = 0;
  for (const c of candidates) {
    if (!c.reason) continue;
    total += 1;
    const entry = {
      presetId: c.presetId, scope: c.scope, source: c.source,
      reason: c.reason, count: 1,
    };
    if (c.part) entry.part = c.part;
    if (c.byScope) entry.byScope = c.byScope;
    if (c.byPresetId) entry.byPresetId = c.byPresetId;
    const key = JSON.stringify(entry);
    const existing = byKey.get(key);
    if (existing) existing.count += 1;
    else byKey.set(key, entry);
  }
  const partRank = { prepend: 0, append: 1, script: 2 };
  const aggregated = [...byKey.values()].sort((a, b) =>
    scopeRank(a.scope) - scopeRank(b.scope)
    || (sourceRank[a.source] ?? 9) - (sourceRank[b.source] ?? 9)
    || String(a.presetId ?? "").localeCompare(String(b.presetId ?? ""))
    || a.reason.localeCompare(b.reason)
    || (partRank[a.part] ?? 3) - (partRank[b.part] ?? 3)
    || (a.byScope ? scopeRank(a.byScope) : PERSONA_STACK_ORDER.length + 1)
      - (b.byScope ? scopeRank(b.byScope) : PERSONA_STACK_ORDER.length + 1)
    || String(a.byPresetId ?? "").localeCompare(String(b.byPresetId ?? "")));
  return {
    dropped: aggregated.slice(0, DROPPED_CAP),
    droppedTotal: total,
    droppedTruncated: aggregated.length > DROPPED_CAP,
  };
}

/**
 * Preview murni privacy-safe dari plan: applied hanya
 * {presetId,scope,chars,scriptTurns} tanpa teks; dropped di-whitelist
 * ulang (plan buatan tangan pun tidak bisa menyelundupkan teks).
 * Belum ada permukaan API/UI preview — builder + tes saja, tanpa
 * endpoint tanpa auth.
 */
export function buildPersonaPreview(plan) {
  // Enum tertutup: scope/source/byScope di luar daftar = null/omit,
  // tidak pernah di-echo (plan buatan tangan tidak bisa menyelundupkan
  // teks lewat field enum).
  const scopeOrNull = (v) => ([...PERSONA_SCOPES, "keyword"].includes(v) ? v : null);
  const sourceOrNull = (v) => (["binding", "legacy", "keyword"].includes(v) ? v : null);
  const applied = [];
  for (const x of [...(plan?.prepend || []), ...(plan?.append || [])]) {
    applied.push({
      presetId: sanitizePresetId(x?.presetId),
      scope: scopeOrNull(x?.scope),
      chars: typeof x?.text === "string" ? x.text.length : 0,
      scriptTurns: 0,
    });
  }
  if (plan?.script) {
    const turns = Array.isArray(plan.script.turns) ? plan.script.turns : [];
    applied.push({
      presetId: sanitizePresetId(plan.script.presetId),
      scope: scopeOrNull(plan.script.scope),
      chars: turns.reduce((a, t) => a + (typeof t?.content === "string" ? t.content.length : 0), 0),
      scriptTurns: turns.length,
    });
  }
  const dropped = [];
  for (const e of Array.isArray(plan?.dropped) ? plan.dropped : []) {
    if (!e || !PERSONA_DROPPED_REASONS.includes(e.reason)) continue;
    const entry = {
      // preset-missing: presetId selalu null, id binding menggantung
      // tidak pernah di-echo (samakan plan asli).
      presetId: e.reason === "preset-missing" ? null : sanitizePresetId(e.presetId),
      scope: scopeOrNull(e.scope),
      source: sourceOrNull(e.source),
      reason: e.reason,
      count: Number.isFinite(e.count) && e.count > 0 ? Math.floor(e.count) : 1,
    };
    if (["prepend", "append", "script"].includes(e.part)) entry.part = e.part;
    const byScope = scopeOrNull(e.byScope);
    if (byScope) entry.byScope = byScope;
    const byPresetId = sanitizePresetId(e.byPresetId);
    if (byPresetId) entry.byPresetId = byPresetId;
    dropped.push(entry);
    if (dropped.length >= DROPPED_CAP) break;
  }
  const droppedTotal = Number.isFinite(plan?.droppedTotal)
    ? Math.max(0, plan.droppedTotal)
    : dropped.reduce((a, e) => a + e.count, 0);
  return {
    applied,
    dropped,
    droppedTotal,
    droppedTruncated: typeof plan?.droppedTruncated === "boolean"
      ? plan.droppedTruncated
      : droppedTotal > dropped.reduce((a, e) => a + e.count, 0),
  };
}

export function resolvePersonaStack({presets=[],bindings={},globalExcludes=[],comboName=null,providerId=null,modelId=null,keyId=null,stacking=false,chatScriptEnabled=false,scopeEnabled=null,legacyPreset=null}={}) {
  const ids=[comboName,modelId,providerId].filter(Boolean).map(String);
  const rawPresets=Array.isArray(presets)?presets:[];
  const normalized=rawPresets.map(normalizePersonaPreset).filter(Boolean);
  // Id katalog duplikat: pemenang lama dipertahankan per mode.
  // OFF lama lewat resolveScopedPersona (normalized ter-sort order/id,
  // byId dari urutan sorted -> sorted-last/order tertinggi menang);
  // ON lama byId dari urutan input -> input-last menang. Sort stabil:
  // order sama -> input terakhir di antara yang sama tetap menang OFF.
  const byIdSource=stacking?normalized:[...normalized].sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id));
  const byId=new Map(byIdSource.map(p=>[p.id,p]));
  const rawById=new Map();
  for(const raw of rawPresets){
    if(raw && typeof raw==="object") rawById.set(String(raw.id||"default"),raw);
  }
  const keys={global:"*",apiKey:keyId,combo:comboName,provider:providerId,model:modelId};
  const scopeOff=(scope)=>scopeEnabled?.[scope]===false;

  // Semesta kandidat bounded: binding kunci cocok per scope (termasuk
  // scope disabled), legacy bila ada, rantai keyword sampai pemenang
  // pertama tak ter-exclude. Preset katalog tak terkait tidak masuk;
  // tanpa binding tidak ada noise. Tiap kandidat maks 1 entri, alasan
  // pertama menurut urutan evaluasi: global-exclude > scope-disabled >
  // binding-disabled > preset-missing > preset-invalid > preset-excluded
  // > seleksi (superseded/exclusive-suppressed) > perakitan plan
  // (duplicate-*/chat-script-*/total-cap-exceeded).
  const candidates=[];
  const bindingCands=new Map();
  for(const scope of PERSONA_SCOPES){
    const key=keys[scope]; if(!key) continue;
    const b=ownBinding(bindings?.[scope],key);
    if(!b||typeof b!=="object") continue;
    const pid=b.presetId||"default";
    const preset=byId.get(pid)||null;
    const invalid=!preset && rawById.has(pid);
    const cand={
      scope,source:"binding",binding:b,preset,
      // preset-missing: presetId null, jangan echo id binding menggantung.
      presetId:preset||invalid?sanitizePresetId(pid):null,
      part:preset?partOf(preset):null,reason:null,byScope:null,byPresetId:null,
    };
    if(scopeOff(scope)) cand.reason="scope-disabled";
    else if(!b.enabled) cand.reason="binding-disabled";
    else if(!preset && !invalid) cand.reason="preset-missing";
    else if(invalid) cand.reason="preset-invalid";
    else if(anyRuleMatches(preset.excludes,ids)) cand.reason="preset-excluded";
    candidates.push(cand); bindingCands.set(scope,cand);
  }
  let legacyCand=null;
  if(legacyPreset){
    const lp=normalizePersonaPreset(legacyPreset);
    legacyCand={
      scope:"combo",source:"legacy",binding:null,preset:lp,
      presetId:sanitizePresetId(lp?lp.id:(legacyPreset?.id||"default")),
      part:lp?partOf(lp):null,reason:null,byScope:null,byPresetId:null,
    };
    if(scopeOff("combo")) legacyCand.reason="scope-disabled";
    else if(!lp) legacyCand.reason="preset-invalid";
    // Asimetri OFF/ON dipertahankan: legacy ter-exclude tetap terpasang
    // saat stacking OFF (resolvePersona di pipeline sudah menyaring),
    // dan baru jadi preset-excluded saat stacking ON.
    else if(stacking && anyRuleMatches(lp.excludes,ids)) legacyCand.reason="preset-excluded";
    candidates.push(legacyCand);
  }

  // Rantai keyword: entri katalog urut order/id yang keyword-nya cocok;
  // yang ter-exclude/invalid sebelum pemenang jadi entri, pemenang
  // pertama yang valid + tak ter-exclude menghentikan rantai.
  // skipIds: preset yang sudah terpasang lewat binding/legacy/
  // exclusive (ON) atau blocker terpilih (OFF) dilewati diam-diam,
  // rantai lanjut — preset terpasang bukan dropped.
  const buildKeywordChain=(skipIds=new Set())=>{
    if(!ids.length) return null;
    const chain=rawPresets
      .filter((raw)=>raw && typeof raw==="object")
      .map((raw,i)=>{
        const preset=normalizePersonaPreset(raw);
        return {
          preset,
          id:preset?preset.id:String(raw.id||"default"),
          order:preset?preset.order:(Number(raw.order)||0),
          keywords:preset?preset.keywords:normalizePersonaRules(raw.keywords),
          excludes:preset?preset.excludes:normalizePersonaRules(raw.excludes),
          i,
        };
      })
      .sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id)||a.i-b.i);
    let winner=null;
    for(const item of chain){
      if(!anyRuleMatches(item.keywords,ids)) continue;
      const cand={
        scope:"keyword",source:"keyword",binding:null,preset:item.preset,
        presetId:sanitizePresetId(item.id),
        part:item.preset?partOf(item.preset):null,
        reason:null,byScope:null,byPresetId:null,
      };
      if(!item.preset){ cand.reason="preset-invalid"; candidates.push(cand); continue; }
      if(anyRuleMatches(item.excludes,ids)){ cand.reason="preset-excluded"; candidates.push(cand); continue; }
      if(skipIds.has(item.preset.id)) continue;
      candidates.push(cand); winner=cand; break;
    }
    return winner;
  };

  const suppress=(cand,reason,by)=>{
    cand.reason=reason; cand.byScope=by.scope;
    cand.byPresetId=by.presetId||null;
  };
  const eligible=(cand)=>cand && !cand.reason;

  let picked=[];
  if(ids.length && anyRuleMatches(normalizePersonaRules(globalExcludes),ids)){
    buildKeywordChain();
    for(const cand of candidates){
      cand.reason="global-exclude"; cand.byScope=null; cand.byPresetId=null;
    }
  } else if(!stacking){
    const comboCand=bindingCands.get("combo");
    let blocker=null;
    if(comboCand && !scopeOff("combo")){
      blocker=comboCand;
      if(eligible(comboCand)) picked=[comboCand];
    } else if(legacyCand && !scopeOff("combo")){
      // Legacy hadir = menghalangi fallback, walau invalid (asimetri lama).
      blocker=legacyCand;
      if(eligible(legacyCand)) picked=[legacyCand];
    } else {
      for(const scope of ["provider","model","apiKey","global"]){
        const cand=bindingCands.get(scope);
        if(cand && !scopeOff(scope)){ blocker=cand; break; }
      }
      if(blocker && eligible(blocker)) picked=[blocker];
    }
    // Samakan ON: preset yang sudah terpasang lewat blocker OFF
    // dilewati rantai keyword (bukan dropped superseded), rantai
    // lanjut ke pemenang berikutnya. Blocker tak eligible (disabled/
    // missing/excluded/invalid) tidak memasang apa pun: keyword
    // preset sama tetap superseded.
    const keywordWinner=buildKeywordChain(
      blocker && eligible(blocker) ? new Set([blocker.preset.id]) : new Set(),
    );
    if(blocker){
      for(const cand of candidates){
        if(cand!==blocker && eligible(cand)) suppress(cand,"superseded",blocker);
      }
    } else if(keywordWinner){
      picked=[keywordWinner];
    }
  } else {
    // Binding disabled yang cocok = opt-out eksplisit: mengalahkan semua
    // lapis stacking + legacy + keyword (bukan sekadar scope itu dilewati).
    const optOuts=PERSONA_SCOPES
      .map((scope)=>bindingCands.get(scope))
      .filter((cand)=>cand && cand.reason==="binding-disabled");
    if(optOuts.length){
      const blocker=optOuts[0];
      buildKeywordChain();
      for(const cand of candidates){
        if(eligible(cand)) suppress(cand,"superseded",blocker);
      }
    } else {
      const exclusives=[...bindingCands.values()]
        .filter((cand)=>eligible(cand) && cand.binding.exclusive)
        .sort((a,b)=>PERSONA_SCOPES.indexOf(a.scope)-PERSONA_SCOPES.indexOf(b.scope));
      if(exclusives.length){
        // Exclusive menang sendiri; bila beberapa, prioritas scope tertinggi.
        const winner=exclusives[0];
        picked=[winner];
        buildKeywordChain(new Set([winner.preset.id]));
        for(const cand of candidates){
          if(cand!==winner && eligible(cand)) suppress(cand,"exclusive-suppressed",winner);
        }
      } else {
        for(const scope of PERSONA_STACK_ORDER){
          const cand=bindingCands.get(scope);
          if(eligible(cand)) picked.push(cand);
        }
        // Legacy masuk di posisi combo dalam urutan stack, hanya bila
        // tak ada binding combo enabled yang cocok.
        const comboCand=bindingCands.get("combo");
        const comboBindingPresent=Boolean(comboCand && !scopeOff("combo") && comboCand.binding.enabled);
        if(legacyCand && eligible(legacyCand)){
          if(!comboBindingPresent && !picked.some((x)=>x.scope==="combo")){
            const at=picked.findIndex((x)=>PERSONA_STACK_ORDER.indexOf(x.scope)>PERSONA_STACK_ORDER.indexOf("combo"));
            picked.splice(at===-1?picked.length:at,0,legacyCand);
          } else if(comboCand){
            suppress(legacyCand,"superseded",comboCand);
          }
        }
        const keywordWinner=buildKeywordChain(new Set(picked.map((x)=>x.preset.id)));
        if(keywordWinner) picked.push(keywordWinner);
      }
    }
  }

  const plan={prepend:[],append:[],script:null,scopes:[]};
  const seenId=new Map(),seenText=new Map(); let total=0,scriptHolder=null;
  for(const cand of picked){
    const {preset,scope}=cand;
    if(seenId.has(preset.id)){
      suppress(cand,"duplicate-preset",seenId.get(preset.id)); continue;
    }
    seenId.set(preset.id,cand);
    if(preset.mode==="chat-script"){
      if(!chatScriptEnabled){ cand.reason="chat-script-disabled"; continue; }
      if(plan.script){ suppress(cand,"chat-script-slot-taken",scriptHolder); continue; }
      plan.script={presetId:preset.id,scope,turns:preset.script};
      plan.scopes.push(scope); scriptHolder=cand;
      continue;
    }
    if(!preset.prompt) continue;
    if(seenText.has(preset.prompt)){
      suppress(cand,"duplicate-text",seenText.get(preset.prompt)); continue;
    }
    if(total+preset.prompt.length>64000){ cand.reason="total-cap-exceeded"; continue; }
    seenText.set(preset.prompt,cand); total+=preset.prompt.length;
    plan[preset.position].push({presetId:preset.id,scope,text:preset.prompt});
    plan.scopes.push(scope);
  }
  return {...plan,...finalizeDropped(candidates)};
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
