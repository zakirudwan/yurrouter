// Pemilih model v2 — port perilaku ModelSelectModal legacy
// (src/shared/components/ModelSelectModal.js, repo yang sama) ke data
// API, tanpa mengimpor katalog statis/registry ke bundle Svelte:
//   GET /api/providers?catalog=1  koneksi + metadata provider ramping
//   GET /api/combos               grup Combos (selalu pertama)
//   GET /api/provider-nodes       node OpenAI/Anthropic-compatible
//   GET /api/models               katalog statis + caps + kind
//   GET /api/models/custom        model custom terdaftar
//   GET /api/models/disabled      model yang dinonaktifkan
//   GET /api/models/alias         alias model (modelAliases legacy)
//   GET /api/providers/:id/models katalog live per akun, HANYA untuk
//                                 provider katalog-live legacy
// Nilai model = "alias/model-id" persis legacy (alias = uiAlias||alias
// dari katalog; nama combo tanpa "/" untuk grup Combos).
//
// Perbedaan yang disengaja dari modal legacy:
// - kind/caps dibaca dari /api/models (field aditif), bukan
//   getModelsByProviderId + useModelCaps lokal.
// - Placeholder node compatible tidak langsung dipilih; ia mengisi
//   kolom manual di modal supaya id-nya diedit dulu.
//
// Urutan provider = urutan registry persis: array katalog dari
// /api/providers?catalog=1 adalah REGISTRY.map(...) di server
// (getProviderCatalog), jadi indeks katalog = posisi registry.
// Bukan kategori/priority/nama. Provider di luar registry (node
// compatible, koneksi provider tak dikenal) sesudahnya, urutan
// kemunculan pertamanya dipertahankan (sort stabil).

import {
  parseSearchQuery,
  matchesSearch,
} from "../../../src/shared/utils/modelSearchFilter.js";
import { getDeactivatedProviderIds } from "../../../src/shared/utils/connectionStatus.js";
import { applyQoderModelNames } from "../../../src/shared/utils/providerCustomModels.js";
import {
  isOpenAICompatibleProvider,
  isAnthropicCompatibleProvider,
} from "../../../src/shared/constants/providerMeta.js";
import {
  normalizeModelIdForAllowlist,
  explicitEnabledCandidates,
  explicitEnabledSet,
  disabledSetFor,
} from "../../../src/shared/utils/modelAllowlist.js";

export { parseSearchQuery, matchesSearch };

// Sama dengan LIVE_CATALOG_PROVIDERS di
// src/shared/utils/selectableModels.js — modul itu tidak bisa diimpor
// (menarik registry lewat alias @/), jadi daftarnya disalin di sini.
// Sinkronkan bila provider katalog-live berubah.
export const LIVE_CATALOG_PROVIDERS = [
  "cursor",
  "cline",
  "clinepass",
  "zed",
  "claude",
  "commandcode",
];

const TYPED_KINDS = new Set([
  "image",
  "tts",
  "stt",
  "embedding",
  "imageToText",
  "systemone",
]);

const modelKind = (m) => m?.kind || m?.type || null;
const aliasOf = (entry) => entry?.alias || entry?.id;

/** Caps yang dibawa baris katalog live (field isVL/isReasoning). */
function liveModelCaps(model) {
  if (!model || typeof model !== "object") return undefined;
  const { isVL, isReasoning, contextLength, maxTokens } = model;
  if (
    isVL === undefined &&
    isReasoning === undefined &&
    contextLength === undefined &&
    maxTokens === undefined
  ) {
    return undefined;
  }
  return {
    vision: isVL === true,
    reasoning: isReasoning === true,
    contextWindow: contextLength,
    maxOutput: maxTokens,
  };
}

/**
 * Bangun grup model siap render dari data API mentah.
 * @returns {{ combos: object[], groups: object[] }} grup provider
 *   terurut; tiap model { id, name, value, kind, isCustom,
 *   isPlaceholder, caps }.
 */
