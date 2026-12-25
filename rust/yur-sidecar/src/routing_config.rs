//! Batch API #31: GET /api/yur/routing/config read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/routing/config/route.js GET +
//! src/lib/yur/routingConfig.js (getRoutingConfig) +
//! src/lib/yur/configFallbackNative.js (mergeRoutingConfig):
//! baca kv scope "yur" key "routing:config", JSON.parse (gagal/null
//! atau bukan objek -> default), merge dangkal di atas DEFAULT_CONFIG,
//! respons `{ config }` urutan kunci persis JSON.stringify JS.
//! Default dari codegen JS hidup
//! (scripts/gen-routing-config-default.mjs). Nilai yang tidak bisa
//! dicerminkan persis (BLOB, JSON overflow/surrogate/terlalu dalam,
//! angka yang format JSON.stringify-nya beda dari serde, angka di luar
//! safe JS) -> None = fallback Node utuh.

use serde_json::{Map, Value};
use yur_db::SqlScalar;

use crate::api::js_ordered_mut;

const DEFAULT_RAW: &str = include_str!("routing_config_default.json");
const ROUTING_SCOPE: &str = "yur";
const ROUTING_KEY: &str = "routing:config";
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

pub(crate) fn default_config() -> Option<Value> {
    static DEFAULT: std::sync::OnceLock<Option<Value>> = std::sync::OnceLock::new();
    DEFAULT
        .get_or_init(|| serde_json::from_str(DEFAULT_RAW).ok())
        .clone()
}

/// Angka JSON yang keluar persis sama sesudah JSON.parse +
/// JSON.stringify JS: integer aman, float finite bukan -0, dan
/// representasi serde_json::Number::to_string sama dengan
/// Number::toString ECMAScript (usage::js_number). Format serde beda
/// untuk mis. 1.0 ("1.0" vs "1"), 0.000001 ("1e-6" vs "0.000001"),
/// 1e20 ("1e20" vs "100000000000000000000") -> ditolak = fallback.
pub(crate) fn json_js_stringify_safe(v: &Value) -> bool {
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.unsigned_abs() <= MAX_SAFE_INTEGER
            } else if let Some(u) = n.as_u64() {
                u <= MAX_SAFE_INTEGER
            } else {
                match n.as_f64() {
                    Some(f) if f.is_finite() && !(f == 0.0 && f.is_sign_negative()) => {
                        crate::usage::js_number(f) == n.to_string()
                    }
                    _ => false,
                }
            }
        }
        Value::Array(items) => items.iter().all(json_js_stringify_safe),
        Value::Object(map) => map.values().all(json_js_stringify_safe),
        _ => true,
    }
}

/// JSON.parse JS subset: Ok(None) = rusak -> parseJson null;
/// Ok(Some(v)) = nilai; Err(()) = mungkin sah di JS tapi tidak
/// dicerminkan serde (overflow eksponen, surrogate tunggal, terlalu
/// dalam) -> fallback Node.
pub(crate) fn parse_stored_json(raw: &str) -> Result<Option<Value>, ()> {
    match crate::pricing::parse_js_json(raw) {
        None => Err(()),
        Some(None) => Ok(None),
        Some(Some(v)) => Ok(Some(v)),
    }
}

/// Isi config hasil getRoutingConfig JS dari scalar kv mentah:
/// - None (baris tidak ada) / NULL / angka / JSON rusak / JSON
///   non-objek (null, bool, string, angka): mergeRoutingConfig ->
///   default utuh.
/// - TEXT JSON objek: merge dangkal; kunci default yang ditimpa
///   tetap di posisi lama, kunci baru di ekor, urutan integer-like
///   ikut JSON.stringify (`js_ordered`).
/// - TEXT JSON array: `typeof [] === "object"` sehingga spread
///   menyebar indeks `"0"`, `"1"`, ... (lalu `js_ordered` menaikkan
///   kunci integer ke depan persis JS).
/// - BLOB: driver JS memberi Uint8Array yang juga tersebar
///   per-indeks -> tidak dicerminkan, fallback Node.
/// - Angka hasil parse yang tidak aman/formatnya beda serde ->
///   fallback Node.
pub fn merged_config(stored: Option<SqlScalar>) -> Option<Value> {
    let default = default_config()?;
    let stored_value = match stored {
        None => None,
        Some(SqlScalar::Text(raw)) => match parse_stored_json(&raw) {
            Ok(v) => v,
            Err(()) => return None,
        },
        Some(SqlScalar::Null) | Some(SqlScalar::Integer(_)) | Some(SqlScalar::Real(_)) => None,
        Some(SqlScalar::Blob) => return None,
    };
    if let Some(v) = &stored_value {
        if !json_js_stringify_safe(v) {
            return None;
        }
    }
    let mut out = match default {
        Value::Object(map) => map,
        _ => return None,
    };
    match stored_value {
        Some(Value::Object(map)) => {
            for (k, v) in map {
                out.insert(k, v);
            }
        }
        Some(Value::Array(items)) => {
            for (i, v) in items.into_iter().enumerate() {
                out.insert(i.to_string(), v);
            }
        }
        // null/string/number/bool: mergeRoutingConfig JS -> default.
        _ => {}
    }
    let mut value = Value::Object(out);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    js_ordered_mut(&mut value);
    Some(value)
}

/// Bentuk respons GET /api/yur/routing/config: `{ config }`.
pub fn config_response(stored: Option<SqlScalar>) -> Option<Value> {
    let config = merged_config(stored)?;
    let mut out = Map::new();
    out.insert("config".into(), config);
    Some(Value::Object(out))
}

