// YurShield Batch 2 — resolver trust provider (default: unknown).
//
// Aturan (disetujui 26 Des 2026 07:15 WIB):
// - Default SEMUA provider `unknown`.
// - Hanya loopback persis — `localhost`, `127.0.0.0/8`, `::1`/`[::1]` —
//   dan skema `local-device` yang otomatis `trusted` (source "local").
// - IPv4 private (10/8, 172.16/12, 192.168/16, 169.254/16), IPv6 ULA/
//   link-local, dan semua host remote lain TETAP `unknown`.
// - `providerSpecificData.baseUrl` dari koneksi menimpa trust registry
//   lokal: baseUrl remote membuat provider lokal jadi `unknown`.
// - `settings.yurshieldProviderTrust[providerId]` (trusted|bansos|unknown)
//   adalah pernyataan eksplisit user dan menang atas semuanya.
// - Trust TIDAK PERNAH diturunkan dari status gratis atau tosAvoid.
//
// Modul ini murni (tidak mengimpor registry provider); pemanggil mengirim
// baseUrl registry (lihat collectRegistryBaseUrls) atau credentials.

import { YURSHIELD_TRUST_LEVELS } from "./settings.js";

/** Hostname loopback yang diizinkan otomatis trusted. */
export const LOOPBACK_HOSTNAMES = Object.freeze(["localhost", "::1", "[::1]"]);
export const LOCAL_DEVICE_SCHEME = "local-device";
export const IPV4_LOOPBACK_RE = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Hostname loopback persis? `localhost`, `::1`, `[::1]`, atau 127.0.0.0/8.
 * IPv4 private/other dan hostname lain selalu false.
 */
export function isLoopbackHostname(hostname) {
  if (typeof hostname !== "string") return false;
  let host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "localhost" || host === "::1") return true;
  const m = IPV4_LOOPBACK_RE.exec(host);
  if (!m) return false;
  return [1, 2, 3].every((i) => {
    const n = Number(m[i]);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

/**
 * Periksa satu baseUrl.
 * @param {string} url
 * @returns {{ valid: boolean, hostname: string|null, isLocal: boolean, isLocalDevice: boolean }}
 */
export function inspectBaseUrl(url) {
  if (typeof url !== "string") {
    return { valid: false, hostname: null, isLocal: false, isLocalDevice: false };
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return { valid: false, hostname: null, isLocal: false, isLocalDevice: false };
  }
  if (trimmed === LOCAL_DEVICE_SCHEME) {
    return {
      valid: true,
      hostname: LOCAL_DEVICE_SCHEME,
      isLocal: true,
      isLocalDevice: true,
    };
  }
  try {
    const parsed = new URL(trimmed);
    const hostname = String(parsed.hostname || "").toLowerCase();
    return {
      valid: true,
      hostname: hostname || null,
      isLocal: isLoopbackHostname(hostname),
      isLocalDevice: false,
    };
  } catch {
    // URL tidak valid → bukan lokal (fail-closed).
    return { valid: false, hostname: null, isLocal: false, isLocalDevice: false };
  }
}

/**
 * Kumpulkan baseUrl dari satu entri registry provider (`PROVIDERS[provider]`
 * atau entri mentah registry): transport utama + transports[].
 */
export function collectRegistryBaseUrls(entry) {
  const urls = [];
  if (!entry || typeof entry !== "object") return urls;
  if (typeof entry.baseUrl === "string" && entry.baseUrl) urls.push(entry.baseUrl);
  if (Array.isArray(entry.transports)) {
    for (const t of entry.transports) {
      if (typeof t?.baseUrl === "string" && t.baseUrl) urls.push(t.baseUrl);
    }
  }
  return urls;
}

function explicitTrustFor(settings, providerId) {
  if (!providerId) return null;
  const map = settings?.yurshieldProviderTrust;
  if (!map || typeof map !== "object") return null;
  if (!Object.prototype.hasOwnProperty.call(map, providerId)) return null;
  const level = map[providerId];
  return YURSHIELD_TRUST_LEVELS.includes(level) ? level : null;
}

/**
 * Resolusi trust satu percobaan request.
 *
 * @param {object} input
 * @param {string} [input.providerId]
 * @param {object} [input.credentials] koneksi (providerSpecificData.baseUrl)
 * @param {string|string[]} [input.registryBaseUrls] baseUrl registry provider
 * @param {object} [input.settings] settings tersimpan
 * @returns {{ level: "trusted"|"bansos"|"unknown", source: "explicit"|"local"|"remote_base_url"|"default", hostname: string|null, baseUrl: string|null, providerId: string }}
 */
export function resolveProviderTrust({
  providerId,
  credentials = null,
  registryBaseUrls = null,
  settings = null,
} = {}) {
  const pid = typeof providerId === "string" ? providerId.trim() : "";

  // 1. Pernyataan eksplisit user menang atas semuanya.
  const explicit = explicitTrustFor(settings, pid);
  if (explicit) {
    return {
      level: explicit,
      source: "explicit",
      hostname: null,
      baseUrl: null,
      providerId: pid,
    };
  }

  // 2. Base URL koneksi (providerSpecificData.baseUrl) menimpa registry lokal.
  const connectionBaseUrl =
    typeof credentials?.providerSpecificData?.baseUrl === "string"
      ? credentials.providerSpecificData.baseUrl.trim()
      : "";
  if (connectionBaseUrl) {
    const info = inspectBaseUrl(connectionBaseUrl);
    return {
      level: info.isLocal ? "trusted" : "unknown",
      source: info.isLocal ? "local" : "remote_base_url",
      hostname: info.hostname,
      baseUrl: connectionBaseUrl,
      providerId: pid,
    };
  }

  // 3. Base URL registry (transport utama + transports[]).
  const candidates = [];
  if (typeof registryBaseUrls === "string") candidates.push(registryBaseUrls);
  else if (Array.isArray(registryBaseUrls)) candidates.push(...registryBaseUrls);
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const url = raw.trim();
    const info = inspectBaseUrl(url);
    if (info.isLocal) {
      return {
        level: "trusted",
        source: "local",
        hostname: info.hostname,
        baseUrl: url,
        providerId: pid,
      };
    }
  }

  // 4. Skema khusus local-device berdasarkan id provider.
  if (pid === LOCAL_DEVICE_SCHEME) {
    return {
      level: "trusted",
      source: "local",
      hostname: LOCAL_DEVICE_SCHEME,
      baseUrl: LOCAL_DEVICE_SCHEME,
      providerId: pid,
    };
  }

  const first = candidates.find((u) => typeof u === "string" && u.trim()) || null;
  const firstInfo = first ? inspectBaseUrl(first) : { hostname: null };
  return {
    level: "unknown",
    source: "default",
    hostname: firstInfo.hostname,
    baseUrl: first ? first.trim() : null,
    providerId: pid,
  };
}

/** Trust level untuk audit (null bila input bukan level valid). */
export function normalizeTrustLevel(level) {
  return YURSHIELD_TRUST_LEVELS.includes(level) ? level : null;
}
