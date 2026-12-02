// Grup B — wiring gate H3 (export, webhooks/test, evals/run) + limiter M9
// (endpoint uji webhook). Gate diuji di level route (bukan hanya lib):
// tanpa sesi penuh authorizeTrafficInspector 401 → route 401 dan handler
// di bawahnya tidak jalan. Limiter diuji lewat POST webhooks/test sungguhan
// (dengan fetch webhook di-mock).
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  getSettings: vi.fn(),
  getClientIp: vi.fn(() => "1.2.3.4"),
  deliverWebhookOnce: vi.fn(),
  buildWebhookEvent: vi.fn((e) => ({ ...e, event: e.event || "webhook.test" })),
  getWebhookConfig: vi.fn(async () => ({ enabled: true, url: "https://example.com/hook" })),
  runEval: vi.fn(async () => ({ score: 90 })),
  getUsageHistory: vi.fn(),
  getRequestDetails: vi.fn(),
  listRoutingDecisions: vi.fn(),
}));

class FakeResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.init = init;
    this.status = init?.status || 200;
    this.headers = new Headers(init?.headers || {});
  }
  static json(body, init = {}) {
    return new FakeResponse(JSON.stringify(body), { status: init?.status || 200, headers: init?.headers });
  }
}

vi.mock("next/server", () => ({ NextResponse: FakeResponse }));
vi.mock("@/lib/yur/trafficInspector", () => ({ authorizeTrafficInspector: mocks.authorize }));
vi.mock("@/lib/db/index.js", () => ({
  getSettings: mocks.getSettings,
  getUsageHistory: mocks.getUsageHistory,
  getRequestDetails: mocks.getRequestDetails,
  listRoutingDecisions: mocks.listRoutingDecisions,
}));
vi.mock("@/lib/auth/loginLimiter", () => ({ getClientIp: mocks.getClientIp }));
vi.mock("@/lib/yur/webhookBus.js", () => ({
  buildWebhookEvent: mocks.buildWebhookEvent,
  getWebhookConfig: mocks.getWebhookConfig,
  WEBHOOK_EVENTS: ["webhook.test"],
  WEBHOOK_EVENT_LABELS: { "webhook.test": "Test" },
}));
vi.mock("@/lib/yur/webhookDispatch.js", () => ({ deliverWebhookOnce: mocks.deliverWebhookOnce }));
vi.mock("@/lib/yur/evals.js", () => ({ runEval: mocks.runEval }));

function fakeRequest({ url = "http://127.0.0.1:20129/x", body = {} } = {}) {
  return {
    url,
    headers: new Headers(),
    cookies: { get: () => ({ value: "tok-sesi-penuh" }) },
    json: async () => body,
  };
}

function readJson(res) {
  return JSON.parse(res.body);
}