/// Kv yang dibaca handler GET /api/yur/routing/config (dan
/// getEvalConfig untuk GET /api/yur/evals).
pub fn stored_kv(db: &yur_db::YurDb) -> Result<Option<SqlScalar>, yur_db::DbError> {
    db.kv_get_scalar(ROUTING_SCOPE, ROUTING_KEY)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn keys(v: &Value) -> Vec<&str> {
        v.as_object().unwrap().keys().map(String::as_str).collect()
    }

    fn text(s: &str) -> Option<SqlScalar> {
        Some(SqlScalar::Text(s.to_string()))
    }

    #[test]
    fn default_bentuk_dan_urutan_kunci() {
        let d = merged_config(None).unwrap();
        assert!(d.is_object());
        let k = keys(&d);
        assert_eq!(k.len(), 53);
        assert_eq!(k[0], "lightMax");
        assert_eq!(k[1], "heavyMin");
        assert_eq!(k[2], "heavyKeywords");
        assert_eq!(k[k.len() - 1], "contextCompressionMode");
        assert_eq!(d["lightMax"], 40);
        assert_eq!(d["heavyMin"], 70);
        assert_eq!(d["evalEnabled"], false);
        assert_eq!(d["evalBudgetTokens"], 2000);
        assert_eq!(d["evalMaxQuestions"], 6);
        assert_eq!(d["recipes"]["remotion-tts"]["steps"][0]["id"], "tts");
        assert!(json_js_stringify_safe(&d));
    }

    #[test]
    fn merge_objek_dangkal_urutan_js() {
        let stored = SqlScalar::Text(
            r#"{"lightMax":11,"baru":"x","evalEnabled":true,"nested":{"b":1,"2":2}}"#.into(),
        );
        let c = merged_config(Some(stored)).unwrap();
        let k = keys(&c);
        assert_eq!(k.len(), 55);
        assert_eq!(k[0], "lightMax");
        assert_eq!(k[1], "heavyMin");
        assert_eq!(k[k.len() - 2], "baru");
        assert_eq!(k[k.len() - 1], "nested");
        assert_eq!(c["lightMax"], 11);
        assert_eq!(c["heavyMin"], 70);
        assert_eq!(c["baru"], "x");
        assert_eq!(c["evalEnabled"], true);
        assert_eq!(
            serde_json::to_string(&c["nested"]).unwrap(),
            r#"{"2":2,"b":1}"#
        );
    }

    #[test]
    fn kunci_integer_stored_naik_depan() {
        let c = merged_config(text(r#"{"10":"a","2":"b","x":1}"#)).unwrap();
        let k = keys(&c);
        assert_eq!(&k[..2], &["2", "10"]);
        assert_eq!(k[2], "lightMax");
        assert_eq!(k[k.len() - 1], "x");
    }

    #[test]
    fn json_rusak_atau_bukan_objek_jadi_default() {
        let default = merged_config(None).unwrap();
        for raw in ["bukan-json", "null", "false", "123", "\"teks\"", ""] {
            let c = merged_config(text(raw)).unwrap();
            assert_eq!(c, default, "raw={raw}");
            assert_eq!(keys(&c), keys(&default));
        }
        for v in [SqlScalar::Null, SqlScalar::Integer(1), SqlScalar::Real(1.5)] {
            assert_eq!(merged_config(Some(v)).unwrap(), default);
        }
    }

    #[test]
    fn object_kosong_jadi_default() {
        assert_eq!(
            merged_config(text("{}")).unwrap(),
            merged_config(None).unwrap()
        );
    }

    #[test]
    fn array_disebar_indeks_lalu_kunci_integer_dulu() {
        let c = merged_config(text("[9,null]")).unwrap();
        let k = keys(&c);
        assert_eq!(k[0], "0");
        assert_eq!(k[1], "1");
        assert_eq!(k[2], "lightMax");
        assert_eq!(c["0"], 9);
        assert_eq!(c["1"], Value::Null);
        assert_eq!(c["lightMax"], 40);
    }

    #[test]
    fn blob_dan_json_tak_tercerminkan_fallback() {
        assert!(merged_config(Some(SqlScalar::Blob)).is_none());
        for raw in [
            r#"{"x":1e999}"#,
            r#"{"x":"\ud800"}"#,
            r#"{"x":-0}"#,
            r#"{"x":9007199254740992}"#,
            r#"{"x":1.0}"#,
            r#"{"x":0.000001}"#,
            r#"{"x":1e20}"#,
        ] {
            assert!(merged_config(text(raw)).is_none(), "raw={raw}");
        }
    }

    #[test]
    fn json_js_stringify_safe_contoh_angka() {
        for ok in ["0", "1", "40", "-7", "0.5", "0.01", "12.34", "1e21"] {
            let v: Value = serde_json::from_str(ok).unwrap();
            assert!(json_js_stringify_safe(&v), "ok={ok}");
        }
        for bad in ["-0", "1.0", "1e2", "0.000001", "1e20"] {
            let v: Value = serde_json::from_str(bad).unwrap();
            assert!(!json_js_stringify_safe(&v), "bad={bad}");
        }
        assert!(json_js_stringify_safe(&json!({"a": [1, 2.5, null, "x"]})));
    }

    #[test]
    fn respons_bungkus_config_urutan_kunci() {
        let v = config_response(text(r#"{"evalEnabled":true}"#)).unwrap();
        assert_eq!(keys(&v), ["config"]);
        assert_eq!(
            serde_json::to_string(&json!({"config": v["config"]})).unwrap(),
            serde_json::to_string(&v).unwrap()
        );
        assert_eq!(v["config"]["evalEnabled"], true);
    }
}
