import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handlePricingInvalidate,
  validatePricingInvalidatePayload,
  __resetPricingInvalidateSeenForTest,
} from "../../src/lib/yur/pricingInvalidate.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    invalidatePricingCache: () => calls.push("invalidate"),
  };
}

const validPayload = {
  v: 1,
  eventId: "evt-pricing-0001",
  type: "pricing.updated",
};

describe("kanal invalidasi pricing Rust->Node", () => {
  beforeEach(() => {
    __resetPricingInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("pricing.updated: invalidate cache sekali, tanpa audit", () => {
    const calls = [];
    const r = handlePricingInvalidate(
      { token: TOKEN, bodyText: JSON.stringify(validPayload) },
      fakeDeps(calls)
    );
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual(["invalidate"]);
  });

  it("dedupe eventId: kiriman ulang tidak invalidate dobel", () => {
    const calls = [];
    const args = { token: TOKEN, bodyText: JSON.stringify(validPayload) };
    handlePricingInvalidate(args, fakeDeps(calls));
    const again = handlePricingInvalidate(args, fakeDeps(calls));
    expect(again).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls).toEqual(["invalidate"]);
  });

  it("token salah/absen 403, tanpa invalidate", () => {
    const calls = [];
    for (const token of ["salah".repeat(16), "", null, undefined]) {
      const r = handlePricingInvalidate(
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
      { v: 1, type: "pricing.updated" },
      { ...validPayload, v: 2 },
      { ...validPayload, type: "pricing.deleted" },
      { ...validPayload, type: "constructor" },
      { ...validPayload, type: "__proto__" },
      { ...validPayload, eventId: "pendek" },
      { ...validPayload, eventId: "evt pricing 0001" },
      { ...validPayload, eventId: 42 },
      null,
      [],
      "pricing.updated",
    ];
    for (const body of bad) {
      expect(validatePricingInvalidatePayload(body).ok).toBe(false);
    }
    expect(validatePricingInvalidatePayload(validPayload).ok).toBe(true);
  });

  it("JSON rusak 400 + body raksasa 413, tanpa invalidate", () => {
    const calls = [];
    expect(handlePricingInvalidate(
      { token: TOKEN, bodyText: "{rusak" }, fakeDeps(calls)).status).toBe(400);
    expect(handlePricingInvalidate(
      { token: TOKEN, bodyText: "x".repeat(16385) }, fakeDeps(calls)).status).toBe(413);
    expect(calls).toEqual([]);
  });
});
