// YurRouter Fase F (item 27b) — SSO OIDC: bridging MFA, validasi config,
// route test.
//
// Yang diuji di sini adalah celah yang ditutup item 27b (bukan rebuild
// OIDC): login OIDC tidak boleh melewati TOTP begitu saja, token OIDC
// tanpa totpVerified bukan sesi penuh saat MFA aktif, klaim OIDC ikut
// terbawa lewat token pending ke sesi penuh, config kosong/salah ditolak
// dengan pesan jelas, dan route test memvalidasi discovery tanpa pernah
// memanggil IdP asli (fetch di-mock).
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  isMfaEnabled: vi.fn(),
  json: vi.fn((body, init) => ({ status: init?.status || 200, body })),
  cookies: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
}));

vi.mock("@/lib/auth/mfaState", () => ({
  isMfaEnabled: mocks.isMfaEnabled,
}));

vi.mock("next/server", () => ({
  NextResponse: {
    json: mocks.json,
    redirect: vi.fn((url) => ({ status: 302, redirectUrl: String(url) })),
  },
}));

vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
}));

import {
  isOidcConfigured,
  isValidOidcIssuerUrl,
  validateOidcDiscovery,
  validateOidcSettingsPatch,
  fetchOidcDiscovery,
  buildOidcAuthorizationUrl,
  createPkcePair,
} from "@/lib/auth/oidc";

// JWT secret disetel sebelum modul sesi dimuat (SECRET dibaca saat import).
let createDashboardAuthToken;
let createMfaPendingToken;
let verifyMfaPendingToken;
let getMfaPendingTokenPayload;
let isFullDashboardSession;

beforeAll(async () => {
  vi.stubEnv("JWT_SECRET", "oidc-27b-test-secret-yang-cukup-panjang-0123456789");
  vi.stubGlobal("fetch", mocks.fetch);
  const dashboardSession = await import("@/lib/auth/dashboardSession");
  createDashboardAuthToken = dashboardSession.createDashboardAuthToken;
  createMfaPendingToken = dashboardSession.createMfaPendingToken;
  verifyMfaPendingToken = dashboardSession.verifyMfaPendingToken;
  getMfaPendingTokenPayload = dashboardSession.getMfaPendingTokenPayload;
  ({ isFullDashboardSession } = await import("@/lib/auth/mfaSession"));
});

beforeEach(async () => {
  vi.clearAllMocks();
  // Implementasi fetch per-tes jangan bocor ke tes berikutnya.
  mocks.fetch.mockReset();
  mocks.getSettings.mockResolvedValue({});
  // Gate baru route test = sesi penuh: default MFA MATI supaya token
  // tanpa totpVerified tetap sesi penuh; tes MFA-aktif mengeset true
  // sendiri. (clearAllMocks tidak menghapus mockResolvedValue dari tes
  // sebelumnya, jadi default ini harus ditegaskan tiap tes.)
  mocks.isMfaEnabled.mockResolvedValue(false);
  // Cookie auth_token berisi JWT SESUNGGUHNYA supaya route test yang
  // memakai verifyDashboardAuthToken asli lolos tanpa mock.
  const validToken = await createDashboardAuthToken({});
  mocks.cookies.mockResolvedValue({ get: vi.fn(() => ({ value: validToken })) });
});

const FULL_SETTINGS = {
  oidcIssuerUrl: "https://idp.example.com",
  oidcClientId: "client-123",
  oidcClientSecret: "secret-abc",
};

// ─── isOidcConfigured ────────────────────────────────────────────────────────

describe("isOidcConfigured", () => {
  it("lengkap → true; kosong/sebagian → false", () => {
    expect(isOidcConfigured(FULL_SETTINGS)).toBe(true);
    expect(isOidcConfigured({})).toBe(false);
    expect(isOidcConfigured({ ...FULL_SETTINGS, oidcClientSecret: "" })).toBe(false);
    expect(isOidcConfigured({ ...FULL_SETTINGS, oidcClientId: "  " })).toBe(false);
    expect(isOidcConfigured({ ...FULL_SETTINGS, oidcIssuerUrl: "" })).toBe(false);
  });
});

