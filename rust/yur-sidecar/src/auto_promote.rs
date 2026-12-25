//! Batch API #35: GET /api/yur/routing/autopromote read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/routing/autopromote/route.js GET +
//! src/lib/yur/autoPromote.js (`pruneExpiredAutoOverrides`) +
//! src/lib/yur/routingConfig.js (`getRoutingConfig`):
//! - `cfg = getRoutingConfig()` (kv scope "yur" key "routing:config",
//!   mergeRoutingConfig di atas default; error baca -> default).
//! - `ttlMs = cfg.autoPromoteTtlMs ?? 24 * 3600_000`
//! - `promotions = pruneExpiredAutoOverrides(cfg.powerOverridesAuto || {},
//!   ttlMs)` — entri bukan objek, objek tanpa `promotedAt` valid, atau
//!   lebih tua dari TTL dibuang; urutan kunci dipertahankan.
//! - respons urutan kunci persis JS: `enabled`, `minWins`, `minRequests`,
//!   `minSuccessRate`, `cooldownMs`, `ttlMs`, `promotions`.
//!
//! Nilai yang tidak bisa dicerminkan persis (BLOB, JSON rusak/overflow,
//! angka tak aman, `promotedAt` di luar subset ISO pasti, TTL non-numerik
//! yang butuh Date/Number bebas JS, `powerOverridesAuto` array) ->
//! None = fallback Node utuh.

use std::sync::RwLock;

use serde_json::{Map, Value};
use yur_db::{SqlScalar, YurDb};

use crate::api::js_truthy;
use crate::pxpipe::js_number as parse_js_number;
use crate::routing_config::{default_config, json_js_stringify_safe, merged_config, stored_kv};
use crate::usage::parse_iso_ms;

const DEFAULT_TTL_MS: i64 = 24 * 3_600_000;
const DEFAULT_COOLDOWN_MS: i64 = 3_600_000;
const DEFAULT_MIN_WINS: i64 = 3;
const DEFAULT_MIN_REQUESTS: i64 = 5;
const DEFAULT_MIN_SUCCESS_RATE: f64 = 0.9;

pub enum RouteOutcome {
    Ok(Value),
    Fallback,
}

/// Nilai mentah `cfg[key] ?? default` untuk field yang disalin apa adanya
/// ke respons (`minWins`, `minRequests`, `minSuccessRate`, `cooldownMs`,
/// `ttlMs`). Hanya null/missing yang diganti default, persis `??` JS.
fn nullish_or(v: Option<&Value>, default: Value) -> Value {
    match v {
        None | Some(Value::Null) => default,
        Some(other) => other.clone(),
    }
}

/// Koersi numerik TTL untuk perbandingan `now - at > ttlMs` JS.
/// None = nilai butuh Number()/ToPrimitive bebas JS -> fallback.
fn ttl_number(v: &Value) -> Option<f64> {
    match v {
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Number(n) => n.as_f64(),
        Value::String(s) => parse_js_number(s),
        Value::Array(_) | Value::Object(_) | Value::Null => None,
    }
}

/// `isExpired(entry, ttlMs, now)` JS:
/// - falsy / bukan objek -> true (kedaluwarsa)
/// - `Date.parse(entry.promotedAt || "")` NaN -> true
/// - `now - at > ttlMs` -> true
///
/// Err(()) = `Date.parse` di luar subset ISO pasti -> fallback Node.
fn is_expired(entry: &Value, ttl_ms: f64, now_ms: i64) -> Result<bool, ()> {
    let Value::Object(obj) = entry else {
        // null, bool, number, string, array: `!entry` atau
        // `typeof entry !== "object"`, atau array tanpa properti
        // promotedAt (JSON tidak bisa membawa properti non-indeks).
        return Ok(true);
    };
    let promoted = match obj.get("promotedAt") {
        None | Some(Value::Null) => return Ok(true),
        Some(Value::Bool(false)) => return Ok(true),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => return Ok(true),
        Some(Value::String(s)) if s.is_empty() => return Ok(true),
        Some(Value::String(s)) => s,
        // Truthy non-string: Date.parse JS melakukan ToString; tidak
        // dicerminkan -> fallback.
        Some(_) => return Err(()),
    };
    let Some(at) = parse_iso_ms(promoted) else {
        return Err(());
    };
    Ok((now_ms - at) as f64 > ttl_ms)
}

