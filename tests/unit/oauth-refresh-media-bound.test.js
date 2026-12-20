// P2 reviewer ea6e9563: embeddings/image/video core memakai core pintu
// tanpa loadConnection DB — persist onCredentialsRefreshed tanpa CAS
// (applied:true dikarang) dan image/video membuang
// expiresAt/lastRefreshAt/idToken. Break yang dijaga: snapshot RT basi
// dipakai / RT baru menimpa RT lebih baru dari jalur lain.
// Kontrak baru: core menerima injeksi bound gate
// refreshConnectionCredentials (provider, creds, opts) seperti chatCore;
// caller src menyuntik versi bound-DB (adopsi DB + persist CAS).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const executorRefresh = vi.fn(async () => ({
  accessToken: "at-new",
  refreshToken: "rt-new",
  expiresAt: "2026-12-20T05:00:00.000Z",
  lastRefreshAt: "2026-12-20T01:00:00.000Z",
  idToken: "id-new",
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: vi.fn(() => ({ refreshCredentials: executorRefresh })),
  hasSpecializedExecutor: vi.fn(() => false),
}));

vi.mock("../../open-sse/handlers/embeddingProviders/index.js", () => ({
  getEmbeddingAdapter: vi.fn(() => ({
    buildUrl: () => "https://provider.test/embeddings",
    buildHeaders: (creds) => ({ Authorization: `Bearer ${creds.accessToken}` }),
    buildBody: (model, body) => ({ model, input: body.input }),
    normalize: (body) => body,
  })),
}));

vi.mock("../../open-sse/handlers/imageProviders/index.js", () => ({
  getImageAdapter: vi.fn(() => ({
    buildUrl: () => "https://provider.test/images",
    buildBody: async (model, body) => ({ model, prompt: body.prompt }),
    buildHeaders: (creds) => ({ Authorization: `Bearer ${creds.accessToken}` }),
    normalize: (parsed) => parsed,
  })),
}));

vi.mock("../../open-sse/handlers/videoProviders/index.js", () => ({
  getVideoAdapter: vi.fn(() => null),
}));

vi.mock("../../open-sse/config/providerModels.js", () => ({
  PROVIDER_ID_TO_ALIAS: {},
  getModelParams: () => null,
}));

vi.mock("../../open-sse/providers/index.js", () => ({
  PROVIDER_MEDIA: {
    xai: { videoConfig: { baseUrl: "https://provider.test/videos" } },
  },
}));

vi.mock("../../open-sse/services/tokenRefresh.js", () => ({
  refreshTokenByProvider: vi.fn(async () => ({
    accessToken: "at-new",
    refreshToken: "rt-new",
    expiresAt: "2026-12-20T05:00:00.000Z",
    lastRefreshAt: "2026-12-20T01:00:00.000Z",
    idToken: "id-new",
  })),
  isUnrecoverableRefreshError: (result) =>
    !!result?.error && String(result.error).includes("invalid_grant"),
}));

import { handleEmbeddingsCore } from "../../open-sse/handlers/embeddingsCore.js";
import { setRawFetchForTests } from "../../open-sse/utils/proxyFetch.js";
import { handleImageGenerationCore } from "../../open-sse/handlers/imageGenerationCore.js";
import { handleVideoProxyCore } from "../../open-sse/handlers/videoCore.js";

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const creds = () => ({
  connectionId: "conn-media",
  accessToken: "at-old",
  refreshToken: "rt-old",
});

// Bound gate palsu yang meniru kontrak src: menjalankan refreshFn lalu
// "persist CAS" sendiri — onCredentialsRefreshed tidak boleh dipanggil.
function boundGateSpy(calls) {
  return async (provider, credentials, opts) => {
    calls.push({ provider, opts });
    const result = await opts.refreshFn({ ...credentials });
    return {
      refreshed: true,
      casApplied: true,
      credentials: { ...credentials, ...result },
    };
  };
}

