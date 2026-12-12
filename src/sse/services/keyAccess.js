// Per-API-key access control for the /v1/* inference keys.
//
// Two modes per key: UNRESTRICTED (default — exactly today's behaviour) or
// RESTRICTED, where the key may call ONLY the combos and models in its allow
// list. No wildcards, no deny mode. Matching is exact and case-insensitive, on
// RESOLVED identities, so every spelling that routes to the same target is
// treated the same and no spelling can route somewhere the list does not name:
//
//   * a request that routes as a combo (getComboModels — the lookup routing
//     itself uses) is allowed iff that combo's name is listed;
//   * a request that routes to a model is allowed iff its resolved
//     `providerId/model` equals the resolved `providerId/model` of a listed
//     model entry. So `cx/gpt-5`, `codex/gpt-5` and an alias that points there
//     are one target; a raw string that merely looks like a listed entry but
//     routes elsewhere (e.g. `MAIN` when the combo is `Main`, which routes to
//     `openai/MAIN`) is not;
//   * search/fetch (provider IS the model) are allowed iff the resolved
//     provider id is listed, or the request is a listed combo.
//
// An allowed combo grants its members when they are reached THROUGH that combo
// (the check runs once, on the requested target, before combo expansion). It
// does not grant calling a member directly by name — that needs its own entry.
// The check runs before any credential lookup, so a denied request never
// touches a provider account.
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { getCombos } from "@/lib/db/repos/combosRepo.js";
import { getModelInfo, getComboModels, getComboExpansion } from "./model.js";
import { expandComboSteps } from "./comboSteps.js";
import { resolveProviderId } from "@/shared/constants/providers.js";
import {
  KEY_ACCESS_COMBO_OWNER,
  KEY_ACCESS_PROVIDER_AS_MODEL_KINDS,
  keyAccessDeniedMessage,
} from "@/shared/constants/keyAccess.js";
import { errorResponse } from "open-sse/utils/error.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import * as log from "../utils/logger.js";

const lower = (s) => String(s).toLowerCase();
const canonicalModel = (provider, model) => lower(`${provider}/${model}`);

/**
 * The client key, read from the same places and in the same order as the
 * middleware (src/dashboardGuard.js) reads the key it authorizes a remote
 * /v1 call with: Bearer, x-api-key, x-goog-api-key, ?key=. Handlers' own
 * extractApiKey() only reads the first two, so using it here would let a
 * restricted key sent as x-goog-api-key look like "no key" (= unrestricted).
 */
export function extractClientApiKey(request) {
  const headers = request?.headers;
  if (!headers?.get) return null;
  const auth = headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  const xApiKey = headers.get("x-api-key");
  if (xApiKey) return xApiKey;
  const googKey = headers.get("x-goog-api-key");
  if (googKey) return googKey;
  try {
    return new URL(request.url).searchParams.get("key") || null;
  } catch {
    return null;
  }
}

/**
 * Access context for the request's key, or null when the request is
 * unrestricted (no key, unknown key, or a key whose access is unrestricted).
 * Keys are only authenticated elsewhere (middleware / requireApiKey); this only
 * decides what an identified key may call.
 *
 * Fase C (item 28+30): ctx membawa `rules` (aturan routing efektif) dan
 * `allow` yang sudah digabung:
 * - Flag keyRoutingRulesEnabled MATI (default) → perilaku lama persis:
 *   hanya allow-list lama (accessRestricted/accessAllow) yang berlaku,
 *   rules null.
 * - Flag MENYALA → aturan baru (templat + routingRules key, fallback
 *   config lama untuk maxPower/defaultTier) yang berlaku; bila aturan
 *   baru membatasi target, allow = gabungan allowCombos+allowModels
 *   (menggantikan allow-list lama); bila tidak, allow-list lama tetap
 *   dipakai bila key restricted. `allow === null` = target tidak
 *   dibatasi (tapi rules — mis. maxPower — tetap ditegakkan).
 */
