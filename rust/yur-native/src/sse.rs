//! R6 — framing/parsing SSE murni (Server-Sent Events), port dari
//! logika SSE yang tersebar di `open-sse/`:
//!
//! - `utils/sse.js` (`sseChunk`, `chatChunkSse`) dan
//!   `utils/sseConstants.js` (`SSE_DONE`, tiga varian header).
//! - `utils/streamHelpers.js` (`parseSSELine`, `hasValuableContent`,
//!   `ensureStreamToolCallIds`, `fixInvalidId`, `formatSSE` +
//!   `cleanUsagePayload`, `buildStreamErrorBytes`).
//! - `utils/stream.js` (inti murni `createSSEStream`: split buffer
//!   parsial per `\n`, capture `event:`, normalisasi passthrough
//!   `data:` -> `data: `, deteksi `[DONE]`, aturan re-emit `[DONE]`
//!   dan flush tail, pengecualian keluarga Gemini).
//! - `utils/responsesStreamHelpers.js` (nama event Responses,
//!   deteksi terminal, frame `response.failed` sintetis).
//! - `shared/qoder/sse.js` (kanonikalisasi usage Qoder +
//!   coalescer finish/usage sebagai state machine murni).
//! - `services/emptyFailover.js` (`deltaHasClientContent`,
//!   `inspectSSELine`, `scanSSEBuffer` — tanpa peek stream-nya).
//! - `transformer/streamToJsonConverter.js` (agregasi Responses
//!   SSE -> JSON sebagai state murni) dan
//!   `handlers/chatCore/sseToJsonHandler.js`
//!   (`parseSSEToOpenAIResponse`), plus
//!   `translator/concerns/reasoning.js` (`extractReasoningText`,
//!   `liftReasoningAliases`) yang dipakai keduanya.
//! - Varian parser executor: trae (event/data per baris, payload
//!   non-JSON jadi `{_raw}`), perplexity-web (data multi-line
//!   digabung `\n`, sentinel `event: end_of_stream`), codex image
//!   (blok `\n\n`, data multi-line di-concat TANPA pemisah —
//!   bug-compat), dan mode regex `^event:`/`^data:` dari
//!   streamToJsonConverter/responsesTransformer.
//! - Parser event stream WHATWG yang benar (field
//!   event/data/id/retry, komentar `:`, data multi-line, CRLF/CR/LF,
//!   BOM, dispatch saat baris kosong, id berisi NUL diabaikan,
//!   retry hanya digit) — repo selama ini tidak punya parser spec
//!   utuh; tiap executor menulis variannya sendiri. State machine
//!   di sini murni: state masuk, state + record keluar.
//! - Decoder UTF-8 inkremental WHATWG (`TextDecoder` dengan
//!   `{stream: true}` yang dipakai di semua jalur di atas):
//!   karakter multi-byte yang terbelah antar-chunk dan urutan byte
//!   invalid -> U+FFFD dengan aturan maximal-subpart.
//!
//! Batasan yang disengaja (sama pola R1–R5): yang di-port hanya
//! keputusan/framing murni. State stream hidup (TransformStream,
//! reader, timer drain, logger, usage tracking/estimasi, restore
//! nama tool fingerprint, translasi format) tetap JS; nilai yang
//! di sana berasal dari `Date.now()`/`Math.random()`/estimasi usage
//! masuk sebagai parameter (`now_ms`, `now_sec`, usage hasil
//! estimasi yang sudah difilter) supaya fungsi di sini deterministik
//! dan bisa dibuktikan paritasnya.
//!
//! JSON: crate ini tidak punya serde, jadi ada parser/serializer
//! JSON kecil di bawah yang meniru `JSON.parse`/`JSON.stringify`
//! untuk nilai yang bisa menyeberang (objek urutan kunci JS —
//! kunci indeks integer naik lebih dulu, duplikat: nilai terakhir
//! menang di posisi pertama — angka f64 dengan format
//! `String(number)`, escape string persis). Payload JSON masuk dan
//! keluar sebagai teks JSON; JS fallback (`src/lib/yur/sseNative.js`)
//! memakai `JSON.parse`/`JSON.stringify` asli atas nilai yang sama.
//! Gerbang yang harus dijaga wrapper JS saat wiring nanti (belum
//! di-wire: `lib.rs`/`native.js` tidak disentuh tugas ini):
//! string berisi surrogate tunggal (termasuk escape `\uD800` tanpa
//! pasangan di payload JSON) tidak bisa direpresentasikan `&str`
//! Rust — parser JSON di sini menolaknya (`None`) dan wrapper harus
//! jatuh ke fallback JS, sama seperti pola surrogate R1/R3.
//! Kedalaman nesting JSON dibatasi 512 (JSON.parse V8 juga melempar
//! pada nesting ekstrem; batas persisnya beda, korpus paritas tidak
//! mengklaim daerah itu). Field yang di API murni bertipe String
//! (finish_reason, nama event, id state) men-string-kan nilai
//! non-string dari upstream nakal, sedangkan JS asli meneruskannya
//! apa adanya; chunk sah selalu string di field itu.
//!
//! Wrapper `#[napi]` ada di bawah file ini, di-gate
//! `#[cfg(not(test))]` supaya file ini bisa diuji standalone
//! (`rustc --edition 2021 --test sse.rs`) tanpa napi-derive, dan
//! supaya `cargo test` crate tetap menguji logika murninya saja;
//! `cargo build` (cdylib) yang mengompilasi wrapper-nya. Wiring
//! yang dibutuhkan: `pub mod sse;` di `lib.rs` + delegasi
//! per-fungsi di `native.js` (atau re-export dari `sseNative.js`).

// ─── Semantik JS dasar ───────────────────────────────────────────────────

/// Whitespace JS: White_Space + line terminators + BOM (U+FEFF).
/// Beda dari `char::is_whitespace` Rust (U+0085 bukan whitespace
/// JS, U+FEFF iya). Sama dengan `js::is_js_whitespace`; disalin
/// kecil di sini supaya modul ini mandiri untuk uji standalone.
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

/// `String.prototype.trimStart` JS.
pub fn js_trim_start(s: &str) -> &str {
    s.trim_start_matches(is_js_whitespace)
}

/// `String.prototype.trimEnd` JS.
pub fn js_trim_end(s: &str) -> &str {
    s.trim_end_matches(is_js_whitespace)
}

/// Panjang string JS (code unit UTF-16), untuk cek seperti
/// `data.length < 1000` (peringatan parse) dan `id.length < 8`.
pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(start)` JS atas code unit UTF-16. Bila `start` jatuh di
/// tengah pasangan surrogate, JS menghasilkan surrogate tunggal di
/// awal hasil — tidak bisa diwakili `String` Rust, jadi unit itu
/// diganti U+FFFD. Pemanggil di repo hanya memotong prefix ASCII
/// (`data:`/`event:`) yang sudah dicek, jadi daerah itu tidak
/// pernah tercapai dari jalur aslinya; gerbang wrapper di header
/// file menutup sisanya.
pub fn slice_utf16(s: &str, start: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if start >= units.len() {
        return String::new();
    }
    String::from_utf16_lossy(&units[start..])
}

/// `String(number)` ECMAScript (Number::toString basis 10), untuk
/// serializer JSON dan template seperti `` `resp_${Date.now()}` ``.
/// Digit terpendek round-trip dari format `{:e}` Rust, tata letak
/// mengikuti aturan ECMAScript (ambang 1e21 / 1e-6, `1e+21`).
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
    let n = exp + 1; // posisi titik desimal: nilai = digits * 10^(n-k)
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

/// `Number.prototype.toString(36)` untuk bilangan bulat tak-negatif
/// (fallback id `Date.now().toString(36)` di fixInvalidId).
/// Nilai non-bulat/negatif di luar pemakaian repo: dibulatkan ke
/// bawah magnitudonya dengan tanda, cukup untuk parameter now_ms.
pub fn number_to_string36(x: f64) -> String {
    if !x.is_finite() {
        return number_to_string(x);
    }
    let neg = x < 0.0;
    let mut v = x.abs().floor() as u128;
    if v == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while v > 0 {
        let d = (v % 36) as u8;
        out.push(if d < 10 { b'0' + d } else { b'a' + d - 10 });
        v /= 36;
    }
    if neg {
        out.push(b'-');
    }
    out.reverse();
    String::from_utf8(out).expect("digit base36 selalu ASCII")
}

/// Escape string persis `JSON.stringify` (termasuk tanda kutipnya).
/// U+2028/U+2029 dan DEL dibiarkan mentah, seperti V8.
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

// ─── Nilai JSON (JSON.parse / JSON.stringify) ────────────────────────────

/// Nilai JSON seperti hasil `JSON.parse`. Objek menyimpan pasangan
/// dalam urutan sisip; urutan kunci integer JS diterapkan saat
/// serialisasi (dan saat iterasi yang terlihat JS, mis. spread).
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

/// Batas nesting parser JSON (lihat catatan header file).
pub const JSON_MAX_DEPTH: usize = 512;

impl Json {
    pub fn obj(pairs: Vec<(String, Json)>) -> Json {
        Json::Obj(pairs)
    }

    pub fn str(s: &str) -> Json {
        Json::Str(s.to_owned())
    }

    /// `typeof` JS: null/array/objek semua "object".
    pub fn js_typeof(&self) -> &'static str {
        match self {
            Json::Null | Json::Arr(_) | Json::Obj(_) => "object",
            Json::Bool(_) => "boolean",
            Json::Num(_) => "number",
            Json::Str(_) => "string",
        }
    }

    /// Truthiness JS atas nilai JSON (undefined tidak ada di sini;
    /// ketiadaan field ditangani pemanggil lewat `Option`).
    pub fn truthy(&self) -> bool {
        match self {
            Json::Null => false,
            Json::Bool(b) => *b,
            Json::Num(n) => *n != 0.0 && !n.is_nan(),
            Json::Str(s) => !s.is_empty(),
            Json::Arr(_) | Json::Obj(_) => true,
        }
    }

    pub fn is_object(&self) -> bool {
        matches!(self, Json::Obj(_))
    }

    /// Akses properti `value[key]` untuk objek; untuk string hanya
    /// "length" yang bermakna di jalur repo (fixInvalidId), array
    /// "length" juga. Selain itu None (= undefined).
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            Json::Str(s) if key == "length" => {
                // Nilai temporer tidak bisa dikembalikan sebagai
                // referensi; pemanggil yang butuh panjang memakai
                // `length_prop`. Di sini None disengaja tidak
                // dipakai untuk "length" — lihat length_prop.
                let _ = s;
                None
            }
            _ => None,
        }
    }

    /// `value.length` bila ada (string: unit UTF-16, array: elemen).
    pub fn length_prop(&self) -> Option<f64> {
        match self {
            Json::Str(s) => Some(utf16_len(s) as f64),
            Json::Arr(items) => Some(items.len() as f64),
            _ => None,
        }
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut Json> {
        match self {
            Json::Obj(pairs) => pairs.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn has(&self, key: &str) -> bool {
        matches!(self, Json::Obj(pairs) if pairs.iter().any(|(k, _)| k == key))
    }

    /// `obj[key] = value`: kunci lama mempertahankan posisinya,
    /// kunci baru ditambah di akhir (urutan integer diatur ulang
    /// saat serialisasi, persis JS).
    pub fn set(&mut self, key: &str, value: Json) {
        if let Json::Obj(pairs) = self {
            if let Some(slot) = pairs.iter_mut().find(|(k, _)| k == key) {
                slot.1 = value;
            } else {
                pairs.push((key.to_owned(), value));
            }
        }
    }

    /// `delete obj[key]`.
    pub fn remove(&mut self, key: &str) -> bool {
        if let Json::Obj(pairs) = self {
            if let Some(pos) = pairs.iter().position(|(k, _)| k == key) {
                pairs.remove(pos);
                return true;
            }
        }
        false
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_arr(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Arr(items) => Some(items),
            _ => None,
        }
    }

    pub fn as_num(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }

    /// Indeks array `value[i]`; bukan array / di luar jangkauan =
    /// None (undefined). Indeks negatif tidak pernah dipakai repo.
    pub fn at(&self, index: usize) -> Option<&Json> {
        self.as_arr().and_then(|items| items.get(index))
    }

    /// `String(value)` JS untuk nilai JSON: objek -> "[object
    /// Object]", array -> elemen digabung koma (null -> kosong,
    /// array bersarang rekursif), angka -> String(number).
    pub fn to_js_string(&self) -> String {
        match self {
            Json::Null => "null".to_owned(),
            Json::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
            Json::Num(n) => number_to_string(*n),
            Json::Str(s) => s.clone(),
            Json::Obj(_) => "[object Object]".to_owned(),
            Json::Arr(items) => items
                .iter()
                .map(|item| match item {
                    Json::Null => String::new(),
                    other => other.to_js_string(),
                })
                .collect::<Vec<_>>()
                .join(","),
        }
    }

    /// `Number(value)` JS untuk nilai JSON.
    pub fn to_js_number(&self) -> f64 {
        match self {
            Json::Null => 0.0,
            Json::Bool(b) => if *b { 1.0 } else { 0.0 },
            Json::Num(n) => *n,
            Json::Str(s) => number_from_string(s).unwrap_or(f64::NAN),
            Json::Arr(_) => number_from_string(&self.to_js_string()).unwrap_or(f64::NAN),
            Json::Obj(_) => f64::NAN,
        }
    }
}

/// `Number(string)` JS: `None` bila NaN. Tata bahasa
/// StringNumericLiteral: whitespace JS di tepi, kosong = 0,
/// Infinity, heksadesimal/biner/oktal tanpa tanda, desimal.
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
    let bytes = t.as_bytes();
    let mut i = 0;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let int_digits = count_ascii_digits(bytes, &mut i);
    let mut frac_digits = 0;
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        frac_digits = count_ascii_digits(bytes, &mut i);
    }
    if int_digits == 0 && frac_digits == 0 {
        return None;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        if count_ascii_digits(bytes, &mut i) == 0 {
            return None;
        }
    }
    if i != bytes.len() {
        return None;
    }
    t.parse::<f64>().ok()
}

fn count_ascii_digits(bytes: &[u8], i: &mut usize) -> usize {
    let start = *i;
    while *i < bytes.len() && bytes[*i].is_ascii_digit() {
        *i += 1;
    }
    *i - start
}

/// Kunci indeks array JS: string desimal kanonik "0".."4294967294"
/// (2^32-2); kunci seperti ini terurut naik sebelum kunci lain.
fn array_index_key(key: &str) -> Option<u32> {
    if key.is_empty() || key.len() > 10 {
        return None;
    }
    if key.len() > 1 && key.starts_with('0') {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let value: u64 = key.parse().ok()?;
    if value < 4_294_967_295 {
        Some(value as u32)
    } else {
        None
    }
}

/// Pasangan objek dalam urutan yang terlihat JS (Object.keys,
/// spread, JSON.stringify): indeks integer naik, lalu sisanya
/// urutan sisip.
pub fn js_ordered_pairs(pairs: &[(String, Json)]) -> Vec<&(String, Json)> {
    let mut indexed: Vec<(u32, &(String, Json))> = Vec::new();
    let mut rest: Vec<&(String, Json)> = Vec::new();
    for pair in pairs {
        match array_index_key(&pair.0) {
            Some(index) => indexed.push((index, pair)),
            None => rest.push(pair),
        }
    }
    indexed.sort_by_key(|(index, _)| *index);
    indexed.into_iter().map(|(_, pair)| pair).chain(rest).collect()
}

/// `JSON.stringify(value)` untuk nilai JSON. Angka non-finite
/// (hasil parse `1e999`) jadi `null`, persis JS.
pub fn stringify_json(value: &Json) -> String {
    let mut out = String::new();
    write_json(value, &mut out);
    out
}

fn write_json(value: &Json, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Num(n) => {
            if n.is_finite() {
                out.push_str(&number_to_string(*n));
            } else {
                out.push_str("null");
            }
        }
        Json::Str(s) => out.push_str(&json_escape(s)),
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
            for (i, (key, item)) in js_ordered_pairs(pairs).iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&json_escape(key));
                out.push(':');
                write_json(item, out);
            }
            out.push('}');
        }
    }
}

struct JsonParser {
    chars: Vec<char>,
    pos: usize,
}

impl JsonParser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        // Whitespace JSON hanya empat ini; NBSP/BOM di awal payload
        // membuat JSON.parse melempar (trim di pemanggil yang
        // biasanya membuangnya lebih dulu).
        while matches!(self.peek(), Some(' ' | '\t' | '\n' | '\r')) {
            self.pos += 1;
        }
    }

    fn expect_literal(&mut self, literal: &str) -> Option<()> {
        for expected in literal.chars() {
            if self.peek() != Some(expected) {
                return None;
            }
            self.pos += 1;
        }
        Some(())
    }

    fn parse_value(&mut self, depth: usize) -> Option<Json> {
        if depth > JSON_MAX_DEPTH {
            return None;
        }
        self.skip_ws();
        match self.peek()? {
            'n' => {
                self.expect_literal("null")?;
                Some(Json::Null)
            }
            't' => {
                self.expect_literal("true")?;
                Some(Json::Bool(true))
            }
            'f' => {
                self.expect_literal("false")?;
                Some(Json::Bool(false))
            }
            '"' => self.parse_string().map(Json::Str),
            '[' => self.parse_array(depth),
            '{' => self.parse_object(depth),
            '-' | '0'..='9' => self.parse_number(),
            _ => None,
        }
    }

    fn parse_array(&mut self, depth: usize) -> Option<Json> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(']') {
            self.pos += 1;
            return Some(Json::Arr(items));
        }
        loop {
            items.push(self.parse_value(depth + 1)?);
            self.skip_ws();
            match self.peek()? {
                ',' => self.pos += 1,
                ']' => {
                    self.pos += 1;
                    return Some(Json::Arr(items));
                }
                _ => return None,
            }
        }
    }

    fn parse_object(&mut self, depth: usize) -> Option<Json> {
        self.pos += 1; // '{'
        let mut pairs: Vec<(String, Json)> = Vec::new();
        self.skip_ws();
        if self.peek() == Some('}') {
            self.pos += 1;
            return Some(Json::Obj(pairs));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some('"') {
                return None;
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(':') {
                return None;
            }
            self.pos += 1;
            let value = self.parse_value(depth + 1)?;
            // Duplikat: nilai terakhir menang, posisi pertama —
            // set() di atas menerapkan persis itu.
            let mut holder = Json::Obj(std::mem::take(&mut pairs));
            holder.set(&key, value);
            if let Json::Obj(restored) = holder {
                pairs = restored;
            }
            self.skip_ws();
            match self.peek()? {
                ',' => self.pos += 1,
                '}' => {
                    self.pos += 1;
                    return Some(Json::Obj(pairs));
                }
                _ => return None,
            }
        }
    }

    fn parse_hex4(&mut self) -> Option<u32> {
        let mut value: u32 = 0;
        for _ in 0..4 {
            let c = self.peek()?;
            let digit = c.to_digit(16)?;
            value = value * 16 + digit;
            self.pos += 1;
        }
        Some(value)
    }

    fn parse_string(&mut self) -> Option<String> {
        self.pos += 1; // tanda kutip pembuka
        let mut out = String::new();
        loop {
            let c = self.peek()?;
            self.pos += 1;
            match c {
                '"' => return Some(out),
                '\\' => {
                    let esc = self.peek()?;
                    self.pos += 1;
                    match esc {
                        '"' => out.push('"'),
                        '\\' => out.push('\\'),
                        '/' => out.push('/'),
                        'b' => out.push('\u{0008}'),
                        'f' => out.push('\u{000C}'),
                        'n' => out.push('\n'),
                        'r' => out.push('\r'),
                        't' => out.push('\t'),
                        'u' => {
                            let first = self.parse_hex4()?;
                            if (0xD800..0xDC00).contains(&first) {
                                // Surrogate tinggi wajib berpasangan
                                // di sini; tunggal -> None (gerbang
                                // fallback JS, lihat header).
                                if self.peek() != Some('\\') {
                                    return None;
                                }
                                self.pos += 1;
                                if self.peek() != Some('u') {
                                    return None;
                                }
                                self.pos += 1;
                                let second = self.parse_hex4()?;
                                if !(0xDC00..0xE000).contains(&second) {
                                    return None;
                                }
                                let code = 0x10000
                                    + ((first - 0xD800) << 10)
                                    + (second - 0xDC00);
                                out.push(char::from_u32(code)?);
                            } else if (0xDC00..0xE000).contains(&first) {
                                return None; // surrogate rendah tunggal
                            } else {
                                out.push(char::from_u32(first)?);
                            }
                        }
                        _ => return None,
                    }
                }
                // Karakter kontrol mentah di string: JSON.parse
                // melempar.
                c if (c as u32) < 0x20 => return None,
                c => out.push(c),
            }
        }
    }

    fn parse_number(&mut self) -> Option<Json> {
        let start = self.pos;
        if self.peek() == Some('-') {
            self.pos += 1;
        }
        // Bagian integer: "0" tunggal atau [1-9][0-9]*.
        match self.peek()? {
            '0' => self.pos += 1,
            '1'..='9' => {
                while matches!(self.peek(), Some('0'..='9')) {
                    self.pos += 1;
                }
            }
            _ => return None,
        }
        if self.peek() == Some('.') {
            self.pos += 1;
            if !matches!(self.peek(), Some('0'..='9')) {
                return None;
            }
            while matches!(self.peek(), Some('0'..='9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some('e' | 'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some('+' | '-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some('0'..='9')) {
                return None;
            }
            while matches!(self.peek(), Some('0'..='9')) {
                self.pos += 1;
            }
        }
        let text: String = self.chars[start..self.pos].iter().collect();
        // f64 Rust dan V8 sama-sama round-to-nearest; overflow
        // jadi Infinity seperti JSON.parse("1e999").
        text.parse::<f64>().ok().map(Json::Num)
    }
}

/// `JSON.parse(text)`: None bila melempar (termasuk sisa karakter
/// sesudah nilai dan surrogate tunggal — lihat gerbang header).
pub fn parse_json(text: &str) -> Option<Json> {
    let mut parser = JsonParser { chars: text.chars().collect(), pos: 0 };
    let value = parser.parse_value(0)?;
    parser.skip_ws();
    if parser.pos != parser.chars.len() {
        return None;
    }
    Some(value)
}

/// Bentuk kanonik teks JSON (`JSON.stringify(JSON.parse(text))`),
/// None bila tidak valid. Dipakai korpus paritas untuk membandingkan
/// payload tanpa peduli whitespace/urutan kunci integer.
pub fn canonical_json(text: &str) -> Option<String> {
    parse_json(text).map(|value| stringify_json(&value))
}

// ─── Konstanta & header (sseConstants.js) ────────────────────────────────

/// Sentinel terminasi OpenAI: `SSE_DONE`.
pub const SSE_DONE: &str = "data: [DONE]\n\n";

/// Varian header SSE di repo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SseHeaderVariant {
    /// `SSE_HEADERS`
    Default,
    /// `SSE_HEADERS_NO_BUFFER` (executor web-cookie di belakang nginx)
    NoBuffer,
    /// `SSE_HEADERS_CORS` (respons ke klien)
    Cors,
}

/// Pasangan header dalam urutan objek aslinya.
pub fn sse_headers(variant: SseHeaderVariant) -> Vec<(&'static str, &'static str)> {
    match variant {
        SseHeaderVariant::Default => vec![
            ("Content-Type", "text/event-stream"),
            ("Cache-Control", "no-cache"),
            ("Connection", "keep-alive"),
        ],
        SseHeaderVariant::NoBuffer => vec![
            ("Content-Type", "text/event-stream"),
            ("Cache-Control", "no-cache"),
            ("X-Accel-Buffering", "no"),
        ],
        SseHeaderVariant::Cors => vec![
            ("Content-Type", "text/event-stream"),
            ("Cache-Control", "no-cache"),
            ("Connection", "keep-alive"),
            ("Access-Control-Allow-Origin", "*"),
        ],
    }
}

/// Nama varian dari string ("default"/"noBuffer"/"cors"); string
/// lain jatuh ke default — pemanggil JS menormalisasi lebih dulu,
/// ini hanya untuk penyeberangan napi yang bertipe string.
pub fn sse_header_variant(name: &str) -> SseHeaderVariant {
    match name {
        "noBuffer" => SseHeaderVariant::NoBuffer,
        "cors" => SseHeaderVariant::Cors,
        _ => SseHeaderVariant::Default,
    }
}

// ─── Framing / serialisasi frame ─────────────────────────────────────────

/// `sseChunk(data)` untuk payload yang sudah berupa teks JSON:
/// `` `data: ${JSON.stringify(data)}\n\n` `` dengan data mentah
/// disisipkan apa adanya. Pemanggil yang memegang nilai memakai
/// `sse_chunk_json`.
pub fn frame_data_payload(payload: &str) -> String {
    format!("data: {payload}\n\n")
}

/// `sseChunk(data)` atas nilai JSON.
pub fn sse_chunk_json(data: &Json) -> String {
    frame_data_payload(&stringify_json(data))
}

/// `chatChunkSse({id, created, model, delta, finishReason})`:
/// urutan kunci id, object, created, model, choices; delta dan
/// finish_reason diteruskan sebagai nilai JSON apa adanya
/// (finishReason default null di aslinya).
pub fn chat_chunk_sse(
    id: &Json,
    created: &Json,
    model: &Json,
    delta: &Json,
    finish_reason: &Json,
) -> String {
    let chunk = Json::obj(vec![
        ("id".to_owned(), id.clone()),
        ("object".to_owned(), Json::str("chat.completion.chunk")),
        ("created".to_owned(), created.clone()),
        ("model".to_owned(), model.clone()),
        (
            "choices".to_owned(),
            Json::Arr(vec![Json::obj(vec![
                ("index".to_owned(), Json::Num(0.0)),
                ("delta".to_owned(), delta.clone()),
                ("finish_reason".to_owned(), finish_reason.clone()),
            ])]),
        ),
    ]);
    sse_chunk_json(&chunk)
}

/// Buang CR/LF/NUL dari nilai field satu baris (event/id) supaya
/// serialisasi tidak bisa menyuntikkan frame kedua. Parser spec
/// mengabaikan id ber-NUL; serializer di sini membersihkannya —
/// dua sisi yang berbeda, keduanya tidak menghasilkan frame rusak.
pub fn sanitize_field_value(value: &str) -> String {
    value.chars().filter(|c| !matches!(c, '\r' | '\n' | '\0')).collect()
}

/// Pecah teks multi-line jadi baris-baris logis: CRLF, CR, dan LF
/// semua pemisah. Teks kosong menghasilkan satu baris kosong
/// (supaya `data:` kosong tetap ter-emit dan round-trip).
pub fn split_logical_lines(text: &str) -> Vec<String> {
    let mut lines = Vec::new();
    let mut current = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                lines.push(std::mem::take(&mut current));
            }
            '\n' => lines.push(std::mem::take(&mut current)),
            c => current.push(c),
        }
    }
    lines.push(current);
    lines
}

/// Satu event untuk diserialisasi spec. `event: None` atau
/// `Some("message")`/kosong tidak meng-emit baris `event:` (nama
/// default parser). `id: Some("")` tetap di-emit (me-reset
/// lastEventId). `retry_ms` di-emit sebagai integer desimal.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SseFrame {
    pub event: Option<String>,
    pub data: String,
    pub id: Option<String>,
    pub retry_ms: Option<f64>,
    pub comments: Vec<String>,
}

/// Serialisasi satu event spec: komentar dulu, lalu event/id/retry,
/// lalu data multi-line sebagai beberapa baris `data:`, ditutup
/// baris kosong. Data kosong tetap satu baris `data:` supaya
/// parser men-dispatch event ber-data "" (beda dari tanpa baris
/// data yang tidak men-dispatch apa-apa).
pub fn frame_sse_event(frame: &SseFrame) -> String {
    let mut out = String::new();
    for comment in &frame.comments {
        out.push_str(&frame_comment(comment));
    }
    if let Some(event) = &frame.event {
        let event = sanitize_field_value(event);
        if !event.is_empty() && event != "message" {
            out.push_str("event: ");
            out.push_str(&event);
            out.push('\n');
        }
    }
    if let Some(id) = &frame.id {
        out.push_str("id: ");
        out.push_str(&sanitize_field_value(id));
        out.push('\n');
    }
    if let Some(retry) = frame.retry_ms {
        if retry.is_finite() && retry >= 0.0 {
            out.push_str("retry: ");
            out.push_str(&number_to_string(retry.floor()));
            out.push('\n');
        }
    }
    for line in split_logical_lines(&frame.data) {
        if line.is_empty() {
            out.push_str("data:\n");
        } else {
            out.push_str("data: ");
            out.push_str(&line);
            out.push('\n');
        }
    }
    out.push('\n');
    out
}

/// Frame komentar/heartbeat: `: teks\n` per baris logis, tanpa
/// baris kosong penutup (komentar tidak men-dispatch event; frame
/// heartbeat yang berdiri sendiri memakai `frame_heartbeat`).
pub fn frame_comment(text: &str) -> String {
    let mut out = String::new();
    for line in split_logical_lines(text) {
        if line.is_empty() {
            out.push_str(":\n");
        } else {
            out.push_str(": ");
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

/// Heartbeat berdiri sendiri: komentar + baris kosong. Parser spec
/// mencatat komentarnya dan tidak men-dispatch event.
pub fn frame_heartbeat(text: &str) -> String {
    let mut out = frame_comment(text);
    out.push('\n');
    out
}

/// Frame `retry:` berdiri sendiri (mengatur reconnection time
/// tanpa event). Nilai non-finite/negatif menghasilkan string
/// kosong — tidak ada frame yang sah untuk itu.
pub fn frame_retry(retry_ms: f64) -> String {
    if retry_ms.is_finite() && retry_ms >= 0.0 {
        format!("retry: {}\n\n", number_to_string(retry_ms.floor()))
    } else {
        String::new()
    }
}

/// Normalisasi prefix passthrough stream.js: baris `data:{...}`
/// tanpa spasi menjadi `data: {...}`; baris lain apa adanya.
/// Hanya prefix persis `data:` di awal baris (bukan sesudah trim).
pub fn normalize_data_prefix(line: &str) -> String {
    if line.starts_with("data:") && !line.starts_with("data: ") {
        format!("data: {}", &line[5..])
    } else {
        line.to_owned()
    }
}

/// Sanitasi satu-baris Qoder: `String(text).replace(/\r?\n/g, "")`
/// — CRLF dan LF dibuang, CR tunggal yang tidak diikuti LF tetap.
pub fn strip_frame_newlines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\n' => {}
            '\r' if chars.peek() == Some(&'\n') => {
                chars.next();
            }
            c => out.push(c),
        }
    }
    out
}

// ─── Klasifikasi baris & field ───────────────────────────────────────────

/// Hasil parse satu baris menurut aturan field WHATWG.
#[derive(Debug, Clone, PartialEq)]
pub enum SseLine {
    /// Baris kosong: dispatch event yang terkumpul.
    Blank,
    /// Baris diawali `:` — komentar (nilai sesudah `:` dengan satu
    /// spasi awal dibuang, sama seperti field lain).
    Comment(String),
    /// `field: value` atau `field` saja (value kosong).
    Field { field: String, value: String },
}

/// Parse baris spec: komentar bila diawali `:`, selain itu field
/// adalah teks sebelum `:` pertama (atau seluruh baris bila tanpa
/// `:`), value sesudahnya dengan SATU spasi awal dibuang.
pub fn parse_sse_field_line(line: &str) -> SseLine {
    if line.is_empty() {
        return SseLine::Blank;
    }
    if let Some(rest) = line.strip_prefix(':') {
        let value = rest.strip_prefix(' ').unwrap_or(rest);
        return SseLine::Comment(value.to_owned());
    }
    match line.find(':') {
        Some(colon) => {
            let field = &line[..colon];
            let raw_value = &line[colon + 1..];
            let value = raw_value.strip_prefix(' ').unwrap_or(raw_value);
            SseLine::Field { field: field.to_owned(), value: value.to_owned() }
        }
        None => SseLine::Field { field: line.to_owned(), value: String::new() },
    }
}

/// Payload `data:` gaya repo: `line.slice(5).trim()` — pemanggil
/// sudah memastikan prefix `data:` (atau, bug-compat parseSSELine,
/// hanya huruf pertama `d`). None bila baris terlalu pendek untuk
/// dipotong 5 unit... di JS `slice(5)` atas string pendek adalah
/// "" dan trim-nya "", jadi di sini selalu Some; yang membedakan
/// hanya isi.
pub fn data_payload_trim(line: &str) -> String {
    js_trim(&slice_utf16(line, 5)).to_owned()
}

/// Payload `event:` gaya repo: `line.slice(6).trim()`.
pub fn event_payload_trim(line: &str) -> String {
    js_trim(&slice_utf16(line, 6)).to_owned()
}

/// Deteksi sentinel gaya stream.js passthrough:
/// `trimmed.startsWith("data:") && trimmed.slice(5).trim() === "[DONE]"`.
/// `trimmed` adalah baris yang sudah di-trim pemanggil.
pub fn is_done_data_line(trimmed: &str) -> bool {
    trimmed.starts_with("data:") && data_payload_trim(trimmed) == "[DONE]"
}

/// Deteksi sentinel persis satu baris utuh (`line === "data: [DONE]"`,
/// gaya ttsProviders/openrouter) — tanpa trim, spasi harus persis.
pub fn is_exact_done_line(line: &str) -> bool {
    line == "data: [DONE]"
}

// ─── parseSSELine (streamHelpers.js) ─────────────────────────────────────

/// Klasifikasi hasil `parseSSELine`.
#[derive(Debug, Clone, PartialEq)]
pub enum ParsedSseLine {
    /// null di JS: baris kosong/bukan data/JSON invalid.
    /// `warn` meniru kondisi log peringatan aslinya
    /// (`0 < data.length < 1000` pada payload yang gagal parse).
    Null { warn: bool },
    /// `{done: true}` — sentinel `[DONE]`.
    Done,
    /// Nilai JSON hasil parse payload.
    Json(Json),
}

/// `parseSSELine(line, format)` apa adanya, termasuk tepinya:
///
/// - Baris kosong -> null.
/// - Format ollama: NDJSON mentah; hanya baris ter-trim yang
///   diawali `{` yang dicoba parse, selain itu null (termasuk
///   `data: ...` dan `[DONE]`).
/// - Selain itu hanya huruf pertama yang dicek (`charCodeAt(0)
///   !== 100`): baris `datax{...}` lolos dan `slice(5)`-nya
///   `{...}` ter-parse; baris `delta: {...}` juga lolos cek lalu
///   gagal parse. Bug-compat ini disengaja — mengubahnya mengubah
///   perilaku stream yang hidup.
/// - Payload ter-trim `[DONE]` -> Done; JSON invalid -> Null
///   dengan flag warn sesuai panjang payload (unit UTF-16).
pub fn parse_sse_line(line: &str, format: Option<&str>) -> ParsedSseLine {
    if line.is_empty() {
        return ParsedSseLine::Null { warn: false };
    }
    if format == Some("ollama") {
        let trimmed = js_trim(line);
        if trimmed.starts_with('{') {
            return match parse_json(trimmed) {
                Some(value) => ParsedSseLine::Json(value),
                None => ParsedSseLine::Null { warn: false },
            };
        }
        return ParsedSseLine::Null { warn: false };
    }
    if !line.starts_with('d') {
        return ParsedSseLine::Null { warn: false };
    }
    let data = data_payload_trim(line);
    if data == "[DONE]" {
        return ParsedSseLine::Done;
    }
    match parse_json(&data) {
        Some(value) => ParsedSseLine::Json(value),
        None => {
            let len = utf16_len(&data);
            ParsedSseLine::Null { warn: len > 0 && len < 1000 }
        }
    }
}

/// Bentuk JSON dari hasil parseSSELine untuk penyeberangan:
/// `{kind:"null",warn}` / `{kind:"done"}` / `{kind:"json",value}`.
pub fn parsed_sse_line_to_json(parsed: &ParsedSseLine) -> Json {
    match parsed {
        ParsedSseLine::Null { warn } => Json::obj(vec![
            ("kind".to_owned(), Json::str("null")),
            ("warn".to_owned(), Json::Bool(*warn)),
        ]),
        ParsedSseLine::Done => Json::obj(vec![("kind".to_owned(), Json::str("done"))]),
        ParsedSseLine::Json(value) => Json::obj(vec![
            ("kind".to_owned(), Json::str("json")),
            ("value".to_owned(), value.clone()),
        ]),
    }
}

// ─── Parser event stream WHATWG (state machine murni) ────────────────────

/// State parser spec. Semua field bisa diserialisasi ke JSON
/// (`sse_parser_state_to_json`) supaya state menyeberangi napi
/// sebagai teks dan JS fallback memakai bentuk objek yang sama.
#[derive(Debug, Clone, PartialEq)]
pub struct SseParserState {
    /// Sisa baris yang belum terterminasi.
    pub buffer: String,
    /// Buffer data event berjalan (tiap baris data menambah
    /// value + "\n"; dispatch membuang satu "\n" terakhir).
    pub data: String,
    /// Buffer tipe event berjalan ("" = default "message").
    pub event_type: String,
    /// lastEventId: persisten antar-event, di-update field `id:`
    /// yang tidak mengandung NUL.
    pub last_event_id: String,
    /// Reconnection time dari field `retry:` digit saja.
    pub retry_ms: Option<f64>,
    /// false sampai karakter pertama stream terlihat (BOM).
    pub started: bool,
    /// Chunk berakhir dengan CR yang belum diputuskan: CR tunggal
    /// (terminator) atau separuh CRLF dari chunk berikutnya.
    pub pending_cr: bool,
}

impl Default for SseParserState {
    fn default() -> Self {
        SseParserState {
            buffer: String::new(),
            data: String::new(),
            event_type: String::new(),
            last_event_id: String::new(),
            retry_ms: None,
            started: false,
            pending_cr: false,
        }
    }
}

pub fn create_sse_parser_state() -> SseParserState {
    SseParserState::default()
}

/// Satu record keluar dari parser spec, urutan terjaga.
#[derive(Debug, Clone, PartialEq)]
pub enum SseRecord {
    Event { event: String, data: String, id: String, retry_ms: Option<f64> },
    Comment(String),
    /// Field `retry:` valid mengupdate reconnection time.
    Retry(f64),
    /// Field `id:` valid mengupdate lastEventId (termasuk saat
    /// event-nya sendiri tidak ter-dispatch karena data kosong).
    Id(String),
    /// Field tak dikenal: spec mengabaikannya, record ini hanya
    /// diagnostik dan tidak mengubah state.
    Unknown { field: String, value: String },
}

pub fn sse_record_to_json(record: &SseRecord) -> Json {
    match record {
        SseRecord::Event { event, data, id, retry_ms } => Json::obj(vec![
            ("kind".to_owned(), Json::str("event")),
            ("event".to_owned(), Json::Str(event.clone())),
            ("data".to_owned(), Json::Str(data.clone())),
            ("id".to_owned(), Json::Str(id.clone())),
            (
                "retryMs".to_owned(),
                retry_ms.map(Json::Num).unwrap_or(Json::Null),
            ),
        ]),
        SseRecord::Comment(comment) => Json::obj(vec![
            ("kind".to_owned(), Json::str("comment")),
            ("comment".to_owned(), Json::Str(comment.clone())),
        ]),
        SseRecord::Retry(retry_ms) => Json::obj(vec![
            ("kind".to_owned(), Json::str("retry")),
            ("retryMs".to_owned(), Json::Num(*retry_ms)),
        ]),
        SseRecord::Id(id) => Json::obj(vec![
            ("kind".to_owned(), Json::str("id")),
            ("id".to_owned(), Json::Str(id.clone())),
        ]),
        SseRecord::Unknown { field, value } => Json::obj(vec![
            ("kind".to_owned(), Json::str("unknown")),
            ("field".to_owned(), Json::Str(field.clone())),
            ("value".to_owned(), Json::Str(value.clone())),
        ]),
    }
}

pub fn sse_parser_state_to_json(state: &SseParserState) -> Json {
    Json::obj(vec![
        ("buffer".to_owned(), Json::Str(state.buffer.clone())),
        ("data".to_owned(), Json::Str(state.data.clone())),
        ("eventType".to_owned(), Json::Str(state.event_type.clone())),
        ("lastEventId".to_owned(), Json::Str(state.last_event_id.clone())),
        (
            "retryMs".to_owned(),
            state.retry_ms.map(Json::Num).unwrap_or(Json::Null),
        ),
        ("started".to_owned(), Json::Bool(state.started)),
        ("pendingCr".to_owned(), Json::Bool(state.pending_cr)),
    ])
}

/// Baca state dari JSON; field hilang/salah tipe jatuh ke default
/// (state berasal dari kode kita sendiri di kedua sisi, ini hanya
/// penjaga bentuk, bukan validasi keamanan).
pub fn sse_parser_state_from_json(value: &Json) -> SseParserState {
    let text = |key: &str| {
        value.get(key).and_then(Json::as_str).unwrap_or("").to_owned()
    };
    SseParserState {
        buffer: text("buffer"),
        data: text("data"),
        event_type: text("eventType"),
        last_event_id: text("lastEventId"),
        retry_ms: value.get("retryMs").and_then(Json::as_num),
        started: matches!(value.get("started"), Some(Json::Bool(true))),
        pending_cr: matches!(value.get("pendingCr"), Some(Json::Bool(true))),
    }
}

/// Proses satu baris lengkap ke state; record yang dihasilkan
/// (0 atau 1) didorong ke `records`.
fn process_spec_line(state: &mut SseParserState, line: &str, records: &mut Vec<SseRecord>) {
    match parse_sse_field_line(line) {
        SseLine::Blank => {
            // Dispatch: data kosong -> hanya reset tipe event,
            // tidak ada event (id/retry yang sudah ter-update
            // tetap berlaku).
            if state.data.is_empty() {
                state.event_type.clear();
                return;
            }
            let mut data = std::mem::take(&mut state.data);
            if data.ends_with('\n') {
                data.pop();
            }
            let event = if state.event_type.is_empty() {
                "message".to_owned()
            } else {
                std::mem::take(&mut state.event_type)
            };
            state.event_type.clear();
            records.push(SseRecord::Event {
                event,
                data,
                id: state.last_event_id.clone(),
                retry_ms: state.retry_ms,
            });
        }
        SseLine::Comment(comment) => records.push(SseRecord::Comment(comment)),
        SseLine::Field { field, value } => match field.as_str() {
            "data" => {
                state.data.push_str(&value);
                state.data.push('\n');
            }
            "event" => state.event_type = value,
            "id" => {
                if !value.contains('\0') {
                    state.last_event_id = value.clone();
                    records.push(SseRecord::Id(value));
                }
            }
            "retry" => {
                if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
                    // Digit saja: parse f64 (nilai raksasa jadi
                    // Infinity seperti Number di JS; serializer
                    // menolak non-finite).
                    let retry_ms: f64 = value.parse().unwrap_or(f64::INFINITY);
                    state.retry_ms = Some(retry_ms);
                    records.push(SseRecord::Retry(retry_ms));
                }
            }
            _ => records.push(SseRecord::Unknown { field, value }),
        },
    }
}

