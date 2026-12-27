//! Batch API routes Rust #4 (docs/rust-api-batch4-spec.md): katalog
//! provider `GET /api/providers?catalog=1`, cermin
//! getProviderCatalog() = REGISTRY.map(getProviderMetadata).
//! Field mentah registry ter-embed dari codegen
//! scripts/gen-provider-catalog.mjs; logika metadata
//! (providerMetadata.js + providerMeta.js) dihitung di sini.
//! Golden differential membandingkan lawan JS hidup, jadi registry
//! berubah tanpa codegen ulang = golden merah, bukan katalog basi.

use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use crate::api::js_truthy;

const RAW_CATALOG: &str = include_str!("provider_catalog.json");

/// PROVIDER_CATEGORIES providerMeta.js (id -> label).
const CATEGORY_LABELS: &[(&str, &str)] = &[
    ("apikey", "Kunci API"),
    ("oauth", "OAuth"),
    ("freeTier", "Tingkat Gratis"),
    ("free", "Gratis / Tanpa Auth"),
    ("webCookie", "Kue Web"),
];

/// MEDIA_KIND_FROM_CONFIG providerMeta.js, urutan objek JS persis
/// (urutan ini menentukan urutan serviceKinds turunan di Set).
const MEDIA_KIND_FROM_CONFIG: &[(&str, &str)] = &[
    ("ttsConfig", "tts"),
    ("sttConfig", "stt"),
    ("embeddingConfig", "embedding"),
    ("imageConfig", "image"),
    ("imageToTextConfig", "imageToText"),
    ("videoConfig", "video"),
    ("musicConfig", "music"),
    ("searchViaChat", "webSearch"),
    ("fetchConfig", "webFetch"),
    ("systemoneConfig", "systemone"),
    ("ocrConfig", "ocr"),
];

/// JS `a || b`: a bila truthy, selain itu b. None = undefined
/// (kunci hilang di JSON.stringify).
fn or_truthy(a: Option<&Value>, b: Option<&Value>) -> Option<Value> {
    if js_truthy(a) {
        a.cloned()
    } else {
        b.cloned()
    }
}

/// JS `x || null`.
fn or_null(v: Option<&Value>) -> Value {
    if js_truthy(v) {
        v.cloned().unwrap_or(Value::Null)
    } else {
        Value::Null
    }
}

/// JS String(x) untuk label kategori tak dikenal.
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

fn category_label(category: Option<&Value>) -> String {
    if let Some(cat) = category.and_then(|c| c.as_str()) {
        if let Some((_, label)) = CATEGORY_LABELS.iter().find(|(id, _)| *id == cat) {
            return (*label).to_string();
        }
    }
    // getCategoryLabel: label || String(category || "unknown")
    match category {
        Some(c) if js_truthy(Some(c)) => js_string(c),
        _ => "unknown".into(),
    }
}

/// resolveProviderServiceKinds: Set berurutan deklarasi ->
/// media.serviceKinds -> turunan config; kosong -> ["llm"].
/// None = bentuk yang di JS melempar (media.serviceKinds truthy
/// bukan iterable) -> fallback Node.
pub(crate) fn service_kinds(entry: &Value) -> Option<Value> {
    let mut kinds: Vec<Value> = Vec::new();
    let mut add = |k: Value| {
        if !kinds.contains(&k) {
            kinds.push(k);
        }
    };
    if let Some(declared) = entry.get("serviceKinds").and_then(|v| v.as_array()) {
        for k in declared {
            add(k.clone());
        }
    }
    match entry.get("mediaServiceKinds") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) => {
            for k in items {
                add(k.clone());
            }
        }
        // String iterable per karakter di JS; bentuk lain truthy
        // melempar TypeError. Keduanya tidak ada di registry:
        // fallback Node yang memutuskan, bukan tebakan Rust.
        Some(other) if js_truthy(Some(other)) => return None,
        Some(_) => {}
    }
    let config_keys: Vec<&str> = entry
        .get("configKeys")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    for (config_key, kind) in MEDIA_KIND_FROM_CONFIG {
        if config_keys.contains(config_key) {
            add(json!(kind));
        }
    }
    if kinds.is_empty() {
        kinds.push(json!("llm"));
    }
    Some(Value::Array(kinds))
}

/// isLocalProvider: baseUrl "local-device" persis atau cocok
/// /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0/i.
fn is_local(entry: &Value) -> bool {
    let Some(urls) = entry.get("baseUrls").and_then(|v| v.as_array()) else {
        return false;
    };
    urls.iter().filter_map(|u| u.as_str()).any(|u| {
        u == "local-device" || {
            let lower = u.to_ascii_lowercase();
            ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]
                .iter()
                .any(|p| lower.contains(p))
        }
    })
}

