//! Batch API #59: GET /api/yur/free-rankings read-only
//! (docs/rust-batch59-free-rankings.md).
//!
//! Cermin persis:
//! - `src/app/api/yur/free-rankings/route.js` (GET): `range =
//!   HEALTH_RANGES[params.get("range")] ? params.get("range") : "24h"`,
//!   lalu `getFreeRankings({ range })`;
//! - `src/lib/yur/freeRankings.js` (`normalizeFreeRankingKey`,
//!   `normalizePoolKey`, `round`, `getFreeRankings`, `buildFreeRankings`);
//! - `src/lib/yur/freeScore.js` (`WEIGHTS`, `PRIOR`, `CONFIDENCE_K`,
//!   `MIN_SAMPLES`, `INSUFFICIENT_LABEL`, `WILSON_Z`, `LATENCY_REF_MS`,
//!   `LATENCY_MAX_MS`, `LATENCY_BUCKETS`, `mapAuthenticityVerdict`,
//!   `estimateP95FromBuckets`, `aggregateDecayedRollupRows`,
//!   `scoreFreeModel`);
//! - `src/lib/yur/native.js` fallback JS (`wilsonLowerBoundFallback`,
//!   `latencyScoreFallback`, `timeDecayWeightFallback`,
//!   `combineFreeScoreFallback`, `estimateP95Fallback`);
//! - `src/lib/yur/strategies.js` (`quotaSummary`: hanya `remainingFrac`
//!   dan `exhausted` yang dibaca freeRankings);
//! - `src/lib/yur/quotaPool.js` (`getPoolReservedMap`);
//! - `src/lib/yur/freeNoAuth.js` (`deactivatedProviderIds`,
//!   `listFreeNoAuthLlmProviders` lewat `catalog.rs`);
//! - `src/lib/db/repos/yurRepo.js` (`listHealthRollup`,
//!   `listMaskingStatus`), `freePoolRepo.js` (`listFreeCatalogEntries`,
//!   `listFreeQuotaStates`), `connectionsRepo.js`
//!   (`getProviderConnections` — hanya `provider` + `isActive` yang
//!   dipakai freeNoAuth).
//!
//! Hanya GET read-only, tanpa jaringan dan tanpa menulis file. Nilai
//! yang tidak bisa dicerminkan persis (BLOB, integer di luar safe JS,
//! REAL non-finite, TEXT non-UTF8, angka non-numerik di kolom numerik,
//! karakter kunci di luar ASCII printable yang sort-nya bergantung ICU,
//! kunci warisan Object.prototype) -> None = fallback Node utuh.

use serde_json::{json, Map, Value};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use crate::api::{js_ordered_mut, js_truthy};
use crate::batch54::normalize_number;
use crate::catalog;
use crate::health::js_round;
use crate::models_mut::js_trim;
use crate::routing_config::json_js_stringify_safe;
use crate::usage::{iso_z_ms, js_number, INHERITED_KEYS};

/// `WEIGHTS` freeScore.js, urutan s,l,a,q,c.
pub const WEIGHTS: [f64; 5] = [0.35, 0.2, 0.2, 0.15, 0.1];
pub const PRIOR: f64 = 0.5;
pub const CONFIDENCE_K: f64 = 10.0;
pub const MIN_SAMPLES: f64 = 20.0;
pub const INSUFFICIENT_LABEL: &str = "data belum cukup";
pub const WILSON_Z: f64 = 1.96;
pub const LATENCY_REF_MS: f64 = 500.0;
pub const LATENCY_MAX_MS: f64 = 20000.0;
const HALF_LIFE_MS: f64 = 12.0 * 3600.0 * 1000.0;
const HOUR_MS: f64 = 3_600_000.0;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Kolom histogram bucket latensi, urutan `LATENCY_BUCKETS` freeScore.js.
pub const LATENCY_COLS: [&str; 6] = [
    "latLt500",
    "latLt1000",
    "latLt2000",
    "latLt5000",
    "latLt15000",
    "latGte15000",
];
/// Batas atas tiap bucket (ms); bucket terakhir terbuka = 15000.
const BUCKET_MAX: [f64; 6] = [500.0, 1000.0, 2000.0, 5000.0, 15000.0, 15000.0];

/// Rank primer `localeCompare` ICU untuk locale root/en-US, terverifikasi
/// untuk seluruh ASCII printable 0x20..=0x7E. Urutan `String.prototype.
/// localeCompare` di JS bergantung locale runtime: selain en-US-equivalent,
/// beberapa locale (mis. tr, lt, az, da, th) berurutan berbeda. Karena itu
/// `locale_is_en_us_compatible()` (dipanggil di main.rs sebelum handler)
/// memaksa fallback Node bila locale efektif bukan en-US/C/POSIX/unset.
/// Indeks = byte - 0x20, huruf besar memakai rank huruf kecil. Di luar ASCII
/// printable -> fallback Node.
const LOCALE_RANKS: [u8; 95] = [
    0, 6, 10, 22, 32, 23, 21, 9, 11, 12, 18, 26, 3, 2, 8, 19, 33, 34, 35, 36, 37, 38, 39, 40, 41,
    42, 5, 4, 27, 28, 29, 7, 17, 44, 46, 48, 50, 52, 54, 56, 58, 60, 62, 64, 66, 68, 70, 72, 74,
    76, 78, 80, 82, 84, 86, 88, 90, 92, 94, 13, 20, 14, 25, 1, 24, 44, 46, 48, 50, 52, 54, 56, 58,
    60, 62, 64, 66, 68, 70, 72, 74, 76, 78, 80, 82, 84, 86, 88, 90, 92, 94, 15, 30, 16, 31,
];

/// Peta berurutan seperti Map JS: urutan sisip pertama tetap,
/// penimpaan nilai tidak mengubah posisi.
struct OrderedMap<T> {
    order: Vec<String>,
    index: HashMap<String, usize>,
    values: Vec<T>,
}

impl<T> OrderedMap<T> {
    fn new() -> Self {
        Self {
            order: Vec::new(),
            index: HashMap::new(),
            values: Vec::new(),
        }
    }

    fn insert(&mut self, key: String, value: T) {
        match self.index.get(&key) {
            Some(&i) => self.values[i] = value,
            None => {
                self.index.insert(key.clone(), self.order.len());
                self.order.push(key);
                self.values.push(value);
            }
        }
    }

    fn get(&self, key: &str) -> Option<&T> {
        self.index.get(key).map(|&i| &self.values[i])
    }

    fn get_mut(&mut self, key: &str) -> Option<&mut T> {
        let idx = *self.index.get(key)?;
        self.values.get_mut(idx)
    }

    fn keys(&self) -> &[String] {
        &self.order
    }
}

