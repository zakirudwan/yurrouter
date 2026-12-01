// FreeLLMAPI monthly-snapshot client (YurRouter Fase 4).
//
// Fetches the public monthly catalog snapshot, verifies its Ed25519
// signature against the pinned public key, and validates its shape before
// anything in it touches the database.
//
// Trust model (plan v3.4):
// - The snapshot is signed by FreeLLMAPI (MIT repo tashfeenahmed/freellmapi,
//   server/src/services/catalog-sync.ts). The pinned key below is copied
//   verbatim from that file — it is a PUBLIC key, safe to ship.
// - A snapshot whose signature does not verify is DISCARDED whole. A
//   tampered or truncated download can never seed the catalog.
// - The monthly tier needs no auth and no payment ($19/yr buys the live
//   feed, which this router deliberately does not use).
// - Freshness: the snapshot is generated ~monthly; a model joins it up to
//   30 days after it joins the live feed. The router records the snapshot
//   version + generatedAt on every apply so staleness is visible.
// - The live per-provider /v1/models refresh (updater.js) is the fast path
//   for new/retired models; the snapshot is the seed + the quota/context
//   metadata /v1/models does NOT carry.

import crypto from "node:crypto";

export const SNAPSHOT_URL = "https://api.freellmapi.co/v1/latest";
export const SNAPSHOT_FETCH_TIMEOUT_MS = 30_000;

