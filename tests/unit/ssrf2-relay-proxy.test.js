// SSRF batch 2 relay/proxy: auth fail-closed, classifier final URL,
// sender fail-closed, masking, NO_PROXY bersama, header strip/cap,
// timeout/cap streaming, pin hop publik executor/test.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const SECRET = "a".repeat(48);
const tpl = await import("../../src/lib/network/relayTemplate.js").catch(() => ({}));
const shared = await import("../../open-sse/utils/proxyShared.js").catch(() => ({}));
const net = await import("../../src/lib/network/netlifyRelay.js");
const pf = await import("../../open-sse/utils/proxyFetch.js");
const guard = await import("../../src/shared/utils/ssrfGuard.js");
const pcr = await import("../../src/lib/providerConnectionResponse.js");

function instantiate(platform, code, fakeFetch) {
  if (platform === "netlify") {
    const exp = {};
    new Function("exports", "fetch", "Buffer", code)(exp, fakeFetch, Buffer);
    return async (req) => {
      const headers = {};
      req.headers.forEach((v, k) => { headers[k] = v; });
      const bodyText = req.method !== "GET" && req.method !== "HEAD" && req.body
        ? await new Response(req.body).text() : undefined;
      const out = await exp.handler({ headers, httpMethod: req.method, body: bodyText, isBase64Encoded: false });
      const h = new Headers(out.headers || {});
      for (const [k, vals] of Object.entries(out.multiValueHeaders || {})) vals.forEach((v) => h.append(k, v));
      return new Response(out.body ?? null, { status: out.statusCode, headers: h });
    };
  }
  if (platform === "deno") {
    let handler;
    new Function("Deno", "fetch", code)({ serve: (fn) => { handler = fn; } }, fakeFetch);
    return handler;
  }
  if (platform === "cloudflare") {
    const obj = new Function("fetch", code.replace("export default", "return"))(fakeFetch);
    return (req) => obj.fetch(req, {}, {});
  }
  // vercel
  const transformed = code
    .replace(/export const config[^;]*;/, "")
    .replace("export default async function handler", "return async function handler");
  return new Function("fetch", transformed)(fakeFetch);
}

function relayHandler(platform, secret, fakeFetch) {
  const code = tpl.buildRelayCode(platform).replaceAll("__RELAY_SECRET__", secret);
  return instantiate(platform, code, fakeFetch);
}
function req(headers = {}, init = {}) {
  return new Request("https://relay.example/", { method: "POST", body: "hi", ...init, headers });
}
const okFetch = (capture) => async (url, init) => {
  capture?.push({ url: String(url), init });
  return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
};
const authHeaders = (extra = {}) => ({
  "x-relay-secret": SECRET, "x-relay-target": "https://api.example.com", "x-relay-path": "/v1/chat", ...extra,
});

describe("relay template auth fail-closed (4 platform)", () => {
  it.each(["vercel", "cloudflare", "deno", "netlify"])("%s: secret placeholder/kosong/invalid -> 503 tanpa fetch, auth sebelum target", async (p) => {
    for (const bad of ["__RELAY_SECRET__", "", "xyz", "A".repeat(48), "a".repeat(47)]) {
      const calls = [];
      const h = relayHandler(p, bad, okFetch(calls));
      const res = await h(req({ "x-relay-secret": bad }));
      expect(res.status).toBe(503);
      expect(calls).toHaveLength(0);
    }
  });
  it.each(["vercel", "cloudflare", "deno", "netlify"])("%s: secret salah/hilang -> 401, benar -> forward", async (p) => {
    const calls = [];
    const h = relayHandler(p, SECRET, okFetch(calls));
    expect((await h(req(authHeaders({ "x-relay-secret": "b".repeat(48) })))).status).toBe(401);
    const noSecret = authHeaders(); delete noSecret["x-relay-secret"];
    expect((await h(req(noSecret))).status).toBe(401);
    expect(calls).toHaveLength(0);
    const res = await h(req(authHeaders()));
    expect(res.status).toBe(200);
    expect(calls[0].url).toBe("https://api.example.com/v1/chat");
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });
  it("subtle tak ada -> fail-closed 503 (bukan fallback !==)", async () => {
    const calls = [];
    const code = tpl.buildRelayCode("vercel").replaceAll("__RELAY_SECRET__", SECRET);
    const transformed = code.replace(/export const config[^;]*;/, "")
      .replace("export default async function handler", "return async function handler");
    const h = new Function("fetch", "crypto", transformed)(okFetch(calls), {});
    const res = await h(req(authHeaders()));
    expect(res.status).toBe(503);
    expect(calls).toHaveLength(0);
  });
});

