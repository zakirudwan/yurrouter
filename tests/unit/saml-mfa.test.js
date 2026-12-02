// YurRouter — perbaikan celah SAML melewati MFA (cermin item 27b untuk OIDC).
//
// Yang diuji di sini adalah celah yang ditutup: login SAML tidak boleh
// melewati TOTP begitu saja — token SAML tanpa totpVerified bukan sesi penuh
// saat MFA aktif, klaim SAML ikut terbawa lewat token pending ke sesi penuh
// (cermin buildFullSessionClaims di POST /api/auth/mfa/verify), dan gate
// Traffic Inspector menolak sesi SAML tanpa MFA saat MFA aktif.
// Tanpa IdP SAML asli: ACS tidak dipanggil di sini — yang diuji adalah
// keputusan sesi + pembawa klaim, sama seperti item 27b untuk OIDC.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  isMfaEnabled: vi.fn(),
}));

vi.mock("@/lib/auth/mfaState", () => ({
  isMfaEnabled: mocks.isMfaEnabled,
}));

import { classifyTrafficSession } from "../../src/lib/yur/trafficInspector.js";

let createDashboardAuthToken;
let createMfaPendingToken;
let verifyMfaPendingToken;
let getMfaPendingTokenPayload;
let isFullDashboardSession;

beforeAll(async () => {
  vi.stubEnv("JWT_SECRET", "saml-mfa-test-secret-yang-cukup-panjang-0123456789");
  const dashboardSession = await import("@/lib/auth/dashboardSession");
  createDashboardAuthToken = dashboardSession.createDashboardAuthToken;
  createMfaPendingToken = dashboardSession.createMfaPendingToken;
  verifyMfaPendingToken = dashboardSession.verifyMfaPendingToken;
  getMfaPendingTokenPayload = dashboardSession.getMfaPendingTokenPayload;
  ({ isFullDashboardSession } = await import("@/lib/auth/mfaSession"));
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("isFullDashboardSession — token SAML vs MFA", () => {
  it("token SAML tanpa totpVerified + MFA AKTIF → BUKAN sesi penuh (celah ditutup)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(true);
    const token = await createDashboardAuthToken({
      saml: true,
      samlEmail: "s@example.com",
      samlName: "SAML User",
    });
    expect(await isFullDashboardSession(token)).toBe(false);
  });

  it("token SAML tanpa totpVerified + MFA mati → sesi penuh (tanpa regresi)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(false);
    const token = await createDashboardAuthToken({ saml: true, samlEmail: "s@example.com" });
    expect(await isFullDashboardSession(token)).toBe(true);
  });

  it("token SAML + totpVerified + MFA aktif → sesi penuh (jalur ACS→MFA→verify)", async () => {
    mocks.isMfaEnabled.mockResolvedValue(true);
    const token = await createDashboardAuthToken({
      saml: true,
      samlEmail: "s@example.com",
      totpVerified: true,
    });
    expect(await isFullDashboardSession(token)).toBe(true);
  });
});

describe("token pending MFA membawa klaim SAML", () => {
  it("create → payload bawa klaim SAML; verify true; token sesi penuh BUKAN token pending", async () => {
    const pending = await createMfaPendingToken({
      saml: true,
      samlEmail: "saml@example.com",
      samlName: "SAML User",
    });
    expect(await verifyMfaPendingToken(pending)).toBe(true);
    const payload = await getMfaPendingTokenPayload(pending);
    expect(payload.saml).toBe(true);
    expect(payload.samlEmail).toBe("saml@example.com");
    expect(payload.samlName).toBe("SAML User");
    expect(payload.authenticated).toBeUndefined();

    const full = await createDashboardAuthToken({ saml: true });
    expect(await verifyMfaPendingToken(full)).toBe(false);
    expect(await getMfaPendingTokenPayload(full)).toBeNull();
  });
});

describe("classifyTrafficSession — token SAML vs MFA", () => {
  it("token SAML tanpa totpVerified saat MFA aktif → 403", () => {
    expect(classifyTrafficSession({ authenticated: true, saml: true }, true)).toEqual({
      status: 403,
      error: expect.stringContaining("MFA"),
    });
  });

  it("token SAML tanpa totpVerified saat MFA mati → 200", () => {
    expect(classifyTrafficSession({ authenticated: true, saml: true }, false).status).toBe(200);
  });

  it("token SAML + totpVerified → 200 walau MFA aktif", () => {
    expect(classifyTrafficSession({ authenticated: true, saml: true, totpVerified: true }, true).status).toBe(200);
  });
});
