// Route-level round-trip push channel: GET /api/yur/alerts dan GET/PATCH
// /api/settings tidak pernah membocorkan kredensial URL push, dan PATCH
// berbentuk teredaksi (toggle/edit parsial) memulihkan kredensial tersimpan.
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/db/index.js", () => ({ getSettings: db.getSettings }));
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
  normalizeFeatureFlags: (v) => v || {}, flagEnvOverrides: () => ({}), allFlags: () => ({}),
  setSettingsFlags: () => {}, isEnabled: () => true,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  revokeAllDashboardSessions: vi.fn(), setDashboardAuthCookie: vi.fn(),
}));
vi.mock("@dashboardGuard", () => ({ isLocalRequest: () => true }));
vi.mock("@/lib/yur/trafficInspector", () => ({
  authorizeTrafficInspector: async () => ({ status: 200 }),
}));
vi.mock("@/lib/yur/securityLog", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("@/lib/yur/alertScannerRuntime", () => ({
  alertScanSnapshot: vi.fn(async () => ({})), ensureAlertScanner: vi.fn(),
  isAlertScannerRunning: () => false,
}));

const settingsRoute = await import("../../src/app/api/settings/route.js");
const alertsRoute = await import("../../src/app/api/yur/alerts/route.js");

const PUSHOVER_URL = "https://api.pushover.net/1/messages.json?token=tok-rahasia&user=usr-rahasia";
const DINGTALK_SECRET = "dt-secret-rahasia";
const DINGTALK_URL = `https://oapi.dingtalk.com/robot/send?access_token=acc-rahasia&secret=${DINGTALK_SECRET}`;
const SERVERCHAN_URL = "https://sctapi.ftqq.com/SCTrahasia.send";

function storedSettings() {
  return {
    password: "$2a$hash",
    alertTargets: [
      { type: "pushover", url: PUSHOVER_URL, secret: "hmac-po", enabled: true, events: [] },
      { type: "dingtalk", url: DINGTALK_URL, secret: "hmac-dt", enabled: true, events: [] },
      { type: "serverchan", url: SERVERCHAN_URL, secret: "", enabled: true, events: [] },
    ],
    alertScannerEnabled: false,
  };
}

function assertNoSecrets(json) {
  const text = JSON.stringify(json);
  for (const secret of ["tok-rahasia", "usr-rahasia", "acc-rahasia", DINGTALK_SECRET, "SCTrahasia", "hmac-po", "hmac-dt"]) {
    expect(text).not.toContain(secret);
  }
}

beforeEach(() => {
  db.getSettings.mockReset();
  db.updateSettings.mockReset();
});

describe("route push channel: GET /api/settings + /api/yur/alerts", () => {
  it("GET settings mengembalikan URL teredaksi tanpa token/secret/SendKey", async () => {
    db.getSettings.mockResolvedValue(storedSettings());
    const res = await settingsRoute.GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    assertNoSecrets(json);
    expect(json.alertTargets).toHaveLength(3);
    for (const t of json.alertTargets) expect(t.url).toContain("***");
    expect(json.alertTargets.map((t) => t.secretConfigured)).toEqual([true, true, false]);
  });

  it("GET /api/yur/alerts mengembalikan targetTypes baru + target teredaksi", async () => {
    db.getSettings.mockResolvedValue(storedSettings());
    const res = await alertsRoute.GET({ cookies: { get: () => ({ value: "sesi" }) } });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.targetTypes).toEqual([
      "telegram", "discord", "slack", "generic", "pushover", "dingtalk", "serverchan",
    ]);
    assertNoSecrets(json);
    expect(json.targets).toHaveLength(3);
    for (const t of json.targets) expect(t.url).toContain("***");
    expect(json.targets[2].url).toMatch(/\*\*\*[0-9a-f]{8}\.send$/);
  });
});

describe("route push channel: PATCH /api/settings round-trip", () => {
  it("toggle enabled dari bentuk teredaksi mempertahankan URL + secret asli", async () => {
    const stored = storedSettings();
    db.getSettings.mockResolvedValue(stored);
    db.updateSettings.mockImplementation(async (body) => ({ ...stored, ...body }));

    const getRes = await settingsRoute.GET();
    const { alertTargets } = await getRes.json();
    const toggled = alertTargets.map((t) => ({ ...t, enabled: false }));

    const res = await settingsRoute.PATCH({
      json: async () => ({ alertTargets: toggled }),
      headers: new Headers(),
    });
    expect(res.status).toBe(200);
    const sent = db.updateSettings.mock.calls[0][0].alertTargets;
    expect(sent.map((t) => t.url)).toEqual([PUSHOVER_URL, DINGTALK_URL, SERVERCHAN_URL]);
    expect(sent.map((t) => t.secret)).toEqual(["hmac-po", "hmac-dt", ""]);
    expect(sent.every((t) => t.enabled === false)).toBe(true);

    const json = await res.json();
    assertNoSecrets(json);
    for (const t of json.alertTargets) expect(t.url).toContain("***");
  });

  it("edit parsial URL teredaksi (tambah query) memulihkan SendKey/token lalu menyimpan URL final", async () => {
    const stored = storedSettings();
    db.getSettings.mockResolvedValue(stored);
    db.updateSettings.mockImplementation(async (body) => ({ ...stored, ...body }));

    const { alertTargets } = await (await settingsRoute.GET()).json();
    const edited = [
      { ...alertTargets[0], url: `${alertTargets[0].url}&sound=siren` },
      { ...alertTargets[2], url: `${alertTargets[2].url}?channel=9` },
    ];
    const res = await settingsRoute.PATCH({
      json: async () => ({ alertTargets: edited }),
      headers: new Headers(),
    });
    expect(res.status).toBe(200);
    const sent = db.updateSettings.mock.calls[0][0].alertTargets;
    expect(sent[0].url).toBe(`${PUSHOVER_URL}&sound=siren`);
    expect(sent[1].url).toBe(`${SERVERCHAN_URL}?channel=9`);
    expect(sent[0].url).not.toContain("***");
    expect(sent[1].url).not.toContain("***");
  });

  it("target baru dengan URL ber-marker tak dikenal atau userinfo dibuang, bukan disimpan", async () => {
    const stored = storedSettings();
    db.getSettings.mockResolvedValue(stored);
    db.updateSettings.mockImplementation(async (body) => ({ ...stored, ...body }));

    const res = await settingsRoute.PATCH({
      json: async () => ({
        alertTargets: [
          { type: "pushover", url: "https://api.pushover.net/1/messages.json?token=***deadbeef&user=***deadbeef", enabled: true, events: [] },
          { type: "pushover", url: "https://alice:hunter2@api.pushover.net/1/messages.json?token=a&user=b", enabled: true, events: [] },
        ],
      }),
      headers: new Headers(),
    });
    expect(res.status).toBe(200);
    expect(db.updateSettings.mock.calls[0][0].alertTargets).toEqual([]);
    const json = await res.json();
    expect(JSON.stringify(json)).not.toContain("hunter2");
    expect(JSON.stringify(json)).not.toContain("deadbeef");
  });
});
