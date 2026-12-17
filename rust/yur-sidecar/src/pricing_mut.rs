//! Batch API Rust #16 (docs/rust-pricing-spec.md): fungsi
//! murni GET/PATCH/DELETE /api/pricing, cermin route +
//! pricingRepo + PROVIDER_PRICING pricing.js. I/O (guard,
//! body, transaksi, notify) di main.rs dan
//! yur_db::pricing_writer. GET selalu segar dari DB
//! (cache Node 5 detik tidak ditiru, deviasi terarah aman
//! di spec); PATCH/DELETE notify kanal pricing-invalidate
//! sesudah COMMIT supaya cache Node dibersihkan persis
//! invalidate() JS. Budget-per-key tidak disentuh.

use serde_json::{json, Map, Value};
use yur_db::pricing_writer::{PricingDecision, PricingRow, PricingWrite};

use crate::models_read::numbers_js_safe;
use crate::pricing::{parse_js_json, provider_defaults, INHERITED};

const PRICE_FIELDS: &[&str] = &["input", "output", "cached", "reasoning", "cache_creation"];

/// Notify invalidasi cache Node sesudah COMMIT mutasi
/// (payload v1 kanal pricing-invalidate, tanpa audit
/// persis JS).
pub struct Invalidation;

impl Invalidation {
    pub fn payload(&self, event_id: &str) -> Value {
        json!({
            "v": 1,
            "eventId": event_id,
            "type": "pricing.updated",
        })
    }
}

/// Provider/model yang assignment/lookup JS-nya tidak
/// bocor ke Object.prototype. `__proto__` termasuk
/// INHERITED: provider/model itu di JS hilang dari
/// respons / mempolusi prototype, tidak dikodifikasi.
fn name_ok(s: &str) -> bool {
    !INHERITED.contains(&s)
}

fn js_falsy(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(false) => true,
        Value::String(s) => s.is_empty(),
        Value::Number(n) => n.as_f64() == Some(0.0),
        _ => false,
    }
}

/// Baris writer -> baris teks; Unmirrorable = None.
fn rows_text(rows: &[PricingRow]) -> Option<Vec<(String, String)>> {
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        match row {
            PricingRow::Text { key, value } => out.push((key.clone(), value.clone())),
            PricingRow::Unmirrorable => return None,
        }
    }
    Some(out)
}

/// Parse semua baris user: parseJson(value) fallback null
/// (rusak -> null persis JS). Key duplikat/warisan, teks
/// surrogate/overflow/deep, angka tak aman = None
/// (fallback Node).
fn parse_user_rows(rows: &[(String, String)]) -> Option<Vec<(String, Value)>> {
    let mut out: Vec<(String, Value)> = Vec::with_capacity(rows.len());
    for (key, raw) in rows {
        if !name_ok(key) || out.iter().any(|(k, _)| k == key) {
            return None;
        }
        let parsed = parse_js_json(raw)?;
        let value = parsed.unwrap_or(Value::Null);
        if !numbers_js_safe(&value, 0) {
            return None;
        }
        out.push((key.clone(), value));
    }
    Some(out)
}

/// Value user satu provider sebagai objek model:
/// falsy = Some(None) (spread JS {} / default tetap),
/// objek polos = Some(Some(map)) sesudah cek nama model,
/// truthy lain (array/string/angka/bool, spread indeks
/// JS) = None fallback.
fn user_object(value: &Value) -> Option<Option<Map<String, Value>>> {
    if js_falsy(value) {
        return Some(None);
    }
    let obj = value.as_object()?;
    if obj.keys().any(|model| !name_ok(model)) {
        return None;
    }
    Some(Some(obj.clone()))
}

/// Harga model user GET: objek polos atau null persis
/// subset; skalar/array (spread indeks JS) = fallback.
fn pricing_value_ok(v: &Value) -> bool {
    v.is_null() || v.is_object()
}

