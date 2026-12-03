import { describe, it, expect, vi, beforeEach } from "vitest";
import { spawn } from "child_process";
import net from "net";
import fs from "fs";
import os from "os";
import path from "path";
import {
  RESTART_EXIT_CODE,
  RESTART_HELPER_SCRIPT,
  resolveRestartPort,
  scheduleRestart,
  __test__,
} from "../../src/lib/yur/restartServer.js";

describe("resolveRestartPort", () => {
  it("prefers env PORT (CLI launcher / standalone)", () => {
    expect(resolveRestartPort({ PORT: "20129" }, ["node", "server.js", "--port", "9999"])).toBe(20129);
  });

  it("falls back to --port / -p / --port= in argv", () => {
    expect(resolveRestartPort({}, ["node", "custom-server.js", "--port", "20130"])).toBe(20130);
    expect(resolveRestartPort({}, ["node", "custom-server.js", "-p", "20131"])).toBe(20131);
    expect(resolveRestartPort({}, ["node", "custom-server.js", "--port=20132"])).toBe(20132);
  });

  it("defaults to app port and ignores invalid values", () => {
    expect(resolveRestartPort({}, ["node", "server.js"])).toBe(20129);
    expect(resolveRestartPort({ PORT: "abc" }, ["node", "server.js", "--port", "0"])).toBe(20129);
    expect(resolveRestartPort({ PORT: "70000" }, ["node", "server.js"])).toBe(20129);
  });
});

describe("scheduleRestart", () => {
  beforeEach(() => __test__.reset());

  it("spawns detached helper with env config and exits 75 after delay", () => {
    const spawnFn = vi.fn(() => ({ unref: vi.fn() }));
    const exitFn = vi.fn();
    let timerFn = null;
    const setTimeoutFn = vi.fn((fn) => { timerFn = fn; });

    const result = scheduleRestart({
      spawnFn,
      exitFn,
      setTimeoutFn,
      env: { PORT: "20129", FOO: "bar" },
      argv: ["node", "/app/custom-server.js", "--port", "20129"],
      execArgv: ["--max-old-space-size=6144"],
      cwd: "/app",
    });

    expect(result).toMatchObject({ ok: true, exitCode: 75, port: 20129, helperSpawned: true });
    expect(RESTART_EXIT_CODE).toBe(75);
    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnFn.mock.calls[0];
    expect(cmd).toBe(process.execPath);
    expect(args).toEqual(["-e", RESTART_HELPER_SCRIPT]);
    expect(opts.detached).toBe(true);
    expect(opts.env.YUR_RESTART_PORT).toBe("20129");
    expect(JSON.parse(opts.env.YUR_RESTART_ARGV)).toEqual([
      "--max-old-space-size=6144",
      "/app/custom-server.js",
      "--port",
      "20129",
    ]);
    expect(opts.env.FOO).toBe("bar");

    expect(exitFn).not.toHaveBeenCalled();
    timerFn();
    expect(exitFn).toHaveBeenCalledWith(75);
  });

  it("refuses a second restart in the same process", () => {
    const deps = {
      spawnFn: vi.fn(() => ({ unref: vi.fn() })),
      exitFn: vi.fn(),
      setTimeoutFn: vi.fn(),
      env: {},
      argv: ["node", "/app/server.js"],
      execArgv: [],
      cwd: "/app",
    };
    expect(scheduleRestart(deps).ok).toBe(true);
    expect(scheduleRestart(deps)).toEqual({ ok: false, reason: "already-scheduled" });
    expect(deps.spawnFn).toHaveBeenCalledTimes(1);
  });

  it("still exits 75 when helper spawn fails (supervisor path)", () => {
    const exitFn = vi.fn();
    let timerFn = null;
    const result = scheduleRestart({
      spawnFn: vi.fn(() => { throw new Error("spawn EPERM"); }),
      exitFn,
      setTimeoutFn: (fn) => { timerFn = fn; },
      env: {},
      argv: ["node", "/app/server.js"],
      execArgv: [],
      cwd: "/app",
    });
    expect(result).toMatchObject({ ok: true, helperSpawned: false });
    timerFn();
    expect(exitFn).toHaveBeenCalledWith(75);
  });

  it("skips helper when CLI supervisor present (no respawn race)", () => {
    const spawnFn = vi.fn(() => ({ unref: vi.fn() }));
    const exitFn = vi.fn();
    let timerFn = null;
    const result = scheduleRestart({
      spawnFn,
      exitFn,
      setTimeoutFn: (fn) => { timerFn = fn; },
      env: { PORT: "20129", YUR_SUPERVISOR: "cli" },
      argv: ["node", "/app/custom-server.js"],
      execArgv: [],
      cwd: "/app",
    });
    expect(result).toMatchObject({ ok: true, helperSpawned: false });
    expect(spawnFn).not.toHaveBeenCalled();
    timerFn();
    expect(exitFn).toHaveBeenCalledWith(75);
  });

  it("skips helper when argv has no server script", () => {
    const spawnFn = vi.fn(() => ({ unref: vi.fn() }));
    const result = scheduleRestart({
      spawnFn,
      exitFn: vi.fn(),
      setTimeoutFn: vi.fn(),
      env: {},
      argv: ["node"],
      execArgv: [],
      cwd: "/app",
    });
    expect(result).toMatchObject({ ok: true, helperSpawned: false });
    expect(spawnFn).not.toHaveBeenCalled();
  });
});

// Integrasi helper asli (node -e RESTART_HELPER_SCRIPT): membuktikan
// helper respawn hanya bila tidak ada supervisor yang listen di port.
describe("restart helper script (real process)", () => {
  function freePort() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, "127.0.0.1", () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
      });
      srv.on("error", reject);
    });
  }

  function runHelper({ port, markerScript, graceMs = 200 }) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", RESTART_HELPER_SCRIPT], {
        stdio: "ignore",
        env: {
          ...process.env,
          YUR_RESTART_PORT: String(port),
          YUR_RESTART_GRACE_MS: String(graceMs),
          YUR_RESTART_ARGV: JSON.stringify([markerScript]),
          YUR_RESTART_CWD: os.tmpdir(),
        },
      });
      child.on("error", reject);
      child.on("exit", (code) => resolve(code));
    });
  }

  function markerSetup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yur-restart-test-"));
    const marker = path.join(dir, "respawned.txt");
    const script = path.join(dir, "marker.js");
    fs.writeFileSync(script, `require("fs").writeFileSync(${JSON.stringify(marker)}, "ok");\n`);
    return { dir, marker, script };
  }

  it("respawns server argv when port stays refused past grace (no supervisor)", async () => {
    const { marker, script } = markerSetup();
    const port = await freePort();
    const code = await runHelper({ port, markerScript: script });
    expect(code).toBe(0);
    // Child respawn detached; beri waktu menulis marker.
    await vi.waitFor(() => expect(fs.existsSync(marker)).toBe(true), { timeout: 5000 });
  }, 15000);

  it("does not respawn when something already listens (supervisor respawned)", async () => {
    const { marker, script } = markerSetup();
    const srv = net.createServer();
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      const code = await runHelper({ port: srv.address().port, markerScript: script, graceMs: 8000 });
      expect(code).toBe(0);
      await new Promise((r) => setTimeout(r, 500));
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      srv.close();
    }
  }, 15000);
});
