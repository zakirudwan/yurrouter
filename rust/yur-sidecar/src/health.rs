//! Batch API #29: GET /api/yur/health read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/health/route.js +
//! src/lib/yur/healthCollector.js: agregasi yurHealthRollup
//! dalam rentang (1h/24h/7d/30d), klasifikasi status per
//! model, skor per provider, atau statistik satu
//! provider+model. Semua koersi/urutan tidak pasti ->
//! None = fallback Node utuh.

use serde_json::{json, Map, Value};
use yur_db::{HealthRollupRow, SqlScalar};

use crate::api::js_truthy;
use crate::usage::iso_z_ms;

const HOUR_MS: i64 = 3_600_000;
/// 2^53-1: integer SQLite di atas ini dibulatkan JS f64.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
/// Batas bucket histogram latensi (ms; bucket terakhir
/// terbuka = 15000).
const BUCKET_MAX: [i64; 6] = [500, 1000, 2000, 5000, 15000, 15000];

/// HEALTH_RANGES JS (urutan dan nilai ms persis).
pub const HEALTH_RANGES: [(&str, i64); 4] = [
    ("1h", 3_600_000),
    ("24h", 86_400_000),
    ("7d", 604_800_000),
    ("30d", 2_592_000_000),
];

/// `HEALTH_RANGES[params.get("range")] ? params.get("range") : "24h"`.
/// None = kunci warisan Object.prototype (mis. `toString`) yang di JS
/// menghasilkan range truthy non-tabel -> fallback Node utuh.
pub fn select_range(raw: Option<&str>) -> Option<(&'static str, i64)> {
    match raw {
        Some(r) => {
            if let Some((k, ms)) = HEALTH_RANGES.iter().find(|(k, _)| *k == r) {
                return Some((*k, *ms));
            }
            if crate::usage::INHERITED_KEYS.contains(&r) {
                return None;
            }
            Some(HEALTH_RANGES[1])
        }
        None => Some(HEALTH_RANGES[1]),
    }
}

/// `Math.floor((now - ms) / 3600000)`.
pub fn since_bucket_hour(range_ms: i64, now_ms: i64) -> i64 {
    (now_ms - range_ms).div_euclid(HOUR_MS)
}

/// `Math.round(x)` ECMAScript: pecahan >= 0.5 naik
/// menuju +Infinity (bukan menjauhi nol seperti f64::round).
pub(crate) fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// Angka f64 ke JSON persis JSON.stringify subset:
/// Infinity/NaN -> null, -0/float bulat -> integer.
fn js_num(f: f64) -> Option<Value> {
    if !f.is_finite() {
        return None;
    }
    if f == 0.0 {
        return Some(json!(0));
    }
    if f.fract() == 0.0 && f.abs() <= MAX_SAFE {
        return Some(json!(f as i64));
    }
    serde_json::Number::from_f64(f).map(Value::Number)
}

fn num_or_zero(v: &SqlScalar) -> Option<f64> {
    match v {
        SqlScalar::Null => Some(0.0),
        SqlScalar::Text(s) if s.is_empty() => Some(0.0),
        SqlScalar::Integer(n) if (*n as f64).abs() <= MAX_SAFE => Some(*n as f64),
        SqlScalar::Real(f) if f.is_finite() => Some(if *f == 0.0 { 0.0 } else { *f }),
        _ => None,
    }
}

fn bucket_hour(v: &SqlScalar) -> Option<Option<i64>> {
    match v {
        SqlScalar::Null => Some(None),
        SqlScalar::Integer(n) if (*n as f64).abs() <= MAX_SAFE => Some(Some(*n)),
        SqlScalar::Real(f) if f.is_finite() && f.fract() == 0.0 && f.abs() <= MAX_SAFE => {
            Some(Some(*f as i64))
        }
        _ => None,
    }
}

