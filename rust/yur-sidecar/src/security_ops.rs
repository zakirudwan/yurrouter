//! Batch API #53: GET /api/providers/model-sync +
//! GET /api/yur/webhooks/test + GET /api/yur/security/rate-limit +
//! GET /api/yur/security read-only
//! (docs/rust-batch53-security-ops-spec.md). Cermin persis:
//! - `src/app/api/providers/model-sync/route.js` (GET) +
//!   `getProviderModelSyncSettings` di `src/lib/yur/providerModelSync.js`;
//! - `src/app/api/yur/webhooks/test/route.js` (GET) +
//!   `getWebhookConfig`, `WEBHOOK_EVENTS`, `WEBHOOK_EVENT_LABELS` di
//!   `src/lib/yur/webhookBus.js`;
//! - `src/app/api/yur/security/rate-limit/route.js` (GET) +
//!   `getRateLimitDefaults` di `src/lib/yur/rateLimit.js` +
//!   `getApiKeys`/`rowToKey` di `src/lib/db/repos/apiKeysRepo.js` +
//!   `listRateLimitHits` di `src/lib/db/repos/yurRepo.js`;
//! - `src/app/api/yur/security/route.js` (GET) +
//!   `getConnectionEncryptionStatus` di
//!   `src/lib/db/repos/connectionsRepo.js` +
//!   `getConnectionSecretsState`/`decryptConnectionData`/
//!   `masterSecretExists` di `src/lib/yur/connCrypto.js` +
//!   `TAILSCALE_LINUX_MANUAL_STEPS` di
//!   `src/lib/tunnel/tailscale/tailscale.js`.
//!
//! Hanya GET read-only. Nilai yang tidak bisa dicerminkan persis
//! (BLOB, integer di luar safe JS, REAL non-finite, JSON yang mungkin
//! sah di JS tapi tidak di serde, kunci warisan Object.prototype,
//! bentuk non-objek yang perlu koersi JS, error DB) -> None = fallback
//! Node utuh. Tidak ada secret yang pernah dikembalikan: webhook hanya
//! boolean `secretConfigured`, API key hanya id/nama/flag/limit,
//! master secret hanya `{exists, fromEnv}`.

use std::path::Path;

use serde_json::{json, Map, Value};
use yur_db::conn_crypto::{
    connection_secrets_state, decrypt_connection_data, ConnState, DecryptOutcome,
    MasterSecretSource,
};
use yur_db::SqlScalar;

use crate::api::{js_ordered_mut, js_truthy};
use crate::mitm_mfa_freepool::{js_number_value, parse_kv_value};
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};
use crate::usage::INHERITED_KEYS;

/// `WEBHOOK_EVENTS` webhookBus.js (urutan persis).
pub const WEBHOOK_EVENTS: &[&str] = &[
    "model.dead",
    "model.quota_exhausted",
    "model.rate_limited",
    "model.auth_failed",
    "model.error",
    "model.recovered",
    "model.masking",
    "combo.troubled",
    "webhook.test",
];

/// `WEBHOOK_EVENT_LABELS` webhookBus.js (urutan persis).
pub const WEBHOOK_EVENT_LABELS: &[(&str, &str)] = &[
    ("model.dead", "Model mati (404)"),
    ("model.quota_exhausted", "Kuota habis"),
    ("model.rate_limited", "Kena rate limit"),
    ("model.auth_failed", "Auth gagal"),
    ("model.error", "Error model"),
    ("model.recovered", "Model pulih"),
    ("model.masking", "Masking terdeteksi (sampling)"),
    (
        "combo.troubled",
        "Combo bermasalah (semua anggota tidak sehat)",
    ),
    ("webhook.test", "Uji webhook"),
];

/// `TAILSCALE_LINUX_MANUAL_STEPS` tailscale.js (urutan persis).
pub const TAILSCALE_LINUX_MANUAL_STEPS: &[&str] = &[
    "curl -fsSL https://tailscale.com/install.sh | sh",
    "sudo tailscale up",
    "Lalu tekan tombol Install lagi di dashboard ini — binary yang sudah ada langsung dipakai.",
];

const DEFAULT_RPM: f64 = 120.0;
const DEFAULT_TPM: f64 = 200000.0;
const MASTER_SECRET_FILE: &str = "yur-master-secret";

fn finalize(mut value: Value) -> Option<Value> {
    js_ordered_mut(&mut value);
    if json_js_stringify_safe(&value) {
        Some(value)
    } else {
        None
    }
}