/// isTosAvoidProvider: tosAvoid === true, atau
/// (display.deprecationNotice ?? deprecationNotice) === "RISK_NOTICE".
fn tos_avoid(entry: &Value) -> bool {
    if entry.get("tosAvoid") == Some(&Value::Bool(true)) {
        return true;
    }
    let notice = entry
        .get("display")
        .and_then(|d| d.get("deprecationNotice"))
        .filter(|v| !v.is_null())
        .or_else(|| entry.get("deprecationNotice"));
    notice.and_then(|v| v.as_str()) == Some("RISK_NOTICE")
}

/// getProviderMetadata satu entri mentah. None -> fallback Node.
pub fn provider_metadata(entry: &Value) -> Option<Value> {
    if !entry.is_object() {
        return None;
    }
    // const display = entry.display || {}
    let empty = json!({});
    let display = if js_truthy(entry.get("display")) {
        entry.get("display").unwrap_or(&empty)
    } else {
        &empty
    };
    let id = entry.get("id");
    let category = entry.get("category");
    let tos = tos_avoid(entry);
    let excluded = match entry.get("excludedFromAuto") {
        Some(Value::Bool(b)) => *b,
        _ => tos,
    };
    let is_free = matches!(category.and_then(|c| c.as_str()), Some("free" | "freeTier"))
        || entry.get("hasFree") == Some(&Value::Bool(true));

    let mut out = Map::new();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(v) = value {
            out.insert(key.into(), v);
        }
    };
    put("id", id.cloned());
    put("alias", or_truthy(entry.get("uiAlias"), entry.get("alias")));
    put("name", or_truthy(display.get("name"), id));
    put("icon", Some(or_null(display.get("icon"))));
    put("color", Some(or_null(display.get("color"))));
    put("textIcon", Some(or_null(display.get("textIcon"))));
    put("category", category.cloned());
    put("categoryLabel", Some(json!(category_label(category))));
    // priority ?? 999 (null ikut 999, 0 tetap 0)
    put(
        "priority",
        Some(match entry.get("priority") {
            None | Some(Value::Null) => json!(999),
            Some(v) => v.clone(),
        }),
    );
    put("hidden", Some(json!(js_truthy(entry.get("hidden")))));
    put("noAuth", Some(json!(js_truthy(entry.get("noAuth")))));
    put("serviceKinds", Some(service_kinds(entry)?));
    put("authModes", Some(or_null(entry.get("authModes"))));
    put("authType", Some(or_null(entry.get("authType"))));
    put("hasFree", Some(json!(js_truthy(entry.get("hasFree")))));
    put("freeQuotas", Some(or_null(entry.get("freeQuotas"))));
    put("freeNote", Some(or_null(entry.get("freeNote"))));
    put(
        "passthroughModels",
        Some(json!(js_truthy(entry.get("passthroughModels")))),
    );
    put("hasOAuth", Some(json!(js_truthy(entry.get("hasOAuth")))));
    put("isLocal", Some(json!(is_local(entry))));
    put("isFree", Some(json!(is_free)));
    put("tosAvoid", Some(json!(tos)));
    put("excludedFromAuto", Some(json!(excluded)));
    Some(Value::Object(out))
}

/// Entri registry mentah ter-embed, di-parse sekali.
fn raw_entries() -> Option<&'static Vec<Value>> {
    static RAW: OnceLock<Option<Vec<Value>>> = OnceLock::new();
    RAW.get_or_init(|| {
        let raw: Value = serde_json::from_str(RAW_CATALOG).ok()?;
        raw.as_array().cloned()
    })
    .as_ref()
}

/// Entri mentah satu provider id persis (batch mutasi #6:
/// validasi kategori/authModes/display name create
/// apikey). None = id tidak ada / katalog rusak ->
/// fallback Node yang menormalisasi/memutuskan.
pub fn raw_provider(id: &str) -> Option<Value> {
    raw_entries()?
        .iter()
        .find(|entry| entry.get("id").and_then(|v| v.as_str()) == Some(id))
        .cloned()
}

fn feature_provider_ids(flag: &str) -> Option<Vec<String>> {
    let entries = raw_entries()?;
    let mut ids = Vec::new();
    for entry in entries {
        if js_truthy(entry.get(flag)) {
            let id = entry.get("id")?.as_str()?;
            ids.push(id.to_string());
        }
    }
    Some(ids)
}

