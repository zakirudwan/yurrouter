// YurShield Batch 3 — integrasi jalur chat: gerbang aktivasi, sesi,
// planning, evaluasi per percobaan, masking/unmask, override, audit.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  handleChatCore: vi.fn(),
  settings: null,
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => mocks.settings,
  getModelAliases: async () => ({}),
  getComboByName: async () => null,
  getProviderNodes: async () => [],
  getCombos: async () => [],
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [] }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeyByKey: async () => null }));
vi.mock("@/lib/usageDb.js", () => ({
  saveRequestUsage: vi.fn(),
  trackPendingRequest: vi.fn(),
  appendRequestLog: async () => {},
  saveRequestDetail: async () => {},
}));
vi.mock("@/sse/services/auth.js", () => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
  extractApiKey: (request) => request.headers.get("Authorization")?.slice(7) || null,
  isValidApiKey: async () => true,
  resolveValidApiKey: async () => ({ key: "sk-test" }),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
  refreshConnectionCredentials: async (_p, c, opts) => {
    const r = await opts.refreshFn(c);
    return r?.accessToken || r?.copilotToken
      ? { refreshed: true, credentials: { ...c, ...r } }
      : { refreshed: false, credentials: c };
  },
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({
  handleChatCore: mocks.handleChatCore,
}));

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const {
  isYurShieldChatActive,
  isYurShieldActive,
  stripYurShieldOverrideHeader,
  resolveYurShieldTrust,
  createYurShieldChatSession,
  getYurShieldChatSession,
  planYurShieldChatRequest,
  evaluateYurShieldAttempt,
  getYurShieldUnmaskCtx,
} = await import("../../src/lib/yur/yurshield/integration.js");
const {
  clearYurShieldAuditForTest,
  YURSHIELD_AUDIT_FIELDS,
  hashConnectionId,
} = await import("../../src/lib/yur/yurshield/audit.js");
const {
  createYurShieldOverride,
  clearYurShieldOverridesForTest,
} = await import("../../src/lib/yur/yurshield/overrides.js");
const {
  unmaskTextForCtx,
  unmaskJsonTextForCtx,
} = await import("../../src/lib/yur/yurshield/unmask.js");
const {
  DECISIONS,
  REASON_CODES,
} = await import("../../src/lib/yur/yurshield/constants.js");

const NONCE = "00112233445566778899aabbccddeeff";
const NOW = 1_700_000_000_000;

const emailBody = () => ({
  model: "openai/gpt-4o",
  stream: false,
  messages: [{ role: "user", content: "Halo budi@mail.com, cek ini." }],
});
const cleanBody = () => ({
  model: "openai/gpt-4o",
  stream: false,
  messages: [{ role: "user", content: "Tolong jelaskan algoritma Dijkstra." }],
});
const credentialBody = () => ({
  model: "openai/gpt-4o",
  stream: false,
  messages: [{ role: "user", content: "Key saya sk-ant-abcdefghijklmnop" }],
});
const mediaBody = () => ({
  model: "openai/gpt-4o",
  stream: false,
  messages: [
    {
      role: "user",
      content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
    },
  ],
});
const activeSettings = (over = {}) => ({
  requireApiKey: false,
  comboStrategy: "fallback",
  yurshieldEnabled: true,
  yurshieldMode: "strict",
  yurshieldProviderTrust: {},
  yurshieldContextBudget: { trusted: 0, unknown: 24000, bansos: 8000 },
  yurshieldBypassCache: true,
  yurshieldCanaryInject: false,
  yurshieldMinimizeContext: "off",
  yurshieldAllowRawOverride: false,
  ...over,
});

