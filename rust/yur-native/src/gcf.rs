//! R2 unit 3a — encode GCF (gcf.js `encodeGcf`): array JSON of
//! objects -> header kolom sekali + baris pipe-delimited.
//!
//! Yang menyeberang adalah teks JSON (`JSON.stringify(rows)` dari
//! wrapper JS); di sini JSON itu di-parse lalu di-encode dengan
//! semantik JS persis: kunci diurutkan per code unit UTF-16,
//! `String(number)`, `needsQuote` memakai `Number(string)`, dan
//! attachment `^<json>` adalah `JSON.stringify` kompak urutan kunci
//! asli. Wrapper JS menjatuhkan baris yang tidak setia JSON
//! (undefined/function/BigInt/NaN/Infinity/surrogate tunggal/toJSON)
//! ke fallback sebelum menyeberang, jadi parser ini hanya melihat
//! JSON sah hasil stringify.

use crate::js::{cmp_utf16, is_js_whitespace, js_trim, json_escape, number_from_string, number_to_string};

pub const GCF_PROFILE_LINE: &str = "GCF profile=generic";
const UNSAFE_KEYS: [&str; 3] = ["__proto__", "constructor", "prototype"];
const MAX_DEPTH: usize = 512;

#[derive(Debug, Clone, PartialEq)]
enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Vec<(String, Value)>),
}

impl Value {
    fn is_scalar(&self) -> bool {
        matches!(self, Value::Null | Value::Bool(_) | Value::Num(_) | Value::Str(_))
    }
}

// ─── Parser JSON (input hasil JSON.stringify) ────────────────────────────

struct Parser<'a> {
    text: &'a str,
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn parse(text: &'a str) -> Result<Value, String> {
        let mut p = Parser { text, bytes: text.as_bytes(), pos: 0 };
        let v = p.value(0)?;
        p.ws();
        if p.pos != p.bytes.len() {
            return Err("gcf: trailing data".to_owned());
        }
        Ok(v)
    }

    fn ws(&mut self) {
        while self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\n' | b'\r') {
            self.pos += 1;
        }
    }

    fn peek(&mut self) -> Result<u8, String> {
        self.ws();
        self.bytes.get(self.pos).copied().ok_or_else(|| "gcf: unexpected end".to_owned())
    }

    fn value(&mut self, depth: usize) -> Result<Value, String> {
        if depth > MAX_DEPTH {
            return Err("gcf: too deep".to_owned());
        }
        match self.peek()? {
            b'{' => {
                self.pos += 1;
                let mut obj = Vec::new();
                if self.peek()? == b'}' {
                    self.pos += 1;
                    return Ok(Value::Obj(obj));
                }
                loop {
                    let key = match self.value(depth + 1)? {
                        Value::Str(s) => s,
                        _ => return Err("gcf: object key not string".to_owned()),
                    };
                    if self.peek()? != b':' {
                        return Err("gcf: expected :".to_owned());
                    }
                    self.pos += 1;
                    let val = self.value(depth + 1)?;
                    // JSON.parse: kunci duplikat, yang terakhir menang,
                    // posisi yang pertama. (stringify tidak menghasilkannya,
                    // tapi parser tetap setia.)
                    if let Some(slot) = obj.iter_mut().find(|(k, _)| *k == key) {
                        slot.1 = val;
                    } else {
                        obj.push((key, val));
                    }
                    match self.peek()? {
                        b',' => self.pos += 1,
                        b'}' => {
                            self.pos += 1;
                            return Ok(Value::Obj(obj));
                        }
                        _ => return Err("gcf: expected , or }".to_owned()),
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                let mut arr = Vec::new();
                if self.peek()? == b']' {
                    self.pos += 1;
                    return Ok(Value::Arr(arr));
                }
                loop {
                    arr.push(self.value(depth + 1)?);
                    match self.peek()? {
                        b',' => self.pos += 1,
                        b']' => {
                            self.pos += 1;
                            return Ok(Value::Arr(arr));
                        }
                        _ => return Err("gcf: expected , or ]".to_owned()),
                    }
                }
            }
            b'"' => Ok(Value::Str(self.string()?)),
            b't' => self.literal("true", Value::Bool(true)),
            b'f' => self.literal("false", Value::Bool(false)),
            b'n' => self.literal("null", Value::Null),
            _ => self.number(),
        }
    }

    fn literal(&mut self, word: &str, value: Value) -> Result<Value, String> {
        if self.bytes[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            Ok(value)
        } else {
            Err("gcf: bad literal".to_owned())
        }
    }

    fn number(&mut self) -> Result<Value, String> {
        let start = self.pos;
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
        {
            self.pos += 1;
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "gcf: bad number".to_owned())?;
        text.parse::<f64>()
            .map(Value::Num)
            .map_err(|_| "gcf: bad number".to_owned())
    }

    fn hex4(&mut self) -> Result<u32, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("gcf: bad \\u escape".to_owned());
        }
        let text = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
            .map_err(|_| "gcf: bad \\u escape".to_owned())?;
        self.pos += 4;
        u32::from_str_radix(text, 16).map_err(|_| "gcf: bad \\u escape".to_owned())
    }

    fn string(&mut self) -> Result<String, String> {
        // self.bytes[self.pos] == '"'
        self.pos += 1;
        let mut out = String::new();
        loop {
            let byte = *self.bytes.get(self.pos).ok_or("gcf: unterminated string")?;
            match byte {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = *self.bytes.get(self.pos).ok_or("gcf: bad escape")?;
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
                            let unit = self.hex4()?;
                            if (0xD800..0xDC00).contains(&unit) {
                                // Pasangan surrogate wajib; tunggal = fallback JS.
                                if self.bytes[self.pos..].starts_with(b"\\u") {
                                    self.pos += 2;
                                    let low = self.hex4()?;
                                    if (0xDC00..0xE000).contains(&low) {
                                        let cp = 0x10000
                                            + ((unit - 0xD800) << 10)
                                            + (low - 0xDC00);
                                        out.push(char::from_u32(cp).ok_or("gcf: bad code point")?);
                                        continue;
                                    }
                                }
                                return Err("gcf: lone surrogate".to_owned());
                            }
                            if (0xDC00..0xE000).contains(&unit) {
                                return Err("gcf: lone surrogate".to_owned());
                            }
                            out.push(char::from_u32(unit).ok_or("gcf: bad code point")?);
                        }
                        _ => return Err("gcf: bad escape".to_owned()),
                    }
                }
                _ => {
                    // Salin satu char UTF-8 utuh (input &str sah;
                    // jangan validasi ulang sisa input — kuadratik).
                    let c = self.text[self.pos..]
                        .chars()
                        .next()
                        .ok_or("gcf: unterminated string")?;
                    out.push(c);
                    self.pos += c.len_utf8();
                }
            }
        }
    }
}