/// `String.prototype.localeCompare` di Node memakai locale default ICU yang
/// diturunkan dari env: LC_ALL (bila ada, termasuk string kosong), lalu
/// LC_MESSAGES, lalu LANG; bila semuanya tidak ada -> `und` (tabel root
/// sama dengan en-US untuk ASCII printable). Tabel `LOCALE_RANKS` hanya
/// sah untuk nilai locale en-US-equivalent / C / POSIX / kosong.
pub fn locale_value_is_en_us_compatible(value: &str) -> bool {
    if value.is_empty() {
        return true;
    }
    let lower = value.to_ascii_lowercase();
    if lower == "c" || lower == "posix" || lower.starts_with("c.") {
        return true;
    }
    if lower.contains('@') {
        return false;
    }
    let base = lower.split('.').next().unwrap_or("");
    base == "en" || base.starts_with("en_") || base.starts_with("en-")
}

/// Cek locale efektif dari tiga env var seperti ICU/Node. Nilai non-UTF8
/// dianggap tidak bisa dipastikan -> fallback Node.
pub fn locale_is_en_us_compatible_from(
    lc_all: Option<&std::ffi::OsStr>,
    lc_messages: Option<&std::ffi::OsStr>,
    lang: Option<&std::ffi::OsStr>,
) -> bool {
    let raw = lc_all.or(lc_messages).or(lang);
    match raw {
        None => true,
        Some(v) => match v.to_str() {
            Some(s) => locale_value_is_en_us_compatible(s),
            None => false,
        },
    }
}

/// Locale runtime proses saat ini (env proses sidecar).
pub fn locale_is_en_us_compatible() -> bool {
    let lc_all = std::env::var_os("LC_ALL");
    let lc_messages = std::env::var_os("LC_MESSAGES");
    let lang = std::env::var_os("LANG");
    locale_is_en_us_compatible_from(lc_all.as_deref(), lc_messages.as_deref(), lang.as_deref())
}

fn locale_rank(b: u8) -> Option<u8> {
    if !(0x20..=0x7e).contains(&b) {
        return None;
    }
    let lower = if b.is_ascii_uppercase() { b + 32 } else { b };
    Some(LOCALE_RANKS[(lower - 0x20) as usize])
}

/// `a.localeCompare(b)` untuk ASCII printable: bandingkan rank primer
/// per karakter (case-insensitive), lalu panjang (lebih pendek dulu),
/// lalu huruf kecil sebelum huruf besar, lalu code point.
/// None = ada karakter di luar ASCII printable -> fallback Node.
pub fn locale_compare(a: &str, b: &str) -> Option<Ordering> {
    if !key_sortable(a) || !key_sortable(b) {
        return None;
    }
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let n = ab.len().min(bb.len());
    for i in 0..n {
        let ra = locale_rank(ab[i])?;
        let rb = locale_rank(bb[i])?;
        if ra != rb {
            return Some(ra.cmp(&rb));
        }
    }
    if ab.len() != bb.len() {
        return Some(ab.len().cmp(&bb.len()));
    }
    for i in 0..n {
        if ab[i] != bb[i] {
            let la = !ab[i].is_ascii_uppercase();
            let lb = !bb[i].is_ascii_uppercase();
            if la != lb {
                return Some(if la {
                    Ordering::Less
                } else {
                    Ordering::Greater
                });
            }
            return Some(ab[i].cmp(&bb[i]));
        }
    }
    Some(Ordering::Equal)
}

fn key_sortable(key: &str) -> bool {
    key.bytes().all(|b| (0x20..=0x7e).contains(&b))
}

/// `String(v)` untuk scalar SQLite (None = non-scalar / tidak bisa
/// dicerminkan).
fn js_string_of(v: &Value) -> Option<String> {
    match v {
        Value::Null => Some("null".to_string()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        Value::Number(n) => Some(js_number(n.as_f64()?)),
        Value::String(s) => Some(s.clone()),
        _ => None,
    }
}

/// `String(v ?? "")`.
fn string_or_empty(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => Some(String::new()),
        Some(other) => js_string_of(other),
    }
}

/// `canonicalProviderId(String(provider ?? "").trim()) || ""`.
pub fn canonical_provider(provider: Option<&Value>) -> Option<String> {
    let raw = string_or_empty(provider)?;
    let trimmed = js_trim(&raw);
    Some(catalog::canonical_provider_id(trimmed))
}

/// `normalizeFreeRankingKey(provider, model)`.
pub fn normalize_free_ranking_key(
    provider: Option<&Value>,
    model: Option<&Value>,
) -> Option<String> {
    let p = canonical_provider(provider)?;
    let m_raw = string_or_empty(model)?;
    Some(format!("{}/{}", p, js_trim(&m_raw)))
}

fn normalize_key_str(provider: &str, model: &str) -> String {
    let p = catalog::canonical_provider_id(js_trim(provider));
    format!("{}/{}", p, js_trim(model))
}

/// `normalizePoolKey(poolKey)`.
pub fn normalize_pool_key(pool_key: Option<&Value>) -> Option<String> {
    let s = string_or_empty(pool_key)?;
    match s.find('/') {
        None => Some(js_trim(&s).to_string()),
        Some(slash) => Some(normalize_key_str(&s[..slash], &s[slash + 1..])),
    }
}

/// Bilangan JS dari nilai SQLite untuk `Number(x)` (None = bukan angka
/// berhingga). Untuk bucketHour: non-finite -> umur 0.
fn number_coerce(v: Option<&Value>) -> Option<f64> {
    match v {
        None => None,
        Some(Value::Null) => Some(0.0),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(Value::String(s)) => crate::pxpipe::js_number(s).filter(|f| f.is_finite()),
        Some(_) => None,
    }
}

/// `Number(v || 0)` untuk kolom numerik rollup; None = bentuk tak
/// tercerminkan -> fallback Node.
fn number_or_zero(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => Some(0.0),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(Value::String(s)) => {
            if s.is_empty() {
                Some(0.0)
            } else {
                crate::pxpipe::js_number(s).filter(|f| f.is_finite())
            }
        }
        Some(_) => None,
    }
}

/// `x ?? 0` untuk kolom freeQuota: null/absen -> None (0),
/// number -> Some(n), tipe lain -> fallback.
fn strict_opt_number(v: Option<&Value>) -> Option<Option<f64>> {
    match v {
        None | Some(Value::Null) => Some(None),
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()).map(Some),
        Some(_) => None,
    }
}

/// Nilai scalar JSON sesuai JSON.stringify (angka bulat -> integer,
/// -0 -> 0). None = bentuk non-scalar.
fn normalized_scalar(v: &Value) -> Option<Value> {
    match v {
        Value::Null | Value::String(_) | Value::Bool(_) => Some(v.clone()),
        Value::Number(n) => normalize_number(n),
        _ => None,
    }
}

