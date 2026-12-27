//! Batch API #56: GET /api/providers/[id]/overrides read-only +
//! GET /api/metrics (jalur flag "prometheus" mati) read-only
//! (docs/rust-batch56-provider-overrides-metrics.md).
//!
//! Cermin persis:
//! - `src/app/api/providers/[id]/overrides/route.js` (GET)
//! - `open-sse/services/model.js` (`resolveProviderAlias`,
//!   `MEDIA_ONLY_ALIASES`, `ALIAS_TO_PROVIDER_ID`)
//! - `open-sse/providers/index.js` (`PROVIDERS[id].headers` dari
//!   `REGISTRY` transport)
//! - `src/app/api/metrics/route.js` (GET jalur 503
//!   `metrics disabled\n`)
//! - `src/lib/yur/featureFlags.js` (`isEnabled` server:
//!   env override -> settings.featureFlags -> default false)
//!
//! Hanya GET read-only, tanpa jaringan dan tanpa menulis file.
//! `PUT /api/providers/[id]/overrides` (mutasi) dan
//! `GET /api/metrics` saat flag menyala (render metrik live)
//! tetap Node lewat proxy. Nilai settings yang tidak bisa
//! dicerminkan persis -> fallback Node utuh.

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::OnceLock;

use crate::api::{js_ordered_mut, js_truthy};
use crate::routing_config::json_js_stringify_safe;

const RAW_CATALOG: &str = include_str!("provider_catalog.json");

/// `MEDIA_ONLY_ALIASES` open-sse/services/model.js.
const MEDIA_ONLY_ALIASES: &[(&str, &str)] = &[
    ("el", "elevenlabs"),
    ("jina", "jina-ai"),
    ("jina-ai", "jina-ai"),
    ("polly", "aws-polly"),
    ("aws-polly", "aws-polly"),
];

/// Body 503 saat flag "prometheus" mati.
pub const METRICS_DISABLED_BODY: &str = "metrics disabled\n";
pub const METRICS_DISABLED_CONTENT_TYPE: &str = "text/plain; charset=utf-8";

/// Properti Object.prototype yang membuat lookup objek literal JS
/// di `ALIAS_TO_PROVIDER_ID[aliasOrId]` mengembalikan nilai warisan
/// (truthy) alih-alih undefined. Kasus ambigu -> fallback Node.
const JS_OBJECT_PROTO_NAMES: &[&str] = &[
    "constructor",
    "__defineGetter__",
    "__defineSetter__",
    "hasOwnProperty",
    "__lookupGetter__",
    "__lookupSetter__",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toString",
    "valueOf",
    "__proto__",
    "toLocaleString",
];

struct RegistryData {
    aliases: HashMap<String, String>,
    builtin_headers: HashMap<String, Value>,
}

/// `ALIAS_TO_PROVIDER_ID` + `PROVIDERS[id].headers` dari snapshot
/// registry ter-embed (provider_catalog.json, codegen
/// scripts/gen-provider-catalog.mjs). None bila snapshot rusak.
fn registry_data() -> Option<&'static RegistryData> {
    static DATA: OnceLock<Option<RegistryData>> = OnceLock::new();
    DATA.get_or_init(|| {
        let raw: Value = serde_json::from_str(RAW_CATALOG).ok()?;
        let entries = raw.as_array()?;
        let mut aliases: HashMap<String, String> = HashMap::new();
        for (alias, id) in MEDIA_ONLY_ALIASES {
            aliases.insert((*alias).to_string(), (*id).to_string());
        }
        let mut builtin_headers: HashMap<String, Value> = HashMap::new();
        for entry in entries {
            let id = entry.get("id").and_then(Value::as_str)?;
            aliases.insert(id.to_string(), id.to_string());
            if let Some(alias) = entry.get("alias").filter(|v| js_truthy(Some(v))) {
                let alias = alias.as_str()?;
                aliases.insert(alias.to_string(), id.to_string());
            }
            if let Some(aliases_val) = entry.get("aliases").filter(|v| js_truthy(Some(v))) {
                let aliases_arr = aliases_val.as_array()?;
                for a in aliases_arr {
                    let a = a.as_str()?;
                    aliases.insert(a.to_string(), id.to_string());
                }
            }
            if let Some(headers) = entry.get("transportHeaders") {
                // transport.headers hanya objek string; bentuk lain
                // tidak dicerminkan diam-diam.
                if !headers.is_object() {
                    return None;
                }
                builtin_headers.insert(id.to_string(), headers.clone());
            }
        }
        Some(RegistryData {
            aliases,
            builtin_headers,
        })
    })
    .as_ref()
}

