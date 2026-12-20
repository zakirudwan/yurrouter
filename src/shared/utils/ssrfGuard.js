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
import { Agent } from "undici";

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
//
// Batch pinning 1a: resolve SEKALI, validasi SEMUA alamat, dan alamat yang
// sama dipakai connect (createPinnedDispatcher) — cek-lalu-fetch terpisah
// adalah TOCTOU DNS rebinding (resolver berubah di antara keduanya).
// Fail-closed total: resolve kosong/error/timeout/alamat malformed = tolak.
// Dulu default-nya fail-open (strictDns opt-in); entry yang memang boleh
// privat/lokal sudah melewati guard ini di pemanggil (isLocalRequest /
// fetchConfigured), jadi menutup fail-open tidak mengubah semantik itu.
// Parameter strictDns dipertahankan untuk kompatibilitas pemanggil lama,
// sekarang tidak berpengaruh (selalu strict).

function isBlockedResolvedAddress(address, family) {
  if (family === 4) return ipv4ToInt(address) === null || isBlockedIpv4(address);
  if (family === 6) {
    const groups = parseIPv6ToGroups(String(address).toLowerCase());
    return groups === null || isBlockedIpv6Groups(groups);
  }
  return true; // family tak dikenal = malformed, fail-closed
}

// Resolve host -> daftar alamat publik tervalidasi, atau throw Blocked URL.
// Literal IP publik dikembalikan apa adanya tanpa DNS.
async function resolvePublicAddresses(host) {
  if (!host || isBlockedHost(host)) throw new Error("Blocked URL: internal host");
  const bracketless = host.replace(/^\[|\]$/g, "");
  if (ipv4ToInt(bracketless) !== null) return [{ address: bracketless, family: 4 }];
  if (bracketless.includes(":")) {
    if (parseIPv6ToGroups(bracketless) === null) throw new Error("Blocked URL: internal host");
    return [{ address: bracketless, family: 6 }];
  }
  let addresses;
  let timer;
  try {
    addresses = await Promise.race([
      dns.promises.lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("dns timeout")), 3000); timer.unref?.(); }),
    ]);
  } catch {
    throw new Error("Blocked URL: DNS resolution failed");
  } finally { clearTimeout(timer); }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error("Blocked URL: DNS resolution failed");
  }
  for (const entry of addresses) {
    if (!entry || typeof entry.address !== "string"
        || isBlockedResolvedAddress(entry.address, entry.family)) {
      throw new Error("Blocked URL: hostname resolves to an internal host");
    }
  }
  return addresses.map(({ address, family }) => ({ address, family }));
}

export async function resolvePublicUrlAddresses(rawUrl) {
  const parsed = assertHttpUrl(rawUrl);
  return resolvePublicAddresses(normalizeHost(parsed.hostname));
}

// undici Agent yang connect HANYA ke alamat terpin hasil resolvePublic*:
// lookup di-override mengembalikan alamat tervalidasi, jadi tidak ada
// resolusi DNS kedua yang bisa di-rebind. URL/hostname tidak diubah, jadi
// Host header, TLS SNI, dan validasi sertifikat tetap ke hostname asli.
export function createPinnedDispatcher(addresses, { connect } = {}) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error("Blocked URL: DNS resolution failed");
  }
  const pinned = addresses.map(({ address, family }) => ({ address, family }));
  return new Agent({
    connect: {
      ...connect,
      lookup: (_hostname, options, callback) => {
        const list = options?.family
          ? pinned.filter((a) => a.family === options.family)
          : pinned;
        if (list.length === 0) {
          return callback(Object.assign(new Error("getaddrinfo ENOTFOUND pinned"), { code: "ENOTFOUND" }));
        }
        if (options?.all) return callback(null, list);
        return callback(null, list[0].address, list[0].family);
      },
    },
  });
}

// Host-only variant for non-http proxy URLs (socks5:// etc.): same
// private/reserved + DNS checks, without the http/https scheme rule.
export async function assertPublicHostResolved(rawUrl, { strictDns: _strictDns = true } = {}) {
  const parsed = new URL(rawUrl);
  await resolvePublicAddresses(normalizeHost(parsed.hostname));
}

