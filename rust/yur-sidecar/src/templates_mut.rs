//! Batch API Rust #15 (docs/rust-key-templates-spec.md):
//! fungsi murni GET/POST /api/key-templates +
//! GET/PUT/DELETE /api/key-templates/:name, cermin
//! route + keyTemplatesRepo + validateRoutingRules JS.
//! I/O (body, auth, transaksi, fallback) di main.rs dan
//! yur_db::templates_writer. Tanpa invalidasi: route/
//! repo JS tanpa audit/cache, konsumen membaca DB segar.
//! Budget-per-key tidak disentuh: field kuota di body
//! dibuang persis validateRoutingRules.

use serde_json::{json, Map, Value};
use yur_db::templates_writer::{TemplateDecision, TemplateState};

/// Batas panjang subset (UTF-16, satuan JS): lebih =
/// fallback Node, bukan 400 baru.
const MAX_TEXT_UTF16: usize = 4000;
const MAX_LIST: usize = 1000;

fn text_ok(s: &str) -> bool {
    s.encode_utf16().count() <= MAX_TEXT_UTF16
}

/// Trim persis JS String.prototype.trim: WhiteSpace
/// (TAB/VT/FF/SP/NBSP/FEFF + kategori Zs) + LineTerminator
/// (LF/CR/LS/PS). U+0085 BUKAN whitespace JS.
pub fn js_trim(s: &str) -> &str {
    fn is_js_ws(c: char) -> bool {
        matches!(
            c,
            '\t' | '\n'
                | '\u{000b}'
                | '\u{000c}'
                | '\r'
                | ' '
                | '\u{00a0}'
                | '\u{feff}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}'
        )
    }
    s.trim_matches(is_js_ws)
}

/// Teks JSON kolom yang serde cerminkan persis
/// JSON.parse JS (pola batch #14).
fn json_text_mirrorable(s: &str) -> bool {
    crate::combos_mut::json_depth_bytes(s.as_bytes()) <= 100
        && !crate::combos_mut::has_surrogate_escape(s.as_bytes())
        && !crate::models_read::has_overflow_exponent(s)
}

fn js_falsy(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(false) => true,
        Value::String(s) => s.is_empty(),
        Value::Number(n) => n.as_f64() == Some(0.0),
        _ => false,
    }
}

/// rules rowToTemplate: parseJson(row.rules, {}) || {}.
/// None = fallback (teks tak tercerminkan / angka tak
/// aman JS).
fn template_rules(row: &Value) -> Option<Value> {
    let parsed = match row.get("rules") {
        None | Some(Value::Null) => json!({}),
        Some(Value::String(s)) => {
            if !json_text_mirrorable(s) {
                return None;
            }
            serde_json::from_str(s).unwrap_or_else(|_| json!({}))
        }
        Some(other) => other.clone(),
    };
    let rules = if js_falsy(&parsed) { json!({}) } else { parsed };
    let rules = crate::api::js_ordered(&rules);
    if !crate::models_read::numbers_js_safe(&rules, 0) {
        return None;
    }
    Some(rules)
}

/// rowToTemplate persis urutan kunci JS. None = fallback.
pub fn template_row(row: &Value) -> Option<Value> {
    let mut map = Map::new();
    map.insert("id".into(), row.get("id").cloned().unwrap_or(Value::Null));
    map.insert(
        "name".into(),
        row.get("name").cloned().unwrap_or(Value::Null),
    );
    map.insert("rules".into(), template_rules(row)?);
    map.insert(
        "createdAt".into(),
        row.get("createdAt").cloned().unwrap_or(Value::Null),
    );
    map.insert(
        "updatedAt".into(),
        row.get("updatedAt").cloned().unwrap_or(Value::Null),
    );
    let out = Value::Object(map);
    if !crate::models_read::numbers_js_safe(&out, 0) {
        return None;
    }
    Some(out)
}

/// GET list: satu baris aneh = fallback seluruhnya.
pub fn templates_response(rows: &[Value]) -> Option<Value> {
    let mut templates = Vec::with_capacity(rows.len());
    for row in rows {
        templates.push(template_row(row)?);
    }
    Some(json!({ "templates": templates }))
}

