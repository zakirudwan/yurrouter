// Kandidat API key klien + resolusi key valid pertama (20 Des 2026).
//
// Latar: Claude Code 2.1.353 dengan ANTHROPIC_BASE_URL kustom mengirim
// ANTHROPIC_AUTH_TOKEN sebagai Authorization: Bearer, sedangkan header
// x-api-key hanya diisi dari ANTHROPIC_API_KEY. Setup YurRouter kini
// menulis keduanya dengan nilai sama, tapi instalasi lama bisa punya
// AUTH_TOKEN basi/salah berdampingan dengan API_KEY valid. Dulu semua
// lapisan auth memilih SATU kandidat (Bearer duluan) dan menolak 401
// tanpa mencoba kandidat lain, jadi Bearer basi memblokir x-api-key
// valid. Sekarang SEMUA kandidat divalidasi dalam urutan lama
// (Bearer > x-api-key > x-goog-api-key > ?key=) dan key valid PERTAMA
// yang menang — identitas keyAccess/rateLimit/quota ikut key itu.
//
// extractApiKey() sinkron tetap ada untuk pemanggil lama yang hanya
// butuh kandidat pertama (mis. log masked); keputusan auth/identitas
// wajib lewat resolveValidApiKey() yang async.

const resolvedByRequest = new WeakMap();

/**
 * Semua kandidat key dari request, urutan lama, dedupe nilai sama,
 * nilai kosong dilewati (Bearer kosong tidak memblokir x-api-key).
 */
export function extractApiKeyCandidates(request) {
  const headers = request?.headers;
  if (!headers?.get) return [];
  const candidates = [];
  const push = (value) => {
    if (typeof value === "string" && value && !candidates.includes(value)) {
      candidates.push(value);
    }
  };
  const authHeader = headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) push(authHeader.slice(7));
  push(headers.get("x-api-key"));
  push(headers.get("x-goog-api-key"));
  let queryKey = null;
  try {
    queryKey = request.nextUrl?.searchParams?.get("key") || null;
  } catch { /* nextUrl tidak selalu ada (handler route biasa) */ }
  if (!queryKey) {
    try {
      queryKey = new URL(request.url).searchParams.get("key") || null;
    } catch { queryKey = null; }
  }
  push(queryKey);
  return candidates;
}

/** Kandidat pertama saja (sinkron, kompatibilitas pemanggil lama). */
export function extractApiKey(request) {
  return extractApiKeyCandidates(request)[0] || null;
}

/**
 * Key valid pertama menurut urutan kandidat, atau null bila tidak ada
 * kandidat yang valid. Validasi disuntik pemanggil supaya modul ini
 * bebas dependensi DB:
 *   - { validate }   : async (key) => boolean (exists + aktif)
 *   - { loadRecord } : async (key) => record|null; valid = record ada
 *                      dan isActive !== false
 * Hasil di-cache per objek request (WeakMap): lapisan berikutnya pada
 * request yang sama (guard -> handler tidak berbagi objek, tapi
 * auth -> rateLimit -> keyAccess di handler berbagi) tidak memvalidasi
 * ulang, dan identitasnya dijamin key yang sama. Bila hasil cache dari
 * jalur validate belum membawa record dan pemanggil butuh record,
 * record dimuat sekali untuk key terpilih. Error validasi tidak
 * di-cache (entri dibuang) supaya pemanggil fail-open berikutnya bisa
 * mencoba lagi.
 *
 * @returns {Promise<{key: string, record?: object|null}|null>}
 */
export async function resolveValidApiKey(request, { validate, loadRecord } = {}) {
  if (typeof validate !== "function" && typeof loadRecord !== "function") {
    throw new TypeError("resolveValidApiKey butuh validate atau loadRecord");
  }
  const cacheable = request && (typeof request === "object" || typeof request === "function");
  if (cacheable && resolvedByRequest.has(request)) {
    const cached = await resolvedByRequest.get(request);
    if (cached && loadRecord && cached.record === undefined) {
      cached.record = (await loadRecord(cached.key)) || null;
    }
    return cached;
  }
  const promise = (async () => {
    for (const key of extractApiKeyCandidates(request)) {
      if (loadRecord) {
        const record = await loadRecord(key);
        if (record && record.isActive !== false) return { key, record };
      } else if (await validate(key)) {
        return { key, record: undefined };
      }
    }
    return null;
  })();
  if (cacheable) {
    resolvedByRequest.set(request, promise);
    promise.catch(() => {
      if (resolvedByRequest.get(request) === promise) resolvedByRequest.delete(request);
    });
  }
  const resolved = await promise;
  if (resolved && loadRecord && resolved.record === undefined) {
    resolved.record = (await loadRecord(resolved.key)) || null;
  }
  return resolved;
}

/**
 * Gerbang requireApiKey cermin handler chat untuk endpoint models:
 * requireApiKey mati (operator mematikan) -> lolos tanpa key; menyala
 * (default true) -> tanpa kandidat = Missing, semua kandidat salah =
 * Invalid. Mengembalikan null bila lolos, atau {status, message}.
 * Error baca settings diteruskan (sama seperti handler chat), bukan
 * fail-open diam-diam.
 */
export async function checkRequireApiKey(request, { getSettings, validate }) {
  const settings = await getSettings();
  if (!settings?.requireApiKey) return null;
  if (extractApiKeyCandidates(request).length === 0) {
    return { status: 401, message: "Missing API key" };
  }
  const resolved = await resolveValidApiKey(request, { validate });
  if (!resolved) return { status: 401, message: "Invalid API key" };
  return null;
}
