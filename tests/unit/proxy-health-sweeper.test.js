// Proxy pool health sweeper (9RouterX 204e6d5d adapted):
// default-OFF env gate, Go-style interval parsing, threshold disable,
// success reset, secret masking, concurrency, probe protocols, timer.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_THRESHOLD,
  ENV_ENABLED,
  ENV_INTERVAL,
  ENV_THRESHOLD,
  PROBE_TIMEOUT_MS,
  PROBE_WORKERS,
  PRIMARY_PROBE_URL,
  SECONDARY_PROBE_URL,
  configFromEnv,
  isProxyHealthSweeperRunning,
  parseDurationMs,
  planPoolUpdate,
  probePool,
  selectEligiblePools,
  startProxyHealthSweeper,
  stopProxyHealthSweeper,
  sweepProxyPools,
} from "@/lib/network/proxyHealthSweeper.js";

function makeRepo(pools) {
  const updates = [];
  return {
    pools,
    updates,
    list: vi.fn(async () => pools.map((p) => ({ ...p }))),
    update: vi.fn(async (id, patch) => {
      updates.push([id, patch]);
      const pool = pools.find((p) => p.id === id);
      if (pool) Object.assign(pool, patch);
    }),
  };
}

afterEach(() => {
  stopProxyHealthSweeper();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("proxy health sweeper config", () => {
  it("defaults to disabled, 30m and threshold 3", () => {
    expect(configFromEnv({})).toEqual({
      enabled: false,
      intervalMs: DEFAULT_INTERVAL_MS,
      threshold: DEFAULT_THRESHOLD,
    });
    expect(configFromEnv({})).toEqual({
      enabled: false,
      intervalMs: 1_800_000,
      threshold: 3,
    });
  });

  it("accepts only documented truthy values, case-insensitive and trimmed", () => {
    for (const v of ["1", "true", "TRUE", "yes", "YeS", "on", " ON "]) {
      expect(configFromEnv({ [ENV_ENABLED]: v }).enabled).toBe(true);
    }
    for (const v of ["", "0", "false", "no", "off", "enabled", undefined]) {
      expect(configFromEnv({ [ENV_ENABLED]: v }).enabled).toBe(false);
    }
  });

  it("parses Go-style compound durations", () => {
    expect(parseDurationMs("30m")).toBe(1_800_000);
    expect(parseDurationMs("1h30m")).toBe(5_400_000);
    expect(parseDurationMs("90s")).toBe(90_000);
    expect(parseDurationMs("500ms")).toBe(500);
    expect(parseDurationMs("1.5h")).toBe(5_400_000);
    expect(parseDurationMs("2h7m23s")).toBe(7_643_000);
    for (const bad of ["", " ", "bogus", "30", "5x", "30m junk", "0s", "-5m", "1ns", "0.5ms", "600h", null, undefined]) {
      expect(parseDurationMs(bad)).toBeNull();
    }
  });

  it("falls back to defaults on invalid interval/threshold", () => {
    const cfg = configFromEnv({
      [ENV_ENABLED]: "true",
      [ENV_INTERVAL]: "bogus",
      [ENV_THRESHOLD]: "0",
    });
    expect(cfg).toEqual({ enabled: true, intervalMs: DEFAULT_INTERVAL_MS, threshold: DEFAULT_THRESHOLD });
    const good = configFromEnv({
      [ENV_ENABLED]: "true",
      [ENV_INTERVAL]: "5m",
      [ENV_THRESHOLD]: "2",
    });
    expect(good).toEqual({ enabled: true, intervalMs: 300_000, threshold: 2 });
    expect(configFromEnv({ [ENV_THRESHOLD]: "-1" }).threshold).toBe(DEFAULT_THRESHOLD);
    expect(configFromEnv({ [ENV_THRESHOLD]: "1.5" }).threshold).toBe(DEFAULT_THRESHOLD);
    expect(configFromEnv({ [ENV_THRESHOLD]: "4" }).threshold).toBe(4);
  });
});

describe("proxy health sweeper selection", () => {
  it("skips inactive, opted-out and URL-less pools without probing or writing", async () => {
    const pools = [
      { id: "inactive", isActive: false, proxyUrl: "http://proxy:1" },
      { id: "optedout", isActive: true, autoHealth: false, proxyUrl: "http://proxy:2" },
      { id: "empty", isActive: true, proxyUrl: "   " },
      { id: "missing-id-url", isActive: true, proxyUrl: "" },
    ];
    expect(selectEligiblePools(pools)).toEqual([]);
    const repo = makeRepo(pools);
    const probe = vi.fn(async () => ({ ok: false }));
    const stats = await sweepProxyPools({ repo, probe, logf: () => {} });
    expect(stats).toEqual({ pools: 0, probed: 0, updated: 0, disabled: 0 });
    expect(probe).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("probes eligible pools and skips opted-out or non-string URLs", async () => {
    const repo = makeRepo([
      { id: "a", isActive: true, proxyUrl: "http://proxy-a:1", testStatus: "unknown" },
      { id: "b", isActive: true, autoHealth: false, proxyUrl: "http://proxy-b:1" },
      { id: "c", isActive: true, proxyUrl: {} },
      { id: "d", isActive: true, proxyUrl: 123 },
    ]);
    const probe = vi.fn(async () => ({ ok: true, status: 204 }));
    const stats = await sweepProxyPools({ repo, probe, logf: () => {} });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0][0].id).toBe("a");
    expect(stats).toEqual({ pools: 1, probed: 1, updated: 1, disabled: 0 });
  });

  it("ignores malformed pool lists and entries", async () => {
    expect(selectEligiblePools(null)).toEqual([]);
    expect(selectEligiblePools({})).toEqual([]);
    expect(selectEligiblePools([null, "x", {}, { id: "", isActive: true, proxyUrl: "http://x:1" }])).toEqual([]);

    const probe = vi.fn(async () => ({ ok: true, status: 204 }));
    const update = vi.fn();
    for (const list of [null, {}, "nope", [null, { id: "x", isActive: true, proxyUrl: 42 }]]) {
      const stats = await sweepProxyPools({
        repo: { list: vi.fn(async () => list), update },
        probe,
        logf: () => {},
      });
      expect(stats).toEqual({ pools: 0, probed: 0, updated: 0, disabled: 0 });
    }
    expect(probe).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("proxy health sweeper failure threshold and reset", () => {
  it("counts consecutive failures and disables only at threshold", async () => {
    const pool = {
      id: "p1",
      isActive: true,
      proxyUrl: "http://proxy.example:8080",
      testStatus: "unknown",
      lastError: null,
    };
    const repo = makeRepo([pool]);
    const probe = vi.fn(async () => ({ ok: false, status: 502, error: "boom" }));
    const now = "2026-12-25T00:00:00.000Z";

    const s1 = await sweepProxyPools({ repo, probe, threshold: 3, now, logf: () => {} });
    expect(s1).toEqual({ pools: 1, probed: 1, updated: 1, disabled: 0 });
    expect(repo.updates[0]).toEqual([
      "p1",
      {
        testStatus: "error",
        lastTestedAt: now,
        lastError: "boom",
        healthFailures: 1,
      },
    ]);
    expect(pool.isActive).toBe(true);

    const s2 = await sweepProxyPools({ repo, probe, threshold: 3, now, logf: () => {} });
    expect(s2.disabled).toBe(0);
    expect(pool.healthFailures).toBe(2);
    expect(pool.isActive).toBe(true);

    const s3 = await sweepProxyPools({ repo, probe, threshold: 3, now, logf: () => {} });
    expect(s3).toEqual({ pools: 1, probed: 1, updated: 1, disabled: 1 });
    expect(repo.updates[2][1]).toMatchObject({
      testStatus: "error",
      healthFailures: 3,
      isActive: false,
    });
    expect(pool.isActive).toBe(false);

    // Disabled pool is no longer eligible on the next sweep.
    const s4 = await sweepProxyPools({ repo, probe, threshold: 3, now, logf: () => {} });
    expect(s4).toEqual({ pools: 0, probed: 0, updated: 0, disabled: 0 });
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it("resets failures and error on success, and is a no-op when already healthy", async () => {
    const broken = {
      id: "p1",
      isActive: true,
      proxyUrl: "http://proxy.example:8080",
      testStatus: "error",
      lastError: "old error",
      healthFailures: 2,
    };
    const healthy = {
      id: "p2",
      isActive: true,
      proxyUrl: "http://proxy2.example:8080",
      testStatus: "active",
      lastError: null,
      healthFailures: 0,
    };
    const repo = makeRepo([broken, healthy]);
    const probe = vi.fn(async () => ({ ok: true, status: 204 }));
    const now = "2026-12-25T00:00:00.000Z";
    const stats = await sweepProxyPools({ repo, probe, threshold: 3, now, logf: () => {} });
    expect(stats).toEqual({ pools: 2, probed: 2, updated: 1, disabled: 0 });
    expect(repo.updates).toEqual([
      [
        "p1",
        {
          testStatus: "active",
          lastTestedAt: now,
          lastError: null,
          healthFailures: 0,
        },
      ],
    ]);
    expect(healthy.healthFailures).toBe(0);
  });

  it("planPoolUpdate resets a pool that was disabled by health when it is re-enabled", () => {
    const patch = planPoolUpdate(
      { testStatus: "error", lastError: "boom", healthFailures: 3 },
      { ok: true, status: 204 },
      { threshold: 3, now: "now" }
    );
    expect(patch).toEqual({
      testStatus: "active",
      lastTestedAt: "now",
      lastError: null,
      healthFailures: 0,
    });
    expect(patch.isActive).toBeUndefined();
  });

  it("masks secrets in stored lastError and in logs", async () => {
    const pool = {
      id: "p1",
      isActive: true,
      proxyUrl: "http://user:pass@proxy.example:8080?relay_secret=rahasia123",
      testStatus: "unknown",
    };
    const repo = makeRepo([pool]);
    const probe = vi.fn(async () => ({
      ok: false,
      status: 502,
      error: "relay failed http://user:pass@proxy.example:8080?relay_secret=rahasia123",
    }));
    const logs = [];
    await sweepProxyPools({
      repo,
      probe,
      threshold: 3,
      now: "now",
      logf: (m) => logs.push(m),
    });
    expect(repo.updates).toHaveLength(1);
    const lastError = repo.updates[0][1].lastError;
    expect(lastError).not.toContain("rahasia123");
    expect(lastError).not.toContain("pass");
    expect(lastError).toContain("***");
    for (const line of logs) {
      expect(line).not.toContain("rahasia123");
      expect(line).not.toContain("proxy.example");
      expect(line).not.toContain("pass");
    }
  });

  it("catches thrown probe errors as a failure and logs only counts", async () => {
    const pool = { id: "p1", isActive: true, proxyUrl: "http://proxy.example:8080" };
    const repo = makeRepo([pool]);
    const logs = [];
    const probe = vi.fn(async () => {
      throw new Error("network down relay_secret=secretvalue");
    });
    const stats = await sweepProxyPools({
      repo,
      probe,
      threshold: 3,
      now: "now",
      logf: (m) => logs.push(m),
    });
    expect(stats.updated).toBe(1);
    expect(pool.testStatus).toBe("error");
    expect(pool.healthFailures).toBe(1);
    expect(pool.lastError).not.toContain("secretvalue");
    expect(logs.join("\n")).not.toContain("secretvalue");
  });

  it("never throws when listing or updating fails and logs only generic text + pool id", async () => {
    const logs = [];
    const stats = await sweepProxyPools({
      repo: { list: async () => { throw new Error("db down http://user:pass@proxy.example"); }, update: vi.fn() },
      probe: vi.fn(),
      logf: (m) => logs.push(m),
    });
    expect(stats).toEqual({ pools: 0, probed: 0, updated: 0, disabled: 0 });
    expect(logs).toEqual(["proxy health sweep: list pools failed"]);

    const pool = { id: "p1", isActive: true, proxyUrl: "http://user:pass@proxy.example:8080" };
    const failUpdate = {
      list: async () => [pool],
      update: async () => {
        throw new Error("write failed for http://user:pass@proxy.example:8080?relay_secret=topsecret");
      },
    };
    logs.length = 0;
    const stats2 = await sweepProxyPools({
      repo: failUpdate,
      probe: async () => ({ ok: true }),
      logf: (m) => logs.push(m),
    });
    expect(stats2.updated).toBe(0);
    expect(logs).toEqual([
      "proxy health sweep: update pool p1 failed",
      "proxy health sweep: pools=1 probed=1 updated=0 disabled=0",
    ]);
    expect(logs.join("\n")).not.toContain("topsecret");
    expect(logs.join("\n")).not.toContain("proxy.example");
  });

  it("does not count an update as applied when the row disappeared (null return)", async () => {
    const pool = { id: "p1", isActive: true, proxyUrl: "http://proxy.example:8080", testStatus: "unknown" };
    const logs = [];
    const stats = await sweepProxyPools({
      repo: { list: async () => [pool], update: async () => null },
      probe: async () => ({ ok: true, status: 204 }),
      threshold: 1,
      logf: (m) => logs.push(m),
    });
    expect(stats).toEqual({ pools: 1, probed: 1, updated: 0, disabled: 0 });
    expect(logs).toEqual(["proxy health sweep: pools=1 probed=1 updated=0 disabled=0"]);
  });

  it("skips writes when a pool changed while its probe was in flight", async () => {
    const pools = [
      { id: "p1", isActive: true, proxyUrl: "http://old.example:8080", testStatus: "unknown" },
      { id: "p2", isActive: true, proxyUrl: "http://stay.example:8080", testStatus: "unknown" },
    ];
    const repo = makeRepo(pools);
    const probe = vi.fn(async (pool) => {
      if (pool.id === "p1") pools[0].proxyUrl = "http://fixed.example:8080";
      if (pool.id === "p2") pools[1].autoHealth = false;
      return { ok: false, status: 502, error: "down" };
    });
    const stats = await sweepProxyPools({
      repo,
      probe,
      threshold: 1,
      now: "now",
      logf: () => {},
    });
    expect(stats).toEqual({ pools: 2, probed: 2, updated: 0, disabled: 0 });
    expect(repo.update).not.toHaveBeenCalled();
    expect(pools[0].isActive).toBe(true);
    expect(pools[1].isActive).toBe(true);
  });

  it("normalizes invalid threshold to the default", () => {
    expect(
      planPoolUpdate({ healthFailures: 2 }, { ok: false, status: 500, error: "x" }, { threshold: 0, now: "now" })
    ).toEqual({
      testStatus: "error",
      lastTestedAt: "now",
      lastError: "x",
      healthFailures: 3,
      isActive: false,
    });
    expect(
      planPoolUpdate({ healthFailures: 0 }, { ok: false, status: 500, error: "x" }, { threshold: 2, now: "now" })
    ).toEqual({
      testStatus: "error",
      lastTestedAt: "now",
      lastError: "x",
      healthFailures: 1,
    });
  });

  it("caps concurrency at PROBE_WORKERS and reaches the cap", async () => {
    const pools = Array.from({ length: 20 }, (_, i) => ({
      id: `p${i}`,
      isActive: true,
      proxyUrl: `http://proxy${i}.example:8080`,
      testStatus: "active",
      lastError: null,
      healthFailures: 0,
    }));
    const repo = makeRepo(pools);
    let active = 0;
    let maxActive = 0;
    const probe = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { ok: true, status: 204 };
    });
    await sweepProxyPools({ repo, probe, logf: () => {} });
    expect(probe).toHaveBeenCalledTimes(20);
    expect(maxActive).toBe(PROBE_WORKERS);
  });
});

describe("probePool", () => {
  it("uses GET with primary then secondary public probe targets", async () => {
    const calls = [];
    const testProxyUrl = vi.fn(async (opts) => {
      calls.push(opts);
      if (opts.testUrl === PRIMARY_PROBE_URL) return { ok: false, status: 500, error: "primary down" };
      return { ok: true, status: 204 };
    });
    const result = await probePool(
      { id: "p", type: "http", proxyUrl: "http://proxy.example:8080" },
      { testProxyUrl, timeoutMs: 1234 }
    );
    expect(result).toEqual({ ok: true, status: 204 });
    expect(calls).toEqual([
      {
        proxyUrl: "http://proxy.example:8080",
        testUrl: PRIMARY_PROBE_URL,
        timeoutMs: 1234,
        localCaller: false,
        method: "GET",
      },
      {
        proxyUrl: "http://proxy.example:8080",
        testUrl: SECONDARY_PROBE_URL,
        timeoutMs: 1234,
        localCaller: false,
        method: "GET",
      },
    ]);
  });

  it("does not call secondary when primary succeeds", async () => {
    const testProxyUrl = vi.fn(async () => ({ ok: true, status: 204 }));
    const result = await probePool(
      { id: "p", type: "http", proxyUrl: "http://proxy.example:8080" },
      { testProxyUrl }
    );
    expect(result).toEqual({ ok: true, status: 204 });
    expect(testProxyUrl).toHaveBeenCalledTimes(1);
  });

  it("masks error when both targets fail", async () => {
    const testProxyUrl = vi.fn(async () => ({
      ok: false,
      status: 502,
      error: "proxy http://u:secret@proxy.example?relay_secret=topsecret failed",
    }));
    const result = await probePool(
      { id: "p", type: "http", proxyUrl: "http://proxy.example:8080" },
      { testProxyUrl }
    );
    expect(result.ok).toBe(false);
    expect(result.error).not.toContain("u:secret@");
    expect(result.error).not.toContain("topsecret");
    expect(result.error).toContain("***");
  });

  it("relay probe strips relay_secret from URL, sends it as header and refuses redirect", async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url, init) => {
      calls.push([url, init]);
      return { ok: true, status: 200, body: { cancel: async () => {} } };
    });
    const result = await probePool(
      {
        id: "r",
        type: "vercel",
        proxyUrl: "https://relay.example/api?relay_secret=abc123&x=1",
      },
      { fetchImpl, timeoutMs: 500 }
    );
    expect(result).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe("https://relay.example/api?x=1");
    expect(url).not.toContain("relay_secret");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.headers).toEqual({
      "x-relay-target": "https://httpbin.org",
      "x-relay-path": "/get",
      "x-relay-secret": "abc123",
    });
  });

  it("relay probe reports failure status and masks thrown errors", async () => {
    const failing = await probePool(
      { id: "r", type: "cloudflare", proxyUrl: "https://relay.example/api" },
      {
        fetchImpl: async () => ({ ok: false, status: 503, body: { cancel: async () => {} } }),
        timeoutMs: 500,
      }
    );
    expect(failing).toEqual({
      ok: false,
      status: 503,
      error: "Proxy test failed with status 503",
    });

    const throwing = await probePool(
      { id: "r", type: "deno", proxyUrl: "https://relay.example/api?relay_secret=xyz" },
      {
        fetchImpl: async () => {
          throw new Error("TLS failed relay_secret=xyz");
        },
        timeoutMs: 500,
      }
    );
    expect(throwing.ok).toBe(false);
    expect(throwing.error).not.toContain("xyz");
  });

  it("uses a 12s default timeout and aborts a hanging relay request", async () => {
    const standard = await probePool(
      { id: "s", proxyUrl: "http://proxy.example:8080" },
      { testProxyUrl: async () => ({ ok: true, status: 204 }) }
    );
    expect(standard).toEqual({ ok: true, status: 204 });
    const captured = [];
    const spyProbe = await probePool(
      { id: "s2", proxyUrl: "http://proxy.example:8080" },
      {
        testProxyUrl: async (opts) => {
          captured.push(opts.timeoutMs);
          return { ok: true, status: 204 };
        },
      }
    );
    expect(spyProbe.ok).toBe(true);
    expect(captured).toEqual([PROBE_TIMEOUT_MS]);

    let signal;
    const hangingFetch = vi.fn((url, init) => {
      signal = init.signal;
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    });
    const relay = await probePool(
      { id: "r", type: "vercel", proxyUrl: "https://relay.example/api" },
      { fetchImpl: hangingFetch, timeoutMs: 20 }
    );
    expect(signal.aborted).toBe(true);
    expect(relay).toEqual({ ok: false, status: 500, error: "Relay test timed out" });
  });
});

describe("startProxyHealthSweeper gate and timer", () => {
  it("disabled gate starts nothing and does not touch pools", () => {
    const repo = makeRepo([{ id: "p", isActive: true, proxyUrl: "http://proxy.example:8080" }]);
    const probe = vi.fn();
    const logs = [];
    expect(
      startProxyHealthSweeper({ env: {}, repo, probe, logf: (m) => logs.push(m) })
    ).toBeNull();
    expect(isProxyHealthSweeperRunning()).toBe(false);
    expect(repo.list).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it("disabling via start stops an existing timer", async () => {
    vi.useFakeTimers();
    const repo = makeRepo([
      { id: "p1", isActive: true, proxyUrl: "http://proxy.example:8080", testStatus: "unknown" },
    ]);
    const probe = vi.fn(async () => ({ ok: true, status: 204 }));
    startProxyHealthSweeper({
      env: { [ENV_ENABLED]: "true", [ENV_INTERVAL]: "10s" },
      repo,
      probe,
      logf: () => {},
    });
    expect(isProxyHealthSweeperRunning()).toBe(true);
    expect(
      startProxyHealthSweeper({ env: { [ENV_ENABLED]: "false" }, repo, probe, logf: () => {} })
    ).toBeNull();
    expect(isProxyHealthSweeperRunning()).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probe).not.toHaveBeenCalled();
  });

  it("unrefs the timer so it never holds the process open", () => {
    const unref = vi.fn();
    const timer = { unref };
    vi.spyOn(global, "setInterval").mockReturnValue(timer);
    vi.spyOn(global, "clearInterval").mockImplementation(() => {});
    const started = startProxyHealthSweeper({
      env: { [ENV_ENABLED]: "true", [ENV_INTERVAL]: "10s" },
      repo: makeRepo([]),
      probe: vi.fn(),
      logf: () => {},
    });
    expect(started).toEqual({ enabled: true, intervalMs: 10_000, threshold: 3 });
    expect(unref).toHaveBeenCalledTimes(1);
    expect(isProxyHealthSweeperRunning()).toBe(true);
  });

  it("repeated start keeps the first active config and does not create a second timer", async () => {
    vi.useFakeTimers();
    const repo = makeRepo([
      { id: "p1", isActive: true, proxyUrl: "http://proxy.example:8080", testStatus: "unknown" },
    ]);
    const probe = vi.fn(async () => ({ ok: true, status: 204 }));
    const first = startProxyHealthSweeper({
      env: { [ENV_ENABLED]: "true", [ENV_INTERVAL]: "10s", [ENV_THRESHOLD]: "2" },
      repo,
      probe,
      logf: () => {},
    });
    const second = startProxyHealthSweeper({
      env: { [ENV_ENABLED]: "true", [ENV_INTERVAL]: "5s", [ENV_THRESHOLD]: "5" },
      repo,
      probe,
      logf: () => {},
    });
    expect(first).toEqual({ enabled: true, intervalMs: 10_000, threshold: 2 });
    expect(second).toEqual(first);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("waits one interval before first sweep and stops cleanly", async () => {
    vi.useFakeTimers();
    const pools = [
      { id: "p1", isActive: true, proxyUrl: "http://proxy.example:8080", testStatus: "unknown" },
    ];
    const repo = makeRepo(pools);
    const probe = vi.fn(async () => ({ ok: true, status: 204 }));
    const logs = [];
    const started = startProxyHealthSweeper({
      env: {
        [ENV_ENABLED]: "true",
        [ENV_INTERVAL]: "10s",
        [ENV_THRESHOLD]: "2",
      },
      repo,
      probe,
      logf: (m) => logs.push(m),
    });
    expect(started).toEqual({ enabled: true, intervalMs: 10_000, threshold: 2 });
    expect(isProxyHealthSweeperRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(repo.updates).toHaveLength(1);
    expect(repo.updates[0][1]).toMatchObject({
      testStatus: "active",
      healthFailures: 0,
    });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe).toHaveBeenCalledTimes(2);

    stopProxyHealthSweeper();
    expect(isProxyHealthSweeperRunning()).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(logs.some((l) => l.includes("interval=10000ms threshold=2"))).toBe(true);
  });

  it("skips overlapping sweeps while one is still running", async () => {
    vi.useFakeTimers();
    const repo = makeRepo([
      { id: "p1", isActive: true, proxyUrl: "http://proxy.example:8080", testStatus: "unknown" },
    ]);
    let release;
    const probe = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, status: 204 });
        })
    );
    startProxyHealthSweeper({
      env: { [ENV_ENABLED]: "1", [ENV_INTERVAL]: "10s" },
      repo,
      probe,
      logf: () => {},
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});