/// GET by name.
pub fn template_response(row: &Value) -> Option<Value> {
    Some(json!({ "template": template_row(row)? }))
}

// ===== validateRoutingRules =====

#[derive(Debug)]
pub enum RulesError {
    /// 400 deterministik persis JS.
    BadRequest(String),
    /// Bentuk tak dicerminkan (koersi Number, batas
    /// subset): fallback Node.
    Fallback,
}

const TIERS: &[&str] = &["light", "medium", "heavy"];

fn validate_string_list(
    input: &Map<String, Value>,
    field: &str,
    out: &mut Map<String, Value>,
) -> Result<(), RulesError> {
    let Some(v) = input.get(field) else {
        return Ok(());
    };
    if v.is_null() {
        return Ok(());
    }
    let bad = || RulesError::BadRequest(format!("{field} harus berupa daftar string"));
    let Some(arr) = v.as_array() else {
        return Err(bad());
    };
    // Validitas JS dulu (some non-string/trim-kosong),
    // batas subset sesudahnya.
    let mut trimmed: Vec<&str> = Vec::with_capacity(arr.len());
    for entry in arr {
        let Some(s) = entry.as_str() else {
            return Err(bad());
        };
        let t = js_trim(s);
        if t.is_empty() {
            return Err(bad());
        }
        trimmed.push(t);
    }
    if arr.len() > MAX_LIST || trimmed.iter().any(|t| !text_ok(t)) {
        return Err(RulesError::Fallback);
    }
    let mut dedup: Vec<Value> = Vec::new();
    for t in trimmed {
        if !dedup.iter().any(|d| d.as_str() == Some(t)) {
            dedup.push(json!(t));
        }
    }
    out.insert(field.into(), Value::Array(dedup));
    Ok(())
}

fn validate_enum(
    input: &Map<String, Value>,
    field: &str,
    allowed: &[&str],
    error: &str,
    out: &mut Map<String, Value>,
) -> Result<(), RulesError> {
    let Some(v) = input.get(field) else {
        return Ok(());
    };
    if v.is_null() {
        return Ok(());
    }
    match v.as_str() {
        Some(s) if allowed.contains(&s) => {
            out.insert(field.into(), json!(s));
            Ok(())
        }
        _ => Err(RulesError::BadRequest(error.into())),
    }
}

/// validateRoutingRules JS: Ok(None) = value null
/// (input null / hasil kosong), Ok(Some(objek)) = value.
/// Kunci asing dibuang persis JS.
pub fn validate_rules(input: &Value) -> Result<Option<Value>, RulesError> {
    if input.is_null() {
        return Ok(None);
    }
    let Some(obj) = input.as_object() else {
        return Err(RulesError::BadRequest(
            "aturan routing harus berupa objek".into(),
        ));
    };
    let mut out = Map::new();
    validate_string_list(obj, "allowCombos", &mut out)?;
    validate_string_list(obj, "allowModels", &mut out)?;
    // allowTiers
    if let Some(v) = obj.get("allowTiers") {
        if !v.is_null() {
            let bad = || {
                RulesError::BadRequest("allowTiers hanya boleh berisi light/medium/heavy".into())
            };
            let Some(arr) = v.as_array() else {
                return Err(bad());
            };
            let mut dedup: Vec<Value> = Vec::new();
            for entry in arr {
                let Some(s) = entry.as_str().filter(|s| TIERS.contains(s)) else {
                    return Err(bad());
                };
                if !dedup.iter().any(|d| d.as_str() == Some(s)) {
                    dedup.push(json!(s));
                }
            }
            if arr.len() > MAX_LIST {
                return Err(RulesError::Fallback);
            }
            out.insert("allowTiers".into(), Value::Array(dedup));
        }
    }
    // maxPower: hanya angka yang dicerminkan; koersi
    // Number(string/bool/array) JS = fallback.
    if let Some(v) = obj.get("maxPower") {
        if !v.is_null() {
            let Some(p) = v.as_f64() else {
                return Err(RulesError::Fallback);
            };
            if !p.is_finite() || !(1.0..=10.0).contains(&p) {
                return Err(RulesError::BadRequest("maxPower harus 1-10".into()));
            }
            out.insert("maxPower".into(), json!(p.floor() as i64));
        }
    }
    validate_enum(
        obj,
        "defaultTier",
        TIERS,
        "defaultTier harus light/medium/heavy",
        &mut out,
    )?;
    validate_enum(
        obj,
        "contextCompression",
        &["off", "lite", "dedup", "trim"],
        "contextCompression harus off/lite/dedup/trim",
        &mut out,
    )?;
    validate_enum(
        obj,
        "chaosMode",
        &["off", "timeout", "error-500", "slow", "garbage"],
        "chaosMode harus off/timeout/error-500/slow/garbage",
        &mut out,
    )?;
    if out.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Object(out)))
    }
}

