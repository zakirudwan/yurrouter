//! Config validation + fallback/cooldown + tools besar — port logika
//! murni dari:
//! - `src/lib/yur/routingConfig.js` (DEFAULT_CONFIG, merge dangkal
//!   `getRoutingConfig`) + validasi patch yang sudah ada di
//!   `src/app/api/yur/routing/config/route.js`, diperluas per-field
//!   mengikuti tipe/rentang yang dinyatakan komentar DEFAULT_CONFIG
//!   (validator baru ini belum di-wire ke route; aturan lama persis
//!   dipertahankan urutan + pesannya, aturan turunan dilabeli di
//!   `validate_routing_config_patch`).
//! - `open-sse/services/combo.js` (keputusan fallback/rotasi/smart/
//!   zero-content/deteksi kapabilitas/fusion) +
//!   `open-sse/services/accountFallback.js` +
//!   `open-sse/config/errorConfig.js` (ERROR_RULES, backoff, cooldown,
//!   model lock, filter akun) — bagian yang menyentuh Response/stream/
//!   timer/state global tetap JS; di sini keputusannya saja, murni.
//! - `src/lib/yur/guardrails.js` (validator subset JSON Schema,
//!   termasuk mesin regex subset untuk `pattern` — tanpa dependensi
//!   baru; pola di luar subset mengembalikan penanda unsupported
//!   supaya wrapper JS jatuh ke fallback identik).
//! - `src/lib/yur/rateLimit.js` (defaults, resolve limit, estimasi
//!   token, jendela sliding-window sebagai fungsi murni state→state).
//! - `src/lib/yur/keyRules.js` sisa: resolusi aturan efektif
//!   (templat+key+fallback config lama) sebagai inti murni; baca DB
//!   dan hash tetap JS. validate/merge bertipe sudah di key_rules.rs
//!   (R5); merge bentuk-JSON di sini dipakai resolusi efektif.
//!
//! Batas napi: JSON string masuk, JSON string keluar. Wrapper JS
//! (`src/lib/yur/configFallbackNative.js`) men-stringify input,
//! memeriksa keamanan JSON (tanpa undefined/function/NaN/surrogate
//! tunggal), lalu mem-parse hasil. Fallback JS di file itu identik
//! perilaku; korpus paritas di
//! `tests/unit/native-config-fallback.test.js`.
//!
//! Wiring (belum dilakukan — tugas ini melarang edit lib.rs):
//! tambah `pub mod config_fallback;` di `rust/yur-native/src/lib.rs`;
//! fungsi `#[napi]` di modul ini mendaftar sendiri. Caller kemudian
//! mengimpor dari `configFallbackNative.js` (atau native.js
//! me-re-export-nya).

use napi_derive::napi;
use std::cmp::Ordering;

// ═══════════════════════════════════════════════════════════════════
// Nilai JSON (urutan kunci dipertahankan seperti objek JS)
// ═══════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    /// `obj[key]` JS untuk nilai bukan-objek = undefined → None.
    /// Array diindeks string angka ("0") seperti JS.
    pub fn index(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(_) => self.get(key),
            Json::Arr(items) => key
                .parse::<usize>()
                .ok()
                .filter(|i| i.to_string() == key)
                .and_then(|i| items.get(i)),
            Json::Str(s) if key == "length" => None,
            _ => None,
        }
    }
    pub fn as_obj(&self) -> Option<&Vec<(String, Json)>> {
        match self {
            Json::Obj(pairs) => Some(pairs),
            _ => None,
        }
    }
    pub fn as_arr(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Arr(items) => Some(items),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_num(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Json::Bool(b) => Some(*b),
            _ => None,
        }
    }
    /// Kebenaran JS (truthy): null/false/0/NaN/"" falsy.
    pub fn truthy(&self) -> bool {
        match self {
            Json::Null => false,
            Json::Bool(b) => *b,
            Json::Num(n) => *n != 0.0 && !n.is_nan(),
            Json::Str(s) => !s.is_empty(),
            Json::Arr(_) | Json::Obj(_) => true,
        }
    }
    /// `typeof` JS: null/array/object → "object".
    pub fn type_of(&self) -> &'static str {
        match self {
            Json::Null | Json::Arr(_) | Json::Obj(_) => "object",
            Json::Bool(_) => "boolean",
            Json::Num(_) => "number",
            Json::Str(_) => "string",
        }
    }
    /// Sisipkan seperti penugasan properti JS: kunci lama diganti
    /// nilainya di posisi lama, kunci baru menempel di akhir.
    pub fn set(&mut self, key: &str, value: Json) {
        if let Json::Obj(pairs) = self {
            if let Some(slot) = pairs.iter_mut().find(|(k, _)| k == key) {
                slot.1 = value;
            } else {
                pairs.push((key.to_owned(), value));
            }
        }
    }
    pub fn remove(&mut self, key: &str) {
        if let Json::Obj(pairs) = self {
            pairs.retain(|(k, _)| k != key);
        }
    }
}

pub fn obj(pairs: Vec<(&str, Json)>) -> Json {
    Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}
pub fn s(v: &str) -> Json {
    Json::Str(v.to_owned())
}
pub fn n(v: f64) -> Json {
    Json::Num(v)
}
pub fn arr_str(items: &[&str]) -> Json {
    Json::Arr(items.iter().map(|i| s(i)).collect())
}

/// Panjang string JS = jumlah code unit UTF-16.
pub fn js_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Whitespace JS untuk trim/\s (White_Space + line terminator + BOM).
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `String(number)` ECMAScript. Digit terpendek round-trip dari
/// format `{:e}` Rust; tata letak mengikuti aturan ECMAScript
/// (ambang eksponensial 1e21 / 1e-6, `1e+21`).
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
    let sci = format!("{:e}", x.abs());
    let (mantissa, exp) = sci.split_once('e').expect("format {:e} selalu ber-e");
    let exp: i64 = exp.parse().expect("eksponen {:e} selalu bilangan bulat");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let digits = digits.trim_end_matches('0');
    let digits = if digits.is_empty() { "0" } else { digits };
    let k = digits.len() as i64;
    let pos = exp + 1; // posisi titik desimal relatif digit pertama
    let body = if k <= pos && pos <= 21 {
        format!("{digits}{}", "0".repeat((pos - k) as usize))
    } else if 0 < pos && pos <= 21 {
        format!("{}.{}", &digits[..pos as usize], &digits[pos as usize..])
    } else if -6 < pos && pos <= 0 {
        format!("0.{}{digits}", "0".repeat((-pos) as usize))
    } else {
        let mant = if k == 1 {
            digits.to_owned()
        } else {
            format!("{}.{}", &digits[..1], &digits[1..])
        };
        let e = pos - 1;
        format!("{mant}e{}{}", if e >= 0 { "+" } else { "-" }, e.abs())
    };
    format!("{sign}{body}")
}

/// `JSON.stringify` untuk nilai JSON murni. NaN/Infinity → null
/// (tidak pernah muncul dari parser, tapi hasil hitung bisa).
pub fn stringify(value: &Json) -> String {
    let mut out = String::new();
    write_json(value, &mut out);
    out
}

fn write_json(value: &Json, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Num(v) => {
            if v.is_finite() {
                out.push_str(&number_to_string(*v));
            } else {
                out.push_str("null");
            }
        }
        Json::Str(text) => write_json_string(text, out),
        Json::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Json::Obj(pairs) => {
            out.push('{');
            for (i, (key, val)) in pairs.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json_string(key, out);
                out.push(':');
                write_json(val, out);
            }
            out.push('}');
        }
    }
}

fn write_json_string(text: &str, out: &mut String) {
    out.push('"');
    for c in text.chars() {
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
}

/// Kesamaan `JSON.stringify(a) === JSON.stringify(b)` guardrails
/// (const/enum): urutan kunci objek ikut menentukan, -0 == 0.
pub fn json_stringify_eq(a: &Json, b: &Json) -> bool {
    stringify(a) == stringify(b)
}

// ─── Parser JSON ────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct ParseError(pub String);

const MAX_PARSE_DEPTH: usize = 512;

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

pub fn parse_json(text: &str) -> Result<Json, ParseError> {
    let mut parser = Parser { bytes: text.as_bytes(), pos: 0 };
    parser.skip_ws();
    let value = parser.value(0)?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err(ParseError(format!("karakter ekstra di posisi {}", parser.pos)));
    }
    Ok(value)
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\n' | b'\r')
        {
            self.pos += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }
    fn expect(&mut self, byte: u8) -> Result<(), ParseError> {
        if self.peek() == Some(byte) {
            self.pos += 1;
            Ok(())
        } else {
            Err(ParseError(format!(
                "diharapkan '{}' di posisi {}",
                byte as char, self.pos
            )))
        }
    }
    fn literal(&mut self, word: &str, value: Json) -> Result<Json, ParseError> {
        if self.bytes[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            Ok(value)
        } else {
            Err(ParseError(format!("literal tidak valid di posisi {}", self.pos)))
        }
    }
    fn value(&mut self, depth: usize) -> Result<Json, ParseError> {
        if depth > MAX_PARSE_DEPTH {
            return Err(ParseError("JSON terlalu dalam".to_owned()));
        }
        match self.peek() {
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b'"') => Ok(Json::Str(self.string()?)),
            Some(b't') => self.literal("true", Json::Bool(true)),
            Some(b'f') => self.literal("false", Json::Bool(false)),
            Some(b'n') => self.literal("null", Json::Null),
            Some(b'-') | Some(b'0'..=b'9') => self.number(),
            _ => Err(ParseError(format!("nilai tidak valid di posisi {}", self.pos))),
        }
    }
    fn object(&mut self, depth: usize) -> Result<Json, ParseError> {
        self.expect(b'{')?;
        let mut pairs: Vec<(String, Json)> = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Json::Obj(pairs));
        }
        loop {
            self.skip_ws();
            let key = self.string()?;
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();
            let val = self.value(depth + 1)?;
            // JSON.parse JS: kunci duplikat, nilai terakhir menang,
            // posisi pertama dipertahankan.
            if let Some(slot) = pairs.iter_mut().find(|(k, _)| *k == key) {
                slot.1 = val;
            } else {
                pairs.push((key, val));
            }
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Json::Obj(pairs));
                }
                _ => return Err(ParseError(format!("diharapkan ',' atau '}}' di posisi {}", self.pos))),
            }
        }
    }
    fn array(&mut self, depth: usize) -> Result<Json, ParseError> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Json::Arr(items));
        }
        loop {
            self.skip_ws();
            items.push(self.value(depth + 1)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Json::Arr(items));
                }
                _ => return Err(ParseError(format!("diharapkan ',' atau ']' di posisi {}", self.pos))),
            }
        }
    }
    fn hex4(&mut self) -> Result<u32, ParseError> {
        if self.pos + 4 > self.bytes.len() {
            return Err(ParseError("escape \\u terpotong".to_owned()));
        }
        let text = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
            .map_err(|_| ParseError("escape \\u bukan UTF-8".to_owned()))?;
        let value = u32::from_str_radix(text, 16)
            .map_err(|_| ParseError(format!("escape \\u tidak valid: {text}")))?;
        self.pos += 4;
        Ok(value)
    }
    fn string(&mut self) -> Result<String, ParseError> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let byte = self
                .peek()
                .ok_or_else(|| ParseError("string tidak tertutup".to_owned()))?;
            match byte {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = self
                        .peek()
                        .ok_or_else(|| ParseError("escape terpotong".to_owned()))?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000C}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let first = self.hex4()?;
                            if (0xD800..0xDC00).contains(&first) {
                                // Pasangan surrogate; tunggal tidak bisa
                                // diwakili String Rust — wrapper JS
                                // menolaknya sebelum menyeberang, di
                                // sini jadi U+FFFD (tidak pernah
                                // dibandingkan dengan hasil JS).
                                if self.bytes[self.pos..].starts_with(b"\\u") {
                                    let save = self.pos;
                                    self.pos += 2;
                                    let second = self.hex4()?;
                                    if (0xDC00..0xE000).contains(&second) {
                                        let cp = 0x10000
                                            + ((first - 0xD800) << 10)
                                            + (second - 0xDC00);
                                        out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                                    } else {
                                        self.pos = save;
                                        out.push('\u{FFFD}');
                                    }
                                } else {
                                    out.push('\u{FFFD}');
                                }
                            } else if (0xDC00..0xE000).contains(&first) {
                                out.push('\u{FFFD}');
                            } else {
                                out.push(char::from_u32(first).unwrap_or('\u{FFFD}'));
                            }
                        }
                        _ => return Err(ParseError(format!("escape tidak valid: \\{}", esc as char))),
                    }
                }
                0x00..=0x1F => {
                    return Err(ParseError("karakter kontrol mentah di string".to_owned()));
                }
                _ => {
                    // Salin run utuh (lihat translator.rs: from_utf8
                    // sisa-input per char = O(n^2)).
                    let start = self.pos;
                    while matches!(self.peek(), Some(b) if b >= 0x20 && b != b'"' && b != b'\\') {
                        self.pos += 1;
                    }
                    out.push_str(
                        std::str::from_utf8(&self.bytes[start..self.pos])
                            .map_err(|_| ParseError("UTF-8 tidak valid".to_owned()))?,
                    );
                }
            }
        }
    }
    fn number(&mut self) -> Result<Json, ParseError> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(ParseError(format!("angka tidak valid di posisi {start}"))),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(ParseError("pecahan tanpa digit".to_owned()));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(ParseError("eksponen tanpa digit".to_owned()));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).expect("angka ASCII");
        text.parse::<f64>()
            .map(Json::Num)
            .map_err(|_| ParseError(format!("angka tidak terbaca: {text}")))
    }
}

/// Perbandingan string JS (`<`): per code unit UTF-16.
pub fn cmp_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `Number(value)` untuk nilai JSON: null→0, bool→1/0, string
/// di-parse gaya JS (trim, kosong 0, heksadesimal tanpa tanda,
/// Infinity), array/objek lewat String(...) — hanya array yang
/// realistis di jalur ini; objek → NaN ("[object Object]").
pub fn js_number(value: &Json) -> f64 {
    match value {
        Json::Null => 0.0,
        Json::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Json::Num(v) => *v,
        Json::Str(text) => number_from_string(text),
        Json::Arr(_) => number_from_string(&js_to_string(value)),
        Json::Obj(_) => f64::NAN,
    }
}

