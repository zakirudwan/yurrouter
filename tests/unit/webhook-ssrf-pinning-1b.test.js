// Batch SSRF 1b (webhook): deliverWebhookOnce wajib lewat transport terpin
// 1a (resolve sekali + validasi semua IP + dispatcher per hop), bukan
// cek-DNS-lalu-fetch terpisah (TOCTOU rebinding). Redirect POST dipertahankan
// (301/302/307/308), 303 tidak diikuti, signature dicabut hanya bila hostname
// berubah, downgrade https->http ditolak, satu deadline per percobaan.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
class FailingResolver {
  setServers() {}
  resolve4(_host, cb) { cb(new Error("ENOTFOUND mock")); }
}
// Shim callback `lookup` hanya supaya kode lama (seam yang dihapus batch
// ini) tetap jalan saat RED; kode baru tidak boleh memakainya.
const lookupCb = (host, _opts, cb) => {
  lookupMock(host).then((addrs) => cb(null, addrs), (err) => cb(err));
};
vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock }, lookup: lookupCb, Resolver: FailingResolver },
  promises: { lookup: lookupMock },
  lookup: lookupCb,
  Resolver: FailingResolver,
}));
vi.mock("dns", () => ({
  default: { promises: { lookup: lookupMock }, lookup: lookupCb, Resolver: FailingResolver },
  promises: { lookup: lookupMock },
  lookup: lookupCb,
  Resolver: FailingResolver,
}));

const {
  assertWebhookUrlSafe,
  deliverWebhookOnce,
  enqueueWebhookDelivery,
  getWebhookQueueStats,
} = await import("../../src/lib/yur/webhookDispatch.js");
const { fetchConfiguredTransport } = await import("../../src/shared/utils/ssrfGuard.js");

const PUB = [{ address: "93.184.216.34", family: 4 }];
const DNS_MAP = {
  "example.com": PUB,
  "other.example.test": [{ address: "93.184.216.35", family: 4 }],
  "private.example.test": [{ address: "10.0.0.5", family: 4 }],
  "mixed.example.test": [...PUB, { address: "192.168.0.5", family: 4 }],
  "empty.example.test": [],
  "localhost": PUB, // DNS publik pun tidak boleh menyelamatkan localhost.
  "foo.local": PUB,
};
const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
const savedEnv = {};
for (const name of PROXY_VARS) savedEnv[name] = process.env[name];

function resp(status, headers = {}) {
  return { status, headers: new Headers(headers), body: { cancel: vi.fn(async () => {}) } };
}
const payload = { event: "webhook.test" };

