// End-to-end persistence of the proxy health sweeper against the real
// SQLite adapter (temporary DATA_DIR): sweep writes healthFailures/
// testStatus/lastError/lastTestedAt/isActive through proxyPoolsRepo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let sweeper;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-proxy-health-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  sweeper = await import("@/lib/network/proxyHealthSweeper.js");
});

afterAll(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("proxy health sweeper SQLite persistence", () => {
  it("persists failures, disables at threshold, and resets after manual re-enable + success", async () => {
    const created = await db.createProxyPool({
      id: "pool-health-1",
      name: "Pool Health 1",
      proxyUrl: "http://user:pass@proxy.example:8080",
      isActive: true,
    });
    expect(created.testStatus).toBe("unknown");

    const failingProbe = vi.fn(async () => ({
      ok: false,
      status: 502,
      error: "dial failed http://user:pass@proxy.example:8080",
    }));
    const now = "2026-12-25T01:00:00.000Z";

    const first = await sweeper.sweepProxyPools({
      probe: failingProbe,
      threshold: 2,
      now,
      logf: () => {},
    });
    expect(first).toEqual({ pools: 1, probed: 1, updated: 1, disabled: 0 });
    let row = await db.getProxyPoolById("pool-health-1");
    expect(row.isActive).toBe(true);
    expect(row.testStatus).toBe("error");
    expect(row.healthFailures).toBe(1);
    expect(row.lastTestedAt).toBe(now);
    expect(row.lastError).not.toContain("user:pass");

    const second = await sweeper.sweepProxyPools({
      probe: failingProbe,
      threshold: 2,
      now,
      logf: () => {},
    });
    expect(second).toEqual({ pools: 1, probed: 1, updated: 1, disabled: 1 });
    row = await db.getProxyPoolById("pool-health-1");
    expect(row.isActive).toBe(false);
    expect(row.testStatus).toBe("error");
    expect(row.healthFailures).toBe(2);

    // Disabled pool is skipped by the next sweep.
    const third = await sweeper.sweepProxyPools({
      probe: failingProbe,
      threshold: 2,
      now,
      logf: () => {},
    });
    expect(third).toEqual({ pools: 0, probed: 0, updated: 0, disabled: 0 });
    expect(failingProbe).toHaveBeenCalledTimes(2);

    // Manual re-enable + successful sweep restores healthy state.
    await db.updateProxyPool("pool-health-1", { isActive: true });
    const fourth = await sweeper.sweepProxyPools({
      probe: async () => ({ ok: true, status: 204 }),
      threshold: 2,
      now,
      logf: () => {},
    });
    expect(fourth).toEqual({ pools: 1, probed: 1, updated: 1, disabled: 0 });
    row = await db.getProxyPoolById("pool-health-1");
    expect(row.isActive).toBe(true);
    expect(row.testStatus).toBe("active");
    expect(row.healthFailures).toBe(0);
    expect(row.lastError).toBeNull();

    // Keep the next test isolated from this active pool.
    await db.updateProxyPool("pool-health-1", { isActive: false });
  });

  it("honors autoHealth:false stored on the pool row", async () => {
    await db.createProxyPool({
      id: "pool-health-2",
      name: "Pool Opt Out",
      proxyUrl: "http://proxy.example:8080",
      isActive: true,
    });
    // Simulate an imported row carrying the upstream-compatible opt-out.
    await db.updateProxyPool("pool-health-2", { autoHealth: false });
    const probe = vi.fn(async () => ({ ok: false, status: 502, error: "boom" }));
    const stats = await sweeper.sweepProxyPools({ probe, logf: () => {} });
    expect(stats).toEqual({ pools: 0, probed: 0, updated: 0, disabled: 0 });
    expect(probe).not.toHaveBeenCalled();
    const row = await db.getProxyPoolById("pool-health-2");
    expect(row.testStatus).toBe("unknown");
    expect(row.isActive).toBe(true);
  });
});