function makeSession(body, over = {}) {
  return createYurShieldChatSession({
    body,
    settings: activeSettings(),
    nonce: NONCE,
    now: NOW,
    persistAudit: false,
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearYurShieldAuditForTest();
  clearYurShieldOverridesForTest();
  mocks.settings = activeSettings();
  mocks.getProviderCredentials.mockResolvedValue({
    connectionId: "conn-1",
    connectionName: "akun",
    apiKey: "sk-upstream-123",
  });
});

describe("gerbang aktivasi", () => {
  it("hanya aktif bila own-property yurshieldEnabled ada dan bukan false", () => {
    expect(isYurShieldChatActive(null)).toBe(false);
    expect(isYurShieldChatActive({})).toBe(false);
    expect(isYurShieldChatActive({ yurshieldEnabled: false })).toBe(false);
    expect(isYurShieldChatActive({ yurshieldEnabled: true })).toBe(true);
    expect(isYurShieldChatActive({ yurshieldEnabled: "ya" })).toBe(true);
    expect(isYurShieldActive({ yurshieldEnabled: true })).toBe(true);
    expect(isYurShieldActive({})).toBe(false);
  });

  it("createYurShieldChatSession mengembalikan null saat tidak aktif", () => {
    expect(createYurShieldChatSession({ body: cleanBody(), settings: {} })).toBeNull();
    expect(
      createYurShieldChatSession({ body: cleanBody(), settings: { yurshieldEnabled: false } })
    ).toBeNull();
    expect(createYurShieldChatSession({ body: null, settings: activeSettings() })).toBeNull();
  });

  it("stripYurShieldOverrideHeader menghapus header case-insensitive", () => {
    const headers = {
      "X-YurRouter-YurShield-Override": "abc",
      "content-type": "application/json",
    };
    stripYurShieldOverrideHeader(headers);
    expect(headers).toEqual({ "content-type": "application/json" });
    expect(stripYurShieldOverrideHeader(null)).toBeNull();
  });
});

describe("sesi chat", () => {
  it("tersimpan per objek body (WeakMap) dan bisa diambil kembali", () => {
    const body = cleanBody();
    const session = makeSession(body);
    expect(session.active).toBe(true);
    expect(getYurShieldChatSession(body)).toBe(session);
    expect(getYurShieldChatSession(cleanBody())).toBeNull();
    expect(getYurShieldChatSession(null)).toBeNull();
  });

  it("mengekstrak token override dari clientRawRequest lalu membuang header itu dari salinan log", () => {
    const override = createYurShieldOverride({ now: NOW, reason: "uji" });
    const clientRawRequest = {
      endpoint: "/v1/chat/completions",
      headers: {
        "X-YurRouter-YurShield-Override": override.token,
        authorization: "Bearer sk-x",
      },
      body: cleanBody(),
    };
    const body = cleanBody();
    const session = makeSession(body, { clientRawRequest });
    expect(session.overrideToken).toBe(override.token);
    expect(clientRawRequest.headers).toEqual({ authorization: "Bearer sk-x" });
  });

  it("mengekstrak token override dari request.headers (Headers API)", () => {
    const override = createYurShieldOverride({ now: NOW, reason: "uji" });
    const request = new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { "x-yurrouter-yurshield-override": override.token },
    });
    const session = makeSession(cleanBody(), { request });
    expect(session.overrideToken).toBe(override.token);
  });
});

describe("resolveYurShieldTrust", () => {
  it("default unknown; loopback trusted; eksplisit settings menang", () => {
    expect(resolveYurShieldTrust({ providerId: "openai", settings: activeSettings() })).toMatchObject({
      level: "unknown",
      source: "default",
    });
    expect(resolveYurShieldTrust({ providerId: "ollama-local", settings: activeSettings() })).toMatchObject({
      level: "trusted",
      source: "local",
    });
    expect(
      resolveYurShieldTrust({
        providerId: "openai",
        settings: activeSettings({ yurshieldProviderTrust: { openai: "trusted" } }),
      })
    ).toMatchObject({ level: "trusted", source: "explicit" });
  });

  it("credentials baseUrl remote menimpa provider lokal menjadi unknown", () => {
    const r = resolveYurShieldTrust({
      providerId: "ollama-local",
      credentials: { providerSpecificData: { baseUrl: "https://remote.example.com/v1" } },
      settings: activeSettings(),
    });
    expect(r.level).toBe("unknown");
    expect(r.source).toBe("remote_base_url");
  });
});

