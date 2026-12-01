// YurRouter Fase 0 — skema metadata provider.
import { describe, expect, it } from "vitest";

import {
  resolveProviderServiceKinds,
  collectProviderBaseUrls,
  isLocalProvider,
  isFreeProvider,
  getProviderMetadata,
  getCategoryLabel,
  PROVIDER_CATEGORY_IDS,
} from "../../src/lib/yur/providerMetadata.js";
import { PROVIDER_CATEGORIES } from "../../src/shared/constants/providerMeta.js";

describe("resolveProviderServiceKinds", () => {
  it("defaults to llm without declarations or media configs", () => {
    expect(resolveProviderServiceKinds({ id: "x" })).toEqual(["llm"]);
    expect(resolveProviderServiceKinds({})).toEqual(["llm"]);
  });

  it("keeps declared kinds", () => {
    expect(resolveProviderServiceKinds({ serviceKinds: ["llm", "imageToText"] }).sort())
      .toEqual(["imageToText", "llm"]);
  });

  it("derives kinds from media configs (openrouter case: +image)", () => {
    const kinds = resolveProviderServiceKinds({
      id: "openrouter",
      serviceKinds: ["llm"],
      imageConfig: { baseUrl: "https://openrouter.ai/api/v1" },
    });
    expect(kinds).toContain("llm");
    expect(kinds).toContain("image");
  });

  it("unions declared, legacy media, and config-derived kinds", () => {
    const kinds = resolveProviderServiceKinds({
      serviceKinds: ["llm"],
      media: { serviceKinds: ["webSearch"] },
      ttsConfig: {},
      sttConfig: {},
      systemoneConfig: {},
    });
    expect(new Set(kinds)).toEqual(new Set(["llm", "webSearch", "tts", "stt", "systemone"]));
  });

  it("maps every media config key", () => {
    const kinds = resolveProviderServiceKinds({
      ttsConfig: {}, sttConfig: {}, embeddingConfig: {}, imageConfig: {},
      imageToTextConfig: {}, videoConfig: {}, musicConfig: {},
      searchViaChat: {}, fetchConfig: {}, systemoneConfig: {},
    });
    expect(new Set(kinds)).toEqual(new Set([
      "tts", "stt", "embedding", "image", "imageToText", "video",
      "music", "webSearch", "webFetch", "systemone",
    ]));
  });
});

describe("isLocalProvider", () => {
  it("detects localhost in transport baseUrl (ollama-local)", () => {
    expect(isLocalProvider({ transport: { baseUrl: "http://localhost:11434/api/chat" } })).toBe(true);
    expect(isLocalProvider({ transport: { baseUrl: "http://127.0.0.1:8080/v1" } })).toBe(true);
  });

  it("detects localhost in a media config baseUrl (comfyui)", () => {
    expect(isLocalProvider({ imageConfig: { baseUrl: "http://localhost:8188" } })).toBe(true);
  });

  it("detects the local-device scheme", () => {
    expect(isLocalProvider({ transport: { baseUrl: "local-device" } })).toBe(true);
  });

  it("does NOT flag cloud URLs by name (ollama.com is cloud)", () => {
    expect(isLocalProvider({ id: "ollama", transport: { baseUrl: "https://ollama.com/api/chat" } })).toBe(false);
    expect(isLocalProvider({ transport: { baseUrl: "https://api.anthropic.com/v1/messages" } })).toBe(false);
    expect(isLocalProvider({})).toBe(false);
  });

  it("collectProviderBaseUrls gathers transport + config urls", () => {
    expect(collectProviderBaseUrls({
      transport: { baseUrl: "https://a.example" },
      ttsConfig: { baseUrl: "https://b.example" },
      transports: [{ baseUrl: "https://c.example" }],
    })).toEqual(["https://a.example", "https://b.example", "https://c.example"]);
  });
});

describe("isFreeProvider", () => {
  it("flags free/freeTier categories and hasFree", () => {
    expect(isFreeProvider({ category: "free" })).toBe(true);
    expect(isFreeProvider({ category: "freeTier" })).toBe(true);
    expect(isFreeProvider({ category: "apikey", hasFree: true })).toBe(true);
    expect(isFreeProvider({ category: "apikey" })).toBe(false);
    expect(isFreeProvider({ category: "oauth" })).toBe(false);
  });
});

describe("getProviderMetadata", () => {
  it("builds the slim catalog shape", () => {
    const m = getProviderMetadata({
      id: "anthropic",
      alias: "claude",
      category: "apikey",
      authType: "apikey",
      priority: 3,
      display: { name: "Anthropic", icon: "anthropic.png", color: "#D97757" },
      serviceKinds: ["llm", "imageToText"],
    });
    expect(m).toMatchObject({
      id: "anthropic",
      alias: "claude",
      name: "Anthropic",
      category: "apikey",
      categoryLabel: "Kunci API",
      authType: "apikey",
      priority: 3,
      isLocal: false,
      isFree: false,
    });
    expect(m.serviceKinds).toEqual(["llm", "imageToText"]);
  });

  it("falls back to id for name and 999 for priority", () => {
    const m = getProviderMetadata({ id: "mystery", category: "free" });
    expect(m.name).toBe("mystery");
    expect(m.priority).toBe(999);
    expect(m.isFree).toBe(true);
    expect(m.serviceKinds).toEqual(["llm"]);
  });
});

describe("PROVIDER_CATEGORIES", () => {
  it("covers every registry category", () => {
    expect(PROVIDER_CATEGORY_IDS.slice().sort()).toEqual(
      ["apikey", "free", "freeTier", "oauth", "webCookie"],
    );
    for (const c of PROVIDER_CATEGORIES) {
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
    expect(getCategoryLabel("apikey")).toBe("Kunci API");
    expect(getCategoryLabel("nope")).toBe("nope");
  });
});