/// GET /api/pricing + respons DELETE: merged
/// PROVIDER_PRICING + user persis getPricing JS (tanpa
/// cache). None = fallback Node sebelum jawab.
pub fn merged_response(rows: &[(String, String)]) -> Option<Value> {
    let defaults = provider_defaults()?;
    let user = parse_user_rows(rows)?;
    let mut merged = Map::new();
    for (provider, models) in defaults {
        merged.insert(provider.clone(), models.clone());
    }
    for (provider, value) in &user {
        let Some(models) = user_object(value)? else {
            // Falsy: provider user-saja jadi {} persis
            // spread JS. Provider default + 0/false/""
            // tetap default (Object.entries kosong), tapi
            // null/rusak di provider default membuat
            // Object.entries(null) JS throw -> 500 route;
            // tidak dikodifikasi, fallback Node.
            if merged.contains_key(provider) {
                if value.is_null() {
                    return None;
                }
            } else {
                merged.insert(provider.clone(), json!({}));
            }
            continue;
        };
        match merged.get_mut(provider).and_then(Value::as_object_mut) {
            Some(existing_models) => {
                for (model, pricing) in &models {
                    if !pricing_value_ok(pricing) {
                        return None;
                    }
                    match existing_models.get(model) {
                        // {...default, ...user}: posisi model +
                        // field default tetap, field user baru
                        // menempel. User null = salinan default.
                        Some(Value::Object(default_pricing)) => {
                            let mut merged_pricing = default_pricing.clone();
                            if let Value::Object(user_pricing) = pricing {
                                for (field, v) in user_pricing {
                                    merged_pricing.insert(field.clone(), v.clone());
                                }
                            }
                            existing_models.insert(model.clone(), Value::Object(merged_pricing));
                        }
                        _ => {
                            existing_models.insert(model.clone(), pricing.clone());
                        }
                    }
                }
            }
            None => {
                if models.values().any(|pricing| !pricing_value_ok(pricing)) {
                    return None;
                }
                merged.insert(provider.clone(), Value::Object(models));
            }
        }
    }
    Some(crate::api::js_ordered(&Value::Object(merged)))
}

/// Respons PATCH: getUserPricing JS (hanya user, urutan
/// baris getAll). None = fallback/rollback.
pub fn user_response(rows: &[(String, String)]) -> Option<Value> {
    let user = parse_user_rows(rows)?;
    let mut out = Map::new();
    for (provider, value) in user {
        out.insert(provider, value);
    }
    Some(crate::api::js_ordered(&Value::Object(out)))
}

pub enum PatchOutcome {
    /// Provider -> model -> harga ternormalisasi, urutan
    /// Object.entries JS.
    Fields(Vec<(String, Map<String, Value>)>),
    /// Body rusak: request.json throw -> 500 route.
    Malformed,
    /// 400 deterministik persis route JS.
    BadRequest(String),
    /// Bentuk di luar subset: Node menjawab apa adanya.
    Fallback,
}

/// Normalisasi angka harga: -0 -> 0, float integer ->
/// integer (teks tersimpan kanonis persis JSON.stringify
/// JS). None = fallback (>= 1e21 format eksponen JS
/// `1e+21` vs serde, integer tak aman).
fn normalize_price(v: &Value) -> Option<Value> {
    let f = v.as_f64()?;
    if f == 0.0 {
        // -0 lolos validasi JS, tersimpan 0.
        return Some(json!(0));
    }
    // [1e-6, 1e-5): serde mencetak eksponen (1.5e-6),
    // JSON.stringify JS desimal (0.0000015) — teks
    // tersimpan beda, fallback.
    if !numbers_js_safe(v, 0) || !(0.0..1e21).contains(&f) || (1e-6..1e-5).contains(&f) {
        return None;
    }
    if f.fract() == 0.0 && f <= 9_007_199_254_740_991.0 {
        return Some(json!(f as i64));
    }
    Some(v.clone())
}

