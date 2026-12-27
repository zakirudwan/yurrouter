//! Batch API Rust #10
//! (docs/rust-models-pricing-summary-spec.md): fungsi murni
//! POST /api/models/pricing-summary read-only, cermin route +
//! pricingRepo.getPricingForModel + pricing.js
//! (PROVIDER_PRICING -> free namespace -> MODEL_PRICING ->
//! PATTERN_PRICING). Tabel konstanta ter-embed dari codegen
//! scripts/gen-pricing-tables.mjs; golden meminta semua kunci
//! lawan fungsi JS asli. I/O (CSRF/auth/DB/fallback) di
//! main.rs. Tanpa invalidasi: tanpa tulis/audit/cache Node.

use serde_json::{json, Map, Value};
use std::sync::OnceLock;

use crate::models_read::{has_overflow_exponent, json_depth, numbers_js_safe, MAX_JSON_DEPTH};

pub const PRICING_SCOPE: &str = "pricing";
const RAW_TABLES: &str = include_str!("pricing_tables.json");
const PRICE_FIELDS: &[&str] = &["input", "output", "cached", "reasoning", "cache_creation"];
/// Properti warisan Object.prototype: lookup/assignment JS
/// bocor ke prototype, tidak dicerminkan (fallback Node).
pub(crate) const INHERITED: &[&str] = &[
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
];

/// PROVIDER_PRICING ter-embed (batch #16 GET merged):
/// objek provider -> model -> harga, urutan konstanta JS.
pub(crate) fn provider_defaults() -> Option<&'static Map<String, Value>> {
    tables().get("provider").and_then(Value::as_object)
}

fn tables() -> &'static Value {
    static TABLES: OnceLock<Value> = OnceLock::new();
    TABLES.get_or_init(|| serde_json::from_str(RAW_TABLES).unwrap_or_else(|_| json!({})))
}

/// Escape surrogate `\uD800`-`\uDFFF` di teks mentah: JSON.parse
/// JS menerimanya (pasangan maupun tidak), serde menolak yang
/// tak berpasangan. Konservatif: kemunculan apa pun sesudah
/// parse gagal = fallback.
fn has_surrogate_escape(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    while i + 5 < b.len() {
        if b[i] == b'\\' && (b[i + 1] == b'u') {
            // Byte-safe: jangan slice &str di batas yang bisa
            // memotong karakter UTF-8 sesudah \u.
            let hex = &b[i + 2..i + 6];
            if hex.iter().all(|c| c.is_ascii_hexdigit()) {
                let n = hex.iter().fold(0u32, |acc, c| {
                    acc * 16 + (*c as char).to_digit(16).unwrap_or(0)
                });
                if (0xD800..=0xDFFF).contains(&n) {
                    return true;
                }
            }
            i += 6;
        } else {
            i += 1;
        }
    }
    false
}

/// Parse JSON yang kegagalannya pasti juga gagal di JS.
/// None = parse gagal tapi mungkin sah di JS (fallback);
/// Some(None) = rusak di kedua sisi (parseJson JS -> null /
/// request.json catch -> {}); Some(Some(v)) = nilai.
pub(crate) fn parse_js_json(raw: &str) -> Option<Option<Value>> {
    if json_depth(raw) > MAX_JSON_DEPTH || has_overflow_exponent(raw) {
        return None;
    }
    match serde_json::from_str::<Value>(raw) {
        Ok(v) => Some(Some(v)),
        Err(e) => {
            // `9e308` (di bawah ambang exp >= 309) lolos
            // has_overflow_exponent tapi overflow f64 di serde.
            // JS menerimanya sebagai Infinity (lalu
            // JSON.stringify -> null), jadi bukan JSON rusak:
            // fallback Node utuh.
            if has_surrogate_escape(raw) || e.to_string().contains("number out of range") {
                None
            } else {
                Some(None)
            }
        }
    }
}

/// Teks `settings.data` untuk handler Rust: baris hilang / JSON
/// rusak di kedua sisi (`parse_js_json` -> `Some(None)`) menjadi
/// `{}` seperti `parseJson(row, {})` JS; JSON valid dikembalikan
/// apa adanya; `None` = mungkin sah di JS tetapi tidak bisa
/// dicerminkan serde (surrogate tunggal, nesting > batas,
/// overflow exponent) sehingga handler wajib fallback Node.
pub(crate) fn settings_json_for_route(text: Option<&str>) -> Option<Value> {
    let Some(raw) = text else {
        return Some(json!({}));
    };
    match parse_js_json(raw)? {
        Some(v) => Some(v),
        None => Some(json!({})),
    }
}

