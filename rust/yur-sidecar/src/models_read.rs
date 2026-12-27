//! Batch API Rust #9
//! (docs/rust-models-custom-availability-spec.md): fungsi
//! murni GET /api/models/custom + GET
//! /api/models/availability, cermin route + aliasRepo +
//! connectionsRepo JS. Batch #20
//! (docs/rust-models-test-spec.md): GET
//! /api/models/test read-only (POST ping tetap Node).
//! I/O (auth, DB, fallback) di main.rs; dekripsi
//! envelope reuse batch #3. Tanpa invalidasi:
//! route/repo JS tanpa audit/cache, konsumen membaca
//! DB segar. Mutasi route-route ini tetap Node utuh.

use serde_json::{json, Map, Value};

pub const CUSTOM_SCOPE: &str = "customModels";
pub const TEST_RESULTS_SCOPE: &str = "modelTestResults";
const MODEL_LOCK_PREFIX: &str = "modelLock_";
/// Batas nesting JSON subset (serde berhenti di 128,
/// JSON.parse JS jauh lebih dalam): lebih = fallback.
pub(crate) const MAX_JSON_DEPTH: usize = 100;
/// 2^53-1: integer JSON di atas ini dibulatkan f64 JS.
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Kedalaman nesting kurung di luar string (perkiraan
/// aman: string tak tertutup membuat parse gagal di
/// kedua sisi, dan parse gagal di sini = fallback).
pub(crate) fn json_depth(s: &str) -> usize {
    let (mut depth, mut max, mut in_str, mut escaped) = (0usize, 0usize, false, false);
    for c in s.chars() {
        if in_str {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '{' | '[' => {
                depth += 1;
                max = max.max(depth);
            }
            '}' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    max
}

/// Angka JSON yang keluar persis sama sesudah
/// JSON.parse+stringify JS: integer aman, float finite
/// bukan -0 (JS mencetak -0 sebagai 0). Rekursif.
pub(crate) fn numbers_js_safe(v: &Value, depth: usize) -> bool {
    if depth > MAX_JSON_DEPTH {
        return false;
    }
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.unsigned_abs() <= MAX_SAFE_INTEGER
            } else if let Some(u) = n.as_u64() {
                u <= MAX_SAFE_INTEGER
            } else {
                match n.as_f64() {
                    // -0.0 == 0.0 tapi sign bit membedakan;
                    // JS stringify(-0) === "0".
                    Some(f) => f.is_finite() && !(f == 0.0 && f.is_sign_negative()),
                    None => false,
                }
            }
        }
        Value::Array(items) => items.iter().all(|i| numbers_js_safe(i, depth + 1)),
        Value::Object(map) => map.values().all(|i| numbers_js_safe(i, depth + 1)),
        _ => true,
    }
}

/// GET custom: Object.values(kv customModels) persis
/// JS — kunci integer-like menaik duluan, sisanya
/// urutan key DB; isi objek urutan JSON.stringify.
/// Value bukan objek JSON / kunci __proto__ / angka
/// tak aman = None = fallback Node.
pub fn custom_response(rows: &[(String, String)]) -> Option<Value> {
    let mut indexed: Vec<(u32, Value)> = Vec::new();
    let mut rest: Vec<Value> = Vec::new();
    for (key, raw) in rows {
        // out["__proto__"] = {...} mengubah prototype,
        // tidak pernah muncul di Object.values JS.
        if key == "__proto__" || json_depth(raw) > MAX_JSON_DEPTH {
            return None;
        }
        let value: Value = serde_json::from_str(raw).ok()?;
        if !value.is_object() || !numbers_js_safe(&value, 0) {
            return None;
        }
        let value = crate::api::js_ordered(&value);
        match crate::models_mut::array_index(key) {
            Some(n) => indexed.push((n, value)),
            None => rest.push(value),
        }
    }
    indexed.sort_by_key(|(n, _)| *n);
    let models: Vec<Value> = indexed.into_iter().map(|(_, v)| v).chain(rest).collect();
    Some(json!({ "models": models }))
}