// ===== Bentuk body =====

pub enum BodyOutcome<T> {
    Fallback,
    /// JSON rusak / body null: 500 generik route JS.
    Malformed,
    BadRequest(String),
    Fields(T),
}

fn parse_body(bytes: &[u8]) -> BodyOutcome<Value> {
    // Overflow 1e999: JSON.parse JS = Infinity (lalu
    // validasi 400), serde menolak parse — fallback,
    // bukan 500 Malformed yang berbohong.
    let overflow = std::str::from_utf8(bytes)
        .map(crate::models_read::has_overflow_exponent)
        .unwrap_or(false);
    if overflow
        || crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return BodyOutcome::Fallback;
    }
    match serde_json::from_slice::<Value>(bytes) {
        Err(_) => BodyOutcome::Malformed,
        Ok(v) => BodyOutcome::Fields(v),
    }
}

/// Nama body JS: wajib string trim-tak-kosong.
fn body_name(v: Option<&Value>) -> Result<String, BodyOutcome<()>> {
    let Some(s) = v.and_then(Value::as_str) else {
        return Err(BodyOutcome::BadRequest("name wajib diisi".into()));
    };
    let trimmed = js_trim(s);
    if trimmed.is_empty() {
        return Err(BodyOutcome::BadRequest("name wajib diisi".into()));
    }
    if !text_ok(trimmed) {
        return Err(BodyOutcome::Fallback);
    }
    Ok(trimmed.to_string())
}

pub struct PostFields {
    pub name: String,
    /// value validateRoutingRules (None = null JS).
    pub rules: Option<Value>,
}

/// POST: urutan JS parse -> name -> rules. Kunci body
/// asing di luar {name, rules} = fallback subset.
pub fn post_shape(bytes: &[u8]) -> BodyOutcome<PostFields> {
    let body = match parse_body(bytes) {
        BodyOutcome::Fields(v) => v,
        BodyOutcome::Fallback => return BodyOutcome::Fallback,
        _ => return BodyOutcome::Malformed,
    };
    if body.is_null() {
        // Destrukturisasi null throw -> 500 JS.
        return BodyOutcome::Malformed;
    }
    let Some(obj) = body.as_object() else {
        // Array/skalar: name undefined -> 400 JS.
        return BodyOutcome::BadRequest("name wajib diisi".into());
    };
    if obj.keys().any(|k| k != "name" && k != "rules") {
        return BodyOutcome::Fallback;
    }
    let name = match body_name(obj.get("name")) {
        Ok(n) => n,
        Err(BodyOutcome::BadRequest(m)) => return BodyOutcome::BadRequest(m),
        Err(_) => return BodyOutcome::Fallback,
    };
    // rules ?? null
    let rules_input = obj.get("rules").cloned().unwrap_or(Value::Null);
    match validate_rules(&rules_input) {
        Ok(rules) => BodyOutcome::Fields(PostFields { name, rules }),
        Err(RulesError::BadRequest(m)) => BodyOutcome::BadRequest(m),
        Err(RulesError::Fallback) => BodyOutcome::Fallback,
    }
}

pub struct PutFields {
    pub name: Option<String>,
    /// None = field rules absen; Some(value) = patch
    /// rules (value None = null JS -> tersimpan {}).
    pub rules: Option<Option<Value>>,
}

