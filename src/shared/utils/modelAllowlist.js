// Helper murni allowlist model (Batch B, 20 Des 2026): satu sumber
// normalisasi untuk routing (auth.js), listing /v1/models, picker
// dashboard, dan /v1beta/models — supaya bentuk yang ditolak routing
// tidak tampil sebagai bisa dipilih, dan sebaliknya.
//
// Modul ini SENGAJA murni tanpa import apa pun: menaruhnya di
// localDb/providers meledakkan mock tes lama saat export baru diakses
// (pelajaran Batch A). Pemanggil meneruskan prefix/kunci yang dikenal
// untuk providernya sendiri; id sah ber-slash ("vendor/model") tidak
// pernah distrip karena "vendor" bukan prefix dikenal.

// Normalisasi id model untuk perbandingan allowlist/disabled:
// buang penanda konteks [1m], suffix thinking "(level)", dan prefix
// provider/alias/prefix-node bila entri ditulis bentuk
// "prefix/model". [1m] dan (level) dibuang bergantian sampai stabil:
// bentuk sah gabungan "model[1m](high)" maupun "model(high)[1m]"
// sama-sama ternormalisasi ke "model" (satu urutan saja salah tolak
// di sisi enabled dan membypass di sisi disabled — P1 reviewer A).
export function normalizeModelIdForAllowlist(value, prefixes = []) {
  if (typeof value !== "string") return null;
  let id = value.trim();
  let previous;
  do {
    previous = id;
    id = id.replace(/\[1m\]$/i, "").trim()
      .replace(/\([^()]+\)\s*$/, "").trim();
  } while (id !== previous);
  for (const prefix of prefixes) {
    if (prefix && id.startsWith(`${prefix}/`)) {
      id = id.slice(prefix.length + 1).trim();
      break;
    }
  }
  return id || null;
}

// Strip HANYA prefix dikenal dari kandidat listing/picker, suffix
// ([1m]/(level)) dipertahankan verbatim: kandidat yang ditampilkan
// harus persis id yang bisa diminta klien.
export function stripKnownModelPrefix(value, prefixes = []) {
  if (typeof value !== "string") return null;
  let id = value.trim();
  for (const prefix of prefixes) {
    if (prefix && id.startsWith(`${prefix}/`)) {
      id = id.slice(prefix.length + 1).trim();
      break;
    }
  }
  return id || null;
}

// Koneksi explicit = enabledModels array non-kosong (semantik asal
// 9Router: absen/[] = passthrough). [""]/[123] tetap explicit —
// daftarnya ada tapi semua entrinya invalid, jadi nol model yang
// diizinkan, bukan passthrough.
export function hasExplicitEnabledModels(connection) {
  const enabled = connection?.providerSpecificData?.enabledModels;
  return Array.isArray(enabled) && enabled.length > 0;
}

function prefixesFor(prefixes, connection) {
  const list = typeof prefixes === "function"
    ? prefixes(connection)
    : prefixes;
  return (Array.isArray(list) ? list : [])
    .filter((p) => typeof p === "string" && p.trim())
    .map((p) => p.trim());
}

// Kandidat enabled mentah (trim + strip prefix dikenal, suffix
// verbatim) gabungan semua koneksi explicit, dedupe urutan pertama.
// Null bila ada koneksi passthrough (atau tidak ada koneksi sama
// sekali): passthrough bisa melayani model apa pun, jadi tidak ada
// daftar kandidat tertutup yang jujur untuk ditampilkan/disaring.
export function explicitEnabledCandidates(connections, prefixes = []) {
  const conns = Array.isArray(connections) ? connections : [];
  if (conns.length === 0) return null;
  if (conns.some((c) => !hasExplicitEnabledModels(c))) return null;
  const seen = new Set();
  const candidates = [];
  for (const conn of conns) {
    const known = prefixesFor(prefixes, conn);
    for (const entry of conn.providerSpecificData.enabledModels) {
      const id = stripKnownModelPrefix(entry, known);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      candidates.push(id);
    }
  }
  return candidates;
}

// Set ternormalisasi dari explicitEnabledCandidates; null dengan
// arti yang sama (ada passthrough / tidak ada koneksi).
export function explicitEnabledSet(connections, prefixes = []) {
  const candidates = explicitEnabledCandidates(connections, prefixes);
  if (candidates === null) return null;
  const conns = Array.isArray(connections) ? connections : [];
  const known = [...new Set(conns.flatMap((c) => prefixesFor(prefixes, c)))];
  return new Set(
    candidates
      .map((id) => normalizeModelIdForAllowlist(id, known))
      .filter(Boolean),
  );
}

// Set disabled ternormalisasi untuk satu provider: entri di bawah
// semua kunci yang dikenal (providerId, staticAlias, outputAlias,
// semua prefix node) digabung, prefix dikenal distrip dari entri.
// Kunci/entri provider lain tidak ikut; id vendor/model tidak
// distrip. Baca gagal ditangani pemanggil (fail-open seperti asal).
export function disabledSetFor(disabledByAlias, keys = [], prefixes = keys) {
  const knownKeys = (Array.isArray(keys) ? keys : [])
    .filter((k) => typeof k === "string" && k.trim())
    .map((k) => k.trim());
  const knownPrefixes = prefixesFor(prefixes, null);
  const disabled = new Set();
  for (const key of [...new Set(knownKeys)]) {
    const entries = disabledByAlias?.[key];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const normalized = normalizeModelIdForAllowlist(entry, knownPrefixes);
      if (normalized) disabled.add(normalized);
    }
  }
  return disabled;
}