pub fn number_from_string(text: &str) -> f64 {
    let t = js_trim(text);
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Heksadesimal/biner/oktal tanpa tanda (0x/0b/0o).
    let lower = t.to_ascii_lowercase();
    for (prefix, radix) in [("0x", 16), ("0b", 2), ("0o", 8)] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if rest.is_empty() {
                return f64::NAN;
            }
            return u128::from_str_radix(rest, radix)
                .map(|v| v as f64)
                .unwrap_or(f64::NAN);
        }
    }
    // Desimal JS: Rust parse menerima "inf"/"NaN" yang JS tolak.
    if t.eq_ignore_ascii_case("inf") || t.eq_ignore_ascii_case("nan") {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `parseInt(value, 10)` JS untuk nilai JSON (sticky limit combo).
pub fn js_parse_int(value: &Json) -> f64 {
    let text = match value {
        Json::Str(t) => t.clone(),
        Json::Num(v) => number_to_string(*v),
        Json::Bool(b) => b.to_string(),
        Json::Null => "null".to_owned(),
        Json::Arr(_) | Json::Obj(_) => return f64::NAN,
    };
    let t = js_trim(&text);
    let mut chars = t.chars().peekable();
    let mut sign = 1.0;
    if let Some(c) = chars.peek() {
        if *c == '-' {
            sign = -1.0;
            chars.next();
        } else if *c == '+' {
            chars.next();
        }
    }
    let mut value = 0.0f64;
    let mut any = false;
    for c in chars {
        match c.to_digit(10) {
            Some(d) => {
                value = value * 10.0 + d as f64;
                any = true;
            }
            None => break,
        }
    }
    if any {
        sign * value
    } else {
        f64::NAN
    }
}

/// `String(value)` JS untuk nilai JSON.
pub fn js_to_string(value: &Json) -> String {
    match value {
        Json::Null => "null".to_owned(),
        Json::Bool(b) => b.to_string(),
        Json::Num(v) => number_to_string(*v),
        Json::Str(t) => t.clone(),
        Json::Arr(items) => items
            .iter()
            .map(|item| match item {
                Json::Null => String::new(),
                other => js_to_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Json::Obj(_) => "[object Object]".to_owned(),
    }
}

// ═══════════════════════════════════════════════════════════════════
// Mesin regex subset (untuk `pattern` guardrails)
//
// `new RegExp(pattern)` JS tanpa flag. Subset yang didukung:
// literal, `.`, kelas karakter (range, negasi, \d\w\s\D\W\S di
// dalam/luar kelas), escape umum (\n\r\t\v\f\0\xHH\uHHHH\u{...}
// dan tanda baca), grup tangkap/non-tangkap, alternasi `|`,
// kuantifier * + ? {m} {m,} {m,n} greedy+lazy, jangkar ^ $,
// batas kata \b \B. Di luar subset (lookaround, backreference,
// \p{...}, grup bernama, oktal) → Unsupported, wrapper JS jatuh
// ke fallback (RegExp asli). Pola yang memang rusak di JS →
// Invalid. Pencocokan backtracking dengan batas langkah supaya
// pola patologis tidak menggantung proses; melewati batas →
// Unsupported (fallback), bukan jawaban salah.
// ═══════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, PartialEq)]
pub enum RegexError {
    Invalid(String),
    Unsupported(String),
}

#[derive(Debug, Clone, PartialEq)]
enum ClassItem {
    Range(char, char),
    Digit(bool),
    Word(bool),
    Space(bool),
}

#[derive(Debug, Clone, PartialEq)]
enum Atom {
    Char(char),
    AnyChar,
    Class { negated: bool, items: Vec<ClassItem> },
    Group(Box<Regex>),
    StartAnchor,
    EndAnchor,
    WordBoundary(bool),
}

#[derive(Debug, Clone, PartialEq)]
struct Repeat {
    atom: Atom,
    min: u32,
    max: Option<u32>,
    greedy: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Regex {
    alternatives: Vec<Vec<Repeat>>,
}

const MAX_REGEX_STEPS: u64 = 200_000;
const MAX_REGEX_DEPTH: usize = 64;

struct RegexParser {
    chars: Vec<char>,
    pos: usize,
}

pub fn compile_regex(pattern: &str) -> Result<Regex, RegexError> {
    let mut parser = RegexParser { chars: pattern.chars().collect(), pos: 0 };
    let regex = parser.alternation(0)?;
    if parser.pos != parser.chars.len() {
        return Err(RegexError::Invalid(format!(
            "karakter tak terduga '{}' di posisi {}",
            parser.chars[parser.pos], parser.pos
        )));
    }
    Ok(regex)
}

impl RegexParser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }
    fn peek_at(&self, offset: usize) -> Option<char> {
        self.chars.get(self.pos + offset).copied()
    }
    fn bump(&mut self) -> Option<char> {
        let c = self.peek();
        if c.is_some() {
            self.pos += 1;
        }
        c
    }

    fn alternation(&mut self, depth: usize) -> Result<Regex, RegexError> {
        if depth > MAX_REGEX_DEPTH {
            return Err(RegexError::Unsupported("grup terlalu dalam".to_owned()));
        }
        let mut alternatives = vec![self.sequence(depth)?];
        while self.peek() == Some('|') {
            self.pos += 1;
            alternatives.push(self.sequence(depth)?);
        }
        Ok(Regex { alternatives })
    }

    fn sequence(&mut self, depth: usize) -> Result<Vec<Repeat>, RegexError> {
        let mut items = Vec::new();
        while let Some(c) = self.peek() {
            if c == '|' || c == ')' {
                break;
            }
            let atom = self.atom(depth)?;
            items.push(self.quantifier(atom)?);
        }
        Ok(items)
    }

    fn quantifier(&mut self, atom: Atom) -> Result<Repeat, RegexError> {
        let (min, max) = match self.peek() {
            Some('*') => {
                self.pos += 1;
                (0, None)
            }
            Some('+') => {
                self.pos += 1;
                (1, None)
            }
            Some('?') => {
                self.pos += 1;
                (0, Some(1))
            }
            Some('{') => match self.brace_quantifier()? {
                Some(bounds) => bounds,
                // Bukan kuantifier valid → "{" literal di JS (Annex B
                // non-unicode); kembalikan sebagai atom tanpa
                // kuantifier, "{" dibaca giliran berikutnya.
                None => return Ok(Repeat { atom, min: 1, max: Some(1), greedy: true }),
            },
            _ => return Ok(Repeat { atom, min: 1, max: Some(1), greedy: true }),
        };
        // Jangkar tidak boleh dikuantifikasi di JS (^*, $+ rusak);
        // \b* juga rusak.
        if matches!(atom, Atom::StartAnchor | Atom::EndAnchor | Atom::WordBoundary(_)) {
            return Err(RegexError::Invalid("jangkar tidak bisa dikuantifikasi".to_owned()));
        }
        let greedy = if self.peek() == Some('?') {
            self.pos += 1;
            false
        } else {
            true
        };
        Ok(Repeat { atom, min, max, greedy })
    }

    /// `{m}`, `{m,}`, `{m,n}`; None bila bukan bentuk kuantifier
    /// (JS memperlakukannya literal), Invalid bila m > n.
    fn brace_quantifier(&mut self) -> Result<Option<(u32, Option<u32>)>, RegexError> {
        let save = self.pos;
        self.pos += 1; // {
        let read_num = |p: &mut Self| -> Option<u32> {
            let mut value: u64 = 0;
            let mut any = false;
            while let Some(c) = p.peek() {
                match c.to_digit(10) {
                    Some(d) => {
                        value = value * 10 + d as u64;
                        if value > 1_000_000 {
                            return None;
                        }
                        any = true;
                        p.pos += 1;
                    }
                    None => break,
                }
            }
            if any {
                Some(value as u32)
            } else {
                None
            }
        };
        let Some(min) = read_num(self) else {
            self.pos = save;
            return Ok(None);
        };
        let max = if self.peek() == Some(',') {
            self.pos += 1;
            if self.peek() == Some('}') {
                None
            } else {
                match read_num(self) {
                    Some(m) => Some(m),
                    None => {
                        self.pos = save;
                        return Ok(None);
                    }
                }
            }
        } else {
            Some(min)
        };
        if self.peek() != Some('}') {
            self.pos = save;
            return Ok(None);
        }
        self.pos += 1;
        if let Some(m) = max {
            if m < min {
                return Err(RegexError::Invalid("kuantifier {m,n} dengan m > n".to_owned()));
            }
        }
        Ok(Some((min, max)))
    }

    fn atom(&mut self, depth: usize) -> Result<Atom, RegexError> {
        let c = self.bump().expect("atom dipanggil saat ada char");
        match c {
            '.' => Ok(Atom::AnyChar),
            '^' => Ok(Atom::StartAnchor),
            '$' => Ok(Atom::EndAnchor),
            '(' => {
                if self.peek() == Some('?') {
                    match self.peek_at(1) {
                        Some(':') => {
                            self.pos += 2;
                        }
                        Some('=') | Some('!') | Some('<') => {
                            return Err(RegexError::Unsupported(
                                "lookaround/grup bernama".to_owned(),
                            ));
                        }
                        _ => {
                            return Err(RegexError::Invalid("grup (? tidak dikenal".to_owned()));
                        }
                    }
                }
                let inner = self.alternation(depth + 1)?;
                if self.bump() != Some(')') {
                    return Err(RegexError::Invalid("grup tidak tertutup".to_owned()));
                }
                Ok(Atom::Group(Box::new(inner)))
            }
            '[' => self.class(),
            '\\' => self.escape_atom(),
            '*' | '+' | '?' => Err(RegexError::Invalid(format!(
                "kuantifier '{c}' tanpa target"
            ))),
            // '{' dan '}' di luar kuantifier adalah literal di JS.
            _ => Ok(Atom::Char(c)),
        }
    }

    fn escape_atom(&mut self) -> Result<Atom, RegexError> {
        let c = self
            .bump()
            .ok_or_else(|| RegexError::Invalid("escape terpotong".to_owned()))?;
        match c {
            'd' => Ok(Atom::Class { negated: false, items: vec![ClassItem::Digit(false)] }),
            'D' => Ok(Atom::Class { negated: false, items: vec![ClassItem::Digit(true)] }),
            'w' => Ok(Atom::Class { negated: false, items: vec![ClassItem::Word(false)] }),
            'W' => Ok(Atom::Class { negated: false, items: vec![ClassItem::Word(true)] }),
            's' => Ok(Atom::Class { negated: false, items: vec![ClassItem::Space(false)] }),
            'S' => Ok(Atom::Class { negated: false, items: vec![ClassItem::Space(true)] }),
            'b' => Ok(Atom::WordBoundary(true)),
            'B' => Ok(Atom::WordBoundary(false)),
            'p' | 'P' => Err(RegexError::Unsupported("unicode property \\p".to_owned())),
            '1'..='9' => Err(RegexError::Unsupported("backreference".to_owned())),
            'k' => Err(RegexError::Unsupported("backreference bernama".to_owned())),
            _ => Ok(Atom::Char(self.escape_char(c)?)),
        }
    }

    /// Char hasil escape setelah backslash (c sudah terbaca).
    fn escape_char(&mut self, c: char) -> Result<char, RegexError> {
        match c {
            'n' => Ok('\n'),
            'r' => Ok('\r'),
            't' => Ok('\t'),
            'v' => Ok('\u{000B}'),
            'f' => Ok('\u{000C}'),
            '0' => {
                // \0 diikuti digit = oktal di JS non-unicode.
                if matches!(self.peek(), Some('0'..='9')) {
                    Err(RegexError::Unsupported("escape oktal".to_owned()))
                } else {
                    Ok('\0')
                }
            }
            'x' => {
                let hex: String = (0..2).filter_map(|_| self.bump()).collect();
                if hex.len() == 2 {
                    u32::from_str_radix(&hex, 16)
                        .ok()
                        .and_then(char::from_u32)
                        .ok_or_else(|| RegexError::Invalid("\\x bukan heksadesimal".to_owned()))
                } else {
                    Err(RegexError::Invalid("\\x terpotong".to_owned()))
                }
            }
            'u' => {
                if self.peek() == Some('{') {
                    self.pos += 1;
                    let mut hex = String::new();
                    while let Some(ch) = self.bump() {
                        if ch == '}' {
                            break;
                        }
                        hex.push(ch);
                    }
                    if hex.is_empty() {
                        return Err(RegexError::Invalid("\\u{} kosong".to_owned()));
                    }
                    let cp = u32::from_str_radix(&hex, 16)
                        .map_err(|_| RegexError::Invalid("\\u{...} bukan heksadesimal".to_owned()))?;
                    char::from_u32(cp)
                        .ok_or_else(|| RegexError::Invalid("\\u{...} di luar rentang".to_owned()))
                } else {
                    let hex: String = (0..4).filter_map(|_| self.bump()).collect();
                    if hex.len() != 4 {
                        return Err(RegexError::Invalid("\\u terpotong".to_owned()));
                    }
                    let cp = u32::from_str_radix(&hex, 16)
                        .map_err(|_| RegexError::Invalid("\\u bukan heksadesimal".to_owned()))?;
                    // Surrogate tunggal/pasangan lewat escape: JS
                    // mempertahankannya sebagai code unit; subset ini
                    // menyerah ke fallback.
                    if (0xD800..0xE000).contains(&cp) {
                        return Err(RegexError::Unsupported("escape surrogate".to_owned()));
                    }
                    char::from_u32(cp)
                        .ok_or_else(|| RegexError::Invalid("\\u di luar rentang".to_owned()))
                }
            }
            'c' => Err(RegexError::Unsupported("escape \\cX".to_owned())),
            // Identity escape: tanda baca apa adanya; huruf yang
            // tidak dikenal juga literal di JS non-unicode (Annex B),
            // mis. \a = "a", \e = "e".
            _ => Ok(c),
        }
    }

    fn class(&mut self) -> Result<Atom, RegexError> {
        let negated = if self.peek() == Some('^') {
            self.pos += 1;
            true
        } else {
            false
        };
        let mut items: Vec<ClassItem> = Vec::new();
        // "]" pertama adalah literal di JS? Tidak: [] adalah kelas
        // kosong (tidak pernah cocok), [^] cocok semua. Jadi ]
        // langsung menutup.
        if self.peek() == Some(']') {
            self.pos += 1;
            return Ok(Atom::Class { negated, items });
        }
        loop {
            let c = self
                .bump()
                .ok_or_else(|| RegexError::Invalid("kelas karakter tidak tertutup".to_owned()))?;
            if c == ']' {
                break;
            }
            // Satu elemen: char tunggal atau kelas bawaan \d dll.
            let single: Option<char> = if c == '\\' {
                let e = self
                    .bump()
                    .ok_or_else(|| RegexError::Invalid("escape kelas terpotong".to_owned()))?;
                match e {
                    'd' => {
                        items.push(ClassItem::Digit(false));
                        None
                    }
                    'D' => {
                        items.push(ClassItem::Digit(true));
                        None
                    }
                    'w' => {
                        items.push(ClassItem::Word(false));
                        None
                    }
                    'W' => {
                        items.push(ClassItem::Word(true));
                        None
                    }
                    's' => {
                        items.push(ClassItem::Space(false));
                        None
                    }
                    'S' => {
                        items.push(ClassItem::Space(true));
                        None
                    }
                    'b' => Some('\u{0008}'), // backspace di dalam kelas
                    'p' | 'P' => {
                        return Err(RegexError::Unsupported("unicode property \\p".to_owned()));
                    }
                    _ => Some(self.escape_char(e)?),
                }
            } else {
                Some(c)
            };
            if let Some(lo) = single {
                // Range lo-hi, kecuali "-" di tepi (literal) atau
                // sebelum "]".
                if self.peek() == Some('-')
                    && self.peek_at(1).is_some()
                    && self.peek_at(1) != Some(']')
                {
                    self.pos += 1; // -
                    let hi_raw = self.bump().expect("ada char setelah -");
                    let hi = if hi_raw == '\\' {
                        let e = self.bump().ok_or_else(|| {
                            RegexError::Invalid("escape kelas terpotong".to_owned())
                        })?;
                        match e {
                            'd' | 'D' | 'w' | 'W' | 's' | 'S' => {
                                // [a-\d] rusak di JS unicode, literal
                                // di Annex B — menyerah ke fallback.
                                return Err(RegexError::Unsupported(
                                    "range ke kelas bawaan".to_owned(),
                                ));
                            }
                            'b' => '\u{0008}',
                            _ => self.escape_char(e)?,
                        }
                    } else {
                        hi_raw
                    };
                    if hi < lo {
                        return Err(RegexError::Invalid("range kelas terbalik".to_owned()));
                    }
                    items.push(ClassItem::Range(lo, hi));
                } else {
                    items.push(ClassItem::Range(lo, lo));
                }
            }
        }
        Ok(Atom::Class { negated, items })
    }
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn class_matches(negated: bool, items: &[ClassItem], c: char) -> bool {
    let inside = items.iter().any(|item| match item {
        ClassItem::Range(lo, hi) => *lo <= c && c <= *hi,
        ClassItem::Digit(neg) => c.is_ascii_digit() != *neg,
        ClassItem::Word(neg) => is_word_char(c) != *neg,
        ClassItem::Space(neg) => is_js_whitespace(c) != *neg,
    });
    inside != negated
}

struct Matcher<'a> {
    text: &'a [char],
    steps: u64,
}

/// `regex.test(text)` JS: cari kecocokan di posisi mana pun.
pub fn regex_test(regex: &Regex, text: &str) -> Result<bool, RegexError> {
    let chars: Vec<char> = text.chars().collect();
    let mut matcher = Matcher { text: &chars, steps: 0 };
    for start in 0..=chars.len() {
        let mut ends = Vec::new();
        matcher.match_regex(regex, start, &mut ends)?;
        if !ends.is_empty() {
            return Ok(true);
        }
    }
    Ok(false)
}

impl<'a> Matcher<'a> {
    fn step(&mut self) -> Result<(), RegexError> {
        self.steps += 1;
        if self.steps > MAX_REGEX_STEPS {
            return Err(RegexError::Unsupported(
                "pola melewati batas langkah backtracking".to_owned(),
            ));
        }
        Ok(())
    }

    /// Semua posisi akhir yang bisa dicapai regex dari `pos`
    /// (urutan preferensi JS: alternatif kiri dulu, greedy dulu).
    /// test() hanya butuh ada/tidak, tapi urutan dijaga supaya
    /// batas langkah berperilaku sama pada pola ambigu.
    fn match_regex(
        &mut self,
        regex: &Regex,
        pos: usize,
        ends: &mut Vec<usize>,
    ) -> Result<(), RegexError> {
        for alternative in &regex.alternatives {
            self.match_sequence(alternative, 0, pos, ends)?;
            if !ends.is_empty() {
                return Ok(());
            }
        }
        Ok(())
    }

    fn match_sequence(
        &mut self,
        sequence: &[Repeat],
        index: usize,
        pos: usize,
        ends: &mut Vec<usize>,
    ) -> Result<(), RegexError> {
        self.step()?;
        if index == sequence.len() {
            ends.push(pos);
            return Ok(());
        }
        let repeat = &sequence[index];
        // Kumpulkan posisi setelah k pengulangan atom (k = 0..),
        // tiap posisi bisa banyak jalan (grup alternasi) — simpan
        // himpunan per k supaya tidak meledak kombinatorial.
        let mut levels: Vec<Vec<usize>> = vec![vec![pos]];
        let max = repeat.max.unwrap_or(u32::MAX);
        let mut count = 0u32;
        while count < max {
            let mut next: Vec<usize> = Vec::new();
            for &from in levels.last().expect("level ada") {
                let mut atom_ends = Vec::new();
                self.match_atom(&repeat.atom, from, &mut atom_ends)?;
                for end in atom_ends {
                    // Pengulangan tanpa kemajuan (grup kosong)
                    // tidak boleh berputar selamanya; JS berhenti
                    // mengulang bila iterasi tidak maju dan min
                    // sudah terpenuhi.
                    if end == from && count >= repeat.min {
                        continue;
                    }
                    if !next.contains(&end) {
                        next.push(end);
                    }
                }
            }
            if next.is_empty() {
                break;
            }
            count += 1;
            let progressed = next.iter().any(|e| !levels.last().expect("level ada").contains(e));
            levels.push(next);
            if !progressed && count >= repeat.min {
                break;
            }
        }
        let available = levels.len() - 1;
        if (available as u32) < repeat.min {
            return Ok(());
        }
        // Urutan coba: greedy dari pengulangan terbanyak, lazy dari
        // paling sedikit (tetap >= min).
        let order: Vec<usize> = if repeat.greedy {
            (repeat.min as usize..=available).rev().collect()
        } else {
            (repeat.min as usize..=available).collect()
        };
        for k in order {
            for &end in &levels[k] {
                self.match_sequence(sequence, index + 1, end, ends)?;
                if !ends.is_empty() {
                    return Ok(());
                }
            }
        }
        Ok(())
    }

    fn match_atom(
        &mut self,
        atom: &Atom,
        pos: usize,
        ends: &mut Vec<usize>,
    ) -> Result<(), RegexError> {
        self.step()?;
        match atom {
            Atom::Char(c) => {
                if self.text.get(pos) == Some(c) {
                    ends.push(pos + 1);
                }
            }
            Atom::AnyChar => {
                if let Some(c) = self.text.get(pos) {
                    if !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
                        ends.push(pos + 1);
                    }
                }
            }
            Atom::Class { negated, items } => {
                if let Some(c) = self.text.get(pos) {
                    if class_matches(*negated, items, *c) {
                        ends.push(pos + 1);
                    }
                }
            }
            Atom::Group(inner) => {
                // Semua akhir grup, bukan hanya yang pertama, supaya
                // backtracking luar bisa mencoba alternatif lain.
                for alternative in &inner.alternatives {
                    self.match_sequence_all(alternative, 0, pos, ends)?;
                }
            }
            Atom::StartAnchor => {
                if pos == 0 {
                    ends.push(pos);
                }
            }
            Atom::EndAnchor => {
                // Tanpa flag m: akhir string saja (JS $ juga cocok
                // sebelum \n terakhir? Tidak — tanpa m, hanya akhir
                // mutlak; perilaku \n itu milik beberapa bahasa lain).
                if pos == self.text.len() {
                    ends.push(pos);
                }
            }
            Atom::WordBoundary(want) => {
                let before = pos > 0 && is_word_char(self.text[pos - 1]);
                let after = self.text.get(pos).map(|c| is_word_char(*c)).unwrap_or(false);
                if (before != after) == *want {
                    ends.push(pos);
                }
            }
        }
        Ok(())
    }

    /// Seperti match_sequence tapi kumpulkan SEMUA posisi akhir
    /// (untuk isi grup).
    fn match_sequence_all(
        &mut self,
        sequence: &[Repeat],
        index: usize,
        pos: usize,
        ends: &mut Vec<usize>,
    ) -> Result<(), RegexError> {
        self.step()?;
        if index == sequence.len() {
            if !ends.contains(&pos) {
                ends.push(pos);
            }
            return Ok(());
        }
        let repeat = &sequence[index];
        let mut levels: Vec<Vec<usize>> = vec![vec![pos]];
        let max = repeat.max.unwrap_or(u32::MAX);
        let mut count = 0u32;
        while count < max {
            let mut next: Vec<usize> = Vec::new();
            for &from in levels.last().expect("level ada") {
                let mut atom_ends = Vec::new();
                self.match_atom(&repeat.atom, from, &mut atom_ends)?;
                for end in atom_ends {
                    if end == from && count >= repeat.min {
                        continue;
                    }
                    if !next.contains(&end) {
                        next.push(end);
                    }
                }
            }
            if next.is_empty() {
                break;
            }
            count += 1;
            let progressed = next.iter().any(|e| !levels.last().expect("level ada").contains(e));
            levels.push(next);
            if !progressed && count >= repeat.min {
                break;
            }
        }
        let available = levels.len() - 1;
        if (available as u32) < repeat.min {
            return Ok(());
        }
        for k in repeat.min as usize..=available {
            for &end in &levels[k] {
                self.match_sequence_all(sequence, index + 1, end, ends)?;
            }
        }
        Ok(())
    }
}

/// Kompilasi + test sekali jalan; Err diteruskan apa adanya.
pub fn regex_test_str(pattern: &str, text: &str) -> Result<bool, RegexError> {
    let regex = compile_regex(pattern)?;
    regex_test(&regex, text)
}

// ═══════════════════════════════════════════════════════════════════
// Guardrails (guardrails.js) — validator subset JSON Schema
//
// Pesan error, urutan pemeriksaan, batas kedalaman (32) dan jumlah
// error (50) persis aslinya. Perbedaan sadar: nilai yang menyeberang
// adalah JSON murni (wrapper menolak undefined/function/NaN/
// Infinity/surrogate tunggal ke fallback), dan `pattern` di luar
// subset regex mengembalikan penanda unsupported.
// ═══════════════════════════════════════════════════════════════════

pub const GUARDRAILS_MAX_DEPTH: usize = 32;
pub const GUARDRAILS_MAX_ERRORS: usize = 50;
const KNOWN_TYPES: [&str; 7] = [
    "object", "array", "string", "number", "integer", "boolean", "null",
];

/// Penanda untuk wrapper JS: hasil ini bukan jawaban, pakai fallback.
pub fn unsupported_marker(reason: &str) -> Json {
    obj(vec![("__cfUnsupported", Json::Bool(true)), ("reason", s(reason))])
}

fn guardrails_type_of(value: &Json) -> &'static str {
    match value {
        Json::Null => "null",
        Json::Arr(_) => "array",
        Json::Num(v) => {
            if v.fract() == 0.0 && v.is_finite() {
                "integer"
            } else {
                "number"
            }
        }
        Json::Bool(_) => "boolean",
        Json::Str(_) => "string",
        Json::Obj(_) => "object",
    }
}

fn matches_type(expected: &str, value: &Json) -> bool {
    match expected {
        "number" => matches!(value, Json::Num(v) if v.is_finite()),
        "integer" => matches!(value, Json::Num(v) if v.is_finite() && v.fract() == 0.0),
        _ => guardrails_type_of(value) == expected,
    }
}

/// `parseJsonSchema`: schema objek JSON atau string JSON.
/// Keluar: {ok, schema, errors} atau penanda unsupported bila ada
/// pattern di luar subset regex (JS asli menerimanya).
pub fn parse_json_schema(schema_or_string: &Json) -> Json {
    let schema = if let Json::Str(text) = schema_or_string {
        match parse_json(text) {
            Ok(parsed) => parsed,
            Err(err) => {
                // Pesan JSON.parse V8 tidak ditiru kata per kata di
                // Rust; wrapper JS yang membentuk pesan akhir dari
                // penanda ini memakai JSON.parse aslinya. Lihat
                // configFallbackNative.js parseJsonSchema.
                return obj(vec![
                    ("ok", Json::Bool(false)),
                    ("schema", Json::Null),
                    ("errors", Json::Arr(vec![s(&format!(
                        "schema bukan JSON valid: {}",
                        err.0
                    ))])),
                    ("__cfJsonParseError", Json::Bool(true)),
                ]);
            }
        }
    } else {
        schema_or_string.clone()
    };
    let mut errors: Vec<String> = Vec::new();
    let mut unsupported: Option<String> = None;
    check_schema_node(&schema, "$", &mut errors, 0, &mut unsupported);
    if let Some(reason) = unsupported {
        return unsupported_marker(&reason);
    }
    if errors.is_empty() {
        obj(vec![
            ("ok", Json::Bool(true)),
            ("schema", schema),
            ("errors", Json::Arr(vec![])),
        ])
    } else {
        obj(vec![
            ("ok", Json::Bool(false)),
            ("schema", Json::Null),
            ("errors", Json::Arr(errors.iter().map(|e| s(e)).collect())),
        ])
    }
}

fn check_schema_node(
    node: &Json,
    path: &str,
    errors: &mut Vec<String>,
    depth: usize,
    unsupported: &mut Option<String>,
) {
    if errors.len() >= GUARDRAILS_MAX_ERRORS || unsupported.is_some() {
        return;
    }
    if depth > GUARDRAILS_MAX_DEPTH {
        errors.push(format!("{path}: schema terlalu dalam (>{GUARDRAILS_MAX_DEPTH})"));
        return;
    }
    let Some(pairs) = node.as_obj() else {
        errors.push(format!("{path}: schema harus object"));
        return;
    };
    let has = |key: &str| pairs.iter().any(|(k, _)| k == key);
    if has("$ref") {
        errors.push(format!("{path}: $ref tidak didukung"));
    }
    if has("format") {
        errors.push(format!("{path}: format tidak didukung"));
    }
    if let Some(type_value) = node.get("type") {
        let types: Vec<&Json> = match type_value {
            Json::Arr(items) => items.iter().collect(),
            other => vec![other],
        };
        for t in types {
            let name = match t {
                Json::Str(name) => name.clone(),
                other => js_to_string(other),
            };
            if !KNOWN_TYPES.contains(&name.as_str()) {
                errors.push(format!("{path}: type tidak dikenal \"{name}\""));
            }
        }
    }
    if let Some(required) = node.get("required") {
        let valid = matches!(required, Json::Arr(items)
            if items.iter().all(|r| matches!(r, Json::Str(_))));
        if !valid {
            errors.push(format!("{path}: required harus array string"));
        }
    }
    if let Some(properties) = node.get("properties") {
        match properties.as_obj() {
            None => errors.push(format!("{path}: properties harus object")),
            Some(props) => {
                for (name, child) in props {
                    check_schema_node(
                        child,
                        &format!("{path}.properties.{name}"),
                        errors,
                        depth + 1,
                        unsupported,
                    );
                }
            }
        }
    }
    if let Some(items) = node.get("items") {
        check_schema_node(items, &format!("{path}.items"), errors, depth + 1, unsupported);
    }
    if let Some(additional) = node.get("additionalProperties") {
        if !matches!(additional, Json::Bool(_)) {
            check_schema_node(
                additional,
                &format!("{path}.additionalProperties"),
                errors,
                depth + 1,
                unsupported,
            );
        }
    }
    for key in ["allOf", "anyOf", "oneOf"] {
        if let Some(list) = node.get(key) {
            match list.as_arr() {
                Some(children) if !children.is_empty() => {
                    for (i, child) in children.iter().enumerate() {
                        check_schema_node(
                            child,
                            &format!("{path}.{key}[{i}]"),
                            errors,
                            depth + 1,
                            unsupported,
                        );
                    }
                }
                _ => errors.push(format!("{path}: {key} harus array schema tidak kosong")),
            }
        }
    }
    if let Some(not) = node.get("not") {
        check_schema_node(not, &format!("{path}.not"), errors, depth + 1, unsupported);
    }
    if let Some(pattern) = node.get("pattern") {
        // new RegExp(non-string) mengkoersi; pola angka 5 = /5/.
        let pattern_text = js_to_string(pattern);
        match compile_regex(&pattern_text) {
            Ok(_) => {}
            Err(RegexError::Invalid(_)) => {
                errors.push(format!("{path}: pattern bukan regex valid"));
            }
            Err(RegexError::Unsupported(reason)) => {
                *unsupported = Some(reason);
                return;
            }
        }
    }
    if let Some(enum_value) = node.get("enum") {
        let valid = matches!(enum_value, Json::Arr(items) if !items.is_empty());
        if !valid {
            errors.push(format!("{path}: enum harus array tidak kosong"));
        }
    }
}

/// `validateJsonSchema(schema, value)` → {valid, errors:[{path,message}]}.
pub fn validate_json_schema(schema: &Json, value: &Json) -> Json {
    let parsed = parse_json_schema(schema);
    if parsed.get("__cfUnsupported").map(|v| v.truthy()).unwrap_or(false) {
        return parsed;
    }
    if parsed.get("__cfJsonParseError").map(|v| v.truthy()).unwrap_or(false) {
        // Pesan akhir dibentuk wrapper JS; teruskan penandanya.
        return parsed;
    }
    if !parsed.get("ok").map(|v| v.truthy()).unwrap_or(false) {
        let errors = parsed
            .get("errors")
            .and_then(|e| e.as_arr())
            .map(|list| {
                list.iter()
                    .map(|message| {
                        obj(vec![
                            ("path", s("$")),
                            ("message", message.clone()),
                        ])
                    })
                    .collect()
            })
            .unwrap_or_default();
        return obj(vec![
            ("valid", Json::Bool(false)),
            ("errors", Json::Arr(errors)),
        ]);
    }
    let schema_node = parsed.get("schema").cloned().unwrap_or(Json::Null);
    let mut errors: Vec<Json> = Vec::new();
    let mut unsupported: Option<String> = None;
    validate_node(&schema_node, value, "$", &mut errors, 0, &mut unsupported);
    if let Some(reason) = unsupported {
        return unsupported_marker(&reason);
    }
    obj(vec![
        ("valid", Json::Bool(errors.is_empty())),
        ("errors", Json::Arr(errors)),
    ])
}

fn push_validation_error(errors: &mut Vec<Json>, path: &str, message: String) {
    if errors.len() < GUARDRAILS_MAX_ERRORS {
        errors.push(obj(vec![("path", s(path)), ("message", s(&message))]));
    }
}

fn finite_num(node: &Json, key: &str) -> Option<f64> {
    // Number.isFinite(node[key]) — hanya angka JSON yang lolos.
    node.get(key).and_then(|v| v.as_num()).filter(|v| v.is_finite())
}

