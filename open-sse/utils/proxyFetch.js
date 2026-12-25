import { Readable } from "stream";
import {
  MEMORY_CONFIG,
  FRESH_RETRY_KEEPALIVE_TIMEOUT_MS,
  STALE_SOCKET_ERROR_CODES,
  NON_STALE_SOCKET_ERROR_CODES,
  STALE_SOCKET_ERROR_SUBSTRINGS,
  resolveKeepAliveTimeouts,
  isFreshSocketReplayEnabled,
} from "../config/runtimeConfig.js";
import { dbg } from "./debugLog.js";
import { isPrivateIp } from "./privateIp.js";
import {
  shouldBypassByNoProxy as sharedShouldBypassByNoProxy,
  stripRequestHeaders, stripResponseHeaders, assertHeaderCap,
  headerEntries, capBodyStream, isPrivateHostLiteral, isLoopbackOrLanHost,
  maskRelaySecret, isMetadataHost, blockedUrlError, createGuardedLookup,
  rebuildResponse,
} from "./proxyShared.js";
import { ensureClaudeCliVersion, applyClaudeCliVersion } from "./claudeCliVersion.js";
import { isPreSendError } from "./noReplay.js";

const CLAUDE_UA_PROBE = /claude-cli\/\d/;
function hasClaudeCliHeader(headers) {
  if (!headers) return false;
  // headerEntries duck-typing: caller bisa memasang Headers paket
  // undici (instanceof Headers global false, values hilang).
  const values = headerEntries(headers).map(([, v]) => v);
  return values.some((v) => typeof v === "string" && CLAUDE_UA_PROBE.test(v));
}

const proxyDispatchers = new Map();
const directDispatchers = new Map();

export function resetDirectDispatchersForTests() {
  for (const d of [...directDispatchers.values(), ...proxyDispatchers.values()]) {
    try { d.close?.().catch?.(() => {}); } catch { /* abaikan */ }
  }
  directDispatchers.clear();
  proxyDispatchers.clear();
}
function configError(message) {
  return Object.assign(new Error(message), { nonRetryable: true, code: "PROXY_CONFIG" });
}
export const ALLOWED_PROXY_SCHEMES = ["http:", "https:", "socks5:", "socks:"];
// Proxy dimaksud operator (pool/koneksi terkonfigurasi), bukan sekadar
// strictProxy=true ala Qoder (no-replay direct). connectionProxyPoolId
// = nama field hasil resolveConnectionProxyConfig di providerSpecificData.
export function proxyIntendedFromOptions(proxyOptions) {
  return !!(proxyOptions?.proxyPoolId
    || proxyOptions?.connectionProxyPoolId
    || proxyOptions?.enabled === true
    || proxyOptions?.connectionProxyEnabled === true
    || !!normalizeString(proxyOptions?.url ?? proxyOptions?.connectionProxyUrl));
}
// Validasi target sebelum proxy/relay/direct: skema, userinfo, metadata
// selalu; proxy publik tidak boleh menembak literal privat (kredensial
// bocor ke proxy eksternal untuk target internal). DNS hostname target
// TIDAK dicek di sini — proxy yang me-resolve (residual terdokumentasi;
// hop publik executor/test dicek assertPublicUrlResolved/pin di pemanggil).
function validateTargetAndProxy(targetUrl, proxyUrl) {
  let parsed;
  try { parsed = new URL(targetUrl); } catch { throw blockedUrlError("invalid URL"); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw blockedUrlError("target scheme only http/https allowed");
  }
  if (parsed.username || parsed.password) throw blockedUrlError("userinfo not allowed");
  if (isMetadataHost(parsed.hostname)) throw blockedUrlError("metadata host");
  if (!proxyUrl) return parsed;
  let proxy;
  try { proxy = new URL(proxyUrl); } catch { throw configError(`[ProxyFetch] Proxy URL tidak terparse: ${safeProxyHost(proxyUrl)}`); }
  if (!ALLOWED_PROXY_SCHEMES.includes(proxy.protocol)) {
    throw configError(`[ProxyFetch] Skema proxy ${proxy.protocol} tidak diizinkan (http/https/socks5/socks saja)`);
  }
  if (!isLoopbackOrLanHost(proxy.hostname) && isPrivateHostLiteral(parsed.hostname)) {
    throw blockedUrlError("target privat ditolak lewat proxy publik");
  }
  return parsed;
}
function stripProxyResponse(res) {
  // Tanpa instanceof (undici paket != global): duck-typing saja,
  // kalau tidak strip header tidak pernah jalan di transport asli.
  if (res && Number.isInteger(res.status) && res.headers) {
    return rebuildResponse(res, res.body ?? null, stripResponseHeaders(res.headers));
  }
  return res;
}
export function maskProxyError(proxyUrl, error) {
  // Bare sk-* di pesan error transport ikut ter-mask, bukan hanya
  // kredensial proxy/relay.
  let msg = maskRelaySecret(error?.message || String(error))
    .replace(/\bsk-[A-Za-z0-9_-]{3,}\b/g, "***");
  try {
    const u = new URL(proxyUrl);
    for (const secret of [u.password, u.username]) {
      if (!secret) continue;
      // %zz dsb: decodeURIComponent throw URIError — masking tidak
      // boleh gagal/throw karenanya, bentuk mentah tetap dimasking.
      let decoded = secret;
      try { decoded = decodeURIComponent(secret); } catch { /* mentah */ }
      msg = msg.split(decoded).join("***").split(secret).join("***");
    }
  } catch { /* abaikan */ }
  return msg;
}
function warnProxyFallback(proxyUrl, error) {
  console.warn(`[ProxyFetch] Proxy ${safeProxyHost(proxyUrl)} failed, falling back to direct: ${maskProxyError(proxyUrl, error)}`);
}

// Proxy DIMAKSUD per-koneksi (pool/binding/url/enabled ter-resolve ke
// connectionProxyUrl) yang gagal jaringan: NOL direct-retry, walau
// non-strict — operator memasang proxy untuk koneksi ini, egress
// direct membocorkan IP asli + mengulang request. Env-proxy saja
// mempertahankan fallback direct lama. Abort/nonRetryable diteruskan
// apa adanya.
function intendedProxyFailure(proxyUrl, error) {
  if (error?.name === "AbortError" || error?.nonRetryable) return error;
  return Object.assign(
    new Error(`[ProxyFetch] Proxy dimaksud ${safeProxyHost(proxyUrl)} gagal, direct-retry dilarang: ${maskProxyError(proxyUrl, error)}`),
    { nonRetryable: true, code: error?.code || "PROXY_FAILED" },
  );
}