export async function assertPublicUrlResolved(rawUrl, { strictDns: _strictDns = true } = {}) {
  await resolvePublicUrlAddresses(rawUrl);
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
// Env proxy yang aktif untuk target ini, semantik sama dengan
// getEnvProxyUrl/shouldBypassByNoProxy di open-sse/utils/proxyFetch.js
// (patchedFetch): NO_PROXY cocok = proxy tidak aktif; https memakai
// HTTPS_PROXY, http memakai HTTP_PROXY, ALL_PROXY fallback keduanya.
// Mengembalikan nama variabelnya (bukan nilainya — bisa berisi kredensial).
function activeEnvProxyVar(rawUrl) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return null; }
  const hostname = parsed.hostname.toLowerCase();
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || "";
  const bypassed = noProxy.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean)
    .some((pattern) => pattern === "*"
      || (pattern.startsWith(".")
        ? hostname.endsWith(pattern) || hostname === pattern.slice(1)
        : hostname === pattern || hostname.endsWith(`.${pattern}`)));
  if (bypassed) return null;
  const vars = parsed.protocol === "https:"
    ? ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
    : ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  return vars.find((name) => String(process.env[name] || "").trim()) || null;
}

// Pin connect langsung ke IP tervalidasi tidak bisa dikomposisi dengan env
// proxy (proxy yang me-resolve + connect): membiarkan hop terpin jalan
// berarti egress direct diam-diam melewati proxy yang dikonfigurasi admin
// (IP asli terekspos). Tolak eksplisit fail-closed; admin bisa set
// NO_PROXY untuk host ini bila direct memang disengaja. Hanya hop terpin:
// hop terkonfigurasi lokal/tanpa pin tetap menghormati env proxy seperti
// sebelumnya lewat patchedFetch.
function assertNoEnvProxyOnPinnedHop(rawUrl) {
  const envVar = activeEnvProxyVar(rawUrl);
  if (envVar) {
    throw new Error(
      `Blocked URL: env proxy ${envVar} aktif untuk host ini dan tidak bisa `
      + "dikomposisi dengan pinning DNS; hop terpin ditolak agar tidak egress "
      + "direct diam-diam (set NO_PROXY untuk host ini atau matikan env proxy)",
    );
  }
}

