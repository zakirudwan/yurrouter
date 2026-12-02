/**
 * Fase B — aktivasi flag via settings + normalisasi pipeline
 * gcf/webExecutors/promptCache + wiring prompt-cache + merge target
 * alert (token/secret tidak hilang saat UI mengirim bentuk redaksi).
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  FEATURE_FLAGS,
  FEATURE_FLAG_META,
  isEnabled,
  normalizeFeatureFlags,
  setSettingsFlags,
  flagEnvOverrides,
} from "../../src/lib/yur/featureFlags.js";
import {
  normalizePipeline,
  normalizeComboStrategies,
  pipelineFormFromPipeline,
  pipelineFromForm,
} from "../../src/lib/yur/pipelineSettings.js";
import { createChatPipeline, resolvePipelineConfig } from "../../src/lib/yur/chatPipeline.js";
import { mergeAlertTargets } from "../../src/lib/yur/alerts.js";

const noStorage = null;

afterEach(() => setSettingsFlags({}));

describe("faseB flag settings — lapis settings di bawah env", () => {
  it("normalizeFeatureFlags: whitelist flag dikenal + boolean saja", () => {
    expect(normalizeFeatureFlags({
      gcf: true, persona: false, ngawur: true, rtk: "yes", mitm: 1,
    })).toEqual({ gcf: true, persona: false });
    expect(normalizeFeatureFlags(null)).toEqual({});
    expect(normalizeFeatureFlags([true])).toEqual({});
  });

  it("settings menyalakan flag tanpa env; default tetap OFF", () => {
    expect(isEnabled("gcf", { env: {}, storage: noStorage, settingsFlags: { gcf: true } })).toBe(true);
    expect(isEnabled("gcf", { env: {}, storage: noStorage, settingsFlags: {} })).toBe(false);
    expect(isEnabled("gcf", { env: {}, storage: noStorage })).toBe(false);
  });

  it("env eksplisit menang atas settings (kill-switch dua arah)", () => {
    expect(isEnabled("gcf", {
      env: { YUR_FEATURE_GCF: "0" }, storage: noStorage, settingsFlags: { gcf: true },
    })).toBe(false);
    expect(isEnabled("gcf", {
      env: { YUR_FEATURE_GCF: "1" }, storage: noStorage, settingsFlags: { gcf: false },
    })).toBe(true);
  });

  it("cache modul (jalur server nyata) dibaca isEnabled tanpa opts", () => {
    setSettingsFlags({ promptCache: true, ngawur: true });
    expect(isEnabled("promptCache", { storage: noStorage })).toBe(true);
    expect(isEnabled("gcf", { storage: noStorage })).toBe(false);
  });

  it("flagEnvOverrides hanya memuat flag yang env-nya terpasang", () => {
    expect(flagEnvOverrides({ YUR_FEATURE_GCF: "1", YUR_FEATURE_RTK: "off", LAIN: "1" }))
      .toEqual({ gcf: true, rtk: false });
    expect(flagEnvOverrides({})).toEqual({});
  });

  it("meta UI lengkap untuk 21 flag", () => {
    for (const name of FEATURE_FLAGS) {
      expect(FEATURE_FLAG_META[name]?.label, name).toBeTruthy();
      expect(FEATURE_FLAG_META[name]?.desc, name).toBeTruthy();
    }
  });
});

describe("faseB normalisasi pipeline — gcf/webExecutors/promptCache tidak terbuang", () => {
  it("ketiga seksi dipertahankan + idempoten", () => {
    const raw = {
      gcf: true,
      webExecutors: { enabled: true, accountId: "  akun-1  " },
      promptCache: { enabled: true },
    };
    const once = normalizePipeline(raw);
    expect(once.error).toBeNull();
    expect(once.value).toEqual({
      gcf: { enabled: true },
      webExecutors: { enabled: true, accountId: "akun-1" },
      promptCache: { enabled: true },
    });
    expect(normalizePipeline(once.value).value).toEqual(once.value);
  });

  it("accountId kosong/bukan string -> null; seksi mati dibuang", () => {
    expect(normalizePipeline({ webExecutors: true }).value)
      .toEqual({ webExecutors: { enabled: true, accountId: null } });
    expect(normalizePipeline({ webExecutors: { accountId: 42 } }).value)
      .toEqual({ webExecutors: { enabled: true, accountId: null } });
    expect(normalizePipeline({
      gcf: { enabled: false }, webExecutors: false, promptCache: { enabled: false },
    }).value).toBeNull();
  });

  it("lewat normalizeComboStrategies (jalur PATCH settings) tetap utuh", () => {
    const { value, error } = normalizeComboStrategies({
      Main: { fallbackStrategy: "x", pipeline: { gcf: true, webExecutors: { accountId: "a" } } },
    });
    expect(error).toBeNull();
    expect(value.Main.pipeline).toEqual({
      gcf: { enabled: true },
      webExecutors: { enabled: true, accountId: "a" },
    });
    expect(value.Main.fallbackStrategy).toBe("x");
  });

  it("form UI round-trip tidak menghilangkan ketiga seksi", () => {
    const pipeline = {
      gcf: { enabled: true },
      webExecutors: { enabled: true, accountId: "akun-9" },
      promptCache: { enabled: true },
    };
    const form = pipelineFormFromPipeline(pipeline);
    expect(form.gcfEnabled).toBe(true);
    expect(form.webExecutorsEnabled).toBe(true);
    expect(form.webExecutorsAccountId).toBe("akun-9");
    expect(form.promptCacheEnabled).toBe(true);
    expect(pipelineFromForm(form).value).toEqual(pipeline);
  });
});

describe("faseB prompt-cache ter-wire ke pipeline", () => {
  const body = () => ({
    model: "combo-a",
    messages: [
      { role: "system", content: [{ type: "text", text: "sistem", cache_control: { type: "ephemeral" } }] },
      { role: "user", content: "pertanyaan pertama" },
      { role: "assistant", content: "jawaban" },
      { role: "user", content: "pertanyaan lanjutan" },
    ],
  });
  const strategies = { "combo-a": { pipeline: { promptCache: true } } };

  it("resolve: flag + opt-in combo; salah satu mati = nonaktif", () => {
    expect(resolvePipelineConfig({
      comboName: "combo-a", comboStrategies: strategies, flags: { promptCache: true },
    }).promptCache.active).toBe(true);
    expect(resolvePipelineConfig({
      comboName: "combo-a", comboStrategies: strategies, flags: {},
    }).promptCache.active).toBe(false);
    expect(resolvePipelineConfig({
      comboName: "combo-a", comboStrategies: {}, flags: { promptCache: true },
    }).promptCache.active).toBe(false);
  });

  it("begin mencatat plan; orderTargets stabil untuk prefix sama", () => {
    const pipeline = createChatPipeline({ flags: { promptCache: true } });
    const members = ["prov-a/model-1", "prov-b/model-2", "prov-c/model-3"];
    const ctx1 = pipeline.begin({ body: body(), comboName: "combo-a", comboStrategies: strategies });
    const ctx2 = pipeline.begin({ body: body(), comboName: "combo-a", comboStrategies: strategies });
    expect(ctx1).not.toBeNull();
    expect(ctx1.cacheControlCount).toBe(1);
    expect(ctx1.promptCacheKey).toBeTruthy();
    expect(ctx1.events.some((e) => e.type === "promptcache.plan" && e.hasKey)).toBe(true);
    // Urutan anggota input berbeda -> pemenang afinitas sama.
    const ordered1 = ctx1.orderTargets(members);
    const ordered2 = ctx2.orderTargets([...members].reverse());
    expect(ordered1[0]).toBe(ordered2[0]);
    expect([...ordered1].sort()).toEqual([...members].sort());
  });

  it("cache_control bertahan melewati transform RTK + metrik cached token tercatat", async () => {
    const pipeline = createChatPipeline({ flags: { promptCache: true, rtk: true } });
    const comboStrategies = { "combo-a": { pipeline: { promptCache: true, rtk: true } } };
    const ctx = pipeline.begin({ body: body(), comboName: "combo-a", comboStrategies });
    let sentBody = null;
    const result = await ctx.tryTarget(
      { targetKey: "prov-a/model-1", modelIds: ["combo-a"], body: body() },
      async (b) => {
        sentBody = b;
        return {
          success: true,
          status: 200,
          response: new Response(JSON.stringify({
            choices: [{ message: { role: "assistant", content: "ok" } }],
            usage: { prompt_tokens: 100, completion_tokens: 5, cache_read_input_tokens: 80, cache_creation_input_tokens: 10 },
          }), { status: 200, headers: { "Content-Type": "application/json" } }),
        };
      },
    );
    expect(sentBody.messages[0].content[0].cache_control).toEqual({ type: "ephemeral" });
    await ctx.finish(result.response);
    const usageEvent = ctx.events.find((e) => e.type === "promptcache.usage");
    expect(usageEvent).toMatchObject({ cachedTokens: 80, cacheCreationTokens: 10 });
    expect(ctx.cachedTokens.cachedTokens).toBe(80);
  });

  it("flag mati: begin null (perilaku lama) walau opt-in combo ada", () => {
    const pipeline = createChatPipeline({ flags: {} });
    expect(pipeline.begin({ body: body(), comboName: "combo-a", comboStrategies: strategies })).toBeNull();
  });
});

describe("faseB merge target alert — kredensial tersimpan tidak hilang", () => {
  const token = `123456789:${"A".repeat(35)}`;
  const stored = [
    { type: "telegram", botToken: token, chatId: "42", enabled: true, events: [], secret: "s3cret" },
    { type: "discord", url: "https://discord.example/hook", enabled: true, events: [], secret: "d-secret" },
  ];

  it("bentuk redaksi UI mewarisi token/secret tersimpan", () => {
    const merged = mergeAlertTargets([
      { type: "telegram", chatId: "42", botTokenConfigured: true, secretConfigured: true, enabled: false, events: ["model.dead"] },
      { type: "discord", url: "https://discord.example/hook", secretConfigured: true, enabled: true, events: [] },
    ], stored);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ botToken: token, secret: "s3cret", enabled: false, events: ["model.dead"] });
    expect(merged[1]).toMatchObject({ secret: "d-secret" });
  });

  it("nilai baru eksplisit menang; target baru tanpa kredensial valid tetap masuk", () => {
    const newToken = `987654321:${"B".repeat(35)}`;
    const merged = mergeAlertTargets([
      { type: "telegram", chatId: "42", botToken: newToken, enabled: true, events: [] },
      { type: "generic", url: "https://example.com/hook", enabled: true, events: [] },
    ], stored);
    expect(merged[0].botToken).toBe(newToken);
    expect(merged[1]).toMatchObject({ type: "generic", url: "https://example.com/hook" });
  });

  it("target tak valid dibuang (jumlah berkurang = sinyal error UI)", () => {
    const merged = mergeAlertTargets([
      { type: "telegram", chatId: "42", enabled: true, events: [] }, // tanpa token & tanpa configured
      { type: "generic", url: "bukan-url", enabled: true, events: [] },
    ], stored);
    expect(merged).toHaveLength(0);
  });
});
