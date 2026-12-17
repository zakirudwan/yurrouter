import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleConnectionInvalidate,
  validateConnectionInvalidatePayload,
  __resetConnectionInvalidateSeenForTest,
} from "../../src/lib/yur/connectionInvalidate.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    recordAuditEvent: (e) => calls.push(["audit", e]),
  };
}

const validPayload = {
  v: 1,
  eventId: "evt-conn-0001",
  type: "connection.saved",
  id: "123e4567-e89b-42d3-a456-426614174000",
  provider: "anthropic",
  authType: "apikey",
};

describe("kanal invalidasi connection Rust->Node", () => {
  beforeEach(() => {
    __resetConnectionInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("saved: audit persis connectionsRepo {id,provider,authType}, tanpa apiKey", () => {
    const calls = [];
    const r = handleConnectionInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(validPayload) },
      fakeDeps(calls)
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["audit", {
        type: "connection.saved",
        actor: "dashboard",
        detail: { id: validPayload.id, provider: "anthropic", authType: "apikey" },
      }],
    ]);
  });

  it("dedupe eventId: kiriman ulang tidak audit dobel", () => {
    const calls = [];
    const args = { token: TOKEN, bodyText: JSON.stringify(validPayload) };
    handleConnectionInvalidate(args, fakeDeps(calls));
    const again = handleConnectionInvalidate(args, fakeDeps(calls));
    expect(again).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls).toHaveLength(1);
  });

  it("token salah/absen 403, tanpa audit", () => {
    const calls = [];
    for (const token of ["salah".repeat(16), "", null, undefined]) {
      const r = handleConnectionInvalidate(
        { token, bodyText: JSON.stringify(validPayload) },
        fakeDeps(calls)
      );
      expect(r.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it("payload ketat: kunci ekstra (apiKey/envelope/name) ditolak", () => {
    const bad = [
      { ...validPayload, extra: 1 },
      { ...validPayload, apiKey: "sk-contoh" },
      { ...validPayload, _yurEnc: { v: 1 } },
      { ...validPayload, name: "Kunci A" },
      { ...validPayload, provider: undefined },
      { ...validPayload, type: "connection.deleted" },
      { ...validPayload, type: "connection.created" },
      { ...validPayload, provider: "" },
      { ...validPayload, provider: "Anthropic" },
      { ...validPayload, provider: "openai-compatible-n1/x" },
      { ...validPayload, provider: "-anthropic" },
      { ...validPayload, provider: "a".repeat(129) },
      { ...validPayload, authType: "oauth" },
      { ...validPayload, authType: "cookie" },
      { ...validPayload, id: "" },
      { ...validPayload, id: "i".repeat(401) },
      { ...validPayload, v: 2 },
      { ...validPayload, eventId: "x" },
      null,
      [validPayload],
      "teks",
    ];
    for (const body of bad) {
      expect(validateConnectionInvalidatePayload(body).ok).toBe(false);
    }
    // Id provider katalog berstrip + angka sah.
    expect(validateConnectionInvalidatePayload(
      { ...validPayload, provider: "alicode-intl" }).ok).toBe(true);
  });

  it("deleted: audit persis connectionsRepo {id}, tanpa provider/nama/secret", () => {
    const calls = [];
    const payload = {
      v: 1,
      eventId: "evt-conn-del-1",
      type: "connection.deleted",
      id: validPayload.id,
    };
    const r = handleConnectionInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(payload) },
      fakeDeps(calls)
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["audit", {
        type: "connection.deleted",
        actor: "dashboard",
        detail: { id: validPayload.id },
      }],
    ]);
    // Dedupe lintas type: eventId sama tidak audit dobel.
    const again = handleConnectionInvalidate(
      { token: TOKEN, bodyText: JSON.stringify({ ...validPayload, eventId: "evt-conn-del-1" }) },
      fakeDeps(calls)
    );
    expect(again).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls).toHaveLength(1);
  });

  it("deleted ketat: kunci saved/ekstra + type warisan prototype ditolak", () => {
    const deleted = {
      v: 1,
      eventId: "evt-conn-del-2",
      type: "connection.deleted",
      id: validPayload.id,
    };
    const bad = [
      { ...deleted, provider: "anthropic" },
      { ...deleted, authType: "apikey" },
      { ...deleted, name: "Kunci A" },
      { ...deleted, apiKey: "sk-contoh" },
      { ...deleted, id: "" },
      { ...deleted, id: "i".repeat(401) },
      { ...deleted, type: "__proto__" },
      { ...deleted, type: "constructor" },
      { ...deleted, type: "toString" },
      { ...validPayload, type: "__proto__" },
    ];
    for (const body of bad) {
      expect(validateConnectionInvalidatePayload(body).ok).toBe(false);
    }
    expect(validateConnectionInvalidatePayload(deleted).ok).toBe(true);
    expect(validateConnectionInvalidatePayload(validPayload).ok).toBe(true);
  });

  it("JSON rusak 400, body raksasa 413", () => {
    const calls = [];
    expect(handleConnectionInvalidate(
      { token: TOKEN, bodyText: "{rusak" }, fakeDeps(calls)).status).toBe(400);
    expect(handleConnectionInvalidate(
      { token: TOKEN, bodyText: "x".repeat(16385) }, fakeDeps(calls)).status).toBe(413);
    expect(calls).toHaveLength(0);
  });
});