/// Nilai kolom apa adanya untuk lastError/lastStatus;
/// tipe non-skalar/angka tak aman -> None (fallback).
fn scalar_value(v: &SqlScalar) -> Option<Value> {
    match v {
        SqlScalar::Null => Some(Value::Null),
        SqlScalar::Text(s) => Some(Value::String(s.clone())),
        SqlScalar::Integer(n) if (*n as f64).abs() <= MAX_SAFE => Some(json!(n)),
        SqlScalar::Real(f) if f.is_finite() => {
            if f.fract() == 0.0 && f.abs() <= MAX_SAFE {
                Some(json!(*f as i64))
            } else {
                serde_json::Number::from_f64(*f).map(Value::Number)
            }
        }
        _ => None,
    }
}

pub struct Row {
    provider: String,
    model: String,
    bucket_hour: Option<i64>,
    requests: f64,
    successes: f64,
    failures: f64,
    latency_sum_ms: f64,
    latency_count: f64,
    buckets: [f64; 6],
    last_error: Value,
    last_status: Value,
}

/// Konversi baris DB ke bentuk ketat. Baris source ==
/// "chaos" dilewati sebelum kolom lain dibaca (sama seperti
/// filter JS); koleksi chaos tidak pernah ikut agregasi.
pub fn parse_rows(rows: &[HealthRollupRow]) -> Option<Vec<Row>> {
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let source = match &r.source {
            SqlScalar::Null => None,
            SqlScalar::Text(s) => Some(s.as_str()),
            _ => return None,
        };
        if source == Some("chaos") {
            continue;
        }
        let provider = match &r.provider {
            SqlScalar::Text(s) => s.clone(),
            _ => return None,
        };
        let model = match &r.model {
            SqlScalar::Text(s) => s.clone(),
            _ => return None,
        };
        let last_error = scalar_value(&r.last_error)?;
        let last_status = scalar_value(&r.last_status)?;
        out.push(Row {
            provider,
            model,
            bucket_hour: bucket_hour(&r.bucket_hour)?,
            requests: num_or_zero(&r.requests)?,
            successes: num_or_zero(&r.successes)?,
            failures: num_or_zero(&r.failures)?,
            latency_sum_ms: num_or_zero(&r.latency_sum_ms)?,
            latency_count: num_or_zero(&r.latency_count)?,
            buckets: [
                num_or_zero(&r.lat_lt_500)?,
                num_or_zero(&r.lat_lt_1000)?,
                num_or_zero(&r.lat_lt_2000)?,
                num_or_zero(&r.lat_lt_5000)?,
                num_or_zero(&r.lat_lt_15000)?,
                num_or_zero(&r.lat_gte_15000)?,
            ],
            last_error,
            last_status,
        });
    }
    Some(out)
}

#[derive(Clone)]
pub struct Stats {
    requests: f64,
    successes: f64,
    failures: f64,
    success_rate: Option<f64>,
    avg_latency_ms: Option<f64>,
    p95_latency_ms: Option<i64>,
    latency_count: f64,
    last_error: Value,
    last_status: Value,
    first_bucket_hour: Option<i64>,
    last_bucket_hour: Option<i64>,
}

