// SSRF guard: block internal/private/metadata targets for server-side fetch.
//
// Three layers, each closing a distinct bypass class documented in #3714:
//   1. assertPublicUrl        - synchronous http/https-scheme + literal-IP/hostname
//                                checks (cheap, for immediate rejection of
//                                obviously-bad input at request-build time).
//   2. assertPublicUrlResolved - adds DNS resolution so a hostname that merely
//                                *resolves* to a private/loopback address (e.g. a
//                                nip.io/sslip.io wildcard-DNS domain, or an attacker's
//                                own domain pointed at 127.0.0.1) is also rejected.
//   3. fetchPublic             - wraps fetch() with manual redirect handling so a
//                                validated public URL can't 30x its way to an
//                                internal target without the redirect target being
//                                re-validated through layer 2 first.
//
// Layer 1 alone previously had matching bugs, not just missing coverage: hostname
// checks ran on the raw string without normalizing a trailing dot ("localhost."),
// and the IPv6 check only recognized one textual representation of an IPv4-mapped
// address (dotted "::ffff:a.b.c.d") while Node/WHATWG URL parsing can normalize the
// same address to hex form ("::ffff:7f00:1") — a mismatch, not an oversight.

import dns from "node:dns";

const BLOCKED_HOSTNAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_SUFFIXES = [".internal", ".local", ".localhost"];

// Parse dotted IPv4 to 32-bit integer, or null if not a valid IPv4 literal.
function ipv4ToInt(host) {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

// Private/reserved IPv4 ranges as [startInt, maskBits].
const BLOCKED_V4_RANGES = [
  [ipv4ToInt("0.0.0.0"), 8],
  [ipv4ToInt("10.0.0.0"), 8],
  [ipv4ToInt("100.64.0.0"), 10], // CGNAT — also used by some cloud metadata proxies
  [ipv4ToInt("127.0.0.0"), 8],
  [ipv4ToInt("169.254.0.0"), 16], // includes 169.254.169.254 cloud metadata
  [ipv4ToInt("172.16.0.0"), 12],
  [ipv4ToInt("192.168.0.0"), 16],
  [ipv4ToInt("192.0.0.0"), 24],
  [ipv4ToInt("198.18.0.0"), 15],
  [ipv4ToInt("240.0.0.0"), 4],
  [ipv4ToInt("192.0.2.0"), 24], // TEST-NET-1
  [ipv4ToInt("198.51.100.0"), 24], // TEST-NET-2
  [ipv4ToInt("203.0.113.0"), 24], // TEST-NET-3
];

function isBlockedIpv4Int(ip) {
  return BLOCKED_V4_RANGES.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (ip & mask) === (base & mask);
  });
}

function isBlockedIpv4(host) {
  const ip = ipv4ToInt(host);
  if (ip === null) return false;
  return isBlockedIpv4Int(ip);
}

function parseHextets(s) {
  if (s === "") return [];
  const segs = s.split(":");
  const out = [];
  for (const seg of segs) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    out.push(parseInt(seg, 16));
  }
  return out;
}

// Parse any textual IPv6 representation (including an embedded dotted-IPv4 tail,
// "::" compression in any position, and full/partial forms) into 8 16-bit groups.
// Returns null if the string isn't a valid IPv6 literal. Parsing into groups once
// and reasoning about the numeric value — rather than pattern-matching the source
// string — is what makes this immune to "which textual form did the URL parser
// pick" bugs: "::ffff:127.0.0.1" and "::ffff:7f00:1" produce identical groups.
function parseIPv6ToGroups(rawHost) {
  let host = rawHost.toLowerCase();

  const v4TailMatch = host.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  let v4Groups = null;
  if (v4TailMatch) {
    const v4Int = ipv4ToInt(v4TailMatch[1]);
    if (v4Int === null) return null;
    v4Groups = [(v4Int >>> 16) & 0xffff, v4Int & 0xffff];
    host = host.slice(0, host.length - v4TailMatch[1].length);
    if (host.endsWith("::")) {
      // "::" compression marker itself — leave both colons, the removed IPv4
      // fills the gap it represents.
    } else if (host.endsWith(":")) {
      host = host.slice(0, -1); // was just the "prevgroup:ipv4" separator
    }
  }

  const doubleColonParts = host.split("::");
  if (doubleColonParts.length > 2) return null;

  let groups;
  if (doubleColonParts.length === 2) {
    const head = parseHextets(doubleColonParts[0]);
    const tail = parseHextets(doubleColonParts[1]);
    if (head === null || tail === null) return null;
    const v4Len = v4Groups ? v4Groups.length : 0;
    const missing = 8 - head.length - tail.length - v4Len;
    if (missing < 0) return null;
    groups = [...head, ...new Array(missing).fill(0), ...tail, ...(v4Groups || [])];
  } else {
    const all = parseHextets(host);
    if (all === null) return null;
    groups = [...all, ...(v4Groups || [])];
  }
  return groups.length === 8 ? groups : null;
}