describe("media core lewat bound gate DB (bukan persist tanpa CAS)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executorRefresh.mockResolvedValue({
      accessToken: "at-new",
      refreshToken: "rt-new",
      expiresAt: "2026-12-20T05:00:00.000Z",
      lastRefreshAt: "2026-12-20T01:00:00.000Z",
      idToken: "id-new",
    });
    vi.stubGlobal("fetch", vi.fn());
    // SSRF3c media core lewat fetchConfiguredGuarded ->
    // proxyAwareFetch (rawFetch seam) ke mock yang sama.
    setRawFetchForTests((...args) => globalThis.fetch(...args));
  });
  afterEach(() => { setRawFetchForTests(null); vi.unstubAllGlobals(); });

  it("embeddings 401: bound gate dipakai, onCredentialsRefreshed tidak, retry token baru", async () => {
    fetch
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ data: [{ embedding: [0.1] }], usage: { prompt_tokens: 1, total_tokens: 1 } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ));
    const calls = [];
    const onCredentialsRefreshed = vi.fn();
    const credentials = creds();
    const result = await handleEmbeddingsCore({
      body: { model: "m", input: "halo" },
      modelInfo: { provider: "openai", model: "m" },
      credentials,
      log,
      refreshConnectionCredentials: boundGateSpy(calls),
      onCredentialsRefreshed,
    });
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].provider).toBe("openai");
    expect(calls[0].opts.force).toBe(true);
    expect(onCredentialsRefreshed).not.toHaveBeenCalled();
    expect(credentials.accessToken).toBe("at-new");
    expect(credentials.expiresAt).toBe("2026-12-20T05:00:00.000Z");
    expect(credentials.idToken).toBe("id-new");
    expect(new Headers(fetch.mock.calls[1][1].headers).get("authorization")).toBe("Bearer at-new");
  });

  it("image 401: bound gate dipakai, expiresAt/lastRefreshAt/idToken tidak dibuang", async () => {
    fetch
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ created: 1, data: [{ b64_json: "AA==" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ));
    const calls = [];
    const onCredentialsRefreshed = vi.fn();
    const credentials = creds();
    const result = await handleImageGenerationCore({
      body: { prompt: "kucing" },
      modelInfo: { provider: "openai", model: "m" },
      credentials,
      log,
      refreshConnectionCredentials: boundGateSpy(calls),
      onCredentialsRefreshed,
    });
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(onCredentialsRefreshed).not.toHaveBeenCalled();
    expect(credentials.accessToken).toBe("at-new");
    expect(credentials.expiresAt).toBe("2026-12-20T05:00:00.000Z");
    expect(credentials.lastRefreshAt).toBe("2026-12-20T01:00:00.000Z");
    expect(credentials.idToken).toBe("id-new");
    expect(new Headers(fetch.mock.calls[1][1].headers).get("authorization")).toBe("Bearer at-new");
  });

  it("video 401: bound gate dipakai, onCredentialsRefreshed tidak, retry token baru", async () => {
    fetch
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ id: "job-1" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ));
    const calls = [];
    const onCredentialsRefreshed = vi.fn();
    const credentials = creds();
    const result = await handleVideoProxyCore({
      provider: "xai",
      action: "generations",
      rawBody: JSON.stringify({ model: "m", prompt: "kucing" }),
      contentType: "application/json",
      credentials,
      log,
      refreshConnectionCredentials: boundGateSpy(calls),
      onCredentialsRefreshed,
    });
    expect(result.success).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].provider).toBe("xai");
    expect(onCredentialsRefreshed).not.toHaveBeenCalled();
    expect(credentials.accessToken).toBe("at-new");
    expect(credentials.expiresAt).toBe("2026-12-20T05:00:00.000Z");
    expect(credentials.lastRefreshAt).toBe("2026-12-20T01:00:00.000Z");
    expect(credentials.idToken).toBe("id-new");
    expect(new Headers(fetch.mock.calls[1][1].headers).get("authorization")).toBe("Bearer at-new");
  });
});
