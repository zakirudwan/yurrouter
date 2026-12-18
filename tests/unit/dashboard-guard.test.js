import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const mocks = vi.hoisted(() => ({
  nextResponse: Symbol("next"),
  jsonResponse: vi.fn((body, init) => ({
    status: init?.status || 200,
    body,
  })),
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
  getDashboardAuthSession: vi.fn(),
}));

vi.mock("next/server", () => ({
  NextResponse: {
    next: vi.fn(() => mocks.nextResponse),
    json: mocks.jsonResponse,
    redirect: vi.fn((url) => ({ status: 307, url })),
  },
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: mocks.verifyDashboardAuthToken,
  // Dipakai mfaSession.isFullDashboardSession (diimpor dashboardGuard):
  // tanpa ini dua tes local-only meledak "No getDashboardAuthSession
  // export is defined on the mock" (gagal sejak sebelum item 27b).
  getDashboardAuthSession: mocks.getDashboardAuthSession,
}));

const { proxy, __test__ } = await import("../../src/dashboardGuard.js");
const { NextResponse } = await import("next/server");

const PEER_TOKEN = "peer-token-fixture";

function request(pathname, headers = {}) {
  const normalizedHeaders = new Headers(headers);
  return {
    nextUrl: { pathname, searchParams: new URL(`http://localhost${pathname}`).searchParams },
    headers: normalizedHeaders,
    cookies: { get: vi.fn(() => undefined) },
    url: `http://localhost${pathname}`,
  };
}

// A request that actually came through custom-server.js: peer IP stamped from the TCP
// socket and proven by the per-process secret.
function localRequest(pathname, headers = {}) {
  return request(pathname, { "x-9r-peer-token": PEER_TOKEN, "x-9r-real-ip": "127.0.0.1", ...headers });
}

