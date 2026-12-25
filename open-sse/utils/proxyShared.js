// Shared relay/proxy hardening helpers (SSRF batch 2): masking
// relay_secret, NO_PROXY matching, header strip/cap, streaming body cap.
// Satu implementasi dipakai proxyFetch, ssrfGuard, route proxy-pools,
// chatCore log, providerConnectionResponse, headroom proxy — supaya
// klasifikasinya tidak drift antar salinan.
import { isPrivateIp } from "./privateIp.js";
import { inheritNoReplay } from "./noReplay.js";
import dns from "node:dns";
import { isIP } from "node:net";

export const RELAY_SECRET_RE = /^[0-9a-f]{48}$/;
export const MAX_HEADERS = 128;
export const MAX_HEADER_BYTES = 64 * 1024;

// ─── Masking relay_secret ─────────────────────────────────────────────
// Nama parameter bisa ter-encode (%72elay%5Fsecret dsb): pola menerima
// tiap karakter sebagai literal atau %XX.
function encodedNamePattern(name) {
  return [...name].map((ch) => {
    const hex = ch.charCodeAt(0).toString(16).padStart(2, "0");
    // Literal, %XX, atau double-encoded %25XX.
    return `(?:${ch}|%${hex}|%25${hex})`;
  }).join("");
}
const RELAY_SECRET_PARAM_RE = new RegExp(
  `(${encodedNamePattern("relay_secret")}=)[^&\\s#;]*`, "gi",
);
// Jalur non-URL: JSON ("relay_secret":"..."), header
// (x-relay-secret: ...), termasuk nama ter-encode + quote ter-escape.
const RELAY_SECRET_JSON_RE = new RegExp(
  `((?:\\\\?["'])?(?:${encodedNamePattern("relay_secret")}|${encodedNamePattern("x-relay-secret")})(?:\\\\?["'])?\\s*:\\s*(?:\\\\?["'])?)[^\\s"',;}\\]\\\\]+`,
  "gi",
);
const RELAY_SECRET_HEADER_RE = new RegExp(
  `(${encodedNamePattern("x-relay-secret")}\\s*[:=]\\s*(?:\\\\?["'])?)[^\\s"',;}\\]\\\\]+`,
  "gi",
);
const USERINFO_RE = /(\/\/)[^/@\s]+@/g;

function maskRelaySecretText(raw) {
  return raw
    .replace(RELAY_SECRET_JSON_RE, "$1***")
    .replace(RELAY_SECRET_HEADER_RE, "$1***")
    .replace(RELAY_SECRET_PARAM_RE, "$1***")
    .replace(USERINFO_RE, "$1***@");
}

export function maskRelaySecret(value) {
  const raw = String(value ?? "");
  if (!raw) return raw;
  try {
    const u = new URL(raw);
    let changed = false;
    if (u.username || u.password) { u.username = "***"; u.password = ""; changed = true; }
    // searchParams men-decode nama ter-encode; set SEMUA kemunculan.
    const keys = [...u.searchParams.keys()];
    if (keys.some((k) => k.toLowerCase() === "relay_secret")) {
      const rebuilt = new URLSearchParams();
      for (const [k, v] of u.searchParams.entries()) {
        rebuilt.append(k, k.toLowerCase() === "relay_secret" ? "***" : v);
      }
      u.search = rebuilt.toString();
      changed = true;
    }
    if (u.hash && /relay/i.test(u.hash)) {
      const maskedHash = u.hash.replace(RELAY_SECRET_PARAM_RE, "$1***");
      if (maskedHash !== u.hash) { u.hash = maskedHash; changed = true; }
    }
    if (changed) return maskRelaySecretText(u.toString());
    // URL utuh tanpa secret di komponennya masih bisa memuat pola
    // JSON/header di query/fragment ter-encode dsb.
    return maskRelaySecretText(raw);
  } catch {
    // Bukan URL utuh (log line / pesan error / JSON / header): regex global.
    return maskRelaySecretText(raw);
  }
}

export function sanitizeRelayError(error) {
  const msg = error?.message || String(error ?? "");
  return maskRelaySecret(msg);
}

