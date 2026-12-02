// YurRouter Fase 3 (kandidat 12 tahap 2) — provider web-cookie: manajemen
// cookie/session + executor generik. Flag `webCookie` default OFF.
//
// Yang NYATA di modul ini: parse cookie-paste, allowlist nama cookie per
// provider (daftar Google/DeepSeek dari 9RouterX internal/browsercookies,
// MIT), vault sesi in-memory ber-TTL, ringkasan ter-redaksi (nilai cookie
// tidak pernah keluar lewat summary), dan executor generik yang menyuntik
// header Cookie + menyerap Set-Cookie balasan lewat fetchFn suntikan.
// Yang TIDAK ada (scaffold jujur): membaca cookie langsung dari profil
// browser (DPAPI/keyring/decrypt ala browsercookies) dan browser-login
// otomatis (internal/browserlogin) — keduanya butuh akses OS/browser yang
// tidak dibangun di fase ini; jalur masuknya cookie-paste manual.
// Endpoint per provider juga TIDAK di-hardcode: buildRequest pemanggil yang
// menentukan URL/body, modul ini hanya mengurus sesi. claude-web ditandai
// requiresOptIn (9RouterX sendiri menandainya melanggar ToS + default OFF):
// executor menolaknya kecuali opts.providerOptIn === true eksplisit.

import { isEnabled } from "./featureFlags.js";

export function webCookieEnabled(opts = {}) {
  if (typeof opts.enabled === "boolean") return opts.enabled;
  return isEnabled("webCookie", opts);
}

const GOOGLE_SESSION_COOKIES = [
  "SID", "HSID", "SSID", "APISID", "SAPISID",
  "__Secure-1PSID", "__Secure-1PAPISID", "__Secure-3PSID", "__Secure-3PAPISID",
  "__Secure-1PSIDTS", "__Secure-3PSIDTS",
  "SIDCC", "__Secure-1PSIDCC", "__Secure-3PSIDCC", "NID", "AEC",
];
const DEEPSEEK_SESSION_COOKIES = ["aws-waf-token", "ds_session_id", "smidV2"];

export const WEB_COOKIE_PROVIDERS = Object.freeze([
  { id: "gemini-web", label: "Gemini Web", cookieNames: GOOGLE_SESSION_COOKIES, requiredCookies: ["__Secure-1PSID"] },
  { id: "deepseek-web", label: "DeepSeek Web", cookieNames: DEEPSEEK_SESSION_COOKIES, requiredCookies: ["ds_session_id"] },
  { id: "grok-web", label: "Grok Web", cookieNames: null, requiredCookies: [] },
  { id: "claude-web", label: "Claude Web", cookieNames: null, requiredCookies: [], requiresOptIn: true },
  { id: "copilot-web", label: "Copilot Web", cookieNames: null, requiredCookies: [] },
  { id: "perplexity-web", label: "Perplexity Web", cookieNames: null, requiredCookies: [] },
]);

export function getWebCookieProvider(id) {
  return WEB_COOKIE_PROVIDERS.find((p) => p.id === id) || null;
}

/** Parse "a=1; b=2" (cookie-paste) -> Map. Nama/nilai di-trim, kosong dibuang. */
export function parseCookiePaste(text) {
  const map = new Map();
  for (const part of String(text || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name && value) map.set(name, value);
  }
  return map;
}

/**
 * Bangun header Cookie: hanya nama di allowlist provider (urutan kanonik
 * allowlist), provider tanpa allowlist = semua cookie urut nama.
 * Cookie di luar allowlist tidak pernah dikirim ke host lain.
 */
export function buildCookieHeader(providerId, cookies) {
  const provider = getWebCookieProvider(providerId);
  const map = cookies instanceof Map ? cookies : parseCookiePaste(cookies);
  const names = provider?.cookieNames
    ? provider.cookieNames.filter((n) => map.has(n))
    : [...map.keys()].sort();
  return names.map((n) => `${n}=${map.get(n)}`).join("; ");
}

export function missingRequiredCookies(providerId, cookies) {
  const provider = getWebCookieProvider(providerId);
  if (!provider) return [];
  const map = cookies instanceof Map ? cookies : parseCookiePaste(cookies);
  return provider.requiredCookies.filter((n) => !map.has(n));
}

