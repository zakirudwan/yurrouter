//! Batch API Rust #22 (docs/rust-models-list-spec.md):
//! fungsi murni GET/PUT /api/models, cermin route JS +
//! aliasRepo/disabledModelsRepo. Katalog statis
//! (AI_MODELS + providerAlias + caps + thinking_levels)
//! ter-embed dari codegen scripts/gen-models-catalog.mjs;
//! saringan disabled + alias + custom dari DB di sini.
//! Custom yang selamat / file catalog-sync ada / bentuk
//! DB aneh = None = fallback Node. I/O (auth, DB,
//! notify, fallback) di main.rs.

use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use yur_db::models_kv_writer::ModelsKvDecision;

use crate::models_mut::BodyShape;

const RAW_CATALOG: &str = include_str!("models_catalog.json");
const MAX_TEXT_UTF16: usize = 4000;

fn catalog() -> &'static [Value] {
    static CATALOG: OnceLock<Vec<Value>> = OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str::<Vec<Value>>(RAW_CATALOG).unwrap_or_default())
}

/// Payload kanal invalidasi models-invalidate (pola
/// pricing): cache daftar 30 detik Node dibersihkan
/// sesudah COMMIT PUT, persis `cachedModels = null` JS.
pub struct Invalidation;

impl Invalidation {
    pub fn payload(&self, event_id: &str) -> Value {
        json!({
            "v": 1,
            "eventId": event_id,
            "type": "models.updated",
        })
    }
}

fn text_ok(s: &str) -> bool {
    s.encode_utf16().count() <= MAX_TEXT_UTF16
}

/// Raw JSON tersimpan yang parse-nya tidak dicerminkan
/// persis: escape surrogate (tunggal maupun pasangan,
/// konservatif), nesting > 100, angka overflow yang
/// JSON.parse JS terima sebagai Infinity.
fn raw_unmirrorable(raw: &str) -> bool {
    crate::combos_mut::has_surrogate_escape(raw.as_bytes())
        || crate::models_read::json_depth(raw) > crate::models_read::MAX_JSON_DEPTH
        || crate::models_read::has_overflow_exponent(raw)
}

enum DisabledList {
    /// parseJson falsy (null/false/0/""): rantai `||`
    /// JS lanjut ke kunci berikutnya.
    Falsy,
    List(Vec<String>),
}

/// Value disabled relevan: JSON invalid -> [] (fallback
/// parseJson, truthy), array -> entri string saja
/// (includes JS kesetaraan ketat, non-string tidak
/// pernah cocok model string), falsy -> Falsy, truthy
/// bukan array -> None (includes substring/throw JS
/// milik Node).
fn parse_disabled(raw: &str) -> Option<DisabledList> {
    if raw_unmirrorable(raw) {
        return None;
    }
    match serde_json::from_str::<Value>(raw) {
        Err(_) => Some(DisabledList::List(Vec::new())),
        Ok(Value::Array(items)) => Some(DisabledList::List(
            items
                .iter()
                .filter_map(|i| i.as_str().map(str::to_string))
                .collect(),
        )),
        Ok(Value::Null) | Ok(Value::Bool(false)) => Some(DisabledList::Falsy),
        Ok(Value::String(s)) if s.is_empty() => Some(DisabledList::Falsy),
        Ok(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(DisabledList::Falsy),
        Ok(_) => None,
    }
}

/// Value alias relevan: string tak-kosong dipakai,
/// falsy/invalid -> None (model bawaan, `||` JS),
/// truthy bukan string -> None luar (fallback) —
/// dibedakan lewat Option<Option<String>>.
fn parse_alias(raw: &str) -> Option<Option<String>> {
    if raw_unmirrorable(raw) {
        return None;
    }
    match serde_json::from_str::<Value>(raw) {
        Err(_) => Some(None),
        Ok(Value::String(s)) if !s.is_empty() => Some(Some(s)),
        Ok(Value::String(_)) | Ok(Value::Null) | Ok(Value::Bool(false)) => Some(None),
        Ok(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(None),
        Ok(_) => None,
    }
}

fn js_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(_) => true,
    }
}

