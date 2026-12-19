/**
 * P1 reviewer 20 Des 2026 (akar sama toggle): route start/restart
 * Headroom tidak boleh mencatat breaker success hanya karena proses
 * start/alreadyRunning — success hanya bila /health URL tujuan
 * menjawab; health mati = failure + error eksplisit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  headroomBreakerRecordFailure,
  headroomBreakerStatus,
  resetHeadroomBreaker,
} from "../../open-sse/rtk/headroomBreaker.js";

const state = vi.hoisted(() => ({ probe: false }));

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body, init) => ({
      status: init?.status ?? 200,
      body,
      json: async () => body,
    }),
  },
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({
    headroomUrl: "http://localhost:8787",
    headroomCodeAware: false,
    headroomKompress: true,
  }),
}));
vi.mock("@/lib/headroom/process", () => ({
  startHeadroomProxy: async () => ({ pid: 4242, alreadyRunning: true }),
  restartHeadroomProxy: async () => ({ pid: 4243, alreadyRunning: false }),
}));
vi.mock("@/lib/headroom/detect", () => ({
  DEFAULT_HEADROOM_URL: "http://localhost:8787",
  isLoopbackHeadroomUrl: () => true,
  probeProxyRunning: async () => state.probe,
}));

beforeEach(() => {
  resetHeadroomBreaker();
  // Dua kegagalan tercatat: success semu akan menghapusnya (CLOSED/0),
  // failure jujur membawanya ke threshold (OPEN/3).
  headroomBreakerRecordFailure();
  headroomBreakerRecordFailure();
});
afterEach(() => resetHeadroomBreaker());

describe("route start/restart Headroom: breaker success hanya bila health menjawab", () => {
  it("start alreadyRunning tapi health mati: error, breaker failure bukan reset", async () => {
    state.probe = false;
    const { POST } = await import("../../src/app/api/headroom/start/route.js");
    const res = await POST();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.error).toMatch(/health|tidak menjawab/i);
    expect(headroomBreakerStatus()).toMatchObject({ state: "OPEN", failureCount: 3 });
  });

  it("restart proses hidup tapi health mati: error, breaker failure bukan reset", async () => {
    state.probe = false;
    const { POST } = await import("../../src/app/api/headroom/restart/route.js");
    const res = await POST();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.error).toMatch(/health|tidak menjawab/i);
    expect(headroomBreakerStatus()).toMatchObject({ state: "OPEN", failureCount: 3 });
  });

  it("start health menjawab: sukses + breaker reset (guard)", async () => {
    state.probe = true;
    const { POST } = await import("../../src/app/api/headroom/start/route.js");
    const res = await POST();
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(headroomBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
  });

  it("restart health menjawab: sukses + breaker reset (guard)", async () => {
    state.probe = true;
    const { POST } = await import("../../src/app/api/headroom/restart/route.js");
    const res = await POST();
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(headroomBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
  });
});
