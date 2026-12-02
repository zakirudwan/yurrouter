// YurRouter Fase D (item 36) — pengiriman webhook: SSRF guard + HMAC +
// retry berbatas + antrean in-memory fire-and-forget.
//
// Modul ini SENGAJA murni (tidak mengimpor lapisan DB / settings): semua
// dependensi luar (fetch, dns.lookup, tidur) bisa di-inject lewat opts,
// supaya bisa diuji unit tanpa server. Konfigurasi dibaca oleh pemanggil
// (webhookBus.js) dan diteruskan sebagai argumen.
//
// Keamanan:
// - SSRF: hanya http(s); hostname literal privat ditolak langsung;
//   hostname biasa di-resolve lewat dns.lookup dan SEMUA hasil resolve
//   harus publik — satu saja privat -> tolak. Lookup gagal -> tolak
//   (fail-closed). CATATAN: ada celah TOCTOU klasik (DNS bisa berubah
//   antara resolve dan fetch); tanpa IP-pinning di fetch, ini diterima
//   sebagai batasan — guard ini menghentikan SSRF oportunistik ke
//   127.0.0.1/169.254.169.254/dll, bukan attacker yang menguasai DNS.
// - HMAC-SHA256 atas `${timestamp}.${body}`; secret TIDAK PERNAH ditulis
//   ke log di mana pun di modul ini.
// - Retry maks 3 percobaan, backoff eksponensial, timeout 10 dtk per
//   percobaan, payload dibatasi 64 KiB.
// - Fire-and-forget: enqueueWebhookDelivery tidak pernah melempar dan
//   tidak pernah memblokir pemanggil; kegagalan kirim hanya dicatat.

import { createHmac, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";

export const WEBHOOK_MAX_ATTEMPTS = 3;
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_PAYLOAD_BYTES = 64 * 1024;
export const WEBHOOK_MAX_QUEUE = 100;
export const WEBHOOK_MAX_REDIRECTS = 5; // redirect manual maks yang diikuti per percobaan
export const WEBHOOK_SIGNATURE_WINDOW_S = 300; // 5 menit
export const WEBHOOK_BACKOFF_MS = [1000, 2000]; // jeda sebelum percobaan 2 dan 3

/**
 * Apakah sebuah alamat IP termasuk privat / loopback / link-local /
 * tidak bisa dirutekan ke internet publik (RFC 1918, RFC 3927, RFC 4291,
 * RFC 6598, RFC 6890)? Menerima IPv4, IPv6, dan IPv4-mapped IPv6.
 */
export function isPrivateIp(ip) {
  if (typeof ip !== "string" || !ip) return true; // fail-closed
  let v = ip.trim().toLowerCase();
  // IPv4-mapped IPv6 (::ffff:10.0.0.1) -> nilai IPv4-nya.
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) v = mapped[1];
  const family = isIP(v);
  if (family === 4) {
    const parts = v.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 10) return true; // 10/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 127) return true; // 127/8 loopback
    if (a === 169 && b === 254) return true; // 169.254/16 link-local (metadata!)
    if (a === 0) return true; // 0/8 ("this network")
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    if (a >= 224) return true; // multicast + reserved (>= 224/4)
    return false;
  }
  if (family === 6) {
    if (v === "::1" || v === "::") return true;
    if (v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb")) return true; // fe80::/10
    if (v.startsWith("fc") || v.startsWith("fd")) return true; // fc00::/7 ULA
    if (v.startsWith("ff")) return true; // multicast
    return false;
  }
  return true; // bukan IP yang dikenali -> fail-closed
}

function lookupAll(hostname, dnsLookupFn) {
  return new Promise((resolve, reject) => {
    dnsLookupFn(hostname, { all: true }, (err, addresses) => {
      if (err) return reject(err);
      resolve(addresses || []);
    });
  });
}