beforeEach(() => {
  for (const name of PROXY_VARS) delete process.env[name];
  lookupMock.mockReset();
  lookupMock.mockImplementation(async (host) => {
    const found = DNS_MAP[host];
    if (!found) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    return found;
  });
});
afterEach(() => {
  for (const name of PROXY_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  vi.restoreAllMocks();
});

describe("webhook 1b: pinning anti-rebind", () => {
  it("resolve sekali per hop + dispatcher terpin (resolver berubah sesudah cek tidak dipakai)", async () => {
    lookupMock.mockResolvedValueOnce(PUB).mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const fetchImpl = vi.fn(async () => resp(200));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(true);
    expect(lookupMock).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].dispatcher).toBeTruthy();
    expect(fetchImpl.mock.calls[0][0]).toBe("https://example.com/hook");
  });

  it("privat / campuran / kosong ditolak sebelum fetch", async () => {
    const fetchImpl = vi.fn(async () => resp(200));
    const priv = await deliverWebhookOnce("https://private.example.test/hook", payload, { fetchImpl });
    expect(priv.ok).toBe(false);
    expect(priv.error).toMatch(/privat/);
    const mixed = await deliverWebhookOnce("https://mixed.example.test/hook", payload, { fetchImpl });
    expect(mixed.ok).toBe(false);
    expect(mixed.error).toMatch(/privat/);
    const empty = await deliverWebhookOnce("https://empty.example.test/hook", payload, { fetchImpl });
    expect(empty.ok).toBe(false);
    expect(empty.error).toMatch(/resolve/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("localhost. dan .local ditolak walau DNS menjawab publik", async () => {
    const fetchImpl = vi.fn(async () => resp(200));
    for (const url of ["https://localhost./hook", "https://foo.local/hook"]) {
      const res = await deliverWebhookOnce(url, payload, { fetchImpl });
      expect(res.ok, url).toBe(false);
      expect(res.error, url).toMatch(/privat/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("userinfo ditolak sebelum fetch", async () => {
    const fetchImpl = vi.fn(async () => resp(200));
    const res = await deliverWebhookOnce("https://user:pass@example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/userinfo/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(assertWebhookUrlSafe("https://user:pass@example.com/hook")).rejects.toThrow(/userinfo/);
  });
});

describe("webhook 1b: redirect POST + signature", () => {
  it.each([301, 302, 307, 308])("karakterisasi: %i same-host mempertahankan POST + body + signature", async (status) => {
    const fetchImpl = vi.fn(async (u) => (u.endsWith("/hook")
      ? resp(status, { location: "/final" })
      : resp(200)));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const second = fetchImpl.mock.calls[1][1];
    expect(second.method).toBe("POST");
    expect(second.body).toBe(JSON.stringify(payload));
    expect(second.headers.get("x-yurrouter-signature")).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(second.headers.get("content-type")).toBe("application/json");
  });

  it("303 tidak diikuti (final, body di-cancel)", async () => {
    const final = resp(303, { location: "/final" });
    const fetchImpl = vi.fn(async () => final);
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(303);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(final.body.cancel).toHaveBeenCalledTimes(1);
  });

  it("cross-host: signature dicabut, POST + body utuh", async () => {
    const fetchImpl = vi.fn(async (u) => (u.startsWith("https://example.com/")
      ? resp(302, { location: "https://other.example.test/final" })
      : resp(200)));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(true);
    const second = fetchImpl.mock.calls[1][1];
    expect(second.method).toBe("POST");
    expect(second.body).toBe(JSON.stringify(payload));
    expect(second.headers.get("x-yurrouter-signature")).toBeNull();
    expect(second.headers.get("content-type")).toBe("application/json");
  });

  it("karakterisasi: upgrade http->https same-host signature utuh", async () => {
    const fetchImpl = vi.fn(async (u) => (u.startsWith("http://")
      ? resp(302, { location: "https://example.com/hook" })
      : resp(200)));
    const res = await deliverWebhookOnce("http://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(true);
    expect(fetchImpl.mock.calls[1][1].headers.get("x-yurrouter-signature")).toMatch(/^sha256=/);
  });

  it("downgrade https->http cross-host ditolak, fetch hanya 1x", async () => {
    const fetchImpl = vi.fn(async () => resp(302, { location: "http://other.example.test/final" }));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/downgrade/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("downgrade https->http same-host juga ditolak", async () => {
    const fetchImpl = vi.fn(async () => resp(302, { location: "http://example.com/hook" }));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/downgrade/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("redirect Location berisi userinfo ditolak eksplisit, hop2 tidak di-fetch, kredensial tidak bocor ke error", async () => {
    const fetchImpl = vi.fn(async () => resp(302, { location: "https://alice:secretpw123@other.example.test/final" }));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/userinfo/);
    expect(res.error).not.toContain("alice");
    expect(res.error).not.toContain("secretpw123");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("redirect Location malformed: pesan bersih Indonesia, bukan Invalid URL mentah", async () => {
    const fetchImpl = vi.fn(async () => resp(302, { location: "http://[::1" }));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/URL redirect tidak valid/);
    expect(res.error).not.toMatch(/Invalid URL/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("terlalu banyak redirect: pesan maks N + body hop terakhir di-cancel", async () => {
    const responses = [];
    const fetchImpl = vi.fn(async () => {
      const r = resp(302, { location: "https://example.com/hook" });
      responses.push(r);
      return r;
    });
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl, maxRedirects: 2 });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/terlalu banyak redirect \(maks 2\)/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    for (const r of responses) expect(r.body.cancel).toHaveBeenCalled();
  });

  it("body final sukses wajib di-cancel pemanggil", async () => {
    const final = resp(200);
    const fetchImpl = vi.fn(async () => final);
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(true);
    expect(final.body.cancel).toHaveBeenCalledTimes(1);
  });
});

describe("webhook 1b: env proxy + deadline tunggal", () => {
  it("env proxy berkredensial: ditolak menyebut nama var, nilai tidak bocor, fetch 0", async () => {
    process.env.HTTPS_PROXY = "http://proxyuser:proxypass@proxy.example.test:8080";
    const fetchImpl = vi.fn(async () => resp(200));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("HTTPS_PROXY");
    expect(res.error).not.toContain("proxypass");
    expect(res.error).not.toContain("proxyuser");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("NO_PROXY cocok: hop terpin jalan", async () => {
    process.env.HTTPS_PROXY = "http://proxy.example.test:8080";
    process.env.NO_PROXY = "example.com";
    const fetchImpl = vi.fn(async () => resp(200));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(true);
    expect(fetchImpl.mock.calls[0][1].dispatcher).toBeTruthy();
  });

  it("satu AbortSignal identik untuk semua hop satu percobaan", async () => {
    const fetchImpl = vi.fn(async (u) => (u.endsWith("/hook")
      ? resp(302, { location: "/final" })
      : resp(200)));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl, timeoutMs: 5000 });
    expect(res.ok).toBe(true);
    const [first, second] = fetchImpl.mock.calls.map((c) => c[1].signal);
    expect(first).toBeInstanceOf(AbortSignal);
    expect(second).toBe(first);
  });

  it("DNS hang: deadline percobaan memotong, fetch tidak pernah jalan", async () => {
    lookupMock.mockImplementation(() => new Promise(() => {}));
    const fetchImpl = vi.fn(async () => resp(200));
    const started = Date.now();
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl, timeoutMs: 50 });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timeout/);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("DNS selesai sesudah deadline: fetch tetap tidak jalan (tidak ada kiriman telat)", async () => {
    lookupMock.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(PUB), 90)));
    const fetchImpl = vi.fn(async () => resp(200));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl, timeoutMs: 30 });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timeout/);
    await new Promise((r) => setTimeout(r, 150));
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("webhook 1b: assertWebhookUrlSafe wrapper + antrean warn", () => {
  it("pesan Indonesia lama dipertahankan", async () => {
    await expect(assertWebhookUrlSafe("https://example.com/hook")).resolves.toBeInstanceOf(URL);
    await expect(assertWebhookUrlSafe("http://127.0.0.1/hook")).rejects.toThrow(/privat/);
    await expect(assertWebhookUrlSafe("https://private.example.test/hook")).rejects.toThrow(/privat/);
    await expect(assertWebhookUrlSafe("https://empty.example.test/hook")).rejects.toThrow(/resolve/);
    await expect(assertWebhookUrlSafe("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(assertWebhookUrlSafe("bukan-url")).rejects.toThrow(/tidak valid/);
  });

  it("kegagalan antrean: console.warn satu baris host+error, tanpa URL penuh/secret", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = getWebhookQueueStats();
    const fetchImpl = vi.fn(async () => resp(500));
    const ret = enqueueWebhookDelivery(
      "https://example.com/hook?token=rahasia-url",
      payload,
      { secret: "rahasia-secret", fetchImpl, delays: [0, 0], sleepFn: async () => {} },
    );
    expect(ret.queued).toBe(true);
    for (let i = 0; i < 50 && getWebhookQueueStats().failed === before.failed; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(getWebhookQueueStats().failed).toBeGreaterThan(before.failed);
    const lines = warn.mock.calls.map((c) => c.map(String).join(" "));
    const failure = lines.find((l) => l.includes("example.com"));
    expect(failure).toBeTruthy();
    expect(failure).not.toContain("\n");
    expect(failure).not.toContain("rahasia-url");
    expect(failure).not.toContain("rahasia-secret");
    expect(failure).not.toContain("/hook");
  });
});

describe("transport 1b: opsi aditif default = perilaku 1a", () => {
  it("default: 302 POST -> GET tanpa body (perilaku 1a utuh)", async () => {
    const transport = vi.fn(async (u) => (u.endsWith("/a")
      ? resp(302, { location: "/b" })
      : resp(200)));
    const res = await fetchConfiguredTransport(
      "https://example.com/a",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      { transport, requirePublicInitial: true, pinPublicHops: true },
    );
    expect(res.status).toBe(200);
    expect(transport.mock.calls[1][1].method).toBe("GET");
    expect(transport.mock.calls[1][1].body).toBeUndefined();
  });

  it("default credentialStripScope=origin: upgrade same-host mencabut authorization", async () => {
    const transport = vi.fn(async (u) => (u.startsWith("http://")
      ? resp(302, { location: "https://example.com/a" })
      : resp(200)));
    await fetchConfiguredTransport(
      "http://example.com/a",
      { method: "GET", headers: { authorization: "Bearer x" } },
      { transport, requirePublicInitial: true, pinPublicHops: true },
    );
    expect(transport.mock.calls[1][1].headers.get("authorization")).toBeNull();
  });

  it("credentialStripScope=host: trailing dot + beda case hostname sama = tidak dicabut", async () => {
    let calls = 0;
    const transport = vi.fn(async () => (++calls === 1
      ? resp(302, { location: "https://example.com./b" })
      : resp(200)));
    await fetchConfiguredTransport(
      "https://EXAMPLE.com/a",
      { method: "GET", headers: { authorization: "Bearer x" } },
      { transport, requirePublicInitial: true, pinPublicHops: true, credentialStripScope: "host" },
    );
    expect(transport.mock.calls[1][1].headers.get("authorization")).toBe("Bearer x");
  });
});