/// Bentuk body PATCH + validasi route JS persis urutan
/// Object.entries (integer-like duluan via js_ordered).
pub fn patch_shape(bytes: &[u8]) -> PatchOutcome {
    // request.json() JS mendekode UTF-8 (BOM dibuang, byte
    // rusak jadi U+FFFD): bentuk itu tidak dicerminkan.
    let Ok(text) = std::str::from_utf8(bytes) else {
        return PatchOutcome::Fallback;
    };
    if text.starts_with('\u{feff}') {
        return PatchOutcome::Fallback;
    }
    let Some(parsed) = parse_js_json(text) else {
        return PatchOutcome::Fallback;
    };
    let Some(parsed) = parsed else {
        return PatchOutcome::Malformed;
    };
    if parsed.is_array() {
        // Entri indeks provider JS tidak dicerminkan.
        return PatchOutcome::Fallback;
    }
    let Some(obj) = parsed.as_object() else {
        return PatchOutcome::BadRequest("Invalid pricing data format".into());
    };
    let ordered = crate::api::js_ordered(&Value::Object(obj.clone()));
    let Some(obj) = ordered.as_object() else {
        return PatchOutcome::Fallback;
    };
    let mut fields = Vec::with_capacity(obj.len());
    for (provider, models) in obj {
        if !name_ok(provider) {
            return PatchOutcome::Fallback;
        }
        if models.is_array() {
            return PatchOutcome::Fallback;
        }
        let Some(models) = models.as_object() else {
            return PatchOutcome::BadRequest(format!("Invalid pricing for provider: {provider}"));
        };
        let ordered_models = crate::api::js_ordered(&Value::Object(models.clone()));
        let Some(models) = ordered_models.as_object() else {
            return PatchOutcome::Fallback;
        };
        let mut out_models = Map::new();
        for (model, pricing) in models {
            if !name_ok(model) {
                return PatchOutcome::Fallback;
            }
            if pricing.is_array() {
                return PatchOutcome::Fallback;
            }
            let Some(pricing) = pricing.as_object() else {
                return PatchOutcome::BadRequest(format!(
                    "Invalid pricing for model: {provider}/{model}"
                ));
            };
            let ordered_pricing = crate::api::js_ordered(&Value::Object(pricing.clone()));
            let Some(pricing) = ordered_pricing.as_object() else {
                return PatchOutcome::Fallback;
            };
            let mut out_pricing = Map::new();
            for (field, value) in pricing {
                if !PRICE_FIELDS.contains(&field.as_str()) {
                    return PatchOutcome::BadRequest(format!(
                        "Invalid pricing field: {field} for {provider}/{model}"
                    ));
                }
                let Some(f) = value.as_f64().filter(|_| value.is_number()) else {
                    return PatchOutcome::BadRequest(format!(
                        "Invalid pricing value for {field} in {provider}/{model}: \
                         must be non-negative number"
                    ));
                };
                if f < 0.0 {
                    return PatchOutcome::BadRequest(format!(
                        "Invalid pricing value for {field} in {provider}/{model}: \
                         must be non-negative number"
                    ));
                }
                let Some(normalized) = normalize_price(value) else {
                    return PatchOutcome::Fallback;
                };
                out_pricing.insert(field.clone(), normalized);
            }
            out_models.insert(model.clone(), Value::Object(out_pricing));
        }
        fields.push((provider.clone(), out_models));
    }
    PatchOutcome::Fields(fields)
}

/// Keputusan PATCH atas baris terkunci: merge per
/// provider {...current, ...modelBaru} (model diganti
/// utuh), respons user dari baca-ulang writer.
pub fn decide_patch(
    rows: &[PricingRow],
    fields: &[(String, Map<String, Value>)],
) -> PricingDecision {
    let Some(text_rows) = rows_text(rows) else {
        return PricingDecision::Fallback;
    };
    let Some(user) = parse_user_rows(&text_rows) else {
        return PricingDecision::Fallback;
    };
    let mut writes = Vec::with_capacity(fields.len());
    for (provider, models) in fields {
        let current = match user.iter().find(|(k, _)| k == provider) {
            None => Map::new(),
            Some((_, value)) => match user_object(value) {
                Some(Some(map)) => map,
                Some(None) => Map::new(),
                None => return PricingDecision::Fallback,
            },
        };
        let mut merged = current;
        for (model, pricing) in models {
            merged.insert(model.clone(), pricing.clone());
        }
        let stored = crate::api::js_ordered(&Value::Object(merged));
        writes.push(PricingWrite::Upsert {
            key: provider.clone(),
            value_json: stored.to_string(),
        });
    }
    PricingDecision::Apply {
        writes,
        respond: Box::new(|after| {
            let after = rows_text(after)?;
            Some((200, user_response(&after)?))
        }),
    }
}

/// Nama query DELETE yang dicerminkan: warisan/berkontrol/
/// U+FFFD hasil decode = fallback.
fn query_name_ok(s: &str) -> bool {
    name_ok(s) && !s.contains('\u{fffd}') && !s.chars().any(|c| c.is_control())
}

