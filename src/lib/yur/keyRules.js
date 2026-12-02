// YurRouter Fase C (item 28+30) — aturan routing per kunci API + grup +
// templat kunci. SATU skema aturan untuk key maupun templat:
//
//   {
//     allowCombos: ["nama-combo", ...],   // null/absen = tanpa batasan
//     allowModels: ["provider/model", ...],
//     allowTiers: ["light","medium","heavy"],
//     maxPower: 1-10,                     // null = tanpa batas
//     defaultTier: "light"|"medium"|"heavy"|null,
//     contextCompression: "off"|"lite"|"dedup"|"trim"|null, // Fase F
//       item 34: mode kompresi konteks untuk key ini (null = ikut global);
//       "off" mematikan kompresi walau global menyala.
//     chaosMode: "off"|"timeout"|"error-500"|"slow"|"garbage"|null,
//       // Fase F item 32: skenario chaos untuk key ini (null = tidak
//       // aktif). HANYA jalan bila chaosEnabled global menyala; global
//       saja tanpa combo/key TIDAK mengaktifkan apa pun. Precedence:
//       per-combo menang atas per-key (combo "off" mematikan chaos
//       walau key menyala, dan sebaliknya — lihat resolveChaos).
//   }
//
// Semantik (sama seperti allow-list lama di keyAccess.js): HANYA allow,
// tanpa wildcard, tanpa deny; pencocokan exact + case-insensitive pada
// identitas TER-RESOLVE. Templat = dasar; routingRules key
// MEMPERSempit (irisan untuk allow-list, min untuk maxPower).
// keyMaxPower/keyDefaultTier lama (routing:config, ber-kunci hash key)
// tetap dibaca sebagai FALLBACK bila key tidak punya aturan eksplisit —
// jadi tidak ada data yang hilang (backward-compat, tanpa migrasi massal).
//
// Penegakan aturan BARU dijaga flag routing:config keyRoutingRulesEnabled
// (default MATI): bila mati, hanya allow-list lama + fallback config yang
// berlaku; bila menyala, aturan efektif di bawah yang ditegakkan.

import { createHash } from "node:crypto";
import { getKeyTemplateByName } from "@/lib/db/repos/keyTemplatesRepo.js";
import { findApiKeyByHash } from "@/lib/db/repos/apiKeysRepo.js";
import { getRoutingConfig } from "./routingConfig.js";

export const KEY_RULE_TIERS = ["light", "medium", "heavy"];

/** Hash 16-karakter key mentah (sama dengan hashApiKey di smartRouting.js). */
export function hashRawKey(apiKey) {
  if (!apiKey) return "local";
  return createHash("sha256").update(String(apiKey)).digest("hex").slice(0, 16);
}

/** Validasi skema aturan v1. @returns {{ok, value?, error?}} */
export function validateRoutingRules(input) {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "aturan routing harus berupa objek" };
  }
  const out = {};
  for (const field of ["allowCombos", "allowModels"]) {
    const v = input[field];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.some((e) => typeof e !== "string" || !e.trim())) {
      return { ok: false, error: `${field} harus berupa daftar string` };
    }
    out[field] = [...new Set(v.map((e) => e.trim()))];
  }
  if (input.allowTiers !== undefined && input.allowTiers !== null) {
    if (!Array.isArray(input.allowTiers) || input.allowTiers.some((t) => !KEY_RULE_TIERS.includes(t))) {
      return { ok: false, error: "allowTiers hanya boleh berisi light/medium/heavy" };
    }
    out.allowTiers = [...new Set(input.allowTiers)];
  }
  if (input.maxPower !== undefined && input.maxPower !== null) {
    const p = Number(input.maxPower);
    if (!Number.isFinite(p) || p < 1 || p > 10) {
      return { ok: false, error: "maxPower harus 1-10" };
    }
    out.maxPower = Math.floor(p);
  }
  if (input.defaultTier !== undefined && input.defaultTier !== null) {
    if (!KEY_RULE_TIERS.includes(input.defaultTier)) {
      return { ok: false, error: "defaultTier harus light/medium/heavy" };
    }
    out.defaultTier = input.defaultTier;
  }
  // Fase F (item 34): mode kompresi konteks per key ("off" = mati walau
  // global menyala; null/absen = ikut global).
  if (input.contextCompression !== undefined && input.contextCompression !== null) {
    if (!["off", "lite", "dedup", "trim"].includes(input.contextCompression)) {
      return { ok: false, error: "contextCompression harus off/lite/dedup/trim" };
    }
    out.contextCompression = input.contextCompression;
  }
  // Fase F (item 32): skenario chaos per key (null/absen = tidak aktif;
  // "off" = mati). Validasi nilai saja — penegakan (master switch
  // global + precedence combo>key) ada di resolveChaos (chaos.js).
  if (input.chaosMode !== undefined && input.chaosMode !== null) {
    if (!["off", "timeout", "error-500", "slow", "garbage"].includes(input.chaosMode)) {
      return { ok: false, error: "chaosMode harus off/timeout/error-500/slow/garbage" };
    }
    out.chaosMode = input.chaosMode;
  }
  return { ok: true, value: Object.keys(out).length ? out : null };
}

