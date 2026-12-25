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
import {
  shouldBypassByNoProxy, isMetadataHost, blockedUrlError,
  connectGuardModeForUrl, createGuardedLookup, guardBodyStream, rebuildResponse,
  isLoopbackOrLanHost, isLocalHostname,
} from "../../../open-sse/utils/proxyShared.js";
export { isMetadataHost, blockedUrlError, connectGuardModeForUrl, createGuardedLookup, guardBodyStream, isLoopbackOrLanHost };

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
  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw blockedUrlError("invalid URL"); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw blockedUrlError("only http/https allowed");
  }
  if (parsed.username || parsed.password) throw blockedUrlError("userinfo not allowed");
  // Metadata tidak pernah sah sebagai target provider/probe/redirect,
  // termasuk lewat proxy/relay dan caller lokal.
  if (isMetadataHost(parsed.hostname)) throw blockedUrlError("metadata host");
  return parsed;
}

// Throw if URL targets a non-public host by literal hostname/IP alone (no DNS
// resolution — see assertPublicUrlResolved for that). Caller should map to 400.
export function assertPublicUrl(rawUrl) {
  const parsed = assertHttpUrl(rawUrl);
  const host = normalizeHost(parsed.hostname);
  if (isBlockedHost(host)) throw blockedUrlError("internal host");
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
async function resolvePublicAddresses(host, signal = null) {
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  if (!host || isBlockedHost(host)) throw blockedUrlError("internal host");
  const bracketless = host.replace(/^\[|\]$/g, "");
  const literalFamily = isIP(bracketless);
  if (literalFamily) return [{ address: bracketless, family: literalFamily }];
  let addresses;
  let timer;
  try {
    const racers = [
      dns.promises.lookup(host, { all: true, verbatim: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("dns timeout")), 3000); timer.unref?.(); }),
    ];
    if (signal) racers.push(new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason || new DOMException("Aborted", "AbortError")), { once: true });
    }));
    addresses = await Promise.race(racers);
  } catch (err) {
    if (signal?.aborted) throw signal.reason || err;
    // Error DNS murni retryable (bukan vonis SSRF): pesan tetap
    // Blocked URL untuk pemanggil lama, tanpa nonRetryable.
    throw new Error("Blocked URL: DNS resolution failed");
  } finally { clearTimeout(timer); }
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw blockedUrlError("DNS resolution failed (empty)");
  }
  for (const entry of addresses) {
    if (!entry || typeof entry.address !== "string"
        || isBlockedResolvedAddress(entry.address, entry.family)) {
      throw blockedUrlError("hostname resolves to an internal host");
    }
  }
  return addresses.map(({ address, family }) => ({ address, family }));
}

export async function resolvePublicUrlAddresses(rawUrl, { signal = null } = {}) {
  const parsed = assertHttpUrl(rawUrl);
  return resolvePublicAddresses(normalizeHost(parsed.hostname), signal);
}

