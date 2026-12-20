// jwtSecret redact (9RouterX #389 selektif): 8 kunci secret eksplisit
// tidak pernah keluar GET/PATCH /api/settings, 6 di antaranya
// write-protected di PATCH (oidc/webhook tetap boleh ditulis admin),
// export database copot hanya 4 kunci asing, backup config-only
// stripSecrets copot masterKey+4 asing, importDb copot 4 asing.
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/network/outboundProxy", () => ({
  applyOutboundProxyEnv: vi.fn(), validateOutboundProxySettings: () => null,
  getOutboundProxyError: () => null,
}));
vi.mock("open-sse/services/combo.js", () => ({ resetComboRotation: vi.fn() }));
vi.mock("@/lib/auth/oidc", () => ({ validateOidcSettingsPatch: () => null }));
vi.mock("@/lib/yur/pipelineSettings", () => ({
  normalizeComboStrategies: (v) => ({ value: v }), normalizeFairshare: (v) => ({ value: v }),
  normalizePersonaSettings: (v) => ({ value: v }),
}));
vi.mock("@/lib/yur/featureFlags", () => ({
  normalizeFeatureFlags: (v) => v || {}, flagEnvOverrides: () => ({}), allFlags: () => ({}), setSettingsFlags: () => {}, isEnabled: () => false,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  revokeAllDashboardSessions: vi.fn(), setDashboardAuthCookie: vi.fn(),
}));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => true }));

const route = await import("../../src/app/api/settings/route.js");
const { stripSecrets } = await import("../../src/lib/yur/backup.js");

const SECRET8 = ["password", "oidcClientSecret", "webhookSecret", "mitmSudoEncrypted",
  "jwtSecret", "apiKeySecret", "initialPassword", "masterKey"];
const ASING4 = ["jwtSecret", "apiKeySecret", "initialPassword", "masterKey"];
const PROTECTED6 = ["password", "mitmSudoEncrypted", "jwtSecret", "apiKeySecret",
  "initialPassword", "masterKey"];

function storedSettings() {
  return {
    password: "$2a$hash", oidcClientSecret: "oidc-sec", webhookSecret: "wh-sec",
    mitmSudoEncrypted: "mitm-enc", jwtSecret: "jwt-sec", apiKeySecret: 12345,
    initialPassword: { nested: "init" }, masterKey: "master-sec",
    oidcIssuerUrl: "https://idp.example", oidcClientId: "cid",
    kunciAsing: "tetap-keluar", tokenSaver: { enabled: true }, requireApiKey: true,
    alertTargets: [{ id: "t1", botToken: "bot-sec", secret: "alert-sec", chatId: "9" }],
  };
}

beforeEach(() => { db.getSettings.mockReset(); db.updateSettings.mockReset(); });

describe("GET /api/settings redact 8 secret", () => {
  it("omit total kedelapan (termasuk non-string), flag lama utuh, asing non-secret keluar", async () => {
    db.getSettings.mockResolvedValue(storedSettings());
    const res = await route.GET();
    const json = await res.json();
    for (const k of SECRET8) expect(json, k).not.toHaveProperty(k);
    expect(json.hasPassword).toBe(true);
    expect(json.oidcConfigured).toBe(true);
    expect(json.webhookSecretConfigured).toBe(true);
    expect(json.kunciAsing).toBe("tetap-keluar");
    expect(json.tokenSaver).toEqual({ enabled: true });
    expect(json.requireApiKey).toBe(true);
    expect(json.alertTargets).toEqual([{ id: "t1", chatId: "9", botTokenConfigured: true, secretConfigured: true }]);
    expect(JSON.stringify(json)).not.toContain("jwt-sec");
    expect(JSON.stringify(json)).not.toContain("master-sec");
  });
});

describe("PATCH /api/settings write-protect + redact", () => {
  it("6 kunci protected nilai apa pun tidak menimpa tersimpan, respons omit 8, 200", async () => {
    const stored = storedSettings();
    db.getSettings.mockResolvedValue(stored);
    db.updateSettings.mockImplementation(async (body) => ({ ...stored, ...body }));
    const body = { kunciAsing: "baru" };
    for (const k of PROTECTED6) body[k] = "SERANGAN";
    const res = await route.PATCH({ json: async () => ({ ...body }), headers: new Headers() });
    expect(res.status).toBe(200);
    const sent = db.updateSettings.mock.calls[0][0];
    for (const k of PROTECTED6) expect(sent, k).not.toHaveProperty(k);
    const json = await res.json();
    for (const k of SECRET8) expect(json, k).not.toHaveProperty(k);
    expect(json.kunciAsing).toBe("baru");
  });

  it("oidcClientSecret + webhookSecret tetap boleh ditulis admin", async () => {
    const stored = storedSettings();
    db.getSettings.mockResolvedValue(stored);
    db.updateSettings.mockImplementation(async (body) => ({ ...stored, ...body }));
    const res = await route.PATCH({
      json: async () => ({ oidcClientSecret: "oidc-baru", webhookSecret: "wh-baru" }),
      headers: new Headers(),
    });
    expect(res.status).toBe(200);
    const sent = db.updateSettings.mock.calls[0][0];
    expect(sent.oidcClientSecret).toBe("oidc-baru");
    expect(sent.webhookSecret).toBe("wh-baru");
    const json = await res.json();
    expect(json).not.toHaveProperty("oidcClientSecret");
    expect(json).not.toHaveProperty("webhookSecret");
  });
});

describe("backup config-only stripSecrets", () => {
  it("copot masterKey+4 asing di settings (dan bersarang), non-secret tetap", () => {
    const payload = {
      settings: { ...storedSettings(), nested: { masterKey: "m2", jwtSecret: "j2", biasa: 1 } },
      apiKeys: [{ id: "k1", key: "sk-x" }],
    };
    const out = stripSecrets(payload);
    for (const k of ASING4) expect(out.settings, k).not.toHaveProperty(k);
    expect(out.settings.nested).toEqual({ biasa: 1 });
    expect(out.settings.kunciAsing).toBe("tetap-keluar");
    expect(out.settings.tokenSaver).toEqual({ enabled: true });
    expect(out.settings.requireApiKey).toBe(true);
    expect(JSON.stringify(out)).not.toContain("master-sec");
  });
});

describe("exportDb/importDb 4 kunci asing (DB sementara)", () => {
  it("export copot hanya 4 asing; import copot 4 asing, kunciAsing+password tetap", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yurrouter-redact-"));
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
    vi.resetModules();
    try {
      const { exportDb, importDb, updateSettings, getSettings } =
        await import("../../src/lib/db/index.js");
      await updateSettings({ ...storedSettings() });
      const exported = await exportDb();
      for (const k of ASING4) expect(exported.settings, k).not.toHaveProperty(k);
      expect(exported.settings.password).toBe("$2a$hash");
      expect(exported.settings.oidcClientSecret).toBe("oidc-sec");
      expect(exported.settings.kunciAsing).toBe("tetap-keluar");

      await importDb({
        settings: { ...storedSettings(), kunciAsing: "dari-import" },
        providerConnections: [], providerNodes: [], proxyPools: [],
        apiKeys: [], combos: [], modelAliases: {}, customModels: [],
        mitmAlias: {}, pricing: {},
      });
      const after = await getSettings();
      for (const k of ASING4) expect(after, k).not.toHaveProperty(k);
      expect(after.password).toBe("$2a$hash");
      expect(after.kunciAsing).toBe("dari-import");
    } finally {
      try { global._dbAdapter?.instance?.close?.(); } catch {}
      delete global._dbAdapter;
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
    }
  }, 30000);
});