/// JSON.stringify(number): non-finite -> null, bulat -> integer.
fn js_json_number(f: f64) -> Value {
    if !f.is_finite() {
        return Value::Null;
    }
    if f == 0.0 {
        return json!(0);
    }
    if f.fract() == 0.0 && f.abs() <= MAX_SAFE_INTEGER {
        return json!(f as i64);
    }
    serde_json::Number::from_f64(f)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// `round(v, digits)` freeRankings.js: non-finite/null -> null.
fn round_value(v: Option<f64>, digits: i32) -> Option<f64> {
    let v = v?;
    if !v.is_finite() {
        return None;
    }
    let factor = 10f64.powi(digits);
    let out = js_round(v * factor) / factor;
    if !out.is_finite() {
        return None;
    }
    Some(if out == 0.0 { 0.0 } else { out })
}

/// `timeDecayWeight(ageMs)` freeScore.js/native.js.
pub fn time_decay_weight(age_ms: f64) -> f64 {
    if !age_ms.is_finite() || age_ms <= 0.0 {
        return 1.0;
    }
    0.5f64.powf(age_ms / HALF_LIFE_MS)
}

/// `wilsonLowerBound` fallback native.js.
pub fn wilson_lower_bound(successes: f64, total: f64, z: f64) -> Option<f64> {
    let n = total;
    let k = successes;
    if !n.is_finite() || !k.is_finite() || n <= 0.0 {
        return None;
    }
    let p = (k / n).clamp(0.0, 1.0);
    let z2 = z * z;
    let denom = 1.0 + z2 / n;
    let centre = p + z2 / (2.0 * n);
    let margin = z * (((p * (1.0 - p) + z2 / (4.0 * n)) / n).sqrt());
    Some(((centre - margin) / denom).clamp(0.0, 1.0))
}

/// `latencyScore` fallback native.js.
pub fn latency_score(p95_ms: Option<f64>) -> Option<f64> {
    let p95 = p95_ms?;
    if !p95.is_finite() || p95 <= 0.0 {
        return None;
    }
    let raw = 1.0 - (p95 / LATENCY_REF_MS).ln() / (LATENCY_MAX_MS / LATENCY_REF_MS).ln();
    Some(raw.clamp(0.0, 1.0))
}

/// `mapAuthenticityVerdict(verdict)`: (Some(q) atau None untuk palsu,
/// gated).
pub fn map_authenticity_verdict(verdict: Option<&Value>) -> Option<(Option<f64>, bool)> {
    let key = if js_truthy(verdict) {
        js_string_of(verdict?)?
    } else {
        String::new()
    };
    Some(match key.as_str() {
        "asli" => (Some(1.0), false),
        "lolos-ringan" => (Some(0.75), false),
        "curiga" => (Some(0.5), false),
        "palsu" => (None, true),
        _ => (Some(0.5), false),
    })
}

/// `estimateP95FromBuckets` fallback native.js (pecahan hasil
/// peluruhan).
pub fn estimate_p95_from_buckets(buckets: &[f64; 6], latency_count: f64) -> Option<f64> {
    if !latency_count.is_finite() || latency_count <= 0.0 {
        return None;
    }
    let target = (0.95 * latency_count).ceil();
    let mut cumulative = 0.0;
    for (i, max) in BUCKET_MAX.iter().enumerate() {
        cumulative += buckets[i];
        if cumulative >= target {
            return Some(*max);
        }
    }
    None
}

struct Agg {
    requests: f64,
    successes: f64,
    failures: f64,
    success_rate: Option<f64>,
    p95_latency_ms: Option<f64>,
}

/// `aggregateDecayedRollupRows(rows, nowMs)` freeScore.js. Hanya field
/// yang dipakai freeRankings yang disimpan.
fn aggregate_decayed_rollup_rows(rows: &[&Value], now_ms: f64) -> Option<Agg> {
    let mut requests = 0.0;
    let mut successes = 0.0;
    let mut failures = 0.0;
    let mut latency_count = 0.0;
    let mut buckets = [0.0f64; 6];
    for r in rows {
        // `if (r?.source === "chaos") continue;`
        if r.get("source").and_then(Value::as_str) == Some("chaos") {
            continue;
        }
        let bucket_hour = number_coerce(r.get("bucketHour"));
        let age_ms = match bucket_hour {
            Some(bh) => now_ms - bh * HOUR_MS,
            None => 0.0,
        };
        let w = time_decay_weight(age_ms);
        requests += number_or_zero(r.get("requests"))? * w;
        successes += number_or_zero(r.get("successes"))? * w;
        failures += number_or_zero(r.get("failures"))? * w;
        latency_count += number_or_zero(r.get("latencyCount"))? * w;
        for (i, col) in LATENCY_COLS.iter().enumerate() {
            buckets[i] += number_or_zero(r.get(*col))? * w;
        }
    }
    if !requests.is_finite()
        || !successes.is_finite()
        || !failures.is_finite()
        || !latency_count.is_finite()
    {
        return None;
    }
    let success_rate = if requests > 0.0 {
        Some(successes / requests)
    } else {
        None
    };
    if let Some(sr) = success_rate {
        if !sr.is_finite() {
            return None;
        }
    }
    Some(Agg {
        requests,
        successes,
        failures,
        success_rate,
        p95_latency_ms: estimate_p95_from_buckets(&buckets, latency_count),
    })
}

struct Scored {
    score: Option<f64>,
    confidence: f64,
    ranked: bool,
    gated: bool,
    n: f64,
    breakdown: [Option<f64>; 5],
    weights: [f64; 5],
}

/// `combineFreeScoreFallback` native.js.
fn combine_free_score(components: [Option<f64>; 5], n: f64, gated: bool) -> Option<Scored> {
    let mut weights = [0.0f64; 5];
    let mut w_sum = 0.0;
    for i in 0..5 {
        weights[i] = if components[i].is_none() {
            0.0
        } else {
            WEIGHTS[i]
        };
        w_sum += weights[i];
    }
    if w_sum > 0.0 {
        for w in weights.iter_mut() {
            *w /= w_sum;
        }
    }
    let raw = if w_sum > 0.0 {
        let mut acc = 0.0;
        for i in 0..5 {
            acc += weights[i] * components[i].unwrap_or(0.0);
        }
        Some(acc)
    } else {
        None
    };
    if let Some(r) = raw {
        if !r.is_finite() {
            return None;
        }
    }
    let confidence = n / (n + CONFIDENCE_K);
    if !confidence.is_finite() {
        return None;
    }
    let score = if gated || raw.is_none() {
        None
    } else {
        let raw = raw?;
        let score = 100.0 * (confidence * raw + (1.0 - confidence) * PRIOR);
        if !score.is_finite() {
            return None;
        }
        Some(score)
    };
    let ranked = !gated && raw.is_some() && n >= MIN_SAMPLES;
    if weights.iter().any(|w| !w.is_finite()) {
        return None;
    }
    Some(Scored {
        score,
        confidence,
        ranked,
        gated,
        n,
        breakdown: components,
        weights,
    })
}

/// `scoreFreeModel` freeScore.js.
#[allow(clippy::too_many_arguments)]
fn score_free_model(
    successes: f64,
    failures: f64,
    p95_latency_ms: Option<f64>,
    probes_ok: f64,
    probes_total: f64,
    authenticity_verdict: Option<&Value>,
    quota_headroom: Option<f64>,
) -> Option<Scored> {
    let n = successes + failures;
    if !n.is_finite() {
        return None;
    }
    let s = wilson_lower_bound(successes, n, WILSON_Z);
    let l = latency_score(p95_latency_ms);
    let a = wilson_lower_bound(probes_ok, probes_total, WILSON_Z);
    let (q, gated) = map_authenticity_verdict(authenticity_verdict)?;
    let c = match quota_headroom {
        Some(v) if v.is_finite() => Some(v.clamp(0.0, 1.0)),
        _ => None,
    };
    combine_free_score([s, l, a, q, c], n, gated)
}

struct Quota {
    remaining_frac: Option<f64>,
    exhausted: bool,
}

/// Bagian `quotaSummary` strategies.js yang dibaca freeRankings:
/// `remainingFrac` dan `exhausted`.
fn quota_summary(
    states: &[&Value],
    entry: Option<&Value>,
    reserved_tokens: f64,
    now_ms: f64,
) -> Option<Quota> {
    let mut fracs: Vec<f64> = Vec::new();
    for (metric, counts_reserved) in [("rpm", false), ("rpd", false), ("tpm", true), ("tpd", true)]
    {
        let limit_key = format!("{metric}Limit");
        let limit = match entry.and_then(|e| e.get(&limit_key)) {
            Some(Value::Number(n)) => n.as_f64(),
            _ => None,
        };
        let Some(limit) = limit else { continue };
        if limit.is_nan() || limit <= 0.0 {
            continue;
        }
        let used_key = format!("{metric}Used");
        let mut used = 0.0;
        for state in states {
            let v = strict_opt_number(state.get(&used_key))?;
            used += v.unwrap_or(0.0);
        }
        let extra = if counts_reserved {
            reserved_tokens
        } else {
            0.0
        };
        let frac = (limit - used - extra) / limit;
        if !frac.is_finite() {
            return None;
        }
        // `Math.max(0, frac)`
        fracs.push(if frac.is_nan() { frac } else { frac.max(0.0) });
    }
    let mut exhausted = false;
    for state in states {
        let until = strict_opt_number(state.get("exhaustedUntil"))?;
        if let Some(until) = until {
            if until != 0.0 && until > now_ms {
                exhausted = true;
            }
        }
    }
    let remaining_frac = if fracs.is_empty() {
        None
    } else {
        let mut min = fracs[0];
        for f in &fracs[1..] {
            if *f < min {
                min = *f;
            }
        }
        if !min.is_finite() {
            return None;
        }
        Some(min)
    };
    Some(Quota {
        remaining_frac,
        exhausted,
    })
}

/// Severity verdict masking untuk dedup baris alias+kanonik.
/// None = kunci warisan Object.prototype / non-scalar -> fallback Node.
fn verdict_severity(v: Option<&Value>) -> Option<i32> {
    let key = match v {
        None | Some(Value::Null) => "null".to_string(),
        Some(other) => js_string_of(other)?,
    };
    if INHERITED_KEYS.contains(&key.as_str()) {
        return None;
    }
    Some(match key.as_str() {
        "palsu" => 4,
        "curiga" => 3,
        "lolos-ringan" => 2,
        "asli" => 1,
        "belum-terverifikasi" => 0,
        _ => -1,
    })
}

struct MaskingEntry<'a> {
    row: &'a Value,
    severity: i32,
}