/// PUT: klasifikasi saja; urutan 404-sebelum-parse
/// ditegakkan decide_put atas keadaan terkunci.
pub fn put_shape(bytes: &[u8]) -> BodyOutcome<PutFields> {
    let body = match parse_body(bytes) {
        BodyOutcome::Fields(v) => v,
        BodyOutcome::Fallback => return BodyOutcome::Fallback,
        _ => return BodyOutcome::Malformed,
    };
    if body.is_null() {
        // body.name atas null throw -> 500 JS.
        return BodyOutcome::Malformed;
    }
    let Some(obj) = body.as_object() else {
        // Array/skalar: name/rules undefined -> patch kosong.
        return BodyOutcome::Fields(PutFields {
            name: None,
            rules: None,
        });
    };
    if obj.keys().any(|k| k != "name" && k != "rules") {
        return BodyOutcome::Fallback;
    }
    let name = match obj.get("name") {
        None => None,
        Some(v) => match body_name(Some(v)) {
            Ok(n) => Some(n),
            Err(BodyOutcome::BadRequest(m)) => return BodyOutcome::BadRequest(m),
            Err(_) => return BodyOutcome::Fallback,
        },
    };
    let rules = match obj.get("rules") {
        None => None,
        Some(v) => match validate_rules(v) {
            Ok(value) => Some(value),
            Err(RulesError::BadRequest(m)) => return BodyOutcome::BadRequest(m),
            Err(RulesError::Fallback) => return BodyOutcome::Fallback,
        },
    };
    BodyOutcome::Fields(PutFields { name, rules })
}

// ===== Keputusan atas keadaan terkunci =====

fn error_body(msg: &str) -> Value {
    json!({ "error": msg })
}

fn template_body(
    id: &Value,
    name: &str,
    rules: Value,
    created_at: &Value,
    updated_at: &str,
) -> Value {
    let mut map = Map::new();
    map.insert("id".into(), id.clone());
    map.insert("name".into(), json!(name));
    map.insert("rules".into(), rules);
    map.insert("createdAt".into(), created_at.clone());
    map.insert("updatedAt".into(), json!(updated_at));
    json!({ "template": Value::Object(map) })
}

pub fn decide_post(
    state: &TemplateState,
    fields: &PostFields,
    new_id: &str,
    now: &str,
) -> TemplateDecision {
    let dup = state
        .matches
        .iter()
        .filter(|r| r.get("name").and_then(Value::as_str) == Some(fields.name.as_str()))
        .count();
    if dup > 1 {
        return TemplateDecision::Fallback;
    }
    if dup == 1 {
        return TemplateDecision::Respond(409, error_body("nama templat sudah dipakai"));
    }
    let rules = fields.rules.clone().unwrap_or_else(|| json!({}));
    TemplateDecision::Insert {
        id: new_id.into(),
        name: fields.name.clone(),
        rules_json: rules.to_string(),
        created_at: now.into(),
        updated_at: now.into(),
        status: 201,
        body: template_body(&json!(new_id), &fields.name, rules, &json!(now), now),
    }
}

