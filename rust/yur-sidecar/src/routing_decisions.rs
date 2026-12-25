//! Batch API #32: GET /api/yur/routing/decisions read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/routing/decisions/route.js GET +
//! src/lib/db/repos/yurRepo.js listRoutingDecisions /
//! getRoutingDecision / countRoutingDecisions:
//! - `?id=` truthy: `getRoutingDecision(Number(id))`, respons
//!   `{ decision: row }` (404 `{ error: "keputusan tidak ditemukan" }`)
//! - tanpa id: `mode = searchParams.get("mode") || null`,
//!   `limit = Math.max(1, Math.min(500, Number(param) || 100))`,
//!   lalu `listRoutingDecisions({ mode, limit })` + total +
//!   liveCount + shadowCount, respons
//!   `{ decisions, total, liveCount, shadowCount }`.
//!
//! Tiap baris memetakan `{ ...r, reasons: parseJson(r.reasons, []),
//! steps: parseJson(r.steps, []), candidates: parseJson(r.candidates,
//! []), escalations: parseJson(r.escalations, []), judge:
//! parseJson(r.judge, null) }`, urutan kunci kolom
//! `SELECT *` dipertahankan. Nilai yang tak bisa dicerminkan persis
//! (BLOB, angka di luar safe JS / format JSON.stringify beda, JSON
//! overflow/surrogate/terlalu dalam) -> None = fallback Node utuh.

use serde_json::{Map, Value};
use yur_db::ByIdRow;

use crate::api::js_ordered_mut;
use crate::pxpipe::js_number;
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};

const DEFAULT_LIMIT: f64 = 100.0;
const MAX_LIMIT: f64 = 500.0;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const JSON_KEYS: [&str; 5] = ["reasons", "steps", "candidates", "escalations", "judge"];

/// `Math.max(1, Math.min(500, Number(param) || 100))` subset
/// integer. None = tidak dicerminkan pasti (mis. fraksi `2.7` yang
/// di JS membuat SQLite LIMIT REAL error 500, atau `abc`/`NaN` yang
/// sengaja dilempar ke Node walau di JS jatuh ke default 100) ->
/// pemanggil fallback Node.
pub fn parse_limit(v: Option<&str>) -> Option<i64> {
    let n = match v {
        None => 0.0,
        Some(s) => js_number(s)?,
    };
    if n.is_nan() || n == 0.0 {
        return Some(DEFAULT_LIMIT as i64);
    }
    let clamped = n.clamp(1.0, MAX_LIMIT);
    if clamped.is_finite() && clamped.fract() == 0.0 {
        Some(clamped as i64)
    } else {
        None
    }
}

/// `Number(id)` untuk `?id=` truthy. Hanya angka finite aman yang
/// diikat; bentuk lain (NaN/Infinity/raksasa) -> None = fallback
/// Node utuh.
pub fn parse_id(v: &str) -> Option<f64> {
    let n = js_number(v)?;
    (n.is_finite() && n.abs() <= MAX_SAFE_INTEGER).then_some(n)
}

/// parseJson(nilai kolom, fallback) JS:
/// - NULL/missing -> fallback
/// - TEXT -> JSON.parse; rusak -> fallback; tak tercerminkan ->
///   None
/// - non-string -> nilai apa adanya
///
/// Hasil harus bisa di-stringify serde persis JSON.stringify JS.
fn parse_col(v: Option<Value>, fallback: Value) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(fallback),
        Some(Value::String(s)) => match parse_stored_json(&s) {
            Err(()) => None,
            Ok(None) => Some(fallback),
            Ok(Some(mut parsed)) => {
                if !json_js_stringify_safe(&parsed) {
                    return None;
                }
                js_ordered_mut(&mut parsed);
                Some(parsed)
            }
        },
        Some(mut other) => {
            if !json_js_stringify_safe(&other) {
                return None;
            }
            js_ordered_mut(&mut other);
            Some(other)
        }
    }
}

