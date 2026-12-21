// No-replay custom node openai-compatible-* (upstream2, adopsi
// selektif OmniRoute no-replay fallback stop — HANYA custom node,
// combo umum tetap fallback seperti lama, keputusan user).
//
// Request ke custom node yang hasilnya AMBIGU (mungkin sudah diproses
// + ditagih upstream) tidak boleh di-replay ke akun/anggota/model
// berikut: penanda internal WeakSet di objek Response. Tidak pernah
// di wire (bukan header/body), klien tidak bisa memalsukannya, hilang
// saat clone kecuali diwariskan eksplisit (inheritNoReplay).
//
// Replay BOLEH: 4xx terjawab kecuali 408, 5xx dengan body/header
// upstream (terjawab), kegagalan pra-kirim (ECONNREFUSED/ENOTFOUND/
// EAI_AGAIN/ENETUNREACH/connect-timeout), 401 refresh-retry.
// Replay DILARANG: 408/504 ambigu, 5xx tanpa jawaban, reset/abort/
// timeout sesudah kirim, 2xx malformed/stream kosong/zero-content.

const marked = new WeakSet();

export function isCustomNodeProvider(provider) {
  return typeof provider === "string" && provider.startsWith("openai-compatible-");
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
 * (retry-after/ratelimit/request-id) pada respons 5xx.
 */
export function statusNeedsNoReplay(status, answered) {
  if (status === 408 || status === 504) return true;
  if (status >= 500 && status <= 599 && !answered) return true;
  return false;
}
