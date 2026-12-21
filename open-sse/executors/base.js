import { HTTP_STATUS, RETRY_CONFIG, DEFAULT_RETRY_CONFIG, resolveRetryEntry, FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { shouldRefreshCredentials } from "../services/oauthCredentialManager.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { dbg } from "../utils/debugLog.js";
import { ANTHROPIC_API_VERSION, OPENAI_COMPAT_BASE, ANTHROPIC_COMPAT_BASE } from "../providers/shared.js";
import { resolveOpenAICompatibleApiType } from "../services/provider.js";
import { planRequestForExecutor } from "./nativePlan.js";
import {
  assertHttpUrl, assertPublicUrlResolved, resolvePublicUrlAddresses,
  createPinnedDispatcher, hasActiveEnvProxy, activeEnvProxyUrl, connectGuardModeForUrl,
  guardBodyStream, blockedUrlError,
} from "../../src/shared/utils/ssrfGuard.js";
import { shouldBypassByNoProxy, isLoopbackOrLanHost, rebuildResponse } from "../utils/proxyShared.js";
import { isCustomNodeProvider, isPreSendError, responseAnswered, statusNeedsNoReplay } from "../utils/noReplay.js";
import {
  applyCommandCodeProviderSessionHeader,
  isCommandCodeProviderApiUrl,
  resolveCommandCodeProviderSession,
} from "../shared/commandCodeHeaders.js";

const REDIRECT_CREDENTIAL_HEADERS = ["authorization", "cookie", "x-api-key", "api-key", "x-goog-api-key", "private-token", "x-key", "xi-api-key", "x-subscription-token", "key", "x-portkey-api-key", "x-amz-sso-bearer"];

/**
 * BaseExecutor - Base class for provider executors
 */
export class BaseExecutor {
  constructor(provider, config) {
    this.provider = provider;
    this.config = config;
    this.noAuth = config?.noAuth || false;
  }

  getProvider() {
    return this.provider;
  }

  getBaseUrls() {
    return this.config.baseUrls || (this.config.baseUrl ? [this.config.baseUrl] : []);
  }

  getFallbackCount() {
    return this.getBaseUrls().length || 1;
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    if (this.provider?.startsWith?.("openai-compatible-")) {
      const baseUrl = credentials?.providerSpecificData?.baseUrl || OPENAI_COMPAT_BASE;
      const normalized = baseUrl.replace(/\/$/, "");
      const path = resolveOpenAICompatibleApiType(this.provider, credentials) === "responses" ? "/responses" : "/chat/completions";
      return `${normalized}${path}`;
    }
    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      const baseUrl = credentials?.providerSpecificData?.baseUrl || ANTHROPIC_COMPAT_BASE;
      const normalized = baseUrl.replace(/\/$/, "");
      return `${normalized}/messages`;
    }
    const baseUrls = this.getBaseUrls();
    return baseUrls[urlIndex] || baseUrls[0] || this.config.baseUrl;
  }

  buildHeaders(credentials, stream = true) {
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers
    };

    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      // Anthropic-compatible providers use x-api-key header
      if (credentials.apiKey) {
        headers["x-api-key"] = credentials.apiKey;
      } else if (credentials.accessToken) {
        headers["Authorization"] = `Bearer ${credentials.accessToken}`;
      }
      if (!headers["anthropic-version"]) {
        headers["anthropic-version"] = ANTHROPIC_API_VERSION;
      }
    } else {
      // Standard Bearer token auth for other providers
      if (credentials.accessToken) {
        headers["Authorization"] = `Bearer ${credentials.accessToken}`;
      } else if (credentials.apiKey) {
        headers["Authorization"] = `Bearer ${credentials.apiKey}`;
      }
    }

    if (stream) {
      headers["Accept"] = "text/event-stream";
    }

    return headers;
  }

  // Override in subclass for provider-specific transformations
  transformRequest(model, body, stream, credentials) {
    return body;
  }

  shouldRetry(status, urlIndex) {
    return status === HTTP_STATUS.RATE_LIMITED && urlIndex + 1 < this.getFallbackCount();
  }

  // Override in subclass for provider-specific refresh
  async refreshCredentials(credentials, log, proxyOptions = null) {
    return null;
  }

  needsRefresh(credentials) {
    return shouldRefreshCredentials(this.provider, credentials);
  }

  parseError(response, bodyText) {
    return { status: response.status, message: bodyText || `HTTP ${response.status}` };
  }

  async execute({ model, body, stream, credentials, signal, log, proxyOptions = null, providerOverrides = null, directFetch = null, providerSessionId = null, clientTool = null }) {
    // Sesi CommandCode Provider API dihitung sekali sebelum loop
    // retry/fallback, lalu di-overlay per attempt sesudah plan +
    // providerOverrides (di bawah). Ini menutup plan Rust nativePlan
    // (tidak kenal header ini), override basi, dan field basi:
    // nilai wire selalu sesi percakapan ini. URL tidak cocok
    // predikat tidak disentuh sama sekali.
    const commandCodeSession = resolveCommandCodeProviderSession({
      rawHeaders: credentials?.rawHeaders,
      providerSessionId,
      body,
      connectionId: credentials?.connectionId,
      clientTool,
    });
    const fallbackCount = this.getFallbackCount();
    let lastError = null;
    let lastStatus = 0;
    const retryAttemptsByUrl = {};
    const forceFreshSocketByUrl = {};

    // Merge default retry config with provider-specific config
    const retryConfig = { ...DEFAULT_RETRY_CONFIG, ...this.config.retry };

    // Schedule retry via retryConfig[statusKey]. Returns true when caller should `urlIndex--; continue`
    // response (optional) lets a subclass hook compute a dynamic delay (e.g. antigravity Retry-After).
    const customNode = isCustomNodeProvider(this.provider);
    const tryRetry = async (urlIndex, statusKey, reason, response = null, replayAllowed = true) => {
      // Custom node: retry internal hanya kelas replay-boleh
      // (5xx terjawab selain 504 / pra-kirim) — ambigu nol replay.
      if (customNode && !replayAllowed) return false;
      const { attempts, delayMs } = resolveRetryEntry(retryConfig[statusKey]);
      if (attempts <= 0 || retryAttemptsByUrl[urlIndex] >= attempts) return false;
      // Hook: subclass may derive delay from the response (headers/body). null → skip retry, use fallback.
      let waitMs = delayMs;
      if (response && this.computeRetryDelay) {
        const dynamic = await this.computeRetryDelay(response, retryAttemptsByUrl[urlIndex] + 1, delayMs);
        if (dynamic === false) return false; // hook vetoes retry (e.g. Retry-After too long)
        if (dynamic != null) waitMs = dynamic;
      }
      retryAttemptsByUrl[urlIndex]++;
      log?.debug?.("RETRY", `${reason} retry ${retryAttemptsByUrl[urlIndex]}/${attempts} after ${waitMs / 1000}s`);
      await new Promise(resolve => setTimeout(resolve, waitMs));
      return true;
    };

    for (let urlIndex = 0; urlIndex < fallbackCount; urlIndex++) {
      // Perencanaan per attempt: plan Rust opt-in
      // (YUR_NATIVE_EXECUTOR=1, kelas persis Default/Antigravity)
      // atau plan JS hidup buildUrl -> transformRequest ->
      // buildHeaders; retry/fallback/refresh/proxy tetap di sini.
      // Lihat nativePlan.js + docs/rust-executor-batch2-spec.md.
      const plan = planRequestForExecutor(this, { model, stream, urlIndex, credentials, body });
      const url = plan.url;
      const transformedBody = plan.body;
      const headers = plan.headers;
      // User per-provider override wins over registry headers (blocked names filtered at the API)
      if (providerOverrides?.headers) Object.assign(headers, providerOverrides.headers);
      // …kecuali sesi CommandCode Provider API: overlay sesudah
      // override, hanya bila URL attempt ini cocok predikat.
      if (isCommandCodeProviderApiUrl(url)) {
        applyCommandCodeProviderSessionHeader(headers, url, commandCodeSession);
      }

      if (!retryAttemptsByUrl[urlIndex]) retryAttemptsByUrl[urlIndex] = 0;

      // Abort if upstream doesn't return response headers within connection timeout
      const connectCtrl = new AbortController();
      const timeoutMs = this.config?.timeoutMs || FETCH_CONNECT_TIMEOUT_MS;
      const connectTimer = setTimeout(() => connectCtrl.abort(new Error("fetch connect timeout")), timeoutMs);
      const mergedSignal = signal ? AbortSignal.any([signal, connectCtrl.signal]) : connectCtrl.signal;

      const safeLogUrl = (() => { try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return "invalid-url"; } })();
      try {
        const bodyStr = JSON.stringify(transformedBody);
        const fetchT0 = Date.now();
dbg("FETCH", `${this.provider.toUpperCase()} → ${safeLogUrl} | body=${bodyStr.length}B | connectTimeout=${timeoutMs}ms`);
        const effectiveProxyOptions = forceFreshSocketByUrl[urlIndex]
          ? { ...(proxyOptions || {}), forceFreshSocket: true }
          : proxyOptions;
        // Redirect manual + guard SSRF: baseUrl terkonfigurasi boleh privat
        // (self-hosted), tapi hop beda origin wajib publik (DNS strict),
        // kredensial dicabut cross-origin, publik tidak boleh balik ke
        // origin privat terkonfigurasi. Adapter directFetch yang mengikuti
        // redirect internal tetap residual terdokumentasi.
        assertHttpUrl(url);
        const configuredOrigin = new URL(url).origin;
        // SSRF3: hop awal hostname non-lokal guarded lookup connect-time
        // public-only; lokal/literal privat non-metadata (metadata
        // sudah diblokir assertHttpUrl di semua jalur termasuk relay).
        const initialGuardMode = connectGuardModeForUrl(url);
        let currentGuardMode = initialGuardMode;
        // Relay publik + hostname awal non-lokal: DNS target dicek di
        // sini (relay hanya classifier literal); relay lokal/LAN dan
        // target lokal/literal tetap semantik lama.
        if (effectiveProxyOptions?.vercelRelayUrl && initialGuardMode === "public-only") {
          let relayHost = "";
          try { relayHost = new URL(effectiveProxyOptions.vercelRelayUrl).hostname; } catch { /* proxyFetch yang menolak */ }
          if (relayHost && !isLoopbackOrLanHost(relayHost)) {
            await assertPublicUrlResolved(url, { strictDns: true, signal: mergedSignal });
          }
        }
        // Sama untuk connection-proxy PUBLIK: DNS target dicek di sini
        // (proxy yang me-resolve, hostname rebind ke privat tidak
        // dikirim ke proxy eksternal). Proxy LAN/loopback =
        // split-horizon sah, tidak dicek; connectionNoProxy bypass =
        // direct ter-guard connect-time; target lokal/literal =
        // semantik lama (proxyFetch menolak literal privat via proxy
        // publik).
        if (!effectiveProxyOptions?.vercelRelayUrl && initialGuardMode === "public-only") {
          const proxyEnabled = effectiveProxyOptions?.connectionProxyEnabled === true
            || effectiveProxyOptions?.enabled === true;
          const proxyRaw = effectiveProxyOptions?.connectionProxyUrl
            || effectiveProxyOptions?.url || "";
          const noProxy = effectiveProxyOptions?.connectionNoProxy
            ?? effectiveProxyOptions?.noProxy ?? "";
          const bypassed = !!(noProxy && shouldBypassByNoProxy(url, noProxy));
          if (proxyEnabled && proxyRaw && !bypassed) {
            let proxyHost = "";
            try {
              proxyHost = new URL(proxyRaw.includes("://") ? proxyRaw : `http://${proxyRaw}`).hostname;
            } catch { /* proxyFetch yang menolak */ }
            if (proxyHost && !isLoopbackOrLanHost(proxyHost)) {
              await assertPublicUrlResolved(url, { strictDns: true, signal: mergedSignal });
            }
          } else if (!(proxyEnabled && proxyRaw && bypassed)) {
            // Env proxy PUBLIK (tanpa connection-proxy): proxy yang
            // me-resolve target, sama seperti connection-proxy publik
            // — hostname awal non-lokal wajib assertPublic sebelum
            // dikirim ke proxy eksternal. NO_PROXY bypass sudah
            // membuat activeEnvProxyUrl null; connectionNoProxy
            // bypass di atas berarti env tidak diterapkan proxyFetch;
            // env proxy LAN/loopback = split-horizon sah, tidak dicek.
            const envProxyUrl = activeEnvProxyUrl(url);
            if (envProxyUrl) {
              let envProxyHost = "";
              try {
                envProxyHost = new URL(
                  envProxyUrl.includes("://") ? envProxyUrl : `http://${envProxyUrl}`).hostname;
              } catch { /* proxyFetch yang menolak */ }
              if (envProxyHost && !isLoopbackOrLanHost(envProxyHost)) {
                await assertPublicUrlResolved(url, { strictDns: true, signal: mergedSignal });
              }
            }
          }
        }
        let currentUrl = url;
        let currentHeaders = { ...headers };
        let currentMethod = "POST";
        let currentBody = bodyStr;
        let leftConfigured = false;
        let response;
        // TOCTOU (batch 2): hop yang wajib publik di jalur DIRECT
        // dipin ke IP tervalidasi (pola fetchConfigured 1a). Via
        // proxy/relay/directFetch pin tidak bisa dikomposisi: hop
        // divalidasi literal+DNS (assertPublicUrlResolved) dan
        // residual resolusi di proxy/relay didokumentasikan — bukan
        // anti-rebinding di jalur itu. Hop awal terkonfigurasi boleh
        // privat (self-hosted) dan tidak dipin, sama seperti 1a.
        // Dinilai PER HOP: hop yang cocok connectionNoProxy egress
        // DIRECT (proxyFetch melewati proxy koneksi), jadi hop itu
        // wajib dipin seperti direct biasa — bukan dianggap via proxy.
        const viaProxyOrRelayFor = (hopUrl) => {
          if (effectiveProxyOptions?.vercelRelayUrl) return true;
          const proxyEnabled = effectiveProxyOptions?.connectionProxyEnabled === true
            || effectiveProxyOptions?.enabled === true;
          const proxyUrl = effectiveProxyOptions?.connectionProxyUrl
            || effectiveProxyOptions?.url;
          if (!proxyEnabled || !proxyUrl) return false;
          const noProxy = effectiveProxyOptions?.connectionNoProxy
            ?? effectiveProxyOptions?.noProxy ?? "";
          return !(noProxy && shouldBypassByNoProxy(hopUrl, noProxy));
        };
        let pinnedDispatcher = null;
        try {
          for (let hop = 0; ; hop++) {
            response = await proxyAwareFetch(currentUrl, {
              method: currentMethod,
              headers: currentHeaders,
              body: currentBody,
              signal: mergedSignal,
              redirect: "manual",
              ...(directFetch ? { directFetch } : {}),
              ...(pinnedDispatcher ? { dispatcher: pinnedDispatcher } : {}),
              connectGuard: currentGuardMode,
              ...(customNode ? { noReplay: true } : {}),
              // Hop sesudah keluar origin terkonfigurasi via proxy gagal:
              // jangan fallback direct tanpa pin (directFallback error).
              // Hop awal mempertahankan fallback asal (direct ter-guard).
              ...(leftConfigured ? { directFallback: "error" } : {}),
            }, effectiveProxyOptions);
            const location = [301, 302, 303, 307, 308].includes(response.status)
              ? response.headers?.get?.("location") : null;
            if (!location) break;
            // Semua jalur throw sesudah response diterima wajib cancel
            // body (socket tidak tertahan) + tutup dispatcher terpin.
            try {
              if (hop >= 5) throw blockedUrlError("too many redirects");
              let nextUrl;
              try { nextUrl = new URL(location, currentUrl).toString(); }
              catch { throw blockedUrlError("URL redirect tidak valid (malformed Location)"); }
              assertHttpUrl(nextUrl);
              if (new URL(currentUrl).protocol === "https:" && new URL(nextUrl).protocol === "http:" && new URL(nextUrl).origin !== new URL(currentUrl).origin) {
                throw blockedUrlError("https to http downgrade redirect");
              }
              let nextRequiresPublic = false;
              if (new URL(nextUrl).origin !== configuredOrigin) {
                leftConfigured = true;
                nextRequiresPublic = true;
              } else if (leftConfigured) {
                nextRequiresPublic = true;
              }
              let nextDispatcher = null;
              if (nextRequiresPublic) {
                currentGuardMode = "public-only";
                if (!viaProxyOrRelayFor(nextUrl) && !directFetch && !hasActiveEnvProxy(nextUrl)) {
                  const addresses = await resolvePublicUrlAddresses(nextUrl, { signal: mergedSignal });
                  nextDispatcher = createPinnedDispatcher(addresses);
                } else {
                  await assertPublicUrlResolved(nextUrl, { strictDns: true, signal: mergedSignal });
                }
              } else {
                // Same-origin: guard yang sama dengan hop awal.
                currentGuardMode = initialGuardMode;
              }
              await response.body?.cancel?.().catch(() => {});
              pinnedDispatcher?.close?.().catch(() => {});
              pinnedDispatcher = nextDispatcher;
              if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
                currentHeaders = { ...currentHeaders };
                for (const name of Object.keys(currentHeaders)) {
                  const lower = name.toLowerCase();
                  if (REDIRECT_CREDENTIAL_HEADERS.includes(lower) || /(api[-_]?key|access[-_]?key|private[-_]?key|(^|[-_])key$|token|secret|cookie|credential|session|password|signature|bearer|(^|[-_])jwt($|[-_])|(^|[-_])auth($|[-_])|authorization)/.test(lower)) delete currentHeaders[name];
                }
              }
              if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === "POST")) {
                currentMethod = "GET";
                currentBody = undefined;
                for (const name of Object.keys(currentHeaders)) {
                  if (["content-type", "content-length"].includes(name.toLowerCase())) delete currentHeaders[name];
                }
              }
              currentUrl = nextUrl;
            } catch (err) {
              await response.body?.cancel?.().catch(() => {});
              pinnedDispatcher?.close?.().catch(() => {});
              pinnedDispatcher = null;
              throw err;
            }
          }
        } catch (err) {
          pinnedDispatcher?.close?.().catch(() => {});
          throw err;
        }
        // close() undici menunggu body selesai: response final aman.
        pinnedDispatcher?.close?.().catch(() => {});
        clearTimeout(connectTimer);
        const ct = response.headers?.get?.("content-type") || "";
        const cl = response.headers?.get?.("content-length") || "?";
        dbg("FETCH", `${this.provider.toUpperCase()} ← ${response.status} | ttft=${Date.now() - fetchT0}ms | ct=${ct} | cl=${cl}`);

        // Custom node: klasifikasi sama chatCore — 408/504 dan 5xx
        // tanpa jawaban (body kosong, x-request-id saja) nol retry
        // internal; 5xx terjawab (body/header retry) boleh.
        const replayAllowed = !customNode
          || !statusNeedsNoReplay(response.status,
            response.status >= 500 ? await responseAnswered(response) : true);
        if (await tryRetry(urlIndex, response.status, `status ${response.status}`, response,
          replayAllowed)) {
          await response.body?.cancel?.().catch(() => {});
          // A 502 from an edge is typically a poisoned keep-alive socket — retry fresh.
          if (response.status === HTTP_STATUS.BAD_GATEWAY) forceFreshSocketByUrl[urlIndex] = true;
          urlIndex--;
          continue;
        }

        if (!customNode && this.shouldRetry(response.status, urlIndex)) {
          await response.body?.cancel?.().catch(() => {});
          log?.debug?.("RETRY", `${response.status} on ${safeLogUrl}, trying fallback ${urlIndex + 1}`);
          lastStatus = response.status;
          continue;
        }

        // Body guard: non-stream deadline total (default 180s), stream
        // cap (default 128MiB, env 0 = mati). Error berkode + cancel.
        if (response?.body && typeof response.body.getReader === "function") {
          const deadlineMs = stream ? 0
            : (Number(process.env.EXECUTOR_BODY_DEADLINE_MS) > 0
              ? Number(process.env.EXECUTOR_BODY_DEADLINE_MS) : 180000);
          const streamCapRaw = process.env.EXECUTOR_STREAM_MAX_BYTES;
          // Non-stream cap 32MiB kembali (dulu opt-in proxyFetch,
          // sempat hilang saat deadline ditambah): deadline + cap
          // dua-duanya aktif. Stream cap env seperti sebelumnya.
          const maxBytes = !stream ? 32 * 1024 * 1024
            : (streamCapRaw === "0" ? 0
              : (Number(streamCapRaw) > 0 ? Number(streamCapRaw) : 128 * 1024 * 1024));
          const guarded = guardBodyStream(response.body, { maxBytes, deadlineMs });
          if (guarded !== response.body) {
            response = rebuildResponse(response, guarded);
          }
        }
        return { response, url, headers, transformedBody };
      } catch (error) {
        clearTimeout(connectTimer);
        lastError = error;
        const isConnectTimeout = connectCtrl.signal.aborted && error.name === "AbortError";
        dbg("FETCH", `${this.provider.toUpperCase()} ✖ ${error.name}: ${error.message}${isConnectTimeout ? " (connect timeout)" : ""}`);
        // Connect timeout is internal — convert to retryable network error, don't propagate AbortError
        if (error.name === "AbortError" && !isConnectTimeout) throw error;
        if (error.nonRetryable) throw error;

        // Map network/fetch exceptions to 502 retry config; force a fresh socket on retry
        // so a silently-dropped keep-alive socket is never reused from the pool.
        // Timer connectCtrl adalah deadline HEADER, bukan fase
        // connect: request custom mungkin sudah diproses upstream,
        // jadi nol retry kecuali pra-kirim terbukti kode
        // (UND_ERR_CONNECT_TIMEOUT dsb via isPreSendError).
        if (await tryRetry(urlIndex, HTTP_STATUS.BAD_GATEWAY, `network "${error.message}"`, null,
          isPreSendError(error))) {
          forceFreshSocketByUrl[urlIndex] = true;
          urlIndex--;
          continue;
        }

        if (!customNode && urlIndex + 1 < fallbackCount) {
          log?.debug?.("RETRY", `Error on ${safeLogUrl}, trying fallback ${urlIndex + 1}`);
          continue;
        }
        throw error;
      }
    }

    throw lastError || new Error(`All ${fallbackCount} URLs failed with status ${lastStatus}`);
  }
}

export default BaseExecutor;
