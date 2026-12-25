//! Batch API #34: GET /api/yur/routing/autotune read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/routing/autotune/route.js GET +
//! src/lib/yur/autoTune.js (analyzeDecisions / getAutoTuneAnalysis /
//! getAutoTuneHistory) +
//! src/lib/db/repos/yurRepo.js listRoutingDecisions +
//! src/lib/db/helpers/kvStore.js makeKv:
//! - `cfg = getRoutingConfig()`; `since = new Date(Date.now() - 30 hari)
//!   .toISOString()`
//! - `rows = listRoutingDecisions({ mode: "live", limit: 5000, since })
//!   .catch(() => [])` (`SELECT * FROM yurRoutingLog WHERE mode = ?
//!   AND createdAt >= ? ORDER BY id DESC LIMIT ?`, lalu parseJson kolom
//!   JSON)
//! - `analyzeDecisions(rows, cfg)` -> `{ samples, perTier, proposals,
//!   note }`
//! - `history = (await yurKv.get("autotune:history", [])) || []` dengan
//!   catch -> []
//! - respons `{ ...analysis, days: 30, mode: cfg.autoTuneMode ||
//!   "suggest", current: { lightMax, heavyMin }, history }`.
//!
//! Nilai yang tidak bisa dicerminkan persis (BLOB, angka di luar safe
//! JS / format JSON.stringify beda, JSON overflow/surrogate/terlalu
//! dalam) -> None = fallback Node utuh. Error DB pada baca log/riwayat
//! mengikuti `.catch`/try-catch JS (bukan fallback): log -> [], history
//! -> [], config -> default.

use serde_json::{Map, Value};
use yur_db::{SqlScalar, YurDb};

use crate::api::{js_ordered, js_truthy};
use crate::pxpipe::js_number as parse_js_number;
use crate::routing_config::{
    default_config, json_js_stringify_safe, merged_config, parse_stored_json,
};
use crate::usage::{iso_z_ms, js_number as format_js_number};

const ROUTING_SCOPE: &str = "yur";
const ROUTING_CONFIG_KEY: &str = "routing:config";
const AUTOTUNE_HISTORY_KEY: &str = "autotune:history";
const DAYS: i64 = 30;
const MAX_ROWS: i64 = 5000;
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

const DEFAULT_MIN_SAMPLES: f64 = 50.0;
const DEFAULT_MAX_STEP: f64 = 5.0;
const DEFAULT_LIGHT_MAX: f64 = 40.0;
const DEFAULT_HEAVY_MIN: f64 = 70.0;
const PER_TIER_MIN: usize = 20;
const ESCALATION_HIGH: f64 = 0.3;
const ESCALATION_LOW: f64 = 0.05;

pub enum RouteOutcome {
    Ok(Value),
    Fallback,
}

#[derive(Default)]
struct TierStats {
    n: usize,
    escalated: usize,
    failed: usize,
}

struct Proposal {
    field: &'static str,
    from: f64,
    to: f64,
    reason: String,
    severity: f64,
}

/// String(number) JS termasuk NaN/Infinity.
fn js_number_text(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        };
    }
    format_js_number(n)
}

/// `Math.round(x)` ECMAScript: integer terdekat, seri ke +∞.
fn js_math_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    if x > 0.0 && x < 0.5 {
        return 0.0;
    }
    if (-0.5..0.0).contains(&x) {
        return -0.0;
    }
    (x + 0.5).floor()
}

/// `Math.max(a, b)` JS: NaN menular.
fn js_math_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

/// `Math.min(a, b)` JS: NaN menular.
fn js_math_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// Nilai number ke JSON yang formatnya pasti sama JSON.stringify JS;
/// None = fallback. NaN/Infinity diserialisasi JS sebagai null.
fn number_json(n: f64) -> Option<Value> {
    if n.is_nan() || n.is_infinite() {
        return Some(Value::Null);
    }
    if n == 0.0 {
        return Some(Value::from(0));
    }
    if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 {
        return Some(Value::from(n as i64));
    }
    let v = serde_json::Number::from_f64(n).map(Value::Number)?;
    json_js_stringify_safe(&v).then_some(v)
}