/// Batch API #58: `USAGE_SUPPORTED_PROVIDERS` (providers.js) =
/// `REGISTRY.filter(r => r.features?.usage).map(r => r.id)`. Urutan
/// registry persis. None = katalog ter-embed rusak -> fallback Node.
pub fn usage_provider_ids() -> Option<&'static Vec<String>> {
    static IDS: OnceLock<Option<Vec<String>>> = OnceLock::new();
    IDS.get_or_init(|| feature_provider_ids("usage")).as_ref()
}

/// Batch API #58: `USAGE_APIKEY_PROVIDERS` (providers.js) =
/// `REGISTRY.filter(r => r.features?.usageApikey).map(r => r.id)`.
pub fn usage_apikey_provider_ids() -> Option<&'static Vec<String>> {
    static IDS: OnceLock<Option<Vec<String>>> = OnceLock::new();
    IDS.get_or_init(|| feature_provider_ids("usageApikey"))
        .as_ref()
}

/// Urutan kategori AI_PROVIDERS (providers.js): spread
/// free, freeTier, oauth, apikey, webCookie.
const AI_PROVIDER_CATEGORIES: &[&str] = &["free", "freeTier", "oauth", "apikey", "webCookie"];

/// Kunci array-index JS kanonis (0..2^32-2): Object.values
/// mengurutkannya menaik sebelum kunci string lain.
fn array_index_key(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u64 = key.parse().ok()?;
    (n < 4_294_967_295).then_some(n as u32)
}

/// Lookup nama provider persis route usage/providers:
/// `getProviderByAlias(id) || AI_PROVIDERS[id]`, lalu
/// `.name` (display.name buildProviderEntry).
/// Hasil: None = katalog rusak (fallback Node);
/// Some(None) = tidak ada entri; Some(Some(None)) = entri
/// ada tapi name falsy/bukan string (route memakai id);
/// Some(Some(Some(name))) = nama tampilan.
pub fn ai_provider_lookup(id: &str) -> Option<Option<Option<String>>> {
    let entries = raw_entries()?;
    // AI_PROVIDERS: per kategori Object.fromEntries(id ->
    // entry), lalu spread berurutan kategori. Id duplikat:
    // nilai belakangan menang, posisi kunci pertama tetap.
    let mut ordered: Vec<(&str, &Value)> = Vec::new();
    for category in AI_PROVIDER_CATEGORIES {
        for entry in entries {
            if entry.get("category").and_then(|v| v.as_str()) != Some(category) {
                continue;
            }
            // Id bukan string / display.name truthy bukan
            // string: semantik kunci objek + nama JS tidak
            // dicerminkan -> katalog dianggap rusak (fallback).
            let entry_id = entry.get("id").and_then(|v| v.as_str())?;
            match entry.get("display").and_then(|d| d.get("name")) {
                None | Some(Value::Null) | Some(Value::String(_)) => {}
                Some(other) if !js_truthy(Some(other)) => {}
                Some(_) => return None,
            }
            match ordered.iter_mut().find(|(k, _)| *k == entry_id) {
                Some(slot) => slot.1 = entry,
                None => ordered.push((entry_id, entry)),
            }
        }
    }
    // Object.values: kunci array-index menaik dulu, sisanya
    // urutan sisip (sort stabil).
    let mut values: Vec<(&str, &Value)> = ordered.clone();
    values.sort_by_key(|(k, _)| match array_index_key(k) {
        Some(n) => (0, n),
        None => (1, 0),
    });
    let name_of = |entry: &Value| -> Option<String> {
        entry
            .get("display")
            .and_then(|d| d.get("name"))
            .and_then(|n| n.as_str())
            .filter(|n| !n.is_empty())
            .map(str::to_string)
    };
    // getProviderByAlias: alias = uiAlias || alias.
    for (_, entry) in &values {
        let alias = or_truthy(entry.get("uiAlias"), entry.get("alias"));
        let alias_match = alias.as_ref().and_then(|a| a.as_str()) == Some(id);
        let id_match = entry.get("id").and_then(|v| v.as_str()) == Some(id);
        if alias_match || id_match {
            return Some(Some(name_of(entry)));
        }
    }
    // AI_PROVIDERS[id] langsung (hanya tercapai untuk kunci
    // warisan Object.prototype, ditangani pemanggil).
    match ordered.iter().find(|(k, _)| *k == id) {
        Some((_, entry)) => Some(Some(name_of(entry))),
        None => Some(None),
    }
}