/// Umpankan satu chunk teks ke parser spec. Mengembalikan state
/// baru + record yang ter-dispatch dari chunk ini. Baris parsial
/// di akhir chunk tinggal di `state.buffer`; CR di akhir chunk
/// ditahan (`pending_cr`) sampai karakter berikutnya memutuskan
/// CRLF atau CR tunggal. BOM U+FEFF tunggal di awal stream
/// dibuang; BOM di tengah adalah isi field biasa.
pub fn feed_sse_chunk(
    state: &SseParserState,
    chunk: &str,
) -> (SseParserState, Vec<SseRecord>) {
    let mut state = state.clone();
    let mut records = Vec::new();
    let mut text = chunk;

    if !state.started {
        if text.is_empty() {
            return (state, records);
        }
        state.started = true;
        if let Some(rest) = text.strip_prefix('\u{FEFF}') {
            text = rest;
        }
    }

    let mut chars = text.chars().peekable();
    if state.pending_cr {
        state.pending_cr = false;
        // CR yang ditahan adalah terminator baris buffer; LF
        // pembuka chunk ini adalah separuh kedua CRLF-nya.
        let line = std::mem::take(&mut state.buffer);
        process_spec_line(&mut state, &line, &mut records);
        if chars.peek() == Some(&'\n') {
            chars.next();
        }
    }

    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                if chars.peek().is_none() {
                    // Mungkin separuh CRLF: tahan keputusan.
                    state.pending_cr = true;
                } else {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    let line = std::mem::take(&mut state.buffer);
                    process_spec_line(&mut state, &line, &mut records);
                }
            }
            '\n' => {
                let line = std::mem::take(&mut state.buffer);
                process_spec_line(&mut state, &line, &mut records);
            }
            c => state.buffer.push(c),
        }
    }
    (state, records)
}

/// Hasil flush parser spec di EOF.
#[derive(Debug, Clone, PartialEq)]
pub struct SseFlush {
    pub state: SseParserState,
    pub records: Vec<SseRecord>,
    /// Baris parsial yang dibuang (tanpa terminator di EOF).
    pub discarded_buffer: String,
    /// Data event tak lengkap yang dibuang (tanpa baris kosong).
    pub discarded_data: String,
    pub discarded_event_type: String,
}

/// EOF spec: CR tertahan adalah terminator sungguhan (bisa
/// men-dispatch), sesudah itu sisa baris/data/event yang belum
/// ter-dispatch dibuang — event tanpa baris kosong penutup tidak
/// pernah terkirim.
pub fn flush_sse_parser(state: &SseParserState) -> SseFlush {
    let mut state = state.clone();
    let mut records = Vec::new();
    if state.pending_cr {
        state.pending_cr = false;
        let line = std::mem::take(&mut state.buffer);
        process_spec_line(&mut state, &line, &mut records);
    }
    let discarded_buffer = std::mem::take(&mut state.buffer);
    let discarded_data = std::mem::take(&mut state.data);
    let discarded_event_type = std::mem::take(&mut state.event_type);
    SseFlush { state, records, discarded_buffer, discarded_data, discarded_event_type }
}

/// Parse teks SSE utuh sekali jalan (feed + flush); record flush
/// ikut, sisa tak lengkap dibuang seperti EOF.
pub fn parse_sse_text(text: &str) -> Vec<SseRecord> {
    let (state, mut records) = feed_sse_chunk(&create_sse_parser_state(), text);
    let flushed = flush_sse_parser(&state);
    records.extend(flushed.records);
    records
}

// ─── Split buffer parsial gaya repo ──────────────────────────────────────

/// Pola repo di mana-mana: `buffer += chunk; lines =
/// buffer.split("\n"); buffer = lines.pop() || ""`. Baris lengkap
/// mempertahankan `\r` ekornya (pemanggil men-trim). Mengembalikan
/// (baris lengkap, sisa parsial).
pub fn split_complete_lines(buffer: &str) -> (Vec<String>, String) {
    let mut parts: Vec<&str> = buffer.split('\n').collect();
    let rest = parts.pop().unwrap_or("").to_owned();
    (parts.into_iter().map(str::to_owned).collect(), rest)
}

/// Pola blok repo: `messages = buffer.split("\n\n"); buffer =
/// messages.pop() || ""` (streamToJsonConverter,
/// responsesTransformer, codex image). Blok CRLF (`\r\n\r\n`)
/// TIDAK terpisah oleh pola ini — bug-compat, parser spec di atas
/// yang menangani CRLF dengan benar.
pub fn split_complete_blocks(buffer: &str) -> (Vec<String>, String) {
    let mut parts: Vec<&str> = buffer.split("\n\n").collect();
    let rest = parts.pop().unwrap_or("").to_owned();
    (parts.into_iter().map(str::to_owned).collect(), rest)
}

// ─── Mode baris repo (stream.js translate) ───────────────────────────────

/// State mode baris repo: buffer parsial + nama event Responses
/// yang sedang ditangkap + hitungan debug stream.js.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RepoLineState {
    pub buffer: String,
    /// `currentOpenAIResponsesEvent`: di-set baris `event:`,
    /// dibersihkan sesudah baris data yang ter-parse (atau [DONE])
    /// dikonsumsi; baris kosong tidak membersihkannya.
    pub current_event: Option<String>,
    pub done_sent: bool,
    pub line_count: u64,
    /// Hitungan per nama event (debug stream.js), urutan sisip.
    pub event_counts: Vec<(String, u64)>,
}

pub fn create_repo_line_state() -> RepoLineState {
    RepoLineState::default()
}

/// Satu baris lengkap yang sudah diklasifikasi mode repo.
#[derive(Debug, Clone, PartialEq)]
pub struct RepoLineRecord {
    /// Baris mentah (tanpa `\n`, `\r` ekor dipertahankan).
    pub line: String,
    pub trimmed: String,
    /// "blank" | "event" | "data" | "done" | "other"
    pub kind: &'static str,
    /// Nama event dari baris ini (kind event) atau yang tertangkap
    /// saat baris data tiba.
    pub event_name: Option<String>,
    /// Hasil parseSSELine untuk baris data/done (None untuk lain).
    pub parsed: Option<ParsedSseLine>,
}

