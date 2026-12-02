// Provider summary taxonomy adapted from OmniRoute cc595e50
// (src/app/(dashboard)/dashboard/providers/ProviderSummaryCard.tsx,
// providerCategoryPalette.ts, and CategoryDot.tsx).
// Copyright (c) 2026 Cheaper Inference - Created by Diego Souza.
// Licensed under the MIT License; see LICENSE-OMNIROUTE.
//
// YurRouter mapping notes:
// - Counts always come from YurRouter's visible registry catalog, custom
//   provider nodes, and stored connections. Hidden registry entries and
//   FreeLLMAPI feed rows are not counted here.
// - IDE is the same editor-provider set OmniRoute uses (Cursor/Zed/Trae),
//   all of which exist in YurRouter's registry.
// - YurRouter has no built-in CLIProxyAPI/9router registry entries. Its
//   manually added OpenAI/Anthropic-compatible nodes are both the
//   Compatible providers and the upstream proxy endpoints, so those two
//   categories intentionally share the same node set.
// - Cloud Agent is derived from provider id/name metadata containing
//   "agent", excluding AgentRouter (a model router, not an agent).

export const IDE_PROVIDER_IDS = new Set(["cursor", "zed", "trae"]);

const AUDIO_KINDS = new Set(["tts", "stt", "music"]);
const COMPATIBLE_NODE_TYPES = new Set([
  "openai-compatible",
  "anthropic-compatible",
]);

export const PROVIDER_SUMMARY_CATEGORIES = [
  { id: "all", label: "Total" },
  { id: "oauth", label: "OAuth", marker: { color: "#7ED3A6", shape: "circle" } },
  { id: "ide", label: "IDE", marker: { color: "#FFB59E", shape: "circle" } },
  // "Has Free Tier" (bukan "Free Tier"): chip ini facet isFree/hasFree
  // lintas kategori (111), sedangkan seksi "Free Tier Providers" hanya
  // kategori primer free/freeTier (23) — label sama bikin angka terlihat
  // bertentangan.
  { id: "free", label: "Has Free Tier", marker: { color: "#A8C7E8", shape: "circle" } },
  { id: "no-auth", label: "No Auth", marker: { color: "#8EA2F2", shape: "square" } },
  {
    id: "upstream-proxy",
    label: "Upstream Proxy",
    marker: { color: "#A8C7E8", shape: "square" },
  },
  { id: "apikey", label: "API Key", marker: { color: "#6B8CFF", shape: "circle" } },
  { id: "compatible", label: "Compatible", marker: { color: "#FFA8C5", shape: "circle" } },
  { id: "webcookie", label: "Web Cookie", marker: { color: "#D8C7A3", shape: "circle" } },
  { id: "search", label: "Search", marker: { color: "#B7B56B", shape: "square" } },
  { id: "webfetch", label: "Web Fetch", marker: { color: "#F49AC1", shape: "square" } },
  { id: "audio", label: "Audio", marker: { color: "#E8A0A8", shape: "circle" } },
  { id: "local", label: "Local", marker: { color: "#FFD166", shape: "circle" } },
  { id: "cloudagent", label: "Cloud Agent", marker: { color: "#D8C7A3", shape: "square" } },
];

export const PROVIDER_MEDIA_FILTERS = [
  { id: "image", label: "Image", icon: "image" },
  { id: "video", label: "Video", icon: "videocam" },
  { id: "music", label: "Music", icon: "music_note" },
  { id: "tts", label: "Text→Speech", icon: "record_voice_over" },
  { id: "stt", label: "Speech→Text", icon: "hearing" },
  { id: "embedding", label: "Embedding", icon: "scatter_plot" },
];

export function isCompatibleProviderNode(node) {
  return COMPATIBLE_NODE_TYPES.has(node?.type);
}

function serviceKinds(provider) {
  return Array.isArray(provider?.serviceKinds) ? provider.serviceKinds : ["llm"];
}

function isCloudAgentProvider(provider) {
  if (!provider || provider.id === "agentrouter") return false;
  return /agent/i.test(`${provider.id || ""} ${provider.name || ""}`);
}

/**
 * Whether a provider belongs to a summary category.
 *
 * `kind` distinguishes registry catalog entries from custom compatible
 * nodes and FreeLLMAPI feed rows. FreeLLMAPI rows only belong to Total;
 * they are not registry providers and must not inflate category counts.
 */
export function matchesProviderCategory(provider, categoryId, kind = "registry") {
  if (categoryId === "all") return true;
  if (kind === "compatible") {
    return categoryId === "compatible" || categoryId === "upstream-proxy";
  }
  if (kind !== "registry" || !provider) return false;

  const kinds = serviceKinds(provider);
  switch (categoryId) {
    case "oauth":
      return provider.category === "oauth";
    case "ide":
      return IDE_PROVIDER_IDS.has(provider.id);
    case "free":
      return (
        provider.isFree === true ||
        provider.hasFree === true ||
        provider.category === "free" ||
        provider.category === "freeTier"
      );
    case "no-auth":
      return provider.noAuth === true;
    case "upstream-proxy":
    case "compatible":
      return false;
    case "apikey":
      return provider.category === "apikey";
    case "webcookie":
      return provider.category === "webCookie";
    case "search":
      return kinds.includes("webSearch");
    case "webfetch":
      return kinds.includes("webFetch");
    case "audio":
      return kinds.some((kindName) => AUDIO_KINDS.has(kindName));
    case "local":
      return provider.isLocal === true;
    case "cloudagent":
      return isCloudAgentProvider(provider);
    default:
      return true;
  }
}

export function matchesProviderMediaKind(provider, mediaKind, kind = "registry") {
  if (!mediaKind) return true;
  if (kind !== "registry" || !provider) return false;
  return serviceKinds(provider).includes(mediaKind);
}

/**
 * Build configured/total stats for every summary category.
 *
 * `catalog` should already exclude hidden entries. `configuredProviderIds`
 * is a Set of provider ids with at least one stored connection.
 */
export function buildProviderSummaryStats({
  catalog = [],
  providerNodes = [],
  configuredProviderIds = new Set(),
} = {}) {
  const compatibleNodes = providerNodes.filter(isCompatibleProviderNode);
  const stats = {};

  for (const category of PROVIDER_SUMMARY_CATEGORIES) {
    if (category.id === "all") {
      const visibleIds = new Set([
        ...catalog.map((provider) => provider.id),
        ...compatibleNodes.map((node) => node.id),
      ]);
      stats.all = {
        total: catalog.length + compatibleNodes.length,
        configured: [...configuredProviderIds].filter((id) => visibleIds.has(id)).length,
      };
      continue;
    }

    if (category.id === "compatible" || category.id === "upstream-proxy") {
      stats[category.id] = {
        total: compatibleNodes.length,
        configured: compatibleNodes.filter((node) => configuredProviderIds.has(node.id)).length,
      };
      continue;
    }

    let total = 0;
    let configured = 0;
    for (const provider of catalog) {
      if (!matchesProviderCategory(provider, category.id)) continue;
      total += 1;
      if (configuredProviderIds.has(provider.id)) configured += 1;
    }
    stats[category.id] = { total, configured };
  }

  return stats;
}
