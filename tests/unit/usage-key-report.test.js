import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import { GET as keys } from "@/app/api/usage/keys/route";
import { GET as stats } from "@/app/api/usage/stats/route";
import { trackPendingRequest } from "@/lib/db/repos/usageRepo.js";

const fullHash = (v) => createHash("sha256").update(String(v)).digest("hex");
const hash16 = (v) => fullHash(v).slice(0, 16);

const RAW = {
  a: "secret-key-one",
  b: "secret-key-two",
  c: "unused",
  d: "secret-key-disabled",
  e: "secret-key-legacy",
  deleted: "secret-key-deleted",
};

const db = new DatabaseSync(":memory:");
afterAll(() => db.close());

vi.mock("@/lib/usageDb", () => import("@/lib/db/repos/usageRepo.js"));
vi.mock("@/lib/db/driver.js", () => ({
  getAdapter: () => ({ all: (sql, params = []) => db.prepare(sql).all(...params) }),
}));
vi.mock("@/lib/db/repos/connectionsRepo.js", () => ({ getProviderConnections: () => [] }));
vi.mock("@/lib/db/repos/nodesRepo.js", () => ({ getProviderNodes: () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeys: () => db.prepare(
    "SELECT id, name, createdAt FROM apiKeys ORDER BY createdAt ASC"
  ).all().map((row) => ({ ...row, key: null })),
  getApiKeyUsageTargets: () => db.prepare(
    "SELECT id, name, createdAt, key, keyHash FROM apiKeys ORDER BY createdAt ASC, id ASC"
  ).all().map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    keyHashPrefix: row.keyHash
      ? row.keyHash.slice(0, 16)
      : row.key.startsWith("hash:")
        ? row.key.slice(5).slice(0, 16)
        : hash16(row.key),
  })),
}));

db.exec(`
  CREATE TABLE apiKeys(id TEXT, name TEXT, key TEXT, keyHash TEXT,
    createdAt TEXT, isActive INTEGER);
  CREATE TABLE usageHistory(id INTEGER PRIMARY KEY, apiKey TEXT, timestamp TEXT,
    model TEXT, provider TEXT, connectionId TEXT, endpoint TEXT,
    promptTokens INTEGER, completionTokens INTEGER, cost REAL,
    tokens TEXT, status TEXT);
`);
const insKey = db.prepare("INSERT INTO apiKeys VALUES (?, ?, ?, ?, ?, ?)");
insKey.run("a", "Team", `hash:${fullHash(RAW.a)}`, fullHash(RAW.a), "1", 1);
insKey.run("b", "Team", `hash:${fullHash(RAW.b)}`, fullHash(RAW.b), "2", 1);
insKey.run("c", "Idle", `hash:${fullHash(RAW.c)}`, fullHash(RAW.c), "3", 1);
insKey.run("d", "Disabled", `hash:${fullHash(RAW.d)}`, fullHash(RAW.d), "4", 0);
insKey.run("e", "Legacy", RAW.e, null, "5", 1);

const now = new Date().toISOString();
const insert = db.prepare(`INSERT INTO usageHistory VALUES
  (NULL, ?, ?, ?, 'provider', 'conn', '/chat', 10, 2, 0.25,
   '{"prompt_tokens":10,"completion_tokens":2}', 'ok')`);
insert.run(hash16(RAW.a), now, "first");
insert.run(hash16(RAW.a), now, "second");
insert.run(hash16(RAW.a), "2000-01-01T00:00:00.000Z", "old");
insert.run(hash16(RAW.b), now, "other");
insert.run(hash16(RAW.d), now, "disabled");
insert.run(hash16(RAW.e), now, "legacy");
insert.run(hash16(RAW.deleted), now, "deleted");
insert.run(null, now, "local");

const request = (query) => new Request("http://localhost/?" + query);

