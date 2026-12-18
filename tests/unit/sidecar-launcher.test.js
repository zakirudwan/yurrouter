import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { resolveSidecarBin, startSidecar, __resetStartedForTest } = require("../../scripts/sidecar-launcher.cjs");

function fakeChild() {
  return { on: vi.fn(), kill: vi.fn(), stdin: { on: vi.fn() } };
}

describe("sidecar launcher flag", () => {
  beforeEach(() => __resetStartedForTest());

  it("flag mati tidak spawn", () => {
    const spawnFn = vi.fn();
    expect(startSidecar({}, spawnFn)).toBeNull();
    expect(spawnFn).not.toHaveBeenCalled();
  });
  it("flag nyala tanpa binary fail-open", () => {
    const spawnFn = vi.fn();
    expect(startSidecar({ YUR_SIDECAR: "1" }, spawnFn, "/nonexistent-root")).toBeNull();
    expect(spawnFn).not.toHaveBeenCalled();
  });
  it("flag nyala spawn binary dari env, stdin pipe anti-orphan", () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child);
    const env = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar" };
    expect(startSidecar(env, spawnFn)).toBe(child);
    expect(spawnFn).toHaveBeenCalledWith("/bin/yur-sidecar", [], {
      env: { YUR_SIDECAR: "1", YUR_SIDECAR_STDIN_WATCH: "1" },
      stdio: ["pipe", "inherit", "inherit"],
    });
  });
  it("upstream mengikuti port Node aktual custom-server", () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child);
    const env = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar" };
    startSidecar(env, spawnFn, undefined, { nodePort: 31234 });
    expect(spawnFn.mock.calls[0][2].env.YUR_NODE_UPSTREAM).toBe("http://127.0.0.1:31234");
  });
  it("YUR_NODE_UPSTREAM eksplisit menang atas port aktual", () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child);
    const env = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar", YUR_NODE_UPSTREAM: "http://127.0.0.1:9999" };
    startSidecar(env, spawnFn, undefined, { nodePort: 31234 });
    expect(spawnFn.mock.calls[0][2].env.YUR_NODE_UPSTREAM).toBe("http://127.0.0.1:9999");
  });

  it("YUR_API_RUST=1 meneruskan DATA_DIR/JWT_SECRET/versi, mati tidak", () => {
    const child = fakeChild();
    const spawnFn = vi.fn(() => child);
    const env = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar", YUR_API_RUST: "1", DATA_DIR: "/data", JWT_SECRET: "s".repeat(40),
      YUR_PUBLIC_MODE: "1", ENABLE_TRANSLATOR: "true", HEADROOM_URL: "http://localhost:9999",
      YUR_FEATURE_PERSONA: "1", NEXT_PUBLIC_YUR_FEATURE_MITM: "0", YUR_MASTER_SECRET: "m".repeat(40), YUR_API_RUST_WRITE: "1", MACHINE_ID_SALT: "salt-kustom", TZ: "Asia/Jakarta", HOME: "/home/golden", USERPROFILE: "C:\\Users\\golden", APPDATA: "C:\\Users\\golden\\AppData\\Roaming", UNRELATED_SECRET: "nope" };
    startSidecar(env, spawnFn);
    const childEnv = spawnFn.mock.calls[0][2].env;
    expect(childEnv.YUR_API_RUST).toBe("1");
    expect(childEnv.DATA_DIR).toBe("/data");
    expect(childEnv.JWT_SECRET).toBe("s".repeat(40));
    expect(childEnv.YUR_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    // Batch API #2: env guard/settings hanya saat flag nyala.
    expect(childEnv.YUR_PUBLIC_MODE).toBe("1");
    expect(childEnv.ENABLE_TRANSLATOR).toBe("true");
    expect(childEnv.HEADROOM_URL).toBe("http://localhost:9999");
    expect(childEnv.YUR_FEATURE_PERSONA).toBe("1");
    expect(childEnv.NEXT_PUBLIC_YUR_FEATURE_MITM).toBe("0");
    expect(childEnv.YUR_MASTER_SECRET).toBe("m".repeat(40));
    expect(childEnv.YUR_API_RUST_WRITE).toBe("1");
    // Batch mutasi #5: salt machineId hanya flag tulis nyala.
    expect(childEnv.MACHINE_ID_SALT).toBe("salt-kustom");
    // Batch API #8: TZ Node diteruskan untuk tanggal log usage.
    expect(childEnv.TZ).toBe("Asia/Jakarta");
    // Batch API #24: home Node hanya saat flag API nyala.
    expect(childEnv.HOME).toBe("/home/golden");
    expect(childEnv.USERPROFILE).toBe("C:\\Users\\golden");
    expect(childEnv.APPDATA).toBe("C:\\Users\\golden\\AppData\\Roaming");
    expect(childEnv.UNRELATED_SECRET).toBeUndefined();
    __resetStartedForTest();
    const spawn2 = vi.fn(() => fakeChild());
    startSidecar({ ...env, YUR_API_RUST: "0" }, spawn2);
    expect(spawn2.mock.calls[0][2].env.JWT_SECRET).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.YUR_API_RUST).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.YUR_FEATURE_PERSONA).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.YUR_PUBLIC_MODE).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.YUR_MASTER_SECRET).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.YUR_API_RUST_WRITE).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.MACHINE_ID_SALT).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.TZ).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.HOME).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.USERPROFILE).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.APPDATA).toBeUndefined();
  });
  it("token invalidasi hanya flag tulis nyala, operator dihormati", () => {
    const saved = process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
    try {
      delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
      const base = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar", YUR_API_RUST: "1" };
      // Flag tulis mati: tidak dibangkitkan, env Node tidak disentuh.
      let spawnFn = vi.fn(() => fakeChild());
      startSidecar({ ...base, MACHINE_ID_SALT: "salt-kustom" }, spawnFn);
      expect(spawnFn.mock.calls[0][2].env.YUR_INTERNAL_INVALIDATE_TOKEN).toBeUndefined();
      expect(spawnFn.mock.calls[0][2].env.MACHINE_ID_SALT).toBeUndefined();
      expect(process.env.YUR_INTERNAL_INVALIDATE_TOKEN).toBeUndefined();
      __resetStartedForTest();
      // Flag tulis nyala: dibangkitkan, sama di env Node + anak.
      spawnFn = vi.fn(() => fakeChild());
      startSidecar({ ...base, YUR_API_RUST_WRITE: "1" }, spawnFn);
      const generated = spawnFn.mock.calls[0][2].env.YUR_INTERNAL_INVALIDATE_TOKEN;
      expect(generated).toMatch(/^[0-9a-f]{64}$/);
      expect(process.env.YUR_INTERNAL_INVALIDATE_TOKEN).toBe(generated);
      __resetStartedForTest();
      // Token operator sah dihormati apa adanya.
      spawnFn = vi.fn(() => fakeChild());
      const operator = "o".repeat(40);
      startSidecar({ ...base, YUR_API_RUST_WRITE: "1", YUR_INTERNAL_INVALIDATE_TOKEN: operator }, spawnFn);
      expect(spawnFn.mock.calls[0][2].env.YUR_INTERNAL_INVALIDATE_TOKEN).toBe(operator);
      expect(process.env.YUR_INTERNAL_INVALIDATE_TOKEN).toBe(operator);
    } finally {
      if (saved === undefined) delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
      else process.env.YUR_INTERNAL_INVALIDATE_TOKEN = saved;
    }
  });
  it("token state hanya flag API nyala (bukan flag tulis), operator dihormati", () => {
    const saved = process.env.YUR_INTERNAL_STATE_TOKEN;
    try {
      delete process.env.YUR_INTERNAL_STATE_TOKEN;
      const base = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar" };
      // Flag API mati: tidak dibangkitkan, env Node tidak disentuh.
      let spawnFn = vi.fn(() => fakeChild());
      startSidecar({ ...base }, spawnFn);
      expect(spawnFn.mock.calls[0][2].env.YUR_INTERNAL_STATE_TOKEN).toBeUndefined();
      expect(process.env.YUR_INTERNAL_STATE_TOKEN).toBeUndefined();
      __resetStartedForTest();
      // Flag API nyala tanpa flag tulis: dibangkitkan, sama
      // di env Node + anak; token invalidasi tetap absen.
      delete process.env.YUR_INTERNAL_INVALIDATE_TOKEN;
      spawnFn = vi.fn(() => fakeChild());
      startSidecar({ ...base, YUR_API_RUST: "1" }, spawnFn);
      const generated = spawnFn.mock.calls[0][2].env.YUR_INTERNAL_STATE_TOKEN;
      expect(generated).toMatch(/^[0-9a-f]{64}$/);
      expect(process.env.YUR_INTERNAL_STATE_TOKEN).toBe(generated);
      expect(spawnFn.mock.calls[0][2].env.YUR_INTERNAL_INVALIDATE_TOKEN).toBeUndefined();
      __resetStartedForTest();
      // Token operator sah dihormati apa adanya.
      spawnFn = vi.fn(() => fakeChild());
      const operator = "s".repeat(40);
      startSidecar({ ...base, YUR_API_RUST: "1", YUR_INTERNAL_STATE_TOKEN: operator }, spawnFn);
      expect(spawnFn.mock.calls[0][2].env.YUR_INTERNAL_STATE_TOKEN).toBe(operator);
      expect(process.env.YUR_INTERNAL_STATE_TOKEN).toBe(operator);
    } finally {
      if (saved === undefined) delete process.env.YUR_INTERNAL_STATE_TOKEN;
      else process.env.YUR_INTERNAL_STATE_TOKEN = saved;
    }
  });
  it("resolve hormati env", () => {
    expect(resolveSidecarBin({ YUR_SIDECAR_BIN: "/x" })).toBe("/x");
  });
  it("marker platform beda = binary dilewati (fail-open), sama = dipakai", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "yur-sidecar-marker-"));
    fs.writeFileSync(path.join(root, "yur-sidecar"), "binary");
    fs.writeFileSync(path.join(root, "yur-sidecar.target"), "plan9-mips\n");
    expect(resolveSidecarBin({}, root)).toBeNull();
    fs.writeFileSync(
      path.join(root, "yur-sidecar.target"),
      `${process.platform}-${process.arch}\n`
    );
    expect(resolveSidecarBin({}, root)).toBe(path.join(root, "yur-sidecar"));
    fs.rmSync(root, { recursive: true, force: true });
  });
});
