// Reproduce the production failure Claude Code reports through yurrouter:
//   [502]: fetch failed (cause: ECONNRESET: read ECONNRESET)
// Three failure phases behave differently — this file pins each one against the
// real transport stack (BaseExecutor + proxyAwareFetch + formatProviderError):
//   A. request-phase reset (upstream RSTs before response headers) → undici
//      "fetch failed"/ECONNRESET, retried by the 502 retry config, formatted
//      into the exact production string.
//   B. read-phase reset (stream dies mid-body) → execute() already returned
//      200, the body read rejects — no retry layer covers this.
//   C. dead intended proxy → proxyAwareFetch refuses the direct retry
//      even when the channel is not strict (upstream2 intended-proxy
//      no-direct: a resolved intended proxy that fails must never leak
//      onto the direct path; the error is masked + nonRetryable).
//      strictProxy pinned refuses the same way, earlier.
// Karantina advisory (server socket asli): file ini TIDAK dipromosi
// ke allowlist; fix ini hanya menyelaraskan ekspektasi C dengan
// perilaku produk upstream2, bukan mengubah produk.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { formatProviderError } from "../../open-sse/utils/error.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

// proxyAwareFetch honors env proxies — keep the dev machine's out of the loop
const ENV_KEYS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
// delete, bukan assign undefined (assign menulis string "undefined"
// yang dibaca proxy resolver sebagai URL proxy).
for (const k of ENV_KEYS) delete process.env[k];
process.env.NO_PROXY = "*";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

const BODY = { model: "claude-sonnet-5-5", stream: false, messages: [{ role: "user", content: "hi" }] } ;

function makeExecutor(baseUrl) {
  return new BaseExecutor("claude", {
    baseUrl,
    retry: { 502: { attempts: 3, delayMs: 0 } },
  });
}

let rstServer, rstUrl, rstHits;
let midServer, midUrl, midHits;
let okServer, okUrl, okHits;
let proxyServer, proxyUrl, proxyHits;

beforeAll(async () => {
  // A: swallow the request, then RST before a single response byte.
  // resetAndDestroy() sends a real RST — plain destroy() is a FIN and undici
  // surfaces that as UND_ERR_SOCKET "other side closed" instead.
  rstHits = 0;
  rstServer = http.createServer((req, res) => {
    rstHits++;
    req.on("end", () => res.socket.resetAndDestroy());
    req.resume();
  });
  await listen(rstServer);
  rstUrl = `http://127.0.0.1:${rstServer.address().port}/v1/messages`;

  // B: 200 + one SSE chunk, then RST mid-stream
  midHits = 0;
  midServer = http.createServer((req, res) => {
    midHits++;
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"type":"message_start"}\n\n');
      setTimeout(() => res.socket.resetAndDestroy(), 20);
    });
    req.resume();
  });
  await listen(midServer);
  midUrl = `http://127.0.0.1:${midServer.address().port}/v1/messages`;

  // healthy upstream for the proxy-fallback scenario
  okHits = 0;
  okServer = http.createServer((req, res) => {
    okHits++;
    req.resume();
    req.on("end", () => res.end(JSON.stringify({ ok: true })));
  });
  await listen(okServer);
  okUrl = `http://127.0.0.1:${okServer.address().port}/v1/messages`;

  // C: proxy that answers CONNECT with 2xx then RSTs the tunnel.
  // undici ProxyAgent tunnels even http targets through CONNECT.
  proxyHits = 0;
  proxyServer = http.createServer((req, res) => {
    proxyHits++;
    res.socket.resetAndDestroy();
  });
  proxyServer.on("connect", (req, clientSocket) => {
    proxyHits++;
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    clientSocket.resetAndDestroy();
  });
  await listen(proxyServer);
  proxyUrl = `http://127.0.0.1:${proxyServer.address().port}`;
});

afterAll(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  await Promise.all([rstServer, midServer, okServer, proxyServer].map(close));
});

describe("A. request-phase ECONNRESET (RST before response headers)", () => {
  it("retries per the 502 retry config, then surfaces the production error string", async () => {
    const hitsBefore = rstHits;
    const ex = makeExecutor(rstUrl);
    let caught;
    try {
      await ex.execute({ model: BODY.model, body: BODY, stream: false, credentials: { accessToken: "tok" } });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeTruthy();
    expect(caught.message).toBe("fetch failed");
    expect(caught.cause?.code).toBe("ECONNRESET");
    // 1 attempt + 1 immediate stale-socket replay + 3 retries: the transport replays
    // once on a dead keep-alive socket before the executor's 502 retry layer runs.
    expect(rstHits - hitsBefore).toBe(5);

    expect(formatProviderError(caught, "claude", BODY.model, 502))
      .toBe("[502]: fetch failed (cause: ECONNRESET: read ECONNRESET)");
  });

  it("with retries disabled, fails on the first attempt", async () => {
    const hitsBefore = rstHits;
    const ex = new BaseExecutor("claude", { baseUrl: rstUrl, retry: { 502: { attempts: 0, delayMs: 0 } } });
    await expect(
      ex.execute({ model: BODY.model, body: BODY, stream: false, credentials: { accessToken: "tok" } }),
    ).rejects.toMatchObject({ message: "fetch failed" });
    // Delta, bukan absolut (urutan tes bisa shuffle): 1 attempt +
    // 1 stale-socket replay transport, tanpa retry executor.
    expect(rstHits - hitsBefore).toBe(2);
  });
});

describe("B. read-phase ECONNRESET (stream dies mid-body)", () => {
  it("is NOT retried — execute() returns 200 and the body read rejects", async () => {
    const hitsBefore = midHits;
    const ex = makeExecutor(midUrl);
    const result = await ex.execute({ model: BODY.model, body: BODY, stream: true, credentials: { accessToken: "tok" } });

    expect(result.response.status).toBe(200); // executor is done — no retry layer left
    await expect(result.response.text()).rejects.toThrow(/terminated|ECONNRESET|aborted/i);
    expect(midHits - hitsBefore).toBe(1); // nothing ever reconnected
  });
});

describe("C. dead intended proxy (no direct leak)", () => {
  it("refuses the direct retry even when the channel is not strict", async () => {
    const okBefore = okHits;
    const proxyBefore = proxyHits;
    let caught;
    try {
      await proxyAwareFetch(okUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(BODY),
      }, { enabled: true, url: proxyUrl });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(caught.message).toMatch(/direct-retry dilarang/);
    expect(caught.nonRetryable).toBe(true);
    expect(okHits - okBefore).toBe(0); // direct path never touched
    expect(proxyHits - proxyBefore).toBeGreaterThan(0); // proxy leg ran and died
  });

  it("refuses the direct fallback when strictProxy is pinned", async () => {
    const okBefore = okHits;
    await expect(proxyAwareFetch(okUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(BODY),
    }, { enabled: true, url: proxyUrl, strictProxy: true })).rejects.toThrow(/strictProxy/);
    expect(okHits - okBefore).toBe(0);
  });
});
