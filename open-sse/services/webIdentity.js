// Identity + liveness probes for web-cookie providers.
//
// Two callers share this: "Login via Browser" names the captured connection
// after the account it belongs to, and the connection Test button needs a real
// probe per provider (the generic API-key probe has no idea how to talk to a
// web session). A probe answers three things — ok / rejected / unknown — so a
// flaky network never flips a healthy connection to "error".
import https from "node:https";
import { extractCookieValue, normalizeSessionCookieHeader, normalizeCookieHeaderInput } from "../utils/webCookieAuth.js";
import { normalizeGeminiValidationCookie } from "../utils/geminiCookies.js";
import { grokTlsFetch, GROK_TLS_USER_AGENT } from "./grokTlsClient.js";
import { fetchConfiguredTransport, resolvePublicUrlAddresses } from "../../src/shared/utils/ssrfGuard.js";
import { readBodyTextCapped } from "../utils/proxyShared.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15000;

const OK = (email = "") => ({ ok: true, status: "valid", email });

// Strict pool dimaksud tapi proxy tidak ter-resolve: egress direct
// dilarang di SEMUA probe — termasuk jalur khusus Gemini
// (geminiHttpsGet) dan Grok (grokTlsFetch) yang tidak lewat
// request(). Dicek di awal fetchWebIdentity sebelum probe apa pun.
function strictIntendedUnresolved(effectiveProxy) {
  return effectiveProxy?.strictProxy === true
    && !!(effectiveProxy.proxyPoolId || effectiveProxy.connectionProxyPoolId)
    && !effectiveProxy.vercelRelayUrl
    && !(effectiveProxy.connectionProxyEnabled && effectiveProxy.connectionProxyUrl);
}
const strictUnresolvedError = () => Object.assign(
  new Error("[ProxyFetch] Proxy required but none resolved (strictProxy=true)"),
  { nonRetryable: true, code: "PROXY_CONFIG" });
const REJECTED = (error) => ({ ok: false, status: "invalid", error });
const UNKNOWN = (error) => ({ ok: false, status: "unknown", error });

