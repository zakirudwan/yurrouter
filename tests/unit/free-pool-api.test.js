/**
 * Free-pool dashboard API — Fase 4 (YurRouter).
 * Exercises the real Next route handlers (catalog CRUD, quota view, sync
 * status) against a throwaway DATA_DIR. The login middleware is NOT in
 * scope here (upstream proxy.js guards all /api/* except /v1/* the same
 * way); these tests prove the handlers themselves.
 */

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yur-free-pool-api-"));
process.env.DATA_DIR = TMP;

let catalogRoute;
let quotaRoute;
let syncRoute;

beforeAll(async () => {
  catalogRoute = await import("../../src/app/api/free-pool/catalog/route.js");
  quotaRoute = await import("../../src/app/api/free-pool/quota/route.js");
  syncRoute = await import("../../src/app/api/free-pool/sync/route.js");
  // Seed the catalog through the real service (bundled seed file).
  const { ensureFreePool } = await import("../../open-sse/services/freePool/service.js");
  await ensureFreePool();
});

function req(url, init = {}) {
  return new Request(url, init);
}

describe("GET /api/free-pool/catalog", () => {
  it("lists the seeded catalog", async () => {
    const res = await catalogRoute.GET(req("http://localhost/api/free-pool/catalog"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.total).toBeGreaterThan(100);
    expect(json.byStatus.active).toBeGreaterThan(100);
    expect(json.entries[0]).toHaveProperty("provider");
    expect(json.entries[0]).toHaveProperty("modelId");
  });

  it("filters by provider", async () => {
    const res = await catalogRoute.GET(req("http://localhost/api/free-pool/catalog?provider=aihorde"));
    const json = await res.json();
    expect(json.total).toBe(31);
    expect(json.entries.every((e) => e.provider === "aihorde")).toBe(true);
  });
});

describe("POST /api/free-pool/catalog (owner CRUD)", () => {
  it("adds a manual entry and stores the override", async () => {
    const res = await catalogRoute.POST(req("http://localhost/api/free-pool/catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "testprov", modelId: "test-model-1", displayName: "Test 1", rpmLimit: 5 }),
    }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.source).toBe("manual");
    expect(json.status).toBe("active");
    expect(json.rpmLimit).toBe(5);
    expect(json.overrideJson).toMatchObject({ rpmLimit: 5 });
  });

  it("edits limits and keeps them as overrides", async () => {
    const res = await catalogRoute.POST(req("http://localhost/api/free-pool/catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "testprov", modelId: "test-model-1", rpmLimit: 7 }),
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.rpmLimit).toBe(7);
    expect(json.overrideJson.rpmLimit).toBe(7);
  });

  it("rejects missing provider/modelId", async () => {
    const res = await catalogRoute.POST(req("http://localhost/api/free-pool/catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "x" }),
    }));
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/free-pool/catalog (tombstone)", () => {
  it("deletes and tombstones so the feed cannot resurrect it", async () => {
    const res = await catalogRoute.DELETE(req("http://localhost/api/free-pool/catalog?provider=testprov&modelId=test-model-1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deleted).toBe(true);
    expect(json.tombstoned).toBe(true);
    const list = await catalogRoute.GET(req("http://localhost/api/free-pool/catalog?provider=testprov"));
    expect((await list.json()).total).toBe(0);
  });
});

describe("POST /api/free-pool/sync (live /v1/models refresh)", () => {
  it("refreshes aihorde from its real /v1/models (no paid feed)", async () => {
    const { createProviderConnection } = await import("../../src/lib/db/repos/connectionsRepo.js");
    await createProviderConnection({
      provider: "aihorde", authType: "api_key", name: "AI Horde (live-sync test)",
      data: { apiKey: "0000000000" }, priority: 1, isActive: true,
    });
    const res = await syncRoute.POST(req("http://localhost/api/free-pool/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "live" }),
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBeGreaterThanOrEqual(1); // ok is a COUNT of providers
    expect(json.providers).toBeGreaterThanOrEqual(1);
    const horde = (json.results || []).find((p) => p.provider === "aihorde");
    expect(horde).toBeTruthy();
    expect(horde.ok).toBe(true);
    expect(horde.liveIds).toBeGreaterThan(0);
  }, 60_000);
});

describe("GET /api/free-pool/quota + sync", () => {
  it("quota view lists entries with unknown limits as null", async () => {
    const res = await quotaRoute.GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.total).toBeGreaterThan(100);
    const unknown = json.rows.find((r) => r.limits.rpm === null);
    expect(unknown).toBeTruthy();
    expect(json.rows.every((r) => typeof r.exhausted === "boolean")).toBe(true);
  });

  it("sync status reports the seed + counts", async () => {
    const res = await syncRoute.GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.entries).toBeGreaterThan(100);
    expect(json.byStatus.active).toBeGreaterThan(100);
    expect(json.seed.snapshotVersion).toBeTruthy();
  });
});
