// YurRouter Fase 7 — tangga model (Fitur 5 + 6).
//
// Tangga = semua model yang bisa di-routing, masing-masing dengan power
// 1-10 + capability + harga + status kesehatan. Sumber:
//   - katalog free (freeCatalog Fase 4): power + capability + contextWindow,
//     hanya yang routable=1 + status active;
//   - ladderExtra (config pemilik): model berbayar / OAuth / node kustom
//     yang tidak ada di katalog free;
//   - model statis provider free no-auth LLM (opencode, devin-cli,
//     pollinations): tanpa baris koneksi, tetap bisa dipanggil lewat
//     koneksi virtual noauth — sumber "free-noauth";
//   - powerOverrides (config pemilik): menang atas katalog.
//
// Aturan pemilihan (plan v3.8 + review Claude):
//   1. Constraint KERAS dulu (context window, modalitas, tool calling,
//      JSON mode) — baru skor/power. Model kuat tapi context-nya kurang
//      tidak boleh terpilih.
//   2. Model termurah yang SEHAT di tingkat itu dan punya capability yang
//      dibutuhkan; bila tidak ada yang sehat, naik satu tingkat.
//   3. Model mati/CURIGA/PALSU (kesehatan Fase 6) dilewati — kecuali semua
//      tersaring, maka fail-open (coba semua, pemanggil mencatatnya).

import { listFreeCatalogEntries } from "@/lib/db/index.js";
import { getModelHealthMapSync, getMaskingStatusMapSync, getProviderConnections, getProviderNodes } from "@/lib/db/index.js";
import { getPricing } from "@/lib/db/repos/pricingRepo.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { isRoutable, isMaskingBlocked, isMaskingSuspect } from "./modelHealth.js";
import { getRoutingConfig } from "./routingConfig.js";
import { tierOfPower } from "./scorer.js";
import REGISTRY from "open-sse/providers/registry/index.js";
import { isLocalProvider } from "./providerMetadata.js";
import { listFreeNoAuthLlmProviders, withFreeNoAuthProviders } from "./freeNoAuth.js";
import { powerFromModelId as nativePowerFromModelId } from "./native.js";

// Alias provider -> id kanonik (registry): "ag" -> "antigravity", dst.
const ALIAS_TO_ID = new Map();
for (const entry of REGISTRY || []) {
  if (entry.alias) ALIAS_TO_ID.set(entry.alias, entry.id);
  for (const a of entry.aliases || []) ALIAS_TO_ID.set(a, entry.id);
  ALIAS_TO_ID.set(entry.id, entry.id);
}

// Provider lokal (self-hosted, baseUrl loopback — Fase C item 25):
// ollama-local, dsb. Dipakai filter offlineOnly di buildTierGroups.
const LOCAL_PROVIDERS = new Set(
  (REGISTRY || []).filter((e) => { try { return isLocalProvider(e); } catch { return false; } }).map((e) => e.id)
);

function canonicalProviderId(provider, nodePrefixMap) {
  if (!provider) return provider;
  if (nodePrefixMap?.has(provider)) return nodePrefixMap.get(provider);
  return ALIAS_TO_ID.get(provider) || provider;
}

/** Harga per 1jt token dari tabel pricing; null bila tak diketahui. */
function priceOf(allPricing, provider, model) {
  const byProvider = allPricing?.[provider];
  const p = byProvider?.[model];
  if (p && typeof p.input === "number" && typeof p.output === "number") {
    return { input: p.input, output: p.output, known: true };
  }
  return { input: null, output: null, known: false };
}

/**
 * Heuristik power 1-10 dari id model (Fase C: seed fail-open tangga kosong).
 * BUKAN harga/klaim akurat — hanya supaya model registry yang tidak punya
 * entri katalog/ladderExtra bisa masuk tingkat yang masuk akal:
 * opus/max/xhigh/ultra/120b -> berat (8); pro -> menengah-atas (7);
 * flash/lite/mini/low/haiku/nano -> ringan (4); medium/turbo/sonnet -> 6.
 */
function powerFromModelId(modelId) {
  // Unit Rust R5 (native.js); fallback JS identik.
  return nativePowerFromModelId(modelId);
}

/**
 * Muat semua entri tangga (belum difilter kesehatan / constraint).
 * @returns {Promise<Array>} entri {provider, model, modelStr, power, tier,
 *   capabilities[], contextWindow, costIn, costOut, priceKnown, source}
 */
