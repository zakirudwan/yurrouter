import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleComboInvalidate,
  validateComboInvalidatePayload,
  isValidComboInvalidateToken,
  __resetComboInvalidateSeenForTest,
} from "../../src/lib/yur/comboInvalidate.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    recordAuditEvent: (e) => calls.push(["audit", e]),
    resetComboRotation: (name) => calls.push(["reset", name]),
    invalidateWildcardCache: () => calls.push(["invalidate"]),
  };
}

describe("kanal invalidasi combos Rust->Node", () => {
  beforeEach(() => {
    __resetComboInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("created: audit modelsCount lalu invalidate, tanpa reset rotation", () => {
    const calls = [];
    const r = handleComboInvalidate({
      token: TOKEN,
      bodyText: JSON.stringify({
        v: 1, eventId: "evt-0001", type: "combo.created",
        id: "c9", name: "baru", modelsCount: 2,
      }),
    }, fakeDeps(calls));
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["audit", { type: "combo.created", actor: "dashboard",
        detail: { id: "c9", name: "baru", models: 2 } }],
      ["invalidate"],
    ]);
  });

  it("updated rename: audit fields urutan kunci, reset prev lalu baru, invalidate", () => {
    const calls = [];
    const r = handleComboInvalidate({
      token: TOKEN,
      bodyText: JSON.stringify({
        v: 1, eventId: "evt-0002", type: "combo.updated", id: "c1",
        name: "satu-baru", prevName: "satu", fields: ["kind", "name"],
      }),
    }, fakeDeps(calls));
    expect(r.status).toBe(200);
    expect(calls).toEqual([
      ["audit", { type: "combo.updated", actor: "dashboard",
        detail: { id: "c1", fields: ["kind", "name"] } }],
      ["reset", "satu"],
      ["reset", "satu-baru"],
      ["invalidate"],
    ]);
  });

  it("updated nama sama: reset sekali; deleted: reset prev", () => {
    const calls = [];
    handleComboInvalidate({
      token: TOKEN,
      bodyText: JSON.stringify({
        v: 1, eventId: "evt-0003", type: "combo.updated", id: "c1",
        name: "satu", prevName: "satu", fields: ["models"],
      }),
    }, fakeDeps(calls));
    handleComboInvalidate({
      token: TOKEN,
      bodyText: JSON.stringify({
        v: 1, eventId: "evt-0004", type: "combo.deleted",
        id: "c1", prevName: "satu",
      }),
    }, fakeDeps(calls));
    expect(calls.filter((c) => c[0] === "reset")).toEqual([
      ["reset", "satu"], ["reset", "satu"],
    ]);
    expect(calls.filter((c) => c[0] === "invalidate")).toHaveLength(2);
  });

  it("eventId sama dikirim ulang: dedupe, audit tidak dobel", () => {
    const calls = [];
    const payload = JSON.stringify({
      v: 1, eventId: "evt-dupe", type: "combo.deleted", id: "c1", prevName: "satu",
    });
    const first = handleComboInvalidate({ token: TOKEN, bodyText: payload }, fakeDeps(calls));
    const second = handleComboInvalidate({ token: TOKEN, bodyText: payload }, fakeDeps(calls));
    expect(first.body).toEqual({ ok: true });
    expect(second.body).toEqual({ ok: true, deduped: true });
    expect(calls).toHaveLength(3);
  });

  it("token salah/absen/env pendek: 403 tanpa efek samping", () => {
    const calls = [];
    const payload = JSON.stringify({
      v: 1, eventId: "evt-0005", type: "combo.deleted", id: "c1", prevName: "satu",
    });
    expect(handleComboInvalidate({ token: "x".repeat(64), bodyText: payload }, fakeDeps(calls)).status).toBe(403);
    expect(handleComboInvalidate({ token: null, bodyText: payload }, fakeDeps(calls)).status).toBe(403);
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = "pendek";
    expect(handleComboInvalidate({ token: "pendek", bodyText: payload }, fakeDeps(calls)).status).toBe(403);
    expect(isValidComboInvalidateToken(TOKEN, "pendek")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("payload bentuk aneh ditolak 400, raksasa 413, JSON rusak 400", () => {
    const calls = [];
    const bad = [
      { v: 2, eventId: "evt-0006", type: "combo.deleted", id: "c1", prevName: "satu" },
      { v: 1, eventId: "evt-0006", type: "combo.meleduk", id: "c1" },
      { v: 1, eventId: "evt-0006", type: "combo.deleted", id: "c1", prevName: "satu", extra: 1 },
      { v: 1, eventId: "evt-0006", type: "combo.deleted", id: "c1" },
      { v: 1, eventId: "evt 0006!", type: "combo.deleted", id: "c1", prevName: "satu" },
      { v: 1, eventId: "evt-0006", type: "combo.created", id: "c1", name: "x", modelsCount: -1 },
      { v: 1, eventId: "evt-0006", type: "combo.created", id: "c1", name: "x", modelsCount: 1.5 },
      { v: 1, eventId: "evt-0006", type: "combo.updated", id: "c1", name: "x", prevName: "y", fields: ["password"] },
      { v: 1, eventId: "evt-0006", type: "combo.updated", id: "c1", name: "x", prevName: "y", fields: ["name", "name"] },
      ["bukan", "objek"],
      null,
    ];
    for (const body of bad) {
      expect(validateComboInvalidatePayload(body).ok).toBe(false);
      expect(handleComboInvalidate(
        { token: TOKEN, bodyText: JSON.stringify(body) }, fakeDeps(calls)).status).toBe(400);
    }
    expect(handleComboInvalidate({ token: TOKEN, bodyText: "{rusak" }, fakeDeps(calls)).status).toBe(400);
    expect(handleComboInvalidate(
      { token: TOKEN, bodyText: "x".repeat(16385) }, fakeDeps(calls)).status).toBe(413);
    expect(calls).toEqual([]);
  });
});
