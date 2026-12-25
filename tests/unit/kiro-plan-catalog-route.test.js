// Route-level acceptance for the Kiro per-plan live catalog:
//   GET /api/providers/[connectionId]/models  → resolveKiroModels → UI rows
// The route must expose upstream context/output/prompt-caching metadata and
// `?refresh=true` must bypass the resolver cache so a plan change is visible.
// Self-isolating: DATA_DIR points at a temp dir so seeding never touches ~/.yurrouter.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchOAuth: vi.fn() }));
vi.mock("../../src/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOAuth: mocks.fetchOAuth,
}));

const US_PROFILE = "arn:aws:codewhisperer:us-east-1:123456789012:profile/ROUTE";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const originalDataDir = process.env.DATA_DIR;
let GET;
let createProviderConnection;
let clearKiroModelCache;

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-kiro-plan-route-"));
  vi.resetModules();
  ({ GET } = await import("@/app/api/providers/[id]/models/route.js"));
  ({ createProviderConnection } = await import("@/models/index.js"));
  ({ clearKiroModelCache } = await import("open-sse/services/kiroModels.js"));
});

afterAll(() => {
  try {
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  } catch {
    // best effort
  }
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(() => {
  vi.clearAllMocks();
  clearKiroModelCache();
});

async function seedKiro(n) {
  return createProviderConnection({
    provider: "kiro",
    authType: "oauth",
    name: `kiro-plan-${n}-${Date.now()}`,
    accessToken: `at-route-${n}-${Date.now()}`,
    refreshToken: `rt-route-${n}-${Date.now()}`,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    testStatus: "active",
    providerSpecificData: {
      profileArn: US_PROFILE,
      authMethod: "builder-id",
    },
  });
}

async function getModels(connectionId, query = "") {
  const req = new Request(`http://localhost/api/providers/${connectionId}/models${query}`);
  return GET(req, { params: Promise.resolve({ id: connectionId }) });
}

describe("Kiro catalog route — live metadata and explicit refresh", () => {
  it("forwards live contextLength, outputTokenLimit and promptCaching without leaking tokens", async () => {
    mocks.fetchOAuth.mockResolvedValueOnce(jsonResponse({
      models: [
        {
          modelId: "claude-sonnet-5",
          modelName: "Sonnet 5",
          rateMultiplier: 1.5,
          description: "plan model",
          tokenLimits: { maxInputTokens: 1000000, maxOutputTokens: 65536 },
          promptCaching: {
            supportsPromptCaching: true,
            minimumTokensPerCacheCheckpoint: 1024,
            maximumCacheCheckpointsPerRequest: 4,
          },
        },
      ],
    }));
    const conn = await seedKiro("meta");
    const res = await getModels(conn.id);
    expect(res.status).toBe(200);

    const data = await res.json();
    const sonnet = data.models.find((m) => m.id === "claude-sonnet-5");
    expect(sonnet).toMatchObject({
      id: "claude-sonnet-5",
      name: "Kiro Sonnet 5 (1.5x credit)",
      upstreamModelId: "claude-sonnet-5",
      contextLength: 1000000,
      outputTokenLimit: 65536,
      rateMultiplier: 1.5,
      description: "plan model",
      promptCaching: {
        supportsPromptCaching: true,
        minimumTokensPerCacheCheckpoint: 1024,
        maximumCacheCheckpointsPerRequest: 4,
      },
    });
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain(conn.accessToken);
    expect(serialized).not.toContain(conn.refreshToken);
  });

  it("serves the cached plan catalog until ?refresh=true re-reads it", async () => {
    mocks.fetchOAuth
      .mockResolvedValueOnce(jsonResponse({
        models: [{ modelId: "plan-old", modelName: "Old Plan" }],
      }))
      .mockResolvedValueOnce(jsonResponse({
        models: [{ modelId: "plan-new", modelName: "New Plan" }],
      }));
    const conn = await seedKiro("refresh");

    const first = await (await getModels(conn.id)).json();
    expect(first.models.map((m) => m.id)).toContain("plan-old");
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);

    // Still inside the 5 minute TTL: no upstream call, old plan cached.
    const cached = await (await getModels(conn.id)).json();
    expect(cached.models.map((m) => m.id)).toContain("plan-old");
    expect(cached.models.map((m) => m.id)).not.toContain("plan-new");
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);

    const refreshed = await (await getModels(conn.id, "?refresh=true")).json();
    expect(refreshed.models.map((m) => m.id)).toContain("plan-new");
    expect(refreshed.models.map((m) => m.id)).not.toContain("plan-old");
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);

    // The refreshed catalog replaces the cache entry for subsequent calls.
    const after = await (await getModels(conn.id)).json();
    expect(after.models.map((m) => m.id)).toContain("plan-new");
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);
  });
});
