/**
 * YurRouter Fase 3 CORE — prompt-cache passthrough + afinitas
 * (kandidat 3), fairshare (kandidat 15), guardrails JSON-schema
 * (kandidat 16). Flag promptCache/fairshare/guardrails default OFF,
 * bisa dinyalakan via env YUR_FEATURE_*.
 */
import { describe, it, expect } from "vitest";
import {
  extractCacheControl,
  hasCacheControl,
  preserveCacheControl,
  stripCacheControl,
  extractCachedTokens,
  withCachedTokenUsage,
  promptCacheKey,
  pickByRendezvous,
  orderByRendezvous,
  planCacheAffinity,
  isPromptCacheEnabled,
} from "../../src/lib/yur/promptCache.js";
import {
  createFairShare,
  isFairShareEnabled,
} from "../../src/lib/yur/fairshare.js";
import {
  parseJsonSchema,
  validateJsonSchema,
  createGuardrails,
  validateInbound,
  validateOutbound,
  isGuardrailsEnabled,
} from "../../src/lib/yur/guardrails.js";

describe("promptCache — cache_control passthrough", () => {
  const body = {
    model: "m",
    system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
    messages: [
      { role: "user", content: [{ type: "text", text: "a", cache_control: { type: "ephemeral", ttl: "1h" } }] },
      { role: "user", content: "b" },
    ],
    tools: [{ name: "t", cache_control: { type: "ephemeral" } }],
  };

  it("extract menemukan semua penanda + path", () => {
    const found = extractCacheControl(body);
    expect(found).toHaveLength(3);
    expect(found.map((f) => f.path)).toContain("system[0]");
    expect(hasCacheControl(body)).toBe(true);
    expect(hasCacheControl({ messages: [] })).toBe(false);
  });

  it("preserve menyalin ke target tanpa cache_control, input utuh", () => {
    const target = {
      system: [{ type: "text", text: "sys" }],
      messages: [
        { role: "user", content: [{ type: "text", text: "a" }] },
        { role: "user", content: "b" },
      ],
      tools: [{ name: "t" }],
    };
    const { body: out, preserved } = preserveCacheControl(body, target);
    expect(preserved).toBe(3);
    expect(out.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(out.messages[0].content[0].cache_control.ttl).toBe("1h");
    expect(target.system[0].cache_control).toBeUndefined();
  });

  it("strip membuang semua cache_control, input utuh", () => {
    const { body: out, removed } = stripCacheControl(body);
    expect(removed).toBe(3);
    expect(hasCacheControl(out)).toBe(false);
    expect(hasCacheControl(body)).toBe(true);
  });
});

describe("promptCache — metrik cached token", () => {
  it("normalisasi OpenAI / Anthropic / Gemini", () => {
    expect(extractCachedTokens({
      usage: { prompt_tokens_details: { cached_tokens: 42 } },
    }).cachedTokens).toBe(42);
    expect(extractCachedTokens({
      usage: { input_tokens_details: { cached_tokens: 7 } },
    }).cachedTokens).toBe(7);
    expect(extractCachedTokens({
      usage: { cache_read_input_tokens: 100, cache_creation_input_tokens: 25 },
    })).toEqual({ cachedTokens: 100, cacheReadTokens: 100, cacheCreationTokens: 25 });
    expect(extractCachedTokens({
      usageMetadata: { cachedContentTokenCount: 9 },
    }).cachedTokens).toBe(9);
    expect(extractCachedTokens(null).cachedTokens).toBe(0);
  });

  it("withCachedTokenUsage mengisi tanpa menimpa", () => {
    const out = withCachedTokenUsage(
      { prompt_tokens: 10 },
      { cachedTokens: 4, cacheCreationTokens: 2 },
    );
    expect(out).toEqual({
      prompt_tokens: 10, cached_tokens: 4, cache_creation_input_tokens: 2,
    });
  });
});

describe("promptCache — kunci + rendezvous", () => {
  it("kunci eksplisit menang; metadata jadi cadangan; terlalu panjang diabaikan", () => {
    expect(promptCacheKey({ prompt_cache_key: "abc", messages: [] })).toBe("abc");
    expect(promptCacheKey({ metadata: { prompt_cache_key: "meta" } })).toBe("meta");
    expect(promptCacheKey({ prompt_cache_key: "x".repeat(4097) })).toBe("");
  });

  it("kunci hash = prefix sebelum turn user terakhir (stabil antar turn)", () => {
    const turn1 = {
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "pertama" },
        { role: "assistant", content: "jawab" },
        { role: "user", content: "kedua" },
      ],
    };
    const turn2 = {
      messages: [...turn1.messages.slice(0, 3), { role: "user", content: "lain" }],
    };
    const k = promptCacheKey(turn1);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(promptCacheKey(turn2)).toBe(k);
    expect(promptCacheKey({ messages: [{ role: "user", content: "satu" }] })).toBe("");
    expect(promptCacheKey({
      messages: [
        { role: "user", content: "satu" },
        { role: "assistant", content: "jawab" },
      ],
    })).toBe("");
  });

  it("rendezvous deterministik, order-independent, kandidat hilang hanya memindahkan miliknya", () => {
    const candidates = ["acc-a", "acc-b", "acc-c", "acc-d"];
    const winner = pickByRendezvous("kunci-1", candidates);
    expect(pickByRendezvous("kunci-1", [...candidates].reverse())).toBe(winner);
    expect(orderByRendezvous("kunci-1", candidates)[0]).toBe(winner);
    const survivors = candidates.filter((c) => c !== "acc-a");
    if (winner !== "acc-a") {
      expect(pickByRendezvous("kunci-1", survivors)).toBe(winner);
    }
    expect(pickByRendezvous("k", [])).toBeNull();
    // Kandidat object ber-id dipertahankan tipenya.
    const objs = [{ connectionId: "x1" }, { connectionId: "x2" }];
    expect(objs).toContain(pickByRendezvous("k", objs));
  });

  it("planCacheAffinity digerbang flag (default mati, env menyalakan)", () => {
    expect(isPromptCacheEnabled({ env: {}, storage: null })).toBe(false);
    expect(isPromptCacheEnabled({ env: { YUR_FEATURE_PROMPT_CACHE: "1" }, storage: null })).toBe(true);
    const body = {
      messages: [
        { role: "system", content: "s" },
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
        { role: "user", content: "c" },
      ],
    };
    const off = planCacheAffinity(body, ["a", "b"]);
    expect(off).toMatchObject({ applied: false, reason: "disabled", ordered: ["a", "b"] });
    const on = planCacheAffinity(body, ["a", "b"], { enabled: true });
    expect(on.applied).toBe(true);
    expect(on.key).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("fairshare", () => {
  it("share bergulir per bucket; kedaluwarsa setelah jendela lewat", () => {
    let t = 0;
    const fs = createFairShare({
      enabled: true, bucketCount: 3, bucketMs: 1000, now: () => t,
    });
    fs.add("key-a", 100);
    t = 1000;
    fs.add("key-a", 50);
    expect(fs.share("key-a")).toBe(150);
    expect(fs.share("key-b")).toBe(0);
    t = 3000; // bucket t=0 keluar jendela (3 bucket), t=1000 masih
    expect(fs.share("key-a")).toBe(50);
    t = 4000;
    expect(fs.share("key-a")).toBe(0);
  });

  it("check/admit menerapkan batas per jendela; tanpa batas selalu lolos", () => {
    const fs = createFairShare({ enabled: true, limitTokensPerWindow: 100 });
    expect(fs.admit("k", 60)).toMatchObject({ allowed: true, share: 60 });
    expect(fs.check("k", { estimatedTokens: 50 })).toMatchObject({
      allowed: false, remaining: 40,
    });
    expect(fs.admit("k", 50).allowed).toBe(false);
    expect(fs.share("k")).toBe(60); // yang ditolak tidak dikredit
    const noLimit = createFairShare({ enabled: true });
    expect(noLimit.check("k", { estimatedTokens: 10 ** 9 }).allowed).toBe(true);
  });

  it("orderByShare: paling sedikit dilayani dulu; snapshot tanpa kunci mentah", () => {
    const fs = createFairShare({ enabled: true });
    fs.add("key-heavy", 500);
    fs.add("key-light", 10);
    expect(fs.orderByShare(["key-heavy", "key-new", "key-light"]))
      .toEqual(["key-new", "key-light", "key-heavy"]);
    const snap = fs.snapshot();
    expect(snap[0].share).toBe(500);
    expect(JSON.stringify(snap)).not.toContain("key-heavy");
  });

  it("flag default mati → fail-open; env menyalakan", () => {
    expect(isFairShareEnabled({ env: {}, storage: null })).toBe(false);
    expect(isFairShareEnabled({ env: { YUR_FEATURE_FAIRSHARE: "1" }, storage: null })).toBe(true);
    const fs = createFairShare(); // tanpa enabled eksplisit = ikut flag
    fs.add("k", 100);
    expect(fs.share("k")).toBe(0);
    expect(fs.check("k", { limit: 1 }).allowed).toBe(true);
  });
});

describe("guardrails — JSON-schema", () => {
  const schema = {
    type: "object",
    required: ["model", "messages"],
    additionalProperties: false,
    properties: {
      model: { type: "string", minLength: 1 },
      temperature: { type: "number", minimum: 0, maximum: 2 },
      messages: {
        type: "array", minItems: 1,
        items: {
          type: "object",
          required: ["role", "content"],
          properties: {
            role: { enum: ["system", "user", "assistant"] },
            content: { type: "string" },
          },
        },
      },
    },
  };

  it("nilai valid lolos; pelanggaran dilaporkan per path", () => {
    expect(validateJsonSchema(schema, {
      model: "m", messages: [{ role: "user", content: "hai" }],
    }).valid).toBe(true);

    const bad = validateJsonSchema(schema, {
      temperature: 9,
      messages: [{ role: "robot" }],
      extra: true,
    });
    expect(bad.valid).toBe(false);
    const paths = bad.errors.map((e) => `${e.path}: ${e.message}`).join("\n");
    expect(paths).toContain('missing required property "model"');
    expect(paths).toContain("$.temperature");
    expect(paths).toContain("$.messages[0].role");
    expect(paths).toContain('missing required property "content"');
    expect(paths).toContain("$.extra");
  });

  it("type array, anyOf/oneOf/not, pattern, integer", () => {
    expect(validateJsonSchema({ type: ["string", "null"] }, null).valid).toBe(true);
    expect(validateJsonSchema({ type: "integer" }, 1.5).valid).toBe(false);
    expect(validateJsonSchema(
      { anyOf: [{ type: "string" }, { type: "number", minimum: 10 }] }, 5,
    ).valid).toBe(false);
    expect(validateJsonSchema(
      { oneOf: [{ type: "number" }, { minimum: 0 }] }, 5,
    ).valid).toBe(false);
    expect(validateJsonSchema({ not: { type: "string" } }, "x").valid).toBe(false);
    expect(validateJsonSchema({ type: "string", pattern: "^sk-" }, "abc").valid).toBe(false);
  });

  it("schema invalid ditolak saat parse ($ref/format/type asing/JSON rusak)", () => {
    expect(parseJsonSchema({ $ref: "#/defs/x" }).ok).toBe(false);
    expect(parseJsonSchema({ type: "date" }).ok).toBe(false);
    expect(parseJsonSchema("{bukan json").ok).toBe(false);
    expect(parseJsonSchema('{"type":"string"}').ok).toBe(true);
    expect(validateJsonSchema({ $ref: "#/x" }, 1).valid).toBe(false);
  });

  it("checkInbound/checkOutbound digerbang flag; target content mem-parse JSON", () => {
    expect(isGuardrailsEnabled({ env: {}, storage: null })).toBe(false);
    expect(isGuardrailsEnabled({ env: { YUR_FEATURE_GUARDRAILS: "1" }, storage: null })).toBe(true);
    // Flag mati (default): semua skip-lolos.
    expect(validateInbound({ apa: "saja" }, schema)).toMatchObject({
      valid: true, skipped: true,
    });
    expect(validateOutbound({}, schema)).toMatchObject({ valid: true, skipped: true });

    const g = createGuardrails({
      enabled: true,
      inboundSchema: schema,
      outboundSchema: {
        type: "object", required: ["answer"],
        properties: { answer: { type: "string" } },
      },
    });
    expect(g.checkInbound({ model: "m", messages: [{ role: "user", content: "x" }] }))
      .toMatchObject({ valid: true, skipped: false });
    expect(g.checkOutbound(
      { choices: [{ message: { content: '{"answer":"42"}' } }] },
      { target: "content" },
    ).valid).toBe(true);
    expect(g.checkOutbound(
      { choices: [{ message: { content: "bukan json" } }] },
      { target: "content" },
    ).valid).toBe(false);
  });
});
