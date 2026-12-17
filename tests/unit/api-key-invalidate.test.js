import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleKeyInvalidate,
  validateKeyInvalidatePayload,
  __resetKeyInvalidateSeenForTest,
} from "../../src/lib/yur/keyInvalidate.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    recordAuditEvent: (e) => calls.push(["audit", e]),
  };
}

const validPayload = {
  v: 1,
  eventId: "evt-key-0001",
  type: "api_key.created",
  id: "123e4567-e89b-42d3-a456-426614174000",
  name: "Kunci A",
};

describe("kanal invalidasi api-key Rust->Node", () => {
  beforeEach(() => {
    __resetKeyInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("created: audit persis apiKeysRepo {id,name}, tanpa key/hash", () => {
    const calls = [];
    const r = handleKeyInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(validPayload) },
      fakeDeps(calls)
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["audit", {
        type: "api_key.created",
        actor: "dashboard",
        detail: { id: validPayload.id, name: "Kunci A" },
      }],
    ]);
  });

  it("dedupe eventId: kiriman ulang tidak audit dobel", () => {
    const calls = [];
    const args = { token: TOKEN, bodyText: JSON.stringify(validPayload) };
    handleKeyInvalidate(args, fakeDeps(calls));
    const again = handleKeyInvalidate(args, fakeDeps(calls));
    expect(again).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls).toHaveLength(1);
  });

  it("token salah/absen 403, tanpa audit", () => {
    const calls = [];
    for (const token of ["salah".repeat(16), "", null, undefined]) {
      const r = handleKeyInvalidate(
        { token, bodyText: JSON.stringify(validPayload) },
        fakeDeps(calls)
      );
      expect(r.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it("payload ketat: kunci ekstra (key/hash/machineId) ditolak", () => {
    const bad = [
      { ...validPayload, extra: 1 },
      { ...validPayload, key: "sk-yur-contoh" },
      { ...validPayload, keyHash: "a".repeat(64) },
      { ...validPayload, machineId: "m123" },
      { ...validPayload, name: undefined },
      { ...validPayload, type: "api_key.deleted" },
      { ...validPayload, type: "api_key.updated" },
      { ...validPayload, name: "" },
      { ...validPayload, name: "n".repeat(4001) },
      { ...validPayload, id: "" },
      { ...validPayload, id: "i".repeat(401) },
      { ...validPayload, v: 2 },
      { ...validPayload, eventId: "x" },
      null,
      [validPayload],
      "teks",
    ];
    for (const body of bad) {
      expect(validateKeyInvalidatePayload(body).ok).toBe(false);
    }
    // Batas nama 4000 + nama whitespace verbatim sah.
    expect(validateKeyInvalidatePayload(
      { ...validPayload, name: "n".repeat(4000) }).ok).toBe(true);
    expect(validateKeyInvalidatePayload(
      { ...validPayload, name: "   " }).ok).toBe(true);
  });

  it("JSON rusak 400, body raksasa 413", () => {
    const calls = [];
    expect(handleKeyInvalidate(
      { token: TOKEN, bodyText: "{rusak" }, fakeDeps(calls)).status).toBe(400);
    expect(handleKeyInvalidate(
      { token: TOKEN, bodyText: "x".repeat(16385) }, fakeDeps(calls)).status).toBe(413);
    expect(calls).toHaveLength(0);
  });
});