/// Keputusan DELETE atas baris terkunci, cabang JS
/// persis: provider+model = hapus model, provider saja =
/// hapus baris, selain itu (termasuk model saja) = reset
/// semua. Respons merged dari baca-ulang writer.
pub fn decide_delete(
    rows: &[PricingRow],
    provider: Option<&str>,
    model: Option<&str>,
) -> PricingDecision {
    let provider = provider.filter(|p| !p.is_empty());
    let model = model.filter(|m| !m.is_empty());
    if provider.is_some_and(|p| !query_name_ok(p)) || model.is_some_and(|m| !query_name_ok(m)) {
        return PricingDecision::Fallback;
    }
    let writes = match (provider, model) {
        (Some(provider), Some(model)) => {
            let Some(text_rows) = rows_text(rows) else {
                return PricingDecision::Fallback;
            };
            let Some(user) = parse_user_rows(&text_rows) else {
                return PricingDecision::Fallback;
            };
            let current = match user.iter().find(|(k, _)| k == provider) {
                None => Map::new(),
                Some((_, value)) => match user_object(value) {
                    Some(Some(map)) => map,
                    Some(None) => Map::new(),
                    None => return PricingDecision::Fallback,
                },
            };
            let mut remaining = current;
            remaining.shift_remove(model);
            if remaining.is_empty() {
                vec![PricingWrite::DeleteKey {
                    key: provider.to_string(),
                }]
            } else {
                let stored = crate::api::js_ordered(&Value::Object(remaining));
                vec![PricingWrite::Upsert {
                    key: provider.to_string(),
                    value_json: stored.to_string(),
                }]
            }
        }
        (Some(provider), None) => vec![PricingWrite::DeleteKey {
            key: provider.to_string(),
        }],
        // Model saja / tanpa query: resetAllPricing JS.
        _ => vec![PricingWrite::ClearScope],
    };
    PricingDecision::Apply {
        writes,
        respond: Box::new(|after| {
            let after = rows_text(after)?;
            Some((200, merged_response(&after)?))
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn merged_default_override_user_saja_null_falsy() {
        let v = merged_response(&rows(&[
            (
                "gh",
                r#"{"gpt-5.3-codex":{"input":9},"model-baru":{"input":1},"model-null":null}"#,
            ),
            ("tokenrouter", "0"),
            (
                "prov-saya",
                r#"{"m":{"input":2,"ekstra":3},"2":{"input":4}}"#,
            ),
            ("prov-kosong", "rusak"),
        ]))
        .unwrap();
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys, vec!["gh", "tokenrouter", "prov-saya", "prov-kosong"]);
        // Override field: input diganti, field default lain tetap.
        assert_eq!(v["gh"]["gpt-5.3-codex"]["input"], json!(9));
        assert_eq!(v["gh"]["gpt-5.3-codex"]["output"], json!(14));
        assert_eq!(v["gh"]["model-baru"], json!({ "input": 1 }));
        assert_eq!(v["gh"]["model-null"], Value::Null);
        // tokenrouter 0 falsy: default utuh.
        assert!(v["tokenrouter"].as_object().unwrap().len() > 50);
        assert_eq!(v["prov-saya"]["m"]["ekstra"], json!(3));
        // Kunci integer-like model naik duluan persis stringify.
        let model_keys: Vec<&String> = v["prov-saya"].as_object().unwrap().keys().collect();
        assert_eq!(model_keys, vec!["2", "m"]);
        assert_eq!(v["prov-kosong"], json!({}));
    }

    #[test]
    fn merged_fallback_bentuk_aneh() {
        for bad in [
            rows(&[("__proto__", "{}")]),
            rows(&[("constructor", "{}")]),
            rows(&[("p", r#"{"__proto__":{"input":1}}"#)]),
            rows(&[("p", r#"{"m":"skalar"}"#)]),
            rows(&[("p", r#"["array"]"#)]),
            rows(&[("p", r#"{"m":{"input":9007199254740993}}"#)]),
            rows(&[("p", r#"{"m":{"input":1e999}}"#)]),
            rows(&[("p", "{\"m\":{\"x\":\"\\ud800\"}}")]),
            rows(&[("p", "{}"), ("p", "{}")]),
            // Null/rusak di provider default: JS throw 500.
            rows(&[("gh", "null")]),
            rows(&[("tokenrouter", "rusak")]),
        ] {
            assert!(merged_response(&bad).is_none(), "{bad:?}");
        }
        // User response PATCH: value array/skalar tercerminkan.
        let v = user_response(&rows(&[("p", "[1,2]"), ("q", "\"teks\"")])).unwrap();
        assert_eq!(v, json!({ "p": [1, 2], "q": "teks" }));
    }

    #[test]
    fn patch_validasi_urutan_dan_normalisasi() {
        match patch_shape(br#"{"p":{"m":{"input":-0,"output":5.0,"cached":0.25}}}"#) {
            PatchOutcome::Fields(fields) => {
                assert_eq!(
                    fields[0].1["m"],
                    json!({ "input": 0, "output": 5, "cached": 0.25 })
                );
            }
            _ => panic!("fields"),
        }
        // 400 tiap cabang persis pesan route.
        for (body, msg) in [
            ("null", "Invalid pricing data format"),
            ("\"teks\"", "Invalid pricing data format"),
            (r#"{"p":null}"#, "Invalid pricing for provider: p"),
            (r#"{"p":{"m":5}}"#, "Invalid pricing for model: p/m"),
            (
                r#"{"p":{"m":{"salah":1}}}"#,
                "Invalid pricing field: salah for p/m",
            ),
            (
                r#"{"p":{"m":{"input":"1"}}}"#,
                "Invalid pricing value for input in p/m: must be non-negative number",
            ),
            (
                r#"{"p":{"m":{"input":-1}}}"#,
                "Invalid pricing value for input in p/m: must be non-negative number",
            ),
            // Urutan entri: provider integer-like duluan.
            (r#"{"b":null,"2":null}"#, "Invalid pricing for provider: 2"),
        ] {
            match patch_shape(body.as_bytes()) {
                PatchOutcome::BadRequest(got) => assert_eq!(got, msg, "{body}"),
                _ => panic!("400 {body}"),
            }
        }
        assert!(matches!(patch_shape(b"{rusak"), PatchOutcome::Malformed));
        for body in [
            "[1]",
            r#"{"__proto__":{"m":{"input":1}}}"#,
            r#"{"p":{"constructor":{"input":1}}}"#,
            r#"{"p":{"m":{"input":1e999}}}"#,
            r#"{"p":{"m":{"input":1e21}}}"#,
            r#"{"p":{"m":{"input":0.0000015}}}"#,
            r#"{"p":[]}"#,
            r#"{"p":{"m":[]}}"#,
        ] {
            assert!(
                matches!(patch_shape(body.as_bytes()), PatchOutcome::Fallback),
                "{body}"
            );
        }
        assert!(matches!(
            patch_shape(b"{}"),
            PatchOutcome::Fields(ref f) if f.is_empty()
        ));
    }

    #[test]
    fn decide_patch_delete_cabang_js() {
        let state = vec![
            PricingRow::Text {
                key: "p".into(),
                value: r#"{"m1":{"input":1},"m2":{"input":2}}"#.into(),
            },
            PricingRow::Text {
                key: "q".into(),
                value: r#"{"x":{"input":3}}"#.into(),
            },
        ];
        // PATCH ganti model utuh + provider baru.
        let PatchOutcome::Fields(fields) =
            patch_shape(br#"{"p":{"m1":{"output":9}},"baru":{"m":{"input":1}}}"#)
        else {
            panic!("fields")
        };
        match decide_patch(&state, &fields) {
            PricingDecision::Apply { writes, respond } => {
                assert_eq!(writes.len(), 2);
                match &writes[0] {
                    PricingWrite::Upsert { key, value_json } => {
                        assert_eq!(key, "p");
                        assert_eq!(value_json, r#"{"m1":{"output":9},"m2":{"input":2}}"#);
                    }
                    _ => panic!("upsert"),
                }
                let after = vec![
                    PricingRow::Text {
                        key: "p".into(),
                        value: r#"{"m1":{"output":9},"m2":{"input":2}}"#.into(),
                    },
                    PricingRow::Text {
                        key: "q".into(),
                        value: r#"{"x":{"input":3}}"#.into(),
                    },
                    PricingRow::Text {
                        key: "baru".into(),
                        value: r#"{"m":{"input":1}}"#.into(),
                    },
                ];
                let (status, body) = respond(&after).unwrap();
                assert_eq!(status, 200);
                assert_eq!(body["baru"]["m"]["input"], json!(1));
            }
            _ => panic!("apply"),
        }
        // DELETE model sisa -> upsert; model terakhir -> delete key.
        match decide_delete(&state, Some("p"), Some("m1")) {
            PricingDecision::Apply { writes, .. } => match &writes[0] {
                PricingWrite::Upsert { value_json, .. } => {
                    assert_eq!(value_json, r#"{"m2":{"input":2}}"#)
                }
                _ => panic!("upsert sisa"),
            },
            _ => panic!("apply"),
        }
        match decide_delete(&state, Some("q"), Some("x")) {
            PricingDecision::Apply { writes, .. } => {
                assert!(matches!(&writes[0], PricingWrite::DeleteKey { key } if key == "q"))
            }
            _ => panic!("apply"),
        }
        // Provider saja = delete key; model saja = reset semua.
        match decide_delete(&state, Some("p"), None) {
            PricingDecision::Apply { writes, .. } => {
                assert!(matches!(&writes[0], PricingWrite::DeleteKey { .. }))
            }
            _ => panic!("apply"),
        }
        for (provider, model) in [(None, Some("m1")), (None, None), (Some(""), Some("m1"))] {
            match decide_delete(&state, provider, model) {
                PricingDecision::Apply { writes, .. } => {
                    assert!(matches!(&writes[0], PricingWrite::ClearScope))
                }
                _ => panic!("apply"),
            }
        }
        assert!(matches!(
            decide_delete(&state, Some("__proto__"), None),
            PricingDecision::Fallback
        ));
    }
}