describe("relay final URL classifier", () => {
  it.each([
    "http://127.0.0.1", "http://10.0.0.5", "http://172.16.0.1", "http://192.168.1.1",
    "http://169.254.169.254", "http://100.64.0.1", "http://198.18.0.1", "http://224.0.0.1",
    "http://240.0.0.1", "http://192.0.2.1", "http://0.0.0.0", "https://localhost",
    "https://localhost.", "https://foo.local", "https://foo.internal", "https://foo.localhost",
    "http://[::1]", "http://[fe80::1]", "http://[fe90::1]", "http://[fd00::1]", "http://[fc00::1]",
    "http://[::ffff:127.0.0.1]", "http://[::ffff:7f00:1]", "http://[64:ff9b::a9fe:a9fe]",
    "http://[2002:7f00:1::]", "http://[2001:db8::1]", "http://[ff02::1]",
    "ftp://api.example.com", "https://user:pass@api.example.com",
  ])("target %s diblokir tanpa fetch", async (target) => {
    const calls = [];
    const h = relayHandler("vercel", SECRET, okFetch(calls));
    const res = await h(req(authHeaders({ "x-relay-target": target })));
    expect([400, 403]).toContain(res.status);
    expect(calls).toHaveLength(0);
  });
  it("fc.example.com + publik lolos; relayPath tanpa / ditolak; userinfo final ditolak", async () => {
    const calls = [];
    const h = relayHandler("cloudflare", SECRET, okFetch(calls));
    expect((await h(req(authHeaders({ "x-relay-target": "https://fc.example.com" })))).status).toBe(200);
    expect((await h(req(authHeaders({ "x-relay-path": "v1/chat" })))).status).toBe(400);
    expect((await h(req(authHeaders({ "x-relay-path": "@evil.example/x" })))).status).toBe(400);
    expect(calls).toHaveLength(1);
  });
  it("netlify tidak lebih lemah: mapped v6 + multicast diblokir", async () => {
    const calls = [];
    const h = relayHandler("netlify", SECRET, okFetch(calls));
    for (const t of ["http://[::ffff:127.0.0.1]", "http://224.0.0.1", "https://foo.internal"]) {
      expect([400, 403]).toContain((await h(req(authHeaders({ "x-relay-target": t })))).status);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("relay header strip + cap + response", () => {
  it("strip hop-by-hop/nominasi/platform/forwarded, pertahankan kredensial provider", async () => {
    const calls = [];
    const h = relayHandler("vercel", SECRET, okFetch(calls));
    await h(req(authHeaders({
      connection: "x-hop-secret, keep-alive", "x-hop-secret": "1", "keep-alive": "timeout=5",
      "proxy-authorization": "Basic x", te: "trailers", trailer: "x", "transfer-encoding": "chunked",
      upgrade: "websocket", "content-length": "2", "accept-encoding": "gzip",
      forwarded: "for=1.2.3.4", "x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4", via: "proxy",
      "cf-connecting-ip": "1.2.3.4", "x-vercel-id": "x", "x-nf-request-id": "x",
      authorization: "Bearer provider", cookie: "s=1", "x-api-key": "k", "x-custom": "keep",
    })));
    const sent = new Headers(calls[0].init.headers);
    for (const n of ["connection", "x-hop-secret", "keep-alive", "proxy-authorization", "te", "trailer",
      "transfer-encoding", "upgrade", "content-length", "accept-encoding", "forwarded",
      "x-forwarded-for", "x-real-ip", "via", "cf-connecting-ip", "x-vercel-id", "x-nf-request-id",
      "x-relay-secret", "x-relay-target", "x-relay-path", "host"]) {
      expect(sent.get(n), n).toBeNull();
    }
    expect(sent.get("authorization")).toBe("Bearer provider");
    expect(sent.get("cookie")).toBe("s=1");
    expect(sent.get("x-api-key")).toBe("k");
    expect(sent.get("x-custom")).toBe("keep");
  });
  it(">128 header -> 431 tanpa fetch", async () => {
    const calls = [];
    const h = relayHandler("deno", SECRET, okFetch(calls));
    const headers = authHeaders();
    for (let i = 0; i < 140; i++) headers[`x-h-${i}`] = "v";
    expect((await h(req(headers))).status).toBe(431);
    expect(calls).toHaveLength(0);
  });
  it("response: strip hop-by-hop/content-length/content-encoding, set-cookie multi dipertahankan", async () => {
    const upstream = async () => new Response("ok", {
      status: 200,
      headers: [
        ["content-type", "text/plain"], ["content-length", "2"], ["content-encoding", "gzip"],
        ["connection", "x-resp-hop"], ["x-resp-hop", "1"], ["transfer-encoding", "chunked"],
        ["set-cookie", "a=1; Path=/"], ["set-cookie", "b=2; Path=/"],
      ],
    });
    const h = relayHandler("vercel", SECRET, upstream);
    const res = await h(req(authHeaders()));
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("x-resp-hop")).toBeNull();
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
  });
  it("response non-SSE content-length >100MiB -> cancel + 502", async () => {
    let cancelled = false;
    const upstream = async () => new Response(new ReadableStream({
      pull(c) { c.enqueue(new Uint8Array(8)); },
      cancel() { cancelled = true; },
    }), { status: 200, headers: { "content-type": "application/json", "content-length": String(101 * 1024 * 1024) } });
    const h = relayHandler("cloudflare", SECRET, upstream);
    const res = await h(req(authHeaders()));
    expect(res.status).toBe(502);
    expect(cancelled).toBe(true);
  });
  it("request content-length >64MiB -> 413 tanpa fetch", async () => {
    const calls = [];
    const h = relayHandler("vercel", SECRET, okFetch(calls));
    const res = await h(req(authHeaders({ "content-length": String(65 * 1024 * 1024) })));
    expect(res.status).toBe(413);
    expect(calls).toHaveLength(0);
  });
  it("netlify response >32MiB streaming -> 502 (bukan arrayBuffer utuh)", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0; let cancelled = false;
    const upstream = async () => new Response(new ReadableStream({
      pull(c) { if (sent >= 34) return c.close(); sent++; c.enqueue(chunk); },
      cancel() { cancelled = true; },
    }), { status: 200, headers: { "content-type": "application/json" } });
    const h = relayHandler("netlify", SECRET, upstream);
    const res = await h(req(authHeaders()));
    expect(res.status).toBe(502);
    expect(cancelled).toBe(true);
  });
});

describe("buildRelayFunctionZip + deploy assert", () => {
  it("throw bila secret bukan 48-hex, tanpa default kosong", () => {
    expect(() => net.buildRelayFunctionZip()).toThrow();
    expect(() => net.buildRelayFunctionZip("")).toThrow();
    expect(() => net.buildRelayFunctionZip("__RELAY_SECRET__")).toThrow();
    expect(net.buildRelayFunctionZip(SECRET).sha256).toHaveLength(64);
  });
  it("assertRelayDeployCode menolak placeholder tersisa", () => {
    expect(() => shared.assertRelayDeployCode("x __RELAY_SECRET__ y", SECRET)).toThrow();
    expect(() => shared.assertRelayDeployCode("clean", "bad")).toThrow();
    expect(shared.assertRelayDeployCode("clean", SECRET)).toBe("clean");
  });
});

describe("masking relay_secret satu helper", () => {
  it("semua kemunculan + nama ter-encode + userinfo", () => {
    const m = shared.maskRelaySecret;
    expect(m(`https://relay.example/?relay_secret=${SECRET}&relay_secret=second&x=1`))
      .not.toContain(SECRET);
    expect(m(`https://relay.example/?relay_secret=${SECRET}&relay_secret=second`)).not.toContain("second");
    expect(m(`https://relay.example/?relay%5Fsecret=${SECRET}`)).not.toContain(SECRET);
    expect(m(`https://user:pass@relay.example/?relay_secret=${SECRET}`)).not.toContain("pass");
    expect(m(`log relay_secret=${SECRET} relay_secret=again end`)).not.toContain(SECRET);
    expect(m(`log relay_secret=${SECRET} relay_secret=again end`)).not.toContain("again");
    expect(m("https://api.example.com/v1")).toBe("https://api.example.com/v1");
  });
  it("providerConnectionResponse.redactUrl ikut masking", () => {
    const out = pcr.stripSecretsDeep({ vercelRelayUrl: `https://r.example/?relay_secret=${SECRET}&relay_secret=x2` });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain("x2");
  });
});

describe("ssrfGuard classifier bersama", () => {
  it("multicast 224/4 diblokir, fc.example.com lolos literal", () => {
    expect(() => guard.assertPublicUrl("http://224.0.0.1/")).toThrow(/Blocked/);
    expect(() => guard.assertPublicUrl("https://fc.example.com/")).not.toThrow();
    expect(() => guard.assertPublicUrl("https://localhost./")).toThrow(/Blocked/);
  });
});

describe("NO_PROXY satu implementasi", () => {
  const cases = [
    ["https://api.example.com/", "example.com", true],
    ["https://api.example.com./", "example.com", true],
    ["https://api.example.com/", ".example.com", true],
    ["https://api.example.com/", "*.example.com", true],
    ["https://example.com/", "*.example.com", true],
    ["https://api.example.com/", "example.com.", true],
    ["https://api.example.com:8443/", "api.example.com:8443", true],
    ["https://api.example.com:8443/", "api.example.com:443", false],
    ["https://api.example.com/", "api.example.com:443", true],
    ["http://10.1.2.3/", "10.0.0.0/8", true],
    ["http://11.1.2.3/", "10.0.0.0/8", false],
    ["http://[fd00::1]/", "fd00::/8", true],
    ["https://api.example.com/", "*", true],
    ["https://notexample.com/", "example.com", false],
  ];
  it.each(cases)("%s vs %s -> %s (proxyFetch = ssrfGuard)", (url, pattern, expected) => {
    expect(shared.shouldBypassByNoProxy(url, pattern)).toBe(expected);
    vi.stubEnv("NO_PROXY", pattern);
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
    vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:9");
    expect(guard.hasActiveEnvProxy(url)).toBe(!expected);
    vi.unstubAllEnvs();
  });
});

describe("proxyFetch sender relay fail-closed", () => {
  let calls;
  beforeEach(() => {
    calls = [];
    pf.setRawFetchForTests(async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
    });
  });
  afterEach(() => pf.setRawFetchForTests(null));

  it("strip x-relay-* caller case-insensitive, pasang sendiri, duplikat secret nilai pertama endpoint bersih", async () => {
    await pf.proxyAwareFetch("https://api.example.com/v1", {
      method: "POST", body: "x",
      headers: { "X-Relay-Secret": "caller", "x-relay-target": "https://evil.example", Authorization: "Bearer k" },
    }, { vercelRelayUrl: `https://relay.example/relay?relay_secret=${SECRET}&relay_secret=second&keep=1` });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://relay.example/relay?keep=1");
    const h = new Headers(calls[0].init.headers);
    expect(h.get("x-relay-secret")).toBe(SECRET);
    expect(h.get("x-relay-target")).toBe("https://api.example.com");
    expect(h.get("authorization")).toBe("Bearer k");
  });
  it("URL relay tak terparse -> throw, rawFetch nol", async () => {
    await expect(pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: "://bad url" }))
      .rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
  it("pool legacy tanpa secret tetap jalan tanpa header secret", async () => {
    await pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: "https://relay.example/" });
    expect(new Headers(calls[0].init.headers).get("x-relay-secret")).toBeNull();
  });
  it("endpoint publik http ditolak; http loopback/LAN boleh; userinfo endpoint ditolak", async () => {
    await expect(pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: "http://relay.example/" })).rejects.toThrow();
    await expect(pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: "https://u:p@relay.example/" })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: "http://127.0.0.1:8080/" });
    await pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: "http://192.168.1.9/" });
    expect(calls).toHaveLength(2);
  });
  it("redirect follow + relay -> throw; dispatcher + relay -> throw", async () => {
    await expect(pf.proxyAwareFetch("https://api.example.com/", { redirect: "follow" },
      { vercelRelayUrl: "https://relay.example/" })).rejects.toThrow(/redirect/i);
    await expect(pf.proxyAwareFetch("https://api.example.com/", { dispatcher: {} },
      { vercelRelayUrl: "https://relay.example/" })).rejects.toThrow(/dispatcher/i);
    expect(calls).toHaveLength(0);
  });
  it("target privat + relay publik -> throw sebelum kirim; relay lokal boleh target privat", async () => {
    await expect(pf.proxyAwareFetch("http://169.254.169.254/latest", { headers: { Authorization: "Bearer k" } },
      { vercelRelayUrl: "https://relay.example/" })).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await pf.proxyAwareFetch("http://192.168.1.5:11434/v1", {}, { vercelRelayUrl: "http://127.0.0.1:8080/" });
    expect(calls).toHaveLength(1);
  });
  it("header cap proxyFetch throw", async () => {
    const headers = {};
    for (let i = 0; i < 140; i++) headers[`x-h-${i}`] = "v";
    await expect(pf.proxyAwareFetch("https://api.example.com/", { headers })).rejects.toThrow(/431|header/i);
    expect(calls).toHaveLength(0);
  });
  it("maxResponseBytes opt-in: body lewat cap cancel + error saat dibaca", async () => {
    let cancelled = false;
    let sentChunks = 0;
    pf.setRawFetchForTests(async () => new Response(new ReadableStream({
      pull(c) { if (sentChunks >= 8) return c.close(); sentChunks++; c.enqueue(new Uint8Array(1024)); },
      cancel() { cancelled = true; },
    }), { status: 200 }));
    const res = await pf.proxyAwareFetch("https://api.example.com/", { maxResponseBytes: 2048 });
    await expect(res.text()).rejects.toThrow(/cap|exceed|too large/i);
    expect(cancelled).toBe(true);
  });
});

