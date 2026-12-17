import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleNodeInvalidate,
  validateNodeInvalidatePayload,
  __resetNodeInvalidateSeenForTest,
} from "../../src/lib/yur/nodeInvalidate.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    recordAuditEvent: (e) => calls.push(["audit", e]),
  };
}

const validPayload = {
  v: 1,
  eventId: "evt-node-0001",
  type: "provider_node.created",
  id: "openai-compatible-chat-123e4567-e89b-42d3-a456-426614174000",
  name: "Node A",
  nodeType: "openai-compatible",
};

describe("kanal invalidasi provider-node Rust->Node", () => {
  beforeEach(() => {
    __resetNodeInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("created: audit persis nodesRepo {id,name,type}", () => {
    const calls = [];
    const r = handleNodeInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(validPayload) },
      fakeDeps(calls)
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["audit", {
        type: "provider_node.created",
        actor: "dashboard",
        detail: {
          id: validPayload.id,
          name: "Node A",
          type: "openai-compatible",
        },
      }],
    ]);
  });

  it("dedupe eventId: kiriman ulang tidak audit dobel", () => {
    const calls = [];
    const args = { token: TOKEN, bodyText: JSON.stringify(validPayload) };
    handleNodeInvalidate(args, fakeDeps(calls));
    const again = handleNodeInvalidate(args, fakeDeps(calls));
    expect(again).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls).toHaveLength(1);
  });

  it("token salah/absen 403, tanpa audit", () => {
    const calls = [];
    for (const token of ["salah".repeat(16), "", null, undefined]) {
      const r = handleNodeInvalidate(
        { token, bodyText: JSON.stringify(validPayload) },
        fakeDeps(calls)
      );
      expect(r.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it("payload ketat: kunci ekstra/hilang, type/nodeType asing, name kepanjangan", () => {
    const bad = [
      { ...validPayload, extra: 1 },
      { ...validPayload, name: undefined },
      { ...validPayload, type: "provider_node.deleted" },
      { ...validPayload, nodeType: "proxy-pool" },
      { ...validPayload, name: "" },
      { ...validPayload, name: "n".repeat(4001) },
      { ...validPayload, id: "" },
      { ...validPayload, v: 2 },
      { ...validPayload, eventId: "x" },
      null,
      [validPayload],
      "teks",
    ];
    for (const body of bad) {
      expect(validateNodeInvalidatePayload(body).ok).toBe(false);
    }
    // Batas nama 4000 sah, tiga nodeType sah.
    expect(validateNodeInvalidatePayload(
      { ...validPayload, name: "n".repeat(4000) }).ok).toBe(true);
    for (const nodeType of ["openai-compatible", "anthropic-compatible", "custom-embedding"]) {
      expect(validateNodeInvalidatePayload({ ...validPayload, nodeType }).ok).toBe(true);
    }
  });

  it("JSON rusak 400, body raksasa 413", () => {
    const calls = [];
    expect(handleNodeInvalidate(
      { token: TOKEN, bodyText: "{rusak" }, fakeDeps(calls)).status).toBe(400);
    expect(handleNodeInvalidate(
      { token: TOKEN, bodyText: "x".repeat(16385) }, fakeDeps(calls)).status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("updated/deleted batch #13: audit persis nodesRepo", () => {
    const calls = [];
    const updated = {
      v: 1, eventId: "evt-node-upd-01", type: "provider_node.updated",
      id: "n1", fields: ["name", "prefix", "baseUrl", "apiType"],
    };
    expect(handleNodeInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(updated) },
      fakeDeps(calls)).status).toBe(200);
    const deleted = {
      v: 1, eventId: "evt-node-del-01", type: "provider_node.deleted",
      id: "n1", name: null,
    };
    expect(handleNodeInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(deleted) },
      fakeDeps(calls)).status).toBe(200);
    expect(calls).toEqual([
      ["audit", {
        type: "provider_node.updated", actor: "dashboard",
        detail: { id: "n1", fields: ["name", "prefix", "baseUrl", "apiType"] },
      }],
      ["audit", {
        type: "provider_node.deleted", actor: "dashboard",
        detail: { id: "n1", name: null },
      }],
    ]);
  });

  it("updated/deleted ketat: fields terkunci, type prototype ditolak", () => {
    const base = { v: 1, eventId: "evt-node-0002", id: "n1" };
    const bad = [
      { ...base, type: "provider_node.updated", fields: ["name"] },
      { ...base, type: "provider_node.updated",
        fields: ["name", "prefix", "apiType", "baseUrl"] },
      { ...base, type: "provider_node.updated",
        fields: ["name", "prefix", "baseUrl", "extra"] },
      { ...base, type: "provider_node.updated", fields: "name" },
      { ...base, type: "provider_node.updated",
        fields: ["name", "prefix", "baseUrl"], name: "x" },
      { ...base, type: "provider_node.deleted", name: 42 },
      { ...base, type: "provider_node.deleted", name: "n".repeat(4001) },
      { ...base, type: "__proto__", name: "x" },
      { ...base, type: "constructor", name: "x" },
      { ...base, type: "toString", name: "x" },
    ];
    for (const body of bad) {
      expect(validateNodeInvalidatePayload(body).ok).toBe(false);
    }
    expect(validateNodeInvalidatePayload({
      ...base, type: "provider_node.updated",
      fields: ["name", "prefix", "baseUrl"],
    }).ok).toBe(true);
    expect(validateNodeInvalidatePayload({
      ...base, type: "provider_node.deleted", name: "",
    }).ok).toBe(true);
  });
});