/// `settings.providerModelSync || {}` lalu `[providerId] || {}`.
/// Kunci warisan Object.prototype atau providerModelSync truthy non-object
/// -> None (fallback Node).
pub fn model_sync_response(provider_id: &str, merged: &Value) -> Option<Value> {
    if INHERITED_KEYS.contains(&provider_id) {
        return None;
    }
    let settings = match merged.get("providerModelSync") {
        None => json!({}),
        Some(v) if !js_truthy(Some(v)) => json!({}),
        Some(Value::Object(map)) => match map.get(provider_id) {
            Some(v) if js_truthy(Some(v)) => v.clone(),
            _ => json!({}),
        },
        // Array/string/number/bool truthy: property access JS bisa
        // menghasilkan indeks/panjang/fungsi; tidak dicerminkan.
        Some(_) => return None,
    };
    let mut out = Map::new();
    out.insert("providerId".into(), json!(provider_id));
    out.insert("settings".into(), settings);
    finalize(Value::Object(out))
}

fn js_string_or_empty(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => Some(String::new()),
        Some(Value::Bool(false)) => Some(String::new()),
        Some(Value::Bool(true)) => Some("true".into()),
        Some(Value::Number(n)) => {
            let value = Value::Number(n.clone());
            if !json_js_stringify_safe(&value) {
                return None;
            }
            let f = n.as_f64()?;
            // `String(settings.webhookUrl || "")`: 0 / -0 falsy -> "".
            if f == 0.0 {
                return Some(String::new());
            }
            Some(crate::usage::js_number(f))
        }
        Some(Value::String(s)) => Some(s.clone()),
        // String(obj)/String(array) tidak dicerminkan.
        Some(_) => None,
    }
}

/// Badan GET /api/yur/webhooks/test: `{...getWebhookConfig(),
/// allEvents: WEBHOOK_EVENTS, eventLabels: WEBHOOK_EVENT_LABELS}`.
pub fn webhook_test_response(merged: &Value) -> Option<Value> {
    let enabled = matches!(merged.get("webhookEnabled"), Some(Value::Bool(true)));
    let url = js_string_or_empty(merged.get("webhookUrl"))?;
    let secret_configured = js_truthy(merged.get("webhookSecret"));
    let events = match merged.get("webhookEvents") {
        Some(Value::Array(items)) if !items.is_empty() => Value::Array(items.clone()),
        _ => Value::Array(
            WEBHOOK_EVENTS
                .iter()
                .map(|s| Value::String((*s).to_string()))
                .collect(),
        ),
    };
    let all_events = Value::Array(
        WEBHOOK_EVENTS
            .iter()
            .map(|s| Value::String((*s).to_string()))
            .collect(),
    );
    let mut labels = Map::new();
    for (key, label) in WEBHOOK_EVENT_LABELS {
        labels.insert((*key).to_string(), Value::String((*label).to_string()));
    }
    let mut out = Map::new();
    out.insert("enabled".into(), json!(enabled));
    out.insert("url".into(), json!(url));
    out.insert("secretConfigured".into(), json!(secret_configured));
    out.insert("events".into(), events);
    out.insert("allEvents".into(), all_events);
    out.insert("eventLabels".into(), Value::Object(labels));
    finalize(Value::Object(out))
}

/// `getRateLimitDefaults()` dari scalar kv `yur`/`rateLimit:defaults`.
/// NULL / baris tidak ada / JSON rusak -> default; BLOB / angka tidak
/// terwakili / JSON tak tercerminkan -> None.
pub fn rate_limit_defaults(stored: Option<&SqlScalar>) -> Option<Value> {
    let stored = match stored {
        None => Value::Null,
        Some(s) => parse_kv_value(s)?,
    };
    let number_field = |key: &str, default: f64| -> Option<Value> {
        let candidate = stored.as_object().and_then(|m| m.get(key));
        let value = match candidate {
            Some(Value::Number(n)) => {
                let f = n.as_f64()?;
                if f.is_finite() && f > 0.0 {
                    f.floor()
                } else {
                    default
                }
            }
            _ => default,
        };
        js_number_value(value)
    };
    let rpm = number_field("rpm", DEFAULT_RPM)?;
    let tpm = number_field("tpm", DEFAULT_TPM)?;
    let enabled = !matches!(
        stored.as_object().and_then(|m| m.get("enabled")),
        Some(Value::Bool(false))
    );
    let mut out = Map::new();
    out.insert("rpm".into(), rpm);
    out.insert("tpm".into(), tpm);
    out.insert("enabled".into(), json!(enabled));
    finalize(Value::Object(out))
}

