//! Batch API #50: GET /api/free-pool/catalog + GET /api/free-pool/sync
//! read-only (docs/rust-free-pool-spec.md). Cermin persis:
//! - `src/app/api/free-pool/catalog/route.js` (GET) +
//!   `rowToEntry`/`listFreeCatalogEntries` di
//!   `src/lib/db/repos/freePoolRepo.js`;
//! - `src/app/api/free-pool/sync/route.js` (GET) +
//!   `getFreePoolStatus` di `open-sse/services/freePool/service.js`.
//!
//! Hanya GET read-only. Nilai yang tidak bisa dicerminkan persis
//! (BLOB, integer di luar safe JS, REAL non-finite, JSON yang mungkin
//! sah di JS tapi tidak di serde, karakter provider yang sort-nya
//! beda dari localeCompare, kunci warisan Object.prototype) -> None =
//! fallback Node utuh.

use serde_json::{json, Map, Value};
use yur_db::SqlScalar;

use crate::api::{js_ordered_mut, js_truthy};
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};
use crate::usage::INHERITED_KEYS;

/// Urutan kunci rowToEntry (freePoolRepo.js:14-46).
const ENTRY_KEYS: &[&str] = &[
    "provider",
    "modelId",
    "displayName",
    "source",
    "status",
    "sizeLabel",
    "intelligenceRank",
    "speedRank",
    "rpmLimit",
    "rpdLimit",
    "tpmLimit",
    "tpdLimit",
    "monthlyTokenBudget",
    "contextWindow",
    "capabilities",
    "power",
    "powerSource",
    "routable",
    "fetchedAt",
    "verifiedAt",
    "observedModelId",
    "observedAt",
    "consecutiveFailures",
    "lastError",
    "lastSeenAt",
    "overrideJson",
    "createdAt",
    "updatedAt",
];

/// `parseJson(str, fallback)` (src/lib/db/helpers/jsonCol.js):
/// null/undefined -> fallback; non-string -> nilai apa adanya;
/// string JSON valid -> parsed; JSON rusak -> fallback. Err(()) dari
/// parse_stored_json (mungkin sah di JS tapi tak dicerminkan serde)
/// -> None = fallback Node.
fn parse_json_col(v: Option<&Value>, fallback: Value) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(fallback),
        Some(Value::String(s)) => match parse_stored_json(s) {
            Err(()) => None,
            Ok(None) => Some(fallback),
            Ok(Some(parsed)) => Some(parsed),
        },
        Some(other) => Some(other.clone()),
    }
}

/// `row.routable === 1 || row.routable === true ? 1 : 0`.
fn normalize_routable(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Bool(true)) => 1,
        Some(Value::Number(n)) if n.as_f64() == Some(1.0) => 1,
        _ => 0,
    }
}

/// `rowToEntry(row)` persis: kunci tetap 28 field, kapabilitas/override
/// via parseJson, routable dinormalisasi 1/0, consecutiveFailures
/// truthy ? nilai : 0.
fn entry_from_row(row: &Value) -> Option<Value> {
    let provider = row.get("provider")?;
    let status = row.get("status")?;
    if !provider.is_string() || !status.is_string() {
        return None;
    }
    let capabilities = parse_json_col(row.get("capabilities"), json!(["chat"]))?;
    let override_json = parse_json_col(row.get("overrideJson"), Value::Null)?;
    let mut map = Map::new();
    for key in ENTRY_KEYS {
        let value = match *key {
            "capabilities" => capabilities.clone(),
            "overrideJson" => override_json.clone(),
            "routable" => json!(normalize_routable(row.get("routable"))),
            "consecutiveFailures" => {
                let v = row.get("consecutiveFailures");
                if js_truthy(v) {
                    v?.clone()
                } else {
                    json!(0)
                }
            }
            other => row.get(other)?.clone(),
        };
        map.insert((*key).to_string(), value);
    }
    let entry = Value::Object(map);
    if !json_js_stringify_safe(&entry) {
        return None;
    }
    Some(entry)
}

/// Status/kunci objek tidak boleh kunci warisan Object.prototype
/// (perilaku JS jadi aneh lewat `obj[key] || ...`).
fn key_is_plain(s: &str) -> bool {
    !INHERITED_KEYS.contains(&s)
}

