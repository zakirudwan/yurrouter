import { describe, expect, it } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";
const require = createRequire(import.meta.url);
const cfg = require("../../src/mitm/config.js");
const serverSrc = fs.readFileSync(path.join(process.cwd(), "..", "src/mitm/server.js"), "utf8");

describe("MITM P0 guard", () => {
  it("allowlist = 7 host asal, ekstra 5 hanya bila flag", () => {
    expect(cfg.TARGET_HOSTS).toHaveLength(7);
    for (const h of cfg.TARGET_HOSTS) expect(cfg.isAllowedMitmHost(h, {})).toBe(true);
    expect(cfg.isAllowedMitmHost("evil.example.com", {})).toBe(false);
    expect(cfg.isAllowedMitmHost("169.254.169.254", {})).toBe(false);
    expect(cfg.isAllowedMitmHost("chatgpt.com", {})).toBe(false);
    const on = { YUR_FEATURE_MITM: "1" };
    for (const h of ["chatgpt.com","api.chatgpt.com","api.githubcopilot.com","api.cursor.com","api2.cursor.com"])
      expect(cfg.isAllowedMitmHost(h, on)).toBe(true);
    expect(cfg.isAllowedMitmHost("CLOUDCODE-PA.GOOGLEAPIS.COM:443", {})).toBe(true);
    expect(cfg.isAllowedMitmHost("cloudcode-pa.googleapis.com.evil.com", {})).toBe(false);
    expect(cfg.isAllowedMitmHost("", {})).toBe(false);
    expect(cfg.isAllowedMitmHost(null, {})).toBe(false);
  });
  it("strip x-request-source dari header forward", () => {
    const h = cfg.stripInternalHeaders({ host: "x", "x-request-source": "local", "X-Request-Source": "local", authorization: "Bearer a" });
    expect(h).toEqual({ host: "x", authorization: "Bearer a" });
  });
  it("cert cache bounded LRU", () => {
    const m = new Map();
    for (let i = 0; i < 40; i++) cfg.boundedCacheSet(m, `h${i}`, i, 32);
    expect(m.size).toBe(32);
    expect(m.has("h0")).toBe(false);
    expect(m.get("h39")).toBe(39);
  });
  it("killPort hanya opt-in eksplisit", () => {
    expect(cfg.shouldKillPort({})).toBe(false);
    expect(cfg.shouldKillPort({ YUR_MITM_KILL_PORT: "1" })).toBe(true);
  });
  it("server: loopback, SNI/Host gate, TLS verify 3 titik, IP privat ditolak", () => {
    expect(serverSrc).toContain('server.listen(LOCAL_PORT, "127.0.0.1"');
    expect(serverSrc).toContain("isAllowedMitmHost(servername)");
    expect(serverSrc).toContain("isAllowedMitmHost(req.headers.host)");
    expect(serverSrc.match(/rejectUnauthorized: true/g)).toHaveLength(3);
    expect(serverSrc).not.toContain("rejectUnauthorized: false");
    expect(serverSrc).toContain("isPrivateIp");
    expect(serverSrc).toContain("stripInternalHeaders");
    expect(serverSrc).toContain("MAX_BODY_BYTES");
    expect(serverSrc).toContain("shouldKillPort()");
  });
});
