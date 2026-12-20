// Fase D (item 36) — unit test webhook: SSRF guard, HMAC, retry, payload.
// Batch 1b: seam lookup inject dihapus; DNS di-mock di node:dns (jalur
// guard bersama resolvePublicUrlAddresses), env proxy dibersihkan.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
class FailingResolver {
  setServers() {}
  resolve4(_host, cb) { cb(new Error("ENOTFOUND mock")); }
}
vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock }, Resolver: FailingResolver },
  promises: { lookup: lookupMock },
  Resolver: FailingResolver,
}));
vi.mock("dns", () => ({
  default: { promises: { lookup: lookupMock }, Resolver: FailingResolver },
  promises: { lookup: lookupMock },
  Resolver: FailingResolver,
}));

const {
  isPrivateIp,
  assertWebhookUrlSafe,
  signWebhookPayload,
  verifyWebhookSignature,
  deliverWebhookOnce,
  deliverWebhookWithRetry,
  enqueueWebhookDelivery,
  getWebhookQueueStats,
  WEBHOOK_MAX_ATTEMPTS,
} = await import("../../src/lib/yur/webhookDispatch.js");
const { buildWebhookEvent, isEventSubscribed, WEBHOOK_EVENTS } = await import("../../src/lib/yur/webhookBus.js");