/// GET /api/models dari tiga scope kv. None = fallback
/// Node (custom selamat, __proto__, bentuk relevan
/// aneh, katalog embed rusak).
pub fn list_response(
    alias_rows: &[(String, String)],
    disabled_rows: &[(String, String)],
    custom_rows: &[(String, String)],
) -> Option<Value> {
    let catalog = catalog();
    if catalog.is_empty() {
        return None;
    }
    for rows in [alias_rows, disabled_rows, custom_rows] {
        if rows.iter().any(|(k, _)| k == "__proto__") {
            return None;
        }
    }
    // Disabled relevan: kunci providerAlias/provider
    // katalog saja yang divalidasi; baris asing tidak
    // pernah dibaca route JS.
    let relevant_disabled: HashSet<&str> = catalog
        .iter()
        .flat_map(|e| {
            [
                e.get("provider").and_then(Value::as_str).unwrap_or(""),
                e.get("providerAlias").and_then(Value::as_str).unwrap_or(""),
            ]
        })
        .collect();
    let mut disabled: HashMap<&str, DisabledList> = HashMap::new();
    for (key, raw) in disabled_rows {
        if relevant_disabled.contains(key.as_str()) {
            disabled.insert(key.as_str(), parse_disabled(raw)?);
        }
    }
    let effective_disabled = |alias: &str, provider: &str| -> &[String] {
        // `disabled[alias] || disabled[provider] || []`:
        // array kosong truthy, falsy lanjut.
        for key in [alias, provider] {
            if let Some(DisabledList::List(list)) = disabled.get(key) {
                return list;
            }
        }
        &[]
    };
    // Alias relevan: kunci fullModel katalog saja.
    let relevant_alias: HashSet<&str> = catalog
        .iter()
        .filter_map(|e| e.get("fullModel").and_then(Value::as_str))
        .collect();
    let mut aliases: HashMap<&str, Option<String>> = HashMap::new();
    for (key, raw) in alias_rows {
        if relevant_alias.contains(key.as_str()) {
            aliases.insert(key.as_str(), parse_alias(raw)?);
        }
    }
    // Saring katalog + bangun entri urutan kunci persis
    // route JS; seen full/routed dari daftar tersaring.
    let mut models: Vec<Value> = Vec::with_capacity(catalog.len());
    let mut seen_full: HashSet<&str> = HashSet::new();
    let mut seen_routed: HashSet<&str> = HashSet::new();
    for entry in catalog {
        let provider = entry.get("provider")?.as_str()?;
        let model = entry.get("model")?.as_str()?;
        let provider_alias = entry.get("providerAlias")?.as_str()?;
        if effective_disabled(provider_alias, provider)
            .iter()
            .any(|d| d == model)
        {
            continue;
        }
        let full = entry.get("fullModel")?.as_str()?;
        let routed = entry.get("routedModel")?.as_str()?;
        seen_full.insert(full);
        seen_routed.insert(routed);
        let mut out = Map::new();
        out.insert("provider".into(), json!(provider));
        out.insert("model".into(), json!(model));
        out.insert("name".into(), entry.get("name")?.clone());
        if let Some(kind) = entry.get("kind") {
            out.insert("kind".into(), kind.clone());
        }
        out.insert("fullModel".into(), json!(full));
        out.insert("routedModel".into(), json!(routed));
        let alias = aliases
            .get(full)
            .and_then(|a| a.as_deref())
            .unwrap_or(model);
        out.insert("alias".into(), json!(alias));
        if let Some(levels) = entry.get("thinking_levels") {
            out.insert("thinking_levels".into(), levels.clone());
        }
        out.insert("caps".into(), entry.get("caps")?.clone());
        models.push(Value::Object(out));
    }
    // Custom: semua harus pasti terbuang persis filter
    // JS; yang mungkin selamat = fallback (caps/
    // thinking heuristik id arbitrer tidak di-port).
    for (_, raw) in custom_rows {
        if raw_unmirrorable(raw) {
            return None;
        }
        let Ok(value) = serde_json::from_str::<Value>(raw) else {
            continue; // parseJson invalid -> null -> !m?.id
        };
        let Some(obj) = value.as_object() else {
            continue; // bukan objek: m?.id undefined
        };
        let kind = if js_truthy(obj.get("kind")) {
            obj.get("kind")
        } else if js_truthy(obj.get("type")) {
            obj.get("type")
        } else {
            None
        };
        if let Some(kind) = kind {
            if kind.as_str() != Some("llm") {
                continue;
            }
        }
        if !js_truthy(obj.get("id")) {
            continue;
        }
        // Shadow string persis terhadap daftar tersaring.
        let shadow = match (
            obj.get("providerAlias").and_then(Value::as_str),
            obj.get("id").and_then(Value::as_str),
        ) {
            (Some(pa), Some(id)) => {
                let key = format!("{pa}/{id}");
                seen_routed.contains(key.as_str()) || seen_full.contains(key.as_str())
            }
            _ => false,
        };
        if !shadow {
            return None;
        }
    }
    Some(json!({ "models": models }))
}

