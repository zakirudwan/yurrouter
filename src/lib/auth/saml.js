import { SAML, InMemoryCacheProvider } from "@node-saml/node-saml";
import { getSettings } from "../db/repos/settingsRepo.js";
import { yurKv } from "../db/index.js";

/** Prefix kv untuk assertion SAML yang sudah dipakai (anti-replay). */
export const SAML_ASSERTION_REPLAY_PREFIX = "saml-assertion:";

/**
 * SATU cache provider bersama untuk SEMUA instance SAML di proses ini.
 * `generateAuthorizeRequestAsync` (saat login dimulai) menyimpan request
 * ID ke provider ini, dan `validatePostResponseAsync` (saat ACS)
 * mengonsumsinya — karena itu `validateInResponseTo: "always"` hanya
 * benar bila provider-nya dibagi. Instance baru per request dengan
 * cache default per instance = ID tidak pernah ketemu dan "always"
 * akan menolak SEMUA login yang sah. (Satu proses saja; penyebaran
 * multi-proses butuh cache eksternal — sampai saat itu pemeriksaan
 * manual InResponseTo terhadap cookie `saml_state` tetap menjadi
 * pengaman kedua.)
 */
const samlCacheProvider = new InMemoryCacheProvider({
  keyExpirationPeriodMs: 28800000, // 8 jam, sama seperti requestIdExpirationMs
});

/**
 * Formats a raw Base64 string or unformatted X.509 certificate into standard PEM format.
 * @param {string} certStr
 * @returns {string}
 */
export function formatX509Certificate(certStr) {
  if (!certStr || typeof certStr !== "string") return "";
  const clean = certStr
    .replace(/-----BEGIN CERTIFICATE-----/gi, "")
    .replace(/-----END CERTIFICATE-----/gi, "")
    .replace(/[^A-Za-z0-9+/=]/g, "");

  if (!clean) return "";

  const lines = clean.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`;
}

/**
 * Checks whether SAML configuration has essential parameters (entryPoint & cert).
 * @param {object} settings
 * @returns {boolean}
 */
export function isSamlConfigured(settings) {
  return Boolean(settings?.samlEntryPoint && settings?.samlCert);
}

/**
 * Fetches settings and returns runtime status + settings.
 * @returns {Promise<{ configured: boolean, settings: object }>}
 */
export async function getSamlRuntimeConfig() {
  const settings = await getSettings();
  return {
    configured: isSamlConfigured(settings),
    settings,
  };
}

/**
 * Creates a configured `@node-saml/node-saml` SAML instance with security defaults.
 * @param {object} settings
 * @param {string} origin
 * @returns {SAML}
 */
const DUMMY_FALLBACK_CERT =
  "-----BEGIN CERTIFICATE-----\nMIIC...DUMMY...\n-----END CERTIFICATE-----";

function trimTrailingSlashes(str) {
  return (str || "").replace(/\/+$/, "");
}

/**
 * Resolves the public Base URL / Origin for SAML requests.
 * Respects settings.baseUrl, process.env.BASE_URL, x-forwarded-proto, and x-forwarded-host.
 * @param {Request} request
 * @param {object} settings
 * @returns {string}
 */
export function getSamlBaseUrl(request, settings) {
  const configuredBaseUrl =
    (settings?.baseUrl || "").trim() ||
    process.env.BASE_URL ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    "";

  if (configuredBaseUrl) {
    return trimTrailingSlashes(configuredBaseUrl);
  }

  if (request) {
    const forwardedProto = request?.headers?.get?.("x-forwarded-proto") || "";
    const forwardedHost = request?.headers?.get?.("x-forwarded-host") || "";
    const host = forwardedHost || request?.headers?.get?.("host") || "";
    if (host) {
      const protocol = (forwardedProto || new URL(request.url).protocol || "http:").replace(/:$/, "");
      return `${protocol}://${host}`.replace(/\/+$/, "");
    }
    if (request.url) {
      return trimTrailingSlashes(new URL(request.url).origin);
    }
  }

  return "http://localhost:20129";
}

export function createSamlInstance(settings, origin) {
  const cert = formatX509Certificate(settings?.samlCert || "") || DUMMY_FALLBACK_CERT;
  const callbackUrl = `${origin}/api/auth/saml/acs`;
  return new SAML({
    entryPoint: settings?.samlEntryPoint || "https://example.com/sso",
    issuer: settings?.samlIssuer || "urn:yurrouter:sp",
    idpCert: cert,
    cert: cert,
    callbackUrl: callbackUrl,
    acceptedClockSkewMs: 60000,
    wantAssertionsSigned: true,
    // M1: "always" = respons tanpa InResponseTo yang cocok dengan request
    // yang pernah dikeluarkan SP DITOLAK pustaka (bukan cuma dicek manual
    // bila cookie ada). Didukung pustaka (@node-saml/node-saml,
    // ValidateInResponseTo.always) + cache provider bersama di atas.
    validateInResponseTo: "always",
    // M1: tolak assertion yang ID-nya sudah pernah diterima (replay),
    // dicatat pustaka di cache provider yang sama. Lapisan kedua ada di
    // kv (checkAndRecordSamlAssertion) supaya replay tetap tertolak
    // walau proses restart dan cache in-memory hilang.
    rejectReplayedAssertions: true,
    cacheProvider: samlCacheProvider,
    requestIdExpirationMs: 28800000, // 8 hours
  });
}

