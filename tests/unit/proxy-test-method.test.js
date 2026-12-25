// testProxyUrl method option added for the proxy health sweeper: default
// HEAD is preserved, method GET is sent when requested (case-insensitive),
// other methods fall back to HEAD. Uses a real loopback CONNECT proxy
// (undici's ProxyAgent tunnels HTTP targets through CONNECT by default).
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testProxyUrl } from "@/lib/network/proxyTest.js";

let server;
let proxyUrl;
const requests = [];

beforeAll(async () => {
  server = http.createServer();
  server.on("connect", (req, clientSocket) => {
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    let buffer = "";
    let done = false;
    clientSocket.on("data", (chunk) => {
      if (done) return;
      buffer += chunk.toString("latin1");
      const lineEnd = buffer.indexOf("\r\n");
      if (lineEnd === -1) return;
      done = true;
      const [method, url] = buffer.slice(0, lineEnd).split(" ");
      requests.push({ host: req.url, method, url });
      clientSocket.write(
        "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
      );
      clientSocket.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  proxyUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  requests.length = 0;
});

describe("testProxyUrl method option", () => {
  it("defaults to HEAD", async () => {
    const result = await testProxyUrl({
      proxyUrl,
      testUrl: "http://probe.example/",
      timeoutMs: 2000,
      localCaller: true,
    });
    expect(result).toMatchObject({ ok: true, status: 204 });
    expect(requests).toEqual([
      { host: "probe.example:80", method: "HEAD", url: "/" },
    ]);
  });

  it("sends GET when requested and falls back to HEAD for other methods", async () => {
    const getResult = await testProxyUrl({
      proxyUrl,
      testUrl: "http://probe.example/generate_204",
      timeoutMs: 2000,
      localCaller: true,
      method: "get",
    });
    expect(getResult).toMatchObject({ ok: true, status: 204 });

    const postResult = await testProxyUrl({
      proxyUrl,
      testUrl: "http://probe.example/",
      timeoutMs: 2000,
      localCaller: true,
      method: "POST",
    });
    expect(postResult).toMatchObject({ ok: true, status: 204 });

    expect(requests).toEqual([
      { host: "probe.example:80", method: "GET", url: "/generate_204" },
      { host: "probe.example:80", method: "HEAD", url: "/" },
    ]);
  });
});