describe("REVISE masking JSON/header non-URL", () => {
  it("JSON, header, dan varian ter-encode tidak bocor", () => {
    const m = shared.maskRelaySecret;
    const cases = [
      `{"relay_secret":"${SECRET}"}`,
      `{"relay_secret": "${SECRET}", "x":1}`,
      `{'relay_secret':'${SECRET}'}`,
      `{\\"relay_secret\\":\\"${SECRET}\\"}`,
      `{"relay%5Fsecret":"${SECRET}"}`,
      `{"%72elay_secret":"${SECRET}"}`,
      `x-relay-secret: ${SECRET}`,
      `X-Relay-Secret:${SECRET} other=1`,
      `x%2Drelay%2Dsecret: ${SECRET}`,
      `{"x-relay-secret":"${SECRET}"}`,
      `log %72elay%5Fsecret=${SECRET} end`,
    ];
    for (const c of cases) expect(m(c), c).not.toContain(SECRET);
    expect(m(`{"relay_secret":"${SECRET}"}`)).toContain('"relay_secret":"***"');
    expect(m(`x-relay-secret: ${SECRET}`)).toContain("x-relay-secret: ***");
  });
});

describe("REVISE relay lokal LAN whitelist sempit", () => {
  it.each([
    "localhost", "foo.localhost", "printer.local", "127.0.0.1", "127.9.9.9",
    "10.0.0.5", "172.16.0.1", "172.31.255.1", "192.168.1.1", "::1", "fd00::1", "fc12::1",
    "::ffff:127.0.0.1", "::ffff:192.168.1.1",
  ])("%s boleh lokal/LAN", (h) => expect(shared.isLoopbackOrLanHost(h)).toBe(true));
  it.each([
    "169.254.169.254", "224.0.0.1", "239.1.1.1", "100.64.0.1", "100.127.0.1",
    "fe80::1", "febf::1", "foo.internal", "internal", "0.0.0.0", "192.0.2.1",
    "198.18.0.1", "172.32.0.1", "8.8.8.8", "api.example.com", "::ffff:169.254.169.254",
    "ff02::1", "2001:db8::1",
  ])("%s bukan lokal/LAN", (h) => expect(shared.isLoopbackOrLanHost(h)).toBe(false));
});