export async function loadLadderEntries(config = null) {
  const cfg = config || (await getRoutingConfig());
  const [catalog, allPricing, allConnections, nodes] = await Promise.all([
    listFreeCatalogEntries().catch(() => []),
    getPricing().catch(() => ({})),
    // Semua koneksi (bukan hanya aktif): deteksi deactivated untuk
    // provider free no-auth di bawah butuh baris nonaktifnya juga.
    getProviderConnections().catch(() => []),
    getProviderNodes({ type: "openai-compatible" }).catch(() => []),
  ]);
  const connections = (allConnections || []).filter((c) => c && c.isActive !== false);
  const nodePrefixMap = new Map(nodes.map((n) => [n.prefix, n.id]));
  // Provider yang bisa benar-benar dipanggil (id kanonik): koneksi aktif
  // + provider free no-auth LLM (opencode, devin-cli, pollinations —
  // tanpa baris koneksi, backend menyediakan koneksi virtual noauth;
  // yang semua koneksinya nonaktif tetap tersingkir).
  const liveProviders = withFreeNoAuthProviders(
    connections.map((c) => c.provider),
    allConnections
  );
  const overrides = cfg.powerOverrides || {};
  // Fase C (item 21): namespace promosi otomatis — TERPISAH dari override
  // manual pemilik. Manual selalu menang; entri auto yang kedaluwarsa
  // (promotedAt lebih tua dari autoPromoteTtlMs) diabaikan di sini
  // (dibersihkan saat evaluasi auto-promote berikutnya).
  const autoOverrides = cfg.powerOverridesAuto || {};
  const autoTtlMs = cfg.autoPromoteTtlMs ?? 24 * 3600_000;
  const autoPowerOf = (modelStr) => {
    const entry = autoOverrides[modelStr];
    if (!entry || typeof entry !== "object") return null;
    const at = Date.parse(entry.promotedAt || "");
    if (!Number.isFinite(at) || Date.now() - at > autoTtlMs) return null;
    return typeof entry.power === "number" ? entry : null;
  };
  const entries = [];

  for (const e of catalog || []) {
    if (e.status !== "active" || e.routable !== 1) continue;
    const provider = e.provider;
    if (!liveProviders.has(canonicalProviderId(provider, nodePrefixMap))) continue;
    const modelStr = `${provider}/${e.modelId}`;
    const price = priceOf(allPricing, provider, e.modelId);
    const auto = autoPowerOf(modelStr);
    const power = overrides[modelStr] ?? auto?.power ?? e.power ?? 5;
    entries.push({
      provider, model: e.modelId, modelStr,
      // Kunci kanonik untuk kesehatan/harga (Fase 6: alias "ag" -> "antigravity";
      // tanpa ini model mati lolos filter karena kuncinya tidak cocok).
      providerCanon: canonicalProviderId(provider, nodePrefixMap),
      power, tier: tierOfPower(power),
      capabilities: Array.isArray(e.capabilities) ? e.capabilities : ["chat"],
      contextWindow: e.contextWindow ?? null,
      costIn: price.input, costOut: price.output, priceKnown: price.known,
      source: overrides[modelStr] !== undefined ? "override" : (auto ? "auto-promote" : "catalog"),
      autoPromote: auto ? { combo: auto.combo, promotedAt: auto.promotedAt } : null,
    });
  }

  for (const extra of cfg.ladderExtra || []) {
    if (!extra?.provider || !extra?.model) continue;
    if (!liveProviders.has(canonicalProviderId(extra.provider, nodePrefixMap))) continue;
    const modelStr = `${extra.provider}/${extra.model}`;
    if (entries.some((x) => x.modelStr === modelStr)) continue;
    const price = priceOf(allPricing, extra.provider, extra.model);
    const auto = autoPowerOf(modelStr);
    const power = overrides[modelStr] ?? auto?.power ?? extra.power ?? 5;
    entries.push({
      provider: extra.provider, model: extra.model, modelStr,
      providerCanon: canonicalProviderId(extra.provider, nodePrefixMap),
      power, tier: tierOfPower(power),
      capabilities: Array.isArray(extra.capabilities) && extra.capabilities.length ? extra.capabilities : ["chat"],
      contextWindow: extra.contextWindow ?? null,
      costIn: extra.costIn ?? price.input, costOut: extra.costOut ?? price.output,
      priceKnown: extra.costIn !== undefined || price.known,
      source: overrides[modelStr] !== undefined ? "override" : (auto ? "auto-promote" : "extra"),
      autoPromote: auto ? { combo: auto.combo, promotedAt: auto.promotedAt } : null,
    });
  }

  // Provider free no-auth LLM: model statis registry-nya masuk tangga
  // walau tidak ada entri katalog free / ladderExtra untuk mereka —
  // tanpa ini mereka tidak pernah jadi kandidat auto/smart dan tidak
  // tampil di halaman Routing, padahal bisa dipanggil tanpa koneksi
  // (koneksi virtual noauth). Entri katalog/extra yang sudah ada menang
  // (dedup per modelStr, termasuk bentuk alias katalog "oc/…" yang
  // kanoniknya sama). Power: override pemilik > auto-promote > label
  // yur registry > heuristik nama; harga tidak diklaim (null).
  const seenCanon = new Set(
    entries.map((x) => `${canonicalProviderId(x.provider, nodePrefixMap)}/${x.model}`)
  );
  for (const provider of listFreeNoAuthLlmProviders({ allConnections })) {
    for (const m of provider.models) {
      if (seenCanon.has(`${provider.id}/${m.id}`)) continue;
      seenCanon.add(`${provider.id}/${m.id}`);
      const modelStr = `${provider.id}/${m.id}`;
      const auto = autoPowerOf(modelStr);
      const yurPower = typeof m.yur?.power === "number" ? m.yur.power : null;
      const power = overrides[modelStr] ?? auto?.power ?? yurPower ?? powerFromModelId(m.id);
      entries.push({
        provider: provider.id, model: m.id, modelStr,
        providerCanon: provider.id,
        power, tier: tierOfPower(power),
        capabilities: Array.isArray(m.yur?.capabilities) && m.yur.capabilities.length
          ? m.yur.capabilities
          : ["chat"],
        contextWindow: m.contextLength ?? null,
        costIn: null, costOut: null, priceKnown: false,
        source: overrides[modelStr] !== undefined ? "override" : (auto ? "auto-promote" : "free-noauth"),
        autoPromote: auto ? { combo: auto.combo, promotedAt: auto.promotedAt } : null,
      });
    }
  }

  // Fase C (smoke test proxy) — seed fail-open bila tangga KOSONG.
  // Instalasi yang hanya punya koneksi OAuth/langganan (mis. Antigravity)
  // tidak punya satu pun entri katalog free dan ladderExtra masih kosong,
  // sehingga auto/smart selalu no_candidate (503) walau ada koneksi yang
  // sehat. Seed HANYA bila entries kosong — tangga yang sudah
  // dikonfigurasi pemilik tidak berubah:
  //   (a) model LLM registry dari provider yang terhubung (kind image/tts/
  //       embedding dilewati; power dari heuristik nama, bukan harga);
  //   (b) model berstatus healthy di health map untuk provider yang
  //       terhubung (menutup model yang upstream layani tapi registry
  //       tidak mendaftarkan — mis. antigravity/gemini-2.5-flash).
  // Filter kesehatan tetap berjalan di buildTierGroups (isRoutable):
  // seed yang mati/kuota-habis/auth-gagal tetap dilewati di sana.
  // CATATAN ToS: seed ini sengaja TIDAK menerapkan excludedFromAuto.
  // Provider tosAvoid (mis. Antigravity) adalah satu-satunya koneksi
  // yang bekerja di instalasi ini; penegakan excludedFromAuto menjadi
  // aturan strategi item 24/25 (default lewati, dengan opt-in pemilik),
  // bukan pemutus total auto-routing.
  if (entries.length === 0) {
    const seed = new Map();
    const addSeed = (provider, model, source) => {
      const modelStr = `${provider}/${model}`;
      if (seed.has(modelStr)) return;
      const auto = autoPowerOf(modelStr);
      const power = overrides[modelStr] ?? auto?.power ?? powerFromModelId(model);
      seed.set(modelStr, {
        provider, model, modelStr,
        providerCanon: canonicalProviderId(provider, nodePrefixMap),
        power, tier: tierOfPower(power),
        capabilities: ["chat"],
        contextWindow: null,
        costIn: null, costOut: null, priceKnown: false,
        source: overrides[modelStr] !== undefined ? "override" : (auto ? "auto-promote" : source),
        autoPromote: auto ? { combo: auto.combo, promotedAt: auto.promotedAt } : null,
      });
    };
    for (const entry of REGISTRY || []) {
      if (!entry?.id || !liveProviders.has(entry.id)) continue;
      for (const m of entry.models || []) {
        if (!m?.id) continue;
        if (m.kind && m.kind !== "llm") continue;
        if (m.imageGen) continue;
        addSeed(entry.id, m.id, "registry");
      }
    }
    try {
      const healthMap = getModelHealthMapSync();
      for (const [key, row] of healthMap) {
        if (row?.status !== "healthy") continue;
        const slash = key.indexOf("/");
        if (slash <= 0) continue;
        const provider = key.slice(0, slash);
        const model = key.slice(slash + 1);
        if (!liveProviders.has(canonicalProviderId(provider, nodePrefixMap))) continue;
        addSeed(provider, model, "health");
      }
    } catch { /* health tak terbaca = seed registry saja */ }
    entries.push(...seed.values());
  }
  return entries;
}

