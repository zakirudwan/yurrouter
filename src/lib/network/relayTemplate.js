// Relay function template generator (SSRF batch 2): satu core bersama
// untuk Vercel/Cloudflare/Deno/Netlify supaya paritas keamanan tidak
// drift antar platform (Netlify tidak lebih lemah). Kode hasil generate
// berdiri sendiri (tanpa import) karena dideploy ke platform eksternal.
//
// Keamanan core:
// - Auth dicek PERTAMA, fail-closed: secret tertanam wajib 48-hex
//   (kosong/placeholder/invalid -> 503 tanpa fetch). Perbandingan
//   constant-time via SHA-256 crypto.subtle.digest + XOR 32 byte;
//   subtle tidak ada -> 503, tidak ada fallback !==.
// - URL final gabungan (origin target + relayPath) divalidasi: skema
//   http/https saja, userinfo kosong, relayPath wajib diawali "/",
//   hostname dinormalisasi lalu classifier IP byte-based tertanam
//   (v4 lengkap + v6 mapped/NAT64/6to4/ULA/link-local/dll).
// - Residual: DNS di sisi relay TIDAK terpin (platform eksternal
//   me-resolve sendiri) — ini bukan anti-rebinding relay; yang ditutup
//   adalah target literal privat/metadata. Relay lama yang sudah
//   terdeploy wajib di-redeploy untuk mendapat core ini.
// - Header request/response di-strip satu set, cap header/body,
//   timeout 240s, redirect manual (30x diteruskan apa adanya).