fn validate_node(
    node: &Json,
    value: &Json,
    path: &str,
    errors: &mut Vec<Json>,
    depth: usize,
    unsupported: &mut Option<String>,
) {
    if errors.len() >= GUARDRAILS_MAX_ERRORS || unsupported.is_some() {
        return;
    }
    if depth > GUARDRAILS_MAX_DEPTH {
        push_validation_error(errors, path, "nilai terlalu dalam untuk divalidasi".to_owned());
        return;
    }
    if let Some(constant) = node.get("const") {
        if !json_stringify_eq(value, constant) {
            push_validation_error(
                errors,
                path,
                format!("harus sama dengan {}", stringify(constant)),
            );
            return;
        }
    }
    if let Some(Json::Arr(options)) = node.get("enum") {
        if !options.iter().any(|e| json_stringify_eq(e, value)) {
            push_validation_error(
                errors,
                path,
                format!("harus salah satu dari {}", stringify(&Json::Arr(options.clone()))),
            );
            return;
        }
    }
    if let Some(type_value) = node.get("type") {
        let types: Vec<String> = match type_value {
            Json::Arr(items) => items.iter().map(js_to_string).collect(),
            other => vec![js_to_string(other)],
        };
        if !types.iter().any(|t| matches_type(t, value)) {
            push_validation_error(
                errors,
                path,
                format!("expected {}, dapat {}", types.join("|"), guardrails_type_of(value)),
            );
            return;
        }
    }

    if let Json::Str(text) = value {
        let len = js_len(text) as f64;
        if let Some(min) = finite_num(node, "minLength") {
            if len < min {
                push_validation_error(
                    errors,
                    path,
                    format!("panjang < minLength {}", number_to_string(min)),
                );
            }
        }
        if let Some(max) = finite_num(node, "maxLength") {
            if len > max {
                push_validation_error(
                    errors,
                    path,
                    format!("panjang > maxLength {}", number_to_string(max)),
                );
            }
        }
        if let Some(pattern) = node.get("pattern") {
            let pattern_text = js_to_string(pattern);
            match regex_test_str(&pattern_text, text) {
                Ok(true) => {}
                Ok(false) => push_validation_error(
                    errors,
                    path,
                    format!("tidak cocok pattern {pattern_text}"),
                ),
                Err(RegexError::Unsupported(reason)) => {
                    *unsupported = Some(reason);
                    return;
                }
                Err(RegexError::Invalid(_)) => {
                    // parseJsonSchema sudah menolak pola rusak;
                    // sampai sini hanya bila schema lolos parse.
                    push_validation_error(
                        errors,
                        path,
                        format!("tidak cocok pattern {pattern_text}"),
                    );
                }
            }
        }
    }

    if let Json::Num(num) = value {
        let num = *num;
        if let Some(min) = finite_num(node, "minimum") {
            if num < min {
                push_validation_error(errors, path, format!("< minimum {}", number_to_string(min)));
            }
        }
        if let Some(max) = finite_num(node, "maximum") {
            if num > max {
                push_validation_error(errors, path, format!("> maximum {}", number_to_string(max)));
            }
        }
        if let Some(min) = finite_num(node, "exclusiveMinimum") {
            if num <= min {
                push_validation_error(
                    errors,
                    path,
                    format!("<= exclusiveMinimum {}", number_to_string(min)),
                );
            }
        }
        if let Some(max) = finite_num(node, "exclusiveMaximum") {
            if num >= max {
                push_validation_error(
                    errors,
                    path,
                    format!(">= exclusiveMaximum {}", number_to_string(max)),
                );
            }
        }
        if let Some(multiple) = finite_num(node, "multipleOf") {
            if multiple != 0.0 {
                let q = num / multiple;
                if (q - q.round()).abs() > 1e-9 {
                    push_validation_error(
                        errors,
                        path,
                        format!("bukan kelipatan {}", number_to_string(multiple)),
                    );
                }
            }
        }
    }

    if let Json::Arr(items) = value {
        if let Some(min) = finite_num(node, "minItems") {
            if (items.len() as f64) < min {
                push_validation_error(
                    errors,
                    path,
                    format!("item < minItems {}", number_to_string(min)),
                );
            }
        }
        if let Some(max) = finite_num(node, "maxItems") {
            if (items.len() as f64) > max {
                push_validation_error(
                    errors,
                    path,
                    format!("item > maxItems {}", number_to_string(max)),
                );
            }
        }
        if let Some(item_schema) = node.get("items") {
            if item_schema.truthy() {
                for (i, item) in items.iter().enumerate() {
                    validate_node(
                        item_schema,
                        item,
                        &format!("{path}[{i}]"),
                        errors,
                        depth + 1,
                        unsupported,
                    );
                }
            }
        }
    }

    if let Json::Obj(pairs) = value {
        if let Some(Json::Arr(required)) = node.get("required") {
            for req in required {
                if let Json::Str(name) = req {
                    if !pairs.iter().any(|(k, _)| k == name) {
                        push_validation_error(
                            errors,
                            path,
                            format!("missing required property \"{name}\""),
                        );
                    }
                }
            }
        }
        let empty_props: Vec<(String, Json)> = Vec::new();
        let props = node
            .get("properties")
            .and_then(|p| p.as_obj())
            .unwrap_or(&empty_props);
        for (name, child) in props {
            if let Some(child_value) = value.get(name) {
                validate_node(
                    child,
                    child_value,
                    &format!("{path}.{name}"),
                    errors,
                    depth + 1,
                    unsupported,
                );
            }
        }
        if let Some(additional) = node.get("additionalProperties") {
            for (name, child_value) in pairs {
                if props.iter().any(|(k, _)| k == name) {
                    continue;
                }
                if matches!(additional, Json::Bool(false)) {
                    push_validation_error(
                        errors,
                        &format!("{path}.{name}"),
                        "additional property tidak diizinkan".to_owned(),
                    );
                } else if matches!(additional, Json::Obj(_)) {
                    validate_node(
                        additional,
                        child_value,
                        &format!("{path}.{name}"),
                        errors,
                        depth + 1,
                        unsupported,
                    );
                }
            }
        }
    }

    if let Some(Json::Arr(children)) = node.get("allOf") {
        for child in children {
            validate_node(child, value, path, errors, depth + 1, unsupported);
        }
    }
    if let Some(Json::Arr(children)) = node.get("anyOf") {
        let mut ok = false;
        for child in children {
            let mut sub: Vec<Json> = Vec::new();
            validate_node(child, value, path, &mut sub, depth + 1, unsupported);
            if unsupported.is_some() {
                return;
            }
            if sub.is_empty() {
                ok = true;
                break;
            }
        }
        if !ok {
            push_validation_error(errors, path, "tidak cocok anyOf mana pun".to_owned());
        }
    }
    if let Some(Json::Arr(children)) = node.get("oneOf") {
        let mut matches = 0usize;
        for child in children {
            let mut sub: Vec<Json> = Vec::new();
            validate_node(child, value, path, &mut sub, depth + 1, unsupported);
            if unsupported.is_some() {
                return;
            }
            if sub.is_empty() {
                matches += 1;
            }
        }
        if matches != 1 {
            push_validation_error(
                errors,
                path,
                format!("oneOf cocok {matches}, harus tepat 1"),
            );
        }
    }
    if let Some(not) = node.get("not") {
        if not.truthy() {
            let mut sub: Vec<Json> = Vec::new();
            validate_node(not, value, path, &mut sub, depth + 1, unsupported);
            if unsupported.is_some() {
                return;
            }
            if sub.is_empty() {
                push_validation_error(errors, path, "cocok schema not".to_owned());
            }
        }
    }
}

/// Sama persis dengan extractOutboundContent di guardrails.js:
/// Chat Completions `choices[0].message.content`, lalu Responses API
/// `output[]` (content string / part output_text|text) dan `output_text`
/// top-level. Mengembalikan (teks, path).
fn extract_outbound_content(body: &Json) -> Option<(String, String)> {
    if let Some(Json::Str(text)) = body
        .get("choices")
        .and_then(|c| c.index("0"))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
    {
        return Some((text.clone(), "$.choices[0].message.content".to_string()));
    }
    if let Some(Json::Arr(items)) = body.get("output") {
        for (i, item) in items.iter().enumerate() {
            if let Some(Json::Str(text)) = item.get("content") {
                return Some((text.clone(), format!("$.output[{}].content", i)));
            }
            if let Some(Json::Arr(parts)) = item.get("content") {
                for (j, part) in parts.iter().enumerate() {
                    let pt = part.get("type").and_then(|t| t.as_str());
                    if pt == Some("output_text") || pt == Some("text") {
                        if let Some(Json::Str(text)) = part.get("text") {
                            return Some((text.clone(), format!("$.output[{}].content[{}].text", i, j)));
                        }
                    }
                }
            }
        }
    }
    if let Some(Json::Str(text)) = body.get("output_text") {
        return Some((text.clone(), "$.output_text".to_string()));
    }
    None
}

/// Inti `createGuardrails().checkInbound/checkOutbound` dengan
/// gerbang enabled sudah diputuskan JS (flag dibaca di sana).
/// `direction`: "inbound" | "outbound"; `target`: "body" | "content".
pub fn check_guardrails(
    direction: &str,
    enabled: bool,
    schema: &Json,
    body: &Json,
    target: &str,
) -> Json {
    if !enabled || matches!(schema, Json::Null) {
        return obj(vec![
            ("valid", Json::Bool(true)),
            ("skipped", Json::Bool(true)),
            ("errors", Json::Arr(vec![])),
        ]);
    }
    let mut value = body.clone();
    if direction == "outbound" && target == "content" {
        let Some((text, content_path)) = extract_outbound_content(body) else {
            let path = if body.get("output").map(|v| v.as_arr().is_some()).unwrap_or(false) {
                "$.output[0].content[0].text"
            } else {
                "$.choices[0].message.content"
            };
            return obj(vec![
                ("valid", Json::Bool(false)),
                ("skipped", Json::Bool(false)),
                ("direction", s("outbound")),
                (
                    "errors",
                    Json::Arr(vec![obj(vec![
                        ("path", s(path)),
                        ("message", s("content tidak ada / bukan string")),
                    ])]),
                ),
            ]);
        };
        match parse_json(&text) {
            Ok(parsed) => value = parsed,
            Err(_) => {
                return obj(vec![
                    ("valid", Json::Bool(false)),
                    ("skipped", Json::Bool(false)),
                    ("direction", s("outbound")),
                    (
                        "errors",
                        Json::Arr(vec![obj(vec![
                            ("path", Json::Str(content_path)),
                            ("message", s("content bukan JSON valid")),
                        ])]),
                    ),
                ]);
            }
        }
    }
    let result = validate_json_schema(schema, &value);
    if result.get("__cfUnsupported").map(|v| v.truthy()).unwrap_or(false)
        || result.get("__cfJsonParseError").map(|v| v.truthy()).unwrap_or(false)
    {
        return result;
    }
    let mut out = result;
    out.set("skipped", Json::Bool(false));
    out.set("direction", s(direction));
    out
}

// ═══════════════════════════════════════════════════════════════════
// Routing config (routingConfig.js + validasi route config)
//
// DEFAULT_CONFIG disalin persis (nilai + urutan kunci). Merge
// dangkal getRoutingConfig: stored bukan objek → default utuh;
// stored objek (termasuk array, yang di-spread JS jadi kunci
// indeks) menimpa per kunci. Baca/tulis kv tetap JS.
//
// Validasi patch: enam aturan pertama adalah aturan yang SUDAH
// ada di route PUT /api/yur/routing/config (urutan + pesan persis).
// Aturan berikutnya turunan dari tipe/rentang yang dinyatakan
// komentar DEFAULT_CONFIG (rasio 0-1, power 1-10, enum mode,
// boolean flag, dst.) — validator ini belum di-wire ke route,
// jadi tidak mengubah perilaku simpan yang berjalan; ia siap
// dipakai route/dashboard setelah wiring disetujui. Kunci tak
// dikenal tetap diizinkan (merge lama mempertahankannya).
// ═══════════════════════════════════════════════════════════════════

pub const ROUTING_CONFIG_KEY: &str = "routing:config";

const DEFAULT_CONFIG_JSON: &str = r##"{
  "lightMax": 40,
  "heavyMin": 70,
  "heavyKeywords": ["full stack","full-stack","aplikasi","arsitektur","refactor","dari nol","ui/ux","database","deploy","sistem","microservice","arsitektur sistem","desain sistem"],
  "lightKeywords": ["betulin","perbaiki","typo","rapihin","jelasin","tambahin dikit","format","rangkum","terjemah","eja","apa itu","siapa"],
  "shadowMode": true,
  "maxEscalations": 2,
  "maxAttempts": 6,
  "maxSidewaysPerTier": 2,
  "perRequestBudgetMicroUsd": 500000,
  "monthlyBudgetMicroUsd": 10000000,
  "monthlyWarnRatio": 0.8,
  "keyMaxPower": {},
  "keyDefaultTier": {},
  "capabilityMinLevel": 5,
  "recipes": {
    "remotion-tts": {
      "label": "Remotion + TTS",
      "description": "Narasi TTS dulu (durasi audio menentukan timing kode), lalu kode Remotion.",
      "steps": [
        {"id":"tts","capability":"tts","role":"narasi","promptTemplate":"Bacakan narasi berikut dengan suara natural, kecepatan sedang:\n\n{{prompt}}","outputType":"audio","validate":"duration","maxRetries":2},
        {"id":"code","capability":"coding","role":"kode remotion","dependsOn":["tts"],"promptTemplate":"Buatkan kode Remotion (React + TypeScript, Composition 720x1280, 30fps) untuk video berdurasi {{audioDurationSec}} detik dengan narasi berikut. Narasi sudah direkam sebagai audio {{audioDurationSec}} detik — timing scene HARUS mengikuti durasi itu. Kembalikan HANYA kode, tanpa penjelasan.\n\nNarasi:\n{{prompt}}","outputType":"code","validate":"remotion","maxRetries":2}
      ]
    }
  },
  "ladderExtra": [],
  "powerOverrides": {},
  "autoPromoteEnabled": false,
  "autoPromoteMinWins": 3,
  "autoPromoteMinRequests": 5,
  "autoPromoteMinSuccessRate": 0.9,
  "autoPromoteCooldownMs": 3600000,
  "autoPromoteTtlMs": 86400000,
  "powerOverridesAuto": {},
  "strategiesEnabled": {"p2c":true,"least-used":true,"cost-optimized":true,"reset-aware":true,"expiry-first":true,"headroom":true,"quota-weighted":true,"quota-share":true},
  "smartStrategy": "smart-ladder",
  "allowExcludedFromAuto": false,
  "routingPreset": "smart",
  "routingVariantsEnabled": false,
  "intentClassifierEnabled": false,
  "subscriptionFirstEnabled": false,
  "offlineOnly": false,
  "keyRoutingRulesEnabled": false,
  "judgeEnabled": true,
  "judgeGrayHalfWidth": 7,
  "judgeCacheTtlMs": 1800000,
  "judgeModel": null,
  "samplingEnabled": true,
  "samplingRate": 0.01,
  "allowMaskedDirect": false,
  "evalEnabled": false,
  "evalBudgetTokens": 2000,
  "evalMaxQuestions": 6,
  "autoTuneMode": "suggest",
  "autoTuneMinSamples": 50,
  "autoTuneMaxStep": 5,
  "midSessionLightChars": 12000,
  "midSessionMediumChars": 30000,
  "scanLightIntervalDays": 7,
  "scanFullIntervalDays": 30,
  "chaosEnabled": false,
  "contextCompressionEnabled": false,
  "contextCompressionMode": "lite"
}"##;

pub fn default_routing_config() -> Json {
    parse_json(DEFAULT_CONFIG_JSON).expect("DEFAULT_CONFIG_JSON valid")
}

/// Merge dangkal getRoutingConfig/saveRoutingConfig.
/// `stored` Null = tidak ada/bukan objek (wrapper memetakan
/// undefined/non-objek ke null; array diteruskan apa adanya).
pub fn merge_routing_config(stored: &Json) -> Json {
    let mut out = default_routing_config();
    match stored {
        Json::Obj(pairs) => {
            for (key, value) in pairs {
                out.set(key, value.clone());
            }
            out
        }
        Json::Arr(items) => {
            for (i, value) in items.iter().enumerate() {
                out.set(&i.to_string(), value.clone());
            }
            out
        }
        _ => out,
    }
}

/// Patch di atas config berjalan (saveRoutingConfig): merge
/// dangkal tanpa default — kunci patch menimpa, sisanya utuh.
pub fn apply_routing_config_patch(current: &Json, patch: &Json) -> Json {
    let mut out = current.clone();
    if let Json::Obj(pairs) = patch {
        for (key, value) in pairs {
            out.set(key, value.clone());
        }
    }
    out
}

fn config_error(message: &str) -> Json {
    obj(vec![("ok", Json::Bool(false)), ("error", s(message))])
}

fn is_int_at_least(value: &Json, min: f64) -> bool {
    matches!(value, Json::Num(v) if v.is_finite() && v.fract() == 0.0 && *v >= min)
}
fn is_num_at_least(value: &Json, min: f64) -> bool {
    matches!(value, Json::Num(v) if v.is_finite() && *v >= min)
}
fn is_ratio(value: &Json) -> bool {
    matches!(value, Json::Num(v) if v.is_finite() && *v >= 0.0 && *v <= 1.0)
}
fn is_power(value: &Json) -> bool {
    matches!(value, Json::Num(v) if v.is_finite() && *v >= 1.0 && *v <= 10.0)
}
fn is_string_list(value: &Json) -> bool {
    matches!(value, Json::Arr(items) if items.iter().all(|i| matches!(i, Json::Str(_))))
}
fn is_bool_map(value: &Json) -> bool {
    matches!(value, Json::Obj(pairs) if pairs.iter().all(|(_, v)| matches!(v, Json::Bool(_))))
}

/// Validasi satu field turunan; None = lolos/tidak dikenal.
fn validate_config_field(field: &str, value: &Json) -> Option<String> {
    let bool_fields = [
        "shadowMode",
        "autoPromoteEnabled",
        "allowExcludedFromAuto",
        "routingVariantsEnabled",
        "intentClassifierEnabled",
        "subscriptionFirstEnabled",
        "offlineOnly",
        "keyRoutingRulesEnabled",
        "judgeEnabled",
        "samplingEnabled",
        "evalEnabled",
        "allowMaskedDirect",
        // chaosEnabled/contextCompressionEnabled sudah dicek
        // aturan route di depan; tetap di sini untuk validasi penuh.
        "chaosEnabled",
        "contextCompressionEnabled",
    ];
    if bool_fields.contains(&field) {
        return if matches!(value, Json::Bool(_)) {
            None
        } else {
            Some(format!("{field} harus boolean"))
        };
    }
    match field {
        "heavyKeywords" | "lightKeywords" => {
            if is_string_list(value) {
                None
            } else {
                Some(format!("{field} harus array string"))
            }
        }
        "maxEscalations" | "maxSidewaysPerTier" | "autoPromoteMinWins"
        | "autoPromoteMinRequests" | "evalBudgetTokens" | "evalMaxQuestions"
        | "autoTuneMinSamples" => {
            if is_int_at_least(value, 0.0) {
                None
            } else {
                Some(format!("{field} harus bilangan bulat >= 0"))
            }
        }
        "maxAttempts" => {
            if is_int_at_least(value, 1.0) {
                None
            } else {
                Some("maxAttempts harus bilangan bulat >= 1".to_owned())
            }
        }
        "monthlyWarnRatio" | "autoPromoteMinSuccessRate" | "samplingRate" => {
            if is_ratio(value) {
                None
            } else {
                Some(format!("{field} harus angka 0-1"))
            }
        }
        "keyMaxPower" => match value.as_obj() {
            Some(pairs) if pairs.iter().all(|(_, v)| is_power(v)) => None,
            _ => Some("keyMaxPower harus objek hash -> power 1-10".to_owned()),
        },
        "keyDefaultTier" => match value.as_obj() {
            Some(pairs)
                if pairs.iter().all(|(_, v)| {
                    matches!(v.as_str(), Some("light" | "medium" | "heavy"))
                }) =>
            {
                None
            }
            _ => Some("keyDefaultTier harus objek hash -> light/medium/heavy".to_owned()),
        },
        "capabilityMinLevel" => {
            if is_power(value) {
                None
            } else {
                Some("capabilityMinLevel harus 1-10".to_owned())
            }
        }
        "recipes" => validate_recipes(value),
        "ladderExtra" => validate_ladder_extra(value),
        "powerOverrides" => match value.as_obj() {
            Some(pairs) if pairs.iter().all(|(_, v)| is_power(v)) => None,
            _ => Some("powerOverrides harus objek provider/model -> power 1-10".to_owned()),
        },
        "powerOverridesAuto" => match value.as_obj() {
            Some(pairs)
                if pairs.iter().all(|(_, v)| {
                    v.as_obj().is_some()
                        && v.get("power").map(is_power).unwrap_or(false)
                }) =>
            {
                None
            }
            _ => Some(
                "powerOverridesAuto harus objek provider/model -> {power 1-10, ...}".to_owned(),
            ),
        },
        "autoPromoteCooldownMs" | "autoPromoteTtlMs" | "judgeGrayHalfWidth"
        | "judgeCacheTtlMs" | "autoTuneMaxStep" | "midSessionLightChars"
        | "midSessionMediumChars" => {
            if is_num_at_least(value, 0.0) {
                None
            } else {
                Some(format!("{field} harus angka >= 0"))
            }
        }
        "scanLightIntervalDays" | "scanFullIntervalDays" => {
            if is_num_at_least(value, f64::MIN_POSITIVE) && value.as_num().map(|v| v > 0.0).unwrap_or(false) {
                None
            } else {
                Some(format!("{field} harus angka > 0"))
            }
        }
        "strategiesEnabled" => {
            if is_bool_map(value) {
                None
            } else {
                Some("strategiesEnabled harus objek strategi -> boolean".to_owned())
            }
        }
        "smartStrategy" | "routingPreset" => match value.as_str() {
            Some(text) if !js_trim(text).is_empty() => None,
            _ => Some(format!("{field} harus string tidak kosong")),
        },
        "judgeModel" => match value {
            Json::Null => None,
            Json::Str(text) if !js_trim(text).is_empty() => None,
            _ => Some("judgeModel harus string provider/model atau null".to_owned()),
        },
        "autoTuneMode" => match value.as_str() {
            Some("suggest" | "apply") => None,
            _ => Some("autoTuneMode harus suggest/apply".to_owned()),
        },
        "contextCompressionMode" => match value.as_str() {
            Some("lite" | "dedup" | "trim") => None,
            _ => Some("contextCompressionMode harus lite/dedup/trim".to_owned()),
        },
        // lightMax/heavyMin/budget dicek aturan route; kunci tak
        // dikenal diizinkan (perilaku merge lama).
        _ => None,
    }
}

fn validate_recipes(value: &Json) -> Option<String> {
    let Some(recipes) = value.as_obj() else {
        return Some("recipes harus objek nama -> resep".to_owned());
    };
    for (name, recipe) in recipes {
        if recipe.as_obj().is_none() {
            return Some(format!("recipes.{name} harus objek"));
        }
        for field in ["label", "description"] {
            if let Some(v) = recipe.get(field) {
                if !matches!(v, Json::Str(_)) {
                    return Some(format!("recipes.{name}.{field} harus string"));
                }
            }
        }
        let Some(steps) = recipe.get("steps").and_then(|v| v.as_arr()) else {
            return Some(format!("recipes.{name}.steps harus array langkah"));
        };
        if steps.is_empty() {
            return Some(format!("recipes.{name}.steps tidak boleh kosong"));
        }
        for (i, step) in steps.iter().enumerate() {
            if step.as_obj().is_none() {
                return Some(format!("recipes.{name}.steps[{i}] harus objek"));
            }
            for field in ["id", "capability", "role", "promptTemplate", "outputType", "validate"] {
                if let Some(v) = step.get(field) {
                    if !matches!(v, Json::Str(_)) {
                        return Some(format!("recipes.{name}.steps[{i}].{field} harus string"));
                    }
                }
            }
            if step.get("id").and_then(|v| v.as_str()).map(js_trim).unwrap_or("").is_empty() {
                return Some(format!("recipes.{name}.steps[{i}].id harus string tidak kosong"));
            }
            if step
                .get("capability")
                .and_then(|v| v.as_str())
                .map(js_trim)
                .unwrap_or("")
                .is_empty()
            {
                return Some(format!(
                    "recipes.{name}.steps[{i}].capability harus string tidak kosong"
                ));
            }
            if let Some(deps) = step.get("dependsOn") {
                if !is_string_list(deps) {
                    return Some(format!(
                        "recipes.{name}.steps[{i}].dependsOn harus array string"
                    ));
                }
            }
            if let Some(retries) = step.get("maxRetries") {
                if !is_int_at_least(retries, 0.0) {
                    return Some(format!(
                        "recipes.{name}.steps[{i}].maxRetries harus bilangan bulat >= 0"
                    ));
                }
            }
        }
    }
    None
}

fn validate_ladder_extra(value: &Json) -> Option<String> {
    let Some(entries) = value.as_arr() else {
        return Some("ladderExtra harus array entri model".to_owned());
    };
    for (i, entry) in entries.iter().enumerate() {
        if entry.as_obj().is_none() {
            return Some(format!("ladderExtra[{i}] harus objek"));
        }
        for field in ["provider", "model"] {
            if entry.get(field).and_then(|v| v.as_str()).map(js_trim).unwrap_or("").is_empty() {
                return Some(format!("ladderExtra[{i}].{field} harus string tidak kosong"));
            }
        }
        if let Some(power) = entry.get("power") {
            if !is_power(power) {
                return Some(format!("ladderExtra[{i}].power harus 1-10"));
            }
        }
        if let Some(caps) = entry.get("capabilities") {
            if !is_string_list(caps) {
                return Some(format!("ladderExtra[{i}].capabilities harus array string"));
            }
        }
        if let Some(window) = entry.get("contextWindow") {
            if !matches!(window, Json::Num(v) if v.is_finite() && *v > 0.0) {
                return Some(format!("ladderExtra[{i}].contextWindow harus angka > 0"));
            }
        }
        for field in ["costIn", "costOut"] {
            if let Some(cost) = entry.get(field) {
                if !is_num_at_least(cost, 0.0) {
                    return Some(format!("ladderExtra[{i}].{field} harus angka >= 0"));
                }
            }
        }
    }
    None
}