/// Angka JSON overflow (1e999, 9e308, digit raksasa) yang
/// JSON.parse JS terima sebagai Infinity tapi serde
/// tolak. Hanya literal angka di luar string JSON:
/// teks di dalam string (mis. ciphertext base64, API key,
/// URL) tidak pernah menjadi angka JS, jadi tidak boleh
/// memicu fallback.
pub(crate) fn has_overflow_exponent(s: &str) -> bool {
    let b = s.as_bytes();
    let mut in_str = false;
    let mut escaped = false;
    let mut i = 0usize;
    while i < b.len() {
        let c = b[i];
        if in_str {
            if escaped {
                escaped = false;
            } else if c == b'\\' {
                escaped = true;
            } else if c == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == b'"' {
            in_str = true;
            i += 1;
            continue;
        }
        if c == b'-' || c.is_ascii_digit() {
            let start = i;
            if c == b'-' {
                i += 1;
            }
            let int_start = i;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            if i == int_start {
                continue;
            }
            if i < b.len() && b[i] == b'.' {
                i += 1;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
            }
            if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
                i += 1;
                if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
                    i += 1;
                }
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
            }
            if s[start..i].parse::<f64>().is_ok_and(f64::is_infinite) {
                return true;
            }
            continue;
        }
        i += 1;
    }
    false
}

/// Kolom teks-atau-null; tipe lain tidak dicerminkan.
fn text_col(row: &Value, key: &str) -> Option<Value> {
    match row.get(key) {
        None | Some(Value::Null) => Some(Value::Null),
        Some(Value::String(s)) => Some(Value::String(s.clone())),
        Some(_) => None,
    }
}

/// lastError || null route JS, hanya saat entri keluar:
/// falsy -> null, string verbatim, truthy bukan string
/// = None = fallback.
fn last_error(extra: &Map<String, Value>) -> Option<Value> {
    match extra.get("lastError") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Some(Value::Null),
        Some(Value::String(s)) if s.is_empty() => Some(Value::Null),
        Some(Value::String(s)) => Some(Value::String(s.clone())),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(Value::Null),
        Some(_) => None,
    }
}

/// Entri availability urutan kunci persis route JS;
/// `until` None = entri unavailable tanpa kunci until.
fn entry(
    provider: &Value,
    model: &str,
    status: &str,
    until: Option<&str>,
    connection_id: &Value,
    connection_name: &Value,
    last_error: Value,
) -> Value {
    let mut map = Map::new();
    map.insert("provider".into(), provider.clone());
    map.insert("model".into(), json!(model));
    map.insert("status".into(), json!(status));
    if let Some(until) = until {
        map.insert("until".into(), json!(until));
    }
    map.insert("connectionId".into(), connection_id.clone());
    map.insert("connectionName".into(), connection_name.clone());
    map.insert("lastError".into(), last_error);
    Value::Object(map)
}