// ─── validateOidcSettingsPatch (item 27b, celah d) ──────────────────────────

describe("validateOidcSettingsPatch", () => {
  it("config lengkap + authMode oidc → boleh disimpan", () => {
    expect(validateOidcSettingsPatch({ authMode: "oidc" }, FULL_SETTINGS)).toBeNull();
    expect(validateOidcSettingsPatch({ oidcIssuerUrl: "https://idp.example.com", oidcClientId: "c", oidcClientSecret: "s", authMode: "oidc" }, {})).toBeNull();
  });

  it("authMode oidc + config belum lengkap → ditolak, sebut field yang kosong", () => {
    const err = validateOidcSettingsPatch({ authMode: "oidc" }, { oidcIssuerUrl: "https://idp.example.com" });
    expect(err).toMatch(/oidcClientId/);
    expect(err).toMatch(/oidcClientSecret/);
    expect(err).toMatch(/login password akan dimatikan/);
  });

  it("mode sso + ssoType oidc + config kosong → ditolak", () => {
    expect(validateOidcSettingsPatch({ authMode: "sso", ssoType: "oidc" }, {})).toMatch(/belum lengkap/);
  });

  it("mode sso + ssoType saml → tidak divalidasi sebagai OIDC (di luar cakupan 27b)", () => {
    expect(validateOidcSettingsPatch({ authMode: "sso", ssoType: "saml" }, {})).toBeNull();
  });

  it("issuer URL bukan http(s) → ditolak dengan pesan jelas", () => {
    expect(validateOidcSettingsPatch({ oidcIssuerUrl: "bukan-url" }, {})).toMatch(/http:\/\/ atau https:\/\//);
    expect(validateOidcSettingsPatch({ oidcIssuerUrl: "ftp://idp.example.com" }, {})).toMatch(/http:\/\/ atau https:\/\//);
    expect(validateOidcSettingsPatch({ oidcIssuerUrl: "https://idp.example.com" }, {})).toBeNull();
  });

  it("config sebagian saat authMode password/both → tetap boleh (drafting)", () => {
    expect(validateOidcSettingsPatch({ oidcIssuerUrl: "https://idp.example.com" }, { authMode: "password" })).toBeNull();
    expect(validateOidcSettingsPatch({ oidcClientId: "c" }, { authMode: "both", ...FULL_SETTINGS })).toBeNull();
  });

  it("mengosongkan clientId saat authMode sudah oidc → ditolak", () => {
    expect(validateOidcSettingsPatch({ oidcClientId: "" }, { ...FULL_SETTINGS, authMode: "oidc" })).toMatch(/oidcClientId/);
  });

  it("secret baru dari body dipakai; secret kosong di body = pakai yang tersimpan", () => {
    // PATCH menghapus oidcClientSecret kosong sebelum validasi, jadi body
    // tanpa secret + stored ada secret = lengkap.
    expect(validateOidcSettingsPatch({ authMode: "oidc" }, FULL_SETTINGS)).toBeNull();
    expect(validateOidcSettingsPatch({ authMode: "oidc", oidcClientSecret: "baru" }, { oidcIssuerUrl: "https://idp.example.com", oidcClientId: "c" })).toBeNull();
  });
});

// ─── validateOidcDiscovery + fetchOidcDiscovery (item 27b, celah c) ─────────

describe("validateOidcDiscovery", () => {
  const good = {
    authorization_endpoint: "https://idp.example.com/auth",
    token_endpoint: "https://idp.example.com/token",
    jwks_uri: "https://idp.example.com/jwks",
  };
  it("discovery lengkap → null", () => {
    expect(validateOidcDiscovery(good)).toBeNull();
  });
  it("endpoint hilang → sebut field yang hilang", () => {
    expect(validateOidcDiscovery({ ...good, token_endpoint: undefined })).toEqual(["token_endpoint"]);
    expect(validateOidcDiscovery({})).toEqual(["authorization_endpoint", "token_endpoint", "jwks_uri"]);
    expect(validateOidcDiscovery(null)).toEqual(["authorization_endpoint", "token_endpoint", "jwks_uri"]);
  });
});

describe("fetchOidcDiscovery (fetch di-mock — tanpa IdP asli)", () => {
  const doc = {
    issuer: "https://idp.example.com",
    authorization_endpoint: "https://idp.example.com/auth",
    token_endpoint: "https://idp.example.com/token",
    jwks_uri: "https://idp.example.com/jwks",
  };
  it("discovery OK → kembalikan dokumen", async () => {
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => doc });
    const out = await fetchOidcDiscovery("https://idp.example.com/");
    expect(out).toEqual(doc);
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://idp.example.com/.well-known/openid-configuration",
      // H2/L13: fetch OIDC kini membawa timeout ±10 dtk (signal) — cek
      // via objectContaining karena nilai signal tidak bisa disamakan.
      expect.objectContaining({ cache: "no-store", signal: expect.anything() })
    );
  });
  it("discovery issuer beda dari issuer yang diminta → error issuer mismatch (L13)", async () => {
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ...doc, issuer: "https://evil.example.com" }) });
    await expect(fetchOidcDiscovery("https://idp.example.com")).rejects.toThrow(/issuer mismatch/);
  });
  it("discovery tanpa issuer → error issuer mismatch (L13)", async () => {
    const { issuer, ...noIssuer } = doc;
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => noIssuer });
    await expect(fetchOidcDiscovery("https://idp.example.com")).rejects.toThrow(/issuer mismatch/);
  });
  it("HTTP 404 → error jelas bawa status, tanpa stack", async () => {
    mocks.fetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    await expect(fetchOidcDiscovery("https://idp.example.com")).rejects.toThrow(/HTTP 404/);
  });
  it("jaringan gagal → error jelas bawa URL", async () => {
    mocks.fetch.mockRejectedValue(new Error("fetch failed"));
    await expect(fetchOidcDiscovery("https://idp.example.com")).rejects.toThrow(
      /Failed to reach OIDC discovery document/
    );
  });
  it("body bukan JSON → error jelas", async () => {
    mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } });
    await expect(fetchOidcDiscovery("https://idp.example.com")).rejects.toThrow(/not valid JSON/);
  });
});

