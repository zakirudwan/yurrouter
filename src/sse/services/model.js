// Re-export from open-sse with localDb integration
import { getModelAliases, getComboByName, getProviderNodes, getProviderConnections } from "@/lib/localDb";
import { parseModel as parseModelCore, resolveModelAliasFromMap, getModelInfoCore } from "open-sse/services/model.js";
import { FREE_POOL_COMBO } from "open-sse/services/freePool/service.js";
import REGISTRY from "open-sse/providers/registry/index.js";

// Local provider alias overrides (HMR-friendly, applied on top of open-sse map)
const LOCAL_PROVIDER_ALIASES = {
  xmtp: "xiaomi-tokenplan",
  "xiaomi-tokenplan": "xiaomi-tokenplan",
};

const RESERVED_PROVIDER_PREFIXES = new Set(Object.keys(LOCAL_PROVIDER_ALIASES));
for (const entry of REGISTRY) {
  RESERVED_PROVIDER_PREFIXES.add(entry.id);
  if (entry.alias) RESERVED_PROVIDER_PREFIXES.add(entry.alias);
  for (const alias of entry.aliases || []) RESERVED_PROVIDER_PREFIXES.add(alias);
}

export function parseModel(modelStr) {
  const parsed = parseModelCore(modelStr);
  if (parsed?.providerAlias && LOCAL_PROVIDER_ALIASES[parsed.providerAlias]) {
    return { ...parsed, provider: LOCAL_PROVIDER_ALIASES[parsed.providerAlias] };
  }
  return parsed;
}

/**
 * Resolve model alias from localDb
 */
export async function resolveModelAlias(alias) {
  const aliases = await getModelAliases();
  return resolveModelAliasFromMap(alias, aliases);
}

/**
 * Get full model info (parse or resolve)
 */
export async function getModelInfo(modelStr) {
  // Free-pool combo: reserved name, always a combo (see getComboModels).
  if (modelStr === FREE_POOL_COMBO) {
    return { provider: null, model: modelStr };
  }

  // YurRouter Fase 7 — combo virtual routing: auto/smart ditangani di
  // handleChat (bukan single model); auto/image & auto/tts di-resolve
  // getComboModels ke model media termurah yang sehat.
  if (modelStr === "auto/smart" || modelStr === "auto/image" || modelStr === "auto/tts") {
    return { provider: null, model: modelStr };
  }

  const parsed = parseModel(modelStr);

  if (!parsed.isAlias) {
    // Provider-node prefixes are user-defined. They must not override built-in
    // provider ids/aliases such as `cf`, `cloudflare-ai`, `openai`, or `hf`.
    if (!RESERVED_PROVIDER_PREFIXES.has(parsed.providerAlias)) {
      const openaiNodes = await getProviderNodes({ type: "openai-compatible" });
      const matchedOpenAI = openaiNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedOpenAI) {
        return { provider: matchedOpenAI.id, model: parsed.model };
      }

      const anthropicNodes = await getProviderNodes({ type: "anthropic-compatible" });
      const matchedAnthropic = anthropicNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedAnthropic) {
        return { provider: matchedAnthropic.id, model: parsed.model };
      }

      const embeddingNodes = await getProviderNodes({ type: "custom-embedding" });
      const matchedEmbedding = embeddingNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedEmbedding) {
        return { provider: matchedEmbedding.id, model: parsed.model };
      }
    }
    return {
      provider: parsed.provider,
      model: parsed.model
    };
  }

  // Check if this is a combo name before resolving as alias
  // This prevents combo names from being incorrectly routed to providers
  const combo = await getComboByName(parsed.model);
  if (combo) {
    // Return null provider to signal this should be handled as combo
    // The caller (handleChat) will detect this and handle it as combo
    return { provider: null, model: parsed.model };
  }

  return fallbackToClaudeOAuth(await getModelInfoCore(modelStr, getModelAliases));
}

/**
 * Check if model is a combo and get models list (langkah di-EXPAND:
 * combo-ref diratakan, wildcard diresolusi — lihat comboSteps.js).
 * @param {string} modelStr
 * @param {object} [opts] diteruskan ke expander ({ isComboAllowed, combos })
 * @returns {Promise<string[]|null>} Array of models or null if not a combo
 */
