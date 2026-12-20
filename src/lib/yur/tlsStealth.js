// YurRouter Fase 3 (kandidat 11) — TLS stealth JA3/JA4, port katalog profil
// 9RouterX internal/tlsstealth (MIT). Flag `tlsStealth` default OFF.
//
// BATAS NODE — JUJUR, baca sebelum menyalakan:
// 9RouterX memakai bogdanfinn/tls-client (Go) yang bisa meniru ClientHello
// browser persis (urutan cipher, ekstensi, GREASE, shuffle ekstensi Chrome).
// Node `tls` TIDAK bisa itu tanpa dependensi native baru (yang sengaja tidak
// ditambah di fase ini):
//   - Urutan ekstensi TLS: tidak bisa diatur / di-shuffle dari JS.
//   - GREASE values: tidak bisa disisipkan.
//   - JA3/JA4 hasil akhir TETAP fingerprint Node/OpenSSL, bukan Chrome.
// Yang BISA diatur dari JS dan dilakukan modul ini: daftar+urutan cipher
// (honorCipherOrder), kurva ECDH, signature algorithms, ALPN, versi TLS,
// dan header HTTP ala browser (User-Agent, sec-ch-ua). Itu mendekatkan
// bentuk handshake, BUKAN menyamakan fingerprint. `status().ja3Spoofed`
// selalu false supaya UI/log tidak mengklaim yang tidak terjadi.
// Hook transport: createStealthAgent() mengembalikan https.Agent dengan
// opsi di atas untuk dipakai fetch/undici dispatcher oleh pemanggil yang
// memilihnya secara eksplisit.
//
// WIRING wreq-js (2 Des 2026): stealthFetch() di bawah menyambungkan
// wreq-js (BoringSSL, profil browser asli — dependensi yang SUDAH ada di
// repo untuk opencode/grok) ke transport upstream lewat
// open-sse/utils/proxyFetch.js, di balik flag `tlsStealth` default OFF.
// Flag OFF = modul ini tidak di-import jalur request sama sekali.
// Flag ON tapi wreq-js absen/gagal = fallback fetch biasa pemanggil
// (proxy tetap dihormati karena fallback-nya fetchWithTlsFallback).
// `status().ja3Spoofed` tetap false: status sinkron tidak bisa membuktikan
// sesi wreq benar-benar termuat; klaim JA3 hanya dari pengukuran echo TLS.

import https from "node:https";
import { createHash } from "node:crypto";
import { isEnabled } from "./featureFlags.js";

export function tlsStealthEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("tlsStealth", opts);
}

export const DEFAULT_TLS_PROFILE = "chrome_146/linux";

// Katalog sama dengan 9RouterX (nama = niat; clientHello = yang sebenarnya
// dikirim library mereka — di Node keduanya hanya label profil).
export const TLS_PROFILES = Object.freeze([
  { name: "chrome_124/macos", browser: "chrome", os: "macos", clientHello: "chrome_124", shuffleExtensions: true },
  { name: "chrome_146/linux", browser: "chrome", os: "linux", clientHello: "chrome_146", shuffleExtensions: true },
  { name: "chrome_146/windows", browser: "chrome", os: "windows", clientHello: "chrome_146", shuffleExtensions: true },
  { name: "firefox_151/macos", browser: "firefox", os: "macos", clientHello: "firefox_148", shuffleExtensions: false },
]);

export function getTlsProfile(name) {
  return TLS_PROFILES.find((p) => p.name === name) || null;
}

const CHROME_CIPHERS = [
  "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384", "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-RSA-AES128-SHA", "ECDHE-RSA-AES256-SHA", "AES128-GCM-SHA256", "AES256-GCM-SHA384",
].join(":");
const FIREFOX_CIPHERS = [
  "TLS_AES_128_GCM_SHA256", "TLS_CHACHA20_POLY1305_SHA256", "TLS_AES_256_GCM_SHA384",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES256-GCM-SHA384", "ECDHE-RSA-AES256-GCM-SHA384",
].join(":");