describe("isValidOidcIssuerUrl", () => {
  it("http/https → true; lainnya → false", () => {
    expect(isValidOidcIssuerUrl("https://idp.example.com")).toBe(true);
    expect(isValidOidcIssuerUrl("http://localhost:8080/realms/x")).toBe(true);
    expect(isValidOidcIssuerUrl("bukan-url")).toBe(false);
    expect(isValidOidcIssuerUrl("ftp://idp.example.com")).toBe(false);
    expect(isValidOidcIssuerUrl("")).toBe(false);
  });
});

describe("PKCE + authorization URL (tidak berubah oleh 27b)", () => {
  it("verifier 43 karakter base64url; challenge = SHA256 verifier", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const url = buildOidcAuthorizationUrl({
      authorizationEndpoint: "https://idp.example.com/auth",
      clientId: "c",
      redirectUri: "http://localhost:20129/api/auth/oidc/callback",
      scopes: "openid profile email",
      state: "s",
      nonce: "n",
      codeChallenge: challenge,
    });
    const parsed = new URL(url);
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("code_challenge")).toBe(challenge);
  });
});

// ─── Bridging sesi + MFA (item 27b, celah a & b) ────────────────────────────

describe("isFullDashboardSession — token OIDC vs MFA", () => {
  it("token OIDC tanpa totpVerified + MFA AKTIF → BUKAN sesi penuh (celah 27b ditutup)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(true);
    const token = await createDashboardAuthToken({ oidc: true, oidcSub: "sub-1", oidcEmail: "a@b.c", oidcName: "A" });
    expect(await isFullDashboardSession(token)).toBe(false);
  });

  it("token OIDC tanpa totpVerified + MFA mati → sesi penuh", async () => {
    mocks.isMfaEnabled.mockResolvedValue(false);
    const token = await createDashboardAuthToken({ oidc: true, oidcSub: "sub-1" });
    expect(await isFullDashboardSession(token)).toBe(true);
  });

  it("token OIDC + totpVerified + MFA aktif → sesi penuh (jalur callback→MFA→verify)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(true);
    const token = await createDashboardAuthToken({ oidc: true, oidcSub: "sub-1", totpVerified: true });
    expect(await isFullDashboardSession(token)).toBe(true);
  });

  it("token password tanpa totpVerified + MFA aktif → bukan sesi penuh (perilaku 27a tetap)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(true);
    const token = await createDashboardAuthToken({});
    expect(await isFullDashboardSession(token)).toBe(false);
  });

  it("token SAML tanpa totpVerified + MFA aktif → BUKAN sesi penuh (celah SAML ditutup — cermin 27b)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(true);
    const token = await createDashboardAuthToken({ saml: true });
    expect(await isFullDashboardSession(token)).toBe(false);
  });

  it("token tidak valid / kosong → bukan sesi penuh", async () => {
    expect(await isFullDashboardSession("bukan-token")).toBe(false);
    expect(await isFullDashboardSession(null)).toBe(false);
  });
});

