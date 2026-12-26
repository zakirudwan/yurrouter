// YurShield Batch 2 — override store + route /api/yurshield/overrides.
// Token 128-bit, single-use, TTL 5 menit; raw override tidak pernah ada.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth/dashboardSession", () => ({
  getDashboardAuthSession: vi.fn(),
}));
vi.mock("@/lib/auth/mfaSession", () => ({
  isFullDashboardSession: vi.fn(),
}));

import { getDashboardAuthSession } from "@/lib/auth/dashboardSession";
import { isFullDashboardSession } from "@/lib/auth/mfaSession";
import {
  YURSHIELD_OVERRIDE_TTL_MS,
  YURSHIELD_OVERRIDE_TOKEN_BYTES,
  YURSHIELD_OVERRIDE_TOKEN_HEX_LENGTH,
  YURSHIELD_OVERRIDE_HEADER,
  createYurShieldOverride,
  consumeYurShieldOverride,
  peekYurShieldOverride,
  countActiveYurShieldOverrides,
  clearYurShieldOverridesForTest,
  extractYurShieldOverrideToken,
  YURSHIELD_OVERRIDE_MAX_ENTRIES,
} from "../../src/lib/yur/yurshield/overrides.js";
import { HEADER_OVERRIDE } from "../../src/lib/yur/yurshield/constants.js";
import { normalizeYurShieldSettings } from "../../src/lib/yur/yurshield/settings.js";

const overridesRoute = await import("../../src/app/api/yurshield/overrides/route.js");

function authRequest(token = "sesi-valid") {
  return {
    cookies: { get: () => (token ? { value: token } : undefined) },
    headers: new Headers(),
    url: "http://localhost/api/yurshield/overrides",
  };
}

beforeEach(() => {
  clearYurShieldOverridesForTest();
  vi.clearAllMocks();
});

describe("override store", () => {
  it("token 128-bit hex, TTL 5 menit, single-use, header benar", () => {
    const now = 1_700_000_000_000;
    const o = createYurShieldOverride({ reason: "uji", now });
    expect(o.token).toMatch(new RegExp(`^[0-9a-f]{${YURSHIELD_OVERRIDE_TOKEN_HEX_LENGTH}}$`));
    expect(YURSHIELD_OVERRIDE_TOKEN_BYTES).toBe(16);
    expect(o.ttlMs).toBe(YURSHIELD_OVERRIDE_TTL_MS);
    expect(o.ttlMs).toBe(5 * 60 * 1000);
    expect(o.expiresAt).toBe(new Date(now + 300_000).toISOString());
    expect(o.singleUse).toBe(true);
    expect(o.header).toBe(HEADER_OVERRIDE);
    expect(YURSHIELD_OVERRIDE_HEADER).toBe("x-yurrouter-yurshield-override");
    expect(countActiveYurShieldOverrides(now)).toBe(1);
  });

  it("consume sekali berhasil, percobaan kedua null (single-use)", () => {
    const now = 1_700_000_000_000;
    const o = createYurShieldOverride({ reason: "uji", now });
    expect(peekYurShieldOverride(o.token, { now })).toBe(true);
    const consumed = consumeYurShieldOverride(o.token, { now });
    expect(consumed).toMatchObject({ reason: "uji" });
    expect(peekYurShieldOverride(o.token, { now })).toBe(false);
    expect(consumeYurShieldOverride(o.token, { now })).toBeNull();
  });

  it("token kedaluwarsa (> 5 menit) ditolak dan terhapus", () => {
    const now = 1_700_000_000_000;
    const o = createYurShieldOverride({ now });
    expect(consumeYurShieldOverride(o.token, { now: now + 300_001 })).toBeNull();
    expect(countActiveYurShieldOverrides(now + 300_001)).toBe(0);
  });

  it("tepat di batas TTL masih ditolak (expiresAt <= now)", () => {
    const now = 1_700_000_000_000;
    const o = createYurShieldOverride({ now });
    expect(consumeYurShieldOverride(o.token, { now: now + 300_000 })).toBeNull();
  });

  it("token invalid/bukan hex 32 ditolak", () => {
    for (const bad of [null, undefined, "", "abc", "z".repeat(32), "a".repeat(31), "a".repeat(33), 123]) {
      expect(consumeYurShieldOverride(bad)).toBeNull();
    }
  });

  it("token dikonsumsi walau provider/model tidak cocok (anti-replay)", () => {
    const now = 1_700_000_000_000;
    const o = createYurShieldOverride({ providerId: "openai", model: "gpt-4o", now });
    expect(consumeYurShieldOverride(o.token, { now, providerId: "anthropic" })).toBeNull();
    expect(consumeYurShieldOverride(o.token, { now, providerId: "openai", model: "gpt-4o" })).toBeNull();
  });

  it("provider/model cocok → berhasil", () => {
    const now = 1_700_000_000_000;
    const o = createYurShieldOverride({ providerId: "openai", model: "gpt-4o", now });
    expect(consumeYurShieldOverride(o.token, { now, providerId: "openai", model: "gpt-4o" })).toMatchObject({
      providerId: "openai",
      model: "gpt-4o",
    });
  });

  it("TTL yang diminta tidak bisa melebihi 5 menit", () => {
    const o = createYurShieldOverride({ ttlMs: 60 * 60 * 1000 });
    expect(o.ttlMs).toBe(YURSHIELD_OVERRIDE_TTL_MS);
  });

  it("override tidak pernah mengaktifkan raw override di settings", () => {
    const s = normalizeYurShieldSettings({ yurshieldAllowRawOverride: true });
    expect(s.yurshieldAllowRawOverride).toBe(false);
    const o = createYurShieldOverride();
    expect(o).not.toHaveProperty("allowRaw");
    expect(o.allowRawOverride).toBeUndefined();
  });

  it("kapasitas maksimum membuang entri tertua", () => {
    const now = 1_700_000_000_000;
    const first = createYurShieldOverride({ now });
    for (let i = 1; i <= YURSHIELD_OVERRIDE_MAX_ENTRIES; i++) {
      createYurShieldOverride({ now: now + i });
    }
    expect(countActiveYurShieldOverrides(now + YURSHIELD_OVERRIDE_MAX_ENTRIES)).toBe(
      YURSHIELD_OVERRIDE_MAX_ENTRIES
    );
    expect(peekYurShieldOverride(first.token, { now })).toBe(false);
  });

  it("extractYurShieldOverrideToken membaca header case-insensitive (Headers maupun objek)", () => {
    const headers = new Headers({ "x-yurrouter-yurshield-override": "abc123" });
    expect(extractYurShieldOverrideToken({ headers })).toBe("abc123");
    expect(extractYurShieldOverrideToken({ headers: { "X-YurRouter-YurShield-Override": "def" } })).toBe("def");
    expect(extractYurShieldOverrideToken({ headers: {} })).toBeNull();
    expect(extractYurShieldOverrideToken(null)).toBeNull();
  });
});