export function assertRelayDeployCode(code, secret) {
  if (!RELAY_SECRET_RE.test(String(secret || ""))) {
    throw new Error("Relay secret must be 48 lowercase hex characters");
  }
  if (String(code).includes("__RELAY_SECRET__")) {
    throw new Error("Relay code still contains __RELAY_SECRET__ placeholder");
  }
  return code;
}

// ─── Host literal classification ──────────────────────────────────────
export function normalizeHostname(hostname) {
  return String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

export function isPrivateHostLiteral(hostname) {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")
      || host.endsWith(".local") || host.endsWith(".internal")) return true;
  // Hanya literal IP yang diklasifikasikan byte-based; hostname biasa
  // (fc.example.com) bukan IP dan tidak diblokir di sini.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return isPrivateIp(host);
  return false;
}

// Whitelist sempit allowance relay lokal (http + target privat):
// HANYA loopback, RFC1918, ULA, localhost/.local. Metadata/link-local
// (169.254, fe80::/10), multicast, CGNAT, .internal, dokumentasi,
// benchmarking dsb BUKAN LAN tepercaya walau isPrivateIp=true.
export function isLoopbackOrLanHost(hostname) {
  const host = normalizeHostname(hostname);
  if (host === "localhost" || host.endsWith(".localhost")
      || host.endsWith(".local")) return true;
  const bytes = ipToBytes(host);
  if (!bytes) return false;
  if (bytes.length === 4) {
    const [a, b] = bytes;
    return a === 127
      || a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168);
  }
  // IPv4-mapped ::ffff:a.b.c.d dinilai dari IPv4 tertanamnya.
  if (bytes.slice(0, 10).every((x) => x === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    const [a, b] = bytes.slice(12);
    return a === 127 || a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168);
  }
  if (bytes.slice(0, 15).every((x) => x === 0) && bytes[15] === 1) return true; // ::1
  return (bytes[0] & 0xfe) === 0xfc; // fc00::/7 ULA
}