function intersectLists(a, b) {
  if (!a) return b ? [...b] : undefined;
  if (!b) return [...a];
  const setB = new Set(b.map((e) => String(e).toLowerCase()));
  return a.filter((e) => setB.has(String(e).toLowerCase()));
}

/**
 * Gabung aturan templat + aturan key (irisan untuk allow-list, min untuk
 * maxPower, key menang untuk defaultTier). null bila keduanya kosong.
 */
export function mergeKeyRules(templateRules, keyRules) {
  const t = templateRules || null;
  const k = keyRules || null;
  if (!t && !k) return null;
  const out = {};
  const combos = intersectLists(t?.allowCombos, k?.allowCombos);
  if (combos) out.allowCombos = combos;
  const models = intersectLists(t?.allowModels, k?.allowModels);
  if (models) out.allowModels = models;
  const tiers = intersectLists(t?.allowTiers, k?.allowTiers);
  if (tiers) out.allowTiers = tiers;
  const powers = [t?.maxPower, k?.maxPower].filter((p) => typeof p === "number");
  if (powers.length) out.maxPower = Math.min(...powers);
  out.defaultTier = k?.defaultTier ?? t?.defaultTier ?? undefined;
  if (out.defaultTier === undefined) delete out.defaultTier;
  // Fase F (item 34): kompresi bukan irisan — key menang bila disetel,
  // bila tidak templat yang berlaku.
  out.contextCompression = k?.contextCompression ?? t?.contextCompression ?? undefined;
  if (out.contextCompression === undefined) delete out.contextCompression;
  // Fase F (item 32): chaosMode juga bukan irisan — key menang bila
  // disetel, bila tidak templat yang berlaku (precedence combo>key
  // baru diputuskan di resolveChaos, di atas level ini).
  out.chaosMode = k?.chaosMode ?? t?.chaosMode ?? undefined;
  if (out.chaosMode === undefined) delete out.chaosMode;
  return Object.keys(out).length ? out : null;
}

/**
 * Aturan efektif satu key (record dari apiKeysRepo).
 * @param {{config?, includeNewRules?}} opts — includeNewRules=false =
 *   hanya fallback config lama (dipakai bila flag penegakan mati).
 * @returns {Promise<{rules: object|null, source: "template+key"|"template"|"key"|"legacy"|"none", templateName: string|null, hasTargetRestriction: boolean}>}
 * source "legacy" = tidak ada aturan baru, tapi config lama
 * (keyMaxPower/keyDefaultTier) punya nilai untuk hash key ini.
 */
export async function getEffectiveKeyRules(record, { config = null, includeNewRules = true } = {}) {
  if (!record) return { rules: null, source: "none", templateName: null, hasTargetRestriction: false };
  const cfg = config || (await getRoutingConfig().catch(() => null));
  let templateRules = null;
  let templateName = record.keyTemplate || null;
  if (includeNewRules && templateName) {
    try {
      const tpl = await getKeyTemplateByName(templateName);
      templateRules = tpl?.rules || null;
      if (!tpl) templateName = null; // templat dihapus — anggap tidak ada
    } catch { templateRules = null; }
  }
  const keyRules = includeNewRules ? (record.routingRules || null) : null;
  let rules = mergeKeyRules(templateRules, keyRules);
  let source = templateRules && keyRules ? "template+key" : templateRules ? "template" : keyRules ? "key" : "none";
  // Fallback config lama (ber-kunci hash): hanya untuk maxPower/defaultTier.
  if (record.key) {
    const hash = hashRawKey(record.key);
    const legacyMax = cfg?.keyMaxPower?.[hash] ?? null;
    const legacyTier = cfg?.keyDefaultTier?.[hash] ?? null;
    if (legacyMax !== null || legacyTier !== null) {
      rules = { ...(rules || {}) };
      if (rules.maxPower === undefined && legacyMax !== null) rules.maxPower = legacyMax;
      if (rules.defaultTier === undefined && legacyTier !== null) rules.defaultTier = legacyTier;
      if (source === "none") source = "legacy";
    }
  }
  const hasTargetRestriction = !!(
    rules?.allowCombos?.length || rules?.allowModels?.length
  );
  return { rules, source, templateName, hasTargetRestriction };
}

/** Aturan efektif dari hash key (jalur smart yang hanya membawa hash). */
export async function getKeyRulesByHash(apiKeyHash, opts = {}) {
  const record = await findApiKeyByHash(apiKeyHash);
  if (!record) return { rules: null, source: "none", templateName: null, hasTargetRestriction: false };
  return getEffectiveKeyRules(record, opts);
}