pub fn estimate_p95_from_buckets(buckets: &[f64; 6], latency_count: f64) -> Option<i64> {
    if latency_count.is_nan() || latency_count <= 0.0 {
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

/// `aggregateRollupRows(rows)` JS (baris chaos sudah
/// dilewati parse_rows).
pub fn aggregate_rollup_rows(rows: &[Row]) -> Option<Stats> {
    aggregate(rows.iter())
}

fn aggregate<'a>(rows: impl Iterator<Item = &'a Row>) -> Option<Stats> {
    let mut requests = 0.0;
    let mut successes = 0.0;
    let mut failures = 0.0;
    let mut latency_sum = 0.0;
    let mut latency_count = 0.0;
    let mut buckets = [0.0f64; 6];
    let mut last_error = Value::Null;
    let mut has_last_error = false;
    let mut last_status = Value::Null;
    let mut first: Option<i64> = None;
    let mut last: Option<i64> = None;
    for r in rows {
        requests += r.requests;
        successes += r.successes;
        failures += r.failures;
        latency_sum += r.latency_sum_ms;
        latency_count += r.latency_count;
        for (i, b) in r.buckets.iter().enumerate() {
            buckets[i] += *b;
        }
        if js_truthy(Some(&r.last_error)) && !has_last_error {
            last_error = r.last_error.clone();
            has_last_error = true;
        }
        if js_truthy(Some(&r.last_status)) {
            last_status = r.last_status.clone();
        }
        if let Some(bh) = r.bucket_hour {
            first = Some(first.map_or(bh, |v| v.min(bh)));
            last = Some(last.map_or(bh, |v| v.max(bh)));
        }
    }
    if !requests.is_finite()
        || !successes.is_finite()
        || !failures.is_finite()
        || !latency_sum.is_finite()
        || !latency_count.is_finite()
        || buckets.iter().any(|b| !b.is_finite())
    {
        return None;
    }
    let success_rate = if requests > 0.0 {
        Some(successes / requests)
    } else {
        None
    };
    let avg_latency_ms = if latency_count > 0.0 {
        Some(js_round(latency_sum / latency_count))
    } else {
        None
    };
    Some(Stats {
        requests,
        successes,
        failures,
        success_rate,
        avg_latency_ms,
        p95_latency_ms: estimate_p95_from_buckets(&buckets, latency_count),
        latency_count,
        last_error,
        last_status,
        first_bucket_hour: first,
        last_bucket_hour: last,
    })
}

fn has_failure_status(status: &Value) -> bool {
    match status {
        Value::String(s) => s == "error",
        Value::Number(n) => n.as_f64().is_some_and(|f| f < 200.0 || f >= 400.0),
        _ => false,
    }
}

pub fn classify_model_health(stats: &Stats) -> &'static str {
    if stats.requests == 0.0 {
        return "idle";
    }
    if has_failure_status(&stats.last_status) {
        return "error";
    }
    let success_rate = if stats.requests > 0.0 {
        js_round((stats.successes / stats.requests) * 100.0)
    } else {
        return "idle";
    };
    if success_rate < 95.0 {
        "degraded"
    } else {
        "healthy"
    }
}

/// Urutan field stats persis objek literal JS.
fn insert_stats(map: &mut Map<String, Value>, s: &Stats) -> Option<()> {
    map.insert("requests".into(), js_num(s.requests)?);
    map.insert("successes".into(), js_num(s.successes)?);
    map.insert("failures".into(), js_num(s.failures)?);
    map.insert(
        "successRate".into(),
        match s.success_rate {
            Some(v) => js_num(v)?,
            None => Value::Null,
        },
    );
    map.insert(
        "avgLatencyMs".into(),
        match s.avg_latency_ms {
            Some(v) => js_num(v)?,
            None => Value::Null,
        },
    );
    map.insert(
        "p95LatencyMs".into(),
        match s.p95_latency_ms {
            Some(v) => json!(v),
            None => Value::Null,
        },
    );
    map.insert("latencyCount".into(), js_num(s.latency_count)?);
    map.insert("lastError".into(), s.last_error.clone());
    map.insert("lastStatus".into(), s.last_status.clone());
    map.insert(
        "firstBucketHour".into(),
        match s.first_bucket_hour {
            Some(v) => json!(v),
            None => Value::Null,
        },
    );
    map.insert(
        "lastBucketHour".into(),
        match s.last_bucket_hour {
            Some(v) => json!(v),
            None => Value::Null,
        },
    );
    Some(())
}

/// `getHealthStats({provider, model, range})` + spread route.
pub fn stats_response(provider: &str, model: &str, range: &str, rows: &[Row]) -> Option<Value> {
    let stats = aggregate_rollup_rows(rows)?;
    let status = classify_model_health(&stats);
    let mut map = Map::new();
    map.insert("provider".into(), json!(provider));
    map.insert("model".into(), json!(model));
    map.insert("range".into(), json!(range));
    map.insert("status".into(), json!(status));
    insert_stats(&mut map, &stats)?;
    Some(Value::Object(map))
}

