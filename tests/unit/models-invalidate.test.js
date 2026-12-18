import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleModelsInvalidate,
  validateModelsInvalidatePayload,
  __resetModelsInvalidateSeenForTest,
} from "../../src/lib/yur/modelsInvalidate.js";
import {
  getCachedModelsList,
  setCachedModelsList,
  clearModelsListCache,
} from "../../src/lib/yur/modelsListCache.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    clearModelsListCache: () => calls.push("clear"),
  };
}

const validPayload = {
  v: 1,
  eventId: "evt-models-0001",
  type: "models.updated",
};

describe("kanal invalidasi models Rust->Node", () => {
  beforeEach(() => {
    __resetModelsInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
    clearModelsListCache();
  });

  it("models.updated: bersihkan cache sekali, tanpa audit", () => {
    const calls = [];
    const r = handleModelsInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(validPayload) },
      fakeDeps(calls)
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual(["clear"]);
  });

  it("dedupe eventId: kiriman ulang tidak membersihkan dobel", () => {
    const calls = [];
    const args = { token: TOKEN, bodyText: JSON.stringify(validPayload) };
    handleModelsInvalidate(args, fakeDeps(calls));
    const again = handleModelsInvalidate(args, fakeDeps(calls));
    expect(again).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls).toEqual(["clear"]);
  });

  it("token salah/absen 403, tanpa clear", () => {
    const calls = [];
    for (const token of ["salah".repeat(16), "", null, undefined]) {
      const r = handleModelsInvalidate(
        { token, bodyText: JSON.stringify(validPayload) },
        fakeDeps(calls)
      );
      expect(r.status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("payload ketat: kunci ekstra/hilang, type asing/warisan, eventId", () => {
    const bad = [
      { ...validPayload, extra: 1 },
      { v: 1, type: "models.updated" },
      { ...validPayload, v: 2 },
      { ...validPayload, type: "models.deleted" },
      { ...validPayload, type: "constructor" },
      { ...validPayload, type: "__proto__" },
      { ...validPayload, eventId: "pendek" },
      { ...validPayload, eventId: "evt models 0001" },
      { ...validPayload, eventId: 42 },
      null,
      [],
      "models.updated",
    ];
    for (const body of bad) {
      expect(validateModelsInvalidatePayload(body).ok).toBe(false);
    }
    expect(validateModelsInvalidatePayload(validPayload).ok).toBe(true);
  });

  it("JSON rusak 400 + body raksasa 413, tanpa clear", () => {
    const calls = [];
    expect(handleModelsInvalidate(
      { token: TOKEN, bodyText: "{rusak" }, fakeDeps(calls)).status).toBe(400);
    expect(handleModelsInvalidate(
      { token: TOKEN, bodyText: "x".repeat(16385) }, fakeDeps(calls)).status).toBe(413);
    expect(calls).toEqual([]);
  });

  it("cache daftar: set/get segar, clear mengosongkan", () => {
    expect(getCachedModelsList()).toBeNull();
    const models = [{ provider: "p", model: "m" }];
    setCachedModelsList(models);
    expect(getCachedModelsList()).toBe(models);
    clearModelsListCache();
    expect(getCachedModelsList()).toBeNull();
  });
});
