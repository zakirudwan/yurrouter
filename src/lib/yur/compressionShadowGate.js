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
//
// Anti-gaming (REVISE): baris yang tidak bisa di-join tidak boleh
// disembunyikan di accounting. keylessEvents / duplicateEvents /
// duplicateUsageRows / legacyUsageRows masing-masing >1% dari
// totalnya = invalid. Legacy (usage tanpa requestId, baris lama
// pra-U1) hanya ditoleransi di atas 1% bila caller menyatakan
// jendela eksplisit (opts.legacyWindowExplicit=true, mis. usage
// sudah difilter timestamp >= shadow dinyalakan) — tanpa itu,
// menyembunyikan usage sebagai legacy membuat orphan hilang.
// Opts yang melonggarkan ambang produksi (minEligible<200,
// minJoinRate<95%, cap di atas default) hanya berlaku dengan
// opts.allowTestThresholds=true eksplisit; tanpa itu di-clamp ke
// ambang produksi. Event joined dengan net/baseline non-finite
// (Infinity/NaN/negatif) atau net > baseline (hemat >100%
// mustahil) ditolak: invalid + dikeluarkan dari total.

export const COMPRESSION_SHADOW_GATE_DEFAULTS = Object.freeze({
  minEligible: 200,
  minJoinRate: 0.95,
  maxNoUsageRatio: 0.40,
  maxKeylessRatio: 0.01,
  maxDuplicateRatio: 0.01,
  maxLegacyRatio: 0.01,
});

function keyOf(row) {
  if (!row || typeof row.requestId !== "string" || !row.requestId) return null;
  if (!Number.isInteger(row.attemptSeq) || row.attemptSeq <= 0) return null;
  return `${row.requestId}#${row.attemptSeq}`;
}

function stratumKey(row) {
  return `${row?.provider || "unknown"}|${row?.model || "unknown"}|${row?.format || "unknown"}`;
}

