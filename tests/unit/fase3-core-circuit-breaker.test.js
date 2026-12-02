/**
 * YurRouter Fase 3 CORE — circuit breaker 4-state + autoprune + burn-in
 * (kandidat 5, adaptasi resilience 9RouterX).
 */
import { describe, it, expect } from "vitest";
import {
  BREAKER_STATES,
  BURNIN_STATES,
  isProviderFailureStatus,
  isRateLimitStatus,
  classifyPermanentFailure,
  createCircuitBreaker,
  createAutoPruneTracker,
  createBurnInTracker,
  breakerFor,
  allBreakerStatuses,
  resetAllBreakers,
  isCircuitBreakerEnabled,
} from "../../src/lib/yur/circuitBreaker.js";

describe("circuitBreaker — klasifikasi status", () => {
  it("hanya 408/500/502/503/504 yang dihitung; 429 tidak", () => {
    for (const s of [408, 500, 502, 503, 504]) expect(isProviderFailureStatus(s)).toBe(true);
    for (const s of [200, 400, 401, 403, 404, 429, 520, 524]) {
      expect(isProviderFailureStatus(s)).toBe(false);
    }
    expect(isRateLimitStatus(429)).toBe(true);
    expect(isRateLimitStatus(500)).toBe(false);
  });

  it("permanent: 401/402, 403 banned/disabled/deactivated, insufficient_quota", () => {
    expect(classifyPermanentFailure(401)).toBe(true);
    expect(classifyPermanentFailure(402)).toBe(true);
    expect(classifyPermanentFailure(403, "account banned")).toBe(true);
    expect(classifyPermanentFailure(403, "key disabled")).toBe(true);
    expect(classifyPermanentFailure(403, "rate limited")).toBe(false);
    expect(classifyPermanentFailure(400, "insufficient_quota")).toBe(true);
    expect(classifyPermanentFailure(429, "slow down")).toBe(false);
    expect(classifyPermanentFailure(500)).toBe(false);
  });

  it("flag default OFF", () => {
    expect(isCircuitBreakerEnabled({ env: {}, storage: null })).toBe(false);
    expect(isCircuitBreakerEnabled({
      env: { YUR_FEATURE_CIRCUIT_BREAKER: "1" }, storage: null,
    })).toBe(true);
  });
});

describe("circuitBreaker — state machine", () => {
  it("CLOSED → DEGRADED (60%) → OPEN (ambang) → HALF_OPEN → CLOSED", () => {
    let t = 0;
    const b = createCircuitBreaker({
      enabled: true, failureThreshold: 5, resetTimeoutMs: 30_000, now: () => t,
    });
    expect(b.state).toBe(BREAKER_STATES.CLOSED);
    expect(b.allow()).toBe(true);
    b.recordOutcome(500);
    b.recordOutcome(502);
    expect(b.state).toBe(BREAKER_STATES.CLOSED);
    b.recordOutcome(503); // 3 = 60% dari 5
    expect(b.state).toBe(BREAKER_STATES.DEGRADED);
    expect(b.allow()).toBe(true);
    b.recordOutcome(504);
    b.recordOutcome(408);
    expect(b.state).toBe(BREAKER_STATES.OPEN);
    expect(b.allow()).toBe(false);
    expect(b.retryAfterMs()).toBe(30_000);
    t += 29_999;
    expect(b.allow()).toBe(false);
    t += 1;
    expect(b.allow()).toBe(true); // probe HALF_OPEN
    expect(b.state).toBe(BREAKER_STATES.HALF_OPEN);
    expect(b.allow()).toBe(false); // probe lain ditahan
    b.recordOutcome(200);
    expect(b.state).toBe(BREAKER_STATES.CLOSED);
    expect(b.status().failureCount).toBe(0);
  });

  it("429 tidak pernah men-trip breaker", () => {
    const b = createCircuitBreaker({ enabled: true, failureThreshold: 3 });
    for (let i = 0; i < 10; i += 1) {
      expect(b.recordOutcome(429)).toMatchObject({ counted: false, kind: "rate_limit" });
    }
    expect(b.state).toBe(BREAKER_STATES.CLOSED);
    expect(b.status().failureCount).toBe(0);
  });

  it("probe gagal → OPEN lagi dengan backoff berlipat", () => {
    let t = 0;
    const b = createCircuitBreaker({
      enabled: true, failureThreshold: 2, resetTimeoutMs: 10_000, now: () => t,
    });
    b.recordFailure();
    b.recordFailure();
    expect(b.state).toBe(BREAKER_STATES.OPEN);
    t += 10_000;
    expect(b.allow()).toBe(true);
    b.recordFailure(); // probe gagal
    expect(b.state).toBe(BREAKER_STATES.OPEN);
    expect(b.status().openCycleCount).toBe(1);
    expect(b.retryAfterMs()).toBe(20_000); // 2×
    t += 10_000;
    expect(b.allow()).toBe(false);
    t += 10_000;
    expect(b.allow()).toBe(true);
  });

  it("probe yang tidak melapor tidak memacetkan HALF_OPEN", () => {
    let t = 0;
    const b = createCircuitBreaker({
      enabled: true, failureThreshold: 1, resetTimeoutMs: 5_000, now: () => t,
    });
    b.recordFailure();
    t += 5_000;
    expect(b.allow()).toBe(true); // probe diambil, tidak pernah melapor
    expect(b.allow()).toBe(false);
    t += 5_000;
    expect(b.allow()).toBe(false); // dianggap gagal → OPEN lagi
    expect(b.state).toBe(BREAKER_STATES.OPEN);
  });

  it("DEGRADED pulih setelah sukses sebanyak ambang", () => {
    const b = createCircuitBreaker({ enabled: true, failureThreshold: 5 });
    b.recordFailure(); b.recordFailure(); b.recordFailure();
    expect(b.state).toBe(BREAKER_STATES.DEGRADED);
    for (let i = 0; i < 4; i += 1) b.recordSuccess();
    expect(b.state).toBe(BREAKER_STATES.DEGRADED);
    b.recordSuccess();
    expect(b.state).toBe(BREAKER_STATES.CLOSED);
  });

  it("transport error (status 0) dihitung gagal; flag mati = selalu allow + no-op", () => {
    const on = createCircuitBreaker({ enabled: true, failureThreshold: 1 });
    expect(on.recordOutcome(0)).toMatchObject({ counted: true, kind: "failure" });
    expect(on.state).toBe(BREAKER_STATES.OPEN);

    const off = createCircuitBreaker({ enabled: false, failureThreshold: 1 });
    off.recordFailure();
    expect(off.allow()).toBe(true);
    expect(off.state).toBe(BREAKER_STATES.CLOSED);
    expect(off.recordOutcome(500).kind).toBe("disabled");
  });

  it("registry breakerFor stabil per kunci", () => {
    resetAllBreakers();
    const a = breakerFor("prov/model", { enabled: true });
    expect(breakerFor("prov/model")).toBe(a);
    expect(allBreakerStatuses().map((s) => s.name)).toContain("prov/model");
    resetAllBreakers();
    expect(allBreakerStatuses()).toEqual([]);
  });
});