fn row_is_active(row: &Value) -> bool {
    match row.get("isActive") {
        Some(Value::Bool(true)) => true,
        Some(Value::Number(n)) => n.as_f64() == Some(1.0),
        _ => false,
    }
}

fn nullable_field(row: &Value, key: &str) -> Value {
    match row.get(key) {
        None | Some(Value::Null) => Value::Null,
        Some(v) => v.clone(),
    }
}

/// Badan GET /api/yur/security/rate-limit:
/// `{ defaults, keys: [{id,name,isActive,rpmLimit,tpmLimit}], recentHits }`.
pub fn rate_limit_response(
    defaults: Value,
    api_key_rows: &[Value],
    hit_rows: &[Value],
) -> Option<Value> {
    let mut keys = Vec::with_capacity(api_key_rows.len());
    for row in api_key_rows {
        let mut key = Map::new();
        key.insert("id".into(), row.get("id").cloned().unwrap_or(Value::Null));
        key.insert(
            "name".into(),
            row.get("name").cloned().unwrap_or(Value::Null),
        );
        key.insert("isActive".into(), json!(row_is_active(row)));
        key.insert("rpmLimit".into(), nullable_field(row, "rpmLimit"));
        key.insert("tpmLimit".into(), nullable_field(row, "tpmLimit"));
        keys.push(Value::Object(key));
    }
    let mut out = Map::new();
    out.insert("defaults".into(), defaults);
    out.insert("keys".into(), Value::Array(keys));
    out.insert("recentHits".into(), Value::Array(hit_rows.to_vec()));
    finalize(Value::Object(out))
}

/// `getConnectionEncryptionStatus()` dari baris mentah
/// `providerConnections` (id, provider, data).
pub fn encryption_status(rows: &[Value], source: &MasterSecretSource) -> Option<Value> {
    let mut encrypted = 0u64;
    let mut plaintext = 0u64;
    let mut none = 0u64;
    let mut error = 0u64;
    let mut plaintext_ids = Vec::new();
    for row in rows {
        let raw = match row.get("data") {
            None | Some(Value::Null) => json!({}),
            Some(Value::String(raw)) => match parse_stored_json(raw) {
                Err(()) => return None,
                Ok(None) => json!({}),
                Ok(Some(v)) => v,
            },
            Some(other) => other.clone(),
        };
        let state = connection_secrets_state(&raw)?;
        if state == ConnState::Encrypted {
            let id = yur_db::js_id_string(row.get("id"));
            match decrypt_connection_data(&raw, &id, source) {
                DecryptOutcome::Done {
                    state: ConnState::Error,
                    ..
                } => error += 1,
                DecryptOutcome::Done { .. } => encrypted += 1,
                DecryptOutcome::Fallback => return None,
            }
        } else if state == ConnState::Plaintext {
            plaintext += 1;
            plaintext_ids.push(row.get("id").cloned().unwrap_or(Value::Null));
        } else {
            none += 1;
        }
    }
    let mut out = Map::new();
    out.insert("total".into(), json!(rows.len()));
    out.insert("encrypted".into(), json!(encrypted));
    out.insert("plaintext".into(), json!(plaintext));
    out.insert("none".into(), json!(none));
    out.insert("error".into(), json!(error));
    out.insert("plaintextIds".into(), Value::Array(plaintext_ids));
    finalize(Value::Object(out))
}

/// `masterSecretExists()`: env truthy -> `{exists:true,fromEnv:true}`;
/// selain itu cek file `<DATA_DIR>/yur-master-secret` TANPA membuat
/// direktori/file (berbeda dari getDataDir JS yang mkdir). data_dir
/// tidak diketahui -> None (fallback Node).
pub fn master_secret_status(env_secret: Option<&str>, data_dir: Option<&Path>) -> Option<Value> {
    if env_secret.is_some_and(|s| !s.is_empty()) {
        return Some(json!({"exists": true, "fromEnv": true}));
    }
    let dir = data_dir?;
    let exists = dir.join(MASTER_SECRET_FILE).exists();
    Some(json!({"exists": exists, "fromEnv": false}))
}

