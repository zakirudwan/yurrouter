// Kiro/Copilot live-model catalog refresh lewat pintu tunggal
// refreshConnectionCredentials (bound CAS suntikan caller; fallback
// core pintu + persist onCredentialsRefreshed). Mock hanya boundary:
// fetchOAuth (katalog upstream), refreshProviderCredentials /
// refreshCopilotToken (refresh sungguhan di dalam refreshFn).
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchOAuth: vi.fn(),
  refreshProviderCredentials: vi.fn(),
  refreshCopilotToken: vi.fn(),
}));

vi.mock("../../src/shared/utils/ssrfGuard.js", () => ({
  fetchOAuth: mocks.fetchOAuth,
  CAP_JSON_BYTES: 1024 * 1024,
}));
vi.mock("../../open-sse/services/oauthCredentialManager.js", () => ({
  refreshProviderCredentials: mocks.refreshProviderCredentials,
}));
vi.mock("../../open-sse/services/tokenRefresh.js", async (importOriginal) => ({
  ...(await importOriginal()),
  refreshCopilotToken: mocks.refreshCopilotToken,
}));

import { resolveKiroModels, clearKiroModelCache } from "../../open-sse/services/kiroModels.js";
import { resolveCopilotModels, clearCopilotModelCache } from "../../open-sse/services/copilotModels.js";
import { refreshConnectionCredentials as coreGate } from "../../open-sse/services/refreshConnectionCredentials.js";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
const kiroCatalog = () => jsonResponse({ models: [{ modelId: "claude-sonnet", modelName: "Claude Sonnet" }] });
const copilotCatalog = () => jsonResponse({
  data: [{ id: "gpt-x", name: "GPT X", capabilities: { type: "chat" }, policy: { state: "enabled" } }],
});
const bearerOf = (call) => call[1].headers.Authorization;

// Gate palsu yang menjalankan refreshFn sungguhan lalu menggabungkan
// hasilnya seperti core (tanpa DB/CAS) — untuk tracer wiring.
function fakeGate(calls, casApplied = true) {
  return async (provider, credentials, opts) => {
    calls.push({ provider, credentials, opts });
    const result = await opts.refreshFn({ ...credentials });
    if (!result) return { refreshed: false, casApplied: null, credentials, error: "no" };
    return {
      refreshed: true,
      casApplied,
      credentials: {
        ...credentials,
        ...result,
        providerSpecificData: {
          ...credentials.providerSpecificData,
          ...result.providerSpecificData,
        },
      },
    };
  };
}

