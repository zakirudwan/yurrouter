// YurShield Batch 2 — settings: default, normalisasi, validasi PATCH.
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({ getSettings: vi.fn(), updateSettings: vi.fn() }));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/network/outboundProxy", () => ({
  applyOutboundProxyEnv: vi.fn(),
  validateOutboundProxySettings: () => null,
  getOutboundProxyError: () => null,
}));
vi.mock("open-sse/services/combo.js", () => ({ resetComboRotation: vi.fn() }));
vi.mock("@/lib/auth/oidc", () => ({ validateOidcSettingsPatch: () => null }));
vi.mock("@/lib/yur/pipelineSettings", () => ({
  normalizeComboStrategies: (v) => ({ value: v }),
  normalizeFairshare: (v) => ({ value: v }),
  normalizePersonaSettings: (v) => ({ value: v }),
}));
vi.mock("@/lib/yur/featureFlags", () => ({
  normalizeFeatureFlags: (v) => v || {},
  flagEnvOverrides: () => ({}),
  allFlags: () => ({}),
  setSettingsFlags: () => {},
  isEnabled: () => false,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({}) }));
vi.mock("@/lib/auth/dashboardSession", () => ({
  revokeAllDashboardSessions: vi.fn(),
  setDashboardAuthCookie: vi.fn(),
}));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => true }));

import {
  YURSHIELD_DEFAULT_SETTINGS,
  YURSHIELD_TRUST_LEVELS,
  YURSHIELD_MINIMIZE_MODES,
  normalizeYurShieldSettings,
  sanitizeYurShieldProviderTrust,
  sanitizeYurShieldContextBudget,
  validateYurShieldSettingsPatch,
  hasYurShieldSettingsPatch,
  isYurShieldEnabled,
  YURSHIELD_AUDIT_MAX_FILE_BYTES,
  YURSHIELD_AUDIT_MAX_FILES,
  YURSHIELD_AUDIT_RETENTION_DAYS,
  YURSHIELD_AUDIT_RING_MAX,
} from "../../src/lib/yur/yurshield/settings.js";
import { mergeWithDefaults } from "../../src/lib/db/repos/settingsRepo.js";

const route = await import("../../src/app/api/settings/route.js");

beforeEach(() => {
  db.getSettings.mockReset();
  db.updateSettings.mockReset();
});

describe("default YurShield", () => {
  it("8 default disetujui: strict, ON, fail-closed", () => {
    expect(YURSHIELD_DEFAULT_SETTINGS).toEqual({
      yurshieldEnabled: true,
      yurshieldMode: "strict",
      yurshieldProviderTrust: {},
      yurshieldContextBudget: { trusted: 0, unknown: 24000, bansos: 8000 },
      yurshieldBypassCache: true,
      yurshieldCanaryInject: false,
      yurshieldMinimizeContext: "off",
      yurshieldAllowRawOverride: false,
    });
    expect(YURSHIELD_TRUST_LEVELS).toEqual(["trusted", "bansos", "unknown"]);
    expect(YURSHIELD_MINIMIZE_MODES).toEqual(["off", "trim-tools", "last-user-turn"]);
  });

  it("konstanta Batch 3 disetujui: rotasi 5 MiB x 5, retensi 30 hari, ring 1000", () => {
    expect(YURSHIELD_AUDIT_MAX_FILE_BYTES).toBe(5 * 1024 * 1024);
    expect(YURSHIELD_AUDIT_MAX_FILES).toBe(5);
    expect(YURSHIELD_AUDIT_RETENTION_DAYS).toBe(30);
    expect(YURSHIELD_AUDIT_RING_MAX).toBe(1000);
  });

  it("mergeWithDefaults menyertakan 8 kunci YurShield dan legacy piiMaskingEnabled tetap false", () => {
    const merged = mergeWithDefaults({});
    expect(merged.yurshieldEnabled).toBe(true);
    expect(merged.yurshieldMode).toBe("strict");
    expect(merged.yurshieldProviderTrust).toEqual({});
    expect(merged.yurshieldContextBudget).toEqual({ trusted: 0, unknown: 24000, bansos: 8000 });
    expect(merged.yurshieldBypassCache).toBe(true);
    expect(merged.yurshieldCanaryInject).toBe(false);
    expect(merged.yurshieldMinimizeContext).toBe("off");
    expect(merged.yurshieldAllowRawOverride).toBe(false);
    expect(merged.piiMaskingEnabled).toBe(false);
  });

  it("mergeWithDefaults memaksa yurshieldAllowRawOverride false walau data lama true", () => {
    const merged = mergeWithDefaults({ yurshieldAllowRawOverride: true, yurshieldEnabled: true });
    expect(merged.yurshieldAllowRawOverride).toBe(false);
  });
});