/**
 * Validasi URL webhook terhadap SSRF. Melempar Error bila tidak aman.
 * @param {string} urlStr
 * @param {{ lookup?: Function }} opts — lookup dns (di-inject di test).
 */
export async function assertWebhookUrlSafe(urlStr, opts = {}) {
  const lookupFn = opts.lookup || dnsLookup;
  let url;
  try {
    url = new URL(String(urlStr || ""));
  } catch {
    throw new Error("URL webhook tidak valid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("URL webhook harus http:// atau https://");
  }
  const host = url.hostname;
  if (!host) throw new Error("URL webhook tanpa hostname");
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error("URL webhook mengarah ke alamat IP privat/loopback");
    return url;
  }
  // Hostname: resolve dulu, tolak bila ada SATU hasil privat.
  let addresses;
  try {
    addresses = await lookupAll(host, lookupFn);
  } catch {
    throw new Error("Hostname webhook tidak bisa di-resolve");
  }
  if (!addresses.length) throw new Error("Hostname webhook tidak bisa di-resolve");
  for (const a of addresses) {
    const ip = typeof a === "string" ? a : a.address;
    if (isPrivateIp(ip)) {
      throw new Error("Hostname webhook resolve ke alamat IP privat/loopback");
    }
  }
  return url;
}

/** HMAC-SHA256 hex atas `${timestamp}.${body}`. */
export function signWebhookPayload(secret, timestamp, body) {
  return createHmac("sha256", String(secret))
    .update(`${timestamp}.${body}`, "utf8")
    .digest("hex");
}

/**
 * Verifikasi tanda tangan `sha256=<hex>` + jendela waktu.
 * @returns {boolean}
 */