/// GET availability: lock cooldown aktif + unavailable
/// per koneksi, sort stabil (priority || 999) persis
/// getProviderConnections JS. Secret hasil dekripsi
/// tidak pernah masuk respons: yang dibaca hanya
/// modelLock_*/testStatus/lastError dari extra.
/// Bentuk di luar subset = None = fallback Node.
pub fn availability_response(
    rows: &[Value],
    source: &yur_db::conn_crypto::MasterSecretSource,
    now_ms: i64,
) -> Option<Value> {
    use yur_db::conn_crypto::{decrypt_connection_data, DecryptOutcome};
    // Sort stabil priority persis providers_response.
    let mut keyed: Vec<(f64, &Value)> = Vec::with_capacity(rows.len());
    for row in rows {
        let key = match row.get("priority") {
            None | Some(Value::Null) => 999.0,
            Some(Value::Number(n)) => match n.as_f64() {
                Some(0.0) => 999.0,
                Some(v) if v.is_finite() => v,
                _ => return None,
            },
            Some(_) => return None,
        };
        keyed.push((key, row));
    }
    keyed.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut models: Vec<Value> = Vec::new();
    for (_, row) in keyed {
        let id = text_col(row, "id")?;
        let provider = text_col(row, "provider")?;
        let name = text_col(row, "name")?;
        let email = text_col(row, "email")?;
        // name || email || id (kolom menimpa extra).
        let connection_name = [&name, &email, &id]
            .into_iter()
            .find(|v| matches!(v, Value::String(s) if !s.is_empty()))
            .cloned()
            .unwrap_or_else(|| id.clone());
        // parseJson(row.data, {}): null/rusak -> {}, teks
        // JSON objek diproses; bukan objek (array/skalar)
        // spread-nya tidak punya modelLock_*/testStatus,
        // jadi tidak ada entri — dicerminkan, bukan
        // fallback total gara-gara satu baris rusak.
        // Parse gagal yang di JS sebenarnya sah (escape
        // surrogate, nesting dalam, angka overflow
        // Infinity) tetap fallback.
        let data = match row.get("data") {
            None | Some(Value::Null) => json!({}),
            Some(Value::String(s)) => {
                if json_depth(s) > MAX_JSON_DEPTH {
                    return None;
                }
                match serde_json::from_str::<Value>(s) {
                    Ok(parsed) if parsed.is_object() => parsed,
                    Ok(_) => continue,
                    Err(_) => {
                        if crate::combos_mut::has_surrogate_escape(s.as_bytes())
                            || has_overflow_exponent(s)
                        {
                            return None;
                        }
                        json!({})
                    }
                }
            }
            // Kolom bukan teks (skema rakitan): parseJson
            // mengembalikan nilai itu sendiri, spread
            // skalar tidak punya lock/status.
            Some(Value::Number(_)) | Some(Value::Bool(_)) => continue,
            Some(_) => return None,
        };
        let extra =
            match decrypt_connection_data(&data, &yur_db::js_id_string(row.get("id")), source) {
                DecryptOutcome::Done { data, .. } => data,
                DecryptOutcome::Fallback => return None,
            };
        let extra = extra.as_object()?;
        // Lock aktif urutan kunci extra persis
        // Object.entries JS (kunci integer-like bukan
        // lock, urutan relatif lock tidak berubah).
        let mut active: Vec<(String, String)> = Vec::new();
        for (key, value) in extra {
            let Some(model) = key.strip_prefix(MODEL_LOCK_PREFIX) else {
                continue;
            };
            // Filter JS: nilai falsy dilewati apa pun tipenya.
            let until = match value {
                Value::Null | Value::Bool(false) => continue,
                Value::String(s) if s.is_empty() => continue,
                Value::Number(n) if n.as_f64() == Some(0.0) => continue,
                Value::String(s) => s,
                // Truthy bukan string: new Date(value) JS
                // tidak dicerminkan.
                _ => return None,
            };
            let epoch_ms = crate::usage::parse_iso_ms(until)?;
            if epoch_ms > now_ms {
                let model = if model.is_empty() { "__all" } else { model };
                active.push((model.to_string(), until.clone()));
            }
        }
        if active.is_empty() {
            if extra.get("testStatus") == Some(&json!("unavailable")) {
                models.push(entry(
                    &provider,
                    "__all",
                    "unavailable",
                    None,
                    &id,
                    &connection_name,
                    last_error(extra)?,
                ));
            }
        } else {
            for (model, until) in &active {
                models.push(entry(
                    &provider,
                    model,
                    "cooldown",
                    Some(until),
                    &id,
                    &connection_name,
                    last_error(extra)?,
                ));
            }
        }
    }
    let count = models.len();
    let mut out = Map::new();
    out.insert("models".into(), Value::Array(models));
    out.insert("unavailableCount".into(), json!(count));
    Some(Value::Object(out))
}

/// Batas subset batch #20 (spec): kunci/alias satuan
/// UTF-16 JS, value byte teks kv.
const MAX_TEST_TEXT_UTF16: usize = 4000;
const MAX_TEST_VALUE_BYTES: usize = 65_536;