/// Validasi patch config terhadap config berjalan.
/// Keluar {ok:true} atau {ok:false,error} (error pertama saja,
/// sama seperti route yang mengembalikan 400 pertama).
pub fn validate_routing_config_patch(patch: &Json, current: &Json) -> Json {
    let Some(patch_pairs) = patch.as_obj() else {
        return config_error("body harus objek konfigurasi");
    };
    let has = |key: &str| patch_pairs.iter().any(|(k, _)| k == key);
    // ── Aturan route yang sudah ada, urutan + pesan persis ──
    if has("lightMax") || has("heavyMin") {
        // patch.x ?? current.x (null ikut jatuh ke current).
        let pick = |key: &str| match patch.get(key) {
            Some(Json::Null) | None => current.get(key).cloned().unwrap_or(Json::Null),
            Some(v) => v.clone(),
        };
        let light = js_number(&pick("lightMax"));
        let heavy = js_number(&pick("heavyMin"));
        // Perbandingan JS atas nilai mentah: string angka ikut
        // dibandingkan numerik oleh >=; js_number meniru itu untuk
        // nilai JSON. NaN membuat semua perbandingan false.
        let raw_ok = {
            let l = pick("lightMax");
            let h = pick("heavyMin");
            // "40" >= 0 true di JS; true >= 0 true; null >= 0 true
            // tapi null sudah diganti current di atas.
            let ln = js_number(&l);
            let hn = js_number(&h);
            ln >= 0.0 && ln < hn && hn <= 100.0
        };
        let _ = (light, heavy);
        if !raw_ok {
            return config_error("ambang tidak valid: butuh 0 <= lightMax < heavyMin <= 100");
        }
    }
    if has("perRequestBudgetMicroUsd") {
        let v = patch.get("perRequestBudgetMicroUsd").expect("has");
        if !(js_number(v) > 0.0) {
            return config_error("perRequestBudgetMicroUsd harus > 0");
        }
    }
    if has("monthlyBudgetMicroUsd") {
        let v = patch.get("monthlyBudgetMicroUsd").expect("has");
        if !(js_number(v) > 0.0) {
            return config_error("monthlyBudgetMicroUsd harus > 0");
        }
    }
    if has("chaosEnabled") && !matches!(patch.get("chaosEnabled"), Some(Json::Bool(_))) {
        return config_error("chaosEnabled harus boolean");
    }
    if has("contextCompressionEnabled")
        && !matches!(patch.get("contextCompressionEnabled"), Some(Json::Bool(_)))
    {
        return config_error("contextCompressionEnabled harus boolean");
    }
    if has("contextCompressionMode")
        && !matches!(
            patch.get("contextCompressionMode").and_then(|v| v.as_str()),
            Some("lite" | "dedup" | "trim")
        )
    {
        return config_error("contextCompressionMode harus lite/dedup/trim");
    }
    // ── Aturan turunan, urutan kunci patch apa adanya ──
    for (field, value) in patch_pairs {
        if matches!(
            field.as_str(),
            "lightMax"
                | "heavyMin"
                | "perRequestBudgetMicroUsd"
                | "monthlyBudgetMicroUsd"
                | "chaosEnabled"
                | "contextCompressionEnabled"
                | "contextCompressionMode"
        ) {
            continue;
        }
        if let Some(message) = validate_config_field(field, value) {
            return config_error(&message);
        }
    }
    // Pasangan ambang sesi: ringan harus di bawah menengah
    // (sessionGrowth mengasumsikannya).
    if has("midSessionLightChars") || has("midSessionMediumChars") {
        let pick = |key: &str| match patch.get(key) {
            Some(v) => js_number(v),
            None => current.get(key).map(js_number).unwrap_or(f64::NAN),
        };
        if !(pick("midSessionLightChars") < pick("midSessionMediumChars")) {
            return config_error(
                "midSessionLightChars harus < midSessionMediumChars",
            );
        }
    }
    obj(vec![("ok", Json::Bool(true))])
}

/// Validasi config penuh: merge ke default dulu (kunci hilang
/// terisi default seperti getRoutingConfig), lalu validasi semua.
pub fn validate_routing_config(config: &Json) -> Json {
    if config.as_obj().is_none() && config.as_arr().is_none() {
        return config_error("body harus objek konfigurasi");
    }
    let merged = merge_routing_config(config);
    validate_routing_config_patch(&merged, &default_routing_config())
}

/// Tingkat dari skor (scorer.js): < lightMax ringan, < heavyMin
/// menengah, selain itu berat. NaN jatuh ke berat seperti JS
/// (semua perbandingan false).
pub fn tier_for_score(score: f64, light_max: f64, heavy_min: f64) -> &'static str {
    if score < light_max {
        "light"
    } else if score < heavy_min {
        "medium"
    } else {
        "heavy"
    }
}

/// findKeywords scorer.js: substring case-insensitive, keyword
/// di-trim, yang kosong dilewati, hasil bentuk ter-trim asli.
pub fn keyword_hits(text: &str, keywords: &Json) -> Json {
    let lower = text.to_lowercase();
    let mut hits = Vec::new();
    if let Some(list) = keywords.as_arr() {
        for kw in list {
            let raw = js_to_string(kw);
            // String(kw || "") — falsy jadi "".
            let raw = if kw.truthy() { raw } else { String::new() };
            let needle = js_trim(&raw).to_lowercase();
            if !needle.is_empty() && lower.contains(&needle) {
                hits.push(s(js_trim(&raw)));
            }
        }
    }
    Json::Arr(hits)
}

/// Inti skor scorer.js dari sinyal yang sudah dikumpulkan JS
/// (extractPromptText/collectSignals menyentuh bentuk body;
/// sinyalnya masuk sebagai angka + teks). Alasan persis aslinya.
pub fn score_request_core(signals: &Json, config: &Json) -> Json {
    let num = |v: Option<&Json>, fallback: f64| match v {
        Some(Json::Null) | None => fallback,
        Some(other) => js_number(other),
    };
    let light_max = num(config.get("lightMax"), 40.0);
    let heavy_min = num(config.get("heavyMin"), 70.0);
    let text = signals.get("text").and_then(|v| v.as_str()).unwrap_or("");
    let prompt_chars = num(signals.get("promptChars"), 0.0);
    let total_chars = num(signals.get("totalChars"), 0.0);
    let message_count = num(signals.get("messageCount"), 0.0);
    let file_count = num(signals.get("fileCount"), 0.0);
    let tool_call_count = num(signals.get("toolCallCount"), 0.0);
    let has_tools = signals.get("hasTools").map(|v| v.truthy()).unwrap_or(false);

    let mut reasons: Vec<Json> = Vec::new();
    let mut score = 0.0f64;
    let len = prompt_chars;
    if len < 500.0 {
        score += 15.0;
        reasons.push(s(&format!(
            "prompt {} karakter (<500)",
            number_to_string(len)
        )));
    } else if len < 1500.0 {
        score += 40.0;
        reasons.push(s(&format!(
            "prompt {} karakter (500-1500)",
            number_to_string(len)
        )));
    } else if len < 3000.0 {
        score += 60.0;
        reasons.push(s(&format!(
            "prompt {} karakter (1500-3000)",
            number_to_string(len)
        )));
    } else {
        score += 80.0;
        reasons.push(s(&format!(
            "prompt {} karakter (>3000)",
            number_to_string(len)
        )));
    }
    if total_chars > 8000.0 {
        score += 8.0;
        reasons.push(s(&format!(
            "konteks sesi {} karakter",
            number_to_string(total_chars)
        )));
    }
    if message_count > 6.0 {
        score += 8.0;
        reasons.push(s(&format!(
            "riwayat {} pesan",
            number_to_string(message_count)
        )));
    }
    let heavy_hits = keyword_hits(
        text,
        config.get("heavyKeywords").unwrap_or(&Json::Null),
    );
    let light_hits = keyword_hits(
        text,
        config.get("lightKeywords").unwrap_or(&Json::Null),
    );
    let hit_count = |hits: &Json| hits.as_arr().map(|a| a.len()).unwrap_or(0) as f64;
    let hit_list = |hits: &Json| {
        hits.as_arr()
            .map(|a| {
                a.iter()
                    .map(|h| format!("'{}'", h.as_str().unwrap_or("")))
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default()
    };
    if hit_count(&heavy_hits) > 0.0 {
        let add = (hit_count(&heavy_hits) * 15.0).min(45.0);
        score += add;
        reasons.push(s(&format!(
            "keyword berat: {} (+{})",
            hit_list(&heavy_hits),
            number_to_string(add)
        )));
    }
    if hit_count(&light_hits) > 0.0 {
        let sub = (hit_count(&light_hits) * 12.0).min(24.0);
        score -= sub;
        reasons.push(s(&format!(
            "keyword ringan: {} (\u{2212}{})",
            hit_list(&light_hits),
            number_to_string(sub)
        )));
    }
    if file_count > 0.0 {
        let add = (file_count * 10.0).min(20.0);
        score += add;
        reasons.push(s(&format!(
            "{} file dilampirkan (+{})",
            number_to_string(file_count),
            number_to_string(add)
        )));
    }
    if has_tools {
        score += 5.0;
        reasons.push(s("request memakai tools (+5)"));
    }
    if tool_call_count > 0.0 {
        let add = (tool_call_count * 5.0).min(15.0);
        score += add;
        reasons.push(s(&format!(
            "{} tool call di riwayat (+{})",
            number_to_string(tool_call_count),
            number_to_string(add)
        )));
    }
    // Math.max(0, Math.min(100, Math.round(score)))
    let rounded = (score + 0.5).floor();
    let score = rounded.clamp(0.0, 100.0);
    let tier = tier_for_score(score, light_max, heavy_min);
    let tier_label = match tier {
        "light" => "ringan",
        "medium" => "menengah",
        _ => "berat",
    };
    reasons.insert(
        0,
        s(&format!(
            "skor {} \u{2192} tingkat {} (ambang ringan <{}, berat \u{2265}{})",
            number_to_string(score),
            tier_label,
            number_to_string(light_max),
            number_to_string(heavy_min)
        )),
    );
    obj(vec![
        ("score", n(score)),
        ("tier", s(tier)),
        ("reasons", Json::Arr(reasons)),
        ("heavyHits", heavy_hits),
        ("lightHits", light_hits),
    ])
}

// ═══════════════════════════════════════════════════════════════════
// Fallback + cooldown (accountFallback.js + errorConfig.js)
//
// ERROR_RULES disalin persis urutan + nilainya. Waktu masuk sebagai
// epoch ms (Date.now tetap JS) supaya murni dan bisa diuji.
// ═══════════════════════════════════════════════════════════════════

pub const BACKOFF_BASE_MS: f64 = 2000.0;
pub const BACKOFF_MAX_MS: f64 = 5.0 * 60.0 * 1000.0;
pub const BACKOFF_MAX_LEVEL: f64 = 15.0;
pub const TRANSIENT_COOLDOWN_MS: f64 = 30.0 * 1000.0;
pub const MAX_RATE_LIMIT_COOLDOWN_MS: f64 = 30.0 * 60.0 * 1000.0;
const COOLDOWN_LONG_MS: f64 = 2.0 * 60.0 * 1000.0;
const COOLDOWN_SHORT_MS: f64 = 5.0 * 1000.0;

struct ErrorRule {
    provider: Option<&'static str>,
    text: Option<&'static str>,
    status: Option<f64>,
    cooldown_ms: Option<f64>,
    backoff: bool,
    model_scoped: bool,
}

const fn text_rule(text: &'static str, cooldown_ms: f64) -> ErrorRule {
    ErrorRule {
        provider: None,
        text: Some(text),
        status: None,
        cooldown_ms: Some(cooldown_ms),
        backoff: false,
        model_scoped: false,
    }
}
const fn backoff_text_rule(text: &'static str) -> ErrorRule {
    ErrorRule {
        provider: None,
        text: Some(text),
        status: None,
        cooldown_ms: None,
        backoff: true,
        model_scoped: false,
    }
}
const fn status_rule(status: f64, cooldown_ms: f64) -> ErrorRule {
    ErrorRule {
        provider: None,
        text: None,
        status: Some(status),
        cooldown_ms: Some(cooldown_ms),
        backoff: false,
        model_scoped: false,
    }
}

/// ERROR_RULES errorConfig.js, atas ke bawah = prioritas.
const ERROR_RULES: &[ErrorRule] = &[
    ErrorRule {
        provider: Some("codex"),
        text: Some("model is not supported when using codex with a chatgpt account"),
        status: None,
        cooldown_ms: Some(MAX_RATE_LIMIT_COOLDOWN_MS),
        backoff: false,
        model_scoped: false,
    },
    ErrorRule {
        provider: Some("codebuddy-intl"),
        text: Some("request illegal"),
        status: None,
        cooldown_ms: None,
        backoff: true,
        model_scoped: false,
    },
    ErrorRule {
        provider: Some("codebuddy-intl"),
        text: Some("conversation id missing"),
        status: None,
        cooldown_ms: None,
        backoff: true,
        model_scoped: false,
    },
    ErrorRule {
        provider: Some("nvidia"),
        text: Some("degraded"),
        status: None,
        cooldown_ms: Some(15.0 * 60.0 * 1000.0),
        backoff: false,
        model_scoped: true,
    },
    text_rule("no credentials", COOLDOWN_LONG_MS),
    text_rule("request not allowed", COOLDOWN_SHORT_MS),
    text_rule("improperly formed request", COOLDOWN_LONG_MS),
    backoff_text_rule("rate limit"),
    backoff_text_rule("too many requests"),
    backoff_text_rule("quota exceeded"),
    backoff_text_rule("insufficient credit"),
    backoff_text_rule("credit balance is too low"),
    backoff_text_rule("capacity"),
    backoff_text_rule("overloaded"),
    status_rule(401.0, COOLDOWN_LONG_MS),
    status_rule(402.0, COOLDOWN_LONG_MS),
    status_rule(403.0, COOLDOWN_LONG_MS),
    status_rule(404.0, COOLDOWN_LONG_MS),
    ErrorRule {
        provider: None,
        text: None,
        status: Some(429.0),
        cooldown_ms: None,
        backoff: true,
        model_scoped: false,
    },
];

/// getQuotaCooldown: base * 2^(level-1), dibatasi BACKOFF max.
/// Level/base tak valid mengikuti JS: Math.max(0, level-1) dengan
/// NaN menghasilkan NaN; base non-finite/<=0 jatuh ke default.
pub fn get_quota_cooldown(backoff_level: f64, base_ms: f64) -> f64 {
    let level = (backoff_level - 1.0).max(0.0);
    // Math.max(0, NaN) = NaN di JS; f64::max membuang NaN.
    let level = if backoff_level.is_nan() { f64::NAN } else { level };
    let base = if base_ms.is_finite() && base_ms > 0.0 {
        base_ms
    } else {
        BACKOFF_BASE_MS
    };
    let cooldown = base * 2f64.powf(level);
    // Math.min(cooldown, max): NaN tetap NaN.
    if cooldown.is_nan() {
        cooldown
    } else {
        cooldown.min(BACKOFF_MAX_MS)
    }
}

/// Penolakan permanen model: status + kode terstruktur saja
/// (errorConfig.js PERMANENT_MODEL_ERROR_CODES), anti-spoof teks bebas.
pub fn classify_permanent_model_error(status: f64, error_code: Option<&str>) -> Option<&'static str> {
    let code = error_code?.trim().to_lowercase();
    if status != 403.0 {
        return None;
    }
    ["model_not_allowed", "model_not_in_plan", "model_access_denied"]
        .into_iter()
        .find(|candidate| *candidate == code)
}

/// checkFallbackError(status, errorText, backoffLevel, provider,
/// baseMs, errorCode). errorText JSON apa pun: string apa adanya,
/// selain itu JSON.stringify lalu lowercase (persis aslinya).
pub fn check_fallback_error(
    status: f64,
    error_text: &Json,
    backoff_level: f64,
    provider: Option<&str>,
    base_ms: f64,
    error_code: Option<&str>,
) -> Json {
    if let Some(permanent_code) = classify_permanent_model_error(status, error_code) {
        return obj(vec![
            ("shouldFallback", Json::Bool(true)),
            ("cooldownMs", n(0.0)),
            ("permanent", Json::Bool(true)),
            ("errorCode", s(permanent_code)),
            ("modelScoped", Json::Bool(true)),
        ]);
    }
    let lower_error = if error_text.truthy() {
        match error_text {
            Json::Str(text) => text.to_lowercase(),
            other => stringify(other).to_lowercase(),
        }
    } else {
        String::new()
    };
    for rule in ERROR_RULES {
        if let Some(rule_provider) = rule.provider {
            if Some(rule_provider) != provider {
                continue;
            }
        }
        if let Some(text) = rule.text {
            if !lower_error.is_empty() && lower_error.contains(text) {
                if rule.backoff {
                    let new_level = (backoff_level + 1.0).min(BACKOFF_MAX_LEVEL);
                    let new_level = if backoff_level.is_nan() {
                        f64::NAN
                    } else {
                        new_level
                    };
                    return obj(vec![
                        ("shouldFallback", Json::Bool(true)),
                        ("cooldownMs", n(get_quota_cooldown(new_level, base_ms))),
                        ("newBackoffLevel", n(new_level)),
                    ]);
                }
                return obj(vec![
                    ("shouldFallback", Json::Bool(true)),
                    ("cooldownMs", n(rule.cooldown_ms.unwrap_or(0.0))),
                    ("modelScoped", Json::Bool(rule.model_scoped)),
                ]);
            }
        }
        if let Some(rule_status) = rule.status {
            if rule_status == status {
                if rule.backoff {
                    let new_level = (backoff_level + 1.0).min(BACKOFF_MAX_LEVEL);
                    let new_level = if backoff_level.is_nan() {
                        f64::NAN
                    } else {
                        new_level
                    };
                    return obj(vec![
                        ("shouldFallback", Json::Bool(true)),
                        ("cooldownMs", n(get_quota_cooldown(new_level, base_ms))),
                        ("newBackoffLevel", n(new_level)),
                    ]);
                }
                return obj(vec![
                    ("shouldFallback", Json::Bool(true)),
                    ("cooldownMs", n(rule.cooldown_ms.unwrap_or(0.0))),
                ]);
            }
        }
    }
    // 4xx request-scoped yang tidak kena aturan: kredensial sehat,
    // request-nya yang ditolak anggota ini.
    if status >= 400.0
        && status < 500.0
        && status != 401.0
        && status != 402.0
        && status != 403.0
        && status != 429.0
    {
        return obj(vec![
            ("shouldFallback", Json::Bool(false)),
            ("cooldownMs", n(0.0)),
            ("requestScoped", Json::Bool(true)),
        ]);
    }
    obj(vec![
        ("shouldFallback", Json::Bool(true)),
        ("cooldownMs", n(TRANSIENT_COOLDOWN_MS)),
    ])
}

/// isAccountUnavailable(unavailableUntilMs, nowMs).
pub fn is_account_unavailable(until_ms: Option<f64>, now_ms: f64) -> bool {
    match until_ms {
        None => false,
        Some(until) => until > now_ms,
    }
}

/// getEarliestRateLimitedUntil: epoch ms terawal yang masih di
/// masa depan, atau null. Akun masuk sebagai daftar untilMs/null.
pub fn earliest_rate_limited_until(until_list: &Json, now_ms: f64) -> Json {
    let mut earliest: Option<f64> = None;
    if let Some(items) = until_list.as_arr() {
        for item in items {
            let Some(until) = item.as_num() else { continue };
            if until <= now_ms {
                continue;
            }
            if earliest.map(|e| until < e).unwrap_or(true) {
                earliest = Some(until);
            }
        }
    }
    match earliest {
        Some(v) => n(v),
        None => Json::Null,
    }
}

/// formatRetryAfter dari selisih ms: "reset after 2m 30s".
/// diff <= 0 → "reset after 0s"; NaN → diff NaN, totalSec NaN,
/// bagian h/m/s NaN... JS menghasilkan "reset after NaNs";
/// ditiru lewat jalur yang sama di bawah.
pub fn format_retry_after_ms(diff_ms: f64) -> String {
    if diff_ms <= 0.0 {
        return "reset after 0s".to_owned();
    }
    let total_sec = (diff_ms / 1000.0).ceil();
    if !total_sec.is_finite() {
        // JS: h/m/s Infinity/NaN masuk parts apa adanya.
        return format!("reset after {}s", number_to_string(total_sec % 60.0));
    }
    let total = total_sec as i64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let sec = total % 60;
    let mut parts: Vec<String> = Vec::new();
    if h > 0 {
        parts.push(format!("{h}h"));
    }
    if m > 0 {
        parts.push(format!("{m}m"));
    }
    if sec > 0 || parts.is_empty() {
        parts.push(format!("{sec}s"));
    }
    format!("reset after {}", parts.join(" "))
}

pub const MODEL_LOCK_PREFIX: &str = "modelLock_";
pub const MODEL_LOCK_ALL: &str = "modelLock___all";

/// getModelLockKey(model).
pub fn model_lock_key(model: Option<&str>) -> String {
    match model {
        Some(m) if !m.is_empty() => format!("{MODEL_LOCK_PREFIX}{m}"),
        _ => MODEL_LOCK_ALL.to_owned(),
    }
}

/// isModelLockActive: expiry model spesifik atau __all, epoch ms.
pub fn is_model_lock_active(
    connection: &Json,
    model: Option<&str>,
    now_ms: f64,
) -> bool {
    let key = model_lock_key(model);
    let expiry = connection
        .get(&key)
        .filter(|v| v.truthy())
        .or_else(|| connection.get(MODEL_LOCK_ALL));
    match expiry.and_then(|v| v.as_num()) {
        Some(until) => until > now_ms,
        None => false,
    }
}

/// getEarliestModelLockUntil: epoch ms terawal yang aktif.
pub fn earliest_model_lock_until(connection: &Json, now_ms: f64) -> Json {
    let mut earliest: Option<f64> = None;
    if let Some(pairs) = connection.as_obj() {
        for (key, value) in pairs {
            if !key.starts_with(MODEL_LOCK_PREFIX) || !value.truthy() {
                continue;
            }
            let Some(until) = value.as_num() else { continue };
            if until <= now_ms {
                continue;
            }
            if earliest.map(|e| until < e).unwrap_or(true) {
                earliest = Some(until);
            }
        }
    }
    match earliest {
        Some(v) => n(v),
        None => Json::Null,
    }
}

/// buildClearModelLocksUpdate: semua kunci modelLock_* → null.
pub fn clear_model_locks_update(connection: &Json) -> Json {
    let mut out = Json::Obj(vec![]);
    if let Some(pairs) = connection.as_obj() {
        for (key, _) in pairs {
            if key.starts_with(MODEL_LOCK_PREFIX) {
                out.set(key, Json::Null);
            }
        }
    }
    out
}

/// filterAvailableAccounts(accounts, excludeId, nowMs): akun
/// berbentuk {id, rateLimitedUntilMs}; hasil daftar id yang lolos
/// (objek akun tetap milik JS).
pub fn filter_available_account_ids(
    accounts: &Json,
    exclude_id: Option<&Json>,
    now_ms: f64,
) -> Json {
    let mut out = Vec::new();
    if let Some(items) = accounts.as_arr() {
        for account in items {
            if let Some(exclude) = exclude_id {
                if exclude.truthy()
                    && account.get("id").map(|id| json_stringify_eq(id, exclude)).unwrap_or(false)
                {
                    continue;
                }
            }
            if let Some(until) = account.get("rateLimitedUntilMs").and_then(|v| v.as_num()) {
                if until > now_ms {
                    continue;
                }
            }
            out.push(account.get("id").cloned().unwrap_or(Json::Null));
        }
    }
    Json::Arr(out)
}

/// resetAccountState: salinan akun dengan cooldown/backoff/error
/// dibersihkan, status active.
pub fn reset_account_state(account: &Json) -> Json {
    if !account.truthy() {
        return account.clone();
    }
    let mut out = account.clone();
    out.set("rateLimitedUntil", Json::Null);
    out.set("backoffLevel", n(0.0));
    out.set("lastError", Json::Null);
    out.set("status", s("active"));
    out
}

/// Keputusan applyErrorState tanpa jam dinding: cooldown, level
/// baru, dan untilMs = nowMs + cooldown (null bila cooldown 0).
pub fn apply_error_state_decision(
    account: &Json,
    status: f64,
    error_text: &Json,
    now_ms: f64,
    error_code: Option<&str>,
) -> Json {
    if !account.truthy() {
        return obj(vec![("account", account.clone())]);
    }
    let backoff_level = account
        .get("backoffLevel")
        .filter(|v| v.truthy())
        .map(js_number)
        .unwrap_or(0.0);
    let decision = check_fallback_error(
        status,
        error_text,
        backoff_level,
        None,
        BACKOFF_BASE_MS,
        error_code,
    );
    let cooldown = decision.get("cooldownMs").and_then(|v| v.as_num()).unwrap_or(0.0);
    let new_level = decision
        .get("newBackoffLevel")
        .and_then(|v| v.as_num())
        .unwrap_or(backoff_level);
    let mut out = account.clone();
    out.set(
        "rateLimitedUntilMs",
        if cooldown > 0.0 { n(now_ms + cooldown) } else { Json::Null },
    );
    out.set("backoffLevel", n(new_level));
    out.set(
        "lastError",
        obj(vec![
            ("status", n(status)),
            ("message", error_text.clone()),
            ("timestampMs", n(now_ms)),
        ]),
    );
    out.set("status", s("error"));
    obj(vec![
        ("account", out),
        ("cooldownMs", n(cooldown)),
        ("newBackoffLevel", n(new_level)),
    ])
}

// ═══════════════════════════════════════════════════════════════════
// Keputusan combo (combo.js)
//
// handleComboChat/handleFusionChat menyentuh Response/stream/timer;
// yang di-port keputusannya: urutan model (rotasi/smart/kapabilitas),
// zero-content, fallback per anggota, tunggu transien, hasil akhir
// semua-gagal, teks panel, prompt judge, tuning fusion.
// ═══════════════════════════════════════════════════════════════════

const HARD_CAPS: [&str; 4] = ["vision", "pdf", "audioInput", "videoInput"];

/// reorderByCapabilities dengan kapabilitas yang sudah dibaca JS
/// (getCapabilitiesForModel tetap di sana): capsByModel memetakan
/// string model -> objek kapabilitas {vision:true,...}. Stabil,
/// tidak pernah membuang model.
pub fn reorder_by_capabilities(
    models: &Json,
    required: &Json,
    caps_by_model: &Json,
) -> Json {
    let Some(model_list) = models.as_arr() else {
        return models.clone();
    };
    let required_list: Vec<String> = required
        .as_arr()
        .map(|items| items.iter().filter_map(|i| i.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    if required_list.is_empty() || model_list.len() <= 1 {
        return models.clone();
    }
    let hard: Vec<&String> = required_list
        .iter()
        .filter(|c| HARD_CAPS.contains(&c.as_str()))
        .collect();
    let soft: Vec<&String> = required_list
        .iter()
        .filter(|c| !HARD_CAPS.contains(&c.as_str()))
        .collect();
    let tier_of = |model: &Json| -> u8 {
        let caps = model
            .as_str()
            .and_then(|m| caps_by_model.get(m))
            .cloned()
            .unwrap_or(Json::Null);
        let has = |cap: &str| {
            matches!(caps.get(cap), Some(Json::Bool(true)))
        };
        if !hard.iter().all(|c| has(c)) {
            return 2;
        }
        if soft.iter().all(|c| has(c)) {
            0
        } else {
            1
        }
    };
    let mut indexed: Vec<(usize, u8, Json)> = model_list
        .iter()
        .enumerate()
        .map(|(i, m)| (i, tier_of(m), m.clone()))
        .collect();
    indexed.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(&b.0)));
    Json::Arr(indexed.into_iter().map(|(_, _, m)| m).collect())
}

/// trailingUserItems: rentetan akhir setelah giliran
/// assistant/model terakhir.
fn trailing_user_items(items: Option<&Vec<Json>>) -> Vec<Json> {
    let Some(items) = items else { return Vec::new() };
    if items.is_empty() {
        return Vec::new();
    }
    let is_assistant = |item: &Json| {
        matches!(item.get("role").and_then(|r| r.as_str()), Some("assistant" | "model"))
    };
    let mut i = items.len() as i64 - 1;
    while i >= 0 && !is_assistant(&items[i as usize]) {
        i -= 1;
    }
    items[(i + 1) as usize..].to_vec()
}

/// detectRequiredCapabilities(body) → daftar terurut penemuan
/// ("vision"|"pdf"|"audioInput"|"videoInput"; search nonaktif
/// seperti aslinya).
pub fn detect_required_capabilities(body: &Json) -> Json {
    let mut required: Vec<&'static str> = Vec::new();
    let mut add = |cap: &'static str, required: &mut Vec<&'static str>| {
        if !required.contains(&cap) {
            required.push(cap);
        }
    };
    if body.as_obj().is_none() {
        return Json::Arr(vec![]);
    }
    fn add_by_mime(mime: Option<&str>, required: &mut Vec<&'static str>) {
        let Some(mime) = mime else { return };
        let cap = if mime.starts_with("image/") {
            Some("vision")
        } else if mime == "application/pdf" {
            Some("pdf")
        } else if mime.starts_with("audio/") {
            Some("audioInput")
        } else if mime.starts_with("video/") {
            Some("videoInput")
        } else {
            None
        };
        if let Some(cap) = cap {
            if !required.contains(&cap) {
                required.push(cap);
            }
        }
    }
    fn data_uri_mime(text: &str) -> Option<String> {
        let rest = text.strip_prefix("data:")?;
        let end = rest.find([';', ','])?;
        Some(rest[..end].to_owned())
    }
    fn scan_block(block: &Json, required: &mut Vec<&'static str>) {
        if block.as_obj().is_none() {
            return;
        }
        let mut push = |cap: &'static str| {
            if !required.contains(&cap) {
                required.push(cap);
            }
        };
        match block.get("type").and_then(|t| t.as_str()) {
            Some("image_url" | "image" | "input_image") => push("vision"),
            Some("input_audio" | "audio_url" | "audio") => push("audioInput"),
            Some("input_video" | "video_url" | "video") => push("videoInput"),
            Some("file" | "document" | "input_file") => {
                let mut fmime: Option<String> = None;
                if let Some(format) = block
                    .get("input_audio")
                    .and_then(|a| a.get("format"))
                    .filter(|f| f.truthy())
                {
                    fmime = Some(format!("audio/{}", js_to_string(format)));
                } else if let Some(data) = block
                    .get("file")
                    .and_then(|f| f.get("file_data"))
                    .filter(|f| f.truthy())
                {
                    fmime = data_uri_mime(&js_to_string(data));
                } else if let Some(media) = block
                    .get("source")
                    .and_then(|src| src.get("media_type"))
                    .filter(|f| f.truthy())
                {
                    fmime = Some(js_to_string(media));
                } else if let Some(data) = block
                    .get("source")
                    .and_then(|src| src.get("data"))
                    .filter(|f| f.truthy())
                {
                    fmime = data_uri_mime(&js_to_string(data));
                }
                match fmime {
                    Some(mime) => add_by_mime(Some(&mime), required),
                    None => push("pdf"),
                }
            }
            _ => {}
        }
        let mime = block
            .get("inlineData")
            .and_then(|d| d.get("mimeType"))
            .or_else(|| block.get("fileData").and_then(|d| d.get("mimeType")));
        add_by_mime(mime.and_then(|m| m.as_str()), required);
    }
    fn scan_content(content: Option<&Json>, required: &mut Vec<&'static str>) {
        if let Some(Json::Arr(blocks)) = content {
            for block in blocks {
                scan_block(block, required);
            }
        }
    }
    fn push_cap(required: &mut Vec<&'static str>, cap: &'static str) {
        if !required.contains(&cap) {
            required.push(cap);
        }
    }
    fn scan_message(message: &Json, required: &mut Vec<&'static str>) {
        if message.as_obj().is_none() {
            return;
        }
        if let Some(Json::Arr(images)) = message.get("images") {
            if !images.is_empty() {
                push_cap(required, "vision");
            }
        }
        let attachments = message
            .get("experimental_attachments")
            .filter(|v| v.truthy())
            .or_else(|| message.get("attachments"));
        if let Some(Json::Arr(list)) = attachments {
            for att in list {
                if !att.truthy() {
                    continue;
                }
                let mime = att
                    .get("contentType")
                    .filter(|v| v.truthy())
                    .or_else(|| att.get("mediaType").filter(|v| v.truthy()))
                    .map(js_to_string)
                    .or_else(|| {
                        att.get("url")
                            .and_then(|u| u.as_str())
                            .and_then(data_uri_mime)
                    });
                if let Some(mime) = mime {
                    add_by_mime(Some(&mime), required);
                } else if att.get("url").map(|v| v.truthy()).unwrap_or(false)
                    || att.get("data").map(|v| v.truthy()).unwrap_or(false)
                {
                    push_cap(required, "vision");
                }
            }
        }
        if message.get("image_url").map(|v| v.truthy()).unwrap_or(false)
            || message.get("image").map(|v| v.truthy()).unwrap_or(false)
        {
            push_cap(required, "vision");
        }
        if message.get("audio_url").map(|v| v.truthy()).unwrap_or(false)
            || message.get("audio").map(|v| v.truthy()).unwrap_or(false)
        {
            push_cap(required, "audioInput");
        }
        scan_content(message.get("content"), required);
        if let Some(Json::Str(text)) = message.get("content") {
            if text.contains("data:image/") {
                push_cap(required, "vision");
            } else if text.contains("data:audio/") {
                push_cap(required, "audioInput");
            } else if text.contains("data:application/pdf") {
                push_cap(required, "pdf");
            }
        }
    }

    for message in trailing_user_items(body.get("messages").and_then(|v| v.as_arr())) {
        scan_message(&message, &mut required);
    }
    for item in trailing_user_items(body.get("input").and_then(|v| v.as_arr())) {
        scan_content(item.get("content"), &mut required);
    }
    let contents = body
        .get("contents")
        .filter(|v| v.truthy())
        .or_else(|| body.get("request").and_then(|r| r.get("contents")));
    for content in trailing_user_items(contents.and_then(|v| v.as_arr())) {
        scan_content(content.get("parts"), &mut required);
    }
    let _ = &mut add;
    Json::Arr(required.iter().map(|c| s(c)).collect())
}

