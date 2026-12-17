import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleSettingsInvalidate,
  validateSettingsInvalidatePayload,
  SETTINGS_PATCH_SAFE_FIELDS,
  __resetSettingsInvalidateSeenForTest,
} from "../../src/lib/yur/settingsInvalidate.js";

const TOKEN = "t".repeat(64);

function fakeDeps(calls) {
  return {
    getSettings: async () => { calls.push(["getSettings"]); return { alertScannerEnabled: true }; },
    recordAuditEvent: (e) => calls.push(["audit", e]),
    resetComboRotation: (...a) => calls.push(["resetComboRotation", ...a]),
    ensureAlertScanner: (s) => calls.push(["ensureAlertScanner", s]),
  };
}

const payload = (over = {}) => JSON.stringify({
  v: 1, eventId: "evt-set-1", type: "settings.updated",
  fields: ["rtkEnabled", "cavemanLevel"], ...over,
});

describe("kanal invalidasi settings Rust->Node", () => {
  beforeEach(() => {
    __resetSettingsInvalidateSeenForTest();
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("refresh flag (getSettings) dulu, lalu audit fields urutan kunci", async () => {
    const calls = [];
    const r = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload() }, fakeDeps(calls));
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["getSettings"],
      ["audit", { type: "settings.updated", actor: "dashboard",
        detail: { fields: ["rtkEnabled", "cavemanLevel"] } }],
    ]);
  });

  it("fields kosong: refresh saja, tanpa audit", async () => {
    const calls = [];
    const r = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload({ fields: [] }) }, fakeDeps(calls));
    expect(r.status).toBe(200);
    expect(calls).toEqual([["getSettings"]]);
  });

  it("eventId sama dikirim ulang: deduped, audit tidak dobel", async () => {
    const calls = [];
    await handleSettingsInvalidate({ token: TOKEN, bodyText: payload() }, fakeDeps(calls));
    const r = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload() }, fakeDeps(calls));
    expect(r).toEqual({ status: 200, body: { ok: true, deduped: true } });
    expect(calls.filter(([k]) => k === "audit")).toHaveLength(1);
  });

  it("token salah/absen 403 tanpa efek samping", async () => {
    const calls = [];
    for (const token of ["x".repeat(64), null, "pendek"]) {
      const r = await handleSettingsInvalidate(
        { token, bodyText: payload() }, fakeDeps(calls));
      expect(r.status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("payload ketat: kunci ekstra/kurang, fields di luar allowlist, duplikat", async () => {
    const calls = [];
    const bad = [
      payload({ extra: 1 }),
      JSON.stringify({ v: 1, eventId: "evt-set-2", type: "settings.updated" }),
      payload({ v: 2 }),
      payload({ type: "combo.updated" }),
      payload({ fields: ["password"] }),
      payload({ fields: ["requireLogin"] }),
      payload({ fields: ["comboStrategies"] }),
      payload({ fields: ["alertScannerEnabled"] }),
      payload({ fields: ["rtkEnabled", "rtkEnabled"] }),
      payload({ fields: "rtkEnabled" }),
      payload({ eventId: "x" }),
      "{rusak",
    ];
    for (const bodyText of bad) {
      const r = await handleSettingsInvalidate({ token: TOKEN, bodyText }, fakeDeps(calls));
      expect(r.status).toBe(400);
    }
    expect(calls).toEqual([]);
    const big = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: " ".repeat(16385) }, fakeDeps(calls));
    expect(big.status).toBe(413);
  });

  it("batch #3: urutan getSettings -> audit -> reset rotasi -> scanner", async () => {
    const calls = [];
    const fields = ["featureFlags", "comboStrategy", "comboStickyRoundRobinLimit"];
    const r = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload({ fields }) }, fakeDeps(calls));
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toEqual([
      ["getSettings"],
      ["audit", { type: "settings.updated", actor: "dashboard", detail: { fields } }],
      ["resetComboRotation"],
      ["ensureAlertScanner", { alertScannerEnabled: true }],
    ]);
    // Dedupe: efek tidak diulang.
    const again = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload({ fields }) }, fakeDeps(calls));
    expect(again.body).toEqual({ ok: true, deduped: true });
    expect(calls).toHaveLength(4);
  });

  it("batch #3: fallbackStrategy/sticky akun tanpa reset/scanner; comboSticky saja reset", async () => {
    const calls = [];
    await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload({ eventId: "evt-set-4",
        fields: ["fallbackStrategy", "stickyRoundRobinLimit"] }) }, fakeDeps(calls));
    expect(calls.map(([k]) => k)).toEqual(["getSettings", "audit"]);
    calls.length = 0;
    await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload({ eventId: "evt-set-5",
        fields: ["comboStickyRoundRobinLimit"] }) }, fakeDeps(calls));
    expect(calls.map(([k]) => k)).toEqual(["getSettings", "audit", "resetComboRotation"]);
    calls.length = 0;
    await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload({ eventId: "evt-set-6",
        fields: ["featureFlags"] }) }, fakeDeps(calls));
    expect(calls.map(([k]) => k)).toEqual(["getSettings", "audit", "ensureAlertScanner"]);
  });

  it("allowlist 26 kunci, semua lolos validasi", () => {
    expect(SETTINGS_PATCH_SAFE_FIELDS).toHaveLength(26);
    const r = validateSettingsInvalidatePayload({
      v: 1, eventId: "evt-set-3", type: "settings.updated",
      fields: [...SETTINGS_PATCH_SAFE_FIELDS],
    });
    expect(r.ok).toBe(true);
  });

  it("getSettings gagal: error naik (route 500), event tidak ditandai seen", async () => {
    const deps = {
      getSettings: async () => { throw new Error("db mati"); },
      recordAuditEvent: () => { throw new Error("tidak boleh audit"); },
    };
    await expect(handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload() }, deps)).rejects.toThrow("db mati");
    // Kiriman ulang sesudah pulih tetap diterapkan.
    const calls = [];
    const r = await handleSettingsInvalidate(
      { token: TOKEN, bodyText: payload() }, fakeDeps(calls));
    expect(r).toEqual({ status: 200, body: { ok: true } });
  });
});