pub fn decide_put(
    state: &TemplateState,
    segment_name: &str,
    shape: &BodyOutcome<PutFields>,
    now: &str,
) -> TemplateDecision {
    // 404 mendahului parse/validasi body persis JS.
    let existing: Vec<&Value> = state
        .matches
        .iter()
        .filter(|r| r.get("name").and_then(Value::as_str) == Some(segment_name))
        .collect();
    if existing.is_empty() {
        return TemplateDecision::Respond(404, error_body("Templat tidak ditemukan"));
    }
    if existing.len() > 1 {
        return TemplateDecision::Fallback;
    }
    let existing = existing[0];
    let fields = match shape {
        BodyOutcome::Malformed => {
            return TemplateDecision::Respond(500, error_body("Failed to update key template"))
        }
        BodyOutcome::BadRequest(msg) => return TemplateDecision::Respond(400, error_body(msg)),
        BodyOutcome::Fallback => return TemplateDecision::Fallback,
        BodyOutcome::Fields(f) => f,
    };
    let Some(id) = existing.get("id").and_then(Value::as_str) else {
        return TemplateDecision::Fallback;
    };
    let merged_name = fields.name.as_deref().unwrap_or(segment_name);
    // Rename ke nama templat lain = UNIQUE 409 JS.
    let dup = state.matches.iter().any(|r| {
        r.get("name").and_then(Value::as_str) == Some(merged_name)
            && r.get("id").and_then(Value::as_str) != Some(id)
    });
    if dup {
        return TemplateDecision::Respond(409, error_body("nama templat sudah dipakai"));
    }
    // merged.rules: patch rules (null -> {}) atau rules
    // tersimpan ternormalisasi rowToTemplate.
    let merged_rules = match &fields.rules {
        Some(value) => value.clone().unwrap_or_else(|| json!({})),
        None => match template_rules(existing) {
            Some(r) => r,
            None => return TemplateDecision::Fallback,
        },
    };
    let merged_rules = crate::api::js_ordered(&merged_rules);
    if !crate::models_read::numbers_js_safe(&merged_rules, 0) {
        return TemplateDecision::Fallback;
    }
    let created_at = existing.get("createdAt").cloned().unwrap_or(Value::Null);
    TemplateDecision::Update {
        id: id.into(),
        name: merged_name.into(),
        rules_json: merged_rules.to_string(),
        updated_at: now.into(),
        status: 200,
        body: template_body(&json!(id), merged_name, merged_rules, &created_at, now),
    }
}