/** Opsi node:tls untuk profil. Murni; null bila profil tak dikenal. */
export function tlsOptionsForProfile(name = DEFAULT_TLS_PROFILE) {
  const p = getTlsProfile(name);
  if (!p) return null;
  return {
    ciphers: p.browser === "firefox" ? FIREFOX_CIPHERS : CHROME_CIPHERS,
    honorCipherOrder: true,
    ecdhCurve: p.browser === "firefox" ? "X25519:P-256:P-384:P-521" : "X25519:P-256:P-384",
    sigalgs: "ECDSA+SHA256:ECDSA+SHA384:RSA-PSS+SHA256:RSA-PSS+SHA384:RSA+SHA256:RSA+SHA384",
    ALPNProtocols: ["h2", "http/1.1"],
    minVersion: "TLSv1.2",
    maxVersion: "TLSv1.3",
  };
}

const UA_BY_PROFILE = {
  "chrome_124/macos": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "chrome_146/linux": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
  "chrome_146/windows": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
  "firefox_151/macos": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:151.0) Gecko/20100101 Firefox/151.0",
};

/** Header HTTP ala browser untuk profil (tanpa menimpa header pemanggil). */
export function browserHeadersForProfile(name = DEFAULT_TLS_PROFILE) {
  const p = getTlsProfile(name);
  if (!p) return {};
  const headers = { "User-Agent": UA_BY_PROFILE[p.name] };
  if (p.browser === "chrome") {
    const major = p.name.match(/chrome_(\d+)/)?.[1] || "146";
    headers["sec-ch-ua"] = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not.A/Brand";v="99"`;
    headers["sec-ch-ua-mobile"] = "?0";
    headers["sec-ch-ua-platform"] = p.os === "windows" ? '"Windows"' : p.os === "macos" ? '"macOS"' : '"Linux"';
  }
  return headers;
}

export function tlsStealthStatus(opts = {}) {
  const profile = getTlsProfile(opts.profile || DEFAULT_TLS_PROFILE);
  return {
    enabled: tlsStealthEnabled(opts),
    profile: profile ? profile.name : null,
    // Transport yang dicoba saat flag ON: wreq-js (BoringSSL) dengan
    // fallback fetch biasa. ja3Spoofed tetap false di status sinkron —
    // hanya pengukuran echo TLS yang boleh mengklaim fingerprint berubah.
    transport: "wreq-js (fallback: native fetch)",
    wreqProfile: profile ? wreqProfileFor(profile.name) : null,
    ja3Spoofed: false, // lihat kepala file
    extensionShuffle: false,
    limits: "Node tls agent: cipher/curve/sigalgs/ALPN/headers only; wreq-js path sends a real browser ClientHello when the module loads, otherwise falls back to native fetch",
  };
}

/**
 * Hook transport opsional: https.Agent berprofil browser-ish.
 * Flag OFF / profil tak dikenal -> null (pemanggil pakai transport biasa).
 */
export function createStealthAgent(opts = {}) {
  if (!tlsStealthEnabled(opts)) return null;
  const tlsOpts = tlsOptionsForProfile(opts.profile || DEFAULT_TLS_PROFILE);
  if (!tlsOpts) return null;
  return new https.Agent({ ...tlsOpts, keepAlive: true });
}

// Alert berkala ala 9RouterX: selama stealth menyala, operator diingatkan
// maks 1x/24 jam. Logika dedupe murni; pengiriman alert urusan pemanggil.
export const TLS_STEALTH_ALERT_INTERVAL_MS = 24 * 60 * 60 * 1000;
export function shouldAlertTlsStealth({ enabled, lastAlertAt, now = Date.now() } = {}) {
  if (!enabled) return false;
  if (!lastAlertAt) return true;
  return now - lastAlertAt >= TLS_STEALTH_ALERT_INTERVAL_MS;
}

// ── Transport wreq-js (BoringSSL) ─────────────────────────────────────
// Profil katalog YurRouter -> profil browser wreq-js. Nama clientHello
// katalog memang nama profil wreq (chrome_146, firefox_148, ...), kecuali
// firefox_151 yang di wreq-js 3.3 tersedia sebagai profil sendiri.
export function wreqProfileFor(name = DEFAULT_TLS_PROFILE) {
  const p = getTlsProfile(name);
  if (!p) return null;
  const browser = p.name.startsWith("firefox_151") ? "firefox_151" : p.clientHello;
  return { browser, os: p.os };
}

