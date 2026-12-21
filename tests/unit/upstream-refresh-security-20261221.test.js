// Batch refresh upstream 21 Des 2026 — adopsi selektif keamanan.
// Perilaku lewat public interface; mock hanya di boundary sistem
// (DNS/socket/https transport, DB settings, cookie store).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  socketConnects: [],
  httpsRequests: [],
  dnsLookups: [],
}));

vi.mock("dns", async (importOriginal) => {
  const actual = await importOriginal();
  class Resolver {
    setServers() {}
    resolve4(hostname, cb) {
      boundary.dnsLookups.push(hostname);
      cb(null, ["142.250.80.46"]);
    }
  }
  return { ...actual, Resolver, default: { ...(actual.default || actual), Resolver } };
});

vi.mock("net", async (importOriginal) => {
  const actual = await importOriginal();
  class Socket {
    setTimeout() {}
    destroy() {}
    connect(port, ip, cb) {
      boundary.socketConnects.push({ port, ip });
      cb();
    }
  }
  return { ...actual, Socket, default: { ...(actual.default || actual), Socket } };
});

vi.mock("https", async (importOriginal) => {
  const actual = await importOriginal();
  const { Readable: NodeReadable } = await import("node:stream");
  function request(opts, cb) {
    boundary.httpsRequests.push(opts);
    const res = NodeReadable.from(["ok"]);
    res.statusCode = 200;
    res.statusMessage = "OK";
    res.headers = {};
    return { on() {}, end() { cb(res); } };
  }
  return { ...actual, request, default: { ...(actual.default || actual), request } };
});


const authState = vi.hoisted(() => ({
  settings: {},
  mfaEnabled: false,
  cookieSets: [],
  pendingSets: [],
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => authState.settings,
  validateApiKey: async () => false,
}));
vi.mock("@/lib/db/index.js", () => ({
  getSettings: async () => authState.settings,
  getApiKeys: async () => [{ isActive: true }],
  getCombos: async () => [{ name: "c1" }],
  getProviderConnections: async () => [{ isActive: true }],
}));
vi.mock("@/lib/yur/trafficInspector", () => ({
  authorizeTrafficInspector: async () => ({ status: 200 }),
}));
vi.mock("@/lib/yur/featureFlags.js", () => ({ isEnabled: () => true }));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  setDashboardAuthCookie: async () => { authState.cookieSets.push(1); },
  createMfaPendingToken: async () => "pending-token",
  verifyDashboardAuthToken: async () => false,
}));
vi.mock("@/lib/auth/mfaSession", () => ({
  setMfaPendingCookie: () => { authState.pendingSets.push(1); },
  isFullDashboardSession: async () => false,
}));
vi.mock("@/lib/auth/mfaState", () => ({ isMfaEnabled: async () => authState.mfaEnabled }));
// Predikat konfigurasi setia ke implementasi asli (boundary: modul IdP
// berat tidak diimpor); login + onboarding memakai predikat yang sama.
vi.mock("@/lib/auth/oidc", () => {
  const isOidcConfigured = (s) => !!((s?.oidcIssuerUrl || "").trim()
    && (s?.oidcClientId || "").trim() && (s?.oidcClientSecret || "").trim());
  return {
    isOidcConfigured,
    // Setia implementasi asli: mode SSO-saja yang jenis efektifnya OIDC.
    isOidcSsoOnlyMode: (s) => {
      const authMode = s?.authMode;
      if (authMode !== "sso" && authMode !== "saml" && authMode !== "oidc") return false;
      const ssoType = s.ssoType || (authMode === "saml" ? "saml" : "oidc");
      return ssoType === "oidc" && isOidcConfigured(s);
    },
  };
});
vi.mock("@/lib/auth/saml.js", () => ({
  isSamlConfigured: (s) => !!(s?.samlEntryPoint && s?.samlCert),
}));
vi.mock("@/lib/auth/loginLimiter", () => ({
  checkLock: () => ({ locked: false }),
  recordFail: () => ({ remainingBeforeLock: 4 }),
  recordSuccess: () => {},
  getClientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/yur/securityLog.js", () => ({ recordSecurityEvent: () => {} }));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: async () => "cli-token",
}));

