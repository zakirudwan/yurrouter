import { ProxyAgent, fetch as undiciFetch } from "undici";
import { assertPublicUrlResolved, blockedUrlError } from "@/shared/utils/ssrfGuard.js";

const DEFAULT_TEST_URL = "https://google.com/";
const DEFAULT_TIMEOUT_MS = 8000;

function getErrorMessage(err) {
  if (!err) return "Unknown error";
  const base = err?.message || String(err);
  const causeCode = err?.cause?.code || err?.code;
  const causeMessage = err?.cause?.message;

  if (causeMessage && causeMessage !== base) {
    return causeCode ? `${base}: ${causeMessage} (${causeCode})` : `${base}: ${causeMessage}`;
  }

  if (causeCode && !base.includes(causeCode)) {
    return `${base} (${causeCode})`;
  }

  return base;
}

function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

export async function testProxyUrl({ proxyUrl, testUrl, timeoutMs, localCaller = false, method = "HEAD" } = {}) {
  const normalizedProxyUrl = normalizeString(proxyUrl);
  if (!normalizedProxyUrl) {
    return { ok: false, status: 400, error: "proxyUrl is required" };
  }

  const normalizedTestUrl = normalizeString(testUrl) || DEFAULT_TEST_URL;
  const normalizedMethod = String(method).trim().toUpperCase() === "GET" ? "GET" : "HEAD";
  const timeoutMsRaw = Number(timeoutMs);
  const normalizedTimeoutMs =
    Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0
      ? Math.min(timeoutMsRaw, 30000)
      : DEFAULT_TIMEOUT_MS;

  let dispatcher;

  try {
    try {
      dispatcher = new ProxyAgent({ uri: normalizedProxyUrl });
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: `Invalid proxy URL: ${err?.message || String(err)}`,
      };
    }

    const controller = new AbortController();
    const startedAt = Date.now();
    const timer = setTimeout(() => controller.abort(), normalizedTimeoutMs);

    try {
      // Redirect manual: target hop wajib publik (strict DNS) untuk caller
      // remote — proxy tidak boleh dipakai memantul ke internal. Caller
      // lokal boleh tes target LAN. google.com HEAD 301 ke www tetap lolos.
      let currentUrl = normalizedTestUrl;
      let res;
      for (let hop = 0; ; hop++) {
        if (!localCaller) await assertPublicUrlResolved(currentUrl, { strictDns: true });
        res = await undiciFetch(currentUrl, {
          method: normalizedMethod,
          dispatcher,
          signal: controller.signal,
          redirect: "manual",
          headers: { "User-Agent": "YurRouter" },
        });
        const location = [301, 302, 303, 307, 308].includes(res.status)
          ? res.headers.get("location") : null;
        if (!location) break;
        if (hop >= 5) throw blockedUrlError("too many redirects");
        const nextUrl = new URL(location, currentUrl).toString();
        if (new URL(currentUrl).protocol === "https:" && new URL(nextUrl).protocol === "http:"
            && new URL(nextUrl).origin !== new URL(currentUrl).origin) {
          throw blockedUrlError("https to http downgrade redirect");
        }
        await res.body?.cancel?.().catch(() => {});
        currentUrl = nextUrl;
      }

      await res.body?.cancel?.().catch(() => {});
      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        url: currentUrl,
        elapsedMs: Date.now() - startedAt,
      };
    } catch (err) {
      const message =
        err?.name === "AbortError"
          ? "Proxy test timed out"
          : getErrorMessage(err);
      return { ok: false, status: 500, error: message };
    } finally {
      clearTimeout(timer);
    }
  } finally {
    try {
      await dispatcher?.close?.();
    } catch {
      // ignore
    }
  }
}