export async function getApiKeyIdentity(request){const k=extractClientApiKey(request);if(!k)return null;const r=await getApiKeyByKey(k);return r?{keyId:r.id,keyName:r.name||r.id}:null;}
export async function getKeyAccessContext(request) {
  const apiKey = extractClientApiKey(request);
  if (!apiKey) return null;
  const record = await getApiKeyByKey(apiKey);
  if (!record) return null;
  const legacyRestricted = !!record?.access?.restricted;
  const legacyAllow = record?.access?.allow || [];
  let rules = null;
  let rulesSource = "none";
  let allow = legacyRestricted ? [...legacyAllow] : null;
  try {
    const [{ getRoutingConfig }, { getEffectiveKeyRules }] = await Promise.all([
      import("@/lib/yur/routingConfig.js"),
      import("@/lib/yur/keyRules.js"),
    ]);
    const cfg = await getRoutingConfig().catch(() => null);
    if (cfg?.keyRoutingRulesEnabled === true) {
      const eff = await getEffectiveKeyRules(record, { config: cfg });
      rules = eff.rules;
      rulesSource = eff.source;
      if (eff.hasTargetRestriction) {
        allow = [...(eff.rules.allowCombos || []), ...(eff.rules.allowModels || [])];
      }
    }
  } catch { /* aturan gagal dibaca = pakai allow-list lama */ }
  if (allow === null && !rules) return null;
  return {
    keyId: record.id,
    keyName: record.name || record.id,
    allow,
    rules,
    rulesSource,
    _sets: null,
  };
}

// Resolve the allow list once per request: combo names, resolved model ids,
// and resolved provider ids (for provider-as-model kinds).
// allow === null (Fase C item 28+30) = target tidak dibatasi — sets kosong,
// tapi gate pemanggil harus sudah mengembalikan null sebelumnya.
async function getAllowSets(ctx) {
  if (ctx._sets) return ctx._sets;
  const comboNames = new Set((await getCombos()).map((c) => lower(c.name)));
  const combos = new Set();
  const models = new Set();
  const providers = new Set();
  for (const entry of ctx.allow || []) {
    const key = lower(entry);
    if (comboNames.has(key)) {
      combos.add(key);
      continue;
    }
    const info = await getModelInfo(entry);
    if (info?.provider && info.model) models.add(canonicalModel(info.provider, info.model));
    if (!entry.includes("/")) providers.add(lower(resolveProviderId(entry)));
  }
  ctx._sets = { combos, models, providers };
  return ctx._sets;
}

async function isModelStringAllowed(ctx, requested) {
  const sets = await getAllowSets(ctx);
  const info = await getModelInfo(requested);
  // provider null ⇔ an existing combo with no members (routes nowhere).
  if (!info?.provider) return sets.combos.has(lower(requested));
  return sets.models.has(canonicalModel(info.provider, info.model));
}

/**
 * Fase C (item 22 + 28/30) — predikat combo-ref untuk satu key terbatas:
 * null = key tidak terbatas (semua ref boleh); bila terbatas, ref hanya
 * boleh ke combo yang namanya ada di allow list. Dipakai resolver
 * combo-ref (comboSteps.js) supaya anggota hasil ref TIDAK lolos bila
 * combo perantaranya tidak diizinkan — cek allow di TIAP level, bukan
 * hanya nama combo luar.
 */export async function comboAllowedPredicate(ctx) {
  if (!ctx || ctx.allow === null) return null;
  const sets = await getAllowSets(ctx);
  return (name) => sets.combos.has(lower(name));
}

