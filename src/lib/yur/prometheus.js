// YurRouter Fase 3 (kandidat 6) — observabilitas Prometheus + persentil
// latensi + uptime, diadaptasi dari sistem observ/tracing/uptime 9RouterX
// (internal/{observ,tracing,uptime}, MIT — atribusi di NOTICE).
//
// Registry metrik ditulis sendiri (tanpa dependensi baru): counter, gauge,
// histogram dengan render teks eksposisi Prometheus. Label dibatasi
// panjangnya dan nilai yang berbentuk kredensial diruntuhkan jadi
// "unknown" — metrik tidak boleh jadi jalur bocornya API key. Jumlah
// series dibatasi (maxSeries) supaya label liar tidak meledakkan memori.
//
// Gerbang: flag "prometheus" (default OFF). Singleton default no-op saat
// flag mati; factory menerima { enabled } eksplisit untuk test.
// Modul server-only (node:crypto untuk keyRef).

import { createHash } from "node:crypto";
import { isEnabled } from "./featureFlags.js";

export const PROMETHEUS_FLAG = "prometheus";

export function isPrometheusEnabled(opts = {}) {
  return isEnabled(PROMETHEUS_FLAG, opts);
}

function resolveEnabled(opts) {
  if (typeof opts.enabled === "function") return opts.enabled;
  if (opts.enabled !== undefined) return () => Boolean(opts.enabled);
  return () => isPrometheusEnabled(opts.flagOpts || {});
}

// ─── Label aman ──────────────────────────────────────────────────────────

export const MAX_LABEL_LEN = 64;
export const UNKNOWN_LABEL = "unknown";

function looksLikeCredential(v) {
  const lower = v.toLowerCase();
  if (lower.startsWith("sk-") || lower.startsWith("sk_") || lower.startsWith("bearer ")) {
    return true;
  }
  if (v.length < 24 || /[-_/.: ]/.test(v)) return false;
  if (!/^[A-Za-z0-9]+$/.test(v)) return false;
  return /[A-Z]/.test(v) && /[0-9]/.test(v);
}

/** Nilai label yang terbatas, tidak kosong, dan aman diekspos. */
export function labelValue(v) {
  const s = String(v ?? "").trim();
  if (!s || looksLikeCredential(s)) return UNKNOWN_LABEL;
  return s.length > MAX_LABEL_LEN ? s.slice(0, MAX_LABEL_LEN) : s;
}

export function statusLabel(status) {
  const n = Number(status);
  return Number.isFinite(n) && n > 0 ? String(Math.trunc(n)) : UNKNOWN_LABEL;
}

/** Id pendek stabil tak-terbalik dari id kunci (bukan kuncinya sendiri). */
export function keyRef(keyId) {
  const s = String(keyId ?? "").trim();
  if (!s) return UNKNOWN_LABEL;
  return createHash("sha256").update(s).digest("hex").slice(0, 8);
}

function escapeLabelValue(v) {
  return String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function escapeHelp(v) {
  return String(v).replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
}

function formatNumber(n) {
  if (Number.isNaN(n)) return "NaN";
  if (n === Infinity) return "+Inf";
  if (n === -Infinity) return "-Inf";
  return String(n);
}

// ─── Persentil latensi (tracing) ─────────────────────────────────────────

/** Persentil p (0..100) dari daftar durasi; metode nearest-rank. */
export function percentile(values, p) {
  const arr = (values || []).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1));
  return arr[idx];
}

export const LATENCY_BUCKETS = Object.freeze([0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120]);
export const TTFT_BUCKETS = Object.freeze([0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 15, 30]);
export const TOKEN_KINDS = Object.freeze(["prompt", "completion"]);
export const FALLBACK_REASONS = Object.freeze([
  "upstream_error", "no_connection", "unhealthy", "context_guard",
]);

const METRIC_DEFS = [
  ["yurrouter_requests_total", "counter",
    "Completed gateway requests by provider, model, endpoint and outcome.",
    ["provider", "model", "endpoint", "status"]],
  ["yurrouter_request_duration_seconds", "histogram",
    "End-to-end gateway request duration by provider and model.",
    ["provider", "model"], LATENCY_BUCKETS],
  ["yurrouter_time_to_first_token_seconds", "histogram",
    "Time from request start to the first streamed chunk; only observed for streaming turns.",
    ["provider", "model"], TTFT_BUCKETS],
  ["yurrouter_tokens_total", "counter",
    "Tokens billed through the gateway, split by kind.",
    ["provider", "model", "kind"]],
  ["yurrouter_cost_micros_total", "counter",
    "Estimated spend in micro-units of the billing currency, by provider and model.",
    ["provider", "model"]],
  ["yurrouter_fallbacks_total", "counter",
    "Requests that moved to another upstream connection or provider.",
    ["provider", "model", "reason"]],
  ["yurrouter_upstream_errors_total", "counter",
    "Upstream responses the gateway treated as errors.",
    ["provider", "model", "status"]],
  ["yurrouter_rate_limit_rejects_total", "counter",
    "Requests rejected by a rate limiter before reaching an upstream, by limiter scope.",
    ["scope", "key"]],
  ["yurrouter_rate_limit_queue_seconds", "histogram",
    "Time a request spent waiting for a free per-key concurrency slot.",
    ["scope"], [0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120]],
  ["yurrouter_guardrail_decisions_total", "counter",
    "Guardrail decisions by detector, action and direction.",
    ["detector", "action", "direction"]],
  ["yurrouter_guardrail_eval_seconds", "histogram",
    "Time spent scanning content against the guardrail detectors.",
    ["direction"], [0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.1, 1]],
];