/// Ringkasan health untuk GET /api/yur/route-explain: `{ status,
/// successRate, p95LatencyMs, requests }` dengan urutan kunci persis
/// objek literal di `explainFromRoutingLog` (routeExplain.js).
pub fn route_explain_health(rows: &[Row]) -> Option<Value> {
    let stats = aggregate_rollup_rows(rows)?;
    let status = classify_model_health(&stats);
    let mut map = Map::new();
    map.insert("status".into(), json!(status));
    map.insert(
        "successRate".into(),
        match stats.success_rate {
            Some(v) => js_num(v)?,
            None => Value::Null,
        },
    );
    map.insert(
        "p95LatencyMs".into(),
        match stats.p95_latency_ms {
            Some(v) => json!(v),
            None => Value::Null,
        },
    );
    map.insert("requests".into(), js_num(stats.requests)?);
    Some(Value::Object(map))
}

/// Ringkasan per model health matrix untuk GET /api/combos/health
/// (batch API #60). Field yang dibaca route: status, requests,
/// successes, successRate.
pub struct ModelHealthSummary {
    pub provider: String,
    pub model: String,
    pub status: &'static str,
    pub requests: f64,
    pub successes: f64,
    pub success_rate: Option<f64>,
}

/// `getHealthMatrix({range})` memetakan setiap model unik
/// `(provider, model)` ke `{ status, requests, successes,
/// successRate }`; urutan tidak memengaruhi lookup Map. None bila
/// agregasi tidak bisa dicerminkan persis.
pub fn model_health_summaries(rows: &[Row]) -> Option<Vec<ModelHealthSummary>> {
    let mut groups: Vec<(String, String, Vec<&Row>)> = Vec::new();
    for r in rows {
        match groups
            .iter_mut()
            .find(|(p, m, _)| *p == r.provider && *m == r.model)
        {
            Some((_, _, list)) => list.push(r),
            None => groups.push((r.provider.clone(), r.model.clone(), vec![r])),
        }
    }
    let mut out = Vec::with_capacity(groups.len());
    for (provider, model, list) in groups {
        let stats = aggregate(list.into_iter())?;
        let status = classify_model_health(&stats);
        out.push(ModelHealthSummary {
            provider,
            model,
            status,
            requests: stats.requests,
            successes: stats.successes,
            success_rate: stats.success_rate,
        });
    }
    Some(out)
}

struct ModelGroup<'a> {
    key: String,
    provider: String,
    model: String,
    rows: Vec<&'a Row>,
}

struct ProviderGroup<'a> {
    provider: String,
    models: Vec<ModelGroup<'a>>,
}

