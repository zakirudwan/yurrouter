//! Batch API #31: GET /api/yur/evals read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/evals/route.js GET +
//! src/lib/db/repos/yurRepo.js listEvalResults +
//! src/lib/yur/evals.js getEvalConfig:
//! - provider/model = searchParams.get(...) || undefined (kosong ->
//!   tidak difilter)
//! - limit = Math.max(1, Math.min(200, Number(param) || 50));
//!   fraksi/NaN yang bukan hasil subset pasti -> None = fallback Node
//! - results = SELECT * FROM yurScanResults WHERE kind = 'eval' ...
//!   ORDER BY id DESC LIMIT ? lalu tiap baris `{ ...r, tests:
//!   parseJson(r.tests, null) }`
//! - config = { evalEnabled: cfg?.evalEnabled === true,
//!   evalBudgetTokens: Number(cfg?.evalBudgetTokens) || 2000,
//!   evalMaxQuestions: Number(cfg?.evalMaxQuestions) || 6 }
//!
//! Respons `{ results, config }` urutan kunci persis JSON.stringify.

use serde_json::{Map, Value};
use yur_db::SqlScalar;

use crate::api::js_ordered;
use crate::pxpipe::js_number;
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};

/// `Math.max(1, Math.min(200, Number(param) || 50))` subset yang
/// bertipe integer untuk SQLite LIMIT. None = tidak dicerminkan pasti
/// (mis. limit=abc / fraksi 2.7 yang di JS membuat SQLite error 500) ->
/// pemanggil fallback Node.
pub fn parse_limit(v: Option<&str>) -> Option<i64> {
    let n = match v {
        None => 0.0,
        Some(s) => js_number(s)?,
    };
    if n.is_nan() || n == 0.0 {
        return Some(50);
    }
    let clamped = n.clamp(1.0, 200.0);
    if clamped.is_finite() && clamped.fract() == 0.0 {
        Some(clamped as i64)
    } else {
        None
    }
}

/// parseJson(r.tests, null) JS:
/// - NULL -> null
/// - TEXT -> JSON.parse; rusak -> null; tidak tercerminkan (overflow/
///   surrogate/depth) -> None = fallback Node
/// - non-string -> nilai apa adanya
///
/// Hasil harus bisa di-stringify serde persis JSON.stringify JS.
fn parse_tests(v: Option<&Value>) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(Value::Null),
        Some(Value::String(s)) => match parse_stored_json(s) {
            Err(()) => None,
            Ok(None) => Some(Value::Null),
            Ok(Some(v)) => {
                if !json_js_stringify_safe(&v) {
                    return None;
                }
                Some(js_ordered(&v))
            }
        },
        Some(other) => {
            if !json_js_stringify_safe(other) {
                return None;
            }
            Some(js_ordered(other))
        }
    }
}

/// Row yurScanResults -> `{ ...r, tests: parseJson(r.tests, null) }`.
/// IndexMap::insert pada kunci yang sudah ada menimpa nilai di posisi
/// yang sama (urutan kolom `SELECT *` tetap), kunci baru di ekor.
pub fn map_row(mut row: Value) -> Option<Value> {
    let tests = {
        let obj = row.as_object()?;
        parse_tests(obj.get("tests"))?
    };
    let obj = row.as_object_mut()?;
    obj.insert("tests".into(), tests);
    Some(row)
}

/// Number(v) JS subset untuk nilai config: number, string numerik,
/// bool, null, atau missing. Array/objek -> None (fallback); string
/// yang bukan angka pasti NaN di JS.
fn config_to_number(v: Option<&Value>) -> Option<f64> {
    match v {
        None => Some(f64::NAN),
        Some(Value::Null) => Some(0.0),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Number(n)) => Some(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => Some(js_number(s).unwrap_or(f64::NAN)),
        Some(Value::Array(_)) | Some(Value::Object(_)) => None,
    }
}