/** Apakah entri ini lolos constraint keras untuk request ini? */
export function passesHardConstraints(entry, req = {}) {
  const caps = new Set((entry.capabilities || []).map((c) => String(c).toLowerCase()));
  // Model media-only (tanpa chat/coding) tidak bisa melayani chat.
  if (req.forChat !== false) {
    const mediaOnly = [...caps].length > 0 && [...caps].every((c) => ["image", "tts", "video", "embedding", "audiooutput", "imageoutput"].includes(c));
    if (mediaOnly) return false;
  }
  // Context window: butuh prompt + jawaban muat (sisa 10% untuk headroom).
  if (req.estPromptTokens && entry.contextWindow) {
    const need = req.estPromptTokens + (req.estCompletionTokens || 1024);
    if (need > entry.contextWindow * 0.9) return false;
  }
  // Tool calling: hanya gugur bila registry menyatakan tools=false.
  if (req.needsTools) {
    try {
      const reg = getCapabilitiesForModel(entry.provider, entry.model);
      if (reg && reg.tools === false) return false;
    } catch { /* registry gagal = fail-open */ }
  }
  // Vision: butuh capability vision di label ATAU registry.
  if (req.needsVision) {
    if (caps.has("vision")) return true;
    try {
      const reg = getCapabilitiesForModel(entry.provider, entry.model);
      if (!reg?.vision) return false;
    } catch { return false; }
  }
  // Input audio / output media: cek label registry.
  if (req.needsAudioInput || req.needsImageOutput || req.needsAudioOutput) {
    try {
      const reg = getCapabilitiesForModel(entry.provider, entry.model);
      if (req.needsAudioInput && !reg?.audioInput) return false;
      if (req.needsImageOutput && !reg?.imageOutput && !caps.has("image")) return false;
      if (req.needsAudioOutput && !reg?.audioOutput && !caps.has("tts")) return false;
    } catch { return false; }
  }
  return true;
}