describe("planYurShieldChatRequest", () => {
  it("direct trusted → cache boleh", () => {
    const session = makeSession(cleanBody());
    const plan = planYurShieldChatRequest(session, {
      providerId: "ollama-local",
      model: "ollama-local/llama3",
    });
    expect(plan.trust.level).toBe("trusted");
    expect(plan.decision).toBe(DECISIONS.ALLOW);
    expect(plan.bypassCache).toBe(false);
    expect(session.bypassCache).toBe(false);
  });

  it("untrusted + sensitif → SELALU bypass walau yurshieldBypassCache false", () => {
    const body = emailBody();
    const session = createYurShieldChatSession({
      body,
      settings: activeSettings({ yurshieldBypassCache: false }),
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const plan = planYurShieldChatRequest(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
    });
    expect(plan.decision).toBe(DECISIONS.MASKED);
    expect(plan.bypassCache).toBe(true);
    expect(session.bypassCache).toBe(true);
  });

  it("untrusted bersih → mengikuti yurshieldBypassCache (default true)", () => {
    const s1 = makeSession(cleanBody());
    expect(
      planYurShieldChatRequest(s1, { providerId: "openai", model: "openai/gpt-4o" }).bypassCache
    ).toBe(true);

    const s2 = createYurShieldChatSession({
      body: cleanBody(),
      settings: activeSettings({ yurshieldBypassCache: false }),
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    expect(
      planYurShieldChatRequest(s2, { providerId: "openai", model: "openai/gpt-4o" }).bypassCache
    ).toBe(false);
  });

  it("provider null (combo/smart) → trust unknown → bypass", () => {
    const session = makeSession(cleanBody());
    const plan = planYurShieldChatRequest(session, { providerId: null, model: null });
    expect(plan.trust.level).toBe("unknown");
    expect(plan.bypassCache).toBe(true);
  });

  it("planning tidak mengonsumsi override dan tidak mencatat audit", () => {
    const override = createYurShieldOverride({ now: NOW, reason: "uji" });
    const body = credentialBody();
    const session = makeSession(body, {
      clientRawRequest: {
        headers: { "x-yurrouter-yurshield-override": override.token },
      },
    });
    const plan = planYurShieldChatRequest(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
    });
    expect(plan.decision).toBe(DECISIONS.BLOCKED);
    expect(plan.reasonCode).toBe(REASON_CODES.BLOCKED_CREDENTIAL);
    // Token masih utuh (belum dikonsumsi planning).
    expect(session.overrideToken).toBe(override.token);
  });
});

describe("evaluateYurShieldAttempt", () => {
  it("untrusted: mask email, body asli tidak dimutasi, ctx bisa unmask", () => {
    const body = emailBody();
    const session = makeSession(body);
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.blocked).toBe(false);
    expect(attempt.decision).toBe(DECISIONS.MASKED);
    expect(attempt.trust.level).toBe("unknown");
    expect(attempt.body.messages[0].content).toBe(
      `Halo [YS:${NONCE}:EMAIL:1], cek ini.`
    );
    expect(body.messages[0].content).toBe("Halo budi@mail.com, cek ini.");
    const ctx = getYurShieldUnmaskCtx(session);
    expect(ctx.__yurshield).toBe(true);
    expect(unmaskTextForCtx(attempt.body.messages[0].content, ctx)).toBe(
      "Halo budi@mail.com, cek ini."
    );
    expect(attempt.attempt.pendingAudit).toMatchObject({
      decision: "masked",
      reasonCode: "masked",
      trust: "unknown",
      trustSource: "default",
      detectedTypes: ["EMAIL"],
      maskedCount: 1,
      overrideUsed: false,
    });
  });

  it("trusted: body mentah diteruskan tanpa placeholder", () => {
    const body = emailBody();
    const session = makeSession(body);
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "ollama-local",
      model: "ollama-local/llama3",
      credentials: { id: "conn-local" },
    });
    expect(attempt.blocked).toBe(false);
    expect(attempt.decision).toBe(DECISIONS.ALLOW);
    expect(attempt.reasonCode).toBe(REASON_CODES.ALLOWED_TRUSTED_LOCAL);
    expect(attempt.body.messages[0].content).toBe("Halo budi@mail.com, cek ini.");
    expect(JSON.stringify(attempt.body)).not.toContain("[YS:");
    expect(getYurShieldUnmaskCtx(session).map.size).toBe(0);
  });

  it("trust eksplisit dari settings → dianggap trusted dan tidak dimask", () => {
    const body = emailBody();
    const session = createYurShieldChatSession({
      body,
      settings: activeSettings({ yurshieldProviderTrust: { openai: "trusted" } }),
      nonce: NONCE,
      now: NOW,
      persistAudit: false,
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.trust.level).toBe("trusted");
    expect(attempt.reasonCode).toBe(REASON_CODES.ALLOWED_TRUSTED_EXPLICIT);
    expect(attempt.body.messages[0].content).toContain("budi@mail.com");
  });

  it("kredensial → 403 yurshield_blocked + audit blocked_credential", async () => {
    const body = credentialBody();
    const session = makeSession(body);
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.blocked).toBe(true);
    expect(attempt.reasonCode).toBe(REASON_CODES.BLOCKED_CREDENTIAL);
    expect(attempt.body).toBeNull();
    expect(attempt.response.status).toBe(403);
    expect(attempt.response.headers.get("content-type")).toContain("application/json");
    const json = await attempt.response.json();
    expect(json.error.code).toBe("yurshield_blocked");
    expect(JSON.stringify(json)).not.toContain("sk-ant-abcdefghijklmnop");
    expect(attempt.attempt.audit).toMatchObject({
      decision: "blocked",
      reasonCode: "blocked_credential",
      trust: "unknown",
      overrideUsed: false,
      canaryEcho: null,
      minimization: "off",
    });
    expect(Object.keys(attempt.attempt.audit).sort()).toEqual([...YURSHIELD_AUDIT_FIELDS].sort());
    expect(JSON.stringify(attempt.attempt.audit)).not.toContain("sk-ant-abcdefghijklmnop");
    expect(attempt.attempt.audit.connectionIdHash).toBe(hashConnectionId("conn-1"));
    expect(JSON.stringify(attempt.attempt.audit)).not.toContain("conn-1");
  });

  it("media → 403 blocked_media dan tidak bisa di-override", () => {
    const override = createYurShieldOverride({ now: NOW, reason: "uji" });
    const body = mediaBody();
    const session = makeSession(body, {
      clientRawRequest: {
        headers: { "x-yurrouter-yurshield-override": override.token },
      },
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.blocked).toBe(true);
    expect(attempt.reasonCode).toBe(REASON_CODES.BLOCKED_MEDIA);
    expect(attempt.overrideUsed).toBe(false);
  });

  it("override menurunkan blok kredensial menjadi masked (data tetap bermask, single-use)", async () => {
    const override = createYurShieldOverride({ now: NOW, reason: "uji" });
    const body = credentialBody();
    const session = makeSession(body, {
      clientRawRequest: {
        headers: { "x-yurrouter-yurshield-override": override.token },
      },
    });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.blocked).toBe(false);
    expect(attempt.decision).toBe(DECISIONS.MASKED);
    expect(attempt.overrideUsed).toBe(true);
    expect(JSON.stringify(attempt.body)).toContain(`[YS:${NONCE}:`);
    expect(JSON.stringify(attempt.body)).not.toContain("sk-ant-abcdefghijklmnop");
    expect(attempt.attempt.pendingAudit).toMatchObject({
      decision: "masked",
      reasonCode: "masked",
      overrideUsed: true,
    });

    // Single-use: percobaan kedua dengan token sama terblokir.
    const second = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(second.blocked).toBe(true);
    expect(second.reasonCode).toBe(REASON_CODES.BLOCKED_CREDENTIAL);
  });

  it("clientRawRequest untuk logging hanya berisi body bermask + header override dibuang", () => {
    const override = createYurShieldOverride({ now: NOW, reason: "uji" });
    const clientRawRequest = {
      endpoint: "/v1/chat/completions",
      headers: {
        "x-yurrouter-yurshield-override": override.token,
        authorization: "Bearer sk-x",
      },
      body: emailBody(),
    };
    const body = emailBody();
    const session = makeSession(body, { clientRawRequest });
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "openai",
      model: "openai/gpt-4o",
      credentials: { apiKey: "sk-upstream-123", id: "conn-1" },
    });
    expect(attempt.clientRawRequest).not.toBe(clientRawRequest);
    expect(JSON.stringify(attempt.clientRawRequest.body)).toContain(`[YS:${NONCE}:EMAIL:1]`);
    expect(JSON.stringify(attempt.clientRawRequest.body)).not.toContain("budi@mail.com");
    expect(attempt.clientRawRequest.headers.authorization).toBe("Bearer sk-x");
    expect(
      Object.keys(attempt.clientRawRequest.headers).some(
        (k) => k.toLowerCase() === "x-yurrouter-yurshield-override"
      )
    ).toBe(false);
  });

  it("credentials baseUrl remote membuat provider lokal jadi unknown → masking", () => {
    const body = emailBody();
    const session = makeSession(body);
    const attempt = evaluateYurShieldAttempt(session, {
      providerId: "ollama-local",
      model: "ollama-local/llama3",
      credentials: {
        id: "conn-1",
        apiKey: "sk-upstream-123",
        providerSpecificData: { baseUrl: "https://remote.example.com/v1" },
      },
    });
    expect(attempt.trust.level).toBe("unknown");
    expect(attempt.trust.source).toBe("remote_base_url");
    expect(attempt.decision).toBe(DECISIONS.MASKED);
    expect(attempt.body.messages[0].content).toContain("[YS:");
    expect(attempt.body.messages[0].content).not.toContain("budi@mail.com");
  });
});