/** Parse satu header Set-Cookie -> {name, value, expiresAt} | null. */
export function parseSetCookie(header, now = Date.now()) {
  const parts = String(header || "").split(";");
  const eq = parts[0]?.indexOf("=") ?? -1;
  if (eq <= 0) return null;
  const name = parts[0].slice(0, eq).trim();
  const value = parts[0].slice(eq + 1).trim();
  if (!name) return null;
  let expiresAt = null;
  for (const attr of parts.slice(1)) {
    const [k, v] = attr.split("=").map((s) => s.trim());
    if (/^max-age$/i.test(k)) expiresAt = now + Number(v) * 1000;
    else if (/^expires$/i.test(k)) {
      const t = Date.parse(v);
      if (!Number.isNaN(t)) expiresAt = t;
    }
  }
  return { name, value, expiresAt };
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

/** Vault sesi in-memory: kunci provider+account, TTL, tanpa persistensi. */
export class WebCookieVault {
  constructor({ ttlMs = DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.sessions = new Map();
  }
  #key(providerId, accountId) { return `${providerId}\n${accountId || "default"}`; }
  set(providerId, accountId, cookieText) {
    const cookies = cookieText instanceof Map ? new Map(cookieText) : parseCookiePaste(cookieText);
    this.sessions.set(this.#key(providerId, accountId), {
      providerId, accountId: accountId || "default",
      cookies, updatedAt: this.now(), expiresAt: this.now() + this.ttlMs,
    });
    return this.summary(providerId, accountId);
  }
  get(providerId, accountId) {
    const s = this.sessions.get(this.#key(providerId, accountId));
    if (!s) return null;
    if (this.now() > s.expiresAt) { this.sessions.delete(this.#key(providerId, accountId)); return null; }
    return s;
  }
  /** Serap Set-Cookie balasan ke sesi; cookie kedaluwarsa dihapus. */
  absorbSetCookies(providerId, accountId, setCookieHeaders) {
    const s = this.get(providerId, accountId);
    if (!s) return false;
    for (const h of setCookieHeaders || []) {
      const parsed = parseSetCookie(h, this.now());
      if (!parsed) continue;
      if (!parsed.value || (parsed.expiresAt && parsed.expiresAt <= this.now())) {
        s.cookies.delete(parsed.name);
      } else {
        s.cookies.set(parsed.name, parsed.value);
      }
    }
    s.updatedAt = this.now();
    return true;
  }
  delete(providerId, accountId) { return this.sessions.delete(this.#key(providerId, accountId)); }
  /** Ringkasan aman: nama cookie saja, nilai TIDAK pernah ikut. */
  summary(providerId, accountId) {
    const s = this.get(providerId, accountId);
    if (!s) return null;
    return {
      providerId: s.providerId, accountId: s.accountId,
      cookieNames: [...s.cookies.keys()].sort(),
      missingRequired: missingRequiredCookies(providerId, s.cookies),
      updatedAt: s.updatedAt, expiresAt: s.expiresAt,
    };
  }
  list() {
    return [...this.sessions.values()]
      .map((s) => this.summary(s.providerId, s.accountId))
      .filter(Boolean);
  }
}

export const defaultWebCookieVault = new WebCookieVault();

/**
 * Executor generik web-cookie. Flag OFF / provider opt-in belum diberikan /
 * sesi tidak ada = error berkode, tanpa request apa pun.
 * buildRequest({cookieHeader}) -> {url, init}; fetchFn(url, init) -> Response-like
 * {status, headers:{getSetCookie?()|get(name)}, ...} dikembalikan apa adanya.
 */
export async function executeWebCookie({
  providerId, accountId, buildRequest, fetchFn = globalThis.fetch,
  vault = defaultWebCookieVault, ...opts
} = {}) {
  if (!webCookieEnabled(opts)) return { ok: false, code: "flag-off" };
  const provider = getWebCookieProvider(providerId);
  if (!provider) return { ok: false, code: "unknown-provider" };
  if (provider.requiresOptIn && opts.providerOptIn !== true) {
    return { ok: false, code: "provider-opt-in-required" };
  }
  const session = vault.get(providerId, accountId);
  if (!session) return { ok: false, code: "no-session" };
  const missing = missingRequiredCookies(providerId, session.cookies);
  if (missing.length) return { ok: false, code: "missing-cookies", missing };
  const cookieHeader = buildCookieHeader(providerId, session.cookies);
  const { url, init = {} } = buildRequest({ cookieHeader });
  const headers = { ...(init.headers || {}), Cookie: cookieHeader };
  const response = await fetchFn(url, { ...init, headers });
  const setCookies = typeof response?.headers?.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response?.headers?.get?.("set-cookie")].filter(Boolean);
  if (setCookies.length) vault.absorbSetCookies(providerId, accountId, setCookies);
  return { ok: true, response };
}
