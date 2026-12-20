// Batch SSRF 1b (veoaifree): guard sendiri executor (cek DNS lalu fetch
// terpisah = TOCTOU, classifier privat bolong: ::ffff:7f00:1/NAT64/CGNAT/[::])
// diganti transport terpin 1a untuk SEMUA fetch (nonce/ajax/artifact),
// https wajib tiap hop, cookie per-origin, deadline 30 dtk mencakup body,
// cap streaming HTML 4MiB / AJAX 32MiB / artifact 100MiB.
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

const { VeoAiFreeWebExecutor } = await import("../../open-sse/executors/veoaifree-web.js");

const PUB = [{ address: "93.184.216.34", family: 4 }];
const PROXY_VARS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
const savedEnv = {};
for (const name of PROXY_VARS) savedEnv[name] = process.env[name];
const originalFetch = globalThis.fetch;

const NONCE_HTML = '<script>var x={"nonce":"abc123def456"};</script>';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);

function htmlRes(extraHeaders = {}) {
  return new Response(NONCE_HTML, { status: 200, headers: { "content-type": "text/html", ...extraHeaders } });
}
function textRes(text, status = 200, headers = {}) {
  return new Response(text, { status, headers });
}
function mp4Res(headers = {}) {
  return new Response(MP4, { status: 200, headers: { "content-type": "video/mp4", ...headers } });
}
function streamRes(chunks, { status = 200, headers = {}, onCancel } = {}) {
  let index = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
    cancel() { onCancel?.(); },
  });
  return new Response(stream, { status, headers });
}

// Video path memakai poll 20 dtk + retry artifact 5 dtk: fake timer
// digerakkan selangkah demi selangkah sampai promise settle.
async function drive(promise, maxSteps = 200) {
  let settled = false;
  let value;
  let error;
  promise.then((v) => { settled = true; value = v; }, (e) => { settled = true; error = e; });
  for (let i = 0; i < maxSteps && !settled; i++) {
    await vi.advanceTimersByTimeAsync(1000);
  }
  if (!settled) throw new Error("drive: promise tidak settle");
  if (error) throw error;
  return value;
}

function imageExecutor(fetchImpl) {
  globalThis.fetch = fetchImpl;
  return new VeoAiFreeWebExecutor();
}

// fetch tiruan jalur image: nonce GET -> ajax POST hasil `ajaxText`.
function imageFetch(ajaxText, { nonceHeaders = {}, ajaxResponse } = {}) {
  return vi.fn(async (url, init) => {
    if (init?.method === "POST") return ajaxResponse || textRes(ajaxText);
    return htmlRes(nonceHeaders);
  });
}

// fetch tiruan jalur video: nonce -> submit -> poll (URL artifact) -> artifact.
function videoFetch(artifactUrl, artifactImpl, { nonceHeaders = {} } = {}) {
  return vi.fn(async (url, init) => {
    const u = String(url);
    if (u === "https://veoaifree.com" || u === "https://veoaifree.com/") return htmlRes(nonceHeaders);
    if (u.includes("admin-ajax")) {
      const body = String(init?.body || "");
      if (body.includes("final-video-results")) return textRes(artifactUrl);
      return textRes("scene-123");
    }
    return artifactImpl(u, init);
  });
}

