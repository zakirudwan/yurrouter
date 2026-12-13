import { describe, it, expect } from "vitest";
import { isPrivateIp } from "../../open-sse/utils/privateIp.js";
import { csvEscape } from "../../src/lib/yur/logExport.js";
import { buildResponseCacheKey } from "../../src/lib/yur/responseCache.js";
import REGISTRY from "../../open-sse/providers/registry/index.js";

describe("9RouterX #257-262 selective + OmniRoute providers", () => {
  it("IP predikat kanonis: NAT64/6to4/doc/TEST-NET diblok, publik lolos", () => {
    for (const ip of ["64:ff9b::a9fe:a9fe", "64:ff9b:1::a9fe:a9fe", "2002:a9fe:a9fe::1",
      "2001:db8::1", "3fff::1", "100::1", "2001:2::1", "5f00::1", "fec0::1",
      "192.0.2.1", "198.51.100.1", "203.0.113.1", "198.18.0.1", "192.0.0.1", "169.254.169.254"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    expect(isPrivateIp("8.8.8.8")).toBe(false);
    expect(isPrivateIp("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateIp("2002:0808:0808::1")).toBe(false); // 6to4 -> 8.8.8.8 publik
  });
  it("CSV formula: awalan whitespace/tab dinetralkan", () => {
    expect(csvEscape(" =2+2")).toBe("' =2+2");
    expect(csvEscape("\t@SUM(A1)")).toBe("'\t@SUM(A1)");
    expect(csvEscape("biasa")).toBe("biasa");
  });
  it("cache key membedakan field shaping baru", () => {
    const base = { tenantId: "k1", model: "m", body: { messages: [{ role: "user", content: "hi" }] } };
    const a = buildResponseCacheKey(base);
    const b = buildResponseCacheKey({ ...base, body: { ...base.body, verbosity: "low" } });
    expect(a).not.toBe(b);
    expect(buildResponseCacheKey({ ...base, tenantId: "k2" })).not.toBe(a);
  });
  it("4 provider OmniRoute terdaftar dengan flag risiko/manual", () => {
    const byId = Object.fromEntries(REGISTRY.map((e) => [e.id, e]));
    expect(byId["apito"].transport.format).toBe("claude");
    expect(byId["apito"].tosAvoid).toBe(true);
    expect(byId["teamorouter"].tosAvoid).toBe(true);
    expect(byId["uncensored-chat"].tosAvoid).toBe(true);
    expect(byId["lightning-ai"].excludedFromAuto).toBe(true);
    expect(byId["lightning-ai"].models[0].id).toBe("deepseek-v4.1-flash");
    expect(byId["uncensored-chat"].transport.baseUrl).toContain("uncensored.chat");
    for (const id of ["apito", "lightning-ai", "teamorouter", "uncensored-chat"]) {
      expect(byId[id].passthroughModels).toBe(true);
    }
  });
});