it("aggregates across models and keeps unused, disabled, same-name and legacy keys distinct", async () => {
  const data = await (await keys(request(""))).json();
  expect(data.period).toBe("7d");
  expect(data.keys).toEqual([
    { keyId: "a", keyName: "Team", requests: 2, promptTokens: 20, completionTokens: 4, cost: 0.5, lastUsed: now },
    expect.objectContaining({ keyId: "b", keyName: "Team", requests: 1 }),
    expect.objectContaining({ keyId: "c", keyName: "Idle", requests: 0, promptTokens: 0, completionTokens: 0, cost: 0, lastUsed: null }),
    expect.objectContaining({ keyId: "d", keyName: "Disabled", requests: 1 }),
    expect.objectContaining({ keyId: "e", keyName: "Legacy", requests: 1 }),
  ]);
  // Deleted key and keyless traffic are not configured keys.
  expect(data.keys.map((k) => k.keyId)).not.toContain("deleted");
  const body = JSON.stringify(data);
  for (const raw of Object.values(RAW)) {
    expect(body).not.toContain(raw);
    expect(body).not.toContain(hash16(raw));
  }
});

it.each(["today", "24h", "7d", "30d", "60d", "all"])("scopes summary and stats for %s", async (period) => {
  const req = request("keyId=a&period=" + period);
  const summary = await (await keys(req)).json();
  const data = await (await stats(req)).json();
  expect(summary.keys).toHaveLength(1);
  expect(data.totalRequests).toBe(period === "all" ? 3 : 2);
  expect(data.totalCost).toBe(summary.keys[0].cost);
  expect(data.last10Minutes.reduce((n, row) => n + row.requests, 0)).toBe(2);
  expect(data.recentRequests.length).toBeGreaterThan(0);
  expect(Object.values(data.byApiKey).every(
    (entry) => entry.keyName === "Team" && entry.apiKeyMasked === null
  )).toBe(true);
  const body = JSON.stringify(data);
  for (const raw of Object.values(RAW)) {
    expect(body).not.toContain(raw);
    expect(body).not.toContain(hash16(raw));
    expect(body).not.toContain(fullHash(raw));
  }
  expect(body).not.toMatch(/other|disabled|legacy|deleted|local/);
});

it("preserves unfiltered dashboard totals", async () => {
  const data = await (await stats(request("period=24h"))).json();
  // a x2, b, disabled, legacy, deleted, local (old row excluded)
  expect(data.totalRequests).toBe(7);
});

it("drops global pending/error signals when filtered and keeps them globally", async () => {
  trackPendingRequest("gpt-x", "openai", "conn1", true);
  global._lastErrorProvider.provider = "openai";
  global._lastErrorProvider.ts = Date.now();
  try {
    const filtered = await (await stats(request("keyId=a&period=24h"))).json();
    expect(filtered.pending).toEqual({ byAccount: {}, byModel: {} });
    expect(filtered.activeRequests).toEqual([]);
    expect(filtered.errorProvider).toBe("");

    const globalStats = await (await stats(request("period=24h"))).json();
    expect(globalStats.pending.byModel["gpt-x (openai)"]).toBe(1);
    expect(globalStats.activeRequests).toHaveLength(1);
    expect(globalStats.errorProvider).toBe("openai");
  } finally {
    trackPendingRequest("gpt-x", "openai", "conn1", false);
    global._lastErrorProvider.provider = "";
    global._lastErrorProvider.ts = 0;
  }
});

it.each([
  ["keyId=", 400, "Invalid keyId"],
  ["keyId=%20", 400, "Invalid keyId"],
  ["keyId=a&keyId=b", 400, "Invalid keyId"],
  ["period=invalid", 400, "Invalid period"],
  ["period=invalid&keyId=", 400, "Invalid period"],
  ["keyId=missing", 404, "Unknown keyId"],
])("rejects %s with %i", async (query, status, error) => {
  for (const handler of [keys, stats]) {
    const res = await handler(request(query));
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(error);
  }
});