/// GET /api/models/test: cermin getModelTestResults JS
/// (getAll kv urutan query + parseJson per baris +
/// filter prefix `alias + "/"`). Alias absen/kosong =
/// semua. Bentuk di luar subset spec = None = fallback
/// Node. Baris luar prefix hanya ikut memeriksa
/// `__proto__`/duplikat (mengubah objek `all` JS
/// sebelum filter); isi anehnya tidak mengubah hasil
/// filter persis JS.
pub fn test_results_response(
    rows: &[(String, String)],
    provider_alias: Option<&str>,
) -> Option<Value> {
    let alias = provider_alias.filter(|a| !a.is_empty());
    if alias.is_some_and(|a| a.encode_utf16().count() > MAX_TEST_TEXT_UTF16) {
        return None;
    }
    let prefix = alias.map(|a| format!("{a}/"));
    let mut seen = std::collections::HashSet::with_capacity(rows.len());
    let mut pairs: Vec<(String, Value)> = Vec::new();
    for (key, raw) in rows {
        // out["__proto__"] = record mengubah prototipe
        // objek all JS; duplikat melanggar PK kanonis.
        if key == "__proto__" || !seen.insert(key.as_str()) {
            return None;
        }
        if let Some(prefix) = &prefix {
            if !key.starts_with(prefix.as_str()) {
                continue;
            }
        }
        if key.encode_utf16().count() > MAX_TEST_TEXT_UTF16
            || raw.len() > MAX_TEST_VALUE_BYTES
            || json_depth(raw) > MAX_JSON_DEPTH
            || has_overflow_exponent(raw)
            || crate::combos_mut::has_surrogate_escape(raw.as_bytes())
        {
            return None;
        }
        // parseJson JS: teks invalid -> null (bukan
        // fallback), kecuali bentuk yang JSON.parse
        // terima tapi serde tolak (overflow/deep/
        // surrogate, sudah disaring di atas).
        let value = match serde_json::from_str::<Value>(raw) {
            Ok(v) if numbers_js_safe(&v, 0) => crate::api::js_ordered(&v),
            Ok(_) => return None,
            Err(_) => Value::Null,
        };
        pairs.push((key.clone(), value));
    }
    Some(json!({ "results": crate::models_mut::js_ordered_object(pairs) }))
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

    fn no_master() -> yur_db::conn_crypto::MasterSecretSource {
        yur_db::conn_crypto::MasterSecretSource {
            env_secret: None,
            data_dir: None,
        }
    }

    fn conn(id: &str, priority: Value, data: &str) -> Value {
        json!({
            "id": id, "provider": "openai", "name": null,
            "email": null, "priority": priority, "data": data,
        })
    }

    #[test]
    fn custom_urutan_values_dan_isi_js() {
        // Key DB BINARY: "10" < "2" < "a|m|llm" < "b|m|llm".
        // Object.values JS: integer-like 2,10 dulu.
        let r = rows(&[
            ("10", r#"{"id":"sepuluh"}"#),
            ("2", r#"{"id":"dua"}"#),
            ("a|m|llm", r#"{"b":1,"2":2,"a":3,"1":4,"b":5}"#),
            ("b|m|llm", r#"{"id":"b","caps":{"vision":true},"n":1.0}"#),
        ]);
        let v = custom_response(&r).unwrap();
        assert_eq!(
            v.to_string(),
            r#"{"models":[{"id":"dua"},{"id":"sepuluh"},{"1":4,"2":2,"b":5,"a":3},{"id":"b","caps":{"vision":true},"n":1.0}]}"#
        );
        assert_eq!(custom_response(&[]).unwrap(), json!({"models": []}));
        // __proto__ di dalam value = own property JSON.parse.
        let v =
            custom_response(&rows(&[("a|m|llm", r#"{"__proto__":{"x":1},"id":"a"}"#)])).unwrap();
        assert_eq!(
            v.to_string(),
            r#"{"models":[{"__proto__":{"x":1},"id":"a"}]}"#
        );
    }

    #[test]
    fn custom_bentuk_aneh_fallback() {
        for (key, raw) in [
            ("__proto__", r#"{"id":"p"}"#),
            ("a|m|llm", "bukan-json"),
            ("a|m|llm", r#""string""#),
            ("a|m|llm", "[1,2]"),
            ("a|m|llm", "null"),
            ("a|m|llm", "123"),
            ("a|m|llm", r#"{"n":9007199254740993}"#),
            ("a|m|llm", r#"{"n":-0.0}"#),
            ("a|m|llm", r#"{"n":1e999}"#),
            ("a|m|llm", "{\"id\":\"\\ud800\"}"),
        ] {
            assert!(
                custom_response(&rows(&[(key, raw)])).is_none(),
                "{key} {raw}"
            );
        }
        let deep = format!("{{\"a\":{}1{}}}", "[".repeat(101), "]".repeat(101));
        assert!(custom_response(&rows(&[("a|m|llm", &deep)])).is_none());
    }

    #[test]
    fn availability_lock_unavailable_sort_nama() {
        let now = crate::usage::parse_iso_ms("2026-12-18T00:00:00.000Z").unwrap();
        let rows = vec![
            // priority null -> 999, unavailable tanpa lock aktif
            // (lock kedaluwarsa + falsy dilewati).
            conn(
                "c-null",
                Value::Null,
                r#"{"testStatus":"unavailable","lastError":"habis","modelLock_lama":"2026-01-01T00:00:00.000Z","modelLock_kosong":"","modelLock_nol":0}"#,
            ),
            // priority 0 -> 999 juga, stabil sesudah c-null;
            // lock aktif termasuk kunci polos -> __all.
            conn(
                "c-nol",
                json!(0),
                r#"{"modelLock_":"2027-01-01T00:00:00.000Z","modelLock_gpt-x":"2027-06-01T12:00:00+07:00"}"#,
            ),
            // priority 1 duluan walau baris terakhir.
            {
                let mut c = conn(
                    "c-satu",
                    json!(1),
                    r#"{"testStatus":"active","lastError":"","modelLock_m":"2027-01-01"}"#,
                );
                c["name"] = json!("");
                c["email"] = json!("satu@example.com");
                c
            },
            // Tanpa lock + testStatus bukan unavailable: kosong.
            conn("c-sehat", json!(2), r#"{"testStatus":"active"}"#),
            // Priority negatif truthy: sort paling depan.
            conn(
                "c-neg",
                json!(-5),
                r#"{"modelLock_neg":"2027-01-01T00:00:00.000Z"}"#,
            ),
        ];
        let v = availability_response(&rows, &no_master(), now).unwrap();
        assert_eq!(
            v.to_string(),
            concat!(
                r#"{"models":["#,
                r#"{"provider":"openai","model":"neg","status":"cooldown","until":"2027-01-01T00:00:00.000Z","connectionId":"c-neg","connectionName":"c-neg","lastError":null},"#,
                r#"{"provider":"openai","model":"m","status":"cooldown","until":"2027-01-01","connectionId":"c-satu","connectionName":"satu@example.com","lastError":null},"#,
                r#"{"provider":"openai","model":"__all","status":"unavailable","connectionId":"c-null","connectionName":"c-null","lastError":"habis"},"#,
                r#"{"provider":"openai","model":"__all","status":"cooldown","until":"2027-01-01T00:00:00.000Z","connectionId":"c-nol","connectionName":"c-nol","lastError":null},"#,
                r#"{"provider":"openai","model":"gpt-x","status":"cooldown","until":"2027-06-01T12:00:00+07:00","connectionId":"c-nol","connectionName":"c-nol","lastError":null}"#,
                r#"],"unavailableCount":5}"#
            )
        );
        assert_eq!(
            availability_response(&[], &no_master(), now).unwrap(),
            json!({"models": [], "unavailableCount": 0})
        );
    }

    #[test]
    fn availability_bentuk_aneh_fallback() {
        let now = crate::usage::parse_iso_ms("2026-12-18T00:00:00.000Z").unwrap();
        let cases: Vec<Value> = vec![
            conn("c", json!(1), r#"{"modelLock_m":123}"#),
            conn("c", json!(1), r#"{"modelLock_m":true}"#),
            conn("c", json!(1), r#"{"modelLock_m":{}}"#),
            conn("c", json!(1), r#"{"modelLock_m":"besok"}"#),
            conn("c", json!(1), r#"{"modelLock_m":"2027-01-01T00:00:00"}"#),
            conn("c", json!(1), r#"{"modelLock_m":"2027-02-30T00:00:00Z"}"#),
            conn("c", json!("1"), "{}"),
            conn("c", json!(1), "{\"modelLock_m\":\"\\ud800\"}"),
            conn("c", json!(1), r#"{"modelLock_m":1e999}"#),
            conn(
                "c",
                json!(1),
                r#"{"testStatus":"unavailable","lastError":123}"#,
            ),
            {
                let mut c = conn("c", json!(1), "{}");
                c["name"] = json!(123);
                c
            },
        ];
        for row in cases {
            assert!(
                availability_response(std::slice::from_ref(&row), &no_master(), now).is_none(),
                "{row}"
            );
        }
        // lastError aneh tapi tidak ada entri keluar: tetap Rust.
        let ok = conn("c", json!(1), r#"{"testStatus":"active","lastError":123}"#);
        assert!(availability_response(&[ok], &no_master(), now).is_some());
        // Data rusak/array/skalar: tidak ada entri,
        // persis parseJson+spread JS (bukan fallback).
        for data in ["bukan-json", "[1,2]", r#""string""#, "123", "true"] {
            assert_eq!(
                availability_response(&[conn("c", json!(1), data)], &no_master(), now).unwrap(),
                json!({"models": [], "unavailableCount": 0}),
                "{data}"
            );
        }
        // data null -> {} persis parseJson.
        let mut null_data = conn("c", json!(1), "{}");
        null_data["data"] = Value::Null;
        assert_eq!(
            availability_response(&[null_data], &no_master(), now).unwrap(),
            json!({"models": [], "unavailableCount": 0})
        );
    }

    #[test]
    fn test_results_semua_filter_dan_urutan_js() {
        // Urutan query sisip; kunci integer-like menaik
        // duluan di objek all JS, sisanya urutan sisip.
        let r = rows(&[
            (
                "ag/model-b",
                r#"{"ok":true,"inconclusive":false,"status":200,"latencyMs":12.5,"error":null,"testedAt":"2026-12-18T00:00:00.000Z"}"#,
            ),
            ("10", r#"{"ok":false}"#),
            ("agx/model-a", r#"{"ok":true}"#),
            ("2", "bukan-json"),
            ("ag/model-a", r#"{"ok":false,"error":"gagal"}"#),
            ("tanpa-slash", r#""teks""#),
        ]);
        let all = test_results_response(&r, None).unwrap();
        assert_eq!(
            all.to_string(),
            concat!(
                r#"{"results":{"2":null,"10":{"ok":false},"#,
                r#""ag/model-b":{"ok":true,"inconclusive":false,"status":200,"latencyMs":12.5,"error":null,"testedAt":"2026-12-18T00:00:00.000Z"},"#,
                r#""agx/model-a":{"ok":true},"ag/model-a":{"ok":false,"error":"gagal"},"#,
                r#""tanpa-slash":"teks"}}"#
            )
        );
        // Alias kosong = semua (providerAlias || null JS);
        // alias ag hanya prefix ag/, bukan agx/.
        assert_eq!(test_results_response(&r, Some("")).unwrap(), all);
        assert_eq!(
            test_results_response(&r, Some("ag")).unwrap().to_string(),
            concat!(
                r#"{"results":{"ag/model-b":{"ok":true,"inconclusive":false,"status":200,"latencyMs":12.5,"error":null,"testedAt":"2026-12-18T00:00:00.000Z"},"#,
                r#""ag/model-a":{"ok":false,"error":"gagal"}}}"#
            )
        );
        assert_eq!(
            test_results_response(&r, Some("tidak-ada")).unwrap(),
            json!({"results": {}})
        );
        assert_eq!(
            test_results_response(&[], None).unwrap(),
            json!({"results": {}})
        );
        // Value bukan objek + duplikat kunci JSON +
        // __proto__ bersarang dicerminkan persis JS.
        let r = rows(&[
            ("ag/a", "[1,2]"),
            ("ag/b", "123"),
            ("ag/c", "true"),
            ("ag/d", "null"),
            ("ag/e", r#"{"b":1,"2":2,"b":5,"__proto__":{"x":1}}"#),
        ]);
        assert_eq!(
            test_results_response(&r, Some("ag")).unwrap().to_string(),
            r#"{"results":{"ag/a":[1,2],"ag/b":123,"ag/c":true,"ag/d":null,"ag/e":{"2":2,"b":5,"__proto__":{"x":1}}}}"#
        );
    }

    #[test]
    fn test_results_bentuk_aneh_fallback_dan_luar_prefix() {
        // Di dalam filter: fallback.
        for raw in [
            r#"{"n":9007199254740993}"#,
            r#"{"n":-0.0}"#,
            r#"{"n":1e999}"#,
            "{\"error\":\"\\ud800\"}",
            "{\"error\":\"\\ud83d\\ude00\"}",
        ] {
            assert!(
                test_results_response(&rows(&[("ag/m", raw)]), Some("ag")).is_none(),
                "{raw}"
            );
        }
        let deep = format!("{{\"a\":{}1{}}}", "[".repeat(101), "]".repeat(101));
        assert!(test_results_response(&rows(&[("ag/m", &deep)]), Some("ag")).is_none());
        let huge = format!("\"{}\"", "x".repeat(65_537));
        assert!(test_results_response(&rows(&[("ag/m", &huge)]), Some("ag")).is_none());
        // __proto__/duplikat mengubah objek all sebelum
        // filter: fallback walau di luar prefix.
        assert!(test_results_response(
            &rows(&[("__proto__", r#"{"ok":true}"#), ("ag/m", r#"{"ok":true}"#)]),
            Some("ag")
        )
        .is_none());
        assert!(test_results_response(
            &rows(&[("zz/m", r#"{"ok":true}"#), ("zz/m", r#"{"ok":false}"#)]),
            Some("ag")
        )
        .is_none());
        // Isi aneh di luar prefix tidak mengubah hasil
        // filter JS: tetap Rust.
        let r = rows(&[("zz/m", r#"{"n":1e999}"#), ("ag/m", r#"{"ok":true}"#)]);
        assert_eq!(
            test_results_response(&r, Some("ag")).unwrap(),
            json!({"results": {"ag/m": {"ok": true}}})
        );
        // Alias raksasa fallback.
        assert!(test_results_response(&r, Some(&"a".repeat(4001))).is_none());
    }

    #[test]
    fn overflow_exponent_abaikan_isi_string_json() {
        // Teks di dalam string (ciphertext base64, API key,
        // URL) bukan literal angka: tidak boleh memicu fallback.
        assert!(!has_overflow_exponent(
            r#"{"iv":"abc1e309xyz","cipher":"1e999999999999999999999"}"#
        ));
        assert!(!has_overflow_exponent(
            r#"{"s":"a\"9e309","t":"x\\\"1e400"}"#
        ));
        assert!(!has_overflow_exponent(
            r#"{"s":"é1e309日本語","t":"\u0022 1e309"}"#
        ));
        assert!(!has_overflow_exponent(&format!(
            r#"{{"cipher":"{}"}}"#,
            "9".repeat(321)
        )));
        // String tak tertutup tidak bocor ke pemindaian angka.
        assert!(!has_overflow_exponent(r#"{"s":"1e309"#));
        // Literal angka di luar string tetap terdeteksi,
        // termasuk 9e308 yang juga overflow f64 tanpa exp >= 309.
        assert!(has_overflow_exponent(r#"{"x":1e309}"#));
        assert!(has_overflow_exponent(r#"{"x":1E+309}"#));
        assert!(has_overflow_exponent(r#"{"x":9e308}"#));
        assert!(has_overflow_exponent(r#"{"x":-9e308}"#));
        assert!(!has_overflow_exponent(r#"{"x":1e308}"#));
        assert!(!has_overflow_exponent(r#"{"x":0e309}"#));
        assert!(has_overflow_exponent(r#"{"arr":[1e999]}"#));
        assert!(has_overflow_exponent(&format!(
            r#"{{"x":{}}}"#,
            "9".repeat(310)
        )));
        assert!(has_overflow_exponent(&format!(
            r#"{{"x":{}}}"#,
            "9".repeat(321)
        )));
        // String yang ditutup lalu literal overflow tetap terdeteksi;
        // backslash escape sebelum kutip penutup tidak menelan literal.
        assert!(has_overflow_exponent(r#"{"s":"1e309","x":1e309}"#));
        assert!(has_overflow_exponent(r#"{"s":"x\\","x":9e308}"#));
    }
}