/// `getHealthMatrix({range})` JS.
pub fn matrix_response(rows: &[Row], range: &str, now_ms: i64) -> Option<Value> {
    let mut providers: Vec<ProviderGroup<'_>> = Vec::new();
    for r in rows {
        let p_idx = match providers.iter().position(|p| p.provider == r.provider) {
            Some(i) => i,
            None => {
                providers.push(ProviderGroup {
                    provider: r.provider.clone(),
                    models: Vec::new(),
                });
                providers.len() - 1
            }
        };
        let key = format!("{}/{}", r.provider, r.model);
        let models = &mut providers[p_idx].models;
        let m_idx = match models.iter().position(|m| m.key == key) {
            Some(i) => i,
            None => {
                models.push(ModelGroup {
                    key,
                    provider: r.provider.clone(),
                    model: r.model.clone(),
                    rows: Vec::new(),
                });
                models.len() - 1
            }
        };
        models[m_idx].rows.push(r);
    }

    let mut out_providers: Vec<(f64, f64, Value)> = Vec::with_capacity(providers.len());
    let mut healthy_count = 0usize;
    let mut degraded_count = 0usize;
    let mut down_count = 0usize;
    let mut model_count = 0usize;
    for pg in &providers {
        let mut model_rows: Vec<(f64, Value)> = Vec::with_capacity(pg.models.len());
        let mut error_models = 0usize;
        let mut degraded_models = 0usize;
        let mut requests = 0.0;
        let mut successes = 0.0;
        for m in &pg.models {
            let stats = aggregate(m.rows.iter().copied())?;
            let status = classify_model_health(&stats);
            if status == "error" {
                error_models += 1;
            } else if status == "degraded" {
                degraded_models += 1;
            }
            requests += stats.requests;
            successes += stats.successes;
            model_count += 1;
            let mut obj = Map::new();
            obj.insert("provider".into(), json!(m.provider));
            obj.insert("model".into(), json!(m.model));
            obj.insert("status".into(), json!(status));
            insert_stats(&mut obj, &stats)?;
            model_rows.push((stats.requests, Value::Object(obj)));
        }
        let model_len = pg.models.len();
        let total = if model_len == 0 { 1 } else { model_len } as f64;
        let raw_score =
            1.0 - (error_models as f64 / total) * 0.5 - (degraded_models as f64 / total) * 0.2;
        let score = js_round(raw_score.clamp(0.0, 1.0) * 100.0) / 100.0;
        let state = if error_models > 0 && error_models == model_len {
            "down"
        } else if error_models > 0 || degraded_models > 0 {
            "degraded"
        } else {
            "healthy"
        };
        match state {
            "healthy" => healthy_count += 1,
            "degraded" => degraded_count += 1,
            _ => down_count += 1,
        }
        // sort((a,b)=>b.requests-a.requests) stabil.
        model_rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        let mut obj = Map::new();
        obj.insert("provider".into(), json!(pg.provider));
        obj.insert("state".into(), json!(state));
        obj.insert("score".into(), js_num(score)?);
        obj.insert("requests".into(), js_num(requests)?);
        obj.insert(
            "successRate".into(),
            if requests > 0.0 {
                js_num(successes / requests)?
            } else {
                Value::Null
            },
        );
        obj.insert(
            "models".into(),
            Value::Array(model_rows.into_iter().map(|(_, v)| v).collect()),
        );
        out_providers.push((score, requests, Value::Object(obj)));
    }
    // sort((a,b)=>a.score-b.score || b.requests-a.requests) stabil.
    out_providers.sort_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
    });
    let mut summary = Map::new();
    summary.insert("providerCount".into(), json!(out_providers.len()));
    summary.insert("modelCount".into(), json!(model_count));
    summary.insert("healthyCount".into(), json!(healthy_count));
    summary.insert("degradedCount".into(), json!(degraded_count));
    summary.insert("downCount".into(), json!(down_count));
    let mut out = Map::new();
    out.insert("checkedAt".into(), json!(iso_z_ms(now_ms)));
    out.insert("range".into(), json!(range));
    out.insert("summary".into(), Value::Object(summary));
    out.insert(
        "providers".into(),
        Value::Array(out_providers.into_iter().map(|(_, _, v)| v).collect()),
    );
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[allow(clippy::too_many_arguments)]
    fn row(
        provider: &str,
        model: &str,
        source: &str,
        bucket: i64,
        requests: i64,
        successes: i64,
        latency_count: i64,
        buckets: [i64; 6],
        last_status: Option<&str>,
        last_error: Option<&str>,
    ) -> HealthRollupRow {
        HealthRollupRow {
            provider: SqlScalar::Text(provider.into()),
            model: SqlScalar::Text(model.into()),
            source: SqlScalar::Text(source.into()),
            bucket_hour: SqlScalar::Integer(bucket),
            requests: SqlScalar::Integer(requests),
            successes: SqlScalar::Integer(successes),
            failures: SqlScalar::Integer(requests - successes),
            latency_sum_ms: SqlScalar::Integer(100 * latency_count),
            latency_count: SqlScalar::Integer(latency_count),
            lat_lt_500: SqlScalar::Integer(buckets[0]),
            lat_lt_1000: SqlScalar::Integer(buckets[1]),
            lat_lt_2000: SqlScalar::Integer(buckets[2]),
            lat_lt_5000: SqlScalar::Integer(buckets[3]),
            lat_lt_15000: SqlScalar::Integer(buckets[4]),
            lat_gte_15000: SqlScalar::Integer(buckets[5]),
            last_error: match last_error {
                Some(e) => SqlScalar::Text(e.into()),
                None => SqlScalar::Null,
            },
            last_status: match last_status {
                Some(s) => SqlScalar::Text(s.into()),
                None => SqlScalar::Null,
            },
        }
    }

    #[test]
    fn range_and_since() {
        assert_eq!(select_range(None), Some(("24h", 86_400_000)));
        assert_eq!(select_range(Some("1h")), Some(("1h", 3_600_000)));
        assert_eq!(select_range(Some("24h")), Some(("24h", 86_400_000)));
        assert_eq!(select_range(Some("7d")), Some(("7d", 604_800_000)));
        assert_eq!(select_range(Some("30d")), Some(("30d", 2_592_000_000)));
        assert_eq!(select_range(Some("2h")), Some(("24h", 86_400_000)));
        assert_eq!(select_range(Some("")), Some(("24h", 86_400_000)));
        assert_eq!(select_range(Some("toString")), None);
        assert_eq!(select_range(Some("__proto__")), None);
        assert_eq!(since_bucket_hour(3_600_000, 3_600_000 * 10 + 5), 9);
        assert_eq!(since_bucket_hour(86_400_000, 3_600_000 * 100 + 123), 76);
    }

    #[test]
    fn js_round_matches_ecmascript() {
        assert_eq!(js_round(0.5), 1.0);
        assert_eq!(js_round(-0.5), 0.0);
        assert_eq!(js_round(-1.5), -1.0);
        assert_eq!(js_round(2.49), 2.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
    }

    #[test]
    fn p95_buckets() {
        let mut b = [0.0; 6];
        assert_eq!(estimate_p95_from_buckets(&b, 0.0), None);
        assert_eq!(estimate_p95_from_buckets(&b, -1.0), None);
        b[0] = 1.0;
        assert_eq!(estimate_p95_from_buckets(&b, 100.0), None);
        b = [0.0; 6];
        b[4] = 1.0;
        assert_eq!(estimate_p95_from_buckets(&b, 1.0), Some(15000));
        b = [10.0, 10.0, 0.0, 0.0, 0.0, 0.0];
        assert_eq!(estimate_p95_from_buckets(&b, 20.0), Some(1000));
        assert_eq!(estimate_p95_from_buckets(&b, 19.0), Some(1000));
        assert_eq!(estimate_p95_from_buckets(&b, 10.0), Some(500));
        assert_eq!(estimate_p95_from_buckets(&b, 22.0), None);
    }

    #[test]
    fn aggregate_skips_chaos_and_classifies() {
        let rows = vec![
            row(
                "p",
                "m",
                "traffic",
                10,
                5,
                5,
                5,
                [5, 0, 0, 0, 0, 0],
                Some("ok"),
                None,
            ),
            row(
                "p",
                "m",
                "probe",
                9,
                5,
                4,
                0,
                [0; 6],
                Some("ok"),
                Some("err1"),
            ),
            row(
                "p",
                "m",
                "chaos",
                9,
                99,
                0,
                99,
                [99; 6],
                Some("error"),
                Some("chaos"),
            ),
        ];
        let parsed = parse_rows(&rows).unwrap();
        let stats = aggregate_rollup_rows(&parsed).unwrap();
        assert_eq!(stats.requests, 10.0);
        assert_eq!(stats.successes, 9.0);
        assert_eq!(stats.failures, 1.0);
        assert_eq!(stats.success_rate, Some(0.9));
        assert_eq!(stats.avg_latency_ms, Some(100.0));
        assert_eq!(stats.p95_latency_ms, Some(500));
        assert_eq!(stats.last_error, json!("err1"));
        assert_eq!(stats.last_status, json!("ok"));
        assert_eq!(stats.first_bucket_hour, Some(9));
        assert_eq!(stats.last_bucket_hour, Some(10));
        assert_eq!(classify_model_health(&stats), "degraded");
    }

    #[test]
    fn classify_error_idle_healthy() {
        let rows = vec![row(
            "p",
            "m",
            "traffic",
            10,
            10,
            10,
            1,
            [1, 0, 0, 0, 0, 0],
            Some("error"),
            None,
        )];
        let parsed = parse_rows(&rows).unwrap();
        let stats = aggregate_rollup_rows(&parsed).unwrap();
        assert_eq!(classify_model_health(&stats), "error");

        let idle_rows = vec![row(
            "p",
            "m",
            "traffic",
            10,
            0,
            0,
            0,
            [0; 6],
            Some("error"),
            None,
        )];
        let parsed = parse_rows(&idle_rows).unwrap();
        let stats = aggregate_rollup_rows(&parsed).unwrap();
        assert_eq!(classify_model_health(&stats), "idle");

        let ok_rows = vec![row(
            "p",
            "m",
            "traffic",
            10,
            100,
            95,
            1,
            [1, 0, 0, 0, 0, 0],
            Some("ok"),
            None,
        )];
        let parsed = parse_rows(&ok_rows).unwrap();
        let stats = aggregate_rollup_rows(&parsed).unwrap();
        assert_eq!(classify_model_health(&stats), "healthy");
    }

    #[test]
    fn stats_response_key_order() {
        let rows = vec![row(
            "prov",
            "mod",
            "traffic",
            10,
            2,
            1,
            2,
            [1, 1, 0, 0, 0, 0],
            Some("ok"),
            None,
        )];
        let parsed = parse_rows(&rows).unwrap();
        let v = stats_response("prov", "mod", "24h", &parsed).unwrap();
        let keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "provider",
                "model",
                "range",
                "status",
                "requests",
                "successes",
                "failures",
                "successRate",
                "avgLatencyMs",
                "p95LatencyMs",
                "latencyCount",
                "lastError",
                "lastStatus",
                "firstBucketHour",
                "lastBucketHour",
            ]
        );
    }

    #[test]
    fn matrix_groups_scores_and_sorts() {
        let rows = vec![
            row(
                "b",
                "m1",
                "traffic",
                1,
                5,
                5,
                1,
                [1, 0, 0, 0, 0, 0],
                Some("ok"),
                None,
            ),
            row(
                "a",
                "m1",
                "traffic",
                1,
                10,
                5,
                1,
                [1, 0, 0, 0, 0, 0],
                Some("ok"),
                None,
            ),
            row(
                "a",
                "m2",
                "traffic",
                1,
                1,
                1,
                1,
                [1, 0, 0, 0, 0, 0],
                Some("error"),
                None,
            ),
            row(
                "c",
                "m3",
                "traffic",
                1,
                2,
                2,
                1,
                [1, 0, 0, 0, 0, 0],
                Some("ok"),
                None,
            ),
            row("c", "m4", "traffic", 1, 1, 0, 0, [0; 6], Some("ok"), None),
            row(
                "z",
                "chaos",
                "chaos",
                1,
                1,
                0,
                0,
                [0; 6],
                Some("error"),
                None,
            ),
        ];
        let parsed = parse_rows(&rows).unwrap();
        let v = matrix_response(&parsed, "24h", 0).unwrap();
        assert_eq!(v["range"], "24h");
        assert_eq!(v["summary"]["providerCount"], 3);
        assert_eq!(v["summary"]["modelCount"], 5);
        assert_eq!(v["summary"]["downCount"], 0);
        assert_eq!(v["summary"]["degradedCount"], 2);
        assert_eq!(v["summary"]["healthyCount"], 1);
        // urutan provider: skor naik (a: error 1/2=0.25 + degraded 1/2=0.1 -> 0.65; c degraded 1/2 -> 0.9; b 1)
        let providers: Vec<&str> = v["providers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["provider"].as_str().unwrap())
            .collect();
        assert_eq!(providers, ["a", "c", "b"]);
        let a = &v["providers"][0];
        assert_eq!(a["state"], "degraded");
        assert_eq!(a["score"], 0.65);
        assert_eq!(a["requests"], 11);
        // model b.requests lebih besar -> m1 (10) dulu dari m2 (1)
        assert_eq!(a["models"][0]["model"], "m1");
        assert_eq!(a["models"][1]["model"], "m2");
        assert_eq!(a["models"][0]["status"], "degraded");
        assert_eq!(a["models"][1]["status"], "error");
        let c = &v["providers"][1];
        assert_eq!(c["state"], "degraded");
        assert_eq!(c["score"], 0.9);
        assert_eq!(c["models"][0]["status"], "healthy");
        assert_eq!(c["models"][1]["status"], "degraded");
    }
}