/// Nilai number ke JSON yang formatnya pasti sama JS; None = fallback.
fn number_json(n: f64) -> Option<Value> {
    // JSON.stringify(Infinity) = null (JS Number truthy -> lolos ||).
    if n.is_nan() {
        return Some(Value::Null);
    }
    if n.is_infinite() {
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

/// getEvalConfig JS dari config routing hasil merge (atau default
/// bila kv tidak ada/rusak). None = nilai tidak dicerminkan -> fallback.
pub fn eval_config(config: &Value) -> Option<Value> {
    let obj = config.as_object()?;
    let eval_enabled = obj.get("evalEnabled") == Some(&Value::Bool(true));
    let budget = match config_to_number(obj.get("evalBudgetTokens"))? {
        n if n == 0.0 || n.is_nan() => 2000.0,
        n => n,
    };
    let max_q = match config_to_number(obj.get("evalMaxQuestions"))? {
        n if n == 0.0 || n.is_nan() => 6.0,
        n => n,
    };
    let mut out = Map::new();
    out.insert("evalEnabled".into(), Value::Bool(eval_enabled));
    out.insert("evalBudgetTokens".into(), number_json(budget)?);
    out.insert("evalMaxQuestions".into(), number_json(max_q)?);
    Some(Value::Object(out))
}

/// Respons lengkap `{ results, config }`:
/// - rows: baris yurScanResults yang sudah lewat rows_as_json_checked
/// - stored: scalar kv `yur`/`routing:config` (None = baris tidak ada)
///
/// None = fallback Node.
pub fn evals_response(rows: Vec<Value>, stored: Option<SqlScalar>) -> Option<Value> {
    let config_route = crate::routing_config::merged_config(stored)?;
    let config = eval_config(&config_route)?;
    let mut mapped = Vec::with_capacity(rows.len());
    for row in rows {
        mapped.push(map_row(row)?);
    }
    let mut out = Map::new();
    out.insert("results".into(), Value::Array(mapped));
    out.insert("config".into(), config);
    Some(js_ordered(&Value::Object(out)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routing_config::default_config;
    use serde_json::json;

    #[test]
    fn limit_js_math() {
        assert_eq!(parse_limit(None), Some(50));
        assert_eq!(parse_limit(Some("")), Some(50));
        assert_eq!(parse_limit(Some("0")), Some(50));
        // Bentuk di luar subset Number JS pasti -> fallback Node.
        assert_eq!(parse_limit(Some("abc")), None);
        assert_eq!(parse_limit(Some("NaN")), None);
        assert_eq!(parse_limit(Some("1")), Some(1));
        assert_eq!(parse_limit(Some("5.0")), Some(5));
        assert_eq!(parse_limit(Some("200")), Some(200));
        assert_eq!(parse_limit(Some("201")), Some(200));
        assert_eq!(parse_limit(Some("-3")), Some(1));
        assert_eq!(parse_limit(Some("Infinity")), Some(200));
        assert_eq!(parse_limit(Some("-Infinity")), Some(1));
        assert_eq!(parse_limit(Some("0x10")), Some(16));
        assert_eq!(parse_limit(Some(" 12 ")), Some(12));
        // Fraksi = SQLite LIMIT REAL (JS 500) -> fallback Node.
        assert_eq!(parse_limit(Some("2.7")), None);
    }

    #[test]
    fn map_row_menimpa_tests_di_posisi_kolom() {
        let row = json!({
            "id": 7, "provider": "p", "model": "m", "claimedModel": null,
            "kind": "eval", "verdict": "pass", "score": 80,
            "tests": "[{\"q\":1}]", "latencyMs": 5, "error": null,
            "createdAt": "t"
        });
        let mapped = map_row(row).unwrap();
        let keys: Vec<&str> = mapped
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "provider",
                "model",
                "claimedModel",
                "kind",
                "verdict",
                "score",
                "tests",
                "latencyMs",
                "error",
                "createdAt"
            ]
        );
        assert_eq!(mapped["tests"], json!([{"q": 1}]));

        let bad = json!({"id": 1, "tests": "{rusak"});
        assert_eq!(map_row(bad).unwrap()["tests"], Value::Null);
        let null = json!({"id": 1, "tests": null});
        assert_eq!(map_row(null).unwrap()["tests"], Value::Null);
        let num = json!({"id": 1, "tests": 123});
        assert_eq!(map_row(num).unwrap()["tests"], json!(123));
        // Kunci `tests` tak ada -> ditambahkan di ekor.
        let missing = json!({"id": 1});
        let mapped = map_row(missing).unwrap();
        assert_eq!(
            serde_json::to_string(&mapped).unwrap(),
            r#"{"id":1,"tests":null}"#
        );
        // Angka JSON yang formatnya beda serde -> fallback.
        assert!(map_row(json!({"id": 1, "tests": "{\"x\":1.0}"})).is_none());
        assert!(map_row(json!({"id": 1, "tests": "{\"x\":1e999}"})).is_none());
    }

    #[test]
    fn eval_config_konversi_js() {
        let cfg = |v: Value| {
            let base = default_config().unwrap();
            let mut obj = base.as_object().unwrap().clone();
            for (k, val) in v.as_object().unwrap() {
                obj.insert(k.clone(), val.clone());
            }
            eval_config(&Value::Object(obj)).unwrap()
        };
        let d = cfg(json!({}));
        assert_eq!(
            serde_json::to_string(&d).unwrap(),
            r#"{"evalEnabled":false,"evalBudgetTokens":2000,"evalMaxQuestions":6}"#
        );
        // evalEnabled hanya boolean true literal.
        assert_eq!(cfg(json!({"evalEnabled": true}))["evalEnabled"], true);
        assert_eq!(cfg(json!({"evalEnabled": 1}))["evalEnabled"], false);
        assert_eq!(cfg(json!({"evalEnabled": "true"}))["evalEnabled"], false);
        // Number(...) || default
        assert_eq!(
            cfg(json!({"evalBudgetTokens": "5000", "evalMaxQuestions": "3"})),
            json!({"evalEnabled": false, "evalBudgetTokens": 5000, "evalMaxQuestions": 3})
        );
        assert_eq!(
            cfg(json!({"evalBudgetTokens": 0, "evalMaxQuestions": "abc"})),
            json!({"evalEnabled": false, "evalBudgetTokens": 2000, "evalMaxQuestions": 6})
        );
        assert_eq!(
            cfg(json!({"evalBudgetTokens": true, "evalMaxQuestions": null}))["evalBudgetTokens"],
            json!(1)
        );
        assert_eq!(
            cfg(json!({"evalBudgetTokens": -50}))["evalBudgetTokens"],
            json!(-50)
        );
        assert_eq!(
            cfg(json!({"evalBudgetTokens": "Infinity"}))["evalBudgetTokens"],
            Value::Null
        );
        // Array/objek -> fallback.
        let base = default_config().unwrap();
        let mut obj = base.as_object().unwrap().clone();
        obj.insert("evalBudgetTokens".into(), json!([1]));
        assert!(eval_config(&Value::Object(obj)).is_none());
    }

    #[test]
    fn respons_urutan_dan_stored_config() {
        let row = json!({"id": 1, "tests": "{\"b\":1,\"2\":2}"});
        let stored = SqlScalar::Text(r#"{"evalEnabled":true,"evalBudgetTokens":123}"#.into());
        let out = evals_response(vec![row], Some(stored)).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            r#"{"results":[{"id":1,"tests":{"2":2,"b":1}}],"config":{"evalEnabled":true,"evalBudgetTokens":123,"evalMaxQuestions":6}}"#
        );
        let empty = evals_response(vec![], None).unwrap();
        assert_eq!(
            serde_json::to_string(&empty).unwrap(),
            r#"{"results":[],"config":{"evalEnabled":false,"evalBudgetTokens":2000,"evalMaxQuestions":6}}"#
        );
    }
}