/**
 * Builds SAML AuthnRequest redirect URL and returns { authorizeUrl, requestId }.
 * @param {Request} request
 * @param {object} settings
 * @returns {Promise<{ authorizeUrl: string, requestId: string }>}
 */
export async function buildSamlAuthorizeUrl(request, settings) {
  const origin = getSamlBaseUrl(request, settings);
  const samlInstance = createSamlInstance(settings, origin);

  const xml = await samlInstance.generateAuthorizeRequestAsync(false, false);
  const match = xml.match(/ID="([^"]+)"/);
  const requestId = match ? match[1] : "";

  const authorizeUrl = await samlInstance._requestToUrlAsync(xml, null, "authorize", {});

  return { authorizeUrl, requestId };
}

/**
 * Validates SAML POST response from IdP ACS callback and returns user profile.
 * @param {Request} request
 * @param {object} body - Parsed form body or object containing SAMLResponse
 * @param {string} expectedRequestId - Request ID stored in saml_state cookie
 * @param {object} settings
 * @returns {Promise<object>}
 */
export async function validateSamlResponse(request, body, expectedRequestId, settings) {
  if (!settings?.samlCert) {
    throw new Error("IdP X.509 Certificate (samlCert) is missing or not configured");
  }

  const origin = getSamlBaseUrl(request, settings);
  const samlInstance = createSamlInstance(settings, origin);

  const container = typeof body === "object" && body !== null ? body : { SAMLResponse: body };
  const rawSamlResponse = container.SAMLResponse;

  if (!rawSamlResponse) {
    throw new Error("Missing SAMLResponse parameter in assertion POST body");
  }

  // M1: tanpa cookie `saml_state`, respons TIDAK BISA diikat ke request
  // login yang pernah dikeluarkan SP — tolak, jangan lewati cek diam-diam
  // seperti sebelumnya (cek manual lama hanya jalan `if (expectedRequestId)`).
  if (!expectedRequestId) {
    throw new Error("Missing saml_state cookie: SAML response cannot be tied to a login request (InResponseTo unverifiable)");
  }

  // Parse response XML to inspect InResponseTo for replay protection
  {
    const xml = Buffer.from(rawSamlResponse, "base64").toString("utf8");
    const match = xml.match(/InResponseTo=["']([^"']+)["']/i);
    const inResponseTo = match ? match[1] : null;

    if (!inResponseTo || inResponseTo !== expectedRequestId) {
      throw new Error(`InResponseTo mismatch: expected ${expectedRequestId}, received ${inResponseTo || "none"}`);
    }
  }

  const result = await samlInstance.validatePostResponseAsync({ SAMLResponse: rawSamlResponse });

  // M1 (lapisan kedua, persisten di kv): tolak pemakaian ulang assertion
  // yang sama, walau proses sudah restart sejak penerimaan pertama
  // (cache in-memory pustaka tidak selamat dari restart).
  await checkAndRecordSamlAssertion(rawSamlResponse);

  const profile = result?.profile || result;

  return profile;
}

/**
 * Ambil ID assertion + Issuer + NotOnOrAfter dari XML respons mentah.
 * @returns {{assertionId: string|null, issuer: string, notOnOrAfterMs: number|null}}
 */
export function parseSamlAssertionInfo(rawSamlResponse) {
  let xml = "";
  try {
    xml = Buffer.from(rawSamlResponse, "base64").toString("utf8");
  } catch {
    return { assertionId: null, issuer: "", notOnOrAfterMs: null };
  }
  const idMatch = xml.match(/<[^>]*Assertion\b[^>]*\sID=["']([^"']+)["']/i);
  const issuerMatch = xml.match(/<[^>]*Issuer[^>]*>([^<]+)<\/[^>]*Issuer>/i);
  const nooaMatch = xml.match(/NotOnOrAfter=["']([^"']+)["']/i);
  const parsed = nooaMatch ? Date.parse(nooaMatch[1]) : NaN;
  return {
    assertionId: idMatch ? idMatch[1] : null,
    issuer: issuerMatch ? issuerMatch[1].trim() : "",
    notOnOrAfterMs: Number.isFinite(parsed) ? parsed : null,
  };
}