// undici Agent yang connect HANYA ke alamat terpin hasil resolvePublic*:
// lookup di-override mengembalikan alamat tervalidasi, jadi tidak ada
// resolusi DNS kedua yang bisa di-rebind. URL/hostname tidak diubah, jadi
// Host header, TLS SNI, dan validasi sertifikat tetap ke hostname asli.
export function createPinnedDispatcher(addresses, { connect } = {}) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw blockedUrlError("DNS resolution failed (empty)");
  }
  const pinned = addresses.map(({ address, family }) => ({ address, family }));
  return new Agent({
    headersTimeout: 300000,
    bodyTimeout: 360000,
    keepAliveTimeout: Number(process.env.FETCH_KEEPALIVE_TIMEOUT_MS) > 0
      ? Number(process.env.FETCH_KEEPALIVE_TIMEOUT_MS) : 4000,
    keepAliveMaxTimeout: Number(process.env.FETCH_KEEPALIVE_TIMEOUT_MS) > 0
      ? Number(process.env.FETCH_KEEPALIVE_TIMEOUT_MS) : 4000,
    connect: {
      timeout: 10000,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 250,
      ecdhCurve: process.env.YURROUTER_TLS_ECDH_CURVE || "X25519",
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

export async function assertPublicUrlResolved(rawUrl, { strictDns: _strictDns = true, signal = null } = {}) {
  await resolvePublicUrlAddresses(rawUrl, { signal });
}

// Credential headers native fetch() strips on a cross-origin redirect. Manual
// redirect handling must replicate that, or a public URL could 30x a validate
// probe (Bearer/x-api-key attached) to an attacker host and harvest the key.
const CREDENTIAL_HEADERS = ["authorization", "cookie", "x-api-key", "api-key", "x-goog-api-key", "private-token", "x-key", "xi-api-key", "x-subscription-token"];
// Cross-origin: cabut juga header generik berbau kredensial/identitas sesi
// (x-custom-token, x-session-*, *-secret, *-key) — daftar tetap saja bocor.
const CREDENTIAL_HEADER_RE = /(api[-_]?key|access[-_]?key|private[-_]?key|(^|[-_])key$|token|secret|cookie|credential|session|password|signature|bearer|(^|[-_])jwt($|[-_])|(^|[-_])auth($|[-_])|authorization)/i;
// Body berkredensial untuk guard 307/308 cross-origin: header
// kredensial ikut, atau kunci kredensial/OAuth di body — JSON
// ("code":, "code_verifier":, "grant_type":, client_secret, token
// dsb) maupun form-encoded (client_secret=/code=/code_verifier=/
// grant_type= dsb, termasuk URLSearchParams/FormData). Body biner
// kecil didecode; besar (upload gambar) tidak dipindai teks.
const CREDENTIAL_BODY_KEYS = [
  "client_secret", "code", "code_verifier", "grant_type", "api_key",
  "apikey", "access_token", "refresh_token", "id_token", "password",
  "personal_token", "private_token", "assertion", "client_assertion",
  "client-secret", "code-verifier", "grant-type", "api-key",
  "token", "user", "secret",
];
async function bodyHasCredential(body) {
  let text = "";
  if (typeof body === "string") text = body;
  else if (body instanceof URLSearchParams) text = body.toString();
  else if (typeof FormData !== "undefined" && body instanceof FormData) {
    text = [...body.keys()].map((k) => `${k}=`).join("&");
  } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    // Semua view (Uint8Array/Buffer, DataView, TypedArray lain):
    // DataView berkredensial sama bocornya di replay 307/308.
    const bytes = body instanceof ArrayBuffer
      ? new Uint8Array(body)
      : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    // Residual terdokumentasi: biner >256KiB (upload besar) tidak
    // didecode/dipindai — pola kredensial di dalamnya tidak memicu
    // guard body; header kredensial tetap memicu di pemanggil.
    if (bytes.byteLength > 256 * 1024) return false;
    text = new TextDecoder().decode(bytes);
  } else if (typeof Blob !== "undefined" && body instanceof Blob) {
    if (body.size > 256 * 1024) return false; // residual sama biner besar
    try { text = await body.text(); } catch { return true; } // gagal baca = fail-closed
  } else return false;
  if (!text) return false;
  // JSON unicode-escape ("client_\u0073ecret", "\u0063ode") adalah
  // kunci yang sama sesudah parse di penerima: decode sebelum pindai.
  text = text.replace(/\\u([0-9a-fA-F]{4})/g,
    (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const jsonRe = new RegExp(
    `"(${CREDENTIAL_BODY_KEYS.join("|")})"\\s*:`, "i");
  if (jsonRe.test(text)) return true;
  // Form-encoded: kunci di awal / sesudah &, boleh percent-encoded.
  for (const pair of text.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    let key = pair.slice(0, eq).replace(/\+/g, " ");
    try { key = decodeURIComponent(key); } catch { /* kunci mentah */ }
    if (CREDENTIAL_BODY_KEYS.includes(key.trim().toLowerCase())) return true;
  }
  return false;
}
function stripCredentialHeaders(headers) {
  for (const name of [...headers.keys()]) {
    if (CREDENTIAL_HEADERS.includes(name) || CREDENTIAL_HEADER_RE.test(name) || name === "key") headers.delete(name);
  }
}
function assertNoDowngrade(currentUrl, nextUrl) {
  if (new URL(currentUrl).protocol === "https:" && new URL(nextUrl).protocol === "http:"
      && new URL(nextUrl).origin !== new URL(currentUrl).origin) {
    throw blockedUrlError("https to http downgrade redirect");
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

// Nilai env proxy aktif untuk target (NO_PROXY bypass = null).
// Hanya untuk keputusan guard pemanggil — jangan di-log (bisa
// berisi kredensial proxy).
export function activeEnvProxyUrl(rawUrl) {
  const name = activeEnvProxyVar(rawUrl);
  return name ? String(process.env[name] || "").trim() : null;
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
    throw blockedUrlError(
      `env proxy ${envVar} aktif untuk host ini dan tidak bisa `
      + "dikomposisi dengan pinning DNS; hop terpin ditolak agar tidak egress "
      + "direct diam-diam (set NO_PROXY untuk host ini atau matikan env proxy)",
    );
  }
}

const CREDENTIAL_QUERY_RE = /(api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|client[-_]?secret|(^|[-_])code($|[-_])|(^|[-_])token($|[-_])|secret|password|assertion|(^|[-_])key($|[-_])|(^|[-_])auth($|[-_])|signature|credential|session)/i;
export function stripCredentialQuery(rawUrl) {
  const parsed = new URL(rawUrl);
  for (const name of [...parsed.searchParams.keys()]) {
    if (CREDENTIAL_QUERY_RE.test(name)) parsed.searchParams.delete(name);
  }
  parsed.hash = "";
  return parsed.toString();
}

// Opsi aditif batch 1b (default = perilaku 1a persis):
// - preservePostOnRedirect: ikuti hanya 301/302/307/308 dengan method +
//   body + header content-* utuh (semantik webhook); 303 TIDAK diikuti
//   (dikembalikan sebagai respons final, body wajib di-cancel pemanggil).
// - credentialStripScope "host": header kredensial dicabut hanya bila
//   hostname berubah (lowercase + trailing dot dinormalisasi), bukan tiap
//   beda origin — upgrade http->https same-host mempertahankan signature
//   webhook; downgrade https->http tetap diblokir assertNoDowngrade.
// - refuseRedirects: tolak setiap respons redirect (301/302/303/307/308
//   ber-Location) pada hop pertama tanpa mengikuti; body di-cancel dan
//   error Blocked URL dilempar. Default false (perilaku lama).
export async function fetchConfiguredTransport(url, init = {}, { transport, maxRedirects = 5, requirePublicInitial = false, pinPublicHops = false, preservePostOnRedirect = false, credentialStripScope = "origin", crossOriginCredentialBody = null, stripCredentialQueryCrossOrigin = false, initialPublicCheck = null, refuseRedirects = false } = {}) {
  if (typeof transport !== "function") throw new Error("fetchConfiguredTransport: transport wajib fungsi");
  assertHttpUrl(url);
  // Pinning tidak bisa dikomposisi dengan dispatcher pemanggil (proxy/TLS
  // khusus): menimpanya diam-diam akan membuang proxy, membiarkannya
  // membuang pin. Tolak eksplisit; jalur proxy/relay batch terpisah.
  // Sama untuk directFetch (transport adapter yang mengabaikan dispatcher
  // di patchedFetch) dan allowInsecureTlsRetry (menukar dispatcher terpin
  // dengan agent insecure tanpa pin saat error sertifikat).
  if (pinPublicHops && init.dispatcher) {
    throw blockedUrlError("dispatcher pemanggil tidak didukung jalur terpin");
  }
  if (pinPublicHops && init.directFetch) {
    throw blockedUrlError("directFetch pemanggil tidak didukung jalur terpin");
  }
  if (pinPublicHops && init.allowInsecureTlsRetry) {
    throw blockedUrlError("allowInsecureTlsRetry pemanggil tidak didukung jalur terpin");
  }
  // Hop yang wajib publik di-resolve+di-pin sebelum connect; hop
  // terkonfigurasi (fetchConfigured same-origin) tetap tanpa pin supaya
  // baseUrl privat/lokal admin (mis. Ollama localhost) tidak rusak.
  let pinnedDispatcher = null;
  // initialPublicCheck "literal": hop awal wajib publik secara
  // literal saja tanpa resolve lokal (proxy LAN split-horizon yang
  // me-resolve; metadata/userinfo/skema tetap assertHttpUrl).
  if (requirePublicInitial && initialPublicCheck === "literal") {
    assertPublicUrl(url);
  } else if (requirePublicInitial) {
    if (pinPublicHops) assertNoEnvProxyOnPinnedHop(url);
    const addresses = await resolvePublicUrlAddresses(url, { signal: init.signal || null });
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
    if (refuseRedirects) {
      pinnedDispatcher?.close?.().catch(() => {});
      await res.body?.cancel?.().catch(() => {});
      throw blockedUrlError("redirect refused", "redirect_refused");
    }
    if (hop >= maxRedirects) {
      // Body wajib di-cancel: close() undici menunggu body tak terbaca,
      // socket tertahan sampai timeout bila hanya dispatcher yang ditutup.
      pinnedDispatcher?.close?.().catch(() => {});
      await res.body?.cancel?.().catch(() => {});
      throw blockedUrlError("too many redirects");
    }
    // new URL di dalam try yang sama: Location malformed dari server
    // tujuan tidak boleh bocor melewati close+cancel di bawah.
    let nextUrl;
    try {
      try { nextUrl = new URL(location, currentUrl).toString(); }
      catch { throw blockedUrlError("URL redirect tidak valid (malformed Location)"); }
      assertHttpUrl(nextUrl);
      assertNoDowngrade(currentUrl, nextUrl);
      // Redirect cross-origin yang memutar ulang body (307/308, atau
      // 301/302/303 yang body-nya dipertahankan karena
      // preservePostOnRedirect / method non-POST): body berkredensial
      // (header kredensial ikut / pola kunci di body) ditolak atau
      // di-drop sesuai opsi guard, tidak bocor ke origin lain.
      const redirectMethod = (currentInit.method || "GET").toUpperCase();
      const bodyWillReplay = currentInit.body != null && (
        preservePostOnRedirect
        || !(res.status === 303
          || ((res.status === 301 || res.status === 302) && redirectMethod === "POST"))
      );
      if (crossOriginCredentialBody
          && bodyWillReplay
          && new URL(nextUrl).origin !== new URL(currentUrl).origin) {
        const hdrs = new Headers(currentInit.headers);
        const hasCredHeader = [...hdrs.keys()].some((n) => CREDENTIAL_HEADERS.includes(n) || CREDENTIAL_HEADER_RE.test(n));
        const bodyHasCred = await bodyHasCredential(currentInit.body);
        if (hasCredHeader || bodyHasCred) {
          if (crossOriginCredentialBody === "reject") {
            throw blockedUrlError("cross-origin redirect would replay credential body");
          }
          const dropHeaders = new Headers(currentInit.headers);
          dropHeaders.delete("content-type");
          dropHeaders.delete("content-length");
          currentInit = { ...currentInit, body: undefined, method: "GET", headers: dropHeaders };
        }
      }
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
        const addresses = await resolvePublicUrlAddresses(nextUrl, { signal: currentInit.signal || null });
        if (pinPublicHops) nextDispatcher = createPinnedDispatcher(addresses);
      } catch (err) {
        pinnedDispatcher?.close?.().catch(() => {});
        await res.body?.cancel?.().catch(() => {});
        throw err;
      }
    }
    if (stripCredentialQueryCrossOrigin
        && new URL(nextUrl).origin !== new URL(currentUrl).origin) {
      nextUrl = stripCredentialQuery(nextUrl);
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

// ─── SSRF3c: deadline + cap + transport ter-guard bersama ─────────
// Deadline total mencakup DNS guard + connect + header + body:
// signal gabungan (pemanggil + timer) diteruskan ke transport dan
// sisa waktunya menjadi deadline guardBodyStream respons final.
function combineDeadlineSignal(callerSignal, timeoutMs) {
  if (!timeoutMs || !(timeoutMs > 0)) {
    return { signal: callerSignal || null, deadlineAt: 0, cleanup() {} };
  }
  const ctl = new AbortController();
  const deadlineAt = Date.now() + timeoutMs;
  const timer = setTimeout(() => {
    ctl.abort(Object.assign(
      new Error(`fetch deadline ${timeoutMs}ms exceeded (timeout)`),
      { name: "TimeoutError", code: "FETCH_DEADLINE", nonRetryable: false },
    ));
  }, timeoutMs);
  // Timer TIDAK di-unref: deadline harus tetap menembak walau
  // transport tidak memegang handle lain (mock/slowloris DNS).
  const onCallerAbort = () => ctl.abort(callerSignal.reason);
  if (callerSignal) {
    if (callerSignal.aborted) ctl.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  return {
    signal: ctl.signal,
    deadlineAt,
    cleanup() {
      clearTimeout(timer);
      callerSignal?.removeEventListener?.("abort", onCallerAbort);
    },
  };
}

function wrapCapDeadline(res, maxBytes, deadlineAt) {
  const remaining = deadlineAt ? Math.max(1, deadlineAt - Date.now()) : 0;
  if (!res?.body || typeof res.body.getReader !== "function" || res.body.locked) return res;
  if (!(maxBytes > 0) && !remaining) return res;
  const guarded = guardBodyStream(res.body, { maxBytes: maxBytes || 0, deadlineMs: remaining });
  if (guarded === res.body) return res;
  // Tanpa instanceof: Response undici paket != Response global.
  return rebuildResponse(res, guarded);
}

let proxyAwareFetchCache = null;
async function resolveProxyTransport(transport) {
  if (typeof transport === "function") return transport;
  if (!proxyAwareFetchCache) {
    proxyAwareFetchCache = (await import("../../../open-sse/utils/proxyFetch.js")).proxyAwareFetch;
  }
  return proxyAwareFetchCache;
}

function explicitProxyUrl(proxyOptions) {
  if (!proxyOptions) return "";
  const enabled = proxyOptions.enabled === true || proxyOptions.connectionProxyEnabled === true;
  const raw = String(proxyOptions.url ?? proxyOptions.connectionProxyUrl ?? "").trim();
  return enabled && raw ? raw : "";
}
function proxyIsPublic(proxyUrl) {
  try {
    const host = new URL(proxyUrl.includes("://") ? proxyUrl : `http://${proxyUrl}`).hostname;
    return !isLoopbackOrLanHost(host);
  } catch { return true; }
}
function targetIsHostname(rawUrl) {
  const host = normalizeHost(new URL(rawUrl).hostname);
  return !isIP(host.replace(/^\[|\]$/g, ""));
}

// Proxy publik (env/eksplisit) me-resolve target di sisi proxy:
// hostname target wajib terbukti publik dari sini dulu, kalau
// tidak proxy eksternal bisa diarahkan ke nama internal/LAN.
// Proxy LAN split-horizon dikecualikan (DNS internal sah).
async function assertPublicForPublicProxy(url, proxyOptions, signal) {
  const envProxy = activeEnvProxyUrl(url);
  const explicit = explicitProxyUrl(proxyOptions);
  const proxyUrl = explicit || envProxy || "";
  if (!proxyUrl || !proxyIsPublic(proxyUrl)) return;
  if (!targetIsHostname(url)) return; // literal privat ditolak proxyFetch
  await assertPublicUrlResolved(url, { signal });
}

function guardedTransport(baseTransport, configuredOrigin, proxyOptions, { publicOnly = false } = {}) {
  return (u, i) => baseTransport(u, {
    ...i,
    ...(i.dispatcher ? {} : { connectGuard: publicOnly ? "public-only" : connectGuardModeForUrl(u) }),
    ...(new URL(u).origin !== configuredOrigin ? { directFallback: "error" } : {}),
  }, proxyOptions);
}

// Hop awal configured tanpa proxy (fetchOAuth mode configured +
// fetchConfigured lama): transport mentah/global fetch tidak punya
// pin (hop awal boleh privat) dan dulu juga tanpa connectGuard —
// hostname operator yang rebind ke LAN/metadata lolos. Bungkus
// per hop: hostname non-lokal public-only, literal privat/
// localhost non-metadata; hop keluar origin sudah terpin
// (dispatcher) sehingga guard tidak ditimpa.
function connectGuardedTransport(baseTransport, proxyOptions = null) {
  return (u, i) => baseTransport(u, {
    ...i,
    ...(i.dispatcher ? {} : { connectGuard: connectGuardModeForUrl(u) }),
  }, proxyOptions);
}

// Kelas B media/validate: baseUrl registry/admin boleh privat
// (localhost comfy/sdwebui/coqui/searxng, Ollama LAN), tapi hop
// awal metadata/userinfo/skema ditolak, hostname non-lokal
// connectGuard public-only (anti-rebind), redirect keluar origin
// wajib publik + strip header/query kredensial + 307/308 body
// kredensial ditolak + downgrade diblokir, cap+deadline total.
export async function fetchConfiguredGuarded(url, init = {}, {
  proxyOptions = null, maxBytes = 0, timeoutMs = 0, maxRedirects = 5, transport = null,
  refuseRedirects = false,
} = {}) {
  assertHttpUrl(url);
  const { signal, deadlineAt, cleanup } = combineDeadlineSignal(init.signal, timeoutMs);
  try {
    await assertPublicForPublicProxy(url, proxyOptions, signal);
    const base = await resolveProxyTransport(transport);
    const res = await fetchConfiguredTransport(url, { ...init, signal }, {
      transport: guardedTransport(base, new URL(url).origin, proxyOptions),
      maxRedirects,
      pinPublicHops: false,
      crossOriginCredentialBody: "reject",
      stripCredentialQueryCrossOrigin: true,
      refuseRedirects,
    });
    return wrapCapDeadline(res, maxBytes, deadlineAt);
  } finally { cleanup(); }
}

// Kelas A: URL upstream/klien wajib publik tiap hop terpin.
// Opsi cap/deadline SSRF3c; proxyOptions eksplisit = lewat
// proxyAwareFetch connectGuard public-only (proxy me-resolve,
// assertPublicUrlResolved dulu untuk proxy publik), tanpa pin.
export async function fetchPublic(url, init = {}, {
  maxRedirects = 5, crossOriginCredentialBody = "reject",
  maxBytes = 0, timeoutMs = 0, proxyOptions = null, transport = null,
} = {}) {
  assertHttpUrl(url);
  const { signal, deadlineAt, cleanup } = combineDeadlineSignal(init.signal, timeoutMs);
  try {
    let res;
    if (proxyOptions || transport) {
      await assertPublicForPublicProxy(url, proxyOptions, signal);
      const base = await resolveProxyTransport(transport);
      res = await fetchConfiguredTransport(url, { ...init, signal }, {
        transport: guardedTransport(base, new URL(url).origin, proxyOptions, { publicOnly: true }),
        maxRedirects,
        requirePublicInitial: true,
        pinPublicHops: false,
        crossOriginCredentialBody,
        stripCredentialQueryCrossOrigin: true,
      });
    } else {
      res = await fetchConfiguredTransport(url, { ...init, signal }, {
        transport: (u, i) => fetch(u, i),
        maxRedirects,
        requirePublicInitial: true,
        pinPublicHops: true,
        crossOriginCredentialBody,
        stripCredentialQueryCrossOrigin: true,
      });
    }
    return wrapCapDeadline(res, maxBytes, deadlineAt);
  } finally { cleanup(); }
}

// Fetch ke baseUrl terkonfigurasi admin (boleh self-hosted privat), tapi
// redirect manual: target beda origin wajib publik (revalidasi DNS) dan
// header kredensial dicabut cross-origin — key tidak bocor ke host redirect,
// redirect ke metadata/LAN diblokir. Same-origin redirect tetap boleh.
export async function fetchConfigured(url, init = {}, {
  maxRedirects = 5, crossOriginCredentialBody = "reject",
  maxBytes = 0, timeoutMs = 0,
} = {}) {
  const { signal, deadlineAt, cleanup } = combineDeadlineSignal(init.signal, timeoutMs);
  try {
    // Paritas fetchOAuth configured/fetchConfiguredGuarded: env-proxy
    // publik me-resolve hostname di sisi proxy, jadi hostname wajib
    // terbukti publik dulu (proxy LAN split-horizon + literal
    // dikecualikan di dalam helper). Residual: global fetch native
    // tanpa patchedFetch mengabaikan connectGuard/env-proxy —
    // penegakan mengasumsikan patchedFetch terpasang (produksi).
    await assertPublicForPublicProxy(url, null, signal);
    const res = await fetchConfiguredTransport(url, { ...init, signal }, {
      transport: connectGuardedTransport((u, i) => fetch(u, i)),
      maxRedirects,
      pinPublicHops: true,
      crossOriginCredentialBody,
      stripCredentialQueryCrossOrigin: true,
    });
    return wrapCapDeadline(res, maxBytes, deadlineAt);
  } finally { cleanup(); }
}

// ─── SSRF3c OAuth ──────────────────────────────────────────────────
// Satu pintu fetch OAuth/token: publik terpin, redirect maks 3,
// strip header+query kredensial cross-origin, 307/308 body
// kredensial ditolak, downgrade ditolak, timeout 15s default
// (pemanggil yang sudah 30s meneruskan 30s; OIDC 10s), cap
// 1MiB default (JWKS 512KiB, katalog 8MiB lewat maxBytes).
// mode "configured": hop awal LAN/localhost sah (GitLab PAT,
// MiMo lokal, OIDC discovery custom), hop keluar wajib publik.
// Proxy eksplisit publik: assertPublicUrlResolved + strip;
// proxy LAN split-horizon: literal saja; strict tanpa proxy
// ditolak; NO_PROXY cocok = pin direct.
export async function fetchOAuth(url, init = {}, {
  mode = "public", proxyOptions = null, timeoutMs = 15000,
  maxBytes = 1024 * 1024, maxRedirects = 3, transport = null,
  allowHosts = null, httpsOnly = false,
} = {}) {
  const parsed = assertHttpUrl(url);
  if (httpsOnly && parsed.protocol !== "https:") {
    throw blockedUrlError("https required");
  }
  if (Array.isArray(allowHosts) && allowHosts.length) {
    const host = normalizeHost(parsed.hostname);
    const ok = allowHosts.some((entry) => {
      const e = String(entry).toLowerCase();
      return e.startsWith(".") ? host.endsWith(e) || host === e.slice(1) : host === e;
    });
    if (!ok) throw blockedUrlError("host not in allowlist");
  }
  const explicit = explicitProxyUrl(proxyOptions);
  const envProxy = activeEnvProxyUrl(url);
  const noProxyValue = proxyOptions?.noProxy ?? proxyOptions?.connectionNoProxy ?? "";
  const bypassed = (explicit && noProxyValue && shouldBypassByNoProxy(url, noProxyValue))
    || (!explicit && !envProxy && (process.env.NO_PROXY || process.env.no_proxy)
      && shouldBypassByNoProxy(url, process.env.NO_PROXY || process.env.no_proxy));
  const proxyIntended = !!(explicit || proxyOptions?.proxyPoolId
    || proxyOptions?.connectionProxyPoolId
    || proxyOptions?.enabled === true || proxyOptions?.connectionProxyEnabled === true);
  if (proxyOptions?.strictProxy === true && !explicit && !envProxy
      && !proxyOptions?.proxyPoolId && !proxyOptions?.connectionProxyPoolId) {
    throw Object.assign(
      new Error("[ProxyFetch] Proxy required but none resolved (strictProxy=true)"),
      { nonRetryable: true, code: "PROXY_CONFIG" },
    );
  }
  const { signal, deadlineAt, cleanup } = combineDeadlineSignal(init.signal, timeoutMs);
  try {
    let res;
    if (mode === "configured") {
      if (!bypassed && (explicit || envProxy || proxyIntended)) {
        await assertPublicForPublicProxy(url, proxyOptions, signal);
        const base = await resolveProxyTransport(transport);
        res = await fetchConfiguredTransport(url, { ...init, signal }, {
          transport: guardedTransport(base, parsed.origin, proxyOptions),
          maxRedirects, pinPublicHops: false,
          crossOriginCredentialBody: "reject",
          stripCredentialQueryCrossOrigin: true,
        });
      } else {
        res = await fetchConfiguredTransport(url, { ...init, signal }, {
          transport: connectGuardedTransport(
            transport || ((u, i) => fetch(u, i)), proxyOptions),
          maxRedirects, pinPublicHops: true,
          crossOriginCredentialBody: "reject",
          stripCredentialQueryCrossOrigin: true,
        });
      }
      return wrapCapDeadline(res, maxBytes, deadlineAt);
    }
    // mode public
    if (bypassed || (!explicit && !envProxy && !proxyIntended)) {
      // Pin direct: resolve sekali, connect ke IP tervalidasi.
      res = await fetchConfiguredTransport(url, { ...init, signal }, {
        transport: transport
          ? (u, i) => transport(u, i, bypassed ? null : proxyOptions)
          : (u, i) => fetch(u, i),
        maxRedirects, requirePublicInitial: true, pinPublicHops: true,
        crossOriginCredentialBody: "reject",
        stripCredentialQueryCrossOrigin: true,
      });
    } else {
      const proxyUrl = explicit || envProxy || "";
      const lanProxy = proxyUrl && !proxyIsPublic(proxyUrl);
      if (!lanProxy) await assertPublicForPublicProxy(url, proxyOptions, signal);
      const base = await resolveProxyTransport(transport);
      res = await fetchConfiguredTransport(url, { ...init, signal }, {
        transport: guardedTransport(base, parsed.origin, proxyOptions, { publicOnly: true }),
        maxRedirects, requirePublicInitial: true, pinPublicHops: false,
        initialPublicCheck: lanProxy ? "literal" : null,
        crossOriginCredentialBody: "reject",
        stripCredentialQueryCrossOrigin: true,
      });
    }
    return wrapCapDeadline(res, maxBytes, deadlineAt);
  } finally { cleanup(); }
}

// proxyOptions dari credentials.providerSpecificData (bentuk sama
// chatCore): media/validate/OAuth meneruskan proxy koneksi yang
// sama seperti chat, bukan egress direct diam-diam.
export function proxyOptionsFromCredentials(credentials) {
  const psd = credentials?.providerSpecificData || {};
  return {
    connectionProxyEnabled: psd.connectionProxyEnabled === true,
    connectionProxyUrl: psd.connectionProxyUrl || "",
    connectionNoProxy: psd.connectionNoProxy || "",
    vercelRelayUrl: psd.vercelRelayUrl || "",
    proxyPoolId: psd.connectionProxyPoolId || null,
    strictProxy: psd.strictProxy === true,
  };
}
export const CAP_JSON_BYTES = 8 * 1024 * 1024;
export const CAP_MEDIA_BYTES = 32 * 1024 * 1024;