describe("oauth refresh models bound (kiro/copilot katalog)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearKiroModelCache();
    clearCopilotModelCache();
  });

  it("slice1 tracer kiro: 401 refresh lewat gate suntikan, retry token pintu, mutasi in-place", async () => {
    mocks.fetchOAuth
      .mockResolvedValueOnce(jsonResponse({ error: "expired" }, 401))
      .mockResolvedValueOnce(kiroCatalog());
    mocks.refreshProviderCredentials.mockResolvedValue({
      accessToken: "at-kiro-baru", refreshToken: "rt-kiro-baru", expiresIn: 3600,
    });
    const calls = [];
    const onCredentialsRefreshed = vi.fn();
    const credentials = {
      connectionId: "kiro-conn-1",
      accessToken: "at-kiro-lama",
      refreshToken: "rt-kiro-lama",
      providerSpecificData: { profileArn: "arn:aws:codewhisperer:us-east-1:123:profile/ABC" },
    };
    const result = await resolveKiroModels(credentials, {
      log: console,
      forceRefresh: true,
      refreshConnectionCredentials: fakeGate(calls),
      onCredentialsRefreshed,
    });
    expect(result.models.map((m) => m.id)).toContain("claude-sonnet");
    expect(calls).toHaveLength(1);
    expect(calls[0].provider).toBe("kiro");
    expect(calls[0].opts.force).toBe(true);
    expect(calls[0].opts.purpose).toBeUndefined();
    expect(mocks.refreshProviderCredentials).toHaveBeenCalledWith(
      "kiro", expect.objectContaining({ refreshToken: "rt-kiro-lama" }), console,
    );
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);
    expect(bearerOf(mocks.fetchOAuth.mock.calls[1])).toBe("Bearer at-kiro-baru");
    expect(credentials.accessToken).toBe("at-kiro-baru");
    expect(credentials.refreshToken).toBe("rt-kiro-baru");
    expect(onCredentialsRefreshed).not.toHaveBeenCalled();
  });

  it("slice2 tracer copilot: 403 refresh purpose copilot, tanpa expiresAt copilot, mutasi psd", async () => {
    mocks.fetchOAuth
      .mockResolvedValueOnce(jsonResponse({ error: "stale" }, 403))
      .mockResolvedValueOnce(copilotCatalog());
    mocks.refreshCopilotToken.mockResolvedValue({ token: "cop-baru", expiresAt: 1893456000 });
    const calls = [];
    const onCredentialsRefreshed = vi.fn();
    const credentials = {
      connectionId: "gh-conn-1",
      accessToken: "gh-at",
      refreshToken: "gh-rt",
      providerSpecificData: { copilotToken: "cop-lama", copilotTokenExpiresAt: 1 },
    };
    const result = await resolveCopilotModels(credentials, {
      log: console,
      forceRefresh: true,
      refreshConnectionCredentials: fakeGate(calls),
      onCredentialsRefreshed,
    });
    expect(result.models.map((m) => m.id)).toEqual(["gpt-x"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].provider).toBe("github");
    expect(calls[0].opts.force).toBe(true);
    expect(calls[0].opts.purpose).toBe("copilot");
    expect(mocks.refreshCopilotToken).toHaveBeenCalledWith("gh-at");
    // refreshFn shape: copilotTokenExpiresAt di psd, TIDAK ada expiresAt
    // (expiry copilot bukan expiry kredensial GitHub).
    const refreshResult = await calls[0].opts.refreshFn({ accessToken: "gh-at" });
    expect(refreshResult).toEqual({
      copilotToken: "cop-baru",
      copilotTokenExpiresAt: 1893456000,
      providerSpecificData: { copilotToken: "cop-baru", copilotTokenExpiresAt: 1893456000 },
    });
    expect(refreshResult).not.toHaveProperty("expiresAt");
    expect(bearerOf(mocks.fetchOAuth.mock.calls[1])).toBe("Bearer cop-baru");
    expect(credentials.providerSpecificData.copilotToken).toBe("cop-baru");
    expect(credentials.providerSpecificData.copilotTokenExpiresAt).toBe(1893456000);
    expect(onCredentialsRefreshed).not.toHaveBeenCalled();
  });

  // Bound palsu yang mendelegasikan ke CORE pintu asli dengan
  // loadConnection/persist simulasi DB: CAS kalah -> adopsi pemenang.
  function coreBound({ dbRow, persistResult, persistCalls }) {
    return (provider, credentials, opts) => coreGate({
      provider,
      credentials,
      ...opts,
      loadConnection: async () => dbRow,
      persist: async (arg) => { persistCalls.push(arg); return persistResult; },
    });
  }

  it("slice3 kiro CAS kalah: retry katalog token pemenang DB, expected RT DB", async () => {
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer at-pemenang" ? kiroCatalog() : jsonResponse({}, 401));
    mocks.refreshProviderCredentials.mockResolvedValue({
      accessToken: "at-kita", refreshToken: "rt-kita", expiresIn: 3600,
    });
    const persistCalls = [];
    const credentials = {
      connectionId: "kiro-conn-cas", accessToken: "at-lama", refreshToken: "rt-db",
      providerSpecificData: {},
    };
    const result = await resolveKiroModels(credentials, {
      log: console, forceRefresh: true,
      refreshConnectionCredentials: coreBound({
        dbRow: { accessToken: "at-lama", refreshToken: "rt-db" },
        persistResult: { applied: false, current: { accessToken: "at-pemenang", refreshToken: "rt-pemenang" } },
        persistCalls,
      }),
    });
    expect(result.models.map((m) => m.id)).toContain("claude-sonnet");
    expect(persistCalls).toHaveLength(1);
    expect(persistCalls[0].expectedRefreshToken).toBe("rt-db");
    expect(bearerOf(mocks.fetchOAuth.mock.calls[1])).toBe("Bearer at-pemenang");
    expect(credentials.accessToken).toBe("at-pemenang");
    expect(credentials.refreshToken).toBe("rt-pemenang");
  });

  it("slice3 copilot CAS kalah: expected RT GitHub DB, retry copilot pemenang, tanpa expiresAt copilot", async () => {
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer cop-pemenang" ? copilotCatalog() : jsonResponse({}, 401));
    mocks.refreshCopilotToken.mockResolvedValue({ token: "cop-kita", expiresAt: 1893456000 });
    const persistCalls = [];
    const credentials = {
      connectionId: "gh-conn-cas", accessToken: "gh-at", refreshToken: "gh-rt-db",
      providerSpecificData: { copilotToken: "cop-lama" },
    };
    const result = await resolveCopilotModels(credentials, {
      log: console, forceRefresh: true,
      refreshConnectionCredentials: coreBound({
        dbRow: { accessToken: "gh-at", refreshToken: "gh-rt-db", providerSpecificData: { copilotToken: "cop-lama" } },
        persistResult: {
          applied: false,
          current: {
            accessToken: "gh-at-pemenang", refreshToken: "gh-rt-pemenang",
            providerSpecificData: { copilotToken: "cop-pemenang", copilotTokenExpiresAt: 1893459999 },
          },
        },
        persistCalls,
      }),
    });
    expect(result.models.map((m) => m.id)).toEqual(["gpt-x"]);
    expect(persistCalls).toHaveLength(1);
    // CAS expected = RT GitHub DB, bukan copilotToken baru.
    expect(persistCalls[0].expectedRefreshToken).toBe("gh-rt-db");
    expect(persistCalls[0].updates).not.toHaveProperty("expiresAt");
    expect(persistCalls[0].updates.providerSpecificData.copilotToken).toBe("cop-kita");
    expect(bearerOf(mocks.fetchOAuth.mock.calls[1])).toBe("Bearer cop-pemenang");
    expect(credentials.providerSpecificData.copilotToken).toBe("cop-pemenang");
  });

  it("slice4 kiro: CAS kalah + retry 401 -> flight kedua force, retry terakhir sukses (2 flight/3 fetch)", async () => {
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer at-flight2" ? kiroCatalog() : jsonResponse({}, 401));
    const calls = [];
    const gate = async (provider, credentials, opts) => {
      calls.push({ provider, credentials, opts });
      if (calls.length === 1) {
        return { refreshed: true, casApplied: false, credentials: { ...credentials, accessToken: "at-pemenang", refreshToken: "rt-pemenang" } };
      }
      return { refreshed: true, casApplied: true, credentials: { ...credentials, accessToken: "at-flight2", refreshToken: "rt-flight2" } };
    };
    const credentials = {
      connectionId: "kiro-conn-f2", accessToken: "at-lama", refreshToken: "rt-lama",
      providerSpecificData: {},
    };
    const result = await resolveKiroModels(credentials, {
      log: console, forceRefresh: true, refreshConnectionCredentials: gate,
    });
    expect(result.models.map((m) => m.id)).toContain("claude-sonnet");
    expect(calls).toHaveLength(2);
    expect(calls[1].opts.force).toBe(true);
    expect(calls[1].opts.purpose).toBeUndefined();
    expect(calls[1].credentials.refreshToken).toBe("rt-pemenang");
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(3);
    expect(credentials.accessToken).toBe("at-flight2");
  });

  it("slice4 copilot: CAS kalah + retry 403 -> flight kedua purpose sama; casApplied true ditolak = null tanpa flight lagi", async () => {
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer cop-flight2" ? copilotCatalog() : jsonResponse({}, 403));
    const calls = [];
    const gate = async (provider, credentials, opts) => {
      calls.push({ provider, credentials, opts });
      const tok = calls.length === 1 ? "cop-pemenang" : "cop-flight2";
      return {
        refreshed: true, casApplied: calls.length > 1,
        credentials: { ...credentials, providerSpecificData: { copilotToken: tok, copilotTokenExpiresAt: 1893456000 } },
      };
    };
    const credentials = {
      connectionId: "gh-conn-f2", accessToken: "gh-at", refreshToken: "gh-rt",
      providerSpecificData: { copilotToken: "cop-lama" },
    };
    const result = await resolveCopilotModels(credentials, {
      log: console, forceRefresh: true, refreshConnectionCredentials: gate,
    });
    expect(result.models.map((m) => m.id)).toEqual(["gpt-x"]);
    expect(calls).toHaveLength(2);
    expect(calls[1].opts.purpose).toBe("copilot");
    expect(calls[1].opts.force).toBe(true);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(3);

    // Varian: casApplied true + retry ditolak -> null, tanpa refresh lagi.
    vi.clearAllMocks(); clearKiroModelCache(); clearCopilotModelCache();
    mocks.fetchOAuth.mockResolvedValue(jsonResponse({}, 401));
    const calls2 = [];
    const gate2 = async (provider, credentials2, opts) => {
      calls2.push({ provider, opts });
      return { refreshed: true, casApplied: true, credentials: { ...credentials2, accessToken: "at-baru", refreshToken: "rt-baru" } };
    };
    const rejected = await resolveKiroModels(
      { connectionId: "kiro-conn-true", accessToken: "at-lama", refreshToken: "rt-lama", providerSpecificData: {} },
      { log: console, forceRefresh: true, refreshConnectionCredentials: gate2 },
    );
    expect(rejected).toBeNull();
    expect(calls2).toHaveLength(1);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);
  });

  it("slice5 single-flight: dua resolve kiro bersamaan satu refresh (fallback core)", async () => {
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer at-baru" ? kiroCatalog() : jsonResponse({}, 401));
    mocks.refreshProviderCredentials.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return { accessToken: "at-baru", refreshToken: "rt-baru", expiresIn: 3600 };
    });
    const mk = () => ({
      connectionId: "kiro-conn-sf", accessToken: "at-lama", refreshToken: "rt-lama",
      providerSpecificData: {},
    });
    const [a, b] = await Promise.all([
      resolveKiroModels(mk(), { log: console, forceRefresh: true }),
      resolveKiroModels(mk(), { log: console, forceRefresh: true }),
    ]);
    expect(a.models.length).toBeGreaterThan(0);
    expect(b.models.length).toBeGreaterThan(0);
    expect(mocks.refreshProviderCredentials).toHaveBeenCalledTimes(1);
  });

  it("revisi P1 fallback copilot tanpa RT/id: dua akun bersamaan tidak berbagi flight/token", async () => {
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      ["Bearer cop-baru-A", "Bearer cop-baru-B"].includes(init.headers.Authorization)
        ? copilotCatalog()
        : jsonResponse({}, 401));
    mocks.refreshCopilotToken.mockImplementation(async (accessToken) => {
      await new Promise((r) => setTimeout(r, 25));
      return { token: accessToken === "gh-at-A" ? "cop-baru-A" : "cop-baru-B", expiresAt: 1893456000 };
    });
    const credsA = { accessToken: "gh-at-A", providerSpecificData: { copilotToken: "cop-lama-A" } };
    const credsB = { accessToken: "gh-at-B", providerSpecificData: { copilotToken: "cop-lama-B" } };
    const [a, b] = await Promise.all([
      resolveCopilotModels(credsA, { log: console, forceRefresh: true }),
      resolveCopilotModels(credsB, { log: console, forceRefresh: true }),
    ]);
    expect(a.models.map((m) => m.id)).toEqual(["gpt-x"]);
    expect(b.models.map((m) => m.id)).toEqual(["gpt-x"]);
    // Refresh per akun: masing-masing accessToken GitHub dipakai sekali.
    expect(mocks.refreshCopilotToken.mock.calls.map((c) => c[0]).sort())
      .toEqual(["gh-at-A", "gh-at-B"]);
    // Tidak ada adopsi silang: psd + accessToken tetap milik akun sendiri.
    expect(credsA.providerSpecificData.copilotToken).toBe("cop-baru-A");
    expect(credsB.providerSpecificData.copilotToken).toBe("cop-baru-B");
    expect(credsA.accessToken).toBe("gh-at-A");
    expect(credsB.accessToken).toBe("gh-at-B");
    const retryBearers = mocks.fetchOAuth.mock.calls
      .map((c) => c[1].headers.Authorization)
      .filter((h) => h.includes("cop-baru"));
    expect(retryBearers.sort()).toEqual(["Bearer cop-baru-A", "Bearer cop-baru-B"]);
  });

  it("slice6 fallback tanpa suntikan: persist adapter strip existingProviderSpecificData, shape persis", async () => {
    mocks.fetchOAuth
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(kiroCatalog());
    mocks.refreshProviderCredentials.mockResolvedValue({
      accessToken: "at-baru", refreshToken: "rt-baru", expiresIn: 3600,
      expiresAt: "2026-12-21T03:00:00.000Z", lastRefreshAt: "2026-12-21T02:00:00.000Z",
    });
    const persisted = [];
    const result = await resolveKiroModels(
      { connectionId: "kiro-conn-fb", accessToken: "at-lama", refreshToken: "rt-lama", providerSpecificData: { clientId: "c1" } },
      { log: console, forceRefresh: true, onCredentialsRefreshed: async (u) => { persisted.push(u); } },
    );
    expect(result.models.length).toBeGreaterThan(0);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toEqual({
      accessToken: "at-baru", refreshToken: "rt-baru", expiresIn: 3600,
      expiresAt: "2026-12-21T03:00:00.000Z", lastRefreshAt: "2026-12-21T02:00:00.000Z",
    });
    expect(persisted[0]).not.toHaveProperty("existingProviderSpecificData");

    vi.clearAllMocks(); clearCopilotModelCache();
    mocks.fetchOAuth
      .mockResolvedValueOnce(jsonResponse({}, 401))
      .mockResolvedValueOnce(copilotCatalog());
    mocks.refreshCopilotToken.mockResolvedValue({ token: "cop-baru", expiresAt: 1893456000 });
    const persistedCop = [];
    const resultCop = await resolveCopilotModels(
      { connectionId: "gh-conn-fb", accessToken: "gh-at", refreshToken: "gh-rt", providerSpecificData: { copilotToken: "cop-lama" } },
      { log: console, forceRefresh: true, onCredentialsRefreshed: async (u) => { persistedCop.push(u); } },
    );
    expect(resultCop.models.map((m) => m.id)).toEqual(["gpt-x"]);
    expect(persistedCop).toHaveLength(1);
    expect(persistedCop[0]).not.toHaveProperty("existingProviderSpecificData");
    expect(persistedCop[0]).not.toHaveProperty("expiresAt");
    expect(persistedCop[0].copilotToken).toBe("cop-baru");
    expect(persistedCop[0].providerSpecificData).toEqual({
      copilotToken: "cop-baru", copilotTokenExpiresAt: 1893456000,
    });
    expect(Object.keys(persistedCop[0]).sort()).toEqual(
      ["copilotToken", "copilotTokenExpiresAt", "lastRefreshAt", "providerSpecificData"],
    );
  });

  it("slice7 gagal bersih: refresh null, persist throw, baris hilang, gate throw", async () => {
    // refresh null -> null, tanpa retry katalog
    mocks.fetchOAuth.mockResolvedValue(jsonResponse({}, 401));
    mocks.refreshProviderCredentials.mockResolvedValue(null);
    expect(await resolveKiroModels(
      { connectionId: "kiro-conn-null", accessToken: "at-lama", refreshToken: "rt-lama", providerSpecificData: {} },
      { log: console, forceRefresh: true },
    )).toBeNull();
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);

    vi.clearAllMocks(); clearCopilotModelCache();
    mocks.fetchOAuth.mockResolvedValue(jsonResponse({}, 403));
    mocks.refreshCopilotToken.mockResolvedValue(null);
    expect(await resolveCopilotModels(
      { connectionId: "gh-conn-null", accessToken: "gh-at", refreshToken: "gh-rt", providerSpecificData: { copilotToken: "cop-lama" } },
      { log: console, forceRefresh: true },
    )).toBeNull();
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(1);

    // persist throw (fallback): token baru tetap dipakai, katalog sukses
    vi.clearAllMocks(); clearKiroModelCache();
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer at-baru" ? kiroCatalog() : jsonResponse({}, 401));
    mocks.refreshProviderCredentials.mockResolvedValue({
      accessToken: "at-baru", refreshToken: "rt-baru", expiresIn: 3600,
    });
    const afterThrow = await resolveKiroModels(
      { connectionId: "kiro-conn-throw", accessToken: "at-lama", refreshToken: "rt-lama", providerSpecificData: {} },
      { log: console, forceRefresh: true, onCredentialsRefreshed: async () => { throw new Error("db down"); } },
    );
    expect(afterThrow.models.length).toBeGreaterThan(0);

    // baris hilang: CAS applied false current null, retry token kita sukses
    vi.clearAllMocks(); clearKiroModelCache();
    mocks.fetchOAuth.mockImplementation(async (url, init) =>
      init.headers.Authorization === "Bearer at-kita" ? kiroCatalog() : jsonResponse({}, 401));
    mocks.refreshProviderCredentials.mockResolvedValue({
      accessToken: "at-kita", refreshToken: "rt-kita", expiresIn: 3600,
    });
    const persistCalls = [];
    const rowGone = await resolveKiroModels(
      { connectionId: "kiro-conn-gone", accessToken: "at-lama", refreshToken: "rt-db", providerSpecificData: {} },
      {
        log: console, forceRefresh: true,
        refreshConnectionCredentials: coreBound({
          dbRow: { accessToken: "at-lama", refreshToken: "rt-db" },
          persistResult: { applied: false, current: null },
          persistCalls,
        }),
      },
    );
    expect(rowGone.models.length).toBeGreaterThan(0);
    expect(mocks.fetchOAuth).toHaveBeenCalledTimes(2);

    // gate throw -> null bersih
    vi.clearAllMocks(); clearCopilotModelCache();
    mocks.fetchOAuth.mockResolvedValue(jsonResponse({}, 401));
    expect(await resolveCopilotModels(
      { connectionId: "gh-conn-gthrow", accessToken: "gh-at", refreshToken: "gh-rt", providerSpecificData: { copilotToken: "cop-lama" } },
      { log: console, forceRefresh: true, refreshConnectionCredentials: async () => { throw new Error("gate down"); } },
    )).toBeNull();
  });

  describe("slice8 gate refreshKiroToken/refreshCopilotToken", () => {
    const gate = join(process.cwd(), "..", "scripts", "check-oauth-refresh-gate.mjs");
    function fixture(name, source) {
      const root = mkdtempSync(join(tmpdir(), "oauth-gate-models-"));
      mkdirSync(join(root, "open-sse", "services"), { recursive: true });
      writeFileSync(join(root, "open-sse", "services", name), source);
      return root;
    }
    it.each([
      ["langsung-kiro.js", "export const f = (rt, psd, log) => refreshKiroToken(rt, psd, log);\n"],
      ["langsung-copilot.js", "export const f = (at) => refreshCopilotToken(at);\n"],
      ["bracket.js", "export const f = (e, at) => e[\"refreshCopilotToken\"](at);\n"],
      ["alias.js", "export const f = () => { const g = refreshKiroToken; return g; };\n"],
      ["destruktur.js", "export const f = (e) => { const { refreshCopilotToken: g } = e; return g; };\n"],
      ["kedua.js", "export const o = { refreshFn: (c) => refreshCopilotToken(c.accessToken), x: refreshCopilotToken(y) };\n"],
    ])("fixture bypass %s ditolak gate", (name, source) => {
      let failed = false;
      try {
        execFileSync("node", [gate, fixture(name, source)], { encoding: "utf8" });
      } catch (e) {
        failed = true;
        expect(String(e.stdout || "") + String(e.stderr || "")).toContain(name);
      }
      expect(failed).toBe(true);
    });

    it("positif: satu panggilan baris refreshFn lolos", () => {
      const root = fixture("sah.js",
        "export const o = { refreshFn: (c) => refreshCopilotToken(c.accessToken) };\n"
        + "export const p = { refreshFn: (c) => refreshProviderCredentials(\"kiro\", c, log) };\n");
      const out = execFileSync("node", [gate, root], { encoding: "utf8" });
      expect(out).toContain("oauth-refresh-gate OK");
    });
  });

  it("slice9 wiring caller statis: connectionId+expiresAt+lastRefreshAt+suntik bound, tanpa onCredentialsRefreshed persist", () => {
    const providers = readFileSync(
      join(process.cwd(), "..", "src", "app", "api", "providers", "[id]", "models", "route.js"), "utf8");
    const v1 = readFileSync(
      join(process.cwd(), "..", "src", "app", "api", "v1", "models", "route.js"), "utf8");
    const segment = (src, marker, len = 900) => {
      const i = src.indexOf(marker);
      expect(i, marker).toBeGreaterThanOrEqual(0);
      return src.slice(i, i + len);
    };
    const kiroProviders = segment(providers, "resolveKiroModels(credentials");
    expect(providers).toContain("connectionId: connection.id");
    expect(providers).toContain("expiresAt: connection.expiresAt");
    expect(providers).toContain("lastRefreshAt: connection.lastRefreshAt");
    expect(kiroProviders).toContain("refreshConnectionCredentials");
    expect(kiroProviders).not.toContain("onCredentialsRefreshed");

    const kiroV1 = segment(v1, "kiro: async (conn)");
    expect(kiroV1).toContain("connectionId: conn.id");
    expect(kiroV1).toContain("expiresAt: conn.expiresAt");
    expect(kiroV1).toContain("lastRefreshAt: conn.lastRefreshAt");
    expect(kiroV1).toContain("refreshConnectionCredentials");
    expect(kiroV1).not.toContain("onCredentialsRefreshed");

    const githubV1 = segment(v1, "github: async (conn)");
    expect(githubV1).toContain("connectionId: conn.id");
    expect(githubV1).toContain("expiresAt: conn.expiresAt");
    expect(githubV1).toContain("lastRefreshAt: conn.lastRefreshAt");
    expect(githubV1).toContain("refreshConnectionCredentials");
    expect(githubV1).not.toContain("onCredentialsRefreshed");
  });
});
