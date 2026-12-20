/**
 * Persona plan.dropped — observabilitas aditif: plan selalu membawa
 * dropped/droppedTotal/droppedTruncated privacy-safe, perilaku applied
 * bit-identik, event persona.dropped terpisah, preview builder murni.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  resolvePersonaStack,
  buildPersonaPreview,
  PERSONA_DROPPED_REASONS,
} from "../../src/lib/yur/persona.js";
import { createChatPipeline } from "../../src/lib/yur/chatPipeline.js";

const REQ = { comboName: "C", providerId: "prov", modelId: "prov/m", keyId: "k1" };

describe("tracer: plan shape + superseded stacking OFF", () => {
  it("combo menang; provider superseded; plan selalu punya dropped segar", () => {
    const args = {
      presets: [
        { id: "p-combo", prompt: "COMBO" },
        { id: "p-prov", prompt: "PROV" },
      ],
      bindings: {
        combo: { C: { enabled: true, presetId: "p-combo" } },
        provider: { prov: { enabled: true, presetId: "p-prov" } },
      },
      ...REQ,
    };
    const plan = resolvePersonaStack(args);
    expect(plan.prepend).toEqual([{ presetId: "p-combo", scope: "combo", text: "COMBO" }]);
    expect(plan.append).toEqual([]);
    expect(plan.script).toBeNull();
    expect(plan.scopes).toEqual(["combo"]);
    expect(plan.dropped).toEqual([
      {
        presetId: "p-prov", scope: "provider", source: "binding",
        reason: "superseded", count: 1, part: "prepend",
        byScope: "combo", byPresetId: "p-combo",
      },
    ]);
    expect(plan.droppedTotal).toBe(1);
    expect(plan.droppedTruncated).toBe(false);
    // Array/objek segar tiap return: mutasi hasil tidak bocor ke panggilan berikut.
    plan.dropped[0].reason = "diubah";
    plan.dropped.push({ presetId: "x" });
    const again = resolvePersonaStack(args);
    expect(again.dropped).toHaveLength(1);
    expect(again.dropped[0].reason).toBe("superseded");
    expect(again.dropped).not.toBe(plan.dropped);
  });
});

const byReason = (plan, reason) => plan.dropped.filter((e) => e.reason === reason);
const P = (id, extra = {}) => ({ id, prompt: `P-${id}`, ...extra });
const B = (presetId, extra = {}) => ({ enabled: true, presetId, ...extra });

describe("reason tertutup tepat 13 + semesta kandidat bounded", () => {
  it("daftar reason persis 13", () => {
    expect(PERSONA_DROPPED_REASONS).toEqual([
      "global-exclude", "scope-disabled", "binding-disabled", "preset-missing",
      "preset-invalid", "preset-excluded", "exclusive-suppressed", "superseded",
      "duplicate-preset", "duplicate-text", "chat-script-disabled",
      "chat-script-slot-taken", "total-cap-exceeded",
    ]);
  });

  it("tanpa binding/legacy/keyword cocok: dropped kosong, katalog tak terkait tidak noise", () => {
    const plan = resolvePersonaStack({
      presets: [P("a", { keywords: ["tidak-cocok"] }), P("b")],
      bindings: { combo: { Lain: B("a") } },
      ...REQ,
    });
    expect(plan).toEqual({
      prepend: [], append: [], script: null, scopes: [],
      dropped: [], droppedTotal: 0, droppedTruncated: false,
    });
  });

  it("global-exclude: binding semua scope + legacy + pemenang keyword, alasan pertama", () => {
    const plan = resolvePersonaStack({
      presets: [P("a"), P("kw", { keywords: ["prov"] })],
      bindings: {
        combo: { C: { enabled: false, presetId: "a" } },
        provider: { prov: B("a") },
      },
      globalExcludes: ["prov/m"],
      legacyPreset: P("legacy"),
      scopeEnabled: { provider: false },
      ...REQ,
    });
    expect(plan.scopes).toEqual([]);
    expect(plan.droppedTotal).toBe(4);
    expect(plan.dropped.every((e) => e.reason === "global-exclude")).toBe(true);
    expect(plan.dropped.map((e) => `${e.scope}/${e.source}`).sort()).toEqual([
      "combo/binding", "combo/legacy", "keyword/keyword", "provider/binding",
    ]);
  });

  it("scope-disabled: binding scope mati tidak memutuskan, scope bawah jalan", () => {
    const plan = resolvePersonaStack({
      presets: [P("a"), P("b")],
      bindings: { provider: { prov: B("a") }, model: { "prov/m": B("b") } },
      scopeEnabled: { provider: false },
      ...REQ,
    });
    expect(plan.scopes).toEqual(["model"]);
    expect(byReason(plan, "scope-disabled")).toEqual([
      expect.objectContaining({ presetId: "a", scope: "provider", source: "binding", count: 1 }),
    ]);
  });

  it("binding-disabled OFF: decider combo menghalangi provider (superseded)", () => {
    const plan = resolvePersonaStack({
      presets: [P("a"), P("b")],
      bindings: {
        combo: { C: { enabled: false, presetId: "a" } },
        provider: { prov: B("b") },
      },
      ...REQ,
    });
    expect(plan.scopes).toEqual([]);
    expect(byReason(plan, "binding-disabled")).toHaveLength(1);
    expect(byReason(plan, "superseded")).toEqual([
      expect.objectContaining({ presetId: "b", byScope: "combo", byPresetId: "a" }),
    ]);
  });

  it("binding-disabled ON: opt-out mengalahkan semua lapis + legacy + keyword", () => {
    const plan = resolvePersonaStack({
      presets: [P("a"), P("b"), P("kw", { keywords: ["prov"] })],
      bindings: {
        global: { "*": B("b") },
        provider: { prov: { enabled: false, presetId: "a" } },
        model: { "prov/m": { enabled: false, presetId: "a" } },
      },
      legacyPreset: P("legacy"),
      stacking: true,
      ...REQ,
    });
    expect(plan.scopes).toEqual([]);
    expect(byReason(plan, "binding-disabled")).toHaveLength(2);
    expect(byReason(plan, "superseded").map((e) => e.source).sort())
      .toEqual(["binding", "keyword", "legacy"]);
    expect(byReason(plan, "superseded").every((e) => e.byScope === "provider")).toBe(true);
  });

  it("preset-missing: presetId null, id menggantung tidak di-echo; OFF menghalangi, ON tidak", () => {
    const args = {
      presets: [P("b")],
      bindings: {
        combo: { C: B("menggantung-sentinel") },
        provider: { prov: B("b") },
      },
      ...REQ,
    };
    const off = resolvePersonaStack(args);
    expect(off.scopes).toEqual([]);
    expect(byReason(off, "preset-missing")).toEqual([
      { presetId: null, scope: "combo", source: "binding", reason: "preset-missing", count: 1 },
    ]);
    expect(JSON.stringify(off.dropped)).not.toContain("menggantung-sentinel");
    const on = resolvePersonaStack({ ...args, stacking: true });
    expect(on.scopes).toEqual(["provider"]);
    expect(byReason(on, "preset-missing")).toHaveLength(1);
  });

  it("preset-invalid: binding ke preset rusak, legacy rusak menghalangi OFF, rantai keyword lanjut", () => {
    const plan = resolvePersonaStack({
      presets: [
        { id: "rusak", prompt: "  " },
        { id: "kw-rusak", prompt: "", keywords: ["prov"], order: 1 },
        P("kw", { keywords: ["prov"], order: 2 }),
      ],
      bindings: { provider: { prov: B("rusak") } },
      ...REQ,
    });
    // Provider decider invalid menghalangi keyword (asimetri OFF).
    expect(plan.scopes).toEqual([]);
    expect(byReason(plan, "preset-invalid").map((e) => e.presetId).sort())
      .toEqual(["kw-rusak", "rusak"]);
    expect(byReason(plan, "superseded")).toEqual([
      expect.objectContaining({ presetId: "kw", source: "keyword", byScope: "provider" }),
    ]);

    const legacy = resolvePersonaStack({
      presets: [P("b")],
      bindings: { provider: { prov: B("b") } },
      legacyPreset: { id: "legacy-rusak", prompt: "" },
      ...REQ,
    });
    expect(legacy.scopes).toEqual([]);
    expect(byReason(legacy, "preset-invalid")).toEqual([
      expect.objectContaining({ presetId: "legacy-rusak", source: "legacy" }),
    ]);
    expect(byReason(legacy, "superseded")).toHaveLength(1);
  });

  it("preset-excluded: binding decider OFF; rantai keyword berhenti di pemenang pertama", () => {
    const plan = resolvePersonaStack({
      presets: [
        P("a", { excludes: ["prov"] }),
        P("kw1", { keywords: ["prov"], excludes: ["C"], order: 1 }),
        P("kw2", { keywords: ["prov"], order: 2 }),
        P("kw3", { keywords: ["prov"], order: 3 }),
      ],
      bindings: { combo: { C: B("a") } },
      ...REQ,
    });
    expect(plan.scopes).toEqual([]);
    expect(byReason(plan, "preset-excluded").map((e) => e.presetId).sort())
      .toEqual(["a", "kw1"]);
    // kw2 pemenang rantai -> superseded; kw3 di luar rantai, tidak masuk.
    expect(byReason(plan, "superseded")).toEqual([
      expect.objectContaining({ presetId: "kw2", source: "keyword" }),
    ]);
    expect(JSON.stringify(plan.dropped)).not.toContain("kw3");
  });

  it("exclusive-suppressed ON: exclusive prioritas tertinggi menang sendiri", () => {
    const plan = resolvePersonaStack({
      presets: [P("g"), P("c"), P("m"), P("kw", { keywords: ["prov"] })],
      bindings: {
        global: { "*": B("g") },
        combo: { C: B("c", { exclusive: true }) },
        model: { "prov/m": B("m", { exclusive: true }) },
      },
      legacyPreset: P("legacy"),
      stacking: true,
      ...REQ,
    });
    expect(plan.scopes).toEqual(["combo"]);
    expect(plan.prepend.map((x) => x.text)).toEqual(["P-c"]);
    const suppressed = byReason(plan, "exclusive-suppressed");
    expect(suppressed.map((e) => `${e.scope}/${e.source}`).sort()).toEqual([
      "combo/legacy", "global/binding", "keyword/keyword", "model/binding",
    ]);
    expect(suppressed.every((e) => e.byScope === "combo" && e.byPresetId === "c")).toBe(true);
  });

  it("legacy ON: masuk posisi combo; binding combo hadir -> legacy superseded", () => {
    const args = {
      presets: [P("g"), P("c"), P("m")],
      bindings: { global: { "*": B("g") }, model: { "prov/m": B("m") } },
      legacyPreset: P("legacy"),
      stacking: true,
      ...REQ,
    };
    const inserted = resolvePersonaStack(args);
    expect(inserted.scopes).toEqual(["global", "combo", "model"]);
    expect(inserted.dropped).toEqual([]);
    const blocked = resolvePersonaStack({
      ...args,
      bindings: { ...args.bindings, combo: { C: B("c") } },
    });
    expect(blocked.scopes).toEqual(["global", "combo", "model"]);
    expect(byReason(blocked, "superseded")).toEqual([
      expect.objectContaining({ presetId: "legacy", source: "legacy", byScope: "combo", byPresetId: "c" }),
    ]);
  });

  it("duplicate-preset + duplicate-text ON", () => {
    const dupPreset = resolvePersonaStack({
      presets: [P("a")],
      bindings: { global: { "*": B("a") }, model: { "prov/m": B("a") } },
      stacking: true,
      ...REQ,
    });
    expect(dupPreset.scopes).toEqual(["global"]);
    expect(byReason(dupPreset, "duplicate-preset")).toEqual([
      expect.objectContaining({ presetId: "a", scope: "model", part: "prepend", byScope: "global", byPresetId: "a" }),
    ]);

    const dupText = resolvePersonaStack({
      presets: [
        { id: "a", prompt: "SAMA" },
        { id: "b", prompt: "SAMA", position: "append" },
      ],
      bindings: { global: { "*": B("a") }, model: { "prov/m": B("b") } },
      stacking: true,
      ...REQ,
    });
    expect(dupText.scopes).toEqual(["global"]);
    expect(byReason(dupText, "duplicate-text")).toEqual([
      expect.objectContaining({ presetId: "b", scope: "model", part: "append", byScope: "global", byPresetId: "a" }),
    ]);
  });

  it("chat-script-disabled + chat-script-slot-taken", () => {
    const script = (id) => ({
      id, mode: "chat-script",
      script: [{ role: "user", content: `u-${id}` }, { role: "assistant", content: `a-${id}` }],
    });
    const args = {
      presets: [script("s1"), script("s2")],
      bindings: { global: { "*": B("s1") }, model: { "prov/m": B("s2") } },
      stacking: true,
      ...REQ,
    };
    const disabled = resolvePersonaStack({ ...args, chatScriptEnabled: false });
    expect(disabled.script).toBeNull();
    expect(byReason(disabled, "chat-script-disabled")).toHaveLength(2);
    const taken = resolvePersonaStack({ ...args, chatScriptEnabled: true });
    expect(taken.script.presetId).toBe("s1");
    expect(byReason(taken, "chat-script-slot-taken")).toEqual([
      expect.objectContaining({ presetId: "s2", part: "script", byScope: "global", byPresetId: "s1" }),
    ]);
  });

  it("total-cap-exceeded: lapis yang tidak muat, total tidak berubah", () => {
    const big = (id, ch) => ({ id, prompt: ch.repeat(32000) });
    const plan = resolvePersonaStack({
      presets: [big("a", "a"), big("b", "b"), big("c", "c")],
      bindings: {
        global: { "*": B("a") },
        apiKey: { k1: B("b") },
        combo: { C: B("c") },
      },
      stacking: true,
      ...REQ,
    });
    expect(plan.scopes).toEqual(["global", "apiKey"]);
    expect(byReason(plan, "total-cap-exceeded")).toEqual([
      expect.objectContaining({ presetId: "c", scope: "combo", part: "prepend" }),
    ]);
  });
});

describe("agregasi, cap 20, sanitasi, urutan deterministik", () => {
  it("entri identik teragregasi count; cap 20 dengan droppedTotal akurat + truncated", () => {
    const presets = [];
    for (let i = 0; i < 25; i++) {
      presets.push(P(`kw${String(i).padStart(2, "0")}`, {
        keywords: ["prov"], excludes: ["C"], order: i,
      }));
    }
    // Duplikat identik kw00 ikut teragregasi.
    presets.push(P("kw00", { keywords: ["prov"], excludes: ["C"], order: 0 }));
    presets.push(P("menang", { keywords: ["prov"], order: 99 }));
    const plan = resolvePersonaStack({ presets, bindings: {}, ...REQ });
    expect(plan.scopes).toEqual(["keyword"]);
    expect(plan.dropped).toHaveLength(20);
    expect(plan.droppedTotal).toBe(26);
    expect(plan.droppedTruncated).toBe(true);
    expect(plan.dropped[0]).toEqual(expect.objectContaining({ presetId: "kw00", count: 2 }));
    // Deterministik: panggilan ulang urutan sama persis.
    expect(resolvePersonaStack({ presets, bindings: {}, ...REQ }).dropped)
      .toEqual(plan.dropped);
  });

  it("presetId/byPresetId disanitasi cap128 + strip kontrol", () => {
    const longId = `p${"x".repeat(200)}`;
    const ctrlId = "a\u0001b\u007fc";
    const plan = resolvePersonaStack({
      presets: [{ id: longId, prompt: "MENANG" }, { id: ctrlId, prompt: "KALAH" }],
      bindings: {
        combo: { C: B(longId) },
        provider: { prov: B(ctrlId) },
      },
      ...REQ,
    });
    expect(plan.dropped).toHaveLength(1);
    expect(plan.dropped[0].presetId).toBe("abc");
    expect(plan.dropped[0].byPresetId).toHaveLength(128);
    expect(plan.dropped[0].byPresetId).toBe(longId.slice(0, 128));
  });
});

describe("asimetri OFF/ON tidak diubah (applied bit-identik)", () => {
  it("legacy ter-exclude: OFF terpasang, ON dropped preset-excluded", () => {
    const args = {
      presets: [P("g")],
      bindings: { global: { "*": B("g") } },
      legacyPreset: P("legacy", { excludes: ["prov"] }),
      ...REQ,
    };
    const off = resolvePersonaStack(args);
    expect(off.prepend.map((x) => x.text)).toEqual(["P-legacy"]);
    const on = resolvePersonaStack({ ...args, stacking: true });
    expect(on.scopes).toEqual(["global"]);
    expect(byReason(on, "preset-excluded")).toEqual([
      expect.objectContaining({ presetId: "legacy", source: "legacy" }),
    ]);
  });

  it("exclusive diabaikan OFF; pemenang chat-script mati menghalangi bawah OFF", () => {
    const exclusiveOff = resolvePersonaStack({
      presets: [P("c"), P("m")],
      bindings: {
        combo: { C: B("c") },
        model: { "prov/m": B("m", { exclusive: true }) },
      },
      ...REQ,
    });
    expect(exclusiveOff.scopes).toEqual(["combo"]);
    expect(byReason(exclusiveOff, "superseded")).toHaveLength(1);

    const scriptWinner = resolvePersonaStack({
      presets: [
        { id: "s", mode: "chat-script", script: [{ role: "user", content: "u" }, { role: "assistant", content: "a" }] },
        P("b"),
      ],
      bindings: { combo: { C: B("s") }, provider: { prov: B("b") } },
      chatScriptEnabled: false,
      ...REQ,
    });
    expect(scriptWinner.scopes).toEqual([]);
    expect(byReason(scriptWinner, "chat-script-disabled")).toHaveLength(1);
    expect(byReason(scriptWinner, "superseded")).toHaveLength(1);
  });

  it("keyword ON: preset sudah terpasang dilewati, rantai lanjut ke berikutnya", () => {
    const plan = resolvePersonaStack({
      presets: [
        P("a", { keywords: ["prov"], order: 1 }),
        P("kw", { keywords: ["prov"], order: 2 }),
      ],
      bindings: { global: { "*": B("a") } },
      stacking: true,
      ...REQ,
    });
    expect(plan.scopes).toEqual(["global", "keyword"]);
    expect(plan.dropped).toEqual([]);
  });
});

describe("preview builder murni privacy-safe", () => {
  it("applied hanya presetId/scope/chars/scriptTurns, tanpa teks", () => {
    const plan = resolvePersonaStack({
      presets: [
        { id: "a", prompt: "12345" },
        { id: "b", prompt: "123", position: "append" },
        { id: "s", mode: "chat-script", script: [{ role: "user", content: "abcd" }, { role: "assistant", content: "xy" }] },
        P("kalah"),
      ],
      bindings: {
        global: { "*": B("a") },
        combo: { C: B("s") },
        model: { "prov/m": B("b") },
        provider: { prov: B("kalah") },
      },
      stacking: true,
      chatScriptEnabled: true,
      scopeEnabled: { provider: false },
      ...REQ,
    });
    const preview = buildPersonaPreview(plan);
    expect(preview.applied).toEqual([
      { presetId: "a", scope: "global", chars: 5, scriptTurns: 0 },
      { presetId: "b", scope: "model", chars: 3, scriptTurns: 0 },
      { presetId: "s", scope: "combo", chars: 6, scriptTurns: 2 },
    ]);
    expect(preview.dropped).toEqual(plan.dropped);
    expect(preview.droppedTotal).toBe(1);
    expect(preview.droppedTruncated).toBe(false);
    expect(JSON.stringify(preview)).not.toContain("12345");
  });

  it("plan buatan tangan tidak bisa menyelundupkan teks/field liar", () => {
    const preview = buildPersonaPreview({
      prepend: [{ presetId: "a", scope: "global", text: "RAHASIA", name: "RAHASIA" }],
      append: [],
      script: null,
      scopes: ["global"],
      dropped: [
        { presetId: "b", scope: "model", source: "binding", reason: "superseded", count: 1, prompt: "RAHASIA", keywords: ["RAHASIA"] },
        { presetId: "c", scope: "model", source: "binding", reason: "alasan-liar", count: 1 },
      ],
      droppedTotal: 2,
      droppedTruncated: false,
    });
    expect(JSON.stringify(preview)).not.toContain("RAHASIA");
    expect(preview.dropped).toEqual([
      { presetId: "b", scope: "model", source: "binding", reason: "superseded", count: 1 },
    ]);
    expect(buildPersonaPreview(null)).toEqual({
      applied: [], dropped: [], droppedTotal: 0, droppedTruncated: false,
    });
  });
});

describe("sentinel privacy + event persona.dropped", () => {
  const SENTINELS = [
    "SENTINEL-PROMPT", "SENTINEL-SCRIPT", "SENTINEL-NAME",
    "SENTINEL-KEYWORD", "SENTINEL-EXCLUDE", "SENTINEL-BINDING-KEY",
    "SENTINEL-KEY-ID", "SENTINEL-DANGLING",
  ];
  const sentinelArgs = () => ({
    presets: [
      {
        id: "a", name: "SENTINEL-NAME", prompt: "SENTINEL-PROMPT",
        keywords: ["SENTINEL-KEYWORD"], excludes: ["SENTINEL-EXCLUDE"],
      },
      {
        id: "s", name: "SENTINEL-NAME", mode: "chat-script",
        script: [
          { role: "user", content: "SENTINEL-SCRIPT" },
          { role: "assistant", content: "SENTINEL-SCRIPT" },
        ],
      },
    ],
    bindings: {
      combo: { "SENTINEL-BINDING-KEY": B("a") },
      provider: { prov: B("SENTINEL-DANGLING") },
      model: { "prov/m": B("s") },
    },
    comboName: "SENTINEL-BINDING-KEY",
    providerId: "prov",
    modelId: "prov/m",
    keyId: "SENTINEL-KEY-ID",
    stacking: true,
    chatScriptEnabled: false,
  });

  it("penanda tidak muncul di dropped/preview/console", () => {
    const logs = [];
    const spies = ["log", "warn", "error", "info"].map((m) =>
      vi.spyOn(console, m).mockImplementation((...a) => logs.push(a.join(" "))));
    try {
      const plan = resolvePersonaStack(sentinelArgs());
      const preview = buildPersonaPreview(plan);
      for (const sentinel of SENTINELS) {
        expect(JSON.stringify(plan.dropped)).not.toContain(sentinel);
        expect(JSON.stringify(preview)).not.toContain(sentinel);
        expect(logs.join("\n")).not.toContain(sentinel);
      }
      expect(plan.dropped.map((e) => e.reason).sort())
        .toEqual(["chat-script-disabled", "preset-missing"]);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  async function runPipeline(personaSettings) {
    const pipeline = createChatPipeline({ flags: { persona: true } });
    const body = { model: "C", messages: [{ role: "user", content: "hai" }] };
    const ctx = pipeline.begin({
      body, comboName: "C",
      settings: { persona: personaSettings },
      apiKey: "sk-test",
    });
    let sentBody = null;
    let sentPlan = null;
    await ctx.tryTarget({ targetKey: "prov/m", modelIds: ["C"], body }, async (b, plan) => {
      sentBody = b;
      sentPlan = plan;
      return { success: true, status: 200, response: new Response("{}", { status: 200 }) };
    });
    return { ctx, sentBody, sentPlan };
  }

  it("event terpisah emit walau scopes kosong; envelope persis; nol log", async () => {
    const logs = [];
    const spies = ["log", "warn", "error", "info"].map((m) =>
      vi.spyOn(console, m).mockImplementation((...a) => logs.push(a.join(" "))));
    try {
      const { ctx, sentBody } = await runPipeline({
        presets: [{ id: "a", name: "SENTINEL-NAME", prompt: "SENTINEL-PROMPT" }],
        bindings: { combo: { C: B("a") } },
        globalExcludes: ["prov"],
      });
      expect(ctx.events.find((e) => e.type === "persona.applied")).toBeUndefined();
      const event = ctx.events.find((e) => e.type === "persona.dropped");
      expect(event).toEqual({
        type: "persona.dropped",
        targetKey: "prov/m",
        dropped: [{
          presetId: "a", scope: "combo", source: "binding",
          reason: "global-exclude", count: 1, part: "prepend",
        }],
        droppedTotal: 1,
        droppedTruncated: false,
      });
      // Dropped/prompt tidak ke upstream body, tidak ke console.
      expect(JSON.stringify(sentBody)).not.toContain("SENTINEL-PROMPT");
      expect(JSON.stringify(sentBody)).not.toContain("persona.dropped");
      expect(JSON.stringify(sentBody)).not.toContain("global-exclude");
      expect(logs.join("\n")).not.toContain("SENTINEL-PROMPT");
      expect(logs.join("\n")).not.toContain("persona.dropped");
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it("dropped kosong: tidak emit persona.dropped; applied tetap emit", async () => {
    const { ctx } = await runPipeline({
      presets: [{ id: "a", prompt: "HALO" }],
      bindings: { combo: { C: B("a") } },
    });
    expect(ctx.events.find((e) => e.type === "persona.dropped")).toBeUndefined();
    expect(ctx.events.find((e) => e.type === "persona.applied")).toBeTruthy();
  });

  it("chatCore upstream hanya membaca prepend/append/script/scopes, bukan dropped", () => {
    const src = readFileSync(
      new URL("../../open-sse/handlers/chatCore.js", import.meta.url), "utf8",
    );
    expect(src).not.toContain("dropped");
    expect(src).toContain("promptInjection.prepend");
  });
});

describe("REVISE P2: id katalog duplikat — pemenang lama per mode", () => {
  it("OFF sorted-last (order tertinggi) menang; ON input-last menang", () => {
    const args = {
      presets: [
        { id: "dup", prompt: "ORDER-TINGGI", order: 9 },
        { id: "dup", prompt: "INPUT-TERAKHIR", order: 1 },
      ],
      bindings: { combo: { C: B("dup") } },
      ...REQ,
    };
    const off = resolvePersonaStack(args);
    expect(off.prepend).toEqual([{ presetId: "dup", scope: "combo", text: "ORDER-TINGGI" }]);
    const on = resolvePersonaStack({ ...args, stacking: true });
    expect(on.prepend).toEqual([{ presetId: "dup", scope: "combo", text: "INPUT-TERAKHIR" }]);
  });

  it("OFF: sorted-last ter-exclude = decider excluded, bukan jatuh ke input-last", () => {
    const plan = resolvePersonaStack({
      presets: [
        { id: "dup", prompt: "TINGGI-EXCLUDED", order: 9, excludes: ["prov"] },
        { id: "dup", prompt: "INPUT-TERAKHIR", order: 1 },
      ],
      bindings: { combo: { C: B("dup") } },
      ...REQ,
    });
    expect(plan.scopes).toEqual([]);
    expect(byReason(plan, "preset-excluded")).toHaveLength(1);
  });
});

describe("REVISE P3: preview whitelist enum scope/source/byScope", () => {
  it("nilai liar tidak di-echo; nilai sah lolos", () => {
    const preview = buildPersonaPreview({
      prepend: [
        { presetId: "a", scope: "SENTINEL-SCOPE", text: "x" },
        { presetId: "b", scope: "keyword", text: "yy" },
      ],
      append: [],
      script: { presetId: "s", scope: "SENTINEL-SCRIPT-SCOPE", turns: [{ role: "user", content: "u" }] },
      dropped: [
        { presetId: "c", scope: "SENTINEL-SCOPE", source: "SENTINEL-SOURCE", reason: "superseded", count: 1, byScope: "SENTINEL-BY", byPresetId: "a" },
        { presetId: "d", scope: "model", source: "legacy", reason: "superseded", count: 1, byScope: "combo", byPresetId: "a" },
        { presetId: "e", scope: "keyword", source: "keyword", reason: "superseded", count: 1, byScope: "apiKey", byPresetId: "a" },
      ],
      droppedTotal: 3,
      droppedTruncated: false,
    });
    expect(JSON.stringify(preview)).not.toContain("SENTINEL");
    expect(preview.applied).toEqual([
      { presetId: "a", scope: null, chars: 1, scriptTurns: 0 },
      { presetId: "b", scope: "keyword", chars: 2, scriptTurns: 0 },
      { presetId: "s", scope: null, chars: 1, scriptTurns: 1 },
    ]);
    expect(preview.dropped).toEqual([
      { presetId: "c", scope: null, source: null, reason: "superseded", count: 1, byPresetId: "a" },
      { presetId: "d", scope: "model", source: "legacy", reason: "superseded", count: 1, byScope: "combo", byPresetId: "a" },
      { presetId: "e", scope: "keyword", source: "keyword", reason: "superseded", count: 1, byScope: "apiKey", byPresetId: "a" },
    ]);
  });
});

describe("REVISE P3: preview preset-missing presetId null", () => {
  it("id menggantung plan buatan tangan tidak di-echo", () => {
    const preview = buildPersonaPreview({
      prepend: [], append: [], script: null,
      dropped: [
        { presetId: "menggantung-sentinel", scope: "combo", source: "binding", reason: "preset-missing", count: 1 },
        { presetId: "rusak", scope: "model", source: "binding", reason: "preset-invalid", count: 1 },
      ],
      droppedTotal: 2, droppedTruncated: false,
    });
    expect(preview.dropped[0].presetId).toBeNull();
    expect(JSON.stringify(preview)).not.toContain("menggantung-sentinel");
    // Reason lain tetap membawa presetId tersanitasi.
    expect(preview.dropped[1].presetId).toBe("rusak");
  });
});

describe("REVISE P3: preview clamp droppedTotal >= 0", () => {
  it("droppedTotal negatif jadi 0; positif utuh", () => {
    const base = { prepend: [], append: [], script: null, dropped: [] };
    expect(buildPersonaPreview({ ...base, droppedTotal: -5 }).droppedTotal).toBe(0);
    expect(buildPersonaPreview({ ...base, droppedTotal: -0.5 }).droppedTotal).toBe(0);
    expect(buildPersonaPreview({ ...base, droppedTotal: 7 }).droppedTotal).toBe(7);
  });
});

describe("REVISE P3: OFF keyword preset terpasang bukan dropped superseded", () => {
  it("binding menang preset sama dengan pemenang keyword: rantai lanjut, pemenang berikut superseded", () => {
    const plan = resolvePersonaStack({
      presets: [
        P("a", { keywords: ["prov"], order: 1 }),
        P("kw", { keywords: ["prov"], order: 2 }),
      ],
      bindings: { combo: { C: B("a") } },
      ...REQ,
    });
    expect(plan.scopes).toEqual(["combo"]);
    expect(plan.prepend.map((x) => x.text)).toEqual(["P-a"]);
    // "a" terpasang lewat combo: tidak muncul sebagai keyword superseded.
    expect(plan.dropped).toEqual([
      expect.objectContaining({
        presetId: "kw", scope: "keyword", source: "keyword",
        reason: "superseded", byScope: "combo", byPresetId: "a",
      }),
    ]);
  });

  it("tanpa keyword berikut: dropped kosong; legacy terpasang sama", () => {
    const binding = resolvePersonaStack({
      presets: [P("a", { keywords: ["prov"] })],
      bindings: { combo: { C: B("a") } },
      ...REQ,
    });
    expect(binding.scopes).toEqual(["combo"]);
    expect(binding.dropped).toEqual([]);
    const legacy = resolvePersonaStack({
      presets: [P("legacy", { keywords: ["prov"] })],
      bindings: {},
      legacyPreset: P("legacy", { keywords: ["prov"] }),
      ...REQ,
    });
    expect(legacy.scopes).toEqual(["combo"]);
    expect(legacy.dropped).toEqual([]);
  });

  it("blocker tidak terpasang (disabled): keyword preset sama tetap superseded", () => {
    const plan = resolvePersonaStack({
      presets: [P("a", { keywords: ["prov"] })],
      bindings: { combo: { C: { enabled: false, presetId: "a" } } },
      ...REQ,
    });
    expect(plan.scopes).toEqual([]);
    expect(byReason(plan, "superseded")).toEqual([
      expect.objectContaining({ presetId: "a", source: "keyword", byScope: "combo" }),
    ]);
  });
});

describe("REVISE P3: sort dropped tiebreak part deterministik", () => {
  it("entri sama kecuali part: urutan prepend<append<script apa pun urutan input", () => {
    const mk = (orders) => resolvePersonaStack({
      presets: [
        { id: "dup", prompt: "APPEND", position: "append", keywords: ["prov"], excludes: ["C"], order: orders[0] },
        { id: "dup", prompt: "SCRIPT", mode: "chat-script", script: [{ role: "user", content: "u" }, { role: "assistant", content: "a" }], keywords: ["prov"], excludes: ["C"], order: orders[1] },
        { id: "dup", prompt: "PREPEND", keywords: ["prov"], excludes: ["C"], order: orders[2] },
        P("menang", { keywords: ["prov"], order: 99 }),
      ],
      bindings: {},
      ...REQ,
    });
    // Rantai keyword memproses append -> script -> prepend (order).
    const a = mk([1, 2, 3]);
    expect(a.dropped.map((e) => e.part)).toEqual(["prepend", "append", "script"]);
    expect(a.dropped.every((e) => e.presetId === "dup" && e.reason === "preset-excluded")).toBe(true);
    // Permutasi order rantai tidak mengubah urutan dropped akhir.
    const b = mk([3, 1, 2]);
    expect(b.dropped).toEqual(a.dropped);
  });
});
