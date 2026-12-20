import crypto from "node:crypto";
import { createRemoteJWKSet, jwtVerify, customFetch } from "jose";
import { fetchOAuth } from "@/shared/utils/ssrfGuard.js";
import { getSettings } from "@/lib/localDb";

export const OIDC_COOKIE_NAMES = {
  state: "oidc_state",
  nonce: "oidc_nonce",
  verifier: "oidc_code_verifier",
};

const DEFAULT_SCOPES = "openid profile email";
const DEFAULT_LOGIN_LABEL = "Sign in with OIDC";

// H2/L13: semua fetch OIDC dibatasi ±10 dtk (tanpa ini request ke IdP
// lambat/mati menggantung handler sampai timeout platform).
export const OIDC_FETCH_TIMEOUT_MS = 10_000;

function trimTrailingSlashes(value) {
  return (value || "").trim().replace(/\/+$/, "");
}

// Samakan dua URL issuer dengan toleransi slash akhir saja — host/path
// yang berbeda tetap dianggap berbeda (dipakai aturan secret route test).
export function sameOidcIssuerUrl(a, b) {
  return trimTrailingSlashes(a) === trimTrailingSlashes(b);
}

function normalizeScopes(value) {
  return (value || DEFAULT_SCOPES).trim() || DEFAULT_SCOPES;
}

export function getPublicOrigin(request) {
  const configuredBaseUrl =
    process.env.BASE_URL ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    "";

  if (configuredBaseUrl) {
    return trimTrailingSlashes(configuredBaseUrl);
  }

  const forwardedProto = request?.headers?.get?.("x-forwarded-proto") || "";
  const forwardedHost = request?.headers?.get?.("x-forwarded-host") || "";
  const host = forwardedHost || request?.headers?.get?.("host") || "";
  if (host) {
    const protocol = (forwardedProto || new URL(request.url).protocol || "http:").replace(/:$/, "");
    return `${protocol}://${host}`.replace(/\/+$/, "");
  }

  return trimTrailingSlashes(new URL(request.url).origin);
}

export function isOidcConfigured(settings) {
  return !!(
    trimTrailingSlashes(settings?.oidcIssuerUrl) &&
    (settings?.oidcClientId || "").trim() &&
    (settings?.oidcClientSecret || "").trim()
  );
}

// Mode SSO-saja yang jenis efektifnya OIDC dan IdP-nya terkonfigurasi:
// authMode "sso"/"saml"/"oidc" dengan ssoType efektif "oidc" (ssoType
// kosong = "oidc", kecuali authMode "saml" = "saml"). Ini predikat yang
// sama yang mematikan login password (ssoPasswordLogin.js) — satu sumber
// supaya password tidak pernah mati untuk SSO yang runtime-nya menolak
// mulai (sso+oidc kanonis UI dan stale saml+oidc dulu lockout: helper
// mematikan password, gate runtime lama hanya menerima oidc/both).
export function isOidcSsoOnlyMode(settings) {
  const authMode = settings?.authMode;
  if (authMode !== "sso" && authMode !== "saml" && authMode !== "oidc") return false;
  const ssoType = settings.ssoType || (authMode === "saml" ? "saml" : "oidc");
  return ssoType === "oidc" && isOidcConfigured(settings);
}

export async function getOidcRuntimeConfig() {
  const settings = await getSettings();
  // "both"/"oidc" lama tetap bisa mulai apa pun ssoType tersimpan
  // (kombinasi sah tak berubah); mode SSO-saja lain hanya bila jenis
  // efektifnya OIDC — persis kondisi password dimatikan karenanya.
  const runtimeEnabled = isOidcConfigured(settings)
    && (settings.authMode === "both" || settings.authMode === "oidc" || isOidcSsoOnlyMode(settings));
  if (!runtimeEnabled) return null;

  const issuerUrl = trimTrailingSlashes(settings.oidcIssuerUrl);
  return {
    issuerUrl,
    clientId: settings.oidcClientId.trim(),
    clientSecret: settings.oidcClientSecret.trim(),
    scopes: normalizeScopes(settings.oidcScopes),
    loginLabel: (settings.oidcLoginLabel || DEFAULT_LOGIN_LABEL).trim() || DEFAULT_LOGIN_LABEL,
  };
}