describe("normalizeYurShieldSettings (fail-closed)", () => {
  it("null/undefined → default", () => {
    expect(normalizeYurShieldSettings(null)).toEqual({
      yurshieldEnabled: true,
      yurshieldMode: "strict",
      yurshieldProviderTrust: {},
      yurshieldContextBudget: { trusted: 0, unknown: 24000, bansos: 8000 },
      yurshieldBypassCache: true,
      yurshieldCanaryInject: false,
      yurshieldMinimizeContext: "off",
      yurshieldAllowRawOverride: false,
    });
  });

  it("mode tidak dikenal → strict; minimize tidak dikenal → off; allowRawOverride selalu false", () => {
    const n = normalizeYurShieldSettings({
      yurshieldMode: "permissive",
      yurshieldMinimizeContext: "everything",
      yurshieldAllowRawOverride: true,
    });
    expect(n.yurshieldMode).toBe("strict");
    expect(n.yurshieldMinimizeContext).toBe("off");
    expect(n.yurshieldAllowRawOverride).toBe(false);
  });

  it("boolean non-eksplisit dinormalisasi konservatif", () => {
    const n = normalizeYurShieldSettings({
      yurshieldEnabled: "false",
      yurshieldBypassCache: "false",
      yurshieldCanaryInject: "true",
    });
    expect(n.yurshieldEnabled).toBe(true);
    expect(n.yurshieldBypassCache).toBe(true);
    expect(n.yurshieldCanaryInject).toBe(false);
    expect(normalizeYurShieldSettings({ yurshieldEnabled: false }).yurshieldEnabled).toBe(false);
    expect(normalizeYurShieldSettings({ yurshieldBypassCache: false }).yurshieldBypassCache).toBe(false);
    expect(normalizeYurShieldSettings({ yurshieldCanaryInject: true }).yurshieldCanaryInject).toBe(true);
  });

  it("peta trust: hanya trusted|bansos|unknown, trim, buang proto pollution", () => {
    const out = sanitizeYurShieldProviderTrust({
      openai: "trusted",
      " ollama-local ": "bansos",
      anthropic: "unknown",
      bad: "admin",
      "": "trusted",
      ["__proto__"]: "trusted",
      constructor: "trusted",
    });
    expect(out).toEqual({ openai: "trusted", "ollama-local": "bansos", anthropic: "unknown" });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });

  it("context budget di-clamp 0..1_000_000 dan invalid → default per field", () => {
    expect(sanitizeYurShieldContextBudget({ trusted: -5, unknown: 2_000_000, bansos: "x" })).toEqual({
      trusted: 0,
      unknown: 1_000_000,
      bansos: 8000,
    });
    expect(sanitizeYurShieldContextBudget({ trusted: 1.6, unknown: NaN })).toEqual({
      trusted: 2,
      unknown: 24000,
      bansos: 8000,
    });
    expect(sanitizeYurShieldContextBudget(null)).toEqual({ trusted: 0, unknown: 24000, bansos: 8000 });
  });

  it("isYurShieldEnabled default true, hanya false eksplisit mematikan", () => {
    expect(isYurShieldEnabled(null)).toBe(true);
    expect(isYurShieldEnabled({})).toBe(true);
    expect(isYurShieldEnabled({ yurshieldEnabled: "false" })).toBe(true);
    expect(isYurShieldEnabled({ yurshieldEnabled: false })).toBe(false);
  });

  it("hasYurShieldSettingsPatch mendeteksi minimal satu kunci YurShield", () => {
    expect(hasYurShieldSettingsPatch({ yurshieldEnabled: false })).toBe(true);
    expect(hasYurShieldSettingsPatch({ rtkEnabled: true })).toBe(false);
    expect(hasYurShieldSettingsPatch(null)).toBe(false);
  });
});

