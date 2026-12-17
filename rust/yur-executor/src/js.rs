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

/// String(number) ECMAScript persis: representasi desimal terpendek,
/// notasi tetap untuk 1e-6 <= |x| < 1e21, eksponensial di luar itu
/// (`1e+21`, `1e-7`), -0 menjadi "0".
pub fn js_number(f: f64) -> String {
    if f.is_nan() {
        return "NaN".to_string();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    if f == 0.0 {
        return "0".to_string();
    }
    let sign = if f < 0.0 { "-" } else { "" };
    // Rust {:e} memberi digit terpendek yang round-trip, sama seperti V8.
    let sci = format!("{:e}", f.abs());
    let (mantissa, exp) = sci.split_once('e').unwrap();
    let exp: i32 = exp.parse().unwrap();
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp + 1; // posisi titik desimal relatif awal digit
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let mant = if k == 1 {
            digits.clone()
        } else {
            format!("{}.{}", &digits[..1], &digits[1..])
        };
        let e = n - 1;
        format!("{mant}e{}{e}", if e >= 0 { "+" } else { "" })
    };
    format!("{sign}{body}")
}

/// Number(v) untuk nilai JSON (koersi relasional JS `v > cap`).
pub fn js_to_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN, // Number(undefined)
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => js_parse_number(s),
        Some(Value::Array(_)) => js_parse_number(&js_string(v)),
        Some(Value::Object(_)) => f64::NAN,
    }
}

fn js_parse_number(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0b", 2),
        ("0B", 2),
        ("0o", 8),
        ("0O", 8),
    ] {
        if let Some(rest) = t.strip_prefix(prefix) {
            return i64::from_str_radix(rest, radix)
                .map(|n| n as f64)
                .unwrap_or(f64::NAN);
        }
    }
    // Rust parse menerima "inf"/"NaN" yang JS tolak; saring bentuk desimal.
    let valid = {
        let b = t.as_bytes();
        let mut i = 0;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let mut digits = false;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
            digits = true;
        }
        if i < b.len() && b[i] == b'.' {
            i += 1;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
                digits = true;
            }
        }
        if !digits {
            false
        } else {
            if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
                i += 1;
                if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
                    i += 1;
                }
                let exp_start = i;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
                if i == exp_start {
                    return f64::NAN;
                }
            }
            i == b.len()
        }
    };
    if valid {
        t.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// Himpunan whitespace String.prototype.trim ECMAScript (termasuk
/// U+FEFF dan U+00A0 yang trim Rust lewatkan/beda).
fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// {...v}: objek apa adanya, array/string jadi kunci indeks,
/// number/bool/null/undefined jadi objek kosong.
pub fn spread_value(v: Option<&Value>) -> Obj {
    let mut out = Obj::new();
    match v {
        Some(Value::Object(o)) => out.clone_from(o),
        Some(Value::Array(a)) => {
            for (i, item) in a.iter().enumerate() {
                out.insert(i.to_string(), item.clone());
            }
        }
        Some(Value::String(s)) => {
            for (i, c) in s.chars().enumerate() {
                out.insert(i.to_string(), Value::String(c.to_string()));
            }
        }
        _ => {}
    }
    out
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
    // Prefix selalu ASCII di pemanggil; jangan slice di tengah char
    // non-ASCII (panic). Byte-wise cukup: byte non-ASCII tidak pernah
    // sama dengan byte ASCII prefix.
    s.len() >= prefix.len() && s.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

/// JSON.stringify(v, null, 2) persis: kunci integer-like naik dulu,
/// angka String(number), escape string gaya JS (\\b \\f, unicode apa adanya).
pub fn js_stringify_pretty(v: &Value) -> String {
    fn esc(s: &str, out: &mut String) {
        out.push('"');
        for c in s.chars() {
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                '\u{8}' => out.push_str("\\b"),
                '\u{c}' => out.push_str("\\f"),
                '\n' => out.push_str("\\n"),
                '\r' => out.push_str("\\r"),
                '\t' => out.push_str("\\t"),
                c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                c => out.push(c),
            }
        }
        out.push('"');
    }
    fn is_index_key(k: &str) -> Option<u32> {
        if k.is_empty() || (k.len() > 1 && k.starts_with('0')) {
            return None;
        }
        k.parse::<u32>()
            .ok()
            .filter(|n| *n < u32::MAX && k.bytes().all(|b| b.is_ascii_digit()))
    }
    fn write(v: &Value, depth: usize, out: &mut String) {
        let pad = "  ".repeat(depth);
        let pad_in = "  ".repeat(depth + 1);
        match v {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(&b.to_string()),
            Value::Number(n) => out.push_str(&js_number(n.as_f64().unwrap_or(0.0))),
            Value::String(s) => esc(s, out),
            Value::Array(a) => {
                if a.is_empty() {
                    out.push_str("[]");
                    return;
                }
                out.push_str("[\n");
                for (i, item) in a.iter().enumerate() {
                    out.push_str(&pad_in);
                    write(item, depth + 1, out);
                    if i + 1 < a.len() {
                        out.push(',');
                    }
                    out.push('\n');
                }
                out.push_str(&pad);
                out.push(']');
            }
            Value::Object(o) => {
                if o.is_empty() {
                    out.push_str("{}");
                    return;
                }
                let mut entries: Vec<(&String, &Value)> = o.iter().collect();
                entries.sort_by_key(|(k, _)| is_index_key(k).map(|n| (0u8, n)).unwrap_or((1, 0)));
                // sort_by_key stabil: kunci non-indeks mempertahankan urutan sisip.
                out.push_str("{\n");
                for (i, (k, val)) in entries.iter().enumerate() {
                    out.push_str(&pad_in);
                    esc(k, out);
                    out.push_str(": ");
                    write(val, depth + 1, out);
                    if i + 1 < entries.len() {
                        out.push(',');
                    }
                    out.push('\n');
                }
                out.push_str(&pad);
                out.push('}');
            }
        }
    }
    let mut out = String::new();
    write(v, 0, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_number_ecma() {
        for (f, want) in [
            (0.0, "0"),
            (-0.0, "0"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1e-7, "1e-7"),
            (1e-6, "0.000001"),
            (1.5e-7, "1.5e-7"),
            (123.456, "123.456"),
            (-2.5, "-2.5"),
            (1e15 + 0.5, "1000000000000000.5"),
            (5e-324, "5e-324"),
        ] {
            assert_eq!(js_number(f), want, "{f}");
        }
    }

    #[test]
    fn js_trim_and_spread() {
        assert_eq!(js_trim("\u{feff}\u{a0}x\u{3000}"), "x");
        let o = spread_value(Some(&serde_json::json!("ab")));
        assert_eq!(
            serde_json::to_string(&Value::Object(o)).unwrap(),
            r#"{"0":"a","1":"b"}"#
        );
        assert!(spread_value(Some(&serde_json::json!(123))).is_empty());
        assert!(!starts_with_ci("ééééé-kimi", "kimi-"));
    }
}
