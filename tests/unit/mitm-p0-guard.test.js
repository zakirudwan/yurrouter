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

describe("MITM P3 reviewer", () => {
  const H = "cloudcode-pa.googleapis.com";
  it("port Host wajib 1-65535 digit saja", () => {
    for (const ok of [`${H}:1`, `${H}:443`, `${H}:65535`, H])
      expect(cfg.isAllowedMitmHost(ok, {})).toBe(true);
    for (const bad of [`${H}:0`, `${H}:65536`, `${H}:99999`, `${H}:abc`, `${H}:`,
      `${H}:-1`, `${H}:44.3`, `${H}:443:80`, `${H}: 443`, `${H}:443x`, `:${443}`])
      expect(cfg.isAllowedMitmHost(bad, {})).toBe(false);
    expect(cfg.normalizeMitmHost(`${H}:0`)).toBe("");
    expect(cfg.normalizeMitmHost(`${H}:443`)).toBe(H);
  });
  it("FQDN trailing dot + port lolos normalisasi, dot ganda tidak", () => {
    expect(cfg.isAllowedMitmHost(`${H}.`, {})).toBe(true);
    expect(cfg.isAllowedMitmHost(`${H}.:443`, {})).toBe(true);
    expect(cfg.isAllowedMitmHost("CLOUDCODE-PA.GOOGLEAPIS.COM.:443", {})).toBe(true);
    expect(cfg.isAllowedMitmHost(`${H}..`, {})).toBe(false);
    expect(cfg.isAllowedMitmHost(`${H}..:443`, {})).toBe(false);
    expect(cfg.normalizeMitmHost(`${H}.:443`)).toBe(H);
    expect(cfg.getToolForHost(`${H}.:443`, {})).toBe("antigravity");
    expect(cfg.getToolForHost(`${H}:0`, {})).toBe(null);
  });
  it("binding SNI=Host: mismatch/absen ditolak, varian setara lolos", () => {
    expect(cfg.sniMatchesHost(H, H)).toBe(true);
    expect(cfg.sniMatchesHost(H, `${H}:443`)).toBe(true);
    expect(cfg.sniMatchesHost(`${H}.`, "CLOUDCODE-PA.GOOGLEAPIS.COM:443")).toBe(true);
    expect(cfg.sniMatchesHost(H, "api2.cursor.sh")).toBe(false);
    expect(cfg.sniMatchesHost(H, "api2.cursor.sh:443")).toBe(false);
    expect(cfg.sniMatchesHost(undefined, H)).toBe(false);
    expect(cfg.sniMatchesHost("", H)).toBe(false);
    expect(cfg.sniMatchesHost(null, H)).toBe(false);
    expect(cfg.sniMatchesHost(H, `${H}:0`)).toBe(false);
    expect(cfg.sniMatchesHost("evil.example.com", H)).toBe(false);
  });
  it("server: mismatch SNI/Host -> 421 sesudah health-check", () => {
    expect(serverSrc).toContain("req.socket.servername");
    expect(serverSrc).toContain("sniMatchesHost(req.socket.servername, req.headers.host)");
    expect(serverSrc).toContain("421");
    expect(serverSrc.indexOf("/_mitm_health")).toBeLessThan(serverSrc.indexOf("421"));
  });
  it("tee chunk di-slice tepat cap 8MB, tidak overshoot", () => {
    expect(cfg.MAX_TEE_BYTES).toBe(8 * 1024 * 1024);
    const cap = cfg.MAX_TEE_BYTES;
    const big = Buffer.alloc(100, 0x61);
    expect(cfg.sliceTeeChunk(big, cap - 10).length).toBe(10);
    expect(cfg.sliceTeeChunk(big, cap).length).toBe(0);
    expect(cfg.sliceTeeChunk(big, cap + 5).length).toBe(0);
    expect(cfg.sliceTeeChunk(big, 0).length).toBe(100);
    expect(cfg.sliceTeeChunk(Buffer.from("abcdef"), cap - 3).toString()).toBe("abc");
    // Akumulasi chunk menyeberangi cap: total tepat cap.
    const chunks = []; let used = 0;
    for (let i = 0; i < 4; i++) {
      const part = cfg.sliceTeeChunk(Buffer.alloc(3 * 1024 * 1024, i), used);
      used += part.length; if (part.length) chunks.push(part);
    }
    expect(used).toBe(cap);
    expect(Buffer.concat(chunks).length).toBe(cap);
    expect(serverSrc).toContain("sliceTeeChunk");
    expect(serverSrc).not.toContain("teeBytes += chunk.length");
    expect(serverSrc).not.toContain("8*1024*1024");
  });
});
