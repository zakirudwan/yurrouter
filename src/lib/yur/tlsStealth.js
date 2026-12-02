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
// memilihnya secara eksplisit; tidak ada jalur request yang otomatis
// memakainya.

import https from "node:https";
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
    ja3Spoofed: false, // Node tidak bisa — lihat kepala file
    extensionShuffle: false,
    limits: "Node tls: cipher/curve/sigalgs/ALPN/headers only; JA3/JA4 remains Node/OpenSSL",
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