const RELAY_CORE = `
const __secret = "__RELAY_SECRET__";
const __REQ_STRIP = ["connection","keep-alive","proxy-connection","proxy-authenticate","proxy-authorization","te","trailer","transfer-encoding","upgrade","host","content-length","accept-encoding","forwarded","x-real-ip","via"];
const __RES_STRIP = ["connection","keep-alive","proxy-connection","proxy-authenticate","proxy-authorization","te","trailer","transfer-encoding","upgrade","content-length","content-encoding"];
function __json(status, error) {
  return new Response(JSON.stringify({ error: error }), { status: status, headers: { "content-type": "application/json" } });
}
async function __auth(given) {
  if (!/^[0-9a-f]{48}$/.test(__secret)) return 503;
  try {
    if (!crypto || !crypto.subtle || !crypto.subtle.digest) return 503;
    const enc = new TextEncoder();
    const pair = await Promise.all([
      crypto.subtle.digest("SHA-256", enc.encode(__secret)),
      crypto.subtle.digest("SHA-256", enc.encode(given || "")),
    ]);
    const a = new Uint8Array(pair[0]);
    const b = new Uint8Array(pair[1]);
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= a[i] ^ b[i];
    return diff === 0 ? 0 : 401;
  } catch (e) { return 503; }
}
function __v4Private(b) {
  const a = b[0], c = b[1], d = b[2];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && c >= 16 && c <= 31) return true;
  if (a === 192 && c === 168) return true;
  if (a === 169 && c === 254) return true;
  if (a === 100 && c >= 64 && c <= 127) return true;
  if (a >= 224) return true;
  if (a === 192 && c === 0 && (d === 0 || d === 2)) return true;
  if (a === 198 && c === 51 && d === 100) return true;
  if (a === 203 && c === 0 && d === 113) return true;
  if (a === 198 && (c === 18 || c === 19)) return true;
  return false;
}
function __v6Bytes(v) {
  let s = v.split("%")[0];
  const tail = s.match(/(\\d+\\.\\d+\\.\\d+\\.\\d+)$/);
  if (tail) {
    const p = tail[1].split(".").map(Number);
    if (p.some(function (n) { return n > 255; })) return null;
    s = s.slice(0, tail.index) + ((p[0] << 8) | p[1]).toString(16) + ":" + ((p[2] << 8) | p[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  function groups(t) {
    if (!t) return [];
    const out = t.split(":").map(function (g) { return /^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN; });
    return out.some(function (n) { return Number.isNaN(n); }) ? null : out;
  }
  const head = groups(halves[0]);
  const tailG = halves.length === 2 ? groups(halves[1]) : [];
  if (head === null || tailG === null) return null;
  let all;
  if (halves.length === 2) {
    if (head.length + tailG.length > 7) return null;
    all = head.concat(Array(8 - head.length - tailG.length).fill(0), tailG);
  } else {
    if (head.length !== 8) return null;
    all = head;
  }
  const bytes = [];
  for (const g of all) bytes.push(g >> 8, g & 255);
  return bytes;
}
function __isPrivateIp(host) {
  if (/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some(function (n) { return n > 255; })) return true;
    return __v4Private(parts);
  }
  if (host.indexOf(":") === -1) return false;
  const b = __v6Bytes(host);
  if (!b) return true;
  function zeros(from, to) { for (let i = from; i < to; i++) if (b[i] !== 0) return false; return true; }
  if (zeros(0, 10) && b[10] === 255 && b[11] === 255) return __v4Private(b.slice(12));
  if (zeros(0, 16)) return true;
  if (zeros(0, 15) && b[15] === 1) return true;
  if (b[0] === 254 && (b[1] & 192) === 128) return true;
  if ((b[0] & 254) === 252) return true;
  if (b[0] === 255) return true;
  if (b[0] === 254 && (b[1] & 192) === 192) return true;
  if (b[0] === 0 && b[1] === 100 && b[2] === 255 && b[3] === 155 && zeros(4, 12)) return __v4Private(b.slice(12));
  if (b[0] === 0 && b[1] === 100 && b[2] === 255 && b[3] === 155 && b[4] === 0 && b[5] === 1) return true;
  if (b[0] === 32 && b[1] === 2) return __v4Private(b.slice(2, 6));
  if (b[0] === 32 && b[1] === 1 && b[2] === 13 && b[3] === 184) return true;
  if (b[0] === 63 && (b[1] & 240) === 240) return true;
  if (b[0] === 1 && b[1] === 0 && zeros(2, 8)) return true;
  if (b[0] === 32 && b[1] === 1 && b[2] < 2) return true;
  if (b[0] === 95 && b[1] === 0) return true;
  if (zeros(0, 12)) return __v4Private(b.slice(12));
  return false;
}
function __blockedHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\\[|\\]$/g, "").replace(/\\.+$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  return __isPrivateIp(host);
}
function __validateFinal(target, relayPath) {
  if (!target) return { status: 400, error: "Missing x-relay-target header" };
  if (!relayPath || relayPath[0] !== "/") return { status: 400, error: "x-relay-path must start with /" };
  let t;
  try { t = new URL(target); } catch (e) { return { status: 400, error: "Invalid target" }; }
  if (t.protocol !== "http:" && t.protocol !== "https:") return { status: 400, error: "Invalid target scheme" };
  if (t.username || t.password) return { status: 400, error: "Target userinfo not allowed" };
  let f;
  try { f = new URL(t.origin + relayPath); } catch (e) { return { status: 400, error: "Invalid final URL" }; }
  if (f.protocol !== "http:" && f.protocol !== "https:") return { status: 400, error: "Invalid final scheme" };
  if (f.username || f.password) return { status: 400, error: "Final userinfo not allowed" };
  if (f.origin !== t.origin) return { status: 400, error: "Relay path must not change origin" };
  if (__blockedHost(f.hostname)) return { status: 403, error: "Private target blocked" };
  return { url: f.toString() };
}
function __nominated(entries) {
  const out = new Set();
  for (const pair of entries) {
    if (pair[0].toLowerCase() === "connection") {
      for (const token of String(pair[1]).split(",")) {
        const t = token.trim().toLowerCase();
        if (t) out.add(t);
      }
    }
  }
  return out;
}
function __stripRequest(entries) {
  const nominated = __nominated(entries);
  const out = new Headers();
  // Cap dihitung SEBELUM strip (header ter-strip tetap membebani
  // parser) dan dalam byte UTF-8, bukan karakter.
  const enc = new TextEncoder();
  let bytes = 0;
  for (const pair of entries) {
    bytes += enc.encode(String(pair[0])).length + enc.encode(String(pair[1])).length + 4;
  }
  if (entries.length > 128 || bytes > 65536) return null;
  for (const pair of entries) {
    const lower = pair[0].toLowerCase();
    if (__REQ_STRIP.indexOf(lower) !== -1 || nominated.has(lower)) continue;
    if (lower.startsWith("x-relay-") || lower.startsWith("x-forwarded-")) continue;
    if (lower.startsWith("cf-") || lower.startsWith("x-vercel-") || lower.startsWith("x-nf-")) continue;
    out.append(pair[0], pair[1]);
  }
  return out;
}
function __stripResponse(headers) {
  const entries = Array.from(headers.entries());
  const nominated = __nominated(entries);
  const out = new Headers();
  for (const pair of entries) {
    const lower = pair[0].toLowerCase();
    if (__RES_STRIP.indexOf(lower) !== -1 || nominated.has(lower)) continue;
    if (lower === "set-cookie") continue;
    out.append(pair[0], pair[1]);
  }
  // Connection: set-cookie ternominasi = hop-by-hop, jangan re-append.
  if (!nominated.has("set-cookie")) {
    const cookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    if (cookies.length) {
      for (const c of cookies) out.append("set-cookie", c);
    } else {
      for (const pair of entries) if (pair[0].toLowerCase() === "set-cookie") out.append("set-cookie", pair[1]);
    }
  }
  return out;
}
function __capStream(body, maxBytes, flag) {
  if (!body || typeof body.getReader !== "function") return body;
  const reader = body.getReader();
  let total = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const r = await reader.read();
        if (r.done) { controller.close(); return; }
        total += r.value && r.value.byteLength ? r.value.byteLength : 0;
        if (total > maxBytes) {
          flag.exceeded = true;
          try { await reader.cancel(); } catch (e) {}
          controller.error(new Error("body exceeds cap"));
          return;
        }
        controller.enqueue(r.value);
      } catch (e) { controller.error(e); }
    },
    async cancel(reason) { try { await reader.cancel(reason); } catch (e) {} },
  });
}
function __timeoutSignal() {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(240000);
  const ctrl = new AbortController();
  setTimeout(function () { ctrl.abort(); }, 240000);
  return ctrl.signal;
}
async function __handle(req) {
  const auth = await __auth(req.headers.get("x-relay-secret") || "");
  if (auth === 503) return __json(503, "Relay secret not configured");
  if (auth !== 0) return __json(401, "Unauthorized relay");
  const checked = __validateFinal(req.headers.get("x-relay-target"), req.headers.get("x-relay-path") || "/");
  if (!checked.url) return __json(checked.status, checked.error);
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > 67108864) return __json(413, "Request body too large");
  const headers = __stripRequest(Array.from(req.headers.entries()));
  if (!headers) return __json(431, "Request Header Fields Too Large");
  const flag = { exceeded: false };
  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.body;
  let response;
  try {
    response = await fetch(checked.url, {
      redirect: "manual",
      method: req.method,
      headers: headers,
      body: hasBody ? __capStream(req.body, 67108864, flag) : undefined,
      duplex: hasBody ? "half" : undefined,
      signal: __timeoutSignal(),
    });
  } catch (e) {
    if (flag.exceeded) return __json(413, "Request body too large");
    return __json(502, "Relay fetch failed");
  }
  const contentType = response.headers.get("content-type") || "";
  const isSse = contentType.indexOf("text/event-stream") !== -1;
  const resDeclared = Number(response.headers.get("content-length") || 0);
  if (!isSse && resDeclared > 104857600) {
    try { await response.body.cancel(); } catch (e) {}
    return __json(502, "Upstream response too large");
  }
  const resFlag = { exceeded: false };
  const body = !isSse && response.body ? __capStream(response.body, 104857600, resFlag) : response.body;
  return new Response(body, { status: response.status, headers: __stripResponse(response.headers) });
}
`;

