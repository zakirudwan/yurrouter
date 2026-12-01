// YurRouter Fase 8 — Eskalasi dinamis di tengah sesi (Routing Fase 3).
//
// Sesi yang membesar (konteks/panjang bertambah melewati ambang) boleh NAIK
// tingkat di tengah jalan — naik gampang, turun susah (hysteresis, sama
// seperti stickiness Fase 7). Pelacak in-memory per sesi (TTL 2 jam, seperti
// pin sesi Fase 2) — hilang saat restart, itu disengaja: sesi baru
// diklasifikasi ulang dari nol.
//
// Ambang dari config: midSessionLightChars (ringan→menengah, default 12.000
// karakter konteks) dan midSessionMediumChars (menengah→berat, default
// 30.000 karakter). Naiknya SATU tingkat per pemeriksaan (tidak lompat dua
// tingkat sekaligus) supaya log tetap bisa diaudit.

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

// sessionId -> { maxTotalChars, expiresAt }.
const sessionGrowth = new Map();

export function tierRank(tier) {
  return tier === "heavy" ? 2 : tier === "medium" ? 1 : 0;
}

export function tierAbove(tier) {
  return tier === "light" ? "medium" : tier === "medium" ? "heavy" : "heavy";
}

/**
 * Periksa apakah sesi sudah membesar melewati ambang tingkatnya.
 * @returns {null|{from, to, reason}} — null bila tidak ada eskalasi.
 */
export function checkMidSessionEscalation({ sessionId, totalChars, tier, config = {} } = {}) {
  const lightChars = Number(config.midSessionLightChars ?? 12000);
  const mediumChars = Number(config.midSessionMediumChars ?? 30000);
  const threshold = tier === "light" ? lightChars : tier === "medium" ? mediumChars : Infinity;
  if (!Number.isFinite(totalChars) || totalChars <= threshold) {
    if (sessionId) {
      const prev = sessionGrowth.get(sessionId);
      sessionGrowth.set(sessionId, { maxTotalChars: Math.max(totalChars || 0, prev?.maxTotalChars || 0), expiresAt: Date.now() + SESSION_TTL_MS });
    }
    return null;
  }
  const from = tier;
  const to = tierAbove(tier);
  if (sessionId) {
    sessionGrowth.set(sessionId, { maxTotalChars: totalChars, expiresAt: Date.now() + SESSION_TTL_MS });
  }
  return {
    from,
    to,
    reason: `konteks sesi membesar (${Number(totalChars).toLocaleString("id-ID")} karakter > ambang ${Number(threshold).toLocaleString("id-ID")})`,
  };
}

/** Bersihkan entri sesi yang kedaluwarsa (dipanggil oportunistik). */
export function pruneSessionGrowth() {
  const now = Date.now();
  for (const [k, v] of sessionGrowth) {
    if (now > v.expiresAt) sessionGrowth.delete(k);
  }
  return sessionGrowth.size;
}
