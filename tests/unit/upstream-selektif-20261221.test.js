// Batch upstream selektif 21 Des 2026 — 4 slice adopsi:
// 1) 9router-go: placeholder password tersimpan tidak membuka remote.
// 2) OmniRoute: semantic-cache hormati no-store/no-cache.
// 3) 9RouterX: proxy-pool exclusion per turn.
// 4) 9router-go: expiry invalid fail-closed.
// Perilaku lewat public interface; mock hanya boundary (DB settings/
// koneksi/pool, cookie/MFA, limiter). Skill TDD: vertical RED->GREEN.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: {},
  connections: [],
  pools: [],
  updates: [],
  cookieSets: [],
  pendingSets: [],
  mfaEnabled: false,
  failRecords: 0,
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => state.settings,
  updateSettings: async (patch) => {
    state.updates.push(patch);
    state.settings = { ...state.settings, ...patch };
    return state.settings;
  },
  getProviderConnections: async (filter = {}) => state.connections.filter(
    (c) => (!filter.provider || c.provider === filter.provider)
      && (filter.isActive === undefined || (c.isActive !== false) === filter.isActive),
  ),
  getProviderConnectionById: async (id) => state.connections.find((c) => c.id === id) || null,
  updateProviderConnection: async () => {},
  getProxyPools: async () => state.pools.filter((p) => p.isActive === true),
  validateApiKey: async () => false,
}));
vi.mock("@/models", () => ({
  getProxyPoolById: async (id) => state.pools.find((p) => p.id === id) || null,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  setDashboardAuthCookie: async () => { state.cookieSets.push(1); },
  createMfaPendingToken: async () => "pending-token",
  revokeAllDashboardSessions: async () => {},
}));
vi.mock("@/lib/auth/mfaSession", () => ({
  setMfaPendingCookie: () => { state.pendingSets.push(1); },
}));
vi.mock("@/lib/auth/mfaState", () => ({ isMfaEnabled: async () => state.mfaEnabled }));
vi.mock("@/lib/auth/loginLimiter", () => ({
  checkLock: () => ({ locked: false }),
  recordFail: () => { state.failRecords += 1; return { remainingBeforeLock: 4 }; },
  recordSuccess: () => {},
  getClientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/yur/securityLog.js", () => ({ recordSecurityEvent: () => {} }));
// Predikat SSO setia implementasi asli (boundary IdP berat).
vi.mock("@/lib/auth/oidc", () => {
  const isOidcConfigured = (s) => !!((s?.oidcIssuerUrl || "").trim()
    && (s?.oidcClientId || "").trim() && (s?.oidcClientSecret || "").trim());
  return {
    isOidcConfigured,
    isOidcSsoOnlyMode: (s) => {
      const authMode = s?.authMode;
      if (authMode !== "sso" && authMode !== "saml" && authMode !== "oidc") return false;
      const ssoType = s.ssoType || (authMode === "saml" ? "saml" : "oidc");
      return ssoType === "oidc" && isOidcConfigured(s);
    },
    validateOidcSettingsPatch: () => null,
  };
});
vi.mock("@/lib/auth/saml.js", () => ({
  isSamlConfigured: (s) => !!(s?.samlEntryPoint && s?.samlCert),
}));

const savedEnv = { ...process.env };
beforeEach(() => {
  process.env.NODE_ENV = "development"; // isLocalRequest asli: host loopback = lokal
  state.settings = { requireLogin: true };
  state.connections = [];
  state.pools = [];
  state.updates = [];
  state.cookieSets = [];
  state.pendingSets = [];
  state.mfaEnabled = false;
  state.failRecords = 0;
  delete process.env.INITIAL_PASSWORD;
});
afterEach(() => {
  for (const k of ["INITIAL_PASSWORD", "NODE_ENV"]) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

// ─── Slice 1: placeholder tersimpan tidak membuka remote ─────────────
describe("slice1 login: hash placeholder tersimpan ditolak remote", () => {
  async function login(password, host = "dashboard.example.com") {
    const { POST } = await import("../../src/app/api/auth/login/route.js");
    return POST(new Request(`http://${host}/api/auth/login`, {
      method: "POST",
      headers: { host, "content-type": "application/json" },
      body: JSON.stringify({ password }),
    }));
  }
  async function hashOf(pw) {
    const bcrypt = (await import("bcryptjs")).default;
    return bcrypt.hashSync(pw, 4);
  }

  it.each(["123456", "CHANGEME", "change-me"])(
    "hash tersimpan %j + password benar remote -> 403 mustChangePassword tanpa cookie/pending",
    async (pw) => {
      state.settings = { requireLogin: true, password: await hashOf(pw) };
      state.mfaEnabled = true; // MFA bukan bypass
      const res = await login(pw);
      expect(res.status).toBe(403);
      expect((await res.json()).mustChangePassword).toBe(true);
      expect(state.cookieSets).toEqual([]);
      expect(state.pendingSets).toEqual([]);
    },
  );

  it("hash ' 123456 ' (spasi) remote tetap terblokir", async () => {
    state.settings = { requireLogin: true, password: await hashOf(" 123456 ") };
    const res = await login(" 123456 ");
    expect(res.status).toBe(403);
    expect(state.cookieSets).toEqual([]);
  });

  it("placeholder tersimpan dari lokal tetap boleh + cookie", async () => {
    state.settings = { requireLogin: true, password: await hashOf("123456") };
    const res = await login("123456", "localhost:20129");
    expect(res.status).toBe(200);
    expect(state.cookieSets).toHaveLength(1);
  });

  it("hash password kuat remote -> 200 (preservasi)", async () => {
    state.settings = { requireLogin: true, password: await hashOf("Kuat-Sekali-2026!x") };
    const res = await login("Kuat-Sekali-2026!x");
    expect(res.status).toBe(200);
    expect(state.cookieSets).toHaveLength(1);
  });

  it("hash kuat + password salah -> 401 + recordFail (lockout utuh)", async () => {
    state.settings = { requireLogin: true, password: await hashOf("Kuat-Sekali-2026!x") };
    const res = await login("salah-total");
    expect(res.status).toBe(401);
    expect(state.failRecords).toBe(1);
    expect(state.cookieSets).toEqual([]);
  });

  it("placeholder tanpa hash remote tetap 403 (batch lalu utuh)", async () => {
    process.env.INITIAL_PASSWORD = "CHANGEME";
    const res = await login("CHANGEME");
    expect(res.status).toBe(403);
    expect(state.cookieSets).toEqual([]);
  });

  it("SSO-disabled tidak berubah: password placeholder tetap 403 SSO, bukan mustChange", async () => {
    state.settings = {
      requireLogin: true, password: await hashOf("123456"),
      authMode: "oidc", oidcIssuerUrl: "https://idp.example.com",
      oidcClientId: "cid", oidcClientSecret: "secret",
    };
    const res = await login("123456");
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toContain("OIDC");
    expect(body.mustChangePassword).toBeUndefined();
  });
});

describe("slice1 settings: newPassword placeholder ditolak sebelum hash/simpan", () => {
  async function patch(body, host = "localhost:20129") {
    const { PATCH } = await import("../../src/app/api/settings/route.js");
    return PATCH(new Request(`http://${host}/api/settings`, {
      method: "PATCH",
      headers: { host, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  it.each(["123456", " CHANGEME ", "change-me"])(
    "newPassword %j -> 400, nol updateSettings",
    async (pw) => {
      const res = await patch({ newPassword: pw });
      expect(res.status).toBe(400);
      expect(state.updates).toEqual([]);
    },
  );

  it("newPassword kuat -> 200 tersimpan sebagai hash (preservasi)", async () => {
    const res = await patch({ newPassword: "Kuat-Sekali-2026!x" });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].password).toMatch(/^\$2[aby]\$/);
    expect(state.updates[0].newPassword).toBeUndefined();
  });
});

// ─── Slice 2: cache hormati no-store/no-cache ────────────────────────
describe("slice2 responseCache directives: parse token header", () => {
  it("token case-insensitive + koma + parameter; substring tidak memicu", async () => {
    const { requestCacheDirectives, responseCacheStoreBlocked } = await import(
      "../../src/lib/yur/responseCache.js"
    );
    expect(requestCacheDirectives({ "Cache-Control": "No-Store, max-age=0" }))
      .toEqual({ noStore: true, noCache: true });
    expect(requestCacheDirectives({ "cache-control": "private, no-cache=field" }))
      .toEqual({ noStore: false, noCache: true });
    expect(requestCacheDirectives({ "cache-control": "x-no-store, x-no-cache" }))
      .toEqual({ noStore: false, noCache: false });
    expect(requestCacheDirectives({ pragma: "No-Cache" }))
      .toEqual({ noStore: false, noCache: true });
    expect(requestCacheDirectives(new Headers({ "x-yurrouter-no-cache": "true" })))
      .toEqual({ noStore: false, noCache: true });
    expect(requestCacheDirectives([["X-YurRouter-Cache-No-Store", " TRUE "]]))
      .toEqual({ noStore: true, noCache: true });
    expect(requestCacheDirectives({ "x-yurrouter-no-cache": "false" }))
      .toEqual({ noStore: false, noCache: false });
    // Malformed diabaikan, tidak meledak.
    expect(requestCacheDirectives({ "cache-control": 42, pragma: { x: 1 } }))
      .toEqual({ noStore: false, noCache: false });
    expect(requestCacheDirectives(null)).toEqual({ noStore: false, noCache: false });

    expect(responseCacheStoreBlocked({ "cache-control": "private, max-age=60" })).toBe(true);
    expect(responseCacheStoreBlocked({ "cache-control": "no-store" })).toBe(true);
    expect(responseCacheStoreBlocked({ "set-cookie": "sid=abc" })).toBe(true);
    expect(responseCacheStoreBlocked({ vary: "Accept-Encoding, *" })).toBe(true);
    expect(responseCacheStoreBlocked({ vary: "Accept-Encoding" })).toBe(false);
    expect(responseCacheStoreBlocked({ "cache-control": "public, max-age=60" })).toBe(false);
    expect(responseCacheStoreBlocked(null)).toBe(false);
  });
});

describe("slice2 pipeline cache: no-store/no-cache request + response", () => {
  const bodyOf = () => ({
    model: "combo-a", temperature: 0,
    messages: [{ role: "user", content: "hai" }],
  });
  const comboStrategies = { "combo-a": { pipeline: { cache: true } } };

  async function makePipeline() {
    const { createChatPipeline } = await import("../../src/lib/yur/chatPipeline.js");
    const { createResponseCache } = await import("../../src/lib/yur/responseCache.js");
    const cache = createResponseCache({ enabled: true });
    const pipeline = createChatPipeline({ flags: { responseCache: true }, cache });
    return { pipeline, cache };
  }

  // Satu request penuh; dispatch palsu menghitung panggilan.
  async function run(pipeline, calls, { headers = null, responseHeaders = {}, content = "halo" } = {}) {
    const body = bodyOf();
    const ctx = pipeline.begin({
      body, comboName: "combo-a", comboStrategies, apiKey: "sk-1", headers,
    });
    expect(ctx).not.toBeNull();
    if (ctx.cacheHit) {
      return { ctx, fromCache: true, response: ctx.cachedResponse() };
    }
    calls.count += 1;
    const response = new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
      { status: 200, headers: { "Content-Type": "application/json", ...responseHeaders } },
    );
    const final = await ctx.finish(response);
    return { ctx, fromCache: false, response: final };
  }

  it("request no-store: skip lookup DAN store", async () => {
    const { pipeline } = await makePipeline();
    const calls = { count: 0 };
    await run(pipeline, calls, { headers: { "cache-control": "no-store" } });
    expect(calls.count).toBe(1);
    // Tidak tersimpan: request normal berikutnya tetap dispatch.
    const second = await run(pipeline, calls);
    expect(second.fromCache).toBe(false);
    expect(calls.count).toBe(2);
    // Sekarang tersimpan: hit, dan hit bawa Cache-Control private,no-store.
    const third = await run(pipeline, calls);
    expect(third.fromCache).toBe(true);
    expect(calls.count).toBe(2);
    expect(third.response.headers.get("cache-control")).toBe("private, no-store");
    // no-store di atas entri ada: tetap dispatch, bukan hit.
    const fourth = await run(pipeline, calls, { headers: { "cache-control": "no-store" } });
    expect(fourth.fromCache).toBe(false);
    expect(calls.count).toBe(3);
  });

  it("request no-cache (Cache-Control/Pragma/alias): skip lookup, store boleh", async () => {
    for (const headers of [
      { "cache-control": "no-cache" },
      { pragma: "no-cache" },
      { "x-yurrouter-no-cache": "true" },
    ]) {
      const { pipeline } = await makePipeline();
      const calls = { count: 0 };
      await run(pipeline, calls, { content: "lama" });
      const fresh = await run(pipeline, calls, { headers, content: "baru" });
      expect(fresh.fromCache).toBe(false);
      expect(calls.count).toBe(2);
      const hit = await run(pipeline, calls);
      expect(hit.fromCache).toBe(true);
      expect(await hit.response.text()).toContain("baru");
    }
  });

  it("alias x-yurrouter-cache-no-store:true = no-store penuh", async () => {
    const { pipeline } = await makePipeline();
    const calls = { count: 0 };
    await run(pipeline, calls, { headers: { "x-yurrouter-cache-no-store": "true" } });
    const second = await run(pipeline, calls);
    expect(second.fromCache).toBe(false);
    expect(calls.count).toBe(2);
  });

  it.each([
    ["Cache-Control no-store", { "cache-control": "no-store" }],
    ["Cache-Control private", { "cache-control": "private" }],
    ["Set-Cookie", { "set-cookie": "sid=abc; Path=/" }],
    ["Vary *", { vary: "*" }],
  ])("response %s: jangan store", async (_label, responseHeaders) => {
    const { pipeline } = await makePipeline();
    const calls = { count: 0 };
    await run(pipeline, calls, { responseHeaders });
    const second = await run(pipeline, calls);
    expect(second.fromCache).toBe(false);
    expect(calls.count).toBe(2);
  });

  it("response Vary lain + public: tetap store (preservasi)", async () => {
    const { pipeline } = await makePipeline();
    const calls = { count: 0 };
    await run(pipeline, calls, {
      responseHeaders: { vary: "Accept-Encoding", "cache-control": "public, max-age=60" },
    });
    const second = await run(pipeline, calls);
    expect(second.fromCache).toBe(true);
    expect(calls.count).toBe(1);
  });

  it("finish no-store tidak memaksa baca body (needBody)", async () => {
    const { pipeline } = await makePipeline();
    const body = bodyOf();
    const ctx = pipeline.begin({
      body, comboName: "combo-a", comboStrategies, apiKey: "sk-1",
      headers: { "cache-control": "no-store" },
    });
    let clones = 0;
    const fakeResponse = {
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      clone() { clones += 1; return { text: async () => "{}" }; },
    };
    const out = await ctx.finish(fakeResponse);
    expect(out).toBe(fakeResponse);
    expect(clones).toBe(0);
  });
});

// ─── Slice 3: proxy-pool exclusion per turn ──────────────────────────
describe("slice3 pickProxyPoolId: exclude filter sebelum cursor", () => {
  it("round-robin hanya dari kandidat tersisa", async () => {
    const { pickProxyPoolId } = await import("../../src/lib/network/connectionProxy.js");
    const pools = ["a", "b", "c"];
    expect(pickProxyPoolId(pools, "round-robin", "prov-excl-1", new Set(["a"]))).toBe("b");
    expect(pickProxyPoolId(pools, "round-robin", "prov-excl-1", new Set(["a"]))).toBe("c");
    expect(pickProxyPoolId(pools, "round-robin", "prov-excl-1", ["a", "c"])).toBe("b");
  });

  it("semua exclude -> null dan cursor tidak bergerak", async () => {
    const { pickProxyPoolId } = await import("../../src/lib/network/connectionProxy.js");
    const pools = ["a", "b", "c"];
    expect(pickProxyPoolId(pools, "round-robin", "prov-excl-2")).toBe("a");
    expect(pickProxyPoolId(pools, "round-robin", "prov-excl-2", new Set(pools))).toBeNull();
    // Cursor hanya maju sekali (a->b), bukan dua kali (a->c).
    expect(pickProxyPoolId(pools, "round-robin", "prov-excl-2")).toBe("b");
  });

  it("random satu kandidat tersisa deterministik; none hormati exclude", async () => {
    const { pickProxyPoolId } = await import("../../src/lib/network/connectionProxy.js");
    for (let i = 0; i < 5; i++) {
      expect(pickProxyPoolId(["a", "b"], "random", "prov-excl-3", new Set(["a"]))).toBe("b");
    }
    expect(pickProxyPoolId(["a", "b"], "none", "prov-excl-3", new Set(["a"]))).toBe("b");
  });

  it("tanpa argumen exclude perilaku lama identik", async () => {
    const { pickProxyPoolId } = await import("../../src/lib/network/connectionProxy.js");
    expect(pickProxyPoolId([], "round-robin", "prov-excl-4")).toBeNull();
    expect(pickProxyPoolId(["only"], "round-robin", "prov-excl-4")).toBe("only");
    expect(pickProxyPoolId(["a", "b"], "none", "prov-excl-4")).toBe("a");
    expect(pickProxyPoolId(["a", "b"], "round-robin", "prov-excl-5")).toBe("a");
    expect(pickProxyPoolId(["a", "b"], "round-robin", "prov-excl-5")).toBe("b");
    expect(pickProxyPoolId(["a", "b"], "round-robin", "prov-excl-5")).toBe("a");
  });
});

describe("slice3 getProviderCredentials: excludeProxyPoolIds kedua call-site rotasi", () => {
  const pool = (id, extra = {}) => ({
    id, proxyUrl: `http://proxy-${id}.example.com:8080`, isActive: true, ...extra,
  });

  it("no-auth rotasi: pool ter-exclude tidak dipilih lagi", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { opencode: { rotateStrategy: "round-robin" } } };
    state.pools = [pool("p1"), pool("p2")];
    const creds = await getProviderCredentials("opencode", null, "m1", {
      excludeProxyPoolIds: new Set(["p1"]),
    });
    expect(creds.providerSpecificData.connectionProxyPoolId).toBe("p2");
    expect(creds.providerSpecificData.connectionProxyPoolRotated).toBe(true);
  });

  it("no-auth rotasi habis non-strict: direct (strict false)", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { opencode: { rotateStrategy: "round-robin" } } };
    state.pools = [pool("p1"), pool("p2")];
    const creds = await getProviderCredentials("opencode", null, "m1", {
      excludeProxyPoolIds: new Set(["p1", "p2"]),
    });
    expect(creds.providerSpecificData.connectionProxyPoolId).toBeNull();
    expect(creds.providerSpecificData.strictProxy).toBe(false);
    expect(creds.providerSpecificData.connectionProxyUrl).toBe("");
  });

  it("no-auth rotasi habis strict terlibat: strictProxy + intended pool strict terakhir", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { opencode: { rotateStrategy: "round-robin" } } };
    state.pools = [pool("p1"), pool("p2", { strictProxy: true })];
    const creds = await getProviderCredentials("opencode", null, "m1", {
      excludeProxyPoolIds: new Set(["p1", "p2"]),
    });
    // proxyFetch menolak: strict + intended (connectionProxyPoolId)
    // tapi tidak ada URL ter-resolve — bukan direct diam-diam.
    expect(creds.providerSpecificData.strictProxy).toBe(true);
    expect(creds.providerSpecificData.connectionProxyPoolId).toBe("p2");
    expect(creds.providerSpecificData.connectionProxyUrl).toBe("");
    expect(creds.providerSpecificData.connectionProxyEnabled).toBe(false);
  });

  it("keyed provider-level rotasi: exclude diteruskan", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { openai: { rotateStrategy: "round-robin" } } };
    state.pools = [pool("p1"), pool("p2")];
    state.connections = [{
      id: "c1", provider: "openai", isActive: true, apiKey: "sk-x",
      providerSpecificData: {},
    }];
    const creds = await getProviderCredentials("openai", null, "gpt-x", {
      excludeProxyPoolIds: new Set(["p1"]),
    });
    expect(creds.providerSpecificData.connectionProxyPoolId).toBe("p2");
    expect(creds.providerSpecificData.connectionProxyPoolRotated).toBe(true);
  });

  it("keyed rotasi habis strict: strictProxy + intended, bukan direct", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { openai: { rotateStrategy: "random" } } };
    state.pools = [pool("p1", { strictProxy: true })];
    state.connections = [{
      id: "c1", provider: "openai", isActive: true, apiKey: "sk-x",
      providerSpecificData: {},
    }];
    const creds = await getProviderCredentials("openai", null, "gpt-x", {
      excludeProxyPoolIds: new Set(["p1"]),
    });
    expect(creds.providerSpecificData.strictProxy).toBe(true);
    expect(creds.providerSpecificData.connectionProxyPoolId).toBe("p1");
    expect(creds.providerSpecificData.connectionProxyUrl).toBe("");
  });

  it("binding per-koneksi proxyPoolId TIDAK di-exclude", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { openai: { rotateStrategy: "round-robin" } } };
    state.pools = [pool("p1"), pool("p2")];
    state.connections = [{
      id: "c1", provider: "openai", isActive: true, apiKey: "sk-x",
      providerSpecificData: { proxyPoolId: "p1" },
    }];
    const creds = await getProviderCredentials("openai", null, "gpt-x", {
      excludeProxyPoolIds: new Set(["p1", "p2"]),
    });
    expect(creds.providerSpecificData.connectionProxyPoolId).toBe("p1");
    expect(creds.providerSpecificData.connectionProxyUrl).toContain("proxy-p1");
    expect(creds.providerSpecificData.connectionProxyPoolRotated).toBe(false);
  });

  it("single proxyPoolId provider (tanpa rotasi) TIDAK di-exclude", async () => {
    const { getProviderCredentials } = await import("../../src/sse/services/auth.js");
    state.settings = { providerStrategies: { openai: { proxyPoolId: "p1" } } };
    state.pools = [pool("p1"), pool("p2")];
    state.connections = [{
      id: "c1", provider: "openai", isActive: true, apiKey: "sk-x",
      providerSpecificData: {},
    }];
    const creds = await getProviderCredentials("openai", null, "gpt-x", {
      excludeProxyPoolIds: new Set(["p1"]),
    });
    expect(creds.providerSpecificData.connectionProxyPoolId).toBe("p1");
    expect(creds.providerSpecificData.connectionProxyPoolRotated).toBe(false);
  });
});

