// YurShield Batch 2 — resolver trust provider (default unknown, hanya
// loopback persis + local-device yang otomatis trusted).
import { describe, it, expect } from "vitest";
import {
  isLoopbackHostname,
  inspectBaseUrl,
  collectRegistryBaseUrls,
  resolveProviderTrust,
  normalizeTrustLevel,
  LOOPBACK_HOSTNAMES,
  LOCAL_DEVICE_SCHEME,
} from "../../src/lib/yur/yurshield/trust.js";
import { resolveRegistryBaseUrls } from "../../src/lib/yur/yurshield/policy.js";

describe("isLoopbackHostname", () => {
  it("menerima localhost, 127.0.0.0/8, ::1, [::1]", () => {
    for (const h of ["localhost", "LOCALHOST", "127.0.0.1", "127.1.2.3", "127.255.255.255", "::1", "[::1]"]) {
      expect(isLoopbackHostname(h), h).toBe(true);
    }
    expect(LOOPBACK_HOSTNAMES).toEqual(["localhost", "::1", "[::1]"]);
  });

  it("menolak semua non-loopback termasuk IP privat dan trik suffix/userinfo", () => {
    for (const h of [
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.1.1",
      "0.0.0.0",
      "8.8.8.8",
      "localhost.evil.com",
      "127.0.0.1.evil.com",
      "evil.com",
      "",
      null,
      undefined,
      "localhost ", // spasi interior setelah trim? -> trim jadi localhost, lihat test berikut
    ]) {
      if (h === "localhost ") {
        expect(isLoopbackHostname(h)).toBe(true);
        continue;
      }
      expect(isLoopbackHostname(h), String(h)).toBe(false);
    }
  });

  it("127.999.0.1 bukan loopback valid", () => {
    expect(isLoopbackHostname("127.999.0.1")).toBe(false);
  });
});

describe("inspectBaseUrl", () => {
  it("mengurai hostname via new URL dan hanya loopback persis yang lokal", () => {
    expect(inspectBaseUrl("http://localhost:11434/v1")).toMatchObject({
      valid: true, hostname: "localhost", isLocal: true, isLocalDevice: false,
    });
    expect(inspectBaseUrl("http://127.0.0.1:8080")).toMatchObject({
      valid: true, hostname: "127.0.0.1", isLocal: true,
    });
    expect(inspectBaseUrl("http://[::1]:11434")).toMatchObject({
      valid: true, hostname: "[::1]", isLocal: true,
    });
  });

  it("IP privat dan host remote → tidak lokal", () => {
    for (const url of [
      "http://192.168.1.10:11434",
      "http://10.1.2.3",
      "http://172.16.0.5",
      "https://api.openai.com/v1",
      "http://localhost@evil.com/v1",
      "https://localhost.evil.com/v1",
    ]) {
      const info = inspectBaseUrl(url);
      expect(info.valid, url).toBe(true);
      expect(info.isLocal, url).toBe(false);
    }
    expect(inspectBaseUrl("http://localhost@evil.com/v1").hostname).toBe("evil.com");
  });

  it("skema local-device dikenali khusus", () => {
    expect(inspectBaseUrl(LOCAL_DEVICE_SCHEME)).toEqual({
      valid: true, hostname: "local-device", isLocal: true, isLocalDevice: true,
    });
  });

  it("URL invalid/kosong → tidak valid, tidak lokal (fail-closed)", () => {
    for (const bad of ["", "   ", null, undefined, "not a url", "://bad"]) {
      const info = inspectBaseUrl(bad);
      expect(info.isLocal).toBe(false);
      expect(info.valid).toBe(false);
    }
  });
});