export function cookieJar(raw) {
  const jar = new Map();
  for (const part of String(raw || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return jar;
}


function decodeJwtPayload(token) {
  try {
    const b64 = String(token || "").replace(/^base64-/, "").split(".")[1];
    if (!b64) return null;
    return JSON.parse(Buffer.from(b64 + "=".repeat((4 - (b64.length % 4)) % 4), "base64").toString("utf8"));
  } catch {
    return null;
  }
}


const IDENTITY_MAX_BYTES = 1024 * 1024;
// Jalur guard SSRF3: redirect manual (cookie/kredensial dicabut
// cross-origin), pin hop publik di jalur direct, proxy/relay
// diteruskan, cap body streaming, timeout total probe.
async function request(url, { method = "GET", headers = {}, body } = {}, opts = {}) {
  try {
    const init = {
      method,
      headers: { "User-Agent": UA, ...headers },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    };
    const effectiveProxy = opts.effectiveProxy || null;
    // Strict pool dimaksud tapi proxy tidak ter-resolve: jangan
    // egress direct diam-diam (bentuk error sama proxyFetch).
    if (strictIntendedUnresolved(effectiveProxy)) throw strictUnresolvedError();
    const requirePublicInitial = !opts.localCaller;
    let hopCount = 0;
    let res;
    if (effectiveProxy?.vercelRelayUrl) {
      const { proxyAwareFetch } = await import("../utils/proxyFetch.js");
      res = await fetchConfiguredTransport(url, init, {
        transport: (u, i) => proxyAwareFetch(u,
          { ...i, ...(hopCount++ > 0 ? { directFallback: "error" } : {}) },
          { vercelRelayUrl: effectiveProxy.vercelRelayUrl }),
        requirePublicInitial,
        crossOriginCredentialBody: "reject",
      });
    } else if (effectiveProxy?.connectionProxyEnabled && effectiveProxy?.connectionProxyUrl) {
      const { proxyAwareFetch } = await import("../utils/proxyFetch.js");
      res = await fetchConfiguredTransport(url, init, {
        transport: (u, i) => proxyAwareFetch(u,
          { ...i, ...(hopCount++ > 0 ? { directFallback: "error" } : {}) },
          {
            connectionProxyEnabled: true,
            connectionProxyUrl: effectiveProxy.connectionProxyUrl,
            connectionNoProxy: effectiveProxy.connectionNoProxy || "",
            proxyPoolId: effectiveProxy.proxyPoolId || effectiveProxy.connectionProxyPoolId || null,
            strictProxy: effectiveProxy.strictProxy === true,
          }),
        requirePublicInitial,
        crossOriginCredentialBody: "reject",
      });
    } else {
      res = await fetchConfiguredTransport(url, init, {
        transport: (u, i) => fetch(u, i),
        requirePublicInitial,
        pinPublicHops: true,
        crossOriginCredentialBody: "reject",
      });
    }
    const text = await readBodyTextCapped(res, IDENTITY_MAX_BYTES, "identity response body").catch(() => "");
    return { status: res.status, ok: res.ok, text };
  } catch (error) {
    return { status: 0, ok: false, error: error?.message || String(error) };
  }
}

/** Gemini sends response headers too large for undici's default cap. */
async function geminiHttpsGet(url, headers, opts = {}) {
  // Proxy/relay: jalur guard biasa (kehilangan maxHeaderSize khusus).
  if (opts.effectiveProxy?.vercelRelayUrl
      || (opts.effectiveProxy?.connectionProxyEnabled && opts.effectiveProxy?.connectionProxyUrl)) {
    return request(`https://gemini.google.com${url}`, { headers }, opts);
  }
  // Direct: resolve+validasi publik, connect hanya ke IP terpin
  // (lookup override), cap body 2MiB dengan destroy, timeout.
  let addresses;
  try {
    addresses = await resolvePublicUrlAddresses("https://gemini.google.com/app");
  } catch (error) {
    return { status: 0, ok: false, error: error?.message || String(error) };
  }
  return new Promise((resolvePromise) => {
    // Settle SEKALI di semua jalur: end/error/aborted/close/destroy.
    // Cap >2MiB destroy tanpa error hanya memicu aborted+close —
    // tanpa handler itu promise hang selamanya.
    let settled = false;
    const resolve = (value) => { if (!settled) { settled = true; resolvePromise(value); } };
    const req = https.request(
      {
        host: "gemini.google.com", path: url, method: "GET",
        maxHeaderSize: 2 * 1024 * 1024,
        headers: { "User-Agent": UA, ...headers },
        lookup: (_host, options, callback) => {
          const list = options?.family
            ? addresses.filter((a) => a.family === options.family) : addresses;
          if (!list.length) return callback(new Error("getaddrinfo ENOTFOUND pinned"));
          if (options?.all) return callback(null, list);
          return callback(null, list[0].address, list[0].family);
        },
      },
      (res) => {
        let body = "";
        let bytes = 0;
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (settled) return;
          bytes += Buffer.byteLength(chunk);
          if (bytes > 2 * 1024 * 1024) {
            const capError = new Error("identity response body exceeds cap of 2097152 bytes (too large)");
            resolve({ status: 0, ok: false, error: capError.message });
            try { res.destroy(capError); } catch { /* sudah settle */ }
            return;
          }
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, ok: res.statusCode === 200, text: body }));
        res.on("error", (error) => resolve({ status: 0, ok: false, error: error.message }));
        res.on("aborted", () => resolve({ status: 0, ok: false, error: "identity response aborted" }));
        res.on("close", () => resolve({ status: 0, ok: false, error: "identity response closed before end" }));
      }
    );
    req.on("error", (error) => resolve({ status: 0, ok: false, error: error.message }));
    req.on("close", () => resolve({ status: 0, ok: false, error: "identity request closed" }));
    req.setTimeout(TIMEOUT_MS, () => {
      resolve({ status: 0, ok: false, error: "timeout" });
      try { req.destroy(new Error("timeout")); } catch { /* sudah settle */ }
    });
    req.end();
  });
}