/**
 * Registry metrik privat per instance (tidak ada registry global yang
 * disentuh selain singleton default di bawah).
 */
export function createMetricsRegistry(opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const startedAt = Number.isFinite(opts.startedAt) ? opts.startedAt : now();
  const maxSeries = Number.isFinite(opts.maxSeries) && opts.maxSeries > 0 ? opts.maxSeries : 10_000;
  const spanLimit = Number.isFinite(opts.spanLimit) && opts.spanLimit > 0 ? opts.spanLimit : 2000;
  const enabled = resolveEnabled(opts);

  const metrics = new Map(); // name -> { type, help, labelNames, buckets, series: Map }
  let seriesCount = 0;
  let droppedSeries = 0;
  const spans = [];

  function define(name, type, help, labelNames = [], buckets = null) {
    if (!metrics.has(name)) {
      metrics.set(name, { name, type, help, labelNames, buckets, series: new Map() });
    }
    return metrics.get(name);
  }
  for (const [name, type, help, labelNames, buckets] of METRIC_DEFS) {
    define(name, type, help, labelNames, buckets ? [...buckets] : null);
  }

  function seriesFor(metric, labels) {
    const values = metric.labelNames.map((n) => labelValue(labels?.[n]));
    const key = values.join("\x00");
    let s = metric.series.get(key);
    if (!s) {
      if (seriesCount >= maxSeries) {
        droppedSeries += 1;
        return null;
      }
      seriesCount += 1;
      s = metric.type === "histogram"
        ? { values, buckets: new Array(metric.buckets.length).fill(0), sum: 0, count: 0 }
        : { values, value: 0 };
      metric.series.set(key, s);
    }
    return s;
  }

  function incCounter(name, labels = {}, value = 1) {
    if (!enabled() || !Number.isFinite(value) || value === 0) return false;
    const metric = metrics.get(name);
    if (!metric || metric.type === "histogram") return false;
    const s = seriesFor(metric, labels);
    if (!s) return false;
    s.value += value;
    return true;
  }

  function setGauge(name, labels = {}, value) {
    if (!enabled() || !Number.isFinite(value)) return false;
    let metric = metrics.get(name);
    if (!metric) metric = define(name, "gauge", name, Object.keys(labels || {}));
    if (metric.type !== "gauge") return false;
    const s = seriesFor(metric, labels);
    if (!s) return false;
    s.value = value;
    return true;
  }

  function observeHistogram(name, labels = {}, value) {
    if (!enabled() || !Number.isFinite(value) || value < 0) return false;
    const metric = metrics.get(name);
    if (!metric || metric.type !== "histogram") return false;
    const s = seriesFor(metric, labels);
    if (!s) return false;
    metric.buckets.forEach((bound, i) => {
      if (value <= bound) s.buckets[i] += 1;
    });
    s.sum += value;
    s.count += 1;
    return true;
  }

  // ── Pencatatan tingkat router (cermin API observ 9RouterX) ──

  function recordRequest({ provider, model, endpoint, status } = {}) {
    return incCounter("yurrouter_requests_total", {
      provider, model, endpoint, status: statusLabel(status),
    });
  }

  function recordDuration({ provider, model, durationMs, seconds } = {}) {
    const value = Number.isFinite(seconds) ? seconds
      : Number.isFinite(durationMs) ? durationMs / 1000 : NaN;
    return observeHistogram("yurrouter_request_duration_seconds", { provider, model }, value);
  }

  function recordTTFT({ provider, model, ttftMs, millis } = {}) {
    const ms = Number.isFinite(ttftMs) ? ttftMs : millis;
    if (!Number.isFinite(ms) || ms <= 0) return false; // non-streaming: jangan catat
    return observeHistogram("yurrouter_time_to_first_token_seconds", { provider, model }, ms / 1000);
  }

  function addTokens({ provider, model, kind, tokens } = {}) {
    if (!TOKEN_KINDS.includes(kind) || !(tokens > 0)) return false;
    return incCounter("yurrouter_tokens_total", { provider, model, kind }, tokens);
  }

  function addCostMicros({ provider, model, micros } = {}) {
    if (!(micros > 0)) return false;
    return incCounter("yurrouter_cost_micros_total", { provider, model }, micros);
  }

  function incFallback({ provider, model, reason } = {}) {
    const r = FALLBACK_REASONS.includes(reason) ? reason : "upstream_error";
    return incCounter("yurrouter_fallbacks_total", { provider, model, reason: r });
  }

  function incUpstreamError({ provider, model, status } = {}) {
    return incCounter("yurrouter_upstream_errors_total", {
      provider, model, status: statusLabel(status),
    });
  }

  function incRateLimitReject({ scope, keyId } = {}) {
    return incCounter("yurrouter_rate_limit_rejects_total", {
      scope, key: keyRef(keyId),
    });
  }

  function observeRateLimitQueueWait({ scope = "api_key", seconds } = {}) {
    return observeHistogram("yurrouter_rate_limit_queue_seconds", { scope }, seconds);
  }

  function recordGuardrailDecision({ detector, action, direction, elapsedMs } = {}) {
    const ok = incCounter("yurrouter_guardrail_decisions_total", { detector, action, direction });
    if (Number.isFinite(elapsedMs)) {
      observeHistogram("yurrouter_guardrail_eval_seconds", { direction }, elapsedMs / 1000);
    }
    return ok;
  }

  /** Satu panggilan jalur selesai-request: request + durasi + TTFT + token + biaya. */
  function recordUsage(u = {}) {
    if (!enabled()) return false;
    recordRequest(u);
    recordDuration(u);
    recordTTFT(u);
    addTokens({ ...u, kind: "prompt", tokens: u.promptTokens });
    addTokens({ ...u, kind: "completion", tokens: u.completionTokens });
    addCostMicros({ ...u, micros: u.costMicros });
    recordSpan({
      provider: u.provider, model: u.model,
      status: statusLabel(u.status),
      durationMs: Number.isFinite(u.durationMs) ? u.durationMs
        : Number.isFinite(u.seconds) ? u.seconds * 1000 : null,
      ttftMs: u.ttftMs ?? u.millis ?? null,
    });
    return true;
  }

  // ── Span ring + persentil per provider/model ──

  function recordSpan(span = {}) {
    if (!enabled() || !Number.isFinite(span.durationMs)) return false;
    spans.push({
      provider: labelValue(span.provider),
      model: labelValue(span.model),
      status: String(span.status ?? UNKNOWN_LABEL),
      durationMs: span.durationMs,
      ttftMs: Number.isFinite(span.ttftMs) ? span.ttftMs : null,
      at: Number.isFinite(span.at) ? span.at : now(),
    });
    if (spans.length > spanLimit) spans.splice(0, spans.length - spanLimit);
    return true;
  }

  function recentSpans(n = 0) {
    if (n <= 0 || n >= spans.length) return [...spans];
    return spans.slice(spans.length - n);
  }

  function latencyByKey() {
    const buckets = new Map();
    for (const s of spans) {
      const key = `${s.provider}/${s.model}`;
      let b = buckets.get(key);
      if (!b) {
        b = { key, durations: [], errors: 0, lastAt: 0 };
        buckets.set(key, b);
      }
      b.durations.push(s.durationMs);
      if (s.status !== "200") b.errors += 1;
      if (s.at > b.lastAt) b.lastAt = s.at;
    }
    return [...buckets.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((b) => ({
        key: b.key,
        count: b.durations.length,
        p50Ms: percentile(b.durations, 50),
        p95Ms: percentile(b.durations, 95),
        p99Ms: percentile(b.durations, 99),
        errors: b.errors,
        lastAt: b.lastAt,
        uptimeSecs: uptimeSeconds(),
      }));
  }

  function uptimeSeconds(at = now()) {
    return Math.max(0, Math.floor((at - startedAt) / 1000));
  }

  // ── Render teks eksposisi Prometheus ──

  function labelString(metric, values, extra = null) {
    const parts = metric.labelNames.map(
      (n, i) => `${n}="${escapeLabelValue(values[i])}"`,
    );
    if (extra) parts.push(`${extra[0]}="${escapeLabelValue(extra[1])}"`);
    return parts.length ? `{${parts.join(",")}}` : "";
  }

  function render() {
    if (!enabled()) return "";
    const lines = [];
    const sorted = [...metrics.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const metric of sorted) {
      lines.push(`# HELP ${metric.name} ${escapeHelp(metric.help)}`);
      lines.push(`# TYPE ${metric.name} ${metric.type}`);
      const series = [...metric.series.values()]
        .sort((a, b) => a.values.join("\x00").localeCompare(b.values.join("\x00")));
      for (const s of series) {
        if (metric.type === "histogram") {
          metric.buckets.forEach((bound, i) => {
            lines.push(
              `${metric.name}_bucket${labelString(metric, s.values, ["le", formatNumber(bound)])} ${s.buckets[i]}`,
            );
          });
          lines.push(
            `${metric.name}_bucket${labelString(metric, s.values, ["le", "+Inf"])} ${s.count}`,
          );
          lines.push(`${metric.name}_sum${labelString(metric, s.values)} ${formatNumber(s.sum)}`);
          lines.push(`${metric.name}_count${labelString(metric, s.values)} ${s.count}`);
        } else {
          lines.push(`${metric.name}${labelString(metric, s.values)} ${formatNumber(s.value)}`);
        }
      }
    }
    lines.push("# HELP yurrouter_uptime_seconds Seconds since this metrics registry was created.");
    lines.push("# TYPE yurrouter_uptime_seconds gauge");
    lines.push(`yurrouter_uptime_seconds ${uptimeSeconds()}`);
    lines.push("# HELP yurrouter_process_start_time_seconds Start time of the process since unix epoch in seconds.");
    lines.push("# TYPE yurrouter_process_start_time_seconds gauge");
    lines.push(`yurrouter_process_start_time_seconds ${Math.floor(startedAt / 1000)}`);
    lines.push("# HELP yurrouter_metrics_dropped_series_total Series dropped because the cardinality cap was reached.");
    lines.push("# TYPE yurrouter_metrics_dropped_series_total counter");
    lines.push(`yurrouter_metrics_dropped_series_total ${droppedSeries}`);
    return `${lines.join("\n")}\n`;
  }

  function reset() {
    for (const metric of metrics.values()) metric.series.clear();
    seriesCount = 0;
    droppedSeries = 0;
    spans.length = 0;
  }

  return {
    define, incCounter, setGauge, observeHistogram,
    recordRequest, recordDuration, recordTTFT, addTokens, addCostMicros,
    incFallback, incUpstreamError, incRateLimitReject,
    observeRateLimitQueueWait, recordGuardrailDecision, recordUsage,
    recordSpan, recentSpans, latencyByKey, uptimeSeconds, render, reset,
    get startedAt() { return startedAt; },
    get seriesCount() { return seriesCount; },
    get droppedSeries() { return droppedSeries; },
  };
}

// ─── Uptime push (Uptime Kuma push-monitor) ──────────────────────────────

/**
 * Bangun URL push heartbeat: "<base>/up" atau "<base>/down" (+ ?msg=).
 * Status word yang sudah terlanjur ditempel operator di ujung URL dibuang
 * dulu supaya tidak dobel. Mengembalikan "" bila base kosong.
 */
export function buildUptimePushUrl(baseUrl, status = "up", msg = "") {
  let base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  const seg = base.slice(base.lastIndexOf("/") + 1);
  if (seg === "up" || seg === "down") base = base.slice(0, base.lastIndexOf("/"));
  if (!base) return "";
  const word = String(status || "up").trim() || "up";
  let target = `${base}/${word}`;
  if (msg) target += `?msg=${encodeURIComponent(String(msg))}`;
  return target;
}

/**
 * Kirim satu heartbeat. Fail-open: mengembalikan { ok, status?, error? },
 * tidak pernah melempar. Loop berkala TIDAK dimulai di sini — koordinator
 * yang menjadwalkan (flag prometheus harus menyala).
 */
export async function pushUptimeHeartbeat({ url, status = "up", msg = "", fetchImpl, timeoutMs = 10_000, flagOpts } = {}) {
  if (!isPrometheusEnabled(flagOpts || {})) return { ok: false, skipped: true, error: "disabled" };
  const target = buildUptimePushUrl(url, status, msg);
  if (!target) return { ok: false, error: "empty push URL" };
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== "function") return { ok: false, error: "no fetch available" };
  try {
    const res = await doFetch(target, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const code = res?.status ?? 0;
    return code >= 200 && code < 300
      ? { ok: true, status: code }
      : { ok: false, status: code, error: `push status ${code}` };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

// ─── Singleton default (digerbang flag) ──────────────────────────────────

export const defaultMetrics = createMetricsRegistry();

export function recordUsage(u) { return defaultMetrics.recordUsage(u); }
export function recordRequest(u) { return defaultMetrics.recordRequest(u); }
export function renderMetrics() { return defaultMetrics.render(); }
export function latencyByKey() { return defaultMetrics.latencyByKey(); }
export function uptimeSeconds() { return defaultMetrics.uptimeSeconds(); }
