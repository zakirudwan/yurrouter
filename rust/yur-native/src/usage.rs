//! R6 — usage / pricing / quota aggregation (4 Des 2026).
//!
//! Port logika MURNI dari empat sumber:
//! - `open-sse/providers/pricing.js` — tabel harga asli (MODEL /
//!   PROVIDER / PATTERN, ditranskrip apa adanya dan diverifikasi
//!   per-entri oleh korpus paritas), rantai fallback
//!   `getPricingForModel`, `isFreeModel`, `matchPattern`,
//!   `formatCost`, `calculateCostFromTokens`.
//! - `src/lib/db/repos/usageRepo.js` — AGREGASI saja: `maskApiKey`,
//!   `apiKeyBucketKey`, `aggregateEntryToDay`, inti agregasi
//!   `getUsageStats` (mode harian + mode live 24h/today, overlay
//!   lastUsed), bucket `last10Minutes`, dedup recent requests,
//!   active requests, dan inti `getChartData` (today/24h/all/
//!   7d/30d/60d). Query DB, emitter, timer, dan ring tetap JS.
//! - `src/lib/yur/quotaPool.js` — inti murni `getPoolUsage`,
//!   keputusan reservasi `reserveQuota` (tanpa transaksi DB),
//!   agregasi reservasi aktif, `estimateRequestTokens` (termasuk
//!   `collectSignals`/`extractPromptText` scorer.js), dan filter
//!   anggota quotaShared. Transaksi/DB tetap JS.
//! - `src/lib/yur/freeRankings.js` — inti murni `buildFreeRankings`
//!   (join per kunci ternormalisasi, universe, urutan, rank,
//!   summary), `round`, plus dependensi murninya:
//!   `aggregateDecayedRollupRows`/`scoreFreeModel`/
//!   `mapAuthenticityVerdict` (freeScore.js; matematika Wilson/
//!   latensi/peluruhan/kombinasi dipakai ulang dari free_score.rs
//!   R4) dan `quotaSummary` (strategies.js, dengan `nowMs`
//!   eksplisit menggantikan `Date.now()` internalnya).
//!
//! Yang TETAP di JS (wrapper `src/lib/yur/usageNative.js`):
//! kanonikalisasi provider dari registry (`canonicalProviderId` —
//! kunci yang menyeberang ke sini sudah ternormalisasi), zona
//! waktu lokal (offset menit diteruskan eksplisit), koersi tipe
//! liar, dan semua I/O. Fallback JS di usageNative.js identik;
//! korpus paritasnya `tests/unit/native-usage.test.js`.
//!
//! Bentuk penyeberangan: agregasi kompleks memakai JSON-in/
//! JSON-out (pola encodeGcfJson R2) di atas `Value` di bawah —
//! objek mempertahankan urutan sisip + urutan kunci integer
//! ala JS, dan helper semantik JS (`||`, truthiness, `Number()`,
//! `String()`, template literal) meniru ECMAScript untuk nilai
//! yang setia JSON. Input yang tidak setia JSON (undefined,
//! NaN/Infinity, -0, BigInt, toJSON, siklus, surrogate tunggal),
//! kunci warisan prototipe (`constructor`, `__proto__`, …) pada
//! agregasi berbasis objek polos, dan kunci peringkat di luar
//! alfabet aman localeCompare digerbang wrapper JS ke fallback —
//! perilaku tepinya di sana persis kode asli.
//!
//! Wiring (dilakukan parent, file ini tidak menyentuh lib.rs):
//! tambahkan `pub mod usage;` di lib.rs — wrapper `#[napi]` di
//! bawah modul ini mendaftarkan dirinya sendiri dengan nama
//! `usage*` (usageIsFreeModel, usageGetPricingForModel, …),
//! jadi tidak ada re-export lain yang dibutuhkan.

use std::cmp::Ordering;

use napi_derive::napi;
use sha2::{Digest, Sha256};

use super::free_score;
use super::js::{cmp_utf16, js_trim, json_escape, number_from_string, number_to_string};

// ─── Nilai JSON + semantik JS ────────────────────────────────────────────

/// Nilai setia JSON. Objek = daftar pasangan berurutan sisip;
/// kunci duplikat mempertahankan posisi pertama, nilai terakhir
/// (semantik objek JS / JSON.parse).
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Value>),
    Obj(Vec<(String, Value)>),
}

impl Value {
    pub fn obj(pairs: Vec<(String, Value)>) -> Value {
        let mut out: Vec<(String, Value)> = Vec::with_capacity(pairs.len());
        for (k, v) in pairs {
            set_field_in(&mut out, &k, v);
        }
        Value::Obj(out)
    }

    /// `value[key]` untuk objek; undefined (None) selain itu.
    /// Array: `length` dan indeks kanonik ikut terbaca seperti JS.
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(pairs) => pairs.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
            Value::Arr(items) => {
                if key == "length" {
                    // Panjang array tidak bisa dipinjam sebagai Value;
                    // pemanggil yang butuh memakai len() langsung.
                    None
                } else {
                    canonical_index(key).and_then(|i| items.get(i))
                }
            }
            // String: indeks/length tidak dipakai agregasi;
            // undefined di sini, pemanggil memakai utf16_len.
            Value::Str(_) => None,
            _ => None,
        }
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut Value> {
        match self {
            Value::Obj(pairs) => pairs
                .iter_mut()
                .rev()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v),
            _ => None,
        }
    }

    /// Tetapkan field objek (buat bila belum ada, posisi sisip
    /// dipertahankan bila sudah ada — semantik `obj[key] = v`).
    pub fn set(&mut self, key: &str, value: Value) {
        if let Value::Obj(pairs) = self {
            set_field_in(pairs, key, value);
        }
    }

    pub fn is_obj(&self) -> bool {
        matches!(self, Value::Obj(_))
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    /// Truthiness JS untuk nilai setia JSON.
    pub fn truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Num(n) => *n != 0.0 && !n.is_nan(),
            Value::Str(s) => !s.is_empty(),
            Value::Arr(_) | Value::Obj(_) => true,
        }
    }

    /// `Number(value)` JS untuk nilai setia JSON: null -> 0,
    /// bool -> 1/0, string -> tata bahasa StringNumericLiteral,
    /// array -> Number(join(",")) rekursif lewat String(array),
    /// objek polos -> NaN.
    pub fn to_number(&self) -> f64 {
        match self {
            Value::Null => 0.0,
            Value::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            Value::Num(n) => *n,
            Value::Str(s) => number_from_string(s).unwrap_or(f64::NAN),
            Value::Arr(_) => number_from_string(&self.to_js_string()).unwrap_or(f64::NAN),
            Value::Obj(_) => f64::NAN,
        }
    }

    /// `String(value)` JS untuk nilai setia JSON (template literal
    /// memakai konversi yang sama). Objek polos -> "[object Object]",
    /// array -> join(",") dengan null -> "".
    pub fn to_js_string(&self) -> String {
        match self {
            Value::Null => "null".to_owned(),
            Value::Bool(b) => b.to_string(),
            Value::Num(n) => number_to_string(*n),
            Value::Str(s) => s.clone(),
            Value::Arr(items) => items
                .iter()
                .map(|v| match v {
                    Value::Null => String::new(),
                    other => other.to_js_string(),
                })
                .collect::<Vec<_>>()
                .join(","),
            Value::Obj(_) => "[object Object]".to_owned(),
        }
    }

    /// Entri objek dalam urutan `Object.entries` JS: kunci indeks
    /// integer kanonik (0..=2^32-2) menaik dulu, lalu kunci lain
    /// menurut urutan sisip.
    pub fn entries_js_order(&self) -> Vec<(&String, &Value)> {
        let Value::Obj(pairs) = self else {
            return Vec::new();
        };
        let mut indexed: Vec<(u32, &String, &Value)> = Vec::new();
        let mut rest: Vec<(&String, &Value)> = Vec::new();
        for (k, v) in pairs {
            match canonical_index(k) {
                Some(i) if i <= (u32::MAX - 1) as usize => indexed.push((i as u32, k, v)),
                _ => rest.push((k, v)),
            }
        }
        indexed.sort_by_key(|(i, _, _)| *i);
        indexed
            .into_iter()
            .map(|(_, k, v)| (k, v))
            .chain(rest)
            .collect()
    }
}

fn set_field_in(pairs: &mut Vec<(String, Value)>, key: &str, value: Value) {
    if let Some(slot) = pairs.iter_mut().find(|(k, _)| k == key) {
        slot.1 = value;
    } else {
        pairs.push((key.to_owned(), value));
    }
}

/// Indeks array kanonik JS: "0", atau digit tanpa nol di depan.
fn canonical_index(key: &str) -> Option<usize> {
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if key.len() > 1 && key.starts_with('0') {
        return None;
    }
    key.parse::<usize>().ok()
}

/// `a || b` atas Option<Value>: undefined (None) dan nilai falsy
/// jatuh ke b. Mengembalikan klon supaya pemanggil bebas mutasi.
fn or_value(a: Option<&Value>, b: Value) -> Value {
    match a {
        Some(v) if v.truthy() => v.clone(),
        _ => b,
    }
}

/// `Number(x || 0)` pola yang berulang di agregasi asli.
fn num_or_zero(v: Option<&Value>) -> f64 {
    match v {
        Some(value) if value.truthy() => value.to_number(),
        _ => 0.0,
    }
}

fn num(v: f64) -> Value {
    Value::Num(v)
}

fn string(v: &str) -> Value {
    Value::Str(v.to_owned())
}

fn opt_num(v: Option<f64>) -> Value {
    match v {
        Some(n) => Value::Num(n),
        None => Value::Null,
    }
}

fn opt_string(v: Option<&str>) -> Value {
    match v {
        Some(s) => Value::Str(s.to_owned()),
        None => Value::Null,
    }
}

/// `Math.max`/`Math.min` JS menyebarkan NaN (pola stats.rs).
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `Math.round` JS: setengah selalu ke atas.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

// ─── Parser + serializer JSON ────────────────────────────────────────────

/// Parser JSON ketat (RFC 8259) untuk nilai yang menyeberang dari
/// `JSON.stringify` wrapper JS. Kedalaman dibatasi seperti
/// isJsonFaithful di native.js (400) supaya stack aman.
pub fn parse_json(text: &str) -> Result<Value, String> {
    let bytes = text.as_bytes();
    let mut parser = JsonParser { bytes, pos: 0 };
    parser.skip_ws();
    let value = parser.parse_value(0)?;
    parser.skip_ws();
    if parser.pos != bytes.len() {
        return Err(format!("json: sisa tak terduga di byte {}", parser.pos));
    }
    Ok(value)
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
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

    fn expect(&mut self, byte: u8) -> Result<(), String> {
        if self.peek() == Some(byte) {
            self.pos += 1;
            Ok(())
        } else {
            Err(format!("json: mengharap {:?} di byte {}", byte as char, self.pos))
        }
    }

    fn parse_value(&mut self, depth: usize) -> Result<Value, String> {
        if depth > 400 {
            return Err("json: terlalu dalam".to_owned());
        }
        match self.peek() {
            Some(b'n') => self.parse_literal("null", Value::Null),
            Some(b't') => self.parse_literal("true", Value::Bool(true)),
            Some(b'f') => self.parse_literal("false", Value::Bool(false)),
            Some(b'"') => Ok(Value::Str(self.parse_string()?)),
            Some(b'[') => {
                self.pos += 1;
                let mut items = Vec::new();
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                    return Ok(Value::Arr(items));
                }
                loop {
                    self.skip_ws();
                    items.push(self.parse_value(depth + 1)?);
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b']') => {
                            self.pos += 1;
                            return Ok(Value::Arr(items));
                        }
                        _ => return Err(format!("json: array rusak di byte {}", self.pos)),
                    }
                }
            }
            Some(b'{') => {
                self.pos += 1;
                let mut pairs: Vec<(String, Value)> = Vec::new();
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                    return Ok(Value::Obj(pairs));
                }
                loop {
                    self.skip_ws();
                    let key = self.parse_string()?;
                    self.skip_ws();
                    self.expect(b':')?;
                    self.skip_ws();
                    let value = self.parse_value(depth + 1)?;
                    set_field_in(&mut pairs, &key, value);
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => {
                            self.pos += 1;
                            return Ok(Value::Obj(pairs));
                        }
                        _ => return Err(format!("json: objek rusak di byte {}", self.pos)),
                    }
                }
            }
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            _ => Err(format!("json: nilai tak dikenal di byte {}", self.pos)),
        }
    }

    fn parse_literal(&mut self, literal: &str, value: Value) -> Result<Value, String> {
        if self.bytes[self.pos..].starts_with(literal.as_bytes()) {
            self.pos += literal.len();
            Ok(value)
        } else {
            Err(format!("json: literal rusak di byte {}", self.pos))
        }
    }

    fn parse_number(&mut self) -> Result<Value, String> {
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
            _ => return Err(format!("json: angka rusak di byte {start}")),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("json: pecahan rusak di byte {start}"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("json: eksponen rusak di byte {start}"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "json: angka bukan utf8".to_owned())?;
        text.parse::<f64>()
            .map(Value::Num)
            .map_err(|_| format!("json: angka tak terbaca {text}"))
    }

    fn parse_hex4(&mut self) -> Result<u32, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("json: \\u terpotong".to_owned());
        }
        let text = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
            .map_err(|_| "json: \\u bukan utf8".to_owned())?;
        let value =
            u32::from_str_radix(text, 16).map_err(|_| format!("json: \\u rusak {text}"))?;
        self.pos += 4;
        Ok(value)
    }

    fn parse_string(&mut self) -> Result<String, String> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let byte = self
                .peek()
                .ok_or_else(|| "json: string tak tertutup".to_owned())?;
            match byte {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = self
                        .peek()
                        .ok_or_else(|| "json: escape terpotong".to_owned())?;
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
                            let first = self.parse_hex4()?;
                            if (0xD800..0xDC00).contains(&first) {
                                // Pasangan surrogate: JSON.stringify
                                // hanya mengeluarkan ini untuk karakter
                                // astral; surrogate tunggal digerbang
                                // wrapper JS ke fallback.
                                if self.bytes[self.pos..].starts_with(b"\\u") {
                                    self.pos += 2;
                                    let second = self.parse_hex4()?;
                                    if (0xDC00..0xE000).contains(&second) {
                                        let cp = 0x10000
                                            + ((first - 0xD800) << 10)
                                            + (second - 0xDC00);
                                        out.push(
                                            char::from_u32(cp)
                                                .ok_or_else(|| "json: code point rusak".to_owned())?,
                                        );
                                    } else {
                                        return Err("json: surrogate tunggal".to_owned());
                                    }
                                } else {
                                    return Err("json: surrogate tunggal".to_owned());
                                }
                            } else if (0xDC00..0xE000).contains(&first) {
                                return Err("json: surrogate tunggal".to_owned());
                            } else {
                                out.push(
                                    char::from_u32(first)
                                        .ok_or_else(|| "json: code point rusak".to_owned())?,
                                );
                            }
                        }
                        _ => return Err(format!("json: escape tak dikenal \\{}", esc as char)),
                    }
                }
                0x00..=0x1F => return Err("json: kontrol mentah di string".to_owned()),
                _ => {
                    // Salin run utuh (lihat translator.rs: from_utf8
                    // sisa-input per char = O(n^2)).
                    let start = self.pos;
                    while matches!(self.peek(), Some(b) if b >= 0x20 && b != b'"' && b != b'\\') {
                        self.pos += 1;
                    }
                    out.push_str(
                        std::str::from_utf8(&self.bytes[start..self.pos])
                            .map_err(|_| "json: string bukan utf8".to_owned())?,
                    );
                }
            }
        }
    }
}

/// `JSON.stringify(value)` untuk nilai setia JSON: kunci objek
/// urutan JS, angka `String(number)` (NaN/Infinity -> null,
/// persis JSON.stringify), string di-escape ala JSON.stringify.
pub fn stringify_json(value: &Value) -> String {
    let mut out = String::new();
    write_json(value, &mut out);
    out
}

fn write_json(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Num(n) => {
            if n.is_finite() {
                out.push_str(&number_to_string(*n));
            } else {
                out.push_str("null");
            }
        }
        Value::Str(s) => out.push_str(&json_escape(s)),
        Value::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Value::Obj(_) => {
            out.push('{');
            for (i, (k, v)) in value.entries_js_order().into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&json_escape(k));
                out.push(':');
                write_json(v, out);
            }
            out.push('}');
        }
    }
}

// ─── Tabel harga asli (pricing.js) ───────────────────────────────────────
// Transkrip apa adanya dari open-sse/providers/pricing.js: urutan
// field [input, output, cached, reasoning, cache_creation] $/1M
// token; f64::NAN = field tidak ada di sumber (sebagian entri
// tokenrouter tidak punya cached/cache_creation — ketiadaan itu
// dipertahankan karena calculateCostFromTokens memakai ||).
// Korpus paritas memeriksa SETIAP entri lawan tabel JS aslinya.

pub const FREE_MODEL_NAMESPACES: &[&str] = &["cline-free/"];

