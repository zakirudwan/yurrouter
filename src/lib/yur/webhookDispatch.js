// YurRouter Fase D (item 36) — pengiriman webhook: SSRF guard + HMAC +
// retry berbatas + antrean in-memory fire-and-forget.
//
// Modul ini SENGAJA murni (tidak mengimpor lapisan DB / settings):
// dependensi luar (fetch, tidur) bisa di-inject lewat opts, supaya bisa
// diuji unit tanpa server. Konfigurasi dibaca oleh pemanggil
// (webhookBus.js) dan diteruskan sebagai argumen.
//
// Keamanan:
// - SSRF: hanya http(s) tanpa userinfo; SEMUA hop (awal + redirect) wajib
//   publik dan terpin lewat fetchConfiguredTransport batch 1a/1b
//   (resolve sekali per hop -> validasi SEMUA IP -> connect ke IP terpin
//   yang sama), jadi tidak ada celah TOCTOU DNS rebinding antara cek dan
//   fetch. Tidak ada opt-in privat. Redirect 301/302/307/308 diikuti
//   manual maks WEBHOOK_MAX_REDIRECTS dengan POST + body utuh; signature
//   HMAC dicabut hanya bila hostname berubah (upgrade http->https
//   same-host mempertahankannya); 303 tidak diikuti; downgrade
//   https->http ditolak. Env proxy aktif untuk host tujuan = hop terpin
//   ditolak eksplisit oleh guard (pesan menyebut nama variabel, bukan
//   nilainya) agar tidak egress direct diam-diam.
// - HMAC-SHA256 atas `${timestamp}.${body}`; secret TIDAK PERNAH ditulis
//   ke log di mana pun di modul ini.
// - Retry maks 3 percobaan, backoff eksponensial, satu deadline
//   (AbortSignal.timeout) per percobaan mencakup DNS + semua hop,
//   payload dibatasi 64 KiB.
// - Opsi contentType (alert push channel): undefined = application/json
//   (perilaku lama), string = Content-Type itu, null = tanpa Content-Type.
//   Saat contentType null + body kosong, property body tidak dikirim sama
//   sekali agar runtime tidak menambahkan Content-Type otomatis.
//   Opsi crossOriginCredentialBody diteruskan ke guard (mis. "reject" untuk
//   push channel yang membawa token di body/header).
//   Signature HMAC tetap atas body string yang dikirim.
// - Fire-and-forget: enqueueWebhookDelivery tidak pernah melempar dan
//   tidak pernah memblokir pemanggil; kegagalan kirim dicatat satu baris
//   (host + error saja, tanpa URL penuh/secret).

import { createHmac, timingSafeEqual } from "node:crypto";
import { isPrivateIp } from "open-sse/utils/privateIp.js";
import {
  fetchConfiguredTransport,
  resolvePublicUrlAddresses,
} from "../../shared/utils/ssrfGuard.js";

export { isPrivateIp };

export const WEBHOOK_MAX_ATTEMPTS = 3;
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_PAYLOAD_BYTES = 64 * 1024;
export const WEBHOOK_MAX_QUEUE = 100;
export const WEBHOOK_MAX_REDIRECTS = 5; // redirect manual maks yang diikuti per percobaan
export const WEBHOOK_SIGNATURE_WINDOW_S = 300; // 5 menit
export const WEBHOOK_BACKOFF_MS = [1000, 2000]; // jeda sebelum percobaan 2 dan 3