function finiteOpt(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function computeCompressionShadowGate(input = {}, opts = {}) {
  // Input null/primitif/array/bukan-array aman: verdict invalid,
  // bukan throw (gate dipanggil dari jalur statistik).
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const events = Array.isArray(src.events) ? src.events : [];
  const usageRows = Array.isArray(src.usageRows) ? src.usageRows : [];
  const o = opts && typeof opts === "object" ? opts : {};
  const test = o.allowTestThresholds === true;
  const d = COMPRESSION_SHADOW_GATE_DEFAULTS;
  // Guard produksi: tanpa flag test eksplisit, opts hanya boleh
  // MENGETATKAN ambang, tidak melonggarkan.
  const thresholds = {
    minEligible: test
      ? finiteOpt(o.minEligible, d.minEligible)
      : Math.max(d.minEligible, finiteOpt(o.minEligible, d.minEligible)),
    minJoinRate: test
      ? finiteOpt(o.minJoinRate, d.minJoinRate)
      : Math.max(d.minJoinRate, finiteOpt(o.minJoinRate, d.minJoinRate)),
    maxNoUsageRatio: test
      ? finiteOpt(o.maxNoUsageRatio, d.maxNoUsageRatio)
      : Math.min(d.maxNoUsageRatio, finiteOpt(o.maxNoUsageRatio, d.maxNoUsageRatio)),
    maxKeylessRatio: test
      ? finiteOpt(o.maxKeylessRatio, d.maxKeylessRatio)
      : Math.min(d.maxKeylessRatio, finiteOpt(o.maxKeylessRatio, d.maxKeylessRatio)),
    maxDuplicateRatio: test
      ? finiteOpt(o.maxDuplicateRatio, d.maxDuplicateRatio)
      : Math.min(d.maxDuplicateRatio, finiteOpt(o.maxDuplicateRatio, d.maxDuplicateRatio)),
    maxLegacyRatio: test
      ? finiteOpt(o.maxLegacyRatio, d.maxLegacyRatio)
      : Math.min(d.maxLegacyRatio, finiteOpt(o.maxLegacyRatio, d.maxLegacyRatio)),
  };
  const legacyWindowExplicit = o.legacyWindowExplicit === true;

  const eventByKey = new Map();
  let duplicateEvents = 0;
  let keylessEvents = 0;
  for (const ev of events) {
    const key = keyOf(ev);
    if (!key) { keylessEvents++; continue; }
    if (eventByKey.has(key)) { duplicateEvents++; continue; }
    eventByKey.set(key, ev);
  }

  const usageByKey = new Map();
  const usageRequestIds = new Set();
  let duplicateUsageRows = 0;
  let legacyUsageRows = 0;
  for (const row of usageRows) {
    const key = keyOf(row);
    if (!key) { legacyUsageRows++; continue; }
    usageRequestIds.add(row.requestId);
    if (usageByKey.has(key)) { duplicateUsageRows++; continue; }
    usageByKey.set(key, row);
  }

  let joined = 0;
  let missing = 0;
  let noUsage = 0;
  let nonFiniteNetEvents = 0;
  let netExceedsBaselineEvents = 0;
  let netSavedTokensEstJoined = 0;
  let baselineTokensEstJoined = 0;
  const strata = {};
  const stratumFor = (row) => {
    const sKey = stratumKey(row);
    if (!strata[sKey]) {
      strata[sKey] = {
        eligible: 0, joined: 0, missing: 0, orphan: 0, noUsage: 0,
        joinRate: null, netSavedTokensEst: 0, baselineTokensEst: 0,
      };
    }
    return strata[sKey];
  };

  for (const [key, ev] of eventByKey) {
    const stratum = stratumFor(ev);
    if (usageByKey.has(key)) {
      joined++;
      stratum.joined++;
      stratum.eligible++;
      const net = ev.netSavedTokensEst;
      const baseline = ev.baselineTokensEst;
      if (typeof net !== "number" || !Number.isFinite(net)
        || typeof baseline !== "number" || !Number.isFinite(baseline)
        || baseline < 0) {
        // Ditolak dari total: satu Infinity/NaN tidak boleh
        // meracuni (atau menggelembungkan) angka gate.
        nonFiniteNetEvents++;
        continue;
      }
      if (net > baseline) {
        // Hemat >100% mustahil (final token negatif): event rusak/
        // gaming, ditolak dari total + invalid. net == baseline dan
        // net negatif (overhead) tetap sah.
        netExceedsBaselineEvents++;
        continue;
      }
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
  for (const [key, row] of usageByKey) {
    if (eventByKey.has(key)) continue;
    orphan++;
    // Orphan masuk strata dari baris usage-nya sendiri (provider/
    // model/format usage; format tidak ada di usageHistory ->
    // "unknown"), supaya kebocoran per provider/model terlihat.
    const stratum = stratumFor(row);
    stratum.orphan++;
    stratum.eligible++;
  }

  for (const stratum of Object.values(strata)) {
    stratum.joinRate = stratum.eligible > 0 ? stratum.joined / stratum.eligible : null;
  }

  const eligible = joined + missing + orphan;
  const totalEvents = eventByKey.size;
  const totalUsageRows = usageByKey.size + duplicateUsageRows + legacyUsageRows;
  const joinRate = eligible > 0 ? joined / eligible : null;
  const noUsageRatio = totalEvents > 0 ? noUsage / totalEvents : 0;
  const keylessRatio = keylessEvents / Math.max(1, totalEvents + duplicateEvents + keylessEvents);
  const duplicateEventRatio = duplicateEvents / Math.max(1, totalEvents + duplicateEvents + keylessEvents);
  const duplicateUsageRatio = duplicateUsageRows / Math.max(1, totalUsageRows);
  const legacyRatio = legacyUsageRows / Math.max(1, totalUsageRows);

  const invalidReasons = [];
  if (eligible < thresholds.minEligible) invalidReasons.push("eligible_below_min");
  if (joinRate === null || joinRate < thresholds.minJoinRate) invalidReasons.push("join_rate_below_95");
  if (noUsageRatio > thresholds.maxNoUsageRatio) invalidReasons.push("no_usage_above_40pct");
  if (keylessRatio > thresholds.maxKeylessRatio) invalidReasons.push("keyless_events_above_1pct");
  if (duplicateEventRatio > thresholds.maxDuplicateRatio) invalidReasons.push("duplicate_events_above_1pct");
  if (duplicateUsageRatio > thresholds.maxDuplicateRatio) invalidReasons.push("duplicate_usage_above_1pct");
  if (!legacyWindowExplicit && legacyRatio > thresholds.maxLegacyRatio) {
    invalidReasons.push("legacy_usage_above_1pct");
  }
  if (nonFiniteNetEvents > 0) invalidReasons.push("non_finite_net");
  if (netExceedsBaselineEvents > 0) invalidReasons.push("net_exceeds_baseline");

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
    thresholds,
    accounting: {
      totalEvents,
      totalUsageRows,
      legacyUsageRows,
      duplicateEvents,
      duplicateUsageRows,
      keylessEvents,
      nonFiniteNetEvents,
      netExceedsBaselineEvents,
      keylessRatio,
      duplicateEventRatio,
      duplicateUsageRatio,
      legacyRatio,
      legacyWindowExplicit,
    },
    valid: invalidReasons.length === 0,
    invalidReasons,
  };
}