/** Urutan termurah dulu (harga tak diketahui = dianggap gratis, dicatat). */
export function sortCheapestFirst(entries) {
  const cost = (e) => (e.costIn ?? 0) + (e.costOut ?? 0);
  return [...entries].sort((a, b) => cost(a) - cost(b) || b.power - a.power || String(a.modelStr).localeCompare(String(b.modelStr)));
}

/**
 * Bangun kelompok kandidat per tingkat, dari tingkat awal ke atas.
 * @param {object} opts
 * @returns {Promise<{groups: Array<{tier, models: string[]}>, skippedUnhealthy: string[], skippedMasking: string[], skippedExcluded: string[], excludedFailOpen: boolean, total: number}>}
 */
export async function buildTierGroups({
  startTier = "light",
  requiredCaps = [],
  req = {},
  keyMaxPower = null,
  config = null,
  entries = null,
  healthMap = null,
  maskingMap = null,
  capResolver = null,
} = {}) {
  const cfg = config || (await getRoutingConfig());
  const all = entries || (await loadLadderEntries(cfg));
  const health = healthMap || (() => { try { return getModelHealthMapSync(); } catch { return new Map(); } })();
  const masking = maskingMap || (() => { try { return getMaskingStatusMapSync(); } catch { return new Map(); } })();
  const order = ["light", "medium", "heavy"];
  const startIdx = Math.max(0, order.indexOf(startTier));
  const groups = [];
  const skippedUnhealthy = [];
  const skippedMasking = [];
  const suspectMasking = [];
  const skippedExcluded = [];
  let excludedFailOpenAll = false;
  let subscriptionFirstApplied = false;
  // Fase C (item 25): subscription-first — provider langganan = yang
  // punya koneksi OAuth AKTIF (pemilik login — umumnya langganan
  // berbayar, mis. Antigravity/Claude/Gemini CLI). Hanya dimuat bila
  // flag menyala.
  let subscriptionProviders = null;
  if (cfg.subscriptionFirstEnabled) {
    try {
      const { getProviderConnections } = await import("@/lib/db/index.js");
      const conns = await getProviderConnections({ isActive: true });
      subscriptionProviders = new Set(
        (conns || []).filter((c) => c.authType === "oauth").map((c) => canonicalProviderId(c.provider))
      );
    } catch { subscriptionProviders = new Set(); }
  }
  const needCaps = (requiredCaps || []).map((c) => String(c).toLowerCase());

  for (let ti = startIdx; ti < order.length; ti++) {
    const tier = order[ti];
    let pool = all.filter((e) => e.tier === tier);
    // Fase C (item 25): preset offline — hanya model lokal/node. Filter
    // di sini (SEBELUM fail-open) supaya fail-open tidak membangkitkan
    // model cloud. Tingkat yang kosong dilewati; bila semua kosong,
    // total 0 → classifySmartRequest mengembalikan 503 "tidak ada model
    // lokal" (bukan fail-open ke cloud).
    if (cfg.offlineOnly) {
      pool = pool.filter((e) => LOCAL_PROVIDERS.has(canonicalProviderId(e.providerCanon || e.provider)));
      if (!pool.length) continue;
    }
    if (keyMaxPower !== null && keyMaxPower !== undefined) {
      pool = pool.filter((e) => e.power <= keyMaxPower);
    }
    // Constraint keras dulu, baru capability + kesehatan.
    pool = pool.filter((e) => passesHardConstraints(e, req));
    if (needCaps.length) {
      const kept = [];
      for (const e of pool) {
        let caps;
        if (capResolver) {
          try {
            const resolved = await capResolver(e.provider, e.model);
            caps = new Set([...resolved].map((c) => String(c).toLowerCase()));
          } catch { caps = new Set((e.capabilities || []).map((c) => String(c).toLowerCase())); }
        } else {
          caps = new Set((e.capabilities || []).map((c) => String(c).toLowerCase()));
        }
        // 'chat' selalu dianggap ada untuk model chat; 'coding' dipenuhi
        // model chat umum bila tidak ada label eksplisit (fail-open).
        const ok = needCaps.every((c) => caps.has(c) || (c === "chat" && !caps.has("image") && !caps.has("tts")) || (c === "coding" && caps.has("chat")));
        if (ok) kept.push(e);
      }
      pool = kept;
    }
    // Scan2/4 D — Masking dulu: model PALSU/quarantined dibuang dari
    // pool SEBELUM fail-open kesehatan. Tier yang semua anggotanya
    // palsu = KOSONG, tidak pernah fail-open ke model palsu.
    const unmasked = [];
    for (const e of pool) {
      if (isMaskingBlocked(e.providerCanon || e.provider, e.model, masking)) skippedMasking.push(e.modelStr);
      else unmasked.push(e);
    }
    if (!unmasked.length) continue;
    const healthy = [];
    for (const e of unmasked) {
      // Kesehatan dicocokkan di kunci kanonik provider/model (Fase 6):
      // entri "ag/..." memakai providerCanon "antigravity/...".
      if (isRoutable(e.providerCanon || e.provider, e.model, health)) healthy.push(e);
      else skippedUnhealthy.push(e.modelStr);
    }
    // Fail-open kesehatan hanya di antara yang BUKAN palsu.
    let usable = healthy.length ? healthy : unmasked;
    // Fase C (item 24): tegakkan excludedFromAuto di pemilihan otomatis —
    // provider bertanda (tosAvoid / excludedFromAuto, Fase B) tidak ikut
    // tangga smart kecuali pemilik opt-in (allowExcludedFromAuto).
    // Fail-open: bila penyaringan menghabiskan tingkat ini, pakai semua
    // (di preview ini Antigravity satu-satunya koneksi yang jalan).
    if (!cfg.allowExcludedFromAuto) {
      try {
        const { filterExcludedFromAuto } = await import("./strategies.js");
        const { kept, dropped } = filterExcludedFromAuto(usable.map((e) => e.modelStr));
        if (dropped.length && kept.length) {
          const keptSet = new Set(kept);
          usable = usable.filter((e) => keptSet.has(e.modelStr));
          skippedExcluded.push(...dropped);
        } else if (dropped.length) {
          excludedFailOpenAll = true; // semua terlarang → fail-open, tetap pakai
        }
      } catch { /* penegakan gagal = pakai semua */ }
    }
    // Fase C (item 24): smartStrategy (routing:config) mengurutkan ulang
    // DALAM tiap tingkat — cost-optimized / least-used / headroom dari
    // registry strategi. smart-ladder (default) = termurah dulu. Strategi
    // baru yang flag-nya mati → fallback ke smart-ladder (fail-open).
    // Dynamic import supaya tidak ada siklus statis strategies ↔ ladder.
    let orderedEntries = sortCheapestFirst(usable);
    const smartStrategy = cfg.smartStrategy || "smart-ladder";
    if (["cost-optimized", "least-used", "headroom"].includes(smartStrategy)) {
      const stratEnabled = cfg.strategiesEnabled?.[smartStrategy] !== false;
      if (stratEnabled) {
        try {
          const { sortTierModelsByStrategy } = await import("./strategies.js");
          const costs = new Map(usable.map((e) => [e.modelStr, { total: (e.costIn ?? 0) + (e.costOut ?? 0), known: !!e.priceKnown }]));
          const sorted = await sortTierModelsByStrategy(smartStrategy, usable.map((e) => e.modelStr), { costs });
          const byStr = new Map(usable.map((e) => [e.modelStr, e]));
          const reordered = sorted.map((s) => byStr.get(s)).filter(Boolean);
          if (reordered.length === usable.length) orderedEntries = reordered;
        } catch { /* gagal urut ulang = pakai termurah */ }
      }
    }
    // Fase C (item 25): subscription-first — dalam tiap tingkat, model
    // dari provider langganan (OAuth aktif) didahulukan, urutan relatif
    // di dalam masing-masing kelompok dipertahankan (partisi stabil).
    if (subscriptionProviders && subscriptionProviders.size) {
      const isSub = (e) => subscriptionProviders.has(canonicalProviderId(e.providerCanon || e.provider));
      const subs = orderedEntries.filter(isSub);
      if (subs.length && subs.length < orderedEntries.length) {
        const before = orderedEntries.map((e) => e.modelStr).join(",");
        const rest = orderedEntries.filter((e) => !isSub(e));
        orderedEntries = [...subs, ...rest];
        if (orderedEntries.map((e) => e.modelStr).join(",") !== before) subscriptionFirstApplied = true;
      }
    }
    // CURIGA turun prioritas: partisi stabil ke belakang tier +
    // ditandai di hasil (log/tanda), bukan diblokir keras.
    const isSuspect = (e) => isMaskingSuspect(e.providerCanon || e.provider, e.model, masking);
    const suspects = orderedEntries.filter(isSuspect);
    if (suspects.length) {
      suspectMasking.push(...suspects.map((e) => e.modelStr));
      if (suspects.length < orderedEntries.length) {
        orderedEntries = [...orderedEntries.filter((e) => !isSuspect(e)), ...suspects];
      }
    }
    const ordered = orderedEntries.map((e) => e.modelStr);
    if (ordered.length) groups.push({ tier, models: ordered });
  }
  return { groups, skippedUnhealthy, skippedMasking, suspectMasking, skippedExcluded, excludedFailOpen: excludedFailOpenAll, offlineOnly: !!cfg.offlineOnly, subscriptionFirstApplied, total: groups.reduce((n, g) => n + g.models.length, 0) };
}

/** Daftar tangga untuk dashboard: entri + status kesehatan + harga. */
export async function getLadderView(config = null) {
  const cfg = config || (await getRoutingConfig());
  const [entries, health] = await Promise.all([
    loadLadderEntries(cfg),
    (async () => { try { return getModelHealthMapSync(); } catch { return new Map(); } })(),
  ]);
  return entries.map((e) => {
    const row = health.get(`${e.providerCanon || e.provider}/${e.model}`);
    return {
      ...e,
      health: row?.status || "unknown",
      lastError: row?.lastError || null,
    };
  }).sort((a, b) => a.power - b.power || String(a.modelStr).localeCompare(String(b.modelStr)));
}