/// `deactivatedProviderIds(allConnections)` freeNoAuth.js: provider
/// dengan total koneksi > 0 dan aktif = 0. Hanya provider string yang
/// bisa cocok dengan `entry.id` (string) di `Set.has`.
fn deactivated_provider_ids(connections: &[Value]) -> HashSet<String> {
    let mut stats: HashMap<String, (u64, u64)> = HashMap::new();
    for c in connections {
        let provider = c.get("provider");
        if !js_truthy(provider) {
            continue;
        }
        let Some(provider) = provider.and_then(Value::as_str) else {
            continue;
        };
        // rowToConn: `isActive: row.isActive === 1 || row.isActive === true`.
        let active = matches!(c.get("isActive"), Some(Value::Number(n)) if n.as_f64() == Some(1.0))
            || matches!(c.get("isActive"), Some(Value::Bool(true)));
        let entry = stats.entry(provider.to_string()).or_insert((0, 0));
        entry.0 += 1;
        if active {
            entry.1 += 1;
        }
    }
    stats
        .into_iter()
        .filter(|(_, (total, active))| *total > 0 && *active == 0)
        .map(|(provider, _)| provider)
        .collect()
}

pub struct RankingsInput<'a> {
    pub rows: &'a [Value],
    pub catalog_rows: &'a [Value],
    pub masking_rows: &'a [Value],
    pub quota_states: &'a [Value],
    pub reserved_rows: &'a [Value],
    pub connections: &'a [Value],
    pub range: &'a str,
    pub now_ms: i64,
}

struct BuiltItem {
    key: String,
    ranked: bool,
    score: Option<f64>,
    n: Option<f64>,
    map: Map<String, Value>,
}

