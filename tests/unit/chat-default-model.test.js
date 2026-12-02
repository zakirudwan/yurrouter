// YurRouter — unit test pickDefaultModel (default BasicChat).
// Run: cd tests && npx vitest run chat-default-model.test.js

import { describe, it, expect } from "vitest";
import { dedupeModels, pickDefaultModel, PREFERRED_DEFAULT_MODELS, resolveRestoredModel, resolveStoredChatModel } from "@/lib/yur/chatDefaultModel.js";

const live = (id) => ({ id, name: id, source: "live", connectionIds: ["conn-ag"] });
const stat = (id) => ({ id, name: id, source: "static", connectionIds: null });

// Katalog live Antigravity ASLI (GET /api/providers/<koneksi-ag>/models,
// server tes 20130, 2 Des 2026): 15 model, semuanya Gemini, NOL Claude.
const AG_LIVE_IDS = [
  "gemini-4-hydrogen-tiered-xhigh", "gemini-3.1-flash-lite", "gemini-4-hydrogen-high",
  "gemini-2.5-flash-lite", "gemini-4-hydrogen-medium", "gemini-3.1-flash-image",
  "gemini-3.8-flash-tiered", "gemini-3-flash", "gemini-4-hydrogen-low",
  "gemini-4-hydrogen-sonar", "gemini-3.5-flash-lite", "gemini-4-hydrogen-xhigh",
  "gemini-2.5-flash-thinking", "gemini-4-hydrogen-tiered-high", "gemini-2.5-flash",
];

// Grup + indeks melalui jalur asli BasicChat/Chat: model statis berprefix
// provider ditambahkan dulu, model live sesudahnya dengan id TELANJANG
// (bentuk asli /api/providers/[id]/models Antigravity — tanpa prefix),
// lalu dedupeModels(). Duplikat beda-bentuk tidak menyatu, tetapi entri
// live harus tetap tersisa supaya validasi katalog live bekerja.
function buildAgGroup() {
  const models = dedupeModels([
    stat("antigravity/claude-opus-4-6-thinking"),
    stat("antigravity/claude-sonnet-4-6"),
    stat("antigravity/gemini-4-hydrogen-low"),
    stat("antigravity/gemini-4-hydrogen-high"),
    ...AG_LIVE_IDS.map((id) => live(id)),
  ]);
  const group = { providerId: "antigravity", providerName: "Antigravity", models };
  const modelIndex = new Map();
  for (const m of models) modelIndex.set(m.id, { ...m, providerId: "antigravity" });
  return { group, modelIndex, providerGroups: [group] };
}

describe("dedupeModels (jalur asli statis -> live)", () => {
  it("duplikat statis dulu lalu live ber-id sama menghasilkan source live", () => {
    const models = dedupeModels([
      stat("antigravity/gemini-4-hydrogen-low"),
      live("antigravity/gemini-4-hydrogen-low"),
    ]);
    expect(models).toHaveLength(1);
    expect(models[0].source).toBe("live");
    // null statis tetap menang: model tersedia untuk semua akun.
    expect(models[0].connectionIds).toBeNull();
  });

  it("grup hasil dedupe menolak sesi Claude basi dan memilih Gemini low", () => {
    const { group, modelIndex, providerGroups } = buildAgGroup();
    // Id live telanjang: 15 entri live tersisa di samping entri statis.
    expect(group.models.filter((m) => m.source === "live")).toHaveLength(15);
    expect(resolveRestoredModel(
      "antigravity/claude-opus-4-6-thinking",
      modelIndex,
      providerGroups,
    )).toBeNull();
    expect(pickDefaultModel(group.providerId, group.models)?.id)
      .toBe("antigravity/gemini-4-hydrogen-low");
  });
});

describe("pickDefaultModel", () => {
  it("Antigravity: pilih gemini-4-hydrogen-low bila ada (bentuk id statis)", () => {
    const models = [
      stat("antigravity/claude-opus-4-6-thinking"),
      stat("antigravity/gemini-4-hydrogen-low"),
      live("gemini-3-flash"),
    ];
    expect(pickDefaultModel("antigravity", models)).toEqual(models[1]);
  });

  it("Antigravity: pilih gemini-4-hydrogen-low bila hanya ada bentuk id live", () => {
    const models = [live("gemini-3-flash"), live("gemini-4-hydrogen-low")];
    expect(pickDefaultModel("antigravity", models)).toEqual(models[1]);
  });

  it("Antigravity: model preferensi tidak ada di daftar -> model live pertama", () => {
    const models = [stat("antigravity/claude-opus-4-6-thinking"), live("gemini-3-flash"), live("gemini-4-hydrogen-high")];
    expect(pickDefaultModel("antigravity", models)).toEqual(models[1]);
  });

  it("tanpa model live, pilih model pertama (perilaku lama)", () => {
    const models = [stat("x/a-model"), stat("x/b-model")];
    expect(pickDefaultModel("x", models)).toEqual(models[0]);
  });

  it("daftar kosong -> null", () => {
    expect(pickDefaultModel("antigravity", [])).toBeNull();
    expect(pickDefaultModel("antigravity", null)).toBeNull();
  });

  it("map preferensi memuat model yang terbukti hidup", () => {
    expect(PREFERRED_DEFAULT_MODELS.antigravity).toBe("gemini-4-hydrogen-low");
  });
});