/**
 * Closure transitif anggota yang boleh dipakai key ini LEWAT combo yang
 * diizinkan (item 22 + 28/30). Ekspansi tiap combo yang diizinkan memakai
 * predikat per-level: ref ke combo yang TIDAK diizinkan tidak diikuti,
 * jadi anggotanya tidak masuk closure. Cache per request (ctx._closure).
 * Dipakai filterAdapterModels: model yang ditambahkan gateway (bukan
 * dipilih klien) boleh dipakai bila tercapai lewat combo yang diizinkan.
 * TIDAK dipakai untuk request model langsung — anggota combo tidak
 * memberi hak memanggil anggota itu langsung by name.
 */
export async function getAllowedComboClosure(ctx) {
  if (!ctx) return new Set();
  if (ctx._closure) return ctx._closure;
  const sets = await getAllowSets(ctx);
  const combos = await getCombos();
  const allowed = new Set();
  const visited = new Set();
  const predicate = (name) => sets.combos.has(lower(name));
  for (const name of sets.combos) {
    const key = lower(name);
    if (visited.has(key)) continue;
    visited.add(key);
    const { members } = await expandComboSteps(
      (combos.find((c) => lower(c?.name) === key)?.models) || [],
      { combos, isComboAllowed: predicate }
    );
    for (const m of members) {
      const info = await getModelInfo(m);
      if (info?.provider && info.model) allowed.add(canonicalModel(info.provider, info.model));
    }
  }
  ctx._closure = allowed;
  return allowed;
}

/** Model boleh dipakai key ini karena tercapai lewat combo yang diizinkan. */
export async function isModelAllowedViaCombo(ctx, modelStr) {
  if (!ctx) return false;
  const info = await getModelInfo(modelStr);
  if (!info?.provider || !info.model) return false;
  const closure = await getAllowedComboClosure(ctx);
  return closure.has(canonicalModel(info.provider, info.model));
}

export function keyAccessDeniedResponse(ctx, requested) {
  log.warn("AUTH", `key-access: key "${ctx.keyName}" denied "${requested}"`);
  return errorResponse(HTTP_STATUS.FORBIDDEN, keyAccessDeniedMessage(requested));
}

/**
 * Gate for endpoints whose `model` may be a combo or a model (chat, image, tts).
 * Call with the requested string BEFORE combo expansion.
 * @returns {Promise<Response|null>} a 403 Response, or null when allowed.
 */
export async function enforceKeyAccess(ctx, requested) {
  if (!ctx || ctx.allow === null) return null;
  if (typeof requested !== "string" || !requested) return keyAccessDeniedResponse(ctx, String(requested ?? ""));
  const sets = await getAllowSets(ctx);
  // Fase C (item 22): ekspansi combo-ref dengan predikat per-level — ref ke
  // combo yang tidak diizinkan TIDAK diikuti; bila ekspansi melewati combo
  // terlarang, tolak request (sebutkan combo perantaranya) daripada
  // diam-diam memberi anggotanya.
  const predicate = await comboAllowedPredicate(ctx);
  const expansion = await getComboExpansion(requested, { isComboAllowed: predicate || undefined });
  const comboModels = expansion?.members?.length ? expansion.members : null;
  // Hanya penolakan allow-list yang menggagalkan request; siklus combo-ref
  // (definisi combo rusak) cukup dilewati ekspansi + peringatan, bukan 403.
  const disallowed = (expansion?.blocked || []).find((b) => b.reason === "not-allowed");
  if (disallowed) {
    log.warn("AUTH", `key-access: key "${ctx.keyName}" denied "${requested}" (combo-ref ke "${disallowed.combo}" tidak diizinkan)`);
    return errorResponse(HTTP_STATUS.FORBIDDEN, keyAccessDeniedMessage(`${requested} (combo-ref ke "${disallowed.combo}" tidak diizinkan untuk key ini)`));
  }
  const allowed = comboModels
    ? sets.combos.has(lower(requested))
    : await isModelStringAllowed(ctx, requested);
  return allowed ? null : keyAccessDeniedResponse(ctx, requested);
}