pub fn decide_delete(state: &TemplateState, segment_name: &str) -> TemplateDecision {
    let existing: Vec<&Value> = state
        .matches
        .iter()
        .filter(|r| r.get("name").and_then(Value::as_str) == Some(segment_name))
        .collect();
    if existing.is_empty() {
        return TemplateDecision::Respond(404, error_body("Templat tidak ditemukan"));
    }
    if existing.len() > 1 {
        return TemplateDecision::Fallback;
    }
    // Masih dipakai key: bug in-use JS (repo boolean vs
    // route res.ok) dijalankan Node apa adanya lewat
    // fallback — tidak dikodifikasi, tidak diperbaiki.
    if state.in_use_count > 0 {
        return TemplateDecision::Fallback;
    }
    let Some(id) = existing[0].get("id").and_then(Value::as_str) else {
        return TemplateDecision::Fallback;
    };
    TemplateDecision::Delete {
        id: id.into(),
        status: 200,
        body: json!({ "message": "Templat dihapus" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(rules: Value) -> Value {
        json!({"id": "t1", "name": "alpha", "rules": rules,
               "createdAt": "c", "updatedAt": "u"})
    }

    #[test]
    fn shaping_rules_rusak_skalar_array_falsy() {
        assert_eq!(
            template_row(&row(json!("{\"b\":1,\"2\":2}"))).unwrap()["rules"],
            json!({"2": 2, "b": 1})
        );
        for raw in ["rusak", "null", "0", "false", "\"\""] {
            assert_eq!(
                template_row(&row(json!(raw))).unwrap()["rules"],
                json!({}),
                "{raw}"
            );
        }
        assert_eq!(
            template_row(&row(json!("[1,2]"))).unwrap()["rules"],
            json!([1, 2])
        );
        assert_eq!(template_row(&row(json!("5"))).unwrap()["rules"], json!(5));
        assert_eq!(template_row(&row(json!(5))).unwrap()["rules"], json!(5));
        assert_eq!(template_row(&row(Value::Null)).unwrap()["rules"], json!({}));
        // Surrogate/overflow/deep/huge = fallback.
        assert!(template_row(&row(json!("{\"x\":\"\\ud800\"}"))).is_none());
        assert!(template_row(&row(json!("{\"x\":1e999}"))).is_none());
        assert!(template_row(&row(json!("{\"x\":9007199254740993}"))).is_none());
        let deep = "{\"a\":".repeat(101) + "1" + &"}".repeat(101);
        assert!(template_row(&row(json!(deep))).is_none());
        // Urutan kunci persis rowToTemplate.
        let shaped = template_row(&row(json!("{}"))).unwrap();
        let keys: Vec<&String> = shaped.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["id", "name", "rules", "createdAt", "updatedAt"]);
    }

    #[test]
    fn js_trim_himpunan_js_persis() {
        assert_eq!(js_trim("\u{feff}\u{00a0}alpha\u{2028}"), "alpha");
        assert_eq!(js_trim("\u{3000}alpha\u{2003}"), "alpha");
        // U+0085 bukan whitespace JS: tetap.
        assert_eq!(js_trim("\u{0085}alpha\u{0085}"), "\u{0085}alpha\u{0085}");
        assert_eq!(js_trim(" \t\r\n"), "");
    }

    #[test]
    fn validate_rules_semua_cabang() {
        assert_eq!(validate_rules(&Value::Null).unwrap(), None);
        assert_eq!(validate_rules(&json!({})).unwrap(), None);
        assert_eq!(
            validate_rules(&json!({"asing": 1, "quota": 5})).unwrap(),
            None
        );
        let v = validate_rules(&json!({
            "chaosMode": "slow", "allowCombos": [" b ", "a", "b"],
            "maxPower": 7.9, "allowTiers": ["light", "light"],
            "defaultTier": "heavy", "contextCompression": "trim",
            "allowModels": null
        }))
        .unwrap()
        .unwrap();
        assert_eq!(
            v.to_string(),
            r#"{"allowCombos":["b","a"],"allowTiers":["light"],"maxPower":7,"defaultTier":"heavy","contextCompression":"trim","chaosMode":"slow"}"#
        );
        for (input, msg) in [
            (json!("x"), "aturan routing harus berupa objek"),
            (json!([1]), "aturan routing harus berupa objek"),
            (
                json!({"allowCombos": "a"}),
                "allowCombos harus berupa daftar string",
            ),
            (
                json!({"allowModels": [" "]}),
                "allowModels harus berupa daftar string",
            ),
            (
                json!({"allowModels": [7]}),
                "allowModels harus berupa daftar string",
            ),
            (
                json!({"allowTiers": ["ultra"]}),
                "allowTiers hanya boleh berisi light/medium/heavy",
            ),
            (
                json!({"allowTiers": "light"}),
                "allowTiers hanya boleh berisi light/medium/heavy",
            ),
            (json!({"maxPower": 0.9}), "maxPower harus 1-10"),
            (json!({"maxPower": 11}), "maxPower harus 1-10"),
            (
                json!({"defaultTier": "ultra"}),
                "defaultTier harus light/medium/heavy",
            ),
            (
                json!({"contextCompression": "zip"}),
                "contextCompression harus off/lite/dedup/trim",
            ),
            (
                json!({"chaosMode": "boom"}),
                "chaosMode harus off/timeout/error-500/slow/garbage",
            ),
            // Error pertama menang urutan JS.
            (
                json!({"maxPower": 99, "allowCombos": "a"}),
                "allowCombos harus berupa daftar string",
            ),
        ] {
            match validate_rules(&input) {
                Err(RulesError::BadRequest(m)) => assert_eq!(m, msg, "{input}"),
                _ => panic!("harus 400 {msg} untuk {input}"),
            }
        }
        // Koersi Number JS tidak dicerminkan.
        for input in [
            json!({"maxPower": "5"}),
            json!({"maxPower": true}),
            json!({"maxPower": [5]}),
        ] {
            assert!(
                matches!(validate_rules(&input), Err(RulesError::Fallback)),
                "{input}"
            );
        }
        // Range dicek sebelum floor persis JS: 10.9 > 10
        // ditolak, bukan jadi 10.
        assert!(matches!(
            validate_rules(&json!({"maxPower": 10.9})),
            Err(RulesError::BadRequest(_))
        ));
        assert_eq!(
            validate_rules(&json!({"maxPower": 10.0})).unwrap().unwrap()["maxPower"],
            json!(10)
        );
    }

    #[test]
    fn body_shape_post_put_urutan_js() {
        assert!(matches!(post_shape(b"{rusak"), BodyOutcome::Malformed));
        assert!(matches!(
            post_shape(br#"{"name":"a","rules":{"maxPower":1e999}}"#),
            BodyOutcome::Fallback
        ));
        assert!(matches!(post_shape(b"null"), BodyOutcome::Malformed));
        assert!(matches!(post_shape(b"[1]"), BodyOutcome::BadRequest(_)));
        assert!(matches!(
            post_shape(br#"{"name":"  "}"#),
            BodyOutcome::BadRequest(_)
        ));
        assert!(matches!(
            post_shape(br#"{"name":7}"#),
            BodyOutcome::BadRequest(_)
        ));
        assert!(matches!(
            post_shape(br#"{"name":"a","asing":1}"#),
            BodyOutcome::Fallback
        ));
        // Name 400 mendahului rules fallback-shape.
        assert!(matches!(
            post_shape(br#"{"name":"","rules":{"maxPower":"5"}}"#),
            BodyOutcome::BadRequest(_)
        ));
        match post_shape(br#"{"name":" alpha "}"#) {
            BodyOutcome::Fields(f) => {
                assert_eq!(f.name, "alpha");
                assert_eq!(f.rules, None);
            }
            _ => panic!("fields"),
        }
        assert!(matches!(put_shape(b"null"), BodyOutcome::Malformed));
        match put_shape(b"[1]") {
            BodyOutcome::Fields(f) => assert!(f.name.is_none() && f.rules.is_none()),
            _ => panic!("patch kosong"),
        }
        match put_shape(br#"{"rules":null}"#) {
            BodyOutcome::Fields(f) => assert_eq!(f.rules, Some(None)),
            _ => panic!("rules null"),
        }
    }

    fn state(matches: Vec<Value>, in_use: i64) -> TemplateState {
        TemplateState {
            matches,
            in_use_count: in_use,
        }
    }

    #[test]
    fn decide_post_put_delete() {
        let fields = PostFields {
            name: "alpha".into(),
            rules: None,
        };
        assert!(matches!(
            decide_post(&state(vec![row(json!("{}"))], 0), &fields, "id2", "now"),
            TemplateDecision::Respond(409, _)
        ));
        match decide_post(&state(vec![], 0), &fields, "id2", "now") {
            TemplateDecision::Insert {
                rules_json,
                status,
                body,
                ..
            } => {
                assert_eq!((rules_json.as_str(), status), ("{}", 201));
                assert_eq!(body["template"]["rules"], json!({}));
            }
            _ => panic!("insert"),
        }
        // PUT 404 mendahului body rusak.
        assert!(matches!(
            decide_put(&state(vec![], 0), "alpha", &BodyOutcome::Malformed, "now"),
            TemplateDecision::Respond(404, _)
        ));
        // Patch kosong: rules tersimpan ternormalisasi.
        let empty = BodyOutcome::Fields(PutFields {
            name: None,
            rules: None,
        });
        match decide_put(
            &state(vec![row(json!("{\"b\":1,\"2\":2}"))], 0),
            "alpha",
            &empty,
            "now2",
        ) {
            TemplateDecision::Update {
                rules_json, body, ..
            } => {
                assert_eq!(rules_json, r#"{"2":2,"b":1}"#);
                assert_eq!(body["template"]["updatedAt"], json!("now2"));
                assert_eq!(body["template"]["createdAt"], json!("c"));
            }
            _ => panic!("update"),
        }
        // Rename duplikat 409; rename sendiri 200.
        let mut other = row(json!("{}"));
        other["id"] = json!("t2");
        other["name"] = json!("beta");
        let rename = BodyOutcome::Fields(PutFields {
            name: Some("beta".into()),
            rules: None,
        });
        assert!(matches!(
            decide_put(
                &state(vec![row(json!("{}")), other], 0),
                "alpha",
                &rename,
                "now"
            ),
            TemplateDecision::Respond(409, _)
        ));
        // DELETE in-use = fallback (bug JS via Node).
        assert!(matches!(
            decide_delete(&state(vec![row(json!("{}"))], 2), "alpha"),
            TemplateDecision::Fallback
        ));
        assert!(matches!(
            decide_delete(&state(vec![row(json!("{}"))], 0), "alpha"),
            TemplateDecision::Delete { status: 200, .. }
        ));
        assert!(matches!(
            decide_delete(&state(vec![], 0), "alpha"),
            TemplateDecision::Respond(404, _)
        ));
    }
}
