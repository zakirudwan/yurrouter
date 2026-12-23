/**
 * Kilo Gateway keyless (adapted from 9RouterX 15e441d + 77bf0e5, MIT).
 *
 * Probe live 23 Des 2026:
 * - GET https://api.kilo.ai/api/gateway/models (tanpa auth) -> 200, 478 model,
 *   15 dengan isFree:true.
 * - POST /chat/completions tanpa Authorization -> 200.
 * - POST /chat/completions dengan Authorization: Bearer public -> 401
 *   INVALID_TOKEN (jadi header auth wajib TIDAK dikirim saat keyless).
 *
 * Run: cd tests && npx vitest run unit/kilo-gateway-noauth.test.js
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  updateProviderConnection: vi.fn(),
  getSettings: mocks.getSettings,
  getProxyPools: mocks.getProxyPools,
  validateApiKey: vi.fn(),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(),
}));

vi.mock("@/sse/services/antigravityQuota.js", () => ({
  getAntigravityQuotaCache: vi.fn(() => new Map()),
  getAntigravityModelQuota: vi.fn(() => null),
}));

const LIVE_FREE_IDS = [
  "kilo-auto/free",
  "upstage/solar-mini-4-5-free",
  "prime-intellect/intellect-4:free",
  "~recursive/flint-latest:free",
  "recursive/flint-v1.1:free",
  "scaledown/toolcall:free",
  "liquid/lfm-3-1.7b:free",
  "particle-ai/particle-1:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "nvidia/nemotron-3.5-lightning:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "openrouter/free",
  "reflection/beam-contributor",
  "stealth/glyph-cluster",
];

const DISCONTINUED_IDS = [
  "nvidia/nemotron-3-super-120b-a12b:free",
  "kwaipilot/kat-coder-pro-v2.5:free",
];

let store = [];

beforeEach(() => {
  vi.clearAllMocks();
  store = [];
  // Meniru filter repo asli: provider + isActive bila diminta.
  mocks.getProviderConnections.mockImplementation(async (filter = {}) =>
    store.filter(
      (c) =>
        (!filter.provider || c.provider === filter.provider) &&
        (filter.isActive === undefined || (c.isActive !== false) === filter.isActive)
    )
  );
  mocks.getSettings.mockResolvedValue({});
  mocks.getProxyPools.mockResolvedValue([]);
  mocks.resolveConnectionProxyConfig.mockResolvedValue({
    connectionProxyEnabled: false,
    connectionProxyUrl: "",
    connectionNoProxy: "",
    proxyPoolId: null,
    vercelRelayUrl: "",
    strictProxy: false,
  });
});

describe("registry kilo-gateway keyless", () => {
  it("kategori free + noAuth dan terdaftar di FREE_PROVIDERS", async () => {
    const registry = (await import("../../open-sse/providers/registry/kilo-gateway.js")).default;
    expect(registry.category).toBe("free");
    expect(registry.noAuth).toBe(true);
    expect(registry.optionalAuth).toBe(true);
    expect(registry.transport.noAuth).toBe(true);
    expect(registry.transport.auth).toMatchObject({ header: "Authorization", scheme: "bearer", optional: true });
    expect(registry.display.notice.apiKeyUrl).toBe("https://kilo.ai/dashboard?tab=apiKeys");

    const { FREE_PROVIDERS, resolveProviderId } = await import("@/shared/constants/providers");
    expect(FREE_PROVIDERS["kilo-gateway"]).toBeTruthy();
    expect(FREE_PROVIDERS["kilo-gateway"].noAuth).toBe(true);
    expect(FREE_PROVIDERS["kilo-gateway"].optionalAuth).toBe(true);
    expect(resolveProviderId("kgw")).toBe("kilo-gateway");
  });

  it("katalog free persis snapshot live 15 model, tanpa model discontinued", async () => {
    const registry = (await import("../../open-sse/providers/registry/kilo-gateway.js")).default;
    const ids = registry.models.map((m) => m.id);
    expect(ids).toEqual(LIVE_FREE_IDS);
    for (const stale of DISCONTINUED_IDS) expect(ids).not.toContain(stale);
    for (const m of registry.models) {
      expect(m.name).toBeTruthy();
      expect(m.contextLength).toBeGreaterThan(0);
    }
  });
});

describe("integrasi free no-auth", () => {
  it("freeNoAuth & selectableModels memunculkan kilo-gateway tanpa koneksi", async () => {
    const { listFreeNoAuthLlmProviders, freeNoAuthLlmProviderIds } = await import("@/lib/yur/freeNoAuth.js");
    const providers = listFreeNoAuthLlmProviders({ allConnections: [] });
    const kilo = providers.find((p) => p.id === "kilo-gateway");
    expect(kilo).toBeTruthy();
    expect(kilo.alias).toBe("kgw");
    expect(kilo.models.map((m) => m.id)).toEqual(LIVE_FREE_IDS);
    expect(freeNoAuthLlmProviderIds({ allConnections: [] }).has("kilo-gateway")).toBe(true);

    const { buildModelGroups, collectModelValues, NO_AUTH_PROVIDER_IDS } =
      await import("@/shared/utils/selectableModels.js");
    expect(NO_AUTH_PROVIDER_IDS).toContain("kilo-gateway");
    const groups = buildModelGroups({ connections: [] });
    expect(groups["kilo-gateway"]?.alias).toBe("kgw");
    expect(collectModelValues(groups)).toContain("kgw/kilo-auto/free");
    expect(collectModelValues(groups)).toContain("kgw/openrouter/free");
  });

  it("getProviderCredentials membuat koneksi virtual noauth untuk kilo-gateway", async () => {
    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    const creds = await getProviderCredentials("kgw", null, "kilo-auto/free");
    expect(creds).toMatchObject({
      id: "noauth",
      connectionName: "Public",
      isActive: true,
      accessToken: "public",
    });
  });

  it("API key user aktif menang atas koneksi virtual dan dikirim sebagai Bearer", async () => {
    store = [{
      id: "conn-kilo",
      provider: "kilo-gateway",
      isActive: true,
      authType: "apikey",
      apiKey: "sk-kilo-user",
      name: "Kilo Paid",
    }];
    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    const creds = await getProviderCredentials("kgw", null, "kilo-auto/free");
    expect(creds).toMatchObject({ connectionId: "conn-kilo", apiKey: "sk-kilo-user" });
    expect(creds.accessToken).toBeUndefined();

    const { getExecutor } = await import("../../open-sse/executors/index.js");
    const headers = getExecutor("kilo-gateway").buildHeaders(creds, true);
    expect(headers.Authorization).toBe("Bearer sk-kilo-user");
  });

  it("campuran koneksi nonaktif + aktif tetap memakai API key user aktif", async () => {
    store = [
      { id: "conn-off", provider: "kilo-gateway", isActive: false, apiKey: "sk-off" },
      { id: "conn-on", provider: "kilo-gateway", isActive: true, apiKey: "sk-on" },
    ];
    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    const creds = await getProviderCredentials("kilo-gateway", null, "kilo-auto/free");
    expect(creds.connectionId).toBe("conn-on");
    expect(creds.apiKey).toBe("sk-on");
  });

  it("semua koneksi user nonaktif -> tidak ada fallback virtual (null)", async () => {
    store = [
      { id: "conn-off", provider: "kilo-gateway", isActive: false, apiKey: "sk-off" },
    ];
    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    expect(await getProviderCredentials("kilo-gateway", null, "kilo-auto/free")).toBeNull();
  });

  it("UI detail provider menampilkan proxy keyless DAN kartu Connections/Add API Key untuk optionalAuth", () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const page = readFileSync(path.join(repoRoot, "src/app/(dashboard)/dashboard/providers/[id]/page.js"), "utf8");
    expect(page).toContain("const isOptionalAuth = isFreeNoAuth && FREE_PROVIDERS[providerId]?.optionalAuth === true;");
    expect(page).toContain("{isFreeNoAuth && <NoAuthProxyCard providerId={providerId} />}");
    expect(page).toContain("{(!isFreeNoAuth || isOptionalAuth) && (");
    expect(page).toContain("const isOAuth = (!!OAUTH_PROVIDERS[providerId] || !!FREE_PROVIDERS[providerId] || authModes.includes(\"oauth\"))");
    expect(page).toContain("&& !(isOptionalAuth && !authModes.includes(\"oauth\"));");
    expect(page).toContain("providerInfo.notice?.apiKeyUrl ? \"Get API Key\" : \"Sign up / Learn more\"");
    const validate = readFileSync(path.join(repoRoot, "src/app/api/providers/validate/route.js"), "utf8");
    expect(validate).toContain("if (cfg.noAuth && !(apiKey && AI_PROVIDERS[provider]?.optionalAuth)) {");
  });
});

describe("executor tidak mengirim Authorization saat keyless", () => {
  it("credentials virtual public -> tanpa header Authorization", async () => {
    const { getExecutor } = await import("../../open-sse/executors/index.js");
    const executor = getExecutor("kilo-gateway");
    const headers = executor.buildHeaders({ accessToken: "public" }, true);
    expect(headers.Authorization).toBeUndefined();
    expect(headers["Content-Type"]).toBe("application/json");
    expect(executor.noAuth).toBe(true);
    expect(executor.config.baseUrl).toBe("https://api.kilo.ai/api/gateway/chat/completions");
  });

  it("kredensial asli (apiKey) tetap dikirim untuk tier berbayar", async () => {
    const { getExecutor } = await import("../../open-sse/executors/index.js");
    const executor = getExecutor("kilo-gateway");
    const headers = executor.buildHeaders({ apiKey: "sk-kilo-test" }, true);
    expect(headers.Authorization).toBe("Bearer sk-kilo-test");
  });

  it("provider keyless lain tidak berubah (opencode tetap seperti sebelumnya)", async () => {
    const { getExecutor } = await import("../../open-sse/executors/index.js");
    const headers = getExecutor("opencode").buildHeaders({ accessToken: "public" }, true);
    expect(headers.Authorization).toBe("Bearer public");
  });

  it("native executorPlan paritas: virtual public tanpa Authorization, apiKey asli tetap Bearer", async (ctx) => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const triple = process.platform === "linux"
      ? `linux-${process.arch}-gnu`
      : `${process.platform}-${process.arch}`;
    const localBinary = path.join(repoRoot, "rust/yur-native", `yur-native.${triple}.node`);
    // Di CI addon yur-native selalu dibangun sebelum test job (ci.yml), jadi
    // addon hilang = kegagalan, bukan skip diam-diam. Lokal boleh skip eksplisit.
    if (!existsSync(localBinary)) {
      if (process.env.CI) throw new Error(`addon native tidak ditemukan: ${localBinary}`);
      ctx.skip();
      return;
    }
    const require = createRequire(import.meta.url);
    const addon = require(localBinary);
    if (typeof addon.executorPlan !== "function") {
      if (process.env.CI) throw new Error("addon native tidak menyediakan executorPlan");
      ctx.skip();
      return;
    }
    const registry = (await import("../../open-sse/providers/registry/kilo-gateway.js")).default;
    const plan = (credentials) => JSON.parse(addon.executorPlan(JSON.stringify({
      provider: "kilo-gateway",
      model: "kilo-auto/free",
      stream: true,
      urlIndex: 0,
      config: { format: "openai", ...registry.transport },
      credentials,
      body: { model: "kilo-auto/free", messages: [{ role: "user", content: "hi" }] },
      capabilities: { maxOutput: null, longDecode: false },
      entropy: {
        uuids: [
          "00000000-0000-4000-8000-000000000001",
          "00000000-0000-4000-8000-000000000002",
          "00000000-0000-4000-8000-000000000003",
          "00000000-0000-4000-8000-000000000004",
        ],
        nowMs: 1,
        timezoneOffsetMinutes: 0,
        host: {
          platform: "linux", arch: "x64", hostname: "h",
          appVersion: "1", nodeVersion: "v",
        },
        projectId: "p",
      },
    })));
    const keylessPlan = plan({ accessToken: "public" });
    expect(keylessPlan.result.headers.Authorization).toBeUndefined();
    expect(keylessPlan.result.headers["Content-Type"]).toBe("application/json");
    const withKey = plan({ apiKey: "sk-kilo-test" });
    expect(withKey.result.headers.Authorization).toBe("Bearer sk-kilo-test");
  });
});

describe("route /api/providers/kilo/free-models", () => {
  it("mengembalikan hanya model isFree dengan contextLength ternormalisasi", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "kilo-auto/free", name: "Auto Free", isFree: true, context_length: 256000 },
          { id: "paid/model", name: "Paid", isFree: false, context_length: 128000 },
        ],
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { GET } = await import("../../src/app/api/providers/kilo/free-models/route.js");
      const res = await GET();
      const data = await res.json();
      expect(data.models).toEqual([
        {
          id: "kilo-auto/free",
          name: "Auto Free",
          isFree: true,
          context_length: 256000,
          contextLength: 256000,
        },
      ]);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.kilo.ai/api/gateway/models");
      expect(init.headers.Authorization).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