const PROBES = {
  async "deepseek-web"(credential, opts = {}) {
    let token = String(credential || "").trim();
    try {
      const parsed = JSON.parse(token);
      if (typeof parsed?.value === "string") token = parsed.value;
    } catch { /* raw token */ }
    if (!token) return REJECTED("Missing userToken");

    const res = await request("https://chat.deepseek.com/api/v0/users/current", {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "*/*",
        Origin: "https://chat.deepseek.com",
        Referer: "https://chat.deepseek.com/",
        "X-Client-Bundle-Id": "com.deepseek.chat",
        "X-Client-Platform": "web",
        "X-Client-Version": "2.0.0",
      },
    }, opts);
    if (!res.status) return UNKNOWN(res.error);
    if (res.status === 401 || res.status === 403) return REJECTED("userToken is invalid or expired");
    if (!res.ok) return UNKNOWN(`DeepSeek returned HTTP ${res.status}`);

    let json = null;
    try { json = JSON.parse(res.text); } catch { return UNKNOWN("DeepSeek returned invalid JSON"); }
    // Auth failures arrive as HTTP 200 with application-level code 40003.
    if (Number(json?.code) === 40003) return REJECTED("userToken is invalid or expired");
    const biz = json?.data?.biz_data;
    if (!biz?.token) return REJECTED("DeepSeek rejected the userToken");
    return OK(biz.email || "");
  },

  async "chatgpt-web"(credential, opts = {}) {
    const cookie = normalizeSessionCookieHeader(credential, "__Secure-next-auth.session-token");
    if (!cookie) return REJECTED("Missing session cookie");
    const res = await request("https://chatgpt.com/api/auth/session", {
      headers: { Cookie: cookie, Accept: "application/json" },
    }, opts);
    if (!res.status) return UNKNOWN(res.error);
    if (res.status === 401 || res.status === 403) return REJECTED("Session cookie is invalid or expired");
    if (!res.ok) return UNKNOWN(`ChatGPT returned HTTP ${res.status}`);
    let json = null;
    try { json = JSON.parse(res.text); } catch { return UNKNOWN("ChatGPT returned invalid JSON"); }
    const email = json?.user?.email;
    if (!email) return REJECTED("ChatGPT session is not signed in");
    return OK(email);
  },

  async "grok-web"(credential, opts = {}) {
    const cookie = [extractCookieValue(credential, "sso") ? `sso=${extractCookieValue(credential, "sso")}` : ""]
      .filter(Boolean).join("; ");
    if (!cookie) return REJECTED("Missing sso cookie");
    const headers = { Cookie: credential, "User-Agent": GROK_TLS_USER_AGENT, Accept: "application/json", Origin: "https://grok.com", Referer: "https://grok.com/" };
    let res = null;
    const hasProxy = !!(opts.effectiveProxy?.vercelRelayUrl
      || (opts.effectiveProxy?.connectionProxyEnabled && opts.effectiveProxy?.connectionProxyUrl));
    try {
      if (hasProxy) throw new Error("proxy configured: guard path");
      const tls = await grokTlsFetch("https://grok.com/api/auth/session", { method: "GET", headers, timeoutMs: TIMEOUT_MS });
      res = { status: tls.status, ok: tls.ok, text: await readBodyTextCapped(tls, IDENTITY_MAX_BYTES, "identity response body").catch(() => "") };
    } catch {
      res = await request("https://grok.com/api/auth/session", { headers }, opts);
    }
    if (!res.status) return UNKNOWN(res.error);
    if (res.status === 401 || res.status === 403) return REJECTED("sso cookie is invalid or expired");
    if (!res.ok) return UNKNOWN(`Grok returned HTTP ${res.status}`);
    let json = null;
    try { json = JSON.parse(res.text); } catch { return UNKNOWN("Grok returned invalid JSON"); }
    if (json?.status !== "authenticated") return REJECTED("Grok session is not signed in");
    return OK(json?.session?.email || "");
  },


  async "gemini-web"(credential, opts = {}) {
    const cookie = normalizeGeminiValidationCookie(String(credential || ""));
    if (!cookie) return REJECTED("Missing __Secure-1PSID cookie");
    const res = await geminiHttpsGet("/app", { Cookie: cookie, Accept: "text/html,application/xhtml+xml" }, opts);
    if (!res.status) return UNKNOWN(res.error);
    if (res.status === 401 || res.status === 403) return REJECTED("__Secure-1PSID cookie is invalid or expired");
    if (!res.ok) return UNKNOWN(`Gemini returned HTTP ${res.status}`);
    // A signed-out landing page also answers 200; only a real session carries SNlM0e.
    if (!/"SNlM0e"\s*:\s*"[^"]+"/.test(res.text)) return REJECTED("Gemini session is not signed in");
    return OK("");
  },

  async "muse-web"(credential, opts = {}) {
    try {
      credential = normalizeCookieHeaderInput(credential);
    } catch (error) {
      return REJECTED(error.message);
    }
    if (!cookieJar(credential).get("hatch_sess")) return REJECTED("Missing hatch_sess cookie");
    const res = await request("https://muse.ai/api/session", {
      headers: { Cookie: credential, Accept: "application/json", Origin: "https://muse.ai", Referer: "https://muse.ai/thread/new" },
    }, opts);
    if (!res.status) return UNKNOWN(res.error);
    if (res.status === 401 || res.status === 403) return REJECTED("muse.ai session cookie is invalid or expired");
    if (!res.ok) return UNKNOWN(`muse.ai returned HTTP ${res.status}`);
    return OK("");
  },


  // The identity lives inside the Supabase SSR auth cookie — no network needed.

  async "uc-web"(credential, opts = {}) {
    const jar = cookieJar(credential);
    const client = jar.get("__client");
    if (!client) return REJECTED("Missing __client cookie");
    const clerkOrigin = "https://uncensored.com";
    // Legacy __client JWTs carry `sid`; current ones only `{id, rotating_token}`,
    // so fall back to the client's own session list.
    let sid = decodeJwtPayload(client)?.sid;
    if (typeof sid !== "string" || !sid) {
      const list = await request("https://clerk.uncensored.com/v1/client?_clerk_js_version=5.127.1", {
        headers: { Cookie: `__client=${client}`, Accept: "application/json", Origin: clerkOrigin, Referer: `${clerkOrigin}/` },
      }, opts);
      if (!list.status) return UNKNOWN(list.error);
      if (list.status === 401 || list.status === 403) return REJECTED("Clerk session is invalid or expired");
      if (!list.ok) return UNKNOWN(`Clerk returned HTTP ${list.status}`);
      let body = null;
      try { body = JSON.parse(list.text); } catch { return UNKNOWN("Clerk returned invalid JSON"); }
      const payload = body?.response ?? body?.client ?? body;
      const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
      const active = sessions.find((s) => s?.status === "active") ?? sessions[0];
      sid = typeof active?.id === "string" ? active.id : "";
      if (!sid) return REJECTED("Not signed in to uncensored.com — use Login via Browser");
    }
    const res = await request(
      `https://clerk.uncensored.com/v1/client/sessions/${encodeURIComponent(sid)}/tokens?_clerk_js_version=5.127.1`,
      { method: "POST", headers: { Cookie: `__client=${client}`, "Content-Type": "application/x-www-form-urlencoded", Origin: clerkOrigin }, body: "" }, opts
    );
    if (!res.status) return UNKNOWN(res.error);
    if (res.status === 401 || res.status === 403) return REJECTED("Clerk session is invalid or expired");
    if (!res.ok) return UNKNOWN(`Clerk returned HTTP ${res.status}`);
    let json = null;
    try { json = JSON.parse(res.text); } catch { return UNKNOWN("Clerk returned invalid JSON"); }
    if (typeof json?.jwt !== "string" || !json.jwt) return REJECTED("Clerk did not mint a session token");
    const uid = decodeJwtPayload(json.jwt)?.uid;
    const email = typeof uid === "string" ? uid : "";
    return OK(email.includes("@") ? email : "");
  },


};

export function hasWebIdentityProbe(providerId) {
  return Object.hasOwn(PROBES, providerId);
}

/**
 * Probe a web-cookie credential.
 * @returns {Promise<{ok: boolean, status: "valid"|"invalid"|"unknown", email?: string, error?: string}>}
 */
export async function fetchWebIdentity(providerId, credential, opts = {}) {
  const probe = PROBES[providerId];
  if (!probe) return UNKNOWN("No identity probe for this provider");
  // Hoist strict-intended: sebelum geminiHttpsGet/grokTlsFetch/
  // probe lain menyentuh jaringan — nol egress direct.
  if (strictIntendedUnresolved(opts.effectiveProxy)) {
    return { email: "", ...UNKNOWN(strictUnresolvedError().message) };
  }
  try {
    const result = await probe(credential, opts);
    return { email: "", ...result };
  } catch (error) {
    return UNKNOWN(error?.message || String(error));
  }
}