/**
 * Gate for endpoints that resolve a single provider/model themselves
 * (embeddings, stt, systemone, video, Gemini-native TTS). A missing model
 * (e.g. a multipart video body we do not parse) is denied for restricted keys:
 * an unverifiable target is not an allowed one.
 */
export async function enforceKeyAccessResolved(ctx, requested, provider, model) {
  if (!ctx || ctx.allow === null) return null;
  const label = requested || (provider ? `${provider}/${model ?? ""}` : "");
  if (!provider || !model) return keyAccessDeniedResponse(ctx, label);
  const sets = await getAllowSets(ctx);
  return sets.models.has(canonicalModel(provider, model)) ? null : keyAccessDeniedResponse(ctx, label);
}

/**
 * Gate for search/fetch, where the provider IS the model.
 * @param {string[]|null} comboModels - routing's own combo resolution for `requested`
 * @param {Array} [blockedCombos] - combo-ref yang diblokir ekspansi karena
 *   tidak diizinkan key ini (Fase C item 22) — bila ada, tolak.
 */
export async function enforceKeyAccessProvider(ctx, requested, comboModels, blockedCombos = []) {
  if (!ctx || ctx.allow === null) return null;
  if (typeof requested !== "string" || !requested) return keyAccessDeniedResponse(ctx, String(requested ?? ""));
  const disallowed = (blockedCombos || []).find((b) => b?.reason === "not-allowed");
  if (disallowed) {
    log.warn("AUTH", `key-access: key "${ctx.keyName}" denied "${requested}" (combo-ref ke "${disallowed.combo}" tidak diizinkan)`);
    return errorResponse(HTTP_STATUS.FORBIDDEN, keyAccessDeniedMessage(`${requested} (combo-ref ke "${disallowed.combo}" tidak diizinkan untuk key ini)`));
  }
  const sets = await getAllowSets(ctx);
  const allowed = comboModels
    ? sets.combos.has(lower(requested))
    : sets.providers.has(lower(resolveProviderId(requested)));
  return allowed ? null : keyAccessDeniedResponse(ctx, requested);
}

/**
 * Capacity-adapter models are appended by the gateway, not chosen by the
 * client. For a restricted key keep only the adapter models the key may call
 * directly, or reach through an allowed combo (closure transitif, Fase C
 * item 22 — ref ke combo yang tidak diizinkan tidak masuk closure); the
 * original targets (already gated) are always kept. Dropping a model just
 * shortens the fallback list, so combo failover is unaffected.
 */
export async function filterAdapterModels(ctx, augmented, original) {
  if (!ctx || ctx.allow === null || !Array.isArray(augmented)) return augmented;
  const keep = new Set(original || []);
  const out = [];
  for (const m of augmented) {
    if (keep.has(m) || await isModelStringAllowed(ctx, m) || await isModelAllowedViaCombo(ctx, m)) out.push(m);
    else log.info("AUTH", `key-access: key "${ctx.keyName}" skips adapter model "${m}" (not allowed)`);
  }
  return out;
}

/** /v1/models: a restricted key sees only the combos and models it may call. */
export async function filterModelsListForKey(ctx, list) {
  if (!ctx || ctx.allow === null || !Array.isArray(list)) return list;
  const sets = await getAllowSets(ctx);
  const out = [];
  for (const entry of list) {
    if (!entry?.id) continue;
    if (entry.owned_by === KEY_ACCESS_COMBO_OWNER) {
      if (sets.combos.has(lower(entry.id))) out.push(entry);
      continue;
    }
    const info = await getModelInfo(entry.id);
    if (!info?.provider) continue;
    if (KEY_ACCESS_PROVIDER_AS_MODEL_KINDS.includes(entry.kind)) {
      if (sets.providers.has(lower(info.provider))) out.push(entry);
      continue;
    }
    if (sets.models.has(canonicalModel(info.provider, info.model))) out.push(entry);
  }
  return out;
}