export async function fetchOidcDiscovery(issuerUrl) {
  const discoveryUrl = `${trimTrailingSlashes(issuerUrl)}/.well-known/openid-configuration`;
  let res;
  try {
    res = await fetchOAuth(discoveryUrl, { cache: "no-store", signal: AbortSignal.timeout(OIDC_FETCH_TIMEOUT_MS) }, { mode: "configured", timeoutMs: OIDC_FETCH_TIMEOUT_MS });
  } catch (error) {
    // Jaringan/DNS/timeout — bungkus dengan konteks supaya pesan error di
    // route test/callback jelas tanpa membocorkan stack trace.
    throw new Error(`Failed to reach OIDC discovery document at ${discoveryUrl}: ${error.message || "network error"}`);
  }
  if (!res.ok) {
    throw new Error(`Failed to load OIDC discovery document from ${discoveryUrl} (HTTP ${res.status})`);
  }
  let discovery;
  try {
    discovery = await res.json();
  } catch {
    throw new Error(`OIDC discovery document from ${discoveryUrl} is not valid JSON`);
  }
  // L13: discovery yang mengaku issuer lain = dokumen dari IdP yang salah
  // (salah ketik issuer, atau IdP jahat yang discovery-nya menunjuk ke
  // endpoint penyerang) — tolak sebelum endpoint apa pun dipakai.
  // Endpoint discovery tidak boleh downgrade: issuer https -> endpoint
  // wajib https (host boleh beda, mis. Google). Issuer http (IdP LAN)
  // -> endpoint http hanya ke host yang sama.
  {
    const issuer = new URL(trimTrailingSlashes(issuerUrl));
    for (const field of ["authorization_endpoint", "token_endpoint", "jwks_uri", "userinfo_endpoint"]) {
      const value = discovery?.[field];
      if (!value) continue;
      let ep;
      try { ep = new URL(value); } catch {
        throw new Error(`OIDC discovery ${field} bukan URL valid`);
      }
      const ok = ep.protocol === "https:" ||
        (issuer.protocol === "http:" && ep.protocol === "http:" && ep.host === issuer.host);
      if (!ok) throw new Error(`OIDC discovery ${field} ditolak: skema/host tidak aman`);
    }
  }
  if (!sameOidcIssuerUrl(discovery?.issuer, issuerUrl)) {
    throw new Error(
      `OIDC discovery issuer mismatch: dokumen dari ${discoveryUrl} mengaku issuer "${discovery?.issuer || "(kosong)"}", bukan "${trimTrailingSlashes(issuerUrl)}"`
    );
  }
  return discovery;
}

// Item 27b: discovery yang lolos HTTP tapi tidak membawa endpoint yang
// dibutuhkan tidak boleh lolos diam-diam (probe token endpoint akan gagal
// misterius). Kembalikan nama field yang hilang, atau null bila lengkap.
export function validateOidcDiscovery(discovery) {
  const required = ["authorization_endpoint", "token_endpoint", "jwks_uri"];
  const missing = required.filter((field) => !(discovery && typeof discovery[field] === "string" && discovery[field].trim()));
  return missing.length > 0 ? missing : null;
}

export function isValidOidcIssuerUrl(value) {
  const url = (value || "").trim();
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

// Item 27b: validasi server-side untuk PATCH /api/settings (murni —
// unit-testable). `body` = field yang dikirim, `stored` = settings yang
// tersimpan; yang divalidasi adalah hasil gabungannya. Kembalikan pesan
// error (string) bila ditolak, atau null bila boleh disimpan.
//
// Aturan:
// - issuer URL yang diisi harus URL http(s) yang valid;
// - mengaktifkan mode OIDC saja (authMode "oidc", atau "sso" + ssoType
//   "oidc") wajib dengan config lengkap — kalau tidak, login password
//   ikut dimatikan padahal SSO tidak bisa jalan;
// - menyimpan config OIDC sebagian saat authMode "password"/"both" tetap
//   diizinkan (drafting — tombol SSO memang disembunyikan sampai lengkap,
//   dan password tetap jalan), supaya mengisi form bertahap tidak macet.
export function validateOidcSettingsPatch(body = {}, stored = {}) {
  const pick = (key) => (Object.prototype.hasOwnProperty.call(body, key) ? body[key] : stored[key]);
  const issuerUrl = String(pick("oidcIssuerUrl") || "").trim();
  const clientId = String(pick("oidcClientId") || "").trim();
  const secretRaw = Object.prototype.hasOwnProperty.call(body, "oidcClientSecret")
    ? body.oidcClientSecret
    : stored.oidcClientSecret;
  const clientSecret = String(secretRaw || "").trim();

  const newAuthMode = body.authMode ?? stored.authMode ?? "password";
  const newSsoType = body.ssoType ?? stored.ssoType ?? (newAuthMode === "saml" ? "saml" : "oidc");
  const oidcOnlyMode = newAuthMode === "oidc" || (newAuthMode === "sso" && newSsoType === "oidc");

  // Format issuer hanya divalidasi bila PATCH ini menyentuh issuer atau
  // mengaktifkan mode OIDC saja — PATCH lain tidak boleh gagal karena data
  // lama yang sudah tersimpan sebelum validasi ini ada.
  const touchesIssuer = Object.prototype.hasOwnProperty.call(body, "oidcIssuerUrl");
  if ((touchesIssuer || oidcOnlyMode) && issuerUrl && !isValidOidcIssuerUrl(issuerUrl)) {
    return "oidcIssuerUrl harus URL http:// atau https:// yang valid";
  }

  if (oidcOnlyMode) {
    const missing = [];
    if (!issuerUrl) missing.push("oidcIssuerUrl");
    if (!clientId) missing.push("oidcClientId");
    if (!clientSecret) missing.push("oidcClientSecret");
    if (missing.length > 0) {
      return `OIDC belum lengkap (${missing.join(", ")} masih kosong) — lengkapi dulu sebelum mengaktifkan mode OIDC saja, karena login password akan dimatikan`;
    }
  }

  return null;
}

export function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function createOidcState() {
  return crypto.randomBytes(16).toString("base64url");
}

export function createOidcNonce() {
  return crypto.randomBytes(16).toString("base64url");
}

export function buildOidcAuthorizationUrl({
  authorizationEndpoint,
  clientId,
  redirectUri,
  scopes = DEFAULT_SCOPES,
  state,
  nonce,
  codeChallenge,
}) {
  const url = new URL(authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", normalizeScopes(scopes));
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeOidcCode({
  tokenEndpoint,
  clientId,
  clientSecret,
  code,
  redirectUri,
  codeVerifier,
}) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });

  if (clientSecret) {
    body.set("client_secret", clientSecret);
  }

  const res = await fetchOAuth(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(OIDC_FETCH_TIMEOUT_MS),
  }, { mode: "configured", timeoutMs: OIDC_FETCH_TIMEOUT_MS });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error_description || data?.error || `OIDC token exchange failed (${res.status})`;
    throw new Error(message);
  }

  return data;
}

