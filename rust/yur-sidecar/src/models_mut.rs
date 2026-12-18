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
const MAX_IDS: usize = 1000;

fn text_ok(s: &str) -> bool {
    s.encode_utf16().count() <= MAX_TEXT_UTF16
}

/// Properti warisan Object.prototype: `all[key]` JS tanpa
/// baris sendiri mengembalikan nilai warisan truthy,
/// tidak dicerminkan -> fallback.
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

/// GET disabled: tanpa provider = semua; dengan provider
/// = ids baris itu atau []. Bentuk aneh/warisan = None.
pub fn disabled_response(rows: &[(String, String)], provider_alias: Option<&str>) -> Option<Value> {
    let mut pairs = Vec::with_capacity(rows.len());
    for (key, raw) in rows {
        if key == "__proto__" {
            return None;
        }
        let ids = parse_id_array(raw)?;
        pairs.push((key.clone(), json!(ids)));
    }
    match provider_alias {
        None => Some(json!({ "disabled": js_ordered_object(pairs) })),
        Some(provider) => {
            if INHERITED_KEYS.contains(&provider) || !text_ok(provider) {
                return None;
            }
            let ids = pairs
                .into_iter()
                .find(|(k, _)| k == provider)
                .map(|(_, v)| v)
                .unwrap_or_else(|| json!([]));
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
    /// !providerAlias || !Array.isArray(ids) -> 400.
    Missing,
    Text {
        provider: String,
        ids: Vec<String>,
    },
}

/// Klasifikasi POST disabled: objek kunci subset
/// {providerAlias, ids}; ids array-of-string.
pub fn disabled_post_shape(bytes: &[u8]) -> BodyShape<DisabledPost> {
    let obj = match body_object(bytes) {
        BodyShape::Fields(map) => map,
        BodyShape::Malformed => return BodyShape::Malformed,
        BodyShape::Fallback => return BodyShape::Fallback,
    };
    if obj.keys().any(|k| k != "providerAlias" && k != "ids") {
        return BodyShape::Fallback;
    }
    let (provider, ids) = (obj.get("providerAlias"), obj.get("ids"));
    // Urutan route JS: cek falsy/array dulu, tipe
    // provider sesudahnya (provider angka + ids bukan
    // array tetap 400, bukan fallback).
    if is_falsy(provider) || !matches!(ids, Some(Value::Array(_))) {
        return BodyShape::Fields(DisabledPost::Missing);
    }
    let (Some(Value::String(provider)), Some(Value::Array(ids))) = (provider, ids) else {
        return BodyShape::Fallback;
    };
    if provider == "__proto__" || !text_ok(provider) || ids.len() > MAX_IDS {
        return BodyShape::Fallback;
    }
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        match id {
            Value::String(s) if text_ok(s) => out.push(s.clone()),
            _ => return BodyShape::Fallback,
        }
    }
    BodyShape::Fields(DisabledPost::Text {
        provider: provider.clone(),
        ids: out,
    })
}

/// POST disabled di dalam transaksi: merge Set JS
/// (dedupe urutan pertama), upsert selalu (termasuk
/// ids kosong -> baris []).
pub fn decide_disabled_post(fields: &DisabledPost, existing: Existing) -> ModelsKvDecision {
    let DisabledPost::Text { provider, ids } = fields else {
        return ModelsKvDecision::Respond(
            400,
            json!({ "error": "providerAlias and ids[] required" }),
        );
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

/// Query DELETE disabled: None = 400, Some(None) =
/// fallback, Some(Some((provider, id))) = hapus/filter.
pub fn disabled_delete_target(
    provider: Option<&str>,
    id: Option<&str>,
) -> Option<Option<(String, Option<String>)>> {
    match provider {
        None | Some("") => None,
        Some("__proto__") => Some(None),
        Some(p) if !text_ok(p) => Some(None),
        Some(p) => match id {
            None | Some("") => Some(Some((p.to_string(), None))),
            Some(i) if !text_ok(i) => Some(None),
            Some(i) => Some(Some((p.to_string(), Some(i.to_string())))),
        },
    }
}

/// DELETE disabled: tanpa id hapus baris utuh tanpa
/// membaca (existing diabaikan persis JS); dengan id
/// filter, hasil kosong hapus baris.
pub fn decide_disabled_delete(
    provider: &str,
    id: Option<&str>,
    existing: Existing,
) -> ModelsKvDecision {
    let delete = ModelsKvDecision::Delete {
        scope: DISABLED_SCOPE.into(),
        key: provider.to_string(),
        status: 200,
        body: json!({ "success": true }),
    };
    let Some(id) = id else {
        return delete;
    };
    let current = match existing {
        Existing::None => return delete,
        Existing::Text(raw) => match parse_id_array(&raw) {
            Some(ids) => ids,
            None => return ModelsKvDecision::Fallback,
        },
        Existing::Unmirrorable => return ModelsKvDecision::Fallback,
    };
    let next: Vec<String> = current.into_iter().filter(|x| x != id).collect();
    if next.is_empty() {
        delete
    } else {
        ModelsKvDecision::Upsert {
            scope: DISABLED_SCOPE.into(),
            key: provider.to_string(),
            value_json: json!(next).to_string(),
            status: 200,
            body: json!({ "success": true }),
        }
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
        for inherited in INHERITED_KEYS {
            assert!(
                disabled_response(&r, Some(inherited)).is_none(),
                "{inherited}"
            );
        }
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
        for body in [
            &br#"{}"#[..],
            br#"{"providerAlias":"p"}"#,
            br#"{"providerAlias":"","ids":[]}"#,
            br#"{"providerAlias":false,"ids":[]}"#,
            br#"{"providerAlias":"p","ids":"m"}"#,
            br#"{"providerAlias":"p","ids":{}}"#,
            br#"{"providerAlias":123,"ids":"bukan-array"}"#,
        ] {
            assert!(
                matches!(
                    disabled_post_shape(body),
                    BodyShape::Fields(DisabledPost::Missing)
                ),
                "{}",
                String::from_utf8_lossy(body)
            );
        }
        for body in [
            &br#"{"providerAlias":123,"ids":[]}"#[..],
            br#"{"providerAlias":"__proto__","ids":[]}"#,
            br#"{"providerAlias":"p","ids":[1]}"#,
            br#"{"providerAlias":"p","ids":[],"asing":1}"#,
        ] {
            assert!(matches!(disabled_post_shape(body), BodyShape::Fallback));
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
        assert!(disabled_delete_target(None, None).is_none());
        assert_eq!(
            disabled_delete_target(Some("p"), Some("")),
            Some(Some(("p".to_string(), None)))
        );
        // Tanpa id: existing aneh pun diabaikan (JS tidak membaca).
        assert!(matches!(
            decide_disabled_delete("p", None, Existing::Unmirrorable),
            ModelsKvDecision::Delete { .. }
        ));
        // Id terakhir: baris dihapus; sisa: upsert.
        assert!(matches!(
            decide_disabled_delete("p", Some("m1"), Existing::Text("[\"m1\"]".into())),
            ModelsKvDecision::Delete { .. }
        ));
        match decide_disabled_delete("p", Some("m1"), Existing::Text("[\"m1\",\"m2\"]".into())) {
            ModelsKvDecision::Upsert { value_json, .. } => {
                assert_eq!(value_json, "[\"m2\"]");
            }
            _ => panic!("upsert"),
        }
        assert!(matches!(
            decide_disabled_delete("p", Some("m1"), Existing::None),
            ModelsKvDecision::Delete { .. }
        ));
        assert!(matches!(
            decide_disabled_delete("p", Some("m1"), Existing::Text("123".into())),
            ModelsKvDecision::Fallback
        ));
    }
}