// ─── Slice 4: expiry invalid fail-closed ─────────────────────────────
describe("slice4 shouldRefreshCredentials: expiresAt invalid + refreshToken -> refresh", () => {
  const NOW = Date.parse("2026-12-21T00:00:00.000Z");

  it.each([
    ["sampah string", "bukan-tanggal"],
    ["NaN", NaN],
    ["boolean true", true],
    ["boolean false", false],
    ["object", { at: 123 }],
  ])("expiresAt %s + refreshToken -> true", async (_label, expiresAt) => {
    const { shouldRefreshCredentials } = await import(
      "../../open-sse/services/oauthCredentialManager.js"
    );
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", refreshToken: "r", expiresAt,
    }, NOW)).toBe(true);
  });

  it.each([
    ["absen", undefined],
    ["null", null],
    ["kosong", ""],
    ["whitespace", "   "],
  ])("expiresAt %s + refreshToken -> false (preservasi)", async (_label, expiresAt) => {
    const { shouldRefreshCredentials } = await import(
      "../../open-sse/services/oauthCredentialManager.js"
    );
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", refreshToken: "r", expiresAt,
    }, NOW)).toBe(false);
  });

  it("expiresAt invalid TANPA refreshToken -> false (dispatch apa adanya)", async () => {
    const { shouldRefreshCredentials } = await import(
      "../../open-sse/services/oauthCredentialManager.js"
    );
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", expiresAt: "sampah",
    }, NOW)).toBe(false);
  });

  it("epoch valid jauh -> false; epoch valid lewat -> true (preservasi)", async () => {
    const { shouldRefreshCredentials } = await import(
      "../../open-sse/services/oauthCredentialManager.js"
    );
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", refreshToken: "r", expiresAt: NOW + 3600_000,
    }, NOW)).toBe(false);
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", refreshToken: "r", expiresAt: NOW - 1000,
    }, NOW)).toBe(true);
    expect(shouldRefreshCredentials("github", {
      accessToken: "a", refreshToken: "r",
      expiresAt: new Date(NOW + 3600_000).toISOString(),
    }, NOW)).toBe(false);
  });

  it("single-flight lama utuh: refresh bersamaan satu panggilan", async () => {
    const { withCredentialRefreshLock } = await import(
      "../../open-sse/services/oauthCredentialManager.js"
    );
    let calls = 0;
    const fn = async () => { calls += 1; return "done"; };
    const creds = { connectionId: "c-slice4", refreshToken: "r" };
    const [a, b] = await Promise.all([
      withCredentialRefreshLock("github", creds, fn),
      withCredentialRefreshLock("github", creds, fn),
    ]);
    expect(a).toBe("done");
    expect(b).toBe("done");
    expect(calls).toBe(1);
  });

  it("copilot: copilotTokenExpiresAt sampah -> needsRefresh true", async () => {
    const { GithubExecutor } = await import("../../open-sse/executors/github.js");
    const executor = new GithubExecutor();
    const future = Math.floor(Date.now() / 1000) + 3600;
    expect(executor.needsRefresh({
      accessToken: "a", refreshToken: "r",
      copilotToken: "ct", copilotTokenExpiresAt: "sampah",
      expiresAt: Date.now() + 3600_000,
    })).toBe(true);
    expect(executor.needsRefresh({
      accessToken: "a", refreshToken: "r",
      copilotToken: "ct", copilotTokenExpiresAt: NaN,
      expiresAt: Date.now() + 3600_000,
    })).toBe(true);
    expect(executor.needsRefresh({
      accessToken: "a", refreshToken: "r",
      copilotToken: "ct", copilotTokenExpiresAt: future,
      expiresAt: Date.now() + 3600_000,
    })).toBe(false);
  });
});