describe("H3 — gate sesi penuh di route", () => {
  let exportGET;
  let webhookGET;
  let webhookPOST;
  let evalsPOST;
  let resetWebhookTestLimiter;

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue({ status: 200 });
    mocks.getSettings.mockResolvedValue({ webhookUrl: "https://example.com/hook", webhookSecret: "s3cr3t" });
    mocks.deliverWebhookOnce.mockResolvedValue({ ok: true, status: 200 });
    ({ GET: exportGET } = await import("../../src/app/api/usage/export/route.js"));
    ({ GET: webhookGET, POST: webhookPOST, resetWebhookTestLimiter } = await import("../../src/app/api/yur/webhooks/test/route.js"));
    ({ POST: evalsPOST } = await import("../../src/app/api/yur/evals/run/route.js"));
    resetWebhookTestLimiter();
  });

  it("export GET tanpa sesi → 401, DB tidak disentuh", async () => {
    mocks.authorize.mockResolvedValue({ status: 401, error: "Unauthorized" });
    const res = await exportGET(fakeRequest({ url: "http://127.0.0.1:20129/api/usage/export?source=usage&format=csv" }));
    expect(res.status).toBe(401);
    expect(mocks.getUsageHistory).not.toHaveBeenCalled();
    expect(mocks.listRoutingDecisions).not.toHaveBeenCalled();
  });

  it("export GET sesi tanpa MFA saat MFA aktif → 403", async () => {
    mocks.authorize.mockResolvedValue({ status: 403, error: "MFA diperlukan: selesaikan verifikasi TOTP dulu" });
    const res = await exportGET(fakeRequest({ url: "http://127.0.0.1:20129/api/usage/export?source=usage&format=csv" }));
    expect(res.status).toBe(403);
  });

  it("export GET sesi penuh → 200 + header X-Export-Limit = limit aktual (L2)", async () => {
    const res = await exportGET(fakeRequest({ url: "http://127.0.0.1:20129/api/usage/export?source=usage&format=csv&limit=25" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Export-Limit")).toBe("25");
  });

  it("export GET tanpa param limit → header = 10000 (default aktual)", async () => {
    const res = await exportGET(fakeRequest({ url: "http://127.0.0.1:20129/api/usage/export?source=usage&format=json" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Export-Limit")).toBe("10000");
  });

  it("webhooks/test GET tanpa sesi → 401", async () => {
    mocks.authorize.mockResolvedValue({ status: 401, error: "Unauthorized" });
    const res = await webhookGET(fakeRequest());
    expect(res.status).toBe(401);
    expect(mocks.getWebhookConfig).not.toHaveBeenCalled();
  });

  it("webhooks/test POST tanpa sesi → 401, webhook tidak dikirim", async () => {
    mocks.authorize.mockResolvedValue({ status: 401, error: "Unauthorized" });
    const res = await webhookPOST(fakeRequest());
    expect(res.status).toBe(401);
    expect(mocks.deliverWebhookOnce).not.toHaveBeenCalled();
  });

  it("evals/run POST tanpa sesi → 401, eval tidak jalan", async () => {
    mocks.authorize.mockResolvedValue({ status: 401, error: "Unauthorized" });
    const res = await evalsPOST(fakeRequest({ body: { provider: "ag", model: "m" } }));
    expect(res.status).toBe(401);
    expect(mocks.runEval).not.toHaveBeenCalled();
  });

  it("evals/run POST sesi penuh → runEval jalan", async () => {
    const res = await evalsPOST(fakeRequest({ body: { provider: "ag", model: "m" } }));
    expect(res.status).toBe(200);
    expect(mocks.runEval).toHaveBeenCalledWith({ provider: "ag", model: "m", maxQuestions: undefined });
  });
});

describe("M9 — rate limit + konkurensi endpoint uji webhook", () => {
  let webhookPOST;
  let resetWebhookTestLimiter;

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue({ status: 200 });
    mocks.getSettings.mockResolvedValue({ webhookUrl: "https://example.com/hook", webhookSecret: "s3cr3t" });
    mocks.deliverWebhookOnce.mockResolvedValue({ ok: true, status: 200 });
    ({ POST: webhookPOST, resetWebhookTestLimiter } = await import("../../src/app/api/yur/webhooks/test/route.js"));
    resetWebhookTestLimiter();
  });

  it("10 percobaan/menit lolos, ke-11 → 429 + Retry-After", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await webhookPOST(fakeRequest());
      expect(res.status, `percobaan ${i + 1}`).toBe(200);
    }
    const res = await webhookPOST(fakeRequest());
    expect(res.status).toBe(429);
    expect(readJson(res).error).toMatch(/10\/menit/);
    expect(res.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(mocks.deliverWebhookOnce).toHaveBeenCalledTimes(10);
  });

  it("maks 2 bersamaan: ke-3 saat 2 sedang jalan → 429, slot dilepas setelah selesai", async () => {
    const resolvers = [];
    mocks.deliverWebhookOnce.mockImplementation(() => new Promise((r) => { resolvers.push(() => r({ ok: true, status: 200 })); }));
    const p1 = webhookPOST(fakeRequest());
    const p2 = webhookPOST(fakeRequest());
    // Beri event loop kesempatan menjalankan kedua handler sampai ke fetch.
    await new Promise((r) => setTimeout(r, 10));
    const res3 = await webhookPOST(fakeRequest());
    expect(res3.status).toBe(429);
    expect(readJson(res3).error).toMatch(/bersamaan/);
    expect(resolvers).toHaveLength(2);
    resolvers.forEach((fn) => fn());
    await expect(p1).resolves.toMatchObject({ status: 200 });
    await expect(p2).resolves.toMatchObject({ status: 200 });
    // Slot sudah dilepas → percobaan berikut lolos.
    mocks.deliverWebhookOnce.mockResolvedValue({ ok: true, status: 200 });
    const res4 = await webhookPOST(fakeRequest());
    expect(res4.status).toBe(200);
  });
});

describe("M9 — createWebhookTestLimiter (murni)", () => {
  it("window geser: hit lama keluar jendela → boleh lagi", async () => {
    const { createWebhookTestLimiter, WEBHOOK_TEST_RATE_WINDOW_MS } = await import("../../src/app/api/yur/webhooks/test/route.js");
    const lim = createWebhookTestLimiter();
    const t0 = 1_000_000;
    for (let i = 0; i < 10; i++) {
      expect(lim.check("k", t0 + i).allowed).toBe(true);
      lim.release("k");
    }
    expect(lim.check("k", t0 + 11).allowed).toBe(false);
    expect(lim.check("k", t0 + WEBHOOK_TEST_RATE_WINDOW_MS + 1).allowed).toBe(true);
  });
});
