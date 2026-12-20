import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "node:http";
import https from "node:https";

// Batch SSRF pinning 1a: jalur fetchPublic/fetchConfigured harus resolve
// SEKALI per hop, validasi SEMUA IP, lalu connect ke IP terpin itu juga
// (undici Agent connect.lookup) — bukan cek DNS lalu fetch resolve ulang
// (TOCTOU DNS rebinding). Fail-open resolve kosong/error/malformed ditutup.

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));
// Resolver (Google-DNS MITM bypass di proxyFetch) dibuat deterministik gagal:
// cabang MITM yang terpicu terlihat dari console.warn resolveRealIP, tanpa
// jaringan sungguhan. Jalur terpin tidak boleh masuk cabang itu sama sekali.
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
  assertPublicUrlResolved,
  assertPublicHostResolved,
  fetchPublic,
  fetchConfigured,
  createPinnedDispatcher,
} = await import("../../src/shared/utils/ssrfGuard.js");

const PUB = [{ address: "93.184.216.34", family: 4 }];
const originalFetch = globalThis.fetch;
beforeEach(() => { lookupMock.mockReset(); });
afterEach(() => { globalThis.fetch = originalFetch; vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("pinning 1a: rebind TOCTOU", () => {
  it("resolve sekali per hop dan fetch memakai dispatcher terpin (DNS berubah sesudah cek tidak dipakai)", async () => {
    // Resolver jahat: panggilan pertama publik, berikutnya privat.
    lookupMock
      .mockResolvedValueOnce(PUB)
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const res = await fetchPublic("https://rebind.example.test/x");
    expect(res.status).toBe(200);
    expect(lookupMock).toHaveBeenCalledTimes(1);
    const init = globalThis.fetch.mock.calls[0][1];
    expect(init.dispatcher).toBeTruthy();
    expect(globalThis.fetch.mock.calls[0][0]).toBe("https://rebind.example.test/x");
  });

  it("campuran publik+privat ditolak sebelum fetch", async () => {
    lookupMock.mockResolvedValue([...PUB, { address: "10.0.0.5", family: 4 }]);
    globalThis.fetch = vi.fn();
    await expect(fetchPublic("https://mixed.example.test/")).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("campuran IPv4 publik + IPv6 privat ditolak", async () => {
    lookupMock.mockResolvedValue([...PUB, { address: "fd00::1", family: 6 }]);
    globalThis.fetch = vi.fn();
    await expect(fetchPublic("https://mixed6.example.test/")).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("pinning 1a: fail-open ditutup", () => {
  it("resolve kosong = tolak (fetchPublic + assert default)", async () => {
    lookupMock.mockResolvedValue([]);
    globalThis.fetch = vi.fn();
    await expect(fetchPublic("https://empty.example.test/")).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await expect(assertPublicUrlResolved("https://empty.example.test/")).rejects.toThrow(/Blocked URL/);
    await expect(assertPublicHostResolved("http://empty.example.test:8080")).rejects.toThrow(/Blocked URL/);
  });

  it("resolve error = tolak (fetchPublic + assert default, bukan cuma strictDns)", async () => {
    lookupMock.mockRejectedValue(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }));
    globalThis.fetch = vi.fn();
    await expect(fetchPublic("https://nope.example.test/")).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await expect(assertPublicUrlResolved("https://nope.example.test/")).rejects.toThrow(/Blocked URL/);
    await expect(assertPublicHostResolved("http://nope.example.test:8080")).rejects.toThrow(/Blocked URL/);
  });

  it("alamat hasil resolve malformed = tolak, bukan lolos classifier", async () => {
    lookupMock.mockResolvedValue([{ address: "bukan-ip", family: 4 }]);
    await expect(assertPublicUrlResolved("https://bogus.example.test/")).rejects.toThrow(/Blocked URL/);
    lookupMock.mockResolvedValue([{ address: "bukan-ipv6", family: 6 }]);
    await expect(assertPublicUrlResolved("https://bogus6.example.test/")).rejects.toThrow(/Blocked URL/);
  });
});

describe("pinning 1a: IP literal", () => {
  it("literal privat/metadata ditolak tanpa DNS dan tanpa fetch", async () => {
    globalThis.fetch = vi.fn();
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://[fd00::1]/"]) {
      await expect(fetchPublic(url), url).rejects.toThrow(/Blocked URL/);
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("literal publik IPv4/IPv6 tetap jalan, terpin, tanpa DNS", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    await fetchPublic("http://93.184.216.34/x");
    await fetchPublic("http://[2606:4700:4700::1111]/x");
    expect(lookupMock).not.toHaveBeenCalled();
    expect(globalThis.fetch.mock.calls[0][1].dispatcher).toBeTruthy();
    expect(globalThis.fetch.mock.calls[1][1].dispatcher).toBeTruthy();
  });
});

describe("pinning 1a: redirect per hop", () => {
  it("tiap hop resolve+pin ulang (dispatcher beda per hop)", async () => {
    lookupMock.mockResolvedValue(PUB);
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "https://hop2.example.test/" } }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const res = await fetchPublic("https://hop1.example.test/");
    expect(res.status).toBe(200);
    expect(lookupMock).toHaveBeenCalledTimes(2);
    const d1 = globalThis.fetch.mock.calls[0][1].dispatcher;
    const d2 = globalThis.fetch.mock.calls[1][1].dispatcher;
    expect(d1).toBeTruthy();
    expect(d2).toBeTruthy();
    expect(d2).not.toBe(d1);
  });

  it("redirect ke hostname yang resolve privat ditolak sebelum hop kedua", async () => {
    lookupMock.mockImplementation(async (host) =>
      host === "evil.example.test" ? [{ address: "192.168.1.1", family: 4 }] : PUB);
    globalThis.fetch = vi.fn(async () => new Response(null, {
      status: 302, headers: { Location: "https://evil.example.test/" },
    }));
    await expect(fetchPublic("https://public.example.test/")).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("pinning 1a: dispatcher pemanggil tidak ditimpa diam-diam", () => {
  it("fetchPublic dengan dispatcher sendiri ditolak eksplisit (pin tidak bisa komposisi)", async () => {
    globalThis.fetch = vi.fn();
    await expect(fetchPublic("https://api.example.test/", { dispatcher: {} }))
      .rejects.toThrow(/dispatcher/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("pinning 1a: semantik fetchConfigured dipertahankan", () => {
  it("baseUrl lokal/privat terkonfigurasi (Ollama localhost) tetap jalan tanpa pin/DNS", async () => {
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const res = await fetchConfigured("http://127.0.0.1:11434/api/tags");
    expect(res.status).toBe(200);
    expect(lookupMock).not.toHaveBeenCalled();
    expect(globalThis.fetch.mock.calls[0][1].dispatcher).toBeFalsy();
  });

  it("redirect fetchConfigured beda origin ke publik terpin; ke privat ditolak", async () => {
    lookupMock.mockResolvedValue(PUB);
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "https://cdn.example.test/x" } }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const res = await fetchConfigured("http://127.0.0.1:11434/start");
    expect(res.status).toBe(200);
    expect(globalThis.fetch.mock.calls[1][1].dispatcher).toBeTruthy();

    globalThis.fetch = vi.fn(async () => new Response(null, {
      status: 302, headers: { Location: "http://169.254.169.254/latest/meta-data/" },
    }));
    await expect(fetchConfigured("https://api.example.test/start")).rejects.toThrow(/Blocked URL/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

// Dispatcher terpin melawan server lokal sungguhan: IP tujuan dari pin,
// tapi Host header + SNI/TLS servername tetap hostname asli URL.
describe("pinning 1a: dispatcher sungguhan (Host + SNI asli)", () => {
  it("connect ke IP terpin, Host header hostname asli", async () => {
    const srv = http.createServer((req, res) => res.end(req.headers.host));
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const dispatcher = createPinnedDispatcher([{ address: "127.0.0.1", family: 4 }]);
      const res = await originalFetch(`http://rebind.example.test:${srv.address().port}/x`, { dispatcher });
      expect(await res.text()).toBe(`rebind.example.test:${srv.address().port}`);
      await dispatcher.close();
    } finally { srv.close(); }
  });

  it("TLS SNI = hostname asli, bukan IP terpin", async () => {
    let sni = null;
    const srv = https.createServer({ cert: `-----BEGIN CERTIFICATE-----
MIIDPTCCAiWgAwIBAgIUTyAlC6x0FGuQTiIy6MS2Di45vkUwDQYJKoZIhvcNAQEL
BQAwHjEcMBoGA1UEAwwTcmViaW5kLmV4YW1wbGUudGVzdDAeFw0yNjEyMTkyMzQ5
MTNaFw0zNjEyMTYyMzQ5MTNaMB4xHDAaBgNVBAMME3JlYmluZC5leGFtcGxlLnRl
c3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCy+Dq8OwyGMZtTETu1
sOWOx4fDprgVgqZsNMoWmQOn8PZAucP8Q3FKdgBW/d/FRB+dy1o+nCfxUIT08skk
dUsvQ+TbppTDxSee41fFCUekqA8yCv5Fqresz45d5yCtbCCk7lV+tYK5F12pzTKL
29ISPMUPd8MaYRsvaxGdKdDONW74/51BDnQCSJPxEfX43vCRR39ZINC6n9r7CxT1
UN5BHyePxcN8I7PksoThvXK0DYOev/6HhOcWx/ECJGMT2RumYmQgwmwkuuf9GhOj
JpCAOQSAOlI00lo1Z3yjRJr3JNTyVG41CHORk0qaFNi1cEeRyHEcbTCRlUBLZ7tt
+6/5AgMBAAGjczBxMB0GA1UdDgQWBBQFB9PBgr0gM/fcz3xYcl8Mwet/yTAfBgNV
HSMEGDAWgBQFB9PBgr0gM/fcz3xYcl8Mwet/yTAPBgNVHRMBAf8EBTADAQH/MB4G
A1UdEQQXMBWCE3JlYmluZC5leGFtcGxlLnRlc3QwDQYJKoZIhvcNAQELBQADggEB
AIq33VHQiM47TVvblwsh/HhgMw5C2vahFsYf7bY81mh3dOAEzi0Nt80Sc5eiEOBl
cHXVMmLrnRNAUlbFZJx3Bpye6S3g2l94KH5+sKoYzIhNBjHrI+H97xAJBIg3VEzZ
xYPRMk+N87Xn+muFAwSfUnNswnS8yKBYtPPX2myBz8ONP0tgfm/CaMKlcmm9v9Z2
o1F9XDQyriMtwGM0E+1P1bU2mKArK8sJZGoXS64OvAxs8oqtyvd5j9UKVO0fdT0g
06ay68hxesgjhw+f8P4/549uT/zfpa9H32hoB8XZVfH92EhBvuL2KKz/TcnREuxm
9M3LKuTusMbDnMmbuyZ3/ow=
-----END CERTIFICATE-----
`, key: `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCy+Dq8OwyGMZtT
ETu1sOWOx4fDprgVgqZsNMoWmQOn8PZAucP8Q3FKdgBW/d/FRB+dy1o+nCfxUIT0
8skkdUsvQ+TbppTDxSee41fFCUekqA8yCv5Fqresz45d5yCtbCCk7lV+tYK5F12p
zTKL29ISPMUPd8MaYRsvaxGdKdDONW74/51BDnQCSJPxEfX43vCRR39ZINC6n9r7
CxT1UN5BHyePxcN8I7PksoThvXK0DYOev/6HhOcWx/ECJGMT2RumYmQgwmwkuuf9
GhOjJpCAOQSAOlI00lo1Z3yjRJr3JNTyVG41CHORk0qaFNi1cEeRyHEcbTCRlUBL
Z7tt+6/5AgMBAAECggEASaSySpVDvI56Gy7aspN1ipCZUY1vb06BG8KHK9BP/FG/
ivfF6S55VkoDLsitxTcYiW5NlrjcCMT4yPCEiy+Gvg7ChA3iZkJg4NUs3yPH6r3K
7u0uH0214fLQYtyCCkqVjjiSTp7zCSXPwVjyBTHxmdaOwiQmUNsHfDYjG9hCly8e
O/QQXrgO9iRbsmTpeUqPNNSEE7TOwt/EKxh49UCC6ddeVrAjiSIbro9+CACpawxm
I2P/owVlB7Oxl5boJ2RqgOJcchS5nYIZI9GjcLAc6UbUFWCWcFOWMjv/1dX5dUJ2
D2fu/TtMcUX358cjt+Kcw0cObwrR1Sycq7mkk4PNrwKBgQDgmeLoh0/l/CDk/nOQ
VysO/0ufw4XYy72JgbZbK8w2n8CUqhQ9rUWk7PAhWnsuroR3YelFZ8XEHAttjCNP
wA9IxskXV0bGs9A5aTbkvGvQJbcpiGmNlNb/ExrZcuMkO7nHy/eOKQgGnPpsfYGl
skw76DXK95Vj6h8v/VmEs86QywKBgQDL/UQR6i2HqDqpRy9uT5zHuNwnWUKQ60uk
RIVEZ73UOrvy+DzxYkWdFaQvrGN2kcG/RqEgPFzZ8KmLPNom+sIrLuAZhDKHru/G
Av/Q7FM3TjPA9wpKxleraF/Is6e7dWKPyataowCrt5ZJ4dxmLI9aG6t5xyLVItiF
VvsKPLu9ywKBgEVMleuDHI7sjUW6kPOfQaTd9npz/I9YxcFwqVBWIitUfTohhB9H
oC50AN95qHpN1Id1SWFl1Gpe8NO7IoYPz2d4FkHCZw8WGhAsu4g17toJWQtSkKbj
nraTMXyYaycZ2oegEmDlnhlURBxHWUJD0ivFyRs36vsqGLdY507/n6OjAoGAHL3Y
o3WNaLnJWiSPiElrW7CuRFUNTgH5LHIDHPpJAugrpzZWz+P6zwFHmvf9I62x0NOQ
zEv1ATgpi1bNngRi61a1eKLpw7hgTFQL21IQ/4/jNuMX7iU4IQyZwlud3InTk1Lk
8+ZXp9o8MLjEJxlMMXQImyX1wHYib9crk+uuwDUCgYEAlwHRkMYaXoFClMTgVdmg
mwiNOSE6uhXnqB4Ipa6z8aVL16kcm+5RcyQngC2+p1CThzKEJ3Mq9yV5ggP1hKoR
Bb4tOV7SKDEFpqFf04JHYEmqvmY6Z2F9FiogyHl7X9QRMCZjjyJ46BbXZp7IxcCx
ua81NfQMJ22GVpLuNa/OPMo=
-----END PRIVATE KEY-----
` }, (req, res) => res.end("tls-ok"));
    srv.on("secureConnection", (socket) => { sni = socket.servername; });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const dispatcher = createPinnedDispatcher(
        [{ address: "127.0.0.1", family: 4 }],
        { connect: { rejectUnauthorized: false } },
      );
      const res = await originalFetch(`https://rebind.example.test:${srv.address().port}/x`, { dispatcher });
      expect(await res.text()).toBe("tls-ok");
      expect(sni).toBe("rebind.example.test");
      await dispatcher.close();
    } finally { srv.close(); }
  });
});

// ─── Fix REVISE reviewer 20 Des 2026: 3 P2 + P3 murah ──────────────────────
// P2-1 env proxy tidak boleh dilewati diam-diam hop terpin (egress direct +
// IP asli terekspos); P2-2 cabang MITM proxyFetch tidak boleh mengabaikan
// pin / menerima host jahat substring; P2-3 leak dispatcher+body saat
// Location malformed / too-many-redirects. P3: directFetch /
// allowInsecureTlsRetry ditolak di jalur terpin seperti dispatcher.

function stubEnvProxy() {
  vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:9");
  vi.stubEnv("http_proxy", "");
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
  vi.stubEnv("https_proxy", "");
  vi.stubEnv("ALL_PROXY", "");
  vi.stubEnv("all_proxy", "");
  vi.stubEnv("NO_PROXY", "");
  vi.stubEnv("no_proxy", "");
}

describe("REVISE P2-1: env proxy aktif di hop terpin = tolak eksplisit", () => {
  it("fetchPublic + HTTP_PROXY aktif ditolak sebelum fetch (bukan 200 direct)", async () => {
    stubEnvProxy();
    lookupMock.mockResolvedValue(PUB);
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    await expect(fetchPublic("http://public.example.test/x")).rejects.toThrow(/env proxy/i);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("NO_PROXY cocok host target: env proxy tidak aktif, pin jalan seperti biasa", async () => {
    stubEnvProxy();
    vi.stubEnv("NO_PROXY", "public.example.test");
    lookupMock.mockResolvedValue(PUB);
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const res = await fetchPublic("http://public.example.test/x");
    expect(res.status).toBe(200);
    expect(globalThis.fetch.mock.calls[0][1].dispatcher).toBeTruthy();
  });

  it("fetchConfigured lokal tak berubah: env proxy aktif tetap diteruskan ke transport, tanpa pin", async () => {
    stubEnvProxy();
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const res = await fetchConfigured("http://127.0.0.1:11434/api/tags");
    expect(res.status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][1].dispatcher).toBeFalsy();
  });

  it("redirect fetchConfigured ke hop publik terpin + env proxy aktif ditolak, body di-cancel", async () => {
    stubEnvProxy();
    lookupMock.mockResolvedValue(PUB);
    const cancel = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      status: 302,
      headers: new Headers({ Location: "http://cdn.example.test/x" }),
      body: { cancel },
    }));
    await expect(fetchConfigured("http://127.0.0.1:11434/start")).rejects.toThrow(/env proxy/i);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("proxyFetch: dispatcher eksplisit + env proxy aktif ditolak, raw fetch tidak dipanggil", async () => {
    stubEnvProxy();
    const { proxyAwareFetch, setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");
    const raw = vi.fn(async () => new Response("ok", { status: 200 }));
    setRawFetchForTests(raw);
    try {
      await expect(proxyAwareFetch("http://public.example.test/", { dispatcher: {}, redirect: "manual" }))
        .rejects.toThrow(/proxy/i);
      expect(raw).not.toHaveBeenCalled();
    } finally { setRawFetchForTests(null); }
  });

  it("proxyFetch non-pin tak berubah: tanpa dispatcher env proxy tetap dipakai", async () => {
    stubEnvProxy();
    const { proxyAwareFetch, setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");
    const raw = vi.fn(async () => new Response("ok", { status: 200 }));
    setRawFetchForTests(raw);
    try {
      const res = await proxyAwareFetch("http://public.example.test/", { redirect: "manual" });
      expect(res.status).toBe(200);
      expect(raw).toHaveBeenCalledTimes(1);
      expect(raw.mock.calls[0][1].dispatcher).toBeTruthy(); // ProxyAgent env
    } finally { setRawFetchForTests(null); }
  });
});

describe("REVISE P2-2: cabang MITM proxyFetch menghormati pin + host persis", () => {
  async function withProxyFetch(fn) {
    const mod = await import("../../open-sse/utils/proxyFetch.js");
    const raw = vi.fn(async () => new Response("ok", { status: 200 }));
    mod.setRawFetchForTests(raw);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try { await fn(mod.proxyAwareFetch, raw, warn); }
    finally { mod.setRawFetchForTests(null); }
  }
  const mitmWarned = (warn) => warn.mock.calls.some((c) => String(c[0]).includes("MITM") || String(c[0]).includes("DNS resolve failed"));

  it("host jahat cloudcode-pa.googleapis.com.evil.test tidak masuk cabang MITM", async () => {
    await withProxyFetch(async (proxyAwareFetch, raw, warn) => {
      const res = await proxyAwareFetch("https://cloudcode-pa.googleapis.com.evil.test/x", { redirect: "manual" });
      expect(res.status).toBe(200);
      expect(raw).toHaveBeenCalledTimes(1);
      expect(mitmWarned(warn)).toBe(false);
    });
  });

  it("host MITM sah + dispatcher terpin: cabang MITM dilewati, dispatcher dipertahankan", async () => {
    await withProxyFetch(async (proxyAwareFetch, raw, warn) => {
      const dispatcher = { pinned: true };
      const res = await proxyAwareFetch("https://cloudcode-pa.googleapis.com/x", { dispatcher, redirect: "manual" });
      expect(res.status).toBe(200);
      expect(raw).toHaveBeenCalledTimes(1);
      expect(raw.mock.calls[0][1].dispatcher).toBe(dispatcher);
      expect(mitmWarned(warn)).toBe(false);
    });
  });

  it("host MITM sah tanpa dispatcher tetap masuk cabang MITM (perilaku lama)", async () => {
    await withProxyFetch(async (proxyAwareFetch, raw, warn) => {
      const res = await proxyAwareFetch("https://cloudcode-pa.googleapis.com/x", { redirect: "manual" });
      expect(res.status).toBe(200);
      expect(mitmWarned(warn)).toBe(true); // resolveRealIP dicoba, gagal mock, fallback raw
      expect(raw).toHaveBeenCalledTimes(1);
    });
  });
});

describe("REVISE P2-3: leak dispatcher+body jalur error redirect", () => {
  it("Location malformed: dispatcher di-close dan body di-cancel", async () => {
    lookupMock.mockResolvedValue(PUB);
    const cancel = vi.fn(async () => {});
    let closeSpy;
    globalThis.fetch = vi.fn(async (_url, init) => {
      // Ganti close dengan fake: undici Agent.close memanggil this.close
      // lagi internal (dispatcher-base), hitungan spy jadi 2 per close logis.
      closeSpy = vi.fn(async () => {});
      init.dispatcher.close = closeSpy;
      return { status: 302, headers: new Headers({ Location: "http://[::1" }), body: { cancel } };
    });
    await expect(fetchPublic("https://public.example.test/")).rejects.toThrow();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("too-many-redirects: body hop terakhir di-cancel, semua dispatcher di-close", async () => {
    lookupMock.mockResolvedValue(PUB);
    const cancels = [];
    const closes = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      const close = vi.fn(async () => {});
      init.dispatcher.close = close;
      closes.push(close);
      const cancel = vi.fn(async () => {});
      cancels.push(cancel);
      return { status: 302, headers: new Headers({ Location: "https://loop.example.test/" }), body: { cancel } };
    });
    await expect(fetchPublic("https://loop.example.test/")).rejects.toThrow(/too many redirects/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(6); // hop 0..5, maxRedirects=5
    for (const cancel of cancels) expect(cancel).toHaveBeenCalledTimes(1);
    for (const close of closes) expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("REVISE P3: directFetch/allowInsecureTlsRetry ditolak jalur terpin", () => {
  it("fetchPublic + init.directFetch ditolak eksplisit, tidak ada yang dipanggil", async () => {
    lookupMock.mockResolvedValue(PUB);
    const directFetch = vi.fn(async () => new Response("ok", { status: 200 }));
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    await expect(fetchPublic("https://public.example.test/", { directFetch })).rejects.toThrow(/directFetch/);
    expect(directFetch).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fetchPublic + init.allowInsecureTlsRetry ditolak eksplisit", async () => {
    lookupMock.mockResolvedValue(PUB);
    globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    await expect(fetchPublic("https://public.example.test/", { allowInsecureTlsRetry: true }))
      .rejects.toThrow(/allowInsecureTlsRetry/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("proxyFetch: dispatcher terpin tidak diganti directFetch / insecure-retry env", async () => {
    vi.stubEnv("ALLOW_INSECURE_TLS_RETRY", "1");
    const { proxyAwareFetch, setRawFetchForTests } = await import("../../open-sse/utils/proxyFetch.js");
    const dispatcher = { pinned: true };
    const directFetch = vi.fn(async () => new Response("direct", { status: 200 }));
    const raw = vi.fn(async () => new Response("ok", { status: 200 }));
    setRawFetchForTests(raw);
    try {
      const res = await proxyAwareFetch("https://public.example.test/", { dispatcher, directFetch, redirect: "manual" });
      expect(res.status).toBe(200);
      expect(directFetch).not.toHaveBeenCalled();
      expect(raw.mock.calls[0][1].dispatcher).toBe(dispatcher);
      // Error sertifikat TLS: retry insecure akan menukar dispatcher terpin
      // dengan agent tanpa pin — harus throw apa adanya, raw cukup sekali.
      const certErr = Object.assign(new Error("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } });
      raw.mockReset().mockRejectedValue(certErr);
      await expect(proxyAwareFetch("https://public.example.test/", { dispatcher, redirect: "manual" }))
        .rejects.toThrow(/fetch failed/);
      expect(raw).toHaveBeenCalledTimes(1);
    } finally { setRawFetchForTests(null); }
  });
});