/// MODEL_PRICING: harga kanonik per model (134 entri).
pub const MODEL_PRICING: &[(&str, [f64; 5])] = &[
    ("claude-opus-4-6", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("claude-opus-4-5-20251101", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("claude-sonnet-4-6", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("claude-sonnet-4-5-20250929", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("claude-haiku-4-5-20251001", [1.0, 5.0, 0.1, 5.0, 1.25]),
    ("claude-sonnet-4-20250514", [3.0, 15.0, 1.5, 15.0, 3.0]),
    ("claude-opus-4-20250514", [15.0, 25.0, 7.5, 112.5, 15.0]),
    ("claude-3-5-sonnet-20241022", [3.0, 15.0, 1.5, 15.0, 3.0]),
    ("claude-haiku-4.5", [0.5, 2.5, 0.05, 3.75, 0.5]),
    ("claude-opus-4.1", [5.0, 25.0, 0.5, 37.5, 5.0]),
    ("claude-opus-4.5", [5.0, 25.0, 0.5, 37.5, 5.0]),
    ("claude-opus-4.6", [5.0, 25.0, 0.5, 37.5, 5.0]),
    ("claude-sonnet-4", [3.0, 15.0, 0.3, 22.5, 3.0]),
    ("claude-sonnet-4.5", [3.0, 15.0, 0.3, 22.5, 3.0]),
    ("claude-sonnet-4.6", [3.0, 15.0, 0.3, 22.5, 3.0]),
    ("claude-opus-4-5-thinking", [5.0, 25.0, 0.5, 37.5, 5.0]),
    ("claude-opus-4-6-thinking", [5.0, 25.0, 0.5, 37.5, 5.0]),
    ("claude-opus-5-5-thinking", [4.0, 20.0, 0.2, 20.0, 5.0]),
    ("claude-opus-5-5", [4.0, 20.0, 0.2, 20.0, 5.0]),
    ("claude-opus-5-5-max", [4.0, 20.0, 0.2, 20.0, 5.0]),
    ("claude-opus-5-5-high", [4.0, 20.0, 0.2, 20.0, 5.0]),
    ("claude-opus-5-5-medium", [4.0, 20.0, 0.2, 20.0, 5.0]),
    ("claude-opus-5-5-low", [4.0, 20.0, 0.2, 20.0, 5.0]),
    ("claude-fable-5-2", [8.0, 40.0, 0.2, 40.0, 10.0]),
    ("claude-fable-5-1", [10.0, 50.0, 1.0, 50.0, 12.5]),
    ("claude-fable-5", [10.0, 50.0, 1.0, 50.0, 12.5]),
    ("claude-haiku-5-5", [0.1, 0.5, 0.01, 0.5, 0.125]),
    ("claude-sonnet-5-5", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("claude-sonnet-5-5-thinking", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("claude-sonnet-5-5-max", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("claude-sonnet-5-5-high", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("claude-sonnet-5-5-medium", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("claude-sonnet-5-5-low", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("claude-sonnet-5", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("gpt-3.5-turbo", [0.5, 1.5, 0.25, 2.25, 0.5]),
    ("gpt-4", [2.5, 10.0, 1.25, 15.0, 2.5]),
    ("gpt-4-turbo", [10.0, 30.0, 5.0, 45.0, 10.0]),
    ("gpt-4o", [2.5, 10.0, 1.25, 15.0, 2.5]),
    ("gpt-4o-mini", [0.15, 0.6, 0.075, 0.9, 0.15]),
    ("gpt-4.1", [2.5, 10.0, 1.25, 15.0, 2.5]),
    ("gpt-5", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-5-mini", [0.25, 2.0, 0.125, 2.0, 0.25]),
    ("gpt-5-codex", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-5.1", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-5.1-codex", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-5.1-codex-mini", [1.5, 6.0, 0.75, 9.0, 1.5]),
    ("gpt-5.1-codex-mini-high", [2.0, 8.0, 1.0, 12.0, 2.0]),
    ("gpt-5.1-codex-max", [8.0, 32.0, 4.0, 48.0, 8.0]),
    ("gpt-5.2", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("gpt-5.2-codex", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("gpt-5.3-codex", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("gpt-5.3-codex-spark", [3.0, 12.0, 0.3, 12.0, 3.0]),
    ("gpt-5.6", [2.5, 15.0, 0.25, 15.0, 2.5]),
    ("gpt-5.6-luna", [1.0, 6.0, 0.1, 6.0, 1.0]),
    ("gpt-5.6-terra", [2.5, 15.0, 0.25, 15.0, 2.5]),
    ("gpt-5.6-sol", [5.0, 30.0, 0.5, 30.0, 5.0]),
    ("gpt-6-astra", [10.0, 50.0, 1.0, 50.0, 12.5]),
    ("gpt-6.1-sol", [2.0, 10.0, 0.1, 10.0, 2.5]),
    ("gpt-6.1-terra", [1.0, 5.0, 0.05, 5.0, 1.25]),
    ("gpt-6-sol", [2.0, 10.0, 0.2, 10.0, 2.5]),
    ("gpt-6-luna", [0.1, 0.5, 0.01, 0.5, 0.125]),
    ("o1", [15.0, 60.0, 7.5, 90.0, 15.0]),
    ("o1-mini", [3.0, 12.0, 1.5, 18.0, 3.0]),
    ("gemini-3.8-flash", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.8-flash-high", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.8-flash-medium", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.8-flash-low", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.7-flash", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.7-flash-high", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.7-flash-medium", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.7-flash-low", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.6-flash", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.6-flash-high", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.6-flash-medium", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.6-flash-low", [1.5, 7.5, 0.15, 11.25, 1.875]),
    ("gemini-3.5-flash-lite", [0.3, 2.5, 0.03, 3.75, 0.375]),
    ("gemini-3.5-flash-high", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-3-flash-preview", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-3-pro-preview", [2.0, 12.0, 0.25, 18.0, 2.0]),
    ("gemini-3.1-pro-low", [2.0, 12.0, 0.25, 18.0, 2.0]),
    ("gemini-3.1-pro-high", [4.0, 18.0, 0.5, 27.0, 4.0]),
    ("gemini-pro-agent", [4.0, 18.0, 0.5, 27.0, 4.0]),
    ("gemini-3-flash-agent", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-3.5-flash-low", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-3.5-flash-extra-low", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-3-flash", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-2.5-pro", [2.0, 12.0, 0.25, 18.0, 2.0]),
    ("gemini-2.5-flash", [0.3, 2.5, 0.03, 3.75, 0.3]),
    ("gemini-2.5-flash-lite", [0.15, 1.25, 0.015, 1.875, 0.15]),
    ("qwen3-coder-plus", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("qwen3-coder-flash", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("kimi-k3", [3.0, 15.0, 0.3, 15.0, 3.0]),
    ("k3", [3.0, 15.0, 0.3, 15.0, 3.0]),
    ("kimi-k3.1-pro", [2.0, 10.0, 0.2, 10.0, 2.0]),
    ("kimi-k2.7-code", [0.95, 4.0, 0.19, 4.0, 0.95]),
    ("kimi-k2.7-code-highspeed", [1.9, 8.0, 0.38, 8.0, 1.9]),
    ("kimi-for-coding", [0.95, 4.0, 0.19, 4.0, 0.95]),
    ("kimi-for-coding-highspeed", [1.9, 8.0, 0.38, 8.0, 1.9]),
    ("kimi-k2", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("kimi-k2-thinking", [1.5, 6.0, 0.75, 9.0, 1.5]),
    ("kimi-k2.5", [1.2, 4.8, 0.6, 7.2, 1.2]),
    ("kimi-k2.5-thinking", [1.8, 7.2, 0.9, 10.8, 1.8]),
    ("kimi-k2.6", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("kimi-latest", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("deepseek-chat", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-reasoner", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-r1", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-v3.2-chat", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-v3.2-reasoner", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-v4-flash", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-v4.1-flash", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-flash", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-v4-pro", [0.435, 0.87, 0.003625, 0.87, 0.435]),
    ("glm-4.6", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("glm-4.6v", [0.75, 3.0, 0.375, 4.5, 0.75]),
    ("glm-4.7", [0.75, 3.0, 0.375, 4.5, 0.75]),
    ("glm-5", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("MiniMax-M3", [0.3, 1.2, 0.06, 1.8, 0.3]),
    ("MiniMax-M2.1", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("MiniMax-M2.5", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("MiniMax-M2.7", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("minimax-m2.1", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("minimax-m2.5", [0.6, 2.4, 0.3, 3.6, 0.6]),
    ("grok-code-fast-1", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("muse-spark-1.3", [1.25, 4.25, 0.15, 4.25, 0.0]),
    ("muse-spark-1.2", [1.25, 4.25, 0.15, 4.25, 0.0]),
    ("muse-spark-1.1", [1.25, 4.25, 0.15, 4.25, 0.0]),
    ("muse-spark-1.3-contributor", [0.1, 0.2, 0.002, 0.2, 0.0]),
    ("muse-spark-1.2-contributor", [0.1, 0.2, 0.002, 0.2, 0.0]),
    ("auto", [2.0, 8.0, 1.0, 12.0, 2.0]),
    ("oswe-vscode-prime", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("gpt-oss-120b-medium", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("vision-model", [1.5, 6.0, 0.75, 9.0, 1.5]),
    ("coder-model", [1.5, 6.0, 0.75, 9.0, 1.5]),
];

/// PROVIDER_PRICING diratakan: (provider, model, harga)
/// gh 1 entri + tokenrouter 111 entri, urutan sumber.
pub const PROVIDER_PRICING: &[(&str, &str, [f64; 5])] = &[
    ("gh", "gpt-5.3-codex", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("tokenrouter", "MiniMax-M3", [0.3, 1.2, 0.06, 1.2, f64::NAN]),
    ("tokenrouter", "anthropic/claude-fable-5", [10.0, 50.0, 1.0, 50.0, 12.5]),
    ("tokenrouter", "anthropic/claude-haiku-4.5", [1.0, 5.0, 0.1, 5.0, 1.25]),
    ("tokenrouter", "anthropic/claude-opus-4.5", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("tokenrouter", "anthropic/claude-opus-4.6", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("tokenrouter", "anthropic/claude-opus-4.7", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("tokenrouter", "anthropic/claude-opus-4.7-fast", [30.0, 150.0, 3.0, 150.0, f64::NAN]),
    ("tokenrouter", "anthropic/claude-opus-4.8", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("tokenrouter", "anthropic/claude-opus-4.8-fast", [10.0, 50.0, 1.0, 50.0, 12.5]),
    ("tokenrouter", "anthropic/claude-opus-5", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("tokenrouter", "anthropic/claude-opus-5-fast", [10.0, 50.0, 1.0, 50.0, 12.5]),
    ("tokenrouter", "anthropic/claude-sonnet-4", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("tokenrouter", "anthropic/claude-sonnet-4.5", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("tokenrouter", "anthropic/claude-sonnet-4.6", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("tokenrouter", "anthropic/claude-sonnet-5", [2.0, 10.0, 0.2, 10.0, f64::NAN]),
    ("tokenrouter", "claude-opus-4-8-m-aws", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("tokenrouter", "deepseek/deepseek-v3.2", [0.26, 0.38, 0.13, 0.38, f64::NAN]),
    ("tokenrouter", "deepseek/deepseek-v4-flash", [0.14, 0.28, 0.0028, 0.28, f64::NAN]),
    ("tokenrouter", "deepseek/deepseek-v4-flash-0731", [0.14, 0.28, 0.0028, 0.28, f64::NAN]),
    ("tokenrouter", "deepseek/deepseek-v4-pro", [0.435, 0.87, 0.003625, 0.87, f64::NAN]),
    ("tokenrouter", "ex/gpt-5.4", [2.5, 15.0, 0.25, 15.0, f64::NAN]),
    ("tokenrouter", "google/gemini-2.5-flash-image", [0.3, 2.5, f64::NAN, 2.5, f64::NAN]),
    ("tokenrouter", "google/gemini-3-flash-preview", [0.5, 3.0, 0.05, 3.0, 0.08333]),
    ("tokenrouter", "google/gemini-3-pro-image-preview", [2.0, 12.0, f64::NAN, 12.0, f64::NAN]),
    ("tokenrouter", "google/gemini-3.1-flash-image-preview", [0.5, 3.0, f64::NAN, 3.0, f64::NAN]),
    ("tokenrouter", "google/gemini-3.1-flash-lite-image", [0.25, 1.5, f64::NAN, 1.5, f64::NAN]),
    ("tokenrouter", "google/gemini-3.1-pro-preview", [2.0, 12.0, 0.2, 12.0, 0.375]),
    ("tokenrouter", "google/gemini-3.5-flash", [1.5, 9.0, 0.15, 9.0, 0.08333]),
    ("tokenrouter", "google/gemini-3.5-flash-lite", [0.3, 2.5, 0.03, 2.5, 0.08333]),
    ("tokenrouter", "google/gemini-3.6-flash", [1.5, 7.5, 0.15, 7.5, 0.08333]),
    ("tokenrouter", "google/gemini-embedding-2", [1.0, 6.0, 0.1, 6.0, f64::NAN]),
    ("tokenrouter", "google/gemma-4-26b-a4b-it", [0.06, 0.33, f64::NAN, 0.33, f64::NAN]),
    ("tokenrouter", "kling-3.0-turbo", [2.1, 2.1, f64::NAN, 2.1, f64::NAN]),
    ("tokenrouter", "microsoft/mai-image-2.5", [5.0, 47.0, f64::NAN, 47.0, f64::NAN]),
    ("tokenrouter", "minimax/minimax-m2-her", [0.3, 1.2, 0.03, 1.2, f64::NAN]),
    ("tokenrouter", "minimax/minimax-m2.1", [0.3, 1.2, 0.03, 1.2, f64::NAN]),
    ("tokenrouter", "minimax/minimax-m2.1-highspeed", [0.6, 2.4, 0.06, 2.4, f64::NAN]),
    ("tokenrouter", "minimax/minimax-m2.5", [0.3, 1.2, 0.03, 1.2, f64::NAN]),
    ("tokenrouter", "minimax/minimax-m2.7", [0.3, 1.2, 0.06, 1.2, f64::NAN]),
    ("tokenrouter", "minimax/minimax-m2.7-highspeed", [0.6, 2.4, 0.06, 2.4, f64::NAN]),
    ("tokenrouter", "miromind/mirothinker-1-7-deepresearch", [4.0, 25.0, f64::NAN, 25.0, f64::NAN]),
    ("tokenrouter", "miromind/mirothinker-1-7-deepresearch-mini", [1.25, 10.0, f64::NAN, 10.0, f64::NAN]),
    ("tokenrouter", "mistralai/devstral-2512", [0.4, 2.0, 0.04, 2.0, f64::NAN]),
    ("tokenrouter", "mistralai/mistral-medium-3-5", [1.5, 7.5, f64::NAN, 7.5, f64::NAN]),
    ("tokenrouter", "mistralai/mistral-small-2603", [0.15, 0.6, 0.015, 0.6, f64::NAN]),
    ("tokenrouter", "mistralai/voxtral-small-24b-2507", [0.1, 0.3, 0.01, 0.3, f64::NAN]),
    ("tokenrouter", "moonshotai/kimi-k2.5", [0.6, 3.0, 0.1, 3.0, f64::NAN]),
    ("tokenrouter", "moonshotai/kimi-k2.6", [0.95, 4.0, 0.16, 4.0, f64::NAN]),
    ("tokenrouter", "moonshotai/kimi-k2.7-code", [0.9286, 3.8571, 0.1857, 3.8571, f64::NAN]),
    ("tokenrouter", "moonshotai/kimi-k3", [3.0, 15.0, 0.3, 15.0, f64::NAN]),
    ("tokenrouter", "nvidia/nemotron-3-super-120b-a12b", [0.3, 0.9, 0.1, 0.9, f64::NAN]),
    ("tokenrouter", "openai/gpt-4o-mini", [0.15, 0.6, 0.075, 0.6, f64::NAN]),
    ("tokenrouter", "openai/gpt-5", [1.25, 10.0, 0.125, 10.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5-image", [10.0, 40.0, 2.5, 40.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5-image-mini", [2.5, 8.0, 0.25, 8.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5-mini", [0.25, 2.0, 0.025, 2.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.2", [1.75, 14.0, 0.175, 14.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.3-codex", [1.75, 14.0, 0.175, 14.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.4", [2.5, 15.0, 0.25, 15.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.4-image-2", [8.0, 30.0, 2.0, 30.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.4-mini", [0.75, 4.5, 0.075, 4.5, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.4-nano", [0.2, 1.25, 0.02, 1.25, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.4-pro", [30.0, 180.0, f64::NAN, 180.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.5", [5.0, 30.0, 0.5, 30.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.5-pro", [30.0, 180.0, f64::NAN, 180.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-5.6-luna", [0.2, 1.2, 0.02, 1.2, 0.25]),
    ("tokenrouter", "openai/gpt-5.6-sol", [5.0, 30.0, 0.5, 30.0, 6.25]),
    ("tokenrouter", "openai/gpt-5.6-terra", [2.0, 12.0, 0.2, 12.0, 2.5]),
    ("tokenrouter", "openai/gpt-audio", [2.5, 10.0, f64::NAN, 10.0, f64::NAN]),
    ("tokenrouter", "openai/gpt-audio-mini", [0.6, 2.4, f64::NAN, 2.4, f64::NAN]),
    ("tokenrouter", "openai/gpt-oss-120b", [0.039, 0.18, f64::NAN, 0.18, f64::NAN]),
    ("tokenrouter", "qwen/qwen3-coder-next", [0.12, 0.75, 0.06, 0.75, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.5-122b-a10b", [0.26, 2.08, f64::NAN, 2.08, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.5-35b-a3b", [0.1625, 1.3, f64::NAN, 1.3, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.5-397b-a17b", [0.39, 2.34, f64::NAN, 2.34, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.5-9b", [0.1, 0.15, f64::NAN, 0.15, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.5-flash", [0.1048, 0.4194, f64::NAN, 0.4194, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.5-plus-02-15", [0.26, 1.56, f64::NAN, 1.56, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.6-plus", [0.54, 3.21, f64::NAN, 3.21, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.7-max", [1.25, 3.75, 0.25, 3.75, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.7-plus", [0.4, 1.6, 0.08, 1.6, f64::NAN]),
    ("tokenrouter", "qwen/qwen3.8-max", [2.0, 6.0, 0.25, 6.0, 2.5]),
    ("tokenrouter", "qwen3.5-omni-plus", [1.0, 5.7143, f64::NAN, 5.7143, f64::NAN]),
    ("tokenrouter", "qwen3.6-flash", [0.171, 1.029, 0.017, 1.029, 0.214]),
    ("tokenrouter", "sakana/fugu-ultra", [5.0, 30.0, 0.5, 30.0, f64::NAN]),
    ("tokenrouter", "seed-2-0-code-preview-260328", [1.0, 6.0, 0.2, 6.0, 0.008333]),
    ("tokenrouter", "seed-2-0-lite-260428", [0.5, 4.0, 0.1, 4.0, 0.008333]),
    ("tokenrouter", "seed-2-0-mini-260428", [0.2, 0.8, 0.04, 0.8, 0.00833]),
    ("tokenrouter", "seed-2-0-pro-260328", [1.0, 6.0, 0.2, 6.0, 0.008333]),
    ("tokenrouter", "stepfun/step-3.5-flash", [0.1, 0.3, 0.02, 0.3, f64::NAN]),
    ("tokenrouter", "stepfun/step-3.7-flash", [0.2, 1.15, 0.04, 1.15, f64::NAN]),
    ("tokenrouter", "tencent/hy3-preview", [0.066, 0.26, 0.029, 0.26, f64::NAN]),
    ("tokenrouter", "x-ai/grok-4.1-fast", [0.2, 0.5, 0.05, 0.5, f64::NAN]),
    ("tokenrouter", "x-ai/grok-4.20-beta", [2.0, 6.0, 0.2, 6.0, f64::NAN]),
    ("tokenrouter", "x-ai/grok-4.3", [1.25, 2.5, 0.2, 2.5, f64::NAN]),
    ("tokenrouter", "x-ai/grok-4.5", [2.0, 6.0, 0.5, 6.0, f64::NAN]),
    ("tokenrouter", "x-ai/grok-build-0.1", [1.0, 2.0, 0.2, 2.0, f64::NAN]),
    ("tokenrouter", "xiaomi/mimo-v2-flash", [0.1, 0.3, 0.01, 0.3, f64::NAN]),
    ("tokenrouter", "xiaomi/mimo-v2-omni", [0.4, 2.0, 0.08, 2.0, f64::NAN]),
    ("tokenrouter", "xiaomi/mimo-v2-pro", [1.0, 3.0, 0.2, 3.0, f64::NAN]),
    ("tokenrouter", "xiaomi/mimo-v2.5", [0.4, 2.0, 0.08, 2.0, f64::NAN]),
    ("tokenrouter", "xiaomi/mimo-v2.5-pro", [1.0, 3.0, 0.2, 3.0, f64::NAN]),
    ("tokenrouter", "z-ai/glm-4.5-air", [0.13, 0.85, 0.025, 0.85, f64::NAN]),
    ("tokenrouter", "z-ai/glm-4.6", [0.6, 2.2, 0.11, 2.2, f64::NAN]),
    ("tokenrouter", "z-ai/glm-4.6v", [0.3, 0.9, f64::NAN, 0.9, f64::NAN]),
    ("tokenrouter", "z-ai/glm-4.7", [0.6, 2.2, 0.11, 2.2, f64::NAN]),
    ("tokenrouter", "z-ai/glm-5", [1.0, 3.2, 0.2, 3.2, f64::NAN]),
    ("tokenrouter", "z-ai/glm-5-turbo", [1.2, 4.0, 0.24, 4.0, f64::NAN]),
    ("tokenrouter", "z-ai/glm-5.1", [1.05, 3.5, 0.525, 3.5, f64::NAN]),
    ("tokenrouter", "z-ai/glm-5.2", [1.4, 4.4, 0.26, 4.4, f64::NAN]),
    ("tokenrouter", "z-ai/glm-5.3-free", [0.0, 0.0, 0.0, 0.0, f64::NAN]),
];

/// PATTERN_PRICING: glob berurutan, yang pertama cocok menang (53).
pub const PATTERN_PRICING: &[(&str, [f64; 5])] = &[
    ("*-codex-xhigh", [10.0, 40.0, 5.0, 60.0, 10.0]),
    ("*-codex-high", [8.0, 32.0, 4.0, 48.0, 8.0]),
    ("*-codex-max", [8.0, 32.0, 4.0, 48.0, 8.0]),
    ("*-codex-mini-*", [1.5, 6.0, 0.75, 9.0, 1.5]),
    ("*-codex-mini", [1.5, 6.0, 0.75, 9.0, 1.5]),
    ("*-codex-low", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("*-codex-none", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("*-codex-spark", [3.0, 12.0, 0.3, 12.0, 3.0]),
    ("codex-*", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("*-codex", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("claude-opus-*", [5.0, 25.0, 0.5, 25.0, 6.25]),
    ("claude-sonnet-*", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("claude-haiku-*", [1.0, 5.0, 0.1, 5.0, 1.25]),
    ("claude-*", [3.0, 15.0, 0.3, 15.0, 3.75]),
    ("gemini-*-flash-lite", [0.15, 1.25, 0.015, 1.875, 0.15]),
    ("gemini-*-flash", [0.3, 2.5, 0.03, 3.75, 0.3]),
    ("gemini-*-pro", [2.0, 12.0, 0.25, 18.0, 2.0]),
    ("gemini-4-hydrogen*", [1.5, 7.5, 0.075, 7.5, 1.5]),
    ("gemini-4-*", [2.0, 10.0, 0.1, 10.0, 0.1875]),
    ("gemini-3-*", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gemini-2.5-*", [0.3, 2.5, 0.03, 3.75, 0.3]),
    ("gemini-*", [0.5, 3.0, 0.03, 4.5, 0.5]),
    ("gpt-5.6-*", [2.5, 15.0, 0.25, 15.0, 2.5]),
    ("gpt-5.3-*", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("gpt-5.2-*", [1.75, 14.0, 0.175, 14.0, 1.75]),
    ("gpt-5.1-*", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-5-*", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-5*", [1.25, 10.0, 0.625, 10.0, 1.25]),
    ("gpt-4o-*", [0.15, 0.6, 0.075, 0.9, 0.15]),
    ("gpt-4o", [2.5, 10.0, 1.25, 15.0, 2.5]),
    ("gpt-4*", [2.5, 10.0, 1.25, 15.0, 2.5]),
    ("o1-*", [3.0, 12.0, 1.5, 18.0, 3.0]),
    ("o1", [15.0, 60.0, 7.5, 90.0, 15.0]),
    ("o3-*", [10.0, 40.0, 5.0, 60.0, 10.0]),
    ("o4-*", [2.0, 8.0, 1.0, 12.0, 2.0]),
    ("qwen3-coder-*", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("qwen*-coder-*", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("qwen*", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("kimi-*-thinking", [1.8, 7.2, 0.9, 10.8, 1.8]),
    ("kimi-k3*", [3.0, 15.0, 0.3, 15.0, 3.0]),
    ("kimi-k2*", [1.2, 4.8, 0.6, 7.2, 1.2]),
    ("kimi-*", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("deepseek-*reasoner*", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-r*", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-v*", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("deepseek-*", [0.14, 0.28, 0.0028, 0.28, 0.14]),
    ("glm-5*", [1.0, 4.0, 0.5, 6.0, 1.0]),
    ("glm-4*", [0.75, 3.0, 0.375, 4.5, 0.75]),
    ("glm-*", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("MiniMax-*", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("minimax-*", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("grok-code-*", [0.5, 2.0, 0.25, 3.0, 0.5]),
    ("grok-*", [0.5, 2.0, 0.25, 3.0, 0.5]),
];


/// Entri provider yang urutan field sumbernya cache_creation
/// sebelum reasoning (27 entri tokenrouter) — urutan kunci
/// objek JS dipertahankan apa adanya.
pub const PRICING_CREATION_BEFORE_REASONING: &[(&str, &str)] = &[
    ("tokenrouter", "anthropic/claude-fable-5"),
    ("tokenrouter", "anthropic/claude-haiku-4.5"),
    ("tokenrouter", "anthropic/claude-opus-4.5"),
    ("tokenrouter", "anthropic/claude-opus-4.6"),
    ("tokenrouter", "anthropic/claude-opus-4.7"),
    ("tokenrouter", "anthropic/claude-opus-4.8"),
    ("tokenrouter", "anthropic/claude-opus-4.8-fast"),
    ("tokenrouter", "anthropic/claude-opus-5"),
    ("tokenrouter", "anthropic/claude-opus-5-fast"),
    ("tokenrouter", "anthropic/claude-sonnet-4"),
    ("tokenrouter", "anthropic/claude-sonnet-4.5"),
    ("tokenrouter", "anthropic/claude-sonnet-4.6"),
    ("tokenrouter", "claude-opus-4-8-m-aws"),
    ("tokenrouter", "google/gemini-3-flash-preview"),
    ("tokenrouter", "google/gemini-3.1-pro-preview"),
    ("tokenrouter", "google/gemini-3.5-flash"),
    ("tokenrouter", "google/gemini-3.5-flash-lite"),
    ("tokenrouter", "google/gemini-3.6-flash"),
    ("tokenrouter", "openai/gpt-5.6-luna"),
    ("tokenrouter", "openai/gpt-5.6-sol"),
    ("tokenrouter", "openai/gpt-5.6-terra"),
    ("tokenrouter", "qwen/qwen3.8-max"),
    ("tokenrouter", "qwen3.6-flash"),
    ("tokenrouter", "seed-2-0-code-preview-260328"),
    ("tokenrouter", "seed-2-0-lite-260428"),
    ("tokenrouter", "seed-2-0-mini-260428"),
    ("tokenrouter", "seed-2-0-pro-260328"),
];

// ─── Pricing: resolusi + biaya ───────────────────────────────────────────

/// Harga teresolusi; field None = tidak ada di entri sumber.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pricing {
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cached: Option<f64>,
    pub reasoning: Option<f64>,
    pub cache_creation: Option<f64>,
    /// Urutan field sumber: cache_creation sebelum reasoning.
    pub creation_before_reasoning: bool,
}

impl Pricing {
    fn from_row(row: [f64; 5]) -> Pricing {
        let field = |v: f64| if v.is_nan() { None } else { Some(v) };
        Pricing {
            input: field(row[0]),
            output: field(row[1]),
            cached: field(row[2]),
            reasoning: field(row[3]),
            cache_creation: field(row[4]),
            creation_before_reasoning: false,
        }
    }

    /// Objek JS dengan field yang ada saja, urutan kanonik
    /// input/output/cached/reasoning/cache_creation.
    pub fn to_value(&self) -> Value {
        let mut pairs: Vec<(String, Value)> = Vec::new();
        let mut push = |name: &str, v: Option<f64>| {
            if let Some(n) = v {
                pairs.push((name.to_owned(), Value::Num(n)));
            }
        };
        push("input", self.input);
        push("output", self.output);
        push("cached", self.cached);
        if self.creation_before_reasoning {
            push("cache_creation", self.cache_creation);
            push("reasoning", self.reasoning);
        } else {
            push("reasoning", self.reasoning);
            push("cache_creation", self.cache_creation);
        }
        Value::Obj(pairs)
    }
}

pub const ZERO_PRICING: Pricing = Pricing {
    input: Some(0.0),
    output: Some(0.0),
    cached: Some(0.0),
    reasoning: Some(0.0),
    cache_creation: Some(0.0),
    creation_before_reasoning: false,
};

/// `isFreeModel`: namespace yang ditagih $0 di hulu. `model` sudah
/// string bersih dari wrapper (null/undefined -> None -> false,
/// persis `if (!model) return false` untuk keduanya; string
/// kosong juga false karena tidak berawalan namespace).
pub fn is_free_model(model: Option<&str>) -> bool {
    let Some(model) = model else { return false };
    if model.is_empty() {
        return false;
    }
    let lower = model.to_lowercase();
    FREE_MODEL_NAMESPACES
        .iter()
        .any(|ns| lower.starts_with(ns))
}

/// `matchPattern`: glob `*` = substring apa pun, case-insensitive.
/// Wrapper menggerbang non-ASCII ke fallback (folding RegExp `i`
/// Unicode); di sini perbandingan literal ASCII case-insensitive.
/// Algoritma dua penunjuk klasik glob bintang-saja: bintang
/// terakhir diingat untuk backtrack, O(n*m) terburuk tapi tanpa
/// alokasi dan tanpa regex.
pub fn match_pattern(pattern: &str, model: &str) -> bool {
    let p: Vec<u8> = pattern.bytes().collect();
    let m: Vec<u8> = model.bytes().collect();
    let (mut pi, mut mi) = (0usize, 0usize);
    let (mut star, mut star_match) = (usize::MAX, 0usize);
    while mi < m.len() {
        if pi < p.len() && p[pi] == b'*' {
            star = pi;
            star_match = mi;
            pi += 1;
        } else if pi < p.len() && p[pi].eq_ignore_ascii_case(&m[mi]) {
            pi += 1;
            mi += 1;
        } else if star != usize::MAX {
            pi = star + 1;
            star_match += 1;
            mi = star_match;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

/// Dari mana harga teresolusi (untuk diagnostik/tes; bentuk JS
/// yang dikembalikan wrapper tetap objek harga polos).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PricingSource {
    ProviderOverride,
    FreeNamespace,
    ModelTable,
    PatternTable,
}

/// `getPricingForModel`: rantai 4 langkah persis sumber —
/// override provider, namespace gratis, tabel model (strip
/// prefix vendor: segmen sesudah `/` terakhir), lalu pola glob
/// (dicoba ke baseModel dulu, lalu model utuh). Provider/model
/// kunci warisan prototipe digerbang wrapper ke fallback.
pub fn get_pricing_for_model(
    provider: Option<&str>,
    model: Option<&str>,
) -> Option<(Pricing, PricingSource)> {
    let model = model?;
    if model.is_empty() {
        return None;
    }
    if let Some(provider) = provider {
        if !provider.is_empty() {
            for (p, m, row) in PROVIDER_PRICING {
                if *p == provider && *m == model {
                    let mut pricing = Pricing::from_row(*row);
                    pricing.creation_before_reasoning = PRICING_CREATION_BEFORE_REASONING
                        .iter()
                        .any(|(pp, mm)| *pp == provider && *mm == model);
                    return Some((pricing, PricingSource::ProviderOverride));
                }
            }
        }
    }
    if is_free_model(Some(model)) {
        return Some((ZERO_PRICING, PricingSource::FreeNamespace));
    }
    let base_model = match model.rfind('/') {
        Some(idx) => &model[idx + 1..],
        None => model,
    };
    for (m, row) in MODEL_PRICING {
        if *m == base_model {
            return Some((Pricing::from_row(*row), PricingSource::ModelTable));
        }
    }
    if base_model != model {
        for (m, row) in MODEL_PRICING {
            if *m == model {
                return Some((Pricing::from_row(*row), PricingSource::ModelTable));
            }
        }
    }
    for (pattern, row) in PATTERN_PRICING {
        if match_pattern(pattern, base_model) || match_pattern(pattern, model) {
            return Some((Pricing::from_row(*row), PricingSource::PatternTable));
        }
    }
    None
}

/// `Number.prototype.toFixed(2)` persis ECMAScript: pilih integer
/// n yang meminimalkan |n/100 - x| atas nilai biner eksak x,
/// seri -> n lebih besar. Diimplementasikan dengan aritmetika
/// integer eksak dari dekomposisi f64 (mantissa 53 bit x 100
/// muat di u128) supaya kasus seperti 2.675 -> "2.67" dan
/// 1.005 -> "1.00" sama dengan V8, bukan pembulatan desimal
/// naif. |x| >= 1e21 jatuh ke String(x) seperti spesifikasi.
fn to_fixed_2(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_owned();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    if x.abs() >= 1e21 {
        return number_to_string(x);
    }
    let sign = if x < 0.0 { "-" } else { "" };
    let ax = x.abs();
    // ax = mantissa * 2^exp2, mantissa integer <= 2^53.
    let bits = ax.to_bits();
    let raw_exp = ((bits >> 52) & 0x7ff) as i64;
    let frac = bits & ((1u64 << 52) - 1);
    let (mantissa, exp2) = if raw_exp == 0 {
        (frac as u128, -1074i64)
    } else {
        ((frac | (1u64 << 52)) as u128, raw_exp - 1075)
    };
    // n = round(ax * 100) dengan seri ke atas, eksak:
    // ax*100 = mantissa*100 * 2^exp2.
    let scaled = mantissa * 100;
    let n: u128 = if exp2 >= 0 {
        scaled << (exp2 as u32)
    } else {
        let shift = (-exp2) as u32;
        if shift >= 128 {
            0
        } else {
            let quotient = scaled >> shift;
            let remainder = scaled - (quotient << shift);
            let half = 1u128 << (shift - 1);
            if remainder >= half {
                quotient + 1
            } else {
                quotient
            }
        }
    };
    format!("{sign}{}.{:02}", n / 100, n % 100)
}

/// `formatCost`: null/undefined/NaN -> "$0.00" (wrapper meneruskan
/// NaN untuk ketiganya), selain itu "$" + toFixed(2).
pub fn format_cost(cost: f64) -> String {
    if cost.is_nan() {
        return "$0.00".to_owned();
    }
    format!("${}", to_fixed_2(cost))
}

/// Token efektif sesudah rantai `||` calculateCostFromTokens.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TokenCounts {
    pub input: f64,
    pub cached: f64,
    pub cache_creation: f64,
    pub output: f64,
    pub reasoning: f64,
}

/// Ekstrak hitungan token dari objek usage apa pun bentuknya
/// (prompt_tokens/input_tokens, cached_tokens/
/// cache_read_input_tokens, dst.) dengan semantik `||` asli:
/// nilai falsy (0, "", null, false) jatuh ke alias berikutnya.
/// Nilai truthy bukan-angka (string angka) ikut terkoersi oleh
/// perkalian di JS — di sini to_number() menirunya.
pub fn token_counts(tokens: &Value) -> TokenCounts {
    let pick = |primary: &str, alias: Option<&str>| -> f64 {
        let first = tokens.get(primary);
        if let Some(v) = first {
            if v.truthy() {
                return v.to_number();
            }
        }
        match alias {
            Some(name) => num_or_zero(tokens.get(name)),
            None => 0.0,
        }
    };
    TokenCounts {
        input: pick("prompt_tokens", Some("input_tokens")),
        cached: pick("cached_tokens", Some("cache_read_input_tokens")),
        cache_creation: pick("cache_creation_input_tokens", None),
        output: pick("completion_tokens", Some("output_tokens")),
        reasoning: pick("reasoning_tokens", None),
    }
}

/// Inti `calculateCostFromTokens` atas angka bersih + harga.
/// prompt_tokens inklusif-cache: cached + cache_creation adalah
/// subset, dikurangkan dari tarif input penuh. Field harga yang
/// hilang/0 jatuh lewat `||` ke input/output; input/output yang
/// hilang sendiri menghasilkan NaN persis JS (undefined/1e6).
pub fn calculate_cost_from_counts(counts: TokenCounts, pricing: &Pricing) -> f64 {
    let input_rate = pricing.input.unwrap_or(f64::NAN);
    let output_rate = pricing.output.unwrap_or(f64::NAN);
    let cached_rate = match pricing.cached {
        Some(v) if v != 0.0 && !v.is_nan() => v,
        _ => input_rate,
    };
    let reasoning_rate = match pricing.reasoning {
        Some(v) if v != 0.0 && !v.is_nan() => v,
        _ => output_rate,
    };
    let creation_rate = match pricing.cache_creation {
        Some(v) if v != 0.0 && !v.is_nan() => v,
        _ => input_rate,
    };
    let non_cached_input = js_max(0.0, counts.input - counts.cached - counts.cache_creation);
    let mut cost = 0.0;
    cost += non_cached_input * (input_rate / 1_000_000.0);
    if counts.cached > 0.0 {
        cost += counts.cached * (cached_rate / 1_000_000.0);
    }
    cost += counts.output * (output_rate / 1_000_000.0);
    if counts.reasoning > 0.0 {
        cost += counts.reasoning * (reasoning_rate / 1_000_000.0);
    }
    if counts.cache_creation > 0.0 {
        cost += counts.cache_creation * (creation_rate / 1_000_000.0);
    }
    cost
}

/// `calculateCostFromTokens(tokens, pricing)` utuh atas Value:
/// tokens/pricing falsy -> 0. Pricing dibaca field-per-field
/// (bukan hanya dari tabel) supaya harga kustom user ikut jalan.
pub fn calculate_cost_from_tokens(tokens: &Value, pricing: &Value) -> f64 {
    if !tokens.truthy() || !pricing.truthy() {
        return 0.0;
    }
    // input/output: nilai yang ADA ikut perkalian apa adanya
    // (null/false/"" -> 0, hilang -> NaN). cached/reasoning/
    // cache_creation: falsy jatuh lewat || ke input/output.
    let present = |name: &str| -> Option<f64> { pricing.get(name).map(|v| v.to_number()) };
    let truthy_field = |name: &str| -> Option<f64> {
        match pricing.get(name) {
            Some(v) if v.truthy() => Some(v.to_number()),
            _ => None,
        }
    };
    let parsed = Pricing {
        input: present("input"),
        output: present("output"),
        cached: truthy_field("cached"),
        reasoning: truthy_field("reasoning"),
        cache_creation: truthy_field("cache_creation"),
        creation_before_reasoning: false,
    };
    calculate_cost_from_counts(token_counts(tokens), &parsed)
}

/// Inti murni `calculateCost` usageRepo (tanpa harga kustom DB):
/// tokens/provider/model kosong -> 0, harga tak ditemukan -> 0.
pub fn calculate_cost(provider: Option<&str>, model: Option<&str>, tokens: &Value) -> f64 {
    if !tokens.truthy() {
        return 0.0;
    }
    let (Some(provider), Some(model)) = (provider, model) else {
        return 0.0;
    };
    if provider.is_empty() || model.is_empty() {
        return 0.0;
    }
    match get_pricing_for_model(Some(provider), Some(model)) {
        Some((pricing, _)) => calculate_cost_from_counts(token_counts(tokens), &pricing),
        None => 0.0,
    }
}

/// Tingkat tangga dari power (scorer.js `tierOfPower`):
/// `Number(power) || 1`, >=8 heavy, >=5 medium, selain itu light.
/// Power sudah dikoersi Number() oleh wrapper.
pub fn tier_of_power(power: f64) -> &'static str {
    let p = if power == 0.0 || power.is_nan() { 1.0 } else { power };
    if p >= 8.0 {
        "heavy"
    } else if p >= 5.0 {
        "medium"
    } else {
        "light"
    }
}

// ─── usageRepo: mask, bucket, tanggal ────────────────────────────────────

/// `maskApiKey`: trim, <=12 unit UTF-16 -> huruf pertama + "***",
/// selain itu 8 pertama + "***" + 4 terakhir (ekor dipertahankan
/// supaya kunci se-prefix machine-id tidak bertabrakan). Wrapper
/// menggerbang karakter astral (potongan bisa membelah pasangan
/// surrogate di JS) dan bukan-string ke fallback; di sini BMP.
pub fn mask_api_key(key: Option<&str>) -> Option<String> {
    let key = key?;
    if key.is_empty() {
        return None;
    }
    let trimmed = js_trim(key);
    let units: Vec<u16> = trimmed.encode_utf16().collect();
    if units.len() <= 12 {
        let first = trimmed.chars().next().map(|c| c.to_string()).unwrap_or_default();
        return Some(format!("{first}***"));
    }
    let head: String = trimmed.chars().take(8).collect();
    let tail: String = {
        let chars: Vec<char> = trimmed.chars().collect();
        chars[chars.len() - 4..].iter().collect()
    };
    Some(format!("{head}***{tail}"))
}

/// `apiKeyBucketKey`: 16 hex pertama SHA-256 kunci utuh +
/// "|model|provider" (provider falsy -> "unknown"; model apa
/// adanya lewat template literal). Kunci mentah tidak pernah
/// muncul di statistik dashboard.
pub fn api_key_bucket_key(api_key: &str, model: &Value, provider: &Value) -> String {
    let digest = Sha256::digest(api_key.as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let provider_part = if provider.truthy() {
        provider.to_js_string()
    } else {
        "unknown".to_owned()
    };
    format!("{}|{}|{}", &hex[..16], model.to_js_string(), provider_part)
}

/// Hari sipil dari hitungan hari sejak epoch (algoritma
/// Howard Hinnant civil_from_days), untuk kunci tanggal dan
/// label grafik tanpa dependensi kalender.
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Kebalikan civil_from_days (days_from_civil Hinnant).
pub fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if month > 2 { month - 3 } else { month + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + day as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// Kunci tanggal lokal `YYYY-MM-DD` (getLocalDateKey) untuk
/// timestamp ms + offset zona (menit di timur UTC; wrapper JS
/// menghitungnya dari Date lokal). Tahun tidak di-pad (template
/// `${getFullYear()}` asli), bulan/hari 2 digit. Timestamp tak
/// valid/di luar rentang Date -> "NaN-NaN-NaN" persis JS.
pub fn date_key_at_offset(timestamp_ms: f64, offset_minutes: f64) -> String {
    if !timestamp_ms.is_finite() || timestamp_ms.abs() > 8.64e15 {
        return "NaN-NaN-NaN".to_owned();
    }
    let shifted = timestamp_ms + offset_minutes * 60_000.0;
    if !shifted.is_finite() || shifted.abs() > 8.64e15 + 86_400_000.0 {
        return "NaN-NaN-NaN".to_owned();
    }
    let days = (shifted / 86_400_000.0).floor() as i64;
    let (year, month, day) = civil_from_days(days);
    format!("{year}-{month:02}-{day:02}")
}

/// Parse kunci tanggal "YYYY-MM-DD" -> hari sejak epoch.
fn parse_date_key(key: &str) -> Option<i64> {
    let mut parts = key.split('-');
    // Tahun negatif menghasilkan segmen kosong pertama; kunci
    // nyata selalu tahun positif 4 digit.
    let year: i64 = parts.next()?.parse().ok()?;
    let month: u32 = parts.next()?.parse().ok()?;
    let day: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some(days_from_civil(year, month, day))
}

fn date_key_from_days(days: i64) -> String {
    let (year, month, day) = civil_from_days(days);
    format!("{year}-{month:02}-{day:02}")
}

/// `new Date(str).getTime()` untuk bentuk ISO yang benar-benar
/// disimpan usageHistory: "YYYY-MM-DD" (tengah malam UTC),
/// "YYYY-MM-DDTHH:mm:ss(.fff)?(Z|±HH:mm|±HHmm)?" — tanpa zona
/// dianggap UTC di sini; wrapper menggerbang bentuk lain (yang
/// di JS ditafsir lokal) ke fallback. Tak valid -> NaN.
pub fn parse_iso_timestamp_ms(text: &str) -> f64 {
    let bytes = text.as_bytes();
    let digit = |i: usize| -> Option<i64> {
        bytes.get(i).and_then(|b| {
            if b.is_ascii_digit() {
                Some((b - b'0') as i64)
            } else {
                None
            }
        })
    };
    let two = |i: usize| -> Option<i64> { Some(digit(i)? * 10 + digit(i + 1)?) };
    if bytes.len() < 10 || bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
        return f64::NAN;
    }
    let year = match (digit(0), digit(1), digit(2), digit(3)) {
        (Some(a), Some(b), Some(c), Some(d)) => a * 1000 + b * 100 + c * 10 + d,
        _ => return f64::NAN,
    };
    let (month, day) = match (two(5), two(8)) {
        (Some(m), Some(d)) if (1..=12).contains(&m) && (1..=31).contains(&d) => (m as u32, d as u32),
        _ => return f64::NAN,
    };
    let days = days_from_civil(year, month, day);
    // Tolak tanggal meluap (2026-02-31) seperti Date.parse.
    if civil_from_days(days) != (year, month, day) {
        return f64::NAN;
    }
    let mut ms = days as f64 * 86_400_000.0;
    if bytes.len() == 10 {
        return ms;
    }
    if bytes.get(10) != Some(&b'T') && bytes.get(10) != Some(&b' ') {
        return f64::NAN;
    }
    let (hour, minute, second) = match (two(11), two(14), two(17)) {
        (Some(h), Some(m), Some(s)) if h <= 24 && m <= 59 && s <= 60 => (h, m, s),
        _ => return f64::NAN,
    };
    if bytes.get(13) != Some(&b':') || bytes.get(16) != Some(&b':') {
        return f64::NAN;
    }
    ms += ((hour * 60 + minute) * 60 + second) as f64 * 1000.0;
    let mut idx = 19;
    if bytes.get(idx) == Some(&b'.') {
        idx += 1;
        let start = idx;
        let mut frac = 0.0f64;
        let mut scale = 100.0f64;
        while let Some(d) = digit(idx) {
            if idx - start < 3 {
                frac += d as f64 * scale;
                scale /= 10.0;
            }
            idx += 1;
        }
        if idx == start {
            return f64::NAN;
        }
        ms += frac;
    }
    match bytes.get(idx) {
        None => ms,
        Some(b'Z') if idx + 1 == bytes.len() => ms,
        Some(sign @ (b'+' | b'-')) => {
            let rest = &text[idx + 1..];
            let (oh, om) = if rest.len() == 5 && rest.as_bytes()[2] == b':' {
                (two(idx + 1), two(idx + 4))
            } else if rest.len() == 4 {
                (two(idx + 1), two(idx + 3))
            } else if rest.len() == 2 {
                (two(idx + 1), Some(0))
            } else {
                return f64::NAN;
            };
            match (oh, om) {
                (Some(h), Some(m)) if h <= 23 && m <= 59 => {
                    let offset = ((h * 60 + m) * 60_000) as f64;
                    if *sign == b'+' {
                        ms - offset
                    } else {
                        ms + offset
                    }
                }
                _ => f64::NAN,
            }
        }
        _ => f64::NAN,
    }
}


/// `new Date(value).getTime()` untuk nilai setia JSON: null ->
/// epoch 0, angka -> dirinya, bool -> 1/0, string ISO -> parse
/// di atas, selain itu NaN (Invalid Date).
pub fn date_ms_of_value(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Num(n) => *n,
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Value::Str(s) => parse_iso_timestamp_ms(s),
        Value::Arr(_) | Value::Obj(_) => f64::NAN,
    }
}

// ─── usageRepo: agregasi harian ──────────────────────────────────────────

/// Counter kosong bentuk addToCounter.
fn empty_counter() -> Value {
    Value::obj(vec![
        ("requests".into(), num(0.0)),
        ("promptTokens".into(), num(0.0)),
        ("completionTokens".into(), num(0.0)),
        ("cachedTokens".into(), num(0.0)),
        ("cost".into(), num(0.0)),
    ])
}

/// `addToCounter(target, key, values)`: requests bertambah
/// `values.requests || 1`, token/biaya `|| 0`, meta di-assign
/// terakhir (menimpa field sejenis). Kunci warisan prototipe
/// digerbang wrapper (objek polos JS berperilaku lain di sana).
fn add_to_counter(target: &mut Value, key: &str, values: &Value) {
    if target.get(key).is_none() {
        target.set(key, empty_counter());
    }
    let requests = {
        let v = values.get("requests");
        if v.is_some_and(|x| x.truthy()) {
            v.expect("ada").to_number()
        } else {
            1.0
        }
    };
    let counter = target.get_mut(key).expect("baru dibuat");
    for (field, delta) in [
        ("requests", requests),
        ("promptTokens", num_or_zero(values.get("promptTokens"))),
        ("completionTokens", num_or_zero(values.get("completionTokens"))),
        ("cachedTokens", num_or_zero(values.get("cachedTokens"))),
        ("cost", num_or_zero(values.get("cost"))),
    ] {
        let current = num_or_zero(counter.get(field));
        // (counter[field] || 0) + delta — num_or_zero meniru ||,
        // penjumlahan angka persis JS termasuk NaN menyebar.
        counter.set(field, num(current + delta));
    }
    if let Some(meta) = values.get("meta") {
        if meta.truthy() {
            if let Value::Obj(pairs) = meta.clone() {
                for (k, v) in pairs {
                    counter.set(&k, v);
                }
            }
        }
    }
}

fn ensure_obj_field<'a>(obj: &'a mut Value, field: &str) -> &'a mut Value {
    // day.byProvider ||= {} — falsy (null/0/"") diganti objek.
    let needs = match obj.get(field) {
        Some(v) => !v.truthy(),
        None => true,
    };
    if needs {
        obj.set(field, Value::Obj(Vec::new()));
    }
    obj.get_mut(field).expect("baru dipastikan")
}

/// `aggregateEntryToDay(day, entry)` murni: mengembalikan hari
/// baru (JS aslinya memutasi; wrapper fallback mengklon dulu
/// supaya bentuk murni ini yang jadi kontrak). Token dibaca
/// rantai alias yang sama, kunci model "model|provider",
/// byApiKey memakai kunci mentah di kunci bucket harian
/// (hash hanya di lapisan statistik), endpoint default
/// "Unknown".
pub fn aggregate_entry_to_day(day: &Value, entry: &Value) -> Value {
    let mut day = if day.is_obj() {
        day.clone()
    } else {
        Value::Obj(Vec::new())
    };
    let tokens = entry.get("tokens").cloned().unwrap_or(Value::Null);
    let counts = token_counts(&tokens);
    let cost = num_or_zero(entry.get("cost"));
    let vals = Value::obj(vec![
        ("promptTokens".into(), num(counts.input)),
        ("completionTokens".into(), num(counts.output)),
        ("cachedTokens".into(), num(counts.cached)),
        ("cost".into(), num(cost)),
    ]);
    for (field, delta) in [
        ("requests", 1.0),
        ("promptTokens", counts.input),
        ("completionTokens", counts.output),
        ("cachedTokens", counts.cached),
        ("cost", cost),
    ] {
        let current = num_or_zero(day.get(field));
        day.set(field, num(current + delta));
    }
    for field in ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"] {
        ensure_obj_field(&mut day, field);
    }

    let provider = entry.get("provider").cloned().unwrap_or(Value::Null);
    let model = entry.get("model").cloned().unwrap_or(Value::Null);
    let meta_model_provider = Value::obj(vec![
        ("rawModel".into(), model.clone()),
        ("provider".into(), provider.clone()),
    ]);
    let with_meta = |meta: Value| -> Value {
        let mut v = vals.clone();
        v.set("meta", meta);
        v
    };

    if provider.truthy() {
        let key = provider.to_js_string();
        let target = ensure_obj_field(&mut day, "byProvider");
        add_to_counter(target, &key, &vals);
    }

    let model_key = if provider.truthy() {
        format!("{}|{}", model.to_js_string(), provider.to_js_string())
    } else {
        model.to_js_string()
    };
    {
        let target = ensure_obj_field(&mut day, "byModel");
        add_to_counter(target, &model_key, &with_meta(meta_model_provider.clone()));
    }

    if let Some(connection_id) = entry.get("connectionId") {
        if connection_id.truthy() {
            let key = connection_id.to_js_string();
            let target = ensure_obj_field(&mut day, "byAccount");
            add_to_counter(target, &key, &with_meta(meta_model_provider.clone()));
        }
    }

    let api_key = entry.get("apiKey").cloned().unwrap_or(Value::Null);
    let api_key_val = match &api_key {
        Value::Str(s) if !s.is_empty() => s.clone(),
        _ => "local-no-key".to_owned(),
    };
    let provider_or_unknown = if provider.truthy() {
        provider.to_js_string()
    } else {
        "unknown".to_owned()
    };
    let ak_key = format!(
        "{}|{}|{}",
        api_key_val,
        model.to_js_string(),
        provider_or_unknown
    );
    {
        let meta = Value::obj(vec![
            ("rawModel".into(), model.clone()),
            ("provider".into(), provider.clone()),
            (
                "apiKey".into(),
                if api_key.truthy() {
                    api_key.clone()
                } else {
                    Value::Null
                },
            ),
        ]);
        let target = ensure_obj_field(&mut day, "byApiKey");
        add_to_counter(target, &ak_key, &with_meta(meta));
    }

    let endpoint = or_value(entry.get("endpoint"), string("Unknown"));
    let ep_key = format!(
        "{}|{}|{}",
        endpoint.to_js_string(),
        model.to_js_string(),
        provider_or_unknown
    );
    {
        let meta = Value::obj(vec![
            ("endpoint".into(), endpoint),
            ("rawModel".into(), model),
            ("provider".into(), provider),
        ]);
        let target = ensure_obj_field(&mut day, "byEndpoint");
        add_to_counter(target, &ep_key, &with_meta(meta));
    }
    day
}

// ─── usageRepo: inti agregasi getUsageStats ──────────────────────────────

/// Tambah counter statistik (bentuk byProvider/byModel/dst. di
/// getUsageStats): buat dengan field awal bila belum ada, lalu
/// jumlahkan requests/token/biaya. Mengembalikan referensi
/// counter untuk pembaruan lastUsed pemanggil.
fn bump_stats<'a>(
    map: &'a mut Value,
    key: &str,
    init: Vec<(String, Value)>,
    requests: f64,
    prompt: f64,
    completion: f64,
    cached: f64,
    cost: f64,
) -> &'a mut Value {
    if map.get(key).is_none() {
        let mut pairs = vec![
            ("requests".into(), num(0.0)),
            ("promptTokens".into(), num(0.0)),
            ("completionTokens".into(), num(0.0)),
            ("cachedTokens".into(), num(0.0)),
            ("cost".into(), num(0.0)),
        ];
        pairs.extend(init);
        map.set(key, Value::obj(pairs));
    }
    let counter = map.get_mut(key).expect("baru dibuat");
    for (field, delta) in [
        ("requests", requests),
        ("promptTokens", prompt),
        ("completionTokens", completion),
        ("cachedTokens", cached),
        ("cost", cost),
    ] {
        let current = num_or_zero(counter.get(field));
        counter.set(field, num(current + delta));
    }
    counter
}

/// `if (dateKey > (counter.lastUsed || "")) counter.lastUsed = dateKey`
/// — perbandingan string UTF-16 persis JS.
fn touch_last_used_key(counter: &mut Value, date_key: &str) {
    let current = match counter.get("lastUsed") {
        Some(v) if v.truthy() => v.to_js_string(),
        _ => String::new(),
    };
    if cmp_utf16(date_key, &current) == Ordering::Greater {
        counter.set("lastUsed", string(date_key));
    }
}

/// Overlay lastUsed: `new Date(ts) > new Date(counter.lastUsed)`.
fn touch_last_used_ts(counter: &mut Value, timestamp: &Value) {
    let current = counter.get("lastUsed").cloned().unwrap_or(Value::Null);
    if date_ms_of_value(timestamp) > date_ms_of_value(&current) {
        counter.set("lastUsed", timestamp.clone());
    }
}

fn map_lookup<'a>(map: &'a Value, key: &str) -> Option<&'a Value> {
    map.get(key).filter(|v| v.truthy())
}

fn display_provider(node_names: &Value, provider: &Value) -> Value {
    // providerNodeNameMap[provider] || provider
    match map_lookup(node_names, &provider.to_js_string()) {
        Some(name) => name.clone(),
        None => provider.clone(),
    }
}

fn account_name(connection_map: &Value, connection_id: &str) -> String {
    match map_lookup(connection_map, connection_id) {
        Some(name) => name.to_js_string(),
        None => {
            let head: String = connection_id.chars().take(8).collect();
            format!("Account {head}...")
        }
    }
}

/// Inti agregasi `getUsageStats(period)` tanpa DB: pemanggil JS
/// mengambil baris (dayRows terfilter rentang untuk mode harian,
/// liveRows terfilter cutoff untuk 24h/today, overlayRows jendela
/// 2 hari) + peta nama, inti ini menjumlahkan persis seperti
/// aslinya — termasuk keanehan yang dipertahankan: bucket
/// byApiKey "local-no-key" menggabungkan semua model, hash bucket
/// harian memakai kunci ter-trim sedangkan live/overlay memakai
/// kunci mentah, totalRequests = jumlah byProvider (bukan
/// hitungan baris), dan lastUsed harian mulai dari dateKey lalu
/// ditimpa timestamp overlay yang lebih baru.
pub fn aggregate_usage_stats_core(input: &Value) -> Value {
    let period = input
        .get("period")
        .map(|v| v.to_js_string())
        .unwrap_or_else(|| "all".to_owned());
    let connection_map = input.get("connectionMap").cloned().unwrap_or(Value::Obj(Vec::new()));
    let node_names = input
        .get("providerNodeNameMap")
        .cloned()
        .unwrap_or(Value::Obj(Vec::new()));
    let api_key_map = input.get("apiKeyMap").cloned().unwrap_or(Value::Obj(Vec::new()));

    let mut total_prompt = 0.0;
    let mut total_completion = 0.0;
    let mut total_cached = 0.0;
    let mut total_cost = 0.0;
    let mut by_provider = Value::Obj(Vec::new());
    let mut by_model = Value::Obj(Vec::new());
    let mut by_account = Value::Obj(Vec::new());
    let mut by_api_key = Value::Obj(Vec::new());
    let mut by_endpoint = Value::Obj(Vec::new());

    let use_daily = period != "24h" && period != "today";
    if use_daily {
        let day_rows = match input.get("dayRows") {
            Some(Value::Arr(rows)) => rows.clone(),
            _ => Vec::new(),
        };
        for row in &day_rows {
            let date_key = row
                .get("dateKey")
                .map(|v| v.to_js_string())
                .unwrap_or_default();
            let day = row.get("data").cloned().unwrap_or(Value::Obj(Vec::new()));
            total_prompt += num_or_zero(day.get("promptTokens"));
            total_completion += num_or_zero(day.get("completionTokens"));
            total_cached += num_or_zero(day.get("cachedTokens"));
            total_cost += num_or_zero(day.get("cost"));

            if let Some(providers) = day.get("byProvider") {
                for (prov, p) in providers.entries_js_order() {
                    bump_stats(
                        &mut by_provider,
                        prov,
                        Vec::new(),
                        num_or_zero(p.get("requests")),
                        num_or_zero(p.get("promptTokens")),
                        num_or_zero(p.get("completionTokens")),
                        num_or_zero(p.get("cachedTokens")),
                        num_or_zero(p.get("cost")),
                    );
                }
            }

            if let Some(models) = day.get("byModel") {
                for (mk, m) in models.entries_js_order() {
                    let raw_model = or_value(
                        m.get("rawModel"),
                        string(mk.split('|').next().unwrap_or("")),
                    );
                    let provider = or_value(
                        m.get("provider"),
                        string(mk.split('|').nth(1).unwrap_or("")),
                    );
                    let stats_key = if provider.truthy() {
                        format!("{} ({})", raw_model.to_js_string(), provider.to_js_string())
                    } else {
                        raw_model.to_js_string()
                    };
                    let counter = bump_stats(
                        &mut by_model,
                        &stats_key,
                        vec![
                            ("rawModel".into(), raw_model),
                            ("provider".into(), display_provider(&node_names, &provider)),
                            ("lastUsed".into(), string(&date_key)),
                        ],
                        num_or_zero(m.get("requests")),
                        num_or_zero(m.get("promptTokens")),
                        num_or_zero(m.get("completionTokens")),
                        num_or_zero(m.get("cachedTokens")),
                        num_or_zero(m.get("cost")),
                    );
                    touch_last_used_key(counter, &date_key);
                }
            }

            if let Some(accounts) = day.get("byAccount") {
                for (conn_id, a) in accounts.entries_js_order() {
                    let name = account_name(&connection_map, conn_id);
                    let raw_model = or_value(a.get("rawModel"), string(""));
                    let provider = or_value(a.get("provider"), string(""));
                    let account_key = format!(
                        "{} ({} - {})",
                        raw_model.to_js_string(),
                        provider.to_js_string(),
                        name
                    );
                    let counter = bump_stats(
                        &mut by_account,
                        &account_key,
                        vec![
                            ("rawModel".into(), raw_model),
                            ("provider".into(), display_provider(&node_names, &provider)),
                            ("connectionId".into(), string(conn_id)),
                            ("accountName".into(), string(&name)),
                            ("lastUsed".into(), string(&date_key)),
                        ],
                        num_or_zero(a.get("requests")),
                        num_or_zero(a.get("promptTokens")),
                        num_or_zero(a.get("completionTokens")),
                        num_or_zero(a.get("cachedTokens")),
                        num_or_zero(a.get("cost")),
                    );
                    touch_last_used_key(counter, &date_key);
                }
            }

            if let Some(api_keys) = day.get("byApiKey") {
                for (_key, ak) in api_keys.entries_js_order() {
                    let raw_model = or_value(ak.get("rawModel"), string(""));
                    let provider = or_value(ak.get("provider"), string(""));
                    let api_key_raw = ak.get("apiKey").cloned().unwrap_or(Value::Null);
                    let api_key_val: Option<String> = if api_key_raw.truthy() {
                        Some(js_trim(&api_key_raw.to_js_string()).to_owned())
                    } else {
                        None
                    };
                    let key_info = api_key_val
                        .as_deref()
                        .and_then(|k| map_lookup(&api_key_map, k).cloned());
                    let masked = api_key_val.as_deref().and_then(|k| mask_api_key(Some(k)));
                    let key_name = match key_info
                        .as_ref()
                        .and_then(|info| info.get("name"))
                        .filter(|v| v.truthy())
                    {
                        Some(name) => name.clone(),
                        None => match (&api_key_val, &masked) {
                            (Some(_), Some(m)) => string(m),
                            (Some(k), None) => {
                                let head: String = k.chars().take(8).collect();
                                string(&format!("{head}..."))
                            }
                            _ => string("Local (No API Key)"),
                        },
                    };
                    let api_key_key = masked.clone().unwrap_or_else(|| "local-no-key".to_owned());
                    let bucket_key = match &api_key_val {
                        Some(k) => api_key_bucket_key(k, &raw_model, &provider),
                        None => "local-no-key".to_owned(),
                    };
                    let counter = bump_stats(
                        &mut by_api_key,
                        &bucket_key,
                        vec![
                            ("rawModel".into(), raw_model),
                            ("provider".into(), display_provider(&node_names, &provider)),
                            ("apiKeyMasked".into(), opt_string(masked.as_deref())),
                            ("keyName".into(), key_name),
                            ("apiKeyKey".into(), string(&api_key_key)),
                            ("lastUsed".into(), string(&date_key)),
                        ],
                        num_or_zero(ak.get("requests")),
                        num_or_zero(ak.get("promptTokens")),
                        num_or_zero(ak.get("completionTokens")),
                        num_or_zero(ak.get("cachedTokens")),
                        num_or_zero(ak.get("cost")),
                    );
                    touch_last_used_key(counter, &date_key);
                }
            }

            if let Some(endpoints) = day.get("byEndpoint") {
                for (ep_key, ep) in endpoints.entries_js_order() {
                    let endpoint = or_value(
                        ep.get("endpoint"),
                        string(ep_key.split('|').next().unwrap_or("Unknown")),
                    );
                    let endpoint = if endpoint.truthy() {
                        endpoint
                    } else {
                        string("Unknown")
                    };
                    let raw_model = or_value(ep.get("rawModel"), string(""));
                    let provider = or_value(ep.get("provider"), string(""));
                    let counter = bump_stats(
                        &mut by_endpoint,
                        ep_key,
                        vec![
                            ("endpoint".into(), endpoint),
                            ("rawModel".into(), raw_model),
                            ("provider".into(), display_provider(&node_names, &provider)),
                            ("lastUsed".into(), string(&date_key)),
                        ],
                        num_or_zero(ep.get("requests")),
                        num_or_zero(ep.get("promptTokens")),
                        num_or_zero(ep.get("completionTokens")),
                        num_or_zero(ep.get("cachedTokens")),
                        num_or_zero(ep.get("cost")),
                    );
                    touch_last_used_key(counter, &date_key);
                }
            }
        }

        // Overlay lastUsed presisi dari history (jendela caller).
        let overlay_rows = match input.get("overlayRows") {
            Some(Value::Arr(rows)) => rows.clone(),
            _ => Vec::new(),
        };
        for e in &overlay_rows {
            let ts = e.get("timestamp").map(|v| v.to_js_string()).unwrap_or_default();
            let provider = e.get("provider").cloned().unwrap_or(Value::Null);
            let model = e.get("model").cloned().unwrap_or(Value::Null);
            let model_key = if provider.truthy() {
                format!("{} ({})", model.to_js_string(), provider.to_js_string())
            } else {
                model.to_js_string()
            };
            if let Some(counter) = by_model.get_mut(&model_key) {
                touch_last_used_ts(counter, &string(&ts));
            }
            if let Some(conn) = e.get("connectionId").filter(|v| v.truthy()) {
                let conn_id = conn.to_js_string();
                let name = account_name(&connection_map, &conn_id);
                let account_key = format!(
                    "{} ({} - {})",
                    model.to_js_string(),
                    provider.to_js_string(),
                    name
                );
                if let Some(counter) = by_account.get_mut(&account_key) {
                    touch_last_used_ts(counter, &string(&ts));
                }
            }
            let api_key_key = match e.get("apiKey") {
                Some(Value::Str(k)) if !k.is_empty() => api_key_bucket_key(k, &model, &provider),
                _ => "local-no-key".to_owned(),
            };
            if let Some(counter) = by_api_key.get_mut(&api_key_key) {
                touch_last_used_ts(counter, &string(&ts));
            }
            let endpoint = or_value(e.get("endpoint"), string("Unknown"));
            let provider_or_unknown = if provider.truthy() {
                provider.to_js_string()
            } else {
                "unknown".to_owned()
            };
            let endpoint_key = format!(
                "{}|{}|{}",
                endpoint.to_js_string(),
                model.to_js_string(),
                provider_or_unknown
            );
            if let Some(counter) = by_endpoint.get_mut(&endpoint_key) {
                touch_last_used_ts(counter, &string(&ts));
            }
        }
    } else {
        // 24h / today: baris live terfilter cutoff oleh caller.
        let live_rows = match input.get("liveRows") {
            Some(Value::Arr(rows)) => rows.clone(),
            _ => Vec::new(),
        };
        for r in &live_rows {
            let tokens = r.get("tokens").cloned().unwrap_or(Value::Obj(Vec::new()));
            // promptTokens: tokens alias dulu, lalu kolom baris.
            let prompt = {
                let from_tokens = token_counts(&tokens).input;
                if from_tokens != 0.0 {
                    from_tokens
                } else {
                    num_or_zero(r.get("promptTokens"))
                }
            };
            let completion = {
                let from_tokens = token_counts(&tokens).output;
                if from_tokens != 0.0 {
                    from_tokens
                } else {
                    num_or_zero(r.get("completionTokens"))
                }
            };
            let cached = token_counts(&tokens).cached;
            let entry_cost = num_or_zero(r.get("cost"));
            let provider = r.get("provider").cloned().unwrap_or(Value::Null);
            let model = r.get("model").cloned().unwrap_or(Value::Null);
            let timestamp = r.get("timestamp").cloned().unwrap_or(Value::Null);
            let provider_display = display_provider(&node_names, &provider);

            total_prompt += prompt;
            total_completion += completion;
            total_cached += cached;
            total_cost += entry_cost;

            bump_stats(
                &mut by_provider,
                &provider.to_js_string(),
                Vec::new(),
                1.0,
                prompt,
                completion,
                cached,
                entry_cost,
            );

            let model_key = if provider.truthy() {
                format!("{} ({})", model.to_js_string(), provider.to_js_string())
            } else {
                model.to_js_string()
            };
            let counter = bump_stats(
                &mut by_model,
                &model_key,
                vec![
                    ("rawModel".into(), model.clone()),
                    ("provider".into(), provider_display.clone()),
                    ("lastUsed".into(), timestamp.clone()),
                ],
                1.0,
                prompt,
                completion,
                cached,
                entry_cost,
            );
            touch_last_used_ts(counter, &timestamp);

            if let Some(conn) = r.get("connectionId").filter(|v| v.truthy()) {
                let conn_id = conn.to_js_string();
                let name = account_name(&connection_map, &conn_id);
                let account_key = format!(
                    "{} ({} - {})",
                    model.to_js_string(),
                    provider.to_js_string(),
                    name
                );
                let counter = bump_stats(
                    &mut by_account,
                    &account_key,
                    vec![
                        ("rawModel".into(), model.clone()),
                        ("provider".into(), provider_display.clone()),
                        ("connectionId".into(), conn.clone()),
                        ("accountName".into(), string(&name)),
                        ("lastUsed".into(), timestamp.clone()),
                    ],
                    1.0,
                    prompt,
                    completion,
                    cached,
                    entry_cost,
                );
                touch_last_used_ts(counter, &timestamp);
            }

            match r.get("apiKey") {
                Some(Value::Str(raw_key)) if !raw_key.is_empty() => {
                    let trimmed = js_trim(raw_key).to_owned();
                    let key_info = map_lookup(&api_key_map, &trimmed).cloned();
                    let masked = mask_api_key(Some(&trimmed));
                    let key_name = match key_info
                        .as_ref()
                        .and_then(|info| info.get("name"))
                        .filter(|v| v.truthy())
                    {
                        Some(name) => name.clone(),
                        None => match &masked {
                            Some(m) => string(m),
                            None => {
                                let head: String = raw_key.chars().take(8).collect();
                                string(&format!("{head}..."))
                            }
                        },
                    };
                    // Hash dari kunci MENTAH (bukan trim) — persis asli.
                    let ak_key = api_key_bucket_key(raw_key, &model, &provider);
                    let counter = bump_stats(
                        &mut by_api_key,
                        &ak_key,
                        vec![
                            ("rawModel".into(), model.clone()),
                            ("provider".into(), provider_display.clone()),
                            ("apiKeyMasked".into(), opt_string(masked.as_deref())),
                            ("keyName".into(), key_name),
                            (
                                "apiKeyKey".into(),
                                opt_string(masked.as_deref()),
                            ),
                            ("lastUsed".into(), timestamp.clone()),
                        ],
                        1.0,
                        prompt,
                        completion,
                        cached,
                        entry_cost,
                    );
                    touch_last_used_ts(counter, &timestamp);
                }
                _ => {
                    let counter = bump_stats(
                        &mut by_api_key,
                        "local-no-key",
                        vec![
                            ("rawModel".into(), model.clone()),
                            ("provider".into(), provider_display.clone()),
                            ("apiKeyMasked".into(), Value::Null),
                            ("keyName".into(), string("Local (No API Key)")),
                            ("apiKeyKey".into(), string("local-no-key")),
                            ("lastUsed".into(), timestamp.clone()),
                        ],
                        1.0,
                        prompt,
                        completion,
                        cached,
                        entry_cost,
                    );
                    touch_last_used_ts(counter, &timestamp);
                }
            }

            let endpoint = or_value(r.get("endpoint"), string("Unknown"));
            let provider_or_unknown = if provider.truthy() {
                provider.to_js_string()
            } else {
                "unknown".to_owned()
            };
            let ep_key = format!(
                "{}|{}|{}",
                endpoint.to_js_string(),
                model.to_js_string(),
                provider_or_unknown
            );
            let counter = bump_stats(
                &mut by_endpoint,
                &ep_key,
                vec![
                    ("endpoint".into(), endpoint),
                    ("rawModel".into(), model),
                    ("provider".into(), provider_display),
                    ("lastUsed".into(), timestamp.clone()),
                ],
                1.0,
                prompt,
                completion,
                cached,
                entry_cost,
            );
            touch_last_used_ts(counter, &timestamp);
        }
    }

    let total_requests: f64 = by_provider
        .entries_js_order()
        .iter()
        .map(|(_, p)| num_or_zero(p.get("requests")))
        .sum();

    Value::obj(vec![
        ("totalRequests".into(), num(total_requests)),
        ("totalPromptTokens".into(), num(total_prompt)),
        ("totalCompletionTokens".into(), num(total_completion)),
        ("totalCachedTokens".into(), num(total_cached)),
        ("totalCost".into(), num(total_cost)),
        ("byProvider".into(), by_provider),
        ("byModel".into(), by_model),
        ("byAccount".into(), by_account),
        ("byApiKey".into(), by_api_key),
        ("byEndpoint".into(), by_endpoint),
    ])
}

// ─── usageRepo: last10Minutes, recent, active, chart ─────────────────────

/// Bucket 10 menit terakhir getUsageStats: 10 bucket menit
/// sejajar epoch, baris di luar jendela diabaikan. `now_ms`
/// eksplisit (JS asli Date.now()).
pub fn last10_minutes(rows: &Value, now_ms: f64) -> Value {
    let current_minute_start = (now_ms / 60_000.0).floor() * 60_000.0;
    let mut buckets: Vec<Value> = (0..10)
        .map(|_| {
            Value::obj(vec![
                ("requests".into(), num(0.0)),
                ("promptTokens".into(), num(0.0)),
                ("completionTokens".into(), num(0.0)),
                ("cost".into(), num(0.0)),
            ])
        })
        .collect();
    if let Value::Arr(rows) = rows {
        for r in rows {
            let tt = r
                .get("timestamp")
                .map(date_ms_of_value)
                .unwrap_or(f64::NAN);
            let minute_start = (tt / 60_000.0).floor() * 60_000.0;
            let idx = ((minute_start - (current_minute_start - 9.0 * 60_000.0)) / 60_000.0) as i64;
            if (0..10).contains(&idx) && minute_start.is_finite() {
                let bucket = &mut buckets[idx as usize];
                for (field, delta) in [
                    ("requests", 1.0),
                    ("promptTokens", num_or_zero(r.get("promptTokens"))),
                    ("completionTokens", num_or_zero(r.get("completionTokens"))),
                    ("cost", num_or_zero(r.get("cost"))),
                ] {
                    let current = num_or_zero(bucket.get(field));
                    bucket.set(field, num(current + delta));
                }
            }
        }
    }
    Value::Arr(buckets)
}

/// Dedup recent requests (getUsageStats/getActiveRequests):
/// urut timestamp desc (stabil, komparator NaN = sama), buang
/// token nol, dedup model|provider|prompt|completion|menit,
/// ambil 20. `include_cached` membedakan dua varian asli.
pub fn recent_requests(rows: &Value, include_cached: bool) -> Value {
    let mut items: Vec<Value> = Vec::new();
    if let Value::Arr(rows) = rows {
        for r in rows {
            let tokens = r.get("tokens").cloned().unwrap_or(Value::Obj(Vec::new()));
            let counts = token_counts(&tokens);
            let mut pairs = vec![
                (
                    "timestamp".into(),
                    r.get("timestamp").cloned().unwrap_or(Value::Null),
                ),
                ("model".into(), r.get("model").cloned().unwrap_or(Value::Null)),
                (
                    "provider".into(),
                    or_value(r.get("provider"), string("")),
                ),
                ("promptTokens".into(), num(counts.input)),
                ("completionTokens".into(), num(counts.output)),
            ];
            if include_cached {
                pairs.push(("cachedTokens".into(), num(counts.cached)));
            }
            pairs.push((
                "status".into(),
                or_value(r.get("status"), string("ok")),
            ));
            items.push(Value::obj(pairs));
        }
    }
    items.sort_by(|a, b| {
        let ta = a.get("timestamp").map(date_ms_of_value).unwrap_or(f64::NAN);
        let tb = b.get("timestamp").map(date_ms_of_value).unwrap_or(f64::NAN);
        // new Date(b) - new Date(a); NaN diperlakukan sort JS
        // sebagai 0 (urutan asli dipertahankan).
        match tb.partial_cmp(&ta) {
            Some(order) => order,
            None => Ordering::Equal,
        }
    });
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::new();
    for e in items {
        let prompt = num_or_zero(e.get("promptTokens"));
        let completion = num_or_zero(e.get("completionTokens"));
        if prompt == 0.0 && completion == 0.0 {
            continue;
        }
        let minute: String = e
            .get("timestamp")
            .map(|v| v.to_js_string())
            .unwrap_or_default()
            .chars()
            .take(16)
            .collect();
        let key = format!(
            "{}|{}|{}|{}|{}",
            e.get("model").map(|v| v.to_js_string()).unwrap_or_default(),
            e.get("provider").map(|v| v.to_js_string()).unwrap_or_default(),
            number_to_string(prompt),
            number_to_string(completion),
            minute
        );
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(e);
        if out.len() >= 20 {
            break;
        }
    }
    Value::Arr(out)
}

/// Parse kunci model pending "model (provider)" — regex
/// /^(.*) \((.*)\)$/ greedy: " (" terakhir yang menutup di akhir.
fn parse_pending_model_key(model_key: &str) -> Option<(&str, &str)> {
    if !model_key.ends_with(')') {
        return None;
    }
    let idx = model_key.rfind(" (")?;
    Some((&model_key[..idx], &model_key[idx + 2..model_key.len() - 1]))
}

/// Active requests dari pendingRequests.byAccount +
/// connectionMap (getActiveRequests/getUsageStats, sama persis).
pub fn active_requests(by_account: &Value, connection_map: &Value) -> Value {
    let mut out: Vec<Value> = Vec::new();
    for (connection_id, models) in by_account.entries_js_order() {
        for (model_key, count_value) in models.entries_js_order() {
            let count = count_value.to_number();
            if count > 0.0 {
                let name = account_name(connection_map, connection_id);
                let (model, provider) = match parse_pending_model_key(model_key) {
                    Some((m, p)) => (m.to_owned(), p.to_owned()),
                    None => (model_key.clone(), "unknown".to_owned()),
                };
                out.push(Value::obj(vec![
                    ("model".into(), string(&model)),
                    ("provider".into(), string(&provider)),
                    ("account".into(), string(&name)),
                    ("count".into(), count_value.clone()),
                ]));
            }
        }
    }
    Value::Arr(out)
}

const MONTH_SHORT: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// Label jam en-US hour12:false "HH:mm" pada offset zona.
fn hour_label(timestamp_ms: f64, offset_minutes: f64) -> String {
    let shifted = timestamp_ms + offset_minutes * 60_000.0;
    let minute_of_day = ((shifted / 60_000.0).floor() as i64).rem_euclid(1440);
    format!("{:02}:{:02}", minute_of_day / 60, minute_of_day % 60)
}

/// Label tanggal en-US {month:"short", day:"numeric"}: "Dec 4".
fn day_label(days: i64) -> String {
    let (_, month, day) = civil_from_days(days);
    format!("{} {}", MONTH_SHORT[(month - 1) as usize], day)
}

fn chart_bucket(label: String, tokens: f64, cost: f64, requests: f64) -> Value {
    Value::obj(vec![
        ("label".into(), string(&label)),
        ("tokens".into(), num(tokens)),
        ("cost".into(), num(cost)),
        ("requests".into(), num(requests)),
    ])
}

/// Inti `getChartData(period)` tanpa DB. Input: {period, nowMs,
/// startOfDayMs, tzOffsetMinutes, todayKey, rows, dayRows}.
/// - today: 24 bucket jam dari startOfDay lokal caller.
/// - 24h: 24 bucket jam mundur dari nowMs (bucket terakhir
///   dijepit, baris > now dibuang — persis asli).
/// - all: dari dateKey terawal sampai todayKey inklusif.
/// - selain itu: 7/30/60 hari (periode tak dikenal -> 60,
///   persis ternary asli) mundur dari todayKey.
/// Label en-US dibentuk manual; wrapper menggerbang transisi
/// DST di dalam jendela (offset berubah) ke fallback.
pub fn chart_data_core(input: &Value) -> Value {
    let period = input
        .get("period")
        .map(|v| v.to_js_string())
        .unwrap_or_else(|| "7d".to_owned());
    let now_ms = num_or_zero(input.get("nowMs"));
    let offset = num_or_zero(input.get("tzOffsetMinutes"));
    let rows = match input.get("rows") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };

    if period == "today" || period == "24h" {
        let bucket_count = 24usize;
        let bucket_ms = 3_600_000.0;
        let start_time = if period == "today" {
            num_or_zero(input.get("startOfDayMs"))
        } else {
            now_ms - bucket_count as f64 * bucket_ms
        };
        let end_time = start_time + bucket_count as f64 * bucket_ms;
        let mut buckets: Vec<Value> = (0..bucket_count)
            .map(|i| chart_bucket(hour_label(start_time + i as f64 * bucket_ms, offset), 0.0, 0.0, 0.0))
            .collect();
        for r in &rows {
            let t = r
                .get("timestamp")
                .map(date_ms_of_value)
                .unwrap_or(f64::NAN);
            if period == "today" {
                if t < start_time || t >= end_time {
                    continue;
                }
            } else if t < start_time || t > now_ms {
                continue;
            }
            let raw_idx = ((t - start_time) / bucket_ms).floor();
            let idx = if period == "24h" {
                js_min(raw_idx, (bucket_count - 1) as f64)
            } else {
                raw_idx
            };
            if idx >= 0.0 && idx < bucket_count as f64 {
                let bucket = &mut buckets[idx as usize];
                let tokens = num_or_zero(bucket.get("tokens"))
                    + num_or_zero(r.get("promptTokens"))
                    + num_or_zero(r.get("completionTokens"));
                bucket.set("tokens", num(tokens));
                let cost = num_or_zero(bucket.get("cost")) + num_or_zero(r.get("cost"));
                bucket.set("cost", num(cost));
                let requests = num_or_zero(bucket.get("requests")) + 1.0;
                bucket.set("requests", num(requests));
            }
        }
        return Value::Arr(buckets);
    }

    let day_rows = match input.get("dayRows") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };
    let mut day_map: Vec<(String, Value)> = Vec::new();
    for r in &day_rows {
        let key = r.get("dateKey").map(|v| v.to_js_string()).unwrap_or_default();
        let data = r.get("data").cloned().unwrap_or(Value::Obj(Vec::new()));
        set_field_in(&mut day_map, &key, data);
    }
    let day_bucket = |days: i64| -> Value {
        let key = date_key_from_days(days);
        let data = day_map.iter().find(|(k, _)| *k == key).map(|(_, v)| v);
        match data {
            Some(d) => chart_bucket(
                day_label(days),
                num_or_zero(d.get("promptTokens")) + num_or_zero(d.get("completionTokens")),
                num_or_zero(d.get("cost")),
                num_or_zero(d.get("requests")),
            ),
            None => chart_bucket(day_label(days), 0.0, 0.0, 0.0),
        }
    };

    if period == "all" {
        if day_rows.is_empty() {
            return Value::Arr(Vec::new());
        }
        let earliest_key = day_rows[0]
            .get("dateKey")
            .map(|v| v.to_js_string())
            .unwrap_or_default();
        let today_key = input
            .get("todayKey")
            .map(|v| v.to_js_string())
            .unwrap_or_default();
        let (Some(earliest), Some(today)) =
            (parse_date_key(&earliest_key), parse_date_key(&today_key))
        else {
            return Value::Arr(Vec::new());
        };
        let diff_days = (today - earliest + 1).max(1);
        return Value::Arr((0..diff_days).map(|i| day_bucket(earliest + i)).collect());
    }

    let bucket_count: i64 = if period == "7d" {
        7
    } else if period == "30d" {
        30
    } else {
        60
    };
    let today_key = input
        .get("todayKey")
        .map(|v| v.to_js_string())
        .unwrap_or_default();
    let Some(today) = parse_date_key(&today_key) else {
        return Value::Arr(Vec::new());
    };
    Value::Arr(
        (0..bucket_count)
            .map(|i| day_bucket(today - (bucket_count - 1 - i)))
            .collect(),
    )
}

/// Persentil nearest-rank (prometheus.js, sama dengan stats.rs
/// R2 — diulang di modul usage karena agregasi peringkat/usage
/// memakainya; wrapper usageNative tidak bergantung urutan
/// wiring lib.rs). Kosong -> 0, p NaN -> None (undefined JS).
pub fn percentile(values: &[f64], p: f64) -> Option<f64> {
    let mut arr: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if arr.is_empty() {
        return Some(0.0);
    }
    arr.sort_by(|a, b| a.partial_cmp(b).expect("finite sudah disaring"));
    let idx = js_min(
        (arr.len() - 1) as f64,
        js_max(0.0, (p / 100.0 * arr.len() as f64).ceil() - 1.0),
    );
    if idx.is_nan() {
        return None;
    }
    Some(arr[idx as usize])
}

/// Estimasi p95 bucket latensi (healthCollector/freeScore).
pub fn estimate_p95_from_buckets(counts: &[f64; 6], latency_count: f64) -> Option<f64> {
    const BUCKET_MAX: [f64; 6] = [500.0, 1000.0, 2000.0, 5000.0, 15000.0, 15000.0];
    if latency_count == 0.0 || latency_count.is_nan() || latency_count <= 0.0 {
        return None;
    }
    let target = (0.95 * latency_count).ceil();
    let mut cumulative = 0.0;
    for (i, count) in counts.iter().enumerate() {
        cumulative += count;
        if cumulative >= target {
            return Some(BUCKET_MAX[i]);
        }
    }
    None
}

// ─── quotaPool: inti murni ───────────────────────────────────────────────

pub const QUOTA_RESERVE_TTL_MS: f64 = 10.0 * 60.0 * 1000.0;

/// Pecah "provider/model..." pada `/` pertama (poolKeyOf/
/// getPoolUsage/reserveQuota semuanya pola ini). Tanpa `/`:
/// provider = seluruh string, model = "".
pub fn split_pool_key(model_str: &str) -> (String, String) {
    match model_str.find('/') {
        Some(idx) => (
            model_str[..idx].to_owned(),
            model_str[idx + 1..].to_owned(),
        ),
        None => (model_str.to_owned(), String::new()),
    }
}

/// `poolKeyOf` dengan provider yang SUDAH dikanonikalisasi
/// caller JS (registry tetap di JS): gabung kembali.
pub fn pool_key_of(canonical_provider: &str, model_str: &str) -> String {
    let (_, rest) = split_pool_key(model_str);
    format!("{canonical_provider}/{rest}")
}

/// Panjang string dalam unit UTF-16 (`.length` JS).
fn utf16_len(s: &str) -> f64 {
    s.encode_utf16().count() as f64
}

/// `extractPromptText` scorer.js atas body JSON: giliran user
/// terakhir + system bila ada pesan user; selain itu semua
/// pesan; `prompt` string sebagai jalan terakhir. Teks blok
/// array: field text string, atau blok string langsung.
pub fn extract_prompt_text(body: &Value) -> String {
    if !body.is_obj() {
        return String::new();
    }
    let mut texts: Vec<String> = Vec::new();
    let push_content = |content: Option<&Value>, texts: &mut Vec<String>| {
        match content {
            Some(Value::Str(s)) => {
                if !js_trim(s).is_empty() {
                    texts.push(s.clone());
                }
            }
            Some(Value::Arr(blocks)) => {
                for block in blocks {
                    match block {
                        Value::Str(s) => {
                            if !js_trim(s).is_empty() {
                                texts.push(s.clone());
                            }
                        }
                        Value::Obj(_) => {
                            if let Some(Value::Str(t)) = block.get("text") {
                                if !js_trim(t).is_empty() {
                                    texts.push(t.clone());
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    };
    let msgs = body
        .get("messages")
        .filter(|v| v.truthy())
        .or_else(|| body.get("input").filter(|v| v.truthy()))
        .or_else(|| body.get("contents").filter(|v| v.truthy()))
        .cloned()
        .unwrap_or(Value::Arr(Vec::new()));
    if let Value::Arr(msgs) = &msgs {
        let mut last_user: Option<&Value> = None;
        for m in msgs {
            if !m.is_obj() {
                continue;
            }
            let role = m.get("role").and_then(|v| v.as_str());
            if role == Some("user") || role == Some("human") {
                last_user = Some(m);
            }
        }
        if let Some(user) = last_user {
            let content = user
                .get("content")
                .filter(|v| !matches!(v, Value::Null))
                .cloned()
                .or_else(|| {
                    // parts?.map(p => p?.text || "") ?? ""
                    match user.get("parts") {
                        Some(Value::Arr(parts)) => Some(Value::Arr(
                            parts
                                .iter()
                                .map(|p| {
                                    or_value(p.get("text"), string(""))
                                })
                                .collect(),
                        )),
                        _ => None,
                    }
                })
                .unwrap_or(string(""));
            push_content(Some(&content), &mut texts);
            for m in msgs {
                if m.is_obj() && m.get("role").and_then(|v| v.as_str()) == Some("system") {
                    let content = m
                        .get("content")
                        .filter(|v| !matches!(v, Value::Null))
                        .cloned()
                        .unwrap_or(string(""));
                    push_content(Some(&content), &mut texts);
                }
            }
            return texts.join("\n");
        }
        for m in msgs {
            if !m.is_obj() {
                continue;
            }
            let content = m
                .get("content")
                .filter(|v| !matches!(v, Value::Null))
                .cloned()
                .or_else(|| {
                    match m.get("parts") {
                        Some(Value::Arr(parts)) => Some(Value::Arr(
                            parts
                                .iter()
                                .map(|p| or_value(p.get("text"), string("")))
                                .collect(),
                        )),
                        _ => None,
                    }
                })
                .unwrap_or(string(""));
            push_content(Some(&content), &mut texts);
        }
        return texts.join("\n");
    }
    if let Some(Value::Str(prompt)) = body.get("prompt") {
        return prompt.clone();
    }
    String::new()
}

/// `collectSignals` scorer.js (bagian yang dipakai estimasi
/// token + skor): totalChars seluruh riwayat, hitungan
/// file/tool, hasTools. `text`/`promptChars` ikut dikembalikan.
pub fn collect_signals(body: &Value) -> Value {
    let text = extract_prompt_text(body);
    let msgs = if body.is_obj() {
        body.get("messages")
            .filter(|v| v.truthy())
            .or_else(|| body.get("input").filter(|v| v.truthy()))
            .or_else(|| body.get("contents").filter(|v| v.truthy()))
            .cloned()
            .unwrap_or(Value::Arr(Vec::new()))
    } else {
        Value::Arr(Vec::new())
    };
    let (message_count, mut total_chars, mut file_count, mut tool_call_count) =
        match &msgs {
            Value::Arr(items) => (items.len() as f64, 0.0, 0.0, 0.0),
            _ => (0.0, 0.0, 0.0, 0.0),
        };
    if let Value::Arr(items) = &msgs {
        for m in items {
            if !m.is_obj() {
                continue;
            }
            match m.get("content") {
                Some(Value::Str(s)) => total_chars += utf16_len(s),
                Some(Value::Arr(blocks)) => {
                    for b in blocks {
                        if let Some(Value::Str(t)) = b.get("text") {
                            total_chars += utf16_len(t);
                        }
                    }
                }
                _ => {}
            }
            if let Some(Value::Arr(parts)) = m.get("parts") {
                for p in parts {
                    if let Some(Value::Str(t)) = p.get("text") {
                        total_chars += utf16_len(t);
                    }
                }
            }
        }
        for m in items {
            if !m.is_obj() {
                continue;
            }
            if let Some(Value::Arr(blocks)) = m.get("content") {
                for b in blocks {
                    match b.get("type").and_then(|v| v.as_str()) {
                        Some("image_url") | Some("input_image") | Some("file")
                        | Some("document") => file_count += 1.0,
                        Some("tool_use") | Some("function_call") => tool_call_count += 1.0,
                        _ => {}
                    }
                }
            }
            if let Some(Value::Arr(calls)) = m.get("tool_calls") {
                tool_call_count += calls.len() as f64;
            }
            if m.get("role").and_then(|v| v.as_str()) == Some("tool") {
                tool_call_count += 1.0;
            }
        }
    }
    let has_tools = matches!(body.get("tools"), Some(Value::Arr(t)) if !t.is_empty());
    Value::obj(vec![
        ("text".into(), string(&text)),
        ("promptChars".into(), num(utf16_len(&text))),
        ("messageCount".into(), num(message_count)),
        ("totalChars".into(), num(total_chars)),
        ("fileCount".into(), num(file_count)),
        ("toolCallCount".into(), num(tool_call_count)),
        ("hasTools".into(), Value::Bool(has_tools)),
    ])
}

/// `estimateRequestTokens` quotaPool: prompt dari totalChars
/// (~4 char/token, min 1) + max_tokens (default 1024 bila
/// bukan angka).
pub fn estimate_request_tokens(body: &Value) -> f64 {
    let signals = collect_signals(body);
    let total_chars = num_or_zero(signals.get("totalChars"));
    let prompt_tokens = js_max(1.0, (total_chars / 4.0).ceil());
    let completion_tokens = match body.get("max_tokens") {
        Some(Value::Num(n)) => *n,
        _ => 1024.0,
    };
    prompt_tokens + completion_tokens
}

/// Pilih metrik pool paling ketat yang diketahui: tpm dulu,
/// lalu tpd. Mengembalikan (limit, used) atau None.
fn pool_limit_and_used(entry: &Value, states: &[Value]) -> Option<(f64, f64)> {
    for (limit_field, used_field) in [("tpmLimit", "tpmUsed"), ("tpdLimit", "tpdUsed")] {
        if let Some(Value::Num(limit)) = entry.get(limit_field) {
            if *limit > 0.0 {
                let used: f64 = states
                    .iter()
                    .map(|s| match s.get(used_field) {
                        Some(v) if !matches!(v, Value::Null) => v.to_number(),
                        _ => 0.0,
                    })
                    .sum();
                return Some((*limit, used));
            }
        }
    }
    None
}

/// Inti murni `getPoolUsage`: entry katalog (null -> null),
/// states semua koneksi pool, reserved aktif. Tanpa limit
/// diketahui -> null (pool tak terukur).
pub fn pool_usage_core(entry: &Value, states: &Value, reserved: f64) -> Value {
    if !entry.truthy() {
        return Value::Null;
    }
    let states: Vec<Value> = match states {
        Value::Arr(items) => items.clone(),
        _ => Vec::new(),
    };
    let Some((limit, used)) = pool_limit_and_used(entry, &states) else {
        return Value::Null;
    };
    let remaining = js_max(0.0, limit - used - reserved);
    Value::obj(vec![
        ("limit".into(), num(limit)),
        ("used".into(), num(used)),
        ("reserved".into(), num(reserved)),
        ("remaining".into(), num(remaining)),
        (
            "remainingFrac".into(),
            if limit > 0.0 {
                num(remaining / limit)
            } else {
                Value::Null
            },
        ),
    ])
}

/// Keputusan murni di dalam transaksi `reserveQuota`: tanpa
/// katalog/limit -> null; sisa < tokens -> {canReserve:false};
/// cukup -> {canReserve:true} + angka-angkanya. Insert/expire
/// tetap transaksi JS.
pub fn reserve_quota_decision(
    catalog: &Value,
    used_tpm: f64,
    used_tpd: f64,
    reserved: f64,
    tokens: f64,
) -> Value {
    if !catalog.truthy() {
        return Value::Null;
    }
    let (limit, used) = match (catalog.get("tpmLimit"), catalog.get("tpdLimit")) {
        (Some(Value::Num(limit)), _) if *limit > 0.0 => (*limit, used_tpm),
        (_, Some(Value::Num(limit))) if *limit > 0.0 => (*limit, used_tpd),
        _ => return Value::Null,
    };
    let remaining = limit - used - reserved;
    Value::obj(vec![
        ("canReserve".into(), Value::Bool(remaining >= tokens)),
        ("limit".into(), num(limit)),
        ("used".into(), num(used)),
        ("reserved".into(), num(reserved)),
        ("remaining".into(), num(remaining)),
        ("tokens".into(), num(tokens)),
    ])
}

/// Agregasi `getPoolReservedMap` atas baris reservasi:
/// status active + expiresAt > nowIso (perbandingan string ISO
/// persis SQL), jumlah token per poolKey, urutan sisip pertama.
pub fn sum_reserved_by_pool(rows: &Value, now_iso: &str) -> Value {
    let mut pairs: Vec<(String, Value)> = Vec::new();
    if let Value::Arr(rows) = rows {
        for row in rows {
            if row.get("status").and_then(|v| v.as_str()) != Some("active") {
                continue;
            }
            let expires = row
                .get("expiresAt")
                .map(|v| v.to_js_string())
                .unwrap_or_default();
            if cmp_utf16(&expires, now_iso) != Ordering::Greater {
                continue;
            }
            let key = row
                .get("poolKey")
                .map(|v| v.to_js_string())
                .unwrap_or_default();
            let tokens = num_or_zero(row.get("tokens"));
            let current = pairs
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| num_or_zero(Some(v)))
                .unwrap_or(0.0);
            set_field_in(&mut pairs, &key, num(current + tokens));
        }
    }
    Value::Obj(pairs)
}

/// Filter anggota quotaShared (resolveQuotaSharedMembers inti):
/// routable 1/true + filter model opsional -> "provider/modelId".
pub fn quota_shared_members(entries: &Value, model_filter: Option<&str>) -> Value {
    let mut out: Vec<Value> = Vec::new();
    if let Value::Arr(entries) = entries {
        for e in entries {
            let routable = matches!(e.get("routable"), Some(Value::Num(n)) if *n == 1.0)
                || matches!(e.get("routable"), Some(Value::Bool(true)));
            if !routable {
                continue;
            }
            let model_id = e.get("modelId").cloned().unwrap_or(Value::Null);
            if let Some(filter) = model_filter {
                if model_id.as_str() != Some(filter) {
                    continue;
                }
            }
            let provider = e.get("provider").cloned().unwrap_or(Value::Null);
            out.push(string(&format!(
                "{}/{}",
                provider.to_js_string(),
                model_id.to_js_string()
            )));
        }
    }
    Value::Arr(out)
}

/// `quotaSummary` strategies.js dengan nowMs eksplisit:
/// remainingFrac = min atas metrik berlimit (reservasi hanya
/// mengurangi tpm/tpd), remainingAbs = jumlah sisa tpm+tpd,
/// reset terjauh/terdekat dari exhaustedUntil atau akhir
/// jendela metrik. States kosong -> null.
pub fn quota_summary(states: &Value, limits: &Value, reserved_tokens: f64, now_ms: f64) -> Value {
    let states: Vec<Value> = match states {
        Value::Arr(items) if !items.is_empty() => items.clone(),
        _ => return Value::Null,
    };
    const METRICS: [(&str, f64); 4] = [
        ("rpm", 60_000.0),
        ("rpd", 86_400_000.0),
        ("tpm", 60_000.0),
        ("tpd", 86_400_000.0),
    ];
    let mut fracs: Vec<f64> = Vec::new();
    let mut abs = 0.0;
    let mut abs_known = false;
    for (metric, _) in METRICS {
        let limit = limits.get(&format!("{metric}Limit"));
        let used: f64 = states
            .iter()
            .map(|s| match s.get(&format!("{metric}Used")) {
                Some(v) if !matches!(v, Value::Null) => v.to_number(),
                _ => 0.0,
            })
            .sum();
        if let Some(Value::Num(limit)) = limit {
            if *limit > 0.0 {
                let reserved = if metric == "tpm" || metric == "tpd" {
                    reserved_tokens
                } else {
                    0.0
                };
                fracs.push(js_max(0.0, (limit - used - reserved) / limit));
                if metric == "tpm" || metric == "tpd" {
                    abs += js_max(0.0, limit - used - reserved_tokens);
                    abs_known = true;
                }
            }
        }
    }
    let mut reset_at: Option<f64> = None;
    let mut reset_soonest: Option<f64> = None;
    let mut exhausted = false;
    for state in &states {
        let exhausted_until = state.get("exhaustedUntil");
        if let Some(v) = exhausted_until.filter(|v| v.truthy()) {
            let until = v.to_number();
            if until > now_ms {
                exhausted = true;
                reset_at = Some(reset_at.map_or(until, |cur| js_max(cur, until)));
                reset_soonest = Some(reset_soonest.map_or(until, |cur| js_min(cur, until)));
                continue;
            }
        }
        for (metric, window_ms) in METRICS {
            if let Some(start) = state
                .get(&format!("{metric}WindowStart"))
                .filter(|v| v.truthy())
            {
                let end = start.to_number() + window_ms;
                if end > now_ms {
                    reset_at = Some(reset_at.map_or(end, |cur| js_max(cur, end)));
                    reset_soonest = Some(reset_soonest.map_or(end, |cur| js_min(cur, end)));
                }
            }
        }
    }
    Value::obj(vec![
        (
            "remainingFrac".into(),
            if fracs.is_empty() {
                Value::Null
            } else {
                num(fracs.iter().copied().fold(f64::INFINITY, js_min))
            },
        ),
        (
            "remainingAbs".into(),
            if abs_known { num(abs) } else { Value::Null },
        ),
        ("reserved".into(), num(reserved_tokens)),
        ("resetAtMs".into(), opt_num(reset_at)),
        ("resetSoonestMs".into(), opt_num(reset_soonest)),
        ("exhausted".into(), Value::Bool(exhausted)),
    ])
}

// ─── freeRankings: skor + peringkat ──────────────────────────────────────

/// `round(v, digits)` freeRankings: null/tak finite -> null.
pub fn round_ranking_value(v: Option<f64>, digits: f64) -> Option<f64> {
    let v = v?;
    if !v.is_finite() {
        return None;
    }
    let f = 10f64.powf(digits);
    Some(js_round(v * f) / f)
}

/// `mapAuthenticityVerdict` freeScore.js: (skor Q, gated).
/// "palsu" gerbang keluar; verdict tak dikenal = belum
/// terverifikasi 0.5.
pub fn map_authenticity_verdict(verdict: &Value) -> (Option<f64>, bool) {
    let text = if verdict.truthy() {
        verdict.to_js_string()
    } else {
        String::new()
    };
    match text.as_str() {
        "asli" => (Some(1.0), false),
        "lolos-ringan" => (Some(0.75), false),
        "palsu" => (None, true),
        _ => (Some(0.5), false),
    }
}

const LATENCY_BUCKET_COLS: [&str; 6] = [
    "latLt500",
    "latLt1000",
    "latLt2000",
    "latLt5000",
    "latLt15000",
    "latGte15000",
];

/// `aggregateDecayedRollupRows` freeScore.js: jumlah efektif
/// tertimbang peluruhan 0.5^(umur bucket/12 jam), baris chaos
/// dibuang, p95 estimasi bucket. Matematika peluruhan/p95 dari
/// free_score.rs/stats pola R2/R4.
pub fn aggregate_decayed_rollup_rows(rows: &Value, now_ms: f64) -> Value {
    let mut requests = 0.0;
    let mut successes = 0.0;
    let mut failures = 0.0;
    let mut latency_sum = 0.0;
    let mut latency_count = 0.0;
    let mut buckets = [0.0f64; 6];
    let mut last_error = Value::Null;
    let mut last_status = Value::Null;
    let mut first_bucket_hour: Option<f64> = None;
    let mut last_bucket_hour: Option<f64> = None;

    if let Value::Arr(rows) = rows {
        for r in rows {
            if r.get("source").and_then(|v| v.as_str()) == Some("chaos") {
                continue;
            }
            let bucket_hour = r
                .get("bucketHour")
                .map(|v| v.to_number())
                .unwrap_or(f64::NAN);
            let age_ms = if bucket_hour.is_finite() {
                now_ms - bucket_hour * 3_600_000.0
            } else {
                0.0
            };
            let w = free_score::time_decay_weight(age_ms);
            requests += num_or_zero(r.get("requests")) * w;
            successes += num_or_zero(r.get("successes")) * w;
            failures += num_or_zero(r.get("failures")) * w;
            latency_sum += num_or_zero(r.get("latencySumMs")) * w;
            latency_count += num_or_zero(r.get("latencyCount")) * w;
            for (i, col) in LATENCY_BUCKET_COLS.iter().enumerate() {
                buckets[i] += num_or_zero(r.get(col)) * w;
            }
            if let Some(err) = r.get("lastError").filter(|v| v.truthy()) {
                if !last_error.truthy() {
                    last_error = err.clone();
                }
            }
            if let Some(status) = r.get("lastStatus").filter(|v| v.truthy()) {
                last_status = status.clone();
            }
            if bucket_hour.is_finite() {
                first_bucket_hour = Some(
                    first_bucket_hour.map_or(bucket_hour, |cur| js_min(cur, bucket_hour)),
                );
                last_bucket_hour = Some(
                    last_bucket_hour.map_or(bucket_hour, |cur| js_max(cur, bucket_hour)),
                );
            }
        }
    }

    Value::obj(vec![
        ("requests".into(), num(requests)),
        ("successes".into(), num(successes)),
        ("failures".into(), num(failures)),
        (
            "successRate".into(),
            if requests > 0.0 {
                num(successes / requests)
            } else {
                Value::Null
            },
        ),
        (
            "avgLatencyMs".into(),
            if latency_count > 0.0 {
                num(js_round(latency_sum / latency_count))
            } else {
                Value::Null
            },
        ),
        (
            "p95LatencyMs".into(),
            opt_num(estimate_p95_from_buckets(&buckets, latency_count)),
        ),
        ("latencyCount".into(), num(latency_count)),
        ("lastError".into(), last_error),
        ("lastStatus".into(), last_status),
        ("firstBucketHour".into(), opt_num(first_bucket_hour)),
        ("lastBucketHour".into(), opt_num(last_bucket_hour)),
    ])
}

/// `scoreFreeModel` freeScore.js utuh: komponen S/L/A/Q/C,
/// kombinasi dari free_score.rs (R4). Input objek stats;
/// output bentuk asli termasuk breakdown/weights/raw.
pub fn score_free_model(stats: &Value) -> Value {
    let successes = stats.get("successes").cloned().unwrap_or(num(0.0));
    let failures = stats.get("failures").cloned().unwrap_or(num(0.0));
    let n = num_or_zero(Some(&successes)) + num_or_zero(Some(&failures));
    let s = free_score::wilson_lower_bound(
        successes.to_number(),
        n,
        free_score::WILSON_Z,
    );
    let p95 = stats
        .get("p95LatencyMs")
        .filter(|v| !matches!(v, Value::Null))
        .map(|v| v.to_number())
        .unwrap_or(f64::NAN);
    let l = free_score::latency_score(p95);
    let probes_ok = stats.get("probesOk").cloned().unwrap_or(num(0.0));
    let probes_total = stats.get("probesTotal").cloned().unwrap_or(num(0.0));
    let a = free_score::wilson_lower_bound(
        probes_ok.to_number(),
        probes_total.to_number(),
        free_score::WILSON_Z,
    );
    let verdict = stats
        .get("authenticityVerdict")
        .cloned()
        .unwrap_or(Value::Null);
    let (q, gated) = map_authenticity_verdict(&verdict);
    let c = match stats.get("quotaHeadroom") {
        Some(Value::Num(v)) if v.is_finite() => Some(js_max(0.0, js_min(1.0, *v))),
        _ => None,
    };
    let combined = free_score::combine_free_score([s, l, a, q, c], n, gated);
    let breakdown = Value::obj(vec![
        ("s".into(), opt_num(s)),
        ("l".into(), opt_num(l)),
        ("a".into(), opt_num(a)),
        ("q".into(), opt_num(q)),
        ("c".into(), opt_num(c)),
    ]);
    let weights = Value::obj(vec![
        ("s".into(), num(combined.weights[0])),
        ("l".into(), num(combined.weights[1])),
        ("a".into(), num(combined.weights[2])),
        ("q".into(), num(combined.weights[3])),
        ("c".into(), num(combined.weights[4])),
    ]);
    Value::obj(vec![
        ("score".into(), opt_num(combined.score)),
        ("confidence".into(), num(combined.confidence)),
        ("ranked".into(), Value::Bool(combined.ranked)),
        ("gated".into(), Value::Bool(gated)),
        (
            "gateReason".into(),
            if gated { string("palsu") } else { Value::Null },
        ),
        ("n".into(), num(n)),
        ("breakdown".into(), breakdown),
        ("weights".into(), weights),
        ("raw".into(), opt_num(combined.raw)),
    ])
}

/// Kunci peringkat ternormalisasi dari bagian-bagiannya:
/// provider sudah dikanonikalisasi + di-trim caller, model
/// di-trim di sini (normalizeFreeRankingKey).
pub fn normalize_free_ranking_key(canonical_provider: &str, model: &str) -> String {
    format!("{}/{}", canonical_provider, js_trim(model))
}

/// Normalisasi kunci pool "provider/model" yang providernya
/// sudah dikanonikalisasi caller (normalizePoolKey): tanpa `/`
/// -> trim utuh.
pub fn normalize_pool_key(canonical_provider: &str, pool_key: &str) -> String {
    match pool_key.find('/') {
        None => js_trim(pool_key).to_owned(),
        Some(idx) => normalize_free_ranking_key(canonical_provider, &pool_key[idx + 1..]),
    }
}

fn group_rows_by_key(rows: &[Value]) -> Vec<(String, Vec<Value>)> {
    let mut groups: Vec<(String, Vec<Value>)> = Vec::new();
    for row in rows {
        let key = row
            .get("key")
            .map(|v| v.to_js_string())
            .unwrap_or_default();
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, items)) => items.push(row.clone()),
            None => groups.push((key, vec![row.clone()])),
        }
    }
    groups
}

fn rounded_field(value: &Value, digits: f64) -> Value {
    match value {
        Value::Num(n) => opt_num(round_ranking_value(Some(*n), digits)),
        _ => Value::Null,
    }
}

/// Inti murni `buildFreeRankings` dengan kunci join yang SUDAH
/// ternormalisasi caller JS (kanonikalisasi registry tetap JS):
/// setiap baris katalog/rollup/masking/kuota/noAuth membawa
/// field `key` = normalizeFreeRankingKey(...), reservedByKey
/// objek kunci ternormalisasi -> token. Universe = katalog
/// aktif ∪ model berdata berprovider gratis ∪ no-auth; S hanya
/// dari traffic (perbaikan L8), A dari probe, C dari
/// quotaSummary; urutan ranked dulu (skor desc) lalu belum
/// cukup data (n desc, skor desc), tie-break kunci — wrapper
/// menggerbang kunci di luar alfabet aman localeCompare
/// ([a-z0-9/.-]) ke fallback.
pub fn build_free_rankings_core(input: &Value) -> Value {
    let now_ms = num_or_zero(input.get("nowMs"));
    let range = input
        .get("range")
        .cloned()
        .unwrap_or(string("24h"));
    let rows: Vec<Value> = match input.get("rows") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };
    let catalog: Vec<Value> = match input.get("catalog") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };
    let masking_rows: Vec<Value> = match input.get("maskingRows") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };
    let quota_states: Vec<Value> = match input.get("quotaStates") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };
    let no_auth_models: Vec<Value> = match input.get("noAuthModels") {
        Some(Value::Arr(r)) => r.clone(),
        _ => Vec::new(),
    };
    let free_providers: Vec<String> = match input.get("freeProviders") {
        Some(Value::Arr(items)) => items.iter().map(|v| v.to_js_string()).collect(),
        _ => Vec::new(),
    };
    let reserved_by_key = input
        .get("reservedByKey")
        .cloned()
        .unwrap_or(Value::Obj(Vec::new()));

    // Katalog aktif per kunci (entri terakhir menang, Map JS).
    let mut catalog_by_key: Vec<(String, Value)> = Vec::new();
    for e in &catalog {
        if e.get("status").and_then(|v| v.as_str()) == Some("active") {
            let key = e.get("key").map(|v| v.to_js_string()).unwrap_or_default();
            set_field_in(&mut catalog_by_key, &key, e.clone());
        }
    }
    // Duplikat kunci: verdict terberat menang, sama seperti
    // freeRankings.js (palsu > curiga > lolos-ringan > asli >
    // belum-terverifikasi; verdict tak dikenal paling rendah).
    fn verdict_severity(v: Option<&str>) -> i32 {
        match v {
            Some("palsu") => 4,
            Some("curiga") => 3,
            Some("lolos-ringan") => 2,
            Some("asli") => 1,
            Some("belum-terverifikasi") => 0,
            _ => -1,
        }
    }
    let mut masking_by_key: Vec<(String, Value)> = Vec::new();
    for m in &masking_rows {
        let key = m.get("key").map(|v| v.to_js_string()).unwrap_or_default();
        let prev_severity = masking_by_key
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, prev)| verdict_severity(prev.get("verdict").and_then(|v| v.as_str())));
        let severity = verdict_severity(m.get("verdict").and_then(|v| v.as_str()));
        if prev_severity.is_none_or(|prev| severity > prev) {
            set_field_in(&mut masking_by_key, &key, m.clone());
        }
    }
    let quota_by_key = group_rows_by_key(&quota_states);

    // Baris rollup per kunci; chaos dibuang sebelum universe.
    let live_rows: Vec<Value> = rows
        .into_iter()
        .filter(|r| r.get("source").and_then(|v| v.as_str()) != Some("chaos"))
        .collect();
    let rows_by_key = group_rows_by_key(&live_rows);

    // Universe berurutan sisip Set JS: katalog, lalu berdata
    // gratis, lalu no-auth.
    let mut keys: Vec<String> = Vec::new();
    let push_key = |key: &str, keys: &mut Vec<String>| {
        if !keys.iter().any(|k| k == key) {
            keys.push(key.to_owned());
        }
    };
    for (key, _) in &catalog_by_key {
        push_key(key, &mut keys);
    }
    for (key, _) in &rows_by_key {
        let provider = key.split('/').next().unwrap_or("");
        if free_providers.iter().any(|p| p == provider) {
            push_key(key, &mut keys);
        }
    }
    let mut no_auth_by_key: Vec<(String, Value)> = Vec::new();
    for m in &no_auth_models {
        if !m.get("provider").is_some_and(|v| v.truthy())
            || !m.get("model").is_some_and(|v| v.truthy())
        {
            continue;
        }
        let key = m.get("key").map(|v| v.to_js_string()).unwrap_or_default();
        push_key(&key, &mut keys);
        if !no_auth_by_key.iter().any(|(k, _)| *k == key) {
            no_auth_by_key.push((key, m.clone()));
        }
    }

    let mut rankings: Vec<Value> = Vec::new();
    let mut excluded: Vec<Value> = Vec::new();

    for key in &keys {
        let (provider, model) = split_pool_key(key);
        let model_rows: Vec<Value> = rows_by_key
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, items)| items.clone())
            .unwrap_or_default();
        let probe_rows: Vec<Value> = model_rows
            .iter()
            .filter(|r| r.get("source").and_then(|v| v.as_str()) == Some("probe"))
            .cloned()
            .collect();
        let traffic_rows: Vec<Value> = model_rows
            .iter()
            .filter(|r| r.get("source").and_then(|v| v.as_str()) == Some("traffic"))
            .cloned()
            .collect();
        let agg = aggregate_decayed_rollup_rows(&Value::Arr(model_rows), now_ms);
        let probe_agg = aggregate_decayed_rollup_rows(&Value::Arr(probe_rows), now_ms);
        let traffic_agg = aggregate_decayed_rollup_rows(&Value::Arr(traffic_rows), now_ms);

        let entry = catalog_by_key
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone());
        let states: Vec<Value> = quota_by_key
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, items)| items.clone())
            .unwrap_or_default();
        let reserved = num_or_zero(reserved_by_key.get(key));
        let quota = if states.is_empty() {
            Value::Null
        } else {
            quota_summary(
                &Value::Arr(states),
                entry.as_ref().unwrap_or(&Value::Null),
                reserved,
                now_ms,
            )
        };
        let quota_headroom = quota.get("remainingFrac").cloned().unwrap_or(Value::Null);
        let verdict = masking_by_key
            .iter()
            .find(|(k, _)| k == key)
            .and_then(|(_, m)| m.get("verdict").cloned())
            .unwrap_or(Value::Null);

        let scored = score_free_model(&Value::obj(vec![
            (
                "successes".into(),
                traffic_agg.get("successes").cloned().unwrap_or(num(0.0)),
            ),
            (
                "failures".into(),
                traffic_agg.get("failures").cloned().unwrap_or(num(0.0)),
            ),
            (
                "p95LatencyMs".into(),
                agg.get("p95LatencyMs").cloned().unwrap_or(Value::Null),
            ),
            (
                "probesOk".into(),
                probe_agg.get("successes").cloned().unwrap_or(num(0.0)),
            ),
            (
                "probesTotal".into(),
                probe_agg.get("requests").cloned().unwrap_or(num(0.0)),
            ),
            ("authenticityVerdict".into(), verdict.clone()),
            ("quotaHeadroom".into(), quota_headroom.clone()),
        ]));
        let ranked = matches!(scored.get("ranked"), Some(Value::Bool(true)));
        let gated = matches!(scored.get("gated"), Some(Value::Bool(true)));
        let display_name = entry
            .as_ref()
            .and_then(|e| e.get("displayName"))
            .filter(|v| v.truthy())
            .cloned()
            .or_else(|| {
                no_auth_by_key
                    .iter()
                    .find(|(k, _)| k == key)
                    .and_then(|(_, m)| m.get("displayName"))
                    .filter(|v| v.truthy())
                    .cloned()
            })
            .unwrap_or(Value::Null);
        let breakdown = scored.get("breakdown").cloned().unwrap_or(Value::Obj(Vec::new()));
        let weights = scored.get("weights").cloned().unwrap_or(Value::Obj(Vec::new()));
        let round_breakdown = |src: &Value| -> Value {
            Value::obj(
                ["s", "l", "a", "q", "c"]
                    .iter()
                    .map(|k| {
                        (
                            k.to_string(),
                            rounded_field(src.get(k).unwrap_or(&Value::Null), 3.0),
                        )
                    })
                    .collect(),
            )
        };
        let item = Value::obj(vec![
            ("provider".into(), string(&provider)),
            ("model".into(), string(&model)),
            ("displayName".into(), display_name),
            ("inCatalog".into(), Value::Bool(entry.is_some())),
            (
                "catalogStatus".into(),
                entry
                    .as_ref()
                    .and_then(|e| e.get("status"))
                    .filter(|v| v.truthy())
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                "score".into(),
                rounded_field(scored.get("score").unwrap_or(&Value::Null), 1.0),
            ),
            (
                "confidence".into(),
                rounded_field(scored.get("confidence").unwrap_or(&Value::Null), 3.0),
            ),
            ("ranked".into(), Value::Bool(ranked)),
            ("rank".into(), Value::Null),
            (
                "label".into(),
                if ranked {
                    Value::Null
                } else {
                    string("data belum cukup")
                },
            ),
            (
                "n".into(),
                rounded_field(scored.get("n").unwrap_or(&Value::Null), 1.0),
            ),
            (
                "requests".into(),
                rounded_field(agg.get("requests").unwrap_or(&Value::Null), 1.0),
            ),
            (
                "successes".into(),
                rounded_field(agg.get("successes").unwrap_or(&Value::Null), 1.0),
            ),
            (
                "failures".into(),
                rounded_field(agg.get("failures").unwrap_or(&Value::Null), 1.0),
            ),
            (
                "successRate".into(),
                rounded_field(agg.get("successRate").unwrap_or(&Value::Null), 3.0),
            ),
            (
                "p95LatencyMs".into(),
                agg.get("p95LatencyMs").cloned().unwrap_or(Value::Null),
            ),
            (
                "probesOk".into(),
                rounded_field(probe_agg.get("successes").unwrap_or(&Value::Null), 1.0),
            ),
            (
                "probesTotal".into(),
                rounded_field(probe_agg.get("requests").unwrap_or(&Value::Null), 1.0),
            ),
            ("authenticityVerdict".into(), verdict),
            ("quotaHeadroom".into(), rounded_field(&quota_headroom, 3.0)),
            (
                "quotaExhausted".into(),
                quota.get("exhausted").cloned().unwrap_or(Value::Null),
            ),
            ("breakdown".into(), round_breakdown(&breakdown)),
            ("weights".into(), round_breakdown(&weights)),
        ]);
        if gated {
            let mut item = item;
            item.set(
                "gateReason",
                scored.get("gateReason").cloned().unwrap_or(Value::Null),
            );
            excluded.push(item);
        } else {
            rankings.push(item);
        }
    }

    let item_key = |item: &Value| -> String {
        format!(
            "{}/{}",
            item.get("provider").map(|v| v.to_js_string()).unwrap_or_default(),
            item.get("model").map(|v| v.to_js_string()).unwrap_or_default()
        )
    };
    let score_of = |item: &Value| -> f64 {
        match item.get("score") {
            Some(Value::Num(n)) => *n,
            _ => -1.0,
        }
    };
    rankings.sort_by(|x, y| {
        let x_ranked = matches!(x.get("ranked"), Some(Value::Bool(true)));
        let y_ranked = matches!(y.get("ranked"), Some(Value::Bool(true)));
        if x_ranked != y_ranked {
            return if x_ranked {
                Ordering::Less
            } else {
                Ordering::Greater
            };
        }
        if x_ranked {
            let by_score = (score_of(y) - score_of(x)).partial_cmp(&0.0).unwrap_or(Ordering::Equal);
            // Komparator JS mengembalikan selisih; sort memakai
            // tandanya, NaN -> 0 lalu tie-break kunci.
            let diff = score_of(y) - score_of(x);
            if diff != 0.0 && !diff.is_nan() {
                return by_score;
            }
            return cmp_utf16(&item_key(x), &item_key(y));
        }
        let n_of = |item: &Value| match item.get("n") {
            Some(Value::Num(n)) => *n,
            _ => 0.0,
        };
        let diff_n = n_of(y) - n_of(x);
        if diff_n != 0.0 && !diff_n.is_nan() {
            return diff_n.partial_cmp(&0.0).unwrap_or(Ordering::Equal);
        }
        let diff_score = score_of(y) - score_of(x);
        if diff_score != 0.0 && !diff_score.is_nan() {
            return diff_score.partial_cmp(&0.0).unwrap_or(Ordering::Equal);
        }
        cmp_utf16(&item_key(x), &item_key(y))
    });
    let mut rank = 0.0;
    for item in rankings.iter_mut() {
        if matches!(item.get("ranked"), Some(Value::Bool(true))) {
            rank += 1.0;
            item.set("rank", num(rank));
        }
    }
    excluded.sort_by(|x, y| cmp_utf16(&item_key(x), &item_key(y)));

    // checkedAt: new Date(nowMs).toISOString()
    let checked_at = iso_string_from_ms(now_ms);
    Value::obj(vec![
        ("checkedAt".into(), string(&checked_at)),
        ("range".into(), range),
        (
            "summary".into(),
            Value::obj(vec![
                (
                    "total".into(),
                    num((rankings.len() + excluded.len()) as f64),
                ),
                ("rankedCount".into(), num(rank)),
                (
                    "insufficientCount".into(),
                    num(rankings.len() as f64 - rank),
                ),
                ("excludedCount".into(), num(excluded.len() as f64)),
            ]),
        ),
        ("rankings".into(), Value::Arr(rankings)),
        ("excluded".into(), Value::Arr(excluded)),
    ])
}

/// `new Date(ms).toISOString()`: YYYY-MM-DDTHH:mm:ss.sssZ
/// (tahun 0..=9999 di-pad 4; di luar itu format bertanda 6 digit
/// — hanya tahun wajar yang dipakai peringkat).
pub fn iso_string_from_ms(ms: f64) -> String {
    if !ms.is_finite() || ms.abs() > 8.64e15 {
        return "Invalid Date".to_owned();
    }
    let total_ms = ms.trunc() as i64;
    let days = total_ms.div_euclid(86_400_000);
    let day_ms = total_ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let hour = day_ms / 3_600_000;
    let minute = (day_ms % 3_600_000) / 60_000;
    let second = (day_ms % 60_000) / 1000;
    let millis = day_ms % 1000;
    if (0..=9999).contains(&year) {
        format!(
            "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z"
        )
    } else if year > 9999 {
        format!(
            "+{year:06}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z"
        )
    } else {
        format!(
            "-{:06}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z",
            -year
        )
    }
}

// ─── Wrapper napi (didaftarkan modul ini sendiri) ─────────────────────────
// Nama berawalan usage* supaya tidak bertabrakan dengan ekspor
// R1-R5 di lib.rs. Agregasi kompleks JSON-in/JSON-out; error
// parse menyeberang sebagai throw dan wrapper JS jatuh ke
// fallback identik. Wiring parent: cukup `pub mod usage;`.

fn parse_or_throw(json: &str) -> napi::Result<Value> {
    parse_json(json).map_err(napi::Error::from_reason)
}

#[napi]
pub fn usage_is_free_model(model: Option<String>) -> bool {
    is_free_model(model.as_deref())
}

#[napi]
pub fn usage_match_pattern(pattern: String, model: String) -> bool {
    match_pattern(&pattern, &model)
}

/// JSON objek harga, atau null bila tidak ditemukan.
#[napi]
pub fn usage_get_pricing_for_model(
    provider: Option<String>,
    model: Option<String>,
) -> Option<String> {
    get_pricing_for_model(provider.as_deref(), model.as_deref())
        .map(|(pricing, _)| stringify_json(&pricing.to_value()))
}

#[napi]
pub fn usage_format_cost(cost: f64) -> String {
    format_cost(cost)
}

#[napi]
pub fn usage_calculate_cost_from_tokens(
    tokens_json: String,
    pricing_json: String,
) -> napi::Result<f64> {
    let tokens = parse_or_throw(&tokens_json)?;
    let pricing = parse_or_throw(&pricing_json)?;
    Ok(calculate_cost_from_tokens(&tokens, &pricing))
}

#[napi]
pub fn usage_calculate_cost(
    provider: Option<String>,
    model: Option<String>,
    tokens_json: String,
) -> napi::Result<f64> {
    let tokens = parse_or_throw(&tokens_json)?;
    Ok(calculate_cost(provider.as_deref(), model.as_deref(), &tokens))
}

#[napi]
pub fn usage_tier_of_power(power: f64) -> String {
    tier_of_power(power).to_owned()
}

#[napi]
pub fn usage_mask_api_key(key: Option<String>) -> Option<String> {
    mask_api_key(key.as_deref())
}

/// model/provider sebagai JSON (null ikut template literal).
#[napi]
pub fn usage_api_key_bucket_key(
    api_key: String,
    model_json: String,
    provider_json: String,
) -> napi::Result<String> {
    let model = parse_or_throw(&model_json)?;
    let provider = parse_or_throw(&provider_json)?;
    Ok(api_key_bucket_key(&api_key, &model, &provider))
}

#[napi]
pub fn usage_date_key_at_offset(timestamp_ms: f64, offset_minutes: f64) -> String {
    date_key_at_offset(timestamp_ms, offset_minutes)
}

#[napi]
pub fn usage_aggregate_entry_to_day(
    day_json: String,
    entry_json: String,
) -> napi::Result<String> {
    let day = parse_or_throw(&day_json)?;
    let entry = parse_or_throw(&entry_json)?;
    Ok(stringify_json(&aggregate_entry_to_day(&day, &entry)))
}

#[napi]
pub fn usage_aggregate_usage_stats_core(input_json: String) -> napi::Result<String> {
    let input = parse_or_throw(&input_json)?;
    Ok(stringify_json(&aggregate_usage_stats_core(&input)))
}

#[napi]
pub fn usage_last10_minutes(rows_json: String, now_ms: f64) -> napi::Result<String> {
    let rows = parse_or_throw(&rows_json)?;
    Ok(stringify_json(&last10_minutes(&rows, now_ms)))
}

#[napi]
pub fn usage_recent_requests(
    rows_json: String,
    include_cached: bool,
) -> napi::Result<String> {
    let rows = parse_or_throw(&rows_json)?;
    Ok(stringify_json(&recent_requests(&rows, include_cached)))
}

#[napi]
pub fn usage_active_requests(
    by_account_json: String,
    connection_map_json: String,
) -> napi::Result<String> {
    let by_account = parse_or_throw(&by_account_json)?;
    let connection_map = parse_or_throw(&connection_map_json)?;
    Ok(stringify_json(&active_requests(
        &by_account,
        &connection_map,
    )))
}

#[napi]
pub fn usage_chart_data_core(input_json: String) -> napi::Result<String> {
    let input = parse_or_throw(&input_json)?;
    Ok(stringify_json(&chart_data_core(&input)))
}

/// None = undefined JS (p NaN pada daftar tidak kosong).
#[napi]
pub fn usage_percentile(values: Vec<f64>, p: f64) -> Option<f64> {
    percentile(&values, p)
}

#[napi]
pub fn usage_estimate_p95_from_buckets(
    counts: Vec<f64>,
    latency_count: f64,
) -> Option<f64> {
    let mut arr = [0.0f64; 6];
    for (slot, value) in arr.iter_mut().zip(counts.iter()) {
        *slot = *value;
    }
    estimate_p95_from_buckets(&arr, latency_count)
}

#[napi]
pub fn usage_pool_key_of(canonical_provider: String, model_str: String) -> String {
    pool_key_of(&canonical_provider, &model_str)
}

/// [provider, modelId]
#[napi]
pub fn usage_split_pool_key(model_str: String) -> Vec<String> {
    let (provider, model) = split_pool_key(&model_str);
    vec![provider, model]
}

#[napi]
pub fn usage_extract_prompt_text(body_json: String) -> napi::Result<String> {
    let body = parse_or_throw(&body_json)?;
    Ok(extract_prompt_text(&body))
}

#[napi]
pub fn usage_collect_signals(body_json: String) -> napi::Result<String> {
    let body = parse_or_throw(&body_json)?;
    Ok(stringify_json(&collect_signals(&body)))
}

#[napi]
pub fn usage_estimate_request_tokens(body_json: String) -> napi::Result<f64> {
    let body = parse_or_throw(&body_json)?;
    Ok(estimate_request_tokens(&body))
}

#[napi]
pub fn usage_pool_usage_core(
    entry_json: String,
    states_json: String,
    reserved: f64,
) -> napi::Result<String> {
    let entry = parse_or_throw(&entry_json)?;
    let states = parse_or_throw(&states_json)?;
    Ok(stringify_json(&pool_usage_core(&entry, &states, reserved)))
}

#[napi]
pub fn usage_reserve_quota_decision(
    catalog_json: String,
    used_tpm: f64,
    used_tpd: f64,
    reserved: f64,
    tokens: f64,
) -> napi::Result<String> {
    let catalog = parse_or_throw(&catalog_json)?;
    Ok(stringify_json(&reserve_quota_decision(
        &catalog, used_tpm, used_tpd, reserved, tokens,
    )))
}

#[napi]
pub fn usage_sum_reserved_by_pool(
    rows_json: String,
    now_iso: String,
) -> napi::Result<String> {
    let rows = parse_or_throw(&rows_json)?;
    Ok(stringify_json(&sum_reserved_by_pool(&rows, &now_iso)))
}

#[napi]
pub fn usage_quota_shared_members(
    entries_json: String,
    model_filter: Option<String>,
) -> napi::Result<String> {
    let entries = parse_or_throw(&entries_json)?;
    Ok(stringify_json(&quota_shared_members(
        &entries,
        model_filter.as_deref(),
    )))
}

#[napi]
pub fn usage_quota_summary(
    states_json: String,
    limits_json: String,
    reserved_tokens: f64,
    now_ms: f64,
) -> napi::Result<String> {
    let states = parse_or_throw(&states_json)?;
    let limits = parse_or_throw(&limits_json)?;
    Ok(stringify_json(&quota_summary(
        &states,
        &limits,
        reserved_tokens,
        now_ms,
    )))
}

#[napi]
pub fn usage_round_ranking_value(v: Option<f64>, digits: f64) -> Option<f64> {
    round_ranking_value(v, digits)
}

/// verdict sebagai JSON; hasil JSON {score, gated}.
#[napi]
pub fn usage_map_authenticity_verdict(verdict_json: String) -> napi::Result<String> {
    let verdict = parse_or_throw(&verdict_json)?;
    let (score, gated) = map_authenticity_verdict(&verdict);
    Ok(stringify_json(&Value::obj(vec![
        ("score".into(), opt_num(score)),
        ("gated".into(), Value::Bool(gated)),
    ])))
}

#[napi]
pub fn usage_aggregate_decayed_rollup_rows(
    rows_json: String,
    now_ms: f64,
) -> napi::Result<String> {
    let rows = parse_or_throw(&rows_json)?;
    Ok(stringify_json(&aggregate_decayed_rollup_rows(&rows, now_ms)))
}

#[napi]
pub fn usage_score_free_model(stats_json: String) -> napi::Result<String> {
    let stats = parse_or_throw(&stats_json)?;
    Ok(stringify_json(&score_free_model(&stats)))
}

#[napi]
pub fn usage_normalize_free_ranking_key(
    canonical_provider: String,
    model: String,
) -> String {
    normalize_free_ranking_key(&canonical_provider, &model)
}

#[napi]
pub fn usage_normalize_pool_key(canonical_provider: String, pool_key: String) -> String {
    normalize_pool_key(&canonical_provider, &pool_key)
}

#[napi]
pub fn usage_build_free_rankings_core(input_json: String) -> napi::Result<String> {
    let input = parse_or_throw(&input_json)?;
    Ok(stringify_json(&build_free_rankings_core(&input)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Value {
        parse_json(text).expect("json tes valid")
    }

    #[test]
    fn json_round_trip_and_js_key_order() {
        let v = json(r#"{"b":1,"2":"x","a":[true,null,1.5],"10":2,"1":3}"#);
        // Kunci integer menaik dulu, lalu urutan sisip.
        assert_eq!(
            stringify_json(&v),
            r#"{"1":3,"2":"x","10":2,"b":1,"a":[true,null,1.5]}"#
        );
        // Duplikat: posisi pertama, nilai terakhir.
        assert_eq!(stringify_json(&json(r#"{"a":1,"b":2,"a":3}"#)), r#"{"a":3,"b":2}"#);
        assert_eq!(
            stringify_json(&json(r#""a\nbé😀""#)),
            "\"a\\nbé😀\""
        );
        assert!(parse_json("{").is_err());
        assert!(parse_json("[1,]").is_err());
        assert!(parse_json(r#""\ud800""#).is_err());
    }

    #[test]
    fn js_semantics_helpers() {
        assert_eq!(json("null").to_number(), 0.0);
        assert_eq!(json("true").to_number(), 1.0);
        assert_eq!(json(r#"" 0x10 ""#).to_number(), 16.0);
        assert!(json("{}").to_number().is_nan());
        assert_eq!(json("[1,null,2]").to_js_string(), "1,,2");
        assert_eq!(json("{}").to_js_string(), "[object Object]");
        assert!(!json("0").truthy());
        assert!(json("[]").truthy());
    }

    #[test]
    fn pricing_tables_complete() {
        assert_eq!(MODEL_PRICING.len(), 134);
        assert_eq!(PROVIDER_PRICING.len(), 112);
        assert_eq!(PATTERN_PRICING.len(), 53);
        // Tidak ada kunci model duplikat yang menutupi entri lain.
        for (i, (name, _)) in MODEL_PRICING.iter().enumerate() {
            assert!(
                !MODEL_PRICING[..i].iter().any(|(other, _)| other == name),
                "duplikat {name}"
            );
        }
    }

    #[test]
    fn pricing_resolution_chain() {
        // Override provider menang atas tabel model.
        let (p, src) = get_pricing_for_model(Some("tokenrouter"), Some("openai/gpt-5")).unwrap();
        assert_eq!(src, PricingSource::ProviderOverride);
        assert_eq!(p.cached, Some(0.125));
        // Namespace gratis tidak mewarisi harga model di belakangnya.
        let (p, src) =
            get_pricing_for_model(None, Some("cline-free/deepseek-v4.1-flash")).unwrap();
        assert_eq!(src, PricingSource::FreeNamespace);
        assert_eq!(p, ZERO_PRICING);
        assert!(is_free_model(Some("CLINE-FREE/apa-pun")));
        assert!(!is_free_model(Some("deepseek-v4.1-flash")));
        assert!(!is_free_model(None));
        // Strip prefix vendor ke tabel model.
        let (p, src) = get_pricing_for_model(Some("x"), Some("deepseek/deepseek-chat")).unwrap();
        assert_eq!(src, PricingSource::ModelTable);
        assert_eq!(p.input, Some(0.14));
        // Pola: urutan pertama menang (codex-high sebelum codex).
        let (p, src) = get_pricing_for_model(None, Some("gpt-9-codex-high")).unwrap();
        assert_eq!(src, PricingSource::PatternTable);
        assert_eq!(p.input, Some(8.0));
        let (p, _) = get_pricing_for_model(None, Some("claude-opus-99")).unwrap();
        assert_eq!(p.output, Some(25.0));
        // MiniMax case-insensitive lewat pola.
        assert!(get_pricing_for_model(None, Some("MINIMAX-zzz")).is_some());
        assert!(get_pricing_for_model(None, Some("model-tak-dikenal")).is_none());
        assert!(get_pricing_for_model(None, Some("")).is_none());
        assert!(get_pricing_for_model(None, None).is_none());
    }

    #[test]
    fn match_pattern_glob() {
        assert!(match_pattern("gpt-5*", "GPT-5.2"));
        assert!(match_pattern("*-codex", "a-b-codex"));
        assert!(match_pattern("deepseek-*reasoner*", "deepseek-v3-reasoner-x"));
        assert!(!match_pattern("gpt-5*", "gpt-45"));
        assert!(match_pattern("*", ""));
        assert!(match_pattern("a**b", "ab"));
        assert!(!match_pattern("a*b*c", "acb"));
        // Titik di pola literal, bukan regex.
        assert!(!match_pattern("gpt-5.2", "gpt-5x2"));
    }

    #[test]
    fn format_cost_matches_to_fixed() {
        assert_eq!(format_cost(f64::NAN), "$0.00");
        assert_eq!(format_cost(0.0), "$0.00");
        assert_eq!(format_cost(1.005), "$1.00");
        assert_eq!(format_cost(2.675), "$2.67");
        assert_eq!(format_cost(0.125), "$0.13");
        assert_eq!(format_cost(-0.004), "$-0.00");
        assert_eq!(format_cost(1234.567), "$1234.57");
        assert_eq!(format_cost(f64::INFINITY), "$Infinity");
        assert_eq!(format_cost(1e21), "$1e+21");
    }

    #[test]
    fn cost_from_tokens_cache_inclusive() {
        // 1M prompt (200k cached, 100k creation), 500k output,
        // 100k reasoning; harga claude-sonnet-4-6.
        let tokens = json(
            r#"{"prompt_tokens":1000000,"cached_tokens":200000,
                "cache_creation_input_tokens":100000,
                "completion_tokens":500000,"reasoning_tokens":100000}"#,
        );
        let (pricing, _) = get_pricing_for_model(None, Some("claude-sonnet-4-6")).unwrap();
        let cost = calculate_cost_from_counts(token_counts(&tokens), &pricing);
        // 700k*3 + 200k*0.3 + 500k*15 + 100k*15 + 100k*3.75, per 1M.
        let expected = (700_000.0 * 3.0
            + 200_000.0 * 0.3
            + 500_000.0 * 15.0
            + 100_000.0 * 15.0
            + 100_000.0 * 3.75)
            / 1_000_000.0;
        assert!((cost - expected).abs() < 1e-12, "{cost} vs {expected}");
        // Alias input/output + field harga hilang jatuh ke input.
        let cost = calculate_cost_from_tokens(
            &json(r#"{"input_tokens":1000000,"output_tokens":0,"cached_tokens":1000000}"#),
            &json(r#"{"input":2,"output":8}"#),
        );
        assert_eq!(cost, 2.0);
        assert_eq!(calculate_cost_from_tokens(&Value::Null, &json("{}")), 0.0);
        assert_eq!(
            calculate_cost(Some("x"), Some("model-tak-dikenal"), &tokens),
            0.0
        );
        assert_eq!(tier_of_power(8.0), "heavy");
        assert_eq!(tier_of_power(5.0), "medium");
        assert_eq!(tier_of_power(0.0), "light");
        assert_eq!(tier_of_power(f64::NAN), "light");
    }

    #[test]
    fn mask_and_bucket_key() {
        assert_eq!(mask_api_key(Some("  abc  ")).as_deref(), Some("a***"));
        assert_eq!(
            mask_api_key(Some("sk-1234567890abcdef")).as_deref(),
            Some("sk-12345***cdef")
        );
        assert_eq!(mask_api_key(Some("")), None);
        assert_eq!(mask_api_key(None), None);
        let bucket = api_key_bucket_key("secret-key", &string("gpt-5"), &Value::Null);
        assert!(bucket.ends_with("|gpt-5|unknown"));
        assert_eq!(bucket.len(), 16 + "|gpt-5|unknown".len());
        // Kunci sama -> bucket sama; kunci beda se-prefix -> beda.
        assert_eq!(
            bucket,
            api_key_bucket_key("secret-key", &string("gpt-5"), &string(""))
        );
        assert_ne!(
            bucket,
            api_key_bucket_key("secret-key2", &string("gpt-5"), &Value::Null)
        );
    }

    #[test]
    fn date_keys_and_iso_parse() {
        // 2026-12-04T00:00:00Z
        let ms = parse_iso_timestamp_ms("2026-12-04T00:00:00.000Z");
        assert_eq!(date_key_at_offset(ms, 0.0), "2026-12-04");
        assert_eq!(date_key_at_offset(ms, 420.0), "2026-12-04");
        assert_eq!(date_key_at_offset(ms - 1.0, 420.0), "2026-12-04");
        assert_eq!(date_key_at_offset(ms - 1.0, 0.0), "2026-12-03");
        assert_eq!(date_key_at_offset(f64::NAN, 0.0), "NaN-NaN-NaN");
        assert_eq!(
            parse_iso_timestamp_ms("2026-12-04"),
            parse_iso_timestamp_ms("2026-12-04T07:00:00+07:00")
        );
        assert!(parse_iso_timestamp_ms("2026-02-31").is_nan());
        assert!(parse_iso_timestamp_ms("bukan-tanggal").is_nan());
        assert_eq!(iso_string_from_ms(ms), "2026-12-04T00:00:00.000Z");
        // Pulang-pergi sipil di rentang lebar.
        for days in [-100_000, -1, 0, 1, 20_000, 100_000] {
            let (y, m, d) = civil_from_days(days);
            assert_eq!(days_from_civil(y, m, d), days);
        }
    }

    #[test]
    fn aggregate_entry_to_day_buckets() {
        let day = json(r#"{"requests":0,"promptTokens":0,"completionTokens":0,"cost":0}"#);
        let entry = json(
            r#"{"provider":"ag","model":"gemini-2.5-flash","connectionId":"c1",
                "apiKey":"sk-abcdefghijklmnop","endpoint":"/v1/chat","cost":0.5,
                "tokens":{"prompt_tokens":100,"completion_tokens":50,"cached_tokens":10}}"#,
        );
        let day = aggregate_entry_to_day(&day, &entry);
        assert_eq!(day.get("requests"), Some(&num(1.0)));
        assert_eq!(day.get("cachedTokens"), Some(&num(10.0)));
        let by_model = day.get("byModel").unwrap();
        let counter = by_model.get("gemini-2.5-flash|ag").unwrap();
        assert_eq!(counter.get("rawModel"), Some(&string("gemini-2.5-flash")));
        assert_eq!(counter.get("cost"), Some(&num(0.5)));
        // Entri kedua tanpa provider/apiKey/endpoint.
        let entry2 = json(r#"{"model":"m2","tokens":{"input_tokens":7,"output_tokens":3}}"#);
        let day = aggregate_entry_to_day(&day, &entry2);
        assert_eq!(day.get("requests"), Some(&num(2.0)));
        assert!(day
            .get("byApiKey")
            .unwrap()
            .get("local-no-key|m2|unknown")
            .is_some());
        assert!(day
            .get("byEndpoint")
            .unwrap()
            .get("Unknown|m2|unknown")
            .is_some());
    }

    #[test]
    fn stats_core_daily_and_live() {
        let input = json(
            r#"{"period":"7d",
                "dayRows":[{"dateKey":"2026-12-03","data":{
                  "promptTokens":100,"completionTokens":50,"cachedTokens":10,"cost":1.5,
                  "byProvider":{"ag":{"requests":2,"promptTokens":100,"completionTokens":50,"cachedTokens":10,"cost":1.5}},
                  "byModel":{"gemini|ag":{"requests":2,"promptTokens":100,"completionTokens":50,"cachedTokens":10,"cost":1.5,"rawModel":"gemini","provider":"ag"}},
                  "byAccount":{},"byApiKey":{},"byEndpoint":{}}}],
                "overlayRows":[{"timestamp":"2026-12-03T10:00:00.000Z","provider":"ag","model":"gemini"}],
                "connectionMap":{},"providerNodeNameMap":{"ag":"Antigravity"},"apiKeyMap":{}}"#,
        );
        let stats = aggregate_usage_stats_core(&input);
        assert_eq!(stats.get("totalRequests"), Some(&num(2.0)));
        assert_eq!(stats.get("totalCost"), Some(&num(1.5)));
        let model = stats.get("byModel").unwrap().get("gemini (ag)").unwrap();
        assert_eq!(model.get("provider"), Some(&string("Antigravity")));
        assert_eq!(
            model.get("lastUsed"),
            Some(&string("2026-12-03T10:00:00.000Z"))
        );

        let live = json(
            r#"{"period":"24h","liveRows":[
                 {"timestamp":"2026-12-04T01:00:00.000Z","provider":"ag","model":"gemini",
                  "connectionId":"conn-123456","apiKey":null,"endpoint":null,
                  "promptTokens":9,"completionTokens":9,"cost":0.25,
                  "tokens":{"prompt_tokens":10,"completion_tokens":5,"cached_tokens":2}}],
               "connectionMap":{"conn-123456":"Akun A"},"providerNodeNameMap":{},"apiKeyMap":{}}"#,
        );
        let stats = aggregate_usage_stats_core(&live);
        assert_eq!(stats.get("totalPromptTokens"), Some(&num(10.0)));
        assert!(stats
            .get("byAccount")
            .unwrap()
            .get("gemini (ag - Akun A)")
            .is_some());
        assert!(stats.get("byApiKey").unwrap().get("local-no-key").is_some());
    }

    #[test]
    fn chart_recent_active_last10() {
        let now = parse_iso_timestamp_ms("2026-12-04T12:30:00.000Z");
        let buckets = last10_minutes(
            &json(
                r#"[{"timestamp":"2026-12-04T12:29:30.000Z","promptTokens":5,"completionTokens":2,"cost":0.1},
                    {"timestamp":"2026-12-04T12:00:00.000Z","promptTokens":99,"completionTokens":99,"cost":9}]"#,
            ),
            now,
        );
        let Value::Arr(buckets) = buckets else { panic!("array") };
        assert_eq!(buckets.len(), 10);
        assert_eq!(buckets[8].get("requests"), Some(&num(1.0)));

        let recent = recent_requests(
            &json(
                r#"[{"timestamp":"2026-12-04T12:29:30.000Z","model":"m","provider":"p","status":"ok","tokens":{"prompt_tokens":5,"completion_tokens":2}},
                    {"timestamp":"2026-12-04T12:29:10.000Z","model":"m","provider":"p","status":"ok","tokens":{"prompt_tokens":5,"completion_tokens":2}},
                    {"timestamp":"2026-12-04T12:28:00.000Z","model":"m","provider":"p","tokens":{"prompt_tokens":0,"completion_tokens":0}}]"#,
            ),
            true,
        );
        let Value::Arr(recent) = recent else { panic!("array") };
        assert_eq!(recent.len(), 1);

        let active = active_requests(
            &json(r#"{"conn-1":{"gemini (ag)":2,"plain":1,"mati (x)":0}}"#),
            &json(r#"{"conn-1":"Akun A"}"#),
        );
        let Value::Arr(active) = active else { panic!("array") };
        assert_eq!(active.len(), 2);
        assert_eq!(active[0].get("provider"), Some(&string("ag")));
        assert_eq!(active[1].get("provider"), Some(&string("unknown")));

        let chart = chart_data_core(&json(
            r#"{"period":"7d","todayKey":"2026-12-04","dayRows":[
                 {"dateKey":"2026-12-04","data":{"promptTokens":10,"completionTokens":5,"cost":0.5,"requests":3}}]}"#,
        ));
        let Value::Arr(chart) = chart else { panic!("array") };
        assert_eq!(chart.len(), 7);
        assert_eq!(chart[6].get("label"), Some(&string("Dec 4")));
        assert_eq!(chart[6].get("tokens"), Some(&num(15.0)));
        assert_eq!(chart[0].get("tokens"), Some(&num(0.0)));
    }

    #[test]
    fn percentile_and_p95() {
        assert_eq!(percentile(&[10.0, 20.0, 30.0, 40.0], 50.0), Some(20.0));
        assert_eq!(percentile(&[], 95.0), Some(0.0));
        assert_eq!(percentile(&[1.0], f64::NAN), None);
        assert_eq!(
            estimate_p95_from_buckets(&[90.0, 10.0, 0.0, 0.0, 0.0, 0.0], 100.0),
            Some(1000.0)
        );
        assert_eq!(estimate_p95_from_buckets(&[0.0; 6], 0.0), None);
    }

    #[test]
    fn quota_pool_cores() {
        assert_eq!(
            split_pool_key("ag/gemini-2.5-flash"),
            ("ag".into(), "gemini-2.5-flash".into())
        );
        assert_eq!(pool_key_of("antigravity", "ag/gemini"), "antigravity/gemini");
        let usage = pool_usage_core(
            &json(r#"{"tpmLimit":1000,"tpdLimit":100000}"#),
            &json(r#"[{"tpmUsed":300},{"tpmUsed":200}]"#),
            100.0,
        );
        assert_eq!(usage.get("remaining"), Some(&num(400.0)));
        assert_eq!(usage.get("remainingFrac"), Some(&num(0.4)));
        assert_eq!(
            pool_usage_core(&json(r#"{}"#), &json("[]"), 0.0),
            Value::Null
        );
        let decision = reserve_quota_decision(
            &json(r#"{"tpmLimit":1000}"#),
            900.0,
            0.0,
            50.0,
            100.0,
        );
        assert_eq!(decision.get("canReserve"), Some(&Value::Bool(false)));
        let reserved = sum_reserved_by_pool(
            &json(
                r#"[{"poolKey":"ag/m","tokens":10,"status":"active","expiresAt":"2026-12-04T13:00:00.000Z"},
                    {"poolKey":"ag/m","tokens":5,"status":"released","expiresAt":"2026-12-04T13:00:00.000Z"},
                    {"poolKey":"ag/m","tokens":7,"status":"active","expiresAt":"2026-12-04T11:00:00.000Z"}]"#,
            ),
            "2026-12-04T12:00:00.000Z",
        );
        assert_eq!(reserved.get("ag/m"), Some(&num(10.0)));
        let members = quota_shared_members(
            &json(
                r#"[{"provider":"ag","modelId":"m1","routable":1},
                    {"provider":"ag","modelId":"m2","routable":0}]"#,
            ),
            None,
        );
        assert_eq!(members, Value::Arr(vec![string("ag/m1")]));
    }

    #[test]
    fn estimate_tokens_from_body() {
        let body = json(
            r#"{"messages":[
                 {"role":"system","content":"sistem"},
                 {"role":"user","content":"halo dunia"},
                 {"role":"assistant","content":"jawaban"}],
               "max_tokens":100}"#,
        );
        // totalChars = 6+10+7 = 23 -> ceil(23/4)=6 prompt + 100.
        assert_eq!(estimate_request_tokens(&body), 106.0);
        assert_eq!(extract_prompt_text(&body), "halo dunia\nsistem");
        let signals = collect_signals(&body);
        assert_eq!(signals.get("messageCount"), Some(&num(3.0)));
        assert_eq!(estimate_request_tokens(&json("{}")), 1025.0);
    }

    #[test]
    fn quota_summary_metrics() {
        let now = parse_iso_timestamp_ms("2026-12-04T12:00:00.000Z");
        let summary = quota_summary(
            &json(
                r#"[{"tpmUsed":250,"tpdUsed":1000,"rpmUsed":5,
                     "tpmWindowStart":1764849540000}]"#,
            ),
            &json(r#"{"tpmLimit":1000,"tpdLimit":10000,"rpmLimit":10}"#),
            250.0,
            now,
        );
        // tpm: (1000-250-250)/1000=0.5; tpd: 0.875; rpm: 0.5.
        assert_eq!(summary.get("remainingFrac"), Some(&num(0.5)));
        assert_eq!(summary.get("remainingAbs"), Some(&num(500.0 + 8750.0)));
        assert_eq!(summary.get("exhausted"), Some(&Value::Bool(false)));
        assert_eq!(quota_summary(&json("[]"), &json("{}"), 0.0, now), Value::Null);
    }

    #[test]
    fn decayed_rollup_and_score() {
        let now = parse_iso_timestamp_ms("2026-12-04T12:00:00.000Z");
        let bucket_hour = now / 3_600_000.0;
        let rows = Value::Arr(vec![
            Value::obj(vec![
                ("source".into(), string("traffic")),
                ("bucketHour".into(), num(bucket_hour)),
                ("requests".into(), num(100.0)),
                ("successes".into(), num(90.0)),
                ("failures".into(), num(10.0)),
                ("latencySumMs".into(), num(50_000.0)),
                ("latencyCount".into(), num(100.0)),
                ("latLt500".into(), num(95.0)),
                ("latLt1000".into(), num(5.0)),
            ]),
            Value::obj(vec![
                ("source".into(), string("chaos")),
                ("requests".into(), num(999.0)),
            ]),
        ]);
        let agg = aggregate_decayed_rollup_rows(&rows, now);
        assert_eq!(agg.get("requests"), Some(&num(100.0)));
        assert_eq!(agg.get("p95LatencyMs"), Some(&num(500.0)));
        let scored = score_free_model(&json(
            r#"{"successes":90,"failures":10,"p95LatencyMs":500,
                "probesOk":9,"probesTotal":10,
                "authenticityVerdict":"asli","quotaHeadroom":0.8}"#,
        ));
        assert_eq!(scored.get("ranked"), Some(&Value::Bool(true)));
        assert_eq!(scored.get("gated"), Some(&Value::Bool(false)));
        let gated = score_free_model(&json(
            r#"{"successes":90,"failures":10,"authenticityVerdict":"palsu"}"#,
        ));
        assert_eq!(gated.get("score"), Some(&Value::Null));
        assert_eq!(gated.get("gateReason"), Some(&string("palsu")));
    }

    #[test]
    fn rankings_core_order_and_summary() {
        let now = parse_iso_timestamp_ms("2026-12-04T12:00:00.000Z");
        let bucket_hour = now / 3_600_000.0;
        let row = |key: &str, successes: f64, failures: f64| {
            Value::obj(vec![
                ("key".into(), string(key)),
                ("provider".into(), string(key.split('/').next().unwrap())),
                ("model".into(), string(key.split('/').nth(1).unwrap())),
                ("source".into(), string("traffic")),
                ("bucketHour".into(), num(bucket_hour)),
                ("requests".into(), num(successes + failures)),
                ("successes".into(), num(successes)),
                ("failures".into(), num(failures)),
                ("latencyCount".into(), num(successes + failures)),
                ("latLt500".into(), num(successes + failures)),
            ])
        };
        let input = Value::obj(vec![
            ("nowMs".into(), num(now)),
            ("range".into(), string("24h")),
            (
                "rows".into(),
                Value::Arr(vec![
                    row("ag/model-a", 95.0, 5.0),
                    row("ag/model-b", 50.0, 50.0),
                    row("ag/model-c", 3.0, 0.0),
                    row("ag/model-palsu", 99.0, 1.0),
                ]),
            ),
            ("catalog".into(), Value::Arr(Vec::new())),
            (
                "maskingRows".into(),
                Value::Arr(vec![Value::obj(vec![
                    ("key".into(), string("ag/model-palsu")),
                    ("verdict".into(), string("palsu")),
                ])]),
            ),
            ("quotaStates".into(), Value::Arr(Vec::new())),
            ("reservedByKey".into(), Value::Obj(Vec::new())),
            (
                "freeProviders".into(),
                Value::Arr(vec![string("ag")]),
            ),
            ("noAuthModels".into(), Value::Arr(Vec::new())),
        ]);
        let out = build_free_rankings_core(&input);
        let Value::Arr(rankings) = out.get("rankings").unwrap().clone() else {
            panic!("rankings array")
        };
        assert_eq!(rankings.len(), 3);
        assert_eq!(rankings[0].get("model"), Some(&string("model-a")));
        assert_eq!(rankings[0].get("rank"), Some(&num(1.0)));
        assert_eq!(rankings[1].get("model"), Some(&string("model-b")));
        // Data belum cukup di bawah yang ranked, rank null.
        assert_eq!(rankings[2].get("model"), Some(&string("model-c")));
        assert_eq!(rankings[2].get("rank"), Some(&Value::Null));
        assert_eq!(
            rankings[2].get("label"),
            Some(&string("data belum cukup"))
        );
        let summary = out.get("summary").unwrap();
        assert_eq!(summary.get("total"), Some(&num(4.0)));
        assert_eq!(summary.get("excludedCount"), Some(&num(1.0)));
        assert_eq!(
            out.get("checkedAt"),
            Some(&string("2026-12-04T12:00:00.000Z"))
        );
    }
}
