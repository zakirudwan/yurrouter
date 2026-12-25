/**
 * Provider free no-auth di dropdown Obrolan/Scan (useProviderModels).
 *
 * Bug: hook hanya membangun grup dari baris koneksi /api/providers,
 * jadi provider free no-auth LLM (opencode/OpenCode Free, devin-cli,
 * pollinations) yang tidak punya koneksi hilang dari dropdown — padahal
 * backend punya koneksi virtual noauth untuk mereka dan
 * ModelSelectModal sudah memasukkannya. Logika grupnya diekstrak ke
 * helper murni noAuthProviderGroups supaya bisa dites tanpa React.
 *
 * Run: cd tests && npx vitest run use-provider-models-noauth.test.js
 */
import { describe, expect, it } from "vitest";
import {
  buildNoAuthLlmGroups,
  mergeNoAuthLlmGroups,
} from "@/shared/utils/noAuthProviderGroups.js";
import { resolveProviderId } from "@/shared/constants/providers.js";

const byId = (groups) => Object.fromEntries(groups.map((g) => [g.providerId, g]));

describe("buildNoAuthLlmGroups — registry asli, tanpa koneksi", () => {
  it("memunculkan opencode, devin-cli, pollinations dengan connections kosong", () => {
    const groups = byId(buildNoAuthLlmGroups({ allConnections: [] }));

    for (const providerId of ["opencode", "devin-cli", "pollinations"]) {
      expect(groups[providerId], providerId).toBeDefined();
      expect(groups[providerId].connections).toEqual([]);
      expect(groups[providerId].noAuth).toBe(true);
      expect(groups[providerId].models.length).toBeGreaterThan(0);
    }
    expect(groups.opencode.rawName).toBe("OpenCode Free");
  });

  it("requestModel = providerId/modelId (kunci persona), bukan alias oc/dv/pol", () => {
    const groups = byId(buildNoAuthLlmGroups({ allConnections: [] }));

    expect(groups.opencode.models.map((m) => m.requestModel))
      .toContain("opencode/big-pickle");
    expect(groups["devin-cli"].models.map((m) => m.requestModel))
      .toContain("devin-cli/swe-1.6");
    expect(groups.pollinations.models.map((m) => m.requestModel))
      .toContain("pollinations/openai");

    // Routing menerima prefix id maupun alias dan memetakannya ke id
    // yang sama — jadi bentuk providerId aman dan konsisten dengan
    // binding persona provider/model.
    expect(resolveProviderId("oc")).toBe("opencode");
    expect(resolveProviderId("dv")).toBe("devin-cli");
    expect(resolveProviderId("pol")).toBe("pollinations");
    for (const group of Object.values(groups)) {
      for (const model of group.models) {
        expect(model.id).toBe(model.requestModel);
        expect(model.providerId).toBe(group.providerId);
        expect(model.connectionIds).toBeNull();
        expect(resolveProviderId(model.requestModel.split("/")[0]))
          .toBe(group.providerId);
      }
    }
  });

  it("model non-LLM statis tidak ikut (jev systemone milik opencode)", () => {
    const groups = byId(buildNoAuthLlmGroups({ allConnections: [] }));
    expect(groups.opencode.models.map((m) => m.requestModel))
      .not.toContain("opencode/jev-1.13-free");
  });

  it("hidden, non-LLM, dan lokal tanpa model statis tidak dimunculkan", () => {
    const groups = byId(buildNoAuthLlmGroups({ allConnections: [] }));
    expect(groups["mimo-free"]).toBeUndefined(); // hidden
    expect(groups.searxng).toBeUndefined(); // webSearch saja
    expect(groups["edge-tts"]).toBeUndefined(); // tts saja
    expect(groups["lm-studio"]).toBeUndefined(); // noAuth lokal, models: []
  });

  it("provider yang semua koneksinya nonaktif tidak dimunculkan lagi", () => {
    const groups = byId(buildNoAuthLlmGroups({
      allConnections: [{ provider: "opencode", isActive: false }],
    }));
    expect(groups.opencode).toBeUndefined();
    expect(groups.pollinations).toBeDefined();
  });

  it("masih ada koneksi aktif = bukan deactivated", () => {
    const groups = byId(buildNoAuthLlmGroups({
      allConnections: [
        { provider: "opencode", isActive: false },
        { provider: "opencode", isActive: true },
      ],
    }));
    expect(groups.opencode).toBeDefined();
  });

  it("provider yang sudah punya grup koneksi tidak diduplikat", () => {
    const groups = byId(buildNoAuthLlmGroups({
      allConnections: [{ provider: "pollinations", isActive: true }],
      existingProviderIds: ["pollinations"],
    }));
    expect(groups.pollinations).toBeUndefined();
    expect(groups.opencode).toBeDefined();
  });
});

