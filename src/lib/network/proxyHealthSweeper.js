// Proxy pool health sweeper (9RouterX commit 204e6d5d, adapted to
// YurRouter's single-URL proxyPools rows). Default OFF via env.
// See docs/proxy-health-sweeper-spec.md.

import { fetch as undiciFetch } from "undici";
import { testProxyUrl as defaultTestProxyUrl } from "@/lib/network/proxyTest";
import { getProxyPools, updateProxyPool } from "@/lib/db/repos/proxyPoolsRepo.js";
import { maskRelaySecret, sanitizeRelayError } from "open-sse/utils/proxyShared.js";

export const ENV_ENABLED = "PROXY_HEALTH_SWEEPER";
export const ENV_INTERVAL = "PROXY_HEALTH_INTERVAL";
export const ENV_THRESHOLD = "PROXY_HEALTH_THRESHOLD";

export const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;
export const DEFAULT_THRESHOLD = 3;
// Node's setInterval clamps delays above 2^31-1 ms to 1 ms; reject those
// (and sub-millisecond intervals) as invalid instead of spinning.
export const MAX_TIMER_MS = 2_147_483_647;
export const PROBE_WORKERS = 8;
export const PROBE_TIMEOUT_MS = 12_000;
export const PRIMARY_PROBE_URL = "https://www.google.com/generate_204";
export const SECONDARY_PROBE_URL = "https://cloudflare.com/cdn-cgi/trace";

const RELAY_TYPES = new Set(["vercel", "cloudflare", "deno", "netlify"]);
const RELAY_TARGET = "https://httpbin.org";
const RELAY_PATH = "/get";

function envBool(value) {
  switch (String(value ?? "").trim().toLowerCase()) {
    case "1":
    case "true":
    case "yes":
    case "on":
      return true;
    default:
      return false;
  }
}

