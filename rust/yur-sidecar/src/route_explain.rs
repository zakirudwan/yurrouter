//! Batch API #33: GET /api/yur/route-explain?id= read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/route-explain/route.js +
//! src/lib/yur/routeExplain.js (getRouteExplanation /
//! explainFromRoutingLog):
//! - `?id=` kosong atau `Number(id)` NaN -> 400
//!   `{ error: "Parameter id (decisionId) wajib" }`
//! - `getRoutingDecision(Number(id))` tidak ada -> 404
//!   `{ error: "Keputusan routing tidak ditemukan" }`
//! - health 24h model terpilih (`actualModel || chosenModel`) bila
//!   berbentuk `provider/model` (provider & model tidak kosong);
//!   diambil dari yurHealthRollup dengan since `now - 24h` per jam.
//! - `explainFromRoutingLog(row, health)`: struct penjelasan
//!   rekonstruksi + steps + alternatives + judge + catatan.
//!
//! Kasus yang tidak bisa dicerminkan persis (id non-finite/raksasa,
//! nilai DB tak aman, tabel hilang) -> Fallback Node utuh.

use serde_json::{json, Map, Value};
use yur_db::YurDb;

use crate::api::js_truthy;
use crate::health;
use crate::pxpipe::js_number;
use crate::routing_decisions;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const ROUTE_EXPLAIN_VERSION: i64 = 1;
const ERR_BAD_ID: &str = "Parameter id (decisionId) wajib";
const ERR_NOT_FOUND: &str = "Keputusan routing tidak ditemukan";
const NOTE_SHADOW: &str = "Bayangan (yang AKAN dipilih smart routing bila request itu lewat auto/smart) — direkam langsung saat memilih. Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.";
const NOTE_RECORDED: &str = "Direkam langsung strategi saat memilih (Fase C). Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.";
const NOTE_RECONSTRUCTED: &str = "Rekonstruksi post-hoc dari yurRoutingLog (baris lama tanpa strategy eksplisit dan/atau tanpa whyNot alternatif). Health = kondisi 24 jam terakhir, bukan snapshot saat keputusan.";

