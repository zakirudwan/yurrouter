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
import { isIP } from "node:net";
import { Agent } from "undici";
import { isPrivateIp } from "../../../open-sse/utils/privateIp.js";
import { shouldBypassByNoProxy } from "../../../open-sse/utils/proxyShared.js";

const BLOCKED_HOSTNAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_SUFFIXES = [".internal", ".local", ".localhost"];

// Satu classifier bersama open-sse/utils/privateIp.js (byte-based,
// termasuk multicast 224/4) — salinan lokal lama drift (multicast
// lolos). Aturan hostname (localhost/.internal/.local/.localhost +
// trailing-dot normalize) tetap di sini.
function normalizeHost(hostname) {
  // A trailing dot marks an FQDN and is semantically insignificant
  // ("localhost." and "localhost" are the same host) but was being compared
  // as a literal character, letting it slip past every string-based check.
  return hostname.toLowerCase().replace(/\.+$/, "");
}

function isBlockedHost(host) {
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return true;
  const bracketless = host.replace(/^\[|\]$/g, "");
  if (isIP(bracketless)) return isPrivateIp(bracketless);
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
  if (family !== 4 && family !== 6) return true; // family tak dikenal = malformed
  return isPrivateIp(String(address).toLowerCase()); // malformed = fail-closed di classifier
}

// Resolve host -> daftar alamat publik tervalidasi, atau throw Blocked URL.
// Literal IP publik dikembalikan apa adanya tanpa DNS.
async function resolvePublicAddresses(host) {
  if (!host || isBlockedHost(host)) throw new Error("Blocked URL: internal host");
  const bracketless = host.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(bracketless);
  if (literalFamily) return [{ address: bracketless, family: literalFamily }];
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
    headersTimeout: 300000,
    bodyTimeout: 360000,
    connect: {
      timeout: 10000,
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
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || "";
  if (shouldBypassByNoProxy(rawUrl, noProxy)) return null;
  const vars = parsed.protocol === "https:"
    ? ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
    : ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  return vars.find((name) => String(process.env[name] || "").trim()) || null;
}

export function hasActiveEnvProxy(rawUrl) {
  return activeEnvProxyVar(rawUrl) !== null;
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