/// normalizeStickyLimit: parseInt basis 10, >0 atau 1.
pub fn normalize_sticky_limit(value: &Json) -> f64 {
    let parsed = js_parse_int(value);
    if parsed.is_finite() && parsed > 0.0 {
        parsed
    } else {
        1.0
    }
}

/// Inti murni getRotatedModels: state rotasi masuk/keluar
/// eksplisit (Map global tetap JS). Keluar
/// {rotated, nextIndex, nextConsecutiveUseCount}.
pub fn rotation_step(
    models: &Json,
    strategy: Option<&str>,
    sticky_limit: &Json,
    index: f64,
    consecutive_use_count: f64,
) -> Json {
    let Some(list) = models.as_arr() else {
        return obj(vec![
            ("rotated", models.clone()),
            ("nextIndex", n(index)),
            ("nextConsecutiveUseCount", n(consecutive_use_count)),
        ]);
    };
    if list.len() <= 1 || strategy != Some("round-robin") {
        return obj(vec![
            ("rotated", models.clone()),
            ("nextIndex", n(index)),
            ("nextConsecutiveUseCount", n(consecutive_use_count)),
        ]);
    }
    let limit = normalize_sticky_limit(sticky_limit);
    let len = list.len() as f64;
    // state.index % models.length (JS % menjaga tanda).
    let current = index % len;
    let start = if current < 0.0 {
        // Indeks negatif tidak pernah dihasilkan state asli;
        // rotateModelsFromIndex dengan currentIndex negatif tidak
        // memutar sama sekali (loop i<negatif kosong).
        0usize
    } else {
        current as usize
    };
    let mut rotated: Vec<Json> = Vec::with_capacity(list.len());
    for i in 0..list.len() {
        rotated.push(list[(start + i) % list.len()].clone());
    }
    let next_use = consecutive_use_count + 1.0;
    let (next_index, next_count) = if next_use >= limit {
        ((current + 1.0) % len, 0.0)
    } else {
        (current, next_use)
    };
    obj(vec![
        ("rotated", Json::Arr(rotated)),
        ("nextIndex", n(next_index)),
        ("nextConsecutiveUseCount", n(next_count)),
    ])
}

/// getComboModelsFromData(modelStr, combosData).
pub fn combo_models_from_data(model_str: &str, combos_data: &Json) -> Json {
    if model_str.contains('/') {
        return Json::Null;
    }
    let combos: Vec<Json> = match combos_data {
        Json::Arr(items) => items.clone(),
        other => other
            .get("combos")
            .and_then(|c| c.as_arr())
            .cloned()
            .unwrap_or_default(),
    };
    for combo in &combos {
        if combo.get("name").and_then(|v| v.as_str()) == Some(model_str) {
            if let Some(models) = combo.get("models").and_then(|m| m.as_arr()) {
                if !models.is_empty() {
                    return Json::Arr(models.clone());
                }
            }
            return Json::Null;
        }
    }
    Json::Null
}

/// isZeroContentResponse(data).
pub fn is_zero_content_response(data: &Json) -> bool {
    if data.as_obj().is_none() {
        return false;
    }
    if let Some(Json::Arr(choices)) = data.get("choices") {
        if choices.is_empty() {
            return true;
        }
        let choice = &choices[0];
        if !choice.truthy() {
            return true;
        }
        let message = choice
            .get("message")
            .filter(|v| v.truthy())
            .or_else(|| choice.get("delta"));
        let content = message.and_then(|m| m.get("content"));
        let has_content = match content {
            Some(Json::Str(text)) => !js_trim(text).is_empty(),
            Some(Json::Arr(items)) => !items.is_empty(),
            _ => false,
        };
        let has_tool_calls = message
            .map(|m| {
                matches!(m.get("tool_calls"), Some(Json::Arr(calls)) if !calls.is_empty())
                    || m.get("function_call").map(|v| v.truthy()).unwrap_or(false)
            })
            .unwrap_or(false);
        let has_reasoning = message
            .and_then(|m| m.get("reasoning_content"))
            .map(|v| matches!(v, Json::Str(text) if !js_trim(text).is_empty()))
            .unwrap_or(false);
        let finish = choice.get("finish_reason").and_then(|v| v.as_str());
        let normal = matches!(
            finish,
            Some("stop" | "length" | "tool_calls" | "function_call")
        );
        if !has_content
            && !has_tool_calls
            && !has_reasoning
            && (!normal || matches!(finish, Some("in_progress" | "incomplete")))
        {
            return true;
        }
    }
    if let Some(Json::Arr(blocks)) = data.get("content") {
        let has_content = blocks.iter().any(|block| {
            (block.get("type").and_then(|t| t.as_str()) == Some("text")
                && block
                    .get("text")
                    .map(|t| matches!(t, Json::Str(text) if !js_trim(text).is_empty()))
                    .unwrap_or(false))
                || block.get("type").and_then(|t| t.as_str()) == Some("tool_use")
        });
        let stop = data.get("stop_reason").and_then(|v| v.as_str());
        if !has_content
            && (stop.is_none() || matches!(stop, Some("in_progress" | "incomplete")))
        {
            return true;
        }
    }
    false
}

/// isNoRetryFinish: hanya content_filter (lowercase).
pub fn is_no_retry_finish(finish_reason: Option<&str>) -> bool {
    match finish_reason {
        None => false,
        Some(reason) => !reason.is_empty() && reason.to_lowercase() == "content_filter",
    }
}