function parseWebhookUrl(urlStr) {
  let url;
  try {
    url = new URL(String(urlStr || ""));
  } catch {
    throw new Error("URL webhook tidak valid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("URL webhook harus http:// atau https://");
  }
  if (url.username || url.password) {
    throw new Error("URL webhook tidak boleh mengandung userinfo");
  }
  if (!url.hostname) throw new Error("URL webhook tanpa hostname");
  return url;
}

// Petakan error guard transport (Inggris, "Blocked URL: ...") ke pesan
// Indonesia lama modul ini. Env proxy diteruskan apa adanya: pesannya
// menyebut nama variabel saja (nilai bisa berisi kredensial, tidak bocor).
function mapGuardError(err, { maxRedirects, timeoutMs } = {}) {
  const message = String(err?.message || err || "");
  if (err?.name === "TimeoutError") return timeoutMessage(timeoutMs);
  if (message.includes("env proxy")) return message;
  if (message.includes("too many redirects")) {
    return `terlalu banyak redirect (maks ${maxRedirects ?? WEBHOOK_MAX_REDIRECTS})`;
  }
  if (message.includes("replay credential body")) {
    return "redirect cross-origin akan memutar ulang body kredensial";
  }
  if (message.includes("downgrade")) return "redirect downgrade https ke http ditolak";
  if (message.includes("resolves to an internal host")) {
    return "Hostname webhook resolve ke alamat IP privat/loopback";
  }
  if (message.includes("internal host")) {
    return "URL webhook mengarah ke alamat IP privat/loopback";
  }
  if (message.includes("DNS resolution failed")) return "Hostname webhook tidak bisa di-resolve";
  if (message.includes("only http/https")) return "URL webhook harus http:// atau https://";
  if (message.includes("Invalid URL")) return "URL redirect tidak valid";
  return message || "URL webhook tidak aman";
}

function timeoutMessage(timeoutMs) {
  const ms = timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  return ms >= 1000 ? `timeout ${Math.round(ms / 1000)} dtk` : `timeout ${ms} ms`;
}

/**
 * Validasi URL webhook terhadap SSRF (resolve + validasi semua IP lewat
 * guard bersama). Melempar Error berbahasa Indonesia bila tidak aman.
 * @param {string} urlStr
 */
export async function assertWebhookUrlSafe(urlStr) {
  const url = parseWebhookUrl(urlStr);
  try {
    await resolvePublicUrlAddresses(url.toString());
  } catch (e) {
    // Literal IP / hostname terblokir (localhost, .local) = pesan literal
    // lama; hostname yang resolve ke privat dibedakan mapGuardError.
    throw new Error(mapGuardError(e, {}));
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
 * Satu percobaan kirim: satu fetchConfiguredTransport terpin (semua hop
 * wajib publik), satu AbortSignal.timeout untuk seluruh percobaan
 * (DNS + redirect + header), POST dipertahankan di 301/302/307/308,
 * 303 final tidak diikuti, signature dicabut hanya cross-hostname.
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
  let parsed;
  try {
    parsed = parseWebhookUrl(url);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const contentType = opts.contentType === undefined ? "application/json" : opts.contentType;
  const headers = {
    ...(contentType ? { "Content-Type": contentType } : {}),
    "X-YurRouter-Timestamp": timestamp,
    "User-Agent": "YurRouter-Webhook/1.0",
  };
  if (secret) headers["X-YurRouter-Signature"] = `sha256=${signWebhookPayload(secret, timestamp, body)}`;
  const maxRedirects = opts.maxRedirects ?? WEBHOOK_MAX_REDIRECTS;
  const timeoutMs = opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  // Deadline mencakup fase DNS guard juga: race melawan abort signal,
  // dan wrapper transport menolak fetch bila deadline sudah lewat saat
  // DNS baru selesai (tidak ada kiriman telat sesudah timeout dilaporkan).
  const transport = async (hopUrl, hopInit) => {
    // Userinfo wajib ditolak di SETIAP hop (pola veoaifree): URL awal
    // sudah bersih dari parseWebhookUrl, tapi Location redirect bisa
    // menyisipkan kredensial yang akan terkirim sebagai Basic auth ke
    // host tujuan. Pesan bersih, tanpa kredensial.
    const parsedHop = new URL(hopUrl);
    if (parsedHop.username || parsedHop.password) {
      throw new Error("URL webhook tidak boleh mengandung userinfo");
    }
    if (signal.aborted) throw signal.reason;
    return fetchImpl(hopUrl, hopInit);
  };
  // contentType null + body kosong (ServerChan): jangan kirim property body
  // sama sekali — undici menambahkan `Content-Type: text/plain` otomatis
  // untuk body string (termasuk string kosong).
  const omitBody = contentType === null && body === "";
  const attempt = fetchConfiguredTransport(
    parsed.toString(),
    { method: "POST", headers, ...(omitBody ? {} : { body }), signal },
    {
      transport,
      maxRedirects,
      requirePublicInitial: true,
      pinPublicHops: true,
      preservePostOnRedirect: true,
      credentialStripScope: "host",
      crossOriginCredentialBody: opts.crossOriginCredentialBody ?? null,
    },
  );
  let res;
  try {
    res = await Promise.race([
      attempt,
      new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    ]);
  } catch (e) {
    // Attempt yang masih jalan di latar (DNS lambat) tidak boleh jadi
    // unhandled rejection / body bocor saat akhirnya selesai.
    attempt.then(
      (late) => late?.body?.cancel?.().catch(() => {}),
      () => {},
    );
    if (signal.aborted && (e === signal.reason || e?.name === "TimeoutError")) {
      return { ok: false, error: timeoutMessage(timeoutMs) };
    }
    return { ok: false, error: mapGuardError(e, { maxRedirects, timeoutMs }) };
  }
  const status = res?.status ?? null;
  // Body final wajib di-cancel: webhook tidak membaca body respons, dan
  // dispatcher terpin close() menunggu koneksi selesai.
  await res?.body?.cancel?.().catch(() => {});
  if (status >= 200 && status < 300) return { ok: true, status };
  if ([301, 302, 307, 308].includes(status) && !res?.headers?.get?.("location")) {
    return { ok: false, status, error: `HTTP ${status} tanpa Location` };
  }
  return { ok: false, status, error: `HTTP ${status ?? "?"}` };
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

function warnQueueFailure(job, error) {
  let host = null;
  try { host = new URL(String(job?.url || "")).hostname; } catch { /* host saja */ }
  // Satu baris, host + error saja: URL penuh bisa berisi token di query,
  // secret tidak pernah ikut.
  console.warn(`[webhook] pengiriman gagal host=${host} error=${String(error || "tidak diketahui").replace(/\s+/g, " ")}`);
}

async function runQueueWorker(opts = {}) {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (queue.length > 0) {
      const job = queue.shift();
      try {
        const res = await deliverWebhookWithRetry(job.url, job.payload, {
          ...opts,
          secret: job.secret,
          ...(job.contentType !== undefined ? { contentType: job.contentType } : {}),
          ...(job.crossOriginCredentialBody !== undefined
            ? { crossOriginCredentialBody: job.crossOriginCredentialBody }
            : {}),
        });
        if (res.ok) deliveredCount += 1;
        else {
          failedCount += 1;
          warnQueueFailure(job, res.error);
        }
      } catch (e) {
        failedCount += 1;
        warnQueueFailure(job, e?.message || e);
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
    queue.push({
      url,
      payload,
      secret: opts.secret || "",
      contentType: opts.contentType,
      crossOriginCredentialBody: opts.crossOriginCredentialBody,
    });
    // Worker jalan di background; jangan await — pemanggil tidak boleh blokir.
    runQueueWorker(opts).catch(() => {});
    return { queued: true };
  } catch {
    return { queued: false };
  }
}