describe("token pending MFA membawa klaim OIDC (item 27b)", () => {
  it("create → payload bawa klaim OIDC; verify true; token sesi penuh BUKAN token pending", async () => {
    const pending = await createMfaPendingToken({
      oidc: true,
      oidcSub: "sub-9",
      oidcEmail: "oidc@example.com",
      oidcName: "OIDC User",
    });
    expect(await verifyMfaPendingToken(pending)).toBe(true);
    const payload = await getMfaPendingTokenPayload(pending);
    expect(payload.oidc).toBe(true);
    expect(payload.oidcSub).toBe("sub-9");
    expect(payload.oidcEmail).toBe("oidc@example.com");
    expect(payload.oidcName).toBe("OIDC User");
    expect(payload.authenticated).toBeUndefined();

    const full = await createDashboardAuthToken({ oidc: true });
    expect(await verifyMfaPendingToken(full)).toBe(false);
    expect(await getMfaPendingTokenPayload(full)).toBeNull();
    expect(await getMfaPendingTokenPayload("bukan-token")).toBeNull();
  });

  it("token pending tanpa klaim OIDC (login password) → payload tetap valid, tanpa klaim oidc", async () => {
    const pending = await createMfaPendingToken();
    const payload = await getMfaPendingTokenPayload(pending);
    expect(payload.mfaPending).toBe(true);
    expect(payload.oidc).toBeUndefined();
  });
});

// ─── POST /api/auth/oidc/test (item 27b, celah c) ───────────────────────────