/// GET /api/yur/routing/autopromote untuk config routing yang sudah di-merge.
/// None = fallback Node.
pub fn promote_response(config: &Value, now_ms: i64) -> Option<Value> {
    let obj = config.as_object()?;
    let ttl_value = nullish_or(obj.get("autoPromoteTtlMs"), Value::from(DEFAULT_TTL_MS));
    let ttl_num = ttl_number(&ttl_value)?;

    let mut promotions = Map::new();
    match obj.get("powerOverridesAuto") {
        None | Some(Value::Null) => {}
        Some(Value::Object(map)) => {
            for (k, v) in map {
                match is_expired(v, ttl_num, now_ms) {
                    Ok(true) => {}
                    Ok(false) => {
                        promotions.insert(k.clone(), v.clone());
                    }
                    Err(()) => return None,
                }
            }
        }
        // Primitif: Object.entries() JS tidak pernah menghasilkan entri
        // objek yang lolos isExpired (string -> karakter, number/bool ->
        // kosong), jadi hasilnya selalu {}.
        Some(Value::String(_)) | Some(Value::Bool(_)) | Some(Value::Number(_)) => {}
        Some(Value::Array(_)) => return None,
    }

    let mut out = Map::new();
    out.insert(
        "enabled".into(),
        Value::Bool(js_truthy(obj.get("autoPromoteEnabled"))),
    );
    out.insert(
        "minWins".into(),
        nullish_or(obj.get("autoPromoteMinWins"), Value::from(DEFAULT_MIN_WINS)),
    );
    out.insert(
        "minRequests".into(),
        nullish_or(
            obj.get("autoPromoteMinRequests"),
            Value::from(DEFAULT_MIN_REQUESTS),
        ),
    );
    out.insert(
        "minSuccessRate".into(),
        nullish_or(
            obj.get("autoPromoteMinSuccessRate"),
            Value::from(DEFAULT_MIN_SUCCESS_RATE),
        ),
    );
    out.insert(
        "cooldownMs".into(),
        nullish_or(
            obj.get("autoPromoteCooldownMs"),
            Value::from(DEFAULT_COOLDOWN_MS),
        ),
    );
    out.insert("ttlMs".into(), ttl_value);
    out.insert("promotions".into(), Value::Object(promotions));
    let value = Value::Object(out);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

/// Cache hasil merged_config untuk teks routing:config terakhir.
/// SELECT tetap dijalankan tiap request; bila isi mentah kv berubah
/// (atau bukan TEXT yang sama persis), cache tidak dipakai. Config
/// tidak membawa state waktu, jadi hasil parse/validasi deterministik
/// untuk teks yang sama.
static CONFIG_CACHE: RwLock<Option<(String, Value)>> = RwLock::new(None);

/// GET /api/yur/routing/autopromote: baca routing:config (gagal baca ->
/// default, persis catch getRoutingConfig) lalu promote_response.
pub fn route_response(db: &YurDb, now_ms: i64) -> RouteOutcome {
    let stored = match stored_kv(db) {
        Ok(stored) => stored,
        Err(_) => {
            return match default_config() {
                Some(v) => match promote_response(&v, now_ms) {
                    Some(v) => RouteOutcome::Ok(v),
                    None => RouteOutcome::Fallback,
                },
                None => RouteOutcome::Fallback,
            };
        }
    };
    if let Some(SqlScalar::Text(raw)) = &stored {
        let cache = CONFIG_CACHE.read().unwrap_or_else(|e| e.into_inner());
        let hit = cache
            .as_ref()
            .filter(|(key, _)| key == raw)
            .map(|(_, cfg)| promote_response(cfg, now_ms));
        if let Some(out) = hit {
            return match out {
                Some(v) => RouteOutcome::Ok(v),
                None => RouteOutcome::Fallback,
            };
        }
    }
    let raw_key = match &stored {
        Some(SqlScalar::Text(raw)) => Some(raw.clone()),
        _ => None,
    };
    let config = match merged_config(stored) {
        Some(v) => v,
        None => return RouteOutcome::Fallback,
    };
    let out = promote_response(&config, now_ms);
    if out.is_some() {
        if let Some(raw) = raw_key {
            let mut cache = CONFIG_CACHE.write().unwrap_or_else(|e| e.into_inner());
            *cache = Some((raw, config));
        }
    }
    match out {
        Some(v) => RouteOutcome::Ok(v),
        None => RouteOutcome::Fallback,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn keys(v: &Value) -> Vec<&str> {
        v.as_object().unwrap().keys().map(String::as_str).collect()
    }

    const NOW: i64 = 1_798_000_000_000;

    fn iso(ms: i64) -> String {
        crate::usage::iso_z_ms(ms)
    }

    #[test]
    fn default_urutan_kunci_dan_nilai() {
        let cfg = default_config().unwrap();
        let v = promote_response(&cfg, NOW).unwrap();
        assert_eq!(
            keys(&v),
            [
                "enabled",
                "minWins",
                "minRequests",
                "minSuccessRate",
                "cooldownMs",
                "ttlMs",
                "promotions"
            ]
        );
        assert_eq!(v["enabled"], json!(false));
        assert_eq!(v["minWins"], json!(3));
        assert_eq!(v["minRequests"], json!(5));
        assert_eq!(v["minSuccessRate"], json!(0.9));
        assert_eq!(v["cooldownMs"], json!(3600000));
        assert_eq!(v["ttlMs"], json!(86400000));
        assert_eq!(v["promotions"], json!({}));
    }

    #[test]
    fn prune_entri_kedaluwarsa_dan_urutan() {
        let fresh = json!({"power": 10, "combo": "a", "promotedAt": iso(NOW - 3_600_000)});
        let fresh2 = json!({"power": 7, "combo": "b", "promotedAt": iso(NOW - 86_400_000)});
        let expired = json!({"power": 4, "combo": "c", "promotedAt": iso(NOW - 86_400_001)});
        let cfg = json!({
            "autoPromoteTtlMs": 86_400_000,
            "powerOverridesAuto": {
                "m1": fresh,
                "m2": expired,
                "m3": fresh2,
                "m4": {"power": 5},
                "m5": {"promotedAt": ""},
                "m6": {"promotedAt": 0},
                "m7": "string",
                "m8": null,
                "m9": [],
            },
        });
        let v = promote_response(&cfg, NOW).unwrap();
        let promos = v["promotions"].as_object().unwrap();
        assert_eq!(
            promos.keys().map(String::as_str).collect::<Vec<_>>(),
            ["m1", "m3"]
        );
        assert_eq!(promos["m1"], fresh);
        assert_eq!(promos["m3"], fresh2);
    }

    #[test]
    fn ttl_null_ke_default_dan_string_dikoersi_saat_prune() {
        let entry = json!({"power": 4, "promotedAt": iso(NOW - 10_000)});
        let cfg = json!({
            "autoPromoteTtlMs": null,
            "powerOverridesAuto": {"m1": entry},
        });
        let v = promote_response(&cfg, NOW).unwrap();
        assert_eq!(v["ttlMs"], json!(86400000));
        assert_eq!(v["promotions"], json!({"m1": entry}));

        // ttlMs string "5000" tetap string di respons; prune pakai 5000.
        let cfg = json!({
            "autoPromoteTtlMs": "5000",
            "powerOverridesAuto": {"m1": entry},
        });
        let v = promote_response(&cfg, NOW).unwrap();
        assert_eq!(v["ttlMs"], json!("5000"));
        assert_eq!(v["promotions"], json!({}));
    }

    #[test]
    fn nullish_field_memakai_default_tapi_nol_dipertahankan() {
        let cfg = json!({
            "autoPromoteEnabled": "ya",
            "autoPromoteMinWins": null,
            "autoPromoteMinRequests": 0,
            "autoPromoteMinSuccessRate": null,
            "autoPromoteCooldownMs": false,
            "autoPromoteTtlMs": 0,
            "powerOverridesAuto": {}
        });
        let v = promote_response(&cfg, NOW).unwrap();
        assert_eq!(v["enabled"], json!(true));
        assert_eq!(v["minWins"], json!(3));
        assert_eq!(v["minRequests"], json!(0));
        assert_eq!(v["minSuccessRate"], json!(0.9));
        assert_eq!(v["cooldownMs"], json!(false));
        assert_eq!(v["ttlMs"], json!(0));
    }

    #[test]
    fn primitif_power_overrides_auto_jadi_objek_kosong() {
        for p in [json!(null), json!(false), json!(123), json!("abcdef")] {
            let cfg = json!({"powerOverridesAuto": p});
            let v = promote_response(&cfg, NOW).unwrap();
            assert_eq!(v["promotions"], json!({}), "p={p}");
        }
    }

    #[test]
    fn nilai_tidak_tercerminkan_fallback() {
        // Array -> fallback.
        assert!(promote_response(&json!({"powerOverridesAuto": []}), NOW).is_none());
        // promotedAt non-ISO / truthy non-string -> fallback.
        assert!(promote_response(
            &json!({"powerOverridesAuto": {"m": {"promotedAt": "bukan-tanggal"}}}),
            NOW
        )
        .is_none());
        assert!(promote_response(
            &json!({"powerOverridesAuto": {"m": {"promotedAt": 1700000000000i64}}}),
            NOW
        )
        .is_none());
        // TTL string non-numerik -> fallback.
        assert!(promote_response(&json!({"autoPromoteTtlMs": "abc"}), NOW).is_none());
        // TTL non-scalar -> fallback.
        assert!(promote_response(&json!({"autoPromoteTtlMs": [1]}), NOW).is_none());
    }

    #[test]
    fn ttl_nan_membuat_tidak_ada_yang_kedaluwarsa() {
        // Number("abc") = NaN di JS: now - at > NaN false -> entri tetap.
        // String non-numerik dianggap fallback oleh parser subset, jadi
        // NaN hanya bisa berasal dari config JSON yang tak valid?
        // Guard: TTL string "NaN" -> JS Number("NaN") NaN; pxpipe js_number
        // mengembalikan None -> fallback. Test ini memastikan fallback.
        assert!(promote_response(&json!({"autoPromoteTtlMs": "NaN"}), NOW).is_none());
    }
}