describe("resolveRestoredModel (sesi tersimpan vs katalog live)", () => {
  it("sesi claude-opus-4-6-thinking (statis, tidak ada di live) -> null (basi)", () => {
    const { group, modelIndex, providerGroups } = buildAgGroup();
    expect(resolveRestoredModel("antigravity/claude-opus-4-6-thinking", modelIndex, providerGroups)).toBeNull();
    expect(group.models.some((m) => m.source === "live")).toBe(true);
  });

  it("sesi gemini-4-hydrogen-low (statis, ada di live) -> dikembalikan", () => {
    const { modelIndex, providerGroups } = buildAgGroup();
    const out = resolveRestoredModel("antigravity/gemini-4-hydrogen-low", modelIndex, providerGroups);
    expect(out?.id).toBe("antigravity/gemini-4-hydrogen-low");
  });

  it("sesi model live telanjang -> dikembalikan", () => {
    const models = [live("gemini-4-hydrogen-high")];
    const group = { providerId: "antigravity", providerName: "Antigravity", models };
    const modelIndex = new Map(models.map((m) => [m.id, { ...m, providerId: "antigravity" }]));
    const out = resolveRestoredModel("gemini-4-hydrogen-high", modelIndex, [group]);
    expect(out?.id).toBe("gemini-4-hydrogen-high");
  });

  it("grup tanpa katalog live: model statis tetap dipercaya", () => {
    const models = [stat("x/a-model"), stat("x/b-model")];
    const group = { providerId: "x", providerName: "X", models };
    const modelIndex = new Map(models.map((m) => [m.id, { ...m, providerId: "x" }]));
    expect(resolveRestoredModel("x/b-model", modelIndex, [group])?.id).toBe("x/b-model");
  });

  it("modelId tidak dikenal / kosong -> null", () => {
    const { modelIndex, providerGroups } = buildAgGroup();
    expect(resolveRestoredModel("antigravity/tidak-ada", modelIndex, providerGroups)).toBeNull();
    expect(resolveRestoredModel("", modelIndex, providerGroups)).toBeNull();
    expect(resolveRestoredModel(null, modelIndex, providerGroups)).toBeNull();
  });

  it("alur init: sesi basi -> pickDefaultModel memberi gemini-4-hydrogen-low", () => {
    const { group, modelIndex, providerGroups } = buildAgGroup();
    const restored = resolveRestoredModel("antigravity/claude-opus-4-6-thinking", modelIndex, providerGroups);
    const fallback = restored || pickDefaultModel(group.providerId, group.models);
    expect(fallback?.id).toBe("antigravity/gemini-4-hydrogen-low");
  });
});

describe("resolveStoredChatModel (sesi Chat /dashboard/chat)", () => {
  const aliasToId = { ag: "antigravity" };

  it("sesi lama claude-opus-4-6-thinking dialihkan ke gemini-4-hydrogen-low", () => {
    const { providerGroups } = buildAgGroup();
    const out = resolveStoredChatModel(
      "antigravity/claude-opus-4-6-thinking",
      providerGroups,
      aliasToId,
    );
    expect(out?.id).toContain("gemini-4-hydrogen-low");
    expect(out?.providerId).toBe("antigravity");
  });

  it("sesi valid bentuk alias ag/gemini-4-hydrogen-low dipertahankan", () => {
    const { providerGroups } = buildAgGroup();
    const out = resolveStoredChatModel("ag/gemini-4-hydrogen-low", providerGroups, aliasToId);
    expect(out?.id).toContain("gemini-4-hydrogen-low");
  });

  it("pilihan manual model live lain tidak ditimpa default", () => {
    const { providerGroups } = buildAgGroup();
    const out = resolveStoredChatModel("antigravity/gemini-3-flash", providerGroups, aliasToId);
    expect(out?.id).toContain("gemini-3-flash");
  });

  it("provider tidak dikenal / grup belum termuat -> null (nilai sesi dipertahankan)", () => {
    const { providerGroups } = buildAgGroup();
    expect(resolveStoredChatModel("unknown/model-x", providerGroups, aliasToId)).toBeNull();
    expect(resolveStoredChatModel("antigravity/gemini-3-flash", [], aliasToId)).toBeNull();
    expect(resolveStoredChatModel("", providerGroups, aliasToId)).toBeNull();
  });

  it("default Chat tanpa pilihan = hydrogen-low, bukan modelOptions[0] alfabetis", () => {
    const { group } = buildAgGroup();
    const sorted = [...group.models].sort((a, b) => a.name.localeCompare(b.name));
    expect(sorted[0].id).toBe("antigravity/claude-opus-4-6-thinking");
    expect(pickDefaultModel(group.providerId, sorted)?.id)
      .toContain("gemini-4-hydrogen-low");
  });
});