export function isStaleSocketError(error) {
  if (!error || error.name === "AbortError" || isTlsCertError(error)) return false;
  const code = error?.cause?.code || error?.code || "";
  if (NON_STALE_SOCKET_ERROR_CODES.has(code)) return false;
  if (STALE_SOCKET_ERROR_CODES.has(code)) return true;
  const msg = `${error?.message || ""} ${error?.cause?.message || ""}`.toLowerCase();
  return STALE_SOCKET_ERROR_SUBSTRINGS.some((sub) => msg.includes(sub));
}

// Always fetch through the package's own undici instance so fetch and the
// Agents below come from the same copy — dispatcher options are only guaranteed
// to match within one undici version.
let undiciFetch = null;
let rawFetchOverride = null;
// Test seam: rawFetch bypasses globalThis.fetch (undici directly), so tests
// cannot stub the transport via global fetch. Pass null to restore.
export function setRawFetchForTests(fn) {
  rawFetchOverride = fn;
}
async function rawFetch(url, options) {
  if (rawFetchOverride) return rawFetchOverride(url, options);
  undiciFetch ??= (await import("undici")).fetch;
  return undiciFetch(url, options);
}

// ─── TLS fingerprinting via got-scraping (browser-like JA3) ───────────────
// Disabled: not in use. Kept commented for future re-enable.
// Restore the original block to re-enable per-host JA3 spoofing.
/*
let _gotScraping = null;
let _gotScrapingChecked = false;
const _gotScrapingLoggedHosts = new Set();

async function getGotScraping() {
  if (_gotScrapingChecked) return _gotScraping;
  _gotScrapingChecked = true;
  try {
    const mod = await import("got-scraping");
    _gotScraping = typeof mod.gotScraping === "function" ? mod.gotScraping : null;
    if (_gotScraping) dbg("TLS", "got-scraping loaded (browser-like JA3 enabled)");
  } catch (e) {
    console.warn(`[ProxyFetch] got-scraping unavailable, falling back to native fetch: ${e.message}`);
    _gotScraping = null;
  }
  return _gotScraping;
}

async function gotScrapingFetch(url, options) {
  const gs = await getGotScraping();
  if (!gs) return null;

  const method = (options.method || "GET").toUpperCase();
  const headersInit = options.headers || {};
  const headers = Object.fromEntries(headerEntries(headersInit));

  return new Promise((resolve, reject) => {
    let settled = false;
    const stream = gs.stream({
      url,
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : options.body,
      throwHttpErrors: false,
      retry: { limit: 0 },
      timeout: { request: undefined },
      followRedirect: false,
      decompress: true,
    });

    if (options.signal) {
      const onAbort = () => { try { stream.destroy(new Error("aborted")); } catch { } };
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }

    stream.once("response", (res) => {
      if (settled) return;
      settled = true;
      const resHeaders = new Headers();
      for (const [k, v] of Object.entries(res.headers || {})) {
        if (Array.isArray(v)) v.forEach((x) => resHeaders.append(k, String(x)));
        else if (v != null) resHeaders.set(k, String(v));
      }
      const body = Readable.toWeb(stream);
      resolve(new Response(body, { status: res.statusCode, statusText: res.statusMessage || "", headers: resHeaders }));
    });

    stream.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function tryGotScrapingFetch(url, options) {
  try {
    const res = await gotScrapingFetch(url, options);
    if (res) {
      try {
        const host = new URL(typeof url === "string" ? url : url.toString()).hostname;
        if (!_gotScrapingLoggedHosts.has(host)) {
          _gotScrapingLoggedHosts.add(host);
          dbg("TLS", `using got-scraping for ${host}`);
        }
      } catch { }
    }
    return res;
  } catch (e) {
    console.warn(`[ProxyFetch] got-scraping request failed, fallback to native fetch: ${e.message}`);
    return null;
  }
}
*/

// DNS cache — use Map to avoid prototype pollution via malformed hostnames
const DNS_CACHE = new Map();
const TLS_CERT_ERRORS = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function isTlsCertError(err) {
  const code = err?.cause?.code || err?.code;
  return TLS_CERT_ERRORS.has(code);
}
const MITM_BYPASS_HOSTS = [
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "api.individual.githubcopilot.com",
  "q.us-east-1.amazonaws.com",
  "codewhisperer.us-east-1.amazonaws.com",
  "api2.cursor.sh",
];
const GOOGLE_DNS_SERVERS = ["8.8.8.8", "8.8.4.4"];
const HTTPS_PORT = 443;
const HTTP_SUCCESS_MIN = 200;
const HTTP_SUCCESS_MAX = 300;

function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

