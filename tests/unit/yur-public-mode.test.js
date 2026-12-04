import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// YurRouter Fase 10 — mode publik: request bertanda x-yur-public: 1 (dari
// reverse proxy publik Caddy) hanya boleh ke jalur API LLM + /api/health +
// /api/version; sisanya 404. Tanpa tanda (admin lewat SSH tunnel/loopback)
// perilaku normal: dashboard tetap butuh auth.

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
}));

const { proxy, __test__ } = await import("../../src/dashboardGuard.js");
const { isPublicMode, isPublicModeRequest, isPublicModeAllowedPath } = __test__;

function request(pathname, headers = {}) {
  const normalizedHeaders = new Headers(headers);
  return {
    nextUrl: { pathname, searchParams: new URL(`http://localhost${pathname}`).searchParams },
    headers: normalizedHeaders,
    cookies: { get: vi.fn(() => undefined) },
    url: `http://localhost${pathname}`,
  };
}

// Request yang datang lewat Caddy publik: header distempel proxy.
function publicRequest(pathname, headers = {}) {
  return request(pathname, { "x-yur-public": "1", ...headers });
}

describe("mode publik (Fase 10)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YUR_PUBLIC_MODE = "1";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  afterEach(() => {
    delete process.env.YUR_PUBLIC_MODE;
  });

  it("isPublicMode hanya true bila env persis '1'", () => {
    process.env.YUR_PUBLIC_MODE = "1";
    expect(isPublicMode()).toBe(true);
    process.env.YUR_PUBLIC_MODE = "true";
    expect(isPublicMode()).toBe(false);
    delete process.env.YUR_PUBLIC_MODE;
    expect(isPublicMode()).toBe(false);
    process.env.YUR_PUBLIC_MODE = "1";
  });

  it("isPublicModeRequest butuh mode on + header '1'", () => {
    expect(isPublicModeRequest(publicRequest("/v1/models"))).toBe(true);
    expect(isPublicModeRequest(request("/v1/models"))).toBe(false);
    expect(isPublicModeRequest(request("/v1/models", { "x-yur-public": "yes" }))).toBe(false);
    delete process.env.YUR_PUBLIC_MODE;
    expect(isPublicModeRequest(publicRequest("/v1/models"))).toBe(false);
    process.env.YUR_PUBLIC_MODE = "1";
  });

  it("jalur yang diizinkan: prefix LLM + /api/health + /api/version", () => {
    for (const p of [
      "/v1/models",
      "/v1/chat/completions",
      "/v1beta/models",
      "/api/v1/models",
      "/codex/responses",
      "/responses/abc",
      "/api/health",
      "/api/version",
    ]) {
      expect(isPublicModeAllowedPath(p)).toBe(true);
    }
    for (const p of [
      "/",
      "/login",
      "/dashboard",
      "/dashboard/chat",
      "/api/settings",
      "/api/keys",
      "/api/auth/login",
      "/api/yur/routing/config",
      "/api/v1beta-evil",
      "/v1models",
    ]) {
      expect(isPublicModeAllowedPath(p)).toBe(false);
    }
  });

  it("request publik ke /dashboard → 404 (bukan redirect login)", async () => {
    const response = await proxy(publicRequest("/dashboard"));
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Not found" });
  });

  it("request publik ke /login, /, /api/settings, /api/auth/login → 404", async () => {
    for (const p of ["/login", "/", "/api/settings", "/api/keys", "/api/auth/login", "/api/yur/scan"]) {
      const response = await proxy(publicRequest(p));
      expect(response.status).toBe(404);
    }
  });

  it("request publik ke /api/health dan /api/version lolos gate", async () => {
    // /api/health dan /api/version ada di allow-list publik dashboardGuard,
    // jadi proxy mengembalikan next (handler sendiri yang menjawab).
    expect(await proxy(publicRequest("/api/health"))).toBe(mocks.nextResponse);
    expect(await proxy(publicRequest("/api/version"))).toBe(mocks.nextResponse);
  });

  it("request publik ke /v1 tanpa API key tetap 401 (auth key tidak dilonggarkan)", async () => {
    const response = await proxy(publicRequest("/v1/models"));
    expect(response.status).toBe(401);
    expect(response.body.error).toBe("API key required for remote API access");
  });

  it("request publik ke /v1 dengan API key valid lolos", async () => {
    mocks.validateApiKey.mockResolvedValue(true);
    const response = await proxy(publicRequest("/v1/models", {
      Authorization: "Bearer yur-test-key",
    }));
    expect(response).toBe(mocks.nextResponse);
  });

  it("kapital: /V1 publik kena auth key (401), /DASHBOARD publik tetap 404", async () => {
    expect(isPublicModeAllowedPath("/V1/models")).toBe(true);
    expect(isPublicModeAllowedPath("/DASHBOARD")).toBe(false);
    expect((await proxy(publicRequest("/V1/models"))).status).toBe(401);
    expect((await proxy(publicRequest("/DASHBOARD"))).status).toBe(404);
  });

  it("tanpa tanda header (admin loopback/SSH tunnel): /dashboard tetap redirect login", async () => {
    const response = await proxy(request("/dashboard"));
    expect(response.status).toBe(307);
    expect(String(response.url)).toContain("/login");
  });

  it("mode mati: request bertanda header pun berperilaku normal", async () => {
    delete process.env.YUR_PUBLIC_MODE;
    const response = await proxy(publicRequest("/dashboard"));
    expect(response.status).toBe(307);
  });
});