// Opsi aditif batch 1b (default = perilaku 1a persis):
// - preservePostOnRedirect: ikuti hanya 301/302/307/308 dengan method +
//   body + header content-* utuh (semantik webhook); 303 TIDAK diikuti
//   (dikembalikan sebagai respons final, body wajib di-cancel pemanggil).
// - credentialStripScope "host": header kredensial dicabut hanya bila
//   hostname berubah (lowercase + trailing dot dinormalisasi), bukan tiap
//   beda origin — upgrade http->https same-host mempertahankan signature
//   webhook; downgrade https->http tetap diblokir assertNoDowngrade.
export async function fetchConfiguredTransport(url, init = {}, { transport, maxRedirects = 5, requirePublicInitial = false, pinPublicHops = false, preservePostOnRedirect = false, credentialStripScope = "origin" } = {}) {
  if (typeof transport !== "function") throw new Error("fetchConfiguredTransport: transport wajib fungsi");
  assertHttpUrl(url);
  // Pinning tidak bisa dikomposisi dengan dispatcher pemanggil (proxy/TLS
  // khusus): menimpanya diam-diam akan membuang proxy, membiarkannya
  // membuang pin. Tolak eksplisit; jalur proxy/relay batch terpisah.
  // Sama untuk directFetch (transport adapter yang mengabaikan dispatcher
  // di patchedFetch) dan allowInsecureTlsRetry (menukar dispatcher terpin
  // dengan agent insecure tanpa pin saat error sertifikat).
  if (pinPublicHops && init.dispatcher) {
    throw new Error("Blocked URL: dispatcher pemanggil tidak didukung jalur terpin");
  }
  if (pinPublicHops && init.directFetch) {
    throw new Error("Blocked URL: directFetch pemanggil tidak didukung jalur terpin");
  }
  if (pinPublicHops && init.allowInsecureTlsRetry) {
    throw new Error("Blocked URL: allowInsecureTlsRetry pemanggil tidak didukung jalur terpin");
  }
  // Hop yang wajib publik di-resolve+di-pin sebelum connect; hop
  // terkonfigurasi (fetchConfigured same-origin) tetap tanpa pin supaya
  // baseUrl privat/lokal admin (mis. Ollama localhost) tidak rusak.
  let pinnedDispatcher = null;
  if (requirePublicInitial) {
    if (pinPublicHops) assertNoEnvProxyOnPinnedHop(url);
    const addresses = await resolvePublicUrlAddresses(url);
    if (pinPublicHops) pinnedDispatcher = createPinnedDispatcher(addresses);
  }
  const configuredOrigin = new URL(url).origin;
  let currentUrl = url;
  let leftConfigured = false;
  let currentInit = { ...init, headers: new Headers(init.headers) };
  for (let hop = 0; ; hop++) {
    let res;
    try {
      res = await transport(currentUrl, {
        ...currentInit,
        ...(pinnedDispatcher ? { dispatcher: pinnedDispatcher } : {}),
        redirect: "manual",
      });
    } catch (err) {
      pinnedDispatcher?.close?.().catch(() => {});
      throw err;
    }
    const followStatuses = preservePostOnRedirect ? [301, 302, 307, 308] : [301, 302, 303, 307, 308];
    const location = followStatuses.includes(res.status)
      ? res.headers?.get?.("location") : null;
    if (!location) {
      // close() undici menunggu koneksi selesai: body yang belum dibaca
      // pemanggil tidak diputus, socket tidak bocor sesudahnya.
      pinnedDispatcher?.close?.().catch(() => {});
      return res;
    }
    if (hop >= maxRedirects) {
      // Body wajib di-cancel: close() undici menunggu body tak terbaca,
      // socket tertahan sampai timeout bila hanya dispatcher yang ditutup.
      pinnedDispatcher?.close?.().catch(() => {});
      await res.body?.cancel?.().catch(() => {});
      throw new Error("Blocked URL: too many redirects");
    }
    // new URL di dalam try yang sama: Location malformed dari server
    // tujuan tidak boleh bocor melewati close+cancel di bawah.
    let nextUrl;
    try {
      nextUrl = new URL(location, currentUrl).toString();
      assertHttpUrl(nextUrl);
      assertNoDowngrade(currentUrl, nextUrl);
    } catch (err) {
      pinnedDispatcher?.close?.().catch(() => {});
      await res.body?.cancel?.().catch(() => {});
      throw err;
    }
    // fetchPublic: SEMUA hop wajib publik, termasuk same-origin — host
    // yang sama bisa rebind ke privat antar hop. fetchConfigured: hanya
    // hop beda origin / balik sesudah keluar yang wajib publik.
    let nextRequiresPublic = requirePublicInitial;
    if (!requirePublicInitial && new URL(nextUrl).origin !== configuredOrigin) {
      leftConfigured = true;
      nextRequiresPublic = true;
    } else if (!requirePublicInitial && leftConfigured) {
      // Publik tidak boleh balik menembak origin privat terkonfigurasi.
      nextRequiresPublic = true;
    }
    let nextDispatcher = null;
    if (nextRequiresPublic) {
      try {
        if (pinPublicHops) assertNoEnvProxyOnPinnedHop(nextUrl);
        const addresses = await resolvePublicUrlAddresses(nextUrl);
        if (pinPublicHops) nextDispatcher = createPinnedDispatcher(addresses);
      } catch (err) {
        pinnedDispatcher?.close?.().catch(() => {});
        await res.body?.cancel?.().catch(() => {});
        throw err;
      }
    }
    await res.body?.cancel?.().catch(() => {});
    pinnedDispatcher?.close?.().catch(() => {});
    pinnedDispatcher = nextDispatcher;
    const headers = new Headers(currentInit.headers);
    const stripCredentials = credentialStripScope === "host"
      ? normalizeHost(new URL(nextUrl).hostname) !== normalizeHost(new URL(currentUrl).hostname)
      : new URL(nextUrl).origin !== new URL(currentUrl).origin;
    if (stripCredentials) stripCredentialHeaders(headers);
    currentInit = { ...currentInit, headers };
    const method = (currentInit.method || "GET").toUpperCase();
    if (!preservePostOnRedirect
        && (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST"))) {
      if (method !== "GET" && method !== "HEAD") currentInit.method = "GET";
      delete currentInit.body;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    currentUrl = nextUrl;
  }
}

export async function fetchPublic(url, init = {}, { maxRedirects = 5 } = {}) {
  return fetchConfiguredTransport(url, init, {
    transport: (u, i) => fetch(u, i),
    maxRedirects,
    requirePublicInitial: true,
    pinPublicHops: true,
  });
}

// Fetch ke baseUrl terkonfigurasi admin (boleh self-hosted privat), tapi
// redirect manual: target beda origin wajib publik (revalidasi DNS) dan
// header kredensial dicabut cross-origin — key tidak bocor ke host redirect,
// redirect ke metadata/LAN diblokir. Same-origin redirect tetap boleh.
export async function fetchConfigured(url, init = {}, { maxRedirects = 5 } = {}) {
  return fetchConfiguredTransport(url, init, {
    transport: (u, i) => fetch(u, i),
    maxRedirects,
    pinPublicHops: true,
  });
}
