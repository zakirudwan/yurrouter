/**
 * YurRouter Fase 0 — feature flag fitur besar (2 Des 2026).
 * Semua default OFF; override env + localStorage client.
 */
import { describe, it, expect } from "vitest";
import {
  FEATURE_FLAGS,
  FEATURE_FLAGS_STORAGE_KEY,
  isEnabled,
  allFlags,
  setLocalOverride,
  parseFlagValue,
  flagEnvSuffix,
} from "../../src/lib/yur/featureFlags.js";

const noStorage = null;

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    _map: map,
  };
}

describe("featureFlags — default & daftar", () => {
  it("memuat 22 flag fase berikutnya", () => {
    expect(FEATURE_FLAGS).toEqual([
      "telegramAlerts", "responseCache", "circuitBreaker", "prometheus",
      "mcp14", "a2a", "mitm", "tlsStealth", "webCookie", "persona",
      "webExecutors", "gcf", "tray", "promptCache", "fairshare",
      "guardrails", "rtk", "securityLog", "sidebarPresets",
      "rustSidecar", "svelteDashboard", "compressionShadow",
    ]);
  });

  it("semua OFF tanpa override", () => {
    for (const name of FEATURE_FLAGS) {
      expect(isEnabled(name, { env: {}, storage: noStorage })).toBe(false);
    }
    expect(Object.values(allFlags({ env: {}, storage: noStorage })))
      .toEqual(FEATURE_FLAGS.map(() => false));
  });

  it("flag tak dikenal selalu false, walau env-nya diset", () => {
    expect(isEnabled("ngawur", {
      env: { YUR_FEATURE_NGAWUR: "1" }, storage: noStorage,
    })).toBe(false);
  });
});

describe("featureFlags — override env", () => {
  it("YUR_FEATURE_<NAMA> menyalakan di server", () => {
    expect(isEnabled("circuitBreaker", {
      env: { YUR_FEATURE_CIRCUIT_BREAKER: "1" }, storage: noStorage,
    })).toBe(true);
    expect(isEnabled("mcp14", {
      env: { YUR_FEATURE_MCP14: "true" }, storage: noStorage,
    })).toBe(true);
  });

  it("NEXT_PUBLIC_YUR_FEATURE_<NAMA> menyalakan di client", () => {
    expect(isEnabled("tray", {
      env: { NEXT_PUBLIC_YUR_FEATURE_TRAY: "on" }, storage: noStorage,
    })).toBe(true);
  });

  it("nilai mati / tak dikenal jatuh ke default OFF", () => {
    for (const v of ["0", "false", "off", "no", "", "mungkin"]) {
      expect(isEnabled("mitm", {
        env: { YUR_FEATURE_MITM: v }, storage: noStorage,
      })).toBe(false);
    }
  });

  it("suffix env: camelCase -> SNAKE_UPPER", () => {
    expect(flagEnvSuffix("telegramAlerts")).toBe("TELEGRAM_ALERTS");
    expect(flagEnvSuffix("tlsStealth")).toBe("TLS_STEALTH");
    expect(flagEnvSuffix("a2a")).toBe("A2A");
    expect(parseFlagValue(" YES ")).toBe(true);
    expect(parseFlagValue(undefined)).toBeUndefined();
  });
});

describe("featureFlags — override localStorage client", () => {
  it("env eksplisit menang atas localStorage", () => {
    const storage = fakeStorage({
      [FEATURE_FLAGS_STORAGE_KEY]: JSON.stringify({ persona: false }),
    });
    expect(isEnabled("persona", {
      env: { NEXT_PUBLIC_YUR_FEATURE_PERSONA: "1" }, storage,
    })).toBe(true);
  });

  it("setLocalOverride set + hapus", () => {
    const storage = fakeStorage();
    expect(setLocalOverride("webCookie", true, storage)).toBe(true);
    expect(isEnabled("webCookie", { env: {}, storage })).toBe(true);
    expect(setLocalOverride("webCookie", null, storage)).toBe(true);
    expect(isEnabled("webCookie", { env: {}, storage })).toBe(false);
    expect(setLocalOverride("ngawur", true, storage)).toBe(false);
  });

  it("storage rusak / JSON invalid tidak melempar", () => {
    const broken = {
      getItem: () => "{bukan json",
      setItem: () => { throw new Error("penuh"); },
    };
    expect(isEnabled("gcf", { env: {}, storage: broken })).toBe(false);
    expect(setLocalOverride("gcf", true, broken)).toBe(false);
  });
});
