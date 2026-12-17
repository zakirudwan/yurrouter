const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { pathToFileURL } = require("url");

const origCreate = http.createServer.bind(http);

// Per-process secret proving x-9r-real-ip was stamped below rather than sent by the client.
// A bare `next start` / `next dev` never loads this file, so it cannot produce a matching
// header even though the env var is inherited by child processes. Named like x-9r-cli-token
// so the request-detail header sanitizer redacts it too.
const PEER_TOKEN = crypto.randomBytes(24).toString("hex");
process.env.YURROUTER_PEER_TOKEN = PEER_TOKEN;

let backgroundRefreshStarted = false;

function startBackgroundTokenRefreshFromCustomServer() {
  if (backgroundRefreshStarted) return;
  backgroundRefreshStarted = true;
  // Prefer source path (repo / standalone that still has src). Fail-open if missing
  // — initializeApp also starts the same scheduler when the Next app boots.
  const modPath = path.join(__dirname, "src", "sse", "services", "backgroundTokenRefresh.js");
  import(pathToFileURL(modPath).href)
    .then((m) => {
      try {
        m.startBackgroundTokenRefresh();
      } catch (e) {
        console.error("[BackgroundTokenRefresh] start failed:", e && e.message ? e.message : e);
      }
      const stop = () => {
        try {
          m.stopBackgroundTokenRefresh();
        } catch {
          /* ignore */
        }
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((e) => {
      // Expected in published CLI standalone (src/ not on disk). App bootstrap covers it.
      if (process.env.DEBUG_BACKGROUND_TOKEN_REFRESH) {
        console.error("[BackgroundTokenRefresh] import failed:", e && e.message ? e.message : e);
      }
    });
}

// Wrap Next standalone HTTP server: derive client IP from the TCP socket
// (unspoofable) and strip client-supplied forwarding headers so downstream
// rate-limiting keys on the real peer address instead of attacker-controlled XFF.
http.createServer = (...args) => {
  const handler = args.find((a) => typeof a === "function");
  const rest = args.filter((a) => typeof a !== "function");
  if (!handler) return origCreate(...args);
  const wrapped = (req, res) => {
    const socketIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : "";
    const xff = req.headers["x-forwarded-for"];
    const xRealIp = req.headers["x-real-ip"];
    const hostHdr=String(req.headers.host||"").toLowerCase(); const hostName=hostHdr.startsWith("[")?hostHdr.slice(1,hostHdr.indexOf("]")):hostHdr.split(":")[0]; const nonLoopbackHost=hostName && !["localhost","127.0.0.1","::1"].includes(hostName); const viaProxy = !!(xff || xRealIp || req.headers["cf-connecting-ip"] || req.headers["x-forwarded-host"] || (isLoopbackProxyCheck(socketIp) && nonLoopbackHost)); function isLoopbackProxyCheck(ip){return ip==="127.0.0.1"||ip==="::1"||ip==="::ffff:127.0.0.1";}
    const isLoopbackProxy = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
    // Trust forwarding headers only when the TCP peer is a local reverse proxy.
    // Direct/public sockets remain keyed by the unspoofable peer address.
    const proxyIp = req.headers["cf-connecting-ip"] || xRealIp || (xff ? String(xff).split(",")[0].trim() : "");
    const ip = isLoopbackProxy && proxyIp ? proxyIp : socketIp;
    // Aset ber-hash di /_next/static/* tidak pernah berubah isinya untuk
    // URL yang sama, jadi boleh di-cache immutable setahun. Dipasang di
    // wrapper ini (bukan next.config headers()) supaya benar-benar berlaku
    // di standalone: custom-server.js disalin ke samping server.js oleh
    // copy-standalone-assets, dan Next sendiri hanya memasang header ini
    // bila belum ada cache-control. Sengaja hanya prefix ini: /api/,
    // halaman HTML, /sw.js, dan manifest tidak ikut immutable.
    const pathname = String(req.url || "").split("?")[0];
    if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/_next/static/")) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    }
    delete req.headers["x-9r-real-ip"];
    delete req.headers["x-forwarded-for"]; if(!isLoopbackProxy){for(const h of ["x-forwarded-host","x-forwarded-proto","x-real-ip","cf-connecting-ip","x-yur-public","forwarded"]) delete req.headers[h];}
    delete req.headers["x-9r-via-proxy"];
    delete req.headers["x-9r-peer-token"];
    req.headers["x-9r-real-ip"] = ip;
    req.headers["x-9r-peer-token"] = PEER_TOKEN;
    if (viaProxy) req.headers["x-9r-via-proxy"] = "1";
    return handler(req, res);
  };
  const server = origCreate(...rest, wrapped);
  server.once("listening", () => {
    startBackgroundTokenRefreshFromCustomServer();
    // Sidecar Rust /v1/* di belakang flag YUR_SIDECAR=1 (default mati).
    // Upstream sidecar mengikuti port Node AKTUAL server ini (custom
    // --port tidak nyasar ke default 20129); YUR_NODE_UPSTREAM
    // eksplisit tetap menang di launcher.
    try {
      if (process.env.YUR_SIDECAR === "1") {
        const addr = server.address();
        const nodePort = addr && typeof addr === "object" ? addr.port : undefined;
        require("./scripts/sidecar-launcher.cjs").startSidecar(process.env, undefined, undefined, { nodePort });
      }
    }
    catch (e) { console.error("[yur-sidecar] launcher tidak tersedia, lanjut Node saja:", e.message); }
  });
  const origEmit = server.emit;
  // JBR 25 sends h2c upgrades that the HTTP/1.1 server would otherwise close.
  server.emit = function (event, ...eventArgs) {
    const [req, socket, head] = eventArgs;
    if (event !== "upgrade" || String(req.headers.upgrade || "").toLowerCase() !== "h2c") {
      return origEmit.call(this, event, ...eventArgs);
    }

    const contentLength = Number(req.headers["content-length"] || 0);
    // Resource-exhaustion cap (9RouterX #256): h2c replay buffers the whole
    // body in memory, so refuse oversized declarations up front.
    if (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > 32 * 1024 * 1024) {
      socket.destroy();
      return true;
    }
    const chunks = [head];
    let received = head.length;
    const serve = () => {
      // Replay the upgraded request through the existing HTTP/1.1 handler.
      const replay = new http.IncomingMessage(socket);
      Object.assign(replay, { method: req.method, url: req.url, headers: req.headers, complete: true });
      if (received) replay.push(Buffer.concat(chunks, received).subarray(0, contentLength));
      replay.push(null);
      const res = new http.ServerResponse(replay);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      res.once("finish", () => socket.end());
      Promise.resolve().then(() => wrapped(replay, res)).catch((error) => {
        console.error("Failed to downgrade h2c request", error);
        socket.destroy();
      });
    };
    if (received >= contentLength) serve();
    else {
      socket.on("data", function readBody(chunk) {
        chunks.push(chunk);
        received += chunk.length;
        if (received < contentLength) return;
        socket.off("data", readBody);
        serve();
      });
      socket.resume();
    }
    delete req.headers.upgrade;
    delete req.headers["http2-settings"];
    req.headers.connection = "close";
    return true;
  };
  return server;
};

if (require.main === module) {
  const standalone = path.join(__dirname, "server.js");
  if (fs.existsSync(standalone)) {
    require(standalone);
  } else {
    // Repo checkout has no standalone build next to us. `next start` builds its HTTP
    // server in-process, so the wrapper above still sanitizes every request.
    const nextBin = require.resolve("next/dist/bin/next");
    process.argv = [process.argv[0], nextBin, "start", ...process.argv.slice(2)];
    require(nextBin);
  }
}