/// Urutan `localeCompare` untuk charset ASCII `[a-z0-9-]` identik
/// dengan urutan code point (dicek seluruh pasangan). Karakter lain
/// -> None = fallback Node supaya sort tidak ditebak.
fn locale_safe(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Tambah hitungan `byStatus` (JS: `byStatus[e.status] =
/// (byStatus[e.status] || 0) + 1`). Kunci integer-like diurutkan
/// belakangan oleh js_ordered_mut persis JSON.stringify.
fn bump_status(map: &mut Map<String, Value>, status: &str) -> Option<()> {
    if !key_is_plain(status) {
        return None;
    }
    let next = match map.get(status) {
        Some(Value::Number(n)) => n.as_u64()? + 1,
        None => 1,
        _ => return None,
    };
    map.insert(status.to_string(), json!(next));
    Some(())
}

/// GET /api/free-pool/catalog biasa: `{ entries, total, byStatus }`
/// urutan kunci persis route.js.
pub fn catalog_response(rows: &[Value]) -> Option<Value> {
    let mut entries = Vec::with_capacity(rows.len());
    let mut by_status = Map::new();
    for row in rows {
        let entry = entry_from_row(row)?;
        let status = entry.get("status")?.as_str()?;
        bump_status(&mut by_status, status)?;
        entries.push(entry);
    }
    let mut out = Map::new();
    out.insert("entries".into(), Value::Array(entries));
    out.insert("total".into(), json!(rows.len()));
    out.insert("byStatus".into(), Value::Object(by_status));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    Some(value)
}

/// GET /api/free-pool/catalog?summary=1: rollup per provider
/// `{ provider, total, active, routable }`, sort active desc lalu
/// provider.localeCompare, respons `{ providers, totalProviders,
/// totalEntries }`.
pub fn summary_response(rows: &[Value]) -> Option<Value> {
    use std::collections::HashMap;
    let mut by_provider: HashMap<String, (u64, u64, u64)> = HashMap::new();
    for row in rows {
        let provider = row.get("provider")?.as_str()?;
        let status = row.get("status")?.as_str()?;
        if !key_is_plain(provider) || !locale_safe(provider) {
            return None;
        }
        let routable = normalize_routable(row.get("routable")) == 1;
        let acc = by_provider.entry(provider.to_string()).or_insert((0, 0, 0));
        acc.0 += 1;
        if status == "active" {
            acc.1 += 1;
            if routable {
                acc.2 += 1;
            }
        }
    }
    let mut providers: Vec<(String, u64, u64, u64)> = by_provider
        .into_iter()
        .map(|(p, (total, active, routable))| (p, total, active, routable))
        .collect();
    providers.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    let list: Vec<Value> = providers
        .iter()
        .map(|(p, total, active, routable)| {
            let mut m = Map::new();
            m.insert("provider".into(), json!(p));
            m.insert("total".into(), json!(total));
            m.insert("active".into(), json!(active));
            m.insert("routable".into(), json!(routable));
            Value::Object(m)
        })
        .collect();
    let mut out = Map::new();
    let total_providers = list.len();
    out.insert("providers".into(), Value::Array(list));
    out.insert("totalProviders".into(), json!(total_providers));
    out.insert("totalEntries".into(), json!(rows.len()));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    Some(value)
}

/// Nilai feed state dari kv (parseJson(value, null)).
/// Outer None = fallback Node; Some(Value) = hasil.
fn feed_value(stored: Option<SqlScalar>) -> Option<Value> {
    match stored {
        None | Some(SqlScalar::Null) => Some(Value::Null),
        Some(SqlScalar::Blob) => None,
        Some(SqlScalar::Text(raw)) => match parse_stored_json(&raw) {
            Err(()) => None,
            Ok(None) => Some(Value::Null),
            Ok(Some(v)) => {
                if json_js_stringify_safe(&v) {
                    Some(v)
                } else {
                    None
                }
            }
        },
        Some(SqlScalar::Integer(n)) => {
            let v = json!(n);
            if json_js_stringify_safe(&v) {
                Some(v)
            } else {
                None
            }
        }
        Some(SqlScalar::Real(f)) => {
            let v = serde_json::Number::from_f64(f).map(Value::Number)?;
            if json_js_stringify_safe(&v) {
                Some(v)
            } else {
                None
            }
        }
    }
}

/// GET /api/free-pool/sync: `{ entries, byStatus, snapshot, live,
/// seed }` urutan kunci persis getFreePoolStatus.
pub fn sync_response(
    statuses: &[String],
    count: i64,
    snapshot: Option<SqlScalar>,
    live: Option<SqlScalar>,
    seed: Option<SqlScalar>,
) -> Option<Value> {
    if !(0..=9_007_199_254_740_991).contains(&count) {
        return None;
    }
    let mut by_status = Map::new();
    for status in statuses {
        bump_status(&mut by_status, status)?;
    }
    let snapshot = feed_value(snapshot)?;
    let live = feed_value(live)?;
    let seed = feed_value(seed)?;
    let mut out = Map::new();
    out.insert("entries".into(), json!(count));
    out.insert("byStatus".into(), Value::Object(by_status));
    out.insert("snapshot".into(), snapshot);
    out.insert("live".into(), live);
    out.insert("seed".into(), seed);
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(provider: &str, status: &str, routable: i64) -> Value {
        let mut m = Map::new();
        for key in ENTRY_KEYS {
            m.insert((*key).to_string(), Value::Null);
        }
        m.insert("provider".into(), json!(provider));
        m.insert("modelId".into(), json!("m"));
        m.insert("source".into(), json!("seed"));
        m.insert("status".into(), json!(status));
        m.insert("capabilities".into(), json!("[\"chat\"]"));
        m.insert("routable".into(), json!(routable));
        Value::Object(m)
    }

    #[test]
    fn entry_order_and_defaults() {
        let r = json!({
            "provider": "openai", "modelId": "m", "displayName": null,
            "source": "seed", "status": "active", "sizeLabel": null,
            "intelligenceRank": 1, "speedRank": null, "rpmLimit": 10,
            "rpdLimit": null, "tpmLimit": null, "tpdLimit": null,
            "monthlyTokenBudget": null, "contextWindow": 128,
            "capabilities": "rusak", "power": null, "powerSource": null,
            "routable": 1, "fetchedAt": null, "verifiedAt": null,
            "observedModelId": null, "observedAt": null,
            "consecutiveFailures": 0, "lastError": null, "lastSeenAt": null,
            "overrideJson": "{\"displayName\":\"X\"}",
            "createdAt": "c", "updatedAt": "u"
        });
        let e = entry_from_row(&r).unwrap();
        let keys: Vec<_> = e.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys,
            ENTRY_KEYS.iter().map(|s| s.to_string()).collect::<Vec<_>>()
        );
        assert_eq!(e["capabilities"], json!(["chat"]));
        assert_eq!(e["overrideJson"], json!({"displayName": "X"}));
        assert_eq!(e["routable"], json!(1));
    }

    #[test]
    fn catalog_by_status_integer_keys_sorted() {
        let rows = vec![row("b", "2", 0), row("a", "active", 1), row("c", "10", 0)];
        let v = catalog_response(&rows).unwrap();
        let keys: Vec<_> = v["byStatus"].as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, vec!["2", "10", "active"]);
    }

    #[test]
    fn summary_rollup_and_sort() {
        let rows = vec![
            row("zeta", "active", 1),
            row("alpha", "active", 0),
            row("alpha", "quarantine", 1),
            row("beta", "active", 1),
        ];
        let v = summary_response(&rows).unwrap();
        assert_eq!(v["totalEntries"], json!(4));
        assert_eq!(v["totalProviders"], json!(3));
        assert_eq!(v["providers"][0]["provider"], json!("alpha"));
        assert_eq!(v["providers"][1]["provider"], json!("beta"));
        assert_eq!(v["providers"][2]["provider"], json!("zeta"));
        assert_eq!(v["providers"][0]["total"], json!(2));
        assert_eq!(v["providers"][0]["active"], json!(1));
        assert_eq!(v["providers"][0]["routable"], json!(0));
    }

    #[test]
    fn summary_unsafe_chars_fallback() {
        assert!(summary_response(&[row("a_b", "active", 1)]).is_none());
        assert!(summary_response(&[row("__proto__", "active", 1)]).is_none());
    }

    #[test]
    fn feed_state_variants() {
        assert_eq!(feed_value(None), Some(Value::Null));
        assert_eq!(
            feed_value(Some(SqlScalar::Text("rusak".into()))),
            Some(Value::Null)
        );
        assert_eq!(
            feed_value(Some(SqlScalar::Text("{\"a\":1}".into()))),
            Some(json!({"a": 1}))
        );
        assert_eq!(feed_value(Some(SqlScalar::Blob)), None);
        assert_eq!(feed_value(Some(SqlScalar::Real(1.0))), None);
        assert_eq!(feed_value(Some(SqlScalar::Integer(2))), Some(json!(2)));
    }

    #[test]
    fn sync_order_and_status() {
        let v = sync_response(
            &["active".into(), "quarantine".into(), "active".into()],
            3,
            Some(SqlScalar::Text("{\"at\":1}".into())),
            None,
            Some(SqlScalar::Text("null".into())),
        )
        .unwrap();
        let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys,
            vec!["entries", "byStatus", "snapshot", "live", "seed"]
        );
        assert_eq!(v["byStatus"], json!({"active": 2, "quarantine": 1}));
        assert_eq!(v["snapshot"], json!({"at": 1}));
        assert_eq!(v["live"], Value::Null);
        assert_eq!(v["seed"], Value::Null);
    }
}