describe("dashboard guard public LLM API access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YURROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    mocks.getDashboardAuthSession.mockResolvedValue(null);
  });

  it("allows loopback public LLM API without API key", async () => {
    const response = await proxy(localRequest("/v1/chat/completions", { host: "localhost:20128" }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("rejects remote Host-spoof when real peer IP is non-loopback", async () => {
    const response = await proxy(localRequest("/v1/chat/completions", {
      host: "localhost",
      "x-9r-real-ip": "10.204.111.34",
    }));

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("allows loopback peer IP regardless of Host", async () => {
    const response = await proxy(localRequest("/v1/chat/completions", {
      host: "localhost:20128",
      "x-9r-real-ip": "127.0.0.1",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("rejects remote rewritten public LLM API without API key", async () => {
    const response = await proxy(request("/api/v1/chat/completions", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("allows loopback rewritten public LLM API without API key", async () => {
    const response = await proxy(localRequest("/api/v1/chat/completions", { host: "localhost:20128" }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("rejects remote beta public LLM API without API key", async () => {
    const response = await proxy(request("/v1beta/models", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("rejects remote rewritten beta public LLM API without API key", async () => {
    const response = await proxy(request("/api/v1beta/models", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("rejects remote codex rewrite without API key", async () => {
    const response = await proxy(request("/codex/x", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("rejects remote /responses rewrite without API key", async () => {
    const response = await proxy(request("/responses", { host: "router.example.com" }));

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("allows remote /responses rewrite with a valid API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/responses", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote codex rewrite with valid API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/codex/x", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote public LLM API with valid bearer API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/api/v1/chat/completions", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote public LLM API with valid x-api-key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/v1/web/fetch", {
      host: "router.example.com",
      "x-api-key": "sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote rewritten beta public LLM API with valid API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/api/v1beta/models", {
      host: "router.example.com",
      "x-api-key": "sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote beta public LLM API with valid Google API key header", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/v1beta/models", {
      host: "router.example.com",
      "x-goog-api-key": "sk-valid",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote beta public LLM API with valid Google key query parameter", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await proxy(request("/v1beta/models?key=sk-valid", {
      host: "router.example.com",
    }));

    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });
});

describe("dashboard guard local-only access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YURROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    mocks.getDashboardAuthSession.mockResolvedValue(null);
  });

  it("rejects local-only route from non-loopback host without CLI token", async () => {
    const response = await proxy(request("/api/mcp/filesystem/sse", {
      host: "router.example.com",
    }));

    expect(response.status).toBe(403);
    expect(response.body.error).toBe("Local only: CLI token required");
  });

  it("rejects local-only route on loopback when requireLogin=true and no JWT", async () => {
    const response = await proxy(localRequest("/api/mcp/filesystem/sse", {
      host: "localhost:20128",
      origin: "http://localhost:20128",
    }));

    expect(response.status).toBe(403);
    expect(response.body.error).toBe("Local only: CLI token required");
  });

  it("allows local-only route on loopback when requireLogin=false", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await proxy(localRequest("/api/cli-tools/antigravity-mitm", {
      host: "localhost:20128",
      origin: "http://localhost:20128",
    }));

    expect(response).toBe(mocks.nextResponse);
  });

  it("rejects local-only route from tunnel host even when requireLogin=false", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await proxy(request("/api/cli-tools/antigravity-mitm", {
      host: "router.example.com",
    }));

    expect(response.status).toBe(403);
  });

  it("rejects local-only route when Origin is non-loopback (CSRF block)", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await proxy(localRequest("/api/cli-tools/antigravity-mitm", {
      host: "localhost:20128",
      origin: "http://evil.example.com",
    }));

    expect(response.status).toBe(403);
  });

  it("allows local-only route with valid CLI token", async () => {
    const response = await proxy(request("/api/mcp/filesystem/sse", {
      host: "router.example.com",
      "x-9r-cli-token": "cli-token",
    }));

    expect(response).toBe(mocks.nextResponse);
  });
});

describe("dashboard guard helpers", () => {
  it("extracts bearer API keys before x-api-key", () => {
    const apiRequest = request("/v1/chat/completions", {
      authorization: "Bearer bearer-key",
      "x-api-key": "header-key",
    });

    expect(__test__.extractApiKey(apiRequest)).toBe("bearer-key");
  });

  it("extracts Google API keys after x-api-key", () => {
    const apiRequest = request("/v1beta/models?key=query-key", {
      "x-api-key": "header-key",
      "x-goog-api-key": "google-key",
    });

    expect(__test__.extractApiKey(apiRequest)).toBe("header-key");
  });
});

describe("dashboard guard restart route (ALWAYS_PROTECTED)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YURROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    mocks.getDashboardAuthSession.mockResolvedValue(null);
  });

  it("rejects restart without auth even when requireLogin=false", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });
    const response = await proxy(localRequest("/api/version/restart", {
      host: "localhost:20129",
      origin: "http://localhost:20129",
    }));
    expect(response.status).toBe(401);
  });

  it("allows restart with valid CLI token", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    const response = await proxy(request("/api/version/restart", {
      host: "router.example.com",
      "x-9r-cli-token": "cli-token",
    }));
    expect(response).toBe(mocks.nextResponse);
  });
});

describe("dashboard guard kapitalisasi path (bypass /V1) + Vary Origin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YURROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    mocks.getDashboardAuthSession.mockResolvedValue(null);
  });

  it("menolak remote /V1 dan varian kapital prefix LLM tanpa API key", async () => {
    for (const p of [
      "/V1/chat/completions",
      "/API/V1/chat/completions",
      "/V1BETA/models",
      "/Api/V1Beta/models",
      "/CODEX/x",
      "/RESPONSES",
    ]) {
      const response = await proxy(request(p, { host: "router.example.com" }));
      expect(response.status, p).toBe(401);
      expect(response.body.error, p).toBe("API key required for remote API access");
    }
  });

  it("mengizinkan remote /V1 dengan API key valid (bukan blokir total)", async () => {
    mocks.validateApiKey.mockResolvedValue(true);
    const response = await proxy(request("/V1/chat/completions", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));
    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("mengizinkan loopback /V1 tanpa API key", async () => {
    const response = await proxy(localRequest("/V1/chat/completions", { host: "localhost:20128" }));
    expect(response).toBe(mocks.nextResponse);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("varian kapital rute terproteksi tetap kena gate", async () => {
    expect((await proxy(request("/API/SETTINGS", { host: "router.example.com" }))).status).toBe(401);
    expect((await proxy(request("/API/MCP/filesystem/sse", { host: "router.example.com" }))).status).toBe(403);

    mocks.getSettings.mockResolvedValue({ requireLogin: false });
    const restart = await proxy(localRequest("/API/VERSION/RESTART", {
      host: "localhost:20129",
      origin: "http://localhost:20129",
    }));
    expect(restart.status).toBe(401);
  });

  it("/DASHBOARD kapital tetap redirect login", async () => {
    const response = await proxy(request("/DASHBOARD", { host: "router.example.com" }));
    expect(response.status).toBe(307);
    expect(String(response.url)).toContain("/login");
  });

  it("helper publik tidak peka kapital", () => {
    expect(__test__.isPublicLlmApi("/V1/chat/completions")).toBe(true);
    expect(__test__.isPublicModeAllowedPath("/V1/models")).toBe(true);
    expect(__test__.isPublicModeAllowedPath("/API/HEALTH")).toBe(true);
    expect(__test__.isPublicModeAllowedPath("/DASHBOARD")).toBe(false);
    expect(__test__.isPublicModeAllowedPath("/V1MODELS")).toBe(false);
  });

  it("respons gate membawa Vary: Origin (401, lolos, redirect)", async () => {
    await proxy(request("/V1/chat/completions", { host: "router.example.com" }));
    expect(mocks.jsonResponse).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 401, headers: { Vary: "Origin" } }),
    );

    mocks.validateApiKey.mockResolvedValue(true);
    await proxy(request("/V1/chat/completions", {
      host: "router.example.com",
      authorization: "Bearer sk-valid",
    }));
    expect(NextResponse.next).toHaveBeenCalledWith({ headers: { Vary: "Origin" } });

    await proxy(request("/DASHBOARD", { host: "router.example.com" }));
    expect(NextResponse.redirect).toHaveBeenCalledWith(
      expect.anything(),
      { headers: { Vary: "Origin" } },
    );
  });
});

describe("dashboard guard kanal invalidasi combos", () => {
  const TOKEN = "t".repeat(64);
  const PATH = "/api/yur/internal/combo-invalidate";
  function internalReq(headers = {}, method = "POST", path = PATH) {
    return { ...request(path, headers), method };
  }
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
    delete process.env.YUR_PUBLIC_MODE;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    mocks.getDashboardAuthSession.mockResolvedValue(null);
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
    delete process.env.YUR_PUBLIC_MODE;
  });

  it("POST token valid lewat tanpa sesi", async () => {
    const r = await proxy(internalReq({ "x-yur-internal-token": TOKEN }));
    expect(r).toBe(mocks.nextResponse);
  });
  it("token salah/absen tetap 401 deny-by-default", async () => {
    expect((await proxy(internalReq({ "x-yur-internal-token": "x".repeat(64) }))).status).toBe(401);
    expect((await proxy(internalReq({}))).status).toBe(401);
  });
  it("method selain POST token valid tetap 401", async () => {
    expect((await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "GET"))).status).toBe(401);
  });
  it("mode publik + x-yur-public tetap 404 walau token valid", async () => {
    process.env.YUR_PUBLIC_MODE = "1";
    const r = await proxy(internalReq({ "x-yur-internal-token": TOKEN, "x-yur-public": "1" }));
    expect(r.status).toBe(404);
  });
  it("CSRF cross-site tetap 403 walau token valid", async () => {
    const r = await proxy(internalReq({
      "x-yur-internal-token": TOKEN, "sec-fetch-site": "cross-site",
    }));
    expect(r.status).toBe(403);
  });
  it("env token pendek: pengecualian tidak berlaku", async () => {
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = "pendek";
    expect((await proxy(internalReq({ "x-yur-internal-token": "pendek" }))).status).toBe(401);
  });
  it("settings-invalidate: POST token valid lewat, selain itu 401/404/403", async () => {
    const SP = "/api/yur/internal/settings-invalidate";
    const ok = await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "POST", SP));
    expect(ok).toBe(mocks.nextResponse);
    expect((await proxy(internalReq({}, "POST", SP))).status).toBe(401);
    expect((await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "GET", SP))).status).toBe(401);
    process.env.YUR_PUBLIC_MODE = "1";
    expect((await proxy(internalReq(
      { "x-yur-internal-token": TOKEN, "x-yur-public": "1" }, "POST", SP))).status).toBe(404);
    delete process.env.YUR_PUBLIC_MODE;
    expect((await proxy(internalReq(
      { "x-yur-internal-token": TOKEN, "sec-fetch-site": "cross-site" }, "POST", SP))).status).toBe(403);
  });
  it("api-key-invalidate: POST token valid lewat, selain itu 401/404/403", async () => {
    const KP = "/api/yur/internal/api-key-invalidate";
    const ok = await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "POST", KP));
    expect(ok).toBe(mocks.nextResponse);
    expect((await proxy(internalReq({}, "POST", KP))).status).toBe(401);
    expect((await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "GET", KP))).status).toBe(401);
    process.env.YUR_PUBLIC_MODE = "1";
    expect((await proxy(internalReq(
      { "x-yur-internal-token": TOKEN, "x-yur-public": "1" }, "POST", KP))).status).toBe(404);
    delete process.env.YUR_PUBLIC_MODE;
    expect((await proxy(internalReq(
      { "x-yur-internal-token": TOKEN, "sec-fetch-site": "cross-site" }, "POST", KP))).status).toBe(403);
  });
  it("connection-invalidate: POST token valid lewat, selain itu 401/404/403", async () => {
    const CP = "/api/yur/internal/connection-invalidate";
    const ok = await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "POST", CP));
    expect(ok).toBe(mocks.nextResponse);
    expect((await proxy(internalReq({}, "POST", CP))).status).toBe(401);
    expect((await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "GET", CP))).status).toBe(401);
    process.env.YUR_PUBLIC_MODE = "1";
    expect((await proxy(internalReq(
      { "x-yur-internal-token": TOKEN, "x-yur-public": "1" }, "POST", CP))).status).toBe(404);
    delete process.env.YUR_PUBLIC_MODE;
    expect((await proxy(internalReq(
      { "x-yur-internal-token": TOKEN, "sec-fetch-site": "cross-site" }, "POST", CP))).status).toBe(403);
  });
  it("usage-state: GET token state lewat, token invalidasi/method lain 401, publik 404", async () => {
    const UP = "/api/yur/internal/usage-state";
    const STATE = "s".repeat(64);
    process.env.YUR_INTERNAL_STATE_TOKEN = STATE;
    try {
      const ok = await proxy(internalReq({ "x-yur-internal-token": STATE }, "GET", UP));
      expect(ok).toBe(mocks.nextResponse);
      // Token invalidasi tidak bisa membaca state.
      expect((await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "GET", UP))).status).toBe(401);
      expect((await proxy(internalReq({}, "GET", UP))).status).toBe(401);
      expect((await proxy(internalReq({ "x-yur-internal-token": STATE }, "POST", UP))).status).toBe(401);
      process.env.YUR_PUBLIC_MODE = "1";
      expect((await proxy(internalReq(
        { "x-yur-internal-token": STATE, "x-yur-public": "1" }, "GET", UP))).status).toBe(404);
      delete process.env.YUR_PUBLIC_MODE;
    } finally {
      delete process.env.YUR_INTERNAL_STATE_TOKEN;
    }
  });
  it("tunnel-state: GET token state lewat, token invalidasi/method lain 401, publik 404", async () => {
    const TP = "/api/yur/internal/tunnel-state";
    const STATE = "s".repeat(64);
    process.env.YUR_INTERNAL_STATE_TOKEN = STATE;
    try {
      const ok = await proxy(internalReq({ "x-yur-internal-token": STATE }, "GET", TP));
      expect(ok).toBe(mocks.nextResponse);
      // Token invalidasi tidak bisa membaca state tunnel.
      expect((await proxy(internalReq({ "x-yur-internal-token": TOKEN }, "GET", TP))).status).toBe(401);
      expect((await proxy(internalReq({}, "GET", TP))).status).toBe(401);
      expect((await proxy(internalReq({ "x-yur-internal-token": STATE }, "POST", TP))).status).toBe(401);
      // Token state tidak bisa menginvalidasi.
      expect((await proxy(internalReq(
        { "x-yur-internal-token": STATE }, "POST", PATH))).status).toBe(401);
      process.env.YUR_PUBLIC_MODE = "1";
      expect((await proxy(internalReq(
        { "x-yur-internal-token": STATE, "x-yur-public": "1" }, "GET", TP))).status).toBe(404);
      delete process.env.YUR_PUBLIC_MODE;
    } finally {
      delete process.env.YUR_INTERNAL_STATE_TOKEN;
    }
  });
});

