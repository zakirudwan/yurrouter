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

import { getKeyTemplateByName } from "@/lib/db/repos/keyTemplatesRepo.js";
import {
  sha256Hex,
  validateRoutingRules as nativeValidateRoutingRules,
  mergeKeyRules as nativeMergeKeyRules,
} from "./native.js";
import { findApiKeyByHash } from "@/lib/db/repos/apiKeysRepo.js";
import { getRoutingConfig } from "./routingConfig.js";

export const KEY_RULE_TIERS = ["light", "medium", "heavy"];

/** Hash 16-karakter key mentah (sama dengan hashApiKey di smartRouting.js). */
export function hashRawKey(apiKey) {
  if (!apiKey) return "local";
  // Hash unit Rust R2 (native.js); fallback JS identik.
  return sha256Hex(String(apiKey)).slice(0, 16);
}

/** Validasi skema aturan v1. @returns {{ok, value?, error?}} */
export function validateRoutingRules(input) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeValidateRoutingRules(input);
}

/**
 * Gabung aturan templat + aturan key (irisan untuk allow-list, min untuk
 * maxPower, key menang untuk defaultTier). null bila keduanya kosong.
 */
export function mergeKeyRules(templateRules, keyRules) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativeMergeKeyRules(templateRules, keyRules);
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
