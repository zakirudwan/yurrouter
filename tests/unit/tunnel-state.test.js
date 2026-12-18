import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  handleTunnelState,
  isValidTunnelStateToken,
  TUNNEL_STATE_PATH,
} from "../../src/lib/yur/tunnelState.js";
import { isValidComboInvalidateToken } from "../../src/lib/yur/comboInvalidate.js";

const STATE_TOKEN = "s".repeat(64);
const INVALIDATE_TOKEN = "t".repeat(64);

function fakeDeps({ settings = {}, tunnel = true, loggedIn = true, running = true,
  download = { downloading: false, progress: 0 } } = {}) {
  const calls = [];
  return {
    calls,
    getSettings: async () => { calls.push("getSettings"); return settings; },
    isCloudflaredRunning: () => { calls.push("isCloudflaredRunning"); return tunnel; },
    isTailscaleLoggedIn: () => { calls.push("isTailscaleLoggedIn"); return loggedIn; },
    isTailscaleRunning: () => { calls.push("isTailscaleRunning"); return running; },
    getDownloadStatus: () => { calls.push("getDownloadStatus"); return download; },
  };
}

describe("kanal state tunnel Rust<-Node read-only", () => {
  beforeEach(() => {
    process.env.YUR_INTERNAL_STATE_TOKEN = STATE_TOKEN;
    process.env.YUR_INTERNAL_INVALIDATE_TOKEN = INVALIDATE_TOKEN;
  });
  afterEach(() => {
    delete process.env.YUR_INTERNAL_STATE_TOKEN;
    delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
  });

  it("path internal persis", () => {
    expect(TUNNEL_STATE_PATH).toBe("/api/yur/internal/tunnel-state");
  });

  it("on/on: snapshot tri-state persis + urutan probe manager + download terakhir", async () => {
    const deps = fakeDeps({
      settings: { tunnelEnabled: true, tailscaleEnabled: true },
      tunnel: true, loggedIn: true, running: false,
      download: { downloading: true, progress: 42 },
    });
    const r = await handleTunnelState({ token: STATE_TOKEN }, deps);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      v: 1,
      tunnelRunning: true,
      tailscaleLoggedIn: true,
      tailscaleRunning: false,
      download: { downloading: true, progress: 42 },
    });
    expect(Object.keys(r.body)).toEqual(
      ["v", "tunnelRunning", "tailscaleLoggedIn", "tailscaleRunning", "download"]);
    expect(deps.calls).toEqual([
      "getSettings", "isCloudflaredRunning", "isTailscaleLoggedIn",
      "isTailscaleRunning", "getDownloadStatus",
    ]);
  });

  it("off/off: probe tidak dipanggil, null semua, download tetap live", async () => {
    const deps = fakeDeps({
      settings: { tunnelEnabled: false, tailscaleEnabled: false },
      download: { downloading: true, progress: 7 },
    });
    const r = await handleTunnelState({ token: STATE_TOKEN }, deps);
    expect(r.body).toEqual({
      v: 1,
      tunnelRunning: null,
      tailscaleLoggedIn: null,
      tailscaleRunning: null,
      download: { downloading: true, progress: 7 },
    });
    expect(deps.calls).toEqual(["getSettings", "getDownloadStatus"]);
  });

  it("gating campuran + loggedIn false: running tidak diprobe (null)", async () => {
    const deps = fakeDeps({
      settings: { tunnelEnabled: true, tailscaleEnabled: true },
      tunnel: false, loggedIn: false, running: true,
    });
    const r = await handleTunnelState({ token: STATE_TOKEN }, deps);
    expect(r.body.tunnelRunning).toBe(false);
    expect(r.body.tailscaleLoggedIn).toBe(false);
    expect(r.body.tailscaleRunning).toBeNull();
    expect(deps.calls).not.toContain("isTailscaleRunning");

    const deps2 = fakeDeps({
      settings: { tunnelEnabled: false, tailscaleEnabled: true },
      loggedIn: true, running: true,
    });
    const r2 = await handleTunnelState({ token: STATE_TOKEN }, deps2);
    expect(r2.body.tunnelRunning).toBeNull();
    expect(r2.body.tailscaleRunning).toBe(true);
    expect(deps2.calls).not.toContain("isCloudflaredRunning");
  });

  it("enabled bukan boolean true persis: tidak diprobe", async () => {
    const deps = fakeDeps({
      settings: { tunnelEnabled: "true", tailscaleEnabled: 1 },
    });
    const r = await handleTunnelState({ token: STATE_TOKEN }, deps);
    expect(r.body.tunnelRunning).toBeNull();
    expect(r.body.tailscaleLoggedIn).toBeNull();
    expect(deps.calls).toEqual(["getSettings", "getDownloadStatus"]);
  });

  it("token absen/salah/pendek/invalidasi: 403 generik tanpa settings/probe", async () => {
    for (const token of [null, undefined, "", "salah", STATE_TOKEN.slice(0, 63),
      INVALIDATE_TOKEN]) {
      const deps = fakeDeps({ settings: { tunnelEnabled: true } });
      const r = await handleTunnelState({ token }, deps);
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ error: "Forbidden" });
      expect(deps.calls).toEqual([]);
    }
  });

  it("env token absen/pendek: tolak semua", async () => {
    delete process.env.YUR_INTERNAL_STATE_TOKEN;
    expect(isValidTunnelStateToken(STATE_TOKEN)).toBe(false);
    const deps = fakeDeps({});
    const r = await handleTunnelState({ token: STATE_TOKEN }, deps);
    expect(r.status).toBe(403);
    expect(deps.calls).toEqual([]);
    process.env.YUR_INTERNAL_STATE_TOKEN = "pendek";
    expect(isValidTunnelStateToken("pendek")).toBe(false);
  });

  it("token state dan token invalidasi tidak bisa saling pakai", () => {
    expect(isValidTunnelStateToken(INVALIDATE_TOKEN)).toBe(false);
    expect(isValidComboInvalidateToken(STATE_TOKEN)).toBe(false);
    expect(isValidTunnelStateToken(STATE_TOKEN)).toBe(true);
    expect(isValidComboInvalidateToken(INVALIDATE_TOKEN)).toBe(true);
  });

  it("snapshot tanpa URL/shortId/pid/secret/settings", async () => {
    const deps = fakeDeps({
      settings: {
        tunnelEnabled: true, tailscaleEnabled: true,
        tunnelUrl: "https://rahasia.example", tailscaleUrl: "https://ts.example",
        password: "hash-rahasia",
      },
    });
    const r = await handleTunnelState({ token: STATE_TOKEN }, deps);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain("rahasia");
    expect(text).not.toContain("shortId");
    expect(text).not.toContain("pid");
  });
});
