/**
 * Account rotation — Fase 2 (YurRouter).
 *
 * Covers the pure core in open-sse/services/accountRotation.js and the
 * Retry-After parsing in open-sse/utils/error.js, using mock / simulated
 * accounts (no live provider, no database):
 * - round-robin alternates following the sticky limit
 * - least-used picks the account with the lowest recorded use count
 * - a session pin keeps the same account while it stays healthy
 * - 429 + Retry-After becomes the exact cooldown (header + body text)
 * - concurrent refreshes for one connection run only once (single-flight)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const NOW = Date.parse("2026-08-01T12:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();

function conn(id, overrides = {}) {
  return { id, provider: "antigravity", priority: 999, ...overrides };
}

function headerMap(entries = {}) {
  const lower = Object.fromEntries(
    Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v])
  );
  return { get: (name) => lower[String(name).toLowerCase()] ?? null };
}

describe("parseRetryAfterMs", () => {
  it("parses delay-seconds as string and number", async () => {
    const { parseRetryAfterMs } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(parseRetryAfterMs("120", NOW)).toBe(120_000);
    expect(parseRetryAfterMs(60, NOW)).toBe(60_000);
  });

  it("parses an HTTP-date into the remaining milliseconds", async () => {
    const { parseRetryAfterMs } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(parseRetryAfterMs("Sat, 01 Aug 2026 12:02:00 GMT", NOW)).toBe(120_000);
  });

  it("rejects garbage, zero and negative values, and caps at 30 minutes", async () => {
    const { parseRetryAfterMs, MAX_RETRY_AFTER_MS } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(MAX_RETRY_AFTER_MS).toBe(30 * 60 * 1000);
    expect(parseRetryAfterMs("soon", NOW)).toBeNull();
    expect(parseRetryAfterMs("0", NOW)).toBeNull();
    expect(parseRetryAfterMs(-5, NOW)).toBeNull();
    expect(parseRetryAfterMs(null, NOW)).toBeNull();
    expect(parseRetryAfterMs("3600", NOW)).toBe(MAX_RETRY_AFTER_MS);
  });
});

describe("parseResetAfterText", () => {
  it("parses Antigravity-style 'reset after 2h7m23s' (capped at 30 minutes)", async () => {
    const { parseResetAfterText, MAX_RETRY_AFTER_MS } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    // 2h7m23s exceeds the 30-minute ceiling, so it clamps to the cap.
    expect(
      parseResetAfterText("Your quota will reset after 2h7m23s")
    ).toBe(MAX_RETRY_AFTER_MS);
    expect(parseResetAfterText("reset after 7m23s")).toBe(
      (7 * 60 + 23) * 1000
    );
    expect(parseResetAfterText("reset after 45s")).toBe(45_000);
    expect(parseResetAfterText("nothing here")).toBeNull();
  });
});

describe("resolveRetryAfterMs", () => {
  it("prefers the retry-after header over body text", async () => {
    const { resolveRetryAfterMs } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(
      resolveRetryAfterMs(
        {
          headers: headerMap({ "Retry-After": "90" }),
          bodyText: "reset after 2h7m23s",
        },
        NOW
      )
    ).toBe(90_000);
  });

  it("falls back to 'reset after …' body text when no header is present", async () => {
    const { resolveRetryAfterMs } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(
      resolveRetryAfterMs(
        { headers: headerMap({}), bodyText: "reset after 5m0s" },
        NOW
      )
    ).toBe(300_000);
    expect(resolveRetryAfterMs({ headers: headerMap({}) }, NOW)).toBeNull();
  });
});

describe("parseUpstreamError honours Retry-After", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  function mockResponse({ status, retryAfter, body }) {
    return {
      status,
      headers: headerMap(retryAfter ? { "retry-after": retryAfter } : {}),
      text: async () => body,
    };
  }

  it("turns a 429 Retry-After: 120 header into resetsAtMs = now + 120s", async () => {
    const { parseUpstreamError } = await import(
      "../../open-sse/utils/error.js"
    );
    const parsed = await parseUpstreamError(
      mockResponse({
        status: 429,
        retryAfter: "120",
        body: JSON.stringify({ error: { message: "slow down" } }),
      })
    );
    expect(parsed.statusCode).toBe(429);
    expect(parsed.resetsAtMs).toBe(NOW + 120_000);
    expect(parsed.retryAfterMs).toBe(120_000);
  });

  it("returns no resetsAtMs for a 429 without Retry-After (backoff path)", async () => {
    const { parseUpstreamError } = await import(
      "../../open-sse/utils/error.js"
    );
    const parsed = await parseUpstreamError(
      mockResponse({
        status: 429,
        body: JSON.stringify({ error: { message: "slow down" } }),
      })
    );
    expect(parsed.resetsAtMs).toBeUndefined();
    expect(parsed.retryAfterMs).toBeNull();
  });

  it("lets an executor-provided resetsAtMs win over the header", async () => {
    const { parseUpstreamError } = await import(
      "../../open-sse/utils/error.js"
    );
    const parsed = await parseUpstreamError(
      mockResponse({
        status: 429,
        retryAfter: "120",
        body: "{}",
      }),
      { parseError: () => ({ status: 429, message: "codex", resetsAtMs: NOW + 5_000 }) }
    );
    expect(parsed.resetsAtMs).toBe(NOW + 5_000);
  });
});

describe("pickRotationAccount", () => {
  beforeEach(async () => {
    const { clearAllSessionPins } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    clearAllSessionPins();
  });

  it("fill-first returns the first account and tracks nothing", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    const { connection, persist } = pickRotationAccount(
      [conn("a", { priority: 1 }), conn("b", { priority: 2 })],
      { strategy: "fill-first", nowMs: NOW }
    );
    expect(connection.id).toBe("a");
    expect(persist).toBeNull();
  });

  it("round-robin alternates with sticky limit 1", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    const opts = { strategy: "round-robin", stickyLimit: 1, nowMs: NOW };
    // Both never used: first pick is A (priority order), count resets to 1.
    let picked = pickRotationAccount(
      [conn("a", { priority: 1 }), conn("b", { priority: 2 })],
      opts
    );
    expect(picked.connection.id).toBe("a");
    expect(picked.persist.consecutiveUseCount).toBe(1);
    expect(picked.persist.usageCount).toBe(1);

    // A used once at the sticky limit → advance to B.
    picked = pickRotationAccount(
      [
        conn("a", { priority: 1, lastUsedAt: iso(NOW), consecutiveUseCount: 1, usageCount: 1 }),
        conn("b", { priority: 2 }),
      ],
      { ...opts, nowMs: NOW + 1000 }
    );
    expect(picked.connection.id).toBe("b");

    // B used, A least-recently-used → back to A.
    picked = pickRotationAccount(
      [
        conn("a", { priority: 1, lastUsedAt: iso(NOW), consecutiveUseCount: 1, usageCount: 1 }),
        conn("b", { priority: 2, lastUsedAt: iso(NOW + 1000), consecutiveUseCount: 1, usageCount: 1 }),
      ],
      { ...opts, nowMs: NOW + 2000 }
    );
    expect(picked.connection.id).toBe("a");
  });

  it("round-robin stays inside the sticky window (limit 3)", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    const opts = { strategy: "round-robin", stickyLimit: 3, nowMs: NOW };
    const state = (count) => [
      conn("a", { priority: 1, lastUsedAt: iso(NOW), consecutiveUseCount: count, usageCount: count }),
      conn("b", { priority: 2 }),
    ];
    expect(pickRotationAccount(state(1), opts).connection.id).toBe("a");
    expect(pickRotationAccount(state(2), opts).connection.id).toBe("a");
    expect(pickRotationAccount(state(2), opts).persist.consecutiveUseCount).toBe(3);
    // At the limit the next pick advances to B.
    expect(pickRotationAccount(state(3), opts).connection.id).toBe("b");
  });

  it("least-used picks the lowest usageCount and breaks ties by recency", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    const opts = { strategy: "least-used", nowMs: NOW };
    let picked = pickRotationAccount(
      [
        conn("a", { priority: 1, usageCount: 5, lastUsedAt: iso(NOW - 1000) }),
        conn("b", { priority: 2, usageCount: 1, lastUsedAt: iso(NOW - 2000) }),
      ],
      opts
    );
    expect(picked.connection.id).toBe("b");
    expect(picked.persist.usageCount).toBe(2);

    // Tie at 5 uses each: the least-recently-used account wins.
    picked = pickRotationAccount(
      [
        conn("a", { priority: 1, usageCount: 5, lastUsedAt: iso(NOW - 1000) }),
        conn("b", { priority: 2, usageCount: 5, lastUsedAt: iso(NOW - 5000) }),
      ],
      opts
    );
    expect(picked.connection.id).toBe("b");
  });

  it("a session pin keeps the same account while it stays available", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    const base = { strategy: "round-robin", stickyLimit: 1, sessionId: "s1", provider: "antigravity", model: "m", nowMs: NOW };
    // First pick pins A.
    let picked = pickRotationAccount(
      [conn("a", { priority: 1 }), conn("b", { priority: 2 })],
      base
    );
    expect(picked.connection.id).toBe("a");

    // State where round-robin would advance to B — the pin holds A.
    picked = pickRotationAccount(
      [
        conn("a", { priority: 1, lastUsedAt: iso(NOW), consecutiveUseCount: 1, usageCount: 1 }),
        conn("b", { priority: 2 }),
      ],
      { ...base, nowMs: NOW + 1000 }
    );
    expect(picked.connection.id).toBe("a");

    // A is gone (cooldown / removed): the pin drops and B is picked + pinned.
    picked = pickRotationAccount([conn("b", { priority: 2 })], { ...base, nowMs: NOW + 2000 });
    expect(picked.connection.id).toBe("b");
    picked = pickRotationAccount(
      [
        conn("a", { priority: 1, lastUsedAt: iso(NOW), consecutiveUseCount: 1, usageCount: 1 }),
        conn("b", { priority: 2, lastUsedAt: iso(NOW + 2000), consecutiveUseCount: 1, usageCount: 1 }),
      ],
      { ...base, nowMs: NOW + 3000 }
    );
    expect(picked.connection.id).toBe("b");
  });

  it("an unknown strategy falls back to fill-first", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    const { connection, persist } = pickRotationAccount(
      [conn("a", { priority: 1 }), conn("b", { priority: 2 })],
      { strategy: "bogus", nowMs: NOW }
    );
    expect(connection.id).toBe("a");
    expect(persist).toBeNull();
  });

  it("returns null for an empty pool", async () => {
    const { pickRotationAccount } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(pickRotationAccount([], { strategy: "least-used", nowMs: NOW }).connection).toBeNull();
  });
});

describe("singleFlight", () => {
  beforeEach(async () => {
    const { clearSingleFlight } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    clearSingleFlight();
  });

  it("runs concurrent refreshes for one key only once", async () => {
    const { singleFlight } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    let calls = 0;
    const slowRefresh = async () => {
      calls += 1;
      await new Promise((res) => setTimeout(res, 20));
      return { accessToken: "new-token" };
    };

    const results = await Promise.all([
      singleFlight("conn:c1", slowRefresh),
      singleFlight("conn:c1", slowRefresh),
      singleFlight("conn:c1", slowRefresh),
      singleFlight("conn:c1", slowRefresh),
      singleFlight("conn:c1", slowRefresh),
    ]);
    expect(calls).toBe(1);
    expect(results.every((r) => r.accessToken === "new-token")).toBe(true);

    // After the flight settles, a new call starts a fresh run.
    await singleFlight("conn:c1", slowRefresh);
    expect(calls).toBe(2);
  });

  it("keeps different keys independent", async () => {
    const { singleFlight } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    let calls = 0;
    const refresh = async () => {
      calls += 1;
      return { ok: true };
    };
    await Promise.all([singleFlight("conn:c1", refresh), singleFlight("conn:c2", refresh)]);
    expect(calls).toBe(2);
  });

  it("shares a rejection with waiting callers and retries afterwards", async () => {
    const { singleFlight } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    let calls = 0;
    const failing = async () => {
      calls += 1;
      await new Promise((res) => setTimeout(res, 10));
      throw new Error("refresh boom");
    };
    const settled = await Promise.allSettled([
      singleFlight("conn:c9", failing),
      singleFlight("conn:c9", failing),
    ]);
    expect(calls).toBe(1);
    expect(settled.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    await expect(singleFlight("conn:c9", failing)).rejects.toThrow("refresh boom");
    expect(calls).toBe(2);
  });
});

describe("refundConsecutiveUse (eligible turns, #274 adaptasi)", () => {
  it("mengembalikan satu hitungan sticky turn yang gagal", async () => {
    const { refundConsecutiveUse } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(refundConsecutiveUse(conn("a", { consecutiveUseCount: 3 })))
      .toEqual({ consecutiveUseCount: 2 });
    expect(refundConsecutiveUse(conn("a", { consecutiveUseCount: 1 })))
      .toEqual({ consecutiveUseCount: 0 });
  });

  it("tidak menulis apa pun bila hitungan kosong/nol/tidak valid", async () => {
    const { refundConsecutiveUse } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    expect(refundConsecutiveUse(conn("a", { consecutiveUseCount: 0 }))).toBeNull();
    expect(refundConsecutiveUse(conn("a"))).toBeNull();
    expect(refundConsecutiveUse(null)).toBeNull();
    expect(refundConsecutiveUse(conn("a", { consecutiveUseCount: "x" }))).toBeNull();
  });

  it("sticky-5 tetap utuh: refund hanya menunda, bukan menghapus jendela", async () => {
    const { pickRotationAccount, refundConsecutiveUse } = await import(
      "../../open-sse/services/accountRotation.js"
    );
    // A di hitungan 5 (jendela penuh) lalu turn gagal → refund ke 4,
    // seleksi berikutnya masih boleh memakai A sekali lagi (eligible).
    const refund = refundConsecutiveUse(conn("a", { consecutiveUseCount: 5 }));
    const picked = pickRotationAccount(
      [
        conn("a", { priority: 1, lastUsedAt: iso(NOW), consecutiveUseCount: refund.consecutiveUseCount, usageCount: 9 }),
        conn("b", { priority: 2, lastUsedAt: iso(NOW - 1000), consecutiveUseCount: 1, usageCount: 3 }),
      ],
      { strategy: "round-robin", stickyLimit: 5, nowMs: NOW + 1000 }
    );
    expect(picked.connection.id).toBe("a");
    expect(picked.persist.consecutiveUseCount).toBe(5);
  });
});