describe("POST /api/auth/oidc/test", () => {
  const discoveryDoc = {
    issuer: "https://idp.example.com",
    authorization_endpoint: "https://idp.example.com/auth",
    token_endpoint: "https://idp.example.com/token",
    jwks_uri: "https://idp.example.com/jwks",
  };

  function fakeRequest(body) {
    return {
      url: "http://127.0.0.1:20129/api/auth/oidc/test",
      headers: new Headers(),
      json: async () => body,
    };
  }

  // fetch di-mock per URL: discovery vs token endpoint.
  function mockFetchFor({ discovery = discoveryDoc, tokenResponse = null, discoveryError = null } = {}) {
    mocks.fetch.mockImplementation(async (url) => {
      if (String(url).includes(".well-known/openid-configuration")) {
        if (discoveryError) throw discoveryError;
        return { ok: true, status: 200, json: async () => discovery };
      }
      return { ok: tokenResponse?.ok ?? false, status: tokenResponse?.status ?? 400, json: async () => tokenResponse?.body ?? {} };
    });
  }

  let POST;
  beforeAll(async () => {
    ({ POST } = await import("../../src/app/api/auth/oidc/test/route.js"));
  });

  it("tanpa auth → 401", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.cookies.mockResolvedValue({ get: vi.fn(() => ({ value: "bukan-token" })) });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(401);
  });

  it("issuer kosong → 400 pesan jelas", async () => {
    mocks.getSettings.mockResolvedValue({});
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Issuer URL is required/);
  });

  it("issuer bukan URL → 400 pesan jelas", async () => {
    mocks.getSettings.mockResolvedValue({});
    const res = await POST(fakeRequest({ issuerUrl: "bukan-url", clientId: "c", clientSecret: "s" }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/http:\/\/ atau https:\/\//);
  });

  it("client ID kosong → 400", async () => {
    mocks.getSettings.mockResolvedValue({});
    const res = await POST(fakeRequest({ issuerUrl: "https://idp.example.com", clientSecret: "s" }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Client ID is required/);
  });

  it("client secret kosong (body + tersimpan) → 400, bukan ok:true yang menyesatkan", async () => {
    mocks.getSettings.mockResolvedValue({ oidcIssuerUrl: "https://idp.example.com", oidcClientId: "c" });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Client secret is required/);
  });

  it("discovery tanpa token_endpoint → 502 sebut field yang hilang", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({ discovery: { ...discoveryDoc, token_endpoint: undefined } });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/token_endpoint/);
    expect(res.body.error).not.toMatch(/stack/i);
  });

  it("secret salah (invalid_client) → ok:false, clientSecretValid:false", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({ tokenResponse: { ok: false, status: 400, body: { error: "invalid_client", error_description: "Client authentication failed" } } });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.discoveryOk).toBe(true);
    expect(res.body.clientSecretValid).toBe(false);
    expect(res.body.error).toMatch(/not valid/);
  });

  it("secret benar tapi kode tes invalid (invalid_grant) → ok:true, clientSecretValid:true", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({ tokenResponse: { ok: false, status: 400, body: { error: "invalid_grant", error_description: "Invalid grant" } } });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.clientSecretValid).toBe(true);
    expect(res.body.authorizationEndpoint).toBe("https://idp.example.com/auth");
  });

  it("discovery tidak terjangkau → 500 pesan jelas, tanpa stack bocor", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({ discoveryError: new Error("fetch failed") });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/Failed to reach OIDC discovery document/);
    expect(JSON.stringify(res.body)).not.toMatch(/at\s+\w+\s+\(/);
  });

  // ─── H2: gate sesi penuh + secret tidak boleh ke host penyerang ────────
  it("MFA aktif + token tanpa totpVerified → 401 (gate sesi penuh H2)", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mocks.isMfaEnabled.mockResolvedValue(true);
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(401);
  });

  it("issuer beda host dari yang terkonfigurasi → 400, tanpa fetch keluar", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({});
    const res = await POST(fakeRequest({ issuerUrl: "https://evil.example.com", clientId: "c", clientSecret: "s" }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/sama host/);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("issuer sama host tapi beda path → secret tersimpan TIDAK dipakai (400 bila body tanpa secret)", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({});
    const res = await POST(fakeRequest({ issuerUrl: "https://idp.example.com/realms/lain" }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Client secret is required/);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("token_endpoint discovery beda host → 502, probe secret tidak jalan", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({ discovery: { ...discoveryDoc, token_endpoint: "https://evil.example.com/token" } });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/token_endpoint/);
    expect(mocks.fetch.mock.calls.every(([u]) => String(u).includes(".well-known"))).toBe(true);
  });

  it("discovery issuer beda dari issuer yang diminta → 500 issuer mismatch (L13)", async () => {
    mocks.getSettings.mockResolvedValue(FULL_SETTINGS);
    mockFetchFor({ discovery: { ...discoveryDoc, issuer: "https://evil.example.com" } });
    const res = await POST(fakeRequest({}));
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/issuer mismatch/);
  });
});