export function verifyWebhookSignature(secret, timestamp, body, signature, opts = {}) {
  try {
    const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;
    if (Math.abs(nowSec - ts) > WEBHOOK_SIGNATURE_WINDOW_S) return false; // basi / dari masa depan
    if (typeof signature !== "string") return false;
    const expected = `sha256=${signWebhookPayload(secret, String(timestamp), body)}`;
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Satu percobaan kirim (sudah termasuk SSRF guard + HMAC + timeout).
 * H1: fetch memakai `redirect: "manual"` — redirect TIDAK PERNAH diikuti
 * buta oleh fetch. Redirect 301/302/307/308 hanya diikuti secara manual,
 * maks WEBHOOK_MAX_REDIRECTS hop, dan SETIAP URL `Location` divalidasi
 * ulang dengan assertWebhookUrlSafe (SSRF lewat redirect ke 127.0.0.1 /
 * 169.254.169.254 / hostname yang resolve ke privat ditolak sebelum ada
 * koneksi keluar). 303 tidak diikuti (semantiknya pindah ke GET).
 * @returns {Promise<{ok: boolean, status?: number, error?: string}>}
 *   ok=true hanya bila HTTP 2xx.
 */
export async function deliverWebhookOnce(url, payload, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const secret = opts.secret || "";
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  if (Buffer.byteLength(body, "utf8") > WEBHOOK_MAX_PAYLOAD_BYTES) {
    return { ok: false, error: "payload melebihi batas 64 KiB" };
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = {
    "Content-Type": "application/json",
    "X-YurRouter-Timestamp": timestamp,
    "User-Agent": "YurRouter-Webhook/1.0",
  };
  if (secret) headers["X-YurRouter-Signature"] = `sha256=${signWebhookPayload(secret, timestamp, body)}`;
  let currentUrl = url;
  const maxRedirects = opts.maxRedirects ?? WEBHOOK_MAX_REDIRECTS;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    try {
      await assertWebhookUrlSafe(currentUrl, { lookup: opts.lookup });
    } catch (e) {
      return { ok: false, error: e?.message || "URL webhook tidak aman" };
    }
    let res;
    try {
      res = await fetchImpl(currentUrl, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS),
      });
    } catch (e) {
      return { ok: false, error: e?.name === "TimeoutError" ? "timeout 10 dtk" : String(e?.message || e) };
    }
    const status = res?.status ?? null;
    if (status >= 300 && status < 400 && [301, 302, 307, 308].includes(status)) {
      const location = res?.headers?.get?.("location") || res?.headers?.["location"];
      if (!location) return { ok: false, status, error: `HTTP ${status} tanpa Location` };
      if (hop >= maxRedirects) return { ok: false, status, error: `terlalu banyak redirect (maks ${maxRedirects})` };
      try {
        currentUrl = new URL(String(location), currentUrl).toString();
      } catch {
        return { ok: false, status, error: "URL redirect tidak valid" };
      }
      continue; // hop berikutnya: URL baru divalidasi ulang di atas
    }
    if (res && res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    return { ok: false, status, error: `HTTP ${status ?? "?"}` };
  }
  return { ok: false, error: `terlalu banyak redirect (maks ${maxRedirects})` };
}

/**
 * Kirim dengan retry berbatas (maks WEBHOOK_MAX_ATTEMPTS). Mengembalikan
 * hasil percobaan terakhir. `delays` hanya untuk test (prod: backoff 1s/2s).
 */
export async function deliverWebhookWithRetry(url, payload, opts = {}) {
  const delays = opts.delays ?? WEBHOOK_BACKOFF_MS;
  const sleepFn = opts.sleepFn || sleep;
  let last = { ok: false, error: "tidak ada percobaan" };
  for (let attempt = 1; attempt <= WEBHOOK_MAX_ATTEMPTS; attempt++) {
    last = await deliverWebhookOnce(url, payload, opts);
    if (last.ok) return { ...last, attempts: attempt };
    if (attempt < WEBHOOK_MAX_ATTEMPTS) await sleepFn(delays[attempt - 1] ?? 1000);
  }
  return { ...last, attempts: WEBHOOK_MAX_ATTEMPTS };
}

// ---- Antrean in-memory (fire-and-forget) ----

const queue = [];
let workerRunning = false;
let droppedCount = 0;
let deliveredCount = 0;
let failedCount = 0;

export function getWebhookQueueStats() {
  return { queued: queue.length, delivered: deliveredCount, failed: failedCount, dropped: droppedCount };
}

async function runQueueWorker(opts = {}) {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (queue.length > 0) {
      const job = queue.shift();
      try {
        const res = await deliverWebhookWithRetry(job.url, job.payload, { ...opts, secret: job.secret });
        if (res.ok) deliveredCount += 1;
        else failedCount += 1;
      } catch {
        failedCount += 1;
      }
    }
  } finally {
    workerRunning = false;
  }
}

/**
 * Antrekan pengiriman webhook. TIDAK PERNAH melempar dan TIDAK PERNAH
 * menunggu jaringan — worker async yang memproses antrean. Antrean penuh
 * (100) -> job terlama dibuang (drop-oldest) supaya memori tidak tumbuh.
 * @returns {{queued: boolean, dropped?: boolean}}
 */
export function enqueueWebhookDelivery(url, payload, opts = {}) {
  try {
    if (!url) return { queued: false };
    if (queue.length >= WEBHOOK_MAX_QUEUE) {
      const droppedJob = queue.shift();
      droppedCount += 1;
      // L3: pembuangan drop-oldest dicatat — tanpa URL/secret/payload,
      // supaya antrean yang kepenuhan tidak hilang diam-diam.
      console.warn(`[webhook] antrean penuh (${WEBHOOK_MAX_QUEUE}) — job terlama dibuang (drop-oldest, total dibuang: ${droppedCount})`, {
        droppedUrlHost: (() => { try { return new URL(String(droppedJob?.url || "")).hostname; } catch { return null; } })(),
      });
    }
    queue.push({ url, payload, secret: opts.secret || "" });
    // Worker jalan di background; jangan await — pemanggil tidak boleh blokir.
    runQueueWorker(opts).catch(() => {});
    return { queued: true };
  } catch {
    return { queued: false };
  }
}