export async function probeOidcClientSecret({
  tokenEndpoint,
  clientId,
  clientSecret,
  redirectUri,
}) {
  if (!clientSecret) {
    return {
      tested: false,
      valid: null,
      message: "No client secret was provided, so secret validation was skipped.",
    };
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    code: "__oidc_test_invalid_code__",
    redirect_uri: redirectUri,
    code_verifier: "__oidc_test_invalid_verifier__",
  });

  const res = await fetchOAuth(tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(OIDC_FETCH_TIMEOUT_MS),
  }, { mode: "configured", timeoutMs: OIDC_FETCH_TIMEOUT_MS });

  const data = await res.json().catch(() => ({}));
  const error = (data?.error || "").toLowerCase();
  const errorDescription = data?.error_description || data?.error || "";

  if (res.ok) {
    return {
      tested: true,
      valid: true,
      message: "Client secret was accepted by the token endpoint.",
      raw: data,
    };
  }

  if (error === "invalid_client" || error === "unauthorized_client" || /client.*(invalid|failed|mismatch)/i.test(errorDescription)) {
    return {
      tested: true,
      valid: false,
      message: errorDescription || "Client secret is not valid.",
      raw: data,
    };
  }

  if (error === "invalid_grant" || error === "invalid_code" || /grant|code/i.test(errorDescription)) {
    return {
      tested: true,
      valid: true,
      message: "Client secret was accepted; the token exchange failed only because the test authorization code is invalid.",
      raw: data,
    };
  }

  return {
    tested: true,
    valid: null,
    message: errorDescription || `Token endpoint responded with ${res.status}`,
    raw: data,
  };
}

export async function verifyOidcIdToken({
  idToken,
  issuer,
  audience,
  jwksUri,
  nonce,
}) {
  // JWKS diambil jose lewat fetch internal — batasi juga (±10 dtk) supaya
  // IdP lambat tidak menggantung verifikasi token.
  const jwks = createRemoteJWKSet(new URL(jwksUri), {
    timeoutDuration: OIDC_FETCH_TIMEOUT_MS,
    // SSRF3c: JWKS lewat fetchOAuth configured (IdP LAN sah, hop
    // keluar publik), cap 512KiB, deadline 10s.
    [customFetch]: (url, options) => fetchOAuth(url, options, {
      mode: "configured", timeoutMs: OIDC_FETCH_TIMEOUT_MS, maxBytes: 512 * 1024,
    }),
  });
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer,
    audience,
    nonce,
  });
  return payload;
}

export function pickOidcDisplayName(payload = {}) {
  return payload.preferred_username || payload.email || payload.name || payload.given_name || payload.sub || "OIDC user";
}

export function pickOidcEmail(payload = {}) {
  return payload.email || "";
}