describe("pxpipe local-only menyamai headroom (behavioral)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YURROUTER_PEER_TOKEN = PEER_TOKEN;
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
    mocks.getDashboardAuthSession.mockResolvedValue(null);
  });

  it("remote tanpa CLI token -> 403 untuk install/start/restart/stop", async () => {
    for (const action of ["install", "start", "restart", "stop"]) {
      const response = await proxy(request(`/api/pxpipe/${action}`, { host: "router.example.com" }));
      expect(response.status).toBe(403);
    }
  });

  it("CLI token lokal -> lolos gate local-only", async () => {
    for (const action of ["install", "start", "restart", "stop"]) {
      const response = await proxy(request(`/api/pxpipe/${action}`, {
        host: "localhost:20129",
        "x-9r-cli-token": "cli-token",
      }));
      expect(response).toBe(mocks.nextResponse);
    }
  });
});

describe("round-3: persona Eksklusif redup+catatan + Toggle hit-area/a11y", () => {
  const ROOT = fileURLToPath(new URL("../../", import.meta.url));
  const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8");
  it("React: Eksklusif redup + catatan perlu stacking ON, tidak disabled oleh stacking", () => {
    const src = read("src", "app", "(dashboard)", "dashboard", "profile", "PersonaSettingsCard.js");
    expect(src).toContain("Perlu stacking ON agar Eksklusif berlaku");
    expect(src).toContain('form.stacking === true ? undefined : "opacity-60"');
    // Toggle Eksklusif hanya disabled saat loading/saving.
    const exclusive = src.slice(src.indexOf('label="Eksklusif"'));
    expect(exclusive.slice(0, 500)).toContain("disabled={loading || saving}");
    expect(exclusive.slice(0, 500)).not.toMatch(/disabled=\{[^}]*stacking/);
  });
  it("Svelte: label switch satu button (tanpa span onclick), disabled label redup, Eksklusif redup+catatan", () => {
    const src = read("svelte-dashboard", "src", "lib", "components", "PersonaSettingsPanel.svelte");
    expect(src).toContain("Perlu stacking ON agar Eksklusif berlaku");
    expect(src).toContain("class:persona-switch-dimmed={form.stacking !== true}");
    expect(src).not.toMatch(/persona-switch-label"\s+onclick/);
    expect(src).toContain(".persona-switch-control:disabled");
    const exclusive = src.slice(src.indexOf("persona-exclusive"));
    expect(exclusive.slice(0, 900)).toContain("disabled={loading || saving}");
    expect(exclusive.slice(0, 900)).not.toMatch(/disabled=\{[^}]*stacking/);
  });
  it("Toggle: sm hit-area 44x44 dan prop lama aria-label diterima", () => {
    const src = read("src", "shared", "components", "Toggle.js");
    expect(src).toContain("before:-inset-x-[6px] before:-inset-y-[14px]");
    expect(src).toContain('"aria-label": ariaLabelAttr');
    expect(src).toContain("ariaLabel || ariaLabelAttr || label");
  });
});
