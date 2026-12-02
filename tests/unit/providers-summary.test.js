// YurRouter — Omni-style Providers summary taxonomy/counts.
// Run: cd tests && npx vitest run unit/providers-summary.test.js

import { describe, expect, it } from "vitest";
import {
  PROVIDER_MEDIA_FILTERS,
  PROVIDER_SUMMARY_CATEGORIES,
  buildProviderSummaryStats,
  matchesProviderCategory,
  matchesProviderMediaKind,
} from "../../src/app/(dashboard)/dashboard/providers/providerSummary.js";

const catalog = [
  { id: "antigravity", name: "Antigravity", category: "oauth", serviceKinds: ["llm"] },
  { id: "cursor", name: "Cursor", category: "oauth", serviceKinds: ["llm"] },
  {
    id: "free-one",
    name: "Free One",
    category: "apikey",
    isFree: true,
    noAuth: true,
    serviceKinds: ["llm", "webSearch"],
  },
  {
    id: "cookie-one",
    name: "Cookie One",
    category: "webCookie",
    serviceKinds: ["llm", "webFetch", "tts"],
  },
  {
    id: "ollama-local",
    name: "Ollama Local",
    category: "apikey",
    isLocal: true,
    serviceKinds: ["llm", "embedding"],
  },
  {
    id: "devin-cli",
    name: "Devin CLI Agent",
    category: "apikey",
    serviceKinds: ["llm"],
  },
  {
    id: "agentrouter",
    name: "AgentRouter",
    category: "apikey",
    serviceKinds: ["llm"],
  },
];

const providerNodes = [
  { id: "node-openai", type: "openai-compatible", name: "My Proxy" },
  { id: "node-embed", type: "embedding", name: "Embedding node" },
];

describe("provider summary taxonomy", () => {
  it("keeps the Omni category and media order", () => {
    expect(PROVIDER_SUMMARY_CATEGORIES.map((category) => category.id)).toEqual([
      "all",
      "oauth",
      "ide",
      "free",
      "no-auth",
      "upstream-proxy",
      "apikey",
      "compatible",
      "webcookie",
      "search",
      "webfetch",
      "audio",
      "local",
      "cloudagent",
    ]);
    // Chip free = facet hasFree lintas kategori; labelnya dibedakan dari
    // seksi "Free Tier Providers" (kategori primer) supaya angka 111 vs
    // 23 tidak terlihat bertentangan.
    expect(PROVIDER_SUMMARY_CATEGORIES.find((c) => c.id === "free")?.label)
      .toBe("Has Free Tier");
    expect(PROVIDER_MEDIA_FILTERS.map((filter) => filter.id)).toEqual([
      "image",
      "video",
      "music",
      "tts",
      "stt",
      "embedding",
    ]);
  });

  it("derives categories from YurRouter metadata", () => {
    const byId = Object.fromEntries(catalog.map((provider) => [provider.id, provider]));
    expect(matchesProviderCategory(byId.cursor, "ide")).toBe(true);
    expect(matchesProviderCategory(byId["free-one"], "free")).toBe(true);
    expect(matchesProviderCategory(byId["free-one"], "no-auth")).toBe(true);
    expect(matchesProviderCategory(byId["free-one"], "search")).toBe(true);
    expect(matchesProviderCategory(byId["cookie-one"], "webcookie")).toBe(true);
    expect(matchesProviderCategory(byId["cookie-one"], "webfetch")).toBe(true);
    expect(matchesProviderCategory(byId["cookie-one"], "audio")).toBe(true);
    expect(matchesProviderCategory(byId["ollama-local"], "local")).toBe(true);
    expect(matchesProviderCategory(byId["devin-cli"], "cloudagent")).toBe(true);
    expect(matchesProviderCategory(byId.agentrouter, "cloudagent")).toBe(false);
  });

  it("maps compatible nodes to both Compatible and Upstream Proxy", () => {
    expect(matchesProviderCategory(null, "compatible", "compatible")).toBe(true);
    expect(matchesProviderCategory(null, "upstream-proxy", "compatible")).toBe(true);
    expect(matchesProviderCategory(null, "oauth", "compatible")).toBe(false);
    expect(matchesProviderCategory(null, "free", "freellmapi")).toBe(false);
  });

  it("matches media kinds only for registry providers", () => {
    expect(matchesProviderMediaKind(catalog[3], "tts")).toBe(true);
    expect(matchesProviderMediaKind(catalog[3], "image")).toBe(false);
    expect(matchesProviderMediaKind(null, "tts", "compatible")).toBe(false);
    expect(matchesProviderMediaKind(null, null, "compatible")).toBe(true);
  });

  it("counts visible catalog plus compatible nodes, excluding embedding nodes", () => {
    const stats = buildProviderSummaryStats({
      catalog,
      providerNodes,
      configuredProviderIds: new Set(["antigravity", "node-openai", "hidden-one"]),
    });

    expect(stats.all).toEqual({ configured: 2, total: 8 });
    expect(stats.oauth).toEqual({ configured: 1, total: 2 });
    expect(stats.ide).toEqual({ configured: 0, total: 1 });
    expect(stats.free).toEqual({ configured: 0, total: 1 });
    expect(stats["no-auth"]).toEqual({ configured: 0, total: 1 });
    expect(stats.compatible).toEqual({ configured: 1, total: 1 });
    expect(stats["upstream-proxy"]).toEqual(stats.compatible);
    expect(stats.apikey).toEqual({ configured: 0, total: 4 });
    expect(stats.webcookie).toEqual({ configured: 0, total: 1 });
    expect(stats.search).toEqual({ configured: 0, total: 1 });
    expect(stats.webfetch).toEqual({ configured: 0, total: 1 });
    expect(stats.audio).toEqual({ configured: 0, total: 1 });
    expect(stats.local).toEqual({ configured: 0, total: 1 });
    expect(stats.cloudagent).toEqual({ configured: 0, total: 1 });
  });
});