export function resolveTlsProfileName(opts = {}) {
  const wanted = opts.profile || process.env.YUR_TLS_STEALTH_PROFILE || DEFAULT_TLS_PROFILE;
  return getTlsProfile(wanted) ? wanted : DEFAULT_TLS_PROFILE;
}

// Sesi wreq mem-pin proxy saat dibuat, jadi cache dikunci profil+proxy.
// Kunci proxy di-hash: kredensial proxy tidak pernah jadi kunci/log.
const stealthSessions = new Map();
const STEALTH_SESSIONS_MAX = 8;

export function resetStealthSessionsForTests() {
  const pending = [...stealthSessions.values()];
  stealthSessions.clear();
  for (const promise of pending) {
    promise?.then?.((session) => session?.close?.()).catch(() => {});
  }
}

async function defaultLoadWreq() {
  // Import langsung, BUKAN lazyRuntime: modul absen harus berarti
  // fallback fetch biasa, bukan unduh+install diam-diam di jalur request.
  return import(/* webpackIgnore: true */ /* @vite-ignore */ "wreq-js");
}

function loadStealthSession(profileName, proxyUrl, loadWreq) {
  const proxyKey = proxyUrl
    ? createHash("sha256").update(String(proxyUrl)).digest("hex").slice(0, 16)
    : "";
  const key = `${profileName}|${proxyKey}`;
  if (!stealthSessions.has(key)) {
    if (stealthSessions.size >= STEALTH_SESSIONS_MAX) {
      const oldestKey = stealthSessions.keys().next().value;
      const oldest = stealthSessions.get(oldestKey);
      stealthSessions.delete(oldestKey);
      oldest?.then?.((session) => session?.close?.()).catch(() => {});
    }
    const promise = (async () => {
      const wreq = await loadWreq();
      if (typeof wreq?.createSession !== "function") {
        throw new Error("wreq-js runtime is missing createSession");
      }
      const { browser, os } = wreqProfileFor(profileName);
      return wreq.createSession({
        browser,
        os,
        ...(proxyUrl ? { proxy: proxyUrl } : {}),
      });
    })().catch((error) => {
      stealthSessions.delete(key);
      throw error;
    });
    stealthSessions.set(key, promise);
  }
  return stealthSessions.get(key);
}

function isReplaySafeBody(body) {
  return body == null
    || typeof body === "string"
    || body instanceof URLSearchParams
    || body instanceof ArrayBuffer
    || ArrayBuffer.isView(body);
}

// Normalisasi redirect: hanya follow/manual/error yang sah; nilai lain
// (undefined, typo, case beda) -> "error" fail-closed, bukan auto-follow.
export function normalizeRedirectMode(value) {
  const mode = typeof value === "string" ? value.trim().toLowerCase() : "";
  return ["follow", "manual", "error"].includes(mode) ? mode : "error";
}

function headersToObject(headers) {
  if (!headers) return {};
  // Duck-typing entries()+get(): Headers paket undici bukan
  // instanceof Headers global (Object.entries kosong).
  const entries = (!Array.isArray(headers)
      && typeof headers.entries === "function" && typeof headers.get === "function")
    ? [...headers.entries()]
    : Array.isArray(headers) ? headers : Object.entries(headers);
  // Dedupe case-insensitive (nilai terakhir menang, casing kunci
  // pertama dipertahankan — "User-Agent" tetap kanonis untuk wreq):
  // objek { "User-Agent": a, "user-agent": b } tidak mengirim dua UA.
  const out = {};
  const keyByLower = new Map();
  for (const [k, v] of entries) {
    if (v === undefined || v === null) continue;
    const lower = String(k).toLowerCase();
    if (!keyByLower.has(lower)) keyByLower.set(lower, String(k));
    out[keyByLower.get(lower)] = String(v);
  }
  return out;
}