pub fn repo_line_record_to_json(record: &RepoLineRecord) -> Json {
    Json::obj(vec![
        ("line".to_owned(), Json::Str(record.line.clone())),
        ("trimmed".to_owned(), Json::Str(record.trimmed.clone())),
        ("kind".to_owned(), Json::str(record.kind)),
        (
            "eventName".to_owned(),
            record.event_name.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        (
            "parsed".to_owned(),
            record.parsed.as_ref().map(parsed_sse_line_to_json).unwrap_or(Json::Null),
        ),
    ])
}

pub fn repo_line_state_to_json(state: &RepoLineState) -> Json {
    Json::obj(vec![
        ("buffer".to_owned(), Json::Str(state.buffer.clone())),
        (
            "currentEvent".to_owned(),
            state.current_event.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("doneSent".to_owned(), Json::Bool(state.done_sent)),
        ("lineCount".to_owned(), Json::Num(state.line_count as f64)),
        (
            "eventCounts".to_owned(),
            Json::Arr(
                state
                    .event_counts
                    .iter()
                    .map(|(name, count)| {
                        Json::Arr(vec![Json::Str(name.clone()), Json::Num(*count as f64)])
                    })
                    .collect(),
            ),
        ),
    ])
}

pub fn repo_line_state_from_json(value: &Json) -> RepoLineState {
    let mut event_counts = Vec::new();
    if let Some(items) = value.get("eventCounts").and_then(Json::as_arr) {
        for item in items {
            if let (Some(name), Some(count)) =
                (item.at(0).and_then(Json::as_str), item.at(1).and_then(Json::as_num))
            {
                event_counts.push((name.to_owned(), count as u64));
            }
        }
    }
    RepoLineState {
        buffer: value.get("buffer").and_then(Json::as_str).unwrap_or("").to_owned(),
        current_event: value.get("currentEvent").and_then(Json::as_str).map(str::to_owned),
        done_sent: matches!(value.get("doneSent"), Some(Json::Bool(true))),
        line_count: value.get("lineCount").and_then(Json::as_num).unwrap_or(0.0) as u64,
        event_counts,
    }
}

/// Umpankan chunk ke mode baris repo (inti loop translate
/// stream.js): split `\n`, sisa parsial disimpan, tiap baris
/// di-trim, baris `event:` ditangkap, baris lain dilewatkan ke
/// parseSSELine dengan format target. Baris yang parse-nya null
/// (termasuk komentar dan JSON rusak) kind-nya "other" kecuali
/// kosong; [DONE] kind "done" dan menandai done_sent.
pub fn feed_repo_chunk(
    state: &RepoLineState,
    chunk: &str,
    target_format: Option<&str>,
) -> (RepoLineState, Vec<RepoLineRecord>) {
    let mut state = state.clone();
    state.buffer.push_str(chunk);
    let (lines, rest) = split_complete_lines(&state.buffer);
    state.buffer = rest;
    let mut records = Vec::new();
    for line in lines {
        let trimmed = js_trim(&line).to_owned();
        if !trimmed.is_empty() {
            state.line_count += 1;
            if trimmed.starts_with("event:") {
                let evt = event_payload_trim(&trimmed);
                match state.event_counts.iter_mut().find(|(name, _)| *name == evt) {
                    Some((_, count)) => *count += 1,
                    None => state.event_counts.push((evt, 1)),
                }
            }
        }
        if trimmed.is_empty() {
            records.push(RepoLineRecord {
                line,
                trimmed,
                kind: "blank",
                event_name: None,
                parsed: None,
            });
            continue;
        }
        if trimmed.starts_with("event:") {
            let event_name = event_payload_trim(&trimmed);
            state.current_event = Some(event_name.clone());
            records.push(RepoLineRecord {
                line,
                trimmed,
                kind: "event",
                event_name: Some(event_name),
                parsed: None,
            });
            continue;
        }
        let parsed = parse_sse_line(&trimmed, target_format);
        match &parsed {
            ParsedSseLine::Done => {
                state.done_sent = true;
                let event_name = state.current_event.take();
                records.push(RepoLineRecord {
                    line,
                    trimmed,
                    kind: "done",
                    event_name,
                    parsed: Some(parsed),
                });
            }
            ParsedSseLine::Json(_) => {
                let event_name = state.current_event.take();
                records.push(RepoLineRecord {
                    line,
                    trimmed,
                    kind: "data",
                    event_name,
                    parsed: Some(parsed),
                });
            }
            ParsedSseLine::Null { .. } => {
                records.push(RepoLineRecord {
                    line,
                    trimmed,
                    kind: "other",
                    event_name: state.current_event.clone(),
                    parsed: Some(parsed),
                });
            }
        }
    }
    (state, records)
}

// ─── Mode trae (event/data per baris, _raw) ──────────────────────────────

/// State parser trae: buffer + event berjalan (dibersihkan baris
/// kosong, beda dari mode repo).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TraeState {
    pub buffer: String,
    pub event: Option<String>,
}

pub fn create_trae_state() -> TraeState {
    TraeState::default()
}

/// Satu frame trae: nama event berjalan + data (JSON ter-parse
/// atau `{_raw: payload}` bila payload bukan JSON).
#[derive(Debug, Clone, PartialEq)]
pub struct TraeRecord {
    pub event: Option<String>,
    pub data: Json,
}

pub fn trae_record_to_json(record: &TraeRecord) -> Json {
    Json::obj(vec![
        (
            "event".to_owned(),
            record.event.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("data".to_owned(), record.data.clone()),
    ])
}

pub fn trae_state_to_json(state: &TraeState) -> Json {
    Json::obj(vec![
        ("buffer".to_owned(), Json::Str(state.buffer.clone())),
        (
            "event".to_owned(),
            state.event.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
    ])
}

pub fn trae_state_from_json(value: &Json) -> TraeState {
    TraeState {
        buffer: value.get("buffer").and_then(Json::as_str).unwrap_or("").to_owned(),
        event: value.get("event").and_then(Json::as_str).map(str::to_owned),
    }
}

/// `streamEvents` trae: baris diambil per `\n`, satu `\r` ekor
/// dibuang, `event:` meng-set event berjalan, `data:` meng-emit
/// frame (payload trim, JSON atau `{_raw}`), baris kosong
/// membersihkan event. Baris lain diabaikan. Sisa parsial (tanpa
/// `\n` penutup) tidak pernah di-emit, termasuk di EOF.
pub fn feed_trae_chunk(state: &TraeState, chunk: &str) -> (TraeState, Vec<TraeRecord>) {
    let mut state = state.clone();
    state.buffer.push_str(chunk);
    let (lines, rest) = split_complete_lines(&state.buffer);
    state.buffer = rest;
    let mut records = Vec::new();
    for raw_line in lines {
        let line = raw_line.strip_suffix('\r').unwrap_or(&raw_line);
        if line.starts_with("event:") {
            state.event = Some(event_payload_trim(line));
        } else if line.starts_with("data:") {
            let payload = data_payload_trim(line);
            let data = parse_json(&payload).unwrap_or_else(|| {
                Json::obj(vec![("_raw".to_owned(), Json::Str(payload))])
            });
            records.push(TraeRecord { event: state.event.clone(), data });
        } else if line.is_empty() {
            state.event = None;
        }
    }
    (state, records)
}

// ─── Mode blok (regex / codex-image / perplexity) ────────────────────────

/// Tiruan `msg.match(/^field:\\s*(.+)$/m)` JS apa adanya,
/// termasuk tepinya: `^` cocok sesudah line terminator mana pun
/// (`\n`, `\r`, U+2028, U+2029), `\\s*` serakah MELINTASI baris
/// (payload boleh berada di baris berikutnya: "data:\\n{...}"
/// menangkap "{...}", dan "event:\\ndata: {}" menangkap
/// "data: {}" sebagai nama event), lalu `(.+)` sampai line
/// terminator berikutnya. Bila sisa sesudah `field:` seluruhnya
/// whitespace, backtrack regex menyisakan satu karakter
/// whitespace non-terminator terakhir sebagai capture ("data:  "
/// menangkap " "). Mengembalikan capture mentah (pemanggil
/// men-trim, seperti aslinya).
pub fn match_block_field(block: &str, field: &str) -> Option<String> {
    let prefix = format!("{field}:");
    let chars: Vec<char> = block.chars().collect();
    let is_terminator = |c: char| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}');
    // Posisi awal baris menurut ^ multiline.
    let mut starts = vec![0usize];
    for (index, c) in chars.iter().enumerate() {
        if is_terminator(*c) {
            starts.push(index + 1);
        }
    }
    for start in starts {
        let rest: String = chars[start..].iter().collect();
        let Some(after_colon) = rest.strip_prefix(&prefix) else {
            continue;
        };
        let suffix: Vec<char> = after_colon.chars().collect();
        // \s* serakah: konsumsi semua whitespace awal; capture
        // mulai di karakter non-whitespace pertama (pasti bukan
        // terminator) dan berjalan sampai terminator/EOF.
        let first_non_ws = suffix.iter().position(|c| !is_js_whitespace(*c));
        if let Some(first) = first_non_ws {
            let capture: String = suffix[first..]
                .iter()
                .take_while(|c| !is_terminator(**c))
                .collect();
            if !capture.is_empty() {
                return Some(capture);
            }
            continue;
        }
        // Seluruhnya whitespace: backtrack menyisakan capture satu
        // whitespace non-terminator yang diikuti terminator/EOF,
        // yang paling kanan (\s* sebesar mungkin).
        for index in (0..suffix.len()).rev() {
            if !is_terminator(suffix[index])
                && (index + 1 == suffix.len() || is_terminator(suffix[index + 1]))
            {
                return Some(suffix[index].to_string());
            }
        }
    }
    None
}

/// Hasil parse satu blok mode regex streamToJsonConverter:
/// butuh event DAN data, `[DONE]` dan JSON rusak ditolak.
#[derive(Debug, Clone, PartialEq)]
pub struct BlockEvent {
    pub event: String,
    pub data: Json,
}

pub fn block_event_to_json(block: &BlockEvent) -> Json {
    Json::obj(vec![
        ("event".to_owned(), Json::Str(block.event.clone())),
        ("data".to_owned(), block.data.clone()),
    ])
}

/// `processSSEMessage` bagian parsingnya: blok kosong, tanpa
/// event/data, data `[DONE]`, atau JSON rusak -> None. Hanya
/// baris data PERTAMA yang dibaca (regex, bukan multi-line).
pub fn parse_block_event_data(block: &str) -> Option<BlockEvent> {
    if js_trim(block).is_empty() {
        return None;
    }
    let event = js_trim(&match_block_field(block, "event")?).to_owned();
    let data_text = js_trim(&match_block_field(block, "data")?).to_owned();
    if data_text == "[DONE]" {
        return None;
    }
    let data = parse_json(&data_text)?;
    Some(BlockEvent { event, data })
}

/// Mode responsesTransformer: hanya regex data pertama; `[DONE]`
/// dan JSON rusak -> None.
pub fn parse_block_data_only(block: &str) -> Option<Json> {
    if js_trim(block).is_empty() {
        return None;
    }
    let data_text = js_trim(&match_block_field(block, "data")?).to_owned();
    if data_text == "[DONE]" {
        return None;
    }
    parse_json(&data_text)
}

/// Hasil parse blok codex-image.
#[derive(Debug, Clone, PartialEq)]
pub struct CodexImageBlock {
    pub event: Option<String>,
    /// Payload data multi-line di-concat TANPA pemisah sesudah
    /// tiap baris di-trim (bug-compat codex image: JSON yang
    /// terbelah di tengah string akan menyambung langsung).
    pub data_text: String,
}

pub fn codex_image_block_to_json(block: &CodexImageBlock) -> Json {
    Json::obj(vec![
        (
            "event".to_owned(),
            block.event.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("dataText".to_owned(), Json::Str(block.data_text.clone())),
    ])
}

/// Blok codex image: baris `event:` terakhir menang, baris
/// `data:` di-concat trim-nya tanpa pemisah, baris lain diabaikan.
pub fn parse_codex_image_block(block: &str) -> CodexImageBlock {
    let mut event = None;
    let mut data_text = String::new();
    for line in block.split('\n') {
        if line.starts_with("event:") {
            event = Some(event_payload_trim(line));
        } else if line.starts_with("data:") {
            data_text.push_str(&data_payload_trim(line));
        }
    }
    CodexImageBlock { event, data_text }
}

/// State perplexity-web: buffer + baris data terkumpul.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PerplexityState {
    pub buffer: String,
    pub data_lines: Vec<String>,
    pub ended: bool,
}

pub fn create_perplexity_state() -> PerplexityState {
    PerplexityState::default()
}

/// Hasil flush perplexity: payload gabungan ter-trim kosong atau
/// `[DONE]` berarti selesai; JSON rusak diabaikan (null).
#[derive(Debug, Clone, PartialEq)]
pub enum PerplexityFlush {
    Done,
    Json(Json),
    Ignored,
}

fn perplexity_flush(data_lines: &[String]) -> PerplexityFlush {
    let payload = data_lines.join("\n");
    let trimmed = js_trim(&payload);
    if trimmed.is_empty() || trimmed == "[DONE]" {
        return PerplexityFlush::Done;
    }
    match parse_json(trimmed) {
        Some(value) => PerplexityFlush::Json(value),
        None => PerplexityFlush::Ignored,
    }
}

pub fn perplexity_state_to_json(state: &PerplexityState) -> Json {
    Json::obj(vec![
        ("buffer".to_owned(), Json::Str(state.buffer.clone())),
        (
            "dataLines".to_owned(),
            Json::Arr(state.data_lines.iter().cloned().map(Json::Str).collect()),
        ),
        ("ended".to_owned(), Json::Bool(state.ended)),
    ])
}

pub fn perplexity_state_from_json(value: &Json) -> PerplexityState {
    PerplexityState {
        buffer: value.get("buffer").and_then(Json::as_str).unwrap_or("").to_owned(),
        data_lines: value
            .get("dataLines")
            .and_then(Json::as_arr)
            .map(|items| {
                items.iter().filter_map(|item| item.as_str().map(str::to_owned)).collect()
            })
            .unwrap_or_default(),
        ended: matches!(value.get("ended"), Some(Json::Bool(true))),
    }
}

/// Umpankan chunk perplexity: baris per `\n` (satu `\r` ekor
/// dibuang), baris kosong men-flush data terkumpul (digabung
/// `\n`, payload tiap baris `slice(5).trimStart()`), baris
/// `event: end_of_stream` persis mengakhiri stream. Sesudah
/// `ended`, chunk berikutnya tidak menghasilkan apa-apa.
/// Mengembalikan nilai JSON yang ter-yield + flag selesai.
pub fn feed_perplexity_chunk(
    state: &PerplexityState,
    chunk: &str,
) -> (PerplexityState, Vec<Json>, bool) {
    let mut state = state.clone();
    if state.ended {
        return (state, Vec::new(), true);
    }
    state.buffer.push_str(chunk);
    let (lines, rest) = split_complete_lines(&state.buffer);
    state.buffer = rest;
    let mut yielded = Vec::new();
    for raw_line in lines {
        let line = raw_line.strip_suffix('\r').unwrap_or(&raw_line);
        if line.is_empty() {
            let flushed = perplexity_flush(&state.data_lines);
            state.data_lines.clear();
            match flushed {
                PerplexityFlush::Done => {
                    state.ended = true;
                    return (state, yielded, true);
                }
                PerplexityFlush::Json(value) => yielded.push(value),
                PerplexityFlush::Ignored => {}
            }
            continue;
        }
        if line.starts_with("data:") {
            state.data_lines.push(js_trim_start(&slice_utf16(line, 5)).to_owned());
        }
        if line == "event: end_of_stream" {
            state.ended = true;
            return (state, yielded, true);
        }
    }
    (state, yielded, false)
}

/// Flush EOF perplexity: sisa buffer yang ter-trim diawali
/// `data:` ikut terkumpul, lalu flush terakhir (hasil Done di
/// sini berarti tidak ada yield tambahan).
pub fn flush_perplexity(state: &PerplexityState) -> (PerplexityState, Vec<Json>) {
    let mut state = state.clone();
    if state.ended {
        return (state, Vec::new());
    }
    let tail = js_trim(&state.buffer).to_owned();
    state.buffer.clear();
    if tail.starts_with("data:") {
        state.data_lines.push(js_trim_start(&slice_utf16(&tail, 5)).to_owned());
    }
    let flushed = perplexity_flush(&state.data_lines);
    state.data_lines.clear();
    state.ended = true;
    match flushed {
        PerplexityFlush::Json(value) => (state, vec![value]),
        _ => (state, Vec::new()),
    }
}

// ─── formatSSE & cleanUsagePayload (streamHelpers.js) ────────────────────

/// `cleanUsagePayload`: buang `usage: null`, buang
/// `usage.perf_metrics: null`, rekursif ke `response`. Nilai
/// bukan objek (termasuk array) diteruskan apa adanya. Urutan
/// kunci dipertahankan; penghapusan memakai semantik destruktur
/// JS (kunci hilang, sisanya urutan semula).
pub fn clean_usage_payload(payload: &Json) -> Json {
    if !payload.is_object() {
        return payload.clone();
    }
    let mut cleaned = payload.clone();
    if cleaned.has("usage") {
        match cleaned.get("usage") {
            Some(Json::Null) => {
                cleaned.remove("usage");
            }
            Some(usage) if usage.is_object() && matches!(usage.get("perf_metrics"), Some(Json::Null)) => {
                let mut usage = usage.clone();
                usage.remove("perf_metrics");
                cleaned.set("usage", usage);
            }
            _ => {}
        }
    }
    if let Some(response) = cleaned.get("response") {
        if response.is_object() {
            let cleaned_response = clean_usage_payload(response);
            if &cleaned_response != response {
                cleaned.set("response", cleaned_response);
            }
        }
    }
    cleaned
}

/// `formatSSE(data, sourceFormat)` atas nilai JSON (`None` =
/// null/undefined):
/// - null/undefined -> `data: null`
/// - `data.done` truthy -> `[DONE]`
/// - `data.event && data.data` truthy -> frame event Responses
///   dengan data yang sudah di-clean usage-nya
/// - format claude + `data.type` truthy -> frame event Claude
/// - selain itu frame data biasa sesudah clean usage
pub fn format_sse(data: Option<&Json>, source_format: Option<&str>) -> String {
    let Some(data) = data else {
        return "data: null\n\n".to_owned();
    };
    if matches!(data, Json::Null) {
        return "data: null\n\n".to_owned();
    }
    if data.get("done").is_some_and(Json::truthy) {
        return SSE_DONE.to_owned();
    }
    let event = data.get("event");
    let inner = data.get("data");
    if event.is_some_and(Json::truthy) && inner.is_some_and(Json::truthy) {
        let cleaned = clean_usage_payload(inner.expect("dicek truthy di atas"));
        return format!(
            "event: {}\ndata: {}\n\n",
            event.expect("dicek truthy di atas").to_js_string(),
            stringify_json(&cleaned)
        );
    }
    let cleaned = clean_usage_payload(data);
    if source_format == Some("claude") {
        if let Some(kind) = cleaned.get("type").filter(|kind| kind.truthy()) {
            return format!(
                "event: {}\ndata: {}\n\n",
                kind.to_js_string(),
                stringify_json(&cleaned)
            );
        }
    }
    format!("data: {}\n\n", stringify_json(&cleaned))
}

// ─── Frame error stream (error.js + streamHelpers.js) ────────────────────

/// `ERROR_TYPES` errorConfig.js: status -> (type, code).
pub fn error_type_for_status(status_code: f64) -> (&'static str, &'static str) {
    // Kunci objek JS adalah String(statusCode); status non-bulat
    // tidak pernah cocok dan jatuh ke cabang >= 500 / lainnya.
    match status_code {
        400.0 => ("invalid_request_error", "bad_request"),
        401.0 => ("authentication_error", "invalid_api_key"),
        402.0 => ("billing_error", "payment_required"),
        403.0 => ("permission_error", "insufficient_quota"),
        404.0 => ("invalid_request_error", "model_not_found"),
        406.0 => ("invalid_request_error", "model_not_supported"),
        429.0 => ("rate_limit_error", "rate_limit_exceeded"),
        500.0 => ("server_error", "internal_server_error"),
        502.0 => ("server_error", "bad_gateway"),
        503.0 => ("server_error", "service_unavailable"),
        504.0 => ("server_error", "gateway_timeout"),
        _ if status_code >= 500.0 => ("server_error", "internal_server_error"),
        _ => ("invalid_request_error", ""),
    }
}

/// `DEFAULT_ERROR_MESSAGES` errorConfig.js.
pub fn default_error_message(status_code: f64) -> Option<&'static str> {
    match status_code {
        400.0 => Some("Bad request"),
        401.0 => Some("Invalid API key provided"),
        402.0 => Some("Payment required"),
        403.0 => Some("You exceeded your current quota"),
        404.0 => Some("Model not found"),
        406.0 => Some("Model not supported"),
        429.0 => Some("Rate limit exceeded"),
        500.0 => Some("Internal server error"),
        502.0 => Some("Bad gateway - upstream provider error"),
        503.0 => Some("Service temporarily unavailable"),
        504.0 => Some("Gateway timeout"),
        _ => None,
    }
}

/// `buildErrorBody(statusCode, message, errorCode)`: message
/// kosong/null jatuh ke pesan default status, lalu "An error
/// occurred"; kode terstruktur upstream diteruskan apa adanya.
pub fn build_error_body(
    status_code: f64,
    message: Option<&str>,
    error_code: Option<&str>,
) -> Json {
    let (kind, default_code) = error_type_for_status(status_code);
    let code = match error_code {
        Some(code) if !code.is_empty() => code,
        _ => default_code,
    };
    let message = match message {
        Some(message) if !message.is_empty() => message.to_owned(),
        _ => default_error_message(status_code)
            .unwrap_or("An error occurred")
            .to_owned(),
    };
    Json::obj(vec![(
        "error".to_owned(),
        Json::obj(vec![
            ("message".to_owned(), Json::Str(message)),
            ("type".to_owned(), Json::str(kind)),
            ("code".to_owned(), Json::str(code)),
        ]),
    )])
}

/// `buildStreamErrorBytes` sebagai teks: klien Claude menerima
/// `event: error` tanpa [DONE]; format lain frame error lalu
/// [DONE] (klien OpenAI memeriksa kunci error sebelum [DONE]).
pub fn build_stream_error_frame(
    status_code: f64,
    message: Option<&str>,
    client_format: Option<&str>,
    error_code: Option<&str>,
) -> String {
    let body = build_error_body(status_code, message, error_code);
    let error = body.get("error").cloned().unwrap_or(Json::Null);
    if client_format == Some("claude") {
        let frame = Json::obj(vec![
            ("type".to_owned(), Json::str("error")),
            ("error".to_owned(), error),
        ]);
        format_sse(Some(&frame), Some("claude"))
    } else {
        let frame = Json::obj(vec![("error".to_owned(), error)]);
        format!("{}{}", format_sse(Some(&frame), client_format), SSE_DONE)
    }
}

// ─── Responses API framing (responsesStreamHelpers.js) ───────────────────

/// Event terminal Responses API.
pub const OPENAI_RESPONSES_TERMINAL_EVENTS: [&str; 4] =
    ["response.completed", "response.done", "response.failed", "error"];

/// `getOpenAIResponsesEventName`: nama dari baris `event:` menang;
/// kosong/null jatuh ke `chunk.type` string; selain itu None.
pub fn responses_event_name(event_name: Option<&str>, chunk: &Json) -> Option<String> {
    if let Some(name) = event_name {
        if !name.is_empty() {
            return Some(name.to_owned());
        }
    }
    chunk.get("type").and_then(Json::as_str).map(str::to_owned)
}

/// `isOpenAIResponsesTerminalEvent`: tipe terminal, atau
/// `chunk.response.status` completed/failed.
pub fn is_responses_terminal_event(event_name: Option<&str>, chunk: &Json) -> bool {
    if let Some(kind) = responses_event_name(event_name, chunk) {
        if OPENAI_RESPONSES_TERMINAL_EVENTS.contains(&kind.as_str()) {
            return true;
        }
    }
    matches!(
        chunk.get("response").and_then(|response| response.get("status")).and_then(Json::as_str),
        Some("completed" | "failed")
    )
}

/// `formatIncompleteOpenAIResponsesStreamFailure` dengan
/// `Date.now()` sebagai parameter: frame response.failed
/// sintetis untuk stream yang tutup tanpa event terminal.
pub fn format_incomplete_responses_failure(now_ms: f64) -> String {
    let frame = Json::obj(vec![
        ("event".to_owned(), Json::str("response.failed")),
        (
            "data".to_owned(),
            Json::obj(vec![
                ("type".to_owned(), Json::str("response.failed")),
                (
                    "response".to_owned(),
                    Json::obj(vec![
                        (
                            "id".to_owned(),
                            Json::Str(format!("resp_{}", number_to_string(now_ms))),
                        ),
                        ("status".to_owned(), Json::str("failed")),
                        (
                            "error".to_owned(),
                            Json::obj(vec![
                                ("type".to_owned(), Json::str("stream_error")),
                                ("code".to_owned(), Json::str("stream_disconnected")),
                                (
                                    "message".to_owned(),
                                    Json::str("stream closed before response.completed"),
                                ),
                            ]),
                        ),
                    ]),
                ),
            ]),
        ),
    ]);
    format_sse(Some(&frame), Some("openai-responses"))
}

/// `buildAbortedResponsesTerminalBytes` sebagai teks:
/// response.failed sintetis + [DONE].
pub fn build_aborted_responses_terminal_frame(now_ms: f64) -> String {
    format!("{}{}", format_incomplete_responses_failure(now_ms), SSE_DONE)
}

// ─── Inspeksi chunk (streamHelpers.js) ───────────────────────────────────

/// `hasValuableContent(chunk, format)` dikoersi boolean (aslinya
/// mengembalikan nilai truthy/falsy campuran dari rantai `||`):
/// - openai: delta choices[0] punya content/reasoning_content
///   non-kosong, tool_calls, finish_reason, atau role. Tanpa
///   delta, jatuh ke true (cabang format lain di aslinya).
/// - claude: content_block_delta tanpa text/thinking/partial_json
///   adalah satu-satunya yang dibuang.
/// - format lain: semua chunk dipertahankan.
pub fn has_valuable_content(chunk: &Json, format: Option<&str>) -> bool {
    if format == Some("openai") {
        let choice = chunk.get("choices").and_then(|choices| choices.at(0));
        if let Some(delta) = choice.and_then(|choice| choice.get("delta")) {
            if delta.truthy() {
                let non_empty = |key: &str| {
                    delta.get(key).is_some_and(|value| {
                        value.truthy()
                            && value.as_str().is_none_or(|text| !text.is_empty())
                    })
                };
                let tool_calls = delta
                    .get("tool_calls")
                    .is_some_and(|calls| {
                        calls.truthy()
                            && calls.length_prop().is_some_and(|len| len > 0.0)
                    });
                return non_empty("content")
                    || non_empty("reasoning_content")
                    || tool_calls
                    || choice
                        .and_then(|choice| choice.get("finish_reason"))
                        .is_some_and(Json::truthy)
                    || delta.get("role").is_some_and(Json::truthy);
            }
        }
        return true;
    }
    if format == Some("claude") {
        let is_delta =
            chunk.get("type").and_then(Json::as_str) == Some("content_block_delta");
        let delta = chunk.get("delta");
        let has = |key: &str| {
            delta
                .and_then(|delta| delta.get(key))
                .is_some_and(|value| {
                    value.truthy() && value.as_str().is_none_or(|text| !text.is_empty())
                })
        };
        if is_delta && !has("text") && !has("thinking") && !has("partial_json") {
            return false;
        }
        return true;
    }
    true
}

/// `fixInvalidId(parsed)` dengan `Date.now()` sebagai parameter:
/// id truthy yang "chat"/"completion"/panjang < 8 (length string
/// unit UTF-16 atau array) diganti `chatcmpl-<requestId|traceId|
/// now36>`. Mengembalikan (chunk baru, berubah).
pub fn fix_invalid_id(chunk: &Json, now_ms: f64) -> (Json, bool) {
    let mut chunk = chunk.clone();
    let Some(id) = chunk.get("id").cloned() else {
        return (chunk, false);
    };
    if !id.truthy() {
        return (chunk, false);
    }
    let invalid = id.as_str() == Some("chat")
        || id.as_str() == Some("completion")
        || id.length_prop().is_some_and(|len| len < 8.0);
    if !invalid {
        return (chunk, false);
    }
    let extend = chunk.get("extend_fields");
    let fallback = extend
        .and_then(|fields| fields.get("requestId"))
        .filter(|value| value.truthy())
        .or_else(|| {
            extend
                .and_then(|fields| fields.get("traceId"))
                .filter(|value| value.truthy())
        })
        .map(Json::to_js_string)
        .unwrap_or_else(|| number_to_string36(now_ms));
    chunk.set("id", Json::Str(format!("chatcmpl-{fallback}")));
    (chunk, true)
}

/// `fallbackToolCallId(index)` dengan Date.now() sebagai parameter.
pub fn fallback_tool_call_id(index: Option<&Json>, now_ms: f64) -> String {
    match index {
        None => format!("call_{}", number_to_string(now_ms)),
        Some(index) => format!(
            "call_{}_{}",
            index.to_js_string(),
            number_to_string(now_ms)
        ),
    }
}

/// State id tool-call yang sudah terlihat: peta String(index) ->
/// id. Aslinya Map dengan kunci index apa adanya; representasi
/// objek ini menyamakan index 1 dan "1" (index tool-call di
/// praktiknya selalu angka) — dicatat sebagai batas representasi,
/// sama seperti state JSON lain di modul ini.
pub type SeenToolCallIds = Vec<(String, String)>;

pub fn seen_tool_call_ids_to_json(seen: &SeenToolCallIds) -> Json {
    Json::Obj(
        seen.iter()
            .map(|(index, id)| (index.clone(), Json::Str(id.clone())))
            .collect(),
    )
}

pub fn seen_tool_call_ids_from_json(value: &Json) -> SeenToolCallIds {
    match value {
        Json::Obj(pairs) => pairs
            .iter()
            .filter_map(|(index, id)| {
                id.as_str().map(|id| (index.clone(), id.to_owned()))
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// `ensureStreamToolCallIds(chunk, seenIds)` murni: fragmen
/// tool_call tanpa id string non-kosong memakai id yang sudah
/// terlihat untuk index-nya, atau id fallback baru yang kemudian
/// diingat. Mengembalikan (chunk baru, state baru, berubah).
pub fn ensure_stream_tool_call_ids(
    chunk: &Json,
    seen: &SeenToolCallIds,
    now_ms: f64,
) -> (Json, SeenToolCallIds, bool) {
    let mut chunk = chunk.clone();
    let mut seen = seen.clone();
    let mut changed = false;
    let Some(choices) = chunk.get_mut("choices") else {
        return (chunk, seen, false);
    };
    let Json::Arr(choices) = choices else {
        return (chunk, seen, false);
    };
    if choices.is_empty() {
        return (chunk, seen, false);
    }
    for choice in choices.iter_mut() {
        let Some(delta) = choice.get_mut("delta") else {
            continue;
        };
        let Some(calls) = delta.get_mut("tool_calls") else {
            continue;
        };
        let Json::Arr(calls) = calls else {
            continue;
        };
        for call in calls.iter_mut() {
            if !call.is_object() {
                continue;
            }
            let index = call.get("index").cloned();
            let index_key = index.as_ref().map(Json::to_js_string);
            if let Some(id) = call.get("id").and_then(Json::as_str) {
                if !id.is_empty() {
                    if let Some(key) = index_key {
                        match seen.iter_mut().find(|(seen_key, _)| *seen_key == key) {
                            Some((_, slot)) => *slot = id.to_owned(),
                            None => seen.push((key, id.to_owned())),
                        }
                    }
                    continue;
                }
            }
            let known = index_key.as_ref().and_then(|key| {
                seen.iter()
                    .find(|(seen_key, _)| seen_key == key)
                    .map(|(_, id)| id.clone())
            });
            let id = known.unwrap_or_else(|| fallback_tool_call_id(index.as_ref(), now_ms));
            call.set("id", Json::Str(id.clone()));
            if let Some(key) = index_key {
                match seen.iter_mut().find(|(seen_key, _)| *seen_key == key) {
                    Some((_, slot)) => *slot = id,
                    None => seen.push((key, id)),
                }
            }
            changed = true;
        }
    }
    (chunk, seen, changed)
}

// ─── Reasoning alias (translator/concerns/reasoning.js) ──────────────────

/// `extractTextContent(content)` gemini.js: string apa adanya,
/// array hanya part type "text" digabung, selain itu "".
pub fn extract_text_content(content: &Json) -> String {
    match content {
        Json::Str(text) => text.clone(),
        Json::Arr(parts) => parts
            .iter()
            .filter(|part| part.get("type").and_then(Json::as_str) == Some("text"))
            .map(|part| match part.get("text") {
                // join() JS: null/undefined jadi kosong.
                None | Some(Json::Null) => String::new(),
                Some(text) => text.to_js_string(),
            })
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

/// `extractReasoningText(delta)`: reasoning_content, lalu
/// reasoning, lalu reasoning_details[] ({text|content} atau
/// string), lalu part content type "thinking" (Mistral).
pub fn extract_reasoning_text(delta: &Json) -> String {
    if !delta.is_object() {
        return String::new();
    }
    if let Some(text) = delta.get("reasoning_content").and_then(Json::as_str) {
        if !text.is_empty() {
            return text.to_owned();
        }
    }
    if let Some(text) = delta.get("reasoning").and_then(Json::as_str) {
        if !text.is_empty() {
            return text.to_owned();
        }
    }
    if let Some(details) = delta.get("reasoning_details").and_then(Json::as_arr) {
        return details
            .iter()
            .map(|detail| match detail {
                Json::Str(text) => text.clone(),
                other => other
                    .get("text")
                    .filter(|value| value.truthy())
                    .or_else(|| other.get("content").filter(|value| value.truthy()))
                    .map(Json::to_js_string)
                    .unwrap_or_default(),
            })
            .collect::<Vec<_>>()
            .join("");
    }
    if let Some(parts) = delta.get("content").and_then(Json::as_arr) {
        return parts
            .iter()
            .filter(|part| part.get("type").and_then(Json::as_str) == Some("thinking"))
            .map(|part| {
                part.get("thinking")
                    .map(extract_text_content)
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>()
            .join("");
    }
    String::new()
}

/// `liftReasoningAliases(delta)`: tambah reasoning_content dari
/// alias bila belum ada string non-kosong; delta bukan objek atau
/// tanpa teks reasoning diteruskan apa adanya. Mengembalikan
/// (delta baru, berubah) — aslinya membandingkan referensi.
pub fn lift_reasoning_aliases(delta: &Json) -> (Json, bool) {
    if !delta.is_object() {
        return (delta.clone(), false);
    }
    if let Some(text) = delta.get("reasoning_content").and_then(Json::as_str) {
        if !text.is_empty() {
            return (delta.clone(), false);
        }
    }
    let text = extract_reasoning_text(delta);
    if text.is_empty() {
        return (delta.clone(), false);
    }
    let mut lifted = delta.clone();
    lifted.set("reasoning_content", Json::Str(text));
    (lifted, true)
}

// ─── Deteksi stream kosong (services/emptyFailover.js) ───────────────────

/// `deltaHasClientContent(delta)`: content string/array
/// non-kosong, tool_calls non-kosong, atau output_text.
/// reasoning dan role sengaja tidak dihitung.
pub fn delta_has_client_content(delta: &Json) -> bool {
    if !delta.is_object() {
        return false;
    }
    match delta.get("content") {
        Some(Json::Str(text)) if !text.is_empty() => return true,
        Some(Json::Arr(parts)) if !parts.is_empty() => return true,
        _ => {}
    }
    if let Some(calls) = delta.get("tool_calls").and_then(Json::as_arr) {
        if !calls.is_empty() {
            return true;
        }
    }
    matches!(delta.get("output_text"), Some(Json::Str(text)) if !text.is_empty())
}

/// Pemetaan stop_reason Claude -> finish OpenAI
/// (`toOpenAIFinish(reason, "claude")`): refusal jadi
/// content_filter, tak dikenal jadi stop.
pub fn claude_stop_to_openai_finish(reason: &str) -> &'static str {
    match reason {
        "end_turn" | "stop_sequence" => "stop",
        "max_tokens" => "length",
        "tool_use" => "tool_calls",
        "refusal" => "content_filter",
        _ => "stop",
    }
}

/// Hasil inspeksi satu baris SSE format klien.
#[derive(Debug, Clone, PartialEq)]
pub struct SseLineInspection {
    pub content: bool,
    pub finish_reason: Option<String>,
}

pub fn sse_line_inspection_to_json(inspection: &SseLineInspection) -> Json {
    Json::obj(vec![
        ("content".to_owned(), Json::Bool(inspection.content)),
        (
            "finishReason".to_owned(),
            inspection
                .finish_reason
                .clone()
                .map(Json::Str)
                .unwrap_or(Json::Null),
        ),
    ])
}

fn inspect_claude_event(obj: &Json) -> SseLineInspection {
    let mut content = false;
    let mut finish_reason = None;
    match obj.get("type").and_then(Json::as_str) {
        Some("content_block_delta") => {
            let delta = obj.get("delta");
            let delta_type =
                delta.and_then(|delta| delta.get("type")).and_then(Json::as_str);
            if delta_type == Some("text_delta")
                && matches!(delta.and_then(|d| d.get("text")), Some(Json::Str(t)) if !t.is_empty())
            {
                content = true;
            }
            if delta_type == Some("input_json_delta")
                && matches!(delta.and_then(|d| d.get("partial_json")), Some(Json::Str(t)) if !t.is_empty())
            {
                content = true;
            }
        }
        Some("content_block_start") => {
            let block = obj.get("content_block");
            match block.and_then(|block| block.get("type")).and_then(Json::as_str) {
                Some("tool_use") => content = true,
                Some("text")
                    if matches!(block.and_then(|b| b.get("text")), Some(Json::Str(t)) if !t.is_empty()) =>
                {
                    content = true;
                }
                _ => {}
            }
        }
        Some("message_delta") => {
            if let Some(stop) = obj
                .get("delta")
                .and_then(|delta| delta.get("stop_reason"))
                .filter(|value| value.truthy())
            {
                finish_reason =
                    Some(claude_stop_to_openai_finish(&stop.to_js_string()).to_owned());
            }
        }
        _ => {}
    }
    SseLineInspection { content, finish_reason }
}

fn inspect_responses_event(obj: &Json) -> SseLineInspection {
    let mut content = false;
    let mut finish_reason = None;
    match obj.get("type").and_then(Json::as_str) {
        Some(
            "response.output_text.delta"
            | "response.function_call_arguments.delta"
            | "response.custom_tool_call_input.delta",
        ) => {
            content =
                matches!(obj.get("delta"), Some(Json::Str(text)) if !text.is_empty());
        }
        Some("response.output_text.done") => {
            content =
                matches!(obj.get("text"), Some(Json::Str(text)) if !text.is_empty());
        }
        Some("response.output_item.added" | "response.output_item.done") => {
            content = matches!(
                obj.get("item")
                    .and_then(|item| item.get("type"))
                    .and_then(Json::as_str),
                Some("function_call" | "custom_tool_call")
            );
        }
        Some("response.completed") => finish_reason = Some("stop".to_owned()),
        Some("response.incomplete") => {
            let reason = obj
                .get("response")
                .and_then(|response| response.get("incomplete_details"))
                .and_then(|details| details.get("reason"))
                .and_then(Json::as_str);
            finish_reason = Some(
                match reason {
                    Some("content_filter") => "content_filter",
                    Some("max_output_tokens") => "length",
                    _ => "incomplete",
                }
                .to_owned(),
            );
        }
        Some("response.failed") => finish_reason = Some("failed".to_owned()),
        _ => {}
    }
    SseLineInspection { content, finish_reason }
}

/// `inspectSSELine(line)`: parse dengan parseSSELine atas
/// `line.trimStart()`; bukan data/[DONE] tidak membawa apa-apa.
/// Objek bertipe string tanpa choices array dibaca sebagai event
/// Responses (`response.*`) atau Claude; selain itu choices
/// OpenAI (delta atau message).
pub fn inspect_sse_line(line: &str) -> SseLineInspection {
    let empty = SseLineInspection { content: false, finish_reason: None };
    let parsed = parse_sse_line(js_trim_start(line), None);
    let ParsedSseLine::Json(obj) = parsed else {
        return empty;
    };
    // parsed.done di aslinya: objek JSON {done:true} dari upstream
    // juga tertangkap cek ini, bukan hanya sentinel.
    if obj.get("done").is_some_and(Json::truthy) {
        return empty;
    }
    if let Some(kind) = obj.get("type").and_then(Json::as_str) {
        if !matches!(obj.get("choices"), Some(Json::Arr(_))) {
            return if kind.starts_with("response.") {
                inspect_responses_event(&obj)
            } else {
                inspect_claude_event(&obj)
            };
        }
    }
    let mut content = false;
    let mut finish_reason = None;
    if let Some(choices) = obj.get("choices").and_then(Json::as_arr) {
        for choice in choices {
            let delta = choice
                .get("delta")
                .filter(|value| value.truthy())
                .or_else(|| choice.get("message").filter(|value| value.truthy()));
            if let Some(delta) = delta {
                if delta_has_client_content(delta) {
                    content = true;
                }
            }
            if let Some(finish) =
                choice.get("finish_reason").filter(|value| value.truthy())
            {
                finish_reason = Some(finish.to_js_string());
            }
        }
    }
    SseLineInspection { content, finish_reason }
}

/// State pemindaian buffer untuk deteksi kosong.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ScanSseState {
    pub saw_content: bool,
    pub finish_reason: Option<String>,
    pub pending: String,
}

pub fn scan_sse_state_to_json(state: &ScanSseState) -> Json {
    Json::obj(vec![
        ("sawContent".to_owned(), Json::Bool(state.saw_content)),
        (
            "finishReason".to_owned(),
            state.finish_reason.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("pending".to_owned(), Json::Str(state.pending.clone())),
    ])
}

pub fn scan_sse_state_from_json(value: &Json) -> ScanSseState {
    ScanSseState {
        saw_content: matches!(value.get("sawContent"), Some(Json::Bool(true))),
        finish_reason: value
            .get("finishReason")
            .and_then(Json::as_str)
            .map(str::to_owned),
        pending: value.get("pending").and_then(Json::as_str).unwrap_or("").to_owned(),
    }
}

/// `scanSSEBuffer(text, state)`: hanya baris lengkap yang
/// diinspeksi; fragmen ekor kembali sebagai `pending` untuk
/// di-prepend chunk berikutnya. sawContent mengunci true,
/// finishReason terakhir menang.
pub fn scan_sse_buffer(text: &str, state: &ScanSseState) -> ScanSseState {
    let mut state = state.clone();
    let (lines, pending) = split_complete_lines(text);
    state.pending = pending;
    for line in &lines {
        let info = inspect_sse_line(line);
        if info.content {
            state.saw_content = true;
        }
        if info.finish_reason.is_some() {
            state.finish_reason = info.finish_reason;
        }
    }
    state
}

/// `isNoRetryFinish(finishReason)`: hanya content_filter (case
/// dilipat) yang legit kosong dan tidak boleh di-retry.
pub fn is_no_retry_finish(finish_reason: Option<&str>) -> bool {
    match finish_reason {
        None => false,
        Some(reason) => reason.to_lowercase() == "content_filter",
    }
}

// ─── Qoder (shared/qoder/sse.js) ─────────────────────────────────────────

/// `num(v)` qoder: Number(v) bila finite, selain itu None.
/// `None` masukan = undefined (Number(undefined) NaN).
fn qoder_num(value: Option<&Json>) -> Option<f64> {
    let number = value?.to_js_number();
    if number.is_finite() {
        Some(number)
    } else {
        None
    }
}

/// `a ?? b` atas field JSON: undefined dan null sama-sama jatuh
/// ke kanan. Mengembalikan nilai terpilih (bisa null bila kanan
/// null — Number(null) = 0 di num(), tepi yang dipertahankan).
fn nullish<'a>(first: Option<&'a Json>, second: Option<&'a Json>) -> Option<&'a Json> {
    match first {
        Some(value) if !matches!(value, Json::Null) => Some(value),
        _ => second,
    }
}

/// `canonicalizeQoderUsage(usage)`: normalisasi usage Qoder/
/// OpenAI ke prompt/completion/total + cached/cache-creation/
/// reasoning. None bila bukan objek atau kedua sisi token tak
/// terbaca angka.
pub fn canonicalize_qoder_usage(usage: &Json) -> Option<Json> {
    if !usage.is_object() {
        return None;
    }
    let prompt = qoder_num(nullish(usage.get("prompt_tokens"), usage.get("input_tokens")));
    let completion =
        qoder_num(nullish(usage.get("completion_tokens"), usage.get("output_tokens")));
    if prompt.is_none() && completion.is_none() {
        return None;
    }
    // typeof [] === "object" di JS dan spread array jadi objek
    // berkunci indeks; tiru itu, bukan hanya objek murni.
    let mut details = match usage.get("prompt_tokens_details") {
        Some(details) if details.is_object() => details.clone(),
        Some(Json::Arr(items)) => Json::Obj(
            items
                .iter()
                .enumerate()
                .map(|(index, item)| (index.to_string(), item.clone()))
                .collect(),
        ),
        _ => Json::obj(Vec::new()),
    };
    let cached = qoder_num(nullish(
        nullish(
            details.get("cached_tokens"),
            usage.get("cached_tokens"),
        ),
        nullish(
            usage.get("prompt_cache_hit_tokens"),
            usage.get("cache_read_input_tokens"),
        ),
    ));
    let cache_creation = qoder_num(nullish(
        details.get("cache_creation_tokens"),
        usage.get("cache_creation_input_tokens"),
    ));
    let prompt_tokens = prompt.unwrap_or(0.0);
    let completion_tokens = completion.unwrap_or(0.0);
    let total = qoder_num(usage.get("total_tokens"))
        .unwrap_or(prompt_tokens + completion_tokens);
    let mut out = Json::obj(vec![
        ("prompt_tokens".to_owned(), Json::Num(prompt_tokens)),
        ("completion_tokens".to_owned(), Json::Num(completion_tokens)),
        ("total_tokens".to_owned(), Json::Num(total)),
    ]);
    if let Some(cached) = cached {
        out.set("cached_tokens", Json::Num(cached));
        details.set("cached_tokens", Json::Num(cached));
    }
    if let Some(cache_creation) = cache_creation {
        details.set("cache_creation_tokens", Json::Num(cache_creation));
    }
    if let Json::Obj(pairs) = &details {
        if !pairs.is_empty() {
            out.set("prompt_tokens_details", details);
        }
    }
    if let Some(completion_details) = usage.get("completion_tokens_details") {
        if completion_details.is_object() || matches!(completion_details, Json::Arr(_)) {
            out.set("completion_tokens_details", completion_details.clone());
        }
    }
    let reasoning = qoder_num(nullish(
        usage.get("reasoning_tokens"),
        usage
            .get("completion_tokens_details")
            .and_then(|details| details.get("reasoning_tokens")),
    ));
    if let Some(reasoning) = reasoning {
        out.set("reasoning_tokens", Json::Num(reasoning));
    }
    Some(out)
}

/// `finishReasonOf(parsed)` qoder: choice.finish_reason, lalu
/// delta.finish_reason, lalu parsed.finish_reason.
pub fn qoder_finish_reason_of(parsed: &Json) -> Option<String> {
    let choice = parsed.get("choices").and_then(|choices| choices.at(0));
    let candidates = [
        choice.and_then(|choice| choice.get("finish_reason")),
        choice
            .and_then(|choice| choice.get("delta"))
            .and_then(|delta| delta.get("finish_reason")),
        parsed.get("finish_reason"),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|value| value.truthy())
        .map(Json::to_js_string)
}

/// `hasValuableDelta(parsed)` qoder: content/reasoning string
/// non-kosong, tool_calls, atau role pada delta choices[0].
pub fn qoder_has_valuable_delta(parsed: &Json) -> bool {
    let Some(delta) = parsed
        .get("choices")
        .and_then(|choices| choices.at(0))
        .and_then(|choice| choice.get("delta"))
    else {
        return false;
    };
    if !delta.is_object() {
        return false;
    }
    if matches!(delta.get("content"), Some(Json::Str(text)) if !text.is_empty()) {
        return true;
    }
    if matches!(delta.get("reasoning_content"), Some(Json::Str(text)) if !text.is_empty())
    {
        return true;
    }
    if let Some(calls) = delta.get("tool_calls").and_then(Json::as_arr) {
        if !calls.is_empty() {
            return true;
        }
    }
    delta.get("role").is_some_and(Json::truthy)
}

/// Klasifikasi `parseInner(inner)` qoder.
#[derive(Debug, Clone, PartialEq)]
pub enum QoderInner {
    /// null/"" — diabaikan.
    Empty,
    Done,
    /// Teks mentah bukan JSON (atau nilai non-string non-objek
    /// yang di-String()-kan).
    Raw(String),
    Parsed(Json),
}

/// `parseInner`: null/"" kosong, "[DONE]" selesai, objek
/// diteruskan, string dicoba JSON (gagal = raw), nilai lain
/// raw String(inner).
pub fn parse_qoder_inner(inner: Option<&Json>) -> QoderInner {
    match inner {
        None | Some(Json::Null) => QoderInner::Empty,
        Some(Json::Str(text)) if text.is_empty() => QoderInner::Empty,
        Some(Json::Str(text)) if text == "[DONE]" => QoderInner::Done,
        Some(Json::Str(text)) => match parse_json(text) {
            Some(value) => QoderInner::Parsed(value),
            None => QoderInner::Raw(text.clone()),
        },
        Some(value) if value.is_object() || matches!(value, Json::Arr(_)) => {
            QoderInner::Parsed(value.clone())
        }
        Some(value) => QoderInner::Raw(value.to_js_string()),
    }
}

/// State coalescer Qoder murni.
#[derive(Debug, Clone, PartialEq)]
pub struct QoderCoalescerState {
    pub model: String,
    pub pending_finish: Option<String>,
    pub pending_usage: Option<Json>,
    pub last_id: Option<String>,
    pub last_created: Option<f64>,
    pub last_model: Option<String>,
    pub done_emitted: bool,
    pub finish_already_forwarded: bool,
}

pub fn create_qoder_coalescer_state(model: &str) -> QoderCoalescerState {
    QoderCoalescerState {
        model: model.to_owned(),
        pending_finish: None,
        pending_usage: None,
        last_id: None,
        last_created: None,
        last_model: None,
        done_emitted: false,
        finish_already_forwarded: false,
    }
}

pub fn qoder_state_to_json(state: &QoderCoalescerState) -> Json {
    Json::obj(vec![
        ("model".to_owned(), Json::Str(state.model.clone())),
        (
            "pendingFinish".to_owned(),
            state.pending_finish.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        (
            "pendingUsage".to_owned(),
            state.pending_usage.clone().unwrap_or(Json::Null),
        ),
        (
            "lastId".to_owned(),
            state.last_id.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        (
            "lastCreated".to_owned(),
            state.last_created.map(Json::Num).unwrap_or(Json::Null),
        ),
        (
            "lastModel".to_owned(),
            state.last_model.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("doneEmitted".to_owned(), Json::Bool(state.done_emitted)),
        (
            "finishAlreadyForwarded".to_owned(),
            Json::Bool(state.finish_already_forwarded),
        ),
    ])
}

pub fn qoder_state_from_json(value: &Json) -> QoderCoalescerState {
    QoderCoalescerState {
        model: value.get("model").and_then(Json::as_str).unwrap_or("").to_owned(),
        pending_finish: value
            .get("pendingFinish")
            .and_then(Json::as_str)
            .map(str::to_owned),
        pending_usage: value
            .get("pendingUsage")
            .filter(|usage| usage.is_object())
            .cloned(),
        last_id: value.get("lastId").and_then(Json::as_str).map(str::to_owned),
        last_created: value.get("lastCreated").and_then(Json::as_num),
        last_model: value.get("lastModel").and_then(Json::as_str).map(str::to_owned),
        done_emitted: matches!(value.get("doneEmitted"), Some(Json::Bool(true))),
        finish_already_forwarded: matches!(
            value.get("finishAlreadyForwarded"),
            Some(Json::Bool(true))
        ),
    }
}

fn qoder_emit_json(obj: &Json) -> String {
    // emitJson: JSON.stringify lalu buang newline (stringify tidak
    // pernah menghasilkan newline mentah, tapi escape di dalam
    // string juga tidak — sanitasi ini no-op yang dipertahankan).
    format!("data: {}\n\n", strip_frame_newlines(&stringify_json(obj)))
}

fn qoder_emit_raw(text: &str) -> String {
    format!("data: {}\n\n", strip_frame_newlines(text))
}

fn qoder_emit_terminal(state: &mut QoderCoalescerState, now_ms: f64) -> Option<String> {
    if state.pending_finish.is_none() && state.pending_usage.is_none() {
        return None;
    }
    let id = state
        .last_id
        .clone()
        .unwrap_or_else(|| format!("qoder-{}", number_to_string(now_ms)));
    let created = state
        .last_created
        .filter(|created| *created != 0.0)
        .unwrap_or_else(|| (now_ms / 1000.0).floor());
    let model = state
        .last_model
        .clone()
        .filter(|model| !model.is_empty())
        .unwrap_or_else(|| state.model.clone());
    let mut terminal = Json::obj(vec![
        ("id".to_owned(), Json::Str(id)),
        ("object".to_owned(), Json::str("chat.completion.chunk")),
        ("created".to_owned(), Json::Num(created)),
        ("model".to_owned(), Json::Str(model)),
        (
            "choices".to_owned(),
            Json::Arr(vec![Json::obj(vec![
                ("index".to_owned(), Json::Num(0.0)),
                ("delta".to_owned(), Json::obj(Vec::new())),
                (
                    "finish_reason".to_owned(),
                    Json::Str(
                        state
                            .pending_finish
                            .clone()
                            .unwrap_or_else(|| "stop".to_owned()),
                    ),
                ),
            ])]),
        ),
    ]);
    if let Some(usage) = &state.pending_usage {
        terminal.set("usage", usage.clone());
    }
    state.pending_finish = None;
    state.pending_usage = None;
    Some(qoder_emit_json(&terminal))
}

fn qoder_flush_frames(state: &mut QoderCoalescerState, now_ms: f64) -> Vec<String> {
    if state.done_emitted {
        return Vec::new();
    }
    let mut frames = Vec::new();
    if state.pending_usage.is_some()
        || (state.pending_finish.is_some() && !state.finish_already_forwarded)
    {
        if let Some(frame) = qoder_emit_terminal(state, now_ms) {
            frames.push(frame);
        }
    }
    frames.push(SSE_DONE.to_owned());
    state.done_emitted = true;
    frames
}

/// Hasil satu langkah coalescer.
#[derive(Debug, Clone, PartialEq)]
pub struct QoderStep {
    pub state: QoderCoalescerState,
    pub frames: Vec<String>,
    pub terminal: bool,
}

/// `handleInner(inner, controller)` murni: frame yang di-enqueue
/// dikembalikan sebagai daftar, `terminal` meniru `{terminal:
/// true}` aslinya. `now_ms` menggantikan Date.now() untuk id/
/// created fallback terminal.
pub fn qoder_handle_inner(
    state: &QoderCoalescerState,
    inner: Option<&Json>,
    now_ms: f64,
) -> QoderStep {
    let mut state = state.clone();
    if state.done_emitted {
        return QoderStep { state, frames: Vec::new(), terminal: true };
    }
    match parse_qoder_inner(inner) {
        QoderInner::Done => {
            let frames = qoder_flush_frames(&mut state, now_ms);
            QoderStep { state, frames, terminal: true }
        }
        QoderInner::Raw(text) => QoderStep {
            state,
            frames: vec![qoder_emit_raw(&text)],
            terminal: false,
        },
        QoderInner::Empty => QoderStep { state, frames: Vec::new(), terminal: false },
        QoderInner::Parsed(parsed) => {
            if !parsed.is_object() {
                return QoderStep { state, frames: Vec::new(), terminal: false };
            }
            if let Some(id) = parsed.get("id").and_then(Json::as_str) {
                if !id.is_empty() {
                    state.last_id = Some(id.to_owned());
                }
            }
            if let Some(created) = parsed.get("created").and_then(Json::as_num) {
                state.last_created = Some(created);
            }
            if let Some(model) = parsed.get("model").and_then(Json::as_str) {
                if !model.is_empty() {
                    state.last_model = Some(model.to_owned());
                }
            }
            if let Some(usage) =
                parsed.get("usage").and_then(canonicalize_qoder_usage)
            {
                state.pending_usage = Some(usage);
            }
            let finish = qoder_finish_reason_of(&parsed);
            let mut frames = Vec::new();
            if qoder_has_valuable_delta(&parsed) {
                // Konten diteruskan apa adanya: teks inner asli
                // bila string, selain itu stringify parsed.
                let raw = match inner {
                    Some(Json::Str(text)) => text.clone(),
                    _ => stringify_json(&parsed),
                };
                frames.push(qoder_emit_raw(&raw));
                if let Some(finish) = &finish {
                    state.finish_already_forwarded = true;
                    state.pending_finish = if state.pending_usage.is_some() {
                        Some(finish.clone())
                    } else {
                        None
                    };
                }
                if state.pending_finish.is_some() && state.pending_usage.is_some() {
                    if let Some(frame) = qoder_emit_terminal(&mut state, now_ms) {
                        frames.push(frame);
                    }
                    frames.push(SSE_DONE.to_owned());
                    state.done_emitted = true;
                    return QoderStep { state, frames, terminal: true };
                }
                return QoderStep { state, frames, terminal: false };
            }
            if let Some(finish) = &finish {
                state.pending_finish = Some(finish.clone());
            }
            if (state.pending_finish.is_some() || state.finish_already_forwarded)
                && state.pending_usage.is_some()
            {
                if state.pending_finish.is_none() {
                    state.pending_finish = Some("stop".to_owned());
                }
                if let Some(frame) = qoder_emit_terminal(&mut state, now_ms) {
                    frames.push(frame);
                }
                frames.push(SSE_DONE.to_owned());
                state.done_emitted = true;
                return QoderStep { state, frames, terminal: true };
            }
            QoderStep { state, frames, terminal: false }
        }
    }
}

/// `flush(controller)` coalescer murni.
pub fn qoder_flush(state: &QoderCoalescerState, now_ms: f64) -> QoderStep {
    let mut state = state.clone();
    let frames = qoder_flush_frames(&mut state, now_ms);
    QoderStep { state, frames, terminal: true }
}

// ─── Transform passthrough & flush (stream.js) ───────────────────────────

/// `hasValidUsage(usage)` usageTracking.js: objek dengan salah
/// satu field token dikenal berupa angka > 0.
pub fn has_valid_usage(usage: Option<&Json>) -> bool {
    let Some(usage) = usage.filter(|usage| usage.is_object()) else {
        return false;
    };
    const TOKEN_FIELDS: [&str; 7] = [
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "input_tokens",
        "output_tokens",
        "promptTokenCount",
        "candidatesTokenCount",
    ];
    TOKEN_FIELDS.iter().any(|field| {
        usage.get(field).and_then(Json::as_num).is_some_and(|value| value > 0.0)
    })
}

/// Keluarga Gemini yang menolak sentinel [DONE] di flush
/// passthrough stream.js.
pub fn is_gemini_family_provider(provider: Option<&str>) -> bool {
    matches!(provider, Some("antigravity" | "gemini" | "vertex"))
}

/// Opsi transform passthrough satu baris. Usage hasil estimasi/
/// buffer yang sudah difilter format masuk sebagai nilai (estimasi
/// dari body request tetap JS); `current_event` di jalur
/// passthrough asli selalu null karena capture event hanya di
/// mode translate — parameter ini ada supaya keputusan terminal
/// Responses bisa diuji apa adanya.
#[derive(Debug, Clone, Default)]
pub struct PassthroughOptions {
    pub now_sec: f64,
    pub now_ms: f64,
    pub lift_aliases: bool,
    pub current_event: Option<String>,
    /// Usage estimasi terfilter untuk finish chunk tanpa usage
    /// valid; None = jangan injeksi (pemanggil tidak punya body).
    pub estimated_usage: Option<Json>,
    /// Usage akumulasi terbuffer+terfilter untuk finish chunk
    /// bila akumulasi ada; None = tidak ada akumulasi.
    pub buffered_usage: Option<Json>,
}

/// Hasil transform satu baris passthrough.
#[derive(Debug, Clone, PartialEq)]
pub struct PassthroughLine {
    /// "forward" | "skip" (chunk tak berharga / data non-JSON
    /// tidak diteruskan ke klien).
    pub action: &'static str,
    pub output: Option<String>,
    pub done_sent: bool,
    pub seen_tool_call_ids: SeenToolCallIds,
    /// Delta content/reasoning untuk akumulasi pemanggil.
    pub content: Option<String>,
    pub reasoning: Option<String>,
    pub finish_reason: Option<String>,
    pub responses_terminal: bool,
    /// Chunk ter-parse sesudah semua perbaikan (untuk extractUsage
    /// pemanggil); None bila baris bukan data JSON.
    pub parsed: Option<Json>,
    /// true bila output adalah hasil stringify ulang (injeksi),
    /// false bila baris asli diteruskan (dengan normalisasi
    /// prefix data: saja).
    pub rewritten: bool,
}

pub fn passthrough_line_to_json(result: &PassthroughLine) -> Json {
    Json::obj(vec![
        ("action".to_owned(), Json::str(result.action)),
        (
            "output".to_owned(),
            result.output.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("doneSent".to_owned(), Json::Bool(result.done_sent)),
        (
            "seenToolCallIds".to_owned(),
            seen_tool_call_ids_to_json(&result.seen_tool_call_ids),
        ),
        (
            "content".to_owned(),
            result.content.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        (
            "reasoning".to_owned(),
            result.reasoning.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        (
            "finishReason".to_owned(),
            result.finish_reason.clone().map(Json::Str).unwrap_or(Json::Null),
        ),
        ("responsesTerminal".to_owned(), Json::Bool(result.responses_terminal)),
        ("parsed".to_owned(), result.parsed.clone().unwrap_or(Json::Null)),
        ("rewritten".to_owned(), Json::Bool(result.rewritten)),
    ])
}

/// Inti murni cabang passthrough `createSSEStream.transform`
/// untuk satu baris lengkap, urutan perbaikan persis aslinya:
/// fixInvalidId -> ensureStreamToolCallIds -> injeksi
/// object/created -> buang field filter Azure -> lift alias
/// reasoning (bila lane-nya) -> buang tool_calls kosong -> cek
/// valuable -> akumulasi content/reasoning -> injeksi usage pada
/// finish chunk. Restore nama tool fingerprint tetap JS (butuh
/// peta nama sesi); baris yang di-rewrite di sini adalah yang
/// sama dengan yang di-rewrite aslinya tanpa langkah itu, dan
/// pemanggil yang punya toolNameMap harus menerapkan restore
/// sebelum fungsi ini atau menerima output apa adanya — dicatat
/// sebagai batas wiring.
///
/// Baris non-data (event:/komentar/kosong) dan [DONE] diteruskan
/// dengan normalisasi prefix saja; data non-JSON di-skip diam-diam
/// (garbage upstream tidak diteruskan ke klien).
pub fn passthrough_line(
    line: &str,
    seen_tool_call_ids: &SeenToolCallIds,
    options: &PassthroughOptions,
) -> PassthroughLine {
    let trimmed = js_trim(line);
    let mut result = PassthroughLine {
        action: "forward",
        output: None,
        done_sent: is_done_data_line(trimmed),
        seen_tool_call_ids: seen_tool_call_ids.clone(),
        content: None,
        reasoning: None,
        finish_reason: None,
        responses_terminal: false,
        parsed: None,
        rewritten: false,
    };
    let is_data = trimmed.starts_with("data:") && !result.done_sent;
    if !is_data {
        result.output = Some(format!("{}\n", normalize_data_prefix(line)));
        return result;
    }
    let payload = data_payload_trim(trimmed);
    let Some(mut parsed) = parse_json(&payload) else {
        result.action = "skip";
        return result;
    };
    // parsed bisa bukan objek (angka/string/array dari upstream
    // nakal): aslinya fixInvalidId mengakses .id (aman), lalu
    // parsed.choices undefined, hasValuableContent true, dan
    // baris diteruskan apa adanya. Array punya choices undefined
    // juga. Hanya objek yang masuk jalur perbaikan.
    if !parsed.is_object() {
        result.parsed = Some(parsed);
        result.output = Some(format!("{}\n", normalize_data_prefix(line)));
        return result;
    }

    let (fixed, id_fixed) = fix_invalid_id(&parsed, options.now_ms);
    parsed = fixed;
    let (with_ids, seen, tool_call_id_fixed) =
        ensure_stream_tool_call_ids(&parsed, seen_tool_call_ids, options.now_ms);
    parsed = with_ids;
    result.seen_tool_call_ids = seen;

    let mut fields_injected = false;
    if parsed.has("choices") {
        if !parsed.get("object").is_some_and(Json::truthy) {
            parsed.set("object", Json::str("chat.completion.chunk"));
            fields_injected = true;
        }
        if !parsed.get("created").is_some_and(Json::truthy) {
            parsed.set("created", Json::Num(options.now_sec.floor()));
            fields_injected = true;
        }
    }
    if parsed.remove("prompt_filter_results") {
        fields_injected = true;
    }
    if let Some(Json::Arr(choices)) = parsed.get_mut("choices") {
        for choice in choices.iter_mut() {
            if choice.remove("content_filter_results") {
                fields_injected = true;
            }
        }
    }
    if options.lift_aliases {
        if let Some(Json::Arr(choices)) = parsed.get_mut("choices") {
            for choice in choices.iter_mut() {
                if let Some(delta) = choice.get_mut("delta") {
                    let (lifted, changed) = lift_reasoning_aliases(delta);
                    if changed {
                        *delta = lifted;
                        fields_injected = true;
                    }
                }
            }
        }
    }
    if let Some(Json::Arr(choices)) = parsed.get_mut("choices") {
        for choice in choices.iter_mut() {
            let empty_tool_calls = choice
                .get("delta")
                .and_then(|delta| delta.get("tool_calls"))
                .and_then(Json::as_arr)
                .is_some_and(|calls| calls.is_empty());
            if empty_tool_calls {
                if let Some(delta) = choice.get_mut("delta") {
                    delta.remove("tool_calls");
                    fields_injected = true;
                }
            }
        }
    }

    if !has_valuable_content(&parsed, Some("openai")) {
        result.action = "skip";
        result.parsed = Some(parsed);
        return result;
    }

    let delta = parsed
        .get("choices")
        .and_then(|choices| choices.at(0))
        .and_then(|choice| choice.get("delta"));
    if let Some(content) = delta.and_then(|delta| delta.get("content")).and_then(Json::as_str) {
        if !content.is_empty() {
            result.content = Some(content.to_owned());
        }
    }
    if let Some(reasoning) =
        delta.and_then(|delta| delta.get("reasoning_content")).and_then(Json::as_str)
    {
        if !reasoning.is_empty() {
            result.reasoning = Some(reasoning.to_owned());
        }
    }
    result.responses_terminal =
        is_responses_terminal_event(options.current_event.as_deref(), &parsed);
    result.finish_reason = parsed
        .get("choices")
        .and_then(|choices| choices.at(0))
        .and_then(|choice| choice.get("finish_reason"))
        .filter(|value| value.truthy())
        .map(Json::to_js_string);

    let is_finish = result.finish_reason.is_some();
    if is_finish && !has_valid_usage(parsed.get("usage")) {
        if let Some(estimated) = &options.estimated_usage {
            parsed.set("usage", estimated.clone());
            result.rewritten = true;
        }
    } else if is_finish {
        if let Some(buffered) = &options.buffered_usage {
            parsed.set("usage", buffered.clone());
            result.rewritten = true;
        }
    }
    if id_fixed || fields_injected || tool_call_id_fixed {
        result.rewritten = true;
    }
    result.output = Some(if result.rewritten {
        // Aslinya `data: ${JSON.stringify(parsed)}\n` — satu \n,
        // bukan frame \n\n; baris kosong upstream yang menyusul
        // yang menutup frame-nya.
        format!("data: {}\n", stringify_json(&parsed))
    } else {
        format!("{}\n", normalize_data_prefix(line))
    });
    result.parsed = Some(parsed);
    result
}

/// Hasil flush tail passthrough.
#[derive(Debug, Clone, PartialEq)]
pub struct PassthroughFlush {
    /// Output yang di-enqueue berurutan (tail bila ada, lalu
    /// [DONE] bila perlu).
    pub outputs: Vec<String>,
    pub done_sent: bool,
}

pub fn passthrough_flush_to_json(result: &PassthroughFlush) -> Json {
    Json::obj(vec![
        (
            "outputs".to_owned(),
            Json::Arr(result.outputs.iter().cloned().map(Json::Str).collect()),
        ),
        ("doneSent".to_owned(), Json::Bool(result.done_sent)),
    ])
}

/// Flush passthrough stream.js: tail tanpa terminator yang adalah
/// [DONE] tidak diteruskan mentah (akan menempel ke frame [DONE]
/// yang ditambahkan); tail lain diteruskan dengan normalisasi
/// prefix; [DONE] ditambahkan kecuali sudah terkirim atau
/// provider keluarga Gemini yang menolaknya.
pub fn passthrough_flush(
    buffer: &str,
    done_sent: bool,
    provider: Option<&str>,
) -> PassthroughFlush {
    let mut outputs = Vec::new();
    let tail = js_trim(buffer);
    let tail_is_done = is_done_data_line(tail);
    if !tail_is_done && !buffer.is_empty() {
        outputs.push(normalize_data_prefix(buffer));
    }
    let mut done_sent = done_sent;
    if !done_sent && !is_gemini_family_provider(provider) {
        outputs.push(SSE_DONE.to_owned());
        done_sent = true;
    }
    PassthroughFlush { outputs, done_sent }
}

/// Keputusan re-emit [DONE] mode translate saat sentinel upstream
/// dikonsumsi: hanya klien OpenAI chat dan Responses same-format
/// yang menunggu sentinel; klien Claude/Gemini menolaknya.
/// Mengembalikan true bila frame [DONE] harus di-emit sekarang.
pub fn should_reemit_done(
    source_format: Option<&str>,
    target_format: Option<&str>,
    done_sent: bool,
) -> bool {
    let keeps_responses =
        target_format == Some("openai-responses") && source_format == Some("openai-responses");
    (keeps_responses || source_format == Some("openai")) && !done_sent
}

/// Keputusan [DONE] di flush mode translate (EOF bersih tanpa
/// sentinel upstream): Responses same-format dan OpenAI chat
/// menerima terminator; format lain tidak.
pub fn should_flush_done(
    source_format: Option<&str>,
    target_format: Option<&str>,
    done_sent: bool,
    responses_done_sent: bool,
) -> bool {
    if done_sent {
        return false;
    }
    let keeps_responses =
        target_format == Some("openai-responses") && source_format == Some("openai-responses");
    if keeps_responses {
        return !responses_done_sent;
    }
    source_format == Some("openai")
}

/// Apakah chunk ter-parse adalah sentinel [DONE] yang harus
/// dikonsumsi (bukan diterjemahkan): {done:true} dari parseSSELine
/// untuk semua format kecuali Ollama, yang done:true-nya adalah
/// chunk final sungguhan berisi finish_reason dan usage.
pub fn is_done_sentinel(parsed: &ParsedSseLine, target_format: Option<&str>) -> bool {
    match parsed {
        ParsedSseLine::Done => target_format != Some("ollama"),
        ParsedSseLine::Json(value) => {
            value.get("done").is_some_and(Json::truthy) && target_format != Some("ollama")
        }
        ParsedSseLine::Null { .. } => false,
    }
}

// ─── Agregasi SSE -> JSON ────────────────────────────────────────────────

/// `parseSSEToOpenAIResponse(rawSSE, fallbackModel)` dengan
/// Date.now() sebagai parameter: gabung chunk OpenAI jadi satu
/// chat.completion. Error stream (`chunk.error`) menang atas
/// konten; tanpa chunk -> None. Tool call digabung per index
/// (id terakhir truthy, name/arguments di-concat), reasoning dari
/// semua alias, usage chunk terakhir yang berobjek.
pub fn parse_sse_to_openai_response(
    raw_sse: &str,
    fallback_model: Option<&str>,
    now_ms: f64,
) -> Option<Json> {
    let mut chunks: Vec<Json> = Vec::new();
    let mut stream_error: Option<Json> = None;
    for line in raw_sse.split('\n') {
        let trimmed = js_trim(line);
        if !trimmed.starts_with("data:") {
            continue;
        }
        let payload = data_payload_trim(trimmed);
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        if let Some(chunk) = parse_json(&payload) {
            match chunk.get("error").filter(|error| error.truthy()) {
                Some(error) => stream_error = Some(error.clone()),
                None => chunks.push(chunk),
            }
        }
    }
    if let Some(error) = stream_error {
        return Some(Json::obj(vec![("error".to_owned(), error)]));
    }
    if chunks.is_empty() {
        return None;
    }
    let first = chunks[0].clone();
    let mut content_parts: Vec<String> = Vec::new();
    let mut reasoning_parts: Vec<String> = Vec::new();
    // index -> (id, name, arguments); urutan sisip untuk sort
    // numerik akhir seperti Map + sort(a[0]-b[0]) aslinya.
    let mut tool_calls: Vec<(f64, String, String, String)> = Vec::new();
    let mut finish_reason = "stop".to_owned();
    let mut usage: Option<Json> = None;

    for chunk in &chunks {
        let choice = chunk.get("choices").and_then(|choices| choices.at(0));
        let empty = Json::obj(Vec::new());
        let delta = choice
            .and_then(|choice| choice.get("delta"))
            .filter(|delta| delta.truthy())
            .unwrap_or(&empty);
        if let Some(content) = delta.get("content").and_then(Json::as_str) {
            if !content.is_empty() {
                content_parts.push(content.to_owned());
            }
        }
        let reasoning = extract_reasoning_text(delta);
        if !reasoning.is_empty() {
            reasoning_parts.push(reasoning);
        }
        if let Some(finish) =
            choice.and_then(|choice| choice.get("finish_reason")).filter(|v| v.truthy())
        {
            finish_reason = finish.to_js_string();
        }
        if let Some(chunk_usage) = chunk.get("usage").filter(|usage| usage.is_object()) {
            usage = Some(chunk_usage.clone());
        }
        if let Some(calls) = delta.get("tool_calls").and_then(Json::as_arr) {
            for call in calls {
                // tc.index ?? 0; index non-angka di Map aslinya
                // kunci apa adanya dan sort numeriknya NaN —
                // di sini dikoersi Number, NaN diperlakukan 0.
                let index = call
                    .get("index")
                    .filter(|value| !matches!(value, Json::Null))
                    .map(Json::to_js_number)
                    .filter(|value| !value.is_nan())
                    .unwrap_or(0.0);
                let position = tool_calls.iter().position(|(seen, ..)| *seen == index);
                let slot = match position {
                    Some(position) => &mut tool_calls[position],
                    None => {
                        tool_calls.push((
                            index,
                            call.get("id")
                                .filter(|value| value.truthy())
                                .map(Json::to_js_string)
                                .unwrap_or_default(),
                            String::new(),
                            String::new(),
                        ));
                        tool_calls.last_mut().expect("baru didorong")
                    }
                };
                if let Some(id) = call.get("id").filter(|value| value.truthy()) {
                    slot.1 = id.to_js_string();
                }
                if let Some(name) = call
                    .get("function")
                    .and_then(|function| function.get("name"))
                    .filter(|value| value.truthy())
                {
                    slot.2.push_str(&name.to_js_string());
                }
                if let Some(arguments) = call
                    .get("function")
                    .and_then(|function| function.get("arguments"))
                    .filter(|value| value.truthy())
                {
                    slot.3.push_str(&arguments.to_js_string());
                }
            }
        }
    }

    let mut message = Json::obj(vec![
        ("role".to_owned(), Json::str("assistant")),
        (
            "content".to_owned(),
            if content_parts.is_empty() && !tool_calls.is_empty() {
                Json::Null
            } else {
                Json::Str(content_parts.join(""))
            },
        ),
    ]);
    if !reasoning_parts.is_empty() {
        message.set("reasoning_content", Json::Str(reasoning_parts.join("")));
    }
    if !tool_calls.is_empty() {
        tool_calls.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        message.set(
            "tool_calls",
            Json::Arr(
                tool_calls
                    .into_iter()
                    .map(|(_, id, name, arguments)| {
                        Json::obj(vec![
                            ("id".to_owned(), Json::Str(id)),
                            ("type".to_owned(), Json::str("function")),
                            (
                                "function".to_owned(),
                                Json::obj(vec![
                                    ("name".to_owned(), Json::Str(name)),
                                    ("arguments".to_owned(), Json::Str(arguments)),
                                ]),
                            ),
                        ])
                    })
                    .collect(),
            ),
        );
    }

    // id/model diteruskan sebagai nilai apa adanya (angka tetap
    // angka), seperti aslinya.
    let id = first
        .get("id")
        .filter(|value| value.truthy())
        .cloned()
        .unwrap_or_else(|| Json::Str(format!("chatcmpl-{}", number_to_string(now_ms))));
    let created = first
        .get("created")
        .filter(|value| value.truthy())
        .cloned()
        .unwrap_or_else(|| Json::Num((now_ms / 1000.0).floor()));
    let model = first
        .get("model")
        .filter(|value| value.truthy())
        .cloned()
        .or_else(|| fallback_model.map(|model| Json::Str(model.to_owned())))
        .unwrap_or_else(|| Json::str("unknown"));
    let mut result = Json::obj(vec![
        ("id".to_owned(), id),
        ("object".to_owned(), Json::str("chat.completion")),
        ("created".to_owned(), created),
        ("model".to_owned(), model),
        (
            "choices".to_owned(),
            Json::Arr(vec![Json::obj(vec![
                ("index".to_owned(), Json::Num(0.0)),
                ("message".to_owned(), message),
                ("finish_reason".to_owned(), Json::Str(finish_reason)),
            ])]),
        ),
    ]);
    if let Some(usage) = usage {
        result.set("usage", usage);
    }
    Some(result)
}

/// State agregasi Responses SSE -> JSON
/// (streamToJsonConverter.js).
#[derive(Debug, Clone, PartialEq)]
pub struct ResponsesToJsonState {
    pub response_id: String,
    pub created: f64,
    pub status: String,
    pub usage_input: f64,
    pub usage_output: f64,
    pub usage_total: f64,
    /// output_index -> item, urutan sisip.
    pub items: Vec<(f64, Json)>,
}

pub fn create_responses_to_json_state(now_sec: f64) -> ResponsesToJsonState {
    ResponsesToJsonState {
        response_id: String::new(),
        created: now_sec.floor(),
        status: "in_progress".to_owned(),
        usage_input: 0.0,
        usage_output: 0.0,
        usage_total: 0.0,
        items: Vec::new(),
    }
}

pub fn responses_to_json_state_to_json(state: &ResponsesToJsonState) -> Json {
    Json::obj(vec![
        ("responseId".to_owned(), Json::Str(state.response_id.clone())),
        ("created".to_owned(), Json::Num(state.created)),
        ("status".to_owned(), Json::Str(state.status.clone())),
        (
            "usage".to_owned(),
            Json::obj(vec![
                ("input_tokens".to_owned(), Json::Num(state.usage_input)),
                ("output_tokens".to_owned(), Json::Num(state.usage_output)),
                ("total_tokens".to_owned(), Json::Num(state.usage_total)),
            ]),
        ),
        (
            "items".to_owned(),
            Json::Arr(
                state
                    .items
                    .iter()
                    .map(|(index, item)| Json::Arr(vec![Json::Num(*index), item.clone()]))
                    .collect(),
            ),
        ),
    ])
}

pub fn responses_to_json_state_from_json(value: &Json) -> ResponsesToJsonState {
    let usage = value.get("usage");
    let mut items = Vec::new();
    if let Some(entries) = value.get("items").and_then(Json::as_arr) {
        for entry in entries {
            if let (Some(index), Some(item)) =
                (entry.at(0).and_then(Json::as_num), entry.at(1))
            {
                items.push((index, item.clone()));
            }
        }
    }
    ResponsesToJsonState {
        response_id: value
            .get("responseId")
            .and_then(Json::as_str)
            .unwrap_or("")
            .to_owned(),
        created: value.get("created").and_then(Json::as_num).unwrap_or(0.0),
        status: value
            .get("status")
            .and_then(Json::as_str)
            .unwrap_or("in_progress")
            .to_owned(),
        usage_input: usage
            .and_then(|usage| usage.get("input_tokens"))
            .and_then(Json::as_num)
            .unwrap_or(0.0),
        usage_output: usage
            .and_then(|usage| usage.get("output_tokens"))
            .and_then(Json::as_num)
            .unwrap_or(0.0),
        usage_total: usage
            .and_then(|usage| usage.get("total_tokens"))
            .and_then(Json::as_num)
            .unwrap_or(0.0),
        items,
    }
}

/// `processSSEMessage(msg, state)` murni: satu blok regex
/// event+data mengupdate state agregasi.
pub fn process_responses_block(
    state: &ResponsesToJsonState,
    block: &str,
) -> ResponsesToJsonState {
    let mut state = state.clone();
    let Some(block_event) = parse_block_event_data(block) else {
        return state;
    };
    let parsed = &block_event.data;
    match block_event.event.as_str() {
        "response.created" => {
            if let Some(id) = parsed
                .get("response")
                .and_then(|response| response.get("id"))
                .filter(|value| value.truthy())
            {
                state.response_id = id.to_js_string();
            }
            if let Some(created) = parsed
                .get("response")
                .and_then(|response| response.get("created_at"))
                .filter(|value| value.truthy())
            {
                state.created = created.to_js_number();
            }
        }
        "response.output_item.done" => {
            let index = parsed
                .get("output_index")
                .filter(|value| !matches!(value, Json::Null))
                .map(Json::to_js_number)
                .unwrap_or(0.0);
            let item = parsed.get("item").cloned().unwrap_or(Json::Null);
            match state.items.iter_mut().find(|(seen, _)| *seen == index) {
                Some((_, slot)) => *slot = item,
                None => state.items.push((index, item)),
            }
        }
        "response.completed" | "response.done" => {
            state.status = "completed".to_owned();
            if let Some(usage) = parsed
                .get("response")
                .and_then(|response| response.get("usage"))
                .filter(|usage| usage.truthy())
            {
                let number_or_zero = |key: &str| {
                    usage
                        .get(key)
                        .filter(|value| value.truthy())
                        .map(Json::to_js_number)
                        .unwrap_or(0.0)
                };
                state.usage_input = number_or_zero("input_tokens");
                state.usage_output = number_or_zero("output_tokens");
                state.usage_total = number_or_zero("total_tokens");
            }
        }
        "response.failed" => state.status = "failed".to_owned(),
        _ => {}
    }
    state
}

/// Hasil akhir `convertResponsesStreamToJson` dari state: item
/// diurutkan index dengan lubang diisi message kosong, id
/// fallback `resp_<now>_<rand>` dengan rand sebagai parameter.
pub fn finalize_responses_to_json(
    state: &ResponsesToJsonState,
    now_ms: f64,
    random_suffix: &str,
) -> Json {
    let max_index = state
        .items
        .iter()
        .map(|(index, _)| *index)
        .fold(-1.0_f64, f64::max);
    let mut output = Vec::new();
    let mut index = 0.0;
    while index <= max_index {
        let item = state
            .items
            .iter()
            .find(|(seen, _)| *seen == index)
            .map(|(_, item)| item.clone())
            .unwrap_or_else(|| {
                Json::obj(vec![
                    ("type".to_owned(), Json::str("message")),
                    ("content".to_owned(), Json::Arr(Vec::new())),
                    ("role".to_owned(), Json::str("assistant")),
                ])
            });
        output.push(item);
        index += 1.0;
    }
    let id = if state.response_id.is_empty() {
        format!("resp_{}_{}", number_to_string(now_ms), random_suffix)
    } else {
        state.response_id.clone()
    };
    Json::obj(vec![
        ("id".to_owned(), Json::Str(id)),
        ("object".to_owned(), Json::str("response")),
        ("created_at".to_owned(), Json::Num(state.created)),
        (
            "status".to_owned(),
            Json::Str(if state.status.is_empty() {
                "completed".to_owned()
            } else {
                state.status.clone()
            }),
        ),
        ("output".to_owned(), Json::Arr(output)),
        (
            "usage".to_owned(),
            Json::obj(vec![
                ("input_tokens".to_owned(), Json::Num(state.usage_input)),
                ("output_tokens".to_owned(), Json::Num(state.usage_output)),
                ("total_tokens".to_owned(), Json::Num(state.usage_total)),
            ]),
        ),
    ])
}

// ─── Decoder UTF-8 inkremental WHATWG ────────────────────────────────────

/// State decoder UTF-8 WHATWG (TextDecoder fatal:false):
/// code point berjalan + batas byte lanjutan yang sah, yang
/// menegakkan overlong/surrogate/di atas U+10FFFF sebagai error.
#[derive(Debug, Clone, PartialEq)]
pub struct Utf8DecoderState {
    pub code_point: u32,
    pub bytes_seen: u32,
    pub bytes_needed: u32,
    pub lower_boundary: u32,
    pub upper_boundary: u32,
}

impl Default for Utf8DecoderState {
    fn default() -> Self {
        Utf8DecoderState {
            code_point: 0,
            bytes_seen: 0,
            bytes_needed: 0,
            lower_boundary: 0x80,
            upper_boundary: 0xBF,
        }
    }
}

pub fn create_utf8_decoder_state() -> Utf8DecoderState {
    Utf8DecoderState::default()
}

pub fn utf8_decoder_state_to_json(state: &Utf8DecoderState) -> Json {
    Json::obj(vec![
        ("codePoint".to_owned(), Json::Num(state.code_point as f64)),
        ("bytesSeen".to_owned(), Json::Num(state.bytes_seen as f64)),
        ("bytesNeeded".to_owned(), Json::Num(state.bytes_needed as f64)),
        ("lowerBoundary".to_owned(), Json::Num(state.lower_boundary as f64)),
        ("upperBoundary".to_owned(), Json::Num(state.upper_boundary as f64)),
    ])
}

pub fn utf8_decoder_state_from_json(value: &Json) -> Utf8DecoderState {
    let number = |key: &str, fallback: u32| {
        value
            .get(key)
            .and_then(Json::as_num)
            .map(|number| number as u32)
            .unwrap_or(fallback)
    };
    Utf8DecoderState {
        code_point: number("codePoint", 0),
        bytes_seen: number("bytesSeen", 0),
        bytes_needed: number("bytesNeeded", 0),
        lower_boundary: number("lowerBoundary", 0x80),
        upper_boundary: number("upperBoundary", 0xBF),
    }
}

fn utf8_reset(state: &mut Utf8DecoderState) {
    state.code_point = 0;
    state.bytes_seen = 0;
    state.bytes_needed = 0;
    state.lower_boundary = 0x80;
    state.upper_boundary = 0xBF;
}

/// `decoder.decode(chunk, {stream: true})`: umpankan byte,
/// karakter multi-byte yang terbelah tinggal di state, urutan
/// invalid menghasilkan satu U+FFFD per maximal subpart dan byte
/// penyebab error diproses ulang sebagai awal urutan baru.
pub fn feed_utf8_chunk(state: &Utf8DecoderState, bytes: &[u8]) -> (Utf8DecoderState, String) {
    let mut state = state.clone();
    let mut out = String::new();
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index] as u32;
        if state.bytes_needed == 0 {
            match byte {
                0x00..=0x7F => {
                    out.push(char::from_u32(byte).expect("ASCII selalu valid"));
                    index += 1;
                }
                0xC2..=0xDF => {
                    state.bytes_needed = 1;
                    state.code_point = byte & 0x1F;
                    index += 1;
                }
                0xE0..=0xEF => {
                    if byte == 0xE0 {
                        state.lower_boundary = 0xA0;
                    }
                    if byte == 0xED {
                        state.upper_boundary = 0x9F;
                    }
                    state.bytes_needed = 2;
                    state.code_point = byte & 0x0F;
                    index += 1;
                }
                0xF0..=0xF4 => {
                    if byte == 0xF0 {
                        state.lower_boundary = 0x90;
                    }
                    if byte == 0xF4 {
                        state.upper_boundary = 0x8F;
                    }
                    state.bytes_needed = 3;
                    state.code_point = byte & 0x07;
                    index += 1;
                }
                _ => {
                    out.push('\u{FFFD}');
                    index += 1;
                }
            }
            continue;
        }
        if byte < state.lower_boundary || byte > state.upper_boundary {
            // Error: reset dan proses ulang byte ini dari awal.
            utf8_reset(&mut state);
            out.push('\u{FFFD}');
            continue;
        }
        state.lower_boundary = 0x80;
        state.upper_boundary = 0xBF;
        state.code_point = (state.code_point << 6) | (byte & 0x3F);
        state.bytes_seen += 1;
        index += 1;
        if state.bytes_seen == state.bytes_needed {
            let code_point = state.code_point;
            utf8_reset(&mut state);
            out.push(char::from_u32(code_point).unwrap_or('\u{FFFD}'));
        }
    }
    (state, out)
}

/// `decoder.decode()` flush: urutan tak lengkap di EOF jadi satu
/// U+FFFD.
pub fn flush_utf8_decoder(state: &Utf8DecoderState) -> (Utf8DecoderState, String) {
    let mut state = state.clone();
    if state.bytes_needed != 0 {
        utf8_reset(&mut state);
        (state, "\u{FFFD}".to_owned())
    } else {
        (state, String::new())
    }
}

// ─── Wrapper napi ────────────────────────────────────────────────────────
//
// Di-gate cfg(not(test)): uji standalone (rustc --test) dan
// `cargo test` tidak membutuhkan napi-derive; build cdylib yang
// mengompilasinya. Nilai kompleks menyeberang sebagai teks JSON
// (preseden encodeGcfJson), wrapper JS di native.js nanti yang
// JSON.parse/stringify dan menjaga gerbang surrogate tunggal.
// Nama JS eksplisit per fungsi supaya wiring tidak menebak.

#[cfg(not(test))]
mod napi_wrappers {
    use super::*;
    use napi_derive::napi;

    fn parse_or_err(text: &str) -> napi::Result<Json> {
        parse_json(text)
            .ok_or_else(|| napi::Error::from_reason("JSON tidak valid untuk sse native"))
    }

    fn result_json(pairs: Vec<(String, Json)>) -> String {
        stringify_json(&Json::Obj(pairs))
    }

    #[napi(js_name = "sseHeadersJson")]
    pub fn sse_headers_json_napi(variant: String) -> String {
        let headers = sse_headers(sse_header_variant(&variant));
        stringify_json(&Json::Arr(
            headers
                .into_iter()
                .map(|(name, value)| {
                    Json::Arr(vec![Json::str(name), Json::str(value)])
                })
                .collect(),
        ))
    }

    #[napi(js_name = "frameDataPayload")]
    pub fn frame_data_payload_napi(payload: String) -> String {
        frame_data_payload(&payload)
    }

    #[napi(js_name = "sseChunkJson")]
    pub fn sse_chunk_json_napi(data_json: String) -> napi::Result<String> {
        Ok(sse_chunk_json(&parse_or_err(&data_json)?))
    }

    #[napi(js_name = "chatChunkSseJson")]
    pub fn chat_chunk_sse_json_napi(
        id_json: String,
        created_json: String,
        model_json: String,
        delta_json: String,
        finish_reason_json: String,
    ) -> napi::Result<String> {
        Ok(chat_chunk_sse(
            &parse_or_err(&id_json)?,
            &parse_or_err(&created_json)?,
            &parse_or_err(&model_json)?,
            &parse_or_err(&delta_json)?,
            &parse_or_err(&finish_reason_json)?,
        ))
    }

    #[napi(js_name = "frameSseEventJson")]
    pub fn frame_sse_event_json_napi(frame_json: String) -> napi::Result<String> {
        let value = parse_or_err(&frame_json)?;
        let frame = SseFrame {
            event: value.get("event").and_then(Json::as_str).map(str::to_owned),
            data: value.get("data").and_then(Json::as_str).unwrap_or("").to_owned(),
            id: value.get("id").and_then(Json::as_str).map(str::to_owned),
            retry_ms: value.get("retryMs").and_then(Json::as_num),
            comments: value
                .get("comments")
                .and_then(Json::as_arr)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
        };
        Ok(frame_sse_event(&frame))
    }

    #[napi(js_name = "frameComment")]
    pub fn frame_comment_napi(text: String) -> String {
        frame_comment(&text)
    }

    #[napi(js_name = "frameHeartbeat")]
    pub fn frame_heartbeat_napi(text: String) -> String {
        frame_heartbeat(&text)
    }

    #[napi(js_name = "frameRetry")]
    pub fn frame_retry_napi(retry_ms: f64) -> String {
        frame_retry(retry_ms)
    }

    #[napi(js_name = "normalizeDataPrefix")]
    pub fn normalize_data_prefix_napi(line: String) -> String {
        normalize_data_prefix(&line)
    }

    #[napi(js_name = "stripFrameNewlines")]
    pub fn strip_frame_newlines_napi(text: String) -> String {
        strip_frame_newlines(&text)
    }

    #[napi(js_name = "parseSseFieldLineJson")]
    pub fn parse_sse_field_line_json_napi(line: String) -> String {
        let value = match parse_sse_field_line(&line) {
            SseLine::Blank => Json::obj(vec![("kind".to_owned(), Json::str("blank"))]),
            SseLine::Comment(comment) => Json::obj(vec![
                ("kind".to_owned(), Json::str("comment")),
                ("comment".to_owned(), Json::Str(comment)),
            ]),
            SseLine::Field { field, value } => Json::obj(vec![
                ("kind".to_owned(), Json::str("field")),
                ("field".to_owned(), Json::Str(field)),
                ("value".to_owned(), Json::Str(value)),
            ]),
        };
        stringify_json(&value)
    }

    #[napi(js_name = "isDoneDataLine")]
    pub fn is_done_data_line_napi(trimmed: String) -> bool {
        is_done_data_line(&trimmed)
    }

    #[napi(js_name = "isExactDoneLine")]
    pub fn is_exact_done_line_napi(line: String) -> bool {
        is_exact_done_line(&line)
    }

    #[napi(js_name = "parseSseLineJson")]
    pub fn parse_sse_line_json_napi(line: String, format: Option<String>) -> String {
        stringify_json(&parsed_sse_line_to_json(&parse_sse_line(
            &line,
            format.as_deref(),
        )))
    }

    #[napi(js_name = "createSseParserStateJson")]
    pub fn create_sse_parser_state_json_napi() -> String {
        stringify_json(&sse_parser_state_to_json(&create_sse_parser_state()))
    }

    #[napi(js_name = "feedSseChunkJson")]
    pub fn feed_sse_chunk_json_napi(
        state_json: String,
        chunk: String,
    ) -> napi::Result<String> {
        let state = sse_parser_state_from_json(&parse_or_err(&state_json)?);
        let (state, records) = feed_sse_chunk(&state, &chunk);
        Ok(result_json(vec![
            ("state".to_owned(), sse_parser_state_to_json(&state)),
            (
                "records".to_owned(),
                Json::Arr(records.iter().map(sse_record_to_json).collect()),
            ),
        ]))
    }

    #[napi(js_name = "flushSseParserJson")]
    pub fn flush_sse_parser_json_napi(state_json: String) -> napi::Result<String> {
        let state = sse_parser_state_from_json(&parse_or_err(&state_json)?);
        let flushed = flush_sse_parser(&state);
        Ok(result_json(vec![
            ("state".to_owned(), sse_parser_state_to_json(&flushed.state)),
            (
                "records".to_owned(),
                Json::Arr(flushed.records.iter().map(sse_record_to_json).collect()),
            ),
            (
                "discardedBuffer".to_owned(),
                Json::Str(flushed.discarded_buffer),
            ),
            ("discardedData".to_owned(), Json::Str(flushed.discarded_data)),
            (
                "discardedEventType".to_owned(),
                Json::Str(flushed.discarded_event_type),
            ),
        ]))
    }

    #[napi(js_name = "parseSseTextJson")]
    pub fn parse_sse_text_json_napi(text: String) -> String {
        stringify_json(&Json::Arr(
            parse_sse_text(&text).iter().map(sse_record_to_json).collect(),
        ))
    }

    #[napi(js_name = "splitCompleteLinesJson")]
    pub fn split_complete_lines_json_napi(buffer: String) -> String {
        let (lines, rest) = split_complete_lines(&buffer);
        result_json(vec![
            (
                "lines".to_owned(),
                Json::Arr(lines.into_iter().map(Json::Str).collect()),
            ),
            ("rest".to_owned(), Json::Str(rest)),
        ])
    }

    #[napi(js_name = "splitCompleteBlocksJson")]
    pub fn split_complete_blocks_json_napi(buffer: String) -> String {
        let (blocks, rest) = split_complete_blocks(&buffer);
        result_json(vec![
            (
                "blocks".to_owned(),
                Json::Arr(blocks.into_iter().map(Json::Str).collect()),
            ),
            ("rest".to_owned(), Json::Str(rest)),
        ])
    }

    #[napi(js_name = "createRepoLineStateJson")]
    pub fn create_repo_line_state_json_napi() -> String {
        stringify_json(&repo_line_state_to_json(&create_repo_line_state()))
    }

    #[napi(js_name = "feedRepoChunkJson")]
    pub fn feed_repo_chunk_json_napi(
        state_json: String,
        chunk: String,
        target_format: Option<String>,
    ) -> napi::Result<String> {
        let state = repo_line_state_from_json(&parse_or_err(&state_json)?);
        let (state, records) =
            feed_repo_chunk(&state, &chunk, target_format.as_deref());
        Ok(result_json(vec![
            ("state".to_owned(), repo_line_state_to_json(&state)),
            (
                "records".to_owned(),
                Json::Arr(records.iter().map(repo_line_record_to_json).collect()),
            ),
        ]))
    }

    #[napi(js_name = "createTraeStateJson")]
    pub fn create_trae_state_json_napi() -> String {
        stringify_json(&trae_state_to_json(&create_trae_state()))
    }

    #[napi(js_name = "feedTraeChunkJson")]
    pub fn feed_trae_chunk_json_napi(
        state_json: String,
        chunk: String,
    ) -> napi::Result<String> {
        let state = trae_state_from_json(&parse_or_err(&state_json)?);
        let (state, records) = feed_trae_chunk(&state, &chunk);
        Ok(result_json(vec![
            ("state".to_owned(), trae_state_to_json(&state)),
            (
                "records".to_owned(),
                Json::Arr(records.iter().map(trae_record_to_json).collect()),
            ),
        ]))
    }

    #[napi(js_name = "parseBlockEventDataJson")]
    pub fn parse_block_event_data_json_napi(block: String) -> Option<String> {
        parse_block_event_data(&block)
            .map(|event| stringify_json(&block_event_to_json(&event)))
    }

    #[napi(js_name = "parseBlockDataOnlyJson")]
    pub fn parse_block_data_only_json_napi(block: String) -> Option<String> {
        parse_block_data_only(&block).map(|value| stringify_json(&value))
    }

    #[napi(js_name = "parseCodexImageBlockJson")]
    pub fn parse_codex_image_block_json_napi(block: String) -> String {
        stringify_json(&codex_image_block_to_json(&parse_codex_image_block(&block)))
    }

    #[napi(js_name = "createPerplexityStateJson")]
    pub fn create_perplexity_state_json_napi() -> String {
        stringify_json(&perplexity_state_to_json(&create_perplexity_state()))
    }

    #[napi(js_name = "feedPerplexityChunkJson")]
    pub fn feed_perplexity_chunk_json_napi(
        state_json: String,
        chunk: String,
    ) -> napi::Result<String> {
        let state = perplexity_state_from_json(&parse_or_err(&state_json)?);
        let (state, yielded, ended) = feed_perplexity_chunk(&state, &chunk);
        Ok(result_json(vec![
            ("state".to_owned(), perplexity_state_to_json(&state)),
            ("yielded".to_owned(), Json::Arr(yielded)),
            ("ended".to_owned(), Json::Bool(ended)),
        ]))
    }

    #[napi(js_name = "flushPerplexityJson")]
    pub fn flush_perplexity_json_napi(state_json: String) -> napi::Result<String> {
        let state = perplexity_state_from_json(&parse_or_err(&state_json)?);
        let (state, yielded) = flush_perplexity(&state);
        Ok(result_json(vec![
            ("state".to_owned(), perplexity_state_to_json(&state)),
            ("yielded".to_owned(), Json::Arr(yielded)),
        ]))
    }

    #[napi(js_name = "formatSseJson")]
    pub fn format_sse_json_napi(
        data_json: Option<String>,
        source_format: Option<String>,
    ) -> napi::Result<String> {
        let data = match &data_json {
            Some(text) => Some(parse_or_err(text)?),
            None => None,
        };
        Ok(format_sse(data.as_ref(), source_format.as_deref()))
    }

    #[napi(js_name = "cleanUsagePayloadJson")]
    pub fn clean_usage_payload_json_napi(data_json: String) -> napi::Result<String> {
        Ok(stringify_json(&clean_usage_payload(&parse_or_err(&data_json)?)))
    }

    #[napi(js_name = "buildErrorBodyJson")]
    pub fn build_error_body_json_napi(
        status_code: f64,
        message: Option<String>,
        error_code: Option<String>,
    ) -> String {
        stringify_json(&build_error_body(
            status_code,
            message.as_deref(),
            error_code.as_deref(),
        ))
    }

    #[napi(js_name = "buildStreamErrorFrame")]
    pub fn build_stream_error_frame_napi(
        status_code: f64,
        message: Option<String>,
        client_format: Option<String>,
        error_code: Option<String>,
    ) -> String {
        build_stream_error_frame(
            status_code,
            message.as_deref(),
            client_format.as_deref(),
            error_code.as_deref(),
        )
    }

    #[napi(js_name = "responsesEventNameJson")]
    pub fn responses_event_name_json_napi(
        event_name: Option<String>,
        chunk_json: String,
    ) -> napi::Result<Option<String>> {
        let chunk = parse_or_err(&chunk_json)?;
        Ok(responses_event_name(event_name.as_deref(), &chunk))
    }

    #[napi(js_name = "isResponsesTerminalEventJson")]
    pub fn is_responses_terminal_event_json_napi(
        event_name: Option<String>,
        chunk_json: String,
    ) -> napi::Result<bool> {
        let chunk = parse_or_err(&chunk_json)?;
        Ok(is_responses_terminal_event(event_name.as_deref(), &chunk))
    }

    #[napi(js_name = "formatIncompleteResponsesFailure")]
    pub fn format_incomplete_responses_failure_napi(now_ms: f64) -> String {
        format_incomplete_responses_failure(now_ms)
    }

    #[napi(js_name = "buildAbortedResponsesTerminalFrame")]
    pub fn build_aborted_responses_terminal_frame_napi(now_ms: f64) -> String {
        build_aborted_responses_terminal_frame(now_ms)
    }

    #[napi(js_name = "hasValuableContentJson")]
    pub fn has_valuable_content_json_napi(
        chunk_json: String,
        format: Option<String>,
    ) -> napi::Result<bool> {
        let chunk = parse_or_err(&chunk_json)?;
        Ok(has_valuable_content(&chunk, format.as_deref()))
    }

    #[napi(js_name = "fixInvalidIdJson")]
    pub fn fix_invalid_id_json_napi(
        chunk_json: String,
        now_ms: f64,
    ) -> napi::Result<String> {
        let chunk = parse_or_err(&chunk_json)?;
        let (chunk, changed) = fix_invalid_id(&chunk, now_ms);
        Ok(result_json(vec![
            ("chunk".to_owned(), chunk),
            ("changed".to_owned(), Json::Bool(changed)),
        ]))
    }

    #[napi(js_name = "ensureStreamToolCallIdsJson")]
    pub fn ensure_stream_tool_call_ids_json_napi(
        chunk_json: String,
        seen_json: String,
        now_ms: f64,
    ) -> napi::Result<String> {
        let chunk = parse_or_err(&chunk_json)?;
        let seen = seen_tool_call_ids_from_json(&parse_or_err(&seen_json)?);
        let (chunk, seen, changed) = ensure_stream_tool_call_ids(&chunk, &seen, now_ms);
        Ok(result_json(vec![
            ("chunk".to_owned(), chunk),
            ("seenToolCallIds".to_owned(), seen_tool_call_ids_to_json(&seen)),
            ("changed".to_owned(), Json::Bool(changed)),
        ]))
    }

    #[napi(js_name = "extractReasoningTextJson")]
    pub fn extract_reasoning_text_json_napi(delta_json: String) -> napi::Result<String> {
        let delta = parse_or_err(&delta_json)?;
        Ok(extract_reasoning_text(&delta))
    }

    #[napi(js_name = "liftReasoningAliasesJson")]
    pub fn lift_reasoning_aliases_json_napi(
        delta_json: String,
    ) -> napi::Result<String> {
        let delta = parse_or_err(&delta_json)?;
        let (delta, changed) = lift_reasoning_aliases(&delta);
        Ok(result_json(vec![
            ("delta".to_owned(), delta),
            ("changed".to_owned(), Json::Bool(changed)),
        ]))
    }

    #[napi(js_name = "deltaHasClientContentJson")]
    pub fn delta_has_client_content_json_napi(
        delta_json: String,
    ) -> napi::Result<bool> {
        let delta = parse_or_err(&delta_json)?;
        Ok(delta_has_client_content(&delta))
    }

    #[napi(js_name = "inspectSseLineJson")]
    pub fn inspect_sse_line_json_napi(line: String) -> String {
        stringify_json(&sse_line_inspection_to_json(&inspect_sse_line(&line)))
    }

    #[napi(js_name = "createScanSseStateJson")]
    pub fn create_scan_sse_state_json_napi() -> String {
        stringify_json(&scan_sse_state_to_json(&ScanSseState::default()))
    }

    #[napi(js_name = "scanSseBufferJson")]
    pub fn scan_sse_buffer_json_napi(
        text: String,
        state_json: String,
    ) -> napi::Result<String> {
        let state = scan_sse_state_from_json(&parse_or_err(&state_json)?);
        Ok(stringify_json(&scan_sse_state_to_json(&scan_sse_buffer(
            &text, &state,
        ))))
    }

    #[napi(js_name = "isNoRetryFinish")]
    pub fn is_no_retry_finish_napi(finish_reason: Option<String>) -> bool {
        is_no_retry_finish(finish_reason.as_deref())
    }

    #[napi(js_name = "canonicalizeQoderUsageJson")]
    pub fn canonicalize_qoder_usage_json_napi(
        usage_json: String,
    ) -> napi::Result<Option<String>> {
        let usage = parse_or_err(&usage_json)?;
        Ok(canonicalize_qoder_usage(&usage).map(|value| stringify_json(&value)))
    }

    #[napi(js_name = "createQoderCoalescerStateJson")]
    pub fn create_qoder_coalescer_state_json_napi(model: String) -> String {
        stringify_json(&qoder_state_to_json(&create_qoder_coalescer_state(&model)))
    }

    #[napi(js_name = "qoderHandleInnerJson")]
    pub fn qoder_handle_inner_json_napi(
        state_json: String,
        inner_json: Option<String>,
        now_ms: f64,
    ) -> napi::Result<String> {
        let state = qoder_state_from_json(&parse_or_err(&state_json)?);
        let inner = match &inner_json {
            Some(text) => Some(parse_or_err(text)?),
            None => None,
        };
        let step = qoder_handle_inner(&state, inner.as_ref(), now_ms);
        Ok(result_json(vec![
            ("state".to_owned(), qoder_state_to_json(&step.state)),
            (
                "frames".to_owned(),
                Json::Arr(step.frames.into_iter().map(Json::Str).collect()),
            ),
            ("terminal".to_owned(), Json::Bool(step.terminal)),
        ]))
    }

    #[napi(js_name = "qoderFlushJson")]
    pub fn qoder_flush_json_napi(
        state_json: String,
        now_ms: f64,
    ) -> napi::Result<String> {
        let state = qoder_state_from_json(&parse_or_err(&state_json)?);
        let step = qoder_flush(&state, now_ms);
        Ok(result_json(vec![
            ("state".to_owned(), qoder_state_to_json(&step.state)),
            (
                "frames".to_owned(),
                Json::Arr(step.frames.into_iter().map(Json::Str).collect()),
            ),
            ("terminal".to_owned(), Json::Bool(step.terminal)),
        ]))
    }

    #[napi(js_name = "passthroughLineJson")]
    pub fn passthrough_line_json_napi(
        line: String,
        seen_json: String,
        options_json: String,
    ) -> napi::Result<String> {
        let seen = seen_tool_call_ids_from_json(&parse_or_err(&seen_json)?);
        let options_value = parse_or_err(&options_json)?;
        let options = PassthroughOptions {
            now_sec: options_value
                .get("nowSec")
                .and_then(Json::as_num)
                .unwrap_or(0.0),
            now_ms: options_value
                .get("nowMs")
                .and_then(Json::as_num)
                .unwrap_or(0.0),
            lift_aliases: matches!(
                options_value.get("liftAliases"),
                Some(Json::Bool(true))
            ),
            current_event: options_value
                .get("currentEvent")
                .and_then(Json::as_str)
                .map(str::to_owned),
            estimated_usage: options_value
                .get("estimatedUsage")
                .filter(|usage| !matches!(usage, Json::Null))
                .cloned(),
            buffered_usage: options_value
                .get("bufferedUsage")
                .filter(|usage| !matches!(usage, Json::Null))
                .cloned(),
        };
        let result = passthrough_line(&line, &seen, &options);
        Ok(stringify_json(&passthrough_line_to_json(&result)))
    }

    #[napi(js_name = "passthroughFlushJson")]
    pub fn passthrough_flush_json_napi(
        buffer: String,
        done_sent: bool,
        provider: Option<String>,
    ) -> String {
        stringify_json(&passthrough_flush_to_json(&passthrough_flush(
            &buffer,
            done_sent,
            provider.as_deref(),
        )))
    }

    #[napi(js_name = "shouldReemitDone")]
    pub fn should_reemit_done_napi(
        source_format: Option<String>,
        target_format: Option<String>,
        done_sent: bool,
    ) -> bool {
        should_reemit_done(
            source_format.as_deref(),
            target_format.as_deref(),
            done_sent,
        )
    }

    #[napi(js_name = "shouldFlushDone")]
    pub fn should_flush_done_napi(
        source_format: Option<String>,
        target_format: Option<String>,
        done_sent: bool,
        responses_done_sent: bool,
    ) -> bool {
        should_flush_done(
            source_format.as_deref(),
            target_format.as_deref(),
            done_sent,
            responses_done_sent,
        )
    }

    #[napi(js_name = "isDoneSentinelLine")]
    pub fn is_done_sentinel_line_napi(
        line: String,
        target_format: Option<String>,
    ) -> bool {
        let parsed = parse_sse_line(js_trim(&line), target_format.as_deref());
        is_done_sentinel(&parsed, target_format.as_deref())
    }

    #[napi(js_name = "parseSseToOpenaiResponseJson")]
    pub fn parse_sse_to_openai_response_json_napi(
        raw_sse: String,
        fallback_model: Option<String>,
        now_ms: f64,
    ) -> Option<String> {
        parse_sse_to_openai_response(&raw_sse, fallback_model.as_deref(), now_ms)
            .map(|value| stringify_json(&value))
    }

    #[napi(js_name = "createResponsesToJsonStateJson")]
    pub fn create_responses_to_json_state_json_napi(now_sec: f64) -> String {
        stringify_json(&responses_to_json_state_to_json(
            &create_responses_to_json_state(now_sec),
        ))
    }

    #[napi(js_name = "processResponsesBlockJson")]
    pub fn process_responses_block_json_napi(
        state_json: String,
        block: String,
    ) -> napi::Result<String> {
        let state = responses_to_json_state_from_json(&parse_or_err(&state_json)?);
        Ok(stringify_json(&responses_to_json_state_to_json(
            &process_responses_block(&state, &block),
        )))
    }

    #[napi(js_name = "finalizeResponsesToJsonJson")]
    pub fn finalize_responses_to_json_json_napi(
        state_json: String,
        now_ms: f64,
        random_suffix: String,
    ) -> napi::Result<String> {
        let state = responses_to_json_state_from_json(&parse_or_err(&state_json)?);
        Ok(stringify_json(&finalize_responses_to_json(
            &state,
            now_ms,
            &random_suffix,
        )))
    }

    #[napi(js_name = "createUtf8DecoderStateJson")]
    pub fn create_utf8_decoder_state_json_napi() -> String {
        stringify_json(&utf8_decoder_state_to_json(&create_utf8_decoder_state()))
    }

    #[napi(js_name = "feedUtf8ChunkJson")]
    pub fn feed_utf8_chunk_json_napi(
        state_json: String,
        bytes: Vec<u8>,
    ) -> napi::Result<String> {
        let state = utf8_decoder_state_from_json(&parse_or_err(&state_json)?);
        let (state, text) = feed_utf8_chunk(&state, &bytes);
        Ok(result_json(vec![
            ("state".to_owned(), utf8_decoder_state_to_json(&state)),
            ("text".to_owned(), Json::Str(text)),
        ]))
    }

    #[napi(js_name = "flushUtf8DecoderJson")]
    pub fn flush_utf8_decoder_json_napi(state_json: String) -> napi::Result<String> {
        let state = utf8_decoder_state_from_json(&parse_or_err(&state_json)?);
        let (state, text) = flush_utf8_decoder(&state);
        Ok(result_json(vec![
            ("state".to_owned(), utf8_decoder_state_to_json(&state)),
            ("text".to_owned(), Json::Str(text)),
        ]))
    }

    #[napi(js_name = "canonicalSseJson")]
    pub fn canonical_sse_json_napi(text: String) -> Option<String> {
        canonical_json(&text)
    }
}

// ─── Tes ─────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> Json {
        parse_json(text).expect("korpus JSON valid")
    }

    fn records_json(records: &[SseRecord]) -> String {
        stringify_json(&Json::Arr(records.iter().map(sse_record_to_json).collect()))
    }

    #[test]
    fn json_parse_stringify_matches_js() {
        // Urutan kunci integer naik, duplikat nilai terakhir di
        // posisi pertama, kunci non-kanonik urutan sisip.
        assert_eq!(
            canonical_json(r#"{"b":1,"2":2,"a":3,"10":4,"01":5,"4294967295":6,"4294967294":7,"2":8}"#)
                .unwrap(),
            r#"{"2":8,"10":4,"4294967294":7,"b":1,"a":3,"01":5,"4294967295":6}"#
        );
        assert_eq!(canonical_json("  [1, 2.5, -0, 1e21, 1e-7, 1e999] ").unwrap(),
            "[1,2.5,0,1e+21,1e-7,null]");
        assert_eq!(canonical_json(r#""a\nbé😀""#).unwrap(), "\"a\\nbé😀\"");
        assert_eq!(canonical_json(r#""\ud83d\ude00""#).unwrap(), "\"😀\"");
        assert_eq!(canonical_json("true").unwrap(), "true");
        assert_eq!(canonical_json("null").unwrap(), "null");
        // Yang JSON.parse tolak.
        for invalid in [
            "", "{", "[1,]", "{'a':1}", "01", "+1", ".5", "1.", "NaN", "undefined",
            "\"a\nb\"", "\"\\ud800\"", "\"\\udc00\"", "\"\\x41\"", "[1] x", "\u{FEFF}{}",
            "nul", "tru", "{a:1}", "[1 2]", "\"unterminated",
        ] {
            assert_eq!(parse_json(invalid), None, "harus invalid: {invalid:?}");
        }
        // Nesting dalam tapi wajar.
        let deep = format!("{}1{}", "[".repeat(100), "]".repeat(100));
        assert!(parse_json(&deep).is_some());
        let too_deep = format!("{}1{}", "[".repeat(600), "]".repeat(600));
        assert_eq!(parse_json(&too_deep), None);
    }

    #[test]
    fn js_number_and_string_coercion() {
        assert_eq!(number_to_string(0.0), "0");
        assert_eq!(number_to_string(-0.0), "0");
        assert_eq!(number_to_string(1e20), "100000000000000000000");
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(0.000001), "0.000001");
        assert_eq!(number_to_string(1e-7), "1e-7");
        assert_eq!(number_to_string36(1_700_000_000_000.0), "loyw3v28");
        assert_eq!(json("[1,null,[2,3],\"x\"]").to_js_string(), "1,,2,3,x");
        assert_eq!(json("{}").to_js_string(), "[object Object]");
        assert_eq!(json("null").to_js_number(), 0.0);
        assert_eq!(json("\"0x10\"").to_js_number(), 16.0);
        assert_eq!(json("[5]").to_js_number(), 5.0);
        assert!(json("{}").to_js_number().is_nan());
        assert_eq!(js_trim("\u{FEFF} x \u{00A0}"), "x");
        assert_eq!(utf16_len("😀x"), 3);
    }

    #[test]
    fn headers_and_framing() {
        assert_eq!(sse_headers(SseHeaderVariant::Default).len(), 3);
        assert_eq!(sse_headers(SseHeaderVariant::NoBuffer)[2].0, "X-Accel-Buffering");
        assert_eq!(sse_headers(SseHeaderVariant::Cors)[3].1, "*");
        assert_eq!(frame_data_payload("{}"), "data: {}\n\n");
        assert_eq!(sse_chunk_json(&json(r#"{"a":1}"#)), "data: {\"a\":1}\n\n");
        assert_eq!(
            chat_chunk_sse(
                &Json::str("chatcmpl-1"),
                &Json::Num(123.0),
                &Json::str("m"),
                &json(r#"{"content":"hi"}"#),
                &Json::Null,
            ),
            "data: {\"id\":\"chatcmpl-1\",\"object\":\"chat.completion.chunk\",\"created\":123,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}\n\n"
        );
        // Serializer spec: komentar, event, id, retry, data multi-line.
        let frame = SseFrame {
            event: Some("update".to_owned()),
            data: "line1\nline2".to_owned(),
            id: Some("42".to_owned()),
            retry_ms: Some(3000.0),
            comments: vec!["ping".to_owned()],
        };
        assert_eq!(
            frame_sse_event(&frame),
            ": ping\nevent: update\nid: 42\nretry: 3000\ndata: line1\ndata: line2\n\n"
        );
        // Data kosong tetap satu baris data: (round-trip dispatch).
        assert_eq!(frame_sse_event(&SseFrame::default()), "data:\n\n");
        assert_eq!(
            frame_sse_event(&SseFrame {
                event: Some("message".to_owned()),
                data: "x\n".to_owned(),
                ..Default::default()
            }),
            "data: x\ndata:\n\n"
        );
        // Sanitasi field: CR/LF/NUL tidak bisa menyuntik frame.
        assert_eq!(
            frame_sse_event(&SseFrame {
                event: Some("a\r\nb\0c".to_owned()),
                data: "x".to_owned(),
                id: Some("".to_owned()),
                ..Default::default()
            }),
            "event: abc\nid: \ndata: x\n\n"
        );
        assert_eq!(frame_comment("a\n\nb"), ": a\n:\n: b\n");
        assert_eq!(frame_heartbeat("ping"), ": ping\n\n");
        assert_eq!(frame_retry(1500.9), "retry: 1500\n\n");
        assert_eq!(frame_retry(-1.0), "");
        assert_eq!(frame_retry(f64::NAN), "");
        assert_eq!(normalize_data_prefix("data:{}"), "data: {}");
        assert_eq!(normalize_data_prefix("data: {}"), "data: {}");
        assert_eq!(normalize_data_prefix("event: x"), "event: x");
        assert_eq!(strip_frame_newlines("a\r\nb\nc\rd"), "abc\rd");
        assert_eq!(split_logical_lines("a\r\nb\rc\n"), vec!["a", "b", "c", ""]);
    }

    #[test]
    fn field_line_and_done_detection() {
        assert_eq!(parse_sse_field_line(""), SseLine::Blank);
        assert_eq!(parse_sse_field_line(": ping"), SseLine::Comment("ping".to_owned()));
        assert_eq!(parse_sse_field_line(":ping"), SseLine::Comment("ping".to_owned()));
        assert_eq!(parse_sse_field_line(":"), SseLine::Comment(String::new()));
        assert_eq!(
            parse_sse_field_line("data:  x"),
            SseLine::Field { field: "data".to_owned(), value: " x".to_owned() }
        );
        assert_eq!(
            parse_sse_field_line("data:x"),
            SseLine::Field { field: "data".to_owned(), value: "x".to_owned() }
        );
        assert_eq!(
            parse_sse_field_line("data"),
            SseLine::Field { field: "data".to_owned(), value: String::new() }
        );
        assert_eq!(
            parse_sse_field_line("a:b:c"),
            SseLine::Field { field: "a".to_owned(), value: "b:c".to_owned() }
        );
        assert!(is_done_data_line("data: [DONE]"));
        assert!(is_done_data_line("data:[DONE]"));
        assert!(is_done_data_line("data:  [DONE]  "));
        assert!(!is_done_data_line("data: [DONE] extra"));
        assert!(!is_done_data_line("event: [DONE]"));
        assert!(is_exact_done_line("data: [DONE]"));
        assert!(!is_exact_done_line("data:[DONE]"));
        assert!(!is_exact_done_line("data: [DONE] "));
    }

    #[test]
    fn parse_sse_line_repo_semantics() {
        assert_eq!(parse_sse_line("", None), ParsedSseLine::Null { warn: false });
        assert_eq!(parse_sse_line("event: x", None), ParsedSseLine::Null { warn: false });
        assert_eq!(parse_sse_line(": ping", None), ParsedSseLine::Null { warn: false });
        assert_eq!(parse_sse_line("data: [DONE]", None), ParsedSseLine::Done);
        assert_eq!(parse_sse_line("data:[DONE]", None), ParsedSseLine::Done);
        assert_eq!(
            parse_sse_line("data: {\"a\":1}", None),
            ParsedSseLine::Json(json(r#"{"a":1}"#))
        );
        // Bug-compat cek huruf pertama saja.
        assert_eq!(
            parse_sse_line("datax{\"a\":1}", None),
            ParsedSseLine::Json(json(r#"{"a":1}"#))
        );
        assert_eq!(
            parse_sse_line("delta: {\"a\":1}", None),
            ParsedSseLine::Null { warn: true }
        );
        assert_eq!(parse_sse_line("data:", None), ParsedSseLine::Null { warn: false });
        assert_eq!(parse_sse_line("data: ", None), ParsedSseLine::Null { warn: false });
        // Warn hanya payload gagal 1..999 unit.
        let long = format!("data: {}", "x".repeat(1000));
        assert_eq!(parse_sse_line(&long, None), ParsedSseLine::Null { warn: false });
        let medium = format!("data: {}", "x".repeat(999));
        assert_eq!(parse_sse_line(&medium, None), ParsedSseLine::Null { warn: true });
        // Ollama NDJSON.
        assert_eq!(
            parse_sse_line("{\"done\":true}", Some("ollama")),
            ParsedSseLine::Json(json(r#"{"done":true}"#))
        );
        assert_eq!(
            parse_sse_line("data: {\"a\":1}", Some("ollama")),
            ParsedSseLine::Null { warn: false }
        );
        assert_eq!(
            parse_sse_line("[DONE]", Some("ollama")),
            ParsedSseLine::Null { warn: false }
        );
        assert_eq!(
            parse_sse_line("{rusak", Some("ollama")),
            ParsedSseLine::Null { warn: false }
        );
        // Sentinel vs chunk final Ollama.
        assert!(is_done_sentinel(&ParsedSseLine::Done, Some("openai")));
        assert!(!is_done_sentinel(&ParsedSseLine::Done, Some("ollama")));
        assert!(is_done_sentinel(
            &ParsedSseLine::Json(json(r#"{"done":true}"#)),
            Some("openai")
        ));
        assert!(!is_done_sentinel(
            &ParsedSseLine::Json(json(r#"{"done":true}"#)),
            Some("ollama")
        ));
    }

    #[test]
    fn spec_parser_dispatch_rules() {
        // Event dasar + default message + id persisten.
        let records = parse_sse_text("id: 1\ndata: hello\n\ndata: world\n\n");
        assert_eq!(
            records_json(&records),
            r#"[{"kind":"id","id":"1"},{"kind":"event","event":"message","data":"hello","id":"1","retryMs":null},{"kind":"event","event":"message","data":"world","id":"1","retryMs":null}]"#
        );
        // Data multi-line digabung \n, satu \n ekor dibuang.
        let records = parse_sse_text("event: upd\ndata: a\ndata: b\ndata:\n\n");
        assert_eq!(
            records,
            vec![SseRecord::Event {
                event: "upd".to_owned(),
                data: "a\nb\n".to_owned(),
                id: String::new(),
                retry_ms: None,
            }]
        );
        // Data kosong eksplisit tetap dispatch; tanpa data tidak.
        assert_eq!(parse_sse_text("data:\n\n").len(), 1);
        assert_eq!(parse_sse_text("event: x\n\n").len(), 0);
        assert_eq!(parse_sse_text("\n\n\n").len(), 0);
        // Komentar dan field tak dikenal tidak men-dispatch.
        let records = parse_sse_text(": ping\nfoo: bar\ndata: x\n\n");
        assert_eq!(
            records_json(&records),
            r#"[{"kind":"comment","comment":"ping"},{"kind":"unknown","field":"foo","value":"bar"},{"kind":"event","event":"message","data":"x","id":"","retryMs":null}]"#
        );
        // id ber-NUL diabaikan; retry hanya digit.
        let records = parse_sse_text("id: a\0b\nretry: 12x\nretry: 2500\ndata: x\n\n");
        assert_eq!(
            records_json(&records),
            r#"[{"kind":"retry","retryMs":2500},{"kind":"event","event":"message","data":"x","id":"","retryMs":2500}]"#
        );
        // Field tanpa kolon = value kosong; spasi kedua dipertahankan.
        let records = parse_sse_text("data\n\ndata:  spasi\n\n");
        assert_eq!(records.len(), 2);
        match &records[1] {
            SseRecord::Event { data, .. } => assert_eq!(data, " spasi"),
            other => panic!("bukan event: {other:?}"),
        }
        // Tipe event di-reset dispatch kosong.
        let records = parse_sse_text("event: x\n\ndata: y\n\n");
        match &records[0] {
            SseRecord::Event { event, .. } => assert_eq!(event, "message"),
            other => panic!("bukan event: {other:?}"),
        }
    }

    #[test]
    fn spec_parser_crlf_cr_bom_and_partial_chunks() {
        // CRLF dan CR tunggal sama-sama terminator.
        assert_eq!(parse_sse_text("data: a\r\n\r\n").len(), 1);
        assert_eq!(parse_sse_text("data: a\r\r").len(), 1);
        assert_eq!(parse_sse_text("data: a\n\r\n").len(), 1);
        // BOM tunggal di awal dibuang; BOM kedua jadi isi field.
        assert_eq!(parse_sse_text("\u{FEFF}data: x\n\n").len(), 1);
        let records = parse_sse_text("\u{FEFF}\u{FEFF}data: x\n\n");
        assert_eq!(
            records_json(&records),
            "[{\"kind\":\"unknown\",\"field\":\"\u{FEFF}data\",\"value\":\"x\"}]"
        );
        // Chunk terbelah di tengah baris, tengah CRLF, dan tengah
        // terminator dispatch: hasil sama dengan sekali jalan.
        let whole = "event: upd\r\ndata: {\"a\":1}\r\n\r\ndata: [DONE]\n\n";
        let expected = parse_sse_text(whole);
        for split in 0..=whole.len() {
            if !whole.is_char_boundary(split) {
                continue;
            }
            let (state, mut records) =
                feed_sse_chunk(&create_sse_parser_state(), &whole[..split]);
            let (state, more) = feed_sse_chunk(&state, &whole[split..]);
            records.extend(more);
            records.extend(flush_sse_parser(&state).records);
            assert_eq!(records, expected, "split di {split}");
        }
        // CR tertahan di EOF adalah terminator; sisa tanpa baris
        // kosong dibuang dan dilaporkan.
        let (state, records) = feed_sse_chunk(&create_sse_parser_state(), "data: x\r");
        assert!(records.is_empty());
        let flushed = flush_sse_parser(&state);
        assert!(flushed.records.is_empty());
        assert_eq!(flushed.discarded_data, "x\n");
        let (state, _) = feed_sse_chunk(&create_sse_parser_state(), "data: x\r\r");
        let flushed = flush_sse_parser(&state);
        assert_eq!(flushed.records.len(), 1);
        let (state, _) = feed_sse_chunk(&create_sse_parser_state(), "data: par");
        let flushed = flush_sse_parser(&state);
        assert_eq!(flushed.discarded_buffer, "data: par");
        // State round-trip JSON.
        let (state, _) = feed_sse_chunk(&create_sse_parser_state(), "id: 9\ndata: par");
        let restored = sse_parser_state_from_json(&sse_parser_state_to_json(&state));
        assert_eq!(restored, state);
    }

    #[test]
    fn repo_line_mode_and_splits() {
        assert_eq!(
            split_complete_lines("a\nb\npar"),
            (vec!["a".to_owned(), "b".to_owned()], "par".to_owned())
        );
        assert_eq!(split_complete_lines(""), (Vec::new(), String::new()));
        assert_eq!(
            split_complete_lines("a\r\nb\r\n"),
            (vec!["a\r".to_owned(), "b\r".to_owned()], String::new())
        );
        assert_eq!(
            split_complete_blocks("a\n\nb\n\npar"),
            (vec!["a".to_owned(), "b".to_owned()], "par".to_owned())
        );
        // Blok CRLF tidak terpisah (bug-compat pola repo).
        assert_eq!(
            split_complete_blocks("a\r\n\r\nb"),
            (Vec::new(), "a\r\n\r\nb".to_owned())
        );

        let (state, records) = feed_repo_chunk(
            &create_repo_line_state(),
            "event: response.created\ndata: {\"type\":\"response.created\"}\n\ndata: [DONE]\npar",
            Some("openai-responses"),
        );
        assert_eq!(records.len(), 4);
        assert_eq!(records[0].kind, "event");
        assert_eq!(records[1].kind, "data");
        assert_eq!(records[1].event_name.as_deref(), Some("response.created"));
        assert_eq!(records[2].kind, "blank");
        assert_eq!(records[3].kind, "done");
        assert!(state.done_sent);
        assert_eq!(state.buffer, "par");
        assert_eq!(state.line_count, 3);
        assert_eq!(state.event_counts, vec![("response.created".to_owned(), 1)]);
        // Baris rusak/komentar jadi other, currentEvent bertahan.
        let (state, records) = feed_repo_chunk(
            &create_repo_line_state(),
            "event: x\n: ping\ndata: rusak\ndata: {\"a\":1}\n",
            Some("openai"),
        );
        assert_eq!(records[1].kind, "other");
        assert_eq!(records[2].kind, "other");
        assert_eq!(records[3].event_name.as_deref(), Some("x"));
        assert_eq!(state.current_event, None);
        // State round-trip.
        assert_eq!(repo_line_state_from_json(&repo_line_state_to_json(&state)), state);
    }

    #[test]
    fn trae_perplexity_and_block_modes() {
        let (state, records) = feed_trae_chunk(
            &create_trae_state(),
            "event: msg\ndata: {\"a\":1}\ndata: mentah\n\ndata: {\"b\":2}\npar",
        );
        assert_eq!(records.len(), 3);
        assert_eq!(records[0].event.as_deref(), Some("msg"));
        assert_eq!(records[1].data, json(r#"{"_raw":"mentah"}"#));
        assert_eq!(records[2].event, None);
        assert_eq!(state.buffer, "par");
        assert_eq!(trae_state_from_json(&trae_state_to_json(&state)), state);

        // Perplexity: data multi-line digabung \n, [DONE] selesai.
        let (state, yielded, ended) = feed_perplexity_chunk(
            &create_perplexity_state(),
            "data: {\"a\":\ndata: 1}\n\ndata: [DONE]\n\n",
        );
        assert_eq!(yielded, vec![json(r#"{"a":1}"#)]);
        assert!(ended);
        assert!(state.ended);
        let (_, yielded, ended) = feed_perplexity_chunk(
            &create_perplexity_state(),
            "data: {\"a\":1}\n\nevent: end_of_stream\n",
        );
        assert_eq!(yielded.len(), 1);
        assert!(ended);
        // Flush EOF perplexity dengan tail tanpa newline.
        let (state, yielded, _) =
            feed_perplexity_chunk(&create_perplexity_state(), "data: {\"a\":1}");
        assert!(yielded.is_empty());
        let (_, yielded) = flush_perplexity(&state);
        assert_eq!(yielded, vec![json(r#"{"a":1}"#)]);

        // Regex blok: hanya data pertama, \s* melintasi baris.
        assert_eq!(
            parse_block_event_data("event: response.created\ndata: {\"a\":1}\ndata: {\"b\":2}"),
            Some(BlockEvent { event: "response.created".to_owned(), data: json(r#"{"a":1}"#) })
        );
        assert_eq!(parse_block_event_data("data: {\"a\":1}"), None);
        assert_eq!(parse_block_event_data("event: x\ndata: [DONE]"), None);
        assert_eq!(match_block_field("data:\n{\"a\":1}", "data").as_deref(), Some("{\"a\":1}"));
        assert_eq!(
            match_block_field("event:\ndata: {}", "event").as_deref(),
            Some("data: {}")
        );
        assert_eq!(match_block_field("data:  ", "data").as_deref(), Some(" "));
        assert_eq!(match_block_field("data:\n\n", "data"), None);
        assert_eq!(
            match_block_field("event: x\r\ndata: {}\r\n", "event").as_deref(),
            Some("x")
        );
        assert_eq!(parse_block_data_only("data: {\"a\":1}"), Some(json(r#"{"a":1}"#)));
        assert_eq!(parse_block_data_only("event: x"), None);
        // Codex image: concat tanpa pemisah, event terakhir menang.
        let block = parse_codex_image_block(
            "event: a\ndata: {\"x\":\ndata: 1}\nevent: b\nlain: y",
        );
        assert_eq!(block.event.as_deref(), Some("b"));
        assert_eq!(block.data_text, "{\"x\":1}");
    }

    #[test]
    fn format_sse_and_clean_usage() {
        assert_eq!(format_sse(None, None), "data: null\n\n");
        assert_eq!(format_sse(Some(&Json::Null), None), "data: null\n\n");
        assert_eq!(format_sse(Some(&json(r#"{"done":true}"#)), None), SSE_DONE);
        assert_eq!(
            format_sse(Some(&json(r#"{"done":0,"a":1}"#)), None),
            "data: {\"done\":0,\"a\":1}\n\n"
        );
        // Cabang event+data Responses dengan clean usage.
        assert_eq!(
            format_sse(
                Some(&json(
                    r#"{"event":"response.completed","data":{"type":"response.completed","usage":null}}"#
                )),
                Some("openai-responses"),
            ),
            "event: response.completed\ndata: {\"type\":\"response.completed\"}\n\n"
        );
        // Cabang Claude.
        assert_eq!(
            format_sse(
                Some(&json(r#"{"type":"message_stop"}"#)),
                Some("claude"),
            ),
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        );
        assert_eq!(
            format_sse(Some(&json(r#"{"type":"message_stop"}"#)), Some("openai")),
            "data: {\"type\":\"message_stop\"}\n\n"
        );
        // cleanUsagePayload rekursif.
        assert_eq!(
            stringify_json(&clean_usage_payload(&json(
                r#"{"usage":{"prompt_tokens":1,"perf_metrics":null},"response":{"usage":null,"id":"r"}}"#
            ))),
            r#"{"usage":{"prompt_tokens":1},"response":{"id":"r"}}"#
        );
        assert_eq!(
            stringify_json(&clean_usage_payload(&json(r#"{"usage":{"perf_metrics":{"x":1}}}"#))),
            r#"{"usage":{"perf_metrics":{"x":1}}}"#
        );
        assert_eq!(clean_usage_payload(&json("[1,2]")), json("[1,2]"));
        assert_eq!(clean_usage_payload(&json("\"x\"")), json("\"x\""));
    }

    #[test]
    fn error_frames_and_responses_helpers() {
        assert_eq!(
            stringify_json(&build_error_body(429.0, None, None)),
            r#"{"error":{"message":"Rate limit exceeded","type":"rate_limit_error","code":"rate_limit_exceeded"}}"#
        );
        assert_eq!(
            stringify_json(&build_error_body(418.0, Some(""), None)),
            r#"{"error":{"message":"An error occurred","type":"invalid_request_error","code":""}}"#
        );
        assert_eq!(
            stringify_json(&build_error_body(599.0, Some("boom"), None)),
            r#"{"error":{"message":"boom","type":"server_error","code":"internal_server_error"}}"#
        );
        assert_eq!(
            stringify_json(&build_error_body(
                403.0,
                Some("model not in your plan"),
                Some("model_not_allowed")
            )),
            r#"{"error":{"message":"model not in your plan","type":"permission_error","code":"model_not_allowed"}}"#
        );
        assert_eq!(
            build_stream_error_frame(500.0, Some("boom"), Some("claude"), None),
            "event: error\ndata: {\"type\":\"error\",\"error\":{\"message\":\"boom\",\"type\":\"server_error\",\"code\":\"internal_server_error\"}}\n\n"
        );
        assert_eq!(
            build_stream_error_frame(500.0, Some("boom"), Some("openai"), None),
            format!(
                "data: {{\"error\":{{\"message\":\"boom\",\"type\":\"server_error\",\"code\":\"internal_server_error\"}}}}\n\n{}",
                SSE_DONE
            )
        );
        assert_eq!(
            responses_event_name(Some("response.created"), &json(r#"{"type":"x"}"#))
                .as_deref(),
            Some("response.created")
        );
        assert_eq!(
            responses_event_name(Some(""), &json(r#"{"type":"x"}"#)).as_deref(),
            Some("x")
        );
        assert_eq!(responses_event_name(None, &json("{}")), None);
        assert!(is_responses_terminal_event(None, &json(r#"{"type":"response.completed"}"#)));
        assert!(is_responses_terminal_event(
            Some("response.output_text.delta"),
            &json(r#"{"response":{"status":"failed"}}"#)
        ));
        assert!(!is_responses_terminal_event(
            None,
            &json(r#"{"type":"response.created","response":{"status":"in_progress"}}"#)
        ));
        assert_eq!(
            format_incomplete_responses_failure(1_700_000_000_000.0),
            "event: response.failed\ndata: {\"type\":\"response.failed\",\"response\":{\"id\":\"resp_1700000000000\",\"status\":\"failed\",\"error\":{\"type\":\"stream_error\",\"code\":\"stream_disconnected\",\"message\":\"stream closed before response.completed\"}}}\n\n"
        );
        assert!(build_aborted_responses_terminal_frame(1.0).ends_with(SSE_DONE));
    }

    #[test]
    fn chunk_inspection_helpers() {
        // hasValuableContent openai.
        assert!(has_valuable_content(
            &json(r#"{"choices":[{"delta":{"content":"hi"}}]}"#),
            Some("openai")
        ));
        assert!(!has_valuable_content(
            &json(r#"{"choices":[{"delta":{"content":""}}]}"#),
            Some("openai")
        ));
        assert!(has_valuable_content(
            &json(r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#),
            Some("openai")
        ));
        assert!(has_valuable_content(
            &json(r#"{"choices":[{"delta":{"role":"assistant"}}]}"#),
            Some("openai")
        ));
        assert!(has_valuable_content(&json("{}"), Some("openai")));
        // Claude: hanya delta kosong yang dibuang.
        assert!(!has_valuable_content(
            &json(r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":""}}"#),
            Some("claude")
        ));
        assert!(has_valuable_content(
            &json(r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}"#),
            Some("claude")
        ));
        assert!(has_valuable_content(
            &json(r#"{"type":"message_start"}"#),
            Some("claude")
        ));
        assert!(has_valuable_content(&json("{}"), Some("gemini")));

        // fixInvalidId.
        let (fixed, changed) = fix_invalid_id(&json(r#"{"id":"chat"}"#), 1_700_000_000_000.0);
        assert!(changed);
        assert_eq!(fixed.get("id").and_then(Json::as_str), Some("chatcmpl-loyw3v28"));
        let (fixed, changed) = fix_invalid_id(
            &json(r#"{"id":"abc","extend_fields":{"traceId":"t-1"}}"#),
            0.0,
        );
        assert!(changed);
        assert_eq!(fixed.get("id").and_then(Json::as_str), Some("chatcmpl-t-1"));
        let (_, changed) = fix_invalid_id(&json(r#"{"id":"chatcmpl-123456"}"#), 0.0);
        assert!(!changed);
        let (_, changed) = fix_invalid_id(&json(r#"{"id":12345}"#), 0.0);
        assert!(!changed);
        let (_, changed) = fix_invalid_id(&json("{}"), 0.0);
        assert!(!changed);

        // ensureStreamToolCallIds: mint, ingat, pakai ulang.
        let chunk = json(
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"f"}},{"index":1,"id":"call_x"}]}}]}"#,
        );
        let (chunk, seen, changed) = ensure_stream_tool_call_ids(&chunk, &Vec::new(), 99.0);
        assert!(changed);
        assert_eq!(
            stringify_json(&chunk),
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"f"},"id":"call_0_99"},{"index":1,"id":"call_x"}]}}]}"#
        );
        let chunk2 = json(r#"{"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}"#);
        let (chunk2, _, changed) = ensure_stream_tool_call_ids(&chunk2, &seen, 100.0);
        assert!(changed);
        assert!(stringify_json(&chunk2).contains("call_0_99"));
        let (chunk3, _, changed) =
            ensure_stream_tool_call_ids(&json("{}"), &seen, 100.0);
        assert!(!changed);
        assert_eq!(chunk3, json("{}"));
        assert_eq!(
            seen_tool_call_ids_from_json(&seen_tool_call_ids_to_json(&seen)),
            seen
        );
    }

    #[test]
    fn reasoning_extraction_and_lift() {
        assert_eq!(
            extract_reasoning_text(&json(r#"{"reasoning_content":"a","reasoning":"b"}"#)),
            "a"
        );
        assert_eq!(extract_reasoning_text(&json(r#"{"reasoning":"b"}"#)), "b");
        assert_eq!(
            extract_reasoning_text(&json(
                r#"{"reasoning_details":[{"text":"x"},{"content":"y"},"z",{}]}"#
            )),
            "xyz"
        );
        assert_eq!(
            extract_reasoning_text(&json(
                r#"{"content":[{"type":"thinking","thinking":"t1"},{"type":"text","text":"hi"}]}"#
            )),
            "t1"
        );
        assert_eq!(extract_reasoning_text(&json("{}")), "");
        assert_eq!(extract_reasoning_text(&json("null")), "");
        let (lifted, changed) =
            lift_reasoning_aliases(&json(r#"{"reasoning":"think","content":"hi"}"#));
        assert!(changed);
        assert_eq!(
            stringify_json(&lifted),
            r#"{"reasoning":"think","content":"hi","reasoning_content":"think"}"#
        );
        let (_, changed) =
            lift_reasoning_aliases(&json(r#"{"reasoning_content":"sudah","reasoning":"x"}"#));
        assert!(!changed);
        let (_, changed) = lift_reasoning_aliases(&json(r#"{"content":"hi"}"#));
        assert!(!changed);
    }

    #[test]
    fn empty_stream_inspection() {
        assert!(delta_has_client_content(&json(r#"{"content":"hi"}"#)));
        assert!(delta_has_client_content(&json(r#"{"content":[{"type":"text"}]}"#)));
        assert!(delta_has_client_content(&json(r#"{"tool_calls":[{}]}"#)));
        assert!(!delta_has_client_content(&json(r#"{"role":"assistant"}"#)));
        assert!(!delta_has_client_content(&json(r#"{"reasoning_content":"think"}"#)));
        assert!(!delta_has_client_content(&json("null")));

        assert_eq!(
            inspect_sse_line("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}"),
            SseLineInspection { content: true, finish_reason: None }
        );
        assert_eq!(
            inspect_sse_line(
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}"
            ),
            SseLineInspection {
                content: false,
                finish_reason: Some("content_filter".to_owned()),
            }
        );
        assert_eq!(
            inspect_sse_line("data: [DONE]"),
            SseLineInspection { content: false, finish_reason: None }
        );
        assert_eq!(
            inspect_sse_line(
                "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"hi\"}}"
            )
            .content,
            true
        );
        assert_eq!(
            inspect_sse_line(
                "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"refusal\"}}"
            )
            .finish_reason
            .as_deref(),
            Some("content_filter")
        );
        assert_eq!(
            inspect_sse_line(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hi\"}"
            )
            .content,
            true
        );
        assert_eq!(
            inspect_sse_line(
                "data: {\"type\":\"response.incomplete\",\"response\":{\"incomplete_details\":{\"reason\":\"max_output_tokens\"}}}"
            )
            .finish_reason
            .as_deref(),
            Some("length")
        );
        // scanSSEBuffer: fragmen ekor jadi pending.
        let state = scan_sse_buffer(
            "data: {\"choices\":[{\"delta\":{}}]}\ndata: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}",
            &ScanSseState::default(),
        );
        assert!(!state.saw_content);
        assert!(state.pending.starts_with("data:"));
        let state = scan_sse_buffer(&format!("{}\n", state.pending), &state);
        assert!(state.saw_content);
        assert!(is_no_retry_finish(Some("Content_Filter")));
        assert!(!is_no_retry_finish(Some("stop")));
        assert!(!is_no_retry_finish(None));
        assert_eq!(claude_stop_to_openai_finish("max_tokens"), "length");
        assert_eq!(claude_stop_to_openai_finish("aneh"), "stop");
    }

    #[test]
    fn qoder_usage_and_coalescer() {
        assert_eq!(
            canonicalize_qoder_usage(&json(
                r#"{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":3}"#
            ))
            .map(|value| stringify_json(&value))
            .as_deref(),
            Some(
                r#"{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cached_tokens":3,"prompt_tokens_details":{"cached_tokens":3}}"#
            )
        );
        assert_eq!(canonicalize_qoder_usage(&json("{}")), None);
        assert_eq!(canonicalize_qoder_usage(&json("null")), None);
        // Number(null) = 0 lewat ?? yang jatuh ke null.
        assert_eq!(
            canonicalize_qoder_usage(&json(r#"{"input_tokens":null}"#))
                .map(|value| stringify_json(&value))
                .as_deref(),
            Some(r#"{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}"#)
        );

        // Alur Qoder: konten, finish kosong, usage-only, [DONE].
        let mut state = create_qoder_coalescer_state("qoder-model");
        let step = qoder_handle_inner(
            &state,
            Some(&Json::str(
                r#"{"id":"q1","created":10,"model":"qm","choices":[{"delta":{"content":"hi"}}]}"#,
            )),
            1_700_000_000_000.0,
        );
        assert_eq!(step.frames.len(), 1);
        assert!(!step.terminal);
        state = step.state;
        let step = qoder_handle_inner(
            &state,
            Some(&Json::str(
                r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
            )),
            1_700_000_000_000.0,
        );
        assert!(step.frames.is_empty());
        state = step.state;
        let step = qoder_handle_inner(
            &state,
            Some(&Json::str(
                r#"{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}"#,
            )),
            1_700_000_000_000.0,
        );
        assert!(step.terminal);
        assert_eq!(step.frames.len(), 2);
        assert_eq!(
            step.frames[0],
            "data: {\"id\":\"q1\",\"object\":\"chat.completion.chunk\",\"created\":10,\"model\":\"qm\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2,\"total_tokens\":5}}\n\n"
        );
        assert_eq!(step.frames[1], SSE_DONE);
        // Sesudah terminal, inner berikutnya terminal tanpa frame.
        let step = qoder_handle_inner(&step.state, Some(&Json::str("[DONE]")), 0.0);
        assert!(step.terminal && step.frames.is_empty());
        // Raw dan kosong.
        let state = create_qoder_coalescer_state("m");
        let step = qoder_handle_inner(&state, Some(&Json::str("mentah\nteks")), 0.0);
        assert_eq!(step.frames, vec!["data: mentahteks\n\n".to_owned()]);
        let step = qoder_handle_inner(&state, None, 0.0);
        assert!(step.frames.is_empty() && !step.terminal);
        // Flush tanpa apa-apa hanya [DONE].
        let step = qoder_flush(&create_qoder_coalescer_state("m"), 0.0);
        assert_eq!(step.frames, vec![SSE_DONE.to_owned()]);
        // State round-trip.
        assert_eq!(
            qoder_state_from_json(&qoder_state_to_json(&state)),
            state
        );
    }

    #[test]
    fn passthrough_transform_and_flush() {
        let options = PassthroughOptions {
            now_sec: 1_700_000_000.0,
            now_ms: 1_700_000_000_000.0,
            ..Default::default()
        };
        // Baris bersih diteruskan apa adanya.
        let line = r#"data: {"id":"chatcmpl-123456","object":"chat.completion.chunk","created":1,"choices":[{"delta":{"content":"hi"}}]}"#;
        let result = passthrough_line(line, &Vec::new(), &options);
        assert_eq!(result.action, "forward");
        assert!(!result.rewritten);
        assert_eq!(result.output.as_deref(), Some(&format!("{line}\n")[..]));
        assert_eq!(result.content.as_deref(), Some("hi"));
        // Tanpa spasi sesudah data: dinormalisasi.
        let result = passthrough_line(
            r#"data:{"id":"chatcmpl-123456","object":"x","created":1,"choices":[{"delta":{"content":"hi"}}]}"#,
            &Vec::new(),
            &options,
        );
        assert!(result.output.unwrap().starts_with("data: {"));
        // Injeksi object/created + buang field Azure + tool_calls kosong.
        let result = passthrough_line(
            r#"data: {"id":"chatcmpl-123456","prompt_filter_results":[],"choices":[{"delta":{"content":"hi","tool_calls":[]},"content_filter_results":[]}]}"#,
            &Vec::new(),
            &options,
        );
        assert!(result.rewritten);
        assert_eq!(
            result.output.as_deref(),
            Some("data: {\"id\":\"chatcmpl-123456\",\"choices\":[{\"delta\":{\"content\":\"hi\"}}],\"object\":\"chat.completion.chunk\",\"created\":1700000000}\n")
        );
        // Chunk tak berharga dan data non-JSON di-skip.
        assert_eq!(
            passthrough_line(
                r#"data: {"choices":[{"delta":{"content":""}}]}"#,
                &Vec::new(),
                &options,
            )
            .action,
            "skip"
        );
        assert_eq!(
            passthrough_line("data: <html>error</html>", &Vec::new(), &options).action,
            "skip"
        );
        // [DONE] dan baris event diteruskan, done_sent tercatat.
        let result = passthrough_line("data: [DONE]", &Vec::new(), &options);
        assert!(result.done_sent);
        assert_eq!(result.output.as_deref(), Some("data: [DONE]\n"));
        let result = passthrough_line("event: ping", &Vec::new(), &options);
        assert_eq!(result.output.as_deref(), Some("event: ping\n"));
        // Finish tanpa usage valid + estimasi terfilter -> injeksi.
        let with_estimate = PassthroughOptions {
            estimated_usage: Some(json(r#"{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}"#)),
            ..options.clone()
        };
        let result = passthrough_line(
            r#"data: {"id":"chatcmpl-123456","object":"x","created":1,"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
            &Vec::new(),
            &with_estimate,
        );
        assert!(result.rewritten);
        assert!(result.output.unwrap().contains("\"usage\":{\"prompt_tokens\":1"));
        assert_eq!(result.finish_reason.as_deref(), Some("stop"));
        // Lift alias reasoning pada lane yang memintanya.
        let lift = PassthroughOptions { lift_aliases: true, ..options.clone() };
        let result = passthrough_line(
            r#"data: {"id":"chatcmpl-123456","object":"x","created":1,"choices":[{"delta":{"reasoning":"think"}}]}"#,
            &Vec::new(),
            &lift,
        );
        assert_eq!(result.reasoning.as_deref(), Some("think"));
        assert!(result.output.unwrap().contains("reasoning_content"));

        // Flush: tail [DONE] tidak diteruskan mentah, [DONE] sah
        // ditambahkan; keluarga Gemini tidak menerima sentinel.
        let flushed = passthrough_flush("data: [DONE]", false, Some("openai"));
        assert_eq!(flushed.outputs, vec![SSE_DONE.to_owned()]);
        let flushed = passthrough_flush("data:{\"a\":1}", false, Some("gemini"));
        assert_eq!(flushed.outputs, vec!["data: {\"a\":1}".to_owned()]);
        assert!(!flushed.done_sent);
        let flushed = passthrough_flush("", true, Some("openai"));
        assert!(flushed.outputs.is_empty());
        assert!(has_valid_usage(Some(&json(r#"{"prompt_tokens":1}"#))));
        assert!(!has_valid_usage(Some(&json(r#"{"prompt_tokens":0}"#))));
        assert!(!has_valid_usage(None));
    }

    #[test]
    fn done_reemit_decisions() {
        assert!(should_reemit_done(Some("openai"), Some("claude"), false));
        assert!(should_reemit_done(
            Some("openai-responses"),
            Some("openai-responses"),
            false
        ));
        assert!(!should_reemit_done(Some("claude"), Some("openai"), false));
        assert!(!should_reemit_done(Some("openai"), Some("openai"), true));
        assert!(should_flush_done(Some("openai"), Some("claude"), false, false));
        assert!(!should_flush_done(Some("claude"), Some("openai"), false, false));
        assert!(should_flush_done(
            Some("openai-responses"),
            Some("openai-responses"),
            false,
            false
        ));
        assert!(!should_flush_done(
            Some("openai-responses"),
            Some("openai-responses"),
            false,
            true
        ));
        assert!(is_gemini_family_provider(Some("vertex")));
        assert!(!is_gemini_family_provider(Some("openai")));
    }

    #[test]
    fn aggregate_sse_to_openai_response() {
        let raw = concat!(
            "data: {\"id\":\"chatcmpl-1\",\"created\":10,\"model\":\"m\",\"choices\":[{\"delta\":{\"role\":\"assistant\",\"reasoning\":\"th\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"lo\",\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"f\",\"arguments\":\"{\\\"a\\\":\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"1}\"}}]},\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":3}}\n\n",
            "data: [DONE]\n\n",
        );
        let result = parse_sse_to_openai_response(raw, Some("fallback"), 99_000.0)
            .expect("ada chunk");
        assert_eq!(
            stringify_json(&result),
            r#"{"id":"chatcmpl-1","object":"chat.completion","created":10,"model":"m","choices":[{"index":0,"message":{"role":"assistant","content":"Hello","reasoning_content":"th","tool_calls":[{"id":"call_1","type":"function","function":{"name":"f","arguments":"{\"a\":1}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":3}}"#
        );
        // Error stream menang; tanpa chunk None.
        assert_eq!(
            parse_sse_to_openai_response(
                "data: {\"error\":{\"message\":\"boom\"}}\n",
                None,
                0.0,
            )
            .map(|value| stringify_json(&value))
            .as_deref(),
            Some(r#"{"error":{"message":"boom"}}"#)
        );
        assert_eq!(parse_sse_to_openai_response("data: [DONE]\n", None, 0.0), None);
        assert_eq!(parse_sse_to_openai_response("", None, 0.0), None);
        // Fallback id/model/created dari parameter.
        let result = parse_sse_to_openai_response(
            "data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n",
            Some("fb-model"),
            99_000.0,
        )
        .expect("ada chunk");
        assert_eq!(
            stringify_json(&result),
            r#"{"id":"chatcmpl-99000","object":"chat.completion","created":99,"model":"fb-model","choices":[{"index":0,"message":{"role":"assistant","content":"x"},"finish_reason":"stop"}]}"#
        );
    }

    #[test]
    fn responses_stream_to_json_state() {
        let mut state = create_responses_to_json_state(1_700_000_000.0);
        state = process_responses_block(
            &state,
            "event: response.created\ndata: {\"response\":{\"id\":\"resp_1\",\"created_at\":42}}",
        );
        state = process_responses_block(
            &state,
            "event: response.output_item.done\ndata: {\"output_index\":1,\"item\":{\"type\":\"message\",\"content\":[]}}",
        );
        state = process_responses_block(
            &state,
            "event: response.completed\ndata: {\"response\":{\"usage\":{\"input_tokens\":3,\"output_tokens\":2,\"total_tokens\":5}}}",
        );
        let result = finalize_responses_to_json(&state, 99.0, "abc");
        assert_eq!(
            stringify_json(&result),
            r#"{"id":"resp_1","object":"response","created_at":42,"status":"completed","output":[{"type":"message","content":[],"role":"assistant"},{"type":"message","content":[]}],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}"#
        );
        assert_eq!(
            responses_to_json_state_from_json(&responses_to_json_state_to_json(&state)),
            state
        );
        // Blok rusak/[DONE] tidak mengubah state; failed tercatat.
        let state = process_responses_block(&state, "event: x\ndata: [DONE]");
        assert_eq!(state.status, "completed");
        let state = process_responses_block(
            &create_responses_to_json_state(0.0),
            "event: response.failed\ndata: {}",
        );
        assert_eq!(state.status, "failed");
        let result = finalize_responses_to_json(&state, 99.0, "abc");
        assert!(stringify_json(&result).contains("\"id\":\"resp_99_abc\""));
    }

    #[test]
    fn utf8_incremental_decoder() {
        // Karakter terbelah antar-chunk: é (2 byte), 😀 (4 byte).
        let (state, text) = feed_utf8_chunk(&create_utf8_decoder_state(), &[0xC3]);
        assert_eq!(text, "");
        let (state, text) = feed_utf8_chunk(&state, &[0xA9, 0xF0, 0x9F]);
        assert_eq!(text, "é");
        let (state, text) = feed_utf8_chunk(&state, &[0x98, 0x80]);
        assert_eq!(text, "😀");
        let (_, text) = flush_utf8_decoder(&state);
        assert_eq!(text, "");
        // Byte invalid dan maximal subpart.
        let (_, text) = feed_utf8_chunk(&create_utf8_decoder_state(), &[0xFF, 0x61]);
        assert_eq!(text, "\u{FFFD}a");
        // Overlong C0 AF: dua error.
        let (_, text) = feed_utf8_chunk(&create_utf8_decoder_state(), &[0xC0, 0xAF]);
        assert_eq!(text, "\u{FFFD}\u{FFFD}");
        // Surrogate ED A0 80: ED menolak A0, lalu A0/80 yatim.
        let (_, text) =
            feed_utf8_chunk(&create_utf8_decoder_state(), &[0xED, 0xA0, 0x80]);
        assert_eq!(text, "\u{FFFD}\u{FFFD}\u{FFFD}");
        // E0 80: lower boundary A0 menolak 80.
        let (_, text) = feed_utf8_chunk(&create_utf8_decoder_state(), &[0xE0, 0x80, 0x80]);
        assert_eq!(text, "\u{FFFD}\u{FFFD}\u{FFFD}");
        // Urutan valid tapi terpotong di EOF: satu replacement.
        let (state, text) = feed_utf8_chunk(&create_utf8_decoder_state(), &[0xE2, 0x82]);
        assert_eq!(text, "");
        let (_, text) = flush_utf8_decoder(&state);
        assert_eq!(text, "\u{FFFD}");
        // ASCII dan state round-trip.
        let (state, text) = feed_utf8_chunk(&create_utf8_decoder_state(), b"data: x\n");
        assert_eq!(text, "data: x\n");
        assert_eq!(
            utf8_decoder_state_from_json(&utf8_decoder_state_to_json(&state)),
            state
        );
        // Setiap split byte teks campuran hasil akhirnya sama.
        let bytes = "héllo 😀 dunia".as_bytes();
        for split in 0..=bytes.len() {
            let (state, first) = feed_utf8_chunk(&create_utf8_decoder_state(), &bytes[..split]);
            let (state, second) = feed_utf8_chunk(&state, &bytes[split..]);
            let (_, tail) = flush_utf8_decoder(&state);
            assert_eq!(format!("{first}{second}{tail}"), "héllo 😀 dunia", "split {split}");
        }
    }

    #[test]
    fn frame_round_trip_through_spec_parser() {
        let frame = SseFrame {
            event: Some("update".to_owned()),
            data: "{\"a\":1}\nbaris kedua".to_owned(),
            id: Some("7".to_owned()),
            retry_ms: Some(1000.0),
            comments: vec!["ping".to_owned()],
        };
        let records = parse_sse_text(&frame_sse_event(&frame));
        assert_eq!(
            records_json(&records),
            r#"[{"kind":"comment","comment":"ping"},{"kind":"id","id":"7"},{"kind":"retry","retryMs":1000},{"kind":"event","event":"update","data":"{\"a\":1}\nbaris kedua","id":"7","retryMs":1000}]"#
        );
        // Heartbeat tidak men-dispatch.
        assert_eq!(
            records_json(&parse_sse_text(&frame_heartbeat("ping"))),
            r#"[{"kind":"comment","comment":"ping"}]"#
        );
    }
}