describe("validateYurShieldSettingsPatch", () => {
  it("menerima patch valid lengkap", () => {
    const r = validateYurShieldSettingsPatch({
      yurshieldEnabled: false,
      yurshieldMode: "strict",
      yurshieldProviderTrust: { openai: "bansos" },
      yurshieldContextBudget: { trusted: 0, unknown: 16000, bansos: 4000 },
      yurshieldBypassCache: false,
      yurshieldCanaryInject: true,
      yurshieldMinimizeContext: "trim-tools",
      yurshieldAllowRawOverride: false,
    });
    expect(r.error).toBeNull();
    expect(r.value.yurshieldProviderTrust).toEqual({ openai: "bansos" });
    expect(r.value.yurshieldMinimizeContext).toBe("trim-tools");
    expect(r.value.yurshieldAllowRawOverride).toBe(false);
  });

  it("menolak yurshieldAllowRawOverride:true (dan non-false) dengan pesan", () => {
    for (const bad of [true, "true", 1]) {
      const r = validateYurShieldSettingsPatch({ yurshieldAllowRawOverride: bad });
      expect(r.error).toMatch(/yurshieldAllowRawOverride/);
      expect(r.value).toBeNull();
    }
  });

  it("menolak trust level di luar enum dan non-object", () => {
    expect(validateYurShieldSettingsPatch({ yurshieldProviderTrust: { openai: "admin" } }).error)
      .toMatch(/openai/);
    expect(validateYurShieldSettingsPatch({ yurshieldProviderTrust: [] }).error)
      .toMatch(/object/);
    expect(validateYurShieldSettingsPatch({ yurshieldProviderTrust: { "": "trusted" } }).error)
      .toBeTruthy();
    expect(validateYurShieldSettingsPatch({ yurshieldProviderTrust: { constructor: "trusted" } }).error)
      .toBeTruthy();
  });

  it("menolak context budget non-integer/negatif/>max/kunci asing", () => {
    expect(validateYurShieldSettingsPatch({ yurshieldContextBudget: { unknown: 1.5 } }).error)
      .toMatch(/bulat/);
    expect(validateYurShieldSettingsPatch({ yurshieldContextBudget: { unknown: -1 } }).error)
      .toMatch(/rentang/);
    expect(validateYurShieldSettingsPatch({ yurshieldContextBudget: { unknown: 1_000_001 } }).error)
      .toMatch(/rentang/);
    expect(validateYurShieldSettingsPatch({ yurshieldContextBudget: { evil: 1 } }).error)
      .toMatch(/tidak dikenal/);
  });

  it("menolak mode/minimize/boolean invalid", () => {
    expect(validateYurShieldSettingsPatch({ yurshieldMode: "lenient" }).error).toMatch(/yurshieldMode/);
    expect(validateYurShieldSettingsPatch({ yurshieldMinimizeContext: "all" }).error)
      .toMatch(/yurshieldMinimizeContext/);
    expect(validateYurShieldSettingsPatch({ yurshieldEnabled: "true" }).error).toMatch(/boolean/);
    expect(validateYurShieldSettingsPatch({ yurshieldBypassCache: 1 }).error).toMatch(/boolean/);
    expect(validateYurShieldSettingsPatch({ yurshieldCanaryInject: "ya" }).error).toMatch(/boolean/);
  });
});

describe("PATCH /api/settings — validasi YurShield", () => {
  const baseStored = {
    password: "$2a$hash",
    yurshieldEnabled: true,
    yurshieldMode: "strict",
    yurshieldProviderTrust: {},
    yurshieldContextBudget: { trusted: 0, unknown: 24000, bansos: 8000 },
    yurshieldBypassCache: true,
    yurshieldCanaryInject: false,
    yurshieldMinimizeContext: "off",
    yurshieldAllowRawOverride: false,
  };

  it("yurshieldAllowRawOverride:true → 400, updateSettings tidak dipanggil", async () => {
    db.getSettings.mockResolvedValue(baseStored);
    const res = await route.PATCH({
      json: async () => ({ yurshieldAllowRawOverride: true }),
      headers: new Headers(),
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/yurshieldAllowRawOverride/);
    expect(db.updateSettings).not.toHaveBeenCalled();
  });

  it("patch YurShield valid → 200, nilai tervalidasi diteruskan ke updateSettings", async () => {
    db.getSettings.mockResolvedValue(baseStored);
    db.updateSettings.mockImplementation(async (body) => ({ ...baseStored, ...body }));
    const res = await route.PATCH({
      json: async () => ({
        yurshieldProviderTrust: { "ollama-local": "trusted", openai: "bansos" },
        yurshieldContextBudget: { trusted: 0, unknown: 12000, bansos: 4000 },
        yurshieldMinimizeContext: "last-user-turn",
      }),
      headers: new Headers(),
    });
    expect(res.status).toBe(200);
    const sent = db.updateSettings.mock.calls[0][0];
    expect(sent.yurshieldProviderTrust).toEqual({ "ollama-local": "trusted", openai: "bansos" });
    expect(sent.yurshieldContextBudget).toEqual({ trusted: 0, unknown: 12000, bansos: 4000 });
    expect(sent.yurshieldMinimizeContext).toBe("last-user-turn");
  });

  it("trust invalid → 400 dan tidak ada update", async () => {
    db.getSettings.mockResolvedValue(baseStored);
    const res = await route.PATCH({
      json: async () => ({ yurshieldProviderTrust: { openai: "root" } }),
      headers: new Headers(),
    });
    expect(res.status).toBe(400);
    expect(db.updateSettings).not.toHaveBeenCalled();
  });
});