pub enum ListPut {
    /// !model || !alias persis JS -> 400 deterministik.
    Missing,
    Text {
        model: String,
        alias: String,
    },
}

/// Klasifikasi PUT /api/models: objek kunci subset
/// {model, alias}; string tak-kosong verbatim, model
/// (kunci kv) bukan __proto__; alias (value) bebas.
pub fn list_put_shape(bytes: &[u8]) -> BodyShape<ListPut> {
    if crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return BodyShape::Fallback;
    }
    let obj = match serde_json::from_slice::<Value>(bytes) {
        Err(_) => return BodyShape::Malformed,
        Ok(Value::Object(map)) => map,
        Ok(_) => return BodyShape::Fallback,
    };
    if obj.keys().any(|k| k != "model" && k != "alias") {
        return BodyShape::Fallback;
    }
    let (model, alias) = (obj.get("model"), obj.get("alias"));
    if !js_truthy(model) || !js_truthy(alias) {
        return BodyShape::Fields(ListPut::Missing);
    }
    match (model, alias) {
        (Some(Value::String(model)), Some(Value::String(alias)))
            if model != "__proto__" && text_ok(model) && text_ok(alias) =>
        {
            BodyShape::Fields(ListPut::Text {
                model: model.clone(),
                alias: alias.clone(),
            })
        }
        _ => BodyShape::Fallback,
    }
}