// ─── NO_PROXY satu implementasi ───────────────────────────────────────
// Pola: "*", "*.example.com", ".example.com", "example.com" (exact +
// subdomain), "host:port" (port wajib cocok; port default skema ikut),
// CIDR IPv4/IPv6 untuk target IP literal. Trailing dot dinormalisasi
// di host maupun pola.
function ipToBytes(ip) {
  const v = normalizeHostname(ip);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) {
    const parts = v.split(".").map(Number);
    return parts.some((n) => n > 255) ? null : parts;
  }
  if (!v.includes(":")) return null;
  let s = v.split("%")[0];
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const p = tail[1].split(".").map(Number);
    if (p.some((n) => n > 255)) return null;
    s = `${s.slice(0, tail.index)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (t) => (!t ? [] : t.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const head = groups(halves[0]);
  const tailG = halves.length === 2 ? groups(halves[1]) : [];
  if ([...head, ...tailG].some(Number.isNaN)) return null;
  let all;
  if (halves.length === 2) {
    if (head.length + tailG.length > 7) return null;
    all = [...head, ...Array(8 - head.length - tailG.length).fill(0), ...tailG];
  } else {
    if (head.length !== 8) return null;
    all = head;
  }
  return all.flatMap((g) => [g >> 8, g & 0xff]);
}

function cidrMatches(host, pattern) {
  const slash = pattern.lastIndexOf("/");
  if (slash === -1) return false;
  const base = ipToBytes(pattern.slice(0, slash));
  const target = ipToBytes(host);
  const bits = Number(pattern.slice(slash + 1));
  if (!base || !target || base.length !== target.length) return false;
  if (!Number.isInteger(bits) || bits < 0 || bits > base.length * 8) return false;
  for (let i = 0; i < bits; i++) {
    const byte = i >> 3;
    const mask = 0x80 >> (i & 7);
    if ((base[byte] & mask) !== (target[byte] & mask)) return false;
  }
  return true;
}

export function shouldBypassByNoProxy(targetUrl, noProxyValue) {
  const noProxy = String(noProxyValue ?? "").trim();
  if (!noProxy) return false;
  let parsed;
  try { parsed = new URL(targetUrl); } catch { return false; }
  const hostname = normalizeHostname(parsed.hostname);
  const port = parsed.port
    ? Number(parsed.port)
    : (parsed.protocol === "https:" ? 443 : parsed.protocol === "http:" ? 80 : null);

  return noProxy.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean)
    .some((rawPattern) => {
      let pattern = rawPattern.replace(/\.+$/, "");
      if (pattern === "*") return true;
      if (pattern.includes("/")) {
        // CIDR berport: 10.0.0.0/8:443, fd00::/8:443, [fd00::]/8:443.
        // Hanya pisahkan port bila sesudah "/" ada bits lalu :port;
        // CIDR polos fd00::/8 tidak cocok pola ini (berakhir bits).
        const portSplit = pattern.match(/^(.+\/\d+):(\d+)$/);
        if (portSplit) {
          if (Number(portSplit[2]) !== port) return false;
          pattern = portSplit[1].replace(/^\[(.+)\](\/\d+)$/, "$1$2");
        }
        return cidrMatches(hostname, pattern);
      }
      // Pola berport: host:port (IPv6 pola ditulis [..]:port).
      let patternPort = null;
      const bracketPort = pattern.match(/^\[(.+)\]:(\d+)$/);
      const plainPort = pattern.match(/^([^:]+):(\d+)$/);
      if (bracketPort) { pattern = bracketPort[1]; patternPort = Number(bracketPort[2]); }
      else if (plainPort) { pattern = plainPort[1].replace(/\.+$/, ""); patternPort = Number(plainPort[2]); }
      if (patternPort !== null && patternPort !== port) return false;
      if (pattern === "*") return true; // *:443 dsb
      pattern = normalizeHostname(pattern);
      if (pattern.startsWith("*.")) pattern = pattern.slice(1); // -> .example.com
      if (pattern.startsWith(".")) {
        return hostname.endsWith(pattern) || hostname === pattern.slice(1);
      }
      return hostname === pattern || hostname.endsWith(`.${pattern}`);
    });
}

// ─── Header strip + cap ───────────────────────────────────────────────
const REQUEST_STRIP = new Set([
  "connection", "keep-alive", "proxy-connection", "proxy-authenticate",
  "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade",
  "host", "content-length", "accept-encoding",
  "forwarded", "x-real-ip", "via",
]);
const RESPONSE_STRIP = new Set([
  "connection", "keep-alive", "proxy-connection", "proxy-authenticate",
  "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade",
  "content-length", "content-encoding",
]);

function nominatedHeaders(entries) {
  const nominated = new Set();
  for (const [k, v] of entries) {
    if (k.toLowerCase() === "connection") {
      for (const token of String(v).split(",")) {
        const t = token.trim().toLowerCase();
        if (t) nominated.add(t);
      }
    }
  }
  return nominated;
}

export function headerEntries(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) return headers.map(([k, v]) => [String(k), String(v)]);
  // Duck-typing, BUKAN instanceof Headers global: transport asli
  // (rawFetch) memakai Headers paket undici, salinan beda dari global
  // Node — instanceof false, Object.entries kosong, strip proxy/relay
  // membuang semua header kecuali set-cookie (location hilang,
  // redirect manual tidak bisa diikuti). Objek polos berheader
  // entries/get (nilai string) tidak ikut jalur ini.
  if (typeof headers.entries === "function" && typeof headers.get === "function") {
    try {
      return [...headers.entries()].map(([k, v]) => [String(k), String(v)]);
    } catch { /* jatuh ke objek polos di bawah */ }
  }
  return Object.entries(headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : String(v)]);
}

const headerEncoder = new TextEncoder();
export function assertHeaderCap(entries) {
  let bytes = 0;
  // Byte UTF-8 sungguhan, bukan jumlah karakter (multibyte lolos cap
  // karakter tapi meledak di wire).
  for (const [k, v] of entries) {
    bytes += headerEncoder.encode(String(k)).length
      + headerEncoder.encode(String(v)).length + 4;
  }
  if (entries.length > MAX_HEADERS || bytes > MAX_HEADER_BYTES) {
    const err = new Error(`431 Request Header Fields Too Large: ${entries.length} headers, ${bytes} bytes`);
    err.status = 431;
    err.code = "HEADER_TOO_LARGE";
    throw err;
  }
}

// Strip satu set request; kredensial provider (authorization/cookie/
// x-api-key/custom) tetap diteruskan. Mengembalikan Headers baru.
export function stripRequestHeaders(headers, { extraStrip = [] } = {}) {
  const entries = headerEntries(headers);
  const nominated = nominatedHeaders(entries);
  const extra = new Set(extraStrip.map((h) => h.toLowerCase()));
  const out = new Headers();
  for (const [k, v] of entries) {
    const lower = k.toLowerCase();
    if (REQUEST_STRIP.has(lower) || nominated.has(lower) || extra.has(lower)) continue;
    if (lower.startsWith("x-relay-") || lower.startsWith("x-forwarded-")) continue;
    if (lower.startsWith("cf-") || lower.startsWith("x-vercel-") || lower.startsWith("x-nf-")) continue;
    out.append(k, v);
  }
  return out;
}

// Strip response hop-by-hop + nominasi + content-length/encoding selalu
// (body sudah terdekompresi transport). set-cookie multi-value
// dipertahankan kecuali keepSetCookie=false (headroom membuang).
export function stripResponseHeaders(headers, { keepSetCookie = true } = {}) {
  const entries = headerEntries(headers);
  const nominated = nominatedHeaders(entries);
  const out = new Headers();
  const setCookies = typeof headers?.getSetCookie === "function" ? headers.getSetCookie() : null;
  for (const [k, v] of entries) {
    const lower = k.toLowerCase();
    if (RESPONSE_STRIP.has(lower) || nominated.has(lower)) continue;
    if (lower === "set-cookie") continue; // ditangani multi-value di bawah
    out.append(k, v);
  }
  // Connection: set-cookie = hop-by-hop ternominasi: jangan re-append
  // lewat jalur multi-value di bawah.
  if (keepSetCookie && !nominated.has("set-cookie")) {
    if (setCookies?.length) for (const c of setCookies) out.append("set-cookie", c);
    else {
      for (const [k, v] of entries) if (k.toLowerCase() === "set-cookie") out.append("set-cookie", v);
    }
  }
  return out;
}

// ─── Streaming body cap ───────────────────────────────────────────────
// Hitung chunk terdekompresi (yang terlihat reader), lewat cap ->
// cancel reader + error. Pola batch 1b.
export function capBodyStream(body, maxBytes, label = "body") {
  if (!body || typeof body.getReader !== "function" || !Number.isFinite(maxBytes) || body.locked) return body;
  const reader = body.getReader();
  let total = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        total += value?.byteLength ?? value?.length ?? 0;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          controller.error(Object.assign(new Error(`${label} exceeds cap of ${maxBytes} bytes (too large)`), { code: "RESPONSE_TOO_LARGE", nonRetryable: true }));
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel(reason) { await reader.cancel(reason).catch(() => {}); },
  });
}

export async function readBodyBytesCapped(body, maxBytes, label = "body") {
  if (!body) return new Uint8Array(0);
  const capped = capBodyStream(body, maxBytes, label);
  const chunks = [];
  let total = 0;
  for await (const chunk of capped) { chunks.push(chunk); total += chunk.byteLength; }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

export async function readBodyTextCapped(response, maxBytes, label = "response body") {
  if (!response?.body) return "";
  const bytes = await readBodyBytesCapped(response.body, maxBytes, label);
  return new TextDecoder().decode(bytes);
}

// ─── SSRF3 connect guard (executor hop awal + proxyFetch direct) ──────
// Mode "public-only": semua IP connect wajib publik. Mode
// "non-metadata": privat/lokal terkonfigurasi boleh, metadata tidak
// pernah. Pola guarded-lookup diadopsi dari OmniRoute (validasi alamat
// yang sama dengan yang dipakai connect, bukan cek DNS terpisah).
export function blockedUrlError(message, code = null) {
  return Object.assign(new Error(`Blocked URL: ${message}`), {
    nonRetryable: true,
    ...(code ? { code } : {}),
  });
}
const METADATA_HOSTNAMES = new Set(["metadata.google.internal", "metadata.goog"]);
export function isMetadataIp(address) {
  const bytes = ipToBytes(String(address || ""));
  if (!bytes) return false;
  // 169.254/16 link-local metadata + Alibaba Cloud 100.100.100.200.
  const isMetadataV4 = (b) => (b[0] === 169 && b[1] === 254)
    || (b[0] === 100 && b[1] === 100 && b[2] === 100 && b[3] === 200);
  if (bytes.length === 4) return isMetadataV4(bytes);
  // fd00:ec2::254 (AWS IMDS IPv6)
  if (bytes[0]===0xfd && bytes[1]===0x00 && bytes[2]===0x0e && bytes[3]===0xc2
      && bytes.slice(4,14).every((x)=>x===0) && bytes[14]===0x02 && bytes[15]===0x54) return true;
  // IPv4-mapped / NAT64 / 6to4 / v4-compatible: nilai IPv4 tertanam.
  const embedded = isMetadataV4;
  if (bytes.slice(0,10).every((x)=>x===0) && bytes[10]===0xff && bytes[11]===0xff) return embedded(bytes.slice(12));
  if (bytes[0]===0 && bytes[1]===0x64 && bytes[2]===0xff && bytes[3]===0x9b
      && bytes.slice(4,12).every((x)=>x===0)) return embedded(bytes.slice(12));
  // NAT64 local-use 64:ff9b:1::/48 (RFC 6052 /48 embedding): IPv4 di
  // byte 6-9; bentuk ekor byte 12-15 juga ditolak (translator lokal
  // beda-beda, metadata tidak pernah sah di keduanya).
  if (bytes[0]===0 && bytes[1]===0x64 && bytes[2]===0xff && bytes[3]===0x9b
      && bytes[4]===0 && bytes[5]===1) {
    return embedded(bytes.slice(6,10)) || embedded(bytes.slice(12));
  }
  if (bytes[0]===0x20 && bytes[1]===0x02) return embedded(bytes.slice(2,6));
  if (bytes.slice(0,12).every((x)=>x===0)) return embedded(bytes.slice(12));
  return false;
}
export function isMetadataHost(hostname) {
  const host = normalizeHostname(hostname);
  if (METADATA_HOSTNAMES.has(host)) return true;
  return isIP(host) ? isMetadataIp(host) : false;
}
export function isLocalHostname(hostname) {
  const host = normalizeHostname(hostname);
  return host === "localhost" || host.endsWith(".localhost")
    || host.endsWith(".local") || host.endsWith(".internal");
}
// Mode guard untuk hop awal terkonfigurasi operator: hostname non-lokal
// public-only (rebinding ke privat diblokir), lokal/literal privat
// non-metadata (self-hosted sah). Env opt-in menurunkan hostname
// operator (mis. NAS LAN bernama publik) ke non-metadata; metadata
// tetap diblokir di kedua mode.
export function connectGuardModeForUrl(rawUrl, env = process.env) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw blockedUrlError("invalid URL"); }
  const host = normalizeHostname(parsed.hostname);
  if (isIP(host) || isLocalHostname(host)) return "non-metadata";
  if (env?.YUR_ALLOW_PRIVATE_PROVIDER_HOSTNAMES === "1") return "non-metadata";
  return "public-only";
}
// dns.lookup pengganti untuk undici Agent connect.lookup: resolve
// SEKALI (all:true), validasi SEMUA alamat, callback alamat yang sama.
// Campuran publik+privat / kosong / malformed = Blocked nonRetryable;
// error DNS murni diteruskan apa adanya (retryable).
export function createGuardedLookup(mode, lookupImpl = dns.lookup) {
  return (hostname, options, callback) => {
    if (typeof options === "function") { callback = options; options = {}; }
    const host = normalizeHostname(hostname);
    if (isMetadataHost(host)) return callback(blockedUrlError("metadata host"));
    lookupImpl(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!Array.isArray(addresses) || addresses.length === 0) {
        return callback(blockedUrlError("DNS resolution failed (empty)"));
      }
      for (const entry of addresses) {
        const address = entry?.address;
        const family = entry?.family;
        if (typeof address !== "string" || (family !== 4 && family !== 6) || isIP(address) !== family) {
          return callback(blockedUrlError("DNS resolution malformed address"));
        }
        if (isMetadataIp(address)) return callback(blockedUrlError("hostname resolves to metadata host"));
        if (mode === "public-only" && isPrivateIp(address)) {
          return callback(blockedUrlError("hostname resolves to an internal host"));
        }
      }
      const list = options?.family
        ? addresses.filter((a) => a.family === options.family) : addresses;
      if (list.length === 0) {
        return callback(Object.assign(new Error("getaddrinfo ENOTFOUND guarded"), { code: "ENOTFOUND" }));
      }
      if (options?.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}
// Body guard executor: deadline total (bukan idle) + cap streaming.
// Lewat salah satu: cancel reader + error berkode, nonRetryable.
export function guardBodyStream(body, { maxBytes = 0, deadlineMs = 0 } = {}) {
  if (!body || typeof body.getReader !== "function" || body.locked) return body;
  if (!(maxBytes > 0) && !(deadlineMs > 0)) return body;
  const reader = body.getReader();
  let total = 0;
  let timer = null;
  let deadlineError = null;
  return new ReadableStream({
    start(controller) {
      if (deadlineMs > 0) {
        timer = setTimeout(() => {
          deadlineError = Object.assign(
            new Error(`response body deadline ${deadlineMs}ms exceeded`),
            { code: "RESPONSE_BODY_TIMEOUT", nonRetryable: true },
          );
          reader.cancel(deadlineError).catch(() => {});
          try { controller.error(deadlineError); } catch { /* sudah tertutup */ }
        }, deadlineMs);
      }
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (deadlineError) return;
        if (done) { clearTimeout(timer); controller.close(); return; }
        total += value?.byteLength ?? value?.length ?? 0;
        if (maxBytes > 0 && total > maxBytes) {
          clearTimeout(timer);
          await reader.cancel().catch(() => {});
          controller.error(Object.assign(
            new Error(`response body exceeds cap of ${maxBytes} bytes (too large)`),
            { code: "RESPONSE_TOO_LARGE", nonRetryable: true },
          ));
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        clearTimeout(timer);
        if (!deadlineError) controller.error(err);
      }
    },
    async cancel(reason) { clearTimeout(timer); await reader.cancel(reason).catch(() => {}); },
  });
}

// Bangun ulang Response dengan body/header baru TANPA syarat
// instanceof: transport asli memakai undici paket, sedangkan
// Response global Node salinan undici lain — instanceof false,
// dan fallback spread {...res, body} membuang status/ok/headers/
// json (properti Response hidup di prototype, bukan own property).
// Duck-typing status/statusText/headers; status null-body
// (204/205/304) wajib body null (Response init throw bila stream),
// body asal di-cancel supaya socket tidak tertahan. url/
// redirected/type tidak bisa lewat Response init: dipasang
// best-effort defineProperty (read-only di prototype).
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
export function rebuildResponse(res, body, headers = res?.headers) {
  const status = Number.isInteger(res?.status) ? res.status : 200;
  const nullBody = NULL_BODY_STATUSES.has(status);
  if (nullBody && body && typeof body.cancel === "function") {
    body.cancel().catch(() => {});
  }
  const initBody = nullBody ? null : (body ?? null);
  // Response init hanya menerima status 200-599; di luar itu
  // (mis. 101 dari adapter) bangun 200 lalu timpa status/ok.
  const initStatus = status >= 200 && status <= 599 ? status : 200;
  let wrapped;
  try {
    wrapped = new Response(initBody, {
      status: initStatus, statusText: res?.statusText || "", headers,
    });
  } catch {
    // statusText/header tak valid menurut konstruktor global:
    // coba tanpa statusText, lalu header sebagai pasangan entri.
    try {
      wrapped = new Response(initBody, { status: initStatus, headers });
    } catch {
      const entries = headers && typeof headers.entries === "function"
        ? [...headers.entries()] : headers;
      wrapped = new Response(initBody, { status: initStatus, headers: entries });
    }
  }
  const preserve = { status, ok: status >= 200 && status <= 299 };
  for (const key of ["url", "redirected", "type"]) {
    if (res?.[key] !== undefined) preserve[key] = res[key];
  }
  for (const [key, value] of Object.entries(preserve)) {
    if (wrapped[key] === value) continue;
    try { Object.defineProperty(wrapped, key, { value }); } catch { /* read-only */ }
  }
  return inheritNoReplay(res, wrapped);
}
