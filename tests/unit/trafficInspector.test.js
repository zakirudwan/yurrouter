// YurRouter Fase D (item 35) — unit test Traffic Inspector: redaksi
// dipertahankan, gate MFA (401 tanpa sesi / 403 sesi tanpa MFA saat MFA
// aktif), filter bekerja, kaitan routing heuristik.
//
// Modul auth di-mock supaya impor tidak menyentuh JWT secret / DB sungguhan;
// yang diuji di sini adalah keputusan murni (classifyTrafficSession) dan
// pemakaian keputusannya di authorizeTrafficInspector.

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
  authorizeTrafficInspector,
  classifyTrafficSession,
  matchRoutingForRequest,
  parseTrafficId,
  parseTrafficParams,
  redactRequestDetail,
  toTrafficRequest,
  toTrafficRouting,
} from "../../src/lib/yur/trafficInspector.js";

function fakeRequest(token) {
  return { cookies: { get: () => (token ? { value: token } : undefined) } };
}

describe("classifyTrafficSession (gate MFA)", () => {
  it("tanpa payload → 401", () => {
    expect(classifyTrafficSession(null, false).status).toBe(401);
    expect(classifyTrafficSession(null, true).status).toBe(401);
  });
  it("token tanpa klaim authenticated → 401", () => {
    expect(classifyTrafficSession({ mfaPending: true }, true).status).toBe(401);
    expect(classifyTrafficSession({ authenticated: false }, false).status).toBe(401);
  });
  it("sesi password tanpa totpVerified saat MFA aktif → 403", () => {
    expect(classifyTrafficSession({ authenticated: true }, true)).toEqual({
      status: 403,
      error: expect.stringContaining("MFA"),
    });
  });
  it("sesi password tanpa totpVerified saat MFA mati → 200", () => {
    expect(classifyTrafficSession({ authenticated: true }, false).status).toBe(200);
  });
  it("totpVerified → 200 walau MFA aktif", () => {
    expect(classifyTrafficSession({ authenticated: true, totpVerified: true }, true).status).toBe(200);
  });
  it("token OIDC tanpa totpVerified saat MFA aktif → 403 (item 27b); token SAML juga 403 (celah SAML ditutup)", () => {
    expect(classifyTrafficSession({ authenticated: true, oidc: true }, true)).toEqual({
      status: 403,
      error: expect.stringContaining("MFA"),
    });
    expect(classifyTrafficSession({ authenticated: true, oidc: true }, false).status).toBe(200);
    expect(classifyTrafficSession({ authenticated: true, oidc: true, totpVerified: true }, true).status).toBe(200);
    expect(classifyTrafficSession({ authenticated: true, saml: true }, true)).toEqual({
      status: 403,
      error: expect.stringContaining("MFA"),
    });
    expect(classifyTrafficSession({ authenticated: true, saml: true }, false).status).toBe(200);
    expect(classifyTrafficSession({ authenticated: true, saml: true, totpVerified: true }, true).status).toBe(200);
  });
});

describe("authorizeTrafficInspector (route)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("tanpa cookie → 401", async () => {
    getDashboardAuthSession.mockResolvedValue(null);
    const r = await authorizeTrafficInspector(fakeRequest(null));
    expect(r.status).toBe(401);
  });
  it("token pending MFA (tanpa authenticated) → 401, bukan 403", async () => {
    getDashboardAuthSession.mockResolvedValue({ mfaPending: true });
    const r = await authorizeTrafficInspector(fakeRequest("pending"));
    expect(r.status).toBe(401);
  });
  it("sesi penuh → 200", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true, totpVerified: true });
    isFullDashboardSession.mockResolvedValue(true);
    const r = await authorizeTrafficInspector(fakeRequest("tok"));
    expect(r.status).toBe(200);
  });
  it("sesi valid tapi belum MFA → 403", async () => {
    getDashboardAuthSession.mockResolvedValue({ authenticated: true });
    isFullDashboardSession.mockResolvedValue(false);
    const r = await authorizeTrafficInspector(fakeRequest("tok"));
    expect(r.status).toBe(403);
  });
});

describe("parseTrafficParams (filter)", () => {
  const params = (q) => new URLSearchParams(q);
  it("default page 1, pageSize 20", () => {
    expect(parseTrafficParams(params("")).filters).toEqual({ page: 1, pageSize: 20 });
  });
  it("meneruskan filter provider/model/status/tanggal", () => {
    const { filters } = parseTrafficParams(
      params("provider=antigravity&model=gemini-2.5-flash&status=ok&startDate=2026-12-01&endDate=2026-12-02")
    );
    expect(filters.provider).toBe("antigravity");
    expect(filters.model).toBe("gemini-2.5-flash");
    expect(filters.status).toBe("ok");
    expect(filters.startDate).toBe("2026-12-01");
    expect(filters.endDate).toBe("2026-12-02");
  });
  it("page < 1 → 400", () => {
    expect(parseTrafficParams(params("page=0")).status).toBe(400);
  });
  it("pageSize > 100 → 400", () => {
    expect(parseTrafficParams(params("pageSize=101")).status).toBe(400);
  });
});

