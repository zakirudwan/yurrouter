// Fix A (19 Des 2026): 403 model_not_allowed permanen diteruskan apa
// adanya, tanpa lock 120 detik, karantina model+koneksi sampai config
// berubah. Klasifikasi hanya dari kode terstruktur upstream.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ connections: [] }));
const dbMocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  validateApiKey: vi.fn(),
  getSettings: vi.fn(),
  getProxyPools: vi.fn(),
}));

vi.mock("@/lib/localDb", () => dbMocks);
vi.mock("@/lib/network/connectionProxy", () => ({
  pickProxyPoolId: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => provider,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));

const {
  checkFallbackError, classifyPermanentModelError,
} = await import("../../open-sse/services/accountFallback.js");
const { parseUpstreamError, createErrorResult } =
  await import("../../open-sse/utils/error.js");
const { handleComboChat, resetComboRotation } =
  await import("../../open-sse/services/combo.js");
const { getProviderCredentials, markAccountUnavailable } =
  await import("../../src/sse/services/auth.js");
// Executor ASLI jalur produksi hdpl (provider tanpa executor khusus =
// DefaultExecutor, parseError warisan BaseExecutor tanpa field code).
const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
const { BaseExecutor } = await import("../../open-sse/executors/base.js");

const log = { info() {}, warn() {}, error() {}, debug() {} };
const deniedBody = (code = "model_not_allowed") => new Response(
  JSON.stringify({ error: { message: "model not in your plan", code } }),
  { status: 403, headers: { "Content-Type": "application/json" } },
);

beforeEach(() => {
  vi.clearAllMocks();
  resetComboRotation();
  state.connections = [{
    id: "hdpl-1", provider: "hdpl", name: "bansos", isActive: true,
    apiKey: "key-1", backoffLevel: 0,
    providerSpecificData: { baseUrl: "https://hdpl.example/v1" },
  }, {
    id: "inf-1", provider: "inferway", name: "inferway", isActive: true,
    apiKey: "key-2", backoffLevel: 0, providerSpecificData: {},
  }];
  dbMocks.getProviderConnections.mockImplementation(async ({ provider } = {}) =>
    state.connections.filter((c) => !provider || c.provider === provider));
  dbMocks.updateProviderConnection.mockImplementation(async (id, data) => {
    const conn = state.connections.find((c) => c.id === id);
    Object.assign(conn, data);
    return conn;
  });
  dbMocks.getSettings.mockResolvedValue({});
  dbMocks.getProxyPools.mockResolvedValue([]);
});

describe("klasifikasi permanen anti-spoof", { timeout: 20000 }, () => {
  it("403 + kode terstruktur model_not_allowed = permanen, cooldown 0", () => {
    expect(classifyPermanentModelError(403, "model_not_allowed"))
      .toBe("model_not_allowed");
    expect(checkFallbackError(403, "model not in your plan", 0, "hdpl",
      undefined, "model_not_allowed")).toEqual({
      shouldFallback: true, cooldownMs: 0, permanent: true,
      errorCode: "model_not_allowed", modelScoped: true,
    });
  });

  it("teks bebas model_not_allowed tanpa kode terstruktur TIDAK permanen", () => {
    const r = checkFallbackError(403,
      "user said model_not_allowed overloaded rate limit", 0, "hdpl");
    expect(r.permanent).toBeUndefined();
    expect(r.cooldownMs).toBeGreaterThan(0);
  });

  it("kode permanen di status lain tidak permanen; 503/429 perilaku lama", () => {
    expect(classifyPermanentModelError(503, "model_not_allowed")).toBeNull();
    expect(checkFallbackError(503, "upstream exploded").cooldownMs).toBe(30000);
    expect(checkFallbackError(429, "rate limit", 0).cooldownMs).toBe(2000);
    expect(checkFallbackError(403, "forbidden").cooldownMs).toBe(120000);
  });

  it("parseUpstreamError mengambil kode dari error.code, bukan message", async () => {
    const spoof = await parseUpstreamError(new Response(JSON.stringify({
      error: { message: "model_not_allowed", code: "something_else" },
    }), { status: 403 }));
    expect(spoof.errorCode).toBe("something_else");
    expect(classifyPermanentModelError(spoof.statusCode, spoof.errorCode)).toBeNull();

    const real = await parseUpstreamError(deniedBody());
    expect(real).toMatchObject({ statusCode: 403, errorCode: "model_not_allowed" });
  });

  it("createErrorResult: 403 + kode apa adanya, tanpa retry-after palsu", async () => {
    const result = createErrorResult(403, "[403]: model not in your plan",
      undefined, { "retry-after": "120", "x-should-retry": "true" },
      "model_not_allowed");
    expect(result.status).toBe(403);
    expect(result.errorCode).toBe("model_not_allowed");
    expect(result.response.headers.get("retry-after")).toBeNull();
    const body = await result.response.json();
    expect(body.error.code).toBe("model_not_allowed");
    expect(body.error.message).toContain("model not in your plan");
  });

  // REVISE P0: chatCore SELALU memanggil parseUpstreamError dgn executor;
  // BaseExecutor.parseError tidak mengembalikan code, jadi cabang executor
  // wajib mengekstrak kode terstruktur dari bodyText sendiri. Tanpa itu
  // hdpl (DefaultExecutor) tetap lock 120 detik + dibungkus 503.
  it("executor asli Default/Base: kode terstruktur tetap terbaca", async () => {
    for (const executor of [new DefaultExecutor("hdpl"),
      new BaseExecutor("hdpl", {})]) {
      const parsed = await parseUpstreamError(deniedBody(), executor);
      expect(parsed).toMatchObject({
        statusCode: 403, errorCode: "model_not_allowed",
        message: "model not in your plan",
      });
      expect(classifyPermanentModelError(parsed.statusCode, parsed.errorCode))
        .toBe("model_not_allowed");
      expect(checkFallbackError(parsed.statusCode, parsed.message, 0, "hdpl",
        undefined, parsed.errorCode).cooldownMs).toBe(0);
    }
    // Bentuk top-level {code, message} juga terstruktur.
    const top = await parseUpstreamError(new Response(JSON.stringify({
      code: "model_not_allowed", message: "not in plan",
    }), { status: 403 }), new DefaultExecutor("hdpl"));
    expect(top).toMatchObject({
      errorCode: "model_not_allowed", message: "not in plan",
    });
  });

  it("executor asli anti-spoof: message saja / kode non-string tidak permanen", async () => {
    const executor = new DefaultExecutor("hdpl");
    const spoof = await parseUpstreamError(new Response(JSON.stringify({
      error: { message: "model_not_allowed", code: "something_else" },
    }), { status: 403 }), executor);
    expect(spoof.errorCode).toBe("something_else");
    expect(classifyPermanentModelError(403, spoof.errorCode)).toBeNull();

    const noCode = await parseUpstreamError(new Response(JSON.stringify({
      error: { message: "model_not_allowed model_not_in_plan" },
    }), { status: 403 }), executor);
    expect(noCode.errorCode).toBeNull();

    const numeric = await parseUpstreamError(new Response(JSON.stringify({
      error: { message: "denied", code: 403 },
    }), { status: 403 }), executor);
    expect(numeric.errorCode).toBeNull();
  });

  it("kode+message khusus executor menang atas body terstruktur", async () => {
    const executor = {
      parseError: () => ({
        status: 403, message: "pesan khusus provider",
        code: "model_access_denied",
      }),
    };
    const parsed = await parseUpstreamError(deniedBody(), executor);
    expect(parsed).toMatchObject({
      errorCode: "model_access_denied", message: "pesan khusus provider",
    });
  });

  it("permanen: anthropic-ratelimit-*-reset ikut distrip, 429 tetap", async () => {
    const headers = {
      "retry-after": "120", "x-should-retry": "true",
      "anthropic-ratelimit-unified-reset": "1790000000",
      "anthropic-ratelimit-requests-reset": "2026-12-19T22:00:00Z",
      "anthropic-ratelimit-unified-status": "rejected",
    };
    const denied = createErrorResult(403, "[403]: model not in your plan",
      undefined, headers, "model_not_allowed");
    expect(denied.response.headers.get("retry-after")).toBeNull();
    expect(denied.response.headers.get("x-should-retry")).toBeNull();
    expect(denied.response.headers
      .get("anthropic-ratelimit-unified-reset")).toBeNull();
    expect(denied.response.headers
      .get("anthropic-ratelimit-requests-reset")).toBeNull();
    expect(denied.response.headers
      .get("anthropic-ratelimit-unified-status")).toBe("rejected");

    const limited = createErrorResult(429, "limited", undefined, headers,
      "rate_limit_exceeded");
    expect(limited.response.headers.get("retry-after")).toBe("120");
    expect(limited.response.headers
      .get("anthropic-ratelimit-unified-reset")).toBe("1790000000");
  });

  // Gap eksplisit (jangan perluas tanpa bukti log): model_not_found
  // BUKAN karantina permanen — bisa typo model/katalog berubah sesaat,
  // dan kode itu juga kode generik ERROR_TYPES 404. Perilaku lama:
  // lock 120 detik. Bukti permanen baru = keputusan terpisah.
  it("gap model_not_found: tidak permanen, lock lama 120 detik", () => {
    expect(classifyPermanentModelError(404, "model_not_found")).toBeNull();
    expect(classifyPermanentModelError(403, "model_not_found")).toBeNull();
    const r = checkFallbackError(404, "model not found", 0, "hdpl",
      undefined, "model_not_found");
    expect(r.permanent).toBeUndefined();
    expect(r.cooldownMs).toBe(120000);
  });
});

describe("karantina model+koneksi", { timeout: 20000 }, () => {
  it("mark: nol modelLock, karantina tersimpan, turn berikut tidak coba lagi", async () => {
    const marked = await markAccountUnavailable("hdpl-1", 403,
      "[403]: model not in your plan", "hdpl", "qwen4-35b-obliterated",
      null, "model_not_allowed");
    expect(marked).toMatchObject({
      shouldFallback: true, cooldownMs: 0, permanent: true,
      errorCode: "model_not_allowed",
    });
    const update = dbMocks.updateProviderConnection.mock.calls[0][1];
    expect(Object.keys(update).some((k) => k.startsWith("modelLock_"))).toBe(false);
    expect(update["modelQuarantine_qwen4-35b-obliterated"]).toBeTruthy();

    // Turn berikutnya: kredensial tidak diberikan (upstream tidak dicoba),
    // penolakan permanen dikembalikan untuk diteruskan ke klien.
    const next = await getProviderCredentials(
      "hdpl", null, "qwen4-35b-obliterated");
    expect(next.allRateLimited).toBe(true);
    expect(next.permanentDenied).toMatchObject({
      status: 403, code: "model_not_allowed",
    });
    expect(next.retryAfter ?? null).toBeNull();
  });

  it("model saudara + Inferway sehat tidak ikut terkarantina", async () => {
    await markAccountUnavailable("hdpl-1", 403, "denied", "hdpl",
      "qwen4-35b-obliterated", null, "model_not_allowed");
    const sibling = await getProviderCredentials("hdpl", null, "deepseek-chat");
    expect(sibling.connectionId).toBe("hdpl-1");
    const inferway = await getProviderCredentials("inferway", null, "qwen4-35b");
    expect(inferway.connectionId).toBe("inf-1");
  });

  it("config berubah (apiKey/baseUrl) menginvalidasi karantina", async () => {
    await markAccountUnavailable("hdpl-1", 403, "denied", "hdpl",
      "qwen4-35b-obliterated", null, "model_not_allowed");
    state.connections[0].apiKey = "key-baru-setelah-upgrade-paket";
    const afterKey = await getProviderCredentials(
      "hdpl", null, "qwen4-35b-obliterated");
    expect(afterKey.connectionId).toBe("hdpl-1");

    await markAccountUnavailable("hdpl-1", 403, "denied", "hdpl",
      "qwen4-35b-obliterated", null, "model_not_allowed");
    state.connections[0].providerSpecificData =
      { baseUrl: "https://hdpl-baru.example/v1" };
    const afterUrl = await getProviderCredentials(
      "hdpl", null, "qwen4-35b-obliterated");
    expect(afterUrl.connectionId).toBe("hdpl-1");
  });

  it("403 generik tetap lock 120 detik (perilaku lama)", async () => {
    const marked = await markAccountUnavailable("hdpl-1", 403,
      "forbidden", "hdpl", "deepseek-chat", null, null);
    expect(marked.cooldownMs).toBe(120000);
    expect(state.connections[0]["modelLock_deepseek-chat"]).toBeTruthy();
  });

  // Campuran karantina + lock sementara (dokumentasi perilaku):
  // karantina itu per model+koneksi, BUKAN vonis provider-wide. Bila
  // koneksi lain hanya terkunci sementara, dia masih bisa melayani
  // model ini setelah lock habis — jadi jawabannya tetap
  // allRateLimited + retryAfter lock tsb (handler membungkus 503),
  // BUKAN permanentDenied. permanentDenied hanya bila SEMUA koneksi
  // terkarantina, atau tidak ada lock sementara yang memberi waktu.
  it("campuran karantina+lock sementara: retryAfter lock, bukan permanen", async () => {
    const lockUntil = new Date(Date.now() + 60000).toISOString();
    state.connections.push({
      id: "hdpl-2", provider: "hdpl", name: "cadangan", isActive: true,
      apiKey: "key-2",
      "modelLock_qwen4-35b-obliterated": lockUntil,
    });
    await markAccountUnavailable("hdpl-1", 403, "denied", "hdpl",
      "qwen4-35b-obliterated", null, "model_not_allowed");
    const mixed = await getProviderCredentials(
      "hdpl", null, "qwen4-35b-obliterated");
    expect(mixed.allRateLimited).toBe(true);
    expect(mixed.permanentDenied).toBeUndefined();
    expect(mixed.retryAfter).toBe(lockUntil);
  });

  it("campuran karantina+koneksi sehat: koneksi sehat yang dipakai", async () => {
    state.connections.push({
      id: "hdpl-2", provider: "hdpl", name: "cadangan", isActive: true,
      apiKey: "key-2",
    });
    await markAccountUnavailable("hdpl-1", 403, "denied", "hdpl",
      "qwen4-35b-obliterated", null, "model_not_allowed");
    const picked = await getProviderCredentials(
      "hdpl", null, "qwen4-35b-obliterated");
    expect(picked.connectionId).toBe("hdpl-2");
  });
});

describe("combo", { timeout: 20000 }, () => {
  const ok = () => new Response(
    JSON.stringify({ choices: [{ message: { content: "hi" } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } });

  it("fallback sekali ke model sehat (Inferway mock 200)", async () => {
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "x" }] },
      models: ["hdpl/qwen4-35b-obliterated", "inferway/qwen4-35b"],
      log, comboName: "perm-ok", comboStrategy: "fallback",
      handleSingleModel: async (_body, m) => {
        calls.push(m);
        return m.startsWith("hdpl/") ? deniedBody() : ok();
      },
    });
    expect(res.status).toBe(200);
    expect(calls).toEqual(["hdpl/qwen4-35b-obliterated", "inferway/qwen4-35b"]);
  });

  it("semua gagal: kembalikan 403 permanen, model sama tidak diulang", async () => {
    const calls = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "x" }] },
      models: ["hdpl/qwen4-35b-obliterated", "hdpl/qwen4-35b-obliterated",
        "inferway/qwen4-35b"],
      log, comboName: "perm-fail", comboStrategy: "fallback",
      handleSingleModel: async (_body, m) => {
        calls.push(m);
        return m.startsWith("hdpl/")
          ? deniedBody()
          : new Response(JSON.stringify({ error: { message: "down" } }),
            { status: 503, headers: { "Content-Type": "application/json" } });
      },
    });
    expect(calls).toEqual(["hdpl/qwen4-35b-obliterated", "inferway/qwen4-35b"]);
    expect(res.status).toBe(403);
    expect(res.headers.get("retry-after")).toBeNull();
    expect((await res.json()).error.code).toBe("model_not_allowed");
  });
});
