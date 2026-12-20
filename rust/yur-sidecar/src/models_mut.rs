//! Batch API Rust #7 (docs/rust-models-alias-disabled-spec.md):
//! fungsi murni GET/PUT/DELETE /api/models/alias +
//! GET/POST/DELETE /api/models/disabled, cermin route +
//! aliasRepo + disabledModelsRepo JS. I/O (body, auth,
//! transaksi, fallback) di main.rs dan
//! yur_db::models_kv_writer. Tanpa invalidasi: route/repo
//! JS tanpa audit/cache, konsumen membaca DB segar.

use serde_json::{json, Map, Value};
use yur_db::models_kv_writer::{Existing, ModelsKvDecision};

pub const ALIAS_SCOPE: &str = "modelAliases";
pub const DISABLED_SCOPE: &str = "disabledModels";

/// Batas panjang subset (UTF-16, satuan JS): lebih =
/// fallback Node, bukan 400 baru.
const MAX_TEXT_UTF16: usize = 4000;

fn text_ok(s: &str) -> bool {
    s.encode_utf16().count() <= MAX_TEXT_UTF16
}

/// Trim persis JS String.prototype.trim (WhiteSpace +
/// LineTerminator ECMAScript, termasuk NBSP/FEFF yang
/// tidak semua di-trim char::is_whitespace Rust).
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| {
        matches!(
            c,
            '\u{0009}'
                | '\u{000A}'
                | '\u{000B}'
                | '\u{000C}'
                | '\u{000D}'
                | '\u{0020}'
                | '\u{00A0}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200A}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202F}'
                    | '\u{205F}'
                    | '\u{3000}'
                    | '\u{FEFF}'
        )
    })
}

/// Kunci disabled cocok provider (C3/P3-1 matchingKeys
/// JS): trim + lowercase kedua sisi.
fn key_matches(key: &str, provider_lower: &str) -> bool {
    js_trim(key).to_lowercase() == provider_lower
}

/// Properti warisan Object.prototype: sejak C3/P3-1
/// matchingKeys hanya kunci sendiri, jadi provider
/// warisan tanpa baris = ids [] (tes mengunci ini).
#[cfg(test)]
const INHERITED_KEYS: &[&str] = &[
    "__proto__",
    "constructor",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// Kunci array-index kanonis JS (0..2^32-2, tanpa nol
/// depan): urutan kunci objek JS menaruhnya dulu menaik.
pub(crate) fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    match key.parse::<u32>() {
        Ok(n) if n < u32::MAX => Some(n),
        _ => None,
    }
}

/// Objek JSON dengan urutan kunci persis JS: integer-like
/// menaik dulu, sisanya urutan sisip (baris DB urut key).
pub(crate) fn js_ordered_object(pairs: Vec<(String, Value)>) -> Value {
    let (mut indexed, rest): (Vec<_>, Vec<_>) = pairs
        .into_iter()
        .partition(|(k, _)| array_index(k).is_some());
    indexed.sort_by_key(|(k, _)| array_index(k).unwrap_or(u32::MAX));
    let mut map = Map::new();
    for (k, v) in indexed.into_iter().chain(rest) {
        map.insert(k, v);
    }
    Value::Object(map)
}

/// GET alias: semua value JSON string, tanpa `__proto__`.
/// Bentuk lain = None = fallback Node.
pub fn aliases_response(rows: &[(String, String)]) -> Option<Value> {
    let mut pairs = Vec::with_capacity(rows.len());
    for (key, raw) in rows {
        if key == "__proto__" {
            return None;
        }
        let value: Value = serde_json::from_str(raw).ok()?;
        if !value.is_string() {
            return None;
        }
        pairs.push((key.clone(), value));
    }
    Some(json!({ "aliases": js_ordered_object(pairs) }))
}