describe("REVISE Connection nominasi set-cookie", () => {
  const upstream = async () => new Response("ok", {
    status: 200,
    headers: [
      ["connection", "set-cookie, x-hop"], ["x-hop", "1"],
      ["set-cookie", "a=1; Path=/"], ["set-cookie", "b=2; Path=/"],
      ["content-type", "text/plain"],
    ],
  });
  it("stripResponseHeaders bersama tidak re-append set-cookie ternominasi", () => {
    const out = shared.stripResponseHeaders(new Headers([
      ["connection", "Set-Cookie"], ["set-cookie", "a=1"], ["x-keep", "y"],
    ]));
    expect(out.getSetCookie()).toEqual([]);
    expect(out.get("x-keep")).toBe("y");
  });
  it.each(["vercel", "cloudflare", "deno", "netlify"])("%s template tidak re-append set-cookie ternominasi", async (p) => {
    const h = relayHandler(p, SECRET, upstream);
    const res = await h(req(authHeaders()));
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get("x-hop")).toBeNull();
  });
});

describe("REVISE cap header byte + sebelum strip", () => {
  it("assertHeaderCap menghitung byte UTF-8, bukan karakter", () => {
    // 40000 x é = 40000 karakter (<64Ki) tapi 80000 byte (>64Ki).
    expect(() => shared.assertHeaderCap([["x-big", "é".repeat(40000)]])).toThrow(/431/);
    expect(() => shared.assertHeaderCap([["x-ok", "é".repeat(1000)]])).not.toThrow();
  });
  it("template: >128 header yang semuanya akan di-strip tetap 431", async () => {
    const calls = [];
    const h = relayHandler("vercel", SECRET, okFetch(calls));
    const headers = authHeaders();
    for (let i = 0; i < 140; i++) headers[`x-forwarded-h-${i}`] = "v";
    expect((await h(req(headers))).status).toBe(431);
    expect(calls).toHaveLength(0);
  });
  it("template: byte multibyte header ter-strip tetap kena cap", async () => {
    const calls = [];
    const h = relayHandler("vercel", SECRET, okFetch(calls));
    const res = await h(req(authHeaders({ "x-forwarded-big": "é".repeat(40000) })));
    expect(res.status).toBe(431);
    expect(calls).toHaveLength(0);
  });
});