beforeEach(() => {
  for (const name of PROXY_VARS) delete process.env[name];
  lookupMock.mockReset();
  lookupMock.mockResolvedValue(PUB);
});
afterEach(() => {
  for (const name of PROXY_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("veoaifree 1b: pinning + literal berbahaya", () => {
  it("rebind: resolve sekali per request, dispatcher terpin di nonce + ajax", async () => {
    lookupMock
      .mockResolvedValueOnce(PUB)
      .mockResolvedValueOnce(PUB)
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const fetchImpl = imageFetch("aGVsbG8=");
    const ex = imageExecutor(fetchImpl);
    const out = await ex.generateMedia({ prompt: "kucing", kind: "image" });
    expect(out).toEqual([{ b64: "aGVsbG8=", mime: "image/png" }]);
    expect(lookupMock).toHaveBeenCalledTimes(2); // 1x nonce + 1x ajax, bukan 2x per request
    for (const call of fetchImpl.mock.calls) expect(call[1].dispatcher).toBeTruthy();
  });

  it.each([
    "https://[::ffff:7f00:1]/v.mp4",
    "https://[64:ff9b::a9fe:a9fe]/v.mp4",
    "https://100.64.0.1/v.mp4",
    "https://[::]/v.mp4",
    "https://127.0.0.1/v.mp4",
  ])("artifact literal %s ditolak, fetch artifact 0", async (artifactUrl) => {
    vi.useFakeTimers();
    const fetchImpl = videoFetch(artifactUrl, async () => mp4Res());
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/Blocked URL/);
    // hanya nonce + submit + poll; artifact tidak pernah di-fetch
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("artifact hostname resolve privat ditolak sebelum fetch artifact", async () => {
    vi.useFakeTimers();
    lookupMock.mockImplementation(async (host) => (host === "cdn.example.test"
      ? [{ address: "10.0.0.5", family: 4 }]
      : PUB));
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => mp4Res());
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/Blocked URL/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

describe("veoaifree 1b: redirect artifact + https tiap hop", () => {
  it("redirect artifact ke privat ditolak + body hop di-cancel", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => streamRes(
      [new Uint8Array([1, 2, 3])],
      { status: 302, headers: { location: "https://127.0.0.1/v.mp4" }, onCancel: () => { cancelled = true; } },
    ));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/Blocked URL/);
    expect(fetchImpl).toHaveBeenCalledTimes(4); // nonce+submit+poll+artifact hop1
    expect(cancelled).toBe(true);
  });

  it("redirect artifact https->http same-host ditolak + cancel", async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => streamRes(
      [new Uint8Array([1])],
      { status: 302, headers: { location: "http://cdn.example.test/v.mp4" }, onCancel: () => { cancelled = true; } },
    ));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/HTTPS|downgrade/);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(cancelled).toBe(true);
  });

  it("redirect artifact https->http cross-host ditolak", async () => {
    vi.useFakeTimers();
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => textRes("", 302, { location: "http://other.example.test/v.mp4" }));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/HTTPS|downgrade/);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("307 nonce: error, body tidak terkirim ulang (fetch 1x)", async () => {
    const fetchImpl = vi.fn(async () => textRes("", 307, { location: "https://veoaifree.com/lain" }));
    const ex = imageExecutor(fetchImpl);
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/redirect/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("307 ajax: error, POST tidak terkirim ulang", async () => {
    const fetchImpl = vi.fn(async (url, init) => (init?.method === "POST"
      ? textRes("", 307, { location: "https://veoaifree.com/wp-admin/admin-ajax.php" })
      : htmlRes()));
    const ex = imageExecutor(fetchImpl);
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/redirect/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("veoaifree 1b: cookie per-origin", () => {
  it("karakterisasi: cookie same-origin nonce -> ajax terkirim", async () => {
    const fetchImpl = imageFetch("aGVsbG8=", { nonceHeaders: { "set-cookie": "sess=abc123; Path=/; HttpOnly" } });
    const ex = imageExecutor(fetchImpl);
    await ex.generateMedia({ prompt: "kucing", kind: "image" });
    const ajaxInit = fetchImpl.mock.calls[1][1];
    expect(new Headers(ajaxInit.headers).get("cookie")).toContain("sess=abc123");
    expect(new Headers(ajaxInit.headers).get("origin")).toBe("https://veoaifree.com");
    expect(new Headers(ajaxInit.headers).get("user-agent")).toContain("Mozilla/5.0");
    expect(new Headers(ajaxInit.headers).get("referer")).toBe("https://veoaifree.com/");
  });

  it("cookie tidak bocor cross-origin, poisoning tidak masuk bucket veoaifree, return-hop dapat lagi", async () => {
    vi.useFakeTimers();
    const artifactCalls = [];
    const fetchImpl = videoFetch(
      "https://cdn.example.test/v.mp4",
      async (u, init) => {
        artifactCalls.push([u, new Headers(init.headers).get("cookie")]);
        if (u.startsWith("https://cdn.example.test/")) {
          return textRes("", 302, {
            location: "https://veoaifree.com/final.mp4",
            "set-cookie": "sess=jahat; Path=/",
          });
        }
        return mp4Res();
      },
      { nonceHeaders: { "set-cookie": "sess=asli; Path=/" } },
    );
    const ex = imageExecutor(fetchImpl);
    const out = await drive(ex.generateMedia({ prompt: "kucing", kind: "video" }));
    expect(out[0].mime).toBe("video/mp4");
    expect(artifactCalls[0][1]).toBeNull(); // cookie veoaifree tidak ke cdn
    expect(artifactCalls[1][1]).toContain("sess=asli"); // return-hop: bucket asli
    expect(artifactCalls[1][1]).not.toContain("jahat");
  });
});

describe("veoaifree 1b: cap streaming + deadline body", () => {
  it("HTML nonce > 4MiB streaming ditolak", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    const fetchImpl = vi.fn(async () => streamRes([chunk, chunk, chunk, chunk, chunk], { headers: { "content-type": "text/html" } }));
    const ex = imageExecutor(fetchImpl);
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/exceeds/);
  });

  it("AJAX content-length > 32MiB ditolak sebelum body dibaca (cancel)", async () => {
    let cancelled = false;
    const fetchImpl = imageFetch(null, {
      ajaxResponse: streamRes([new Uint8Array([97])], {
        headers: { "content-length": String(33 * 1024 * 1024) },
        onCancel: () => { cancelled = true; },
      }),
    });
    const ex = imageExecutor(fetchImpl);
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/exceeds/);
    expect(cancelled).toBe(true);
  });

  it("AJAX streaming > 32MiB (tanpa content-length) ditolak + reader di-cancel", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    const chunks = Array.from({ length: 40 }, () => chunk); // cap lewat di chunk 33, stream belum close
    const fetchImpl = imageFetch(null, { ajaxResponse: streamRes(chunks, { onCancel: () => { cancelled = true; } }) });
    const ex = imageExecutor(fetchImpl);
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/exceeds/);
    expect(cancelled).toBe(true);
  });

  it("artifact content-length > 100MiB ditolak sebelum dibaca", async () => {
    vi.useFakeTimers();
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => mp4Res({ "content-length": String(101 * 1024 * 1024) }));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/100MB/);
  });

  it("artifact streaming > 100MiB ditolak", async () => {
    vi.useFakeTimers();
    const chunk = new Uint8Array(1024 * 1024);
    chunk.set([0, 0, 0, 24], 0);
    chunk.set(Buffer.from("ftyp"), 4);
    const chunks = Array.from({ length: 101 }, () => chunk);
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => streamRes(chunks, { headers: { "content-type": "video/mp4" } }));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/100MB/);
  });

  it("trickle body ajax: deadline 30 dtk memotong consume, bukan cuma header", async () => {
    vi.useFakeTimers();
    const hanging = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode("sebagian")); },
      // tidak pernah close: body trickle/hang
    });
    const fetchImpl = imageFetch(null, { ajaxResponse: new Response(hanging, { status: 200 }) });
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "image" }))).rejects.toThrow(/timed out/);
  });
});