/** scheme://host:port only — never credentials. */
function safeProxyHost(proxyUrl) {
  try {
    const parsed = new URL(String(proxyUrl));
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch {
    return "unparseable-proxy-url";
  }
}

/** Destination host only, never the full URL (which may carry a query/path). */
function safeTargetHost(url) {
  try {
    return new URL(typeof url === "string" ? url : url.toString()).host;
  } catch {
    return "unparseable-url";
  }
}

/**
 * Resolve real IP using Google DNS (bypass system DNS)
 */
async function resolveRealIP(hostname) {
  const cached = DNS_CACHE.get(hostname);
  if (cached && Date.now() < cached.expiry) return cached.ip;

  const dns = await import("dns");
  const { promisify } = await import("util");
  const resolver = new dns.Resolver();
  resolver.setServers(GOOGLE_DNS_SERVERS);
  const resolve4 = promisify(resolver.resolve4.bind(resolver));
  const addresses = await resolve4(hostname);
  // SEMUA alamat divalidasi: campuran publik+privat = tolak eksplisit
  // (bukan fallback direct yang me-resolve ulang lewat DNS sistem).
  if (!Array.isArray(addresses) || addresses.length === 0
      || addresses.some((ip) => isPrivateIp(ip))) {
    const err = new Error(`[ProxyFetch] MITM bypass refused: ${hostname} resolves to a private address`);
    err.code = "MITM_BYPASS_PRIVATE";
    err.nonRetryable = true;
    throw err;
  }
  DNS_CACHE.set(hostname, { ip: addresses[0], expiry: Date.now() + MEMORY_CONFIG.dnsCacheTtlMs });
  return addresses[0];
}

/**
 * Check if request should bypass MITM DNS redirect
 */
function shouldBypassMitmDns(url) {
  try {
    // Match persis / suffix bertitik saja: includes() menerima host
    // penyerang "cloudcode-pa.googleapis.com.evil.test" ke cabang yang
    // me-resolve via Google DNS + connect IP hasil resolve tanpa cek
    // privat. Trailing dot FQDN dinormalisasi supaya host sah tetap masuk.
    const hostname = new URL(url).hostname.toLowerCase().replace(/\.+$/, "");
    return MITM_BYPASS_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`));
  } catch { return false; }
}

// Satu implementasi NO_PROXY bersama proxyShared (paritas ssrfGuard
// activeEnvProxyVar): trailing-dot, *././polos, pola berport, CIDR.
export function shouldBypassByNoProxy(targetUrl, noProxyValue) {
  return sharedShouldBypassByNoProxy(targetUrl, noProxyValue);
}

/**
 * Get proxy URL from environment
 */
function getEnvProxyUrl(targetUrl) {
  const noProxy = process.env.NO_PROXY || process.env.no_proxy;
  if (shouldBypassByNoProxy(targetUrl, noProxy)) return null;

  let protocol;
  try { protocol = new URL(targetUrl).protocol; } catch { return null; }

  if (protocol === "https:") {
    return process.env.HTTPS_PROXY || process.env.https_proxy ||
      process.env.ALL_PROXY || process.env.all_proxy;
  }

  return process.env.HTTP_PROXY || process.env.http_proxy ||
    process.env.ALL_PROXY || process.env.all_proxy;
}

/**
 * Normalize proxy URL (allow host:port)
 */
function normalizeProxyUrl(proxyUrl) {
  const normalizedInput = normalizeString(proxyUrl);
  if (!normalizedInput) return null;

  try {

    new URL(normalizedInput);
    return normalizedInput;
  } catch {
    // Allow "127.0.0.1:7890" style values
    return `http://${normalizedInput}`;
  }
}

function resolveConnectionProxyUrl(targetUrl, proxyOptions) {
  const enabled = proxyOptions?.enabled === true || proxyOptions?.connectionProxyEnabled === true;
  if (!enabled) return null;

  const proxyUrlRaw = normalizeString(proxyOptions?.url ?? proxyOptions?.connectionProxyUrl);
  if (!proxyUrlRaw) return null;

  const noProxy = normalizeString(proxyOptions?.noProxy ?? proxyOptions?.connectionNoProxy);
  if (noProxy && shouldBypassByNoProxy(targetUrl, noProxy)) return null;

  return normalizeProxyUrl(proxyUrlRaw);
}

// ISP DPI (VN → api.anthropic.com) RSTs Node's default TLS ClientHello curve
// list; a single curve rewrites the fingerprint enough to pass. Empirically:
// default agent = ECONNRESET 100%, X25519 = through 100%.
const TLS_ECDH_CURVE = process.env.YURROUTER_TLS_ECDH_CURVE || "X25519";
// Fallback khusus api.anthropic.com saat DPI/upstream menolak ClientHello
// dengan ERR_SSL_WRONG_CURVE: retry SEKALI dengan daftar kurva lengkap.
// Default global tetap X25519 (tidak diubah).
const TLS_CURVE_FALLBACK = "X25519:prime256v1:secp384r1";
const TLS_CURVE_FALLBACK_HOSTS = new Set(["api.anthropic.com"]);
const TLS_WRONG_CURVE_CODE = "ERR_SSL_WRONG_CURVE";

// autoSelectFamilyAttemptTimeout = happy eyeballs (RFC 8305): race both address
// families, fall over in 250ms — replaces the old global ipv4first flag, which fixed
// one broken-family network by breaking the other (see claude-code#20240).
// requestTls must stay TLS-options-only (connect-level options belong in `connect`).
const EYEBALLS_CONNECT = { autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 250 };
function buildConnectOptions(insecure, curve = TLS_ECDH_CURVE) {
  return { ...EYEBALLS_CONNECT, ecdhCurve: curve, ...(insecure ? { rejectUnauthorized: false } : {}) };
}

// Deteksi rekursif ERR_SSL_WRONG_CURVE (undici membungkus cause berlapis).
export function isWrongCurveError(error) {
  let cur = error;
  for (let depth = 0; depth < 8 && cur && typeof cur === "object"; depth++) {
    if (cur.code === TLS_WRONG_CURVE_CODE) return true;
    cur = cur.cause;
  }
  return false;
}

function isCurveFallbackHost(url) {
  try {
    return TLS_CURVE_FALLBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

function evictOldest(cacheMap) {
  if (cacheMap.size >= MEMORY_CONFIG.proxyDispatchersMaxSize) {
    const oldestKey = cacheMap.keys().next().value;
    const oldest = cacheMap.get(oldestKey);
    cacheMap.delete(oldestKey);
    try { oldest?.close?.().catch?.(() => {}); } catch { /* abaikan */ }
  }
}

async function getOrCreateDirectAgent(key, insecure, keepAliveTimeout, keepAliveMaxTimeout, guardMode = null, curve = TLS_ECDH_CURVE) {
  const cached = directDispatchers.get(key);
  if (cached) return cached;
  const { Agent } = await import("undici");
  evictOldest(directDispatchers);
  const agent = new Agent({
    connect: {
      timeout: 10000, ...buildConnectOptions(insecure, curve),
      ...(guardMode ? { lookup: createGuardedLookup(guardMode) } : {}),
    },
    headersTimeout: 300000,
    bodyTimeout: 360000,
    keepAliveTimeout,
    keepAliveMaxTimeout,
  });
  directDispatchers.set(key, agent);
  return agent;
}

/**
 * Shared direct dispatcher with capped keep-alive TTL. Prevents undici from
 * reusing idle sockets that upstream edges (NVIDIA NIM, Cloudflare) silently
 * dropped without sending a TCP RST.
 */
export function getDirectDispatcher(insecure = false, guardMode = null, curve = TLS_ECDH_CURVE) {
  const { keepAliveTimeout, keepAliveMaxTimeout } = resolveKeepAliveTimeouts();
  const key = `direct::${insecure ? "insecure" : "secure"}::${keepAliveTimeout}::${keepAliveMaxTimeout}::${guardMode || "none"}::${curve}`;
  return getOrCreateDirectAgent(key, insecure, keepAliveTimeout, keepAliveMaxTimeout, guardMode, curve);
}

/**
 * No-keep-alive retry dispatcher (`keepAliveTimeout: 1ms`) — guarantees a fresh
 * TCP/TLS connection after a poisoned pooled socket or a connect timeout.
 */
export function getFreshRetryDispatcher(insecure = false, guardMode = null, curve = TLS_ECDH_CURVE) {
  const key = `fresh::${insecure ? "insecure" : "secure"}::${guardMode || "none"}::${curve}`;
  return getOrCreateDirectAgent(
    key,
    insecure,
    FRESH_RETRY_KEEPALIVE_TIMEOUT_MS,
    FRESH_RETRY_KEEPALIVE_TIMEOUT_MS,
    guardMode,
    curve
  );
}

/**
 * Create proxy or direct dispatcher lazily (undici-compatible).
 * Always returns a dispatcher — the direct path needs the custom Agent too,
 * otherwise the default global agent's ClientHello gets RST-ed by DPI.
 */
async function getDispatcher(proxyUrl, insecure = false, forceFreshSocket = false, guardMode = null, curve = TLS_ECDH_CURVE) {
  const normalized = normalizeProxyUrl(proxyUrl);
  if (!normalized) {
    return forceFreshSocket
      ? getFreshRetryDispatcher(insecure, guardMode, curve)
      : getDirectDispatcher(insecure, guardMode, curve);
  }
  // undici ProxyAgent tidak bicara SOCKS: tanpa adapter proxyCapable
  // ini error konfigurasi eksplisit, bukan fallback direct diam-diam.
  const scheme = (() => { try { return new URL(normalized).protocol; } catch { return ""; } })();
  if (scheme === "socks5:" || scheme === "socks:") {
    throw configError("[ProxyFetch] Proxy SOCKS butuh adapter proxyCapable (undici tidak mendukung SOCKS)");
  }

  const key = `${normalized}::${insecure ? "insecure" : "secure"}::${curve}`;
  if (!proxyDispatchers.has(key)) {
    evictOldest(proxyDispatchers);
    const { ProxyAgent } = await import("undici");
    const dispatcher = new ProxyAgent({
      uri: normalized,
      connect: { timeout: 10000, ...EYEBALLS_CONNECT },
      headersTimeout: 300000,
      bodyTimeout: 360000,
      proxyTls: { timeout: 10000, ecdhCurve: curve },
      requestTls: { timeout: 10000, ecdhCurve: curve, ...(insecure ? { rejectUnauthorized: false } : {}) },
      // YurRouter local patch (user-approved 22 Nov 2026; re-applied in rebuild
      // Fase 3 — the original lived only in the deleted ~/workspace/9router
      // working tree): never reuse a pooled socket through the egress proxy.
      // Stale pooled sockets hang ~30s (undici headersTimeout) before failing;
      // 1ms keep-alive forces a fresh TCP/TLS connection per request.
      keepAliveTimeout: FRESH_RETRY_KEEPALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: FRESH_RETRY_KEEPALIVE_TIMEOUT_MS,
    });
    proxyDispatchers.set(key, dispatcher);
  }

  return proxyDispatchers.get(key);
}

function isBodyReplaySafe(body) {
  return !(body && typeof body.getReader === "function" && body.locked);
}

async function fetchWithTlsFallback(url, options, proxyUrl, forceFreshSocket = false, tlsState = null) {
  const curve = tlsState?.curveFallback ? TLS_CURVE_FALLBACK : TLS_ECDH_CURVE;
  try {
    // Protocol adapters may need Node's HTTP/1 transport on the direct path.
    // Keep proxy/no-proxy resolution and strict-proxy enforcement here.
    // Dispatcher eksplisit (mis. pin SSRF) tidak boleh diganti directFetch:
    // adapter mengabaikan dispatcher, pin gugur diam-diam.
    if (!proxyUrl && options.directFetch && !options.dispatcher) return await options.directFetch(url, options);
    const dispatcher = options.dispatcher ?? await getDispatcher(proxyUrl, false, forceFreshSocket, options.connectGuard || null, curve);
    return await rawFetch(url, { ...options, dispatcher });
  } catch (err) {
    // 9RouterX #262: insecure TLS retry opt-in saja, default strict.
    // Retry insecure menukar dispatcher dengan agent baru tanpa pin:
    // dispatcher eksplisit (pin SSRF) tidak pernah diganti, error
    // sertifikat dilempar apa adanya (fail-closed).
    const allowInsecureRetry = !options.dispatcher && (options.allowInsecureTlsRetry === true || process.env.ALLOW_INSECURE_TLS_RETRY === "1" || process.env.ALLOW_INSECURE_TLS_RETRY === "true");
    const isStrictSsl = options.strictTls === true || process.env.STRICT_SSL === "true" || process.env.STRICT_SSL === "1";
    if (allowInsecureRetry && !isStrictSsl && isTlsCertError(err)) {
      if (!isBodyReplaySafe(options.body)) {
        throw err;
      }
      // ponytail: in-memory insecure agent fallback for self-signed MITM corporate/antivirus certs
      console.warn(`[ProxyFetch] TLS cert verification failed (${err.cause?.code || err.code}), retrying with insecure TLS: ${safeTargetHost(url)}`);
      const insecureDispatcher = await getDispatcher(proxyUrl, true, forceFreshSocket, options.connectGuard || null, curve);
      return await rawFetch(url, { ...options, dispatcher: insecureDispatcher });
    }

    // DPI/upstream menolak ClientHello dengan ERR_SSL_WRONG_CURVE untuk
    // api.anthropic.com: retry SEKALI dengan daftar kurva lengkap, hanya
    // untuk host persis, body replayable, tanpa dispatcher eksplisit.
    if (
      !options.dispatcher
      && !options.signal?.aborted
      && isBodyReplaySafe(options.body)
      && !tlsState?.curveFallback
      && isCurveFallbackHost(url)
      && isWrongCurveError(err)
    ) {
      if (!tlsState) tlsState = { curveFallback: false };
      tlsState.curveFallback = true;
      console.warn(`[ProxyFetch] TLS wrong curve (${err.cause?.code || err.code}), retrying with fallback curves: ${safeTargetHost(url)}`);
      return await fetchWithTlsFallback(url, options, proxyUrl, forceFreshSocket, tlsState);
    }

    // Stale keep-alive recovery: a pooled socket died before returning headers. Replay
    // once on the fresh-socket dispatcher instead of waiting out the connect timeout.
    if (
      // Policy no-replay (custom node): fresh-socket replay tidak
      // jalan kecuali pra-kirim terbukti (stale-socket bukan bukti).
      !(options.noReplay === true && !isPreSendError(err))
      && !proxyUrl
      && !forceFreshSocket
      && !options.directFetch
      && !options.signal?.aborted
      && isBodyReplaySafe(options.body)
      && isFreshSocketReplayEnabled()
      && isStaleSocketError(err)
    ) {
      dbg("FETCH", `stale keep-alive socket (${err.cause?.code || err.code || err.message}), retrying on fresh socket: ${safeTargetHost(url)}`);
      return await fetchWithTlsFallback(url, options, proxyUrl, true, tlsState);
    }
    throw err;
  }
}

/**
 * Create HTTPS request with manual socket connection (bypass DNS)
 */
async function createBypassRequest(parsedUrl, realIP, options) {
  const httpsModule = await import("https");
  const netModule = await import("net");
  const https = httpsModule.default ?? httpsModule;
  const net = netModule.default ?? netModule;
  const port = parsedUrl.port ? Number(parsedUrl.port) : HTTPS_PORT;
  const hostHeader = parsedUrl.port && port !== HTTPS_PORT
    ? `${parsedUrl.hostname}:${port}` : parsedUrl.hostname;

  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    const fail = (err) => { if (!settled) { settled = true; reject(err); } };
    // Socket timeout 60s pra-header, lalu 360s idle sesudah header.
    socket.setTimeout(60000, () => {
      socket.destroy(new Error("[ProxyFetch] MITM bypass socket timeout"));
    });
    const onAbort = () => {
      const err = options.signal?.reason || new DOMException("Aborted", "AbortError");
      socket.destroy(err instanceof Error ? err : new Error("Aborted"));
      fail(err);
    };
    if (options.signal) {
      if (options.signal.aborted) return onAbort();
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    socket.connect(port, realIP, () => {
      const headers = {};
      for (const [k, v] of headerEntries(options.headers)) headers[k] = v;
      const req = https.request({
        socket,
        servername: parsedUrl.hostname,
        host: parsedUrl.hostname,
        port,
        path: parsedUrl.pathname + parsedUrl.search,
        method: options.method || "POST",
        headers: { ...headers, Host: hostHeader },
      }, (res) => {
        socket.setTimeout(360000, () => res.destroy(new Error("[ProxyFetch] MITM bypass idle timeout")));
        const resHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers || {})) {
          if (Array.isArray(v)) v.forEach((x) => resHeaders.append(k, String(x)));
          else if (v != null) resHeaders.set(k, String(v));
        }
        settled = true;
        resolve(new Response(Readable.toWeb(res), {
          status: res.statusCode,
          statusText: res.statusMessage || "",
          headers: resHeaders,
        }));
      });
      req.on("error", fail);
      const body = options.body;
      if (body && typeof body.getReader === "function") {
        Readable.fromWeb(body).pipe(req);
      } else if (body != null && body !== "") {
        req.end(typeof body === "string" || Buffer.isBuffer(body) || body instanceof Uint8Array
          ? body : JSON.stringify(body));
      } else {
        req.end();
      }
    });

    socket.on("error", fail);
  });
}

