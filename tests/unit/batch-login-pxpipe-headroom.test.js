/**
 * Batch kecil 20 Des 2026:
 * 1) UI login tidak lagi menampilkan tulisan/placeholder password default
 *    (kredensial backend TIDAK diubah — keputusan produk terpisah).
 * 2) pxpipeTimeoutMs punya kontrol UI legacy+v2 dan di-clamp server
 *    1000–120000 ms di semua jalur simpan/baca (merge settings = jalur
 *    baca GET/status/chat/import; compress = pertahanan terakhir).
 * 3) Toggle Headroom start/stop nyata dengan rollback config/proses bila
 *    gagal, circuit breaker Headroom sendiri (state tidak dicampur dengan
 *    breaker provider/model), status jujur enabled vs running.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeWithDefaults } from "../../src/lib/db/repos/settingsRepo.js";
import { compressWithPxpipe } from "../../open-sse/rtk/pxpipe.js";
import { compressWithHeadroom } from "../../open-sse/rtk/headroom.js";
import { resetHeadroomBreaker } from "../../open-sse/rtk/headroomBreaker.js";
import { breakerFor, resetAllBreakers } from "../../src/lib/yur/circuitBreaker.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetAllBreakers();
  resetHeadroomBreaker();
});

describe("login UI tanpa bocoran password default", () => {
  it("tidak ada tulisan default password dan tidak ada placeholder 123456", () => {
    const login = read("src", "app", "login", "page.js");
    expect(login).not.toContain("Default password is");
    expect(login).not.toContain('placeholder="123456"');
    // Form password + MFA tetap ada dengan placeholder generik.
    expect(login).toContain('placeholder="Enter password"');
    expect(login).toContain("Kode authenticator");
    // Kamus i18n publik juga tidak lagi memuat tulisan itu.
    expect(read("public", "i18n", "literals", "id.json")).not.toContain("Default password is 123456");
  });
});

describe("pxpipeTimeoutMs clamp jalur baca settings", () => {
  it.each([
    [500, 1000],
    [999999, 120000],
    [15000, 15000],
    [1000, 1000],
    [120000, 120000],
    [0, 15000],
    [-5, 15000],
    ["bukan-angka", 15000],
    [null, 15000],
    [Number.NaN, 15000],
    [15000.6, 15001],
  ])("mergeWithDefaults pxpipeTimeoutMs %s -> %s", (input, want) => {
    expect(mergeWithDefaults({ pxpipeTimeoutMs: input }).pxpipeTimeoutMs).toBe(want);
  });

  it("default tetap 15000 bila kunci belum pernah disimpan", () => {
    expect(mergeWithDefaults({}).pxpipeTimeoutMs).toBe(15000);
  });
});

describe("pxpipeTimeoutMs clamp di compress (pertahanan terakhir)", () => {
  const body = () => ({
    model: "claude-fable-5",
    messages: [{ role: "user", content: "x".repeat(30000) }],
  });
  const never = () => new Promise(() => {});

  it("timeout di bawah 1000 dinaikkan ke 1000", async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = compressWithPxpipe(body(), {
      enabled: true, format: "claude", minChars: 1000, timeoutMs: 10, transform: never,
    }).then((r) => { settled = true; return r; });
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { summary } = await p;
    expect(summary.reason).toBe("timeout");
  });

  it("timeout raksasa dipotong ke 120000", async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = compressWithPxpipe(body(), {
      enabled: true, format: "claude", minChars: 1000, timeoutMs: 999999, transform: never,
    }).then((r) => { settled = true; return r; });
    await vi.advanceTimersByTimeAsync(119999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { summary } = await p;
    expect(summary.reason).toBe("timeout");
  });
});

describe("pxpipeTimeoutMs kontrol UI legacy + v2", () => {
  it("legacy PxpipeClient: state dari status.timeoutMs, blur clamp+patch", () => {
    const src = read("src", "app", "(dashboard)", "dashboard", "pxpipe", "PxpipeClient.js");
    expect(src).toContain("pxpipeTimeoutMs");
    expect(src).toContain("statusData.timeoutMs");
    expect(src).toContain("patchSetting({ pxpipeTimeoutMs: next })");
    expect(src).toContain("120000");
    expect(src).toContain("1000");
  });

  it("v2 pxpipe: state dari status.timeoutMs, blur clamp+patch", () => {
    const src = read("svelte-dashboard", "src", "routes", "pxpipe", "+page.svelte");
    expect(src).toContain("pxpipeTimeoutMs");
    expect(src).toContain("statusData?.timeoutMs");
    expect(src).toContain("patchSetting({ pxpipeTimeoutMs: next })");
    expect(src).toContain("120000");
    expect(src).toContain("1000");
  });
});

async function loadToggle() {
  const mod = await import("../../src/lib/headroom/toggle.js");
  return mod.toggleHeadroom;
}

function toggleDeps(overrides = {}) {
  const calls = [];
  const deps = {
    calls,
    getSettings: vi.fn(async () => ({
      headroomEnabled: false,
      headroomUrl: "http://localhost:8787",
      headroomCodeAware: false,
      headroomKompress: true,
    })),
    updateSettings: vi.fn(async (patch) => { calls.push(["update", patch]); return patch; }),
    startProxy: vi.fn(async () => { calls.push(["start"]); return { pid: 4242, alreadyRunning: false }; }),
    stopProxy: vi.fn(() => { calls.push(["stop"]); return { stopped: true, pid: 4242 }; }),
    probeRunning: vi.fn(async () => false),
    isLoopbackUrl: (url) => String(url).includes("localhost"),
    getManagedPid: vi.fn(() => null),
    ...overrides,
  };
  return deps;
}

describe("toggle Headroom start/stop nyata + rollback", () => {
  it("enable lokal: start dulu, baru simpan enabled", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      probeRunning: vi.fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    });
    const result = await toggleHeadroom({ enabled: true }, deps);
    expect(deps.calls).toEqual([
      ["start"],
      ["update", { headroomEnabled: true, headroomUrl: "http://localhost:8787" }],
    ]);
    expect(result).toMatchObject({ enabled: true, running: true, action: "started" });
  });

  it("enable lokal start gagal: config tidak berubah", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      startProxy: vi.fn(async () => { throw Object.assign(new Error("not installed"), { code: "NOT_INSTALLED" }); }),
    });
    await expect(toggleHeadroom({ enabled: true }, deps)).rejects.toThrow("not installed");
    expect(deps.updateSettings).not.toHaveBeenCalled();
  });

  it("enable lokal simpan gagal: proxy yang baru distart di-stop lagi (rollback)", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      // Health menjawab sesudah start, jadi kegagalan murni di simpan.
      probeRunning: vi.fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
      updateSettings: vi.fn(async () => { throw new Error("db locked"); }),
    });
    await expect(toggleHeadroom({ enabled: true }, deps)).rejects.toThrow("db locked");
    expect(deps.stopProxy).toHaveBeenCalledTimes(1);
  });

  it("enable eksternal tidak terjangkau: gagal jujur, config tidak berubah", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      getSettings: vi.fn(async () => ({ headroomEnabled: false, headroomUrl: "http://headroom:8787" })),
      probeRunning: vi.fn(async () => false),
    });
    await expect(toggleHeadroom({ enabled: true }, deps)).rejects.toThrow(/eksternal|external/i);
    expect(deps.startProxy).not.toHaveBeenCalled();
    expect(deps.updateSettings).not.toHaveBeenCalled();
  });

  it("enable eksternal terjangkau: simpan tanpa spawn lokal", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      getSettings: vi.fn(async () => ({ headroomEnabled: false, headroomUrl: "http://headroom:8787" })),
      probeRunning: vi.fn(async () => true),
    });
    const result = await toggleHeadroom({ enabled: true }, deps);
    expect(deps.startProxy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ enabled: true, running: true, external: true });
  });

  // P1 reviewer 20 Des: proses hidup / alreadyRunning dari pid file
  // BUKAN bukti URL tujuan menjawab /health. Enable wajib probe
  // health SEBELUM simpan config + reset breaker.
  it("enable ganti port, alreadyRunning tapi health port baru mati: gagal, config lama utuh, proxy lama tidak dibunuh", async () => {
    const toggleHeadroom = await loadToggle();
    const onProxyReady = vi.fn();
    const onProxyFailure = vi.fn();
    const deps = toggleDeps({
      // Managed lama jalan di port lama; user ganti URL ke port mati.
      startProxy: vi.fn(async () => ({ pid: 1111, alreadyRunning: true })),
      probeRunning: vi.fn(async () => false),
      getManagedPid: vi.fn(() => 1111),
      onProxyReady,
      onProxyFailure,
    });
    await expect(
      toggleHeadroom({ enabled: true, url: "http://localhost:9999" }, deps),
    ).rejects.toThrow(/health|tidak menjawab/i);
    expect(deps.startProxy).toHaveBeenCalledWith(expect.objectContaining({ port: 9999 }));
    expect(deps.updateSettings).not.toHaveBeenCalled();
    expect(deps.stopProxy).not.toHaveBeenCalled();
    expect(onProxyReady).not.toHaveBeenCalled();
    expect(onProxyFailure).toHaveBeenCalledTimes(1);
  });

  it("enable start baru tapi health mati: gagal, config tidak disimpan, proxy baru di-rollback stop", async () => {
    const toggleHeadroom = await loadToggle();
    const onProxyReady = vi.fn();
    const onProxyFailure = vi.fn();
    const deps = toggleDeps({
      probeRunning: vi.fn(async () => false),
      onProxyReady,
      onProxyFailure,
    });
    await expect(toggleHeadroom({ enabled: true }, deps)).rejects.toThrow(/health|tidak menjawab/i);
    expect(deps.updateSettings).not.toHaveBeenCalled();
    expect(deps.stopProxy).toHaveBeenCalledTimes(1);
    expect(onProxyReady).not.toHaveBeenCalled();
    expect(onProxyFailure).toHaveBeenCalledTimes(1);
  });

  it("enable alreadyRunning dan health menjawab: sukses simpan + breaker reset (guard)", async () => {
    const toggleHeadroom = await loadToggle();
    const onProxyReady = vi.fn();
    const onProxyFailure = vi.fn();
    const deps = toggleDeps({
      startProxy: vi.fn(async () => ({ pid: 1111, alreadyRunning: true })),
      probeRunning: vi.fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
      getManagedPid: vi.fn(() => 1111),
      onProxyReady,
      onProxyFailure,
    });
    const result = await toggleHeadroom({ enabled: true }, deps);
    expect(result).toMatchObject({ enabled: true, running: true, action: "already_running" });
    expect(deps.updateSettings).toHaveBeenCalledWith({
      headroomEnabled: true,
      headroomUrl: "http://localhost:8787",
    });
    expect(deps.stopProxy).not.toHaveBeenCalled();
    expect(onProxyReady).toHaveBeenCalledTimes(1);
    expect(onProxyFailure).not.toHaveBeenCalled();
  });

  it("disable managed: stop dulu, baru simpan disabled", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      getSettings: vi.fn(async () => ({ headroomEnabled: true, headroomUrl: "http://localhost:8787" })),
      getManagedPid: vi.fn(() => 4242),
      probeRunning: vi.fn(async () => false),
    });
    const result = await toggleHeadroom({ enabled: false }, deps);
    expect(deps.calls).toEqual([
      ["stop"],
      ["update", { headroomEnabled: false, headroomUrl: "http://localhost:8787" }],
    ]);
    expect(result).toMatchObject({ enabled: false, running: false, action: "stopped" });
  });

  it("disable managed stop gagal: config tetap enabled", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      getSettings: vi.fn(async () => ({ headroomEnabled: true, headroomUrl: "http://localhost:8787" })),
      getManagedPid: vi.fn(() => 4242),
      stopProxy: vi.fn(() => { throw new Error("kill failed"); }),
    });
    await expect(toggleHeadroom({ enabled: false }, deps)).rejects.toThrow("kill failed");
    expect(deps.updateSettings).not.toHaveBeenCalled();
  });

  it("disable managed simpan gagal: proxy distart lagi (rollback)", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      getSettings: vi.fn(async () => ({ headroomEnabled: true, headroomUrl: "http://localhost:8787" })),
      getManagedPid: vi.fn(() => 4242),
      probeRunning: vi.fn(async () => true),
      updateSettings: vi.fn(async () => { throw new Error("db locked"); }),
    });
    await expect(toggleHeadroom({ enabled: false }, deps)).rejects.toThrow("db locked");
    expect(deps.startProxy).toHaveBeenCalledTimes(1);
  });

  it("disable proxy eksternal/unmanaged: pipeline mati, status jujur masih running", async () => {
    const toggleHeadroom = await loadToggle();
    const deps = toggleDeps({
      getSettings: vi.fn(async () => ({ headroomEnabled: true, headroomUrl: "http://headroom:8787" })),
      probeRunning: vi.fn(async () => true),
    });
    const result = await toggleHeadroom({ enabled: false }, deps);
    expect(deps.stopProxy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ enabled: false, running: true, external: true });
  });
});

describe("status Headroom jujur di API + UI", () => {
  it("API status memuat enabled, running, circuitBreaker terpisah", () => {
    const src = read("src", "app", "api", "headroom", "status", "route.js");
    expect(src).toContain("enabled:");
    expect(src).toContain("circuitBreaker");
    expect(src).toContain("managedPid");
  });

  it("toggle API ada dan UI legacy+v2 memakainya (bukan PATCH setting saja)", () => {
    const route = read("src", "app", "api", "headroom", "toggle", "route.js");
    expect(route).toContain("toggleHeadroom");
    const legacy = read("src", "app", "(dashboard)", "dashboard", "token-saver", "TokenSaverClient.js");
    const v2 = read("svelte-dashboard", "src", "routes", "token-saver", "+page.svelte");
    expect(legacy).toContain("/api/headroom/toggle");
    expect(v2).toContain("/api/headroom/toggle");
    // Status jujur: enabled tapi proxy berhenti harus kelihatan beda.
    expect(legacy).toContain("circuitBreaker");
    // Spawn/kill proses: toggle wajib local-only seperti start/stop.
    expect(read("src", "dashboardGuard.js")).toContain('"/api/headroom/toggle"');
    // Toggle CLI juga start/stop nyata, bukan PATCH setting saja.
    expect(read("cli", "src", "cli", "api", "client.js")).toContain("/api/headroom/toggle");
    expect(read("cli", "src", "cli", "menus", "settings.js")).toContain("api.toggleHeadroom");
    expect(v2).toContain("circuitBreaker");
  });
});

describe("circuit breaker Headroom terpisah dari breaker provider", () => {
  it("3 kegagalan proxy beruntun membuka breaker Headroom; request berikutnya tidak fetch; breaker provider tetap CLOSED; probe sukses menutup lagi", async () => {
    const providerBreaker = breakerFor("prov/model", { enabled: true, failureThreshold: 3 });
    const body = () => ({ messages: [{ role: "user", content: "hello" }] });
    global.fetch = vi.fn(async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); });

    for (let i = 0; i < 3; i++) {
      const diagnostics = {};
      const stats = await compressWithHeadroom(body(), {
        enabled: true, url: "http://localhost:8787", model: "gpt-4o", diagnostics,
      });
      expect(stats).toBeNull();
      expect(diagnostics.reason).toContain("request failed");
    }
    expect(global.fetch).toHaveBeenCalledTimes(3);

    const blockedDiag = {};
    const blocked = await compressWithHeadroom(body(), {
      enabled: true, url: "http://localhost:8787", model: "gpt-4o", diagnostics: blockedDiag,
    });
    expect(blocked).toBeNull();
    expect(blockedDiag.reason).toMatch(/circuit breaker/i);
    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(providerBreaker.state).toBe("CLOSED");
    expect(providerBreaker.status().failureCount).toBe(0);

    // Cooldown lewat -> satu probe; sukses menutup breaker.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 31_000);
    global.fetch = vi.fn(async () => new Response(JSON.stringify({
      messages: [{ role: "user", content: "short" }],
      tokens_before: 100, tokens_after: 20, tokens_saved: 80,
    }), { status: 200 }));
    const probe = await compressWithHeadroom(body(), {
      enabled: true, url: "http://localhost:8787", model: "gpt-4o", diagnostics: {},
    });
    expect(probe?.tokens_saved).toBe(80);
    const again = await compressWithHeadroom(body(), {
      enabled: true, url: "http://localhost:8787", model: "gpt-4o", diagnostics: {},
    });
    expect(again?.tokens_saved).toBe(80);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