fn js_truthy(v: &Value) -> bool {
    crate::api::js_truthy(Some(v))
}

/// isFreeModel pricing.js untuk id ASCII (non-ASCII sudah
/// fallback): lowercase startsWith namespace bebas.
fn is_free_model(model: &str) -> bool {
    let lower = model.to_ascii_lowercase();
    tables()
        .get("freeNamespaces")
        .and_then(Value::as_array)
        .is_some_and(|ns| {
            ns.iter()
                .filter_map(Value::as_str)
                .any(|n| lower.starts_with(&n.to_ascii_lowercase()))
        })
}

/// matchPattern pricing.js: glob `*` = regex `.*` (tidak
/// menyeberang newline/CR), literal ASCII case-insensitive,
/// jangkar penuh. Pola tidak memuat newline, jadi model
/// ber-newline tidak pernah cocok pola mana pun.
#[cfg(test)]
fn glob_match(pattern: &str, model: &str) -> bool {
    if model.contains(['\n', '\r']) {
        return false;
    }
    let p: Vec<u8> = pattern.bytes().map(|b| b.to_ascii_lowercase()).collect();
    let m: Vec<u8> = model.bytes().map(|b| b.to_ascii_lowercase()).collect();
    glob_match_bytes(&p, &m)
}

/// Glob atas byte yang sudah lowercase (pola ter-embed
/// di-lowercase sekali, model sekali per resolusi).
fn glob_match_bytes(p: &[u8], m: &[u8]) -> bool {
    // Glob dua penunjuk klasik dengan backtrack bintang.
    let (mut pi, mut mi) = (0usize, 0usize);
    let (mut star, mut star_mi) = (usize::MAX, 0usize);
    while mi < m.len() {
        if pi < p.len() && p[pi] == b'*' {
            star = pi;
            star_mi = mi;
            pi += 1;
        } else if pi < p.len() && p[pi] == m[mi] {
            pi += 1;
            mi += 1;
        } else if star != usize::MAX {
            pi = star + 1;
            star_mi += 1;
            mi = star_mi;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

/// PATTERN_PRICING ter-lowercase sekali: (pola, harga).
fn patterns_lower() -> &'static Vec<(Vec<u8>, Value)> {
    static PATTERNS: OnceLock<Vec<(Vec<u8>, Value)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        tables()
            .get("pattern")
            .and_then(Value::as_array)
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|e| {
                        Some((
                            e.get("pattern")?
                                .as_str()?
                                .bytes()
                                .map(|b| b.to_ascii_lowercase())
                                .collect(),
                            e.get("pricing")?.clone(),
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
}

/// getPricingForModel konstanta pricing.js (langkah 1-4
/// tanpa kv user). Tabel ter-embed selalu objek harga.
pub(crate) fn const_pricing(provider: &str, model: &str) -> Option<Value> {
    let t = tables();
    if !provider.is_empty() {
        if let Some(v) = t
            .get("provider")
            .and_then(|p| p.get(provider))
            .and_then(|models| models.get(model))
        {
            if js_truthy(v) {
                return Some(v.clone());
            }
        }
    }
    if is_free_model(model) {
        return t.get("zero").cloned();
    }
    let base = model.rsplit('/').next().unwrap_or(model);
    for key in [base, model] {
        if let Some(v) = t.get("model").and_then(|m| m.get(key)) {
            if js_truthy(v) {
                return Some(v.clone());
            }
        }
    }
    if !base.contains(['\n', '\r']) {
        let base_lower: Vec<u8> = base.bytes().map(|b| b.to_ascii_lowercase()).collect();
        let model_lower: Vec<u8> = model.bytes().map(|b| b.to_ascii_lowercase()).collect();
        // Model penuh ber-newline tidak pernah cocok pola
        // (.* JS), walau base-nya bersih dan boleh cocok.
        let model_clean = !model.contains(['\n', '\r']);
        for (pattern, pricing) in patterns_lower() {
            if glob_match_bytes(pattern, &base_lower)
                || (model_clean && glob_match_bytes(pattern, &model_lower))
            {
                return Some(pricing.clone());
            }
        }
    }
    None
}

/// Objek harga user kv satu provider, di-parse sekali per
/// request (JS membaca ulang per model; snapshot baris di
/// sini tetap): baris absen/rusak/null = None (lanjut
/// konstanta persis JS); bentuk tak tercerminkan = Err.
pub(crate) fn user_object(
    rows: &[(String, String)],
    provider: &str,
) -> Result<Option<Map<String, Value>>, ()> {
    if provider.is_empty() {
        return Ok(None);
    }
    let Some((_, raw)) = rows.iter().find(|(k, _)| k == provider) else {
        return Ok(None);
    };
    let Some(parsed) = parse_js_json(raw) else {
        return Err(());
    };
    let Some(parsed) = parsed else {
        return Ok(None); // parseJson rusak -> null persis JS
    };
    match parsed {
        Value::Object(obj) => Ok(Some(obj)),
        Value::Null => Ok(None),
        // String/array/angka/bool = indexing length/indeks
        // JS, tidak dicerminkan.
        _ => Err(()),
    }
}

/// Harga user untuk satu model dari objek ter-parse: absen/
/// falsy = None (lanjut konstanta), truthy bukan objek atau
/// field harga truthy bukan angka = Err (fallback).
fn user_pricing(obj: Option<&Map<String, Value>>, model: &str) -> Result<Option<Value>, ()> {
    let Some(value) = obj.and_then(|o| o.get(model)) else {
        return Ok(None);
    };
    if !js_truthy(value) {
        return Ok(None);
    }
    if !value.is_object() || !numbers_js_safe(value, 0) {
        return Err(());
    }
    // Lima field harga: Number(field || 0) JS. Falsy/angka
    // dicerminkan; truthy bukan angka = fallback.
    for field in PRICE_FIELDS {
        if let Some(v) = value.get(field) {
            if js_truthy(v) && !v.is_number() {
                return Err(());
            }
        }
    }
    Ok(Some(crate::api::js_ordered(value)))
}

/// getPricingForModel repo: kv user truthy menang, lalu
/// konstanta. Err = fallback.
pub(crate) fn resolve(
    user_obj: Option<&Map<String, Value>>,
    provider: &str,
    model: &str,
) -> Result<Option<Value>, ()> {
    match user_pricing(user_obj, model)? {
        Some(v) => Ok(Some(v)),
        None => Ok(const_pricing(provider, model)),
    }
}

/// isZeroPricing route: objek + lima field Number(..||0)==0.
/// Field truthy bukan angka sudah ditolak di user_pricing;
/// konstanta selalu angka.
fn is_zero_pricing(pricing: Option<&Value>) -> bool {
    let Some(obj) = pricing.and_then(Value::as_object) else {
        return false;
    };
    PRICE_FIELDS.iter().all(|field| match obj.get(*field) {
        None => true,
        Some(v) if !js_truthy(v) => true,
        Some(v) => v.as_f64() == Some(0.0),
    })
}

fn ascii_ok(s: &str) -> bool {
    s.is_ascii() && !INHERITED.contains(&s)
}

/// POST pricing-summary: (status, body) persis JS, atau
/// None = fallback Node sebelum jawab.
pub fn summary_response(body: &[u8], rows: &[(String, String)]) -> Option<(u16, Value)> {
    // request.json() JS mendekode UTF-8 (BOM dibuang, byte
    // rusak jadi U+FFFD): bentuk itu tidak dicerminkan.
    let text = std::str::from_utf8(body).ok()?;
    if text.starts_with('\u{feff}') {
        return None;
    }
    if rows.iter().any(|(k, _)| k == "__proto__") {
        return None;
    }
    let parsed = parse_js_json(text)?;
    let Some(parsed) = parsed else {
        // request.json().catch(() => ({})) persis JS.
        return Some((200, json!({ "pricing": {} })));
    };
    if parsed.is_null() {
        // body.providerId pada null melempar -> catch route.
        return Some((500, json!({ "error": "Failed to fetch pricing summary" })));
    }
    let Some(obj) = parsed.as_object() else {
        // Array/string/angka/bool: properti undefined semua.
        return Some((200, json!({ "pricing": {} })));
    };
    let provider_id = obj
        .get("providerId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let provider_alias = obj
        .get("providerAlias")
        .and_then(Value::as_str)
        .unwrap_or(&provider_id)
        .to_string();
    if !ascii_ok(&provider_id) || !ascii_ok(&provider_alias) {
        return None;
    }
    let models: Vec<Value> = obj
        .get("models")
        .and_then(Value::as_array)
        .map(|m| m.iter().take(1000).cloned().collect())
        .unwrap_or_default();

    // Assignment objek JS: duplikat menimpa, posisi pertama
    // tetap (Map preserve_order); integer-like diurutkan
    // js_ordered di akhir persis JSON.stringify.
    let mut pricing = Map::new();
    // Objek kv user di-parse malas sekali per provider/alias:
    // alias yang tidak pernah dikonsultasikan JS tidak boleh
    // memaksa fallback.
    let mut user_provider: Option<Result<Option<Map<String, Value>>, ()>> = None;
    let mut user_alias: Option<Result<Option<Map<String, Value>>, ()>> = None;
    for raw_id in &models {
        if !js_truthy(raw_id) {
            continue; // String(rawId || "") kosong dilewati
        }
        let Some(id) = raw_id.as_str() else {
            return None; // String(angka/bool/objek/array) JS
        };
        let base = id.rsplit('/').next().unwrap_or(id);
        if !ascii_ok(id) || INHERITED.contains(&base) {
            return None;
        }
        let provider_obj = user_provider.get_or_insert_with(|| user_object(rows, &provider_id));
        let Ok(provider_obj) = provider_obj else {
            return None;
        };
        let resolved = match resolve(provider_obj.as_ref(), &provider_id, id) {
            Ok(Some(v)) => Some(v),
            Ok(None) if provider_alias != provider_id => {
                let alias_obj =
                    user_alias.get_or_insert_with(|| user_object(rows, &provider_alias));
                let Ok(alias_obj) = alias_obj else {
                    return None;
                };
                match resolve(alias_obj.as_ref(), &provider_alias, id) {
                    Ok(v) => v,
                    Err(()) => return None,
                }
            }
            Ok(None) => None,
            Err(()) => return None,
        };
        let zero = is_zero_pricing(resolved.as_ref());
        let free = zero
            || is_free_model(id)
            || is_free_model(&format!("{provider_alias}/{id}"))
            || id.ends_with(":free");
        let is_paid = resolved.is_some() && !free && !zero;
        pricing.insert(
            id.to_string(),
            json!({
                "pricing": resolved.unwrap_or(Value::Null),
                "isFree": free,
                "isPaid": is_paid,
            }),
        );
    }
    Some((
        200,
        json!({ "pricing": crate::api::js_ordered(&Value::Object(pricing)) }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(body: &str, rows: Vec<(String, String)>) -> Option<(u16, Value)> {
        summary_response(body.as_bytes(), &rows)
    }

    #[test]
    fn konstanta_model_pola_free_dan_null() {
        let (status, v) = run(
            r#"{"providerId":"anthropic","models":["claude-sonnet-4-6","vendor/claude-sonnet-4-6","claude-opus-9-9","CLINE-FREE/apa","x:free","tidak-ada-xyz"]}"#,
            vec![],
        )
        .unwrap();
        assert_eq!(status, 200);
        let p = &v["pricing"];
        assert_eq!(p["claude-sonnet-4-6"]["pricing"]["input"], json!(3));
        assert_eq!(p["claude-sonnet-4-6"]["isPaid"], json!(true));
        assert_eq!(
            p["vendor/claude-sonnet-4-6"]["pricing"],
            p["claude-sonnet-4-6"]["pricing"]
        );
        // Pola claude-opus-* sesudah MODEL_PRICING absen.
        assert_eq!(p["claude-opus-9-9"]["isPaid"], json!(true));
        assert_eq!(p["CLINE-FREE/apa"]["isFree"], json!(true));
        assert_eq!(p["CLINE-FREE/apa"]["pricing"]["input"], json!(0));
        assert_eq!(p["x:free"]["isFree"], json!(true));
        assert_eq!(p["x:free"]["pricing"], Value::Null);
        assert_eq!(p["tidak-ada-xyz"]["pricing"], Value::Null);
        assert_eq!(p["tidak-ada-xyz"]["isPaid"], json!(false));
    }

    #[test]
    fn user_kv_menang_alias_dan_falsy_lanjut() {
        let rows = vec![
            (
                "prov".into(),
                r#"{"m1":{"input":9,"output":9},"m2":null,"m3":{}}"#.into(),
            ),
            ("alias".into(), r#"{"m2":{"input":1}}"#.into()),
        ];
        let (_, v) = run(
            r#"{"providerId":"prov","providerAlias":"alias","models":["m1","m2","m3"]}"#,
            rows,
        )
        .unwrap();
        let p = &v["pricing"];
        assert_eq!(p["m1"]["pricing"]["input"], json!(9));
        // m2 falsy di prov -> konstanta prov null -> alias menang.
        assert_eq!(p["m2"]["pricing"]["input"], json!(1));
        // {} truthy + zero pricing -> free, bukan paid.
        assert_eq!(p["m3"]["isFree"], json!(true));
        assert_eq!(p["m3"]["isPaid"], json!(false));
    }

    #[test]
    fn body_bentuk_js_dan_urutan_kunci() {
        assert_eq!(run("bukan json", vec![]).unwrap().1, json!({"pricing":{}}));
        assert_eq!(run("", vec![]).unwrap().1, json!({"pricing":{}}));
        assert_eq!(run("[1,2]", vec![]).unwrap().1, json!({"pricing":{}}));
        assert_eq!(run("null", vec![]).unwrap().0, 500);
        let (_, v) = run(r#"{"models":["10","2","b",null,false,0,"","b"]}"#, vec![]).unwrap();
        let keys: Vec<&String> = v["pricing"].as_object().unwrap().keys().collect();
        assert_eq!(keys, vec!["2", "10", "b"]);
    }

    #[test]
    fn fallback_bentuk_tak_tercerminkan() {
        for body in [
            r#"{"models":[123]}"#,
            r#"{"models":[true]}"#,
            r#"{"models":[{}]}"#,
            r#"{"models":["__proto__"]}"#,
            r#"{"models":["x/constructor"]}"#,
            r#"{"providerId":"constructor","models":["m"]}"#,
            "{\"models\":[\"m\\u00e9\"]}",
            r#"{"models":["\ud800"]}"#,
            r#"{"models":["m"],"x":1e999}"#,
        ] {
            assert!(run(body, vec![]).is_none(), "{body}");
        }
        // Kv aneh: __proto__, value bukan objek, harga string.
        assert!(run(
            r#"{"providerId":"p","models":["m"]}"#,
            vec![("__proto__".into(), "{}".into())]
        )
        .is_none());
        assert!(run(
            r#"{"providerId":"p","models":["m"]}"#,
            vec![("p".into(), r#""string""#.into())]
        )
        .is_none());
        assert!(run(
            r#"{"providerId":"p","models":["m"]}"#,
            vec![("p".into(), r#"{"m":{"input":"0"}}"#.into())]
        )
        .is_none());
        // Value kv rusak = konstanta persis JS, bukan fallback.
        assert!(run(
            r#"{"providerId":"p","models":["claude-sonnet-4-6"]}"#,
            vec![("p".into(), "bukan-json".into())]
        )
        .is_some());
    }

    #[test]
    fn parse_js_json_number_out_of_range_fallback() {
        assert_eq!(
            parse_js_json(r#"{"_managedBy":"yurrouter","x":9e308}"#),
            None
        );
        assert_eq!(
            parse_js_json(&format!(r#"{{"x":{}}}"#, "9".repeat(310))),
            None
        );
        assert!(parse_js_json(r#"{"x":1e308}"#).unwrap().is_some());
        assert!(parse_js_json(r#"{"x":1e21}"#).unwrap().is_some());
        // Pola seperti eksponen di dalam string bukan angka:
        // envelope terenkripsi/secret acak tidak boleh fallback.
        assert_eq!(
            parse_js_json(r#"{"iv":"abc1e309xyz","data":"1e999"}"#),
            Some(Some(json!({"iv": "abc1e309xyz", "data": "1e999"})))
        );
    }

    #[test]
    fn settings_json_for_route_fallback_only_when_js_may_accept() {
        assert_eq!(settings_json_for_route(None), Some(json!({})));
        assert_eq!(settings_json_for_route(Some("bukan-json")), Some(json!({})));
        assert_eq!(
            settings_json_for_route(Some(r#"{"requireLogin":true}"#)),
            Some(json!({"requireLogin": true}))
        );
        // Mungkin sah di JS, ditolak serde -> fallback Node.
        assert_eq!(settings_json_for_route(Some(r#"{"x":"\ud800"}"#)), None);
        assert_eq!(settings_json_for_route(Some(r#"{"x":9e308}"#)), None);
        let deep = format!("{}1{}", "[".repeat(140), "]".repeat(140));
        assert_eq!(settings_json_for_route(Some(&deep)), None);
    }

    #[test]
    fn glob_newline_dan_kapital() {
        assert!(glob_match("claude-*", "CLAUDE-OPUS-9"));
        assert!(!glob_match("claude-*", "claude-\nopus"));
        assert!(glob_match("*-codex", "gpt-5-codex"));
        assert!(!glob_match("gpt-4o", "gpt-4o-mini"));
        assert!(glob_match("qwen*", "qwen3-coder"));
        // Model penuh ber-newline: pola hanya boleh cocok
        // lewat base bersih, bukan menyeberang newline.
        let (_, v) = run(r#"{"models":["claude-\nopus-9/x"]}"#, vec![]).unwrap();
        assert_eq!(v["pricing"]["claude-\nopus-9/x"]["pricing"], Value::Null);
        // Escape surrogate diikuti UTF-8: fallback, bukan panic.
        assert!(run("{\"models\":[\"\\ud800\u{00e9}x\"]}", vec![]).is_none());
    }
}