const NETLIFY_ADAPTER = `
exports.handler = async (event) => {
  const headers = {};
  for (const pair of Object.entries(event.headers || {})) headers[pair[0].toLowerCase()] = pair[1];
  const reply = function (statusCode, error) {
    return { statusCode: statusCode, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: error }) };
  };
  const auth = await __auth(headers["x-relay-secret"] || "");
  if (auth === 503) return reply(503, "Relay secret not configured");
  if (auth !== 0) return reply(401, "Unauthorized relay");
  const checked = __validateFinal(headers["x-relay-target"], headers["x-relay-path"] || "/");
  if (!checked.url) return reply(checked.status, checked.error);
  const forwardHeaders = __stripRequest(Object.entries(event.headers || {}));
  if (!forwardHeaders) return reply(431, "Request Header Fields Too Large");
  const method = event.httpMethod || "GET";
  let body;
  if (method !== "GET" && method !== "HEAD" && event.body) {
    body = event.isBase64Encoded ? Buffer.from(event.body, "base64") : event.body;
    const size = typeof body === "string" ? Buffer.byteLength(body) : body.length;
    if (size > 67108864) return reply(413, "Request body too large");
  }
  let upstream;
  try {
    upstream = await fetch(checked.url, {
      redirect: "manual",
      method: method,
      headers: forwardHeaders,
      body: body,
      signal: __timeoutSignal(),
    });
  } catch (e) {
    return reply(502, "Relay fetch failed");
  }
  const stripped = __stripResponse(upstream.headers);
  const responseHeaders = {};
  stripped.forEach(function (value, key) { if (key !== "set-cookie") responseHeaders[key] = value; });
  // Cookies dari hasil strip (bukan upstream mentah) supaya nominasi
  // Connection: set-cookie tidak bypass lewat multiValueHeaders.
  const cookies = typeof stripped.getSetCookie === "function"
    ? stripped.getSetCookie()
    : Array.from(stripped.entries()).filter(function (p) { return p[0].toLowerCase() === "set-cookie"; }).map(function (p) { return p[1]; });
  const contentType = upstream.headers.get("content-type") || "";
  const isText = new RegExp("^(text/|[^;]*json|[^;]*event-stream|[^;]*javascript|[^;]*xml|[^;]*urlencoded)", "i").test(contentType);
  const flag = { exceeded: false };
  const capped = __capStream(upstream.body, 33554432, flag);
  const chunks = [];
  let total = 0;
  try {
    if (capped) {
      for await (const chunk of capped) { chunks.push(Buffer.from(chunk)); total += chunk.byteLength; }
    }
  } catch (e) {
    if (flag.exceeded) return reply(502, "Upstream response too large");
    return reply(502, "Relay fetch failed");
  }
  const rawBody = Buffer.concat(chunks, total);
  const out = {
    statusCode: upstream.status,
    headers: responseHeaders,
    body: isText ? rawBody.toString("utf8") : rawBody.toString("base64"),
    isBase64Encoded: !isText,
  };
  if (cookies.length) out.multiValueHeaders = { "set-cookie": cookies };
  return out;
};
`;

export function buildRelayCode(platform) {
  switch (platform) {
    case "vercel":
      return `export const config = { runtime: "edge" };\n${RELAY_CORE}\nexport default async function handler(req) { return __handle(req); }\n`;
    case "cloudflare":
      return `${RELAY_CORE}\nexport default { async fetch(request, env, ctx) { return __handle(request); } };\n`;
    case "deno":
      return `${RELAY_CORE}\nDeno.serve(async (request) => __handle(request));\n`;
    case "netlify":
      return `${RELAY_CORE}\n${NETLIFY_ADAPTER}`;
    default:
      throw new Error(`Unknown relay platform: ${platform}`);
  }
}