/**
 * Anti-replay assertion SAML di kv (persisten lintas restart).
 * Sekali assertion lolos validasi tanda tangan, ID-nya dicatat dengan
 * masa berlaku = NotOnOrAfter assertion itu sendiri (singkat — biasanya
 * hitungan menit); pemakaian ulang sebelum masa itu berakhir ditolak.
 * Tanpa ID assertion yang terbaca (assertion terenkripsi) = dilewati —
 * pustaka tetap memeriksanya di dalam proses (lihat atas).
 * Tanpa NotOnOrAfter yang terbaca = pakai default singkat 5 menit.
 */
export async function checkAndRecordSamlAssertion(rawSamlResponse, nowMs = Date.now()) {
  const { assertionId, issuer, notOnOrAfterMs } = parseSamlAssertionInfo(rawSamlResponse);
  if (!assertionId) {
    // ID tidak terbaca dari XML mentah — terjadi bila assertion TERENKRIPSI
    // (ID hanya terlihat setelah dekripsi di dalam pustaka). Jangan gagalkan
    // login yang sah karena ini: rejectReplayedAssertions pustaka tetap
    // memeriksa assertion terdekripsi di dalam proses. Lapisan kv hanya
    // berlaku untuk assertion biasa (kasus umum).
    return null;
  }
  const key = `${SAML_ASSERTION_REPLAY_PREFIX}${issuer}:${assertionId}`;
  const prev = await yurKv.get(key, null);
  if (prev && (!prev.expiresAt || nowMs < prev.expiresAt)) {
    throw new Error(`SAML assertion ${assertionId} has already been used (replay)`);
  }
  const expiresAt = notOnOrAfterMs && Number.isFinite(notOnOrAfterMs)
    ? notOnOrAfterMs
    : nowMs + 5 * 60 * 1000;
  await yurKv.set(key, {
    seenAt: new Date(nowMs).toISOString(),
    expiresAt,
    notOnOrAfterMs: notOnOrAfterMs ?? null,
  });
}

/**
 * Generates standard SP XML Metadata.
 * @param {string} origin
 * @param {object} settings
 * @returns {string}
 */
export function generateSamlMetadata(origin, settings) {
  // D2 (pertahanan kedua di balik gate route metadata): metadata SP tidak
  // boleh pernah berisi DUMMY_FALLBACK_CERT. Belum dikonfigurasi = tolak,
  // jangan diam-diam sajikan sertifikat palsu.
  if (!isSamlConfigured(settings)) {
    throw new Error("SAML is not configured (saml_not_configured)");
  }
  const samlInstance = createSamlInstance(settings, origin);
  return samlInstance.generateServiceProviderMetadata();
}

/**
 * Extracts email claim from SAML profile assertion.
 * @param {object} profile
 * @param {object} settings
 * @returns {string}
 */
export function pickSamlEmail(profile = {}, settings = {}) {
  if (!profile) return "";

  // 1. Configured custom attribute
  const customAttr = settings.samlAttributeEmail;
  if (customAttr && profile[customAttr]) {
    const val = profile[customAttr];
    return Array.isArray(val) ? val[0] : String(val);
  }

  // 2. Common email claims
  const emailKeys = [
    "email",
    "emailAddress",
    "mail",
    "nameID",
    "nameId",
    "upn",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
  ];

  for (const key of emailKeys) {
    if (profile[key]) {
      const val = profile[key];
      return Array.isArray(val) ? val[0] : String(val);
    }
  }

  // 3. Fallback: check attributes object if present
  if (profile.attributes) {
    for (const key of emailKeys) {
      if (profile.attributes[key]) {
        const val = profile.attributes[key];
        return Array.isArray(val) ? val[0] : String(val);
      }
    }
  }

  return "";
}

/**
 * Extracts display name claim from SAML profile assertion.
 * @param {object} profile
 * @param {object} settings
 * @returns {string}
 */
export function pickSamlDisplayName(profile = {}, settings = {}) {
  if (!profile) return "";

  // 1. Configured custom attribute
  const customAttr = settings.samlAttributeName;
  if (customAttr && profile[customAttr]) {
    const val = profile[customAttr];
    return Array.isArray(val) ? val[0] : String(val);
  }

  // 2. Common name claims
  const nameKeys = [
    "displayName",
    "name",
    "cn",
    "commonName",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname",
  ];

  for (const key of nameKeys) {
    if (profile[key]) {
      const val = profile[key];
      return Array.isArray(val) ? val[0] : String(val);
    }
  }

  // 3. Combined givenName + surname
  if (profile.givenName || profile.sn || profile.surname) {
    const given = profile.givenName || "";
    const surname = profile.sn || profile.surname || "";
    const combined = `${given} ${surname}`.trim();
    if (combined) return combined;
  }

  // 4. Fallback to email
  return pickSamlEmail(profile, settings);
}