/// `Number(config[key] ?? default)` JS. Array/objek -> None (tidak
/// tercermin). String memakai parser Number() ECMAScript (pxpipe).
fn config_number(config: &Value, key: &str, default: f64) -> Option<f64> {
    let obj = config.as_object()?;
    match obj.get(key) {
        None | Some(Value::Null) => Some(default),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Number(n)) => Some(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => Some(parse_js_number(s).unwrap_or(f64::NAN)),
        Some(Value::Array(_)) | Some(Value::Object(_)) => None,
    }
}

/// `Array.isArray(parseJson(r.escalations, [])) && esc.length > 0`.
/// None = JSON tak tercerminkan -> fallback.
fn escalation_present(raw: Option<&Value>) -> Option<bool> {
    match raw {
        None | Some(Value::Null) => Some(false),
        Some(Value::String(s)) => match parse_stored_json(s) {
            Err(()) => None,
            Ok(None) => Some(false),
            Ok(Some(v)) => {
                if !json_js_stringify_safe(&v) {
                    return None;
                }
                Some(matches!(v, Value::Array(ref items) if !items.is_empty()))
            }
        },
        Some(other) => {
            if !json_js_stringify_safe(other) {
                return None;
            }
            Some(matches!(other, Value::Array(items) if !items.is_empty()))
        }
    }
}

/// `s.n ? Math.round((s.part / s.n) * 1000) / 1000 : null`.
fn rate(part: usize, n: usize) -> Option<f64> {
    if n == 0 {
        None
    } else {
        Some(js_math_round((part as f64 / n as f64) * 1000.0) / 1000.0)
    }
}

fn tier_json(s: &TierStats) -> Option<Value> {
    let esc_rate = rate(s.escalated, s.n);
    let fail_rate = rate(s.failed, s.n);
    let mut m = Map::new();
    m.insert("n".into(), Value::from(s.n as u64));
    m.insert("escalated".into(), Value::from(s.escalated as u64));
    m.insert("failed".into(), Value::from(s.failed as u64));
    m.insert(
        "escalationRate".into(),
        match esc_rate {
            Some(v) => number_json(v)?,
            None => Value::Null,
        },
    );
    m.insert(
        "failureRate".into(),
        match fail_rate {
            Some(v) => number_json(v)?,
            None => Value::Null,
        },
    );
    Some(Value::Object(m))
}

fn analysis_json(
    samples: usize,
    per_tier: Value,
    proposals: &[Proposal],
    note: String,
) -> Option<Value> {
    let mut out = Map::new();
    out.insert("samples".into(), Value::from(samples as u64));
    out.insert("perTier".into(), per_tier);
    let mut arr = Vec::with_capacity(proposals.len());
    for p in proposals {
        let mut m = Map::new();
        m.insert("field".into(), Value::String(p.field.to_string()));
        m.insert("from".into(), number_json(p.from)?);
        m.insert("to".into(), number_json(p.to)?);
        m.insert("reason".into(), Value::String(p.reason.clone()));
        m.insert("severity".into(), number_json(p.severity)?);
        arr.push(Value::Object(m));
    }
    out.insert("proposals".into(), Value::Array(arr));
    out.insert("note".into(), Value::String(note));
    Some(Value::Object(out))
}