// DNS tiruan lewat mock node:dns: example.com -> publik, internal.lan -> privat, dll.
function setDns(map) {
  lookupMock.mockImplementation(async (hostname) => {
    const ips = map[hostname];
    if (!ips) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return ips.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  });
}
const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
const savedEnv = {};
for (const name of PROXY_VARS) savedEnv[name] = process.env[name];
beforeEach(() => {
  for (const name of PROXY_VARS) delete process.env[name];
  lookupMock.mockReset();
  setDns({ "example.com": ["93.184.216.34"] });
});
afterEach(() => {
  for (const name of PROXY_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

describe("isPrivateIp", () => {
  it("menolak RFC1918 / loopback / link-local / CGNAT / multicast", () => {
    for (const ip of ["10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "::1", "::", "fe80::1", "fc00::1", "fd00::5", "ff02::1", "::ffff:10.1.2.3"]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
  it("menerima IP publik", () => {
    for (const ip of ["8.8.8.8", "93.184.216.34", "1.1.1.1", "2001:4860:4860::8888", "::ffff:8.8.8.8"]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });
});

describe("assertWebhookUrlSafe (SSRF guard)", () => {
  beforeEach(() => setDns({
    "example.com": ["93.184.216.34"],
    "internal.lan": ["10.0.0.9"],
    "mixed.example": ["93.184.216.34", "192.168.0.5"],
    "v6.example": ["2001:4860:4860::8888"],
  }));

  it("menolak URL literal privat", async () => {
    for (const u of ["http://127.0.0.1:8080/hook", "http://10.1.2.3/hook", "https://192.168.0.1/x", "http://169.254.169.254/latest/meta-data/", "http://[::1]/hook", "http://[fe80::1]/hook"]) {
      await expect(assertWebhookUrlSafe(u)).rejects.toThrow();
    }
  });
  it("menolak hostname yang resolve ke privat (termasuk campuran)", async () => {
    await expect(assertWebhookUrlSafe("https://internal.lan/hook")).rejects.toThrow(/privat/);
    await expect(assertWebhookUrlSafe("https://mixed.example/hook")).rejects.toThrow(/privat/);
  });
  it("menolak hostname yang tidak bisa di-resolve (fail-closed)", async () => {
    await expect(assertWebhookUrlSafe("https://tidak-ada.example/hook")).rejects.toThrow(/resolve/);
  });
  it("menolak skema non-http(s)", async () => {
    await expect(assertWebhookUrlSafe("file:///etc/passwd")).rejects.toThrow(/http/);
    await expect(assertWebhookUrlSafe("gopher://example.com/x")).rejects.toThrow(/http/);
  });
  it("menerima URL publik (literal + hostname)", async () => {
    await expect(assertWebhookUrlSafe("https://93.184.216.34/hook")).resolves.toBeInstanceOf(URL);
    await expect(assertWebhookUrlSafe("https://example.com/hook")).resolves.toBeInstanceOf(URL);
    await expect(assertWebhookUrlSafe("https://v6.example/hook")).resolves.toBeInstanceOf(URL);
  });
});

describe("HMAC", () => {
  const secret = "rahasia-uji-123";
  const ts = "1700000000";
  const body = JSON.stringify({ event: "webhook.test" });

  it("tanda tangan benar lolos", () => {
    const sig = `sha256=${signWebhookPayload(secret, ts, body)}`;
    expect(verifyWebhookSignature(secret, ts, body, sig, { now: 1700000000 * 1000 })).toBe(true);
  });
  it("secret salah ditolak", () => {
    const sig = `sha256=${signWebhookPayload("salah", ts, body)}`;
    expect(verifyWebhookSignature(secret, ts, body, sig, { now: 1700000000 * 1000 })).toBe(false);
  });
  it("body diubah ditolak", () => {
    const sig = `sha256=${signWebhookPayload(secret, ts, body)}`;
    expect(verifyWebhookSignature(secret, ts, body + "x", sig, { now: 1700000000 * 1000 })).toBe(false);
  });
  it("timestamp basi (>5 menit) ditolak", () => {
    const sig = `sha256=${signWebhookPayload(secret, ts, body)}`;
    expect(verifyWebhookSignature(secret, ts, body, sig, { now: (1700000000 + 301) * 1000 })).toBe(false);
    expect(verifyWebhookSignature(secret, ts, body, sig, { now: (1700000000 - 301) * 1000 })).toBe(false);
  });
});

describe("deliverWebhookOnce / retry", () => {
  const payload = { event: "webhook.test" };

  it("sukses 2xx tanpa retry; header HMAC + timestamp terkirim", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200 }));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { secret: "s", fetchImpl });
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const headers = fetchImpl.mock.calls[0][1].headers;
    expect(headers.get("x-yurrouter-signature")).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(headers.get("x-yurrouter-timestamp")).toMatch(/^\d+$/);
    // secret TIDAK PERNAH muncul di header/body
    expect(JSON.stringify([...headers.entries()]) + fetchImpl.mock.calls[0][1].body).not.toContain("rahasia");
  });
  it("URL privat ditolak TANPA fetch keluar", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200 }));
    const res = await deliverWebhookOnce("http://127.0.0.1/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("fetch memakai redirect manual, bukan follow buta (H1)", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200 }));
    await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(fetchImpl.mock.calls[0][1].redirect).toBe("manual");
  });
  it("redirect ke URL privat ditolak TANPA fetch ke target privat (H1)", async () => {
    const fetchImpl = vi.fn(async (u) => {
      if (u === "https://example.com/hook") {
        return { status: 302, headers: new Headers({ location: "https://127.0.0.1/hook" }) }; // https: downgrade dicek duluan, ini murni privat
      }
      return { status: 200 };
    });
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/privat/);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // hanya URL awal yang di-fetch
  });
  it("redirect ke URL publik (relatif) diikuti, lalu sukses (H1)", async () => {
    const fetchImpl = vi.fn(async (u) => {
      if (u === "https://example.com/hook") {
        return { status: 301, headers: new Headers({ location: "/final" }) };
      }
      return { status: 200 };
    });
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl });
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][0]).toBe("https://example.com/final");
    expect(fetchImpl.mock.calls[1][1].redirect).toBe("manual");
  });
  it("redirect berantai tanpa henti berhenti di batas maks (H1)", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 302, headers: new Headers({ location: "https://example.com/hook" }) }));
    const res = await deliverWebhookOnce("https://example.com/hook", payload, { fetchImpl, maxRedirects: 2 });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/terlalu banyak redirect/);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // 1 awal + 2 redirect
  });
  it("retry berbatas: gagal 3x lalu berhenti (tepat 3 percobaan)", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 500 }));
    const res = await deliverWebhookWithRetry("https://example.com/hook", payload, {
      fetchImpl, delays: [0, 0], sleepFn: async () => {},
    });
    expect(res.ok).toBe(false);
    expect(res.attempts).toBe(WEBHOOK_MAX_ATTEMPTS);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
  it("sukses di percobaan ke-2 -> berhenti (2 percobaan)", async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => ({ status: ++n === 2 ? 200 : 500 }));
    const res = await deliverWebhookWithRetry("https://example.com/hook", payload, {
      fetchImpl, delays: [0, 0], sleepFn: async () => {},
    });
    expect(res.ok).toBe(true);
    expect(res.attempts).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("payload >64 KiB ditolak tanpa fetch", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200 }));
    const big = { event: "x", pad: "a".repeat(70 * 1024) };
    const res = await deliverWebhookOnce("https://example.com/hook", big, { fetchImpl });
    expect(res.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("enqueueWebhookDelivery (fire-and-forget)", () => {
  it("enqueue kembali langsung tanpa menunggu fetch", async () => {
    let resolveFetch;
    const fetchImpl = vi.fn(() => new Promise((r) => { resolveFetch = () => r({ status: 200 }); }));
    const before = getWebhookQueueStats();
    const ret = enqueueWebhookDelivery("https://example.com/hook", { event: "webhook.test" }, { fetchImpl, delays: [0, 0] });
    expect(ret.queued).toBe(true);
    await new Promise((r) => setTimeout(r, 10)); // worker jalan async (DNS lookup dulu)
    expect(fetchImpl).toHaveBeenCalledTimes(1); // worker mulai tanpa await dari pemanggil
    resolveFetch();
    await new Promise((r) => setTimeout(r, 50));
    expect(getWebhookQueueStats().delivered).toBeGreaterThan(before.delivered);
  });
});

describe("buildWebhookEvent (payload)", () => {
  it("payload event terbentuk benar dari notify()", () => {
    const p = buildWebhookEvent({
      event: "model.quota_exhausted",
      kind: "quota_exhausted",
      provider: "ag",
      model: "gemini-3",
      title: "Model kuota habis: ag/gemini-3",
      message: "Kuota ag/gemini-3 habis.",
      status: "active",
      dedupKey: "ag|gemini-3|quota_exhausted",
    });
    expect(p).toMatchObject({
      event: "model.quota_exhausted",
      kind: "quota_exhausted",
      provider: "ag",
      model: "gemini-3",
      status: "active",
      dedupKey: "ag|gemini-3|quota_exhausted",
    });
    expect(typeof p.timestamp).toBe("string");
    expect(p).toHaveProperty("title");
    expect(p).toHaveProperty("message");
  });
  it("semua event di WEBHOOK_EVENTS punya label & filter langganan jalan", () => {
    expect(WEBHOOK_EVENTS).toContain("model.dead");
    expect(WEBHOOK_EVENTS).toContain("combo.troubled");
    expect(WEBHOOK_EVENTS).toContain("webhook.test");
    expect(isEventSubscribed("model.dead", [])).toBe(true); // kosong = semua
    expect(isEventSubscribed("model.dead", ["model.recovered"])).toBe(false);
    expect(isEventSubscribed("model.recovered", ["model.recovered"])).toBe(true);
  });
});

describe("isPrivateIp IPv6 16-byte + kurung siku (audit D5)", () => {
  it("menolak bentuk expanded / mapped-hex / zone id yang lolos cek prefix lama", () => {
    for (const ip of [
      "0:0:0:0:0:0:0:1", // ::1 expanded
      "0:0:0:0:0:0:0:0", // :: expanded
      "::ffff:7f00:1", // 127.0.0.1 mapped hex
      "::ffff:a9fe:a9fe", // 169.254.169.254 mapped hex
      "0:0:0:0:0:ffff:0a00:0005", // 10.0.0.5 mapped expanded
      "fe90::1", "febf::1", // fe80::/10 di luar fe80 persis
      "fe80::1%eth0", // zone id
      "[::1]", "[fd00::5]", // kurung siku hostname URL
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
  it("menerima IPv6 publik termasuk kurung siku dan mapped publik", () => {
    for (const ip of ["2606:4700:4700::1111", "[2606:4700:4700::1111]", "::ffff:808:808", "2001:4860:4860:0:0:0:0:8888"]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });
  it("literal IPv6 publik di URL webhook tidak ditolak", async () => {
    await expect(assertWebhookUrlSafe("https://[2606:4700:4700::1111]/hook")).resolves.toBeInstanceOf(URL);
    await expect(assertWebhookUrlSafe("https://[::1]/hook")).rejects.toThrow(/privat/);
    await expect(assertWebhookUrlSafe("https://[::ffff:7f00:1]/hook")).rejects.toThrow(/privat/);
    expect(lookupMock).not.toHaveBeenCalled(); // literal IP tidak lewat DNS
  });
});
