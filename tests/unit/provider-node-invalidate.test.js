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
});