/// `resolveProviderAlias(id)` = ALIAS_TO_PROVIDER_ID[id] || id.
/// None = lookup jatuh ke properti warisan Object.prototype
/// (ambigu) -> fallback Node.
pub fn resolve_provider_alias(id: &str) -> Option<String> {
    let data = registry_data()?;
    if let Some(canonical) = data.aliases.get(id) {
        return Some(canonical.clone());
    }
    if JS_OBJECT_PROTO_NAMES.contains(&id) {
        return None;
    }
    Some(id.to_string())
}

/// `PROVIDERS[canonical]?.headers || {}`.
fn builtin_headers(canonical: &str) -> Value {
    registry_data()
        .and_then(|d| d.builtin_headers.get(canonical))
        .filter(|v| js_truthy(Some(v)))
        .cloned()
        .unwrap_or_else(|| json!({}))
}

/// Handler GET /api/providers/[id]/overrides.
/// None = bentuk settings/providerOverrides di luar subset aman ->
/// fallback Node.
pub fn provider_overrides(merged: &Value, id: &str) -> Option<Value> {
    let canonical = resolve_provider_alias(id)?;
    let empty = Map::new();
    let overrides = match merged.get("providerOverrides") {
        None => &empty,
        Some(v) if !js_truthy(Some(v)) => &empty,
        Some(v) => v.as_object()?,
    };
    let headers = match overrides.get(&canonical) {
        None => json!({}),
        Some(v) if !js_truthy(Some(v)) => json!({}),
        Some(v) => {
            // `override.headers || {}`; override truthy non-objek
            // (string/angka/bool/array) dianggap ambigu -> fallback.
            let obj = v.as_object()?;
            match obj.get("headers") {
                Some(h) if js_truthy(Some(h)) => h.clone(),
                _ => json!({}),
            }
        }
    };
    let mut out = Map::new();
    out.insert("headers".to_string(), headers);
    out.insert("builtinHeaders".to_string(), builtin_headers(&canonical));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

/// Apakah GET /api/metrics harus menjawab 503 disabled?
/// False saat flag "prometheus" menyala (render metrik live -> Node).
pub fn metrics_disabled(merged: &Value, env: &dyn Fn(&str) -> Option<String>) -> bool {
    !crate::api::flag_enabled("prometheus", merged, env)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alias_resolution_matches_registry_order() {
        assert_eq!(resolve_provider_alias("gcli").as_deref(), Some("grok-cli"));
        assert_eq!(resolve_provider_alias("cc").as_deref(), Some("claude"));
        assert_eq!(resolve_provider_alias("ag").as_deref(), Some("antigravity"));
        assert_eq!(resolve_provider_alias("el").as_deref(), Some("elevenlabs"));
        assert_eq!(resolve_provider_alias("openai").as_deref(), Some("openai"));
        assert_eq!(
            resolve_provider_alias("tidak-ada").as_deref(),
            Some("tidak-ada")
        );
        assert_eq!(resolve_provider_alias("__proto__"), None);
        assert_eq!(resolve_provider_alias("toString"), None);
        // Alias yang kalah tabrakan tidak boleh menang.
        assert_eq!(resolve_provider_alias("mmf").as_deref(), Some("mmf"));
    }

    #[test]
    fn builtin_headers_from_registry_transport() {
        let v = builtin_headers("anthropic");
        assert_eq!(
            v.get("anthropic-version").and_then(Value::as_str),
            Some("2023-06-01")
        );
        assert_eq!(
            v.as_object().map(|m| m.keys().next().map(String::as_str)),
            Some(Some("anthropic-version"))
        );
        assert_eq!(builtin_headers("openai"), json!({}));
        assert_eq!(builtin_headers("tidak-ada"), json!({}));
        // Provider tanpa transport (media-only) tidak ada di PROVIDERS.
        assert_eq!(builtin_headers("comfyui"), json!({}));
        // Alias sudah dikanonisasi pemanggil.
        assert_eq!(
            builtin_headers("claude")
                .get("Anthropic-Version")
                .and_then(Value::as_str),
            Some("2023-06-01")
        );
    }

    #[test]
    fn overrides_lookup_and_defaults() {
        let merged = json!({
            "providerOverrides": {
                "claude": { "headers": { "X-Custom": "ya", "123": "num" } }
            }
        });
        let out = provider_overrides(&merged, "cc").unwrap();
        let obj = out.as_object().unwrap();
        let keys: Vec<&str> = obj.keys().map(String::as_str).collect();
        assert_eq!(keys, vec!["headers", "builtinHeaders"]);
        let headers = obj["headers"].as_object().unwrap();
        let hkeys: Vec<&str> = headers.keys().map(String::as_str).collect();
        // Urutan kunci JS: "123" lebih dulu, lalu sisipan.
        assert_eq!(hkeys, vec!["123", "X-Custom"]);
        assert_eq!(
            obj["builtinHeaders"]
                .get("Anthropic-Version")
                .and_then(Value::as_str),
            Some("2023-06-01")
        );

        assert_eq!(
            provider_overrides(&json!({}), "anthropic").unwrap(),
            json!({
                "headers": {},
                "builtinHeaders": {
                    "anthropic-version": "2023-06-01",
                    "Anthropic-Beta": "claude-code-20250219,interleaved-thinking-2025-05-14"
                }
            })
        );
        // Override falsy / headers falsy -> {}.
        for bad in [
            json!({"providerOverrides": {"openai": null}}),
            json!({"providerOverrides": {"openai": false}}),
            json!({"providerOverrides": {"openai": {"headers": ""}}}),
            json!({"providerOverrides": {"openai": {}}}),
        ] {
            assert_eq!(
                provider_overrides(&bad, "openai").unwrap(),
                json!({"headers": {}, "builtinHeaders": {}})
            );
        }
        // providerOverrides bukan objek / override non-objek ->
        // fallback Node.
        assert!(provider_overrides(&json!({"providerOverrides": []}), "openai").is_none());
        assert!(provider_overrides(&json!({"providerOverrides": "x"}), "openai").is_none());
        assert!(
            provider_overrides(&json!({"providerOverrides": {"openai": "x"}}), "openai").is_none()
        );
    }

    #[test]
    fn metrics_disabled_flag_behavior() {
        let no_env = |_: &str| None;
        assert!(metrics_disabled(&json!({}), &no_env));
        assert!(metrics_disabled(
            &json!({"featureFlags": {"prometheus": false}}),
            &no_env
        ));
        assert!(!metrics_disabled(
            &json!({"featureFlags": {"prometheus": true}}),
            &no_env
        ));
        let env_on = |k: &str| (k == "YUR_FEATURE_PROMETHEUS").then(|| "yes".to_string());
        assert!(!metrics_disabled(&json!({}), &env_on));
        let env_off = |k: &str| (k == "YUR_FEATURE_PROMETHEUS").then(|| "0".to_string());
        assert!(metrics_disabled(
            &json!({"featureFlags": {"prometheus": true}}),
            &env_off
        ));
    }
}