/// Keputusan smart combo (cabang handleComboChat strategy smart)
/// tanpa memanggil resolver: resolver JS memberi choice/confidence
/// (atau null bila tidak ada/gagal — `resolverFailed` membedakan
/// log saja, keputusannya sama retain/fallback-order).
/// Keluar {action, rotated, switchThreshold, setStickyModel}.
pub fn smart_combo_decision(input: &Json) -> Json {
    let models: Vec<Json> = input
        .get("models")
        .and_then(|m| m.as_arr())
        .cloned()
        .unwrap_or_default();
    let policy_raw = input
        .get("smartPolicy")
        .and_then(|v| v.as_str())
        .unwrap_or("smart");
    let policy = policy_raw.to_lowercase();
    let session_sticky = !matches!(input.get("sessionSticky"), Some(Json::Bool(false)));
    let is_per_turn = policy == "per-turn" || !session_sticky;
    let is_strict = policy == "strict";
    let mut threshold = 0.8f64;
    let custom = input
        .get("confidenceThreshold")
        .map(js_number)
        .unwrap_or(f64::NAN);
    if policy == "custom" {
        if custom.is_finite() && custom > 0.0 {
            threshold = custom;
        }
    } else if policy == "smart-switch-70" {
        threshold = 0.7;
    } else if policy == "smart-switch-90" {
        threshold = 0.9;
    } else if policy.starts_with("smart-switch") || policy == "smart" {
        if custom.is_finite() && custom > 0.0 {
            threshold = custom;
        }
    }
    let sticky = input
        .get("stickyModel")
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    let has_session = input.get("sessionId").map(|v| v.truthy()).unwrap_or(false);
    let choice = input
        .get("choice")
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    let confidence = input.get("confidence").and_then(|v| v.as_num());
    let in_models = |name: &str| {
        models.iter().any(|m| m.as_str() == Some(name))
    };
    let sticky_first = |name: &str| -> Vec<Json> {
        let mut out = vec![s(name)];
        out.extend(models.iter().filter(|m| m.as_str() != Some(name)).cloned());
        out
    };
    let probabilities = input.get("probabilities").cloned().unwrap_or(Json::Null);
    let choice_first = |name: &str| -> Vec<Json> {
        // orderModelsByChoice systemoneRouter.js: pilihan dulu,
        // sisanya diurut probabilitas menurun (stabil) bila ada.
        let mut others: Vec<Json> = models
            .iter()
            .filter(|m| m.as_str() != Some(name))
            .cloned()
            .collect();
        if probabilities.as_obj().is_some() {
            let prob = |m: &Json| {
                m.as_str()
                    .and_then(|key| probabilities.get(key))
                    .filter(|v| !matches!(v, Json::Null))
                    .map(js_number)
                    .unwrap_or(0.0)
            };
            others.sort_by(|a, b| {
                prob(b)
                    .partial_cmp(&prob(a))
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
        }
        let mut out = vec![s(name)];
        out.extend(others);
        out
    };
    let decide = |action: &str, rotated: Vec<Json>, set_sticky: Option<String>| {
        obj(vec![
            ("action", s(action)),
            ("rotated", Json::Arr(rotated)),
            ("switchThreshold", n(threshold)),
            (
                "setStickyModel",
                set_sticky.map(|v| s(&v)).unwrap_or(Json::Null),
            ),
            ("isPerTurn", Json::Bool(is_per_turn)),
        ])
    };

    if !is_per_turn && has_session {
        if let Some(sticky_model) = &sticky {
            if is_strict {
                return decide("strict-lock", sticky_first(sticky_model), None);
            }
            if input.get("hasResolver").map(|v| v.truthy()).unwrap_or(false) {
                if let (Some(new_choice), Some(conf)) = (&choice, confidence) {
                    if new_choice != sticky_model
                        && in_models(new_choice)
                        && conf >= threshold
                    {
                        return decide(
                            "switch",
                            choice_first(new_choice),
                            Some(new_choice.clone()),
                        );
                    }
                }
                return decide("retain", sticky_first(sticky_model), None);
            }
            return decide("retain", sticky_first(sticky_model), None);
        }
    }
    if input.get("hasResolver").map(|v| v.truthy()).unwrap_or(false) {
        if let Some(chosen) = &choice {
            if in_models(chosen) {
                if threshold > 0.0
                    && confidence.map(|c| c < threshold).unwrap_or(false)
                {
                    return decide("below-threshold", models.clone(), None);
                }
                let set_sticky = if !is_per_turn && has_session {
                    Some(chosen.clone())
                } else {
                    None
                };
                return decide("select", choice_first(chosen), set_sticky);
            }
        }
        return decide("fallback-order", models.clone(), None);
    }
    decide("fallback-order", models, None)
}

/// Keputusan satu anggota combo gagal (bukan 2xx): gabungan
/// checkFallbackError + aturan tunggu transien combo.js.
/// Keluar {action: return|next-request-scoped|next, waitMs,
/// shouldFallback, cooldownMs, requestScoped, modelScoped?}.
pub fn combo_failure_decision(
    status: f64,
    error_text: &Json,
    provider: Option<&str>,
    error_code: Option<&str>,
) -> Json {
    let decision = check_fallback_error(
        status,
        error_text,
        0.0,
        provider,
        BACKOFF_BASE_MS,
        error_code,
    );
    let should_fallback = decision
        .get("shouldFallback")
        .map(|v| v.truthy())
        .unwrap_or(false);
    let request_scoped = decision
        .get("requestScoped")
        .map(|v| v.truthy())
        .unwrap_or(false);
    let cooldown = decision
        .get("cooldownMs")
        .and_then(|v| v.as_num())
        .unwrap_or(0.0);
    if !should_fallback && !request_scoped {
        let mut out = decision.clone();
        out.set("action", s("return"));
        out.set("waitMs", n(0.0));
        return out;
    }
    if request_scoped {
        let mut out = decision.clone();
        out.set("action", s("next-request-scoped"));
        out.set("waitMs", n(0.0));
        return out;
    }
    // Transien 503/502/504 dengan cooldown kecil: tunggu dulu.
    let wait = if cooldown > 0.0
        && cooldown <= 5000.0
        && matches!(status, 503.0 | 502.0 | 504.0)
    {
        cooldown
    } else {
        0.0
    };
    let mut out = decision;
    out.set("action", s("next"));
    out.set("waitMs", n(wait));
    out
}

/// Keputusan akhir semua anggota gagal: status + pesan yang
/// dipakai handleComboChat (request-scoped pertama menang di JS
/// karena Response-nya yang dikembalikan; di sini ditandai).
pub fn combo_all_failed_decision(
    last_error: Option<&str>,
    last_status: Option<f64>,
    has_request_scoped: bool,
    earliest_retry_after_ms: Option<f64>,
    now_ms: f64,
    has_permanent: bool,
) -> Json {
    if has_permanent {
        return obj(vec![("action", s("return-permanent"))]);
    }
    if has_request_scoped {
        return obj(vec![("action", s("return-request-scoped"))]);
    }
    let all_disabled = last_error
        .map(|e| e.to_lowercase().contains("no credentials"))
        .unwrap_or(false);
    let status = if all_disabled {
        503.0
    } else {
        last_status.filter(|v| *v != 0.0).unwrap_or(503.0)
    };
    let message = last_error
        .filter(|e| !e.is_empty())
        .unwrap_or("All combo models unavailable");
    let mut out = obj(vec![
        ("action", s("unavailable")),
        ("status", n(status)),
        ("message", s(message)),
    ]);
    if let Some(retry_ms) = earliest_retry_after_ms {
        out.set(
            "retryHuman",
            s(&format_retry_after_ms(retry_ms - now_ms)),
        );
        out.set("earliestRetryAfterMs", n(retry_ms));
    }
    out
}

/// extractTextContent translator: string apa adanya, array blok
/// type text digabung separator, selain itu "".
pub fn extract_text_content(content: &Json) -> String {
    match content {
        Json::Str(text) => text.clone(),
        Json::Arr(blocks) => blocks
            .iter()
            .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
            .map(|b| js_to_string(b.get("text").unwrap_or(&Json::Null)))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

/// extractPanelText(json) fusion: OpenAI, Claude, Gemini, Responses.
pub fn extract_panel_text(json: &Json) -> String {
    if json.as_obj().is_none() {
        return String::new();
    }
    if let Some(choice) = json
        .get("choices")
        .and_then(|c| c.index("0"))
        .filter(|c| c.truthy())
    {
        let message = choice
            .get("message")
            .filter(|v| !matches!(v, Json::Null))
            .or_else(|| choice.get("delta"));
        if let Some(message) = message {
            let text = extract_text_content(message.get("content").unwrap_or(&Json::Null));
            if !js_trim(&text).is_empty() {
                return text;
            }
        }
        if let Some(Json::Str(text)) = choice.get("text") {
            if !js_trim(text).is_empty() {
                return text.clone();
            }
        }
    }
    let claude_text = extract_text_content(json.get("content").unwrap_or(&Json::Null));
    if !js_trim(&claude_text).is_empty() {
        return claude_text;
    }
    if let Some(parts) = json
        .get("candidates")
        .and_then(|c| c.index("0"))
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.as_arr())
    {
        let text: String = parts
            .iter()
            .map(|p| p.get("text").and_then(|t| t.as_str()).unwrap_or(""))
            .collect();
        if !js_trim(&text).is_empty() {
            return text;
        }
    }
    if let Some(output) = json.get("output").and_then(|o| o.as_arr()) {
        let mut text = String::new();
        for item in output {
            if let Some(content) = item.get("content").and_then(|c| c.as_arr()) {
                for block in content {
                    text.push_str(block.get("text").and_then(|t| t.as_str()).unwrap_or(""));
                }
            }
        }
        if !js_trim(&text).is_empty() {
            return text;
        }
    }
    String::new()
}

/// flattenToolHistory combo.js: giliran tool jadi prosa asisten.
/// extractTextContent dipakai persis; blok tool_use/tool_result
/// di dalam content array juga diratakan.
pub fn flatten_tool_history(messages: &Json) -> Json {
    let Some(list) = messages.as_arr() else {
        return messages.clone();
    };
    let mut out = Vec::new();
    for message in list.iter().filter(|m| m.truthy()) {
        let role = message.get("role").and_then(|r| r.as_str());
        if matches!(role, Some("tool" | "function")) {
            let content = message.get("content").cloned().unwrap_or(Json::Null);
            let text = extract_text_content(&content);
            let text = if text.is_empty() {
                match &content {
                    Json::Null => String::new(),
                    other => js_to_string(other),
                }
            } else {
                text
            };
            out.push(obj(vec![
                ("role", s("assistant")),
                ("content", s(&format!("[Tool result: {text}]"))),
            ]));
            continue;
        }
        if role == Some("assistant") {
            if let Some(Json::Arr(calls)) = message.get("tool_calls") {
                let names: Vec<String> = calls
                    .iter()
                    .map(|call| {
                        call.get("function")
                            .and_then(|f| f.get("name"))
                            .filter(|v| v.truthy())
                            .or_else(|| call.get("name").filter(|v| v.truthy()))
                            .map(js_to_string)
                            .unwrap_or_else(|| "tool".to_owned())
                    })
                    .collect();
                let content = message.get("content").cloned().unwrap_or(Json::Null);
                let extracted = extract_text_content(&content);
                let base = if !extracted.is_empty() {
                    extracted
                } else if let Json::Str(text) = &content {
                    text.clone()
                } else {
                    String::new()
                };
                let joined = if base.is_empty() {
                    format!("[Called tools: {}]", names.join(", "))
                } else {
                    format!("{base}\n[Called tools: {}]", names.join(", "))
                };
                let mut next = message.clone();
                next.remove("tool_calls");
                next.set("content", s(&joined));
                out.push(next);
                continue;
            }
        }
        if let Some(Json::Arr(blocks)) = message.get("content") {
            let has_tool_use = blocks
                .iter()
                .any(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_use"));
            let has_tool_result = blocks
                .iter()
                .any(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_result"));
            if has_tool_use || has_tool_result {
                let mut text_parts: Vec<String> = Vec::new();
                let mut tool_names: Vec<String> = Vec::new();
                let mut tool_results: Vec<String> = Vec::new();
                for block in blocks {
                    match block.get("type").and_then(|t| t.as_str()) {
                        Some("text") => {
                            if let Some(text) = block.get("text").filter(|v| v.truthy()) {
                                text_parts.push(js_to_string(text));
                            }
                        }
                        Some("tool_use") => {
                            tool_names.push(
                                block
                                    .get("name")
                                    .filter(|v| v.truthy())
                                    .map(js_to_string)
                                    .unwrap_or_else(|| "tool".to_owned()),
                            );
                        }
                        Some("tool_result") => {
                            let content =
                                block.get("content").cloned().unwrap_or(Json::Null);
                            let extracted = extract_text_content(&content);
                            tool_results.push(if extracted.is_empty() {
                                match &content {
                                    Json::Null => String::new(),
                                    other => js_to_string(other),
                                }
                            } else {
                                extracted
                            });
                        }
                        _ => {}
                    }
                }
                let mut new_content = text_parts.join("\n");
                if !tool_names.is_empty() {
                    if !new_content.is_empty() {
                        new_content.push('\n');
                    }
                    new_content.push_str(&format!("[Called tools: {}]", tool_names.join(", ")));
                }
                if !tool_results.is_empty() {
                    if !new_content.is_empty() {
                        new_content.push('\n');
                    }
                    new_content
                        .push_str(&format!("[Tool result: {}]", tool_results.join("\n")));
                }
                let mut next = message.clone();
                next.set("content", s(&new_content));
                out.push(next);
                continue;
            }
        }
        out.push(message.clone());
    }
    Json::Arr(out)
}

/// buildJudgePrompt(answers): answers = [{text}, ...] teranonimkan.
pub fn build_judge_prompt(answers: &Json) -> String {
    let list: Vec<Json> = answers.as_arr().cloned().unwrap_or_default();
    let panel = list
        .iter()
        .enumerate()
        .map(|(i, answer)| {
            format!(
                "[Source {}]\n{}",
                i + 1,
                answer.get("text").and_then(|t| t.as_str()).unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    [
        format!(
            "You are the JUDGE in a model-fusion panel. {} expert models independently answered the user's most recent request. Their responses are below, anonymized by source.",
            list.len()
        ),
        String::new(),
        "Do NOT mention that multiple models were used, and do NOT refer to the sources. Produce ONE authoritative final answer addressed directly to the user.".to_owned(),
        String::new(),
        "First, internally analyze the panel along these dimensions: consensus (points most sources agree on \u{2014} treat as higher-confidence), contradictions (where they disagree \u{2014} resolve with your own judgment), partial coverage, unique insights only one source surfaced, and blind spots every source missed. Then write the best possible final answer grounded in that analysis \u{2014} more complete and correct than any single response, with no filler.".to_owned(),
        String::new(),
        "=== PANEL RESPONSES ===".to_owned(),
        panel,
        "=== END PANEL RESPONSES ===".to_owned(),
        String::new(),
        "Now write the final answer to the user's original request.".to_owned(),
    ]
    .join("\n")
}

/// Tuning fusion ter-resolve: FUSION_DEFAULTS ditimpa tuning,
/// minPanel dijepit [2, panel], judge jatuh ke panel[0].
pub fn fusion_tuning_resolve(
    panel: &Json,
    judge_model: Option<&str>,
    tuning: &Json,
) -> Json {
    let panel_list: Vec<Json> = panel
        .as_arr()
        .map(|items| items.iter().filter(|m| m.truthy()).cloned().collect())
        .unwrap_or_default();
    let pick = |key: &str, fallback: f64| match tuning.get(key) {
        Some(v) => js_number(v),
        None => fallback,
    };
    let min_panel_raw = pick("minPanel", 2.0);
    let min_panel = (panel_list.len() as f64).min(2.0f64.max(min_panel_raw));
    let judge = judge_model
        .map(js_trim)
        .filter(|j| !j.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            panel_list
                .first()
                .map(js_to_string)
                .unwrap_or_default()
        });
    obj(vec![
        ("panel", Json::Arr(panel_list)),
        ("minPanel", n(min_panel)),
        ("stragglerGraceMs", n(pick("stragglerGraceMs", 8000.0))),
        ("panelHardTimeoutMs", n(pick("panelHardTimeoutMs", 90000.0))),
        ("judge", s(&judge)),
    ])
}

/// Bentuk appendUserTurn: field mana yang ditambahi giliran user.
pub fn append_user_turn_kind(body: &Json) -> &'static str {
    if matches!(body.get("messages"), Some(Json::Arr(_))) {
        "messages"
    } else if matches!(body.get("input"), Some(Json::Arr(_))) {
        "input"
    } else if matches!(body.get("contents"), Some(Json::Arr(_))) {
        "contents"
    } else {
        "messages-new"
    }
}

// ═══════════════════════════════════════════════════════════════════
// Rate limit (rateLimit.js) — jendela sebagai fungsi murni
//
// Map state + DB + Response 429 tetap JS; di sini defaults,
// resolve limit per key, estimasi token, dan cek jendela
// sliding 60 detik (state masuk, state keluar).
// ═══════════════════════════════════════════════════════════════════

pub const RATE_LIMIT_DEFAULT_RPM: f64 = 120.0;
pub const RATE_LIMIT_DEFAULT_TPM: f64 = 200000.0;
pub const RATE_LIMIT_WINDOW_MS: f64 = 60_000.0;

/// Gabung defaults tersimpan (getRateLimitDefaults): rpm/tpm
/// finite >0 di-floor, selain itu default; enabled hanya false
/// bila persis false.
pub fn rate_limit_defaults_merge(stored: &Json) -> Json {
    let pick = |key: &str, fallback: f64| match stored.get(key) {
        Some(Json::Num(v)) if v.is_finite() && *v > 0.0 => v.floor(),
        _ => fallback,
    };
    obj(vec![
        ("rpm", n(pick("rpm", RATE_LIMIT_DEFAULT_RPM))),
        ("tpm", n(pick("tpm", RATE_LIMIT_DEFAULT_TPM))),
        (
            "enabled",
            Json::Bool(!matches!(stored.get("enabled"), Some(Json::Bool(false)))),
        ),
    ])
}

/// setRateLimitDefaults: field absen/null mempertahankan nilai
/// berjalan; rpm/tpm baru dijepit minimal 1 setelah floor
/// (Math.max(1, Math.floor(x)) — NaN tetap NaN di JS).
pub fn rate_limit_defaults_set(current: &Json, patch: &Json) -> Json {
    let pick_num = |key: &str| -> f64 {
        match patch.get(key) {
            None | Some(Json::Null) => current.get(key).map(js_number).unwrap_or(f64::NAN),
            Some(v) => {
                let floored = js_number(v).floor();
                if floored.is_nan() {
                    floored
                } else {
                    floored.max(1.0)
                }
            }
        }
    };
    let enabled = match patch.get("enabled") {
        None => current.get("enabled").map(|v| v.truthy()).unwrap_or(true),
        Some(v) => matches!(v, Json::Bool(true)),
    };
    obj(vec![
        ("rpm", n(pick_num("rpm"))),
        ("tpm", n(pick_num("tpm"))),
        ("enabled", Json::Bool(enabled)),
    ])
}

/// resolveKeyLimits(record, defaults).
pub fn resolve_key_limits(record: &Json, defaults: &Json) -> Json {
    let pick = |record_key: &str, default_key: &str| match record.get(record_key) {
        Some(Json::Num(v)) if v.is_finite() && *v > 0.0 => v.floor(),
        _ => defaults.get(default_key).map(js_number).unwrap_or(f64::NAN),
    };
    obj(vec![
        ("rpm", n(pick("rpmLimit", "rpm"))),
        ("tpm", n(pick("tpmLimit", "tpm"))),
    ])
}

/// estimateChatTokens(body): prompt chars/4 dibulatkan ke atas
/// + max_tokens. Panjang string = code unit UTF-16; bentuk lain
/// panjang JSON.stringify-nya.
pub fn estimate_chat_tokens(body: &Json) -> f64 {
    if body.as_obj().is_none() {
        return 0.0;
    }
    let src = body
        .get("messages")
        .filter(|v| !matches!(v, Json::Null))
        .or_else(|| body.get("input").filter(|v| !matches!(v, Json::Null)))
        .or_else(|| body.get("prompt").filter(|v| !matches!(v, Json::Null)));
    let chars = match src {
        None => 0.0,
        Some(Json::Str(text)) => js_len(text) as f64,
        Some(other) => js_len(&stringify(other)) as f64,
    };
    let max_tokens = body
        .get("max_tokens")
        .filter(|v| !matches!(v, Json::Null))
        .or_else(|| body.get("maxTokens").filter(|v| !matches!(v, Json::Null)))
        .map(js_number)
        .unwrap_or(0.0);
    let extra = if max_tokens.is_finite() {
        max_tokens.floor().max(0.0)
    } else {
        0.0
    };
    (chars / 4.0).ceil() + extra
}

/// checkRateLimit murni: state {rpm:[epochMs], tpmWindowStart,
/// tpmUsed} masuk; keluar hasil + state baru. Semantik persis:
/// rpm sliding (buang <= now-60s), tpm jendela tetap yang reset
/// bila windowStart <= now-60s, pelanggaran tidak mencatat.
pub fn check_rate_limit_window(
    state: &Json,
    limits: &Json,
    estimated_tokens: f64,
    now_ms: f64,
) -> Json {
    let rpm_limit = limits
        .get("rpm")
        .filter(|v| !matches!(v, Json::Null))
        .map(js_number)
        .unwrap_or(RATE_LIMIT_DEFAULT_RPM);
    let tpm_limit = limits
        .get("tpm")
        .filter(|v| !matches!(v, Json::Null))
        .map(js_number)
        .unwrap_or(RATE_LIMIT_DEFAULT_TPM);
    let window_start = now_ms - RATE_LIMIT_WINDOW_MS;
    let mut rpm: Vec<f64> = state
        .get("rpm")
        .and_then(|v| v.as_arr())
        .map(|items| {
            items
                .iter()
                .filter_map(|i| i.as_num())
                .filter(|t| *t > window_start)
                .collect()
        })
        .unwrap_or_default();
    let mut tpm_window_start = state
        .get("tpmWindowStart")
        .and_then(|v| v.as_num())
        .unwrap_or(0.0);
    let mut tpm_used = state.get("tpmUsed").and_then(|v| v.as_num()).unwrap_or(0.0);
    if tpm_window_start <= window_start {
        tpm_window_start = now_ms;
        tpm_used = 0.0;
    }
    let state_out = |rpm: &Vec<f64>, start: f64, used: f64| {
        obj(vec![
            ("rpm", Json::Arr(rpm.iter().map(|t| n(*t)).collect())),
            ("tpmWindowStart", n(start)),
            ("tpmUsed", n(used)),
        ])
    };
    if rpm.len() as f64 >= rpm_limit {
        let retry = ((rpm.first().copied().unwrap_or(now_ms) + RATE_LIMIT_WINDOW_MS - now_ms)
            / 1000.0)
            .ceil()
            .max(1.0);
        return obj(vec![
            ("allowed", Json::Bool(false)),
            ("kind", s("rpm")),
            ("limit", n(rpm_limit)),
            ("retryAfterSec", n(retry)),
            ("rpmUsed", n(rpm.len() as f64)),
            ("tpmUsed", n(tpm_used)),
            ("state", state_out(&rpm, tpm_window_start, tpm_used)),
        ]);
    }
    let est = if estimated_tokens.is_nan() {
        0.0
    } else {
        estimated_tokens.floor().max(0.0)
    };
    if est > 0.0 && tpm_used + est > tpm_limit {
        let retry = ((tpm_window_start + RATE_LIMIT_WINDOW_MS - now_ms) / 1000.0)
            .ceil()
            .max(1.0);
        return obj(vec![
            ("allowed", Json::Bool(false)),
            ("kind", s("tpm")),
            ("limit", n(tpm_limit)),
            ("retryAfterSec", n(retry)),
            ("rpmUsed", n(rpm.len() as f64)),
            ("tpmUsed", n(tpm_used)),
            ("state", state_out(&rpm, tpm_window_start, tpm_used)),
        ]);
    }
    rpm.push(now_ms);
    tpm_used += est;
    obj(vec![
        ("allowed", Json::Bool(true)),
        ("rpmUsed", n(rpm.len() as f64)),
        ("tpmUsed", n(tpm_used)),
        ("state", state_out(&rpm, tpm_window_start, tpm_used)),
    ])
}

/// Pesan 429 enforceV1RateLimit.
pub fn rate_limit_message(kind: &str, limit: f64, retry_after_sec: f64) -> String {
    if kind == "tpm" {
        format!(
            "Rate limit terlampaui (token/menit, batas {} token estimasi). Coba lagi setelah {} detik.",
            number_to_string(limit),
            number_to_string(retry_after_sec)
        )
    } else {
        format!(
            "Rate limit terlampaui (request/menit, batas {}). Coba lagi setelah {} detik.",
            number_to_string(limit),
            number_to_string(retry_after_sec)
        )
    }
}

// ═══════════════════════════════════════════════════════════════════
// Key rules sisa (keyRules.js getEffectiveKeyRules)
//
// Baca templat/record/config dari DB tetap JS; inti resolusinya
// di sini: gabung templat+key (irisan allow-list case-insensitive,
// min maxPower, key menang skalar), lalu fallback config lama
// (keyMaxPower/keyDefaultTier per hash) hanya mengisi yang absen.
// ═══════════════════════════════════════════════════════════════════

fn intersect_rule_lists(a: Option<&Json>, b: Option<&Json>) -> Option<Json> {
    let a_list = a.and_then(|v| v.as_arr());
    let b_list = b.and_then(|v| v.as_arr());
    match (a_list, b_list) {
        (None, None) => None,
        (None, Some(b)) => Some(Json::Arr(b.clone())),
        (Some(a), None) => Some(Json::Arr(a.clone())),
        (Some(a), Some(b)) => {
            let lowered_b: Vec<String> = b
                .iter()
                .map(|e| js_to_string(e).to_lowercase())
                .collect();
            Some(Json::Arr(
                a.iter()
                    .filter(|e| lowered_b.contains(&js_to_string(e).to_lowercase()))
                    .cloned()
                    .collect(),
            ))
        }
    }
}

/// mergeKeyRules bentuk JSON (sama semantik dengan key_rules.rs).
pub fn merge_key_rules_json(template: &Json, key: &Json) -> Json {
    let t = if template.truthy() { Some(template) } else { None };
    let k = if key.truthy() { Some(key) } else { None };
    if t.is_none() && k.is_none() {
        return Json::Null;
    }
    let mut out = Json::Obj(vec![]);
    for field in ["allowCombos", "allowModels", "allowTiers"] {
        let merged = intersect_rule_lists(
            t.and_then(|v| v.get(field)),
            k.and_then(|v| v.get(field)),
        );
        if let Some(list) = merged {
            out.set(field, list);
        }
    }
    let powers: Vec<f64> = [t, k]
        .into_iter()
        .flatten()
        .filter_map(|side| side.get("maxPower").and_then(|v| v.as_num()))
        .collect();
    if !powers.is_empty() {
        let min = powers.into_iter().fold(f64::INFINITY, |acc, p| {
            if acc.is_nan() || p.is_nan() {
                f64::NAN
            } else {
                acc.min(p)
            }
        });
        out.set("maxPower", n(min));
    }
    for field in ["defaultTier", "contextCompression", "chaosMode"] {
        let value = k
            .and_then(|v| v.get(field))
            .filter(|v| !matches!(v, Json::Null))
            .or_else(|| {
                t.and_then(|v| v.get(field))
                    .filter(|v| !matches!(v, Json::Null))
            });
        if let Some(value) = value {
            out.set(field, value.clone());
        }
    }
    if out.as_obj().map(|p| p.is_empty()).unwrap_or(true) {
        Json::Null
    } else {
        out
    }
}

/// Inti getEffectiveKeyRules. Input:
/// {templateRules, keyRules, templateName, templateFound,
///  includeNewRules, legacyMaxPower, legacyDefaultTier, hasKey}
/// templateRules/keyRules null bila absen; legacy* null bila
/// config lama tidak punya nilai untuk hash key ini.
pub fn effective_key_rules_core(input: &Json) -> Json {
    let include_new = !matches!(input.get("includeNewRules"), Some(Json::Bool(false)));
    let mut template_name = input
        .get("templateName")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    let template_rules = if include_new && template_name.is_some() {
        if matches!(input.get("templateFound"), Some(Json::Bool(false))) {
            template_name = None;
            Json::Null
        } else {
            input.get("templateRules").cloned().unwrap_or(Json::Null)
        }
    } else {
        Json::Null
    };
    let key_rules = if include_new {
        input.get("keyRules").cloned().unwrap_or(Json::Null)
    } else {
        Json::Null
    };
    let mut rules = merge_key_rules_json(&template_rules, &key_rules);
    let mut source = match (template_rules.truthy(), key_rules.truthy()) {
        (true, true) => "template+key",
        (true, false) => "template",
        (false, true) => "key",
        (false, false) => "none",
    };
    if input.get("hasKey").map(|v| v.truthy()).unwrap_or(false) {
        let legacy_max = input.get("legacyMaxPower").cloned().unwrap_or(Json::Null);
        let legacy_tier = input.get("legacyDefaultTier").cloned().unwrap_or(Json::Null);
        if !matches!(legacy_max, Json::Null) || !matches!(legacy_tier, Json::Null) {
            if rules.as_obj().is_none() {
                rules = Json::Obj(vec![]);
            }
            if rules.get("maxPower").is_none() && !matches!(legacy_max, Json::Null) {
                rules.set("maxPower", legacy_max);
            }
            if rules.get("defaultTier").is_none() && !matches!(legacy_tier, Json::Null) {
                rules.set("defaultTier", legacy_tier);
            }
            if source == "none" {
                source = "legacy";
            }
        }
    }
    let has_target_restriction = ["allowCombos", "allowModels"].iter().any(|field| {
        matches!(rules.get(field), Some(Json::Arr(items)) if !items.is_empty())
    });
    obj(vec![
        ("rules", rules),
        ("source", s(source)),
        (
            "templateName",
            template_name.map(|v| s(&v)).unwrap_or(Json::Null),
        ),
        ("hasTargetRestriction", Json::Bool(has_target_restriction)),
    ])
}

// ═══════════════════════════════════════════════════════════════════
// Dispatch + binding napi
//
// Satu pintu eval_op(op, inputJson) -> outputJson supaya wrapper
// JS dan tes standalone memakai jalur yang sama; binding #[napi]
// per operasi tipis di atasnya.
// ═══════════════════════════════════════════════════════════════════

fn input_num(input: &Json, key: &str, fallback: f64) -> f64 {
    input.get(key).map(js_number).unwrap_or(fallback)
}
fn input_str<'a>(input: &'a Json, key: &str) -> Option<&'a str> {
    input.get(key).and_then(|v| v.as_str())
}
fn input_json<'a>(input: &'a Json, key: &str) -> &'a Json {
    input.get(key).unwrap_or(&Json::Null)
}

/// Jalankan satu operasi murni. Input/output JSON.
pub fn eval_op(op: &str, input: &Json) -> Json {
    match op {
        // Routing config
        "defaultRoutingConfig" => default_routing_config(),
        "mergeRoutingConfig" => merge_routing_config(input_json(input, "stored")),
        "applyRoutingConfigPatch" => apply_routing_config_patch(
            input_json(input, "current"),
            input_json(input, "patch"),
        ),
        "validateRoutingConfigPatch" => validate_routing_config_patch(
            input_json(input, "patch"),
            input_json(input, "current"),
        ),
        "validateRoutingConfig" => validate_routing_config(input_json(input, "config")),
        "tierForScore" => s(tier_for_score(
            input_num(input, "score", f64::NAN),
            input_num(input, "lightMax", 40.0),
            input_num(input, "heavyMin", 70.0),
        )),
        "keywordHits" => keyword_hits(
            input_str(input, "text").unwrap_or(""),
            input_json(input, "keywords"),
        ),
        "scoreRequestCore" => score_request_core(
            input_json(input, "signals"),
            input_json(input, "config"),
        ),
        // Fallback/cooldown
        "getQuotaCooldown" => n(get_quota_cooldown(
            input_num(input, "backoffLevel", 0.0),
            input_num(input, "baseMs", BACKOFF_BASE_MS),
        )),
        "checkFallbackError" => check_fallback_error(
            input_num(input, "status", 0.0),
            input_json(input, "errorText"),
            input_num(input, "backoffLevel", 0.0),
            input_str(input, "provider"),
            input_num(input, "baseMs", BACKOFF_BASE_MS),
            input_str(input, "errorCode"),
        ),
        "isAccountUnavailable" => Json::Bool(is_account_unavailable(
            input.get("untilMs").and_then(|v| v.as_num()),
            input_num(input, "nowMs", 0.0),
        )),
        "earliestRateLimitedUntil" => earliest_rate_limited_until(
            input_json(input, "untilList"),
            input_num(input, "nowMs", 0.0),
        ),
        "formatRetryAfterMs" => s(&format_retry_after_ms(input_num(
            input,
            "diffMs",
            f64::NAN,
        ))),
        "modelLockKey" => s(&model_lock_key(input_str(input, "model"))),
        "isModelLockActive" => Json::Bool(is_model_lock_active(
            input_json(input, "connection"),
            input_str(input, "model"),
            input_num(input, "nowMs", 0.0),
        )),
        "earliestModelLockUntil" => earliest_model_lock_until(
            input_json(input, "connection"),
            input_num(input, "nowMs", 0.0),
        ),
        "clearModelLocksUpdate" => clear_model_locks_update(input_json(input, "connection")),
        "filterAvailableAccountIds" => filter_available_account_ids(
            input_json(input, "accounts"),
            input.get("excludeId"),
            input_num(input, "nowMs", 0.0),
        ),
        "resetAccountState" => reset_account_state(input_json(input, "account")),
        "applyErrorStateDecision" => apply_error_state_decision(
            input_json(input, "account"),
            input_num(input, "status", 0.0),
            input_json(input, "errorText"),
            input_num(input, "nowMs", 0.0),
            input_str(input, "errorCode"),
        ),
        // Combo
        "reorderByCapabilities" => reorder_by_capabilities(
            input_json(input, "models"),
            input_json(input, "required"),
            input_json(input, "capsByModel"),
        ),
        "detectRequiredCapabilities" => {
            detect_required_capabilities(input_json(input, "body"))
        }
        "normalizeStickyLimit" => {
            n(normalize_sticky_limit(input_json(input, "stickyLimit")))
        }
        "rotationStep" => rotation_step(
            input_json(input, "models"),
            input_str(input, "strategy"),
            input_json(input, "stickyLimit"),
            input_num(input, "index", 0.0),
            input_num(input, "consecutiveUseCount", 0.0),
        ),
        "comboModelsFromData" => combo_models_from_data(
            input_str(input, "modelStr").unwrap_or(""),
            input_json(input, "combosData"),
        ),
        "isZeroContentResponse" => {
            Json::Bool(is_zero_content_response(input_json(input, "data")))
        }
        "isNoRetryFinish" => Json::Bool(is_no_retry_finish(input_str(input, "finishReason"))),
        "smartComboDecision" => smart_combo_decision(input),
        "comboFailureDecision" => combo_failure_decision(
            input_num(input, "status", 0.0),
            input_json(input, "errorText"),
            input_str(input, "provider"),
            input_str(input, "errorCode"),
        ),
        "comboAllFailedDecision" => combo_all_failed_decision(
            input_str(input, "lastError"),
            input.get("lastStatus").and_then(|v| v.as_num()),
            input
                .get("hasRequestScoped")
                .map(|v| v.truthy())
                .unwrap_or(false),
            input.get("earliestRetryAfterMs").and_then(|v| v.as_num()),
            input_num(input, "nowMs", 0.0),
            input
                .get("hasPermanent")
                .map(|v| v.truthy())
                .unwrap_or(false),
        ),
        "extractPanelText" => s(&extract_panel_text(input_json(input, "json"))),
        "flattenToolHistory" => flatten_tool_history(input_json(input, "messages")),
        "buildJudgePrompt" => s(&build_judge_prompt(input_json(input, "answers"))),
        "fusionTuningResolve" => fusion_tuning_resolve(
            input_json(input, "panel"),
            input_str(input, "judgeModel"),
            input_json(input, "tuning"),
        ),
        "appendUserTurnKind" => s(append_user_turn_kind(input_json(input, "body"))),
        // Guardrails
        "parseJsonSchema" => parse_json_schema(input_json(input, "schema")),
        "validateJsonSchema" => validate_json_schema(
            input_json(input, "schema"),
            input_json(input, "value"),
        ),
        "checkGuardrails" => check_guardrails(
            input_str(input, "direction").unwrap_or("inbound"),
            input.get("enabled").map(|v| v.truthy()).unwrap_or(false),
            input_json(input, "schema"),
            input_json(input, "body"),
            input_str(input, "target").unwrap_or("body"),
        ),
        // Rate limit
        "rateLimitDefaultsMerge" => {
            rate_limit_defaults_merge(input_json(input, "stored"))
        }
        "rateLimitDefaultsSet" => rate_limit_defaults_set(
            input_json(input, "current"),
            input_json(input, "patch"),
        ),
        "resolveKeyLimits" => resolve_key_limits(
            input_json(input, "record"),
            input_json(input, "defaults"),
        ),
        "estimateChatTokens" => n(estimate_chat_tokens(input_json(input, "body"))),
        "checkRateLimitWindow" => check_rate_limit_window(
            input_json(input, "state"),
            input_json(input, "limits"),
            input_num(input, "estimatedTokens", 0.0),
            input_num(input, "nowMs", 0.0),
        ),
        "rateLimitMessage" => s(&rate_limit_message(
            input_str(input, "kind").unwrap_or("rpm"),
            input_num(input, "limit", 0.0),
            input_num(input, "retryAfterSec", 0.0),
        )),
        // Key rules sisa
        "mergeKeyRulesJson" => merge_key_rules_json(
            input_json(input, "templateRules"),
            input_json(input, "keyRules"),
        ),
        "effectiveKeyRulesCore" => effective_key_rules_core(input),
        _ => unsupported_marker(&format!("operasi tidak dikenal: {op}")),
    }
}

/// Pintu string untuk napi + tes standalone.
pub fn eval_op_json(op: &str, input_json: &str) -> String {
    match parse_json(input_json) {
        Ok(input) => stringify(&eval_op(op, &input)),
        Err(err) => stringify(&unsupported_marker(&format!("input bukan JSON: {}", err.0))),
    }
}

macro_rules! napi_op {
    ($name:ident, $op:literal) => {
        #[napi]
        pub fn $name(input_json: String) -> String {
            eval_op_json($op, &input_json)
        }
    };
}

napi_op!(cf_default_routing_config, "defaultRoutingConfig");
napi_op!(cf_merge_routing_config, "mergeRoutingConfig");
napi_op!(cf_apply_routing_config_patch, "applyRoutingConfigPatch");
napi_op!(cf_validate_routing_config_patch, "validateRoutingConfigPatch");
napi_op!(cf_validate_routing_config, "validateRoutingConfig");
napi_op!(cf_tier_for_score, "tierForScore");
napi_op!(cf_keyword_hits, "keywordHits");
napi_op!(cf_score_request_core, "scoreRequestCore");
napi_op!(cf_get_quota_cooldown, "getQuotaCooldown");
napi_op!(cf_check_fallback_error, "checkFallbackError");
napi_op!(cf_is_account_unavailable, "isAccountUnavailable");
napi_op!(cf_earliest_rate_limited_until, "earliestRateLimitedUntil");
napi_op!(cf_format_retry_after_ms, "formatRetryAfterMs");
napi_op!(cf_model_lock_key, "modelLockKey");
napi_op!(cf_is_model_lock_active, "isModelLockActive");
napi_op!(cf_earliest_model_lock_until, "earliestModelLockUntil");
napi_op!(cf_clear_model_locks_update, "clearModelLocksUpdate");
napi_op!(cf_filter_available_account_ids, "filterAvailableAccountIds");
napi_op!(cf_reset_account_state, "resetAccountState");
napi_op!(cf_apply_error_state_decision, "applyErrorStateDecision");
napi_op!(cf_reorder_by_capabilities, "reorderByCapabilities");
napi_op!(cf_detect_required_capabilities, "detectRequiredCapabilities");
napi_op!(cf_normalize_sticky_limit, "normalizeStickyLimit");
napi_op!(cf_rotation_step, "rotationStep");
napi_op!(cf_combo_models_from_data, "comboModelsFromData");
napi_op!(cf_is_zero_content_response, "isZeroContentResponse");
napi_op!(cf_is_no_retry_finish, "isNoRetryFinish");
napi_op!(cf_smart_combo_decision, "smartComboDecision");
napi_op!(cf_combo_failure_decision, "comboFailureDecision");
napi_op!(cf_combo_all_failed_decision, "comboAllFailedDecision");
napi_op!(cf_extract_panel_text, "extractPanelText");
napi_op!(cf_flatten_tool_history, "flattenToolHistory");
napi_op!(cf_build_judge_prompt, "buildJudgePrompt");
napi_op!(cf_fusion_tuning_resolve, "fusionTuningResolve");
napi_op!(cf_append_user_turn_kind, "appendUserTurnKind");
napi_op!(cf_parse_json_schema, "parseJsonSchema");
napi_op!(cf_validate_json_schema, "validateJsonSchema");
napi_op!(cf_check_guardrails, "checkGuardrails");
napi_op!(cf_rate_limit_defaults_merge, "rateLimitDefaultsMerge");
napi_op!(cf_rate_limit_defaults_set, "rateLimitDefaultsSet");
napi_op!(cf_resolve_key_limits, "resolveKeyLimits");
napi_op!(cf_estimate_chat_tokens, "estimateChatTokens");
napi_op!(cf_check_rate_limit_window, "checkRateLimitWindow");
napi_op!(cf_rate_limit_message, "rateLimitMessage");
napi_op!(cf_merge_key_rules_json, "mergeKeyRulesJson");
napi_op!(cf_effective_key_rules_core, "effectiveKeyRulesCore");

#[cfg(test)]
mod tests {
    use super::*;

    fn j(text: &str) -> Json {
        parse_json(text).expect("json tes valid")
    }
    fn eval(op: &str, input: &str) -> Json {
        eval_op(op, &j(input))
    }

    // ─── JSON ───────────────────────────────────────────────────────

    #[test]
    fn json_round_trip_and_duplicate_keys() {
        let value = j(r#"{"a":1,"b":[true,null,"x\n"],"a":2}"#);
        // Kunci duplikat: nilai terakhir, posisi pertama.
        assert_eq!(stringify(&value), r#"{"a":2,"b":[true,null,"x\n"]}"#);
        assert_eq!(j(r#""\u0041\ud83d\ude00""#), s("A\u{1F600}"));
        assert_eq!(stringify(&j("1e21")), "1e+21");
        assert_eq!(stringify(&j("0.000001")), "0.000001");
        assert_eq!(stringify(&j("0.0000001")), "1e-7");
        assert_eq!(stringify(&n(-0.0)), "0");
        assert!(parse_json("{").is_err());
        assert!(parse_json("[1,]").is_err());
        assert!(parse_json("01").is_err());
        assert!(parse_json("\"a\" b").is_err());
        assert_eq!(number_to_string(123.456), "123.456");
        assert_eq!(number_to_string(f64::NAN), "NaN");
        assert_eq!(js_number(&s(" 0x10 ")), 16.0);
        assert_eq!(js_number(&j("[5]")), 5.0);
        assert!(js_number(&j("[1,2]")).is_nan());
        assert_eq!(js_parse_int(&s(" 12px")), 12.0);
        assert!(js_parse_int(&s("px")).is_nan());
    }

    // ─── Regex ──────────────────────────────────────────────────────

    #[test]
    fn regex_subset_matches_js() {
        let cases: &[(&str, &str, bool)] = &[
            (r"^abc$", "abc", true),
            (r"^abc$", "xabc", false),
            (r"a.c", "axc", true),
            (r"a.c", "a\nc", false),
            (r"^\d{2,4}$", "123", true),
            (r"^\d{2,4}$", "12345", false),
            (r"^[a-z]+@[a-z]+\.[a-z]{2,}$", "a@b.co", true),
            (r"^(foo|bar)+$", "foobarfoo", true),
            (r"^(foo|bar)+$", "foobaz", false),
            (r"[^0-9]", "abc", true),
            (r"^[^0-9]+$", "abc1", false),
            (r"\bword\b", "a word here", true),
            (r"\bword\b", "swordfish", false),
            (r"a*?b", "aaab", true),
            (r"^(?:ab){2}$", "abab", true),
            (r"[]", "a", false),
            (r"[^]", "\n", true),
            (r"[\d\s]", " ", true),
            (r"a{,3}", "a{,3}", true), // literal di JS
            (r"\x41+", "AAA", true),
            (r"colou?r", "color", true),
            (r"^$", "", true),
            (r"a|", "b", true),
            (r"[\]]", "]", true),
            (r"[-a]+", "-a-", true),
            (r"[a-]+", "a-a", true),
            (r"\S+", "  x", true),
            (r"^\w+$", "a_B9", true),
            (r"^(a|ab)(c|bcd)$", "abcd", true),
            (r"^(a+)+$", "aaaa", true),
        ];
        for (pattern, text, expected) in cases {
            assert_eq!(
                regex_test_str(pattern, text),
                Ok(*expected),
                "pola {pattern} teks {text:?}"
            );
        }
    }

    #[test]
    fn regex_invalid_and_unsupported() {
        for pattern in ["a{2,1}", "a**", "[z-a]", "(", "a\\", "*a"] {
            assert!(
                matches!(compile_regex(pattern), Err(RegexError::Invalid(_))),
                "pola {pattern} harus Invalid"
            );
        }
        for pattern in [r"(?=a)b", r"(a)\1", r"\p{L}", r"(?<n>a)", r"\01"] {
            assert!(
                matches!(compile_regex(pattern), Err(RegexError::Unsupported(_))),
                "pola {pattern} harus Unsupported"
            );
        }
    }

    // ─── Guardrails ─────────────────────────────────────────────────

    #[test]
    fn guardrails_schema_check() {
        let ok = parse_json_schema(&j(r#"{"type":"object","required":["a"]}"#));
        assert_eq!(ok.get("ok"), Some(&Json::Bool(true)));
        let bad = parse_json_schema(&j(
            r#"{"$ref":"x","format":"email","type":"wat","required":"a","enum":[]}"#,
        ));
        let errors = bad.get("errors").and_then(|e| e.as_arr()).unwrap();
        assert_eq!(errors.len(), 5);
        assert_eq!(errors[0], s("$: $ref tidak didukung"));
        assert_eq!(errors[2], s("$: type tidak dikenal \"wat\""));
        let nested = parse_json_schema(&j(
            r#"{"properties":{"a":{"items":{"type":"nope"}}}}"#,
        ));
        assert_eq!(
            nested.get("errors").and_then(|e| e.as_arr()).unwrap()[0],
            s("$.properties.a.items: type tidak dikenal \"nope\"")
        );
        let pattern_bad = parse_json_schema(&j(r#"{"pattern":"a{2,1}"}"#));
        assert_eq!(
            pattern_bad.get("errors").and_then(|e| e.as_arr()).unwrap()[0],
            s("$: pattern bukan regex valid")
        );
        let unsupported = parse_json_schema(&j(r#"{"pattern":"(?=a)b"}"#));
        assert_eq!(unsupported.get("__cfUnsupported"), Some(&Json::Bool(true)));
    }

    #[test]
    fn guardrails_validate_values() {
        let schema = j(r#"{
            "type":"object","required":["name","age"],"additionalProperties":false,
            "properties":{
                "name":{"type":"string","minLength":2,"pattern":"^[a-z]+$"},
                "age":{"type":"integer","minimum":0,"maximum":150},
                "tags":{"type":"array","maxItems":2,"items":{"type":"string"}}
            }}"#);
        let good = validate_json_schema(&schema, &j(r#"{"name":"ab","age":3,"tags":["x"]}"#));
        assert_eq!(good.get("valid"), Some(&Json::Bool(true)));
        let bad = validate_json_schema(
            &schema,
            &j(r#"{"name":"A","age":200,"tags":["x",1,"y"],"extra":1}"#),
        );
        assert_eq!(bad.get("valid"), Some(&Json::Bool(false)));
        let messages: Vec<String> = bad
            .get("errors")
            .and_then(|e| e.as_arr())
            .unwrap()
            .iter()
            .map(|e| {
                format!(
                    "{} {}",
                    e.get("path").and_then(|p| p.as_str()).unwrap(),
                    e.get("message").and_then(|m| m.as_str()).unwrap()
                )
            })
            .collect();
        assert!(messages.contains(&"$.name panjang < minLength 2".to_owned()));
        assert!(messages.contains(&"$.name tidak cocok pattern ^[a-z]+$".to_owned()));
        assert!(messages.contains(&"$.age > maximum 150".to_owned()));
        assert!(messages.contains(&"$.tags item > maxItems 2".to_owned()));
        assert!(messages.contains(&"$.tags[1] expected string, dapat integer".to_owned()));
        assert!(messages
            .contains(&"$.extra additional property tidak diizinkan".to_owned()));
        let missing = validate_json_schema(&schema, &j("{}"));
        let errors = missing.get("errors").and_then(|e| e.as_arr()).unwrap();
        assert_eq!(errors.len(), 2);
        assert_eq!(
            errors[0].get("message"),
            Some(&s("missing required property \"name\""))
        );
    }

    #[test]
    fn guardrails_combinators_and_numbers() {
        let any = j(r#"{"anyOf":[{"type":"string"},{"type":"number"}]}"#);
        assert_eq!(
            validate_json_schema(&any, &j("true")).get("valid"),
            Some(&Json::Bool(false))
        );
        let one = j(r#"{"oneOf":[{"type":"number"},{"minimum":0}]}"#);
        let result = validate_json_schema(&one, &j("5"));
        assert_eq!(
            result.get("errors").and_then(|e| e.as_arr()).unwrap()[0]
                .get("message"),
            Some(&s("oneOf cocok 2, harus tepat 1"))
        );
        let not = j(r#"{"not":{"type":"string"}}"#);
        assert_eq!(
            validate_json_schema(&not, &j("\"x\"")).get("valid"),
            Some(&Json::Bool(false))
        );
        let multiple = j(r#"{"multipleOf":0.1}"#);
        assert_eq!(
            validate_json_schema(&multiple, &j("0.3")).get("valid"),
            Some(&Json::Bool(true))
        );
        let constant = j(r#"{"const":{"a":1}}"#);
        assert_eq!(
            validate_json_schema(&constant, &j(r#"{"a":1}"#)).get("valid"),
            Some(&Json::Bool(true))
        );
        let en = j(r#"{"enum":[1,"a",null]}"#);
        assert_eq!(
            validate_json_schema(&en, &j("\"b\"")).get("valid"),
            Some(&Json::Bool(false))
        );
        // Tipe integer juga lolos type number; sebaliknya tidak.
        assert_eq!(
            validate_json_schema(&j(r#"{"type":"number"}"#), &j("3")).get("valid"),
            Some(&Json::Bool(true))
        );
        assert_eq!(
            validate_json_schema(&j(r#"{"type":"integer"}"#), &j("3.5")).get("valid"),
            Some(&Json::Bool(false))
        );
    }

    #[test]
    fn guardrails_check_directions() {
        let schema = j(r#"{"type":"object","required":["x"]}"#);
        let skipped = check_guardrails("inbound", false, &schema, &j("{}"), "body");
        assert_eq!(skipped.get("skipped"), Some(&Json::Bool(true)));
        let inbound = check_guardrails("inbound", true, &schema, &j("{}"), "body");
        assert_eq!(inbound.get("valid"), Some(&Json::Bool(false)));
        assert_eq!(inbound.get("direction"), Some(&s("inbound")));
        let body = j(r#"{"choices":[{"message":{"content":"{\"x\":1}"}}]}"#);
        let outbound = check_guardrails("outbound", true, &schema, &body, "content");
        assert_eq!(outbound.get("valid"), Some(&Json::Bool(true)));
        let no_content = check_guardrails("outbound", true, &schema, &j("{}"), "content");
        assert_eq!(
            no_content.get("errors").and_then(|e| e.as_arr()).unwrap()[0]
                .get("message"),
            Some(&s("content tidak ada / bukan string"))
        );
        let bad_json = j(r#"{"choices":[{"message":{"content":"bukan json"}}]}"#);
        let outbound = check_guardrails("outbound", true, &schema, &bad_json, "content");
        assert_eq!(
            outbound.get("errors").and_then(|e| e.as_arr()).unwrap()[0]
                .get("message"),
            Some(&s("content bukan JSON valid"))
        );
    }

    // ─── Routing config ─────────────────────────────────────────────

    #[test]
    fn routing_config_defaults_and_merge() {
        let defaults = default_routing_config();
        assert_eq!(defaults.get("lightMax"), Some(&n(40.0)));
        assert_eq!(defaults.get("heavyMin"), Some(&n(70.0)));
        assert_eq!(defaults.get("judgeModel"), Some(&Json::Null));
        assert_eq!(
            defaults.get("recipes").and_then(|r| r.get("remotion-tts"))
                .and_then(|r| r.get("steps")).and_then(|st| st.as_arr())
                .map(|st| st.len()),
            Some(2)
        );
        // Stored bukan objek -> default utuh.
        assert_eq!(merge_routing_config(&Json::Null), defaults);
        assert_eq!(merge_routing_config(&s("rusak")), defaults);
        // Merge dangkal: kunci stored menimpa, sisanya default.
        let merged = merge_routing_config(&j(r#"{"lightMax":10,"baru":true}"#));
        assert_eq!(merged.get("lightMax"), Some(&n(10.0)));
        assert_eq!(merged.get("heavyMin"), Some(&n(70.0)));
        assert_eq!(merged.get("baru"), Some(&Json::Bool(true)));
        // Array di-spread jadi kunci indeks (perilaku JS).
        let merged = merge_routing_config(&j(r#"["a","b"]"#));
        assert_eq!(merged.get("0"), Some(&s("a")));
        assert_eq!(merged.get("1"), Some(&s("b")));
    }

    #[test]
    fn routing_config_patch_validation_route_rules() {
        let current = default_routing_config();
        let err = |patch: &str| {
            validate_routing_config_patch(&j(patch), &current)
                .get("error")
                .and_then(|e| e.as_str())
                .map(str::to_owned)
        };
        assert_eq!(err("[]").as_deref(), Some("body harus objek konfigurasi"));
        assert_eq!(
            err(r#"{"lightMax":80}"#).as_deref(),
            Some("ambang tidak valid: butuh 0 <= lightMax < heavyMin <= 100")
        );
        assert_eq!(
            err(r#"{"heavyMin":101}"#).as_deref(),
            Some("ambang tidak valid: butuh 0 <= lightMax < heavyMin <= 100")
        );
        assert_eq!(err(r#"{"lightMax":0,"heavyMin":100}"#), None);
        assert_eq!(
            err(r#"{"perRequestBudgetMicroUsd":0}"#).as_deref(),
            Some("perRequestBudgetMicroUsd harus > 0")
        );
        assert_eq!(
            err(r#"{"monthlyBudgetMicroUsd":-1}"#).as_deref(),
            Some("monthlyBudgetMicroUsd harus > 0")
        );
        assert_eq!(
            err(r#"{"chaosEnabled":"ya"}"#).as_deref(),
            Some("chaosEnabled harus boolean")
        );
        assert_eq!(
            err(r#"{"contextCompressionMode":"off"}"#).as_deref(),
            Some("contextCompressionMode harus lite/dedup/trim")
        );
        // Urutan route: ambang menang atas budget.
        assert_eq!(
            err(r#"{"perRequestBudgetMicroUsd":0,"lightMax":99}"#).as_deref(),
            Some("ambang tidak valid: butuh 0 <= lightMax < heavyMin <= 100")
        );
    }

    #[test]
    fn routing_config_patch_validation_derived() {
        let current = default_routing_config();
        let err = |patch: &str| {
            validate_routing_config_patch(&j(patch), &current)
                .get("error")
                .and_then(|e| e.as_str())
                .map(str::to_owned)
        };
        assert_eq!(err(r#"{"shadowMode":1}"#).as_deref(), Some("shadowMode harus boolean"));
        assert_eq!(
            err(r#"{"heavyKeywords":["ok",2]}"#).as_deref(),
            Some("heavyKeywords harus array string")
        );
        assert_eq!(err(r#"{"samplingRate":1.5}"#).as_deref(), Some("samplingRate harus angka 0-1"));
        assert_eq!(err(r#"{"samplingRate":0}"#), None);
        assert_eq!(
            err(r#"{"keyMaxPower":{"abc":11}}"#).as_deref(),
            Some("keyMaxPower harus objek hash -> power 1-10")
        );
        assert_eq!(
            err(r#"{"keyDefaultTier":{"abc":"ultra"}}"#).as_deref(),
            Some("keyDefaultTier harus objek hash -> light/medium/heavy")
        );
        assert_eq!(err(r#"{"autoTuneMode":"auto"}"#).as_deref(), Some("autoTuneMode harus suggest/apply"));
        assert_eq!(err(r#"{"judgeModel":null}"#), None);
        assert_eq!(err(r#"{"judgeModel":""}"#).as_deref(), Some("judgeModel harus string provider/model atau null"));
        assert_eq!(err(r#"{"maxAttempts":0}"#).as_deref(), Some("maxAttempts harus bilangan bulat >= 1"));
        assert_eq!(err(r#"{"maxEscalations":1.5}"#).as_deref(), Some("maxEscalations harus bilangan bulat >= 0"));
        assert_eq!(
            err(r#"{"midSessionLightChars":40000}"#).as_deref(),
            Some("midSessionLightChars harus < midSessionMediumChars")
        );
        assert_eq!(
            err(r#"{"recipes":{"r":{"steps":[]}}}"#).as_deref(),
            Some("recipes.r.steps tidak boleh kosong")
        );
        assert_eq!(
            err(r#"{"ladderExtra":[{"provider":"p"}]}"#).as_deref(),
            Some("ladderExtra[0].model harus string tidak kosong")
        );
        assert_eq!(err(r#"{"kunciBaruApaPun":123}"#), None);
        // Config penuh default lolos validasi penuh.
        assert_eq!(
            validate_routing_config(&j("{}")).get("ok"),
            Some(&Json::Bool(true))
        );
        assert_eq!(
            validate_routing_config(&default_routing_config()).get("ok"),
            Some(&Json::Bool(true))
        );
    }

    #[test]
    fn score_core_matches_scorer() {
        let config = default_routing_config();
        let signals = j(r#"{"text":"tolong refactor aplikasi ini","promptChars":27,"totalChars":27,"messageCount":1,"fileCount":0,"toolCallCount":0,"hasTools":false}"#);
        let result = score_request_core(&signals, &config);
        // 15 (pendek) + 30 (2 keyword berat) = 45 -> medium.
        assert_eq!(result.get("score"), Some(&n(45.0)));
        assert_eq!(result.get("tier"), Some(&s("medium")));
        assert_eq!(
            result.get("heavyHits"),
            Some(&Json::Arr(vec![s("aplikasi"), s("refactor")]))
        );
        let light = score_request_core(
            &j(r#"{"text":"jelasin apa itu","promptChars":15,"totalChars":15,"messageCount":1,"fileCount":0,"toolCallCount":0,"hasTools":false}"#),
            &config,
        );
        // 15 - 24 (2 keyword ringan, cap) -> 0.
        assert_eq!(light.get("score"), Some(&n(0.0)));
        assert_eq!(light.get("tier"), Some(&s("light")));
        assert_eq!(tier_for_score(39.0, 40.0, 70.0), "light");
        assert_eq!(tier_for_score(40.0, 40.0, 70.0), "medium");
        assert_eq!(tier_for_score(70.0, 40.0, 70.0), "heavy");
        assert_eq!(tier_for_score(f64::NAN, 40.0, 70.0), "heavy");
    }

    // ─── Fallback/cooldown ──────────────────────────────────────────

    #[test]
    fn quota_cooldown_backoff() {
        assert_eq!(get_quota_cooldown(0.0, BACKOFF_BASE_MS), 2000.0);
        assert_eq!(get_quota_cooldown(1.0, BACKOFF_BASE_MS), 2000.0);
        assert_eq!(get_quota_cooldown(2.0, BACKOFF_BASE_MS), 4000.0);
        assert_eq!(get_quota_cooldown(3.0, BACKOFF_BASE_MS), 8000.0);
        assert_eq!(get_quota_cooldown(15.0, BACKOFF_BASE_MS), BACKOFF_MAX_MS);
        assert_eq!(get_quota_cooldown(2.0, 0.0), 4000.0); // base rusak -> default
        assert_eq!(get_quota_cooldown(2.0, 500.0), 1000.0);
        assert!(get_quota_cooldown(f64::NAN, BACKOFF_BASE_MS).is_nan());
    }

    #[test]
    fn fallback_error_rules() {
        let decide = |status: f64, text: &str, provider: Option<&str>| {
            check_fallback_error(status, &s(text), 0.0, provider, BACKOFF_BASE_MS, None)
        };
        // Teks menang atas status.
        let d = decide(400.0, "Rate limit exceeded", None);
        assert_eq!(d.get("shouldFallback"), Some(&Json::Bool(true)));
        assert_eq!(d.get("newBackoffLevel"), Some(&n(1.0)));
        assert_eq!(d.get("cooldownMs"), Some(&n(2000.0)));
        let d = decide(503.0, "no credentials available", None);
        assert_eq!(d.get("cooldownMs"), Some(&n(COOLDOWN_LONG_MS)));
        assert_eq!(d.get("modelScoped"), Some(&Json::Bool(false)));
        // Provider-specific hanya untuk provider itu.
        let d = decide(400.0, "model is degraded", Some("nvidia"));
        assert_eq!(d.get("modelScoped"), Some(&Json::Bool(true)));
        assert_eq!(d.get("cooldownMs"), Some(&n(900000.0)));
        let d = decide(400.0, "model is degraded", Some("openai"));
        assert_eq!(d.get("requestScoped"), Some(&Json::Bool(true)));
        // Status rules.
        assert_eq!(decide(401.0, "", None).get("cooldownMs"), Some(&n(COOLDOWN_LONG_MS)));
        assert_eq!(decide(429.0, "", None).get("newBackoffLevel"), Some(&n(1.0)));
        // 4xx request-scoped.
        let d = decide(400.0, "context length exceeded", None);
        assert_eq!(d.get("shouldFallback"), Some(&Json::Bool(false)));
        assert_eq!(d.get("requestScoped"), Some(&Json::Bool(true)));
        assert_eq!(decide(422.0, "bad", None).get("requestScoped"), Some(&Json::Bool(true)));
        // 404 kena status rule, bukan request-scoped.
        assert_eq!(decide(404.0, "nope", None).get("shouldFallback"), Some(&Json::Bool(true)));
        // Tak dikenal -> transien.
        assert_eq!(decide(500.0, "boom", None).get("cooldownMs"), Some(&n(TRANSIENT_COOLDOWN_MS)));
        assert_eq!(decide(503.0, "", None).get("cooldownMs"), Some(&n(TRANSIENT_COOLDOWN_MS)));
        // Level backoff dijepit 15.
        let d = check_fallback_error(429.0, &s(""), 99.0, None, BACKOFF_BASE_MS, None);
        assert_eq!(d.get("newBackoffLevel"), Some(&n(15.0)));
    }

    #[test]
    fn cooldown_helpers() {
        assert!(is_account_unavailable(Some(2000.0), 1000.0));
        assert!(!is_account_unavailable(Some(1000.0), 1000.0));
        assert!(!is_account_unavailable(None, 1000.0));
        assert_eq!(
            earliest_rate_limited_until(&j("[500,3000,2000,null]"), 1000.0),
            n(2000.0)
        );
        assert_eq!(earliest_rate_limited_until(&j("[500]"), 1000.0), Json::Null);
        assert_eq!(format_retry_after_ms(0.0), "reset after 0s");
        assert_eq!(format_retry_after_ms(1500.0), "reset after 2s");
        assert_eq!(format_retry_after_ms(150_000.0), "reset after 2m 30s");
        assert_eq!(format_retry_after_ms(3_661_000.0), "reset after 1h 1m 1s");
        assert_eq!(format_retry_after_ms(120_000.0), "reset after 2m");
        assert_eq!(model_lock_key(Some("gpt-5")), "modelLock_gpt-5");
        assert_eq!(model_lock_key(None), "modelLock___all");
        let conn = j(r#"{"modelLock_a":5000,"modelLock___all":3000,"lain":1}"#);
        assert!(is_model_lock_active(&conn, Some("a"), 1000.0));
        assert!(is_model_lock_active(&conn, Some("b"), 1000.0)); // __all
        assert!(!is_model_lock_active(&conn, Some("a"), 6000.0));
        assert_eq!(earliest_model_lock_until(&conn, 1000.0), n(3000.0));
        assert_eq!(
            clear_model_locks_update(&conn),
            j(r#"{"modelLock_a":null,"modelLock___all":null}"#)
        );
        let accounts = j(r#"[
            {"id":"a","rateLimitedUntilMs":5000},
            {"id":"b","rateLimitedUntilMs":500},
            {"id":"c"}]"#);
        assert_eq!(
            filter_available_account_ids(&accounts, None, 1000.0),
            j(r#"["b","c"]"#)
        );
        assert_eq!(
            filter_available_account_ids(&accounts, Some(&s("b")), 1000.0),
            j(r#"["c"]"#)
        );
    }

    #[test]
    fn account_state_decisions() {
        let account = j(r#"{"id":"a","backoffLevel":1,"status":"active","rateLimitedUntil":"x"}"#);
        let reset = reset_account_state(&account);
        assert_eq!(reset.get("backoffLevel"), Some(&n(0.0)));
        assert_eq!(reset.get("status"), Some(&s("active")));
        assert_eq!(reset.get("rateLimitedUntil"), Some(&Json::Null));
        let applied = apply_error_state_decision(&account, 429.0, &s("rate limit"), 10_000.0, None);
        assert_eq!(applied.get("cooldownMs"), Some(&n(4000.0)));
        assert_eq!(applied.get("newBackoffLevel"), Some(&n(2.0)));
        let out = applied.get("account").unwrap();
        assert_eq!(out.get("rateLimitedUntilMs"), Some(&n(14_000.0)));
        assert_eq!(out.get("status"), Some(&s("error")));
        // 400 request-scoped: cooldown 0 -> tidak dikunci.
        let applied = apply_error_state_decision(&account, 400.0, &s("bad request"), 10_000.0, None);
        assert_eq!(applied.get("cooldownMs"), Some(&n(0.0)));
        assert_eq!(
            applied.get("account").unwrap().get("rateLimitedUntilMs"),
            Some(&Json::Null)
        );
    }

    // ─── Combo ──────────────────────────────────────────────────────

    #[test]
    fn combo_capabilities() {
        let body = j(r#"{"messages":[
            {"role":"user","content":"lama"},
            {"role":"assistant","content":"ok"},
            {"role":"user","content":[{"type":"image_url","image_url":{"url":"x"}}]}
        ]}"#);
        assert_eq!(detect_required_capabilities(&body), j(r#"["vision"]"#));
        // Media riwayat lama tidak mengunci combo.
        let body = j(r#"{"messages":[
            {"role":"user","content":[{"type":"image_url"}]},
            {"role":"assistant","content":"ok"},
            {"role":"user","content":"teks saja"}
        ]}"#);
        assert_eq!(detect_required_capabilities(&body), j("[]"));
        let body = j(r#"{"messages":[{"role":"user","content":[{"type":"file"}]}]}"#);
        assert_eq!(detect_required_capabilities(&body), j(r#"["pdf"]"#));
        let body = j(r#"{"contents":[{"role":"user","parts":[{"inlineData":{"mimeType":"audio/mpeg"}}]}]}"#);
        assert_eq!(detect_required_capabilities(&body), j(r#"["audioInput"]"#));
        // Reorder: tier 0 semua cap, tier 1 hard saja, tier 2 sisa.
        let models = j(r#"["a/m1","b/m2","c/m3"]"#);
        let caps = j(r#"{"a/m1":{},"b/m2":{"vision":true},"c/m3":{"vision":true,"search":true}}"#);
        let required = j(r#"["vision","search"]"#);
        assert_eq!(
            reorder_by_capabilities(&models, &required, &caps),
            j(r#"["c/m3","b/m2","a/m1"]"#)
        );
        assert_eq!(reorder_by_capabilities(&models, &j("[]"), &caps), models);
    }

    #[test]
    fn combo_rotation_and_models() {
        let models = j(r#"["a","b","c"]"#);
        let step = rotation_step(&models, Some("round-robin"), &n(1.0), 0.0, 0.0);
        assert_eq!(step.get("rotated"), Some(&models));
        assert_eq!(step.get("nextIndex"), Some(&n(1.0)));
        let step = rotation_step(&models, Some("round-robin"), &s("2"), 1.0, 0.0);
        assert_eq!(step.get("rotated"), Some(&j(r#"["b","c","a"]"#)));
        assert_eq!(step.get("nextIndex"), Some(&n(1.0)));
        assert_eq!(step.get("nextConsecutiveUseCount"), Some(&n(1.0)));
        let step = rotation_step(&models, Some("round-robin"), &n(2.0), 1.0, 1.0);
        assert_eq!(step.get("nextIndex"), Some(&n(2.0)));
        assert_eq!(step.get("nextConsecutiveUseCount"), Some(&n(0.0)));
        let step = rotation_step(&models, Some("fallback"), &n(1.0), 1.0, 0.0);
        assert_eq!(step.get("rotated"), Some(&models));
        assert_eq!(normalize_sticky_limit(&s("3x")), 3.0);
        assert_eq!(normalize_sticky_limit(&s("x")), 1.0);
        assert_eq!(normalize_sticky_limit(&n(0.0)), 1.0);
        let combos = j(r#"{"combos":[{"name":"Main","models":["a/m","b/m"]}]}"#);
        assert_eq!(combo_models_from_data("Main", &combos), j(r#"["a/m","b/m"]"#));
        assert_eq!(combo_models_from_data("a/m", &combos), Json::Null);
        assert_eq!(combo_models_from_data("Lain", &combos), Json::Null);
    }

    #[test]
    fn combo_zero_content() {
        assert!(is_zero_content_response(&j(r#"{"choices":[]}"#)));
        assert!(is_zero_content_response(
            &j(r#"{"choices":[{"message":{"content":""},"finish_reason":"in_progress"}]}"#)
        ));
        assert!(!is_zero_content_response(
            &j(r#"{"choices":[{"message":{"content":""},"finish_reason":"stop"}]}"#)
        ));
        assert!(!is_zero_content_response(
            &j(r#"{"choices":[{"message":{"content":"halo"},"finish_reason":"stop"}]}"#)
        ));
        assert!(!is_zero_content_response(
            &j(r#"{"choices":[{"message":{"tool_calls":[{"id":"1"}]},"finish_reason":"tool_calls"}]}"#)
        ));
        assert!(is_zero_content_response(&j(r#"{"content":[],"stop_reason":null}"#)));
        assert!(!is_zero_content_response(
            &j(r#"{"content":[{"type":"text","text":"halo"}],"stop_reason":"end_turn"}"#)
        ));
        assert!(!is_zero_content_response(&j("{}")));
        assert!(is_no_retry_finish(Some("content_filter")));
        assert!(is_no_retry_finish(Some("CONTENT_FILTER")));
        assert!(!is_no_retry_finish(Some("stop")));
        assert!(!is_no_retry_finish(None));
    }

    #[test]
    fn combo_smart_decision() {
        let base = |extra: &str| {
            let mut input = j(r#"{"models":["a","b","c"],"smartPolicy":"smart","sessionSticky":true,"sessionId":"s1","confidenceThreshold":0.8,"hasResolver":true}"#);
            for (k, v) in j(extra).as_obj().unwrap() {
                input.set(k, v.clone());
            }
            smart_combo_decision(&input)
        };
        // Tanpa sticky: pilihan resolver dipakai + sticky diset.
        let d = base(r#"{"choice":"b","confidence":0.9}"#);
        assert_eq!(d.get("action"), Some(&s("select")));
        assert_eq!(d.get("rotated"), Some(&j(r#"["b","a","c"]"#)));
        assert_eq!(d.get("setStickyModel"), Some(&s("b")));
        // Keyakinan rendah: urutan asli.
        let d = base(r#"{"choice":"b","confidence":0.5}"#);
        assert_eq!(d.get("action"), Some(&s("below-threshold")));
        assert_eq!(d.get("rotated"), Some(&j(r#"["a","b","c"]"#)));
        // Sticky + tugas berubah meyakinkan: switch.
        let d = base(r#"{"stickyModel":"a","choice":"c","confidence":0.95}"#);
        assert_eq!(d.get("action"), Some(&s("switch")));
        assert_eq!(d.get("rotated"), Some(&j(r#"["c","a","b"]"#)));
        // Sticky + ragu: retain.
        let d = base(r#"{"stickyModel":"a","choice":"c","confidence":0.5}"#);
        assert_eq!(d.get("action"), Some(&s("retain")));
        assert_eq!(d.get("rotated"), Some(&j(r#"["a","b","c"]"#)));
        // Strict mengunci.
        let mut input = j(r#"{"models":["a","b"],"smartPolicy":"strict","sessionId":"s","stickyModel":"b","hasResolver":true,"choice":"a","confidence":1}"#);
        input.set("sessionSticky", Json::Bool(true));
        let d = smart_combo_decision(&input);
        assert_eq!(d.get("action"), Some(&s("strict-lock")));
        assert_eq!(d.get("rotated"), Some(&j(r#"["b","a"]"#)));
        // Probabilitas mengurutkan sisa.
        let d = base(r#"{"choice":"b","confidence":0.9,"probabilities":{"a":0.1,"c":0.7}}"#);
        assert_eq!(d.get("rotated"), Some(&j(r#"["b","c","a"]"#)));
    }

    #[test]
    fn combo_failure_and_all_failed() {
        let d = combo_failure_decision(503.0, &s("overloaded"), None, None);
        // Backoff cooldown 2000 <= 5000 + status transien -> tunggu.
        assert_eq!(d.get("action"), Some(&s("next")));
        assert_eq!(d.get("waitMs"), Some(&n(2000.0)));
        let d = combo_failure_decision(500.0, &s("boom"), None, None);
        assert_eq!(d.get("waitMs"), Some(&n(0.0)));
        let d = combo_failure_decision(400.0, &s("bad"), None, None);
        assert_eq!(d.get("action"), Some(&s("next-request-scoped")));
        let all = combo_all_failed_decision(Some("no credentials"), Some(401.0), false, None, 0.0, false);
        assert_eq!(all.get("status"), Some(&n(503.0)));
        let all = combo_all_failed_decision(Some("boom"), Some(500.0), false, Some(150_000.0), 0.0, false);
        assert_eq!(all.get("status"), Some(&n(500.0)));
        assert_eq!(all.get("retryHuman"), Some(&s("reset after 2m 30s")));
        let all = combo_all_failed_decision(Some("bad"), Some(400.0), true, None, 0.0, false);
        assert_eq!(all.get("action"), Some(&s("return-request-scoped")));
        // Permanen: 403 + kode terstruktur, cooldown 0, menang di akhir.
        let d = combo_failure_decision(
            403.0,
            &s("model not in your plan"),
            None,
            Some("model_not_allowed"),
        );
        assert_eq!(d.get("permanent"), Some(&Json::Bool(true)));
        assert_eq!(d.get("cooldownMs"), Some(&n(0.0)));
        assert_eq!(d.get("action"), Some(&s("next")));
        // Spoof teks bebas tanpa kode: bukan permanen, lock lama.
        let d = combo_failure_decision(403.0, &s("model_not_allowed"), None, None);
        assert_eq!(d.get("permanent"), None);
        assert_eq!(d.get("cooldownMs"), Some(&n(COOLDOWN_LONG_MS)));
        let all = combo_all_failed_decision(
            Some("denied"),
            Some(403.0),
            true,
            None,
            0.0,
            true,
        );
        assert_eq!(all.get("action"), Some(&s("return-permanent")));
    }

    #[test]
    fn combo_panel_and_fusion() {
        assert_eq!(
            extract_panel_text(&j(r#"{"choices":[{"message":{"content":"halo"}}]}"#)),
            "halo"
        );
        assert_eq!(
            extract_panel_text(&j(r#"{"content":[{"type":"text","text":"claude"}]}"#)),
            "claude"
        );
        assert_eq!(
            extract_panel_text(&j(r#"{"candidates":[{"content":{"parts":[{"text":"ge"},{"text":"mini"}]}}]}"#)),
            "gemini"
        );
        assert_eq!(
            extract_panel_text(&j(r#"{"output":[{"content":[{"type":"output_text","text":"resp"}]}]}"#)),
            "resp"
        );
        assert_eq!(extract_panel_text(&j("{}")), "");
        let prompt = build_judge_prompt(&j(r#"[{"text":"satu"},{"text":"dua"}]"#));
        assert!(prompt.contains("[Source 1]\nsatu"));
        assert!(prompt.contains("[Source 2]\ndua"));
        assert!(prompt.contains("2 expert models"));
        let tuning = fusion_tuning_resolve(&j(r#"["a","b"]"#), None, &j("{}"));
        assert_eq!(tuning.get("minPanel"), Some(&n(2.0)));
        assert_eq!(tuning.get("judge"), Some(&s("a")));
        assert_eq!(tuning.get("panelHardTimeoutMs"), Some(&n(90000.0)));
        let tuning = fusion_tuning_resolve(
            &j(r#"["a","b","c"]"#),
            Some(" judge "),
            &j(r#"{"minPanel":9}"#),
        );
        assert_eq!(tuning.get("minPanel"), Some(&n(3.0)));
        assert_eq!(tuning.get("judge"), Some(&s("judge")));
        assert_eq!(append_user_turn_kind(&j(r#"{"input":[]}"#)), "input");
        assert_eq!(append_user_turn_kind(&j(r#"{"contents":[]}"#)), "contents");
        assert_eq!(append_user_turn_kind(&j("{}")), "messages-new");
    }

    #[test]
    fn flatten_tool_history_cases() {
        let messages = j(r#"[
            {"role":"user","content":"hai"},
            {"role":"assistant","content":"","tool_calls":[{"function":{"name":"cari"}}]},
            {"role":"tool","content":"hasil"},
            {"role":"assistant","content":[{"type":"text","text":"cek"},{"type":"tool_use","name":"ambil"}]},
            {"role":"user","content":[{"type":"tool_result","content":"data"}]}
        ]"#);
        let flat = flatten_tool_history(&messages);
        let list = flat.as_arr().unwrap();
        assert_eq!(list[1].get("content"), Some(&s("[Called tools: cari]")));
        assert_eq!(list[1].get("tool_calls"), None);
        assert_eq!(list[2].get("role"), Some(&s("assistant")));
        assert_eq!(list[2].get("content"), Some(&s("[Tool result: hasil]")));
        assert_eq!(list[3].get("content"), Some(&s("cek\n[Called tools: ambil]")));
        assert_eq!(list[4].get("content"), Some(&s("[Tool result: data]")));
    }

    // ─── Rate limit ─────────────────────────────────────────────────

    #[test]
    fn rate_limit_defaults_and_limits() {
        assert_eq!(
            rate_limit_defaults_merge(&Json::Null),
            j(r#"{"rpm":120,"tpm":200000,"enabled":true}"#)
        );
        assert_eq!(
            rate_limit_defaults_merge(&j(r#"{"rpm":10.9,"tpm":0,"enabled":false}"#)),
            j(r#"{"rpm":10,"tpm":200000,"enabled":false}"#)
        );
        let current = j(r#"{"rpm":120,"tpm":200000,"enabled":true}"#);
        assert_eq!(
            rate_limit_defaults_set(&current, &j(r#"{"rpm":0}"#)),
            j(r#"{"rpm":1,"tpm":200000,"enabled":true}"#)
        );
        assert_eq!(
            rate_limit_defaults_set(&current, &j(r#"{"enabled":false}"#))
                .get("enabled"),
            Some(&Json::Bool(false))
        );
        assert_eq!(
            resolve_key_limits(&j(r#"{"rpmLimit":5}"#), &current),
            j(r#"{"rpm":5,"tpm":200000}"#)
        );
        assert_eq!(
            resolve_key_limits(&j(r#"{"rpmLimit":null,"tpmLimit":-1}"#), &current),
            j(r#"{"rpm":120,"tpm":200000}"#)
        );
    }

    #[test]
    fn rate_limit_estimate_and_window() {
        assert_eq!(estimate_chat_tokens(&j(r#"{"prompt":"12345678"}"#)), 2.0);
        assert_eq!(
            estimate_chat_tokens(&j(r#"{"messages":[{"role":"user","content":"hai"}],"max_tokens":10}"#)),
            // JSON.stringify messages 33 char -> ceil(33/4)=9 + 10.
            19.0
        );
        assert_eq!(estimate_chat_tokens(&j("{}")), 0.0);
        assert_eq!(estimate_chat_tokens(&Json::Null), 0.0);

        let limits = j(r#"{"rpm":2,"tpm":100}"#);
        let state = j(r#"{"rpm":[],"tpmWindowStart":0,"tpmUsed":0}"#);
        let first = check_rate_limit_window(&state, &limits, 10.0, 100_000.0);
        assert_eq!(first.get("allowed"), Some(&Json::Bool(true)));
        assert_eq!(first.get("rpmUsed"), Some(&n(1.0)));
        let state = first.get("state").unwrap().clone();
        let second = check_rate_limit_window(&state, &limits, 10.0, 101_000.0);
        assert_eq!(second.get("allowed"), Some(&Json::Bool(true)));
        let state = second.get("state").unwrap().clone();
        let third = check_rate_limit_window(&state, &limits, 10.0, 102_000.0);
        assert_eq!(third.get("allowed"), Some(&Json::Bool(false)));
        assert_eq!(third.get("kind"), Some(&s("rpm")));
        assert_eq!(third.get("retryAfterSec"), Some(&n(58.0)));
        // Setelah jendela lewat, lolos lagi dan tpm reset.
        let later = check_rate_limit_window(&state, &limits, 10.0, 200_000.0);
        assert_eq!(later.get("allowed"), Some(&Json::Bool(true)));
        assert_eq!(later.get("tpmUsed"), Some(&n(10.0)));
        // TPM: estimasi melewati sisa.
        let state = j(r#"{"rpm":[],"tpmWindowStart":100000,"tpmUsed":95}"#);
        let blocked = check_rate_limit_window(&state, &limits, 10.0, 110_000.0);
        assert_eq!(blocked.get("kind"), Some(&s("tpm")));
        assert_eq!(blocked.get("retryAfterSec"), Some(&n(50.0)));
        assert_eq!(
            rate_limit_message("tpm", 100.0, 50.0),
            "Rate limit terlampaui (token/menit, batas 100 token estimasi). Coba lagi setelah 50 detik."
        );
    }

    // ─── Key rules sisa ─────────────────────────────────────────────

    #[test]
    fn effective_key_rules_resolution() {
        // Templat + key: irisan, min power, key menang skalar.
        let result = eval(
            "effectiveKeyRulesCore",
            r#"{"templateRules":{"allowCombos":["Main","Cadangan"],"maxPower":8,"defaultTier":"light"},
                "keyRules":{"allowCombos":["MAIN"],"maxPower":5},
                "templateName":"tim","templateFound":true,"includeNewRules":true,
                "legacyMaxPower":null,"legacyDefaultTier":null,"hasKey":true}"#,
        );
        assert_eq!(result.get("source"), Some(&s("template+key")));
        let rules = result.get("rules").unwrap();
        assert_eq!(rules.get("allowCombos"), Some(&j(r#"["Main"]"#)));
        assert_eq!(rules.get("maxPower"), Some(&n(5.0)));
        assert_eq!(rules.get("defaultTier"), Some(&s("light")));
        assert_eq!(result.get("hasTargetRestriction"), Some(&Json::Bool(true)));
        // Hanya legacy.
        let result = eval(
            "effectiveKeyRulesCore",
            r#"{"templateRules":null,"keyRules":null,"templateName":null,
                "templateFound":false,"includeNewRules":true,
                "legacyMaxPower":6,"legacyDefaultTier":"medium","hasKey":true}"#,
        );
        assert_eq!(result.get("source"), Some(&s("legacy")));
        assert_eq!(result.get("rules").unwrap().get("maxPower"), Some(&n(6.0)));
        // Flag mati: aturan baru diabaikan, legacy tetap.
        let result = eval(
            "effectiveKeyRulesCore",
            r#"{"templateRules":null,"keyRules":{"maxPower":3},"templateName":null,
                "templateFound":false,"includeNewRules":false,
                "legacyMaxPower":6,"legacyDefaultTier":null,"hasKey":true}"#,
        );
        assert_eq!(result.get("source"), Some(&s("legacy")));
        assert_eq!(result.get("rules").unwrap().get("maxPower"), Some(&n(6.0)));
        // Templat terhapus: nama jadi null.
        let result = eval(
            "effectiveKeyRulesCore",
            r#"{"templateRules":null,"keyRules":null,"templateName":"hilang",
                "templateFound":false,"includeNewRules":true,
                "legacyMaxPower":null,"legacyDefaultTier":null,"hasKey":false}"#,
        );
        assert_eq!(result.get("templateName"), Some(&Json::Null));
        assert_eq!(result.get("source"), Some(&s("none")));
        assert_eq!(result.get("rules"), Some(&Json::Null));
        // Legacy tidak menimpa aturan eksplisit.
        let result = eval(
            "effectiveKeyRulesCore",
            r#"{"templateRules":null,"keyRules":{"maxPower":3},"templateName":null,
                "templateFound":false,"includeNewRules":true,
                "legacyMaxPower":9,"legacyDefaultTier":"heavy","hasKey":true}"#,
        );
        assert_eq!(result.get("source"), Some(&s("key")));
        assert_eq!(result.get("rules").unwrap().get("maxPower"), Some(&n(3.0)));
        assert_eq!(
            result.get("rules").unwrap().get("defaultTier"),
            Some(&s("heavy"))
        );
    }

    #[test]
    fn eval_op_dispatch_and_unknown() {
        assert_eq!(
            eval("tierForScore", r#"{"score":10,"lightMax":40,"heavyMin":70}"#),
            s("light")
        );
        let unknown = eval("tidakAda", "{}");
        assert_eq!(unknown.get("__cfUnsupported"), Some(&Json::Bool(true)));
        let bad = eval_op_json("tierForScore", "{rusak");
        assert!(bad.contains("__cfUnsupported"));
    }
}