describe("REVISE sender relay skema/userinfo target + LAN sempit + body null", () => {
  let calls;
  beforeEach(() => {
    calls = [];
    pf.setRawFetchForTests(async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response("ok", { status: 200 });
    });
  });
  afterEach(() => pf.setRawFetchForTests(null));

  it.each([
    "ftp://api.example.com/v1", "file:///etc/passwd", "gopher://api.example.com/",
    "https://user:pass@api.example.com/v1", "https://user@api.example.com/v1",
  ])("target %s ditolak eksplisit sebelum kirim", async (target) => {
    await expect(pf.proxyAwareFetch(target, { headers: { Authorization: "Bearer k" } },
      { vercelRelayUrl: "https://relay.example/" })).rejects.toThrow(/target|scheme|skema|userinfo/i);
    expect(calls).toHaveLength(0);
  });
  it.each([
    "http://169.254.169.254/", "http://224.0.0.1/", "http://100.64.0.1/",
    "http://[fe80::1]/", "http://relay.internal/",
  ])("relay http %s bukan lokal -> ditolak", async (relay) => {
    await expect(pf.proxyAwareFetch("https://api.example.com/", {}, { vercelRelayUrl: relay }))
      .rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
  it("relay https .internal/metadata tidak memberi allowance target privat", async () => {
    for (const relay of ["https://relay.internal/", "https://169.254.169.254/", "https://100.64.0.1/"]) {
      await expect(pf.proxyAwareFetch("http://192.168.1.5/v1", {}, { vercelRelayUrl: relay }))
        .rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
    // ULA + .local tetap allowance lokal sah.
    await pf.proxyAwareFetch("http://192.168.1.5/v1", {}, { vercelRelayUrl: "http://[fd00::1]:8080/" });
    await pf.proxyAwareFetch("http://192.168.1.5/v1", {}, { vercelRelayUrl: "http://relay.local:8080/" });
    expect(calls).toHaveLength(2);
  });
  it("response body null tetap di-strip hop-by-hop/nominasi", async () => {
    pf.setRawFetchForTests(async () => new Response(null, {
      status: 302,
      headers: [
        ["location", "https://api.example.com/next"], ["connection", "x-hop, set-cookie"],
        ["x-hop", "1"], ["set-cookie", "a=1"], ["content-length", "0"], ["x-keep", "y"],
      ],
    }));
    const res = await pf.proxyAwareFetch("https://api.example.com/", { redirect: "manual" },
      { vercelRelayUrl: "https://relay.example/" });
    expect(res.status).toBe(302);
    expect(res.headers.get("x-hop")).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.headers.get("x-keep")).toBe("y");
    expect(res.headers.get("location")).toBe("https://api.example.com/next");
  });
  it("cap sebelum strip: >128 header ter-strip di sender tetap throw", async () => {
    const headers = {};
    for (let i = 0; i < 140; i++) headers[`x-forwarded-h-${i}`] = "v";
    await expect(pf.proxyAwareFetch("https://api.example.com/", { headers })).rejects.toThrow(/431|header/i);
    expect(calls).toHaveLength(0);
  });
});

describe("REVISE NO_PROXY *:port + CIDR berport", () => {
  const cases = [
    ["https://api.example.com/", "*:443", true],
    ["https://api.example.com:8443/", "*:443", false],
    ["http://api.example.com/", "*:80", true],
    ["http://10.1.2.3/", "10.0.0.0/8:80", true],
    ["http://10.1.2.3:8080/", "10.0.0.0/8:80", false],
    ["https://10.1.2.3/", "10.0.0.0/8:443", true],
    ["http://[fd00::1]/", "fd00::/8:80", true],
    ["http://[fd00::1]:8080/", "fd00::/8:80", false],
    ["http://[fd00::1]/", "[fd00::]/8:80", true],
    ["http://11.1.2.3/", "10.0.0.0/8:80", false],
  ];
  it.each(cases)("%s vs %s -> %s", (url, pattern, expected) => {
    expect(shared.shouldBypassByNoProxy(url, pattern)).toBe(expected);
  });
});
