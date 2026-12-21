import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import {
  tlsStealthEnabled, TLS_PROFILES, getTlsProfile, tlsOptionsForProfile,
  browserHeadersForProfile, tlsStealthStatus, createStealthAgent,
  shouldAlertTlsStealth,
} from "../../src/lib/yur/tlsStealth.js";

const require = createRequire(import.meta.url);
const mitmConfig = require("../../src/mitm/config.js");
const codex = require("../../src/mitm/handlers/codex.js");
const cursor = require("../../src/mitm/handlers/cursor.js");
const { TOOL_HOSTS, EXTRA_TOOL_HOSTS } = require("../../src/shared/constants/mitmToolHosts.js");

describe("fase3 mitm: routing SNI host ekstra di balik flag", () => {
  it("default OFF: host Codex/alias tidak dirutekan, host lama tetap", () => {
    expect(mitmConfig.getToolForHost("chatgpt.com", {})).toBeNull();
    expect(mitmConfig.getToolForHost("api.githubcopilot.com", {})).toBeNull();
    expect(mitmConfig.getToolForHost("api2.cursor.com", {})).toBeNull();
    expect(mitmConfig.getToolForHost("api.individual.githubcopilot.com", {})).toBe("copilot");
    expect(mitmConfig.getToolForHost("runtime.us-east-1.kiro.dev", {})).toBe("kiro");
    expect(mitmConfig.getToolForHost("api2.cursor.sh", {})).toBe("cursor");
  });
  it("flag ON via env: Codex/Copilot/Cursor/Kiro terpetakan", () => {
    const env = { YUR_FEATURE_MITM: "1" };
    expect(mitmConfig.getToolForHost("chatgpt.com", env)).toBe("codex");
    expect(mitmConfig.getToolForHost("api.chatgpt.com:443", env)).toBe("codex");
    expect(mitmConfig.getToolForHost("api.githubcopilot.com", env)).toBe("copilot");
    expect(mitmConfig.getToolForHost("api.cursor.com", env)).toBe("cursor");
    expect(mitmConfig.isChatRequest("codex", { url: "/backend-api/codex/responses", headers: {} })).toBe(true);
  });
  it("host ekstra tidak masuk TOOL_HOSTS (DNS tidak ikut menyala)", () => {
    const dnsHosts = Object.values(TOOL_HOSTS).flat();
    for (const h of Object.values(EXTRA_TOOL_HOSTS).flat()) {
      expect(dnsHosts).not.toContain(h);
    }
  });
  it("handler Codex: path Responses + mapping model", () => {
    expect(codex.resolveRouterPath("/backend-api/codex/responses")).toBe("/v1/responses");
    expect(codex.buildForwardBody(Buffer.from('{"model":"gpt-x","input":[]}'), "combo/main").model)
      .toBe("combo/main");
    expect(codex.buildForwardBody(Buffer.from('{"model":"gpt-x"}'), null).model).toBe("gpt-x");
  });
  it("handler Cursor: JSON diterima, protobuf biner ditolak (501 di intercept)", () => {
    expect(cursor.parseJsonBody(Buffer.from('{"model":"m","messages":[]}'))?.model).toBe("m");
    expect(cursor.parseJsonBody(Buffer.from([0x0a, 0x03, 0x01, 0x02]))).toBeNull();
  });
});

describe("fase3 tls stealth: profil + batas Node jujur", () => {
  it("default OFF, agent null", () => {
    expect(tlsStealthEnabled({ env: {}, storage: null })).toBe(false);
    expect(createStealthAgent({ env: {}, storage: null })).toBeNull();
  });
  it("katalog profil ala 9RouterX, default chrome_146/linux", () => {
    const names = TLS_PROFILES.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining([
      "chrome_124/macos", "chrome_146/linux",
      "chrome_146/windows", "firefox_151/macos",
    ]));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toBeTruthy();
    expect(getTlsProfile("chrome_146/linux")?.browser).toBe("chrome");
    expect(getTlsProfile("tidak-ada")).toBeNull();
    expect(tlsOptionsForProfile("tidak-ada")).toBeNull();
  });
  it("opsi TLS + header browser; status mengaku JA3 tidak di-spoof", () => {
    const opts = tlsOptionsForProfile("chrome_146/linux");
    expect(opts.ALPNProtocols).toEqual(["h2", "http/1.1"]);
    expect(opts.ciphers).toContain("TLS_AES_128_GCM_SHA256");
    expect(browserHeadersForProfile("chrome_146/linux")["sec-ch-ua"]).toContain("146");
    expect(browserHeadersForProfile("firefox_151/macos")["sec-ch-ua"]).toBeUndefined();
    const status = tlsStealthStatus({ enabled: true });
    expect(status.ja3Spoofed).toBe(false);
    expect(status.extensionShuffle).toBe(false);
    const agent = createStealthAgent({ enabled: true });
    expect(agent).not.toBeNull();
    agent.destroy();
  });
  it("alert dedupe 24 jam", () => {
    const now = 1_000_000_000_000;
    expect(shouldAlertTlsStealth({ enabled: false, lastAlertAt: 0, now })).toBe(false);
    expect(shouldAlertTlsStealth({ enabled: true, lastAlertAt: 0, now })).toBe(true);
    expect(shouldAlertTlsStealth({ enabled: true, lastAlertAt: now - 1000, now })).toBe(false);
    expect(shouldAlertTlsStealth({ enabled: true, lastAlertAt: now - 25 * 3600e3, now })).toBe(true);
  });
});