function isBlockedIpv6Groups(g) {
  const isZero = (n) => g[n] === 0;
  // loopback ::1
  if ([0, 1, 2, 3, 4, 5, 6].every(isZero) && g[7] === 1) return true;
  // unspecified ::
  if (g.every((x) => x === 0)) return true;
  // multicast ff00::/8 + site-local fec0::/10
  if ((g[0] & 0xff00) === 0xff00) return true;
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // unique local fc00::/7
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // IPv4-mapped ::ffff:0:0/96 (0:0:0:0:0:ffff:a.b.c.d — the 0xffff marker is
  // group index 5) and NAT64 well-known prefix 64:ff9b::/96 — both embed a
  // real IPv4 address in the low 32 bits; check it against the same IPv4
  // blocklist regardless of which prefix wraps it.
  const low32 = ((g[6] << 16) | g[7]) >>> 0;
  if ([0, 1, 2, 3, 4].every(isZero) && g[5] === 0xffff) return isBlockedIpv4Int(low32);
  if (g[0] === 0x0064 && g[1] === 0xff9b && [2, 3, 4, 5].every(isZero)) return isBlockedIpv4Int(low32);
  // IPv4-compatible ::a.b.c.d/96 (deprecated, still parseable) — excludes :: and ::1
  // which already matched above.
  if ([0, 1, 2, 3, 4, 5].every(isZero) && low32 !== 0 && low32 !== 1) return isBlockedIpv4Int(low32);
  // NAT64 local-use 64:ff9b:1::/48, 6to4 2002::/16 (embedded v4 di grup 1-2),
  // doc/discard/special-use — predikat publik = global-unicast saja.
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;
  if (g[0] === 0x2002) return isBlockedIpv4Int(((g[1] << 16) | g[2]) >>> 0);
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32
  if ((g[0] & 0xfff0) === 0x3ff0) return true; // 3fff::/20
  if (g[0] === 0x0100 && [1, 2, 3].every(isZero)) return true; // 100::/64 discard
  if (g[0] === 0x2001 && g[1] < 0x0200) return true; // 2001::/23 special
  if (g[0] === 0x5f00) return true; // 5f00::/16 SRv6
  return false;
}

function normalizeHost(hostname) {
  // A trailing dot marks an FQDN and is semantically insignificant
  // ("localhost." and "localhost" are the same host) but was being compared
  // as a literal character, letting it slip past every string-based check.
  return hostname.toLowerCase().replace(/\.+$/, "");
}

function isBlockedHost(host) {
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return true;
  if (isBlockedIpv4(host)) return true;
  if (host.includes(":")) {
    const groups = parseIPv6ToGroups(host.replace(/^\[|\]$/g, ""));
    if (groups && isBlockedIpv6Groups(groups)) return true;
  }
  return false;
}

// Only http/https may ever be fetched server-side. Without this, a caller (or a
// redirect target) could hand fetch() another scheme (file:, ftp:, ws:, data:)
// that the host checks below were never written to reason about. Exported so
// callers with a local-host exemption can still enforce the scheme.
export function assertHttpUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Blocked URL: only http/https allowed");
  }
  return parsed;
}

