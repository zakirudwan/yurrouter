// Scan2/4 C: route 429+Retry-After, clamp schedule-run MAX 5,
// scheduler 409/429 tunda <=1 jam (jangan majukan 7/30 hari),
// tick reentrancy guard.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runLightScan: vi.fn(),
  runFullScan: vi.fn(),
  getDueScanSchedules: vi.fn(),
  updateScanScheduleAfterRun: vi.fn(async (x) => x),
  deferScanSchedule: vi.fn(async (x) => x),
  listScanSchedules: vi.fn(async () => []),
  upsertScanSchedule: vi.fn(async (x) => x),
}));

vi.mock("@/lib/db/index.js", () => ({
  listScanResults: async () => [],
  listFreeCatalogEntries: async () => [],
  listScanSchedules: mocks.listScanSchedules,
  listLatencyProfiles: async () => [],
  listReferenceFingerprints: async () => [],
  listMaskingStatus: async () => [],
  getDueScanSchedules: mocks.getDueScanSchedules,
  updateScanScheduleAfterRun: mocks.updateScanScheduleAfterRun,
  deferScanSchedule: mocks.deferScanSchedule,
  upsertScanSchedule: mocks.upsertScanSchedule,
}));
vi.mock("@/lib/yur/modelHealth.js", () => ({
  listAnnotatedModelHealth: async () => ({ rows: [], pruned: 0 }),
}));
vi.mock("@/lib/yur/scan.js", () => ({
  runLiveness: vi.fn(),
  runMaskingScan: vi.fn(),
  runOnboardingScan: vi.fn(),
  releaseQuarantineManual: vi.fn(),
  runLightScan: mocks.runLightScan,
  runFullScan: mocks.runFullScan,
}));
vi.mock("../../src/lib/yur/scan.js", () => ({
  runLiveness: vi.fn(),
  runMaskingScan: vi.fn(),
  runOnboardingScan: vi.fn(),
  releaseQuarantineManual: vi.fn(),
  runLightScan: mocks.runLightScan,
  runFullScan: mocks.runFullScan,
}));
vi.mock("@/lib/yur/sampling.js", () => ({
  getSamplingStats: async () => ({ enabled: true, rate: 0.01, total: 0, byVerdict: {}, days: 30 }),
}));
vi.mock("../../src/lib/yur/routingConfig.js", () => ({
  getRoutingConfig: async () => ({}),
}));

const route = await import("../../src/app/api/yur/scan/route.js");
const schedule = await import("../../src/lib/yur/scanSchedule.js");

const post = (body) => new Request("http://localhost/api/yur/scan", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateScanScheduleAfterRun.mockImplementation(async (x) => x);
  mocks.deferScanSchedule.mockImplementation(async (x) => x);
});

describe("route scan", () => {
  it("429 scan penuh -> status 429 + header Retry-After + kode", async () => {
    const e = new Error("scan penuh");
    e.status = 429; e.code = "scanCapacityExceeded"; e.retryAfterSec = 45;
    mocks.runLightScan.mockRejectedValue(e);
    const res = await route.POST(post({ action: "light", provider: "p", model: "m" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("45");
    expect((await res.json()).code).toBe("scanCapacityExceeded");
  });

  it("connectionId hadir invalid diteruskan apa adanya ke scan (400 dari scan, bukan rotasi diam)", async () => {
    const e = new Error("connectionId invalid");
    e.status = 400; e.code = "invalidConnectionId";
    mocks.runLightScan.mockRejectedValue(e);
    const res = await route.POST(post({
      action: "light", provider: "p", model: "m", connectionId: 42,
    }));
    expect(res.status).toBe(400);
    expect(mocks.runLightScan).toHaveBeenCalledWith(
      expect.objectContaining({ preferredConnectionId: 42 }));
  });

  it("schedule-run clamp limit ke MAX 5", async () => {
    mocks.getDueScanSchedules.mockResolvedValue([]);
    const res = await route.POST(post({ action: "schedule-run", limit: 20 }));
    expect(res.status).toBe(200);
    expect(mocks.getDueScanSchedules).toHaveBeenCalledWith(expect.any(String), 5);
  });
});

describe("scheduler", () => {
  it("409/429: tunda <=1 jam, jangan majukan interval 7/30 hari", async () => {
    for (const status of [409, 429]) {
      vi.clearAllMocks();
      mocks.updateScanScheduleAfterRun.mockImplementation(async (x) => x);
      mocks.deferScanSchedule.mockImplementation(async (x) => x);
      const e = new Error("sibuk");
      e.status = status; e.retryAfterSec = 7200;
      mocks.runLightScan.mockRejectedValue(e);
      const before = Date.now();
      const out = await schedule.runOneScheduledScan({
        provider: "p", model: "m", kind: "light", intervalDays: 7,
        lastVerdict: "asli", lastScore: 90,
      });
      expect(out.deferred).toBe(true);
      expect(mocks.updateScanScheduleAfterRun).not.toHaveBeenCalled();
      expect(mocks.deferScanSchedule).toHaveBeenCalledTimes(1);
      const arg = mocks.deferScanSchedule.mock.calls[0][0];
      const delayMs = Date.parse(arg.nextRunAt) - before;
      expect(delayMs).toBeGreaterThan(0);
      expect(delayMs).toBeLessThanOrEqual(60 * 60 * 1000 + 5000);
    }
  });

  it("sukses tetap majukan interval penuh", async () => {
    mocks.runLightScan.mockResolvedValue({ verdict: "lolos-ringan", score: 88 });
    const before = Date.now();
    await schedule.runOneScheduledScan({
      provider: "p", model: "m", kind: "light", intervalDays: 7,
    });
    expect(mocks.deferScanSchedule).not.toHaveBeenCalled();
    const arg = mocks.updateScanScheduleAfterRun.mock.calls[0][0];
    expect(Date.parse(arg.nextRunAt) - before).toBeGreaterThan(6 * 24 * 3600 * 1000);
  });

  it("tick reentrancy: runDueScans bersamaan kedua dilewati", async () => {
    let release;
    mocks.getDueScanSchedules.mockImplementation(
      () => new Promise((r) => { release = () => r([]); }));
    const first = schedule.runDueScans();
    const second = await schedule.runDueScans();
    expect(second).toMatchObject({ ran: 0, skipped: true });
    release();
    await expect(first).resolves.toMatchObject({ ran: 0 });
  });
});
