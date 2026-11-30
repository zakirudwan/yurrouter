/**
 * Free-pool quota engine — Fase 4 (YurRouter).
 * Pure module open-sse/services/freePool/quota.js, no DB, no network.
 * - rolling minute / UTC-day windows, unknown limits never enforced
 * - exhaustion + reset instants per metric
 * - 429 learning: Retry-After, x-ratelimit-* headers, Groq durations,
 *   "reset after …" body text, bare-429 fallback park
 */

import { describe, it, expect } from "vitest";
import {
  createQuotaState, isExhausted, recordRequest, recordRateLimit,
  parseRateLimitHeaders, parseDurationText, effectiveLimit,
  serializeState, deserializeState, MINUTE_MS, DAY_MS,
} from "../../open-sse/services/freePool/quota.js";

const NOW = Date.parse("2026-12-01T10:00:00.000Z");

function headerMap(entries = {}) {
  const lower = Object.fromEntries(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => lower[String(name).toLowerCase()] ?? null };
}

describe("windows", () => {
  it("unknown limits are never enforced (unknown ≠ 0)", () => {
    const s = createQuotaState();
    for (let i = 0; i < 500; i++) recordRequest(s, 1000, 1000, NOW + i * 100);
    expect(isExhausted(s, {}, NOW + 501 * 100).exhausted).toBe(false);
    expect(isExhausted(s, { rpm: null, rpd: null, tpm: null, tpd: null }, NOW).exhausted).toBe(false);
  });

  it("rpm exhausts at the catalog limit and resets after 60 s", () => {
    const s = createQuotaState();
    recordRequest(s, 0, 0, NOW);
    expect(isExhausted(s, { rpm: 1 }, NOW).exhausted).toBe(true);
    expect(isExhausted(s, { rpm: 1 }, NOW).reason).toBe("rpm");
    expect(isExhausted(s, { rpm: 1 }, NOW).resetAtMs).toBe(NOW + MINUTE_MS);
    expect(isExhausted(s, { rpm: 1 }, NOW + MINUTE_MS).exhausted).toBe(false);
  });

  it("rpd exhausts at the UTC-day boundary, not 24 h after first use", () => {
    const s = createQuotaState();
    recordRequest(s, 0, 0, NOW);
    const dayEnd = Date.UTC(2026, 11, 2, 0, 0, 0);
    expect(isExhausted(s, { rpd: 1 }, NOW).exhausted).toBe(true);
    expect(isExhausted(s, { rpd: 1 }, NOW).resetAtMs).toBe(dayEnd);
    expect(isExhausted(s, { rpd: 1 }, dayEnd).exhausted).toBe(false);
  });

  it("tpm counts prompt + completion tokens together", () => {
    const s = createQuotaState();
    recordRequest(s, 600, 400, NOW);
    expect(isExhausted(s, { tpm: 1000 }, NOW).exhausted).toBe(true);
    expect(isExhausted(s, { tpm: 1001 }, NOW).exhausted).toBe(false);
  });

  it("learned limits beat catalog limits", () => {
    expect(effectiveLimit(5, 100)).toBe(5);
    expect(effectiveLimit(null, 100)).toBe(100);
    expect(effectiveLimit(null, null)).toBe(null);
    expect(effectiveLimit(0, 100)).toBe(100);
  });
});

describe("parseDurationText", () => {
  it("seconds, HTTP-date, Groq durations, reset-after text", () => {
    expect(parseDurationText("120")).toBe(120_000);
    expect(parseDurationText(45)).toBe(45_000);
    expect(parseDurationText("2m59.56s")).toBe(179_560);
    expect(parseDurationText("2h7m23s")).toBe(2 * 3_600_000 + 7 * 60_000 + 23_000);
    expect(parseDurationText("90s")).toBe(90_000);
    expect(parseDurationText("nonsense")).toBe(null);
    expect(parseDurationText("")).toBe(null);
    expect(parseDurationText(null)).toBe(null);
  });
});