// TLS stealth (flag `tlsStealth`, default OFF): env dibaca langsung di
// sini supaya jalur OFF tidak meng-import modul YurRouter sama sekali —
// perilaku lama persis. Nilai sama dengan featureFlags.js.
export function isTlsStealthEnvEnabled(env = process.env) {
  const raw = env.NEXT_PUBLIC_YUR_FEATURE_TLS_STEALTH ?? env.YUR_FEATURE_TLS_STEALTH;
  return ["1", "true", "on", "yes"].includes(String(raw ?? "").trim().toLowerCase());
}

export async function proxyAwareFetch(url, options = {}, proxyOptions = null) {
  const res = await proxyAwareFetchInner(url, options, proxyOptions);
  const maxResponseBytes = options?.maxResponseBytes ?? proxyOptions?.maxResponseBytes;
  if (Number.isFinite(maxResponseBytes) && maxResponseBytes > 0 && res?.body
      && typeof res.body.getReader === "function") {
    // Opt-in cap streaming: hitung terdekompresi, lewat cap cancel
    // reader + error saat dibaca (non-streaming/sse-to-json 32MiB).
    const capped = capBodyStream(res.body, maxResponseBytes, "response body");
    return rebuildResponse(res, capped);
  }
  return res;
}

async function proxyAwareFetchInner(url, options = {}, proxyOptions = null) {
  // Default redirect "error": upstream 30x tidak pernah diikuti diam-diam
  // (kredensial custom-header bocor / SSRF ke internal). Pemanggil yang
  // sah butuh redirect wajib eksplisit: "manual" + guard sendiri (executor
  // base, fetchConfiguredTransport) atau "follow" untuk URL tetap tanpa
  // kredensial. Provider sah yang 30x di jalur chat tetap jalan lewat
  // manual-follow executor base.
  // Audit caller (REVISE e55f0426): redirect sah = unduhan/poll URL dari
  // upstream (grok asset, fal status/response, UC result, image-provider
  // urlToBase64, fetchImageAsBase64) -> manual+guard fetchPublic/
  // fetchConfiguredTransport/re-pin per hop. Sisanya endpoint tetap
  // (token/usage/model/chat executor override) sengaja error: 30x di
  // sana = misconfig upstream, bukan diikuti. Fetch di konteks halaman
  // browser (chatgpt/gemini-web page.evaluate) bukan global ini.
  // Nilai redirect tak sah dinormalisasi ke "error" (fail-closed),
  // sama seperti stealthFetch/TLS adapter.
  const redirectMode = typeof options?.redirect === "string" ? options.redirect.trim().toLowerCase() : "";
  options = { ...options, redirect: ["follow", "manual", "error"].includes(redirectMode) ? redirectMode : "error" };
  // Strip satu set header request + cap (431 -> throw di sini).
  // Kredensial provider tetap diteruskan; x-relay-* caller dibuang
  // sebelum cabang relay memasang miliknya sendiri.
  if (options.headers) {
    // Cap SEBELUM strip: header yang akan dibuang tetap membebani parser.
    assertHeaderCap(headerEntries(options.headers));
    const stripped = stripRequestHeaders(options.headers);
    options = { ...options, headers: stripped };
  }
  // Keep the spoofed Claude Code version current (new models require a minimum CLI version).
  // Refresh in the background: the request uses the version already known, so an
  // unreachable npm registry can never add latency to the chat path.
  if (hasClaudeCliHeader(options?.headers)) {
    void ensureClaudeCliVersion(rawFetch);
    options = { ...options, headers: applyClaudeCliVersion(options.headers) };
  }
  const targetUrl = typeof url === "string" ? url : url.toString();
  // Metadata/userinfo/skema ditolak di semua jalur termasuk direct
  // global fetch; proxy-spesifik divalidasi lagi sesudah proxy resolve.
  validateTargetAndProxy(targetUrl, null);

  // Relay: forward request via relay headers. Sender fail-closed:
  // endpoint publik wajib https (http hanya loopback/LAN), userinfo
  // endpoint ditolak, redirect follow / dispatcher tidak dikomposisi,
  // target privat tidak dikirim ke relay publik (kredensial provider
  // tidak bocor ke relay eksternal untuk target internal). Residual:
  // DNS target di sisi relay tidak terpin (relay memvalidasi literal).
  const vercelRelayUrl = normalizeString(proxyOptions?.vercelRelayUrl);
  if (vercelRelayUrl) {
    if (options.redirect === "follow") {
      throw configError("[ProxyFetch] redirect follow tidak didukung cabang relay; pakai manual + guard pemanggil");
    }
    if (options.dispatcher) {
      throw configError("[ProxyFetch] dispatcher eksplisit tidak bisa dikomposisi dengan relay");
    }
    let relayUrl;
    try { relayUrl = new URL(vercelRelayUrl); } catch {
      throw configError(`[ProxyFetch] Relay URL tidak terparse: ${maskRelaySecret(vercelRelayUrl)}`);
    }
    if (relayUrl.username || relayUrl.password) {
      throw configError("[ProxyFetch] Relay endpoint userinfo ditolak");
    }
    // Endpoint relay sendiri tidak pernah metadata (target sudah
    // dicek di bawah; endpoint metadata = SSRF ke IMDS via relay).
    if (isMetadataHost(relayUrl.hostname)) {
      throw blockedUrlError("metadata host (relay endpoint)");
    }
    const relayIsLocal = isLoopbackOrLanHost(relayUrl.hostname);
    if (relayUrl.protocol === "http:" && !relayIsLocal) {
      throw configError("[ProxyFetch] Relay endpoint publik wajib https (http hanya loopback/LAN)");
    }
    if (relayUrl.protocol !== "http:" && relayUrl.protocol !== "https:") {
      throw configError("[ProxyFetch] Relay endpoint wajib http/https");
    }
    let parsed;
    try { parsed = new URL(targetUrl); } catch {
      throw blockedUrlError("relay target invalid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw blockedUrlError("relay target only http/https allowed");
    }
    if (parsed.username || parsed.password) {
      throw blockedUrlError("relay target userinfo not allowed");
    }
    if (isMetadataHost(parsed.hostname)) {
      throw blockedUrlError("metadata host (relay)");
    }
    if (!relayIsLocal && isPrivateHostLiteral(parsed.hostname)) {
      throw blockedUrlError("target privat ditolak lewat relay publik");
    }
    // Duplikat relay_secret: nilai pertama dipakai, endpoint dibersihkan
    // semua kemunculan. Pool legacy tanpa secret tetap jalan tanpa
    // header (kompat relay lama, keputusan sadar).
    const relaySecret = relayUrl.searchParams.get("relay_secret") || "";
    relayUrl.searchParams.delete("relay_secret");
    const relayEndpoint = relayUrl.toString();
    const relayHeaders = stripRequestHeaders(options.headers);
    if (relaySecret) relayHeaders.set("x-relay-secret", relaySecret);
    relayHeaders.set("x-relay-target", `${parsed.protocol}//${parsed.host}`);
    relayHeaders.set("x-relay-path", `${parsed.pathname}${parsed.search}`);
    assertHeaderCap([...relayHeaders.entries()]);
    const dispatcher = await getDispatcher(normalizeProxyUrl(getEnvProxyUrl(relayEndpoint)));
    const res = await rawFetch(relayEndpoint, { ...options, headers: relayHeaders, dispatcher });
    // Defense-in-depth lawan relay lama: strip response hop-by-hop +
    // content-length/encoding, set-cookie multi dipertahankan.
    // Body null (30x/204) tetap di-strip, bukan lolos apa adanya.
    if (res && Number.isInteger(res.status) && res.headers) {
      return rebuildResponse(res, res.body ?? null, stripResponseHeaders(res.headers));
    }
    return res;
  }

  const connectionProxyUrl = resolveConnectionProxyUrl(targetUrl, proxyOptions);
  // connectionNoProxy cocok = direct sungguhan: env proxy TIDAK
  // diterapkan sesudahnya (operator sudah memutuskan bypass).
  const connectionBypassed = (() => {
    const enabled = proxyOptions?.enabled === true || proxyOptions?.connectionProxyEnabled === true;
    const raw = normalizeString(proxyOptions?.url ?? proxyOptions?.connectionProxyUrl);
    const noProxy = normalizeString(proxyOptions?.noProxy ?? proxyOptions?.connectionNoProxy);
    return enabled && !!raw && !!noProxy && shouldBypassByNoProxy(targetUrl, noProxy);
  })();
  const intendedResolved = !!connectionProxyUrl;
  // P3-3 + REVISE P3-6: proxy dimaksud tak ter-resolve (pool
  // habis/kosong, enabled tanpa URL) = gate menolak WALAU env proxy
  // legacy terpasang dan walau non-strict — env/direct diam-diam
  // membocorkan egress yang operator kira lewat proxy koneksi ini.
  // NO_PROXY env yang cocok juga tidak membatalkan.
  // Preservasi: env-proxy saja (tanpa intended) fallback lama,
  // connectionNoProxy cocok direct sah, URL tersimpan tapi
  // disabled (tanpa pool/enabled) direct sah, strict-tanpa-intended
  // (Qoder) direct sah. Strict mempertahankan definisi intended
  // lama yang lebih luas (termasuk url saja).
  const intendedUnresolved = !intendedResolved && !connectionBypassed && (
    proxyOptions?.strictProxy === true
      ? proxyIntendedFromOptions(proxyOptions)
      : !!(proxyOptions?.proxyPoolId || proxyOptions?.connectionProxyPoolId
        || proxyOptions?.enabled === true
        || proxyOptions?.connectionProxyEnabled === true));
  if (intendedUnresolved) {
    throw configError(proxyOptions?.strictProxy === true
      ? "[ProxyFetch] Proxy required but none resolved (strictProxy=true)"
      : "[ProxyFetch] Proxy dimaksud tidak ter-resolve, direct-retry dilarang");
  }
  const envProxyUrl = (connectionProxyUrl || connectionBypassed)
    ? null : normalizeProxyUrl(getEnvProxyUrl(targetUrl));
  const proxyUrl = connectionProxyUrl || envProxyUrl;
  validateTargetAndProxy(targetUrl, proxyUrl);
  if (options.redirect === "follow" && proxyUrl) {
    throw configError("[ProxyFetch] redirect follow tidak didukung via proxy; pakai manual + guard pemanggil");
  }
  const forceFreshSocket = proxyOptions?.forceFreshSocket === true || options?.forceFreshSocket === true;
  // State TLS per request (bukan global): fallback kurva hanya sekali untuk
  // host api.anthropic.com dan tidak mengubah default X25519 request lain.
  const tlsState = { curveFallback: false };

  // Dispatcher eksplisit (hop terpin SSRF: connect langsung ke IP
  // tervalidasi) tidak bisa dikomposisi dengan proxy env/koneksi: dulu
  // dispatcher menang diam-diam di fetchWithTlsFallback dan request
  // egress direct melewati proxy yang dikonfigurasi (IP asli terekspos).
  // Tolak eksplisit fail-closed. Jalur tanpa dispatcher (termasuk
  // fetchConfigured lokal) tidak berubah: proxy tetap dipakai.
  if (options?.dispatcher && proxyUrl) {
    throw configError(
      `[ProxyFetch] Proxy ${safeProxyHost(proxyUrl)} aktif untuk ${safeTargetHost(targetUrl)} `
      + "tetapi request membawa dispatcher eksplisit (pinning); menolak agar tidak egress "
      + "direct diam-diam melewati proxy (set NO_PROXY untuk host ini atau lepas dispatcher)",
    );
  }

  // Protocol adapters that own their transport (wreq-js TLS impersonation)
  // cannot use an undici dispatcher: they must drive the proxy themselves.
  // Only adapters that declare `proxyCapable` opt in — any other adapter
  // ignores the proxy URL and would leave over the direct interface, so they
  // keep the undici path below.
  if (proxyUrl && options?.directFetch?.proxyCapable === true) {
    try {
      const res = await options.directFetch(url, { ...options, proxyUrl }, proxyUrl);
      // Reported only after the adapter that holds the tunnel returned.
      const via = res?.headers?.get?.("x-9r-proxy-via");
      dbg("PROXY", `PROXY ROUTING VERIFIED | ${safeTargetHost(targetUrl)} | transport=adapter | proxy=${via || safeProxyHost(proxyUrl)} | status=${res?.status}`);
      return stripProxyResponse(res);
    } catch (err) {
      if (proxyOptions?.strictProxy === true) {
        throw new Error(`[ProxyFetch] Proxy required but failed (strictProxy=true): ${maskProxyError(proxyUrl, err)}`);
      }
      // Adapter tidak pernah direct-retry; intended = masked nonRetryable.
      throw intendedResolved ? intendedProxyFailure(proxyUrl, err) : err;
    }
  }

  // TLS stealth via wreq-js (flag `tlsStealth`, default OFF — env mati =
  // blok ini tidak jalan dan modulnya tidak di-import). Adapter yang
  // memiliki transport sendiri (directFetch), dispatcher eksplisit, dan
  // host MITM-bypass (butuh DNS bypass) tidak disentuh. Fallback-nya
  // fetchWithTlsFallback dengan proxyUrl yang sama, jadi proxy/strictProxy
  // tetap dihormati bila wreq-js absen atau gagal.
  if (
    isTlsStealthEnvEnabled()
    && !options?.connectGuard
    && options?.tlsStealth !== false
    && !options?.directFetch
    && !options?.dispatcher
    && targetUrl.startsWith("https://")
    && !shouldBypassMitmDns(targetUrl)
    // strictProxy + proxy dimaksud tapi tak ter-resolve harus menolak di
    // bawah, bukan lolos direct lewat wreq.
    && !(proxyOptions?.strictProxy === true && !intendedResolved && !connectionBypassed
      && proxyIntendedFromOptions(proxyOptions))
  ) {
    let stealthFetchFn = null;
    try {
      ({ stealthFetch: stealthFetchFn } = await import("@/lib/yur/tlsStealth.js"));
    } catch { stealthFetchFn = null; /* modul tak termuat = jalur biasa */ }
    if (typeof stealthFetchFn === "function") {
      return stealthFetchFn(url, options, {
        enabled: true,
        proxyUrl: proxyUrl || "",
        // Fallback meniru jalur biasa persis: proxy dulu, gagal +
        // strictProxy = throw, gagal tanpa strict = direct.
        fallbackFetch: async (u, o) => {
          if (!proxyUrl) return fetchWithTlsFallback(u, o, null, forceFreshSocket, tlsState);
          try {
            return await fetchWithTlsFallback(u, o, proxyUrl, forceFreshSocket, tlsState);
          } catch (proxyError) {
            if (proxyOptions?.strictProxy === true) {
              throw new Error(`[ProxyFetch] Proxy required but failed (strictProxy=true): ${maskProxyError(proxyUrl, proxyError)}`);
            }
            if (intendedResolved) throw intendedProxyFailure(proxyUrl, proxyError);
            if (proxyError.nonRetryable || o?.directFallback === "error") throw proxyError;
            warnProxyFallback(proxyUrl, proxyError);
            return fetchWithTlsFallback(u, o, null, forceFreshSocket, tlsState);
          }
        },
        onTransport: (transport, reason) => dbg(
          "TLS",
          `tlsStealth ${transport} | ${safeTargetHost(targetUrl)} | ${reason}`,
        ),
      });
    }
  }

  // MITM DNS bypass: for known MITM-intercepted hosts, resolve real IP to avoid DNS spoof.
  // Dispatcher eksplisit (pin SSRF) melewati cabang ini: resolveRealIP via
  // Google DNS + connect IP-nya mengabaikan pin dan tanpa cek privat.
  if (!options?.dispatcher && shouldBypassMitmDns(targetUrl)) {
    // strictProxy + proxy dimaksud tapi tak ter-resolve: cabang MITM
    // ini egress direct (resolveRealIP + socket) SEBELUM gate akhir,
    // jadi gate yang sama wajib di sini — nol egress direct host MITM.
    // Strict tanpa intended (Qoder) dan bypass connectionNoProxy/
    // noProxy per-koneksi tetap direct; env NO_PROXY saja tidak
    // membatalkan strict + intended tak ter-resolve (tetap throw).
    if (proxyOptions?.strictProxy === true && !intendedResolved && !connectionBypassed
      && proxyIntendedFromOptions(proxyOptions)) {
      throw configError("[ProxyFetch] Proxy required but none resolved (strictProxy=true)");
    }
    if (options.redirect === "follow") {
      throw new Error("[ProxyFetch] redirect follow tidak didukung MITM bypass; pakai manual");
    }
    if (proxyUrl) {
      // Proxy resolves DNS externally (not affected by /etc/hosts) — use proxy directly
      try {
        return stripProxyResponse(await fetchWithTlsFallback(url, options, proxyUrl, forceFreshSocket, tlsState));
      } catch (proxyError) {
        if (proxyOptions?.strictProxy === true) {
          throw new Error(`[ProxyFetch] Proxy required but failed (strictProxy=true): ${maskProxyError(proxyUrl, proxyError)}`);
        }
        if (intendedResolved) throw intendedProxyFailure(proxyUrl, proxyError);
        if (proxyError.nonRetryable || options.directFallback === "error") throw proxyError;
        warnProxyFallback(proxyUrl, proxyError);
      }
    }
    // No proxy — manually resolve real IP to bypass DNS spoof
    try {
      const parsedUrl = new URL(targetUrl);
      const realIP = await resolveRealIP(parsedUrl.hostname);
      if (realIP) {
        const bypassRes = await createBypassRequest(parsedUrl, realIP, options);
        if (options.redirect === "error" && [301, 302, 303, 307, 308].includes(bypassRes.status)) {
          bypassRes.body?.cancel?.().catch(() => {});
          throw new TypeError("fetch failed: redirect mode is set to error");
        }
        return bypassRes;
      }
    } catch (error) {
      if (String(error?.message || "").includes("redirect mode is set to error")) throw error;
      if (error?.code === "MITM_BYPASS_PRIVATE" || options.signal?.aborted) throw error;
      console.warn(`[ProxyFetch] MITM bypass failed: ${error.message}`);
    }
  }

  if (proxyUrl) {
    try {
      return stripProxyResponse(await fetchWithTlsFallback(url, options, proxyUrl, forceFreshSocket, tlsState));
    } catch (proxyError) {
      // Fallback direct hanya kegagalan jaringan non-strict; error
      // konfigurasi/validasi (nonRetryable) dan directFallback error
      // (hop cross-origin tanpa pin) tidak pernah egress direct.
      if (proxyOptions?.strictProxy === true) {
        throw new Error(`[ProxyFetch] Proxy required but failed (strictProxy=true): ${maskProxyError(proxyUrl, proxyError)}`);
      }
      if (intendedResolved) throw intendedProxyFailure(proxyUrl, proxyError);
      if (proxyError.nonRetryable) throw proxyError;
      if (options.directFallback === "error") {
        throw Object.assign(
          new Error(`[ProxyFetch] Proxy ${safeProxyHost(proxyUrl)} failed and direct fallback is disabled for this hop: ${maskProxyError(proxyUrl, proxyError)}`),
          { nonRetryable: true },
        );
      }
      warnProxyFallback(proxyUrl, proxyError);
      return fetchWithTlsFallback(url, options, null, forceFreshSocket, tlsState);
    }
  }

  // Strict mode means "never leave over the direct IP". Reaching here with a
  // proxy configured but unresolved is exactly that case — an inactive or
  // empty pool, or every proxy removed — so refuse instead of silently
  // exposing the real address (#4333). The catch blocks above only cover a
  // proxy that was actually tried.
  //
  // Gate on a proxy being *intended*: callers like the Qoder executor set
  // strictProxy to mean "do not replay this request directly if the proxy
  // fails" (a replayed COSY signature returns 403), not "a proxy is required".
  // With nothing configured they must keep working.
  // connectionNoProxy bypass yang sah = keputusan operator direct
  // untuk host ini, bukan proxy hilang: strict tidak throw di sana.
  const proxyIntended = proxyIntendedFromOptions(proxyOptions);
  if (proxyOptions?.strictProxy === true && proxyIntended && !connectionBypassed) {
    throw configError("[ProxyFetch] Proxy required but none resolved (strictProxy=true)");
  }

  // got-scraping disabled — use native fetch directly
  // (Re-enable per-host by wrapping with tryGotScrapingFetch when needed)
  return fetchWithTlsFallback(url, options, null, forceFreshSocket, tlsState);
}

/**
 * Patched global fetch with env-proxy support and MITM DNS bypass
 */
async function patchedFetch(url, options = {}) {
  return proxyAwareFetch(url, options, null);
}

// Idempotency guard — only patch once to avoid wrapping multiple times
if (globalThis.fetch !== patchedFetch) {
  globalThis.fetch = patchedFetch;
}

export default patchedFetch;
