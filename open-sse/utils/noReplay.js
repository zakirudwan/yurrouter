// No-replay custom node openai-compatible-*/anthropic-compatible-*
// (upstream2, adopsi selektif OmniRoute no-replay fallback stop —
// HANYA custom node, combo umum tetap fallback seperti lama,
// keputusan user; anthropic-compatible diperluas REVISE P3-6 karena
// sama-sama node baseUrl konfigurasi user lewat BaseExecutor).
//
// Request ke custom node yang hasilnya AMBIGU (mungkin sudah diproses
// + ditagih upstream) tidak boleh di-replay ke akun/anggota/model
// berikut: penanda internal WeakSet di objek Response. Tidak pernah
// di wire (bukan header/body), klien tidak bisa memalsukannya, hilang
// saat clone kecuali diwariskan eksplisit (inheritNoReplay).
//
// Replay BOLEH: 4xx terjawab kecuali 408, 5xx dengan body/header
// upstream (terjawab), kegagalan pra-kirim terbukti kode
// (ECONNREFUSED/ENOTFOUND/EAI_AGAIN/ENETUNREACH/
// UND_ERR_CONNECT_TIMEOUT), 401 refresh-retry. Timer header
// BaseExecutor BUKAN pra-kirim (request mungkin sudah diproses).
// Replay DILARANG: 408/504 ambigu, 5xx tanpa jawaban, reset/abort/
// timeout sesudah kirim, 2xx malformed/stream kosong/zero-content.

const marked = new WeakSet();

export function isCustomNodeProvider(provider) {
  return typeof provider === "string"
    && (provider.startsWith("openai-compatible-")
      || provider.startsWith("anthropic-compatible-"));
}

export function markNoReplay(response) {
  if (response && (typeof response === "object" || typeof response === "function")) {
    try { marked.add(response); } catch { /* abaikan */ }
  }
  return response;
}

export function hasNoReplay(response) {
  return !!response && marked.has(response);
}

/** Wariskan penanda ke respons rekonstruksi (peek stream, rebuild). */
export function inheritNoReplay(from, to) {
  if (hasNoReplay(from)) markNoReplay(to);
  return to;
}

const PRE_SEND_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT", "EHOSTUNREACH",
]);

/** Kegagalan terbukti pra-kirim: request belum sampai upstream. */
export function isPreSendError(error) {
  let cur = error;
  for (let depth = 0; cur && depth < 5; depth++) {
    if (PRE_SEND_CODES.has(cur.code)) return true;
    cur = cur.cause;
  }
  return false;
}

/**
 * Klasifikasi status terjawab/tidak untuk custom node.
 * answered = ada body non-kosong atau header bukti upstream
 * (retry-after/x-should-retry) pada respons 5xx. x-request-id saja
 * BUKAN bukti terjawab (edge/CDN memasangnya walau upstream diam).
 */
export function statusNeedsNoReplay(status, answered) {
  if (status === 408 || status === 504) return true;
  if (status >= 500 && status <= 599 && !answered) return true;
  return false;
}

const ANSWERED_CLONE_CAP_BYTES = 64 * 1024;

/**
 * Bukti upstream menjawab: header retry-after/x-should-retry, atau
 * body clone non-whitespace dalam cap 64KiB pertama. Clone dibaca
 * streaming per chunk dan dibatalkan begitu bukti ketemu / cap
 * lewat — body error raksasa tidak pernah dibuffer utuh hanya
 * untuk klasifikasi. Respons asli tidak disentuh.
 */
export async function responseAnswered(response) {
  const h = response?.headers;
  if (h?.get?.("retry-after") || h?.get?.("x-should-retry")) return true;
  if (typeof response?.clone !== "function") return false;
  let clone;
  try { clone = response.clone(); } catch { return false; }
  const reader = clone?.body?.getReader?.();
  if (!reader) {
    try { return (await clone.text()).trim() !== ""; } catch { return false; }
  }
  let seen = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return false;
      if (!value?.length) continue;
      const room = ANSWERED_CLONE_CAP_BYTES - seen;
      if (room <= 0) return false;
      const slice = value.subarray(0, room);
      for (const byte of slice) {
        // Non-whitespace ASCII / byte UTF-8 multibyte = isi.
        if (byte > 0x20) return true;
      }
      seen += slice.length;
      if (seen >= ANSWERED_CLONE_CAP_BYTES) return false;
    }
  } catch {
    return false;
  } finally {
    // JANGAN await cancel: cabang tee clone yang dibatalkan saat
    // respons asli belum dibaca bisa tidak pernah settle (Node).
    try { reader.cancel().catch(() => {}); } catch { /* abaikan */ }
  }
}
