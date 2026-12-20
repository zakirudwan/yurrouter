// Gate join kompresi shadow U1: membuktikan event shadow (JSONL)
// bisa di-join ke usage provider (usageHistory) lewat
// requestId+attemptSeq SEBELUM angka hemat apa pun dipercaya.
// Modul murni: event + baris usage masuk, verdict gate keluar.
// Nol tabel shadow, nol UI, nol klaim hemat di U1.
//
// Kategori per attempt:
// - joined:   event + usage dengan requestId+attemptSeq sama.
// - missing:  event tanpa usage attempt itu, TAPI request yang sama
//             punya usage attempt lain -> join key attempt terbukti
//             tidak ketemu (atau attempt gagal lalu fallback sukses).
// - orphan:   usage ber-requestId tanpa event attempt itu.
// - noUsage:  event yang request-nya sama sekali tidak punya usage
//             (request gagal / token nol). Dikeluarkan dari eligible
//             karena memang tidak ada usage yang bisa di-join, tapi
//             dibatasi cap 40% supaya kegagalan join tidak bisa
//             disembunyikan sebagai "request gagal".
//
// eligible = joined + missing + orphan (orphan ikut denominator:
// usage tanpa event = bukti join bocor). Gate valid produksi:
// eligible >= 200, joinRate >= 95%, noUsageRatio <= 40%.

export const COMPRESSION_SHADOW_GATE_DEFAULTS = Object.freeze({
  minEligible: 200,
  minJoinRate: 0.95,
  maxNoUsageRatio: 0.40,
});

function keyOf(row) {
  if (!row || typeof row.requestId !== "string" || !row.requestId) return null;
  if (!Number.isInteger(row.attemptSeq) || row.attemptSeq <= 0) return null;
  return `${row.requestId}#${row.attemptSeq}`;
}

function stratumKey(ev) {
  return `${ev.provider || "unknown"}|${ev.model || "unknown"}|${ev.format || "unknown"}`;
}

export function computeCompressionShadowGate({ events = [], usageRows = [] } = {}, opts = {}) {
  const minEligible = opts.minEligible ?? COMPRESSION_SHADOW_GATE_DEFAULTS.minEligible;
  const minJoinRate = opts.minJoinRate ?? COMPRESSION_SHADOW_GATE_DEFAULTS.minJoinRate;
  const maxNoUsageRatio = opts.maxNoUsageRatio ?? COMPRESSION_SHADOW_GATE_DEFAULTS.maxNoUsageRatio;

  const eventByKey = new Map();
  let duplicateEvents = 0;
  let keylessEvents = 0;
  for (const ev of events || []) {
    const key = keyOf(ev);
    if (!key) { keylessEvents++; continue; }
    if (eventByKey.has(key)) { duplicateEvents++; continue; }
    eventByKey.set(key, ev);
  }

  const usageByKey = new Map();
  const usageRequestIds = new Set();
  let duplicateUsageRows = 0;
  let legacyUsageRows = 0;
  for (const row of usageRows || []) {
    const key = keyOf(row);
    if (!key) { legacyUsageRows++; continue; }
    usageRequestIds.add(row.requestId);
    if (usageByKey.has(key)) { duplicateUsageRows++; continue; }
    usageByKey.set(key, row);
  }

  let joined = 0;
  let missing = 0;
  let noUsage = 0;
  let netSavedTokensEstJoined = 0;
  let baselineTokensEstJoined = 0;
  const strata = {};

  for (const [key, ev] of eventByKey) {
    const sKey = stratumKey(ev);
    if (!strata[sKey]) {
      strata[sKey] = {
        eligible: 0, joined: 0, missing: 0, noUsage: 0,
        joinRate: null, netSavedTokensEst: 0, baselineTokensEst: 0,
      };
    }
    const stratum = strata[sKey];
    if (usageByKey.has(key)) {
      joined++;
      stratum.joined++;
      stratum.eligible++;
      const net = typeof ev.netSavedTokensEst === "number" ? ev.netSavedTokensEst : 0;
      const baseline = typeof ev.baselineTokensEst === "number" ? ev.baselineTokensEst : 0;
      netSavedTokensEstJoined += net;
      baselineTokensEstJoined += baseline;
      stratum.netSavedTokensEst += net;
      stratum.baselineTokensEst += baseline;
    } else if (usageRequestIds.has(ev.requestId)) {
      missing++;
      stratum.missing++;
      stratum.eligible++;
    } else {
      noUsage++;
      stratum.noUsage++;
    }
  }

  let orphan = 0;
  for (const key of usageByKey.keys()) {
    if (!eventByKey.has(key)) orphan++;
  }

  for (const stratum of Object.values(strata)) {
    stratum.joinRate = stratum.eligible > 0 ? stratum.joined / stratum.eligible : null;
  }

  const eligible = joined + missing + orphan;
  const totalEvents = eventByKey.size;
  const joinRate = eligible > 0 ? joined / eligible : null;
  const noUsageRatio = totalEvents > 0 ? noUsage / totalEvents : 0;

  const invalidReasons = [];
  if (eligible < minEligible) invalidReasons.push("eligible_below_min");
  if (joinRate === null || joinRate < minJoinRate) invalidReasons.push("join_rate_below_95");
  if (noUsageRatio > maxNoUsageRatio) invalidReasons.push("no_usage_above_40pct");

  return {
    eligible,
    joined,
    missing,
    orphan,
    noUsage,
    joinRate,
    noUsageRatio,
    netSavedTokensEstJoined,
    baselineTokensEstJoined,
    strata,
    accounting: {
      totalEvents,
      totalUsageRows: usageByKey.size + duplicateUsageRows + legacyUsageRows,
      legacyUsageRows,
      duplicateEvents,
      duplicateUsageRows,
      keylessEvents,
    },
    valid: invalidReasons.length === 0,
    invalidReasons,
  };
}