pub enum RouteOutcome {
    Ok(Value),
    BadRequest(&'static str),
    NotFound(&'static str),
    Fallback,
}

/// `getRouteExplanation(id)` + route GET /api/yur/route-explain.
pub fn route_response(db: &YurDb, query: Option<&str>, now_ms: i64) -> RouteOutcome {
    let Some(id_raw) = crate::query_param(query, "id") else {
        return RouteOutcome::BadRequest(ERR_BAD_ID);
    };
    if id_raw.is_empty() {
        return RouteOutcome::BadRequest(ERR_BAD_ID);
    }
    // `Number(id)` JS: None dari js_number = pasti NaN di JS.
    let id = match js_number(&id_raw) {
        Some(n) if !n.is_nan() => n,
        _ => return RouteOutcome::BadRequest(ERR_BAD_ID),
    };
    // Infinity / di luar safe integer: perilaku bind SQLite tidak
    // dicerminkan di sini -> Node utuh.
    if !id.is_finite() || id.abs() > MAX_SAFE_INTEGER {
        return RouteOutcome::Fallback;
    }
    let row = match routing_decisions::lookup_outcome(db.routing_decision_row(id)) {
        Ok(Some(row)) => row,
        Ok(None) => return RouteOutcome::NotFound(ERR_NOT_FOUND),
        Err(()) => return RouteOutcome::Fallback,
    };
    let Some(mapped) = routing_decisions::map_decision(row) else {
        return RouteOutcome::Fallback;
    };
    let health = match health_lookup(db, &mapped, now_ms) {
        HealthLookup::Skipped => None,
        HealthLookup::Summary(v) => Some(v),
        HealthLookup::NotFound => return RouteOutcome::NotFound(ERR_NOT_FOUND),
        HealthLookup::Fallback => return RouteOutcome::Fallback,
    };
    match explain_from_routing_log(&mapped, health.as_ref()) {
        Some(v) => RouteOutcome::Ok(v),
        None => RouteOutcome::Fallback,
    }
}

enum HealthLookup {
    Skipped,
    Summary(Value),
    NotFound,
    Fallback,
}

/// `getHealthStats({provider, model, range: "24h"})` untuk `chosen =
/// row.actualModel || row.chosenModel` yang berbentuk `provider/model`.
fn health_lookup(db: &YurDb, row: &Value, now_ms: i64) -> HealthLookup {
    let chosen = match row.get("actualModel") {
        Some(v) if js_truthy(Some(v)) => v,
        _ => match row.get("chosenModel") {
            Some(v) if js_truthy(Some(v)) => v,
            _ => return HealthLookup::Skipped,
        },
    };
    // JS `chosen.includes("/")` pada non-string melempar TypeError ->
    // ditangkap getRouteExplanation -> null -> route 404.
    let Value::String(chosen) = chosen else {
        return HealthLookup::NotFound;
    };
    let Some((provider, model)) = chosen.split_once('/') else {
        return HealthLookup::Skipped;
    };
    // getHealthStats: `if (!provider || !model) return null`.
    if provider.is_empty() || model.is_empty() {
        return HealthLookup::Skipped;
    }
    let since = health::since_bucket_hour(health::HEALTH_RANGES[1].1, now_ms);
    let provider = crate::strip_nul(provider);
    let model = crate::strip_nul(model);
    let rows = match db.health_rollup_rows(Some(&provider), Some(&model), since) {
        Ok(Some(rows)) => rows,
        _ => return HealthLookup::Fallback,
    };
    let Some(parsed) = health::parse_rows(&rows) else {
        return HealthLookup::Fallback;
    };
    match health::route_explain_health(&parsed) {
        Some(v) => HealthLookup::Summary(v),
        None => HealthLookup::Fallback,
    }
}

/// `x ?? null`: kunci absen / null -> null; nilai lain apa adanya.
fn nullish(row: &Value, key: &str) -> Value {
    match row.get(key) {
        None | Some(Value::Null) => Value::Null,
        Some(v) => v.clone(),
    }
}

/// `x || null`: nilai falsy JS -> null.
fn or_null(row: &Value, key: &str) -> Value {
    match row.get(key) {
        Some(v) if js_truthy(Some(v)) => v.clone(),
        _ => Value::Null,
    }
}

/// `x?.key ?? null` untuk elemen yang mungkin bukan objek.
fn prop_nullish(v: &Value, key: &str) -> Value {
    match v {
        Value::Object(map) => match map.get(key) {
            None | Some(Value::Null) => Value::Null,
            Some(v) => v.clone(),
        },
        _ => Value::Null,
    }
}

/// `String(x)` JS untuk nilai hasil JSON.parse.
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::Null => "null".into(),
        Value::Array(items) => items
            .iter()
            .map(|i| {
                if i.is_null() {
                    String::new()
                } else {
                    js_string(i)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `!==` JS untuk dua nilai hasil JSON.parse: objek/array selalu
/// referensi berbeda (dari tree parse berbeda), skalar banding nilai.
fn js_strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Object(_), _) | (_, Value::Object(_)) => false,
        (Value::Array(_), _) | (_, Value::Array(_)) => false,
        _ => a == b,
    }
}

/// `row.actualModel || row.chosenModel || null`.
fn chosen_step_model(row: &Value) -> Value {
    match row.get("actualModel") {
        Some(v) if js_truthy(Some(v)) => v.clone(),
        _ => or_null(row, "chosenModel"),
    }
}

/// `explainFromRoutingLog(row, health)` JS.
pub fn explain_from_routing_log(row: &Value, health: Option<&Value>) -> Option<Value> {
    if !row.is_object() {
        return None;
    }
    let reasons: Vec<Value> = match row.get("reasons") {
        Some(Value::Array(items)) => items
            .iter()
            .map(|text| {
                let mut m = Map::new();
                m.insert("text".into(), Value::String(js_string(text)));
                Value::Object(m)
            })
            .collect(),
        _ => Vec::new(),
    };
    let escalations: &[Value] = match row.get("escalations") {
        Some(Value::Array(items)) => items.as_slice(),
        _ => &[],
    };
    let mut steps: Vec<Value> = match row.get("steps") {
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    };
    for e in escalations {
        let mut m = Map::new();
        m.insert("type".into(), json!("escalation"));
        m.insert("from".into(), prop_nullish(e, "from"));
        m.insert("to".into(), prop_nullish(e, "to"));
        m.insert("reason".into(), prop_nullish(e, "reason"));
        m.insert("at".into(), prop_nullish(e, "at"));
        steps.push(Value::Object(m));
    }
    {
        let mut m = Map::new();
        m.insert("type".into(), json!("chosen"));
        m.insert("model".into(), chosen_step_model(row));
        m.insert("outcome".into(), nullish(row, "outcome"));
        m.insert("latencyMs".into(), nullish(row, "latencyMs"));
        steps.push(Value::Object(m));
    }
    let chosen = or_null(row, "chosenModel");
    let mut alternatives: Vec<Value> = Vec::new();
    if let Some(Value::Array(cands)) = row.get("candidates") {
        for c in cands {
            let Value::Object(map) = c else {
                continue;
            };
            let Some(model) = map.get("model") else {
                continue;
            };
            if !js_truthy(Some(model)) || js_strict_eq(model, &chosen) {
                continue;
            }
            let mut alt = Map::new();
            alt.insert("model".into(), model.clone());
            alt.insert("tier".into(), prop_nullish(c, "tier"));
            let why_not = match map.get("reason") {
                Some(v) if !v.is_null() => v.clone(),
                _ => prop_nullish(c, "whyNot"),
            };
            alt.insert("whyNot".into(), why_not);
            alternatives.push(Value::Object(alt));
        }
    }
    // Strategy: eksplisit, atau turunkan dari mode/tier (baris lama).
    let mode_shadow = row.get("mode") == Some(&Value::String("shadow".into()));
    let strategy = if js_truthy(row.get("strategy")) {
        row["strategy"].clone()
    } else if mode_shadow {
        json!("shadow")
    } else if row.get("mode") == Some(&Value::String("combo".into())) {
        json!("combo")
    } else if js_truthy(row.get("tier")) {
        json!("smart-ladder")
    } else {
        json!("unknown")
    };
    let complete = js_truthy(row.get("strategy"))
        && !reasons.is_empty()
        && alternatives.iter().all(|a| js_truthy(a.get("whyNot")));
    let judge = if js_truthy(row.get("judge")) {
        let j = row.get("judge").unwrap();
        let mut m = Map::new();
        m.insert("model".into(), prop_nullish(j, "model"));
        m.insert("tier".into(), prop_nullish(j, "tier"));
        let cached = match j {
            Value::Object(map) => js_truthy(map.get("cached")),
            _ => false,
        };
        m.insert("cached".into(), Value::Bool(cached));
        Value::Object(m)
    } else {
        Value::Null
    };
    let note = if complete {
        if mode_shadow {
            NOTE_SHADOW
        } else {
            NOTE_RECORDED
        }
    } else {
        NOTE_RECONSTRUCTED
    };
    let mode = match row.get("mode") {
        None | Some(Value::Null) => json!("live"),
        Some(v) => v.clone(),
    };
    let mut out = Map::new();
    out.insert("version".into(), json!(ROUTE_EXPLAIN_VERSION));
    out.insert("complete".into(), Value::Bool(complete));
    out.insert("decisionId".into(), nullish(row, "id"));
    out.insert("createdAt".into(), nullish(row, "createdAt"));
    out.insert("mode".into(), mode);
    out.insert("strategy".into(), strategy);
    out.insert("tier".into(), nullish(row, "tier"));
    out.insert("score".into(), nullish(row, "score"));
    out.insert("promptChars".into(), nullish(row, "promptChars"));
    out.insert("chosenModel".into(), or_null(row, "chosenModel"));
    out.insert("actualModel".into(), nullish(row, "actualModel"));
    out.insert("reasons".into(), Value::Array(reasons));
    out.insert("steps".into(), Value::Array(steps));
    out.insert("alternatives".into(), Value::Array(alternatives));
    out.insert("outcome".into(), nullish(row, "outcome"));
    out.insert("latencyMs".into(), nullish(row, "latencyMs"));
    out.insert("costMicroUsd".into(), nullish(row, "costMicroUsd"));
    out.insert("judge".into(), judge);
    out.insert("health".into(), health.cloned().unwrap_or(Value::Null));
    out.insert("note".into(), json!(note));
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explain_urutan_kunci_dan_rekonstruksi() {
        let row = json!({
            "id": 7, "createdAt": "2026-12-20T00:01:00.000Z",
            "mode": "shadow", "promptChars": 120, "score": 80,
            "tier": "ringan", "strategy": "direct",
            "reasons": "[\"skor\", 123, null, true, [\"a\", null, \"b\"], {\"x\":1}]",
            "steps": "[{\"x\":1}]",
            "candidates": "[{\"model\":\"p/m1\",\"tier\":\"a\",\"reason\":\"mahal\"},{\"model\":\"p/m2\",\"whyNot\":\"lambat\"},{\"model\":\"p/m3\"}]",
            "escalations": "[{\"from\":\"a\",\"to\":\"b\"}, null, \"x\"]",
            "chosenModel": "p/m1", "actualModel": "p/m2",
            "outcome": "ok", "latencyMs": 50, "costMicroUsd": 10,
            "judge": "{\"model\":\"j\",\"tier\":\"abu\",\"cached\":1}",
        });
        let row = routing_decisions::map_decision(row).unwrap();
        let health = json!({"status":"healthy","successRate":1,"p95LatencyMs":500,"requests":3});
        let out = explain_from_routing_log(&row, Some(&health)).unwrap();
        let keys: Vec<&str> = out
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "version",
                "complete",
                "decisionId",
                "createdAt",
                "mode",
                "strategy",
                "tier",
                "score",
                "promptChars",
                "chosenModel",
                "actualModel",
                "reasons",
                "steps",
                "alternatives",
                "outcome",
                "latencyMs",
                "costMicroUsd",
                "judge",
                "health",
                "note"
            ]
        );
        assert_eq!(out["complete"], false); // p/m2 tanpa whyNot
        assert_eq!(out["reasons"][1]["text"], "123");
        assert_eq!(out["reasons"][2]["text"], "null");
        assert_eq!(out["reasons"][3]["text"], "true");
        assert_eq!(out["reasons"][4]["text"], "a,,b");
        assert_eq!(out["reasons"][5]["text"], "[object Object]");
        assert_eq!(out["steps"].as_array().unwrap().len(), 5); // 1 tersimpan + 3 eskalasi + chosen
        assert_eq!(out["steps"][4]["from"], Value::Null);
        assert_eq!(out["steps"][4]["model"], "p/m2");
        // p/m1 = chosenModel terpilih -> disaring dari alternatives.
        assert_eq!(
            out["alternatives"],
            json!([
                {"model":"p/m2","tier":null,"whyNot":"lambat"},
                {"model":"p/m3","tier":null,"whyNot":null}
            ])
        );
        assert_eq!(
            out["judge"],
            json!({"model":"j","tier":"abu","cached":true})
        );

        // Lengkap + shadow -> note shadow.
        let row2 = routing_decisions::map_decision(json!({
            "id": 1, "mode": "shadow", "strategy": "smart",
            "reasons": "[\"a\"]", "candidates": "[]",
        }))
        .unwrap();
        let out2 = explain_from_routing_log(&row2, None).unwrap();
        assert_eq!(out2["complete"], true);
        assert_eq!(out2["note"], NOTE_SHADOW);
        assert_eq!(out2["alternatives"], json!([]));

        // Tanpa strategy: turunkan dari mode/tier.
        for (row, want) in [
            (json!({"id":1,"mode":"shadow"}), "shadow"),
            (json!({"id":1,"mode":"combo","tier":"x"}), "combo"),
            (json!({"id":1,"mode":"live","tier":"x"}), "smart-ladder"),
            (json!({"id":1,"mode":"live"}), "unknown"),
        ] {
            let mapped = routing_decisions::map_decision(row).unwrap();
            let out = explain_from_routing_log(&mapped, None).unwrap();
            assert_eq!(out["strategy"], want);
            assert_eq!(out["complete"], false);
            assert_eq!(out["note"], NOTE_RECONSTRUCTED);
        }

        // judge falsy -> null; judge truthy non-obj -> null fields.
        let mapped = routing_decisions::map_decision(json!({"id":1,"judge":"false"})).unwrap();
        let out = explain_from_routing_log(&mapped, None).unwrap();
        assert_eq!(out["judge"], Value::Null);
        let mapped = routing_decisions::map_decision(json!({"id":1,"judge":"[]"})).unwrap();
        let out = explain_from_routing_log(&mapped, None).unwrap();
        assert_eq!(
            out["judge"],
            json!({"model":null,"tier":null,"cached":false})
        );
    }

    #[test]
    fn js_string_coercion() {
        assert_eq!(js_string(&json!("x")), "x");
        assert_eq!(js_string(&json!(1.5)), "1.5");
        assert_eq!(js_string(&json!(null)), "null");
        assert_eq!(
            js_string(&json!([1, [2, null], {"a":1}])),
            "1,2,,[object Object]"
        );
    }

    #[test]
    fn id_number_subset() {
        assert!(js_number("abc").is_none());
        assert!(js_number("1_000").is_none());
        assert_eq!(js_number(" 1 "), Some(1.0));
        assert_eq!(js_number("Infinity"), Some(f64::INFINITY));
    }
}