describe("parseRateLimitHeaders", () => {
  it("Retry-After seconds + x-ratelimit limits", () => {
    const out = parseRateLimitHeaders(headerMap({
      "retry-after": "120",
      "x-ratelimit-limit-requests": "10",
      "x-ratelimit-limit-tokens": "250000",
    }));
    expect(out.retryAfterMs).toBe(120_000);
    expect(out.rpmLimit).toBe(10);
    expect(out.tpmLimit).toBe(250000);
  });

  it("Retry-After HTTP-date", () => {
    const fiveMin = new Date(Date.now() + 5 * 60_000).toUTCString();
    const out = parseRateLimitHeaders(headerMap({ "retry-after": fiveMin }));
    expect(out.retryAfterMs).toBeGreaterThan(0);
    expect(out.retryAfterMs).toBeLessThanOrEqual(5 * 60_000 + 1000);
  });

  it("x-ratelimit-reset as seconds-from-now", () => {
    const out = parseRateLimitHeaders(headerMap({ "x-ratelimit-reset-requests": "3600" }));
    expect(out.resetAtMs).toBeGreaterThan(Date.now());
    expect(out.resetAtMs).toBeLessThanOrEqual(Date.now() + 3600_000 + 1000);
  });

  it("reset-after text in the error body", () => {
    const out = parseRateLimitHeaders(headerMap({}), "Quota exceeded. reset after 2h7m23s, try later.");
    expect(out.retryAfterMs).toBe(2 * 3_600_000 + 7 * 60_000 + 23_000);
  });

  it("plain-object headers work too", () => {
    const out = parseRateLimitHeaders({ "Retry-After": "30" });
    expect(out.retryAfterMs).toBe(30_000);
  });

  it("empty headers yield all-null signals", () => {
    expect(parseRateLimitHeaders(null)).toEqual({
      retryAfterMs: null, rpmLimit: null, rpdLimit: null,
      tpmLimit: null, tpdLimit: null, resetAtMs: null,
    });
  });
});

describe("recordRateLimit", () => {
  it("parks the key until Retry-After, then releases it", () => {
    const s = createQuotaState();
    recordRateLimit(s, { retryAfterMs: 120_000 }, NOW);
    expect(isExhausted(s, {}, NOW).exhausted).toBe(true);
    expect(isExhausted(s, {}, NOW).reason).toBe("cooldown");
    expect(isExhausted(s, {}, NOW + 120_000).exhausted).toBe(false);
  });

  it("learns limits from headers so the next request skips the model", () => {
    const s = createQuotaState();
    const signals = parseRateLimitHeaders(headerMap({
      "retry-after": "60", "x-ratelimit-limit-requests": "3",
    }));
    recordRateLimit(s, signals, NOW);
    expect(s.learnedRpm).toBe(3);
    // After the 60 s park expires, the learned limit still applies.
    recordRequest(s, 0, 0, NOW + 61_000);
    recordRequest(s, 0, 0, NOW + 61_001);
    recordRequest(s, 0, 0, NOW + 61_002);
    expect(isExhausted(s, {}, NOW + 61_003).exhausted).toBe(true);
  });

  it("bare 429 with no timing parks briefly instead of hammering", () => {
    const s = createQuotaState();
    recordRateLimit(s, {}, NOW);
    expect(isExhausted(s, {}, NOW).exhausted).toBe(true);
    expect(isExhausted(s, {}, NOW + 61_000).exhausted).toBe(false);
  });

  it("cooldown is capped at 24 h", () => {
    const s = createQuotaState();
    recordRateLimit(s, { retryAfterMs: 7 * DAY_MS }, NOW);
    expect(s.exhaustedUntil).toBe(NOW + DAY_MS);
  });
});

describe("serialize round-trip", () => {
  it("survives a DB round-trip", () => {
    const s = createQuotaState();
    recordRequest(s, 10, 5, NOW);
    recordRateLimit(s, { retryAfterMs: 5000 }, NOW);
    const back = deserializeState(serializeState(s));
    expect(back.rpmUsed).toBe(1);
    expect(back.tpmUsed).toBe(15);
    expect(back.exhaustedUntil).toBe(s.exhaustedUntil);
    expect(deserializeState(null)).toEqual(createQuotaState());
  });

  it("REGRESSION: epoch-ms window starts survive serialization (no | 0)", () => {
    const s = createQuotaState();
    recordRequest(s, 0, 0, NOW);
    expect(s.rpmWindowStart).toBe(NOW);
    const back = deserializeState(serializeState(s));
    expect(back.rpmWindowStart).toBe(NOW);
    expect(back.rpmWindowStart).toBeGreaterThan(1_000_000_000_000);
    // And the exhaustion verdict survives the round-trip: a model at its
    // rpm limit stays exhausted instead of looking fresh.
    expect(isExhausted(back, { rpm: 1 }, NOW).exhausted).toBe(true);
  });
});