/// Baris yurRoutingLog -> `{ ...r, reasons, steps, candidates,
/// escalations, judge }` dengan parseJson per kolom. Kunci yang
/// sudah ada ditimpa di posisi yang sama; kunci yang tidak ada di
/// SELECT ditambahkan di ekor sesuai urutan literal JS.
pub fn map_decision(mut row: Value) -> Option<Value> {
    {
        let obj = row.as_object()?;
        // Pastikan objek punya semua field; insert dilakukan berurutan.
        let _ = obj;
    }
    for (key, fallback) in [
        ("reasons", Value::Array(Vec::new())),
        ("steps", Value::Array(Vec::new())),
        ("candidates", Value::Array(Vec::new())),
        ("escalations", Value::Array(Vec::new())),
        ("judge", Value::Null),
    ] {
        let raw = row.as_object_mut()?.get_mut(key).map(std::mem::take);
        let parsed = parse_col(raw, fallback)?;
        let obj = row.as_object_mut()?;
        obj.insert(key.to_string(), parsed);
    }
    // Seluruh baris (termasuk kolom non-JSON seperti latencyMs /
    // costMicroUsd) harus bisa di-stringify serde persis
    // JSON.stringify JS; kalau tidak -> fallback Node utuh.
    // Kolom JSON sudah divalidasi parse_col, jadi tidak dijalan ulang.
    {
        let obj = row.as_object()?;
        for (key, value) in obj {
            if !JSON_KEYS.contains(&key.as_str()) && !json_js_stringify_safe(value) {
                return None;
            }
        }
    }
    js_ordered_mut(&mut row);
    Some(row)
}

/// Respons daftar
/// `{ decisions, total, liveCount, shadowCount }` urutan kunci
/// persis route JS.
pub fn decisions_response(
    rows: Vec<Value>,
    total: i64,
    live_count: i64,
    shadow_count: i64,
) -> Option<Value> {
    let mut decisions = Vec::with_capacity(rows.len());
    for row in rows {
        decisions.push(map_decision(row)?);
    }
    let mut out = Map::new();
    out.insert("decisions".into(), Value::Array(decisions));
    out.insert("total".into(), Value::from(total));
    out.insert("liveCount".into(), Value::from(live_count));
    out.insert("shadowCount".into(), Value::from(shadow_count));
    Some(Value::Object(out))
}

/// Respons satu keputusan `{ decision: row }`.
pub fn decision_response(row: Value) -> Option<Value> {
    let decision = map_decision(row)?;
    let mut out = Map::new();
    out.insert("decision".into(), decision);
    Some(Value::Object(out))
}