export async function getComboModels(modelStr, opts = {}) {
  // Fase C (item 20): combo virtual quotaShared-* — anggota resolve
  // dinamis dari freeCatalog (pool kuota bersama per provider/model).
  // Bentuk: "quotaShared-<provider>" atau "quotaShared-<provider>/<model>".
  // Dicek SEBELUM pemeriksaan slash (bentuk kedua mengandung "/").
  if (typeof modelStr === "string" && modelStr.startsWith("quotaShared-")) {
    const { resolveQuotaSharedMembers } = await import("@/lib/yur/quotaPool.js");
    const members = await resolveQuotaSharedMembers(modelStr.slice("quotaShared-".length));
    return members.length ? members : null;
  }

  // Free-pool combo: its name carries a slash ("auto/free"), so it must be
  // checked BEFORE the provider/model format check below — otherwise it
  // reads as provider "auto", model "free". Members resolve dynamically
  // from the free-pool catalog (live connection + quota filtered).
  if (modelStr === FREE_POOL_COMBO) {
    const { getFreePoolModels } = await import("open-sse/services/freePool/service.js");
    const members = await getFreePoolModels();
    return members.length ? members : null;
  }

  // YurRouter Fase 7 — colorful routing: auto/image & auto/tts resolve ke
  // model termurah yang sehat dengan capability itu (label bertingkat Fase 7).
  if (modelStr === "auto/image" || modelStr === "auto/tts") {
    const { getColorfulModels } = await import("@/lib/yur/smartRouting.js");
    const members = await getColorfulModels(modelStr === "auto/image" ? "image" : "tts");
    return members.length ? members : null;
  }

  // Only check if it's not in provider/model format
  if (modelStr.includes("/")) return null;

  const expansion = await getComboExpansion(modelStr, opts);
  if (!expansion) return null;
  return expansion.members.length ? expansion.members : null;
}

/**
 * Fase C (item 22) — ekspansi lengkap satu combo: anggota datar + jejak
 * ekspansi combo-ref + peringatan + ref yang diblokir (siklus / tidak
 * diizinkan key). Null bila bukan combo / combo tidak ditemukan.
 * Pemanggil (chat.js) memakai ini supaya route-explain (item 23) bisa
 * menampilkan jalur ekspansi; getComboModels di atas hanya mengambil
 * `members`-nya.
 */
export async function getComboExpansion(modelStr, opts = {}) {
  if (typeof modelStr !== "string" || !modelStr) return null;
  // Fase C (item 20): quotaShared-* tanpa slash resolve dinamis di sini
  // (chat.js memakai getComboExpansion untuk nama tanpa slash). Bentuk
  // berslash ditangani getComboModels di atas. Diutamakan atas combo DB
  // bernama sama — nama ini dicadangkan untuk pool kuota virtual.
  if (modelStr.startsWith("quotaShared-") && !modelStr.includes("/")) {
    const { resolveQuotaSharedMembers } = await import("@/lib/yur/quotaPool.js");
    const members = await resolveQuotaSharedMembers(modelStr.slice("quotaShared-".length));
    if (!members.length) return null;
    return { members, expansion: [{ combo: modelStr, via: "quota-shared" }], warnings: [], blocked: [] };
  }
  if (modelStr.includes("/")) return null;
  const { expandComboByName } = await import("./comboSteps.js");
  const result = await expandComboByName(modelStr, opts);
  if (!result) return null;
  return result;
}

// A bare `claude-*` id infers provider "anthropic" (API key). When no anthropic
// connection is active but a Claude OAuth connection is, use "claude" instead of
// failing with "No active credentials for provider: anthropic" (same idea as the
// Codex-only gpt-* rules in open-sse/services/model.js).
async function fallbackToClaudeOAuth(info) {
  if (info?.provider !== "anthropic") return info;
  const hasActive = async (provider) =>
    (await getProviderConnections({ provider, isActive: true })).length > 0;
  if (await hasActive("anthropic")) return info;
  if (!(await hasActive("claude"))) return info;
  return { ...info, provider: "claude" };
}
