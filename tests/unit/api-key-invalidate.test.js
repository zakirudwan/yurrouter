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

  it("updated/deleted: audit persis apiKeysRepo, tanpa nilai isActive", () => {
    const calls = [];
    const updated = {
      v: 1, eventId: "evt-key-0002", type: "api_key.updated",
      id: validPayload.id, fields: ["isActive"],
    };
    const deleted = {
      v: 1, eventId: "evt-key-0003", type: "api_key.deleted",
      id: validPayload.id,
    };
    for (const payload of [updated, deleted]) {
      const r = handleKeyInvalidate(
        { token: TOKEN, bodyText: JSON.stringify(payload) },
        fakeDeps(calls)
      );
      expect(r).toEqual({ status: 200, body: { ok: true } });
    }
    expect(calls).toEqual([
      ["audit", {
        type: "api_key.updated", actor: "dashboard",
        detail: { id: validPayload.id, fields: ["isActive"] },
      }],
      ["audit", {
        type: "api_key.deleted", actor: "dashboard",
        detail: { id: validPayload.id },
      }],
    ]);
    // Dedupe lintas type: eventId sama tidak audit dobel.
    const again = handleKeyInvalidate(
      { token: TOKEN, bodyText: JSON.stringify({ ...deleted, eventId: "evt-key-0002" }) },
      fakeDeps(calls)
    );
    expect(again.body).toEqual({ ok: true, deduped: true });
    expect(calls).toHaveLength(2);
  });

  it("updated/deleted payload ketat: fields + kunci per type", () => {
    const updated = {
      v: 1, eventId: "evt-key-0004", type: "api_key.updated",
      id: validPayload.id, fields: ["isActive"],
    };
    const deleted = {
      v: 1, eventId: "evt-key-0005", type: "api_key.deleted",
      id: validPayload.id,
    };
    const bad = [
      { ...updated, fields: [] },
      // Batch #18: fields subhimpunan terurut rute saja.
      { ...updated, fields: ["access", "isActive"] },
      { ...updated, fields: ["keyGroup", "keyGroup"] },
      { ...updated, fields: ["quotaTokenDaily"] },
      { ...updated, fields: ["routingRules", "keyTemplate"] },
      { ...updated, fields: "isActive" },
      { ...updated, isActive: false },
      { ...updated, name: "Kunci A" },
      { ...deleted, name: "Kunci A" },
      { ...deleted, fields: ["isActive"] },
      { ...deleted, key: "sk-yur-contoh" },
      { ...deleted, id: "i".repeat(401) },
      // Type warisan Object.prototype bukan type sah.
      { v: 1, eventId: "evt-key-0006", type: "__proto__", id: "x" },
      { v: 1, eventId: "evt-key-0006", type: "constructor", id: "x" },
      { v: 1, eventId: "evt-key-0006", type: "toString", id: "x" },
    ];
    for (const body of bad) {
      expect(validateKeyInvalidatePayload(body).ok).toBe(false);
    }
    expect(validateKeyInvalidatePayload(updated).ok).toBe(true);
    expect(validateKeyInvalidatePayload(deleted).ok).toBe(true);
    // Batch #18: tiap field tunggal + kombinasi terurut
    // rute sah, audit fields persis tanpa nilai field.
    for (const fields of [
      ["access"], ["keyGroup"], ["keyTemplate"], ["routingRules"],
      ["isActive", "access", "keyGroup", "keyTemplate", "routingRules"],
      ["access", "routingRules"],
    ]) {
      expect(validateKeyInvalidatePayload({ ...updated, fields }).ok)
        .toBe(true);
    }
    const calls = [];
    const combo = {
      ...updated, eventId: "evt-key-0007",
      fields: ["access", "keyGroup", "routingRules"],
    };
    expect(handleKeyInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(combo) },
      fakeDeps(calls)
    )).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["audit", {
        type: "api_key.updated",
        actor: "dashboard",
        detail: { id: validPayload.id, fields: combo.fields },
      }],
    ]);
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