/// `analyzeDecisions(rows, config)` JS persis. None = nilai config/JSON
/// tidak tercermin -> fallback Node.
pub fn analyze_decisions(rows: &[Value], config: &Value) -> Option<Value> {
    let min_samples = config_number(config, "autoTuneMinSamples", DEFAULT_MIN_SAMPLES)?;
    let step = config_number(config, "autoTuneMaxStep", DEFAULT_MAX_STEP)?;
    let light_max = config_number(config, "lightMax", DEFAULT_LIGHT_MAX)?;
    let heavy_min = config_number(config, "heavyMin", DEFAULT_HEAVY_MIN)?;

    let mut light = TierStats::default();
    let mut medium = TierStats::default();
    let mut heavy = TierStats::default();
    for row in rows {
        let Some(tier) = row.get("tier").and_then(Value::as_str) else {
            continue;
        };
        let stat = match tier {
            "light" => &mut light,
            "medium" => &mut medium,
            "heavy" => &mut heavy,
            _ => continue,
        };
        stat.n += 1;
        if escalation_present(row.get("escalations"))? {
            stat.escalated += 1;
        }
        if matches!(
            row.get("outcome").and_then(Value::as_str),
            Some("all_failed") | Some("no_candidate")
        ) {
            stat.failed += 1;
        }
    }

    let light_esc = rate(light.escalated, light.n);
    let light_fail = rate(light.failed, light.n);
    let medium_esc = rate(medium.escalated, medium.n);
    let medium_fail = rate(medium.failed, medium.n);
    let mut per_tier = Map::new();
    per_tier.insert("light".into(), tier_json(&light)?);
    per_tier.insert("medium".into(), tier_json(&medium)?);
    per_tier.insert("heavy".into(), tier_json(&heavy)?);
    let per_tier = Value::Object(per_tier);

    let samples = rows.len();
    let mut proposals: Vec<Proposal> = Vec::new();
    if (samples as f64) < min_samples {
        let note = format!(
            "Sampel belum cukup ({}/{} keputusan live) — auto-tune tidak mengusulkan apa pun.",
            samples,
            js_number_text(min_samples)
        );
        return analysis_json(samples, per_tier, &proposals, note);
    }

    // Aturan 1: terlalu banyak request ringan yang naik → turunkan
    // lightMax.
    if light.n >= PER_TIER_MIN {
        let esc = light_esc?;
        if esc > ESCALATION_HIGH {
            proposals.push(Proposal {
                field: "lightMax",
                from: light_max,
                to: js_math_max(20.0, light_max - step),
                reason: format!(
                    "{}% request ringan naik tingkat (ambang {}%) — skor aturan meremehkan tugas.",
                    js_number_text(js_math_round(esc * 100.0)),
                    js_number_text(ESCALATION_HIGH * 100.0)
                ),
                severity: esc - ESCALATION_HIGH,
            });
        } else if esc < ESCALATION_LOW && light_fail? < 0.1 {
            proposals.push(Proposal {
                field: "lightMax",
                from: light_max,
                to: js_math_min(heavy_min - 15.0, light_max + step),
                reason: format!(
                    "Hanya {}% request ringan naik tingkat dan gagal <10% — ambang ringan bisa dinaikkan (lebih hemat).",
                    js_number_text(js_math_round(esc * 100.0))
                ),
                severity: ESCALATION_LOW - esc,
            });
        }
    }
    // Aturan 2: terlalu banyak request menengah yang naik ke berat →
    // turunkan heavyMin.
    if medium.n >= PER_TIER_MIN {
        let esc = medium_esc?;
        if esc > ESCALATION_HIGH {
            proposals.push(Proposal {
                field: "heavyMin",
                from: heavy_min,
                to: js_math_max(light_max + 15.0, heavy_min - step),
                reason: format!(
                    "{}% request menengah naik ke berat — skor aturan meremehkan tugas menengah.",
                    js_number_text(js_math_round(esc * 100.0))
                ),
                severity: esc - ESCALATION_HIGH,
            });
        } else if esc < ESCALATION_LOW && medium_fail? < 0.1 {
            proposals.push(Proposal {
                field: "heavyMin",
                from: heavy_min,
                to: js_math_min(90.0, heavy_min + step),
                reason: format!(
                    "Hanya {}% request menengah naik ke berat dan gagal <10% — ambang berat bisa dinaikkan (lebih hemat).",
                    js_number_text(js_math_round(esc * 100.0))
                ),
                severity: ESCALATION_LOW - esc,
            });
        }
    }
    // Hanya satu aturan per penerapan: yang penyimpangannya terbesar.
    // Array.prototype.sort JS stabil; sort_by Rust juga stabil.
    proposals.sort_by(|a, b| {
        b.severity
            .partial_cmp(&a.severity)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let note = if proposals.is_empty() {
        "Tidak ada usulan — rasio eskalasi dalam batas wajar."
    } else {
        "Ada usulan penyesuaian (maks 1 diterapkan per run)."
    };
    analysis_json(samples, per_tier, &proposals, note.to_string())
}

/// `getAutoTuneHistory()`: `(await yurKv.get("autotune:history", [])) || []`
/// dalam try/catch -> []. None = nilai tak tercermin -> fallback Node.
fn history_value(stored: Result<Option<SqlScalar>, yur_db::DbError>) -> Option<Value> {
    let scalar = match stored {
        // try/catch JS -> [].
        Err(_) => return Some(Value::Array(Vec::new())),
        // Baris tidak ada -> fallback [].
        Ok(None) => return Some(Value::Array(Vec::new())),
        Ok(Some(s)) => s,
    };
    let parsed = match scalar {
        SqlScalar::Null => Value::Null,
        SqlScalar::Text(raw) => match parse_stored_json(&raw) {
            // JSON mungkin sah di JS tapi tak tercermin serde.
            Err(()) => return None,
            // JSON rusak -> parseJson fallback [].
            Ok(None) => Value::Null,
            Ok(Some(v)) => v,
        },
        SqlScalar::Integer(n) => {
            if n.unsigned_abs() > MAX_SAFE_INTEGER as u64 {
                return None;
            }
            Value::from(n)
        }
        SqlScalar::Real(f) => {
            if !f.is_finite() {
                return None;
            }
            number_json(f)?
        }
        // Driver JS memberi Buffer (Uint8Array) — tak dicerminkan.
        SqlScalar::Blob => return None,
    };
    if !json_js_stringify_safe(&parsed) {
        return None;
    }
    if !js_truthy(Some(&parsed)) {
        return Some(Value::Array(Vec::new()));
    }
    Some(js_ordered(&parsed))
}

/// Konversi SqlScalar ringan hasil `autotune_rows_since` ke nilai JSON.
fn scalar_json(v: yur_db::SqlScalar) -> Value {
    match v {
        SqlScalar::Null | SqlScalar::Blob => Value::Null,
        SqlScalar::Integer(n) => Value::from(n),
        SqlScalar::Real(f) => serde_json::Number::from_f64(f)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        SqlScalar::Text(s) => Value::String(s),
    }
}

/// GET /api/yur/routing/autotune: getAutoTuneAnalysis() +
/// getAutoTuneHistory() -> `{ ...analysis, history }` (urutan kunci
/// samples, perTier, proposals, note, days, mode, current, history).
pub fn route_response(db: &YurDb, now_ms: i64) -> RouteOutcome {
    // getRoutingConfig(): error baca -> default (catch); nilai tak
    // tercermin -> fallback Node.
    let config = match db.kv_get_scalar(ROUTING_SCOPE, ROUTING_CONFIG_KEY) {
        Ok(stored) => match merged_config(stored) {
            Some(v) => v,
            None => return RouteOutcome::Fallback,
        },
        Err(_) => match default_config() {
            Some(v) => v,
            None => return RouteOutcome::Fallback,
        },
    };
    let Some(since_ms) = now_ms.checked_sub(DAYS * 86_400_000) else {
        return RouteOutcome::Fallback;
    };
    let since = iso_z_ms(since_ms);
    // listRoutingDecisions({ mode: "live", limit: 5000, since })
    // .catch(() => []). `autotune_rows_since` memindai seluruh kolom
    // (BLOB/angka tak aman/REAL/teks non-UTF8 -> None) tapi hanya
    // mengalokasikan tier/escalations/outcome, kolom yang memengaruhi
    // analyzeDecisions.
    let rows = match db.autotune_rows_since("live", &since, MAX_ROWS) {
        Ok(Some(raw)) => {
            let mut rows = Vec::with_capacity(raw.len());
            for r in raw {
                let mut m = Map::new();
                m.insert("tier".into(), scalar_json(r.tier));
                m.insert("escalations".into(), scalar_json(r.escalations));
                m.insert("outcome".into(), scalar_json(r.outcome));
                rows.push(Value::Object(m));
            }
            rows
        }
        Ok(None) => return RouteOutcome::Fallback,
        Err(_) => Vec::new(),
    };
    let Some(analysis) = analyze_decisions(&rows, &config) else {
        return RouteOutcome::Fallback;
    };
    let history = match history_value(db.kv_get_scalar(ROUTING_SCOPE, AUTOTUNE_HISTORY_KEY)) {
        Some(v) => v,
        None => return RouteOutcome::Fallback,
    };
    let mode = match config.get("autoTuneMode") {
        Some(v) if js_truthy(Some(v)) => v.clone(),
        _ => Value::String("suggest".into()),
    };
    let mut current = Map::new();
    current.insert(
        "lightMax".into(),
        config.get("lightMax").cloned().unwrap_or(Value::Null),
    );
    current.insert(
        "heavyMin".into(),
        config.get("heavyMin").cloned().unwrap_or(Value::Null),
    );
    let mut out = match analysis {
        Value::Object(map) => map,
        _ => return RouteOutcome::Fallback,
    };
    out.insert("days".into(), Value::from(DAYS));
    out.insert("mode".into(), mode);
    out.insert("current".into(), Value::Object(current));
    out.insert("history".into(), history);
    let value = Value::Object(out);
    if !json_js_stringify_safe(&value) {
        return RouteOutcome::Fallback;
    }
    RouteOutcome::Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn keys(v: &Value) -> Vec<&str> {
        v.as_object().unwrap().keys().map(String::as_str).collect()
    }

    fn row(tier: &str, escalated: bool, outcome: &str) -> Value {
        json!({
            "tier": tier,
            "escalations": if escalated { json!([{"from": tier, "to": "medium"}]) } else { json!([]) },
            "outcome": outcome,
        })
    }

    #[test]
    fn sampel_kurang_early_return_dan_urutan_kunci() {
        let cfg = json!({});
        let rows: Vec<Value> = (0..10).map(|_| row("light", true, "ok")).collect();
        let v = analyze_decisions(&rows, &cfg).unwrap();
        assert_eq!(keys(&v), ["samples", "perTier", "proposals", "note"]);
        assert_eq!(v["samples"], json!(10));
        assert_eq!(v["proposals"], json!([]));
        assert_eq!(
            v["note"],
            json!(
                "Sampel belum cukup (10/50 keputusan live) — auto-tune tidak mengusulkan apa pun."
            )
        );
        assert_eq!(
            keys(&v["perTier"]["light"]),
            ["n", "escalated", "failed", "escalationRate", "failureRate"]
        );
        assert_eq!(
            v["perTier"]["light"],
            json!({"n": 10, "escalated": 10, "failed": 0, "escalationRate": 1, "failureRate": 0})
        );
        // n=0 -> rate null persis JS.
        assert_eq!(v["perTier"]["medium"]["escalationRate"], Value::Null);
        assert_eq!(v["perTier"]["heavy"]["failureRate"], Value::Null);
    }

    #[test]
    fn eskalasi_ringan_tinggi_turunkan_light_max() {
        let mut rows = Vec::new();
        for _ in 0..40 {
            rows.push(row("light", true, "ok"));
        }
        for _ in 0..10 {
            rows.push(row("light", false, "ok"));
        }
        for _ in 0..25 {
            rows.push(row("medium", false, "ok"));
        }
        let v = analyze_decisions(&rows, &json!({})).unwrap();
        assert_eq!(v["perTier"]["light"]["escalationRate"], json!(0.8));
        assert_eq!(v["proposals"].as_array().unwrap().len(), 2);
        // light severity 0.5 > medium 0.05 -> lightMax dulu.
        assert_eq!(
            serde_json::to_string(&v["proposals"][0]).unwrap(),
            r#"{"field":"lightMax","from":40,"to":35,"reason":"80% request ringan naik tingkat (ambang 30%) — skor aturan meremehkan tugas.","severity":0.5}"#
        );
        assert_eq!(v["proposals"][1]["field"], json!("heavyMin"));
        assert_eq!(v["proposals"][1]["to"], json!(75));
        assert_eq!(
            v["note"],
            json!("Ada usulan penyesuaian (maks 1 diterapkan per run).")
        );
    }

    #[test]
    fn rasio_rendah_naikkan_ambang_dengan_batas() {
        let mut rows = Vec::new();
        for _ in 0..60 {
            rows.push(row("light", false, "ok"));
        }
        for _ in 0..25 {
            rows.push(row("medium", false, "ok"));
        }
        let v = analyze_decisions(&rows, &json!({"lightMax": 55, "heavyMin": 70})).unwrap();
        // Math.min(heavyMin - 15, lightMax + step) = min(55, 60) = 55.
        assert_eq!(v["proposals"][0]["field"], json!("lightMax"));
        assert_eq!(v["proposals"][0]["from"], json!(55));
        assert_eq!(v["proposals"][0]["to"], json!(55));
        assert_eq!(v["proposals"][1]["field"], json!("heavyMin"));
        // Math.min(90, heavyMin + step) = 75.
        assert_eq!(v["proposals"][1]["to"], json!(75));
        assert_eq!(
            v["proposals"][0]["reason"],
            json!("Hanya 0% request ringan naik tingkat dan gagal <10% — ambang ringan bisa dinaikkan (lebih hemat).")
        );
    }

    #[test]
    fn batas_bawah_dan_failure_rate() {
        let mut rows = Vec::new();
        for _ in 0..20 {
            rows.push(row("light", true, "all_failed"));
        }
        let v =
            analyze_decisions(&rows, &json!({"lightMax": 22, "autoTuneMinSamples": 0})).unwrap();
        assert_eq!(v["proposals"][0]["to"], json!(20));
        assert_eq!(v["perTier"]["light"]["failureRate"], json!(1));

        // 1 gagal dari 20 = 0.05 < 0.1 masih boleh naik; 2 gagal = 0.1 tidak.
        let mut twenty: Vec<Value> = (0..20).map(|_| row("light", false, "ok")).collect();
        twenty[0] = row("light", false, "no_candidate");
        let ok = analyze_decisions(&twenty, &json!({"autoTuneMinSamples": 0})).unwrap();
        assert_eq!(ok["proposals"].as_array().unwrap().len(), 1);
        twenty[1] = row("light", false, "all_failed");
        let no = analyze_decisions(&twenty, &json!({"autoTuneMinSamples": 0})).unwrap();
        assert_eq!(no["proposals"], json!([]));
        assert_eq!(
            no["note"],
            json!("Tidak ada usulan — rasio eskalasi dalam batas wajar.")
        );
    }

    #[test]
    fn menengah_tinggi_dan_urutan_stabil() {
        let mut rows = Vec::new();
        for _ in 0..25 {
            rows.push(row("light", true, "ok"));
        }
        for _ in 0..25 {
            rows.push(row("medium", true, "ok"));
        }
        let v = analyze_decisions(&rows, &json!({})).unwrap();
        // Severity sama -> urutan push stabil: lightMax lalu heavyMin.
        assert_eq!(v["proposals"][0]["field"], json!("lightMax"));
        assert_eq!(v["proposals"][1]["field"], json!("heavyMin"));
        assert_eq!(v["proposals"][1]["to"], json!(65));
    }

    #[test]
    fn tipe_tier_asing_dan_eskalasi_rusak() {
        let rows = vec![
            json!({"tier": "ringan", "escalations": "[1]"}),
            json!({"tier": 1}),
            json!({"tier": "toString"}),
            json!({"tier": "light", "escalations": "{rusak"}),
            json!({"tier": "light", "escalations": "{\"a\":1}"}),
            json!({"tier": "light", "escalations": null}),
            json!({"tier": "light", "escalations": ""}),
        ];
        let v = analyze_decisions(&rows, &json!({})).unwrap();
        assert_eq!(v["samples"], json!(7));
        assert_eq!(v["perTier"]["light"]["n"], json!(4));
        assert_eq!(v["perTier"]["light"]["escalated"], json!(0));
    }

    #[test]
    fn json_eskalasi_tak_tercerminkan_fallback() {
        let rows = vec![json!({"tier": "light", "escalations": "[1.0]"})];
        assert!(analyze_decisions(&rows, &json!({})).is_none());
        let rows = vec![json!({"tier": "light", "escalations": "{\"x\":1e999}"})];
        assert!(analyze_decisions(&rows, &json!({})).is_none());
    }

    #[test]
    fn config_aneh_nan_infinity_dan_string() {
        // minSamples string "5", step string "2", lightMax 30, heavyMin 80.
        let mut rows: Vec<Value> = (0..5).map(|_| row("light", true, "ok")).collect();
        rows.extend((0..20).map(|_| row("light", true, "ok")));
        // 25 baris light, 25 eskalasi = 1.0 -> severity 0.7.
        let rows: Vec<Value> = (0..25).map(|_| row("light", true, "ok")).collect();
        let v = analyze_decisions(
            &rows,
            &json!({"autoTuneMinSamples": "100", "autoTuneMaxStep": "2", "lightMax": "30", "heavyMin": 80}),
        )
        .unwrap();
        // samples 25 < 100 -> early return, minSamples tampil "100".
        assert_eq!(
            v["note"],
            json!(
                "Sampel belum cukup (25/100 keputusan live) — auto-tune tidak mengusulkan apa pun."
            )
        );
        let v2 = analyze_decisions(
            &rows,
            &json!({"autoTuneMinSamples": 0, "autoTuneMaxStep": "2", "lightMax": "30"}),
        )
        .unwrap();
        assert_eq!(v2["proposals"][0]["from"], json!(30));
        assert_eq!(v2["proposals"][0]["to"], json!(28));

        // null ?? 50 -> default 50 -> early return.
        let v2b = analyze_decisions(&rows, &json!({"autoTuneMinSamples": null})).unwrap();
        assert_eq!(
            v2b["note"],
            json!(
                "Sampel belum cukup (25/50 keputusan live) — auto-tune tidak mengusulkan apa pun."
            )
        );

        // minSamples NaN (string bukan angka) -> samples < NaN false ->
        // lanjut usulan; note tidak early return.
        let rows: Vec<Value> = (0..20).map(|_| row("light", true, "ok")).collect();
        let v3 = analyze_decisions(&rows, &json!({"autoTuneMinSamples": "abc"})).unwrap();
        assert_eq!(v3["proposals"].as_array().unwrap().len(), 1);

        // Infinity dari string "Infinity" -> early return dengan teks
        // "Infinity".
        let v4 = analyze_decisions(&rows, &json!({"autoTuneMinSamples": "Infinity"})).unwrap();
        assert_eq!(
            v4["note"],
            json!("Sampel belum cukup (20/Infinity keputusan live) — auto-tune tidak mengusulkan apa pun.")
        );

        // lightMax string non-angka -> from null, to null (JSON.stringify
        // NaN), severity tetap finite.
        let v5 =
            analyze_decisions(&rows, &json!({"lightMax": "x", "autoTuneMinSamples": 0})).unwrap();
        assert_eq!(v5["proposals"][0]["from"], Value::Null);
        assert_eq!(v5["proposals"][0]["to"], Value::Null);
        assert_eq!(v5["proposals"][0]["severity"], json!(0.7));
    }

    #[test]
    fn config_array_atau_objek_fallback() {
        let rows = vec![row("light", true, "ok")];
        assert!(analyze_decisions(&rows, &json!({"lightMax": [1]})).is_none());
        assert!(analyze_decisions(&rows, &json!({"autoTuneMaxStep": {}})).is_none());
    }

    #[test]
    fn riwayat_history_semua_bentuk_scalar() {
        let empty = json!([]);
        assert_eq!(history_value(Ok(None)).unwrap(), empty);
        assert_eq!(
            history_value(Err(yur_db::DbError::Schema("x".into()))).unwrap(),
            empty
        );
        assert_eq!(history_value(Ok(Some(SqlScalar::Null))).unwrap(), empty);
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text("rusak".into())))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text("null".into())))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text("0".into())))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text("\"\"".into())))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text("[]".into())))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Integer(0)))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Real(0.0)))).unwrap(),
            empty
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text(
                r#"[{"field":"lightMax","from":40,"to":35}]"#.into()
            ))))
            .unwrap(),
            json!([{"field": "lightMax", "from": 40, "to": 35}])
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Text(r#"{"2":2,"b":1}"#.into())))).unwrap(),
            json!({"2": 2, "b": 1})
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Integer(5)))).unwrap(),
            json!(5)
        );
        assert_eq!(
            history_value(Ok(Some(SqlScalar::Real(1.5)))).unwrap(),
            json!(1.5)
        );
        // Tak tercermin -> None fallback.
        assert!(history_value(Ok(Some(SqlScalar::Blob))).is_none());
        assert!(history_value(Ok(Some(SqlScalar::Integer(9_007_199_254_740_992)))).is_none());
        assert!(history_value(Ok(Some(SqlScalar::Real(f64::INFINITY)))).is_none());
        assert!(history_value(Ok(Some(SqlScalar::Text(r#"[{"x":1.0}]"#.into())))).is_none());
        assert!(history_value(Ok(Some(SqlScalar::Text(r#"[{"x":1e999}]"#.into())))).is_none());
        assert!(history_value(Ok(Some(SqlScalar::Text(r#"["\ud800"]"#.into())))).is_none());
    }
}
