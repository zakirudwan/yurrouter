/**
 * YurRouter Fase 3 CORE — Prometheus + persentil + uptime (kandidat 6)
 * dan response cache exact-match (kandidat 4).
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  createMetricsRegistry,
  labelValue,
  keyRef,
  percentile,
  buildUptimePushUrl,
  pushUptimeHeartbeat,
  isPrometheusEnabled,
} from "../../src/lib/yur/prometheus.js";
import { GET as metricsGET } from "../../src/app/api/metrics/route.js";
import {
  createResponseCache,
  buildResponseCacheKey,
  isCacheableRequest,
  stableStringify,
  isResponseCacheEnabled,
} from "../../src/lib/yur/responseCache.js";

describe("prometheus — label aman", () => {
  it("label kosong/kredensial jadi unknown, panjang dibatasi", () => {
    expect(labelValue("")).toBe("unknown");
    expect(labelValue(null)).toBe("unknown");
    expect(labelValue("sk-abcdef0123456789")).toBe("unknown");
    expect(labelValue("Bearer abc")).toBe("unknown");
    expect(labelValue("x".repeat(100))).toHaveLength(64);
    expect(labelValue("claude-sonnet-4-5")).toBe("claude-sonnet-4-5");
  });

  it("keyRef stabil, pendek, bukan kuncinya", () => {
    expect(keyRef("my-secret-key")).toMatch(/^[0-9a-f]{8}$/);
    expect(keyRef("my-secret-key")).toBe(keyRef("my-secret-key"));
    expect(keyRef("")).toBe("unknown");
  });

  it("persentil nearest-rank", () => {
    const v = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(v, 50)).toBe(50);
    expect(percentile(v, 95)).toBe(100);
    expect(percentile([], 50)).toBe(0);
  });
});

describe("prometheus — registry + render", () => {
  it("recordUsage merender counter/histogram/uptime format Prometheus", () => {
    let t = 1_700_000_000_000;
    const reg = createMetricsRegistry({ enabled: true, now: () => t, startedAt: t });
    reg.recordUsage({
      provider: "anthropic", model: "claude-sonnet-4-5", endpoint: "/v1/chat/completions",
      status: 200, durationMs: 1500, ttftMs: 300,
      promptTokens: 100, completionTokens: 50, costMicros: 1234,
    });
    reg.recordUsage({
      provider: "anthropic", model: "claude-sonnet-4-5", endpoint: "/v1/chat/completions",
      status: 502, durationMs: 500,
    });
    t += 65_000;
    const text = reg.render();
    expect(text).toContain("# TYPE yurrouter_requests_total counter");
    expect(text).toContain(
      'yurrouter_requests_total{provider="anthropic",model="claude-sonnet-4-5",endpoint="/v1/chat/completions",status="200"} 1',
    );
    expect(text).toContain('yurrouter_tokens_total{provider="anthropic",model="claude-sonnet-4-5",kind="prompt"} 100');
    expect(text).toContain('yurrouter_request_duration_seconds_bucket{provider="anthropic",model="claude-sonnet-4-5",le="2.5"} 2');
    expect(text).toContain('yurrouter_request_duration_seconds_bucket{provider="anthropic",model="claude-sonnet-4-5",le="+Inf"} 2');
    expect(text).toContain("yurrouter_uptime_seconds 65");
    expect(reg.uptimeSeconds()).toBe(65);
  });

  it("latencyByKey: p50/p95/p99 + errors per provider/model", () => {
    const reg = createMetricsRegistry({ enabled: true });
    for (const ms of [100, 200, 300, 400]) {
      reg.recordSpan({ provider: "p", model: "m", status: "200", durationMs: ms });
    }
    reg.recordSpan({ provider: "p", model: "m", status: "500", durationMs: 5000 });
    const [row] = reg.latencyByKey();
    expect(row).toMatchObject({ key: "p/m", count: 5, errors: 1, p50Ms: 300, p99Ms: 5000 });
  });

  it("batas kardinalitas: series berlebih dibuang + terhitung", () => {
    const reg = createMetricsRegistry({ enabled: true, maxSeries: 2 });
    reg.recordRequest({ provider: "a", model: "m1", endpoint: "/v1", status: 200 });
    reg.recordRequest({ provider: "a", model: "m2", endpoint: "/v1", status: 200 });
    reg.recordRequest({ provider: "a", model: "m3", endpoint: "/v1", status: 200 });
    expect(reg.droppedSeries).toBe(1);
    expect(reg.render()).toContain("yurrouter_metrics_dropped_series_total 1");
  });

  it("flag mati: record no-op, render kosong", () => {
    const reg = createMetricsRegistry({ enabled: false });
    expect(reg.recordUsage({ provider: "a", model: "m", status: 200, durationMs: 10 })).toBe(false);
    expect(reg.render()).toBe("");
    expect(isPrometheusEnabled({ env: {}, storage: null })).toBe(false);
  });
});

describe("prometheus — uptime push", () => {
  it("buildUptimePushUrl menormalkan status word + msg", () => {
    expect(buildUptimePushUrl("https://kuma.example/push/abc")).toBe("https://kuma.example/push/abc/up");
    expect(buildUptimePushUrl("https://kuma.example/push/abc/up")).toBe("https://kuma.example/push/abc/up");
    expect(buildUptimePushUrl("https://kuma.example/push/abc/", "down", "a b")).toBe(
      "https://kuma.example/push/abc/down?msg=a%20b",
    );
    expect(buildUptimePushUrl("")).toBe("");
  });

  it("pushUptimeHeartbeat fail-open + digerbang flag", async () => {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { status: 200 }; };
    const skipped = await pushUptimeHeartbeat({ url: "https://k/p", fetchImpl });
    expect(skipped).toMatchObject({ ok: false, skipped: true });
    expect(calls).toEqual([]);
  });
});

describe("route /api/metrics", () => {
  afterEach(() => { delete process.env.YUR_FEATURE_PROMETHEUS; });

  it("flag mati → 503", async () => {
    delete process.env.YUR_FEATURE_PROMETHEUS;
    const res = await metricsGET();
    expect(res.status).toBe(503);
  });

  it("flag menyala → 200 teks Prometheus", async () => {
    process.env.YUR_FEATURE_PROMETHEUS = "1";
    const res = await metricsGET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    const text = await res.text();
    expect(text).toContain("yurrouter_uptime_seconds");
  });
});

describe("responseCache — kunci + cacheability", () => {
  const body = {
    model: "m", temperature: 0,
    messages: [{ role: "user", content: "halo" }],
  };

  it("kunci SHA-256 deterministik, peka model/tenant/isi, abai metadata", () => {
    const k1 = buildResponseCacheKey({ body });
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
    expect(buildResponseCacheKey({ body: { ...body, metadata: { x: 1 } } })).toBe(k1);
    expect(buildResponseCacheKey({ body: { ...body, model: "lain" } })).not.toBe(k1);
    expect(buildResponseCacheKey({ body, tenantId: "t1" })).not.toBe(k1);
    expect(buildResponseCacheKey({
      body: { ...body, messages: [{ role: "user", content: "beda" }] },
    })).not.toBe(k1);
    expect(buildResponseCacheKey({ body: { model: "m" } })).toBe("");
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("hanya non-streaming deterministik tanpa tools", () => {
    expect(isCacheableRequest(body).cacheable).toBe(true);
    expect(isCacheableRequest({ ...body, stream: true }).cacheable).toBe(false);
    expect(isCacheableRequest({ ...body, temperature: 0.7 }).cacheable).toBe(false);
    const noTemp = { ...body };
    delete noTemp.temperature;
    expect(isCacheableRequest(noTemp).cacheable).toBe(false);
    expect(isCacheableRequest({ ...body, tools: [{ type: "function" }] }).cacheable).toBe(false);
    expect(isCacheableRequest({ ...body, n: 2 }).cacheable).toBe(false);
    expect(isResponseCacheEnabled({ env: {}, storage: null })).toBe(false);
  });
});

describe("responseCache — LRU byte-bounded + TTL + stats", () => {
  const reqBody = {
    model: "m", temperature: 0,
    messages: [{ role: "user", content: "halo" }],
  };

  it("hit/miss/tokensSaved lewat getForRequest/setForRequest", () => {
    const cache = createResponseCache({ enabled: true });
    expect(cache.getForRequest({ body: reqBody })).toBeNull();
    expect(cache.setForRequest({
      body: reqBody,
      responseBody: { choices: [{ message: { content: "hai" } }] },
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    })).toBe(true);
    const hit = cache.getForRequest({ body: reqBody });
    expect(JSON.parse(hit.body).choices[0].message.content).toBe("hai");
    cache.getForRequest({ body: reqBody });
    expect(cache.stats()).toMatchObject({
      hits: 2, misses: 1, tokensSaved: 30, entries: 1,
    });
    // Request streaming tidak pernah dilayani dari cache.
    expect(cache.getForRequest({ body: { ...reqBody, stream: true } })).toBeNull();
  });

  it("eviksi LRU saat budget byte / entri terlampaui; entri raksasa ditolak", () => {
    const cache = createResponseCache({
      enabled: true, maxBytes: 100, maxEntryBytes: 60, maxEntries: 10,
    });
    expect(cache.set("big", { body: "x".repeat(61) })).toBe(false);
    cache.set("a", { body: "x".repeat(50) });
    cache.set("b", { body: "y".repeat(50) });
    expect(cache.get("a")).not.toBeNull(); // a jadi paling baru
    cache.set("c", { body: "z".repeat(50) }); // b (LRU) tereviksi
    expect(cache.get("b")).toBeNull();
    expect(cache.stats().bytes).toBeLessThanOrEqual(100);
    expect(cache.stats().evictions).toBeGreaterThanOrEqual(1);
  });

  it("TTL kedaluwarsa = miss", () => {
    let t = 0;
    const cache = createResponseCache({ enabled: true, ttlMs: 1000, now: () => t });
    cache.set("k", { body: "isi" });
    t = 999;
    expect(cache.get("k")).not.toBeNull();
    t = 1000;
    expect(cache.get("k")).toBeNull();
    expect(cache.stats().expirations).toBe(1);
  });

  it("flag mati: get null, set false", () => {
    const cache = createResponseCache({ enabled: false });
    expect(cache.set("k", { body: "isi" })).toBe(false);
    expect(cache.get("k")).toBeNull();
    expect(cache.stats()).toMatchObject({ enabled: false, hits: 0, misses: 0 });
  });
});
