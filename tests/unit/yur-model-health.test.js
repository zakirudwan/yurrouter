/**
 * YurRouter Fase 6 — kesehatan model + notifikasi (7.2).
 * Klasifikasi error, hysteresis/dedup diuji lewat recordModelFailure dengan
 * fake DB? Tidak — record* butuh DB asli. Di sini diuji bagian murninya:
 * classifyUpstreamError, errorClass, isRoutable, splitModelId.
 */
import { describe, it, expect } from "vitest";
import {
  classifyUpstreamError, errorClass, isRoutable, splitModelId,
  HEALTH_FAILURE_THRESHOLD, TRANSIENT_SKIP_MS,
} from "../../src/lib/yur/modelHealth.js";

describe("classifyUpstreamError", () => {
  it("401/403 -> auth_failed", () => {
    expect(classifyUpstreamError({ status: 401, message: "unauthorized" })).toBe("auth_failed");
    expect(classifyUpstreamError({ status: 403, message: "forbidden" })).toBe("auth_failed");
  });
  it("402 / quota di pesan -> quota_exhausted", () => {
    expect(classifyUpstreamError({ status: 402, message: "payment required" })).toBe("quota_exhausted");
    expect(classifyUpstreamError({ status: 429, message: "insufficient_quota: you exceeded" })).toBe("quota_exhausted");
    expect(classifyUpstreamError({ status: 400, message: "billing quota exceeded" })).toBe("quota_exhausted");
  });
  it("429 biasa -> rate_limited", () => {
    expect(classifyUpstreamError({ status: 429, message: "too many requests" })).toBe("rate_limited");
  });
  it("404 / model not found -> dead", () => {
    expect(classifyUpstreamError({ status: 404, message: "not found" })).toBe("dead");
    expect(classifyUpstreamError({ status: 200, message: "Model not found: foo" })).toBe("dead");
  });
  it("5xx / tanpa status -> error", () => {
    expect(classifyUpstreamError({ status: 500, message: "internal" })).toBe("error");
    expect(classifyUpstreamError({})).toBe("error");
  });
});

describe("errorClass", () => {
  it("hanya kelas error, tanpa body", () => {
    expect(errorClass({ status: 429, message: "secret-body-prompt" })).toBe("HTTP 429");
    expect(errorClass({ message: "timeout after 30000ms" })).toBe("timeout");
    expect(errorClass({ message: "ECONNREFUSED 127.0.0.1" })).toBe("network error");
  });
});

describe("splitModelId", () => {
  it("pisah provider/model", () => {
    expect(splitModelId("ag/gemini-2.5-flash")).toEqual({ provider: "ag", model: "gemini-2.5-flash" });
    expect(splitModelId("aihorde/koboldcpp/L3-8B")).toEqual({ provider: "aihorde", model: "koboldcpp/L3-8B" });
  });
});

describe("isRoutable", () => {
  const map = (row) => new Map([[`${row.provider}/${row.model}`, row]]);
  it("tanpa data -> routable", () => {
    expect(isRoutable("ag", "x", new Map())).toBe(true);
  });
  it("healthy -> routable", () => {
    expect(isRoutable("ag", "x", map({ provider: "ag", model: "x", status: "healthy" }))).toBe(true);
  });
  it("dead / quota / auth -> tidak routable", () => {
    for (const status of ["dead", "quota_exhausted", "auth_failed"]) {
      expect(isRoutable("ag", "x", map({ provider: "ag", model: "x", status, lastCheckedAt: new Date().toISOString() }))).toBe(false);
    }
  });
  it("rate_limited segar -> tidak routable; basi -> routable lagi", () => {
    const fresh = { provider: "ag", model: "x", status: "rate_limited", lastCheckedAt: new Date().toISOString() };
    const stale = { provider: "ag", model: "x", status: "rate_limited", lastCheckedAt: new Date(Date.now() - TRANSIENT_SKIP_MS - 1000).toISOString() };
    expect(isRoutable("ag", "x", map(fresh))).toBe(false);
    expect(isRoutable("ag", "x", map(stale))).toBe(true);
  });
  it("auth/quota basi -> routable lagi (satu key tidak mem-poison model selamanya, #269); dead tetap blokir", () => {
    const staleAt = new Date(Date.now() - TRANSIENT_SKIP_MS - 1000).toISOString();
    for (const status of ["quota_exhausted", "auth_failed"]) {
      expect(isRoutable("ag", "x", map({ provider: "ag", model: "x", status, lastCheckedAt: staleAt }))).toBe(true);
    }
    expect(isRoutable("ag", "x", map({ provider: "ag", model: "x", status: "dead", lastCheckedAt: staleAt }))).toBe(false);
  });
  it("threshold hysteresis = 3", () => {
    expect(HEALTH_FAILURE_THRESHOLD).toBe(3);
  });
});