/// Value disabled tersimpan: JSON array-of-string persis,
/// selain itu None = fallback.
fn parse_id_array(raw: &str) -> Option<Vec<String>> {
    let value: Value = serde_json::from_str(raw).ok()?;
    let arr = value.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        out.push(item.as_str()?.to_string());
    }
    Some(out)
}

/// GET disabled: tanpa provider (absen/kosong sesudah
/// trim) = semua; dengan provider = ids gabungan semua
/// kunci varian case (trim+lowercase, dedupe persis
/// urutan baris) persis route JS C3/P3-1. Bentuk
/// aneh = None = fallback.
pub fn disabled_response(rows: &[(String, String)], provider_alias: Option<&str>) -> Option<Value> {
    let mut pairs = Vec::with_capacity(rows.len());
    for (key, raw) in rows {
        if key == "__proto__" {
            return None;
        }
        let ids = parse_id_array(raw)?;
        pairs.push((key.clone(), ids));
    }
    let provider = provider_alias.map(js_trim).filter(|p| !p.is_empty());
    match provider {
        None => Some(json!({ "disabled": js_ordered_object(
            pairs.into_iter().map(|(k, ids)| (k, json!(ids))).collect(),
        ) })),
        Some(provider) => {
            if !text_ok(provider) {
                return None;
            }
            let lower = provider.to_lowercase();
            let mut ids: Vec<String> = Vec::new();
            for (key, row_ids) in pairs {
                if !key_matches(&key, &lower) {
                    continue;
                }
                for id in row_ids {
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
            }
            Some(json!({ "ids": ids }))
        }
    }
}

pub enum BodyShape<T> {
    Fallback,
    Malformed,
    Fields(T),
}

fn body_object(bytes: &[u8]) -> BodyShape<Map<String, Value>> {
    if crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return BodyShape::Fallback;
    }
    match serde_json::from_slice::<Value>(bytes) {
        Err(_) => BodyShape::Malformed,
        Ok(Value::Object(map)) => BodyShape::Fields(map),
        Ok(_) => BodyShape::Fallback,
    }
}

/// Falsy JS untuk nilai JSON: absen/null/false/0/"".
fn is_falsy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() == Some(0.0),
        _ => false,
    }
}

pub enum AliasPut {
    /// !model || !alias persis JS -> 400 deterministik.
    Missing,
    Text {
        model: String,
        alias: String,
    },
}

/// Klasifikasi PUT alias: objek kunci subset
/// {model, alias}; string tak kosong verbatim.
pub fn alias_put_shape(bytes: &[u8]) -> BodyShape<AliasPut> {
    let obj = match body_object(bytes) {
        BodyShape::Fields(map) => map,
        BodyShape::Malformed => return BodyShape::Malformed,
        BodyShape::Fallback => return BodyShape::Fallback,
    };
    if obj.keys().any(|k| k != "model" && k != "alias") {
        return BodyShape::Fallback;
    }
    let (model, alias) = (obj.get("model"), obj.get("alias"));
    if is_falsy(model) || is_falsy(alias) {
        return BodyShape::Fields(AliasPut::Missing);
    }
    match (model, alias) {
        (Some(Value::String(model)), Some(Value::String(alias)))
            if alias != "__proto__" && text_ok(model) && text_ok(alias) =>
        {
            BodyShape::Fields(AliasPut::Text {
                model: model.clone(),
                alias: alias.clone(),
            })
        }
        _ => BodyShape::Fallback,
    }
}

pub fn decide_alias_put(fields: &AliasPut) -> ModelsKvDecision {
    match fields {
        AliasPut::Missing => {
            ModelsKvDecision::Respond(400, json!({ "error": "Model and alias required" }))
        }
        AliasPut::Text { model, alias } => {
            // Urutan kunci respons persis route JS.
            let mut body = Map::new();
            body.insert("success".into(), json!(true));
            body.insert("model".into(), json!(model));
            body.insert("alias".into(), json!(alias));
            ModelsKvDecision::Upsert {
                scope: ALIAS_SCOPE.into(),
                key: alias.clone(),
                // JSON.stringify(model) persis kvStore.set.
                value_json: Value::String(model.clone()).to_string(),
                status: 200,
                body: Value::Object(body),
            }
        }
    }
}