// Pinned Ed25519 public key for the FreeLLMAPI catalog, copied verbatim
// from freellmapi/server/src/services/catalog-sync.ts (PINNED_CATALOG_PUBKEY).
// The private half never left the catalog host; a CATALOG_PUBKEY-style env
// override is intentionally NOT offered here — rotating the trust anchor
// must be a code change, not a stray env var.
export const FREELLMAPI_CATALOG_PUBKEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAq9yv4+3EeyMHKsfVYBhkcz1lYgIXSUeHNnN6tNgYX3k=
-----END PUBLIC KEY-----`;

export function verifySnapshotSignature(bytes, signatureB64, pubkeyPem = FREELLMAPI_CATALOG_PUBKEY_PEM) {
  if (!bytes || !signatureB64) return false;
  try {
    const key = crypto.createPublicKey({ key: pubkeyPem, format: "pem" });
    return crypto.verify(null, Buffer.from(bytes), key, Buffer.from(String(signatureB64), "base64"));
  } catch {
    return false;
  }
}

function fail(message) {
  throw new Error(`[free-pool snapshot] ${message}`);
}

/**
 * Validate the parsed snapshot shape. Returns a normalized summary.
 * Rejects anything that is not a monthly/live catalog with a models array.
 */
export function parseSnapshot(json) {
  if (!json || typeof json !== "object" || Array.isArray(json)) fail("not an object");
  if (json.tier !== "monthly" && json.tier !== "live") fail(`unexpected tier ${JSON.stringify(json.tier)}`);
  if (typeof json.version !== "string" || !json.version) fail("missing version");
  if (!Array.isArray(json.models)) fail("models is not an array");
  for (const m of json.models) {
    if (!m || typeof m !== "object") fail("model entry is not an object");
    if (typeof m.platform !== "string" || !m.platform) fail("model entry without platform");
    if (typeof m.modelId !== "string" || !m.modelId) fail("model entry without modelId");
  }
  return {
    version: json.version,
    generatedAt: typeof json.generatedAt === "string" ? json.generatedAt : null,
    tier: json.tier,
    models: json.models,
    counts: json.counts && typeof json.counts === "object" ? json.counts : null,
  };
}

/**
 * Download the monthly snapshot and verify it. Returns the parsed snapshot.
 * Throws on network failure, bad status, missing signature, bad signature,
 * or bad shape — the caller must treat any throw as "keep the old catalog".
 */
export async function fetchVerifiedSnapshot({ fetchImpl = globalThis.fetch, url = SNAPSHOT_URL, timeoutMs = SNAPSHOT_FETCH_TIMEOUT_MS } = {}) {
  const res = await fetchImpl(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) fail(`HTTP ${res.status} from ${url}`);
  const signature = res.headers?.get?.("x-catalog-signature") || null;
  if (!signature) fail("missing x-catalog-signature header");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!verifySnapshotSignature(bytes, signature)) {
    fail("signature verification failed — snapshot discarded");
  }
  let json;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("snapshot is not valid JSON");
  }
  return parseSnapshot(json);
}

/** Verify a seed file's entries checksum (see scripts/freellmapi-seed.mjs). */
export function verifySeedChecksum(seed) {
  if (!seed || typeof seed !== "object" || !Array.isArray(seed.entries)) return false;
  const want = seed.meta?.sha256;
  if (typeof want !== "string" || !want) return false;
  const actual = crypto.createHash("sha256").update(JSON.stringify(seed.entries)).digest("hex");
  return actual === want;
}

// ─── Snapshot → seed conversion (shared by the build-time script and the
// runtime snapshot refresh — single source of truth, lives here so the
// standalone server can use it without scripts/) ───────────────────────────

// FreeLLMAPI platform id -> YurRouter provider id (renamed platforms only;
// every other platform maps to the provider with the same id).
export const PLATFORM_TO_PROVIDER = {
  google: "gemini",
  cloudflare: "cloudflare-ai",
  kilo: "kilo-gateway",
  airforce: "api-airforce",
  zhipu: "zai",
  ovh: "ovhcloud",
};

// Power 1-10 derived from FreeLLMAPI's cross-provider size tier. Provisional
// (same status as the Fase 3 `yur` labels): the Fase 6 capability scan
// verifies it live, the owner can correct it from the dashboard.
const POWER_BY_SIZE = { Frontier: 8, Large: 6, Medium: 4, Small: 3 };

// Allow-list: the ONLY snapshot fields that may reach the seed file.
// Anything else in a snapshot entry (notably any endpoint/auth-shaped
// field) is dropped by construction.
const ENTRY_FIELDS = [
  "platform", "modelId", "displayName", "intelligenceRank", "speedRank",
  "sizeLabel", "limits", "monthlyTokenBudget", "contextWindow",
  "supportsVision", "supportsTools",
];

function asLimit(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export function snapshotEntryToSeedEntry(entry, providerInfo) {
  const limits = entry?.limits && typeof entry.limits === "object" ? entry.limits : {};
  const modelId = typeof entry?.modelId === "string" ? entry.modelId.trim() : "";
  const sizeLabel = typeof entry?.sizeLabel === "string" ? entry.sizeLabel : null;
  const power = POWER_BY_SIZE[sizeLabel] ?? null;
  return {
    provider: providerInfo.provider,
    modelId,
    displayName: typeof entry?.displayName === "string" && entry.displayName.trim()
      ? entry.displayName.trim()
      : modelId,
    sizeLabel,
    intelligenceRank: Number.isFinite(Number(entry?.intelligenceRank)) ? Number(entry.intelligenceRank) : null,
    speedRank: Number.isFinite(Number(entry?.speedRank)) ? Number(entry.speedRank) : null,
    limits: {
      rpm: asLimit(limits.rpm),
      rpd: asLimit(limits.rpd),
      tpm: asLimit(limits.tpm),
      tpd: asLimit(limits.tpd),
    },
    monthlyTokenBudget: typeof entry?.monthlyTokenBudget === "string" ? entry.monthlyTokenBudget : null,
    contextWindow: asLimit(entry?.contextWindow),
    supportsVision: entry?.supportsVision === true,
    supportsTools: entry?.supportsTools === true,
    power,
    powerSource: power === null ? null : "freellmapi-size",
    // Routable = the router can actually send this model id upstream:
    // either the provider passes arbitrary ids through, or the id is in
    // the provider's static registry list. Non-routable entries are still
    // catalogued (dashboard-visible) but never enter the pool.
    routable: providerInfo.routable(modelId),
  };
}

export function convertSnapshot(snapshot, providerIndex) {
  const entries = [];
  const skipped = [];
  const seen = new Set();
  const models = Array.isArray(snapshot?.models) ? snapshot.models : [];
  for (const raw of models) {
    // Allow-list copy first: unknown fields never leave this loop.
    const entry = {};
    for (const field of ENTRY_FIELDS) entry[field] = raw?.[field];
    const platform = typeof entry.platform === "string" ? entry.platform : "";
    const provider = PLATFORM_TO_PROVIDER[platform] || platform;
    const info = providerIndex.get(provider);
    if (!info) {
      skipped.push({ platform, modelId: entry.modelId || null, reason: "no-yurrouter-provider" });
      continue;
    }
    if (typeof entry.modelId !== "string" || !entry.modelId.trim()) {
      skipped.push({ platform, modelId: null, reason: "missing-model-id" });
      continue;
    }
    const key = `${provider}/${entry.modelId.trim()}`;
    if (seen.has(key)) {
      skipped.push({ platform, modelId: entry.modelId, reason: "duplicate" });
      continue;
    }
    seen.add(key);
    entries.push(snapshotEntryToSeedEntry(entry, info));
  }
  entries.sort((a, b) =>
    (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0) ||
    (a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0));
  return { entries, skipped };
}

/** Provider id -> { provider, routable(modelId) }, from the live registry. */
export async function buildProviderIndex() {
  const [{ default: registry }, { PROVIDER_MODELS }] = await Promise.all([
    import("open-sse/providers/registry/index.js"),
    import("open-sse/config/providerModels.js"),
  ]);
  const index = new Map();
  for (const provider of registry) {
    const alias = provider.alias || provider.id;
    const staticIds = new Set((PROVIDER_MODELS[alias] || []).map((m) => m.id));
    const passthrough = provider.passthroughModels === true;
    index.set(provider.id, {
      provider: provider.id,
      routable: (modelId) => passthrough || staticIds.has(modelId),
    });
  }
  return index;
}
