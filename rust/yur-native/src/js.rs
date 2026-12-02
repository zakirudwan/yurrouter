//! Semantik JS yang dibutuhkan unit R2: `String(number)`, himpunan
//! whitespace `trim`/`\s`, urutan string UTF-16 (`<` dan `sort()`
//! bawaan), `Number(string)`, dan escape `JSON.stringify`.
//! Semua meniru ECMAScript persis; korpus JS-vs-Rust yang membuktikan.

use std::cmp::Ordering;

/// Whitespace JS: White_Space + line terminators + BOM (U+FEFF).
/// Beda dari `char::is_whitespace` Rust (mis. U+0085 bukan whitespace
/// JS, U+FEFF iya).
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `String.prototype.trim` JS.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// Perbandingan string JS (`a < b`, `sort()` bawaan): per code unit
/// UTF-16, bukan per code point — karakter astral (surrogate D800..)
/// terurut sebelum U+E000..U+FFFF.
pub fn cmp_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `String(number)` ECMAScript (Number::toString basis 10).
/// Digit terpendek round-trip diambil dari format `{:e}` Rust
/// (Ryu/Grisu, sama-sama terpendek), lalu tata letaknya mengikuti
/// aturan ECMAScript (ambang eksponensial 1e21 / 1e-6, `1e+21`).
pub fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_owned();
    }
    if x == 0.0 {
        return "0".to_owned(); // termasuk -0
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    let sign = if x < 0.0 { "-" } else { "" };
    // Bentuk "d.dddde<exp>" atau "de<exp>": nilai = digits * 10^(n-k),
    // k = jumlah digit, n = exp + 1 (posisi titik desimal).
    let sci = format!("{:e}", x.abs());
    let (mantissa, exp) = sci.split_once('e').expect("format {:e} selalu ber-e");
    let exp: i64 = exp.parse().expect("eksponen {:e} selalu bilangan bulat");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let digits = digits.trim_end_matches('0');
    let digits = if digits.is_empty() { "0" } else { digits };
    let k = digits.len() as i64;
    let n = exp + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let mant = if k == 1 {
            digits.to_owned()
        } else {
            format!("{}.{}", &digits[..1], &digits[1..])
        };
        let e = n - 1;
        format!("{mant}e{}{}", if e >= 0 { "+" } else { "-" }, e.abs())
    };
    format!("{sign}{body}")
}

/// `Number(string)` JS: `None` bila NaN. Tata bahasa StringNumericLiteral:
/// whitespace JS di tepi, kosong = 0, Infinity, heksadesimal/biner/oktal
/// tanpa tanda, desimal dengan tanda.
pub fn number_from_string(s: &str) -> Option<f64> {
    let t = js_trim(s);
    if t.is_empty() {
        return Some(0.0);
    }
    match t {
        "Infinity" | "+Infinity" => return Some(f64::INFINITY),
        "-Infinity" => return Some(f64::NEG_INFINITY),
        _ => {}
    }
    if let Some(rest) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        return u64::from_str_radix(rest, 16).ok().map(|v| v as f64);
    }
    if let Some(rest) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        return u64::from_str_radix(rest, 2).ok().map(|v| v as f64);
    }
    if let Some(rest) = t.strip_prefix("0o").or_else(|| t.strip_prefix("0O")) {
        return u64::from_str_radix(rest, 8).ok().map(|v| v as f64);
    }
    // Desimal: [+-]? (digit+ (. digit*)? | . digit+) ([eE] [+-]? digit+)?
    let bytes = t.as_bytes();
    let mut i = 0;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let int_digits = count_digits(bytes, &mut i);
    let mut frac_digits = 0;
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        frac_digits = count_digits(bytes, &mut i);
    }
    if int_digits == 0 && frac_digits == 0 {
        return None;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        if count_digits(bytes, &mut i) == 0 {
            return None;
        }
    }
    if i != bytes.len() {
        return None;
    }
    t.parse::<f64>().ok()
}

fn count_digits(bytes: &[u8], i: &mut usize) -> usize {
    let start = *i;
    while *i < bytes.len() && bytes[*i].is_ascii_digit() {
        *i += 1;
    }
    *i - start
}

/// Escape string persis `JSON.stringify` (termasuk tanda kutipnya).
/// Surrogate tunggal tidak bisa ada di `&str` Rust; wrapper JS
/// menjatuhkan kasus itu ke fallback sebelum menyeberang.
pub fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_to_string_matches_js() {
        // Nilai yang sama diverifikasi lawan Node di korpus JS.
        assert_eq!(number_to_string(0.0), "0");
        assert_eq!(number_to_string(-0.0), "0");
        assert_eq!(number_to_string(1.0), "1");
        assert_eq!(number_to_string(100.0), "100");
        assert_eq!(number_to_string(1.5), "1.5");
        assert_eq!(number_to_string(0.1), "0.1");
        assert_eq!(number_to_string(1e20), "100000000000000000000");
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(1.23e21), "1.23e+21");
        assert_eq!(number_to_string(0.000001), "0.000001");
        assert_eq!(number_to_string(1e-7), "1e-7");
        assert_eq!(number_to_string(123456789.123456789), "123456789.12345679");
        assert_eq!(number_to_string(f64::NAN), "NaN");
        assert_eq!(number_to_string(f64::INFINITY), "Infinity");
        assert_eq!(number_to_string(-2.5), "-2.5");
    }

    #[test]
    fn number_from_string_matches_js() {
        assert_eq!(number_from_string(""), Some(0.0));
        assert_eq!(number_from_string(" 42 "), Some(42.0));
        assert_eq!(number_from_string("0x10"), Some(16.0));
        assert_eq!(number_from_string("-0x10"), None);
        assert_eq!(number_from_string("0b101"), Some(5.0));
        assert_eq!(number_from_string(".5"), Some(0.5));
        assert_eq!(number_from_string("5."), Some(5.0));
        assert_eq!(number_from_string("1e3"), Some(1000.0));
        assert_eq!(number_from_string("1_000"), None);
        assert_eq!(number_from_string("12px"), None);
        assert_eq!(number_from_string("Infinity"), Some(f64::INFINITY));
        assert_eq!(number_from_string("0x"), None);
    }

    #[test]
    fn trim_and_utf16_order_match_js() {
        assert_eq!(js_trim("\u{FEFF} x \u{00A0}"), "x");
        assert_eq!(js_trim("\u{0085}x\u{0085}"), "\u{0085}x\u{0085}");
        // Astral (D83D..) < U+E000 dalam urutan UTF-16, kebalikan code point.
        assert_eq!(cmp_utf16("\u{1F600}", "\u{E000}"), Ordering::Less);
        assert_eq!(cmp_utf16("abc", "abd"), Ordering::Less);
    }
}