/// Query DELETE alias: None = 400 deterministik,
/// Some(None) = fallback, Some(Some(alias)) = hapus.
pub fn alias_delete_target(alias: Option<&str>) -> Option<Option<String>> {
    match alias {
        None | Some("") => None,
        Some("__proto__") => Some(None),
        Some(a) if !text_ok(a) => Some(None),
        Some(a) => Some(Some(a.to_string())),
    }
}

pub fn decide_alias_delete(alias: &str) -> ModelsKvDecision {
    ModelsKvDecision::Delete {
        scope: ALIAS_SCOPE.into(),
        key: alias.to_string(),
        status: 200,
        body: json!({ "success": true }),
    }
}

pub enum DisabledPost {
    /// Validasi tulis C2 gagal: 400 pesan persis route
    /// JS (provider / ids validateEnabledModels).
    Invalid(&'static str),
    Text {
        provider: String,
        ids: Vec<String>,
    },
}

/// Batas entri ids C2 (validateEnabledModels maks 500).
const MAX_DISABLED_IDS: usize = 500;

/// Klasifikasi POST disabled persis route JS C2:
/// providerAlias string non-kosong (trim) dicek dulu,
/// lalu ids array maks 500 entri string non-kosong
/// (trim, dedupe persis). Objek kunci asing /
/// `__proto__` / teks >4000 = fallback subset.
pub fn disabled_post_shape(bytes: &[u8]) -> BodyShape<DisabledPost> {
    let obj = match body_object(bytes) {
        BodyShape::Fields(map) => map,
        BodyShape::Malformed => return BodyShape::Malformed,
        BodyShape::Fallback => return BodyShape::Fallback,
    };
    if obj.keys().any(|k| k != "providerAlias" && k != "ids") {
        return BodyShape::Fallback;
    }
    let provider = match obj.get("providerAlias") {
        Some(Value::String(p)) if !js_trim(p).is_empty() => js_trim(p).to_string(),
        _ => {
            return BodyShape::Fields(DisabledPost::Invalid(
                "providerAlias must be a non-empty string",
            ))
        }
    };
    let Some(Value::Array(ids)) = obj.get("ids") else {
        return BodyShape::Fields(DisabledPost::Invalid(
            "ids must be an array of model id strings",
        ));
    };
    if ids.len() > MAX_DISABLED_IDS {
        return BodyShape::Fields(DisabledPost::Invalid(
            "ids must contain at most 500 entries",
        ));
    }
    let mut out: Vec<String> = Vec::with_capacity(ids.len());
    for id in ids {
        let Value::String(id) = id else {
            return BodyShape::Fields(DisabledPost::Invalid(
                "ids entries must be non-empty strings",
            ));
        };
        let trimmed = js_trim(id);
        if trimmed.is_empty() {
            return BodyShape::Fields(DisabledPost::Invalid(
                "ids entries must be non-empty strings",
            ));
        }
        if !out.iter().any(|x| x == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    if provider == "__proto__" || !text_ok(&provider) || out.iter().any(|id| !text_ok(id)) {
        return BodyShape::Fallback;
    }
    BodyShape::Fields(DisabledPost::Text { provider, ids: out })
}

/// POST disabled di dalam transaksi: merge Set JS
/// (dedupe urutan pertama), upsert selalu (termasuk
/// ids kosong -> baris []).
pub fn decide_disabled_post(fields: &DisabledPost, existing: Existing) -> ModelsKvDecision {
    let (provider, ids) = match fields {
        DisabledPost::Invalid(msg) => {
            return ModelsKvDecision::Respond(400, json!({ "error": msg }))
        }
        DisabledPost::Text { provider, ids } => (provider, ids),
    };
    let current = match existing {
        Existing::None => Vec::new(),
        Existing::Text(raw) => match parse_id_array(&raw) {
            Some(ids) => ids,
            None => return ModelsKvDecision::Fallback,
        },
        Existing::Unmirrorable => return ModelsKvDecision::Fallback,
    };
    let mut merged: Vec<String> = Vec::with_capacity(current.len() + ids.len());
    for id in current.into_iter().chain(ids.iter().cloned()) {
        if !merged.contains(&id) {
            merged.push(id);
        }
    }
    ModelsKvDecision::Upsert {
        scope: DISABLED_SCOPE.into(),
        key: provider.clone(),
        value_json: json!(merged).to_string(),
        status: 200,
        body: json!({ "success": true }),
    }
}

pub enum DisabledDelete {
    /// 400 deterministik persis route JS.
    BadRequest(&'static str),
    /// Di luar subset: Node menjawab.
    Fallback,
    Target {
        provider: String,
        id: Option<String>,
    },
}

/// Query DELETE disabled C2/P3-1: provider + id di-trim;
/// provider kosong = 400 required; id hadir tapi kosong
/// sesudah trim = 400 (bukan clear-all diam-diam);
/// tanpa id = clear-all.
pub fn disabled_delete_target(provider: Option<&str>, id: Option<&str>) -> DisabledDelete {
    let provider = provider.map(js_trim).filter(|p| !p.is_empty());
    let Some(provider) = provider else {
        return DisabledDelete::BadRequest("providerAlias required");
    };
    if provider == "__proto__" || !text_ok(provider) {
        return DisabledDelete::Fallback;
    }
    let id = match id {
        None => None,
        Some(raw) => {
            let trimmed = js_trim(raw);
            if trimmed.is_empty() {
                return DisabledDelete::BadRequest("id must be non-empty");
            }
            if !text_ok(trimmed) {
                return DisabledDelete::Fallback;
            }
            Some(trimmed.to_string())
        }
    };
    DisabledDelete::Target {
        provider: provider.to_string(),
        id,
    }
}

/// DELETE disabled atas seluruh scope (di dalam
/// transaksi mutate_scope): kunci varian case cocok
/// trim+lowercase persis matchingKeys JS. Satu op
/// writer: bila >1 kunci harus berubah = Fallback
/// (Node multi-op); tanpa kecocokan = Respond 200
/// no-op persis JS. Tanpa id: hapus baris cocok tanpa
/// membaca value. Dengan id: entri tersimpan yang
/// trim+lowercase-nya sama dihapus verbatim; baris
/// cocok value bukan array-of-string = Fallback.
pub fn decide_disabled_delete_scope(
    rows: &[(String, String)],
    provider: &str,
    id: Option<&str>,
) -> ModelsKvDecision {
    let ok = || ModelsKvDecision::Respond(200, json!({ "success": true }));
    if rows.iter().any(|(key, _)| key == "__proto__") {
        return ModelsKvDecision::Fallback;
    }
    let lower = provider.to_lowercase();
    let matching: Vec<&(String, String)> = rows
        .iter()
        .filter(|(key, _)| key_matches(key, &lower))
        .collect();
    let Some(id) = id else {
        return match matching.as_slice() {
            [] => ok(),
            [(key, _)] => ModelsKvDecision::Delete {
                scope: DISABLED_SCOPE.into(),
                key: key.clone(),
                status: 200,
                body: json!({ "success": true }),
            },
            _ => ModelsKvDecision::Fallback,
        };
    };
    let lower_id = id.to_lowercase();
    let mut ops: Vec<ModelsKvDecision> = Vec::new();
    for (key, raw) in matching {
        let Some(current) = parse_id_array(raw) else {
            return ModelsKvDecision::Fallback;
        };
        let stored: Vec<&String> = current
            .iter()
            .filter(|entry| js_trim(entry).to_lowercase() == lower_id)
            .collect();
        if stored.is_empty() {
            continue;
        }
        let next: Vec<String> = current
            .iter()
            .filter(|entry| !stored.contains(entry))
            .cloned()
            .collect();
        ops.push(if next.is_empty() {
            ModelsKvDecision::Delete {
                scope: DISABLED_SCOPE.into(),
                key: key.clone(),
                status: 200,
                body: json!({ "success": true }),
            }
        } else {
            ModelsKvDecision::Upsert {
                scope: DISABLED_SCOPE.into(),
                key: key.clone(),
                value_json: json!(next).to_string(),
                status: 200,
                body: json!({ "success": true }),
            }
        });
    }
    match ops.len() {
        0 => ok(),
        1 => ops.into_iter().next().unwrap(),
        _ => ModelsKvDecision::Fallback,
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
    fn get_alias_urutan_kunci_js_dan_bentuk_aneh_fallback() {
        // Baris DB urut key BINARY: "10","2","b","a" tidak
        // mungkin (BINARY a<b<digit) — contoh urut key:
        // "10" < "2" < "a" < "b". JS: integer-like 2,10 dulu.
        let r = rows(&[
            ("10", "\"m10\""),
            ("2", "\"m2\""),
            ("a", "\"ma\""),
            ("b", "\"mb\""),
        ]);
        let v = aliases_response(&r).unwrap();
        let keys: Vec<&String> = v["aliases"].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["2", "10", "a", "b"]);
        assert!(aliases_response(&rows(&[("__proto__", "\"m\"")])).is_none());
        assert!(aliases_response(&rows(&[("a", "123")])).is_none());
        assert!(aliases_response(&rows(&[("a", "bukan-json")])).is_none());
        assert_eq!(aliases_response(&[]).unwrap(), json!({"aliases": {}}));
    }

    #[test]
    fn get_disabled_semua_per_provider_warisan() {
        let r = rows(&[("p1", "[\"m1\",\"m2\"]"), ("p2", "[]")]);
        assert_eq!(
            disabled_response(&r, None).unwrap(),
            json!({"disabled": {"p1": ["m1", "m2"], "p2": []}})
        );
        assert_eq!(
            disabled_response(&r, Some("p1")).unwrap(),
            json!({"ids": ["m1", "m2"]})
        );
        assert_eq!(
            disabled_response(&r, Some("tidak-ada")).unwrap(),
            json!({"ids": []})
        );
        // C3/P3-1: provider warisan tanpa baris = ids []
        // (matchingKeys hanya kunci sendiri), bukan fallback.
        for inherited in INHERITED_KEYS {
            assert_eq!(
                disabled_response(&r, Some(inherited)).unwrap(),
                json!({"ids": []}),
                "{inherited}"
            );
        }
        // Trim + case-insensitive merge varian kunci,
        // dedupe persis urutan baris (ORDER BY key).
        let variants = rows(&[
            ("OpenAI", "[\"Model-A\",\"m2\"]"),
            ("openai", "[\"m2\",\"m3\"]"),
            ("other", "[\"x\"]"),
        ]);
        assert_eq!(
            disabled_response(&variants, Some(" OPENAI ")).unwrap(),
            json!({"ids": ["Model-A", "m2", "m3"]})
        );
        // Provider whitespace saja = semua (trim -> kosong).
        assert_eq!(
            disabled_response(&r, Some("   ")).unwrap(),
            json!({"disabled": {"p1": ["m1", "m2"], "p2": []}})
        );
        assert!(disabled_response(&rows(&[("p", "\"m\"")]), None).is_none());
        assert!(disabled_response(&rows(&[("p", "[1]")]), None).is_none());
        assert!(disabled_response(&rows(&[("__proto__", "[]")]), None).is_none());
    }

    #[test]
    fn put_alias_klasifikasi_dan_keputusan() {
        assert!(matches!(
            alias_put_shape(br#"{"model":"m","alias":"a"}"#),
            BodyShape::Fields(AliasPut::Text { .. })
        ));
        for body in [
            &br#"{}"#[..],
            br#"{"model":"m"}"#,
            br#"{"model":"","alias":"a"}"#,
            br#"{"model":null,"alias":"a"}"#,
            br#"{"model":false,"alias":"a"}"#,
            br#"{"model":0,"alias":"a"}"#,
            // Falsy menang atas tipe truthy salah (urutan JS).
            br#"{"model":123,"alias":""}"#,
        ] {
            assert!(
                matches!(alias_put_shape(body), BodyShape::Fields(AliasPut::Missing)),
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        for body in [
            &br#"{"model":123,"alias":"a"}"#[..],
            br#"{"model":"m","alias":"__proto__"}"#,
            br#"{"model":"m","alias":"a","asing":1}"#,
            br#"[1,2]"#,
            br#"{"model":"\ud800","alias":"a"}"#,
        ] {
            assert!(matches!(alias_put_shape(body), BodyShape::Fallback));
        }
        assert!(matches!(alias_put_shape(b"{rusak"), BodyShape::Malformed));
        match decide_alias_put(&AliasPut::Text {
            model: "prov/m".into(),
            alias: "a".into(),
        }) {
            ModelsKvDecision::Upsert {
                scope,
                key,
                value_json,
                status,
                body,
            } => {
                assert_eq!((scope.as_str(), key.as_str()), (ALIAS_SCOPE, "a"));
                assert_eq!(value_json, "\"prov/m\"");
                assert_eq!(status, 200);
                assert_eq!(
                    body.to_string(),
                    r#"{"success":true,"model":"prov/m","alias":"a"}"#
                );
            }
            _ => panic!("upsert"),
        }
    }

    #[test]
    fn post_disabled_klasifikasi_merge_dedupe() {
        // C2: provider bukan string non-kosong (trim) =
        // 400 pesan provider, dicek sebelum ids.
        for body in [
            &br#"{}"#[..],
            br#"{"providerAlias":"","ids":[]}"#,
            br#"{"providerAlias":"   ","ids":[]}"#,
            br#"{"providerAlias":false,"ids":[]}"#,
            br#"{"providerAlias":123,"ids":[]}"#,
            br#"{"providerAlias":123,"ids":"bukan-array"}"#,
            br#"{"providerAlias":null,"ids":[]}"#,
        ] {
            assert!(
                matches!(
                    disabled_post_shape(body),
                    BodyShape::Fields(DisabledPost::Invalid(
                        "providerAlias must be a non-empty string"
                    ))
                ),
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        // ids bukan array = 400 pesan ids (validateEnabledModels
        // dengan enabledModels->ids persis route).
        for body in [
            &br#"{"providerAlias":"p"}"#[..],
            br#"{"providerAlias":"p","ids":"m"}"#,
            br#"{"providerAlias":"p","ids":{}}"#,
            br#"{"providerAlias":"p","ids":3}"#,
            br#"{"providerAlias":"p","ids":null}"#,
        ] {
            assert!(
                matches!(
                    disabled_post_shape(body),
                    BodyShape::Fields(DisabledPost::Invalid(
                        "ids must be an array of model id strings"
                    ))
                ),
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        // Entri bukan string non-kosong = 400 entries.
        for body in [
            &br#"{"providerAlias":"p","ids":[1]}"#[..],
            br#"{"providerAlias":"p","ids":[""]}"#,
            br#"{"providerAlias":"p","ids":["  "]}"#,
            br#"{"providerAlias":"p","ids":[null]}"#,
        ] {
            assert!(
                matches!(
                    disabled_post_shape(body),
                    BodyShape::Fields(DisabledPost::Invalid(
                        "ids entries must be non-empty strings"
                    ))
                ),
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        // >500 entri = 400 maks, sebelum cek entri.
        let many = format!(
            "{{\"providerAlias\":\"p\",\"ids\":[{}]}}",
            vec!["1"; 501].join(",")
        );
        assert!(matches!(
            disabled_post_shape(many.as_bytes()),
            BodyShape::Fields(DisabledPost::Invalid(
                "ids must contain at most 500 entries"
            ))
        ));
        for body in [
            &br#"{"providerAlias":"__proto__","ids":[]}"#[..],
            br#"{"providerAlias":" __proto__ ","ids":[]}"#,
            br#"{"providerAlias":"p","ids":[],"asing":1}"#,
        ] {
            assert!(matches!(disabled_post_shape(body), BodyShape::Fallback));
        }
        // Trim provider+ids, dedupe persis sesudah trim.
        match disabled_post_shape(br#"{"providerAlias":" p ","ids":[" m2 ","m3","m3"," m2"]}"#) {
            BodyShape::Fields(DisabledPost::Text { provider, ids }) => {
                assert_eq!(provider, "p");
                assert_eq!(ids, ["m2", "m3"]);
            }
            _ => panic!("text"),
        }
        // Keputusan Invalid = Respond 400 pesan itu.
        match decide_disabled_post(
            &DisabledPost::Invalid("ids must be an array of model id strings"),
            Existing::None,
        ) {
            ModelsKvDecision::Respond(status, body) => {
                assert_eq!(status, 400);
                assert_eq!(
                    body,
                    json!({"error": "ids must be an array of model id strings"})
                );
            }
            _ => panic!("respond"),
        }
        let fields = DisabledPost::Text {
            provider: "p".into(),
            ids: vec!["m2".into(), "m3".into(), "m3".into()],
        };
        match decide_disabled_post(&fields, Existing::Text("[\"m1\",\"m2\"]".into())) {
            ModelsKvDecision::Upsert { value_json, .. } => {
                assert_eq!(value_json, "[\"m1\",\"m2\",\"m3\"]");
            }
            _ => panic!("upsert"),
        }
        // ids kosong + belum ada baris: tetap upsert [].
        let empty = DisabledPost::Text {
            provider: "p".into(),
            ids: vec![],
        };
        match decide_disabled_post(&empty, Existing::None) {
            ModelsKvDecision::Upsert { value_json, .. } => assert_eq!(value_json, "[]"),
            _ => panic!("upsert"),
        }
        assert!(matches!(
            decide_disabled_post(&fields, Existing::Text("\"bukan-array\"".into())),
            ModelsKvDecision::Fallback
        ));
        assert!(matches!(
            decide_disabled_post(&fields, Existing::Unmirrorable),
            ModelsKvDecision::Fallback
        ));
    }

    #[test]
    fn delete_target_dan_filter() {
        assert!(alias_delete_target(None).is_none());
        assert!(alias_delete_target(Some("")).is_none());
        assert_eq!(alias_delete_target(Some("__proto__")), Some(None));
        assert_eq!(alias_delete_target(Some("a")), Some(Some("a".to_string())));
        // C2/P3-1: provider trim, kosong = 400 required;
        // id hadir tapi kosong sesudah trim = 400 sendiri
        // (bukan clear-all diam-diam).
        assert!(matches!(
            disabled_delete_target(None, None),
            DisabledDelete::BadRequest("providerAlias required")
        ));
        assert!(matches!(
            disabled_delete_target(Some("  "), None),
            DisabledDelete::BadRequest("providerAlias required")
        ));
        assert!(matches!(
            disabled_delete_target(Some("p"), Some("")),
            DisabledDelete::BadRequest("id must be non-empty")
        ));
        assert!(matches!(
            disabled_delete_target(Some("p"), Some("  ")),
            DisabledDelete::BadRequest("id must be non-empty")
        ));
        assert!(matches!(
            disabled_delete_target(Some("__proto__"), None),
            DisabledDelete::Fallback
        ));
        match disabled_delete_target(Some(" OpenAI "), Some(" Model-A ")) {
            DisabledDelete::Target { provider, id } => {
                assert_eq!(provider, "OpenAI");
                assert_eq!(id.as_deref(), Some("Model-A"));
            }
            _ => panic!("target"),
        }
        match disabled_delete_target(Some("p"), None) {
            DisabledDelete::Target { provider, id } => {
                assert_eq!((provider.as_str(), id), ("p", None));
            }
            _ => panic!("target"),
        }
        // Scope: satu kunci varian case, id case-insensitive
        // menghapus entri verbatim tersimpan.
        let variant = rows(&[("openai", "[\"Model-A\",\"m2\"]"), ("other", "[\"x\"]")]);
        match decide_disabled_delete_scope(&variant, "OPENAI", Some("model-a")) {
            ModelsKvDecision::Upsert {
                key, value_json, ..
            } => {
                assert_eq!((key.as_str(), value_json.as_str()), ("openai", "[\"m2\"]"));
            }
            _ => panic!("upsert"),
        }
        // Id terakhir di kunci varian: baris itu dihapus.
        let last = rows(&[("openai", "[\"Model-A\"]")]);
        assert!(matches!(
            decide_disabled_delete_scope(&last, "OPENAI", Some("model-a")),
            ModelsKvDecision::Delete { key, .. } if key == "openai"
        ));
        // Hapus tengah: sisa urutan utuh.
        let middle = rows(&[("prov-b", "[\"m1\",\"m2\",\"m3\"]")]);
        match decide_disabled_delete_scope(&middle, "prov-b", Some("m2")) {
            ModelsKvDecision::Upsert {
                key, value_json, ..
            } => {
                assert_eq!(
                    (key.as_str(), value_json.as_str()),
                    ("prov-b", "[\"m1\",\"m3\"]")
                );
            }
            _ => panic!("upsert"),
        }
        // Tanpa kecocokan: sukses no-op tanpa tulis.
        assert!(matches!(
            decide_disabled_delete_scope(&variant, "OPENAI", Some("tidak-ada")),
            ModelsKvDecision::Respond(200, _)
        ));
        assert!(matches!(
            decide_disabled_delete_scope(&variant, "tidak-ada", None),
            ModelsKvDecision::Respond(200, _)
        ));
        // Clear-all satu varian: hapus baris itu tanpa
        // membaca value (aneh pun tetap hapus persis JS).
        let weird = rows(&[("prov-aneh", "\"bukan-array\"")]);
        assert!(matches!(
            decide_disabled_delete_scope(&weird, "PROV-ANEH", None),
            ModelsKvDecision::Delete { key, .. } if key == "prov-aneh"
        ));
        // Dengan id, baris cocok value aneh = fallback.
        assert!(matches!(
            decide_disabled_delete_scope(&weird, "prov-aneh", Some("m")),
            ModelsKvDecision::Fallback
        ));
        // Multi-kunci varian yang sama-sama berubah =
        // fallback (writer satu op; Node multi-op).
        let multi = rows(&[
            ("OpenAI", "[\"Model-A\"]"),
            ("openai", "[\"model-a\",\"m2\"]"),
        ]);
        assert!(matches!(
            decide_disabled_delete_scope(&multi, "OPENAI", Some("model-a")),
            ModelsKvDecision::Fallback
        ));
        assert!(matches!(
            decide_disabled_delete_scope(&multi, "OPENAI", None),
            ModelsKvDecision::Fallback
        ));
        // Multi-kunci tapi hanya satu ber-kecocokan id:
        // satu op persis JS (kunci lain tidak disentuh).
        let multi_one = rows(&[("OpenAI", "[\"lain\"]"), ("openai", "[\"Model-A\",\"m2\"]")]);
        match decide_disabled_delete_scope(&multi_one, "OPENAI", Some("model-a")) {
            ModelsKvDecision::Upsert {
                key, value_json, ..
            } => {
                assert_eq!((key.as_str(), value_json.as_str()), ("openai", "[\"m2\"]"));
            }
            _ => panic!("upsert"),
        }
    }
}
