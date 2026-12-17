//! Semantik JS minimal di atas serde_json::Value: truthiness, koersi string
//! template literal, akses properti, spread/delete dengan urutan kunci
//! persis object JS (insert kunci lama mempertahankan posisi).

use serde_json::{Map, Value};

pub type Obj = Map<String, Value>;

pub fn is_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// String(v) / `${v}` untuk nilai JSON; None = undefined.
pub fn js_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => js_number(n.as_f64().unwrap_or(0.0)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|e| match e {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

/// Format number JS: integer tanpa desimal, selain itu representasi terpendek.
pub fn js_number(f: f64) -> String {
    if f.is_nan() {
        return "NaN".to_string();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    if f == f.trunc() && f.abs() < 1e21 {
        return format!("{}", f as i64);
    }
    let s = format!("{f}");
    s
}

pub fn get<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|x| x.as_object()).and_then(|o| o.get(key))
}

pub fn get_str<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    get(v, key).and_then(|x| x.as_str())
}

pub fn as_obj_mut(v: &mut Value) -> Option<&mut Obj> {
    v.as_object_mut()
}

/// obj[key] = value (posisi kunci lama dipertahankan, seperti JS).
pub fn set(obj: &mut Obj, key: &str, value: Value) {
    obj.insert(key.to_string(), value);
}

/// delete obj[key]
pub fn delete(obj: &mut Obj, key: &str) {
    obj.shift_remove(key);
}

/// {...target, ...source}
pub fn spread_into(target: &mut Obj, source: &Obj) {
    for (k, v) in source {
        target.insert(k.clone(), v.clone());
    }
}

pub fn obj_of(pairs: Vec<(&str, Value)>) -> Value {
    let mut o = Obj::new();
    for (k, v) in pairs {
        o.insert(k.to_string(), v);
    }
    Value::Object(o)
}

/// Regex sederhana tanpa crate: cek prefix/suffix/substring case-insensitive.
pub fn contains_ci(haystack: &str, needle: &str) -> bool {
    haystack
        .to_ascii_lowercase()
        .contains(&needle.to_ascii_lowercase())
}

pub fn starts_with_ci(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix)
}
