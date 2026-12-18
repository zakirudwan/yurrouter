// REVISE round2: B1 testUtils requirePublicInitial + relay remote,
// B2 chatgpt imageGenHttp fetchPublic + validate lokal fetchConfigured,
// minor freeRankings belum/mirror, CI image-fetch, sampling verdict.
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";

// DNS terkontrol: host rebind-* publik di lookup pertama, privat
// berikutnya; sisanya publik; .invalid gagal resolve.
vi.mock("node:dns", () => {
  const calls = new Map();
  return { default: { promises: { lookup: async (host) => {
    if (host.endsWith(".invalid")) throw new Error("ENOTFOUND");
    if (host.startsWith("private-")) return [{ address: "10.0.0.5", family: 4 }];
    if (host.startsWith("rebind-")) {
      const n = (calls.get(host) || 0) + 1;
      calls.set(host, n);
      return [{ address: n === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 }];
    }
    return [{ address: "93.184.216.34", family: 4 }];
  } } } };
});
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(),
}));
vi.mock("@/lib/network/proxyTest", () => ({ testProxyUrl: vi.fn() }));

const { fetchWithConnectionProxy } = await import(
  "../../src/app/api/providers/[id]/test/testUtils.js"
);
const { downloadUrl } = await import(
  "../../open-sse/executors/chatgpt-web/imageGenHttp.js"
);
const { fetchConfigured } = await import("../../src/shared/utils/ssrfGuard.js");
const { setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");
const { buildFreeRankings } = await import("../../src/lib/yur/freeRankings.js");
const { buildFreeRankingsCore } = await import("../../src/lib/yur/usageNative.js");
const { resolveSamplingVerdict } = await import("../../src/lib/yur/sampling.js");

const read = (p) => fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const redirectRes = (loc) => new Response(null, { status: 302, headers: { location: loc } });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; setRawFetchForTests(null); });

