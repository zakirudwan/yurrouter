// YurRouter Fase 0 — skema metadata provider.
//
// Satu-satunya definisi bentuk metadata provider untuk semua fase:
// kategori, authType, gratis/lokal/media. Dipakai:
// - Fase B (item 10/13/15/17): filter + pengelompokan halaman Providers.
// - Fase A (item 3): nama tampil provider (bukan email akun).
// - Fase D (item 14): penanda gratis untuk peringkat penyedia gratis.
//
// Aturan:
// - serviceKinds = deklarasi entry ∪ turunan blok config media
//   (MEDIA_KIND_FROM_CONFIG). Pola OmniRoute: registry adalah sumber
//   kebenaran — provider yang punya blok config media otomatis muncul
//   di filter UI. Terukur 1 Des 2026: hanya openrouter yang ketambahan
//   (+image), tapi aturan ini mencegah hilangnya provider baru.
// - isLocal = ada baseUrl (transport atau blok config mana pun) yang
//   menunjuk localhost/loopback, atau skema khusus 'local-device'.
//   Nama id saja tidak cukup: ollama.js menunjuk ollama.com (cloud),
//   sementara ollama-local.js menunjuk localhost:11434.
// - isFree = category free/freeTier ATAU hasFree.
// - Modul ini MURNI (tidak mengimpor registry) supaya bisa dipakai tes
//   + route server tanpa menarik 1.4MB registry ke bundle klien.
//   getProviderCatalog() di providers.js yang menerapkan fungsi ini ke
//   tiap entri registry.

import { MEDIA_KIND_FROM_CONFIG, PROVIDER_CATEGORIES } from "@/shared/constants/providerMeta.js";

/** Daftar id kategori yang dikenal (dari PROVIDER_CATEGORIES). */
export const PROVIDER_CATEGORY_IDS = PROVIDER_CATEGORIES.map((c) => c.id);

/** Label kategori (fallback: id itu sendiri bila tak dikenal). */
export function getCategoryLabel(category) {
  return PROVIDER_CATEGORIES.find((c) => c.id === category)?.label || String(category || "unknown");
}

/**
 * serviceKinds lengkap satu entri registry: deklarasi ∪ turunan config.
 * Tanpa deklarasi dan tanpa config media -> ["llm"] (default lama).
 */
export function resolveProviderServiceKinds(entry = {}) {
  const kinds = new Set(Array.isArray(entry.serviceKinds) ? entry.serviceKinds : []);
  if (entry.media?.serviceKinds) {
    for (const k of entry.media.serviceKinds) kinds.add(k);
  }
  for (const [configKey, kind] of Object.entries(MEDIA_KIND_FROM_CONFIG)) {
    if (entry[configKey] !== undefined) kinds.add(kind);
  }
  if (kinds.size === 0) kinds.add("llm");
  return [...kinds];
}

/** Semua baseUrl yang dideklarasi entri (transport + blok config). */
export function collectProviderBaseUrls(entry = {}) {
  const urls = [];
  const push = (u) => { if (typeof u === "string" && u) urls.push(u); };
  push(entry.transport?.baseUrl);
  for (const configKey of Object.keys(MEDIA_KIND_FROM_CONFIG)) {
    push(entry[configKey]?.baseUrl);
  }
  if (Array.isArray(entry.transports)) {
    for (const t of entry.transports) push(t?.baseUrl);
  }
  return urls;
}

const LOCALHOST_RE = /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i;

/** Provider lokal (self-hosted): ada baseUrl loopback / skema local-device. */
export function isLocalProvider(entry = {}) {
  return collectProviderBaseUrls(entry).some((u) => u === "local-device" || LOCALHOST_RE.test(u));
}

/** Provider gratis: kategori free/freeTier, atau flag hasFree. */
export function isFreeProvider(entry = {}) {
  return entry.category === "free" || entry.category === "freeTier" || entry.hasFree === true;
}

/**
 * Provider yang pemakaiannya melanggar ToS upstream (sesi subscription /
 * OAuth yang tidak dilisensikan resmi untuk proxy/router). Sumber:
 * display.deprecationNotice === "RISK_NOTICE" (6 provider: antigravity,
 * claude, codex, gemini-cli, github, kiro) atau flag eksplisit
 * entry.tosAvoid. Dipakai kartu peringatan di halaman detail (Fase B
 * item 17); penegakan di logika auto masih blocker (lihat laporan).
 */
export function isTosAvoidProvider(entry = {}) {
  if (entry.tosAvoid === true) return true;
  const notice = entry.display?.deprecationNotice ?? entry.deprecationNotice;
  return notice === "RISK_NOTICE";
}

/**
 * Provider yang dikecualikan dari pemilihan otomatis (auto) secara
 * bawaan. Default = tosAvoid (provider berisiko ToS tidak ikut auto);
 * bisa di-override eksplisit via entry.excludedFromAuto.
 */
export function isExcludedFromAuto(entry = {}) {
  if (typeof entry.excludedFromAuto === "boolean") return entry.excludedFromAuto;
  return isTosAvoidProvider(entry);
}

/**
 * Metadata lengkap satu entri registry (bentuk yang dikirim katalog API).
 * @param {object} entry entri registry mentah
 * @returns {{ id, alias, name, icon, color, textIcon, category, categoryLabel, priority, hidden, noAuth, serviceKinds, authModes, authType, hasFree, hasOAuth, isLocal, isFree, tosAvoid, excludedFromAuto }}
 */
export function getProviderMetadata(entry = {}) {
  const display = entry.display || {};
  return {
    id: entry.id,
    alias: entry.uiAlias || entry.alias,
    name: display.name || entry.id,
    icon: display.icon || null,
    color: display.color || null,
    textIcon: display.textIcon || null,
    category: entry.category,
    categoryLabel: getCategoryLabel(entry.category),
    priority: entry.priority ?? 999,
    hidden: !!entry.hidden,
    noAuth: !!entry.noAuth,
    serviceKinds: resolveProviderServiceKinds(entry),
    authModes: entry.authModes || null,
    authType: entry.authType || null,
    hasFree: !!entry.hasFree,
    freeQuotas: entry.freeQuotas || null,
    freeNote: entry.freeNote || null,
    // Aditif: pemilih model membedakan provider passthrough
    // (alias bernama ikut ditampilkan) tanpa registry di klien.
    passthroughModels: !!entry.passthroughModels,
    hasOAuth: !!entry.hasOAuth,
    isLocal: isLocalProvider(entry),
    isFree: isFreeProvider(entry),
    // Fase B item 17: status ToS avoid + pengecualian dari auto.
    tosAvoid: isTosAvoidProvider(entry),
    excludedFromAuto: isExcludedFromAuto(entry),
  };
}