/// Ubah hasil lookup DB menjadi keputusan route:
/// `Ok(Some(row))` = ditemukan, `Ok(None)` = tidak ada (404),
/// `Err(())` = fallback Node.
pub fn lookup_outcome(row: Result<ByIdRow, yur_db::DbError>) -> Result<Option<Value>, ()> {
    match row {
        Ok(ByIdRow::Found(v)) => Ok(Some(v)),
        Ok(ByIdRow::NotFound) => Ok(None),
        Ok(ByIdRow::Fallback) | Err(_) => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn limit_js_math() {
        assert_eq!(parse_limit(None), Some(100));
        assert_eq!(parse_limit(Some("")), Some(100));
        assert_eq!(parse_limit(Some("0")), Some(100));
        assert_eq!(parse_limit(Some("1")), Some(1));
        assert_eq!(parse_limit(Some("5.0")), Some(5));
        assert_eq!(parse_limit(Some("500")), Some(500));
        assert_eq!(parse_limit(Some("501")), Some(500));
        assert_eq!(parse_limit(Some("-5")), Some(1));
        assert_eq!(parse_limit(Some("Infinity")), Some(500));
        assert_eq!(parse_limit(Some("-Infinity")), Some(1));
        assert_eq!(parse_limit(Some("0x10")), Some(16));
        assert_eq!(parse_limit(Some("abc")), None);
        assert_eq!(parse_limit(Some("NaN")), None);
        assert_eq!(parse_limit(Some("2.7")), None);
    }

    #[test]
    fn id_number_subset() {
        assert_eq!(parse_id("1"), Some(1.0));
        assert_eq!(parse_id("1.0"), Some(1.0));
        assert_eq!(parse_id("0x10"), Some(16.0));
        assert_eq!(parse_id("1.5"), Some(1.5));
        assert_eq!(parse_id("abc"), None);
        assert_eq!(parse_id("Infinity"), None);
        assert_eq!(parse_id("9007199254740992"), None);
    }

    #[test]
    fn map_decision_parse_json_di_posisi_kolom() {
        let row = json!({
            "id": 7, "mode": "live",
            "reasons": "[\"a\"]", "steps": "{\"2\":2,\"b\":1}",
            "candidates": "{rusak", "escalations": null,
            "judge": "{\"x\":true}", "outcome": "ok"
        });
        let mapped = map_decision(row).unwrap();
        let text = serde_json::to_string(&mapped).unwrap();
        assert_eq!(
            text,
            r#"{"id":7,"mode":"live","reasons":["a"],"steps":{"2":2,"b":1},"candidates":[],"escalations":[],"judge":{"x":true},"outcome":"ok"}"#
        );

        let missing = json!({"id": 1});
        let mapped = map_decision(missing).unwrap();
        assert_eq!(
            serde_json::to_string(&mapped).unwrap(),
            r#"{"id":1,"reasons":[],"steps":[],"candidates":[],"escalations":[],"judge":null}"#
        );

        // Non-string SQLite: angka/boolean/objek? JSON disimpan apa adanya.
        let non_string = json!({"id": 1, "reasons": 123, "judge": true});
        let mapped = map_decision(non_string).unwrap();
        assert_eq!(mapped["reasons"], json!(123));
        assert_eq!(mapped["judge"], json!(true));

        // Angka yang formatnya beda dari JSON.stringify JS -> fallback.
        assert!(map_decision(json!({"id": 1, "reasons": "{\"x\":1.0}"})).is_none());
        assert!(map_decision(json!({"id": 1, "judge": "{\"x\":1e999}"})).is_none());
        assert!(map_decision(json!({"id": 1, "reasons": 1.0})).is_none());
        // Kolom non-JSON (bukan parseJson) juga divalidasi row-level:
        // 1e20/1e-6 format serde beda dari JSON.stringify JS.
        assert!(map_decision(json!({"id": 1, "latencyMs": 1e20})).is_none());
        assert!(map_decision(json!({"id": 1, "latencyMs": 1e-6})).is_none());
        assert!(decisions_response(vec![json!({"id": 1, "latencyMs": 1e20})], 1, 1, 0).is_none());
        assert!(decision_response(json!({"id": 1, "costMicroUsd": 1e-6})).is_none());
    }

    #[test]
    fn respons_urutan_kunci_dan_lookup() {
        let rows = vec![json!({"id": 2, "reasons": null}), json!({"id": 1})];
        let v = decisions_response(rows, 3, 2, 1).unwrap();
        let text = serde_json::to_string(&v).unwrap();
        assert_eq!(
            text,
            r#"{"decisions":[{"id":2,"reasons":[],"steps":[],"candidates":[],"escalations":[],"judge":null},{"id":1,"reasons":[],"steps":[],"candidates":[],"escalations":[],"judge":null}],"total":3,"liveCount":2,"shadowCount":1}"#
        );
        let detail = decision_response(json!({"id": 9, "judge": "null"})).unwrap();
        assert_eq!(detail["decision"]["id"], json!(9));
        assert_eq!(detail["decision"]["judge"], Value::Null);
        assert_eq!(lookup_outcome(Ok(ByIdRow::NotFound)), Ok(None));
        assert_eq!(lookup_outcome(Ok(ByIdRow::Fallback)), Err(()));
        assert_eq!(
            lookup_outcome(Err(yur_db::DbError::Schema("hilang".into()))),
            Err(())
        );
    }
}