const { proxyAwareFetch, setRawFetchForTests } = await import(
  "../../open-sse/utils/proxyFetch.js"
);

const MITM_URL = "https://cloudcode-pa.googleapis.com/v1/chat";
const PROXY_ENV = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"];
let savedEnv = {};

beforeEach(() => {
  boundary.socketConnects.length = 0;
  boundary.httpsRequests.length = 0;
  boundary.dnsLookups.length = 0;
  savedEnv = {};
  for (const k of PROXY_ENV) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  setRawFetchForTests(null);
  for (const k of PROXY_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

describe("A strict-MITM: strictProxy + proxy dimaksud tak ter-resolve tidak egress direct ke host MITM", () => {
  it("throw configError pesan gate akhir, nol socket/DNS/rawFetch direct", async () => {
    const raw = vi.fn(async () => new Response("direct"));
    setRawFetchForTests(raw);
    await expect(
      proxyAwareFetch(MITM_URL, { method: "POST" }, { proxyPoolId: "p1", strictProxy: true }),
    ).rejects.toMatchObject({
      message: "[ProxyFetch] Proxy required but none resolved (strictProxy=true)",
      code: "PROXY_CONFIG",
      nonRetryable: true,
    });
    expect(boundary.socketConnects).toEqual([]);
    expect(boundary.dnsLookups).toEqual([]);
    expect(raw).not.toHaveBeenCalled();
  });

  it("strict tanpa proxy dimaksud (Qoder) tetap direct lewat MITM bypass", async () => {
    const res = await proxyAwareFetch(MITM_URL, { method: "POST" }, { strictProxy: true });
    expect(res.status).toBe(200);
    expect(boundary.socketConnects).toHaveLength(1);
  });

  it("connectionNoProxy/noProxy per-koneksi bypass tetap direct walau strict + proxy dimaksud", async () => {
    const res = await proxyAwareFetch(
      MITM_URL,
      { method: "POST" },
      {
        enabled: true,
        url: "http://127.0.0.1:7890",
        noProxy: "cloudcode-pa.googleapis.com",
        strictProxy: true,
      },
    );
    expect(res.status).toBe(200);
    expect(boundary.socketConnects).toHaveLength(1);
  });

  it("env NO_PROXY saja tidak membatalkan strict + intended tak ter-resolve", async () => {
    // Beda connectionNoProxy: env NO_PROXY hanya meniadakan proxy env,
    // bukan keputusan direct per-koneksi -> gate strict tetap throw,
    // nol egress direct ke host MITM.
    process.env.NO_PROXY = "cloudcode-pa.googleapis.com";
    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    const raw = vi.fn(async () => new Response("direct"));
    setRawFetchForTests(raw);
    await expect(
      proxyAwareFetch(MITM_URL, { method: "POST" }, { enabled: true, strictProxy: true }),
    ).rejects.toMatchObject({ code: "PROXY_CONFIG", nonRetryable: true });
    expect(boundary.socketConnects).toEqual([]);
    expect(boundary.dnsLookups).toEqual([]);
    expect(raw).not.toHaveBeenCalled();
  });

  it("non-strict intended gagal -> throw NOL direct MITM; env-proxy saja fallback direct", async () => {
    // Upstream2: ekspektasi lama dibalik untuk proxy per-koneksi
    // dimaksud — gagal jaringan tidak pernah direct-retry.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setRawFetchForTests(async () => { throw new Error("proxy down"); });
    await expect(proxyAwareFetch(
      MITM_URL,
      { method: "POST" },
      { enabled: true, url: "http://127.0.0.1:7890", strictProxy: false },
    )).rejects.toMatchObject({ nonRetryable: true });
    expect(boundary.socketConnects).toHaveLength(0);

    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    const res = await proxyAwareFetch(MITM_URL, { method: "POST" }, null);
    expect(res.status).toBe(200);
    expect(boundary.socketConnects).toHaveLength(1);
    expect(warn.mock.calls.flat().join(" ")).toContain("falling back to direct");
  });
});

describe("B placeholder password: INITIAL_PASSWORD placeholder tidak boleh login remote", () => {
  const savedInitial = process.env.INITIAL_PASSWORD;
  const savedNodeEnv = process.env.NODE_ENV;
  let loginPOST;
  let onboardingGET;

  beforeEach(async () => {
    // isLocalRequest asli: dev + Host loopback = lokal, Host publik = remote.
    process.env.NODE_ENV = "development";
    authState.settings = { requireLogin: true };
    authState.mfaEnabled = false;
    authState.cookieSets.length = 0;
    authState.pendingSets.length = 0;
    ({ POST: loginPOST } = await import("../../src/app/api/auth/login/route.js"));
    ({ GET: onboardingGET } = await import("../../src/app/api/yur/onboarding/route.js"));
  });

  afterEach(() => {
    if (savedInitial === undefined) delete process.env.INITIAL_PASSWORD;
    else process.env.INITIAL_PASSWORD = savedInitial;
    process.env.NODE_ENV = savedNodeEnv;
  });

  function login(password, host = "dashboard.example.com") {
    return loginPOST(new Request(`http://${host}/api/auth/login`, {
      method: "POST",
      headers: { host, "content-type": "application/json" },
      body: JSON.stringify({ password }),
    }));
  }

  it.each(["123456", "CHANGEME", " change-me ", "ChangeMe", "   "])(
    "INITIAL_PASSWORD=%j remote -> 403 mustChangePassword tanpa cookie",
    async (initial) => {
      process.env.INITIAL_PASSWORD = initial;
      const res = await login(initial);
      expect(res.status).toBe(403);
      expect((await res.json()).mustChangePassword).toBe(true);
      expect(authState.cookieSets).toEqual([]);
      expect(authState.pendingSets).toEqual([]);
    },
  );

  it("INITIAL_PASSWORD tidak diset remote -> 403 (perilaku lama dipertahankan)", async () => {
    delete process.env.INITIAL_PASSWORD;
    const res = await login("123456");
    expect(res.status).toBe(403);
    expect(authState.cookieSets).toEqual([]);
  });

  it("placeholder dari lokal tetap boleh login + cookie", async () => {
    process.env.INITIAL_PASSWORD = "CHANGEME";
    const res = await login("CHANGEME", "localhost:20129");
    expect(res.status).toBe(200);
    expect(authState.cookieSets).toHaveLength(1);
  });

  it("hash placeholder tersimpan TIDAK menang remote (slice1 selektif 21 Des)", async () => {
    const bcrypt = (await import("bcryptjs")).default;
    authState.settings = { requireLogin: true, password: bcrypt.hashSync("123456", 4) };
    process.env.INITIAL_PASSWORD = "CHANGEME";
    const res = await login("123456");
    expect(res.status).toBe(403);
    expect((await res.json()).mustChangePassword).toBe(true);
    expect(authState.cookieSets).toEqual([]);
  });

  it("INITIAL_PASSWORD asli kuat remote -> 200 + cookie", async () => {
    process.env.INITIAL_PASSWORD = "Kuat-Sekali-2026!x";
    const res = await login("Kuat-Sekali-2026!x");
    expect(res.status).toBe(200);
    expect(authState.cookieSets).toHaveLength(1);
  });

  it("MFA aktif bukan bypass placeholder remote", async () => {
    authState.mfaEnabled = true;
    process.env.INITIAL_PASSWORD = "change-me";
    const res = await login("change-me");
    expect(res.status).toBe(403);
    expect(authState.pendingSets).toEqual([]);
    expect(authState.cookieSets).toEqual([]);
  });

  it("MFA aktif + password kuat remote -> langkah MFA seperti biasa", async () => {
    authState.mfaEnabled = true;
    process.env.INITIAL_PASSWORD = "Kuat-Sekali-2026!x";
    const res = await login("Kuat-Sekali-2026!x");
    expect(res.status).toBe(200);
    expect((await res.json()).mfaRequired).toBe(true);
    expect(authState.pendingSets).toHaveLength(1);
  });

  it("helper isInsecureDefaultPassword: set placeholder trim + case-insensitive saja", async () => {
    const { isInsecureDefaultPassword } = await import(
      "../../src/lib/auth/insecureDefaultPassword.js"
    );
    for (const v of ["123456", " 123456 ", "CHANGEME", "changeme", "Change-Me", " change-me "])
      expect(isInsecureDefaultPassword(v)).toBe(true);
    for (const v of ["", "   ", null, undefined, "1234567", "change-me-now", "Kuat-Sekali-2026!x"])
      expect(isInsecureDefaultPassword(v)).toBe(false);
  });

  it("onboarding: passwordIsDefault + complete false saat placeholder, true selesai saat kuat/hash", async () => {
    process.env.INITIAL_PASSWORD = "CHANGEME";
    let body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(true);
    expect(body.complete).toBe(false);

    process.env.INITIAL_PASSWORD = "Kuat-Sekali-2026!x";
    body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(false);
    expect(body.complete).toBe(true);

    authState.settings = { requireLogin: true, password: "$2a$04$hash" };
    process.env.INITIAL_PASSWORD = "CHANGEME";
    body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(false);
    expect(body.complete).toBe(true);
  });

  it("onboarding SSO terkonfigurasi tanpa hash/INITIAL: complete true, login password mati", async () => {
    delete process.env.INITIAL_PASSWORD;
    // OIDC terkonfigurasi penuh: login password dimatikan route login,
    // jadi password default tidak bisa dipakai siapa pun -> bukan
    // penghalang onboarding selamanya.
    authState.settings = {
      requireLogin: true, authMode: "oidc",
      oidcIssuerUrl: "https://idp.example.com", oidcClientId: "cid", oidcClientSecret: "sec",
    };
    let body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(false);
    expect(body.complete).toBe(true);
    let res = await login("123456");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("OIDC");
    expect(authState.cookieSets).toEqual([]);
    expect(authState.pendingSets).toEqual([]);

    // SAML terkonfigurasi (authMode sso + ssoType saml): sama.
    authState.settings = {
      requireLogin: true, authMode: "sso", ssoType: "saml",
      samlEntryPoint: "https://idp.example.com/sso", samlCert: "CERT",
    };
    body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(false);
    expect(body.complete).toBe(true);
    res = await login("123456");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("SAML");
    expect(authState.cookieSets).toEqual([]);
  });

  it("onboarding SSO belum terkonfigurasi / mode both: password default tetap penghalang", async () => {
    delete process.env.INITIAL_PASSWORD;
    // authMode oidc tapi secret kosong: login password TIDAK dimatikan,
    // password default masih jalur masuk -> complete false + remote 403.
    authState.settings = {
      requireLogin: true, authMode: "oidc",
      oidcIssuerUrl: "https://idp.example.com", oidcClientId: "cid",
    };
    let body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(true);
    expect(body.complete).toBe(false);
    const res = await login("123456");
    expect(res.status).toBe(403);
    expect((await res.json()).mustChangePassword).toBe(true);
    expect(authState.cookieSets).toEqual([]);

    // Mode both: password tetap aktif berdampingan OIDC -> tetap default.
    authState.settings = {
      requireLogin: true, authMode: "both",
      oidcIssuerUrl: "https://idp.example.com", oidcClientId: "cid", oidcClientSecret: "sec",
    };
    body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(true);
    expect(body.complete).toBe(false);
  });

  it("matriks authMode×ssoType: password mati hanya bila runtime SSO bisa mulai, onboarding cermin", async () => {
    delete process.env.INITIAL_PASSWORD;
    // Runtime OIDC asli (bukan mock): gate start/callback yang sebenarnya.
    const { getOidcRuntimeConfig } = await vi.importActual("@/lib/auth/oidc");
    const bothIdp = {
      requireLogin: true,
      oidcIssuerUrl: "https://idp.example.com", oidcClientId: "cid", oidcClientSecret: "sec",
      samlEntryPoint: "https://idp.example.com/sso", samlCert: "CERT",
    };
    // [authMode, ssoType, passwordDimatikanOleh, runtimeOidcBisaMulai]
    // Kombinasi sah lama tak berubah (both+saml & oidc+saml: runtime OIDC
    // tetap bisa mulai seperti sebelumnya); sso+oidc (kanonis UI),
    // sso tanpa ssoType, dan stale saml+oidc wajib bisa mulai — kalau
    // tidak, password mati + SSO tak bisa jalan = lockout.
    const rows = [
      ["password", "oidc", null, false],
      ["password", "saml", null, false],
      ["both", "oidc", null, true],
      ["both", "saml", null, true],
      ["sso", "oidc", "oidc", true],
      ["sso", "saml", "saml", false],
      ["sso", undefined, "oidc", true],
      ["oidc", "oidc", "oidc", true],
      ["oidc", "saml", "saml", true],
      ["oidc", undefined, "oidc", true],
      ["saml", "saml", "saml", false],
      ["saml", "oidc", "oidc", true],
      ["saml", undefined, "saml", false],
    ];
    for (const [authMode, ssoType, disabledBy, oidcRuntime] of rows) {
      authState.settings = { ...bothIdp, authMode, ...(ssoType ? { ssoType } : {}) };
      const label = `${authMode}+${ssoType ?? "(absent)"}`;

      const runtime = await getOidcRuntimeConfig();
      expect(Boolean(runtime), `${label} runtime OIDC`).toBe(oidcRuntime);
      if (runtime) expect(runtime.clientId, label).toBe("cid");
      // Invarian anti-lockout: password dimatikan OIDC -> runtime bisa
      // mulai; dimatikan SAML -> gate start SAML (entryPoint+cert) lolos.
      if (disabledBy === "oidc") expect(runtime, label).not.toBeNull();
      if (disabledBy === "saml") {
        expect(Boolean(authState.settings.samlEntryPoint && authState.settings.samlCert), label).toBe(true);
      }

      const res = await login("123456");
      const loginBody = await res.json();
      expect(res.status, label).toBe(403);
      if (disabledBy === "oidc") expect(loginBody.error, label).toContain("OIDC");
      else if (disabledBy === "saml") expect(loginBody.error, label).toContain("SAML");
      else expect(loginBody.mustChangePassword, label).toBe(true);
      expect(authState.cookieSets, label).toEqual([]);
      expect(authState.pendingSets, label).toEqual([]);

      // Onboarding cermin login: password default penghalang hanya bila
      // password masih jalur masuk.
      const body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
      expect(body.passwordIsDefault, label).toBe(disabledBy === null);
      expect(body.complete, label).toBe(disabledBy !== null);
    }

    // sso+oidc tapi OIDC belum terkonfigurasi: password tetap hidup,
    // runtime tetap null, onboarding tetap terhalang.
    authState.settings = {
      requireLogin: true, authMode: "sso", ssoType: "oidc",
      oidcIssuerUrl: "https://idp.example.com", oidcClientId: "cid",
    };
    expect(await getOidcRuntimeConfig()).toBeNull();
    const res = await login("123456");
    expect((await res.json()).mustChangePassword).toBe(true);
    const body = await (await onboardingGET(new Request("http://localhost/api/yur/onboarding"))).json();
    expect(body.passwordIsDefault).toBe(true);
    expect(body.complete).toBe(false);
  });
});

describe("C SigV4: dedupe mixed-case + buang header caller + redact case-insensitive", () => {
  const base = {
    method: "POST",
    url: "https://bedrock-runtime.us-east-1.amazonaws.com/model/x/invoke",
    body: "{}",
    region: "us-east-1",
    service: "bedrock",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret-example" },
    date: new Date("2015-08-30T12:36:00Z"),
  };

  it("header mixed-case duplikat: SignedHeaders sekali, signature deterministik urutan key", async () => {
    const { signAwsRequest } = await import("../../open-sse/utils/awsSigv4.js");
    const a = signAwsRequest({ ...base, headers: { "X-Foo": "beta", "x-foo": "alpha", "Content-Type": "application/json" } });
    const b = signAwsRequest({ ...base, headers: { "x-foo": "alpha", "Content-Type": "application/json", "X-FOO": "beta" } });
    expect(a.Authorization).toBe(b.Authorization);
    expect(a.Authorization).toContain("SignedHeaders=content-type;host;x-amz-date;x-foo");
    expect(a.Authorization.match(/x-foo/g)).toHaveLength(1);
  });

  it("caller host/date/authorization/token varian case dibuang, nilai signer menang", async () => {
    const { signAwsRequest } = await import("../../open-sse/utils/awsSigv4.js");
    const clean = signAwsRequest({ ...base, headers: { "Content-Type": "application/json" } });
    const dirty = signAwsRequest({
      ...base,
      headers: {
        "Content-Type": "application/json",
        Host: "evil.example.com",
        "X-Amz-Date": "19700101T000000Z",
        Date: "Thu, 01 Jan 1970 00:00:00 GMT",
        authorization: "AWS4-HMAC-SHA256 Credential=evil",
        "X-Amz-Security-Token": "caller-token",
      },
    });
    expect(dirty.Authorization).toBe(clean.Authorization);
    const keys = Object.keys(dirty).map((k) => k.toLowerCase());
    expect(keys.filter((k) => k === "host")).toHaveLength(1);
    expect(keys.filter((k) => k === "authorization")).toHaveLength(1);
    expect(keys).not.toContain("date");
    expect(keys).not.toContain("x-amz-security-token");
    expect(dirty.host).toBe("bedrock-runtime.us-east-1.amazonaws.com");
    expect(dirty["x-amz-date"]).toBe("20150830T123600Z");
  });

  it("session token credentials tetap ditandatangani dan menang atas caller token", async () => {
    const { signAwsRequest } = await import("../../open-sse/utils/awsSigv4.js");
    const signed = signAwsRequest({
      ...base,
      headers: { "X-AMZ-SECURITY-TOKEN": "caller-token" },
      credentials: { ...base.credentials, sessionToken: "real-token" },
    });
    expect(signed["x-amz-security-token"]).toBe("real-token");
    expect(Object.keys(signed).filter((k) => k.toLowerCase() === "x-amz-security-token")).toHaveLength(1);
    expect(signed.Authorization).toContain("x-amz-security-token");
  });

  it("redactSignedHeaders case-insensitive, redact penuh signature + token", async () => {
    const { redactSignedHeaders } = await import("../../open-sse/executors/bedrock.js");
    const out = redactSignedHeaders({
      authorization: "AWS4-HMAC-SHA256 Credential=AKID/20150830/us-east-1/bedrock/aws4_request, SignedHeaders=host, Signature=abcdef0123",
      "X-Amz-Security-Token": "real-token",
      "Content-Type": "application/json",
    });
    expect(out.authorization).toContain("Signature=<redacted>");
    expect(out.authorization).not.toContain("abcdef0123");
    expect(out["X-Amz-Security-Token"]).toBe("<redacted>");
    expect(out["Content-Type"]).toBe("application/json");
    // Bentuk asal signer (Authorization kapital) tetap ter-redact.
    const out2 = redactSignedHeaders({
      Authorization: "AWS4-HMAC-SHA256 Signature=0123abcdef",
      "x-amz-security-token": "real-token",
    });
    expect(out2.Authorization).toBe("AWS4-HMAC-SHA256 Signature=<redacted>");
    expect(out2["x-amz-security-token"]).toBe("<redacted>");
  });
});

describe("D responseCache: completion kosong tidak disimpan/dilayani", () => {
  it("isEmptyChatCompletion: hanya choices tanpa isi yang kosong", async () => {
    const { isEmptyChatCompletion } = await import("../../src/lib/yur/responseCache.js");
    // Kosong.
    expect(isEmptyChatCompletion({ choices: [] })).toBe(true);
    expect(isEmptyChatCompletion({ choices: [{ message: { role: "assistant", content: "" } }] })).toBe(true);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: "   " } }] })).toBe(true);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: null } }] })).toBe(true);
    expect(isEmptyChatCompletion({ choices: [{ text: "" }] })).toBe(true);
    expect(isEmptyChatCompletion(JSON.stringify({ choices: [{ message: { content: "" } }] }))).toBe(true);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: [{ type: "text", text: "" }] } }] })).toBe(true);
    // Tanpa choices = bukan empty (error/embeddings/bentuk lain).
    expect(isEmptyChatCompletion({ error: { message: "boom" } })).toBe(false);
    expect(isEmptyChatCompletion({ data: [{ embedding: [0.1] }] })).toBe(false);
    expect(isEmptyChatCompletion({})).toBe(false);
    expect(isEmptyChatCompletion("teks polos")).toBe(false);
    expect(isEmptyChatCompletion(null)).toBe(false);
    // Ada isi = bukan empty.
    expect(isEmptyChatCompletion({ choices: [{ message: { content: "halo" } }] })).toBe(false);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: "", reasoning_content: "mikir" } }] })).toBe(false);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: "", reasoning: "mikir" } }] })).toBe(false);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: null, tool_calls: [{ id: "1" }] } }] })).toBe(false);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: [{ type: "text", text: "halo" }] } }] })).toBe(false);
    expect(isEmptyChatCompletion({ choices: [{ message: { content: [{ type: "image_url", image_url: { url: "x" } }] } }] })).toBe(false);
    expect(isEmptyChatCompletion({ choices: [{ text: "halo" }] })).toBe(false);
    // Satu choice berisi menyelamatkan yang lain.
    expect(isEmptyChatCompletion({ choices: [{ message: { content: "" } }, { message: { content: "halo" } }] })).toBe(false);
  });

  it("store menolak empty; serve miss tanpa hit/tokensSaved", async () => {
    const { createResponseCache } = await import("../../src/lib/yur/responseCache.js");
    const cache = createResponseCache({ enabled: true });
    const empty = JSON.stringify({
      choices: [{ message: { role: "assistant", content: "" } }],
      usage: { prompt_tokens: 10, completion_tokens: 0 },
    });
    expect(cache.set("k-empty", { body: empty, totalTokens: 10 })).toBe(false);
    expect(cache.get("k-empty")).toBeNull();
    let stats = cache.stats();
    expect(stats.hits).toBe(0);
    expect(stats.tokensSaved).toBe(0);
    expect(stats.entries).toBe(0);

    const full = JSON.stringify({
      choices: [{ message: { role: "assistant", content: "halo" } }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    });
    expect(cache.set("k-full", { body: full, totalTokens: 12 })).toBe(true);
    expect(cache.get("k-full")?.body).toBe(full);
    stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.tokensSaved).toBe(12);
  });
});