describe("mergeNoAuthLlmGroups — keputusan error pemilih", () => {
  it("hanya free yang ada: grup terisi, tanpa error 'belum ada provider'", () => {
    const { groups, error } = mergeNoAuthLlmGroups([], {
      allConnections: [],
      hasConnections: false,
    });
    expect(error).toBe("");
    expect(groups.map((g) => g.providerId)).toEqual(
      expect.arrayContaining(["opencode", "devin-cli", "pollinations"]),
    );
  });

  it("grup koneksi dipertahankan dan free yang sama tidak dobel", () => {
    const connected = [{
      providerId: "opencode",
      rawName: "",
      connections: [{ id: "c1", provider: "opencode", isActive: true }],
      models: [{ id: "opencode/x", requestModel: "opencode/x", name: "X", providerId: "opencode" }],
    }];
    const { groups, error } = mergeNoAuthLlmGroups(connected, {
      allConnections: connected[0].connections,
      hasConnections: true,
    });
    expect(error).toBe("");
    expect(groups.filter((g) => g.providerId === "opencode")).toHaveLength(1);
    expect(groups[0]).toBe(connected[0]);
  });

  it("benar-benar kosong (semua free deactivated): error belum terhubung", () => {
    const { groups, error } = mergeNoAuthLlmGroups([], {
      allConnections: [
        { provider: "opencode", isActive: false },
        { provider: "devin-cli", isActive: false },
        { provider: "pollinations", isActive: false },
        { provider: "kilo-gateway", isActive: false },
      ],
      hasConnections: false,
    });
    expect(groups).toEqual([]);
    expect(error).toContain("Belum ada provider terhubung");
  });
});

describe("buildNoAuthLlmGroups — filter generik (provider suntikan)", () => {
  const providers = {
    "free-llm": { name: "Free LLM", noAuth: true, serviceKinds: ["llm"] },
    "free-default-kind": { name: "Free Default", noAuth: true },
    "free-hidden": { name: "Hidden", noAuth: true, hidden: true, serviceKinds: ["llm"] },
    "free-tts": { name: "TTS", noAuth: true, serviceKinds: ["tts"] },
    "keyed-llm": { name: "Keyed", serviceKinds: ["llm"] },
    "free-empty": { name: "Empty", noAuth: true, serviceKinds: ["llm"] },
  };
  const catalog = {
    "free-llm": [
      { id: "b-model", name: "B Model" },
      { id: "a-model", name: "A Model", kind: "llm" },
      { id: "a-model", name: "A Model duplikat" },
      { id: "img", name: "Image", kind: "image" },
      { name: "tanpa id" },
    ],
    "free-default-kind": [{ id: "m1", name: "M1" }],
    "free-hidden": [{ id: "m1", name: "M1" }],
    "free-tts": [{ id: "m1", name: "M1" }],
    "keyed-llm": [{ id: "m1", name: "M1" }],
    "free-empty": [],
  };
  const getModels = (providerId) => catalog[providerId] || [];

  it("hanya noAuth + tidak hidden + llm + punya model statis LLM", () => {
    const groups = byId(buildNoAuthLlmGroups({ providers, getModels }));
    expect(Object.keys(groups).sort()).toEqual(["free-default-kind", "free-llm"]);
    // Dedup per id, model image dibuang, urut nama.
    expect(groups["free-llm"].models.map((m) => m.requestModel))
      .toEqual(["free-llm/a-model", "free-llm/b-model"]);
    expect(groups["free-default-kind"].models[0].requestModel)
      .toBe("free-default-kind/m1");
  });
});