/**
 * Fetch upstream lewat wreq-js bila flag `tlsStealth` menyala.
 * opts: { enabled/env/storage, profile, proxyUrl, fallbackFetch,
 *         loadWreq (test), timeoutMs, onTransport }
 * Jaminan:
 *  - Flag OFF / URL bukan https / body tidak replay-safe (stream,
 *    FormData, Blob) -> fallbackFetch(url, init) apa adanya.
 *  - wreq-js absen / sesi gagal / request gagal -> fallback SEKALI
 *    (body replay-safe saja; abort client tidak pernah di-fallback).
 *  - Header browser profil ditambah hanya bila pemanggil belum
 *    memasang header itu (UA upstream pemanggil tidak ditimpa).
 *  - Respons dikembalikan sebagai Response native, body streaming
 *    diteruskan hidup (tidak di-buffer).
 */
export async function stealthFetch(url, init = {}, opts = {}) {
  // Init ternormalisasi dipakai SEMUA jalur (wreq + fallback): fallback
  // tidak boleh menerima redirect undefined lalu auto-follow native
  // sementara jalur wreq error — perilaku harus identik.
  const redirectMode = normalizeRedirectMode(init?.redirect);
  const normalizedInit = { ...init, redirect: redirectMode };
  const fallback = typeof opts.fallbackFetch === "function"
    ? opts.fallbackFetch
    : (u, i) => fetch(u, i);
  const notify = (transport, reason) => {
    try { opts.onTransport?.(transport, reason); } catch { /* abaikan */ }
  };

  if (!tlsStealthEnabled(opts)) {
    notify("fallback", "flag-off");
    return fallback(url, normalizedInit);
  }
  let parsed;
  try { parsed = new URL(typeof url === "string" ? url : url.toString()); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "https:") {
    notify("fallback", "non-https");
    return fallback(url, normalizedInit);
  }
  if (!isReplaySafeBody(init?.body)) {
    notify("fallback", "body-not-replay-safe");
    return fallback(url, normalizedInit);
  }
  if (init?.signal?.aborted) {
    throw init.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
  }

  const profileName = resolveTlsProfileName(opts);
  let session;
  try {
    session = await loadStealthSession(
      profileName,
      opts.proxyUrl || "",
      typeof opts.loadWreq === "function" ? opts.loadWreq : defaultLoadWreq,
    );
  } catch (error) {
    notify("fallback", `wreq-unavailable: ${error instanceof Error ? error.message : "unknown"}`);
    return fallback(url, normalizedInit);
  }

  const headers = headersToObject(init.headers);
  const present = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
  for (const [k, v] of Object.entries(browserHeadersForProfile(profileName))) {
    if (!present.has(k.toLowerCase())) headers[k] = v;
  }

  // Redirect "error" diterjemahkan ke manual di transport + throw saat
  // 30x, supaya tidak bergantung dukungan nilai "error" di wreq-js dan
  // tidak pernah auto-follow.
  const options = {
    method: (init.method || "GET").toUpperCase(),
    headers,
    redirect: redirectMode === "error" ? "manual" : redirectMode,
  };
  if (init.body !== undefined && init.body !== null) options.body = init.body;
  if (init.signal) options.signal = init.signal;
  if (Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0) options.timeout = opts.timeoutMs;

  let res;
  try {
    res = await session.fetch(parsed.toString(), options);
  } catch (error) {
    if (init?.signal?.aborted || error?.name === "AbortError") throw error;
    notify("fallback", `wreq-request-failed: ${error instanceof Error ? error.message : "unknown"}`);
    return fallback(url, normalizedInit);
  }

  if (redirectMode === "error" && [301, 302, 303, 307, 308].includes(res.status)) {
    try { await res.body?.cancel?.(); } catch { /* abaikan */ }
    throw new TypeError("fetch failed: redirect mode is set to error");
  }
  const responseHeaders = {};
  try {
    res.headers?.forEach?.((value, key) => { responseHeaders[key] = value; });
  } catch { /* header kosong lebih baik daripada request gagal */ }
  notify("wreq-js", profileName);
  const noBody = [204, 205, 304].includes(res.status);
  return new Response(noBody ? null : (res.body ?? null), {
    status: res.status,
    statusText: res.statusText || "",
    headers: responseHeaders,
  });
}