describe("redactRequestDetail (tidak ada payload mentah yang lolos)", () => {
  it("keempat kunci payload menjadi {redacted:true}", () => {
    const d = redactRequestDetail({
      id: "x",
      request: { messages: [{ content: "RAHASIA-PROMPT" }] },
      providerRequest: { body: "RAHASIA" },
      providerResponse: { text: "RAHASIA" },
      response: { content: "RAHASIA" },
      tokens: { prompt_tokens: 5 },
    });
    for (const k of ["request", "providerRequest", "providerResponse", "response"]) {
      expect(d[k]).toEqual({ redacted: true });
    }
    expect(JSON.stringify(d)).not.toContain("RAHASIA");
    expect(d.tokens).toEqual({ prompt_tokens: 5 });
  });
});

describe("toTrafficRequest / toTrafficRouting", () => {
  it("baris usage: id usage-<n>, latensi null (tidak disimpan), payload teredaksi", () => {
    const row = toTrafficRequest({
      id: 7, timestamp: "2026-12-02T05:00:00.000Z", provider: "antigravity",
      model: "gemini-2.5-flash", connectionId: "c1", apiKeyMasked: "sk-***abcd",
      endpoint: "chat", cost: 0.001, status: "ok",
      tokens: { prompt_tokens: 10, completion_tokens: 20 },
    });
    expect(row.id).toBe("usage-7");
    expect(row.latencyMs).toBeNull();
    expect(row.promptTokens).toBe(10);
    expect(row.completionTokens).toBe(20);
    expect(row.apiKeyMasked).toBe("sk-***abcd");
    expect(row).not.toHaveProperty("apiKey");
    expect(row.request).toEqual({ redacted: true });
    expect(row.response).toEqual({ redacted: true });
  });
  it("baris routing: strategi + alasan + model terpilih dipertahankan", () => {
    const d = toTrafficRouting({
      id: 3, createdAt: "2026-12-02T05:00:00.000Z", mode: "live", strategy: "smart",
      tier: "light", score: 8, reasons: ["murah"], chosenModel: "gemini-2.5-flash",
      actualModel: "gemini-2.5-flash", outcome: "ok", latencyMs: 1234,
    });
    expect(d.id).toBe("routing-3");
    expect(d.strategy).toBe("smart");
    expect(d.reasons).toEqual(["murah"]);
    expect(d.latencyMs).toBe(1234);
  });
});

describe("matchRoutingForRequest (heuristik)", () => {
  const req = { timestamp: "2026-12-02T05:00:00.000Z", model: "gemini-2.5-flash" };
  const dec = (id, createdAt, chosenModel) => ({ id, createdAt, chosenModel, actualModel: chosenModel });
  it("cocok bila model sama + waktu dekat", () => {
    const out = matchRoutingForRequest(req, [dec(1, "2026-12-02T05:00:30.000Z", "gemini-2.5-flash")]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("routing-1");
  });
  it("tidak cocok bila model beda", () => {
    expect(matchRoutingForRequest(req, [dec(1, "2026-12-02T05:00:30.000Z", "gpt-5")])).toHaveLength(0);
  });
  it("tidak cocok bila di luar jendela ±2 menit", () => {
    expect(matchRoutingForRequest(req, [dec(1, "2026-12-02T05:05:00.000Z", "gemini-2.5-flash")])).toHaveLength(0);
  });
  it("diurutkan dari yang terdekat waktunya", () => {
    const out = matchRoutingForRequest(req, [
      dec(1, "2026-12-02T05:01:30.000Z", "gemini-2.5-flash"),
      dec(2, "2026-12-02T05:00:05.000Z", "gemini-2.5-flash"),
    ]);
    expect(out.map((d) => d.id)).toEqual(["routing-2", "routing-1"]);
  });
});

describe("parseTrafficId", () => {
  it("mengenali ketiga jenis id", () => {
    expect(parseTrafficId("usage-12")).toEqual({ kind: "usage", raw: "12" });
    expect(parseTrafficId("details-abc-123")).toEqual({ kind: "details", raw: "abc-123" });
    expect(parseTrafficId("routing-4")).toEqual({ kind: "routing", raw: "4" });
  });
  it("menolak format lain", () => {
    expect(parseTrafficId("12")).toBeNull();
    expect(parseTrafficId("foo-1")).toBeNull();
    expect(parseTrafficId(null)).toBeNull();
  });
});