// Throw if URL targets a non-public host by literal hostname/IP alone (no DNS
// resolution — see assertPublicUrlResolved for that). Caller should map to 400.
export function assertPublicUrl(rawUrl) {
  const parsed = assertHttpUrl(rawUrl);
  const host = normalizeHost(parsed.hostname);
  if (isBlockedHost(host)) throw new Error("Blocked URL: internal host");
}

// Async: assertPublicUrl plus DNS resolution of non-literal hostnames, so a
// domain that merely *resolves* to a private/loopback/metadata address (wildcard-DNS
// services like nip.io/sslip.io, or an attacker-controlled domain with an A record
// pointed at 127.0.0.1) is rejected too, not just IPs typed directly into the URL.
// Host-only variant for non-http proxy URLs (socks5:// etc.): same
// private/reserved + DNS checks, without the http/https scheme rule.
export async function assertPublicHostResolved(rawUrl) {
  const parsed = new URL(rawUrl);
  const host = normalizeHost(parsed.hostname);
  if (!host || isBlockedHost(host)) throw new Error("Blocked URL: internal host");
  const bracketless = host.replace(/^\[|\]$/g, "");
  if (ipv4ToInt(bracketless) !== null || bracketless.includes(":")) return;
  let addresses;
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch { return; }
  for (const { address, family } of addresses) {
    if (family === 4 ? isBlockedIpv4(address) : isBlockedIpv6Groups(parseIPv6ToGroups(address) || [])) {
      throw new Error("Blocked URL: hostname resolves to an internal host");
    }
  }
}

export async function assertPublicUrlResolved(rawUrl, { strictDns = false } = {}) {
  const parsed = assertHttpUrl(rawUrl);
  const host = normalizeHost(parsed.hostname);
  if (isBlockedHost(host)) throw new Error("Blocked URL: internal host");

  // Already a literal IPv4/IPv6 address — isBlockedHost above already covered it,
  // no DNS lookup applies (and dns.lookup would just echo it back anyway).
  const bracketless = host.replace(/^\[|\]$/g, "");
  if (ipv4ToInt(bracketless) !== null || bracketless.includes(":")) return;

  let addresses;
  try {
    let timer;
    try {
      addresses = await Promise.race([
        dns.promises.lookup(host, { all: true, verbatim: true }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("dns timeout")), 3000); timer.unref?.(); }),
      ]);
    } finally { clearTimeout(timer); }
  } catch {
    // Default fail-open: resolution failure isn't an SSRF signal by itself.
    // strictDns (redirect hop executor) fail-closed: DNS gagal saat cek
    // tidak boleh lolos lalu resolve privat saat fetch.
    if (strictDns) throw new Error("Blocked URL: DNS resolution failed");
    return;
  }
  for (const { address, family } of addresses) {
    if (family === 4 ? isBlockedIpv4(address) : isBlockedIpv6Groups(parseIPv6ToGroups(address) || [])) {
      throw new Error("Blocked URL: hostname resolves to an internal host");
    }
  }
}

// Credential headers native fetch() strips on a cross-origin redirect. Manual
// redirect handling must replicate that, or a public URL could 30x a validate
// probe (Bearer/x-api-key attached) to an attacker host and harvest the key.
const CREDENTIAL_HEADERS = ["authorization", "cookie", "x-api-key", "api-key", "x-goog-api-key", "private-token", "x-key", "xi-api-key", "x-subscription-token"];
// Cross-origin: cabut juga header generik berbau kredensial/identitas sesi
// (x-custom-token, x-session-*, *-secret, *-key) — daftar tetap saja bocor.
const CREDENTIAL_HEADER_RE = /(api[-_]?key|access[-_]?key|private[-_]?key|(^|[-_])key$|token|secret|cookie|credential|session|password|signature|bearer|(^|[-_])jwt($|[-_])|(^|[-_])auth($|[-_])|authorization)/i;
function stripCredentialHeaders(headers) {
  for (const name of [...headers.keys()]) {
    if (CREDENTIAL_HEADERS.includes(name) || CREDENTIAL_HEADER_RE.test(name) || name === "key") headers.delete(name);
  }
}
function assertNoDowngrade(currentUrl, nextUrl) {
  if (new URL(currentUrl).protocol === "https:" && new URL(nextUrl).protocol === "http:"
      && new URL(nextUrl).origin !== new URL(currentUrl).origin) {
    throw new Error("Blocked URL: https to http downgrade redirect");
  }
}

