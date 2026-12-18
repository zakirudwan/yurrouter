// Build a base64 data URI from mime + base64 payload
export function encodeDataUri(mimeType, base64) {
  return `data:${mimeType};base64,${base64}`;
}

// Parse a base64 data URI → { mimeType, base64 }, or null if not a data URI.
// [\s\S] tolerates newlines inside the base64 payload.
const DATA_URI_RE = /^data:([^;]+);base64,([\s\S]+)$/;
export function parseDataUri(url) {
  if (typeof url !== "string") return null;
  const m = url.match(DATA_URI_RE);
  return m ? { mimeType: m[1], base64: m[2] } : null;
}

import { lookup } from "node:dns/promises";
import { Agent } from "undici";
import { MAX_IMAGE_BYTES, FETCH_TIMEOUT_MS, IMAGE_SIGNATURES, BLOCKED_HOSTS } from "../../config/mediaConfig.js";
import { isPrivateIp } from "../../utils/privateIp.js";

// Resolve host once and return only public IPs (SSRF guard).
// Rejects if any resolved record is private/reserved (defeats multi-A tricks).
async function resolvePinnedIps(hostname) {
  if (!hostname || BLOCKED_HOSTS.has(hostname.toLowerCase())) return null;
  try {
    const records = await lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIp(r.address))) return null;
    return records;
  } catch {
    return null;
  }
}

// Verify buffer magic bytes match a known image signature; return its mime or null.
function detectImageMime(buf) {
  for (const { sig, offset, mime, verifyWebp } of IMAGE_SIGNATURES) {
    if (buf.length < offset + sig.length) continue;
    let match = true;
    for (let i = 0; i < sig.length; i++) {
      if (buf[offset + i] !== sig[i]) { match = false; break; }
    }
    if (!match) continue;
    // WEBP: RIFF....WEBP — bytes 8..11 must be "WEBP".
    if (verifyWebp && !(buf.length >= 12 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50)) continue;
    return mime;
  }
  return null;
}

/**
 * Fetch a remote image URL and return it as a base64 data URI.
 * Hardened against SSRF (private/metadata IPs), memory DoS (size cap),
 * and disguised non-image payloads (magic-byte verification).
 * Returns null on any failure or rejection.
 *
 * @param {string} imageUrl - HTTP(S) URL of the image
 * @param {object} options - { signal, timeoutMs, maxBytes }
 * @returns {Promise<{url: string, mimeType: string}|null>}
 */
export async function fetchImageAsBase64(imageUrl, options = {}) {
  const { signal, timeoutMs = FETCH_TIMEOUT_MS, maxBytes = MAX_IMAGE_BYTES } = options;
  if (!imageUrl || (!imageUrl.startsWith("http://") && !imageUrl.startsWith("https://"))) {
    return null;
  }

  let url;
  try { url = new URL(imageUrl); } catch { return null; }

  const controller = new AbortController();
  const timeout = signal ? null : setTimeout(() => controller.abort(), timeoutMs);
  const fetchSignal = signal || controller.signal;

  try {
    // Redirect CDN gambar sah diikuti manual maks 5 hop; TIAP hop
    // di-resolve + di-pin ulang (guard SSRF per hop, anti-rebind) dan
    // downgrade https->http beda origin ditolak. Manual-tanpa-follow
    // lama menggagalkan semua gambar ber-redirect.
    let current = url;
    for (let hop = 0; ; hop++) {
      if (current.protocol !== "http:" && current.protocol !== "https:") return null;
      const pinnedIps = await resolvePinnedIps(current.hostname);
      if (!pinnedIps) return null;
      // Pin connect to the validated IP so no second DNS resolution can rebind (TOCTOU fix).
      const dispatcher = new Agent({
        connect: { lookup: (_h, _o, cb) => cb(null, [{ address: pinnedIps[0].address, family: pinnedIps[0].family }]) },
      });
      try {
        const response = await fetch(current.toString(), { signal: fetchSignal, redirect: "manual", dispatcher });
        const location = [301, 302, 303, 307, 308].includes(response.status)
          ? response.headers?.get?.("location") : null;
        if (location) {
          if (hop >= 5) return null;
          const next = new URL(location, current);
          if (current.protocol === "https:" && next.protocol === "http:" && next.origin !== current.origin) return null;
          await response.body?.cancel?.().catch(() => {});
          current = next;
          continue;
        }
        if (!response.ok || !response.body) return null;

        // Stream-read with a hard byte cap to avoid loading huge payloads into memory.
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > maxBytes) { try { await reader.cancel(); } catch { /* ignore */ } return null; }
          chunks.push(value);
        }

        const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
        const mimeType = detectImageMime(buf);
        if (!mimeType) return null; // not a recognized image — reject disguised payloads

        return { url: `data:${mimeType};base64,${buf.toString("base64")}`, mimeType };
      } finally {
        dispatcher.close().catch(() => {});
      }
    }
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