/// Keputusan PUT di dalam transaksi: pindai baris
/// modelAliases (baris __proto__ dilewati persis
/// Object.entries), duplikat alias model lain -> 400,
/// selain itu upsert key=model value=alias.
pub fn decide_list_put(fields: &ListPut, rows: &[(String, String)]) -> ModelsKvDecision {
    let ListPut::Text { model, alias } = fields else {
        return ModelsKvDecision::Respond(400, json!({ "error": "Model and alias required" }));
    };
    for (key, raw) in rows {
        if key == "__proto__" || key == model {
            continue;
        }
        // Value terparse string === alias; invalid/
        // bukan-string/surrogate tidak pernah sama
        // (alias body tanpa escape surrogate).
        if let Ok(Value::String(v)) = serde_json::from_str::<Value>(raw) {
            if v == *alias {
                return ModelsKvDecision::Respond(400, json!({ "error": "Alias already in use" }));
            }
        }
    }
    let mut body = Map::new();
    body.insert("success".into(), json!(true));
    body.insert("model".into(), json!(model));
    body.insert("alias".into(), json!(alias));
    ModelsKvDecision::Upsert {
        scope: crate::models_mut::ALIAS_SCOPE.into(),
        key: model.clone(),
        value_json: Value::String(alias.clone()).to_string(),
        status: 200,
        body: Value::Object(body),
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

    fn first_entry() -> (String, String, String, String) {
        let e = &catalog()[0];
        (
            e["provider"].as_str().unwrap().into(),
            e["model"].as_str().unwrap().into(),
            e["providerAlias"].as_str().unwrap().into(),
            e["fullModel"].as_str().unwrap().into(),
        )
    }

    #[test]
    fn katalog_embed_utuh_urutan_kunci() {
        assert!(catalog().len() > 1000);
        let v = list_response(&[], &[], &[]).unwrap();
        let models = v["models"].as_array().unwrap();
        assert_eq!(models.len(), catalog().len());
        let keys: Vec<&String> = models[0].as_object().unwrap().keys().collect();
        let mut want = vec!["provider", "model", "name"];
        if models[0].get("kind").is_some() {
            want.push("kind");
        }
        want.extend(["fullModel", "routedModel", "alias"]);
        if models[0].get("thinking_levels").is_some() {
            want.push("thinking_levels");
        }
        want.push("caps");
        assert_eq!(keys, want);
        // Alias bawaan = model.
        assert_eq!(models[0]["alias"], models[0]["model"]);
    }

    #[test]
    fn alias_dan_disabled_rantai_or() {
        let (provider, model, pa, full) = first_entry();
        // Alias tersimpan menang; falsy/invalid bawaan.
        let v = list_response(&rows(&[(&full, "\"alias-saya\"")]), &[], &[]).unwrap();
        assert_eq!(v["models"][0]["alias"], "alias-saya");
        for raw in ["\"\"", "null", "false", "0", "bukan-json"] {
            let v = list_response(&rows(&[(&full, raw)]), &[], &[]).unwrap();
            assert_eq!(v["models"][0]["alias"], model.as_str(), "{raw}");
        }
        // Truthy bukan string relevan = fallback; asing tidak.
        assert!(list_response(&rows(&[(&full, "123")]), &[], &[]).is_none());
        assert!(list_response(&rows(&[("asing/model", "123")]), &[], &[]).is_some());
        // Disabled via providerAlias maupun provider.
        let list = format!("[\"{model}\"]");
        for key in [&pa, &provider] {
            let v = list_response(&[], &rows(&[(key, &list)]), &[]).unwrap();
            assert!(
                v["models"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|m| m["fullModel"] != full),
                "{key}"
            );
        }
        // Array kosong di alias (truthy) mengalahkan
        // daftar provider; falsy di alias lanjut provider.
        if pa != provider {
            let v = list_response(&[], &rows(&[(&pa, "[]"), (&provider, &list)]), &[]).unwrap();
            assert_eq!(v["models"][0]["fullModel"], full);
            let v = list_response(&[], &rows(&[(&pa, "null"), (&provider, &list)]), &[]).unwrap();
            assert!(v["models"]
                .as_array()
                .unwrap()
                .iter()
                .all(|m| m["fullModel"] != full));
        }
        // Invalid JSON = []; string truthy relevan fallback;
        // asing aneh tidak menghalangi; non-string entri diabaikan.
        assert!(list_response(&[], &rows(&[(&pa, "bukan-json")]), &[]).is_some());
        assert!(list_response(&[], &rows(&[(&pa, "\"teks\"")]), &[]).is_none());
        assert!(list_response(&[], &rows(&[("asing", "\"teks\"")]), &[]).is_some());
        let mixed = format!("[123, \"{model}\"]");
        let v = list_response(&[], &rows(&[(&pa, &mixed)]), &[]).unwrap();
        assert!(v["models"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| m["fullModel"] != full));
    }

    #[test]
    fn custom_terbuang_vs_selamat_dan_proto() {
        let (provider, model, pa, _full) = first_entry();
        let dropped = rows(&[
            (
                "k1",
                "{\"providerAlias\":\"x\",\"id\":\"y\",\"type\":\"tts\"}",
            ),
            ("k2", "{\"providerAlias\":\"x\"}"),
            ("k3", "\"bukan-objek\""),
            ("k4", "bukan-json"),
            (
                "k5",
                &format!("{{\"providerAlias\":\"{pa}\",\"id\":\"{model}\"}}"),
            ),
            (
                "k6",
                &format!(
                    "{{\"providerAlias\":\"{provider}\",\"id\":\"{model}\",\"kind\":\"llm\"}}"
                ),
            ),
        ]);
        assert!(list_response(&[], &[], &dropped).is_some());
        // Selamat (id baru) = fallback; id angka selamat
        // (koersi/throw JS) = fallback.
        assert!(list_response(
            &[],
            &[],
            &rows(&[("k", "{\"providerAlias\":\"x\",\"id\":\"baru\"}")])
        )
        .is_none());
        assert!(list_response(
            &[],
            &[],
            &rows(&[("k", "{\"providerAlias\":\"x\",\"id\":123}")])
        )
        .is_none());
        // Shadow tapi model katalognya disabled: seen
        // tidak memuatnya, custom selamat di JS.
        let list = format!("[\"{model}\"]");
        assert!(list_response(
            &[],
            &rows(&[(&pa, &list)]),
            &rows(&[(
                "k",
                &format!("{{\"providerAlias\":\"{pa}\",\"id\":\"{model}\"}}")
            )])
        )
        .is_none());
        for scope in 0..3 {
            let proto = rows(&[("__proto__", "{}")]);
            let (a, d, c) = match scope {
                0 => (&proto, &vec![], &vec![]),
                1 => (&vec![], &proto, &vec![]),
                _ => (&vec![], &vec![], &proto),
            };
            assert!(list_response(a, d, c).is_none());
        }
    }

    #[test]
    fn put_klasifikasi_dan_keputusan() {
        assert!(matches!(
            list_put_shape(br#"{"model":"p/m","alias":"__proto__"}"#),
            BodyShape::Fields(ListPut::Text { .. })
        ));
        for body in [
            &br#"{}"#[..],
            br#"{"model":"p/m"}"#,
            br#"{"model":"","alias":"a"}"#,
            br#"{"model":123,"alias":""}"#,
        ] {
            assert!(matches!(
                list_put_shape(body),
                BodyShape::Fields(ListPut::Missing)
            ));
        }
        for body in [
            &br#"{"model":"__proto__","alias":"a"}"#[..],
            br#"{"model":123,"alias":"a"}"#,
            br#"{"model":"p/m","alias":"a","asing":1}"#,
            br#"[1]"#,
            br#"{"model":"p/m","alias":"\ud800"}"#,
        ] {
            assert!(matches!(list_put_shape(body), BodyShape::Fallback));
        }
        assert!(matches!(list_put_shape(b"{rusak"), BodyShape::Malformed));
        let fields = ListPut::Text {
            model: "p/m".into(),
            alias: "a".into(),
        };
        // Duplikat model lain 400; sendiri/__proto__/aneh lolos.
        match decide_list_put(&fields, &rows(&[("p/lain", "\"a\"")])) {
            ModelsKvDecision::Respond(400, body) => {
                assert_eq!(body, json!({"error": "Alias already in use"}))
            }
            _ => panic!("400 duplikat"),
        }
        for existing in [
            rows(&[("p/m", "\"a\"")]),
            rows(&[("__proto__", "\"a\"")]),
            rows(&[("p/lain", "123"), ("p/x", "bukan-json")]),
        ] {
            match decide_list_put(&fields, &existing) {
                ModelsKvDecision::Upsert {
                    key,
                    value_json,
                    body,
                    ..
                } => {
                    assert_eq!(key, "p/m");
                    assert_eq!(value_json, "\"a\"");
                    assert_eq!(
                        body.to_string(),
                        r#"{"success":true,"model":"p/m","alias":"a"}"#
                    );
                }
                _ => panic!("upsert"),
            }
        }
        assert_eq!(
            Invalidation.payload("evt-12345678"),
            json!({"v": 1, "eventId": "evt-12345678", "type": "models.updated"})
        );
    }
}
