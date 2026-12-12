/**
 * Persona scoped per model/provider/combo (settings.persona):
 * prioritas WAJIB combo > provider > model, injeksi nyata lewat
 * chatPipeline tryTarget, dan persona pipeline per combo lama tetap
 * jalan di bawah binding combo scoped, di atas provider.
 */
import { describe, it, expect } from "vitest";
import { resolveScopedPersona } from "../../src/lib/yur/persona.js";
import {
  normalizePersonaSettings,
  personaFormFromSettings,
  personaSettingsFromForm,
} from "../../src/lib/yur/pipelineSettings.js";
import { createChatPipeline, resolvePipelineConfig } from "../../src/lib/yur/chatPipeline.js";

const PRESETS = [
  { id: "p-combo", prompt: "PERSONA-COMBO" },
  { id: "p-provider", prompt: "PERSONA-PROVIDER" },
  { id: "p-model", prompt: "PERSONA-MODEL" },
];
const ALL_BINDINGS = {
  combo: { Hidrogen: { enabled: true, presetId: "p-combo" } },
  provider: { antigravity: { enabled: true, presetId: "p-provider" } },
  model: { "antigravity/gemini-x": { enabled: true, presetId: "p-model" } },
};
const REQ = { comboName: "Hidrogen", providerId: "antigravity", modelId: "antigravity/gemini-x" };

describe("resolveScopedPersona — prioritas combo > provider > model", () => {
  it("tiga scope cocok: combo menang", () => {
    const r = resolveScopedPersona({ presets: PRESETS, bindings: ALL_BINDINGS, ...REQ });
    expect(r.preset?.id).toBe("p-combo");
    expect(r.scope).toBe("combo");
    expect(r.decided).toBe(true);
  });

  it("tanpa binding combo: provider menang atas model", () => {
    const bindings = { ...ALL_BINDINGS, combo: {} };
    const r = resolveScopedPersona({ presets: PRESETS, bindings, ...REQ });
    expect(r.preset?.id).toBe("p-provider");
    expect(r.scope).toBe("provider");
  });

  it("hanya model: model itu saja yang kena, model lain provider sama tidak", () => {
    const bindings = { model: ALL_BINDINGS.model };
    expect(resolveScopedPersona({ presets: PRESETS, bindings, ...REQ }).preset?.id)
      .toBe("p-model");
    const other = resolveScopedPersona({
      presets: PRESETS, bindings,
      comboName: "Hidrogen", providerId: "antigravity", modelId: "antigravity/model-lain",
    });
    expect(other.preset).toBeNull();
    expect(other.decided).toBe(false);
  });

  it("provider: semua model provider itu kena, provider lain tidak", () => {
    const bindings = { provider: ALL_BINDINGS.provider };
    for (const modelId of ["antigravity/a", "antigravity/b"]) {
      const r = resolveScopedPersona({
        presets: PRESETS, bindings, comboName: null, providerId: "antigravity", modelId,
      });
      expect(r.preset?.id).toBe("p-provider");
    }
    const other = resolveScopedPersona({
      presets: PRESETS, bindings, comboName: null, providerId: "openai", modelId: "openai/a",
    });
    expect(other.preset).toBeNull();
    expect(other.decided).toBe(false);
  });

  it("combo: semua isi combo kena walau provider/model beda-beda", () => {
    const bindings = { combo: ALL_BINDINGS.combo };
    for (const [providerId, modelId] of [["antigravity", "antigravity/a"], ["openai", "openai/b"]]) {
      const r = resolveScopedPersona({
        presets: PRESETS, bindings, comboName: "Hidrogen", providerId, modelId,
      });
      expect(r.preset?.id).toBe("p-combo");
      expect(r.scope).toBe("combo");
    }
  });

  it("binding combo mati = opt-out: mengalahkan provider + model", () => {
    const bindings = {
      ...ALL_BINDINGS,
      combo: { Hidrogen: { enabled: false, presetId: "p-combo" } },
    };
    const r = resolveScopedPersona({ presets: PRESETS, bindings, ...REQ });
    expect(r.preset).toBeNull();
    expect(r.scope).toBe("combo");
    expect(r.decided).toBe(true);
    expect(r.reason).toBe("binding-disabled");
  });

  it("binding provider mati mengalahkan model; preset hilang tidak jatuh ke bawah", () => {
    const off = resolveScopedPersona({
      presets: PRESETS,
      bindings: { ...ALL_BINDINGS, combo: {}, provider: { antigravity: { enabled: false, presetId: "p-provider" } } },
      ...REQ,
    });
    expect(off.preset).toBeNull();
    expect(off.scope).toBe("provider");
    const missing = resolveScopedPersona({
      presets: PRESETS,
      bindings: { ...ALL_BINDINGS, combo: { Hidrogen: { enabled: true, presetId: "tidak-ada" } } },
      ...REQ,
    });
    expect(missing.preset).toBeNull();
    expect(missing.decided).toBe(true);
    expect(missing.reason).toBe("preset-missing");
  });

  it("globalExcludes mengalahkan semua scope; excludes preset juga memutuskan", () => {
    const global = resolveScopedPersona({
      presets: PRESETS, bindings: ALL_BINDINGS, globalExcludes: ["gemini-x"], ...REQ,
    });
    expect(global.preset).toBeNull();
    expect(global.decided).toBe(true);
    const excluded = resolveScopedPersona({
      presets: [{ id: "p-combo", prompt: "X", excludes: ["antigravity"] }, ...PRESETS.slice(1)],
      bindings: ALL_BINDINGS, ...REQ,
    });
    expect(excluded.preset).toBeNull();
    expect(excluded.scope).toBe("combo");
    expect(excluded.reason).toBe("preset-excluded");
  });

  it("tanpa binding: keyword preset fallback terakhir; keywordFallback=false tidak memutuskan", () => {
    const presets = [{ id: "kw", prompt: "KW", keywords: ["Hidrogen"] }];
    const r = resolveScopedPersona({ presets, bindings: {}, ...REQ });
    expect(r.preset?.id).toBe("kw");
    expect(r.scope).toBe("keyword");
    const staged = resolveScopedPersona({
      presets, bindings: {}, scopes: ["combo"], keywordFallback: false, ...REQ,
    });
    expect(staged.preset).toBeNull();
    expect(staged.decided).toBe(false);
  });
});