describe("E logRedact: query secret lebar, param non-rahasia utuh", () => {
  it("signature/secret/password/apiKey/auth/sig/client_secret ter-redact di query", async () => {
    const { redactLogString } = await import("../../src/lib/yur/logRedact.js");
    const secrets = [
      "signature", "secret", "password", "apiKey", "api_key", "auth", "sig",
      "client_secret", "token", "access_token", "code", "key",
      "Signature", "APIKEY", "Client_Secret",
      // P3 reviewer: nama secret umum yang masih bocor di query.
      "x-api-key", "X-Api-Key", "refresh_token", "Refresh_Token",
      "id_token", "X-Amz-Signature", "x-amz-signature",
      "clientSecret", "ClientSecret", "passwd", "pwd", "PWD",
    ];
    for (const name of secrets) {
      const out = redactLogString(`GET https://api.example.com/x?${name}=RAHASIA123&page=2`);
      expect(out, name).not.toContain("RAHASIA123");
      expect(out, name).toContain(`${name}=[redacted]`);
      expect(out, name).toContain("page=2");
    }
    // Di tengah query (&) juga.
    expect(redactLogString("https://x.test/?page=2&sig=RAHASIA123&model=m1"))
      .toBe("https://x.test/?page=2&sig=[redacted]&model=m1");
  });

  it("param non-rahasia yang mirip nama secret tetap utuh", async () => {
    const { redactLogString } = await import("../../src/lib/yur/logRedact.js");
    const url = "https://x.test/?signal=ok&author=andi&monkey=banana&tokenize=1&page=2&q=halo&model=gpt&authentic=1&signaturex=1&pwdx=1&passwdx=1&clientSecretx=1&refresh_tokenize=1&id_tokenize=1&x-api-keyx=1&x-amz-signaturex=1";
    expect(redactLogString(url)).toBe(url);
  });
});