describe("autoprune", () => {
  it("dry-run: wouldEvict tanpa evict; sukses me-reset; transien diabaikan", () => {
    const tr = createAutoPruneTracker({ enabled: true, threshold: 3, dryRun: true });
    expect(tr.record("c1", 429)).toMatchObject({ evict: false, count: 0 });
    expect(tr.record("c1", 401)).toMatchObject({ count: 1, permanent: true });
    expect(tr.record("c1", 500)).toMatchObject({ count: 1 });
    expect(tr.record("c1", 403, "banned")).toMatchObject({ count: 2 });
    expect(tr.record("c1", 402)).toMatchObject({ evict: false, wouldEvict: true, count: 3 });
    expect(tr.record("c1", 200)).toMatchObject({ count: 0 });
    expect(tr.countOf("c1")).toBe(0);
  });

  it("dryRun=false: evict di ambang lalu hitungan bersih; jendela kedaluwarsa me-reset streak", () => {
    let t = 0;
    const tr = createAutoPruneTracker({
      enabled: true, threshold: 2, dryRun: false, windowMs: 1000, now: () => t,
    });
    tr.record("c1", 401);
    t += 2000; // lewat jendela → streak mulai lagi
    expect(tr.record("c1", 401)).toMatchObject({ evict: false, count: 1 });
    expect(tr.record("c1", 401)).toMatchObject({ evict: true, count: 2 });
    expect(tr.countOf("c1")).toBe(0);
  });

  it("flag mati = no-op", () => {
    const tr = createAutoPruneTracker({ enabled: false, threshold: 1, dryRun: false });
    expect(tr.record("c1", 401).evict).toBe(false);
  });
});

describe("burn-in", () => {
  it("Suspect → Heal 1-in-5 → bersih setelah 3 sukses", () => {
    let t = 0;
    const tr = createBurnInTracker({ enabled: true, healMs: 1000, now: () => t });
    tr.record("c1", 429);
    expect(tr.statusOf("c1").state).toBe(BURNIN_STATES.NORMAL);
    tr.record("c1", 500);
    expect(tr.statusOf("c1").state).toBe(BURNIN_STATES.SUSPECT);
    expect(tr.dispatchDecision("c1")).toMatchObject({ allow: true, deprioritize: true });
    t += 1000; // SUSPECT → HEAL
    const decisions = Array.from({ length: 5 }, () => tr.shouldDispatch("c1"));
    expect(decisions).toEqual([true, false, false, false, false]);
    tr.record("c1", 200);
    tr.record("c1", 200);
    expect(tr.statusOf("c1").state).toBe(BURNIN_STATES.HEAL);
    tr.record("c1", 200);
    expect(tr.statusOf("c1").state).toBe(BURNIN_STATES.NORMAL);
    expect(tr.size).toBe(0);
  });

  it("gagal selama HEAL → karantina RESCUE sampai jendela lewat", () => {
    let t = 0;
    const tr = createBurnInTracker({
      enabled: true, healMs: 1000, rescueMs: 5000, now: () => t,
    });
    tr.record("c1", 500);
    tr.record("c1", 500);
    t += 1000;
    expect(tr.shouldDispatch("c1")).toBe(true); // masuk HEAL
    tr.record("c1", 503);
    expect(tr.statusOf("c1").state).toBe(BURNIN_STATES.RESCUE);
    expect(tr.shouldDispatch("c1")).toBe(false);
    t += 4999;
    expect(tr.shouldDispatch("c1")).toBe(false);
    t += 1; // RESCUE → SUSPECT
    expect(tr.dispatchDecision("c1")).toMatchObject({
      allow: true, state: BURNIN_STATES.SUSPECT,
    });
  });

  it("kegagalan di luar jendela suspect tidak menumpuk; flag mati fail-open", () => {
    let t = 0;
    const tr = createBurnInTracker({
      enabled: true, suspectWindowMs: 1000, now: () => t,
    });
    tr.record("c1", 500);
    t += 2000;
    tr.record("c1", 500);
    expect(tr.statusOf("c1")).toMatchObject({ state: BURNIN_STATES.NORMAL, failures: 1 });

    const off = createBurnInTracker({ enabled: false });
    off.record("c1", 500);
    off.record("c1", 500);
    expect(off.shouldDispatch("c1")).toBe(true);
    expect(off.size).toBe(0);
  });
});