/// Badan GET /api/yur/security, urutan kunci top-level persis route.js.
pub fn security_response(
    encryption: Value,
    default_password_in_use: bool,
    master_secret: Value,
    defaults: Value,
    hit_rows: &[Value],
) -> Option<Value> {
    let mut rate_limit = Map::new();
    rate_limit.insert("defaults".into(), defaults);
    rate_limit.insert("recentHits".into(), Value::Array(hit_rows.to_vec()));
    let mut tailscale = Map::new();
    tailscale.insert("linuxAutoInstall".into(), json!("disabled-manual-only"));
    tailscale.insert(
        "reason".into(),
        json!(
            "install.sh Tailscale tidak punya checksum resmi; \
             instalasi otomatis Linux dihapus, ganti instruksi manual."
        ),
    );
    tailscale.insert(
        "linuxManualSteps".into(),
        Value::Array(
            TAILSCALE_LINUX_MANUAL_STEPS
                .iter()
                .map(|s| Value::String((*s).to_string()))
                .collect(),
        ),
    );
    let mut out = Map::new();
    out.insert("encryption".into(), encryption);
    out.insert(
        "defaultPasswordInUse".into(),
        json!(default_password_in_use),
    );
    out.insert("masterSecret".into(), master_secret);
    out.insert("rateLimit".into(), Value::Object(rate_limit));
    out.insert("tailscale".into(), Value::Object(tailscale));
    finalize(Value::Object(out))
}