// Go time.ParseDuration subset: compound tokens like "30m", "1h30m",
// "90s", "500ms", "1.5h". Invalid/non-positive returns null.
export function parseDurationMs(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const units = {
    ns: 1e-6,
    us: 1e-3,
    µs: 1e-3,
    μs: 1e-3,
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
  };
  const re = /(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/gy;
  let total = 0;
  let consumed = 0;
  let match;
  while ((match = re.exec(raw)) !== null) {
    consumed = re.lastIndex;
    total += Number(match[1]) * units[match[2]];
  }
  if (consumed === 0 || consumed !== raw.length) return null;
  if (!Number.isFinite(total) || total <= 0) return null;
  const ms = Math.floor(total);
  if (ms < 1 || ms > MAX_TIMER_MS) return null;
  return ms;
}

function parseThreshold(value) {
  const raw = String(value ?? "").trim();
  if (!/^[+-]?\d+$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return n;
}

export function configFromEnv(env = process.env) {
  const intervalMs = parseDurationMs(env?.[ENV_INTERVAL]);
  const threshold = parseThreshold(env?.[ENV_THRESHOLD]);
  return {
    enabled: envBool(env?.[ENV_ENABLED]),
    intervalMs: intervalMs ?? DEFAULT_INTERVAL_MS,
    threshold: threshold ?? DEFAULT_THRESHOLD,
  };
}

export function isRelayPoolType(type) {
  return RELAY_TYPES.has(String(type || ""));
}

function normalizeFailures(pool) {
  const n = Number(pool?.healthFailures);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

async function probeRelay(pool, { fetchImpl = undiciFetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const relayUrl = String(pool?.proxyUrl || "").trim();
  if (!relayUrl) {
    return { ok: false, status: 400, error: "Proxy URL is required" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let endpoint = relayUrl;
    let secret = "";
    try {
      const u = new URL(relayUrl);
      secret = u.searchParams.get("relay_secret") || "";
      u.searchParams.delete("relay_secret");
      endpoint = u.toString();
    } catch {
      // URL invalid dibiarkan;
    }
    if (!/^https?:\/\//i.test(endpoint)) {
      return { ok: false, status: 400, error: "Invalid relay URL" };
    }
    const res = await fetchImpl(endpoint, {
      method: "GET",
      headers: {
        "x-relay-target": RELAY_TARGET,
        "x-relay-path": RELAY_PATH,
        ...(secret ? { "x-relay-secret": secret } : {}),
      },
      signal: controller.signal,
      redirect: "error",
    });
    await res.body?.cancel?.().catch(() => {});
    if (res.ok) {
      return { ok: true, status: res.status };
    }
    return {
      ok: false,
      status: res.status,
      error: `Proxy test failed with status ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err?.name === "AbortError" ? "Relay test timed out" : sanitizeRelayError(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

// Probe one pool: relay pools use the relay test protocol, standard pools use
// the same testProxyUrl as the dashboard test route with GET + dual targets.
export async function probePool(pool, deps = {}) {
  const proxyUrl = String(pool?.proxyUrl || "").trim();
  if (!proxyUrl) {
    return { ok: false, status: 400, error: "Proxy URL is required" };
  }
  if (isRelayPoolType(pool?.type)) {
    return probeRelay({ ...pool, proxyUrl }, deps);
  }
  const testProxyUrl = deps.testProxyUrl || defaultTestProxyUrl;
  const timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS;
  const first = await testProxyUrl({
    proxyUrl,
    testUrl: PRIMARY_PROBE_URL,
    timeoutMs,
    localCaller: false,
    method: "GET",
  });
  if (first?.ok) {
    return { ok: true, status: first.status };
  }
  const second = await testProxyUrl({
    proxyUrl,
    testUrl: SECONDARY_PROBE_URL,
    timeoutMs,
    localCaller: false,
    method: "GET",
  });
  if (second?.ok) {
    return { ok: true, status: second.status };
  }
  const error =
    first?.error ||
    second?.error ||
    `Proxy test failed with status ${second?.status ?? first?.status ?? 500}`;
  return {
    ok: false,
    status: second?.status ?? first?.status ?? 500,
    error: maskRelaySecret(error),
  };
}

// Pure state transition for one pool. Returns null when no write is needed.
export function planPoolUpdate(pool, result, { threshold = DEFAULT_THRESHOLD, now = new Date().toISOString() } = {}) {
  const limit = Number.isInteger(threshold) && threshold >= 1 ? threshold : DEFAULT_THRESHOLD;
  const prevFailures = normalizeFailures(pool);
  if (result?.ok) {
    if (pool?.testStatus === "active" && pool?.lastError == null && prevFailures === 0) {
      return null;
    }
    return {
      testStatus: "active",
      lastTestedAt: now,
      lastError: null,
      healthFailures: 0,
    };
  }
  const nextFailures = prevFailures + 1;
  const disable = nextFailures >= limit;
  const error = maskRelaySecret(
    result?.error || `Proxy test failed with status ${result?.status ?? 500}`
  );
  return {
    testStatus: "error",
    lastTestedAt: now,
    lastError: error,
    healthFailures: nextFailures,
    ...(disable ? { isActive: false } : {}),
  };
}

const defaultRepo = {
  list: () => getProxyPools(),
  update: (id, patch) => updateProxyPool(id, patch),
};

function defaultLog(message) {
  console.log(`[proxy-health] ${message}`);
}

export function selectEligiblePools(pools) {
  if (!Array.isArray(pools)) return [];
  return pools.filter(
    (pool) =>
      pool &&
      typeof pool.id === "string" &&
      pool.id.length > 0 &&
      pool.isActive === true &&
      pool.autoHealth !== false &&
      typeof pool.proxyUrl === "string" &&
      pool.proxyUrl.trim() !== ""
  );
}

// Fields that determine whether a probe result is still valid for the row.
// If any changed while the probe was in flight, the write is skipped.
const SNAPSHOT_FIELDS = [
  "proxyUrl",
  "type",
  "isActive",
  "autoHealth",
  "testStatus",
  "lastError",
  "healthFailures",
];

function samePoolSnapshot(before, after) {
  if (!before || !after) return false;
  return SNAPSHOT_FIELDS.every((key) => (before[key] ?? null) === (after[key] ?? null));
}

// Run one sweep. Fail-open: errors are logged (counts/pool id only) and never
// throw out of the timer tick.
export async function sweepProxyPools({
  repo = defaultRepo,
  probe = probePool,
  threshold = DEFAULT_THRESHOLD,
  now = () => new Date().toISOString(),
  logf = defaultLog,
} = {}) {
  const stats = { pools: 0, probed: 0, updated: 0, disabled: 0 };
  let pools;
  try {
    pools = await repo.list();
  } catch {
    logf("proxy health sweep: list pools failed");
    return stats;
  }
  const eligible = selectEligiblePools(pools);
  if (eligible.length === 0) return stats;
  stats.pools = eligible.length;
  stats.probed = eligible.length;

  const results = new Array(eligible.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= eligible.length) return;
      const pool = eligible[index];
      try {
        results[index] = await probe(pool);
      } catch (err) {
        results[index] = { ok: false, status: 500, error: sanitizeRelayError(err) };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PROBE_WORKERS, eligible.length) }, () => worker())
  );

  // Re-read the rows right before writing: probes can take up to 12s each, so
  // an operator may have edited/re-enabled/opted out a pool meanwhile. Skip a
  // stale snapshot instead of overwriting the newer row.
  let currentPools;
  try {
    currentPools = await repo.list();
  } catch {
    logf("proxy health sweep: list pools failed");
    return stats;
  }
  const currentById = new Map();
  if (Array.isArray(currentPools)) {
    for (const pool of currentPools) {
      if (pool && typeof pool.id === "string") currentById.set(pool.id, pool);
    }
  }

  const stamp = typeof now === "function" ? now() : now;
  for (let i = 0; i < eligible.length; i++) {
    const pool = eligible[i];
    const current = currentById.get(pool.id);
    if (!samePoolSnapshot(pool, current)) continue;
    const patch = planPoolUpdate(current, results[i], { threshold, now: stamp });
    if (!patch) continue;
    try {
      const updated = await repo.update(pool.id, patch);
      if (updated === null) continue;
      stats.updated += 1;
      if (patch.isActive === false) stats.disabled += 1;
    } catch {
      logf(`proxy health sweep: update pool ${pool.id} failed`);
    }
  }
  logf(
    `proxy health sweep: pools=${stats.pools} probed=${stats.probed} updated=${stats.updated} disabled=${stats.disabled}`
  );
  return stats;
}

let sweeperTimer = null;
let sweeperConfig = null;
let sweepInFlight = false;

export function isProxyHealthSweeperRunning() {
  return sweeperTimer !== null;
}

export function stopProxyHealthSweeper() {
  if (sweeperTimer) clearInterval(sweeperTimer);
  sweeperTimer = null;
  sweeperConfig = null;
}

// Disabled config starts nothing, probes nothing, and writes nothing.
// First sweep waits one full interval (like upstream).
export function startProxyHealthSweeper({
  env = process.env,
  repo = defaultRepo,
  probe = probePool,
  logf = defaultLog,
} = {}) {
  const cfg = configFromEnv(env);
  if (!cfg.enabled) {
    if (sweeperTimer) stopProxyHealthSweeper();
    return null;
  }
  if (sweeperTimer && sweeperConfig) {
    return { ...sweeperConfig };
  }
  const activeConfig = { enabled: true, intervalMs: cfg.intervalMs, threshold: cfg.threshold };
  const tick = () => {
    if (sweepInFlight) return;
    sweepInFlight = true;
    sweepProxyPools({ repo, probe, threshold: cfg.threshold, logf })
      .catch(() => logf("proxy health sweep failed"))
      .finally(() => {
        sweepInFlight = false;
      });
  };
  sweeperTimer = setInterval(tick, cfg.intervalMs);
  sweeperTimer.unref?.();
  sweeperConfig = activeConfig;
  logf(
    `proxy health sweeper enabled: interval=${cfg.intervalMs}ms threshold=${cfg.threshold}`
  );
  return { ...activeConfig };
}