describe("route /api/yurshield/overrides", () => {
  it("POST tanpa sesi → 401", async () => {
    getDashboardAuthSession.mockResolvedValue(null);
    const res = await overridesRoute.POST(new Request("http://localhost/api/yurshield/overrides", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "uji" }),
    }));
    expect(res.status).toBe(401);
  });

  it("GET tanpa sesi → 401", async () => {
    getDashboardAuthSession.mockResolvedValue(null);
    const res = await overridesRoute.GET(authRequest(null));
    expect(res.status).toBe(401);
  });

  it("POST sesi pending MFA (403) → 403", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(false);
    const res = await overridesRoute.POST(new Request("http://localhost/api/yurshield/overrides", {
      method: "POST",
      body: JSON.stringify({}),
    }));
    expect(res.status).toBe(403);
  });

  it("POST sesi penuh → 201, token 128-bit muncul sekali, header no-store", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(true);
    const res = await overridesRoute.POST(new Request("http://localhost/api/yurshield/overrides", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "uji integrasi", providerId: "openai" }),
    }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    expect(json.token).toMatch(/^[0-9a-f]{32}$/);
    expect(json.singleUse).toBe(true);
    expect(json.expiresAt).toBeTruthy();
  });

  it("POST body JSON invalid / non-secret tipe salah → 400", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(true);
    const badJson = await overridesRoute.POST(new Request("http://localhost/api/yurshield/overrides", {
      method: "POST", body: "{bukan json",
    }));
    expect(badJson.status).toBe(400);
    const badType = await overridesRoute.POST(new Request("http://localhost/api/yurshield/overrides", {
      method: "POST", body: JSON.stringify({ reason: 123 }),
    }));
    expect(badType.status).toBe(400);
    const tooLong = await overridesRoute.POST(new Request("http://localhost/api/yurshield/overrides", {
      method: "POST", body: JSON.stringify({ providerId: "x".repeat(161) }),
    }));
    expect(tooLong.status).toBe(400);
  });

  it("GET sesi penuh → metadata saja tanpa token", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(true);
    const res = await overridesRoute.GET(authRequest());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.allowRawOverride).toBe(false);
    expect(json.singleUse).toBe(true);
    expect(json.ttlMs).toBe(300_000);
    expect(json).not.toHaveProperty("token");
    expect(JSON.stringify(json)).not.toMatch(/[0-9a-f]{32}/);
  });
});