fn compare_rankings(a: &BuiltItem, b: &BuiltItem) -> Ordering {
    if a.ranked != b.ranked {
        return if a.ranked {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    if a.ranked {
        let d = b.score.unwrap_or(-1.0) - a.score.unwrap_or(-1.0);
        if d != 0.0 {
            return if d < 0.0 {
                Ordering::Less
            } else {
                Ordering::Greater
            };
        }
        return locale_compare(&a.key, &b.key).unwrap_or(Ordering::Equal);
    }
    let d = b.n.unwrap_or(0.0) - a.n.unwrap_or(0.0);
    if d != 0.0 {
        return if d < 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    let d = b.score.unwrap_or(-1.0) - a.score.unwrap_or(-1.0);
    if d != 0.0 {
        return if d < 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        };
    }
    locale_compare(&a.key, &b.key).unwrap_or(Ordering::Equal)
}

fn split_key(key: &str) -> (&str, &str) {
    match key.split_once('/') {
        Some((provider, model)) => (provider, model),
        None => (key, ""),
    }
}

/// `getFreeRankings` + `buildFreeRankings` endpoint GET
/// /api/yur/free-rankings. None = tidak bisa dicerminkan -> fallback
/// Node utuh.
pub fn free_rankings_response(input: &RankingsInput<'_>) -> Option<Value> {
    free_rankings_inner(input)
}

fn free_rankings_inner<'a>(input: &'a RankingsInput<'a>) -> Option<Value> {
    let now_ms = input.now_ms as f64;
    let now_ms_i64 = input.now_ms;

    // reservedByKey: Map poolKey -> Σ reserved (normalizePoolKey).
    let mut reserved_by_key: HashMap<String, f64> = HashMap::new();
    for row in input.reserved_rows {
        let key = normalize_pool_key(row.get("poolKey"))?;
        let reserved = strict_opt_number(row.get("reserved"))??;
        let next = reserved_by_key.get(&key).copied().unwrap_or(0.0) + reserved;
        if !next.is_finite() {
            return None;
        }
        reserved_by_key.insert(key, next);
    }

    // catalogByKey: hanya status === "active"; kunci sama -> nilai
    // terakhir menang, posisi kunci pertama tetap.
    let mut catalog_by_key: OrderedMap<&'a Value> = OrderedMap::new();
    for row in input.catalog_rows {
        if row.get("status").and_then(Value::as_str) != Some("active") {
            continue;
        }
        let key = normalize_free_ranking_key(row.get("provider"), row.get("modelId"))?;
        catalog_by_key.insert(key, row);
    }

    // maskingByKey: severity tertinggi menang; posisi kunci pertama.
    let mut masking_by_key: OrderedMap<MaskingEntry<'a>> = OrderedMap::new();
    for row in input.masking_rows {
        let key = normalize_free_ranking_key(row.get("provider"), row.get("model"))?;
        let severity = verdict_severity(row.get("verdict"))?;
        let replace = match masking_by_key.get(&key) {
            None => true,
            Some(prev) => severity > prev.severity,
        };
        if replace {
            masking_by_key.insert(key, MaskingEntry { row, severity });
        }
    }

    // quotaStatesByKey: baris freeQuota per kunci ternormalisasi.
    let mut quota_states_by_key: OrderedMap<Vec<&'a Value>> = OrderedMap::new();
    for row in input.quota_states {
        let key = normalize_free_ranking_key(row.get("provider"), row.get("modelId"))?;
        if let Some(list) = quota_states_by_key.get_mut(&key) {
            list.push(row);
        } else {
            quota_states_by_key.insert(key, vec![row]);
        }
    }

    // rowsByKey: buang source === "chaos".
    let mut rows_by_key: OrderedMap<Vec<&'a Value>> = OrderedMap::new();
    for row in input.rows {
        if row.get("source").and_then(Value::as_str) == Some("chaos") {
            continue;
        }
        let key = normalize_free_ranking_key(row.get("provider"), row.get("model"))?;
        if let Some(list) = rows_by_key.get_mut(&key) {
            list.push(row);
        } else {
            rows_by_key.insert(key, vec![row]);
        }
    }

    // freeProviders: Set id/alias kanonik dari katalog yang isFree.
    let free_providers: HashSet<&str> = catalog::free_provider_ids()?
        .iter()
        .map(|s| s.as_str())
        .collect();

    // Provider free no-auth LLM (deactivated dari semua koneksi).
    // Urutan registry dipertahankan; displayName per kunci: yang
    // pertama menang (Map noAuthByKey di JS).
    let deactivated = deactivated_provider_ids(input.connections);
    let no_auth_providers = catalog::free_no_auth_llm_providers(&deactivated)?;
    let mut no_auth_keys: Vec<String> = Vec::new();
    let mut no_auth_display: HashMap<String, Value> = HashMap::new();
    for provider in &no_auth_providers {
        for model in &provider.models {
            if provider.id.is_empty() || model.id.is_empty() {
                continue;
            }
            let key = normalize_key_str(&provider.id, &model.id);
            if !no_auth_display.contains_key(&key) {
                no_auth_display.insert(key.clone(), model.display_name.clone());
                no_auth_keys.push(key);
            }
        }
    }

    // Universe keys: katalog aktif ∪ model berdata yang providernya
    // gratis ∪ model statis provider free no-auth.
    let mut keys: Vec<String> = Vec::new();
    let mut key_set: HashSet<String> = HashSet::new();
    for key in catalog_by_key.keys() {
        if key_set.insert(key.clone()) {
            keys.push(key.clone());
        }
    }
    for key in rows_by_key.keys() {
        let (provider, _) = split_key(key);
        if free_providers.contains(provider) && key_set.insert(key.clone()) {
            keys.push(key.clone());
        }
    }
    for key in &no_auth_keys {
        if key_set.insert(key.clone()) {
            keys.push(key.clone());
        }
    }

    let mut rankings: Vec<BuiltItem> = Vec::new();
    let mut excluded: Vec<BuiltItem> = Vec::new();

    for key in &keys {
        let (provider, model) = split_key(key);
        let model_rows: Vec<&Value> = rows_by_key.get(key).cloned().unwrap_or_default();
        let probe_rows: Vec<&Value> = model_rows
            .iter()
            .copied()
            .filter(|r| r.get("source").and_then(Value::as_str) == Some("probe"))
            .collect();
        let traffic_rows: Vec<&Value> = model_rows
            .iter()
            .copied()
            .filter(|r| r.get("source").and_then(Value::as_str) == Some("traffic"))
            .collect();

        let agg = aggregate_decayed_rollup_rows(&model_rows, now_ms)?;
        let probe_agg = aggregate_decayed_rollup_rows(&probe_rows, now_ms)?;
        let traffic_agg = aggregate_decayed_rollup_rows(&traffic_rows, now_ms)?;

        let entry: Option<&'a Value> = catalog_by_key.get(key).copied();
        let states: &[&Value] = quota_states_by_key
            .get(key)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let quota = if states.is_empty() {
            None
        } else {
            let reserved = reserved_by_key.get(key).copied().unwrap_or(0.0);
            Some(quota_summary(states, entry, reserved, now_ms)?)
        };
        let quota_headroom = quota.as_ref().and_then(|q| q.remaining_frac);

        let verdict_raw: Value = masking_by_key
            .get(key)
            .and_then(|m| m.row.get("verdict"))
            .cloned()
            .unwrap_or(Value::Null);
        let verdict_arg = if verdict_raw.is_null() {
            None
        } else {
            Some(&verdict_raw)
        };
        let scored = score_free_model(
            traffic_agg.successes,
            traffic_agg.failures,
            agg.p95_latency_ms,
            probe_agg.successes,
            probe_agg.requests,
            verdict_arg,
            quota_headroom,
        )?;

        let display_name = if let Some(v) = entry
            .and_then(|e| e.get("displayName"))
            .filter(|v| js_truthy(Some(v)))
        {
            normalized_scalar(v)?
        } else if let Some(v) = no_auth_display.get(key).filter(|v| js_truthy(Some(v))) {
            normalized_scalar(v)?
        } else {
            Value::Null
        };
        let catalog_status = match entry.and_then(|e| e.get("status")) {
            Some(v) if js_truthy(Some(v)) => normalized_scalar(v)?,
            _ => Value::Null,
        };
        let verdict_out = if verdict_raw.is_null() {
            Value::Null
        } else {
            normalized_scalar(&verdict_raw)?
        };

        let mut map = Map::new();
        map.insert("provider".into(), Value::String(provider.to_string()));
        map.insert("model".into(), Value::String(model.to_string()));
        map.insert("displayName".into(), display_name);
        map.insert("inCatalog".into(), Value::Bool(entry.is_some()));
        map.insert("catalogStatus".into(), catalog_status);
        map.insert(
            "score".into(),
            round_value(scored.score, 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "confidence".into(),
            round_value(Some(scored.confidence), 3)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert("ranked".into(), Value::Bool(scored.ranked));
        map.insert("rank".into(), Value::Null);
        map.insert(
            "label".into(),
            if scored.ranked {
                Value::Null
            } else {
                Value::String(INSUFFICIENT_LABEL.to_string())
            },
        );
        map.insert(
            "n".into(),
            round_value(Some(scored.n), 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "requests".into(),
            round_value(Some(agg.requests), 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "successes".into(),
            round_value(Some(agg.successes), 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "failures".into(),
            round_value(Some(agg.failures), 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "successRate".into(),
            round_value(agg.success_rate, 3)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "p95LatencyMs".into(),
            agg.p95_latency_ms
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "probesOk".into(),
            round_value(Some(probe_agg.successes), 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "probesTotal".into(),
            round_value(Some(probe_agg.requests), 1)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert("authenticityVerdict".into(), verdict_out);
        map.insert(
            "quotaHeadroom".into(),
            round_value(quota_headroom, 3)
                .map(js_json_number)
                .unwrap_or(Value::Null),
        );
        map.insert(
            "quotaExhausted".into(),
            match &quota {
                Some(q) => Value::Bool(q.exhausted),
                None => Value::Null,
            },
        );
        let mut breakdown = Map::new();
        let mut weights = Map::new();
        for (i, k) in ["s", "l", "a", "q", "c"].iter().enumerate() {
            breakdown.insert(
                (*k).into(),
                round_value(scored.breakdown[i], 3)
                    .map(js_json_number)
                    .unwrap_or(Value::Null),
            );
            weights.insert(
                (*k).into(),
                round_value(Some(scored.weights[i]), 3)
                    .map(js_json_number)
                    .unwrap_or(Value::Null),
            );
        }
        map.insert("breakdown".into(), Value::Object(breakdown));
        map.insert("weights".into(), Value::Object(weights));

        let item = BuiltItem {
            key: key.clone(),
            ranked: scored.ranked,
            score: round_value(scored.score, 1),
            n: round_value(Some(scored.n), 1),
            map,
        };
        if scored.gated {
            let mut excluded_map = item.map.clone();
            excluded_map.insert("gateReason".into(), Value::String("palsu".into()));
            excluded.push(BuiltItem {
                key: item.key,
                ranked: item.ranked,
                score: item.score,
                n: item.n,
                map: excluded_map,
            });
        } else {
            rankings.push(item);
        }
    }

    // localeCompare hanya valid untuk ASCII printable.
    if rankings.iter().any(|i| !key_sortable(&i.key))
        || excluded.iter().any(|i| !key_sortable(&i.key))
    {
        return None;
    }

    rankings.sort_by(compare_rankings);
    let mut rank: usize = 0;
    for item in rankings.iter_mut() {
        if item.ranked {
            rank += 1;
            item.map.insert("rank".into(), json!(rank));
        }
    }
    excluded.sort_by(|a, b| locale_compare(&a.key, &b.key).unwrap_or(Ordering::Equal));

    let insufficient = rankings.len() - rank;
    let mut summary = Map::new();
    summary.insert("total".into(), json!(rankings.len() + excluded.len()));
    summary.insert("rankedCount".into(), json!(rank));
    summary.insert("insufficientCount".into(), json!(insufficient));
    summary.insert("excludedCount".into(), json!(excluded.len()));

    let mut response = Map::new();
    response.insert("checkedAt".into(), Value::String(iso_z_ms(now_ms_i64)));
    response.insert("range".into(), Value::String(input.range.to_string()));
    response.insert("summary".into(), Value::Object(summary));
    response.insert(
        "rankings".into(),
        Value::Array(rankings.into_iter().map(|i| Value::Object(i.map)).collect()),
    );
    response.insert(
        "excluded".into(),
        Value::Array(excluded.into_iter().map(|i| Value::Object(i.map)).collect()),
    );

    let mut value = Value::Object(response);
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-9, "{a} != {b}");
    }

    #[test]
    fn locale_env_compatibility() {
        use std::ffi::OsStr;
        for ok in [
            "",
            "C",
            "POSIX",
            "C.UTF-8",
            "C.utf8",
            "en",
            "en_US.UTF-8",
            "en_GB.UTF-8",
            "en-US",
        ] {
            assert!(locale_value_is_en_us_compatible(ok), "{ok}");
        }
        for bad in [
            "tr_TR.UTF-8",
            "lt_LT.UTF-8",
            "az_AZ.UTF-8",
            "da_DK.UTF-8",
            "th_TH.UTF-8",
            "fr_FR.UTF-8",
            "en_US.UTF-8@euro",
        ] {
            assert!(!locale_value_is_en_us_compatible(bad), "{bad}");
        }
        let os = |s: &'static str| OsStr::new(s);
        // LC_ALL menang (termasuk string kosong -> und -> en-US).
        assert!(locale_is_en_us_compatible_from(
            Some(os("en_US.UTF-8")),
            Some(os("tr_TR.UTF-8")),
            Some(os("tr_TR.UTF-8")),
        ));
        assert!(locale_is_en_us_compatible_from(
            Some(os("")),
            Some(os("tr_TR.UTF-8")),
            Some(os("tr_TR.UTF-8")),
        ));
        // Tanpa LC_ALL: LC_MESSAGES menang atas LANG.
        assert!(!locale_is_en_us_compatible_from(
            None,
            Some(os("tr_TR.UTF-8")),
            Some(os("en_US.UTF-8")),
        ));
        assert!(locale_is_en_us_compatible_from(
            None,
            None,
            Some(os("en_US.UTF-8")),
        ));
        assert!(!locale_is_en_us_compatible_from(
            None,
            None,
            Some(os("tr_TR.UTF-8")),
        ));
        assert!(locale_is_en_us_compatible_from(None, None, None));
    }

    #[test]
    fn ordered_map_get_mut_keeps_position() {
        let mut m: OrderedMap<i32> = OrderedMap::new();
        m.insert("a".into(), 1);
        m.insert("b".into(), 2);
        *m.get_mut("a").unwrap() = 3;
        assert_eq!(m.keys(), &["a".to_string(), "b".to_string()]);
        assert_eq!(m.get("a"), Some(&3));
        assert_eq!(m.get("b"), Some(&2));
        assert!(m.get_mut("z").is_none());
    }

    #[test]
    fn strict_opt_number_conservative() {
        assert_eq!(strict_opt_number(None), Some(None));
        assert_eq!(strict_opt_number(Some(&json!(null))), Some(None));
        assert_eq!(strict_opt_number(Some(&json!(2.5))), Some(Some(2.5)));
        // JS Number("5") = 5, tetapi nilai non-number tidak dicerminkan
        // persis -> fallback Node.
        assert_eq!(strict_opt_number(Some(&json!("5"))), None);
        assert_eq!(strict_opt_number(Some(&json!(true))), None);
        assert_eq!(strict_opt_number(Some(&json!([1]))), None);
        assert_eq!(strict_opt_number(Some(&json!({}))), None);
    }

    #[test]
    fn locale_compare_matches_icu_ascii() {
        assert_eq!(locale_compare("a", "A"), Some(Ordering::Less));
        assert_eq!(locale_compare("aB", "Ab"), Some(Ordering::Less));
        assert_eq!(locale_compare("aa", "A"), Some(Ordering::Greater));
        assert_eq!(locale_compare("a-", "a_"), Some(Ordering::Greater));
        assert_eq!(locale_compare("a b", "a_"), Some(Ordering::Less));
        assert_eq!(locale_compare("z", "0"), Some(Ordering::Greater));
        assert_eq!(locale_compare("_", "!"), Some(Ordering::Less));
        assert_eq!(locale_compare("é", "a"), None);
        assert_eq!(locale_compare("a\tb", "a"), None);
    }

    #[test]
    fn score_math_constants() {
        approx(
            wilson_lower_bound(1.0, 1.0, WILSON_Z).unwrap(),
            0.2065432914738953,
        );
        approx(
            wilson_lower_bound(900.0, 1000.0, WILSON_Z).unwrap(),
            0.8798476375941197,
        );
        assert_eq!(wilson_lower_bound(0.0, 0.0, WILSON_Z), None);
        approx(latency_score(Some(500.0)).unwrap(), 1.0);
        approx(latency_score(Some(20000.0)).unwrap(), 0.0);
        approx(latency_score(Some(2000.0)).unwrap(), 0.6241963505817849);
        assert_eq!(latency_score(None), None);
        assert_eq!(latency_score(Some(0.0)), None);
        approx(time_decay_weight(0.0), 1.0);
        approx(time_decay_weight(HALF_LIFE_MS), 0.5);
        approx(time_decay_weight(-1.0), 1.0);
    }

    #[test]
    fn combine_score_golden() {
        let r = combine_free_score(
            [Some(1.0), Some(1.0), Some(1.0), Some(1.0), Some(1.0)],
            1000.0,
            false,
        )
        .unwrap();
        approx(r.confidence, 1000.0 / 1010.0);
        approx(
            r.score.unwrap(),
            100.0 * (1000.0 / 1010.0 + (10.0 / 1010.0) * 0.5),
        );
        assert!(r.ranked);
        assert!(!r.gated);

        let gated =
            combine_free_score([Some(0.5), Some(0.5), None, None, None], 25.0, true).unwrap();
        assert_eq!(gated.score, None);
        assert!(!gated.ranked);
        assert!(gated.gated);
    }

    #[test]
    fn authenticity_verdict_mapping() {
        assert_eq!(map_authenticity_verdict(None).unwrap(), (Some(0.5), false));
        assert_eq!(
            map_authenticity_verdict(Some(&json!("asli"))).unwrap(),
            (Some(1.0), false)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!("lolos-ringan"))).unwrap(),
            (Some(0.75), false)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!("curiga"))).unwrap(),
            (Some(0.5), false)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!("palsu"))).unwrap(),
            (None, true)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!("belum-terverifikasi"))).unwrap(),
            (Some(0.5), false)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!("aneh"))).unwrap(),
            (Some(0.5), false)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!(0))).unwrap(),
            (Some(0.5), false)
        );
        assert_eq!(
            map_authenticity_verdict(Some(&json!("null"))).unwrap(),
            (Some(0.5), false)
        );
    }

    #[test]
    fn p95_bucket_edges() {
        let mut b = [0.0; 6];
        assert_eq!(estimate_p95_from_buckets(&b, 0.0), None);
        assert_eq!(estimate_p95_from_buckets(&b, -1.0), None);
        b[0] = 1.0;
        assert_eq!(estimate_p95_from_buckets(&b, 100.0), None);
        b = [0.0; 6];
        b[4] = 1.0;
        assert_eq!(estimate_p95_from_buckets(&b, 1.0), Some(15000.0));
        b = [10.0, 10.0, 0.0, 0.0, 0.0, 0.0];
        assert_eq!(estimate_p95_from_buckets(&b, 20.0), Some(1000.0));
        assert_eq!(estimate_p95_from_buckets(&b, 19.0), Some(1000.0));
        assert_eq!(estimate_p95_from_buckets(&b, 10.0), Some(500.0));
    }

    #[test]
    fn fallback_on_inherited_verdict_and_non_ascii() {
        let inherited = RankingsInput {
            rows: &[],
            catalog_rows: &[json!({
                "provider": "opencode", "modelId": "m", "displayName": "M", "status": "active"
            })],
            masking_rows: &[json!({
                "provider": "opencode", "model": "m", "verdict": "toString"
            })],
            quota_states: &[],
            reserved_rows: &[],
            connections: &[],
            range: "24h",
            now_ms: 1_000_000_000_000,
        };
        assert!(free_rankings_response(&inherited).is_none());

        // Kunci model non-ASCII: sort localeCompare bergantung ICU
        // -> fallback Node.
        let non_ascii_rows = [json!({
            "provider": "opencode", "modelId": "média", "displayName": "M", "status": "active"
        })];
        let non_ascii = RankingsInput {
            rows: &[],
            catalog_rows: &non_ascii_rows,
            masking_rows: &[],
            quota_states: &[],
            reserved_rows: &[],
            connections: &[],
            range: "24h",
            now_ms: 1_000_000_000_000,
        };
        assert!(free_rankings_response(&non_ascii).is_none());

        // Kunci ASCII printable normal tetap tercermin.
        let ok_rows = [json!({
            "provider": "opencode", "modelId": "m", "displayName": "M", "status": "active"
        })];
        let ok = RankingsInput {
            rows: &[],
            catalog_rows: &ok_rows,
            masking_rows: &[],
            quota_states: &[],
            reserved_rows: &[],
            connections: &[],
            range: "24h",
            now_ms: 1_000_000_000_000,
        };
        let v = free_rankings_response(&ok).unwrap();
        assert_eq!(v["range"], "24h");
        let found = v["rankings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["provider"] == "opencode" && i["model"] == "m");
        assert!(found.is_some());
    }

    #[test]
    fn masking_severity_highest_wins_first_position_kept() {
        let catalog_rows = [json!({
            "provider": "opencode", "modelId": "m", "displayName": "M", "status": "active"
        })];
        // Baris pertama curiga (3), lalu palsu (4): palsu menang.
        // Baris asli (1) setelahnya tidak menimpa.
        let masking_rows = [
            json!({"provider": "opencode", "model": "m", "verdict": "curiga"}),
            json!({"provider": "opencode", "model": "m", "verdict": "palsu"}),
            json!({"provider": "opencode", "model": "m", "verdict": "asli"}),
        ];
        let input = RankingsInput {
            rows: &[],
            catalog_rows: &catalog_rows,
            masking_rows: &masking_rows,
            quota_states: &[],
            reserved_rows: &[],
            connections: &[],
            range: "24h",
            now_ms: 1_760_000_000_000,
        };
        let v = free_rankings_response(&input).unwrap();
        // Model katalog palsu masuk excluded, bukan rankings.
        assert!(!v["rankings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["provider"] == "opencode" && i["model"] == "m"));
        let excluded = v["excluded"].as_array().unwrap();
        assert_eq!(excluded.len(), 1);
        assert_eq!(excluded[0]["provider"], "opencode");
        assert_eq!(excluded[0]["model"], "m");
        assert_eq!(excluded[0]["authenticityVerdict"], "palsu");
        assert_eq!(excluded[0]["gateReason"], "palsu");
        assert_eq!(excluded[0]["score"], Value::Null);
        assert_eq!(excluded[0]["ranked"], false);
        let total = v["summary"]["total"].as_u64().unwrap();
        let rc = v["summary"]["rankedCount"].as_u64().unwrap();
        let ic = v["summary"]["insufficientCount"].as_u64().unwrap();
        let ec = v["summary"]["excludedCount"].as_u64().unwrap();
        assert_eq!(rc, 0);
        assert_eq!(ec, 1);
        let rankings_len = v["rankings"].as_array().unwrap().len() as u64;
        assert_eq!(ic, rankings_len);
        assert_eq!(total, rankings_len + 1);
    }

    #[test]
    fn quota_summary_and_reserved_tokens() {
        let entry = json!({"rpmLimit": 100, "tpmLimit": 1000});
        let states = [
            json!({"rpmUsed": 10, "tpmUsed": 100, "exhaustedUntil": 0}),
            json!({"rpmUsed": 5, "tpmUsed": 200, "exhaustedUntil": 1_760_000_001_000i64}),
        ];
        let state_refs: Vec<&Value> = states.iter().collect();
        let q = quota_summary(&state_refs, Some(&entry), 300.0, 1_760_000_000_000.0).unwrap();
        // rpm: (100-15)/100 = 0.85; tpm: (1000-300-300)/1000 = 0.4
        approx(q.remaining_frac.unwrap(), 0.4);
        assert!(q.exhausted);
        // exhaustedUntil sudah lewat -> tidak exhausted.
        let q2 = quota_summary(
            &state_refs,
            Some(&entry),
            0.0,
            1_760_000_000_000.0 + 1_000.0,
        )
        .unwrap();
        assert!(!q2.exhausted);
        // Tanpa limit katalog -> remainingFrac null, exhausted tetap dihitung.
        let q3 = quota_summary(&state_refs, None, 300.0, 1_760_000_000_000.0).unwrap();
        assert_eq!(q3.remaining_frac, None);
        assert!(q3.exhausted);
        // Rasio negatif dijepit 0.
        let q4 = quota_summary(&state_refs, Some(&entry), 100_000.0, 1_760_000_000_000.0).unwrap();
        approx(q4.remaining_frac.unwrap(), 0.0);
    }

    #[test]
    fn deactivated_provider_only_when_all_connections_inactive() {
        let rows = [
            json!({"provider": "opencode", "isActive": 0}),
            json!({"provider": "devin-cli", "isActive": 0}),
            json!({"provider": "devin-cli", "isActive": 1}),
            json!({"provider": null, "isActive": 0}),
        ];
        let set = deactivated_provider_ids(&rows);
        assert!(set.contains("opencode"));
        assert!(!set.contains("devin-cli"));
        assert_eq!(set.len(), 1);
    }

    #[test]
    fn ranking_sort_ranked_then_n_then_score_then_key() {
        let catalog_rows = [
            json!({"provider": "opencode", "modelId": "low-n", "status": "active"}),
            json!({"provider": "opencode", "modelId": "high-n", "status": "active"}),
        ];
        // traffic: low-n 10 sukses, high-n 30 sukses, bucketHour=0
        // (umur besar -> bobot sangat kecil tapi n tetap urut).
        let rows = [
            json!({"provider": "opencode", "model": "low-n", "bucketHour": 0,
                   "source": "traffic", "requests": 10, "successes": 10, "failures": 0}),
            json!({"provider": "opencode", "model": "high-n", "bucketHour": 0,
                   "source": "traffic", "requests": 30, "successes": 30, "failures": 0}),
        ];
        let input = RankingsInput {
            rows: &rows,
            catalog_rows: &catalog_rows,
            masking_rows: &[],
            quota_states: &[],
            reserved_rows: &[],
            connections: &[],
            range: "24h",
            now_ms: 1_760_000_000_000,
        };
        let v = free_rankings_response(&input).unwrap();
        let rankings = v["rankings"].as_array().unwrap();
        let pos = |model: &str| {
            rankings
                .iter()
                .position(|i| i["provider"] == "opencode" && i["model"] == model)
                .unwrap()
        };
        assert!(pos("high-n") < pos("low-n"));
    }

    #[test]
    fn no_auth_universe_and_catalog_key_order() {
        let catalog_rows = vec![json!({
            "provider": "opencode", "modelId": "katalog-saja", "displayName": "Katalog",
            "status": "active", "tpmLimit": 1000, "tpdLimit": 10000
        })];
        let input = RankingsInput {
            rows: &[],
            catalog_rows: &catalog_rows,
            masking_rows: &[],
            quota_states: &[],
            reserved_rows: &[],
            connections: &[],
            range: "24h",
            now_ms: 1_760_000_000_000,
        };
        let v = free_rankings_response(&input).unwrap();
        assert_eq!(v["range"], "24h");
        assert_eq!(v["summary"]["excludedCount"], 0);
        let rankings = v["rankings"].as_array().unwrap();
        assert!(!rankings.is_empty());
        // Model statis free no-auth ikut universe walau tanpa data.
        let catalog_item = rankings
            .iter()
            .find(|i| i["provider"] == "opencode" && i["model"] == "katalog-saja")
            .expect("item katalog aktif ada");
        assert_eq!(catalog_item["inCatalog"], true);
        assert_eq!(catalog_item["catalogStatus"], "active");
        assert_eq!(catalog_item["displayName"], "Katalog");
        assert_eq!(catalog_item["label"], INSUFFICIENT_LABEL);
        assert_eq!(catalog_item["rank"], Value::Null);
        let no_auth_item = rankings
            .iter()
            .find(|i| i["provider"] == "devin-cli")
            .expect("provider free no-auth ikut universe");
        assert_eq!(no_auth_item["inCatalog"], false);
        assert_eq!(no_auth_item["catalogStatus"], Value::Null);
        // Urutan kunci item persis freeRankings.js.
        let keys: Vec<&str> = catalog_item
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "provider",
                "model",
                "displayName",
                "inCatalog",
                "catalogStatus",
                "score",
                "confidence",
                "ranked",
                "rank",
                "label",
                "n",
                "requests",
                "successes",
                "failures",
                "successRate",
                "p95LatencyMs",
                "probesOk",
                "probesTotal",
                "authenticityVerdict",
                "quotaHeadroom",
                "quotaExhausted",
                "breakdown",
                "weights",
            ]
        );
        // Tidak boleh ada file/direktori baru: fungsi murni.
    }
}