describe("veoaifree 1b: artifact karakterisasi + hasil image", () => {
  it("karakterisasi: artifact retryable 404 -> 200 mp4 sukses", async () => {
    vi.useFakeTimers();
    let artifactHits = 0;
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => (++artifactHits === 1 ? textRes("belum", 404) : mp4Res()));
    const ex = imageExecutor(fetchImpl);
    const out = await drive(ex.generateMedia({ prompt: "kucing", kind: "video" }));
    expect(out[0].mime).toBe("video/mp4");
    expect(Buffer.from(out[0].b64, "base64").equals(MP4)).toBe(true);
    expect(artifactHits).toBe(2);
  });

  it("karakterisasi: content-type artifact salah ditolak persis pesan lama", async () => {
    vi.useFakeTimers();
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => textRes("<html>", 200, { "content-type": "text/html" }));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" })))
      .rejects.toThrow(/unsupported content type \(text\/html\)/);
  });

  it("karakterisasi: artifact bukan ftyp ditolak", async () => {
    vi.useFakeTimers();
    const fetchImpl = videoFetch("https://cdn.example.test/v.mp4", async () => new Response(Buffer.alloc(64), { status: 200, headers: { "content-type": "video/mp4" } }));
    const ex = imageExecutor(fetchImpl);
    await expect(drive(ex.generateMedia({ prompt: "kucing", kind: "video" }))).rejects.toThrow(/not a valid MP4/);
  });

  it("image URL http ditolak", async () => {
    const ex = imageExecutor(imageFetch("http://cdn.example.test/img.png"));
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/public HTTPS/);
  });

  it("image URL https literal privat ditolak", async () => {
    const ex = imageExecutor(imageFetch("https://127.0.0.1/img.png"));
    await expect(ex.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/public HTTPS/);
  });

  it("karakterisasi: image URL https publik lolos", async () => {
    const ex = imageExecutor(imageFetch("https://cdn.example.test/img.png"));
    const out = await ex.generateMedia({ prompt: "kucing", kind: "image" });
    expect(out).toEqual([{ url: "https://cdn.example.test/img.png" }]);
  });

  it("image part kebanyakan / base64 kegedean ditolak", async () => {
    const many = Array.from({ length: 17 }, () => "aGVsbG8=").join(",");
    const ex1 = imageExecutor(imageFetch(many));
    await expect(ex1.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/too many|exceeds/);
    const huge = "a".repeat(17 * 1024 * 1024);
    const ex2 = imageExecutor(imageFetch(huge));
    await expect(ex2.generateMedia({ prompt: "kucing", kind: "image" })).rejects.toThrow(/exceeds/);
  });
});

describe("veoaifree 1b: env proxy", () => {
  it("env proxy: hop terpin ditolak menyebut nama var, kredensial tidak bocor, fetch 0", async () => {
    process.env.HTTPS_PROXY = "http://proxyuser:proxypass@proxy.example.test:8080";
    const fetchImpl = imageFetch("aGVsbG8=");
    const ex = imageExecutor(fetchImpl);
    const err = await ex.generateMedia({ prompt: "kucing", kind: "image" }).catch((e) => e);
    expect(err.message).toContain("HTTPS_PROXY");
    expect(err.message).not.toContain("proxypass");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("NO_PROXY veoaifree.com: jalan terpin", async () => {
    process.env.HTTPS_PROXY = "http://proxy.example.test:8080";
    process.env.NO_PROXY = "veoaifree.com";
    const fetchImpl = imageFetch("aGVsbG8=");
    const ex = imageExecutor(fetchImpl);
    const out = await ex.generateMedia({ prompt: "kucing", kind: "image" });
    expect(out[0].b64).toBe("aGVsbG8=");
    expect(fetchImpl.mock.calls[0][1].dispatcher).toBeTruthy();
  });
});