describe("B1 testUtils: requirePublicInitial !localCaller + validasi relay remote", () => {
  it("remote: base privat diblokir sebelum fetch", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    await expect(fetchWithConnectionProxy("http://127.0.0.1:11434/api/tags", {}, null, false))
      .rejects.toThrow(/Blocked/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("remote: hop same-origin rebind ke privat diblokir (requirePublicInitial)", async () => {
    globalThis.fetch = vi.fn(async () => redirectRes("/next"));
    await expect(fetchWithConnectionProxy("https://rebind-a.example.com/models", {}, null, false))
      .rejects.toThrow(/Blocked/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
  it("lokal: base privat self-hosted tetap boleh", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const r = await fetchWithConnectionProxy("http://127.0.0.1:11434/api/tags", {}, null, true);
    expect(r.status).toBe(200);
  });
  it("remote: vercelRelayUrl privat diblokir walau URL provider publik", async () => {
    const raw = vi.fn(async () => new Response("ok", { status: 200 }));
    setRawFetchForTests(raw);
    await expect(fetchWithConnectionProxy("https://api.example.com/models", {},
      { vercelRelayUrl: "http://169.254.169.254/relay" }, false)).rejects.toThrow(/Blocked/);
    await expect(fetchWithConnectionProxy("https://api.example.com/models", {},
      { vercelRelayUrl: "https://private-relay.example.com/relay" }, false)).rejects.toThrow(/Blocked/);
    expect(raw).not.toHaveBeenCalled();
  });
  it("lokal: relay LAN tetap boleh", async () => {
    const raw = vi.fn(async () => new Response("ok", { status: 200 }));
    setRawFetchForTests(raw);
    const r = await fetchWithConnectionProxy("https://api.example.com/models", {},
      { vercelRelayUrl: "http://127.0.0.1:9999/relay" }, true);
    expect(r.status).toBe(200);
    expect(raw).toHaveBeenCalledTimes(1);
    expect(String(raw.mock.calls[0][0])).toContain("127.0.0.1:9999");
  });
});

describe("B2 chatgpt imageGenHttp downloadUrl fetchPublic", () => {
  it("download_url privat/metadata diblokir, fetch tidak dipanggil, hasil null", async () => {
    globalThis.fetch = vi.fn(async () => new Response("secret", { status: 200 }));
    expect(await downloadUrl("http://169.254.169.254/latest/meta-data")).toBeNull();
    expect(await downloadUrl("http://127.0.0.1:20129/admin")).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("redirect publik -> privat diblokir di hop kedua", async () => {
    globalThis.fetch = vi.fn(async () => redirectRes("http://10.0.0.5/x.png"));
    expect(await downloadUrl("https://cdn.example.com/a.png")).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
  it("download publik sah tetap jalan + redirect CDN sah diikuti", async () => {
    const urls = [];
    globalThis.fetch = vi.fn(async (url) => {
      urls.push(String(url));
      if (urls.length === 1) return redirectRes("https://cdn2.example.com/a.png");
      return new Response(Buffer.from([0x89, 0x50]), {
        status: 200, headers: { "content-type": "image/png" },
      });
    });
    const media = await downloadUrl("https://cdn.example.com/a.png");
    expect(media.mime).toBe("image/png");
    expect(Buffer.from(media.b64, "base64")).toEqual(Buffer.from([0x89, 0x50]));
    expect(urls).toHaveLength(2);
  });
});

describe("B2 validate lokal fetchConfigured (remote fetchPublic)", () => {
  it("route validate: lokal fetchConfigured, remote fetchPublic", () => {
    expect(read("src/app/api/providers/validate/route.js"))
      .toContain("isLocalRequest(request) ? fetchConfigured(url, options) : fetchPublic(url, options)");
  });
  it("fetchConfigured: base privat lokal boleh, redirect cross-origin privat diblokir", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const r = await fetchConfigured("http://127.0.0.1:11434/api/tags");
    expect(r.status).toBe(200);
    globalThis.fetch = vi.fn(async () => redirectRes("http://169.254.169.254/"));
    await expect(fetchConfigured("http://127.0.0.1:11434/api/tags",
      { headers: { Authorization: "Bearer SECRET" } })).rejects.toThrow(/Blocked/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
  it("fetchConfigured: redirect cross-origin publik mencabut kredensial", async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      seen.push(new Headers(init.headers).get("authorization"));
      return seen.length === 1
        ? redirectRes("https://93.184.216.34/next")
        : new Response("ok", { status: 200 });
    });
    const r = await fetchConfigured("http://127.0.0.1:11434/api/tags",
      { headers: { Authorization: "Bearer SECRET" } });
    expect(r.status).toBe(200);
    expect(seen).toEqual(["Bearer SECRET", null]);
  });
});

describe("minor freeRankings: belum-terverifikasi tidak menimpa bukti + mirror core", () => {
  const base = {
    rows: [], quotaStates: [], reservedMap: new Map(),
    catalog: [{ provider: "ag", modelId: "gemini-x", status: "active" }],
    freeProviders: new Set(["antigravity"]), nowMs: Date.now(), range: "24h",
  };
  it("belum vs asli/lolos-ringan: yang berbukti menang, urutan apa pun", () => {
    for (const [a, b] of [["belum-terverifikasi", "asli"], ["asli", "belum-terverifikasi"],
                          ["belum-terverifikasi", "lolos-ringan"], ["lolos-ringan", "belum-terverifikasi"]]) {
      const out = buildFreeRankings({ ...base, maskingRows: [
        { provider: "antigravity", model: "gemini-x", verdict: a },
        { provider: "ag", model: "gemini-x", verdict: b },
      ] });
      expect(out.excluded).toHaveLength(0);
      expect(out.rankings[0].authenticityVerdict).toBe(b === "belum-terverifikasi" ? a : b);
    }
  });
  it("mirror buildFreeRankingsCore: palsu menang + belum tidak menimpa asli", () => {
    const core = (maskingRows) => buildFreeRankingsCore({
      nowMs: Date.now(), range: "24h", rows: [], quotaStates: [],
      reservedByKey: {}, freeProviders: ["antigravity"], noAuthModels: [],
      catalog: [{ key: "antigravity/gemini-x", provider: "antigravity", modelId: "gemini-x", status: "active" }],
      maskingRows: maskingRows.map((verdict) => ({
        key: "antigravity/gemini-x", provider: "antigravity", model: "gemini-x", verdict,
      })),
    });
    for (const rows of [["asli", "palsu"], ["palsu", "lolos-ringan"]]) {
      const out = core(rows);
      expect(out.rankings).toHaveLength(0);
      expect(out.excluded[0].authenticityVerdict).toBe("palsu");
    }
    for (const rows of [["belum-terverifikasi", "asli"], ["asli", "belum-terverifikasi"]]) {
      const out = core(rows);
      expect(out.excluded).toHaveLength(0);
      expect(out.rankings[0].authenticityVerdict).toBe("asli");
    }
  });
});

describe("minor CI image-fetch + sampling verdict konsisten", () => {
  it("CI mendaftarkan image-fetch-hardening + revise-round2", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("unit/image-fetch-hardening.test.js");
    expect(ci).toContain("unit/revise-round2-ssrf.test.js");
  });
  it("resolveSamplingVerdict: 2 strong fail = palsu, selain itu verdict asli", () => {
    expect(resolveSamplingVerdict("curiga", 2)).toEqual({ quarantine: true, effectiveVerdict: "palsu" });
    expect(resolveSamplingVerdict("curiga", 1)).toEqual({ quarantine: false, effectiveVerdict: "curiga" });
    expect(resolveSamplingVerdict("lolos-ringan", 0)).toEqual({ quarantine: false, effectiveVerdict: "lolos-ringan" });
    expect(resolveSamplingVerdict("palsu", 0)).toEqual({ quarantine: true, effectiveVerdict: "palsu" });
  });
  it("runSamplingProbe menyimpan + mengembalikan verdict efektif yang sama", () => {
    const s = read("src/lib/yur/sampling.js");
    expect(s).toContain("verdict: effectiveVerdict, score, tests");
    expect(s).toContain("return { ...saved, tests, verdict: effectiveVerdict, score, strongFails }");
    expect(s).not.toContain("verdict: quarantine ?");
  });
});