/// `!settings?.password` untuk defaultPasswordInUse.
pub fn default_password_in_use(merged: &Value) -> bool {
    !js_truthy(merged.get("password"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_sync_urutan_dan_falsy() {
        let merged = json!({
            "providerModelSync": {
                "z": {"autoSync": false, "2": "x", "autoFetch": true},
                "kosong": {}
            }
        });
        let r = model_sync_response("z", &merged).unwrap();
        assert_eq!(
            r.to_string(),
            r#"{"providerId":"z","settings":{"2":"x","autoSync":false,"autoFetch":true}}"#
        );
        let r = model_sync_response("kosong", &merged).unwrap();
        assert_eq!(r.to_string(), r#"{"providerId":"kosong","settings":{}}"#);
        let r = model_sync_response("missing", &merged).unwrap();
        assert_eq!(r["settings"], json!({}));
        assert!(model_sync_response("toString", &merged).is_none());
        assert!(model_sync_response("z", &json!({"providerModelSync": []})).is_none());
        assert_eq!(
            model_sync_response("z", &json!({"providerModelSync": null})).unwrap()["settings"],
            json!({})
        );
    }

    #[test]
    fn webhook_default_dan_kustom() {
        let r = webhook_test_response(&json!({})).unwrap();
        let keys: Vec<&str> = r.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "enabled",
                "url",
                "secretConfigured",
                "events",
                "allEvents",
                "eventLabels"
            ]
        );
        assert_eq!(r["enabled"], json!(false));
        assert_eq!(r["url"], json!(""));
        assert_eq!(r["secretConfigured"], json!(false));
        assert_eq!(r["events"].as_array().unwrap().len(), 9);
        assert_eq!(r["allEvents"], r["events"]);
        assert_eq!(r["eventLabels"]["webhook.test"], json!("Uji webhook"));
        let custom = webhook_test_response(&json!({
            "webhookEnabled": true,
            "webhookUrl": 12,
            "webhookSecret": "rahasia",
            "webhookEvents": ["custom", 1]
        }))
        .unwrap();
        assert_eq!(custom["enabled"], json!(true));
        assert_eq!(custom["url"], json!("12"));
        assert_eq!(custom["secretConfigured"], json!(true));
        assert_eq!(custom["events"], json!(["custom", 1]));
        assert!(!custom.to_string().contains("rahasia"));
        assert!(webhook_test_response(&json!({"webhookUrl": {"a": 1}})).is_none());
        assert_eq!(
            webhook_test_response(&json!({"webhookEnabled": 1})).unwrap()["enabled"],
            json!(false)
        );
    }

    #[test]
    fn rate_limit_defaults_kv() {
        let default = rate_limit_defaults(None).unwrap();
        assert_eq!(
            default.to_string(),
            r#"{"rpm":120,"tpm":200000,"enabled":true}"#
        );
        let stored = SqlScalar::Text(r#"{"rpm":7.9,"tpm":8,"enabled":false,"x":1}"#.into());
        assert_eq!(
            rate_limit_defaults(Some(&stored)).unwrap().to_string(),
            r#"{"rpm":7,"tpm":8,"enabled":false}"#
        );
        let broken = SqlScalar::Text("{rusak".into());
        assert_eq!(rate_limit_defaults(Some(&broken)).unwrap(), default);
        assert!(rate_limit_defaults(Some(&SqlScalar::Blob)).is_none());
        let zero = SqlScalar::Text(r#"{"rpm":0.5,"tpm":-1}"#.into());
        assert_eq!(
            rate_limit_defaults(Some(&zero)).unwrap().to_string(),
            r#"{"rpm":0,"tpm":200000,"enabled":true}"#
        );
    }

    #[test]
    fn rate_limit_keys_dan_hits() {
        let defaults = json!({"rpm": 120, "tpm": 200000, "enabled": true});
        let rows = vec![
            json!({
                "id": "k1", "name": "satu", "isActive": 1,
                "rpmLimit": null, "tpmLimit": 55, "key": "secret"
            }),
            json!({
                "id": "k2", "name": null, "isActive": true,
                "rpmLimit": 9, "tpmLimit": null
            }),
        ];
        let hits = vec![json!({"id": 2, "apiKeyHash": "h"})];
        let r = rate_limit_response(defaults, &rows, &hits).unwrap();
        assert_eq!(
            r.to_string(),
            r#"{"defaults":{"rpm":120,"tpm":200000,"enabled":true},"keys":[{"id":"k1","name":"satu","isActive":true,"rpmLimit":null,"tpmLimit":55},{"id":"k2","name":null,"isActive":true,"rpmLimit":9,"tpmLimit":null}],"recentHits":[{"id":2,"apiKeyHash":"h"}]}"#
        );
        assert!(!r.to_string().contains("secret"));
    }

    #[test]
    fn encryption_state_tanpa_envelope() {
        let source = MasterSecretSource {
            env_secret: None,
            data_dir: None,
        };
        let rows = vec![
            json!({"id": "a", "provider": "openai", "data": "{}"}),
            json!({"id": "b", "provider": "openai", "data": r#"{"apiKey":"x"}"#}),
            json!({"id": "c", "provider": "openai", "data": "rusak"}),
            json!({"id": "d", "provider": "openai", "data": "null"}),
        ];
        let r = encryption_status(&rows, &source).unwrap();
        assert_eq!(
            r.to_string(),
            r#"{"total":4,"encrypted":0,"plaintext":1,"none":3,"error":0,"plaintextIds":["b"]}"#
        );
    }

    #[test]
    fn encryption_envelope_rusak_error_dan_non_ascii_fallback() {
        let source = MasterSecretSource {
            env_secret: Some("x".repeat(32)),
            data_dir: None,
        };
        let broken = json!({"id": "e", "provider": "p", "data": r#"{"_yurEnc":{"v":9}}"#});
        let r = encryption_status(&[broken], &source).unwrap();
        assert_eq!(
            r.to_string(),
            r#"{"total":1,"encrypted":0,"plaintext":0,"none":0,"error":1,"plaintextIds":[]}"#
        );
        let non_ascii = json!({"id": "f", "provider": "p", "data": "{\"é\":\"x\"}"});
        assert!(encryption_status(&[non_ascii], &source).is_none());
    }

    #[test]
    fn security_status_urutan_kunci_dan_master_secret() {
        let ms = master_secret_status(Some("abc"), None).unwrap();
        assert_eq!(ms.to_string(), r#"{"exists":true,"fromEnv":true}"#);
        let empty_env = master_secret_status(Some(""), None);
        assert!(empty_env.is_none());
        let r = security_response(
            json!({"total": 0, "encrypted": 0, "plaintext": 0, "none": 0, "error": 0, "plaintextIds": []}),
            true,
            ms,
            json!({"rpm": 120, "tpm": 200000, "enabled": true}),
            &[],
        )
        .unwrap();
        let keys: Vec<&str> = r.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "encryption",
                "defaultPasswordInUse",
                "masterSecret",
                "rateLimit",
                "tailscale"
            ]
        );
        assert_eq!(
            r["tailscale"]["linuxManualSteps"],
            json!(TAILSCALE_LINUX_MANUAL_STEPS)
        );
        assert!(!default_password_in_use(&json!({"password": "hash"})));
        assert!(default_password_in_use(&json!({"password": ""})));
    }
}
