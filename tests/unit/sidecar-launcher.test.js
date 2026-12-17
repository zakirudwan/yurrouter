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
    const env = { YUR_SIDECAR: "1", YUR_SIDECAR_BIN: "/bin/yur-sidecar", YUR_API_RUST: "1", DATA_DIR: "/data", JWT_SECRET: "s".repeat(40) };
    startSidecar(env, spawnFn);
    const childEnv = spawnFn.mock.calls[0][2].env;
    expect(childEnv.YUR_API_RUST).toBe("1");
    expect(childEnv.DATA_DIR).toBe("/data");
    expect(childEnv.JWT_SECRET).toBe("s".repeat(40));
    expect(childEnv.YUR_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    __resetStartedForTest();
    const spawn2 = vi.fn(() => fakeChild());
    startSidecar({ ...env, YUR_API_RUST: "0" }, spawn2);
    expect(spawn2.mock.calls[0][2].env.JWT_SECRET).toBeUndefined();
    expect(spawn2.mock.calls[0][2].env.YUR_API_RUST).toBeUndefined();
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
