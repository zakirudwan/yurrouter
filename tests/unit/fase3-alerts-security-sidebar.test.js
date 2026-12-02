// Fase 3 kandidat 13+14 — security/audit log + preset sidebar.
import { describe, it, expect, beforeEach } from "vitest";
import {
  recordSecurityEvent, recordAuditEvent, listSecurityEvents,
  securityLogSummary, clearSecurityEvents, redactSecurityDetail,
} from "../../src/lib/yur/securityLog.js";
import {
  SIDEBAR_PRESETS, sidebarPresetHidden, activeSidebarPreset,
  filterNavByHidden, NAV_ITEMS, SETTINGS_ITEM,
} from "../../src/shared/navigation.js";

describe("securityLog", () => {
  beforeEach(() => clearSecurityEvents());
  it("flag mati = no-op", () => {
    expect(recordSecurityEvent({ type: "login.failed" }, { enabled: false })).toBeNull();
    expect(listSecurityEvents()).toHaveLength(0);
  });
  it("catat + filter kind/severity + ringkasan", () => {
    recordSecurityEvent({ type: "login.failed", actor: "admin" }, { enabled: true });
    recordAuditEvent({ type: "settings.updated", actor: "dashboard" }, { enabled: true });
    expect(listSecurityEvents({ kind: "security" })).toHaveLength(1);
    expect(listSecurityEvents({ kind: "audit" })[0].type).toBe("settings.updated");
    // login.failed terklasifikasi warn otomatis
    expect(listSecurityEvents({ severity: "warn" })).toHaveLength(1);
    const summary = securityLogSummary();
    expect(summary.total).toBe(2);
    expect(summary.kinds).toEqual({ security: 1, audit: 1 });
  });
  it("detail mirip rahasia diredaksi", () => {
    const out = redactSecurityDetail({ token: "abc", nested: { apiKey: "xyz", ok: 1 } });
    expect(JSON.stringify(out)).not.toContain("abc");
    expect(JSON.stringify(out)).not.toContain("xyz");
    expect(out.nested.ok).toBe(1);
  });
});

describe("preset sidebar", () => {
  it("4 preset: Default/Advanced/Simple/Super Lite", () => {
    expect(SIDEBAR_PRESETS.map((p) => p.id)).toEqual(["default", "advanced", "simple", "super-lite"]);
  });
  it("Advanced tidak menyembunyikan apa pun; Super Lite hanya menu inti", () => {
    expect(sidebarPresetHidden("advanced")).toEqual([]);
    const liteHidden = sidebarPresetHidden("super-lite");
    expect(liteHidden).toContain("/dashboard/cli-tools");
    expect(liteHidden).not.toContain("/dashboard/endpoint");
    expect(liteHidden).not.toContain(SETTINGS_ITEM.href);
  });
  it("Default menyembunyikan permukaan lanjutan; Simple tanpa media/CLI", () => {
    expect(sidebarPresetHidden("default")).toContain("/dashboard/security-log");
    const simple = sidebarPresetHidden("simple");
    expect(simple).toContain("/dashboard/media-providers");
    expect(simple).toContain("/dashboard/cli-tools");
    expect(simple).not.toContain("/dashboard/providers");
  });
  it("activeSidebarPreset mengenali preset + custom", () => {
    expect(activeSidebarPreset(sidebarPresetHidden("simple"))).toBe("simple");
    expect(activeSidebarPreset(["/dashboard/chat"])).toBe("custom");
  });
  it("filterNavByHidden: Settings tidak pernah hilang", () => {
    const items = [...NAV_ITEMS, SETTINGS_ITEM];
    const out = filterNavByHidden(items, [SETTINGS_ITEM.href, "/dashboard/chat"]);
    expect(out.map((i) => i.href)).toContain(SETTINGS_ITEM.href);
    expect(out.map((i) => i.href)).not.toContain("/dashboard/chat");
  });
});