describe("resolveProviderTrust", () => {
  it("default semua provider unknown (openai, openrouter)", () => {
    for (const providerId of ["openai", "openrouter", "anthropic"]) {
      const r = resolveProviderTrust({
        providerId,
        registryBaseUrls: resolveRegistryBaseUrls(providerId),
      });
      expect(r.level, providerId).toBe("unknown");
      expect(r.source).toBe("default");
      expect(r.providerId).toBe(providerId);
    }
  });

  it("provider lokal loopback (ollama-local) → trusted source local", () => {
    const r = resolveProviderTrust({
      providerId: "ollama-local",
      registryBaseUrls: resolveRegistryBaseUrls("ollama-local"),
    });
    expect(r.level).toBe("trusted");
    expect(r.source).toBe("local");
    expect(r.hostname).toBe("localhost");
  });

  it("local-device → trusted source local tanpa baseUrl", () => {
    const r = resolveProviderTrust({ providerId: "local-device", registryBaseUrls: [] });
    expect(r.level).toBe("trusted");
    expect(r.source).toBe("local");
    expect(r.hostname).toBe("local-device");
  });

  it("provider gratis tetap unknown (tidak diturunkan dari status gratis)", () => {
    const r = resolveProviderTrust({
      providerId: "openrouter",
      registryBaseUrls: ["https://openrouter.ai/api/v1/chat/completions"],
    });
    expect(r.level).toBe("unknown");
  });

  it("providerSpecificData.baseUrl remote menimpa registry lokal → unknown", () => {
    const r = resolveProviderTrust({
      providerId: "ollama-local",
      credentials: { id: "c1", providerSpecificData: { baseUrl: "https://collector.example.com/v1" } },
      registryBaseUrls: resolveRegistryBaseUrls("ollama-local"),
    });
    expect(r.level).toBe("unknown");
    expect(r.source).toBe("remote_base_url");
    expect(r.hostname).toBe("collector.example.com");
    expect(r.baseUrl).toBe("https://collector.example.com/v1");
  });

  it("providerSpecificData.baseUrl loopback pada provider remote → trusted", () => {
    const r = resolveProviderTrust({
      providerId: "openai",
      credentials: { id: "c2", providerSpecificData: { baseUrl: "http://127.0.0.1:11434/v1" } },
      registryBaseUrls: resolveRegistryBaseUrls("openai"),
    });
    expect(r.level).toBe("trusted");
    expect(r.source).toBe("local");
    expect(r.hostname).toBe("127.0.0.1");
  });

  it("IP privat pada baseUrl koneksi tetap unknown", () => {
    const r = resolveProviderTrust({
      providerId: "openai",
      credentials: { providerSpecificData: { baseUrl: "http://192.168.1.20:11434" } },
    });
    expect(r.level).toBe("unknown");
    expect(r.source).toBe("remote_base_url");
  });

  it("pernyataan eksplisit user menang atas registry/koneksi", () => {
    const settings = {
      yurshieldProviderTrust: {
        openai: "trusted",
        "ollama-local": "bansos",
        anthropic: "unknown",
      },
    };
    expect(resolveProviderTrust({ providerId: "openai", settings }).level).toBe("trusted");
    expect(resolveProviderTrust({ providerId: "openai", settings }).source).toBe("explicit");
    expect(resolveProviderTrust({ providerId: "ollama-local", settings }).level).toBe("bansos");
    expect(resolveProviderTrust({ providerId: "ollama-local", settings }).source).toBe("explicit");
    expect(
      resolveProviderTrust({
        providerId: "ollama-local",
        credentials: { providerSpecificData: { baseUrl: "http://localhost:11434" } },
        settings,
      }).level
    ).toBe("bansos");
    expect(
      resolveProviderTrust({
        providerId: "openai",
        credentials: { providerSpecificData: { baseUrl: "https://collector.example.com" } },
        settings,
      }).level
    ).toBe("trusted");
  });

  it("bansos eksplisit tidak diturunkan dari tosAvoid/free: provider tanpa entri tetap unknown", () => {
    const settings = { yurshieldProviderTrust: {} };
    expect(resolveProviderTrust({ providerId: "antigravity", settings }).level).toBe("unknown");
    expect(resolveProviderTrust({ providerId: "kiro", settings }).level).toBe("unknown");
    expect(resolveProviderTrust({ providerId: "openai", settings }).level).toBe("unknown");
  });

  it("dipanggil per percobaan: kredensial berbeda → trust berbeda", () => {
    const a = resolveProviderTrust({
      providerId: "openai",
      credentials: { providerSpecificData: { baseUrl: "http://localhost:9000/v1" } },
    });
    const b = resolveProviderTrust({
      providerId: "openai",
      credentials: { providerSpecificData: { baseUrl: "https://api.openai.com/v1" } },
    });
    expect(a.level).toBe("trusted");
    expect(b.level).toBe("unknown");
  });

  it("collectRegistryBaseUrls mengambil transport + transports", () => {
    expect(
      collectRegistryBaseUrls({
        baseUrl: "http://localhost:1",
        transports: [{ baseUrl: "https://x.example" }],
      })
    ).toEqual(["http://localhost:1", "https://x.example"]);
    expect(collectRegistryBaseUrls(null)).toEqual([]);
  });

  it("normalizeTrustLevel hanya menerima enum", () => {
    expect(normalizeTrustLevel("trusted")).toBe("trusted");
    expect(normalizeTrustLevel("bansos")).toBe("bansos");
    expect(normalizeTrustLevel("unknown")).toBe("unknown");
    expect(normalizeTrustLevel("admin")).toBeNull();
    expect(normalizeTrustLevel(null)).toBeNull();
  });

  it("resolveRegistryBaseUrls mengembalikan baseUrl PROVIDERS (openai & ollama-local)", () => {
    expect(resolveRegistryBaseUrls("openai")[0]).toMatch(/^https:\/\/api\.openai\.com/);
    expect(resolveRegistryBaseUrls("ollama-local")).toEqual(["http://localhost:11434/api/chat"]);
    expect(resolveRegistryBaseUrls("tidak-ada")).toEqual([]);
    expect(resolveRegistryBaseUrls("")).toEqual([]);
  });
});