describe("wiring handleChat end-to-end", () => {
  const post = (body, headers = {}) =>
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer sk-x",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  function okCoreResponse() {
    return {
      success: true,
      status: 200,
      response: new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      ),
    };
  }

  it("untrusted: body yang dikirim ke chatCore sudah bermask dan piiUnmask memulihkan email asli", async () => {
    mocks.handleChatCore.mockImplementation(async (args) => {
      const content = args.body.messages[0].content;
      const raw = JSON.stringify({
        choices: [{ message: { role: "assistant", content: `echo: ${content}` } }],
      });
      // Tiru nonStreamingHandler: unmask pakai piiUnmask yang diberikan handler.
      const unmasked = unmaskJsonTextForCtx(raw, args.piiUnmask);
      return {
        success: true,
        status: 200,
        response: new Response(unmasked, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      };
    });
    const res = await handleChat(post(emailBody()));
    expect(res.status).toBe(200);
    expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
    const args = mocks.handleChatCore.mock.calls[0][0];
    expect(args.body.messages[0].content).toContain("[YS:");
    expect(args.body.messages[0].content).not.toContain("budi@mail.com");
    expect(args.piiUnmask?.__yurshield).toBe(true);
    const json = await res.json();
    expect(json.choices[0].message.content).toBe("echo: Halo budi@mail.com, cek ini.");
  });

  it("kredensial di body: 403 yurshield_blocked tanpa memanggil chatCore", async () => {
    const res = await handleChat(post(credentialBody()));
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error.code).toBe("yurshield_blocked");
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("trusted (settings eksplisit): body mentah diteruskan ke chatCore", async () => {
    mocks.settings = activeSettings({ yurshieldProviderTrust: { openai: "trusted" } });
    mocks.handleChatCore.mockImplementation(async () => okCoreResponse());
    const res = await handleChat(post(emailBody()));
    expect(res.status).toBe(200);
    const sentBody = mocks.handleChatCore.mock.calls[0][0].body;
    expect(sentBody.messages[0].content).toBe("Halo budi@mail.com, cek ini.");
  });

  it("settings tanpa kunci YurShield (test lama): perilaku legacy, body tidak dimask YurShield", async () => {
    mocks.settings = { requireApiKey: false, comboStrategy: "fallback" };
    mocks.handleChatCore.mockImplementation(async () => okCoreResponse());
    const res = await handleChat(post(emailBody()));
    expect(res.status).toBe(200);
    const sentBody = mocks.handleChatCore.mock.calls[0][0].body;
    expect(sentBody.messages[0].content).toBe("Halo budi@mail.com, cek ini.");
  });

  it("header override di clientRawRequest dibuang dari objek log", async () => {
    const override = createYurShieldOverride({ now: Date.now(), reason: "uji" });
    mocks.handleChatCore.mockImplementation(async () => okCoreResponse());
    const clientRawRequest = {
      endpoint: "/v1/chat/completions",
      headers: { "x-yurrouter-yurshield-override": override.token },
      body: emailBody(),
    };
    await handleChat(post(emailBody()), clientRawRequest);
    expect(
      Object.keys(clientRawRequest.headers).some(
        (k) => k.toLowerCase() === "x-yurrouter-yurshield-override"
      )
    ).toBe(false);
  });
});