/// `isFreeProvider(entry)` providerMetadata.js:
/// `category === "free" || category === "freeTier" || hasFree === true`
/// (ketat, bukan truthy).
fn is_free_entry(entry: &Value) -> bool {
    matches!(
        entry.get("category").and_then(Value::as_str),
        Some("free" | "freeTier")
    ) || entry.get("hasFree") == Some(&Value::Bool(true))
}

/// Batch API #59: `ALIAS_TO_ID` comboSteps.js (dibangun urut REGISTRY:
/// `entry.alias` lalu `entry.aliases[]` lalu `entry.id`; kunci sama
/// ditimpa, nilai terakhir menang) + `canonicalProviderId(provider)`:
/// `if (!provider) return provider; return ALIAS_TO_ID.get(provider) || provider`.
pub fn canonical_provider_id(provider: &str) -> String {
    if provider.is_empty() {
        return String::new();
    }
    static MAP: OnceLock<Option<HashMap<String, String>>> = OnceLock::new();
    let map = MAP.get_or_init(|| {
        let entries = raw_entries()?;
        let mut map: HashMap<String, String> = HashMap::new();
        for entry in entries {
            let id = entry.get("id").and_then(Value::as_str)?;
            if let Some(alias) = entry.get("alias").and_then(Value::as_str) {
                if !alias.is_empty() {
                    map.insert(alias.to_string(), id.to_string());
                }
            }
            if let Some(aliases) = entry.get("aliases").and_then(Value::as_array) {
                for a in aliases {
                    if let Some(a) = a.as_str() {
                        map.insert(a.to_string(), id.to_string());
                    }
                }
            }
            map.insert(id.to_string(), id.to_string());
        }
        Some(map)
    });
    match map {
        Some(m) => m
            .get(provider)
            .cloned()
            .unwrap_or_else(|| provider.to_string()),
        None => provider.to_string(),
    }
}

/// Batch API #59: himpunan provider gratis freeRankings.js:
/// untuk tiap katalog `p` dengan `p.isFree`, tambahkan
/// `canonicalProviderId(String(p.id))` dan `canonicalProviderId(String(p.alias))`
/// (`p.alias = uiAlias || alias`) ke Set berurutan.
/// None = katalog ter-embed tidak bisa dicerminkan -> fallback Node.
pub fn free_provider_ids() -> Option<&'static Vec<String>> {
    static IDS: OnceLock<Option<Vec<String>>> = OnceLock::new();
    IDS.get_or_init(|| {
        let entries = raw_entries()?;
        let mut out: Vec<String> = Vec::new();
        let mut add = |raw: &Value| -> Option<()> {
            if !js_truthy(Some(raw)) {
                return Some(());
            }
            let s = raw.as_str()?;
            let canonical = canonical_provider_id(s);
            if !out.contains(&canonical) {
                out.push(canonical);
            }
            Some(())
        };
        for entry in entries {
            if !is_free_entry(entry) {
                continue;
            }
            if let Some(id) = entry.get("id") {
                add(id)?;
            }
            let alias = if js_truthy(entry.get("uiAlias")) {
                entry.get("uiAlias")
            } else {
                entry.get("alias")
            };
            if let Some(alias) = alias {
                add(alias)?;
            }
        }
        Some(out)
    })
    .as_ref()
}

/// Model provider free no-auth yang dipakai freeRankings.js
/// (hanya id + displayName hasil `m.name || null`).
pub struct FreeNoAuthModel {
    pub id: String,
    pub display_name: Value,
}

/// Provider free no-auth LLM + model statisnya (freeNoAuth.js
/// `listFreeNoAuthLlmProviders`).
pub struct FreeNoAuthProvider {
    pub id: String,
    pub models: Vec<FreeNoAuthModel>,
}

/// `m?.id` truthy sebagai id model: `Some(Some(id))` = string dipakai,
/// `Some(None)` = model dilewati, `None` = truthy non-string yang tidak
/// bisa dicerminkan persis -> fallback Node.
fn free_no_auth_model_id(m: &Value) -> Option<Option<&str>> {
    let Some(mid_val) = m.get("id").filter(|v| js_truthy(Some(v))) else {
        return Some(None);
    };
    mid_val.as_str().map(Some)
}