describe("normalizePersonaSettings + form", () => {
  it("whitelist: scope asing dibuang, preset tanpa prompt/duplikat dibuang, idempoten", () => {
    const { value, error } = normalizePersonaSettings({
      presets: [
        { id: "a", prompt: "Halo" },
        { id: "a", prompt: "Duplikat" },
        { id: "b", prompt: "  " },
      ],
      bindings: {
        combo: { Hidrogen: { presetId: "a" } },
        provider: { antigravity: { enabled: false, presetId: "a" } },
        model: { "antigravity/gemini-x": { enabled: true, presetId: "a", junk: 1 } },
        global: { x: { presetId: "a" } },
      },
      globalExcludes: ["rahasia", { keyword: "x", mode: "exact" }, { keyword: "" }],
      junk: true,
    });
    expect(error).toBeNull();
    expect(value.presets).toHaveLength(1);
    expect(value.bindings.combo.Hidrogen).toEqual({ enabled: true, presetId: "a" });
    expect(value.bindings.provider.antigravity.enabled).toBe(false);
    expect(value.bindings.model["antigravity/gemini-x"]).toEqual({ enabled: true, presetId: "a" });
    expect(value.bindings.global.x.presetId).toBe("a");
    expect(value.globalExcludes).toHaveLength(2);
    expect(normalizePersonaSettings(value).value).toEqual(value);
  });

  it("bentuk salah ditolak; kosong = bentuk kosong", () => {
    expect(normalizePersonaSettings("x").error).toBeTruthy();
    expect(normalizePersonaSettings(null).value.presets).toEqual([]);
    expect(normalizePersonaSettings(null).value.stacking).toBe(false);
  });

  it("form bolak-balik stabil; kesalahan isian ditolak dengan pesan", () => {
    const stored = normalizePersonaSettings({
      presets: PRESETS, bindings: ALL_BINDINGS,
    }).value;
    const form = personaFormFromSettings(stored);
    expect(form.bindings.combo).toEqual([{ key: "Hidrogen", presetId: "p-combo", enabled: true }]);
    expect(personaSettingsFromForm(form).value).toEqual(stored);

    expect(personaSettingsFromForm({
      presets: [{ id: "a", name: "A", prompt: "" }], bindings: {},
    }).error).toContain("prompt");
    expect(personaSettingsFromForm({
      presets: [{ id: "a", prompt: "Halo" }],
      bindings: { model: [{ key: "p/m", presetId: "tidak-ada", enabled: true }] },
    }).error).toContain("tidak ada");
    expect(personaSettingsFromForm({
      presets: [{ id: "a", prompt: "Halo" }],
      bindings: { combo: [
        { key: "Hidrogen", presetId: "a" },
        { key: "Hidrogen", presetId: "a" },
      ] },
    }).error).toContain("dua kali");
    // Id kosong dibuat dari nama.
    const slugged = personaSettingsFromForm({
      presets: [{ name: "Jawab Ringkas", prompt: "Singkat." }], bindings: {},
    });
    expect(slugged.value.presets[0].id).toBe("jawab-ringkas");
  });
});

// ─── Integrasi pipeline: injeksi nyata per target ────────────────────

function makePipeline(flags = { persona: true }) {
  return createChatPipeline({ flags });
}

async function dispatchPersona(pipeline, {
  comboName = "Hidrogen",
  targetKey = "antigravity/gemini-x",
  settings = { persona: { presets: PRESETS, bindings: ALL_BINDINGS } },
  comboStrategies = null,
} = {}) {
  const body = { model: comboName, messages: [{ role: "user", content: "hai" }] };
  const ctx = pipeline.begin({ body, comboName, comboStrategies, settings, apiKey: "sk-1" });
  if (!ctx) return { ctx, sent: body };
  let sent = null;
  await ctx.tryTarget({ targetKey, modelIds: [comboName], body }, async (b, plan) => {
    sent = plan?.prepend?.length ? { messages: [{role:"system",content:plan.prepend.map(x=>x.text).join("\n\n")}, ...b.messages] } : b;
    return { success: true, status: 200, response: new Response("{}", { status: 200 }) };
  });
  return { ctx, sent, body };
}