export function buildModelGroups(data, { kindFilter = null, capFilter = null } = {}) {
  const connections = Array.isArray(data?.connections) ? data.connections : [];
  const catalog = Array.isArray(data?.catalog) ? data.catalog : [];
  const providerNodes = Array.isArray(data?.providerNodes) ? data.providerNodes : [];
  const customModels = Array.isArray(data?.customModels) ? data.customModels : [];
  const disabledModels = data?.disabledModels || {};
  const modelAliases = data?.modelAliases || {};
  const liveByProvider = data?.liveModelsByProvider || {};

  const catalogById = new Map(catalog.filter((p) => p?.id).map((p) => [p.id, p]));
  // Posisi registry = indeks katalog (lihat kepala berkas). Id
  // duplikat (seharusnya tidak ada) memakai kemunculan pertama.
  const registryIndex = new Map();
  catalog.forEach((p, i) => {
    if (p?.id && !registryIndex.has(p.id)) registryIndex.set(p.id, i);
  });

  // Katalog statis dikunci field provider /api/models (= alias registry
  // r.alias, yang selalu id atau uiAlias). Satu entri katalog membaca
  // kunci id + aliasnya; tabrakan mmf (id provider mmf = alias
  // mimo-free) memang menampilkan daftar yang sama di legacy juga.
  const staticByKey = new Map();
  const capsByValue = new Map();
  for (const row of data?.staticModels || []) {
    if (!row?.provider || !row?.model) continue;
    if (!staticByKey.has(row.provider)) staticByKey.set(row.provider, []);
    staticByKey.get(row.provider).push({
      id: row.model,
      name: row.name || row.model,
      kind: row.kind || null,
      caps: row.caps || undefined,
    });
    if (row.caps) {
      if (row.routedModel) capsByValue.set(row.routedModel, row.caps);
      if (row.fullModel) capsByValue.set(row.fullModel, row.caps);
    }
  }
  const staticFor = (entry) => {
    const seen = new Set();
    const out = [];
    for (const key of new Set([entry.id, aliasOf(entry)])) {
      for (const m of staticByKey.get(key) || []) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  };

  const deactivated = getDeactivatedProviderIds(connections);
  const activeConnections = connections.filter((c) => {
    if (!c || c.isActive === false) return false;
    if (!kindFilter) return true;
    const kinds = catalogById.get(c.provider)?.serviceKinds || ["llm"];
    return kinds.includes(kindFilter);
  });

  const providerIds = new Set(activeConnections.map((c) => c.provider).filter(Boolean));
  // Provider tanpa auth (opencode, pollinations, …) selalu ditawarkan.
  for (const entry of catalog) {
    if (!entry.noAuth || entry.hidden) continue;
    if (kindFilter && !(entry.serviceKinds || ["llm"]).includes(kindFilter)) continue;
    providerIds.add(entry.id);
  }
  // Node compatible dengan model custom tetap bisa dipilih walau tanpa
  // koneksi kunci (endpoint lokal/self-hosted), khusus pemilih LLM.
  if (!kindFilter) {
    const nodeIds = new Set(providerNodes.map((n) => n?.id).filter(Boolean));
    for (const m of customModels) {
      const alias = m?.providerAlias;
      if (
        alias &&
        (isOpenAICompatibleProvider(alias) || isAnthropicCompatibleProvider(alias)) &&
        nodeIds.has(alias)
      ) {
        providerIds.add(alias);
      }
    }
  }
  for (const id of deactivated) providerIds.delete(id);

  const filterByKind = (models) => {
    if (!kindFilter) {
      return models.filter(
        (m) => m.isPlaceholder || m.isCustom || !modelKind(m) || modelKind(m) === "llm"
      );
    }
    if (!TYPED_KINDS.has(kindFilter)) return models;
    return models.filter((m) => m.isPlaceholder || modelKind(m) === kindFilter);
  };

  const groups = [];
  for (const providerId of providerIds) {
    const entry = catalogById.get(providerId) || { id: providerId, name: providerId };
    const alias = aliasOf(entry);
    const isCompatible =
      isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
    let group = null;

    if (isCompatible) {
      // Node compatible hanya LLM; pemilih kind bertipe melewatinya.
      if (kindFilter && TYPED_KINDS.has(kindFilter)) continue;
      const connection =
        activeConnections.find((c) => c.provider === providerId) ||
        connections.find((c) => c.provider === providerId);
      const node = providerNodes.find((n) => n.id === providerId);
      const prefix =
        connection?.providerSpecificData?.prefix || node?.prefix || providerId;
      // Alias + custom disimpan dengan providerId mentah sebagai kunci,
      // nilai tampil memakai prefix node.
      const nodeModels = Object.entries(modelAliases)
        .filter(([, full]) => typeof full === "string" && full.startsWith(`${providerId}/`))
        .map(([aliasName, full]) => {
          const id = full.slice(providerId.length + 1);
          return { id, name: aliasName, value: `${prefix}/${id}`, caps: capsByValue.get(full) };
        });
      const seen = new Set(nodeModels.map((m) => m.value));
      const registered = customModels
        .filter((m) => m?.providerAlias === providerId && m?.id)
        .map((m) => ({
          id: m.id,
          name: m.name || m.id,
          value: `${prefix}/${m.id}`,
          kind: modelKind(m),
          isCustom: true,
          caps: m.caps || capsByValue.get(`${providerId}/${m.id}`),
        }))
        .filter((m) => !seen.has(m.value));
      const merged = [...nodeModels, ...registered];
      group = {
        providerId,
        name: node?.name || connection?.name || entry.name || providerId,
        alias: prefix,
        color: entry.color || null,
        category: "compatible",
        priority: 999,
        models: merged.length
          ? merged
          : [
              {
                id: `__placeholder__${providerId}`,
                name: `${prefix}/model-id`,
                value: `${prefix}/model-id`,
                isPlaceholder: true,
              },
            ],
      };
    } else {
      const live = Array.isArray(liveByProvider[providerId])
        ? liveByProvider[providerId]
        : [];
      const base = live.length
        ? live
            .filter((m) => m?.id)
            .map((m) => ({
              id: m.id,
              name: m.name || m.id,
              kind: modelKind(m),
              caps: liveModelCaps(m) || capsByValue.get(`${alias}/${m.id}`),
            }))
        : staticFor(entry);
      const baseIds = new Set(base.map((m) => m.id));

      const aliasModels = Object.entries(modelAliases)
        .filter(([, full]) => typeof full === "string" && full.startsWith(`${alias}/`))
        .map(([aliasName, full]) => {
          const id = full.slice(alias.length + 1);
          return { id, name: aliasName, value: full, caps: capsByValue.get(full) };
        });
      // Provider passthrough menampilkan alias bernama; provider biasa
      // hanya alias yang namanya = id model (pola tombol Add Model),
      // atau semua alias bila tidak ada katalog statis/live.
      const visibleAliases = entry.passthroughModels
        ? aliasModels
        : aliasModels.filter(
            (m) => (base.length === 0 || m.name === m.id) && !baseIds.has(m.id)
          );
      const aliasIds = new Set(visibleAliases.map((m) => m.id));
      const registered = customModels
        .filter(
          (m) =>
            m?.providerAlias === alias &&
            m?.id &&
            !baseIds.has(m.id) &&
            !aliasIds.has(m.id)
        )
        .map((m) => ({
          id: m.id,
          name: m.name || m.id,
          value: `${alias}/${m.id}`,
          kind: modelKind(m),
          isCustom: true,
          caps: m.caps || capsByValue.get(`${alias}/${m.id}`),
        }));

      const customValues = new Set(
        customModels
          .filter((m) => m?.providerAlias === alias && m?.id)
          .map((m) => `${alias}/${m.id}`)
      );
      const baseModels = applyQoderModelNames(base, customModels, alias).map((m) => ({
        ...m,
        value: `${alias}/${m.id}`,
        // Baris /api/models sudah memuat model custom LLM; tandai
        // supaya label "custom" tetap muncul seperti legacy.
        isCustom: customValues.has(`${alias}/${m.id}`) || undefined,
      }));
      // Passthrough legacy: custom + alias bernama dulu, hardcoded
      // mengisi sisanya (alias menang atas nama katalog untuk nilai
      // yang sama). Provider biasa: katalog dulu.
      const merged = entry.passthroughModels
        ? [...registered, ...visibleAliases, ...baseModels]
        : [
            ...baseModels,
            ...visibleAliases.filter((m) => !baseIds.has(m.id)),
            ...registered,
          ];
      const seen = new Set();
      const deduped = merged.filter((m) => {
        if (seen.has(m.value)) return false;
        seen.add(m.value);
        return true;
      });
      group = {
        providerId,
        name: entry.name || providerId,
        alias,
        color: entry.color || null,
        category: entry.category || "other",
        priority: entry.priority ?? 999,
        models: filterByKind(deduped),
      };
    }

    if (!group || group.models.length === 0) continue;

    // Batch D paritas legacy Batch B (selectableModels): disabled
    // ternormalisasi kunci providerId+alias+group.alias(prefix node)
    // + prefix koneksi; enabled hanya menyaring bila SEMUA koneksi
    // aktif explicit (ada passthrough = anti-merge, daftar utuh),
    // kandidat enabled non-katalog ditambah (picker LLM saja),
    // explicit semua invalid = nol model (placeholder ikut hilang).
    const providerConns = activeConnections.filter((c) => c.provider === providerId);
    const knownPrefixes = [...new Set([
      providerId, aliasOf(entry), group.alias,
      ...providerConns.map((c) => c?.providerSpecificData?.prefix),
    ].filter((prefix) => typeof prefix === "string" && prefix.trim())
      .map((prefix) => prefix.trim()))];
    const disabledSet = disabledSetFor(disabledModels, knownPrefixes);
    if (disabledSet.size > 0) {
      group.models = group.models.filter((m) => !disabledSet.has(
        normalizeModelIdForAllowlist(m.id, knownPrefixes)));
    }
    const enabledSet = explicitEnabledSet(providerConns, knownPrefixes);
    if (enabledSet !== null) {
      group.models = group.models.filter((m) =>
        enabledSet.has(normalizeModelIdForAllowlist(m.id, knownPrefixes))
        || enabledSet.has(normalizeModelIdForAllowlist(m.value, knownPrefixes)));
      if (!kindFilter) {
        const present = new Set(group.models.map((m) =>
          normalizeModelIdForAllowlist(m.id, knownPrefixes)));
        const alias = group.alias || aliasOf(entry) || providerId;
        for (const candidate of explicitEnabledCandidates(providerConns, knownPrefixes) || []) {
          const normalized = normalizeModelIdForAllowlist(candidate, knownPrefixes);
          if (!normalized || present.has(normalized) || disabledSet.has(normalized)) continue;
          present.add(normalized);
          group.models.push({
            id: candidate, name: candidate, value: `${alias}/${candidate}`,
          });
        }
      }
    }
    if (capFilter) {
      group.models = group.models.filter((m) => m.caps?.[capFilter] === true);
    }
    if (group.models.length) groups.push(group);
  }

  // Urutan registry persis; di luar registry di belakang dengan
  // urutan kemunculan pertama (Array.prototype.sort stabil).
  groups.sort(
    (a, b) =>
      (registryIndex.get(a.providerId) ?? Infinity) -
      (registryIndex.get(b.providerId) ?? Infinity)
  );

  return {
    // Combo disembunyikan pada pemilih kind/cap (combo itu LLM saja).
    combos:
      kindFilter || capFilter
        ? []
        : (Array.isArray(data?.combos) ? data.combos : []).filter((c) => c?.name),
    groups,
  };
}

/**
 * Saring grup + combo menurut query pencarian legacy (substring,
 * eksklusi !token/-token, /regex/). Model terpilih mengambang ke atas
 * grupnya, sama seperti sortModels modal legacy.
 */
export function filterModelGroups({ combos, groups }, query, selectedValues = []) {
  const parsed = parseSearchQuery(query);
  const selected = new Set(selectedValues);
  const sortModels = (models) => [
    ...models
      .filter((m) => selected.has(m.value))
      .sort((a, b) => a.name.localeCompare(b.name)),
    ...models
      .filter((m) => !selected.has(m.value))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
  if (parsed.isEmpty) {
    return {
      combos,
      groups: groups.map((g) => ({ ...g, models: sortModels(g.models) })),
    };
  }
  const filteredCombos = combos.filter((c) => matchesSearch(c.name, parsed));
  const filteredGroups = [];
  for (const group of groups) {
    const providerMatches = matchesSearch(group.name, parsed);
    const models = group.models.filter((m) => {
      if (matchesSearch(m, parsed)) return true;
      if (providerMatches) {
        return parsed.negativeTerms.length
          ? matchesSearch(m, { ...parsed, positiveTerms: [] })
          : true;
      }
      return false;
    });
    if (models.length) {
      filteredGroups.push({ ...group, models: sortModels(models) });
    }
  }
  return { combos: filteredCombos, groups: filteredGroups };
}

// ─── Pemuatan data (cache modul, pola useModelCaps legacy) ───────────

let cache = null;
let inflight = null;
let revalidating = null;
// Nomor urut muatan penuh terakhir yang dimulai; hasil muatan lama
// yang selesai belakangan (atau sesudah invalidate) tidak boleh
// menimpa cache yang lebih baru.
let loadSeq = 0;

const customFingerprint = (models) => JSON.stringify(models ?? []);
// Batch D: cache juga tidak buta terhadap disabledModels dan
// enabledModels/isActive koneksi yang diubah dari halaman lain —
// probe disabled + providers, fingerprint hanya field allowlist
// koneksi (bukan seluruh payload, supaya perubahan tak relevan
// tidak memicu muat ulang penuh).
const disabledFingerprint = (disabled) => JSON.stringify(disabled ?? {});
const nodesFingerprint = (nodes) => JSON.stringify(
  (Array.isArray(nodes) ? nodes : []).map((n) => [
    n?.id, n?.name ?? null, n?.prefix ?? null, n?.type ?? null,
  ]),
);
const connectionsFingerprint = (connections) => JSON.stringify(
  (Array.isArray(connections) ? connections : []).map((c) => [
    c?.id, c?.provider, c?.isActive !== false,
    c?.providerSpecificData?.enabledModels ?? null,
    c?.providerSpecificData?.prefix ?? null,
  ]),
);

async function fetchJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `Permintaan gagal (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}
const fetchOr = (path, fallback) => fetchJson(path).catch(() => fallback);

async function fetchAllModelPickerData() {
  const [providers, staticData, combosData, nodesData, customData, disabledData, aliasData] =
    await Promise.all([
      fetchJson("/api/providers?catalog=1"),
      fetchJson("/api/models"),
      fetchOr("/api/combos", { combos: [] }),
      fetchOr("/api/provider-nodes", { nodes: [] }),
      fetchOr("/api/models/custom", { models: [] }),
      fetchOr("/api/models/disabled", { disabled: {} }),
      fetchOr("/api/models/alias", { aliases: {} }),
    ]);
  const connections = Array.isArray(providers?.connections)
    ? providers.connections
    : [];
  // Katalog live per akun untuk provider katalog-live saja; hasil
  // digabung per provider dan didedupe per id (nilai pemilih sama
  // untuk semua akun provider itu).
  const liveEntries = await Promise.all(
    LIVE_CATALOG_PROVIDERS.map(async (providerId) => {
      const ids = connections
        .filter((c) => c?.provider === providerId && c.isActive !== false && c.id)
        .map((c) => c.id);
      if (!ids.length) return [providerId, []];
      const lists = await Promise.all(
        ids.map((id) =>
          fetchOr(`/api/providers/${encodeURIComponent(id)}/models`, { models: [] })
            .then((d) => (Array.isArray(d?.models) ? d.models : []))
        )
      );
      const seen = new Set();
      const models = lists.flat().filter((m) => {
        if (!m?.id || seen.has(m.id)) return false;
        seen.add(m.id);
        return true;
      });
      return [providerId, models];
    })
  );
  return {
    connections,
    catalog: Array.isArray(providers?.catalog) ? providers.catalog : [],
    combos: Array.isArray(combosData?.combos) ? combosData.combos : [],
    providerNodes: Array.isArray(nodesData?.nodes) ? nodesData.nodes : [],
    customModels: Array.isArray(customData?.models) ? customData.models : [],
    disabledModels: disabledData?.disabled || {},
    modelAliases: aliasData?.aliases || {},
    staticModels: Array.isArray(staticData?.models) ? staticData.models : [],
    liveModelsByProvider: Object.fromEntries(liveEntries),
  };
}

function startLoad() {
  const seq = ++loadSeq;
  const promise = fetchAllModelPickerData()
    .then((data) => {
      if (seq === loadSeq) cache = data;
      return data;
    })
    .finally(() => {
      if (inflight === promise) inflight = null;
    });
  inflight = promise;
  return promise;
}

/**
 * Muat semua sumber pemilih sekali, lalu pakai cache. Kegagalan
 * sumber pendukung (combo/custom/disabled/alias/node) tidak fatal —
 * sama seperti modal legacy yang menelan error fetch-nya; kegagalan
 * /api/providers atau /api/models diteruskan ke pemanggil.
 *
 * Cache tidak buta terhadap perubahan model custom dari halaman
 * lain (mis. halaman provider legacy / tab lain): tiap panggilan
 * dengan cache terisi mem-probe GET /api/models/custom saja, dan
 * hanya memuat ulang penuh bila daftarnya berubah dari cache
 * (tambah/hapus/ubah). Probe gagal -> cache lama tetap dipakai,
 * pemilih tidak rusak karenanya. revalidateCustom:false untuk
 * pemanggil yang memang mau cache apa adanya.
 */
export function loadModelPickerData({ force = false, revalidateCustom = true } = {}) {
  if (force) return startLoad();
  if (inflight) return inflight;
  if (!cache) return startLoad();
  if (!revalidateCustom) return Promise.resolve(cache);
  if (revalidating) return revalidating;
  const snapshot = cache;
  const promise = (async () => {
    let freshCustom;
    let freshDisabled;
    let freshProviders;
    let freshNodes;
    try {
      [freshCustom, freshDisabled, freshProviders, freshNodes] = await Promise.all([
        fetchJson("/api/models/custom"),
        fetchJson("/api/models/disabled"),
        fetchJson("/api/providers?catalog=1"),
        fetchJson("/api/provider-nodes"),
      ]);
    } catch {
      return cache ?? snapshot;
    }
    // Di-invalidate/diganti selama probe: hormati keadaan terbaru.
    if (!cache) return startLoad();
    if (cache !== snapshot) return cache;
    const models = Array.isArray(freshCustom?.models) ? freshCustom.models : [];
    if (
      customFingerprint(models) === customFingerprint(snapshot.customModels)
      && disabledFingerprint(freshDisabled?.disabled) === disabledFingerprint(snapshot.disabledModels)
      && connectionsFingerprint(freshProviders?.connections) === connectionsFingerprint(snapshot.connections)
      && nodesFingerprint(freshNodes?.nodes) === nodesFingerprint(snapshot.providerNodes)
    ) {
      return snapshot;
    }
    try {
      return await startLoad();
    } catch {
      // Muat ulang gagal: daftar lama lebih berguna daripada error;
      // cache tidak tertimpa, bukaan berikutnya mem-probe lagi.
      return snapshot;
    }
  })().finally(() => {
    if (revalidating === promise) revalidating = null;
  });
  revalidating = promise;
  return promise;
}

/** Buang cache (mis. setelah combo/model custom berubah). */
export function invalidateModelPickerData() {
  cache = null;
  // Muatan yang sedang jalan tidak boleh mengisi ulang cache dengan
  // data dari sebelum invalidate, dan pemanggil berikutnya tidak
  // boleh menerima hasil muatan lama itu.
  loadSeq++;
  inflight = null;
}