// ─── Encode (cermin gcf.js) ──────────────────────────────────────────────

fn needs_quote(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    if s.chars().any(|c| matches!(c, '|' | ',' | '"' | '\'')) || s != js_trim(s) {
        return true;
    }
    if s.chars().any(|c| (c as u32) < 0x20) {
        return true;
    }
    if s.starts_with(['~', '-', '^', '=']) || s.starts_with(".[") {
        return true;
    }
    if s == "true" || s == "false" {
        return true;
    }
    // Di JS: !Number.isNaN(Number(s)) && s.trim() !== ""
    number_from_string(s).is_some() && !js_trim(s).is_empty()
}

fn format_scalar(v: &Value) -> String {
    match v {
        Value::Null => "-".to_owned(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
        Value::Num(n) => {
            let s = number_to_string(*n);
            if s.contains(['.', 'e', 'E']) {
                s
            } else {
                format!("{s}.0")
            }
        }
        Value::Str(s) => {
            if needs_quote(s) {
                json_escape(s)
            } else {
                s.clone()
            }
        }
        _ => unreachable!("format_scalar hanya untuk skalar"),
    }
}

/// `JSON.stringify` kompak: urutan kunci asli, angka JS, escape JS.
fn json_stringify(v: &Value) -> String {
    match v {
        Value::Null => "null".to_owned(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
        Value::Num(n) => {
            if n.is_finite() {
                number_to_string(*n)
            } else {
                "null".to_owned()
            }
        }
        Value::Str(s) => json_escape(s),
        Value::Arr(items) => {
            let inner: Vec<String> = items.iter().map(json_stringify).collect();
            format!("[{}]", inner.join(","))
        }
        Value::Obj(pairs) => {
            let inner: Vec<String> = pairs
                .iter()
                .map(|(k, val)| format!("{}:{}", json_escape(k), json_stringify(val)))
                .collect();
            format!("{{{}}}", inner.join(","))
        }
    }
}

enum Cell {
    Scalar(Value),
    Array(Vec<Value>),
    Attach(Value),
}

/// Map JS: `set` kunci yang sudah ada menimpa nilai, posisi tetap.
fn flat_set(flat: &mut Vec<(String, Cell)>, path: String, cell: Cell) {
    if let Some(slot) = flat.iter_mut().find(|(k, _)| *k == path) {
        slot.1 = cell;
    } else {
        flat.push((path, cell));
    }
}

fn flatten_value(path: &str, v: &Value, allow_descend: bool, flat: &mut Vec<(String, Cell)>) {
    match v {
        Value::Obj(pairs) => {
            if !allow_descend || pairs.is_empty() {
                flat_set(flat, path.to_owned(), Cell::Attach(v.clone()));
                return;
            }
            let mut sorted: Vec<&(String, Value)> = pairs.iter().collect();
            sorted.sort_by(|a, b| cmp_utf16(&a.0, &b.0));
            for (k, val) in sorted {
                flatten_value(
                    &format!("{path}>{k}"),
                    val,
                    !UNSAFE_KEYS.contains(&k.as_str()),
                    flat,
                );
            }
        }
        Value::Arr(items) => {
            if items.iter().all(Value::is_scalar) {
                flat_set(flat, path.to_owned(), Cell::Array(items.clone()));
            } else {
                flat_set(flat, path.to_owned(), Cell::Attach(v.clone()));
            }
        }
        _ => flat_set(flat, path.to_owned(), Cell::Scalar(v.clone())),
    }
}

fn render_cell(cell: &Cell) -> String {
    match cell {
        Cell::Scalar(v) => format_scalar(v),
        Cell::Array(items) => {
            let inner: Vec<String> = items.iter().map(format_scalar).collect();
            format!(".[{}]:{}", items.len(), inner.join(","))
        }
        Cell::Attach(v) => format!("^{}", json_stringify(v)),
    }
}

/// Encode rows (teks JSON array-of-objects) -> blok GCF.
/// Err bila bentuknya bukan itu — wrapper JS jatuh ke fallback
/// (yang melempar TypeError persis seperti gcf.js asli).
pub fn encode_gcf_json(json: &str) -> Result<String, String> {
    let rows = match Parser::parse(json)? {
        Value::Arr(rows) if rows.iter().all(|r| matches!(r, Value::Obj(_))) => rows,
        _ => return Err("gcf: rows must be an array of objects".to_owned()),
    };
    let mut flats: Vec<Vec<(String, Cell)>> = Vec::with_capacity(rows.len());
    for row in &rows {
        let Value::Obj(pairs) = row else { unreachable!("sudah diperiksa") };
        let mut flat = Vec::new();
        let mut sorted: Vec<&(String, Value)> = pairs.iter().collect();
        sorted.sort_by(|a, b| cmp_utf16(&a.0, &b.0));
        for (k, val) in sorted {
            flatten_value(k, val, !UNSAFE_KEYS.contains(&k.as_str()), &mut flat);
        }
        flats.push(flat);
    }
    let mut cols: Vec<String> = Vec::new();
    for flat in &flats {
        for (col, _) in flat {
            if !cols.contains(col) {
                cols.push(col.clone());
            }
        }
    }
    let header_cols: Vec<String> = cols
        .iter()
        .map(|c| format_scalar(&Value::Str(c.clone())))
        .collect();
    let mut lines = vec![
        GCF_PROFILE_LINE.to_owned(),
        format!("## [{}]{{{}}}", rows.len(), header_cols.join(",")),
    ];
    for flat in &flats {
        let cells: Vec<String> = cols
            .iter()
            .map(|c| match flat.iter().find(|(k, _)| k == c) {
                Some((_, cell)) => render_cell(cell),
                None => "~".to_owned(),
            })
            .collect();
        lines.push(cells.join("|"));
    }
    Ok(lines.join("\n"))
}

// is_js_whitespace dipakai js_trim; rujukan eksplisit supaya maksudnya jelas.
#[allow(dead_code)]
fn _ws_anchor(c: char) -> bool {
    is_js_whitespace(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_basic_rows() {
        let out = encode_gcf_json(r#"[{"id":1,"name":"a"},{"id":2,"name":"b","extra":null}]"#)
            .expect("encode");
        assert_eq!(
            out,
            "GCF profile=generic\n## [2]{id,name,extra}\n1.0|a|~\n2.0|b|-"
        );
    }

    #[test]
    fn encode_nested_array_attach_unsafe() {
        let out = encode_gcf_json(
            r#"[{"a":{"b":1},"tags":["x","y"],"__proto__":{"p":1},"empty":{},"objs":[{"z":1}]}]"#,
        )
        .expect("encode");
        assert_eq!(
            out,
            "GCF profile=generic\n## [1]{__proto__,a>b,empty,objs,tags}\n^{\"p\":1}|1.0|^{ }|^[{\"z\":1}]|.[2]:x,y"
                .replace("^{ }", "^{}")
        );
    }

    #[test]
    fn encode_quoting_and_numbers() {
        let out = encode_gcf_json(
            r#"[{"a":"true","b":"42","c":"x|y","d":1e21,"e":0.5,"f":"-lead","g":""}]"#,
        )
        .expect("encode");
        assert_eq!(
            out,
            "GCF profile=generic\n## [1]{a,b,c,d,e,f,g}\n\"true\"|\"42\"|\"x|y\"|1e+21|0.5|\"-lead\"|\"\""
        );
    }

    #[test]
    fn encode_rejects_non_rows() {
        assert!(encode_gcf_json("{}").is_err());
        assert!(encode_gcf_json("[1,2]").is_err());
        assert!(encode_gcf_json("bukan json").is_err());
        assert_eq!(
            encode_gcf_json("[]").expect("kosong"),
            "GCF profile=generic\n## [0]{}"
        );
    }
}