const systemOf = (sent) => sent.messages.find((m) => m.role === "system")?.content || null;

describe("chatPipeline — persona scoped terinjeksi per target", () => {
  it("config: flag on + settings.persona = aktif tanpa opt-in pipeline combo", () => {
    const cfg = resolvePipelineConfig({
      comboName: "Hidrogen",
      settings: { persona: { presets: PRESETS, bindings: ALL_BINDINGS } },
      flags: { persona: true },
    });
    expect(cfg.persona.active).toBe(true);
    expect(cfg.persona.scopedActive).toBe(true);
    expect(cfg.persona.legacyActive).toBe(false);
    const off = resolvePipelineConfig({
      comboName: "Hidrogen",
      settings: { persona: { presets: PRESETS, bindings: ALL_BINDINGS } },
      flags: {},
    });
    expect(off.persona.active).toBe(false);
  });

  it("combo > provider > model pada injeksi nyata; body asli tidak dimutasi", async () => {
    const { ctx, sent, body } = await dispatchPersona(makePipeline());
    expect(systemOf(sent)).toBe("PERSONA-COMBO");
    expect(sent.messages[0].role).toBe("system");
    expect(body.messages).toHaveLength(1);
    const event = ctx.events.find((e) => e.type === "persona.applied");
    expect(event.scopes).toEqual(["combo"]);
  });

  it("tanpa binding combo: provider menang; tanpa provider: model menang", async () => {
    const noCombo = { persona: { presets: PRESETS, bindings: { ...ALL_BINDINGS, combo: {} } } };
    expect(systemOf((await dispatchPersona(makePipeline(), { settings: noCombo })).sent))
      .toBe("PERSONA-PROVIDER");
    const modelOnly = { persona: { presets: PRESETS, bindings: { model: ALL_BINDINGS.model } } };
    expect(systemOf((await dispatchPersona(makePipeline(), { settings: modelOnly })).sent))
      .toBe("PERSONA-MODEL");
  });

  it("semua isi combo kena persona combo, termasuk provider lain", async () => {
    const settings = { persona: { presets: PRESETS, bindings: { combo: ALL_BINDINGS.combo } } };
    for (const targetKey of ["antigravity/gemini-x", "openai/gpt-x"]) {
      const { sent } = await dispatchPersona(makePipeline(), { settings, targetKey });
      expect(systemOf(sent)).toBe("PERSONA-COMBO");
    }
  });

  it("request model langsung tidak kena binding combo bernama model itu", async () => {
    const settings = {
      persona: {
        presets: PRESETS,
        bindings: {
          combo: { "antigravity/gemini-x": { enabled: true, presetId: "p-combo" } },
          model: ALL_BINDINGS.model,
        },
      },
    };
    const { sent } = await dispatchPersona(makePipeline(), {
      comboName: "antigravity/gemini-x", settings,
    });
    expect(systemOf(sent)).toBe("PERSONA-MODEL");
  });

  it("flag persona mati: tidak ada injeksi walau binding lengkap", async () => {
    const { ctx, sent } = await dispatchPersona(makePipeline({}));
    expect(ctx).toBeNull();
    expect(systemOf(sent)).toBeNull();
  });

  it("binding combo mati mengalahkan provider dan pipeline combo lama", async () => {
    const settings = {
      persona: {
        presets: PRESETS,
        bindings: { ...ALL_BINDINGS, combo: { Hidrogen: { enabled: false, presetId: "p-combo" } } },
      },
    };
    const comboStrategies = {
      Hidrogen: { pipeline: { persona: { presets: [{ id: "lama", prompt: "PERSONA-LAMA", keywords: ["Hidrogen"] }] } } },
    };
    const { sent } = await dispatchPersona(makePipeline(), { settings, comboStrategies });
    expect(systemOf(sent)).toBeNull();
  });

  it("pipeline combo lama tetap jalan dan menang atas binding provider", async () => {
    const settings = {
      persona: { presets: PRESETS, bindings: { provider: ALL_BINDINGS.provider } },
    };
    const comboStrategies = {
      Hidrogen: { pipeline: { persona: { presets: [{ id: "lama", prompt: "PERSONA-LAMA", keywords: ["Hidrogen"] }] } } },
    };
    const { ctx, sent } = await dispatchPersona(makePipeline(), { settings, comboStrategies });
    expect(systemOf(sent)).toBe("PERSONA-LAMA");
    expect(ctx.events.find((e) => e.type === "persona.applied")?.scopes).toEqual(["combo"]);
    // Tanpa pipeline lama, binding provider yang berlaku.
    const plain = await dispatchPersona(makePipeline(), { settings });
    expect(systemOf(plain.sent)).toBe("PERSONA-PROVIDER");
  });
});