/// Batch API #59: `listFreeNoAuthLlmProviders({ allConnections })`
/// freeNoAuth.js. `deactivated` = id provider yang semua koneksinya
/// nonaktif (`deactivatedProviderIds`). None = katalog ter-embed tidak
/// bisa dicerminkan -> fallback Node.
pub fn free_no_auth_llm_providers(
    deactivated: &HashSet<String>,
) -> Option<Vec<FreeNoAuthProvider>> {
    let entries = raw_entries()?;
    let mut out: Vec<FreeNoAuthProvider> = Vec::new();
    for entry in entries {
        // `if (!entry?.id || ...) continue`
        let Some(id) = entry.get("id").and_then(Value::as_str) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        if entry.get("category").and_then(Value::as_str) != Some("free") {
            continue;
        }
        if !js_truthy(entry.get("noAuth")) || js_truthy(entry.get("hidden")) {
            continue;
        }
        if deactivated.contains(id) {
            continue;
        }
        // resolveProviderServiceKinds dengan try/catch JS:
        // gagal -> entry.serviceKinds || ["llm"].
        let kinds = match service_kinds(entry) {
            Some(Value::Array(kinds)) => kinds,
            Some(_) => return None,
            None => match entry.get("serviceKinds") {
                Some(Value::Array(kinds)) => kinds.clone(),
                Some(v) if js_truthy(Some(v)) => return None,
                _ => vec![json!("llm")],
            },
        };
        if !kinds.iter().any(|k| k.as_str() == Some("llm")) {
            continue;
        }
        let models = match entry.get("models") {
            Some(Value::Array(models)) => models,
            _ => continue,
        };
        let mut filtered: Vec<FreeNoAuthModel> = Vec::new();
        for m in models {
            // `m?.id` truthy; non-string truthy tidak bisa dicerminkan
            // persis sebagai id model -> fallback.
            let mid = match free_no_auth_model_id(m) {
                Some(Some(mid)) => mid,
                Some(None) => continue,
                None => return None,
            };
            // `const kind = m?.kind || m?.type; return !kind || kind === "llm"`
            let kind = if js_truthy(m.get("kind")) {
                m.get("kind")
            } else {
                m.get("type")
            };
            if js_truthy(kind) && kind.and_then(Value::as_str) != Some("llm") {
                continue;
            }
            if js_truthy(m.get("imageGen")) {
                continue;
            }
            let display_name = if js_truthy(m.get("name")) {
                m.get("name").cloned().unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            filtered.push(FreeNoAuthModel {
                id: mid.to_string(),
                display_name,
            });
        }
        if filtered.is_empty() {
            continue;
        }
        out.push(FreeNoAuthProvider {
            id: id.to_string(),
            models: filtered,
        });
    }
    Some(out)
}

/// Katalog penuh ter-embed, dibangun sekali per proses.
/// None (JSON mentah rusak) -> fallback Node.
pub fn provider_catalog() -> Option<Value> {
    static CATALOG: OnceLock<Option<Value>> = OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let entries = raw_entries()?;
            let mut catalog = Vec::with_capacity(entries.len());
            for entry in entries {
                catalog.push(provider_metadata(entry)?);
            }
            Some(Value::Array(catalog))
        })
        .clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_truthiness_nullish_and_dropped_alias() {
        // uiAlias kosong -> alias; keduanya falsy -> kunci hilang.
        let e = provider_metadata(&json!({
            "id": "x", "uiAlias": "", "alias": "xa",
            "display": {"name": "", "icon": null},
            "category": "oauth", "priority": 0,
        }))
        .unwrap();
        assert_eq!(e["alias"], "xa");
        assert_eq!(e["name"], "x");
        assert_eq!(e["icon"], Value::Null);
        assert_eq!(e["categoryLabel"], "OAuth");
        assert_eq!(e["priority"], 0);
        assert_eq!(e["serviceKinds"], json!(["llm"]));
        let no_alias = provider_metadata(&json!({"id": "gitlab", "category": "oauth"})).unwrap();
        assert!(no_alias.get("alias").is_none());
        // priority null -> 999; kategori tak dikenal -> String(category)
        let odd = provider_metadata(&json!({
            "id": "y", "category": "aneh", "priority": null,
        }))
        .unwrap();
        assert_eq!(odd["priority"], 999);
        assert_eq!(odd["categoryLabel"], "aneh");
        let no_cat = provider_metadata(&json!({"id": "z"})).unwrap();
        assert!(no_cat.get("category").is_none());
        assert_eq!(no_cat["categoryLabel"], "unknown");
    }

    #[test]
    fn metadata_service_kinds_set_order_and_config_derivation() {
        let e = provider_metadata(&json!({
            "id": "m", "category": "apikey",
            "serviceKinds": ["llm", "image", "llm"],
            "mediaServiceKinds": ["tts", "image"],
            "configKeys": ["ocrConfig", "ttsConfig", "bogusConfig"],
        }))
        .unwrap();
        // Deklarasi, lalu media, lalu config urutan MEDIA_KIND_FROM_CONFIG
        // (tts sebelum ocr walau configKeys ocr duluan), dedup.
        assert_eq!(e["serviceKinds"], json!(["llm", "image", "tts", "ocr"]));
        // media.serviceKinds truthy bukan array -> fallback.
        assert!(provider_metadata(&json!({
            "id": "m", "mediaServiceKinds": 5,
        }))
        .is_none());
    }

    #[test]
    fn metadata_local_free_tos_excluded() {
        let local = provider_metadata(&json!({
            "id": "l", "category": "apikey",
            "baseUrls": ["https://example.com", "http://LOCALHOST:11434/v1"],
        }))
        .unwrap();
        assert_eq!(local["isLocal"], true);
        assert_eq!(local["isFree"], false);
        let device = provider_metadata(&json!({
            "id": "d", "category": "free", "baseUrls": ["local-device"],
        }))
        .unwrap();
        assert_eq!(device["isLocal"], true);
        assert_eq!(device["isFree"], true);
        // hasFree truthy bukan true: field !! true, isFree ketat false.
        let quasi = provider_metadata(&json!({
            "id": "q", "category": "apikey", "hasFree": 1,
        }))
        .unwrap();
        assert_eq!(quasi["hasFree"], true);
        assert_eq!(quasi["isFree"], false);
        // RISK_NOTICE display; display null jatuh ke field atas.
        let risk = provider_metadata(&json!({
            "id": "r", "category": "oauth",
            "display": {"deprecationNotice": null},
            "deprecationNotice": "RISK_NOTICE",
        }))
        .unwrap();
        assert_eq!(risk["tosAvoid"], true);
        assert_eq!(risk["excludedFromAuto"], true);
        // excludedFromAuto boolean eksplisit menang atas tosAvoid.
        let override_ = provider_metadata(&json!({
            "id": "o", "category": "oauth", "tosAvoid": true,
            "excludedFromAuto": false,
        }))
        .unwrap();
        assert_eq!(override_["tosAvoid"], true);
        assert_eq!(override_["excludedFromAuto"], false);
    }

    #[test]
    fn free_no_auth_model_id_conservative() {
        assert_eq!(
            free_no_auth_model_id(&json!({ "id": "m" })),
            Some(Some("m"))
        );
        assert_eq!(free_no_auth_model_id(&json!({ "id": "" })), Some(None));
        assert_eq!(free_no_auth_model_id(&json!({})), Some(None));
        assert_eq!(free_no_auth_model_id(&json!({ "id": null })), Some(None));
        assert_eq!(free_no_auth_model_id(&json!({ "id": 123 })), None);
        assert_eq!(free_no_auth_model_id(&json!({ "id": ["m"] })), None);
    }

    #[test]
    fn embedded_catalog_shape() {
        let catalog = provider_catalog().expect("katalog ter-embed parse");
        let entries = catalog.as_array().unwrap();
        assert_eq!(entries.len(), 430);
        let by_id = |id: &str| entries.iter().find(|e| e["id"] == id).unwrap();
        assert!(by_id("gitlab").get("alias").is_none());
        assert_eq!(by_id("antigravity")["tosAvoid"], true);
        assert_eq!(by_id("ollama-local")["isLocal"], true);
        assert_eq!(by_id("lightning-ai")["excludedFromAuto"], true);
        assert_eq!(by_id("lightning-ai")["tosAvoid"], false);
        // Turunan config: openrouter ketambahan image (komentar Fase 0).
        assert!(by_id("openrouter")["serviceKinds"]
            .as_array()
            .unwrap()
            .contains(&json!("image")));
        // Urutan field persis getProviderMetadata.
        let keys: Vec<&str> = by_id("openrouter")
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "alias",
                "name",
                "icon",
                "color",
                "textIcon",
                "category",
                "categoryLabel",
                "priority",
                "hidden",
                "noAuth",
                "serviceKinds",
                "authModes",
                "authType",
                "hasFree",
                "freeQuotas",
                "freeNote",
                "passthroughModels",
                "hasOAuth",
                "isLocal",
                "isFree",
                "tosAvoid",
                "excludedFromAuto",
            ]
        );
    }
}