// fetch() with SSRF-safe manual redirect handling: each hop's target is
// re-validated through assertPublicUrlResolved (scheme + literal host + DNS)
// before being followed, so a validated public URL can't 30x its way to an
// internal target or a non-http(s) scheme. Bounded to maxRedirects hops
// (fetch's own default following behavior has no bound relevant here since we
// never let it auto-follow).
export async function fetchPublic(url, init = {}, { maxRedirects = 5 } = {}) {
  await assertPublicUrlResolved(url, { strictDns: true });
  let currentUrl = url;
  let currentInit = { ...init, headers: new Headers(init.headers) };
  for (let hop = 0; ; hop++) {
    const res = await fetch(currentUrl, { ...currentInit, redirect: "manual" });
    const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
    const location = isRedirect ? res.headers.get("location") : null;
    if (!location) return res;
    if (hop >= maxRedirects) throw new Error("Blocked URL: too many redirects");
    const nextUrl = new URL(location, currentUrl).toString();
    assertNoDowngrade(currentUrl, nextUrl);
    await assertPublicUrlResolved(nextUrl, { strictDns: true });
    await res.body?.cancel().catch(() => {});

    const headers = new Headers(currentInit.headers);
    if (new URL(nextUrl).origin !== new URL(currentUrl).origin) stripCredentialHeaders(headers);
    currentInit = { ...currentInit, headers };
    // 301/302/303 rewrite POST to GET and drop the body (fetch spec); 307/308
    // preserve method and body.
    const method = (currentInit.method || "GET").toUpperCase();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      if (method !== "GET" && method !== "HEAD") currentInit.method = "GET";
      delete currentInit.body;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    currentUrl = nextUrl;
  }
}

// Fetch ke baseUrl terkonfigurasi admin (boleh self-hosted privat), tapi
// redirect manual: target beda origin wajib publik (revalidasi DNS) dan
// header kredensial dicabut cross-origin — key tidak bocor ke host redirect,
// redirect ke metadata/LAN diblokir. Same-origin redirect tetap boleh.
export async function fetchConfigured(url, init = {}, { maxRedirects = 5 } = {}) {
  assertHttpUrl(url);
  const configuredOrigin = new URL(url).origin;
  let currentUrl = url;
  let leftConfigured = false;
  let currentInit = { ...init, headers: new Headers(init.headers) };
  for (let hop = 0; ; hop++) {
    const res = await fetch(currentUrl, { ...currentInit, redirect: "manual" });
    const location = [301,302,303,307,308].includes(res.status) ? res.headers.get("location") : null;
    if (!location) return res;
    if (hop >= maxRedirects) throw new Error("Blocked URL: too many redirects");
    const nextUrl = new URL(location, currentUrl).toString();
    assertHttpUrl(nextUrl);
    assertNoDowngrade(currentUrl, nextUrl);
    if (new URL(nextUrl).origin !== configuredOrigin) { leftConfigured = true; await assertPublicUrlResolved(nextUrl, { strictDns: true }); }
    else if (leftConfigured) await assertPublicUrlResolved(nextUrl, { strictDns: true }); // publik tidak boleh balik menembak origin privat terkonfigurasi
    await res.body?.cancel().catch(() => {});
    const headers = new Headers(currentInit.headers);
    if (new URL(nextUrl).origin !== new URL(currentUrl).origin) stripCredentialHeaders(headers);
    currentInit = { ...currentInit, headers };
    const method = (currentInit.method || "GET").toUpperCase();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      if (method !== "GET" && method !== "HEAD") currentInit.method = "GET";
      delete currentInit.body; headers.delete("content-type"); headers.delete("content-length");
    }
    currentUrl = nextUrl;
  }
}
