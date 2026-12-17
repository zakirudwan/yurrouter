//! Port Rust logika murni translator format (4 Des 2026):
//! `open-sse/translator/formats/{claude,openai,gemini,responsesApi,
//! maxTokens}.js` + pemetaan stop/finish reason
//! `open-sse/translator/concerns/finishReason.js`.
//!
//! Yang di-port hanya fungsi murni JSON-in/JSON-out. Yang TIDAK:
//! `prepareClaudeRequest` (terikat registry provider, capabilities,
//! cloaking OAuth, session manager), generator id acak Gemini
//! (`generateRequestId` dkk. — kripto/waktu tetap JS), dan
//! `tryParseJSON` (itu parser-nya sendiri, di sini jadi `parse_json`).
//!
//! Bentuk port: nilai JSON generik [`Json`] (objek = Vec pasangan,
//! urutan kunci dipertahankan seperti objek JS), parser + serializer
//! JSON tulisan sendiri (tanpa dependensi baru), lalu tiap fungsi
//! asli sebagai fungsi murni atas `Json`. Di atasnya ada lapisan
//! `*_json(&str) -> Option<String>` — envelope JSON-string untuk
//! binding napi (wiring `#[napi]` di lib.rs, lihat laporan koordinator;
//! file ini sengaja mandiri tanpa `crate::` supaya bisa diuji
//! `rustc --test` standalone). `None` = input tidak bisa diwakili
//! persis (JSON rusak, surrogate tunggal, terlalu dalam) → pemanggil
//! JS jatuh ke fallback, tidak pernah menebak.
//!
//! Semantik JS yang ditiru apa adanya: truthiness, `String(v)`,
//! `trim` (himpunan whitespace ECMAScript), `JSON.stringify`
//! (termasuk format angka `String(number)`), urutan kunci saat
//! `delete` lalu set lagi (pindah ke ekor) vs set kunci yang sudah
//! ada (posisi tetap), dan cabang-cabang aneh fungsi aslinya
//! (mis. `adjustMaxTokens` yang meng-clamp ke ceiling SETELAH
//! menaikkan di atas budget thinking). Perbedaan yang disengaja dan
//! didokumentasikan di tempatnya: fungsi asli yang memutasi input
//! di sini menerima nilai milik sendiri dan mengembalikan nilai baru
//! (semua fungsi asli memang mengembalikan body-nya; pemanggil wajib
//! memakai nilai kembalian), dan jam/sequence `clampResponsesCallId`
//! serta signature default `normalizeClaudePassthrough` jadi
//! parameter eksplisit supaya murni — wrapper JS yang memasoknya.
//!
//! Fallback JS identik: `src/lib/yur/translatorNative.js`.
//! Korpus paritas: `tests/unit/native-translator.test.js` (fallback
//! vs fungsi asli open-sse vs addon bila termuat) + tes di file ini.

// ─── Nilai JSON ──────────────────────────────────────────────────────────

/// Nilai JSON generik. Objek mempertahankan urutan penyisipan kunci
/// seperti objek JS (kunci integer-like JS yang terurut naik tidak
/// ditiru — kesetaraan deep-equal tidak peduli urutan, dan korpus
/// membandingkan hasil parse, bukan string mentah).
#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub fn obj(pairs: Vec<(&str, Json)>) -> Json {
        Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
    }

    pub fn str(s: &str) -> Json {
        Json::Str(s.to_owned())
    }

    /// `obj[key]` JS: hanya objek yang punya properti bernama;
    /// array/string/angka mengembalikan undefined (= None di sini).
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(pairs) => pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v),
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
        self.get(key).is_some()
    }

    /// `obj[key] = v` JS: kunci yang sudah ada diganti di posisinya,
    /// kunci baru ditambah di ekor. Bukan objek = tidak melakukan
    /// apa-apa (pemanggil sudah memastikan bentuknya).
    pub fn set(&mut self, key: &str, value: Json) {
        if let Json::Obj(pairs) = self {
            if let Some(slot) = pairs.iter_mut().find(|(k, _)| k == key) {
                slot.1 = value;
            } else {
                pairs.push((key.to_owned(), value));
            }
        }
    }

    /// `delete obj[key]` JS.
    pub fn delete(&mut self, key: &str) {
        if let Json::Obj(pairs) = self {
            pairs.retain(|(k, _)| k != key);
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn as_arr(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }

    pub fn as_arr_mut(&mut self) -> Option<&mut Vec<Json>> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }

    pub fn is_obj(&self) -> bool {
        matches!(self, Json::Obj(_))
    }

    /// Truthiness JS untuk nilai JSON: false/null/0/-0/NaN/"" falsy,
    /// sisanya (termasuk [] dan {}) truthy.
    pub fn truthy(&self) -> bool {
        match self {
            Json::Null => false,
            Json::Bool(b) => *b,
            Json::Num(n) => *n != 0.0 && !n.is_nan(),
            Json::Str(s) => !s.is_empty(),
            Json::Arr(_) | Json::Obj(_) => true,
        }
    }
}

/// Truthiness untuk `Option<&Json>` — undefined JS itu falsy.
fn opt_truthy(v: Option<&Json>) -> bool {
    v.map(|j| j.truthy()).unwrap_or(false)
}

/// `a || b` JS atas nilai opsional (undefined jatuh ke b).
fn or_default<'a>(v: Option<&'a Json>, fallback: &'a Json) -> &'a Json {
    match v {
        Some(j) if j.truthy() => j,
        _ => fallback,
    }
}

// ─── Semantik string/angka JS ────────────────────────────────────────────

/// Whitespace JS untuk `trim`: White_Space + line terminators + BOM.
/// Sama dengan `js::is_js_whitespace`; disalin supaya file ini
/// mandiri untuk `rustc --test` standalone.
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

/// `String(number)` ECMAScript. Digit terpendek round-trip dari
/// format `{:e}` Rust, tata letak mengikuti aturan ECMAScript
/// (ambang eksponensial 1e21 / 1e-6). Sama dengan
/// `js::number_to_string`; disalin demi kemandirian file.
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

/// `String(v)` JS untuk nilai JSON. Array digabung koma (null jadi
/// string kosong, bersarang rekursif), objek jadi "[object Object]".
pub fn js_string(v: &Json) -> String {
    match v {
        Json::Null => "null".to_owned(),
        Json::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
        Json::Num(n) => number_to_string(*n),
        Json::Str(s) => s.clone(),
        Json::Arr(items) => items
            .iter()
            .map(|item| match item {
                Json::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Json::Obj(_) => "[object Object]".to_owned(),
    }
}

/// `String(v ?? "")` — pola yang dipakai beberapa fungsi asli untuk
/// field teks yang boleh hilang/null.
fn js_string_or_empty(v: Option<&Json>) -> String {
    match v {
        None | Some(Json::Null) => String::new(),
        Some(j) => js_string(j),
    }
}

// ─── Parser JSON ─────────────────────────────────────────────────────────

/// Batas kedalaman bersarang parser. `JSON.parse` V8 juga punya
/// batas stack; melewati batas ini = None = fallback JS yang
/// memutuskan, bukan tebakan.
const MAX_JSON_DEPTH: usize = 512;

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn expect(&mut self, byte: u8) -> Option<()> {
        if self.peek() == Some(byte) {
            self.pos += 1;
            Some(())
        } else {
            None
        }
    }

    fn literal(&mut self, text: &str) -> Option<()> {
        if self.bytes[self.pos..].starts_with(text.as_bytes()) {
            self.pos += text.len();
            Some(())
        } else {
            None
        }
    }

    fn value(&mut self, depth: usize) -> Option<Json> {
        if depth > MAX_JSON_DEPTH {
            return None;
        }
        self.skip_ws();
        match self.peek()? {
            b'n' => self.literal("null").map(|_| Json::Null),
            b't' => self.literal("true").map(|_| Json::Bool(true)),
            b'f' => self.literal("false").map(|_| Json::Bool(false)),
            b'"' => self.string().map(Json::Str),
            b'[' => {
                self.pos += 1;
                let mut items = Vec::new();
                self.skip_ws();
                if self.expect(b']').is_some() {
                    return Some(Json::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.skip_ws();
                    if self.expect(b',').is_some() {
                        continue;
                    }
                    self.expect(b']')?;
                    return Some(Json::Arr(items));
                }
            }
            b'{' => {
                self.pos += 1;
                let mut pairs: Vec<(String, Json)> = Vec::new();
                self.skip_ws();
                if self.expect(b'}').is_some() {
                    return Some(Json::Obj(pairs));
                }
                loop {
                    self.skip_ws();
                    let key = self.string()?;
                    self.skip_ws();
                    self.expect(b':')?;
                    let val = self.value(depth + 1)?;
                    // Kunci duplikat: JSON.parse mempertahankan posisi
                    // kemunculan pertama, nilai kemunculan terakhir.
                    if let Some(slot) = pairs.iter_mut().find(|(k, _)| *k == key) {
                        slot.1 = val;
                    } else {
                        pairs.push((key, val));
                    }
                    self.skip_ws();
                    if self.expect(b',').is_some() {
                        continue;
                    }
                    self.expect(b'}')?;
                    return Some(Json::Obj(pairs));
                }
            }
            b'-' | b'0'..=b'9' => self.number(),
            _ => None,
        }
    }

    fn number(&mut self) -> Option<Json> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        // Bagian bulat: "0" atau [1-9][0-9]* (JSON.parse menolak 01).
        match self.peek()? {
            b'0' => self.pos += 1,
            b'1'..=b'9' => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return None,
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return None;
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
                return None;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        // f64 Rust dan JS sama-sama IEEE-754 double dengan parsing
        // correctly-rounded; overflow jadi Infinity seperti JS.
        text.parse::<f64>().ok().map(Json::Num)
    }

    fn hex4(&mut self) -> Option<u32> {
        let mut value: u32 = 0;
        for _ in 0..4 {
            let digit = match self.peek()? {
                b @ b'0'..=b'9' => (b - b'0') as u32,
                b @ b'a'..=b'f' => (b - b'a' + 10) as u32,
                b @ b'A'..=b'F' => (b - b'A' + 10) as u32,
                _ => return None,
            };
            value = value * 16 + digit;
            self.pos += 1;
        }
        Some(value)
    }

    fn string(&mut self) -> Option<String> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let byte = self.peek()?;
            match byte {
                b'"' => {
                    self.pos += 1;
                    return Some(out);
                }
                b'\\' => {
                    self.pos += 1;
                    match self.peek()? {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000C}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            self.pos += 1;
                            let first = self.hex4()?;
                            if (0xD800..0xDC00).contains(&first) {
                                // Surrogate tinggi wajib berpasangan;
                                // surrogate tunggal tidak bisa diwakili
                                // String Rust → None → fallback JS.
                                if self.peek() == Some(b'\\')
                                    && self.bytes.get(self.pos + 1) == Some(&b'u')
                                {
                                    self.pos += 2;
                                    let second = self.hex4()?;
                                    if !(0xDC00..0xE000).contains(&second) {
                                        return None;
                                    }
                                    let code =
                                        0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00);
                                    out.push(char::from_u32(code)?);
                                } else {
                                    return None;
                                }
                                continue;
                            }
                            if (0xDC00..0xE000).contains(&first) {
                                return None;
                            }
                            out.push(char::from_u32(first)?);
                            continue;
                        }
                        _ => return None,
                    }
                    self.pos += 1;
                }
                // Karakter kontrol mentah di string: JSON.parse menolak.
                0x00..=0x1F => return None,
                _ => {
                    // Salin run utuh sampai kutip/backslash/kontrol.
                    // JANGAN from_utf8(&bytes[pos..]) per karakter:
                    // itu memvalidasi seluruh sisa input tiap char
                    // (O(n^2), terukur 24 ops/s body 100 pesan).
                    let start = self.pos;
                    while matches!(self.peek(), Some(b) if b >= 0x20 && b != b'"' && b != b'\\') {
                        self.pos += 1;
                    }
                    out.push_str(std::str::from_utf8(&self.bytes[start..self.pos]).ok()?);
                }
            }
        }
    }
}

/// `JSON.parse` — None bila tidak valid / tidak terwakili persis.
pub fn parse_json(text: &str) -> Option<Json> {
    let mut parser = Parser {
        bytes: text.as_bytes(),
        pos: 0,
    };
    let value = parser.value(0)?;
    parser.skip_ws();
    if parser.pos == parser.bytes.len() {
        Some(value)
    } else {
        None
    }
}

// ─── Serializer JSON ─────────────────────────────────────────────────────

fn write_json_string(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_json(out: &mut String, value: &Json) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        // JSON.stringify(NaN/Infinity) = "null".
        Json::Num(n) if n.is_finite() => out.push_str(&number_to_string(*n)),
        Json::Num(_) => out.push_str("null"),
        Json::Str(s) => write_json_string(out, s),
        Json::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(out, item);
            }
            out.push(']');
        }
        Json::Obj(pairs) => {
            out.push('{');
            for (i, (key, val)) in pairs.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json_string(out, key);
                out.push(':');
                write_json(out, val);
            }
            out.push('}');
        }
    }
}

/// `JSON.stringify(v)` untuk nilai JSON.
pub fn stringify_json(value: &Json) -> String {
    let mut out = String::new();
    write_json(&mut out, value);
    out
}

// ─── maxTokens.js ────────────────────────────────────────────────────────

/// `DEFAULT_MAX_TOKENS` runtimeConfig.js.
pub const DEFAULT_MAX_TOKENS: f64 = 64000.0;
/// `DEFAULT_MIN_TOKENS` runtimeConfig.js.
pub const DEFAULT_MIN_TOKENS: f64 = 32000.0;

/// Perbandingan numerik JS (`a < b` dengan koersi): nilai JSON
/// non-angka dikoersi seperti JS — string numerik jadi angka,
/// boolean 0/1, null 0, array lewat String(array), objek NaN.
/// Mengembalikan None bila salah satu sisi NaN (semua perbandingan
/// JS dengan NaN itu false).
fn js_number(v: &Json) -> f64 {
    match v {
        Json::Num(n) => *n,
        Json::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Json::Null => 0.0,
        Json::Str(s) => js_number_from_string(s),
        Json::Arr(_) => js_number_from_string(&js_string(v)),
        Json::Obj(_) => f64::NAN,
    }
}

/// `Number(string)` JS secukupnya untuk field token: trim, kosong
/// jadi 0, desimal/eksponen/Infinity, heksadesimal 0x tanpa tanda.
/// Bentuk lain (0b/0o juga diterima JS) ditangani; sisanya NaN.
fn js_number_from_string(s: &str) -> f64 {
    let t = js_trim(s);
    if t.is_empty() {
        return 0.0;
    }
    if t == "Infinity" || t == "+Infinity" {
        return f64::INFINITY;
    }
    if t == "-Infinity" {
        return f64::NEG_INFINITY;
    }
    for (prefix, radix) in [("0x", 16u32), ("0X", 16), ("0b", 2), ("0B", 2), ("0o", 8), ("0O", 8)] {
        if let Some(digits) = t.strip_prefix(prefix) {
            if digits.is_empty() {
                return f64::NAN;
            }
            let mut value = 0f64;
            for ch in digits.chars() {
                match ch.to_digit(radix) {
                    Some(d) => value = value * radix as f64 + d as f64,
                    None => return f64::NAN,
                }
            }
            return value;
        }
    }
    // Tata bahasa desimal JS: tanda opsional, digit dengan titik
    // opsional (atau titik lalu digit), eksponen opsional. Parser
    // f64 Rust menerima "inf"/"NaN" yang JS tolak, jadi validasi
    // bentuknya dulu sebelum parse.
    let bytes = t.as_bytes();
    let mut i = 0;
    if matches!(bytes.first(), Some(b'+' | b'-')) {
        i += 1;
    }
    let mut digits_before = 0;
    while matches!(bytes.get(i), Some(b'0'..=b'9')) {
        i += 1;
        digits_before += 1;
    }
    let mut digits_after = 0;
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        while matches!(bytes.get(i), Some(b'0'..=b'9')) {
            i += 1;
            digits_after += 1;
        }
    }
    if digits_before == 0 && digits_after == 0 {
        return f64::NAN;
    }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(bytes.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let exp_start = i;
        while matches!(bytes.get(i), Some(b'0'..=b'9')) {
            i += 1;
        }
        if i == exp_start {
            return f64::NAN;
        }
    }
    if i != bytes.len() {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `adjustMaxTokens(body, ceiling)` maxTokens.js persis, termasuk
/// urutannya: naikkan untuk tools, naikkan di atas budget thinking,
/// BARU clamp ke ceiling (jadi hasil bisa di bawah budget bila
/// ceiling-nya kecil — itu perilaku asli, bukan bug port).
/// `ceiling` None = argumen tidak diberikan (default 64000).
/// Hasilnya `Json` karena JS bisa mengembalikan nilai non-angka
/// apa adanya (mis. max_tokens string yang lolos semua perbandingan).
pub fn adjust_max_tokens(body: &Json, ceiling: Option<&Json>) -> Json {
    let default_max = Json::Num(DEFAULT_MAX_TOKENS);
    let mut max_tokens = or_default(body.get("max_tokens"), &default_max).clone();

    // Auto-increase for tool calling (min tidak pernah di atas max).
    if let Some(tools) = body.get("tools").and_then(|t| t.as_arr()) {
        if !tools.is_empty() && js_number(&max_tokens) < DEFAULT_MIN_TOKENS {
            max_tokens = Json::Num(DEFAULT_MIN_TOKENS);
        }
    }

    // max_tokens wajib > thinking.budget_tokens (syarat Claude API).
    let budget = body
        .get("thinking")
        .and_then(|t| t.get("budget_tokens"));
    if opt_truthy(budget) {
        let budget = budget.expect("truthy berarti ada");
        if js_number(&max_tokens) <= js_number(budget) {
            // `budget_tokens + 1024` JS: angka + angka; string +
            // angka jadi konkatenasi string. Ditiru dua-duanya.
            max_tokens = match budget {
                Json::Str(s) => Json::Str(format!("{s}1024")),
                other => Json::Num(js_number(other) + 1024.0),
            };
        }
    }

    let ceiling_owned;
    let ceiling = match ceiling {
        Some(c) => c,
        None => {
            ceiling_owned = Json::Num(DEFAULT_MAX_TOKENS);
            &ceiling_owned
        }
    };
    if js_number(&max_tokens) > js_number(ceiling) {
        max_tokens = ceiling.clone();
    }
    max_tokens
}

// ─── openai.js ───────────────────────────────────────────────────────────

/// `VALID_OPENAI_CONTENT_TYPES` schema/blocks.js.
pub const VALID_OPENAI_CONTENT_TYPES: &[&str] =
    &["text", "image_url", "image", "input_audio", "audio_url", "file"];

/// Salin objek tanpa kunci tertentu — pola destrukturisasi
/// `const { signature, cache_control, ...rest } = block` JS.
/// Nilai non-objek (block rusak) diperlakukan seperti {} karena
/// destrukturisasi string/array di JS menghasilkan properti indeks;
/// bentuk itu di luar kontrak dan wrapper JS menjaga delegasinya.
fn omit_keys(value: &Json, keys: &[&str]) -> Json {
    match value {
        Json::Obj(pairs) => Json::Obj(
            pairs
                .iter()
                .filter(|(k, _)| !keys.contains(&k.as_str()))
                .cloned()
                .collect(),
        ),
        _ => Json::Obj(Vec::new()),
    }
}

/// `filterToOpenAIFormat(body, opts)` openai.js persis: normalisasi
/// role developer, buang blok thinking/non-OpenAI, ratakan konten
/// teks murni jadi string, buang pesan kosong, normalisasi tools
/// (Claude/Gemini → OpenAI) dan tool_choice. Input milik sendiri;
/// hasil dikembalikan (aslinya memutasi lalu mengembalikan body).
pub fn filter_to_open_ai_format(body: &Json, preserve_cache_control: bool) -> Json {
    let mut body = body.clone();
    let messages = match body.get("messages") {
        Some(Json::Arr(m)) => m.clone(),
        _ => return body,
    };

    let strip_block = |block: &Json| -> Json {
        let rest = omit_keys(block, &["signature", "cache_control"]);
        if preserve_cache_control {
            if let Some(cc) = block.get("cache_control") {
                if cc.truthy() {
                    let mut out = rest;
                    out.set("cache_control", cc.clone());
                    return out;
                }
            }
        }
        rest
    };

    let mut mapped: Vec<Json> = Vec::with_capacity(messages.len());
    for msg in &messages {
        let mut msg = msg.clone();
        // Role developer → system.
        if msg.get("role").and_then(|r| r.as_str()) == Some("developer") {
            msg.set("role", Json::str("system"));
        }
        let role = msg.get("role").and_then(|r| r.as_str()).map(|s| s.to_owned());
        // Pesan tool dan assistant ber-tool_calls dibiarkan apa adanya.
        if role.as_deref() == Some("tool") {
            mapped.push(msg);
            continue;
        }
        if role.as_deref() == Some("assistant") && msg.has("tool_calls") && opt_truthy(msg.get("tool_calls")) {
            mapped.push(msg);
            continue;
        }
        match msg.get("content").cloned() {
            Some(Json::Str(_)) | None => mapped.push(msg),
            Some(Json::Arr(blocks)) => {
                let mut filtered: Vec<Json> = Vec::new();
                for block in &blocks {
                    let block_type = block.get("type").and_then(|t| t.as_str());
                    if matches!(block_type, Some("thinking") | Some("redacted_thinking")) {
                        continue;
                    }
                    if block_type.map(|t| VALID_OPENAI_CONTENT_TYPES.contains(&t)).unwrap_or(false) {
                        filtered.push(strip_block(block));
                    } else if block_type == Some("tool_use") {
                        continue;
                    } else if block_type == Some("tool_result") {
                        filtered.push(strip_block(block));
                    }
                }
                if filtered.is_empty() {
                    filtered.push(Json::obj(vec![
                        ("type", Json::str("text")),
                        ("text", Json::str("")),
                    ]));
                }
                // Array teks murni diratakan jadi string; blok
                // ber-cache_control yang dipertahankan tetap array.
                let text_only = filtered
                    .iter()
                    .all(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"));
                let has_cache = filtered.iter().any(|b| opt_truthy(b.get("cache_control")));
                if text_only && !(preserve_cache_control && has_cache) {
                    // `.map(b => b.text).join("\n")`: text hilang jadi
                    // string kosong di join JS.
                    let joined = filtered
                        .iter()
                        .map(|b| js_string_or_empty(b.get("text")))
                        .collect::<Vec<_>>()
                        .join("\n");
                    msg.set("content", Json::Str(joined));
                } else {
                    msg.set("content", Json::Arr(filtered));
                }
                mapped.push(msg);
            }
            Some(_) => mapped.push(msg),
        }
    }

    // Buang pesan yang isinya cuma teks kosong (tool tidak pernah).
    let kept: Vec<Json> = mapped
        .into_iter()
        .filter(|msg| {
            let role = msg.get("role").and_then(|r| r.as_str());
            if role == Some("tool") {
                return true;
            }
            if role == Some("assistant") && opt_truthy(msg.get("tool_calls")) {
                return true;
            }
            match msg.get("content") {
                Some(Json::Str(s)) => !js_trim(s).is_empty(),
                Some(Json::Arr(blocks)) => blocks.iter().any(|b| {
                    let block_type = b.get("type").and_then(|t| t.as_str());
                    (block_type == Some("text")
                        && b.get("text")
                            .and_then(|t| t.as_str())
                            .map(|t| !js_trim(t).is_empty())
                            .unwrap_or(false))
                        || block_type != Some("text")
                }),
                _ => true,
            }
        })
        .collect();
    body.set("messages", Json::Arr(kept));

    // Tools kosong dibuang (sebagian provider menolaknya).
    if matches!(body.get("tools"), Some(Json::Arr(t)) if t.is_empty()) {
        body.delete("tools");
    }

    // Normalisasi tools ke format OpenAI.
    if let Some(Json::Arr(tools)) = body.get("tools").cloned() {
        if !tools.is_empty() {
            let mut normalized: Vec<Json> = Vec::new();
            for tool in &tools {
                let tool_type = tool.get("type").and_then(|t| t.as_str());
                if tool_type == Some("function") && opt_truthy(tool.get("function")) {
                    normalized.push(tool.clone());
                    continue;
                }
                // Format Claude: {name, description, input_schema}.
                if opt_truthy(tool.get("name"))
                    && (opt_truthy(tool.get("input_schema")) || opt_truthy(tool.get("description")))
                {
                    let description = js_string_or_empty(tool.get("description"));
                    let parameters = match tool.get("input_schema") {
                        Some(p) if p.truthy() => p.clone(),
                        _ => Json::obj(vec![
                            ("type", Json::str("object")),
                            ("properties", Json::Obj(Vec::new())),
                        ]),
                    };
                    normalized.push(Json::obj(vec![
                        ("type", Json::str("function")),
                        (
                            "function",
                            Json::obj(vec![
                                ("name", tool.get("name").cloned().unwrap_or(Json::Null)),
                                ("description", Json::Str(description)),
                                ("parameters", parameters),
                            ]),
                        ),
                    ]));
                    continue;
                }
                // Format Gemini: {functionDeclarations: [...]}.
                if let Some(decls) = tool.get("functionDeclarations").and_then(|d| d.as_arr()) {
                    for decl in decls {
                        let description = js_string_or_empty(decl.get("description"));
                        let parameters = match decl.get("parameters") {
                            Some(p) if p.truthy() => p.clone(),
                            _ => Json::obj(vec![
                                ("type", Json::str("object")),
                                ("properties", Json::Obj(Vec::new())),
                            ]),
                        };
                        normalized.push(Json::obj(vec![
                            ("type", Json::str("function")),
                            (
                                "function",
                                Json::obj(vec![
                                    ("name", decl.get("name").cloned().unwrap_or(Json::Null)),
                                    ("description", Json::Str(description)),
                                    ("parameters", parameters),
                                ]),
                            ),
                        ]));
                    }
                    continue;
                }
                normalized.push(tool.clone());
            }
            body.set("tools", Json::Arr(normalized));
        }
    }

    // Normalisasi tool_choice ke format OpenAI.
    if let Some(choice) = body.get("tool_choice").cloned() {
        if choice.is_obj() {
            match choice.get("type").and_then(|t| t.as_str()) {
                Some("auto") => body.set("tool_choice", Json::str("auto")),
                Some("any") => body.set("tool_choice", Json::str("required")),
                Some("tool") if opt_truthy(choice.get("name")) => {
                    body.set(
                        "tool_choice",
                        Json::obj(vec![
                            ("type", Json::str("function")),
                            (
                                "function",
                                Json::obj(vec![(
                                    "name",
                                    choice.get("name").cloned().unwrap_or(Json::Null),
                                )]),
                            ),
                        ]),
                    );
                }
                _ => {}
            }
        }
    }

    body
}

// ─── responsesApi.js ─────────────────────────────────────────────────────

/// Satu item pesan user Responses dengan teks yang diberikan.
fn responses_user_message(text: &str) -> Json {
    Json::obj(vec![
        ("type", Json::str("message")),
        ("role", Json::str("user")),
        (
            "content",
            Json::Arr(vec![Json::obj(vec![
                ("type", Json::str("input_text")),
                ("text", Json::str(text)),
            ])]),
        ),
    ])
}

/// `normalizeResponsesInput(input)` responsesApi.js: string/array
/// jadi array item; string kosong dan array kosong jadi placeholder
/// "..."; bentuk lain None (null JS).
pub fn normalize_responses_input(input: &Json) -> Option<Json> {
    match input {
        Json::Str(s) => {
            let text = if js_trim(s).is_empty() { "..." } else { s.as_str() };
            Some(Json::Arr(vec![responses_user_message(text)]))
        }
        Json::Arr(items) => {
            if items.is_empty() {
                Some(Json::Arr(vec![responses_user_message("...")]))
            } else {
                Some(input.clone())
            }
        }
        _ => None,
    }
}

/// `MAX_RESPONSES_CALL_ID_LEN` responsesApi.js.
pub const MAX_RESPONSES_CALL_ID_LEN: usize = 64;

/// `clampResponsesCallId(id)` responsesApi.js, dengan jam dan
/// sequence jadi parameter (aslinya `Date.now()` + counter proses;
/// wrapper JS memasok keduanya supaya fungsi ini murni).
/// Pemotongan mengikuti unit UTF-16 JS sebatas yang terwakili:
/// karakter astral yang terbelah di batas 64 dihentikan sebelum
/// belahannya (wrapper JS hanya mendelegasikan id ASCII, jadi
/// jalur ini tidak pernah menyimpang di produksi).
pub fn clamp_responses_call_id(id: Option<&Json>, now_ms: f64, seq: f64) -> String {
    match id {
        Some(Json::Str(s)) if !s.is_empty() => {
            let utf16_len: usize = s.chars().map(|c| c.len_utf16()).sum();
            if utf16_len > MAX_RESPONSES_CALL_ID_LEN {
                let mut out = String::new();
                let mut used = 0usize;
                for ch in s.chars() {
                    if used + ch.len_utf16() > MAX_RESPONSES_CALL_ID_LEN {
                        break;
                    }
                    used += ch.len_utf16();
                    out.push(ch);
                }
                out
            } else {
                s.clone()
            }
        }
        _ => format!(
            "call_{}_{}",
            number_to_string(now_ms),
            number_to_string(seq)
        ),
    }
}

/// `coerceResponsesArguments(value)` responsesApi.js: objek jadi
/// JSON sekali, string JSON valid lewat apa adanya, sisanya "{}".
/// `None` = undefined JS.
pub fn coerce_responses_arguments(value: Option<&Json>) -> String {
    match value {
        None | Some(Json::Null) => "{}".to_owned(),
        Some(Json::Str(s)) => {
            if s.is_empty() {
                return "{}".to_owned();
            }
            if parse_json(s).is_some() {
                s.clone()
            } else {
                "{}".to_owned()
            }
        }
        Some(other) => stringify_json(other),
    }
}

/// `coerceResponsesOutput(value)` responsesApi.js:
/// function_call_output.output wajib string.
pub fn coerce_responses_output(value: Option<&Json>) -> String {
    match value {
        None | Some(Json::Null) => String::new(),
        Some(Json::Str(s)) => s.clone(),
        Some(Json::Arr(items)) => items
            .iter()
            .map(|c| match c.get("text") {
                // `c?.text ?? JSON.stringify(c)`: text null/hilang
                // jatuh ke stringify; text non-string diteruskan ke
                // join yang meng-String()-kannya.
                Some(t) if !matches!(t, Json::Null) => js_string(t),
                _ => stringify_json(c),
            })
            .collect::<Vec<_>>()
            .join(""),
        Some(other) => stringify_json(other),
    }
}

/// `convertResponsesApiFormat(body)` responsesApi.js persis:
/// Responses API {input, instructions} → chat completions
/// {messages}, mengelompokkan function_call ke pesan assistant dan
/// function_call_output ke pesan tool, melewati reasoning, dan
/// membuang field khusus Responses.
pub fn convert_responses_api_format(body: &Json) -> Json {
    if !opt_truthy(body.get("input")) {
        return body.clone();
    }
    let input_items = match normalize_responses_input(body.get("input").expect("truthy")) {
        Some(Json::Arr(items)) => items,
        _ => return body.clone(),
    };

    let mut result = body.clone();
    let mut messages: Vec<Json> = Vec::new();
    if opt_truthy(body.get("instructions")) {
        messages.push(Json::obj(vec![
            ("role", Json::str("system")),
            (
                "content",
                body.get("instructions").cloned().unwrap_or(Json::Null),
            ),
        ]));
    }

    let mut current_assistant: Option<Json> = None;
    let pending_tool_calls: Vec<Json> = Vec::new();
    let mut pending_tool_results: Vec<Json> = Vec::new();
    // pendingToolCalls di asli dideklarasikan tapi tidak pernah
    // dipakai selain di-reset; dipertahankan sebagai catatan paritas
    // bentuk, bukan perilaku.
    let _ = &pending_tool_calls;

    for item in &input_items {
        // Item tanpa type tapi ber-role diperlakukan sebagai message.
        let item_type: Option<String> = match item.get("type") {
            Some(t) if t.truthy() => t.as_str().map(|s| s.to_owned()),
            _ => {
                if opt_truthy(item.get("role")) {
                    Some("message".to_owned())
                } else {
                    None
                }
            }
        };
        match item_type.as_deref() {
            Some("message") => {
                if let Some(assistant) = current_assistant.take() {
                    messages.push(assistant);
                }
                messages.append(&mut pending_tool_results);
                let content = match item.get("content") {
                    Some(Json::Arr(blocks)) => Json::Arr(
                        blocks
                            .iter()
                            .map(|c| match c.get("type").and_then(|t| t.as_str()) {
                                Some("input_text") | Some("output_text") => Json::obj(vec![
                                    ("type", Json::str("text")),
                                    (
                                        "text",
                                        c.get("text").cloned().unwrap_or(Json::Null),
                                    ),
                                ]),
                                Some("input_image") => {
                                    let url = or_default(
                                        c.get("image_url"),
                                        &Json::Null,
                                    )
                                    .clone();
                                    let url = if url.truthy() {
                                        url
                                    } else {
                                        or_default(c.get("file_id"), &Json::str("")).clone()
                                    };
                                    let detail = match c.get("detail") {
                                        Some(d) if d.truthy() => d.clone(),
                                        _ => Json::str("auto"),
                                    };
                                    Json::obj(vec![
                                        ("type", Json::str("image_url")),
                                        (
                                            "image_url",
                                            Json::obj(vec![
                                                ("url", url),
                                                ("detail", detail),
                                            ]),
                                        ),
                                    ])
                                }
                                _ => c.clone(),
                            })
                            .collect(),
                    ),
                    other => other.cloned().unwrap_or(Json::Null),
                };
                messages.push(Json::obj(vec![
                    (
                        "role",
                        item.get("role").cloned().unwrap_or(Json::Null),
                    ),
                    ("content", content),
                ]));
            }
            Some("function_call") => {
                if current_assistant.is_none() {
                    current_assistant = Some(Json::obj(vec![
                        ("role", Json::str("assistant")),
                        ("content", Json::Null),
                        ("tool_calls", Json::Arr(Vec::new())),
                    ]));
                }
                // Nama kosong/hilang dilewati (upstream menolaknya).
                let name_ok = matches!(item.get("name"), Some(Json::Str(n)) if !js_trim(n).is_empty());
                if !name_ok {
                    continue;
                }
                let assistant = current_assistant.as_mut().expect("baru dibuat");
                if let Some(Json::Arr(calls)) = assistant.get_mut("tool_calls") {
                    calls.push(Json::obj(vec![
                        (
                            "id",
                            item.get("call_id").cloned().unwrap_or(Json::Null),
                        ),
                        ("type", Json::str("function")),
                        (
                            "function",
                            Json::obj(vec![
                                (
                                    "name",
                                    item.get("name").cloned().unwrap_or(Json::Null),
                                ),
                                (
                                    "arguments",
                                    item.get("arguments").cloned().unwrap_or(Json::Null),
                                ),
                            ]),
                        ),
                    ]));
                }
            }
            Some("function_call_output") => {
                if let Some(assistant) = current_assistant.take() {
                    messages.push(assistant);
                }
                let content = match item.get("output") {
                    Some(Json::Str(s)) => Json::Str(s.clone()),
                    Some(other) => Json::Str(stringify_json(other)),
                    None => Json::Null,
                };
                pending_tool_results.push(Json::obj(vec![
                    ("role", Json::str("tool")),
                    (
                        "tool_call_id",
                        item.get("call_id").cloned().unwrap_or(Json::Null),
                    ),
                    ("content", content),
                ]));
            }
            // reasoning dan tipe tak dikenal dilewati.
            _ => continue,
        }
    }

    if let Some(assistant) = current_assistant.take() {
        messages.push(assistant);
    }
    messages.append(&mut pending_tool_results);

    result.set("messages", Json::Arr(messages));
    for key in ["input", "instructions", "include", "prompt_cache_key", "store", "reasoning"] {
        result.delete(key);
    }
    result
}

// ─── claude.js ───────────────────────────────────────────────────────────

/// `lastCacheableToolIndex(tools)` claude.js: indeks tool terakhir
/// yang boleh membawa cache_control (defer_loading tidak boleh).
pub fn last_cacheable_tool_index(tools: &Json) -> i64 {
    let tools = match tools.as_arr() {
        Some(t) => t,
        None => return -1,
    };
    for (i, tool) in tools.iter().enumerate().rev() {
        let deferred = matches!(tool.get("defer_loading"), Some(Json::Bool(true)));
        if !deferred {
            return i as i64;
        }
    }
    -1
}

/// Blok yang membuat pesan dianggap berisi (CONTENTFUL_BLOCKS).
const CONTENTFUL_BLOCKS: &[&str] = &[
    "tool_use",
    "tool_result",
    "image",
    "document",
    "container_upload",
];

fn is_contentful_block(block: &Json) -> bool {
    if matches!(block, Json::Null) {
        return false;
    }
    let block_type = block.get("type").and_then(|t| t.as_str());
    if block_type == Some("text") {
        return block
            .get("text")
            .and_then(|t| t.as_str())
            .map(|t| !js_trim(t).is_empty())
            .unwrap_or(false);
    }
    block_type.map(|t| CONTENTFUL_BLOCKS.contains(&t)).unwrap_or(false)
}

/// `hasValidContent(msg)` claude.js.
pub fn has_valid_content(msg: &Json) -> bool {
    match msg.get("content") {
        Some(Json::Str(s)) => !js_trim(s).is_empty(),
        Some(Json::Arr(blocks)) => blocks.iter().any(is_contentful_block),
        Some(other) if other.is_obj() => is_contentful_block(other),
        _ => false,
    }
}

/// `normalizeMessageContent(msg)` claude.js: konten objek tunggal
/// dibungkus array satu blok dan cache_control-nya dibuang.
fn normalize_message_content(msg: &mut Json) {
    let is_bare_block = matches!(msg.get("content"), Some(c) if c.is_obj());
    if is_bare_block {
        let mut block = msg.get("content").cloned().unwrap_or(Json::Null);
        block.delete("cache_control");
        msg.set("content", Json::Arr(vec![block]));
    }
}

/// `countCacheControlBlocks(body)` claude.js: total marker
/// cache_control di system + tools + messages (batas upstream 4).
pub fn count_cache_control_blocks(body: &Json) -> usize {
    let mut n = 0;
    if let Some(system) = body.get("system").and_then(|s| s.as_arr()) {
        n += system.iter().filter(|b| opt_truthy(b.get("cache_control"))).count();
    }
    if let Some(tools) = body.get("tools").and_then(|t| t.as_arr()) {
        n += tools.iter().filter(|t| opt_truthy(t.get("cache_control"))).count();
    }
    if let Some(messages) = body.get("messages").and_then(|m| m.as_arr()) {
        for msg in messages {
            match msg.get("content") {
                Some(Json::Arr(blocks)) => {
                    n += blocks.iter().filter(|b| opt_truthy(b.get("cache_control"))).count();
                }
                Some(other) if other.is_obj() => {
                    if opt_truthy(other.get("cache_control")) {
                        n += 1;
                    }
                }
                _ => {}
            }
        }
    }
    n
}

/// Jalur penunjuk ke satu blok bermarker di dalam body, supaya
/// `capCacheControlBlocks` bisa menghapus marker tanpa referensi
/// bersama ala JS. Urutan dokumen: system, tools, messages.
#[derive(Clone, Copy, PartialEq)]
enum MarkerPath {
    System(usize),
    Tool(usize),
    MessageBlock(usize, usize),
}

fn marked_paths(body: &Json) -> Vec<MarkerPath> {
    let mut marked = Vec::new();
    if let Some(system) = body.get("system").and_then(|s| s.as_arr()) {
        for (i, b) in system.iter().enumerate() {
            if opt_truthy(b.get("cache_control")) {
                marked.push(MarkerPath::System(i));
            }
        }
    }
    if let Some(tools) = body.get("tools").and_then(|t| t.as_arr()) {
        for (i, t) in tools.iter().enumerate() {
            if opt_truthy(t.get("cache_control")) {
                marked.push(MarkerPath::Tool(i));
            }
        }
    }
    if let Some(messages) = body.get("messages").and_then(|m| m.as_arr()) {
        for (mi, msg) in messages.iter().enumerate() {
            if let Some(blocks) = msg.get("content").and_then(|c| c.as_arr()) {
                for (bi, b) in blocks.iter().enumerate() {
                    if opt_truthy(b.get("cache_control")) {
                        marked.push(MarkerPath::MessageBlock(mi, bi));
                    }
                }
            }
        }
    }
    marked
}

fn delete_marker_at(body: &mut Json, path: MarkerPath) {
    let target: Option<&mut Json> = match path {
        MarkerPath::System(i) => body
            .get_mut("system")
            .and_then(|s| s.as_arr_mut())
            .and_then(|a| a.get_mut(i)),
        MarkerPath::Tool(i) => body
            .get_mut("tools")
            .and_then(|t| t.as_arr_mut())
            .and_then(|a| a.get_mut(i)),
        MarkerPath::MessageBlock(mi, bi) => body
            .get_mut("messages")
            .and_then(|m| m.as_arr_mut())
            .and_then(|a| a.get_mut(mi))
            .and_then(|msg| msg.get_mut("content"))
            .and_then(|c| c.as_arr_mut())
            .and_then(|a| a.get_mut(bi)),
    };
    if let Some(block) = target {
        block.delete("cache_control");
    }
}

/// `capCacheControlBlocks(body)` claude.js: pangkas marker melewati
/// anggaran 4; jangkar kepala (blok system terakhir + tool terakhir
/// yang bisa di-cache) dipertahankan, sisa slot untuk marker
/// ekor-terakhir dalam urutan dokumen.
fn cap_cache_control_blocks(body: &mut Json) {
    let system_len = body
        .get("system")
        .and_then(|s| s.as_arr())
        .map(|a| a.len())
        .unwrap_or(0);
    let last_tool = match body.get("tools") {
        Some(tools) => last_cacheable_tool_index(tools),
        None => -1,
    };
    let is_head = |path: &MarkerPath| -> bool {
        match path {
            MarkerPath::System(i) => system_len > 0 && *i == system_len - 1,
            MarkerPath::Tool(i) => last_tool >= 0 && *i == last_tool as usize,
            MarkerPath::MessageBlock(..) => false,
        }
    };
    let marked = marked_paths(body);
    let head_count = marked.iter().filter(|p| is_head(p)).count();
    let rest: Vec<MarkerPath> = marked.iter().copied().filter(|p| !is_head(p)).collect();
    let keep = 4usize.saturating_sub(head_count);
    let drop_count = rest.len().saturating_sub(keep);
    for path in &rest[..drop_count] {
        delete_marker_at(body, *path);
    }
}

/// `fixToolUseOrdering(messages)` claude.js: (1) buang teks setelah
/// tool_use di pesan assistant, (2) gabung pesan berurutan se-role
/// dengan tool_result di depan. Pesan hasil gabungan hanya membawa
/// role + content, seperti aslinya.
pub fn fix_tool_use_ordering(messages: &Json) -> Json {
    let mut messages = match messages.as_arr() {
        Some(m) => m.clone(),
        // Aslinya mengakses messages.length; non-array di luar
        // kontrak — kembalikan apa adanya.
        None => return messages.clone(),
    };
    if messages.len() <= 1 {
        return Json::Arr(messages);
    }

    for msg in messages.iter_mut() {
        let is_assistant = msg.get("role").and_then(|r| r.as_str()) == Some("assistant");
        if !is_assistant {
            continue;
        }
        let blocks = match msg.get("content").and_then(|c| c.as_arr()) {
            Some(b) => b.clone(),
            None => continue,
        };
        let has_tool_use = blocks
            .iter()
            .any(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_use"));
        if !has_tool_use {
            continue;
        }
        let mut new_content: Vec<Json> = Vec::new();
        let mut found_tool_use = false;
        for block in &blocks {
            let block_type = block.get("type").and_then(|t| t.as_str());
            if block_type == Some("tool_use") {
                found_tool_use = true;
                new_content.push(block.clone());
            } else if matches!(block_type, Some("thinking") | Some("redacted_thinking")) {
                new_content.push(block.clone());
            } else if !found_tool_use {
                new_content.push(block.clone());
            }
        }
        msg.set("content", Json::Arr(new_content));
    }

    let content_as_blocks = |msg: &Json| -> Vec<Json> {
        match msg.get("content") {
            Some(Json::Arr(blocks)) => blocks.clone(),
            other => vec![Json::obj(vec![
                ("type", Json::str("text")),
                ("text", other.cloned().unwrap_or(Json::Null)),
            ])],
        }
    };
    let is_tool_result = |b: &Json| b.get("type").and_then(|t| t.as_str()) == Some("tool_result");

    let mut merged: Vec<Json> = Vec::new();
    for msg in &messages {
        let same_role = merged
            .last()
            .map(|last| last.get("role") == msg.get("role"))
            .unwrap_or(false);
        if same_role {
            let last = merged.last_mut().expect("same_role berarti ada");
            let last_content = content_as_blocks(last);
            let msg_content = content_as_blocks(msg);
            let mut combined: Vec<Json> = Vec::new();
            combined.extend(last_content.iter().filter(|b| is_tool_result(b)).cloned());
            combined.extend(msg_content.iter().filter(|b| is_tool_result(b)).cloned());
            combined.extend(last_content.iter().filter(|b| !is_tool_result(b)).cloned());
            combined.extend(msg_content.iter().filter(|b| !is_tool_result(b)).cloned());
            last.set("content", Json::Arr(combined));
        } else {
            merged.push(Json::obj(vec![
                ("role", msg.get("role").cloned().unwrap_or(Json::Null)),
                ("content", Json::Arr(content_as_blocks(msg))),
            ]));
        }
    }
    Json::Arr(merged)
}

/// `isAdaptiveThinkingUnsupported(model)` claude.js: Haiku < 5
/// menolak thinking "adaptive"; versi bisa mengikuti "haiku"
/// (haiku-4-5) atau mendahuluinya (claude-3-5-haiku). Tanpa versi
/// = downgrade aman. Regex asli:
/// /haiku[-._]?(\d+)|(?<![\d.])(\d+)(?:[-._]\d+)?[-._]?haiku/i
/// — dipindai manual: kecocokan paling kiri menang.
pub fn is_adaptive_thinking_unsupported(model: &str) -> bool {
    let lower = model.to_lowercase();
    if !lower.contains("haiku") {
        return false;
    }
    let bytes = lower.as_bytes();
    let is_sep = |b: u8| matches!(b, b'-' | b'.' | b'_');
    let digits_at = |mut i: usize| -> Option<(usize, usize)> {
        let start = i;
        while matches!(bytes.get(i), Some(b'0'..=b'9')) {
            i += 1;
        }
        if i > start {
            Some((start, i))
        } else {
            None
        }
    };
    for pos in 0..bytes.len() {
        // Alternatif 1: haiku[-._]?(\d+)
        if lower[pos..].starts_with("haiku") {
            let mut i = pos + 5;
            if matches!(bytes.get(i), Some(&b) if is_sep(b)) {
                i += 1;
            }
            if let Some((start, end)) = digits_at(i) {
                let version: f64 = lower[start..end].parse().unwrap_or(f64::INFINITY);
                return version < 5.0;
            }
        }
        // Alternatif 2: (?<![\d.])(\d+)(?:[-._]\d+)?[-._]?haiku
        if bytes[pos].is_ascii_digit()
            && (pos == 0 || !(bytes[pos - 1].is_ascii_digit() || bytes[pos - 1] == b'.'))
        {
            if let Some((start, end)) = digits_at(pos) {
                let mut i = end;
                // (?:[-._]\d+)? — opsional, tapi regex backtracking:
                // coba dengan grup dulu, lalu tanpa.
                let mut candidates = vec![i];
                if matches!(bytes.get(i), Some(&b) if is_sep(b)) {
                    if let Some((_, group_end)) = digits_at(i + 1) {
                        candidates.insert(0, group_end);
                    }
                }
                for candidate in candidates {
                    let mut j = candidate;
                    if matches!(bytes.get(j), Some(&b) if is_sep(b)) {
                        j += 1;
                    }
                    if lower[j..].starts_with("haiku") {
                        let version: f64 =
                            lower[start..end].parse().unwrap_or(f64::INFINITY);
                        return version < 5.0;
                    }
                    i = candidate;
                    let _ = i;
                }
            }
        }
    }
    true
}

/// `hasForeignServerToolUseId(block)` claude.js: id server_tool_use
/// wajib cocok /^srvtoolu_[a-zA-Z0-9_]+$/.
fn has_foreign_server_tool_use_id(block: &Json) -> bool {
    if block.get("type").and_then(|t| t.as_str()) != Some("server_tool_use") {
        return false;
    }
    let id = js_string_or_empty(block.get("id"));
    match id.strip_prefix("srvtoolu_") {
        Some(rest) => {
            rest.is_empty()
                || !rest
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
        }
        None => true,
    }
}

/// Dekode base64 longgar ala `Buffer.from(s, "base64")` Node:
/// karakter di luar alfabet diabaikan, padding boleh hilang,
/// alfabet URL-safe (-_) diterima. Cukup untuk validasi marker.
fn base64_decode_lenient(s: &str) -> Vec<u8> {
    let mut values: Vec<u32> = Vec::new();
    for ch in s.chars() {
        let value = match ch {
            'A'..='Z' => ch as u32 - 'A' as u32,
            'a'..='z' => ch as u32 - 'a' as u32 + 26,
            '0'..='9' => ch as u32 - '0' as u32 + 52,
            '+' | '-' => 62,
            '/' | '_' => 63,
            '=' => break,
            _ => continue,
        };
        values.push(value);
    }
    let mut out = Vec::new();
    for chunk in values.chunks(4) {
        if chunk.len() >= 2 {
            out.push(((chunk[0] << 2) | (chunk[1] >> 4)) as u8);
        }
        if chunk.len() >= 3 {
            out.push((((chunk[1] & 0xF) << 4) | (chunk[2] >> 2)) as u8);
        }
        if chunk.len() >= 4 {
            out.push((((chunk[2] & 0x3) << 6) | chunk[3]) as u8);
        }
    }
    out
}

/// `stripCachePrefix` + `isValidClaudeSignature`
/// utils/claudeSignature.js: bentuk E = base64 satu lapis dengan
/// byte pertama 0x12; bentuk R = dua lapis, luar terdekode diawali
/// 'E', dalam diawali 0x12. Prefix cache "...#sig" dibuang dulu.
/// Signature non-string diperlakukan kosong (aslinya melempar untuk
/// nilai truthy non-string; di luar kontrak).
pub fn is_valid_claude_signature(raw: Option<&Json>) -> bool {
    let raw = match raw {
        Some(Json::Str(s)) => s.as_str(),
        _ => "",
    };
    let trimmed = js_trim(raw);
    let sig = match trimmed.find('#') {
        Some(idx) => js_trim(&trimmed[idx + 1..]),
        None => trimmed,
    };
    if sig.is_empty() || sig.chars().count() > 32 * 1024 * 1024 {
        return false;
    }
    match sig.chars().next() {
        Some('E') => {
            let decoded = base64_decode_lenient(sig);
            decoded.first() == Some(&0x12)
        }
        Some('R') => {
            let outer = base64_decode_lenient(sig);
            if outer.first() != Some(&0x45) {
                return false;
            }
            let inner_text = String::from_utf8_lossy(&outer);
            let inner = base64_decode_lenient(&inner_text);
            inner.first() == Some(&0x12)
        }
        _ => false,
    }
}

/// Blok thinking placeholder `buildThinkingPlaceholder(provider)`
/// untuk provider "claude": thinking "." + signature default.
/// Signature jadi parameter (aslinya konstanta config) supaya
/// fungsi ini murni dan tidak menyalin data signature ke Rust.
fn thinking_placeholder(default_signature: &str) -> Json {
    Json::obj(vec![
        ("type", Json::str("thinking")),
        ("thinking", Json::str(".")),
        ("signature", Json::str(default_signature)),
    ])
}

/// `ensureTrailingUserTurn(messages, originalLastRole)` claude.js:
/// pulihkan giliran user penutup bila pembersihan membuat body
/// berakhir di assistant padahal klien tidak mengakhirinya begitu.
pub fn ensure_trailing_user_turn(messages: &Json, original_last_role: Option<&Json>) -> Json {
    let items = match messages.as_arr() {
        Some(items) => items,
        None => return messages.clone(),
    };
    if matches!(original_last_role, Some(Json::Str(r)) if r == "assistant") {
        return messages.clone();
    }
    let ends_assistant = items
        .last()
        .and_then(|m| m.get("role"))
        .and_then(|r| r.as_str())
        == Some("assistant");
    if !ends_assistant {
        return messages.clone();
    }
    let mut out = items.clone();
    out.push(Json::obj(vec![
        ("role", Json::str("user")),
        (
            "content",
            Json::Arr(vec![Json::obj(vec![
                ("type", Json::str("text")),
                ("text", Json::str("Continue.")),
            ])]),
        ),
    ]));
    Json::Arr(out)
}

/// `normalizeClaudePassthrough(body, model)` claude.js persis:
/// downgrade thinking adaptive + effort di Haiku lama, bungkus blok
/// konten telanjang, lipat pesan system tengah percakapan ke
/// giliran tetangga, buang thinking bersignature asing dan
/// server_tool_use ber-id asing (beserta result-nya), buang blok
/// teks/thinking kosong dan pesan yang jadi kosong, lalu pulihkan
/// giliran user penutup. `default_signature` memasok konstanta
/// config yang di asli dibaca langsung.
pub fn normalize_claude_passthrough(body: &Json, model: &str, default_signature: &str) -> Json {
    if !body.is_obj() {
        return body.clone();
    }
    let mut body = body.clone();

    // 1. Downgrade adaptive thinking untuk model yang tak mendukung.
    let adaptive = body
        .get("thinking")
        .and_then(|t| t.get("type"))
        .and_then(|t| t.as_str())
        == Some("adaptive");
    if adaptive && is_adaptive_thinking_unsupported(model) {
        body.set(
            "thinking",
            Json::obj(vec![
                ("type", Json::str("enabled")),
                ("budget_tokens", Json::Num(10000.0)),
            ]),
        );
    }

    // 2. Buang effort untuk model yang sama.
    if is_adaptive_thinking_unsupported(model) {
        let has_effort = matches!(
            body.get("output_config").and_then(|o| o.get("effort")),
            Some(v) if !matches!(v, Json::Null)
        );
        if has_effort {
            if let Some(config) = body.get_mut("output_config") {
                config.delete("effort");
                let now_empty = matches!(config, Json::Obj(pairs) if pairs.is_empty());
                if now_empty {
                    body.delete("output_config");
                }
            }
        }
    }

    let original_last_role = body
        .get("messages")
        .and_then(|m| m.as_arr())
        .and_then(|a| a.last())
        .and_then(|m| m.get("role"))
        .cloned();

    // 3. Bungkus blok konten telanjang.
    if let Some(messages) = body.get_mut("messages").and_then(|m| m.as_arr_mut()) {
        for msg in messages.iter_mut() {
            normalize_message_content(msg);
        }
    }

    // 4. Lipat pesan system tengah percakapan ke giliran tetangga.
    if let Some(messages) = body.get("messages").and_then(|m| m.as_arr()).cloned() {
        let mut folded: Vec<Json> = Vec::new();
        for msg in &messages {
            if msg.get("role").and_then(|r| r.as_str()) != Some("system") {
                folded.push(msg.clone());
                continue;
            }
            let text = match msg.get("content") {
                Some(Json::Str(s)) => s.clone(),
                Some(Json::Arr(blocks)) => blocks
                    .iter()
                    .map(|b| match b {
                        Json::Str(s) => s.clone(),
                        other => js_string_or_empty(other.get("text")),
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => String::new(),
            };
            if js_trim(&text).is_empty() {
                continue;
            }
            let block = Json::obj(vec![
                ("type", Json::str("text")),
                ("text", Json::Str(text)),
            ]);
            let prev_is_user = folded
                .last()
                .and_then(|m| m.get("role"))
                .and_then(|r| r.as_str())
                == Some("user");
            if prev_is_user {
                let prev = folded.last_mut().expect("prev_is_user");
                let mut content = match prev.get("content") {
                    Some(Json::Str(s)) => vec![Json::obj(vec![
                        ("type", Json::str("text")),
                        ("text", Json::Str(s.clone())),
                    ])],
                    Some(Json::Arr(blocks)) => blocks.clone(),
                    _ => Vec::new(),
                };
                content.push(block);
                prev.set("content", Json::Arr(content));
            } else {
                folded.push(Json::obj(vec![
                    ("role", Json::str("user")),
                    ("content", Json::Arr(vec![block])),
                ]));
            }
        }
        body.set("messages", Json::Arr(folded));
    }

    // 5. Buang thinking bersignature bukan-Claude dan
    // server_tool_use ber-id asing.
    let thinking_enabled = body
        .get("thinking")
        .and_then(|t| t.get("type"))
        .and_then(|t| t.as_str())
        == Some("enabled");
    let mut dropped_server_tool_use_ids: Vec<String> = Vec::new();
    if let Some(messages) = body.get_mut("messages").and_then(|m| m.as_arr_mut()) {
        for msg in messages.iter_mut() {
            if msg.get("role").and_then(|r| r.as_str()) != Some("assistant") {
                continue;
            }
            let blocks = match msg.get("content").and_then(|c| c.as_arr()) {
                Some(b) => b.clone(),
                None => continue,
            };
            let mut has_tool_use = false;
            let mut has_kept_thinking = false;
            let mut kept: Vec<Json> = Vec::new();
            for block in &blocks {
                let block_type = block.get("type").and_then(|t| t.as_str());
                if matches!(block_type, Some("thinking") | Some("redacted_thinking")) {
                    if is_valid_claude_signature(block.get("signature")) {
                        has_kept_thinking = true;
                        kept.push(block.clone());
                    }
                    continue;
                }
                if has_foreign_server_tool_use_id(block) {
                    if let Some(id) = block.get("id") {
                        if !matches!(id, Json::Null) {
                            dropped_server_tool_use_ids.push(js_string(id));
                        }
                    }
                    continue;
                }
                if block_type == Some("tool_use") {
                    has_tool_use = true;
                }
                kept.push(block.clone());
            }
            if thinking_enabled && !has_kept_thinking && has_tool_use {
                kept.insert(0, thinking_placeholder(default_signature));
            }
            msg.set("content", Json::Arr(kept));
        }
    }

    // Result yatim dari server_tool_use yang dibuang ikut dibuang.
    if !dropped_server_tool_use_ids.is_empty() {
        if let Some(messages) = body.get_mut("messages").and_then(|m| m.as_arr_mut()) {
            for msg in messages.iter_mut() {
                let blocks = match msg.get("content").and_then(|c| c.as_arr()) {
                    Some(b) => b.clone(),
                    None => continue,
                };
                let kept: Vec<Json> = blocks
                    .iter()
                    .filter(|block| {
                        let block_type = block.get("type").and_then(|t| t.as_str());
                        let is_result = matches!(
                            block_type,
                            Some("tool_result") | Some("web_search_tool_result")
                        );
                        !(is_result
                            && dropped_server_tool_use_ids
                                .contains(&js_string_or_empty(block.get("tool_use_id"))))
                    })
                    .cloned()
                    .collect();
                if kept.len() != blocks.len() {
                    msg.set("content", Json::Arr(kept));
                }
            }
        }
    }

    // 6. Buang blok teks/thinking kosong dan pesan yang jadi kosong.
    if let Some(messages) = body.get("messages").and_then(|m| m.as_arr()).cloned() {
        let mut kept_messages: Vec<Json> = Vec::new();
        for msg in &messages {
            match msg.get("content") {
                Some(Json::Str(s)) => {
                    if !js_trim(s).is_empty() {
                        kept_messages.push(msg.clone());
                    }
                }
                Some(Json::Arr(blocks)) => {
                    let kept_blocks: Vec<Json> = blocks
                        .iter()
                        .filter(|block| {
                            let block_type = block.get("type").and_then(|t| t.as_str());
                            let empty_text = block_type == Some("text")
                                && js_trim(&js_string_or_empty(block.get("text"))).is_empty();
                            let empty_thinking = block_type == Some("thinking")
                                && js_trim(&js_string_or_empty(block.get("thinking"))).is_empty();
                            !empty_text && !empty_thinking
                        })
                        .cloned()
                        .collect();
                    if !kept_blocks.is_empty() {
                        let mut msg = msg.clone();
                        msg.set("content", Json::Arr(kept_blocks));
                        kept_messages.push(msg);
                    }
                }
                _ => kept_messages.push(msg.clone()),
            }
        }
        let with_trailing =
            ensure_trailing_user_turn(&Json::Arr(kept_messages), original_last_role.as_ref());
        body.set("messages", with_trailing);
    }

    body
}

/// `markLastCacheableBlock(msg)` claude.js: breakpoint 5m di blok
/// terakhir yang menerima cache_control.
fn mark_last_cacheable_block(msg: &mut Json) -> bool {
    let blocks = match msg.get_mut("content").and_then(|c| c.as_arr_mut()) {
        Some(b) => b,
        None => return false,
    };
    for block in blocks.iter_mut().rev() {
        if !block.is_obj() {
            continue;
        }
        let block_type = block.get("type").and_then(|t| t.as_str());
        if matches!(block_type, Some("thinking") | Some("redacted_thinking")) {
            continue;
        }
        block.set(
            "cache_control",
            Json::obj(vec![("type", Json::str("ephemeral"))]),
        );
        return true;
    }
    false
}

/// `markFinalToolResults(body)` claude.js: breakpoint 5m di
/// tool_result giliran user terakhir bila anggaran marker muat.
fn mark_final_tool_results(body: &mut Json) -> bool {
    let (is_user, has_tool_result, has_marker) = match body
        .get("messages")
        .and_then(|m| m.as_arr())
        .and_then(|a| a.last())
    {
        Some(last) => {
            let blocks = last.get("content").and_then(|c| c.as_arr());
            (
                last.get("role").and_then(|r| r.as_str()) == Some("user"),
                blocks
                    .map(|b| {
                        b.iter()
                            .any(|x| x.get("type").and_then(|t| t.as_str()) == Some("tool_result"))
                    })
                    .unwrap_or(false),
                blocks
                    .map(|b| b.iter().any(|x| opt_truthy(x.get("cache_control"))))
                    .unwrap_or(false),
            )
        }
        None => return false,
    };
    if !is_user || !has_tool_result || has_marker {
        return false;
    }
    if count_cache_control_blocks(body) >= 4 {
        return false;
    }
    match body
        .get_mut("messages")
        .and_then(|m| m.as_arr_mut())
        .and_then(|a| a.last_mut())
    {
        Some(last) => mark_last_cacheable_block(last),
        None => false,
    }
}

/// `anchorClaudeCache(body)` claude.js persis: jangkar ulang
/// breakpoint cache — blok system terakhir + tool terakhir yang
/// bisa di-cache di 1h, assistant terakhir di 5m, tool_result
/// final bila muat; marker klien yang melewati anggaran dipangkas.
pub fn anchor_claude_cache(body: &Json) -> Json {
    if !body.is_obj() {
        return body.clone();
    }
    let mut body = body.clone();
    if let Some(messages) = body.get_mut("messages").and_then(|m| m.as_arr_mut()) {
        for msg in messages.iter_mut() {
            normalize_message_content(msg);
        }
    }
    // Marker tidak valid dulu: defer_loading + cache_control ditolak.
    if let Some(tools) = body.get_mut("tools").and_then(|t| t.as_arr_mut()) {
        for tool in tools.iter_mut() {
            if matches!(tool.get("defer_loading"), Some(Json::Bool(true))) {
                tool.delete("cache_control");
            }
        }
    }

    // Jangkar kepala sebelum guard anggaran.
    if let Some(system) = body.get_mut("system").and_then(|s| s.as_arr_mut()) {
        let system_len = system.len();
        let last = system_len.saturating_sub(1);
        for (i, block) in system.iter_mut().enumerate() {
            if !block.is_obj() {
                continue;
            }
            if i == last && system_len > 0 {
                block.set(
                    "cache_control",
                    Json::obj(vec![
                        ("type", Json::str("ephemeral")),
                        ("ttl", Json::str("1h")),
                    ]),
                );
            } else {
                block.delete("cache_control");
            }
        }
    }
    if body.get("tools").map(|t| t.as_arr().is_some()).unwrap_or(false) {
        let last = last_cacheable_tool_index(body.get("tools").expect("ada"));
        if let Some(tools) = body.get_mut("tools").and_then(|t| t.as_arr_mut()) {
            for (i, tool) in tools.iter_mut().enumerate() {
                if last >= 0 && i == last as usize {
                    tool.set(
                        "cache_control",
                        Json::obj(vec![
                            ("type", Json::str("ephemeral")),
                            ("ttl", Json::str("1h")),
                        ]),
                    );
                } else {
                    tool.delete("cache_control");
                }
            }
        }
    }

    if count_cache_control_blocks(&body) >= 4 {
        cap_cache_control_blocks(&mut body);
        return body;
    }

    if body.get("messages").map(|m| m.as_arr().is_some()).unwrap_or(false) {
        let mut anchored = false;
        let message_count = body
            .get("messages")
            .and_then(|m| m.as_arr())
            .map(|a| a.len())
            .unwrap_or(0);
        for i in (0..message_count).rev() {
            let (is_array_content, is_assistant) = {
                let msg = &body.get("messages").and_then(|m| m.as_arr()).expect("ada")[i];
                (
                    msg.get("content").map(|c| c.as_arr().is_some()).unwrap_or(false),
                    msg.get("role").and_then(|r| r.as_str()) == Some("assistant"),
                )
            };
            if !is_array_content {
                continue;
            }
            if let Some(blocks) = body
                .get_mut("messages")
                .and_then(|m| m.as_arr_mut())
                .and_then(|a| a.get_mut(i))
                .and_then(|msg| msg.get_mut("content"))
                .and_then(|c| c.as_arr_mut())
            {
                for block in blocks.iter_mut() {
                    block.delete("cache_control");
                }
            }
            if anchored || !is_assistant {
                continue;
            }
            if let Some(msg) = body
                .get_mut("messages")
                .and_then(|m| m.as_arr_mut())
                .and_then(|a| a.get_mut(i))
            {
                anchored = mark_last_cacheable_block(msg);
            }
        }
        if !anchored {
            for i in (0..message_count).rev() {
                if anchored {
                    break;
                }
                if let Some(msg) = body
                    .get_mut("messages")
                    .and_then(|m| m.as_arr_mut())
                    .and_then(|a| a.get_mut(i))
                {
                    anchored = mark_last_cacheable_block(msg);
                }
            }
        }
        mark_final_tool_results(&mut body);
    }

    body
}

/// `hoistToolResultImages(body)` claude.js: gambar di dalam
/// tool_result dipindah keluar jadi konten user sesudahnya (dengan
/// label teks), karena endpoint Anthropic-compatible non-Anthropic
/// membuang gambar di dalam tool result diam-diam.
pub fn hoist_tool_result_images(body: &Json) -> Json {
    let messages = match body.get("messages").and_then(|m| m.as_arr()) {
        Some(m) => m.clone(),
        None => return body.clone(),
    };
    let mut touched = false;
    let mut out_messages: Vec<Json> = Vec::with_capacity(messages.len());
    for msg in &messages {
        let is_user = msg.get("role").and_then(|r| r.as_str()) == Some("user");
        let blocks = msg.get("content").and_then(|c| c.as_arr());
        if !is_user || blocks.is_none() {
            out_messages.push(msg.clone());
            continue;
        }
        let blocks = blocks.expect("dicek di atas");
        let mut hoisted: Vec<Json> = Vec::new();
        let mut content: Vec<Json> = Vec::with_capacity(blocks.len());
        for block in blocks {
            let inner = block.get("content").and_then(|c| c.as_arr());
            let is_tool_result =
                block.get("type").and_then(|t| t.as_str()) == Some("tool_result");
            if !is_tool_result || inner.is_none() {
                content.push(block.clone());
                continue;
            }
            let inner = inner.expect("dicek di atas");
            let images: Vec<Json> = inner
                .iter()
                .filter(|c| c.get("type").and_then(|t| t.as_str()) == Some("image"))
                .cloned()
                .collect();
            if images.is_empty() {
                content.push(block.clone());
                continue;
            }
            let rest: Vec<Json> = inner
                .iter()
                .filter(|c| c.get("type").and_then(|t| t.as_str()) != Some("image"))
                .cloned()
                .collect();
            hoisted.push(Json::obj(vec![
                ("type", Json::str("text")),
                (
                    "text",
                    Json::Str(format!(
                        "[Image from tool result {}]",
                        js_string_or_empty(block.get("tool_use_id"))
                    )),
                ),
            ]));
            hoisted.extend(images);
            let mut new_block = block.clone();
            new_block.set(
                "content",
                if rest.is_empty() {
                    Json::Arr(vec![Json::obj(vec![
                        ("type", Json::str("text")),
                        ("text", Json::str("(image attached below)")),
                    ])])
                } else {
                    Json::Arr(rest)
                },
            );
            content.push(new_block);
        }
        if hoisted.is_empty() {
            out_messages.push(msg.clone());
        } else {
            touched = true;
            content.extend(hoisted);
            let mut new_msg = msg.clone();
            new_msg.set("content", Json::Arr(content));
            out_messages.push(new_msg);
        }
    }
    if touched {
        let mut out = body.clone();
        out.set("messages", Json::Arr(out_messages));
        out
    } else {
        body.clone()
    }
}

// ─── gemini.js ───────────────────────────────────────────────────────────

/// `UNSUPPORTED_SCHEMA_CONSTRAINTS` gemini.js: kata kunci JSON
/// Schema yang dibuang untuk Antigravity/Gemini.
pub const UNSUPPORTED_SCHEMA_CONSTRAINTS: &[&str] = &[
    "minLength", "maxLength", "exclusiveMinimum", "exclusiveMaximum",
    "minItems", "maxItems", "format", "multipleOf",
    "uniqueItems", "contains",
    "unevaluatedProperties", "unevaluatedItems", "contentSchema",
    "prefixItems", "additionalItems",
    "default", "examples",
    "$schema", "$defs", "definitions", "const", "$ref", "$comment",
    "deprecated", "readOnly", "writeOnly",
    "additionalProperties", "propertyNames", "patternProperties", "enumDescriptions",
    "anyOf", "oneOf", "allOf", "not",
    "dependencies", "dependentSchemas", "dependentRequired",
    "title", "optional", "~optional", "if", "then", "else",
    "contentMediaType", "contentEncoding",
    "cornerRadius", "fillColor", "fontFamily", "fontSize", "fontWeight",
    "gap", "padding", "strokeColor", "strokeThickness", "textColor",
    "errorMessage", "errorMessages", "x-errorMessage", "x-errorMessages",
    "markdownDescription", "x-intellij-html-description",
    "x-taplo-info", "x-taplo", "doNotSuggest", "suggestSortText",
    "minProperties", "maxProperties",
];

/// `DEFAULT_SAFETY_SETTINGS` gemini.js sebagai nilai JSON.
pub fn default_safety_settings() -> Json {
    Json::Arr(
        [
            "HARM_CATEGORY_HATE_SPEECH",
            "HARM_CATEGORY_DANGEROUS_CONTENT",
            "HARM_CATEGORY_SEXUALLY_EXPLICIT",
            "HARM_CATEGORY_HARASSMENT",
            "HARM_CATEGORY_CIVIC_INTEGRITY",
        ]
        .iter()
        .map(|category| {
            Json::obj(vec![
                ("category", Json::str(category)),
                ("threshold", Json::str("OFF")),
            ])
        })
        .collect(),
    )
}

/// `remoteImageMimeType(url)` gemini.js: mime dari ekstensi
/// pathname URL; URL rusak jatuh ke DEFAULT_IMAGE_MIME. Parsing
/// URL disederhanakan: skema://otoritas/pathname?query#frag —
/// cukup untuk menentukan ekstensi pathname seperti `new URL`.
pub fn remote_image_mime_type(url: &str) -> &'static str {
    const DEFAULT_IMAGE_MIME: &str = "image/png";
    let pathname = match url_pathname(url) {
        Some(p) => p.to_lowercase(),
        None => return DEFAULT_IMAGE_MIME,
    };
    if pathname.ends_with(".jpg") || pathname.ends_with(".jpeg") {
        "image/jpeg"
    } else if pathname.ends_with(".webp") {
        "image/webp"
    } else if pathname.ends_with(".gif") {
        "image/gif"
    } else if pathname.ends_with(".bmp") {
        "image/bmp"
    } else {
        DEFAULT_IMAGE_MIME
    }
}

/// Pathname ala WHATWG URL secukupnya: butuh skema `x:` lalu
/// otoritas `//...` untuk skema khusus (http/https/ws/wss/ftp/
/// file); tanpa itu `new URL` melempar untuk input yang sampai ke
/// sini (hanya http/https yang diteruskan pemanggil). Persen-
/// encoding dibiarkan apa adanya seperti pathname URL.
fn url_pathname(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once(':')?;
    if scheme.is_empty()
        || !scheme.chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false)
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return None;
    }
    // Tab/newline di URL dibuang parser WHATWG; spasi di tepi di-trim.
    let rest: String = rest.chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let after_authority = match rest.strip_prefix("//") {
        Some(after) => {
            let end = after
                .find(|c| matches!(c, '/' | '?' | '#'))
                .unwrap_or(after.len());
            if end == 0 {
                return None; // otoritas kosong: new URL melempar
            }
            &after[end..]
        }
        None => return None,
    };
    let end = after_authority
        .find(|c| matches!(c, '?' | '#'))
        .unwrap_or(after_authority.len());
    Some(after_authority[..end].to_owned())
}

/// Bagian data URL `data:<mime>;base64,<data>` → (mime, data).
fn split_data_url(url: &str) -> Option<(String, String)> {
    let comma = url.find(',')?;
    let mime_part = &url[5..comma];
    let mime = mime_part.split(';').next().unwrap_or("");
    Some((mime.to_owned(), url[comma + 1..].to_owned()))
}

/// `convertOpenAIContentToParts(content)` gemini.js: konten OpenAI
/// → parts Gemini (text, inlineData untuk data URL, fileData untuk
/// gambar http/https, audio, file).
pub fn convert_open_ai_content_to_parts(content: &Json) -> Json {
    let mut parts: Vec<Json> = Vec::new();
    match content {
        Json::Str(s) => parts.push(Json::obj(vec![("text", Json::Str(s.clone()))])),
        Json::Arr(items) => {
            for item in items {
                let item_type = item.get("type").and_then(|t| t.as_str());
                match item_type {
                    Some("text") => {
                        parts.push(Json::obj(vec![(
                            "text",
                            item.get("text").cloned().unwrap_or(Json::Null),
                        )]));
                    }
                    Some("image_url") => {
                        let url = item
                            .get("image_url")
                            .and_then(|u| u.get("url"))
                            .and_then(|u| u.as_str());
                        if let Some(url) = url {
                            if url.starts_with("data:") {
                                if let Some((mime, data)) = split_data_url(url) {
                                    parts.push(Json::obj(vec![(
                                        "inlineData",
                                        Json::obj(vec![
                                            ("mime_type", Json::Str(mime)),
                                            ("data", Json::Str(data)),
                                        ]),
                                    )]));
                                }
                            } else if url.starts_with("http://") || url.starts_with("https://") {
                                parts.push(Json::obj(vec![(
                                    "fileData",
                                    Json::obj(vec![
                                        ("fileUri", Json::str(url)),
                                        (
                                            "mimeType",
                                            Json::str(remote_image_mime_type(url)),
                                        ),
                                    ]),
                                )]));
                            }
                        }
                    }
                    Some("input_audio") => {
                        let audio = item.get("input_audio");
                        if opt_truthy(audio.and_then(|a| a.get("data"))) {
                            let audio = audio.expect("data truthy");
                            let format = match audio.get("format") {
                                Some(f) if f.truthy() => js_string(f),
                                _ => "wav".to_owned(),
                            };
                            let mime = if format == "mp3" {
                                "audio/mpeg".to_owned()
                            } else {
                                format!("audio/{format}")
                            };
                            parts.push(Json::obj(vec![(
                                "inlineData",
                                Json::obj(vec![
                                    ("mime_type", Json::Str(mime)),
                                    (
                                        "data",
                                        audio.get("data").cloned().unwrap_or(Json::Null),
                                    ),
                                ]),
                            )]));
                        }
                    }
                    Some("audio_url") => {
                        let url = item
                            .get("audio_url")
                            .and_then(|u| u.get("url"))
                            .and_then(|u| u.as_str());
                        if let Some(url) = url {
                            if url.starts_with("data:") {
                                if let Some((mime, data)) = split_data_url(url) {
                                    parts.push(Json::obj(vec![(
                                        "inlineData",
                                        Json::obj(vec![
                                            ("mime_type", Json::Str(mime)),
                                            ("data", Json::Str(data)),
                                        ]),
                                    )]));
                                }
                            }
                        }
                    }
                    Some("file") => {
                        let data = item
                            .get("file")
                            .and_then(|f| f.get("file_data"))
                            .and_then(|d| d.as_str());
                        if let Some(url) = data {
                            if url.starts_with("data:") {
                                if let Some((mime, data)) = split_data_url(url) {
                                    parts.push(Json::obj(vec![(
                                        "inlineData",
                                        Json::obj(vec![
                                            ("mime_type", Json::Str(mime)),
                                            ("data", Json::Str(data)),
                                        ]),
                                    )]));
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    Json::Arr(parts)
}

/// `extractTextContent(content, separator)` gemini.js.
pub fn extract_text_content(content: &Json, separator: &str) -> String {
    match content {
        Json::Str(s) => s.clone(),
        Json::Arr(items) => items
            .iter()
            .filter(|c| c.get("type").and_then(|t| t.as_str()) == Some("text"))
            .map(|c| js_string_or_empty(c.get("text")))
            .collect::<Vec<_>>()
            .join(separator),
        _ => String::new(),
    }
}

/// `removeUnsupportedKeywords(obj, keywords)` gemini.js: buang kata
/// kunci tak didukung + semua field ekstensi vendor `x-`, rekursif.
fn remove_unsupported_keywords(value: &mut Json) {
    match value {
        Json::Arr(items) => {
            for item in items.iter_mut() {
                remove_unsupported_keywords(item);
            }
        }
        Json::Obj(pairs) => {
            pairs.retain(|(key, _)| {
                !UNSUPPORTED_SCHEMA_CONSTRAINTS.contains(&key.as_str())
                    && !key.starts_with("x-")
            });
            for (_, val) in pairs.iter_mut() {
                remove_unsupported_keywords(val);
            }
        }
        _ => {}
    }
}

/// `convertConstToEnum(obj)` gemini.js.
fn convert_const_to_enum(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            convert_const_to_enum(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if value.has("const") && !opt_truthy(value.get("enum")) {
        let constant = value.get("const").cloned().unwrap_or(Json::Null);
        value.set("enum", Json::Arr(vec![constant]));
        value.delete("const");
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                convert_const_to_enum(val);
            }
        }
    }
}

/// `convertEnumValuesToStrings(obj)` gemini.js: nilai enum jadi
/// string dan type dipastikan "string" bila belum ada.
fn convert_enum_values_to_strings(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            convert_enum_values_to_strings(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if let Some(Json::Arr(values)) = value.get("enum").cloned() {
        let strings: Vec<Json> = values.iter().map(|v| Json::Str(js_string(v))).collect();
        value.set("enum", Json::Arr(strings));
        if !opt_truthy(value.get("type")) {
            value.set("type", Json::str("string"));
        }
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                convert_enum_values_to_strings(val);
            }
        }
    }
}

/// `mergeAllOf(obj)` gemini.js: gabung properties/required semua
/// cabang allOf ke skema induk.
fn merge_all_of(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            merge_all_of(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if let Some(Json::Arr(branches)) = value.get("allOf").cloned() {
        let mut merged_properties: Option<Vec<(String, Json)>> = None;
        let mut merged_required: Option<Vec<Json>> = None;
        for branch in &branches {
            if opt_truthy(branch.get("properties")) {
                let slot = merged_properties.get_or_insert_with(Vec::new);
                if let Some(Json::Obj(props)) = branch.get("properties") {
                    for (key, val) in props {
                        // Object.assign: kunci sama ditimpa di posisi lama.
                        if let Some(existing) = slot.iter_mut().find(|(k, _)| k == key) {
                            existing.1 = val.clone();
                        } else {
                            slot.push((key.clone(), val.clone()));
                        }
                    }
                }
            }
            if let Some(Json::Arr(required)) = branch.get("required") {
                let slot = merged_required.get_or_insert_with(Vec::new);
                for req in required {
                    if !slot.contains(req) {
                        slot.push(req.clone());
                    }
                }
            }
        }
        value.delete("allOf");
        if let Some(props) = merged_properties {
            // {...obj.properties, ...merged.properties}
            let mut combined: Vec<(String, Json)> = match value.get("properties") {
                Some(Json::Obj(existing)) => existing.clone(),
                _ => Vec::new(),
            };
            for (key, val) in props {
                if let Some(existing) = combined.iter_mut().find(|(k, _)| *k == key) {
                    existing.1 = val;
                } else {
                    combined.push((key, val));
                }
            }
            value.set("properties", Json::Obj(combined));
        }
        if let Some(required) = merged_required {
            let mut combined: Vec<Json> = match value.get("required") {
                Some(Json::Arr(existing)) => existing.clone(),
                _ => Vec::new(),
            };
            combined.extend(required);
            value.set("required", Json::Arr(combined));
        }
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                merge_all_of(val);
            }
        }
    }
}

/// `selectBest(items)` gemini.js: skor object 3, array 2, tipe
/// non-null lain 1; seri dimenangkan yang lebih dulu.
fn select_best(items: &[Json]) -> usize {
    let mut best_idx = 0;
    let mut best_score = -1i64;
    for (i, item) in items.iter().enumerate() {
        let item_type = item.get("type").and_then(|t| t.as_str());
        let score = if item_type == Some("object") || opt_truthy(item.get("properties")) {
            3
        } else if item_type == Some("array") || opt_truthy(item.get("items")) {
            2
        } else if item_type.map(|t| t != "null").unwrap_or(false) {
            1
        } else {
            0
        };
        if score > best_score {
            best_score = score;
            best_idx = i;
        }
    }
    best_idx
}

/// `flattenAnyOfOneOf(obj)` gemini.js: pilih cabang terbaik
/// anyOf/oneOf (non-null) dan Object.assign ke induk.
fn flatten_any_of_one_of(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            flatten_any_of_one_of(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    for key in ["anyOf", "oneOf"] {
        if let Some(Json::Arr(branches)) = value.get(key).cloned() {
            if branches.is_empty() {
                continue;
            }
            let non_null: Vec<Json> = branches
                .iter()
                .filter(|s| {
                    !matches!(s, Json::Null)
                        && s.get("type").and_then(|t| t.as_str()) != Some("null")
                })
                .cloned()
                .collect();
            if non_null.is_empty() {
                continue;
            }
            let selected = non_null[select_best(&non_null)].clone();
            value.delete(key);
            if let Json::Obj(selected_pairs) = selected {
                for (k, v) in selected_pairs {
                    value.set(&k, v);
                }
            }
        }
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                flatten_any_of_one_of(val);
            }
        }
    }
}

/// `flattenTypeArrays(obj)` gemini.js: type array (mis.
/// ["string","null"]) diratakan ke satu tipe terbaik.
fn flatten_type_arrays(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            flatten_type_arrays(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if let Some(Json::Arr(types)) = value.get("type").cloned() {
        let non_null: Vec<&Json> = types
            .iter()
            .filter(|t| t.as_str() != Some("null"))
            .collect();
        let chosen: Json = if non_null.is_empty() {
            Json::str("string")
        } else if non_null.len() == 1 {
            non_null[0].clone()
        } else {
            let has = |name: &str| non_null.iter().any(|t| t.as_str() == Some(name));
            let items_nonempty = match value.get("items") {
                Some(items) if items.is_obj() => {
                    matches!(items, Json::Obj(pairs) if !pairs.is_empty())
                        && opt_truthy(items.get("type"))
                }
                _ => false,
            };
            if opt_truthy(value.get("properties")) && has("object") {
                Json::str("object")
            } else if items_nonempty && has("array") {
                Json::str("array")
            } else if has("string") {
                Json::str("string")
            } else if has("number") {
                Json::str("number")
            } else if has("integer") {
                Json::str("integer")
            } else if has("boolean") {
                Json::str("boolean")
            } else {
                non_null[0].clone()
            }
        };
        value.set("type", chosen);
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                flatten_type_arrays(val);
            }
        }
    }
}

/// `ensureObjectType(obj)` gemini.js: properties tanpa type
/// dianggap object.
fn ensure_object_type(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            ensure_object_type(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if opt_truthy(value.get("properties")) && !opt_truthy(value.get("type")) {
        value.set("type", Json::str("object"));
    }
    if let Json::Obj(pairs) = value {
        for (key, val) in pairs.iter_mut() {
            if !val.is_obj() && !matches!(val, Json::Arr(_)) {
                continue;
            }
            if key == "properties" && val.is_obj() {
                if let Json::Obj(props) = val {
                    for (_, sub) in props.iter_mut() {
                        ensure_object_type(sub);
                    }
                }
            } else {
                ensure_object_type(val);
            }
        }
    }
}

/// `convertPrefixItems(obj)` gemini.js: tuple prefixItems jadi
/// items (satu varian langsung, banyak varian jadi anyOf).
fn convert_prefix_items(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            convert_prefix_items(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if let Some(Json::Arr(prefix)) = value.get("prefixItems").cloned() {
        if !prefix.is_empty() {
            let variants: Vec<Json> = prefix
                .iter()
                .filter(|s| {
                    !matches!(s, Json::Null)
                        && s.get("type").and_then(|t| t.as_str()) != Some("null")
                })
                .cloned()
                .collect();
            if !opt_truthy(value.get("items")) && variants.len() == 1 {
                value.set("items", variants[0].clone());
            } else if !opt_truthy(value.get("items")) && variants.len() > 1 {
                value.set(
                    "items",
                    Json::obj(vec![("anyOf", Json::Arr(variants))]),
                );
            }
            value.delete("prefixItems");
        }
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                convert_prefix_items(val);
            }
        }
    }
}

/// Isi placeholder items untuk skema array (dipakai ensureArrayItems
/// dan enforceTypeConstraints dengan logika identik di aslinya).
fn ensure_items_shape(schema: &mut Json) {
    let needs_placeholder = match schema.get("items") {
        None => true,
        Some(items) => {
            !items.is_obj() || matches!(items, Json::Obj(pairs) if pairs.is_empty())
        }
    };
    if needs_placeholder {
        schema.set("items", Json::obj(vec![("type", Json::str("string"))]));
        return;
    }
    let items = schema.get("items").expect("ada").clone();
    if !opt_truthy(items.get("type")) {
        let inferred = if opt_truthy(items.get("properties")) {
            "object"
        } else if opt_truthy(items.get("items")) {
            "array"
        } else {
            "string"
        };
        if let Some(items_mut) = schema.get_mut("items") {
            items_mut.set("type", Json::str(inferred));
        }
    }
}

/// `ensureArrayItems(obj)` gemini.js.
fn ensure_array_items(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            ensure_array_items(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if value.get("type").and_then(|t| t.as_str()) == Some("array") {
        ensure_items_shape(value);
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                ensure_array_items(val);
            }
        }
    }
}

/// `enforceTypeConstraints(obj)` gemini.js: predikat proto Gemini —
/// items hanya untuk array, properties/required hanya untuk object.
/// Rekursi anak DULU, baru induk (urutan asli).
fn enforce_type_constraints(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            enforce_type_constraints(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                enforce_type_constraints(val);
            }
        }
    }
    if value.get("type").and_then(|t| t.as_str()) == Some("array") {
        value.delete("properties");
        value.delete("required");
        ensure_items_shape(value);
    } else {
        value.delete("items");
    }
    if value.get("type").and_then(|t| t.as_str()) != Some("object") {
        value.delete("properties");
        value.delete("required");
    }
}

/// `cleanupRequired` di dalam cleanJSONSchemaForAntigravity:
/// required hanya boleh menyebut field yang ada di properties.
fn cleanup_required(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            cleanup_required(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    let required = match value.get("required") {
        Some(Json::Arr(r)) => Some(r.clone()),
        _ => None,
    };
    if let Some(required) = required {
        if let Some(properties) = value.get("properties").cloned() {
            if properties.is_obj() {
                let valid: Vec<Json> = required
                    .iter()
                    .filter(|field| match field.as_str() {
                        Some(name) => properties.has(name),
                        None => false,
                    })
                    .cloned()
                    .collect();
                if valid.is_empty() {
                    value.delete("required");
                } else {
                    value.set("required", Json::Arr(valid));
                }
            }
        }
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                cleanup_required(val);
            }
        }
    }
}

/// `addPlaceholders` di dalam cleanJSONSchemaForAntigravity: skema
/// object kosong diberi properti placeholder "reason".
fn add_placeholders(value: &mut Json) {
    // Array diteruskan ke elemennya seperti Object.values JS.
    if let Json::Arr(items) = value {
        for item in items.iter_mut() {
            add_placeholders(item);
        }
        return;
    }
    if !value.is_obj() {
        return;
    }
    let placeholder_properties = || {
        Json::obj(vec![(
            "reason",
            Json::obj(vec![
                ("type", Json::str("string")),
                (
                    "description",
                    Json::str("Brief explanation of why you are calling this tool"),
                ),
            ]),
        )])
    };
    let is_empty = matches!(value, Json::Obj(pairs) if pairs.is_empty());
    if is_empty {
        value.set("type", Json::str("object"));
        value.set("properties", placeholder_properties());
        value.set("required", Json::Arr(vec![Json::str("reason")]));
        return;
    }
    if value.get("type").and_then(|t| t.as_str()) == Some("object") {
        let properties_empty = match value.get("properties") {
            None => true,
            Some(Json::Obj(pairs)) => pairs.is_empty(),
            Some(_) => false,
        };
        if properties_empty {
            value.set("properties", placeholder_properties());
            value.set("required", Json::Arr(vec![Json::str("reason")]));
        }
    }
    if let Json::Obj(pairs) = value {
        for (_, val) in pairs.iter_mut() {
            if val.is_obj() || matches!(val, Json::Arr(_)) {
                add_placeholders(val);
            }
        }
    }
}

/// `cleanJSONSchemaForAntigravity(schema)` gemini.js persis, enam
/// fase: const→enum + enum string, ratakan allOf/prefixItems/
/// anyOf/oneOf/type-array, inferensi type object + items array,
/// buang kata kunci tak didukung, bersihkan required, placeholder
/// object kosong, tegakkan predikat tipe proto.
pub fn clean_json_schema_for_antigravity(schema: &Json) -> Json {
    if !schema.is_obj() && !matches!(schema, Json::Arr(_)) {
        return schema.clone();
    }
    if matches!(schema, Json::Null) {
        return schema.clone();
    }
    let mut cleaned = schema.clone();
    convert_const_to_enum(&mut cleaned);
    convert_enum_values_to_strings(&mut cleaned);
    merge_all_of(&mut cleaned);
    convert_prefix_items(&mut cleaned);
    flatten_any_of_one_of(&mut cleaned);
    flatten_type_arrays(&mut cleaned);
    ensure_object_type(&mut cleaned);
    ensure_array_items(&mut cleaned);
    remove_unsupported_keywords(&mut cleaned);
    cleanup_required(&mut cleaned);
    add_placeholders(&mut cleaned);
    enforce_type_constraints(&mut cleaned);
    cleaned
}

/// `sanitizeFunctionResponsePayload(value)` gemini.js: ganti nama
/// kunci reserved `$ref` → `_ref` rekursif.
pub fn sanitize_function_response_payload(value: &Json) -> Json {
    match value {
        Json::Arr(items) => Json::Arr(
            items
                .iter()
                .map(sanitize_function_response_payload)
                .collect(),
        ),
        Json::Obj(pairs) => Json::Obj(
            pairs
                .iter()
                .map(|(key, val)| {
                    let key = if key == "$ref" { "_ref" } else { key.as_str() };
                    (key.to_owned(), sanitize_function_response_payload(val))
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

fn sanitize_function_response_part(part: &Json) -> Json {
    let response = part
        .get("functionResponse")
        .and_then(|fr| fr.get("response"));
    match response {
        Some(r) if r.is_obj() || matches!(r, Json::Arr(_)) => {
            let mut out = part.clone();
            if let Some(fr) = out.get_mut("functionResponse") {
                fr.set("response", sanitize_function_response_payload(r));
            }
            out
        }
        _ => part.clone(),
    }
}

/// `isGemini4Model(model)` providers/capabilities.js:
/// /(?:^|\/)gemini-4(?:$|[-.])/i atas String(model || "").
pub fn is_gemini4_model(model: &str) -> bool {
    let lower = model.to_lowercase();
    let bytes = lower.as_bytes();
    for pos in 0..bytes.len() {
        if pos > 0 && bytes[pos - 1] != b'/' {
            continue;
        }
        if lower[pos..].starts_with("gemini-4") {
            let after = pos + 8;
            if after == bytes.len() || matches!(bytes[after], b'-' | b'.') {
                return true;
            }
        }
    }
    false
}

/// `normalizeGeminiContents(contents, model)` gemini.js: gabung
/// pesan se-role berurutan, buang part kosong, pastikan giliran
/// user di awal dan akhir (functionResponse sintetis bila model
/// berakhir dengan functionCall), sanitasi payload functionResponse,
/// dan untuk Gemini 4 functionResponse dipindah ke ekor giliran.
pub fn normalize_gemini_contents(contents: &Json, model: Option<&Json>) -> Json {
    let model_str = match model {
        Some(m) if m.truthy() => js_string(m),
        _ => String::new(),
    };
    let fr_last = is_gemini4_model(&model_str);
    let items: Vec<Json> = match contents.as_arr() {
        Some(a) => a.clone(),
        None => Vec::new(),
    };
    let mut out: Vec<Json> = Vec::new();
    for content in &items {
        let role = content.get("role");
        let parts = content.get("parts").and_then(|p| p.as_arr());
        if !opt_truthy(role) || parts.is_none() {
            continue;
        }
        let parts: Vec<Json> = parts
            .expect("dicek")
            .iter()
            .filter(|p| !matches!(p, Json::Null) && matches!(p, Json::Obj(pairs) if !pairs.is_empty()))
            .map(sanitize_function_response_part)
            .collect();
        if parts.is_empty() {
            continue;
        }
        let same_role = out
            .last()
            .map(|last| last.get("role") == role)
            .unwrap_or(false);
        if same_role {
            let last = out.last_mut().expect("same_role");
            if let Some(Json::Arr(existing)) = last.get_mut("parts") {
                existing.extend(parts);
                if fr_last {
                    let responses: Vec<Json> = existing
                        .iter()
                        .filter(|p| opt_truthy(p.get("functionResponse")))
                        .cloned()
                        .collect();
                    if !responses.is_empty() {
                        let mut reordered: Vec<Json> = existing
                            .iter()
                            .filter(|p| !opt_truthy(p.get("functionResponse")))
                            .cloned()
                            .collect();
                        reordered.extend(responses);
                        *existing = reordered;
                    }
                }
            }
        } else {
            let mut entry = content.clone();
            entry.set("parts", Json::Arr(parts));
            out.push(entry);
        }
    }
    if !out.is_empty()
        && out[0].get("role").and_then(|r| r.as_str()) != Some("user")
    {
        out.insert(
            0,
            Json::obj(vec![
                ("role", Json::str("user")),
                (
                    "parts",
                    Json::Arr(vec![Json::obj(vec![("text", Json::str("..."))])]),
                ),
            ]),
        );
    }
    if !out.is_empty()
        && out
            .last()
            .and_then(|m| m.get("role"))
            .and_then(|r| r.as_str())
            == Some("model")
    {
        let fn_calls: Vec<Json> = out
            .last()
            .and_then(|m| m.get("parts"))
            .and_then(|p| p.as_arr())
            .map(|parts| {
                parts
                    .iter()
                    .filter(|p| opt_truthy(p.get("functionCall")))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if !fn_calls.is_empty() {
            let responses: Vec<Json> = fn_calls
                .iter()
                .map(|part| {
                    let call = part.get("functionCall").cloned().unwrap_or(Json::Null);
                    let name = match call.get("name") {
                        Some(n) if n.truthy() => n.clone(),
                        _ => Json::str("tool"),
                    };
                    let mut fr = Json::obj(vec![
                        ("name", name),
                        (
                            "response",
                            Json::obj(vec![("result", Json::str("Continue."))]),
                        ),
                    ]);
                    if opt_truthy(call.get("id")) {
                        fr.set("id", call.get("id").cloned().unwrap_or(Json::Null));
                    }
                    Json::obj(vec![("functionResponse", fr)])
                })
                .collect();
            out.push(Json::obj(vec![
                ("role", Json::str("user")),
                ("parts", Json::Arr(responses)),
            ]));
        } else {
            out.push(Json::obj(vec![
                ("role", Json::str("user")),
                (
                    "parts",
                    Json::Arr(vec![Json::obj(vec![(
                        "text",
                        Json::str("Continue."),
                    )])]),
                ),
            ]));
        }
    }
    Json::Arr(out)
}

// ─── concerns/finishReason.js ────────────────────────────────────────────

/// `toOpenAIFinish(reason, format)` finishReason.js: stop/finish
/// reason upstream → finish_reason OpenAI.
pub fn to_open_ai_finish(reason: Option<&Json>, format: Option<&Json>) -> Json {
    let reason_str = reason.and_then(|r| r.as_str());
    match format.and_then(|f| f.as_str()) {
        Some("claude") => Json::str(match reason_str {
            Some("max_tokens") => "length",
            Some("tool_use") => "tool_calls",
            Some("refusal") => "content_filter",
            // end_turn, stop_sequence, dan sisanya.
            _ => "stop",
        }),
        Some("commandcode") => match reason_str {
            Some("stop") => Json::str("stop"),
            Some("length") => Json::str("length"),
            Some("tool-calls") | Some("tool_use") => Json::str("tool_calls"),
            Some("content-filter") => Json::str("content_filter"),
            Some("error") => Json::str("stop"),
            _ => match reason {
                Some(r) if r.truthy() => r.clone(),
                _ => Json::str("stop"),
            },
        },
        Some("gemini") => {
            // String(reason).toUpperCase() — reason hilang jadi
            // "UNDEFINED" di JS dan jatuh ke default stop.
            let upper = match reason {
                Some(r) => js_string(r).to_uppercase(),
                None => "UNDEFINED".to_owned(),
            };
            Json::str(match upper.as_str() {
                "MAX_TOKENS" => "length",
                "SAFETY" | "RECITATION" | "BLOCKLIST" | "PROHIBITED_CONTENT" => {
                    "content_filter"
                }
                _ => "stop",
            })
        }
        Some("kiro") | Some("ollama") => Json::str(match reason_str {
            Some("tool_calls") | Some("tool_use") => "tool_calls",
            Some("length") | Some("max_tokens") => "length",
            _ => "stop",
        }),
        _ => match reason {
            Some(r) if r.truthy() => r.clone(),
            _ => Json::str("stop"),
        },
    }
}

/// `fromOpenAIFinish(reason, format)` finishReason.js:
/// finish_reason OpenAI → stop reason upstream. Format selain
/// claude mengembalikan reason apa adanya (bisa undefined).
pub fn from_open_ai_finish(reason: Option<&Json>, format: Option<&Json>) -> Option<Json> {
    if format.and_then(|f| f.as_str()) == Some("claude") {
        return Some(Json::str(match reason.and_then(|r| r.as_str()) {
            Some("length") => "max_tokens",
            Some("tool_calls") => "tool_use",
            Some("content_filter") => "refusal",
            _ => "end_turn",
        }));
    }
    reason.cloned()
}

// ─── Pivot request OpenAI -> Claude/Gemini/Antigravity ──────────────────
//
// Port `open-sse/translator/request/openai-to-claude.js` +
// `openai-to-gemini.js` (batch pivot #1, 18 Des 2026; spec
// docs/rust-translator-pivot-batch1-spec.md). Entropi/state tetap
// milik JS dan dipasok eksplisit: ceiling model, system prompt
// Claude, signature default, cached thought signature per id, dan
// project/request/session envelope yang sudah di-resolve JS.
// `None` = bentuk tidak dicerminkan persis (JS akan melempar atau
// mengkoersi di luar JSON) -> wrapper jatuh ke fallback JS asli,
// tidak pernah menebak. Kunci yang di JS bernilai undefined
// dihilangkan (JSON.stringify pun menghilangkannya).

fn pivot_role(msg: &Json) -> Option<&str> {
    msg.get("role").and_then(|r| r.as_str())
}

/// Set kunci hanya bila nilainya ada (undefined JS hilang di JSON).
fn pivot_set_opt(obj: &mut Json, key: &str, value: Option<Json>) {
    if let Some(v) = value {
        obj.set(key, v);
    }
}

/// `JSON.stringify(v, null, 2)` untuk nilai JSON.
fn stringify_pretty(value: &Json, indent: usize) -> String {
    match value {
        Json::Arr(items) => {
            if items.is_empty() {
                return "[]".to_owned();
            }
            let pad = "  ".repeat(indent + 1);
            let close_pad = "  ".repeat(indent);
            let inner: Vec<String> = items
                .iter()
                .map(|item| format!("{pad}{}", stringify_pretty(item, indent + 1)))
                .collect();
            format!("[\n{}\n{close_pad}]", inner.join(",\n"))
        }
        Json::Obj(pairs) => {
            if pairs.is_empty() {
                return "{}".to_owned();
            }
            let pad = "  ".repeat(indent + 1);
            let close_pad = "  ".repeat(indent);
            let inner: Vec<String> = pairs
                .iter()
                .map(|(key, val)| {
                    let mut k = String::new();
                    write_json_string(&mut k, key);
                    format!("{pad}{k}: {}", stringify_pretty(val, indent + 1))
                })
                .collect();
            format!("{{\n{}\n{close_pad}}}", inner.join(",\n"))
        }
        other => stringify_json(other),
    }
}

/// `stripAnthropicBillingHeader(text)` concerns/message.js:
/// buang baris header billing di awal (case-insensitive).
fn strip_anthropic_billing_header(text: &str) -> String {
    const PREFIX: &str = "x-anthropic-billing-header:";
    let head: String = text.chars().take(PREFIX.len()).collect();
    if head.len() == PREFIX.len() && head.eq_ignore_ascii_case(PREFIX) {
        let rest = &text[head.len()..];
        let line_end = rest.find('\n').unwrap_or(rest.len());
        let mut after = &rest[line_end..];
        if after.starts_with('\n') {
            after = &after[1..];
        }
        // Regex asli: [^\n]* menelan \r sebelum \n juga.
        return after.to_owned();
    }
    text.to_owned()
}

/// `parseDataUri(url)` concerns/image.js.
fn parse_data_uri(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("data:")?;
    let semi = rest.find(';')?;
    if semi == 0 {
        return None;
    }
    let mime = &rest[..semi];
    let data = rest[semi..].strip_prefix(";base64,")?;
    if data.is_empty() {
        return None;
    }
    Some((mime.to_owned(), data.to_owned()))
}

/// `safeParseJSON(str, fallback=str)` concerns/json.js.
fn safe_parse_json_or_self(value: &Json) -> Json {
    match value {
        Json::Str(s) => parse_json(s).unwrap_or_else(|| value.clone()),
        other => other.clone(),
    }
}

/// `tryParseJSON(str)` = safeParseJSON(str, null); non-string
/// diteruskan apa adanya. `None` di sini = undefined JS.
fn try_parse_json(value: Option<&Json>) -> Option<Json> {
    match value {
        None => None,
        Some(Json::Str(s)) => Some(parse_json(s).unwrap_or(Json::Null)),
        Some(other) => Some(other.clone()),
    }
}

/// Pesan harus objek; bentuk lain di JS melempar / berkoersi aneh.
fn pivot_messages(body: &Json) -> Option<Option<Vec<Json>>> {
    match body.get("messages") {
        None => Some(None),
        Some(Json::Arr(items)) => {
            if items.iter().all(|m| m.is_obj()) {
                Some(Some(items.clone()))
            } else {
                None
            }
        }
        Some(_) => Some(None),
    }
}

/// Part konten array harus objek (part.type di JS melempar untuk
/// null; untuk primitif lain hasilnya undefined dan part dilewati —
/// bentuk itu jatuh ke fallback supaya tidak ditebak).
fn pivot_parts(content: &Json) -> Option<Vec<Json>> {
    match content {
        Json::Arr(items) if items.iter().all(|p| p.is_obj()) => Some(items.clone()),
        _ => None,
    }
}

fn pivot_extract_text(content: Option<&Json>, separator: &str) -> Option<String> {
    match content {
        Some(Json::Arr(_)) => {
            let parts = pivot_parts(content.expect("array"))?;
            Some(extract_text_content(&Json::Arr(parts), separator))
        }
        Some(other) => Some(extract_text_content(other, separator)),
        None => Some(String::new()),
    }
}

// ─── OpenAI -> Claude ────────────────────────────────────────────────────

fn pivot_tool_result_is_error(source: &Json) -> bool {
    if matches!(source.get("is_error"), Some(Json::Bool(true))) {
        return true;
    }
    source.get("status").and_then(|s| s.as_str()) == Some("error")
}

fn pivot_tool_result_block(tool_use_id: Option<Json>, content: Option<Json>, source: &Json) -> Json {
    let mut block = Json::obj(vec![("type", Json::str("tool_result"))]);
    pivot_set_opt(&mut block, "tool_use_id", tool_use_id);
    pivot_set_opt(&mut block, "content", content);
    block.set("is_error", Json::Bool(pivot_tool_result_is_error(source)));
    block
}

fn pivot_convert_tool_result_content(content: Option<&Json>) -> Option<Option<Json>> {
    let content = match content {
        None => return Some(None),
        Some(c) => c,
    };
    if !matches!(content, Json::Arr(_)) {
        return Some(Some(content.clone()));
    }
    let parts_in = pivot_parts(content)?;
    let mut parts: Vec<Json> = Vec::new();
    for part in &parts_in {
        match part.get("type").and_then(|t| t.as_str()) {
            Some("text") if opt_truthy(part.get("text")) => {
                parts.push(Json::obj(vec![
                    ("type", Json::str("text")),
                    ("text", part.get("text").cloned().unwrap_or(Json::Null)),
                ]));
            }
            Some("image_url")
                if opt_truthy(part.get("image_url"))
                    && opt_truthy(part.get("image_url").and_then(|u| u.get("url"))) =>
            {
                let url = part
                    .get("image_url")
                    .and_then(|u| u.get("url"))
                    .and_then(|u| u.as_str())?;
                if let Some((mime, data)) = parse_data_uri(url) {
                    parts.push(Json::obj(vec![
                        ("type", Json::str("image")),
                        (
                            "source",
                            Json::obj(vec![
                                ("type", Json::str("base64")),
                                ("media_type", Json::Str(mime)),
                                ("data", Json::Str(data)),
                            ]),
                        ),
                    ]));
                } else if url.starts_with("http://") || url.starts_with("https://") {
                    parts.push(Json::obj(vec![
                        ("type", Json::str("image")),
                        (
                            "source",
                            Json::obj(vec![
                                ("type", Json::str("url")),
                                ("url", Json::str(url)),
                            ]),
                        ),
                    ]));
                }
            }
            Some("image") if opt_truthy(part.get("source")) => {
                parts.push(Json::obj(vec![
                    ("type", Json::str("image")),
                    ("source", part.get("source").cloned().unwrap_or(Json::Null)),
                ]));
            }
            _ => {}
        }
    }
    if parts.is_empty() {
        Some(Some(content.clone()))
    } else {
        Some(Some(Json::Arr(parts)))
    }
}

fn pivot_claude_blocks(msg: &Json) -> Option<Vec<Json>> {
    let mut blocks: Vec<Json> = Vec::new();
    match pivot_role(msg) {
        Some("tool") => {
            let content = pivot_convert_tool_result_content(msg.get("content"))?;
            blocks.push(pivot_tool_result_block(
                msg.get("tool_call_id").cloned(),
                content,
                msg,
            ));
        }
        Some("user") => match msg.get("content") {
            Some(Json::Str(s)) => {
                if !s.is_empty() {
                    blocks.push(Json::obj(vec![
                        ("type", Json::str("text")),
                        ("text", Json::Str(s.clone())),
                    ]));
                }
            }
            Some(Json::Arr(_)) => {
                let parts = pivot_parts(msg.get("content").expect("array"))?;
                for part in &parts {
                    match part.get("type").and_then(|t| t.as_str()) {
                        Some("text") if opt_truthy(part.get("text")) => {
                            blocks.push(Json::obj(vec![
                                ("type", Json::str("text")),
                                ("text", part.get("text").cloned().unwrap_or(Json::Null)),
                            ]));
                        }
                        Some("tool_result") => {
                            blocks.push(pivot_tool_result_block(
                                part.get("tool_use_id").cloned(),
                                part.get("content").cloned(),
                                part,
                            ));
                        }
                        Some("image_url") => {
                            // part.image_url.url: JS melempar bila
                            // image_url hilang/null atau url bukan string.
                            let url = part
                                .get("image_url")
                                .and_then(|u| u.get("url"))
                                .and_then(|u| u.as_str())?;
                            if let Some((mime, data)) = parse_data_uri(url) {
                                blocks.push(Json::obj(vec![
                                    ("type", Json::str("image")),
                                    (
                                        "source",
                                        Json::obj(vec![
                                            ("type", Json::str("base64")),
                                            ("media_type", Json::Str(mime)),
                                            ("data", Json::Str(data)),
                                        ]),
                                    ),
                                ]));
                            } else if url.starts_with("http://")
                                || url.starts_with("https://")
                            {
                                blocks.push(Json::obj(vec![
                                    ("type", Json::str("image")),
                                    (
                                        "source",
                                        Json::obj(vec![
                                            ("type", Json::str("url")),
                                            ("url", Json::str(url)),
                                        ]),
                                    ),
                                ]));
                            }
                        }
                        Some("image") if opt_truthy(part.get("source")) => {
                            blocks.push(Json::obj(vec![
                                ("type", Json::str("image")),
                                ("source", part.get("source").cloned().unwrap_or(Json::Null)),
                            ]));
                        }
                        Some("file") if opt_truthy(part.get("file")) => {
                            let file_data = part
                                .get("file")
                                .and_then(|f| f.get("file_data"))
                                .and_then(|d| d.as_str());
                            if let Some((mime, data)) = file_data.and_then(parse_data_uri) {
                                if mime == "application/pdf" {
                                    blocks.push(Json::obj(vec![
                                        ("type", Json::str("document")),
                                        (
                                            "source",
                                            Json::obj(vec![
                                                ("type", Json::str("base64")),
                                                ("media_type", Json::Str(mime)),
                                                ("data", Json::Str(data)),
                                            ]),
                                        ),
                                    ]));
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        },
        Some("assistant") => {
            match msg.get("content") {
                Some(Json::Arr(_)) => {
                    let parts = pivot_parts(msg.get("content").expect("array"))?;
                    for part in &parts {
                        match part.get("type").and_then(|t| t.as_str()) {
                            Some("text") if opt_truthy(part.get("text")) => {
                                blocks.push(Json::obj(vec![
                                    ("type", Json::str("text")),
                                    ("text", part.get("text").cloned().unwrap_or(Json::Null)),
                                ]));
                            }
                            Some("tool_use") => {
                                let mut block =
                                    Json::obj(vec![("type", Json::str("tool_use"))]);
                                pivot_set_opt(&mut block, "id", part.get("id").cloned());
                                pivot_set_opt(&mut block, "name", part.get("name").cloned());
                                pivot_set_opt(&mut block, "input", part.get("input").cloned());
                                blocks.push(block);
                            }
                            Some("thinking") => {
                                blocks.push(omit_keys(part, &["cache_control"]));
                            }
                            _ => {}
                        }
                    }
                }
                Some(content) if content.truthy() => {
                    let text = match content {
                        Json::Str(s) => s.clone(),
                        _ => String::new(),
                    };
                    if !text.is_empty() {
                        blocks.push(Json::obj(vec![
                            ("type", Json::str("text")),
                            ("text", Json::Str(text)),
                        ]));
                    }
                }
                _ => {}
            }
            if let Some(Json::Arr(tool_calls)) = msg.get("tool_calls") {
                for tc in tool_calls {
                    if !tc.is_obj() {
                        return None;
                    }
                    if tc.get("type").and_then(|t| t.as_str()) == Some("function") {
                        let function = tc.get("function").filter(|f| f.is_obj())?;
                        let name = function.get("name").and_then(|n| n.as_str())?;
                        let mut block = Json::obj(vec![("type", Json::str("tool_use"))]);
                        pivot_set_opt(&mut block, "id", tc.get("id").cloned());
                        block.set("name", Json::str(name));
                        pivot_set_opt(
                            &mut block,
                            "input",
                            function.get("arguments").map(safe_parse_json_or_self),
                        );
                        blocks.push(block);
                    }
                }
            }
        }
        _ => {}
    }
    Some(blocks)
}

fn pivot_convert_tool_choice(choice: &Json) -> Json {
    match choice {
        Json::Str(s) => {
            if s == "required" {
                Json::obj(vec![("type", Json::str("any"))])
            } else {
                Json::obj(vec![("type", Json::str("auto"))])
            }
        }
        Json::Obj(_) | Json::Arr(_) => {
            if let Some(name) = choice
                .get("function")
                .and_then(|f| f.get("name"))
                .filter(|n| n.truthy())
            {
                let mut out = Json::obj(vec![("type", Json::str("tool"))]);
                out.set("name", name.clone());
                return out;
            }
            match choice.get("type").and_then(|t| t.as_str()) {
                Some("auto" | "any" | "tool" | "none") => choice.clone(),
                _ => Json::obj(vec![("type", Json::str("auto"))]),
            }
        }
        _ => Json::obj(vec![("type", Json::str("auto"))]),
    }
}

/// `openaiToClaudeRequest(model, body, stream)` persis; ceiling dan
/// system prompt dipasok JS. Mengembalikan (result, pasangan
/// _toolNameMap) — Map-nya direkonstruksi wrapper JS.
pub fn openai_to_claude_request(
    model: &str,
    body: &Json,
    stream: Option<&Json>,
    ceiling: Option<&Json>,
    system_prompt: &str,
) -> Option<(Json, Vec<(String, String)>)> {
    if !body.is_obj() {
        return None;
    }
    let mut tool_name_map: Vec<(String, String)> = Vec::new();
    let mut result = Json::obj(vec![
        ("model", Json::str(model)),
        ("max_tokens", adjust_max_tokens(body, ceiling)),
    ]);
    pivot_set_opt(&mut result, "stream", stream.cloned());
    if let Some(temperature) = body.get("temperature") {
        result.set("temperature", temperature.clone());
    }
    result.set("messages", Json::Arr(Vec::new()));
    let mut system_parts: Vec<String> = Vec::new();

    if let Some(messages) = pivot_messages(body)? {
        for msg in &messages {
            if pivot_role(msg) == Some("system") {
                let texts: Vec<String> = match msg.get("content") {
                    Some(Json::Arr(_)) => {
                        let parts = pivot_parts(msg.get("content").expect("array"))?;
                        parts
                            .iter()
                            .filter(|p| {
                                p.get("type").and_then(|t| t.as_str()) == Some("text")
                            })
                            .map(|p| match p.get("text") {
                                Some(Json::Str(s)) => strip_anthropic_billing_header(s),
                                _ => String::new(),
                            })
                            .collect()
                    }
                    Some(Json::Str(s)) => vec![strip_anthropic_billing_header(s)],
                    _ => vec![String::new()],
                };
                system_parts.extend(texts.into_iter().filter(|t| !t.is_empty()));
            }
        }

        let mut out_messages: Vec<Json> = Vec::new();
        let mut current_role: Option<&str> = None;
        let mut current_parts: Vec<Json> = Vec::new();
        for msg in messages.iter().filter(|m| pivot_role(m) != Some("system")) {
            let new_role = match pivot_role(msg) {
                Some("user" | "tool") => "user",
                _ => "assistant",
            };
            let blocks = pivot_claude_blocks(msg)?;
            let has_tool_use = blocks
                .iter()
                .any(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_use"));
            let has_tool_result = blocks
                .iter()
                .any(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_result"));

            if has_tool_result {
                let tool_results: Vec<Json> = blocks
                    .iter()
                    .filter(|b| {
                        b.get("type").and_then(|t| t.as_str()) == Some("tool_result")
                    })
                    .cloned()
                    .collect();
                let others: Vec<Json> = blocks
                    .iter()
                    .filter(|b| {
                        b.get("type").and_then(|t| t.as_str()) != Some("tool_result")
                    })
                    .cloned()
                    .collect();
                if let Some(role) = current_role {
                    if !current_parts.is_empty() {
                        out_messages.push(Json::obj(vec![
                            ("role", Json::str(role)),
                            ("content", Json::Arr(std::mem::take(&mut current_parts))),
                        ]));
                    }
                }
                if !tool_results.is_empty() {
                    out_messages.push(Json::obj(vec![
                        ("role", Json::str("user")),
                        ("content", Json::Arr(tool_results)),
                    ]));
                }
                if !others.is_empty() {
                    current_role = Some(new_role);
                    current_parts.extend(others);
                }
                continue;
            }

            if current_role != Some(new_role) {
                if let Some(role) = current_role {
                    if !current_parts.is_empty() {
                        out_messages.push(Json::obj(vec![
                            ("role", Json::str(role)),
                            ("content", Json::Arr(std::mem::take(&mut current_parts))),
                        ]));
                    }
                }
                current_role = Some(new_role);
            }
            current_parts.extend(blocks);
            if has_tool_use {
                if let Some(role) = current_role {
                    if !current_parts.is_empty() {
                        out_messages.push(Json::obj(vec![
                            ("role", Json::str(role)),
                            ("content", Json::Arr(std::mem::take(&mut current_parts))),
                        ]));
                    }
                }
            }
        }
        if let Some(role) = current_role {
            if !current_parts.is_empty() {
                out_messages.push(Json::obj(vec![
                    ("role", Json::str(role)),
                    ("content", Json::Arr(current_parts)),
                ]));
            }
        }

        // cache_control pada blok valid terakhir pesan assistant terakhir.
        for message in out_messages.iter_mut().rev() {
            if pivot_role(message) != Some("assistant") {
                continue;
            }
            let mut placed = false;
            if let Some(Json::Arr(content)) = message.get_mut("content") {
                if content.is_empty() {
                    continue;
                }
                for block in content.iter_mut().rev() {
                    if matches!(
                        block.get("type").and_then(|t| t.as_str()),
                        Some("text" | "tool_use" | "tool_result" | "image")
                    ) {
                        block.set(
                            "cache_control",
                            Json::obj(vec![("type", Json::str("ephemeral"))]),
                        );
                        placed = true;
                        break;
                    }
                }
            }
            if placed {
                break;
            }
            // JS: break sesudah pesan assistant terakhir walau tidak
            // ada blok valid (loop luar break tanpa syarat sesudah
            // menemukan assistant ber-content non-kosong).
            if matches!(message.get("content"), Some(Json::Arr(c)) if !c.is_empty()) {
                break;
            }
        }
        result.set("messages", Json::Arr(out_messages));
    }

    if let Some(response_format) = body.get("response_format").filter(|r| r.truthy()) {
        match response_format.get("type").and_then(|t| t.as_str()) {
            Some("json_schema") => {
                if let Some(schema) = response_format
                    .get("json_schema")
                    .and_then(|j| j.get("schema"))
                    .filter(|s| s.truthy())
                {
                    system_parts.push(format!(
                        "You must respond with valid JSON that strictly follows this JSON schema:\n```json\n{}\n```\nRespond ONLY with the JSON object, no other text.",
                        stringify_pretty(schema, 0)
                    ));
                }
            }
            Some("json_object") => {
                system_parts.push(
                    "You must respond with valid JSON. Respond ONLY with a JSON object, no other text."
                        .to_owned(),
                );
            }
            _ => {}
        }
    }

    let claude_code_prompt = Json::obj(vec![
        ("type", Json::str("text")),
        ("text", Json::str(system_prompt)),
    ]);
    if system_parts.is_empty() {
        result.set("system", Json::Arr(vec![claude_code_prompt]));
    } else {
        result.set(
            "system",
            Json::Arr(vec![
                claude_code_prompt,
                Json::obj(vec![
                    ("type", Json::str("text")),
                    ("text", Json::Str(system_parts.join("\n"))),
                    (
                        "cache_control",
                        Json::obj(vec![
                            ("type", Json::str("ephemeral")),
                            ("ttl", Json::str("1h")),
                        ]),
                    ),
                ]),
            ]),
        );
    }

    if let Some(Json::Arr(tools)) = body.get("tools") {
        let mut out_tools: Vec<Json> = Vec::new();
        for tool in tools {
            if !tool.is_obj() {
                return None;
            }
            let tool_type = tool.get("type");
            if opt_truthy(tool_type)
                && tool_type.and_then(|t| t.as_str()) != Some("function")
            {
                out_tools.push(tool.clone());
                continue;
            }
            let tool_data = match tool.get("function") {
                Some(f) if !matches!(f, Json::Null) => f,
                _ => tool,
            };
            if !tool_data.is_obj() {
                return None;
            }
            let original_name = tool_data.get("name").and_then(|n| n.as_str())?;
            if !tool_name_map.iter().any(|(k, _)| k == original_name) {
                tool_name_map.push((original_name.to_owned(), original_name.to_owned()));
            }
            let description = match tool_data.get("description") {
                Some(d) if d.truthy() => d.clone(),
                _ => Json::str(""),
            };
            let input_schema = match tool_data.get("parameters") {
                Some(p) if p.truthy() => p.clone(),
                _ => match tool_data.get("input_schema") {
                    Some(s) if s.truthy() => s.clone(),
                    _ => Json::obj(vec![
                        ("type", Json::str("object")),
                        ("properties", Json::obj(vec![])),
                        ("required", Json::Arr(Vec::new())),
                    ]),
                },
            };
            out_tools.push(Json::obj(vec![
                ("name", Json::str(original_name)),
                ("description", description),
                ("input_schema", input_schema),
            ]));
        }
        if let Some(last) = out_tools.last_mut() {
            last.set(
                "cache_control",
                Json::obj(vec![
                    ("type", Json::str("ephemeral")),
                    ("ttl", Json::str("1h")),
                ]),
            );
        }
        result.set("tools", Json::Arr(out_tools));
    }

    if let Some(choice) = body.get("tool_choice").filter(|c| c.truthy()) {
        result.set("tool_choice", pivot_convert_tool_choice(choice));
    }

    Some((result, tool_name_map))
}

/// `openaiToClaudeRequestForAntigravity`: pivot Claude lalu buang
/// system prompt Claude Code (prefix tool kosong, jadi strip nama
/// adalah no-op yang tidak perlu ditiru).
fn openai_to_claude_for_antigravity(
    model: &str,
    body: &Json,
    stream: Option<&Json>,
    ceiling: Option<&Json>,
    system_prompt: &str,
) -> Option<Json> {
    let (mut result, _map) =
        openai_to_claude_request(model, body, stream, ceiling, system_prompt)?;
    if let Some(Json::Arr(system)) = result.get("system").cloned() {
        let kept: Vec<Json> = system
            .into_iter()
            .filter(|block| match block.get("text") {
                Some(Json::Str(s)) if !s.is_empty() => !s.contains("You are Claude Code"),
                _ => true,
            })
            .collect();
        if kept.is_empty() {
            result.delete("system");
        } else {
            result.set("system", Json::Arr(kept));
        }
    }
    Some(result)
}

// ─── OpenAI -> Gemini ────────────────────────────────────────────────────

/// `sanitizeGeminiFunctionName(name)`; None = nama truthy non-string
/// (JS melempar di .replace) -> fallback.
fn sanitize_gemini_function_name(name: Option<&Json>) -> Option<String> {
    let name = match name {
        Some(Json::Str(s)) if !s.is_empty() => s.clone(),
        Some(other) if other.truthy() => return None,
        _ => return Some("_unknown".to_owned()),
    };
    let mut sanitized = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '-') {
            sanitized.push(ch);
        } else if (ch as u32) > 0xFFFF {
            sanitized.push_str("__");
        } else {
            sanitized.push('_');
        }
    }
    if !sanitized
        .chars()
        .next()
        .map(|c| c.is_ascii_alphabetic() || c == '_')
        .unwrap_or(false)
    {
        sanitized = format!("_{sanitized}");
    }
    Some(sanitized.chars().take(64).collect())
}

/// Kunci objek JS untuk id: String(id), undefined -> "undefined".
fn pivot_id_key(id: Option<&Json>) -> String {
    match id {
        None => "undefined".to_owned(),
        Some(v) => js_string(v),
    }
}

struct ToolCallIdUniquifier {
    used: Vec<String>,
}

impl ToolCallIdUniquifier {
    /// `createToolCallIdUniquifier().next(id)`; id objek/array selalu
    /// unik di Set JS (identitas), diteruskan apa adanya.
    fn next(&mut self, id: Option<&Json>) -> Option<Json> {
        let id = id?;
        if !id.truthy() {
            return Some(id.clone());
        }
        let tag = match id {
            Json::Str(s) => format!("s:{s}"),
            Json::Num(n) => format!("n:{}", number_to_string(*n)),
            Json::Bool(b) => format!("b:{b}"),
            _ => return Some(id.clone()),
        };
        if !self.used.contains(&tag) {
            self.used.push(tag);
            return Some(id.clone());
        }
        let base = js_string(id);
        let mut n = 2usize;
        let mut candidate = format!("{base}-{n}");
        while self.used.contains(&format!("s:{candidate}")) {
            candidate = format!("{base}-{n}");
            n += 1;
        }
        self.used.push(format!("s:{candidate}"));
        Some(Json::Str(candidate))
    }
}

/// `openaiToGeminiBase(model, body, stream, signature, sessionId)`
/// dengan cached signature + allowSampling dipasok JS.
pub fn openai_to_gemini_base(
    model: &str,
    body: &Json,
    signature: &str,
    cached_signatures: &Json,
    allow_sampling: bool,
) -> Option<Json> {
    if !body.is_obj() {
        return None;
    }
    let mut generation_config = Json::obj(vec![]);
    if allow_sampling {
        if let Some(v) = body.get("temperature") {
            generation_config.set("temperature", v.clone());
        }
        if let Some(v) = body.get("top_p") {
            generation_config.set("topP", v.clone());
        }
        if let Some(v) = body.get("top_k") {
            generation_config.set("topK", v.clone());
        }
    }
    if let Some(v) = body.get("max_tokens") {
        generation_config.set("maxOutputTokens", v.clone());
    }
    let mut result = Json::obj(vec![
        ("model", Json::str(model)),
        ("contents", Json::Arr(Vec::new())),
        ("generationConfig", generation_config),
        ("safetySettings", default_safety_settings()),
    ]);

    let messages = pivot_messages(body)?;
    let empty: Vec<Json> = Vec::new();
    let messages_ref: &Vec<Json> = messages.as_ref().unwrap_or(&empty);

    // tcID2Name + antrean toolResponses per id (kunci String(id)).
    let mut tc_id_to_name: Vec<(String, Json)> = Vec::new();
    for msg in messages_ref {
        if pivot_role(msg) == Some("assistant") {
            if let Some(tool_calls) = msg.get("tool_calls").filter(|t| t.truthy()) {
                let tool_calls = tool_calls.as_arr()?;
                for tc in tool_calls {
                    if !tc.is_obj() {
                        return None;
                    }
                    if tc.get("type").and_then(|t| t.as_str()) == Some("function")
                        && opt_truthy(tc.get("id"))
                        && opt_truthy(tc.get("function").and_then(|f| f.get("name")))
                    {
                        let key = pivot_id_key(tc.get("id"));
                        let name = tc
                            .get("function")
                            .and_then(|f| f.get("name"))
                            .cloned()
                            .unwrap_or(Json::Null);
                        if let Some(slot) =
                            tc_id_to_name.iter_mut().find(|(k, _)| *k == key)
                        {
                            slot.1 = name;
                        } else {
                            tc_id_to_name.push((key, name));
                        }
                    }
                }
            }
        }
    }
    let mut tool_responses: Vec<(String, Vec<Option<Json>>)> = Vec::new();
    for msg in messages_ref {
        if pivot_role(msg) == Some("tool") && opt_truthy(msg.get("tool_call_id")) {
            let key = pivot_id_key(msg.get("tool_call_id"));
            let content = msg.get("content").cloned();
            if let Some(slot) = tool_responses.iter_mut().find(|(k, _)| *k == key) {
                slot.1.push(content);
            } else {
                tool_responses.push((key, vec![content]));
            }
        }
    }
    let mut tool_response_cursor: Vec<(String, usize)> = Vec::new();
    let cursor_of = |cursor: &Vec<(String, usize)>, key: &str| -> usize {
        cursor
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| *v)
            .unwrap_or(0)
    };
    let mut uniquifier = ToolCallIdUniquifier { used: Vec::new() };
    let mut contents: Vec<Json> = Vec::new();

    for (i, msg) in messages_ref.iter().enumerate() {
        let role = pivot_role(msg);
        let content = msg.get("content");
        if role == Some("system") && messages_ref.len() > 1 {
            let text = match content {
                Some(Json::Str(s)) => s.clone(),
                other => pivot_extract_text(other, "")?,
            };
            result.set(
                "systemInstruction",
                Json::obj(vec![
                    ("role", Json::str("user")),
                    (
                        "parts",
                        Json::Arr(vec![Json::obj(vec![("text", Json::Str(text))])]),
                    ),
                ]),
            );
        } else if role == Some("user")
            || (role == Some("system") && messages_ref.len() == 1)
        {
            if let Some(Json::Arr(_)) = content {
                pivot_parts(content.expect("array"))?;
            }
            let parts = match content {
                Some(c) => convert_open_ai_content_to_parts(c),
                None => Json::Arr(Vec::new()),
            };
            if matches!(&parts, Json::Arr(p) if !p.is_empty()) {
                contents.push(Json::obj(vec![
                    ("role", Json::str("user")),
                    ("parts", parts),
                ]));
            }
        } else if role == Some("assistant") {
            let mut parts: Vec<Json> = Vec::new();
            if let Some(reasoning) = msg.get("reasoning_content").filter(|r| r.truthy()) {
                parts.push(Json::obj(vec![
                    ("thought", Json::Bool(true)),
                    ("text", reasoning.clone()),
                ]));
                parts.push(Json::obj(vec![
                    ("thoughtSignature", Json::str(signature)),
                    ("text", Json::str("")),
                ]));
            }
            if opt_truthy(content) {
                let text = match content {
                    Some(Json::Str(s)) => s.clone(),
                    other => pivot_extract_text(other, "")?,
                };
                if !text.is_empty() {
                    parts.push(Json::obj(vec![("text", Json::Str(text))]));
                }
            }

            let tool_calls = match msg.get("tool_calls") {
                Some(Json::Arr(calls)) => Some(calls.clone()),
                _ => None,
            };
            if let Some(tool_calls) = tool_calls {
                let mut tool_call_ids: Vec<(Option<Json>, Option<Json>, Option<Json>)> =
                    Vec::new();
                let mut first_seen = false;
                for tc in &tool_calls {
                    if !tc.is_obj() {
                        return None;
                    }
                    if tc.get("type").and_then(|t| t.as_str()) != Some("function") {
                        continue;
                    }
                    let function = tc.get("function").filter(|f| f.is_obj())?;
                    let args = match function.get("arguments").filter(|a| a.truthy()) {
                        Some(a) => try_parse_json(Some(a)).unwrap_or(Json::Null),
                        None => Json::obj(vec![]),
                    };
                    let cached_sig = match tc.get("id") {
                        Some(Json::Str(id)) if !id.is_empty() => cached_signatures
                            .get(id)
                            .and_then(|s| s.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_owned()),
                        _ => None,
                    };
                    let call_sig = cached_sig.or_else(|| {
                        if first_seen {
                            None
                        } else {
                            Some(signature.to_owned())
                        }
                    });
                    first_seen = true;
                    let emit_id = uniquifier.next(tc.get("id"));
                    let mut call = Json::obj(vec![]);
                    pivot_set_opt(&mut call, "id", emit_id.clone());
                    call.set(
                        "name",
                        Json::Str(sanitize_gemini_function_name(function.get("name"))?),
                    );
                    call.set("args", args);
                    let mut part = Json::obj(vec![("functionCall", call)]);
                    if let Some(sig) = call_sig {
                        part.set("thoughtSignature", Json::Str(sig));
                    }
                    parts.push(part);
                    tool_call_ids.push((
                        tc.get("id").cloned(),
                        emit_id,
                        function.get("name").cloned(),
                    ));
                }

                if !parts.is_empty() {
                    contents.push(Json::obj(vec![
                        ("role", Json::str("model")),
                        ("parts", Json::Arr(std::mem::take(&mut parts))),
                    ]));
                }

                let is_intermediate = i < messages_ref.len() - 1;
                let has_actual = tool_call_ids.iter().any(|(orig_id, _, _)| {
                    let key = pivot_id_key(orig_id.as_ref());
                    let queue_len = tool_responses
                        .iter()
                        .find(|(k, _)| *k == key)
                        .map(|(_, q)| q.len())
                        .unwrap_or(0);
                    cursor_of(&tool_response_cursor, &key) < queue_len
                });
                if has_actual || is_intermediate {
                    let mut tool_parts: Vec<Json> = Vec::new();
                    for (orig_id, emit_id, call_name) in &tool_call_ids {
                        let key = pivot_id_key(orig_id.as_ref());
                        let cursor = cursor_of(&tool_response_cursor, &key);
                        let queue = tool_responses
                            .iter()
                            .find(|(k, _)| *k == key)
                            .map(|(_, q)| q.clone());
                        let resp: Option<Json> = match &queue {
                            Some(q) if cursor < q.len() => {
                                if let Some(slot) = tool_response_cursor
                                    .iter_mut()
                                    .find(|(k, _)| *k == key)
                                {
                                    slot.1 = cursor + 1;
                                } else {
                                    tool_response_cursor.push((key.clone(), cursor + 1));
                                }
                                q[cursor].clone()
                            }
                            _ => Some(Json::str("")),
                        };

                        let mut name = match call_name {
                            Some(n) if n.truthy() => Some(n.clone()),
                            _ => tc_id_to_name
                                .iter()
                                .find(|(k, _)| *k == key)
                                .map(|(_, v)| v.clone()),
                        };
                        if !opt_truthy(name.as_ref()) {
                            let orig_str = pivot_id_key(orig_id.as_ref());
                            let id_parts: Vec<&str> = orig_str.split('-').collect();
                            name = Some(Json::Str(if id_parts.len() > 2 {
                                id_parts[..id_parts.len() - 2].join("-")
                            } else {
                                orig_str
                            }));
                        }
                        let parsed_resp = try_parse_json(resp.as_ref());
                        let parsed_resp = match parsed_resp {
                            None => None,
                            Some(Json::Null) => Some(Json::obj(vec![(
                                "result",
                                resp.clone().unwrap_or(Json::Null),
                            )])),
                            Some(other) if !other.is_obj() && !matches!(other, Json::Arr(_)) => {
                                Some(Json::obj(vec![("result", other)]))
                            }
                            Some(other) => Some(other),
                        };
                        let mut response = Json::obj(vec![]);
                        pivot_set_opt(&mut response, "result", parsed_resp);
                        let mut function_response = Json::obj(vec![]);
                        pivot_set_opt(&mut function_response, "id", emit_id.clone());
                        function_response.set(
                            "name",
                            Json::Str(sanitize_gemini_function_name(name.as_ref())?),
                        );
                        function_response.set("response", response);
                        tool_parts.push(Json::obj(vec![(
                            "functionResponse",
                            function_response,
                        )]));
                    }
                    if !tool_parts.is_empty() {
                        contents.push(Json::obj(vec![
                            ("role", Json::str("user")),
                            ("parts", Json::Arr(tool_parts)),
                        ]));
                    }
                }
            } else if !parts.is_empty() {
                contents.push(Json::obj(vec![
                    ("role", Json::str("model")),
                    ("parts", Json::Arr(parts)),
                ]));
            }
        }
    }
    result.set("contents", Json::Arr(contents));

    if let Some(Json::Arr(tools)) = body.get("tools") {
        if !tools.is_empty() {
            let mut declarations: Vec<Json> = Vec::new();
            for tool in tools {
                if !tool.is_obj() {
                    return None;
                }
                if opt_truthy(tool.get("name")) && opt_truthy(tool.get("input_schema")) {
                    let schema = tool.get("input_schema").cloned().unwrap_or(Json::Null);
                    declarations.push(Json::obj(vec![
                        (
                            "name",
                            Json::Str(sanitize_gemini_function_name(tool.get("name"))?),
                        ),
                        (
                            "description",
                            match tool.get("description") {
                                Some(d) if d.truthy() => d.clone(),
                                _ => Json::str(""),
                            },
                        ),
                        (
                            "parameters",
                            clean_json_schema_for_antigravity(&schema),
                        ),
                    ]));
                } else if tool.get("type").and_then(|t| t.as_str()) == Some("function")
                    && opt_truthy(tool.get("function"))
                {
                    let function = tool.get("function").expect("truthy");
                    let schema = match function.get("parameters") {
                        Some(p) if p.truthy() => p.clone(),
                        _ => Json::obj(vec![
                            ("type", Json::str("object")),
                            ("properties", Json::obj(vec![])),
                        ]),
                    };
                    declarations.push(Json::obj(vec![
                        (
                            "name",
                            Json::Str(sanitize_gemini_function_name(
                                function.get("name"),
                            )?),
                        ),
                        (
                            "description",
                            match function.get("description") {
                                Some(d) if d.truthy() => d.clone(),
                                _ => Json::str(""),
                            },
                        ),
                        (
                            "parameters",
                            clean_json_schema_for_antigravity(&schema),
                        ),
                    ]));
                }
            }
            if !declarations.is_empty() {
                result.set(
                    "tools",
                    Json::Arr(vec![Json::obj(vec![(
                        "functionDeclarations",
                        Json::Arr(declarations),
                    )])]),
                );
            }
        }
    }

    let normalized = normalize_gemini_contents(
        result.get("contents").unwrap_or(&Json::Null),
        Some(&Json::str(model)),
    );
    result.set("contents", normalized);
    Some(result)
}

/// `openaiToGeminiCLIRequest`: base + clean skema tools sekali lagi.
pub fn openai_to_gemini_cli_request(
    model: &str,
    body: &Json,
    signature: &str,
    cached_signatures: &Json,
    allow_sampling: bool,
) -> Option<Json> {
    let mut gemini =
        openai_to_gemini_base(model, body, signature, cached_signatures, allow_sampling)?;
    if let Some(Json::Arr(tools)) = gemini.get_mut("tools") {
        if let Some(first) = tools.first_mut() {
            if let Some(Json::Arr(declarations)) = first.get_mut("functionDeclarations") {
                for declaration in declarations.iter_mut() {
                    if let Some(parameters) = declaration.get("parameters").cloned() {
                        if parameters.truthy() {
                            declaration.set(
                                "parameters",
                                clean_json_schema_for_antigravity(&parameters),
                            );
                        }
                    }
                }
            }
        }
    }
    Some(gemini)
}

// ─── Envelope Cloud Code (Gemini CLI / Antigravity) ─────────────────────

pub struct PivotEntropy {
    pub project: String,
    pub request_id: String,
    pub session_id: String,
}

fn wrap_cloud_code_envelope(
    model: &str,
    gemini: &Json,
    entropy: &PivotEntropy,
    is_antigravity: bool,
) -> Json {
    let mut request = Json::obj(vec![("sessionId", Json::str(&entropy.session_id))]);
    pivot_set_opt(&mut request, "contents", gemini.get("contents").cloned());
    pivot_set_opt(
        &mut request,
        "systemInstruction",
        gemini.get("systemInstruction").cloned(),
    );
    pivot_set_opt(
        &mut request,
        "generationConfig",
        gemini.get("generationConfig").cloned(),
    );
    pivot_set_opt(&mut request, "tools", gemini.get("tools").cloned());
    if !is_antigravity {
        pivot_set_opt(
            &mut request,
            "safetySettings",
            gemini.get("safetySettings").cloned(),
        );
    }
    if matches!(gemini.get("tools"), Some(Json::Arr(t)) if !t.is_empty()) {
        request.set(
            "toolConfig",
            Json::obj(vec![(
                "functionCallingConfig",
                Json::obj(vec![("mode", Json::str("VALIDATED"))]),
            )]),
        );
    }
    Json::obj(vec![
        ("project", Json::str(&entropy.project)),
        ("model", Json::str(model)),
        (
            "userAgent",
            Json::str(if is_antigravity {
                "antigravity"
            } else {
                "gemini-cli"
            }),
        ),
        ("requestId", Json::str(&entropy.request_id)),
        ("request", request),
    ])
}

fn wrap_cloud_code_envelope_for_claude(
    model: &str,
    claude_request: &Json,
    signature: &str,
    cached_signatures: &Json,
    entropy: &PivotEntropy,
) -> Option<Json> {
    let temperature = match claude_request.get("temperature") {
        Some(t) if t.truthy() => t.clone(),
        _ => Json::Num(1.0),
    };
    let max_output = match claude_request.get("max_tokens") {
        Some(t) if t.truthy() => t.clone(),
        _ => Json::Num(4096.0),
    };
    let mut request = Json::obj(vec![
        ("sessionId", Json::str(&entropy.session_id)),
        ("contents", Json::Arr(Vec::new())),
        (
            "generationConfig",
            Json::obj(vec![
                ("temperature", temperature),
                ("maxOutputTokens", max_output),
            ]),
        ),
    ]);

    let messages: Vec<Json> = match claude_request.get("messages") {
        Some(Json::Arr(m)) => m.clone(),
        _ => Vec::new(),
    };
    let mut tool_use_id_to_name: Vec<(String, Json)> = Vec::new();
    for msg in &messages {
        if let Some(Json::Arr(blocks)) = msg.get("content") {
            for block in blocks {
                if block.get("type").and_then(|t| t.as_str()) == Some("tool_use")
                    && opt_truthy(block.get("id"))
                    && opt_truthy(block.get("name"))
                {
                    let key = pivot_id_key(block.get("id"));
                    let name = block.get("name").cloned().unwrap_or(Json::Null);
                    if let Some(slot) =
                        tool_use_id_to_name.iter_mut().find(|(k, _)| *k == key)
                    {
                        slot.1 = name;
                    } else {
                        tool_use_id_to_name.push((key, name));
                    }
                }
            }
        }
    }

    let mut contents: Vec<Json> = Vec::new();
    for msg in &messages {
        let mut parts: Vec<Json> = Vec::new();
        match msg.get("content") {
            Some(Json::Arr(blocks)) => {
                let mut first_tool_use_seen = false;
                for block in blocks {
                    match block.get("type").and_then(|t| t.as_str()) {
                        Some("text") => {
                            let mut part = Json::obj(vec![]);
                            pivot_set_opt(&mut part, "text", block.get("text").cloned());
                            parts.push(part);
                        }
                        Some("tool_use") => {
                            let cached_sig = match block.get("id") {
                                Some(Json::Str(id)) if !id.is_empty() => {
                                    cached_signatures
                                        .get(id)
                                        .and_then(|s| s.as_str())
                                        .filter(|s| !s.is_empty())
                                        .map(|s| s.to_owned())
                                }
                                _ => None,
                            };
                            let call_sig = cached_sig.or_else(|| {
                                if first_tool_use_seen {
                                    None
                                } else {
                                    Some(signature.to_owned())
                                }
                            });
                            first_tool_use_seen = true;
                            let args = match block.get("input") {
                                Some(input) if input.truthy() => input.clone(),
                                _ => Json::obj(vec![]),
                            };
                            let mut call = Json::obj(vec![]);
                            pivot_set_opt(&mut call, "id", block.get("id").cloned());
                            call.set(
                                "name",
                                Json::Str(sanitize_gemini_function_name(
                                    block.get("name"),
                                )?),
                            );
                            call.set("args", args);
                            let mut part = Json::obj(vec![("functionCall", call)]);
                            if let Some(sig) = call_sig {
                                part.set("thoughtSignature", Json::Str(sig));
                            }
                            parts.push(part);
                        }
                        Some("tool_result") => {
                            let content: Option<Json> = match block.get("content") {
                                Some(Json::Arr(items)) => {
                                    let joined = items
                                        .iter()
                                        .map(|c| {
                                            if c.get("type").and_then(|t| t.as_str())
                                                == Some("text")
                                            {
                                                match c.get("text") {
                                                    None | Some(Json::Null) => {
                                                        String::new()
                                                    }
                                                    Some(v) => js_string(v),
                                                }
                                            } else {
                                                stringify_json(c)
                                            }
                                        })
                                        .collect::<Vec<_>>()
                                        .join("\n");
                                    Some(Json::Str(joined))
                                }
                                other => other.cloned(),
                            };
                            let resolved_name = match tool_use_id_to_name
                                .iter()
                                .find(|(k, _)| {
                                    *k == pivot_id_key(block.get("tool_use_id"))
                                }) {
                                Some((_, name)) => {
                                    sanitize_gemini_function_name(Some(name))?
                                }
                                None => "tool".to_owned(),
                            };
                            let parsed = try_parse_json(content.as_ref());
                            let result_value = match parsed {
                                Some(v) if v.truthy() => Some(v),
                                _ => content.clone(),
                            };
                            let mut response = Json::obj(vec![]);
                            pivot_set_opt(&mut response, "result", result_value);
                            let mut function_response = Json::obj(vec![]);
                            pivot_set_opt(
                                &mut function_response,
                                "id",
                                block.get("tool_use_id").cloned(),
                            );
                            function_response
                                .set("name", Json::Str(resolved_name));
                            function_response.set("response", response);
                            parts.push(Json::obj(vec![(
                                "functionResponse",
                                function_response,
                            )]));
                        }
                        _ => {}
                    }
                }
            }
            Some(Json::Str(s)) => {
                parts.push(Json::obj(vec![("text", Json::Str(s.clone()))]));
            }
            _ => {}
        }
        if !parts.is_empty() {
            contents.push(Json::obj(vec![
                (
                    "role",
                    Json::str(if pivot_role(msg) == Some("assistant") {
                        "model"
                    } else {
                        "user"
                    }),
                ),
                ("parts", Json::Arr(parts)),
            ]));
        }
    }
    request.set("contents", Json::Arr(contents));

    if let Some(Json::Arr(tools)) = claude_request.get("tools") {
        let mut declarations: Vec<Json> = Vec::new();
        for tool in tools {
            if opt_truthy(tool.get("name")) && opt_truthy(tool.get("input_schema")) {
                let schema = tool.get("input_schema").cloned().unwrap_or(Json::Null);
                declarations.push(Json::obj(vec![
                    (
                        "name",
                        Json::Str(sanitize_gemini_function_name(tool.get("name"))?),
                    ),
                    (
                        "description",
                        match tool.get("description") {
                            Some(d) if d.truthy() => d.clone(),
                            _ => Json::str(""),
                        },
                    ),
                    (
                        "parameters",
                        clean_json_schema_for_antigravity(&schema),
                    ),
                ]));
            }
        }
        if !declarations.is_empty() {
            request.set(
                "tools",
                Json::Arr(vec![Json::obj(vec![(
                    "functionDeclarations",
                    Json::Arr(declarations),
                )])]),
            );
            request.set(
                "toolConfig",
                Json::obj(vec![(
                    "functionCallingConfig",
                    Json::obj(vec![("mode", Json::str("VALIDATED"))]),
                )]),
            );
        }
    }

    let mut system_parts: Vec<Json> = Vec::new();
    match claude_request.get("system") {
        Some(Json::Arr(blocks)) => {
            for block in blocks {
                if opt_truthy(block.get("text")) {
                    system_parts.push(Json::obj(vec![(
                        "text",
                        block.get("text").cloned().unwrap_or(Json::Null),
                    )]));
                }
            }
        }
        Some(Json::Str(s)) => {
            system_parts.push(Json::obj(vec![("text", Json::Str(s.clone()))]));
        }
        _ => {}
    }
    if !system_parts.is_empty() {
        request.set(
            "systemInstruction",
            Json::obj(vec![
                ("role", Json::str("user")),
                ("parts", Json::Arr(system_parts)),
            ]),
        );
    }

    let normalized = normalize_gemini_contents(
        request.get("contents").unwrap_or(&Json::Null),
        Some(&Json::str(model)),
    );
    request.set("contents", normalized);

    Some(Json::obj(vec![
        ("project", Json::str(&entropy.project)),
        ("model", Json::str(model)),
        ("userAgent", Json::str("antigravity")),
        ("requestId", Json::str(&entropy.request_id)),
        ("request", request),
    ]))
}

/// `openaiToAntigravityRequest` (antigravity=true) dan envelope
/// Gemini CLI terdaftar (antigravity=false).
#[allow(clippy::too_many_arguments)]
pub fn openai_to_antigravity_request(
    model: &str,
    body: &Json,
    stream: Option<&Json>,
    ceiling: Option<&Json>,
    system_prompt: &str,
    signature_ag: &str,
    signature_cli: &str,
    cached_signatures: &Json,
    allow_sampling: bool,
    is_antigravity: bool,
    entropy: &PivotEntropy,
) -> Option<Json> {
    if is_antigravity && model.to_lowercase().contains("claude") {
        let claude_request =
            openai_to_claude_for_antigravity(model, body, stream, ceiling, system_prompt)?;
        return wrap_cloud_code_envelope_for_claude(
            model,
            &claude_request,
            signature_ag,
            cached_signatures,
            entropy,
        );
    }
    let gemini_cli = openai_to_gemini_cli_request(
        model,
        body,
        signature_cli,
        cached_signatures,
        allow_sampling,
    )?;
    Some(wrap_cloud_code_envelope(
        model,
        &gemini_cli,
        entropy,
        is_antigravity,
    ))
}


// ─── Pivot response Claude/Gemini/Antigravity -> OpenAI ─────────────────
//
// Port `open-sse/translator/response/claude-to-openai.js` +
// `gemini-to-openai.js` (batch pivot #2, 18 Des 2026; spec
// docs/rust-translator-response-pivot-batch2-spec.md). Fungsi
// aslinya stateful per chunk stream: hasil di sini bukan cuma
// chunk OpenAI, tapi juga daftar assignment state berurutan
// (patch), operasi Map toolCalls (Claude), dan efek
// storeGeminiThoughtSignature (Gemini) yang wrapper JS terapkan
// sesudah envelope tervalidasi utuh. `None` = bentuk tidak
// dicerminkan persis (JS akan melempar, atau hasil mengandung
// undefined/NaN yang JSON tidak bisa wakili) -> wrapper jatuh ke
// fallback JS asli atas state yang belum tersentuh, tidak pernah
// menebak. Antigravity -> OpenAI adalah fungsi Gemini yang sama
// (wrapper {response:{...}} dikupas di sini), sama seperti JS.

/// Hasil pivot response: chunk OpenAI (None = JS mengembalikan
/// null) + mutasi state/efek yang harus diterapkan wrapper.
pub struct ResponsePivot {
    pub result: Option<Json>,
    /// Assignment state berurutan persis eksekusi JS; nilai None =
    /// assign undefined.
    pub patch: Vec<(String, Option<Json>)>,
    /// Operasi Map toolCalls: ["set", key, toolCall] /
    /// ["appendArgs", key, partialJson] (wrapper: arguments +=
    /// partial, persis JS). Key undefined JS
    /// diwakili {"$undefined":true} (key asli selalu skalar).
    pub tool_call_ops: Vec<Json>,
    /// Panggilan storeGeminiThoughtSignature yang benar-benar
    /// menyimpan (callId + signature string non-kosong, persis
    /// guard fungsi aslinya): (callId, signature).
    pub effects: Vec<(String, String)>,
}

impl ResponsePivot {
    fn empty() -> ResponsePivot {
        ResponsePivot {
            result: None,
            patch: Vec::new(),
            tool_call_ops: Vec::new(),
            effects: Vec::new(),
        }
    }
}

/// `a + b` JS untuk nilai JSON: string/array/objek di salah satu
/// sisi memaksa konkatenasi String(), sisanya penjumlahan angka.
fn js_add(a: &Json, b: &Json) -> Json {
    let stringy = |v: &Json| matches!(v, Json::Str(_) | Json::Arr(_) | Json::Obj(_));
    if stringy(a) || stringy(b) {
        Json::Str(format!("{}{}", js_string(a), js_string(b)))
    } else {
        Json::Num(js_number(a) + js_number(b))
    }
}

/// Angka hasil hitungan harus finite supaya terwakili JSON persis;
/// Infinity/NaN di hasil atau patch -> fallback JS.
fn finite_num(n: f64) -> Option<Json> {
    if n.is_finite() {
        Some(Json::Num(n))
    } else {
        None
    }
}

fn check_finite(v: &Json) -> Option<()> {
    match v {
        Json::Num(n) if !n.is_finite() => None,
        _ => Some(()),
    }
}

/// `v > 0` JS untuk nilai JSON opsional (undefined -> false).
fn js_gt_zero(v: Option<&Json>) -> bool {
    match v {
        Some(j) => js_number(j) > 0.0,
        None => false,
    }
}

/// `buildChunk` concerns/chunk.js. Model undefined di JS jadi
/// kunci `model: undefined` di chunk hasil — tidak terwakili
/// JSON, jadi None = fallback (bukan kunci dihilangkan diam-diam).
fn build_chunk(
    message_id: Option<&Json>,
    model: Option<&Json>,
    now_ms: f64,
    delta: Json,
    finish_reason: Option<Json>,
) -> Option<Json> {
    let model = model?.clone();
    let id = match message_id {
        Some(v) => format!("chatcmpl-{}", js_string(v)),
        None => "chatcmpl-undefined".to_owned(),
    };
    Some(Json::obj(vec![
        ("id", Json::Str(id)),
        ("object", Json::str("chat.completion.chunk")),
        ("created", Json::Num((now_ms / 1000.0).floor())),
        ("model", model),
        (
            "choices",
            Json::Arr(vec![Json::obj(vec![
                ("index", Json::Num(0.0)),
                ("delta", delta),
                (
                    "finish_reason",
                    finish_reason.unwrap_or(Json::Null),
                ),
            ])]),
        ),
    ]))
}

/// `buildUsage` + `toOpenAIUsage` concerns/usage.js cabang
/// claude/gemini. Raw bukan objek (array termasuk objek di JS)
/// -> None, sama seperti aslinya.
fn to_open_ai_usage(raw: Option<&Json>, kind: &str) -> Option<Json> {
    let raw = raw?;
    if !matches!(raw, Json::Obj(_) | Json::Arr(_)) {
        return None;
    }
    let n = |key: &str| match raw.get(key) {
        Some(Json::Num(v)) => *v,
        _ => 0.0,
    };
    let (prompt, completion, total, cached, cache_creation, reasoning) = match kind {
        "claude" => {
            let input = n("input_tokens");
            let output = n("output_tokens");
            let cache_read = n("cache_read_input_tokens");
            let cache_create = n("cache_creation_input_tokens");
            let prompt = input + cache_read + cache_create;
            (prompt, output, prompt + output, cache_read, cache_create, 0.0)
        }
        "gemini" => {
            let cached = n("cachedContentTokenCount");
            let prompt = n("promptTokenCount");
            let thoughts = n("thoughtsTokenCount");
            let total = n("totalTokenCount");
            let mut candidates = n("candidatesTokenCount");
            if candidates == 0.0 && total > 0.0 {
                candidates = total - prompt - thoughts;
                if candidates < 0.0 {
                    candidates = 0.0;
                }
            }
            (prompt, candidates + thoughts, total, cached, 0.0, thoughts)
        }
        _ => return None,
    };
    for v in [prompt, completion, total, cached, cache_creation, reasoning] {
        finite_num(v)?;
    }
    let mut usage = Json::obj(vec![
        ("prompt_tokens", Json::Num(prompt)),
        ("completion_tokens", Json::Num(completion)),
        ("total_tokens", Json::Num(total)),
    ]);
    if cached > 0.0 || cache_creation > 0.0 {
        let mut details = Json::obj(vec![]);
        if cached > 0.0 {
            details.set("cached_tokens", Json::Num(cached));
        }
        if cache_creation > 0.0 {
            details.set("cache_creation_tokens", Json::Num(cache_creation));
        }
        usage.set("prompt_tokens_details", details);
    }
    if reasoning > 0.0 {
        usage.set(
            "completion_tokens_details",
            Json::obj(vec![("reasoning_tokens", Json::Num(reasoning))]),
        );
    }
    Some(usage)
}

/// Lookup toolNameMap yang sudah di-resolve wrapper untuk nama
/// yang muncul di chunk ini: `state.toolNameMap?.get(name) || name`.
/// Nama hilang/non-string, atau nama string yang tidak ada di
/// peta proyeksi (ekstraksi wrapper terlewat) -> None = fallback.
fn lookup_tool_name(tool_names: &Json, name: Option<&Json>) -> Option<Json> {
    let name_str = name?.as_str()?;
    let mapped = tool_names.get(name_str)?;
    if mapped.truthy() {
        Some(mapped.clone())
    } else {
        Some(Json::Str(name_str.to_owned()))
    }
}

/// `state.x++` JS: nilai lama sebagai angka (undefined -> NaN),
/// state di-assign nilai+1. NaN/Infinity tidak terwakili -> None.
fn js_post_increment(current: Option<&Json>) -> Option<(f64, Json)> {
    let numeric = match current {
        Some(v) => js_number(v),
        None => f64::NAN,
    };
    if !numeric.is_finite() || !(numeric + 1.0).is_finite() {
        return None;
    }
    Some((numeric, Json::Num(numeric + 1.0)))
}

/// Kesamaan ketat `===` untuk nilai JSON opsional. Array/objek di
/// salah satu sisi adalah identitas referensi di JS yang tidak
/// bisa diputuskan dari JSON -> None = fallback.
fn js_strict_eq(a: Option<&Json>, b: Option<&Json>) -> Option<bool> {
    for v in [a, b].into_iter().flatten() {
        if matches!(v, Json::Arr(_) | Json::Obj(_)) {
            return None;
        }
    }
    Some(match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => x == y,
        _ => false,
    })
}

/// Key Map toolCalls dari chunk.index: skalar apa adanya,
/// undefined jadi penanda, array/objek (identitas) -> None.
fn tool_call_key(index: Option<&Json>) -> Option<Json> {
    match index {
        None => Some(Json::obj(vec![("$undefined", Json::Bool(true))])),
        Some(v @ (Json::Null | Json::Bool(_) | Json::Num(_) | Json::Str(_))) => {
            Some(v.clone())
        }
        Some(_) => None,
    }
}

/// `claudeToOpenAIResponse(chunk, state)` response/claude-to-openai.js.
/// `state` proyeksi field yang dibaca; `tool_call_entry` entri
/// minimal Map untuk chunk.index (None = tidak ada entri,
/// {"bad":true} = entri asing yang tidak bisa diproyeksikan).
pub fn claude_to_openai_response(
    chunk: &Json,
    state: &Json,
    tool_names: &Json,
    tool_calls_size: f64,
    tool_call_entry: Option<&Json>,
    now_ms: f64,
) -> Option<ResponsePivot> {
    if !chunk.is_obj() || !state.is_obj() || !tool_names.is_obj() {
        return None;
    }
    let mut out = ResponsePivot::empty();
    let mut results: Vec<Json> = Vec::new();
    let mut message_id = state.get("messageId").cloned();
    let mut model = state.get("model").cloned();
    let mut tool_call_index = state.get("toolCallIndex").cloned();
    let mut server_tool_block_index = state.get("serverToolBlockIndex").cloned();
    let mut finish_reason = state.get("finishReason").cloned();
    let mut finish_reason_sent = state.get("finishReasonSent").cloned();
    let mut usage = state.get("usage").cloned();

    macro_rules! assign {
        ($key:expr, $value:expr) => {
            out.patch.push(($key.to_owned(), $value))
        };
    }
    macro_rules! push_chunk {
        ($delta:expr, $finish:expr) => {
            results.push(build_chunk(
                message_id.as_ref(),
                model.as_ref(),
                now_ms,
                $delta,
                $finish,
            )?)
        };
    }

    match chunk.get("type").and_then(|t| t.as_str()) {
        Some("message_start") => {
            let message = chunk.get("message");
            let id = message.and_then(|m| m.get("id"));
            message_id = Some(match id {
                Some(v) if v.truthy() => v.clone(),
                _ => Json::Str(format!("msg_{}", number_to_string(now_ms))),
            });
            assign!("messageId", message_id.clone());
            model = message.and_then(|m| m.get("model")).cloned();
            assign!("model", model.clone());
            tool_call_index = Some(Json::Num(0.0));
            assign!("toolCallIndex", tool_call_index.clone());
            let start_usage = message.and_then(|m| m.get("usage"));
            if let Some(u) = start_usage {
                if matches!(u, Json::Obj(_) | Json::Arr(_)) {
                    let n = |key: &str| match u.get(key) {
                        Some(Json::Num(v)) => *v,
                        _ => 0.0,
                    };
                    let input = n("input_tokens");
                    let cache_read = n("cache_read_input_tokens");
                    let cache_creation = n("cache_creation_input_tokens");
                    let prompt = input + cache_read + cache_creation;
                    finite_num(prompt)?;
                    let mut usage_obj = Json::obj(vec![
                        ("prompt_tokens", Json::Num(prompt)),
                        ("completion_tokens", Json::Num(0.0)),
                        ("total_tokens", Json::Num(prompt)),
                        ("input_tokens", Json::Num(input)),
                        ("output_tokens", Json::Num(0.0)),
                    ]);
                    if cache_read > 0.0 {
                        usage_obj.set("cache_read_input_tokens", Json::Num(cache_read));
                    }
                    if cache_creation > 0.0 {
                        usage_obj
                            .set("cache_creation_input_tokens", Json::Num(cache_creation));
                    }
                    usage = Some(usage_obj);
                    assign!("usage", usage.clone());
                }
            }
            push_chunk!(
                Json::obj(vec![("role", Json::str("assistant"))]),
                None
            );
        }
        Some("content_block_start") => {
            let block = chunk.get("content_block");
            let block_type = block.and_then(|b| b.get("type")).and_then(|t| t.as_str());
            match block_type {
                Some("server_tool_use") => {
                    server_tool_block_index = chunk.get("index").cloned();
                    assign!("serverToolBlockIndex", server_tool_block_index.clone());
                }
                Some("text") => {
                    assign!("textBlockStarted", Some(Json::Bool(true)));
                }
                Some("tool_use") => {
                    let block = block?;
                    let (index_value, next) =
                        js_post_increment(tool_call_index.as_ref())?;
                    tool_call_index = Some(next);
                    assign!("toolCallIndex", tool_call_index.clone());
                    let tool_name = lookup_tool_name(tool_names, block.get("name"))?;
                    let block_id = block.get("id")?.clone();
                    let key = tool_call_key(chunk.get("index"))?;
                    let tool_call = Json::obj(vec![
                        ("index", Json::Num(index_value)),
                        ("id", block_id),
                        ("type", Json::str("function")),
                        (
                            "function",
                            Json::obj(vec![
                                ("name", tool_name),
                                ("arguments", Json::str("")),
                            ]),
                        ),
                    ]);
                    out.tool_call_ops.push(Json::Arr(vec![
                        Json::str("set"),
                        key,
                        tool_call.clone(),
                    ]));
                    push_chunk!(
                        Json::obj(vec![("tool_calls", Json::Arr(vec![tool_call]))]),
                        None
                    );
                }
                _ => {}
            }
        }
        Some("content_block_delta") => {
            if js_strict_eq(chunk.get("index"), server_tool_block_index.as_ref())? {
                // Delta blok server tool (web search) dilewati.
            } else {
                let delta = chunk.get("delta");
                let delta_type =
                    delta.and_then(|d| d.get("type")).and_then(|t| t.as_str());
                let text = delta.and_then(|d| d.get("text"));
                let thinking = delta.and_then(|d| d.get("thinking"));
                let partial = delta.and_then(|d| d.get("partial_json"));
                if delta_type == Some("text_delta") && opt_truthy(text) {
                    push_chunk!(
                        Json::obj(vec![("content", text?.clone())]),
                        None
                    );
                } else if delta_type == Some("thinking_delta") && opt_truthy(thinking) {
                    push_chunk!(
                        Json::obj(vec![("reasoning_content", thinking?.clone())]),
                        None
                    );
                } else if delta_type == Some("input_json_delta") && opt_truthy(partial) {
                    let partial = partial?;
                    // Key Map identitas (objek/array) tidak bisa
                    // diputuskan dari JSON, ada entri atau tidak.
                    let key = tool_call_key(chunk.get("index"))?;
                    // Entri asing hanya memaksa fallback bila benar
                    // disentuh chunk ini, sama seperti JS yang baru
                    // melempar saat membaca .function.arguments-nya.
                    if let Some(entry) = tool_call_entry {
                        if matches!(entry.get("bad"), Some(Json::Bool(true))) {
                            return None;
                        }
                        let entry_index = match entry.get("hasIndex") {
                            Some(Json::Bool(true)) => entry.get("index")?.clone(),
                            _ => return None,
                        };
                        let entry_id = match entry.get("hasId") {
                            Some(Json::Bool(true)) => entry.get("id")?.clone(),
                            _ => return None,
                        };
                        // Op appendArgs membawa partial saja;
                        // wrapper menjalankan `arguments += partial`
                        // persis JS. Nilai arguments lama tidak
                        // menyeberang envelope (tumbuh tiap delta,
                        // mengirimnya utuh itu kuadratik).
                        out.tool_call_ops.push(Json::Arr(vec![
                            Json::str("appendArgs"),
                            key,
                            partial.clone(),
                        ]));
                        push_chunk!(
                            Json::obj(vec![(
                                "tool_calls",
                                Json::Arr(vec![Json::obj(vec![
                                    ("index", entry_index),
                                    ("id", entry_id),
                                    (
                                        "function",
                                        Json::obj(vec![(
                                            "arguments",
                                            partial.clone(),
                                        )]),
                                    ),
                                ])]),
                            )]),
                            None
                        );
                    }
                }
            }
        }
        Some("content_block_stop") => {
            if js_strict_eq(chunk.get("index"), server_tool_block_index.as_ref())? {
                server_tool_block_index = Some(Json::Num(-1.0));
                assign!("serverToolBlockIndex", server_tool_block_index.clone());
            } else {
                assign!("textBlockStarted", Some(Json::Bool(false)));
                assign!("thinkingBlockStarted", Some(Json::Bool(false)));
            }
        }
        Some("message_delta") => {
            let chunk_usage = chunk.get("usage");
            if let Some(u) = chunk_usage {
                if matches!(u, Json::Obj(_) | Json::Arr(_)) {
                    let prev_get = |key: &str| match &usage {
                        Some(prev) if prev.truthy() => prev.get(key).cloned(),
                        _ => None,
                    };
                    let pick = |key: &str, prev_key: Option<&str>| -> Json {
                        match u.get(key) {
                            Some(Json::Num(v)) => Json::Num(*v),
                            _ => match prev_key.and_then(prev_get) {
                                Some(v) if v.truthy() => v,
                                _ => Json::Num(0.0),
                            },
                        }
                    };
                    let input = pick("input_tokens", Some("input_tokens"));
                    let output = pick("output_tokens", None);
                    let cache_read =
                        pick("cache_read_input_tokens", Some("cache_read_input_tokens"));
                    let cache_creation = pick(
                        "cache_creation_input_tokens",
                        Some("cache_creation_input_tokens"),
                    );
                    let prompt = js_add(&js_add(&input, &cache_read), &cache_creation);
                    let total = js_add(&prompt, &output);
                    for v in [&prompt, &total, &input, &output] {
                        check_finite(v)?;
                    }
                    let mut usage_obj = Json::obj(vec![
                        ("prompt_tokens", prompt),
                        ("completion_tokens", output.clone()),
                        ("total_tokens", total),
                        ("input_tokens", input),
                        ("output_tokens", output),
                    ]);
                    if js_gt_zero(Some(&cache_read)) {
                        usage_obj.set("cache_read_input_tokens", cache_read);
                    }
                    if js_gt_zero(Some(&cache_creation)) {
                        usage_obj.set("cache_creation_input_tokens", cache_creation);
                    }
                    usage = Some(usage_obj);
                    assign!("usage", usage.clone());
                }
            }
            let delta = chunk.get("delta");
            let stop_reason = delta.and_then(|d| d.get("stop_reason"));
            if opt_truthy(stop_reason) {
                let stop_reason = stop_reason?;
                let finish = to_open_ai_finish(
                    Some(stop_reason),
                    Some(&Json::str("claude")),
                );
                finish_reason = Some(finish.clone());
                assign!("finishReason", finish_reason.clone());
                let explanation = delta
                    .and_then(|d| d.get("stop_details"))
                    .and_then(|s| s.get("explanation"));
                if stop_reason.as_str() == Some("refusal") && opt_truthy(explanation) {
                    push_chunk!(
                        Json::obj(vec![("content", explanation?.clone())]),
                        None
                    );
                }
                let mut final_chunk = build_chunk(
                    message_id.as_ref(),
                    model.as_ref(),
                    now_ms,
                    Json::obj(vec![]),
                    Some(finish),
                )?;
                if let Some(current_usage) = &usage {
                    if current_usage.truthy() {
                        let field = |key: &str| match current_usage.get(key) {
                            Some(v) if v.truthy() => v.clone(),
                            _ => Json::Num(0.0),
                        };
                        let mut raw = Json::obj(vec![
                            ("input_tokens", field("input_tokens")),
                            ("output_tokens", field("output_tokens")),
                        ]);
                        if let Some(v) = current_usage.get("cache_read_input_tokens") {
                            raw.set("cache_read_input_tokens", v.clone());
                        }
                        if let Some(v) =
                            current_usage.get("cache_creation_input_tokens")
                        {
                            raw.set("cache_creation_input_tokens", v.clone());
                        }
                        let openai_usage = to_open_ai_usage(Some(&raw), "claude")?;
                        final_chunk.set("usage", openai_usage);
                    }
                }
                results.push(final_chunk);
                finish_reason_sent = Some(Json::Bool(true));
                assign!("finishReasonSent", finish_reason_sent.clone());
            }
        }
        Some("message_stop") if !opt_truthy(finish_reason_sent.as_ref()) => {
            let finish = match &finish_reason {
                Some(v) if v.truthy() => v.clone(),
                _ => Json::str(if tool_calls_size > 0.0 {
                    "tool_calls"
                } else {
                    "stop"
                }),
            };
            let mut final_chunk = build_chunk(
                message_id.as_ref(),
                model.as_ref(),
                now_ms,
                Json::obj(vec![]),
                Some(finish),
            )?;
            if let Some(current_usage) = &usage {
                if matches!(current_usage, Json::Obj(_) | Json::Arr(_)) {
                    let field = |key: &str| match current_usage.get(key) {
                        Some(v) if v.truthy() => v.clone(),
                        _ => Json::Num(0.0),
                    };
                    let input = field("input_tokens");
                    let output = field("output_tokens");
                    let total = js_add(&input, &output);
                    check_finite(&total)?;
                    final_chunk.set(
                        "usage",
                        Json::obj(vec![
                            ("prompt_tokens", input),
                            ("completion_tokens", output),
                            ("total_tokens", total),
                        ]),
                    );
                }
            }
            results.push(final_chunk);
            finish_reason_sent = Some(Json::Bool(true));
            assign!("finishReasonSent", finish_reason_sent.clone());
        }
        _ => {}
    }

    if !results.is_empty() {
        out.result = Some(Json::Arr(results));
    }
    Some(out)
}

/// `geminiToOpenAIResponse(chunk, state)` response/gemini-to-openai.js
/// (terdaftar gemini/gemini-cli/antigravity/vertex -> openai).
pub fn gemini_to_openai_response(
    chunk: &Json,
    state: &Json,
    tool_names: &Json,
    now_ms: f64,
) -> Option<ResponsePivot> {
    if !chunk.is_obj() || !state.is_obj() || !tool_names.is_obj() {
        return None;
    }
    // Wrapper Antigravity: chunk.response || chunk.
    let response: &Json = match chunk.get("response") {
        Some(r) if r.truthy() => r,
        _ => chunk,
    };
    // response.candidates?.[0]
    let candidate: Option<Json> = match response.get("candidates") {
        Some(Json::Arr(items)) => items.first().cloned(),
        Some(Json::Obj(_)) => response
            .get("candidates")
            .and_then(|c| c.get("0"))
            .cloned(),
        Some(Json::Str(s)) => s.chars().next().map(|c| Json::Str(c.to_string())),
        _ => None,
    };
    let candidate = match candidate {
        Some(c) if c.truthy() => c,
        _ => return Some(ResponsePivot::empty()),
    };

    let mut out = ResponsePivot::empty();
    let mut results: Vec<Json> = Vec::new();
    let mut message_id = state.get("messageId").cloned();
    let mut model = state.get("model").cloned();
    let mut function_index = state.get("functionIndex").cloned();
    let mut gemini_tool_call_count = state.get("geminiToolCallCount").cloned();
    let mut pending_signature = state.get("pendingThoughtSignature").cloned();
    let mut usage = state.get("usage").cloned();

    macro_rules! assign {
        ($key:expr, $value:expr) => {
            out.patch.push(($key.to_owned(), $value))
        };
    }
    macro_rules! push_chunk {
        ($delta:expr, $finish:expr) => {
            results.push(build_chunk(
                message_id.as_ref(),
                model.as_ref(),
                now_ms,
                $delta,
                $finish,
            )?)
        };
    }

    if !opt_truthy(message_id.as_ref()) {
        message_id = Some(match response.get("responseId") {
            Some(v) if v.truthy() => v.clone(),
            _ => Json::Str(format!("msg_{}", number_to_string(now_ms))),
        });
        assign!("messageId", message_id.clone());
        model = Some(match response.get("modelVersion") {
            Some(v) if v.truthy() => v.clone(),
            _ => match &model {
                Some(v) if v.truthy() => v.clone(),
                _ => Json::str("gemini"),
            },
        });
        assign!("model", model.clone());
        function_index = Some(Json::Num(0.0));
        assign!("functionIndex", function_index.clone());
        gemini_tool_call_count = Some(Json::Num(0.0));
        assign!("geminiToolCallCount", gemini_tool_call_count.clone());
        push_chunk!(
            Json::obj(vec![("role", Json::str("assistant"))]),
            None
        );
    }

    // emitFunctionCall JS: satu functionCall part -> satu chunk
    // tool_calls, efek signature, dua assignment state.
    macro_rules! emit_function_call {
        ($function_call:expr, $signature:expr) => {{
            let function_call: &Json = $function_call;
            let signature: Option<&Json> = $signature;
            let tool_name = lookup_tool_name(tool_names, function_call.get("name"))?;
            let args = match function_call.get("args") {
                Some(v) if v.truthy() => v.clone(),
                _ => Json::obj(vec![]),
            };
            let (index_value, next) = js_post_increment(function_index.as_ref())?;
            function_index = Some(next);
            assign!("functionIndex", function_index.clone());
            let call_id = match function_call.get("id") {
                Some(v) if v.truthy() => v.clone(),
                _ => Json::Str(format!(
                    "{}-{}-{}",
                    js_string(&tool_name),
                    number_to_string(now_ms),
                    number_to_string(index_value)
                )),
            };
            if let (Some(sig), Json::Str(id)) = (signature, &call_id) {
                if let Some(sig_str) = sig.as_str() {
                    if !id.is_empty() && !sig_str.is_empty() {
                        out.effects.push((id.clone(), sig_str.to_owned()));
                    }
                }
            }
            let tool_call = Json::obj(vec![
                ("id", call_id),
                ("index", Json::Num(index_value)),
                ("type", Json::str("function")),
                (
                    "function",
                    Json::obj(vec![
                        ("name", tool_name),
                        ("arguments", Json::Str(stringify_json(&args))),
                    ]),
                ),
            ]);
            let count_base = match &gemini_tool_call_count {
                Some(v) if v.truthy() => v.clone(),
                _ => Json::Num(0.0),
            };
            let new_count = js_add(&count_base, &Json::Num(1.0));
            check_finite(&new_count)?;
            gemini_tool_call_count = Some(new_count);
            assign!("geminiToolCallCount", gemini_tool_call_count.clone());
            push_chunk!(
                Json::obj(vec![("tool_calls", Json::Arr(vec![tool_call]))]),
                None
            );
        }};
    }

    let parts = candidate
        .get("content")
        .and_then(|content| content.get("parts"))
        .cloned();
    if let Some(parts) = &parts {
        if parts.truthy() {
            match parts {
                Json::Arr(items) => {
                    for part in items {
                        // part null: JS melempar membaca
                        // .thoughtSignature -> fallback utuh.
                        if matches!(part, Json::Null) {
                            return None;
                        }
                        // Part non-objek: semua properti undefined,
                        // tidak ada cabang yang jalan (sama JS).
                        if !part.is_obj() {
                            continue;
                        }
                        let signature = match part.get("thoughtSignature") {
                            Some(v) if v.truthy() => Some(v.clone()),
                            _ => part.get("thought_signature").cloned(),
                        };
                        if let Some(sig) = &signature {
                            if sig.as_str().is_some() {
                                pending_signature = Some(sig.clone());
                                assign!(
                                    "pendingThoughtSignature",
                                    pending_signature.clone()
                                );
                            }
                        }
                        let is_thought =
                            matches!(part.get("thought"), Some(Json::Bool(true)));
                        let text = part.get("text");
                        let has_text = match text {
                            Some(Json::Str(s)) => !s.is_empty(),
                            Some(_) => true,
                            None => false,
                        };
                        let function_call = part.get("functionCall");
                        let has_function_call = opt_truthy(function_call);
                        if opt_truthy(signature.as_ref()) {
                            if !has_text && !has_function_call {
                                continue;
                            }
                            if has_text {
                                let text = text?.clone();
                                push_chunk!(
                                    Json::obj(vec![(
                                        if is_thought {
                                            "reasoning_content"
                                        } else {
                                            "content"
                                        },
                                        text,
                                    )]),
                                    None
                                );
                            }
                            if has_function_call {
                                emit_function_call!(
                                    function_call?,
                                    signature.as_ref()
                                );
                                pending_signature = Some(Json::Null);
                                assign!(
                                    "pendingThoughtSignature",
                                    pending_signature.clone()
                                );
                            }
                            continue;
                        }
                        if has_text {
                            let text = text?.clone();
                            push_chunk!(
                                Json::obj(vec![(
                                    if is_thought {
                                        "reasoning_content"
                                    } else {
                                        "content"
                                    },
                                    text,
                                )]),
                                None
                            );
                        }
                        if has_function_call {
                            let pending = match &pending_signature {
                                Some(v) if v.truthy() => Some(v.clone()),
                                _ => None,
                            };
                            emit_function_call!(function_call?, pending.as_ref());
                            pending_signature = Some(Json::Null);
                            assign!(
                                "pendingThoughtSignature",
                                pending_signature.clone()
                            );
                        }
                        let inline_data = match part.get("inlineData") {
                            Some(v) if v.truthy() => Some(v),
                            _ => part.get("inline_data"),
                        };
                        if let Some(data) =
                            inline_data.and_then(|d| d.get("data"))
                        {
                            if data.truthy() {
                                let inline = inline_data?;
                                let mime = match inline.get("mimeType") {
                                    Some(v) if v.truthy() => v.clone(),
                                    _ => match inline.get("mime_type") {
                                        Some(v) if v.truthy() => v.clone(),
                                        _ => Json::str("image/png"),
                                    },
                                };
                                let url = format!(
                                    "data:{};base64,{}",
                                    js_string(&mime),
                                    js_string(data)
                                );
                                push_chunk!(
                                    Json::obj(vec![(
                                        "images",
                                        Json::Arr(vec![Json::obj(vec![
                                            ("type", Json::str("image_url")),
                                            (
                                                "image_url",
                                                Json::obj(vec![(
                                                    "url",
                                                    Json::Str(url),
                                                )]),
                                            ),
                                        ])]),
                                    )]),
                                    None
                                );
                            }
                        }
                    }
                }
                // String: for..of mengiterasi karakter, tiap part
                // karakter tidak punya properti apa pun -> no-op.
                Json::Str(_) => {}
                // Objek/angka/bool truthy non-iterable: JS melempar.
                _ => return None,
            }
        }
    }

    let usage_meta = match response.get("usageMetadata") {
        Some(v) if v.truthy() => Some(v),
        _ => chunk.get("usageMetadata"),
    };
    if let Some(gemini_usage) = to_open_ai_usage(usage_meta, "gemini") {
        usage = Some(gemini_usage);
        assign!("usage", usage.clone());
    }

    if let Some(finish_reason_raw) = candidate.get("finishReason") {
        if finish_reason_raw.truthy() {
            let mut finish = to_open_ai_finish(
                Some(finish_reason_raw),
                Some(&Json::str("gemini")),
            );
            if finish.as_str() == Some("stop")
                && js_gt_zero(gemini_tool_call_count.as_ref())
            {
                finish = Json::str("tool_calls");
            }
            let mut final_chunk = build_chunk(
                message_id.as_ref(),
                model.as_ref(),
                now_ms,
                Json::obj(vec![]),
                Some(finish.clone()),
            )?;
            if let Some(current_usage) = &usage {
                if current_usage.truthy() {
                    final_chunk.set("usage", current_usage.clone());
                }
            }
            results.push(final_chunk);
            assign!("finishReason", Some(finish));
        }
    }

    if !results.is_empty() {
        out.result = Some(Json::Arr(results));
    }
    Some(out)
}

/// Envelope hasil pivot response untuk wrapper JS.
fn response_pivot_envelope(out: ResponsePivot) -> String {
    let patch = Json::Arr(
        out.patch
            .into_iter()
            .map(|(key, value)| {
                let has_value = value.is_some();
                Json::Arr(vec![
                    Json::Str(key),
                    Json::Bool(has_value),
                    value.unwrap_or(Json::Null),
                ])
            })
            .collect(),
    );
    let effects = Json::Arr(
        out.effects
            .into_iter()
            .map(|(id, sig)| Json::Arr(vec![Json::Str(id), Json::Str(sig)]))
            .collect(),
    );
    stringify_json(&Json::obj(vec![
        ("result", out.result.unwrap_or(Json::Null)),
        ("patch", patch),
        ("toolCallOps", Json::Arr(out.tool_call_ops)),
        ("effects", effects),
    ]))
}

/// Envelope pivot response Claude -> OpenAI. None = fallback JS.
pub fn translator_claude_to_openai_response_json(input: &str) -> Option<String> {
    let env = parse_json(input)?;
    let chunk = env.get("chunk")?;
    let state = env.get("state")?;
    let tool_names = env.get("toolNames")?;
    let tool_calls_size = match env.get("toolCallsSize") {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => return None,
    };
    let tool_call_entry = match env.get("toolCallEntry") {
        Some(Json::Null) | None => None,
        Some(entry @ Json::Obj(_)) => Some(entry),
        Some(_) => return None,
    };
    let now_ms = match env.get("nowMs") {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => return None,
    };
    let out = claude_to_openai_response(
        chunk,
        state,
        tool_names,
        tool_calls_size,
        tool_call_entry,
        now_ms,
    )?;
    Some(response_pivot_envelope(out))
}

/// Envelope pivot response Gemini/Antigravity -> OpenAI.
/// None = fallback JS.
pub fn translator_gemini_to_openai_response_json(input: &str) -> Option<String> {
    let env = parse_json(input)?;
    let chunk = env.get("chunk")?;
    let state = env.get("state")?;
    let tool_names = env.get("toolNames")?;
    let now_ms = match env.get("nowMs") {
        Some(Json::Num(n)) if n.is_finite() => *n,
        _ => return None,
    };
    let out = gemini_to_openai_response(chunk, state, tool_names, now_ms)?;
    Some(response_pivot_envelope(out))
}

// ─── Lapisan envelope JSON-string untuk binding napi ─────────────────────
//
// Tiap fungsi `*_json` menerima satu string JSON berisi objek
// argumen bernama dan mengembalikan string JSON `{"result": ...}`.
// None berarti input tidak terwakili persis → wrapper JS memakai
// fallback. Field `hasX` membedakan argumen undefined dari null
// (JS membedakannya, JSON tidak). Wiring #[napi] ada di lib.rs
// (koordinator); nama JS-nya camelCase dari nama fungsi di sini
// tanpa awalan `translator_`.

fn envelope(input: &str, run: impl Fn(&Json) -> Json) -> Option<String> {
    let parsed = parse_json(input)?;
    let result = run(&parsed);
    Some(stringify_json(&Json::obj(vec![("result", result)])))
}

fn has_field(env: &Json, key: &str) -> bool {
    matches!(env.get(key), Some(Json::Bool(true)))
}

fn field_or_null<'a>(env: &'a Json, key: &str) -> &'a Json {
    env.get(key).unwrap_or(&Json::Null)
}

/// Envelope `adjustMaxTokens(body, ceiling?)`.
pub fn translator_adjust_max_tokens_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let ceiling = if has_field(env, "hasCeiling") {
            Some(field_or_null(env, "ceiling"))
        } else {
            None
        };
        adjust_max_tokens(field_or_null(env, "body"), ceiling)
    })
}

/// Envelope `filterToOpenAIFormat(body, opts?)`.
pub fn translator_filter_to_open_ai_format_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        filter_to_open_ai_format(
            field_or_null(env, "body"),
            has_field(env, "preserveCacheControl"),
        )
    })
}

/// Envelope `normalizeResponsesInput(input)`.
pub fn translator_normalize_responses_input_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        normalize_responses_input(field_or_null(env, "input")).unwrap_or(Json::Null)
    })
}

/// Envelope `clampResponsesCallId(id, now, seq)`.
pub fn translator_clamp_responses_call_id_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let id = if has_field(env, "hasId") {
            Some(field_or_null(env, "id"))
        } else {
            None
        };
        let now = env.get("now").map(js_number).unwrap_or(0.0);
        let seq = env.get("seq").map(js_number).unwrap_or(0.0);
        Json::Str(clamp_responses_call_id(id, now, seq))
    })
}

/// Envelope `coerceResponsesArguments(value)`.
pub fn translator_coerce_responses_arguments_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let value = if has_field(env, "hasValue") {
            Some(field_or_null(env, "value"))
        } else {
            None
        };
        Json::Str(coerce_responses_arguments(value))
    })
}

/// Envelope `coerceResponsesOutput(value)`.
pub fn translator_coerce_responses_output_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let value = if has_field(env, "hasValue") {
            Some(field_or_null(env, "value"))
        } else {
            None
        };
        Json::Str(coerce_responses_output(value))
    })
}

/// Envelope `convertResponsesApiFormat(body)`.
pub fn translator_convert_responses_api_format_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        convert_responses_api_format(field_or_null(env, "body"))
    })
}

/// Envelope `lastCacheableToolIndex(tools)`.
pub fn translator_last_cacheable_tool_index_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        Json::Num(last_cacheable_tool_index(field_or_null(env, "tools")) as f64)
    })
}

/// Envelope `hasValidContent(msg)`.
pub fn translator_has_valid_content_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        Json::Bool(has_valid_content(field_or_null(env, "msg")))
    })
}

/// Envelope `fixToolUseOrdering(messages)`.
pub fn translator_fix_tool_use_ordering_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        fix_tool_use_ordering(field_or_null(env, "messages"))
    })
}

/// Envelope `ensureTrailingUserTurn(messages, originalLastRole)`.
pub fn translator_ensure_trailing_user_turn_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let role = if has_field(env, "hasOriginalLastRole") {
            Some(field_or_null(env, "originalLastRole"))
        } else {
            None
        };
        ensure_trailing_user_turn(field_or_null(env, "messages"), role)
    })
}

/// Envelope `hoistToolResultImages(body)`.
pub fn translator_hoist_tool_result_images_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        hoist_tool_result_images(field_or_null(env, "body"))
    })
}

/// Envelope `normalizeClaudePassthrough(body, model, defaultSignature)`.
pub fn translator_normalize_claude_passthrough_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let model = env.get("model").and_then(|m| m.as_str()).unwrap_or("");
        let signature = env
            .get("defaultSignature")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        normalize_claude_passthrough(field_or_null(env, "body"), model, signature)
    })
}

/// Envelope `anchorClaudeCache(body)`.
pub fn translator_anchor_claude_cache_json(input: &str) -> Option<String> {
    envelope(input, |env| anchor_claude_cache(field_or_null(env, "body")))
}

/// Envelope `countCacheControlBlocks(body)`.
pub fn translator_count_cache_control_blocks_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        Json::Num(count_cache_control_blocks(field_or_null(env, "body")) as f64)
    })
}

/// Envelope `convertOpenAIContentToParts(content)`.
pub fn translator_convert_open_ai_content_to_parts_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        convert_open_ai_content_to_parts(field_or_null(env, "content"))
    })
}

/// Envelope `extractTextContent(content, separator)`.
pub fn translator_extract_text_content_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let separator = env
            .get("separator")
            .and_then(|s| s.as_str())
            .unwrap_or("");
        Json::Str(extract_text_content(
            field_or_null(env, "content"),
            separator,
        ))
    })
}

/// Envelope `cleanJSONSchemaForAntigravity(schema)`.
pub fn translator_clean_json_schema_for_antigravity_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        clean_json_schema_for_antigravity(field_or_null(env, "schema"))
    })
}

/// Envelope `sanitizeFunctionResponsePayload(value)`.
pub fn translator_sanitize_function_response_payload_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        sanitize_function_response_payload(field_or_null(env, "value"))
    })
}

/// Envelope `normalizeGeminiContents(contents, model)`.
pub fn translator_normalize_gemini_contents_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let model = if has_field(env, "hasModel") {
            Some(field_or_null(env, "model"))
        } else {
            None
        };
        normalize_gemini_contents(field_or_null(env, "contents"), model)
    })
}

/// Envelope `toOpenAIFinish(reason, format)`.
pub fn translator_to_open_ai_finish_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let reason = if has_field(env, "hasReason") {
            Some(field_or_null(env, "reason"))
        } else {
            None
        };
        to_open_ai_finish(reason, env.get("format"))
    })
}

/// Envelope `fromOpenAIFinish(reason, format)`; hasil undefined
/// ditandai `hasResult:false` di samping `result:null`.
pub fn translator_from_open_ai_finish_json(input: &str) -> Option<String> {
    let parsed = parse_json(input)?;
    let reason = if has_field(&parsed, "hasReason") {
        Some(field_or_null(&parsed, "reason"))
    } else {
        None
    };
    let result = from_open_ai_finish(reason, parsed.get("format"));
    Some(stringify_json(&Json::obj(vec![
        ("hasResult", Json::Bool(result.is_some())),
        ("result", result.unwrap_or(Json::Null)),
    ])))
}

/// Envelope `isAdaptiveThinkingUnsupported(model)`.
pub fn translator_is_adaptive_thinking_unsupported_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let model = env.get("model").and_then(|m| m.as_str()).unwrap_or("");
        Json::Bool(is_adaptive_thinking_unsupported(model))
    })
}

/// Envelope `isValidClaudeSignature(signature)`.
pub fn translator_is_valid_claude_signature_json(input: &str) -> Option<String> {
    envelope(input, |env| {
        let signature = if has_field(env, "hasSignature") {
            Some(field_or_null(env, "signature"))
        } else {
            None
        };
        Json::Bool(is_valid_claude_signature(signature))
    })
}

/// Envelope pivot OpenAI -> Claude. None = fallback JS.
pub fn translator_openai_to_claude_request_json(input: &str) -> Option<String> {
    let env = parse_json(input)?;
    let model = env.get("model")?.as_str()?;
    let body = env.get("body")?;
    let stream = if has_field(&env, "hasStream") {
        Some(field_or_null(&env, "stream"))
    } else {
        None
    };
    let ceiling = if has_field(&env, "hasCeiling") {
        Some(field_or_null(&env, "ceiling"))
    } else {
        None
    };
    let system_prompt = env.get("systemPrompt")?.as_str()?;
    let (result, pairs) =
        openai_to_claude_request(model, body, stream, ceiling, system_prompt)?;
    let pairs_json = Json::Arr(
        pairs
            .into_iter()
            .map(|(k, v)| Json::Arr(vec![Json::Str(k), Json::Str(v)]))
            .collect(),
    );
    Some(stringify_json(&Json::obj(vec![
        ("result", result),
        ("toolNameMap", pairs_json),
    ])))
}

/// Envelope pivot OpenAI -> Gemini (cli=false) / Gemini CLI base
/// (cli=true, tanpa envelope). None = fallback JS.
pub fn translator_openai_to_gemini_request_json(input: &str) -> Option<String> {
    let env = parse_json(input)?;
    let model = env.get("model")?.as_str()?;
    let body = env.get("body")?;
    let signature = env.get("signature")?.as_str()?;
    let cached = env.get("cachedSignatures")?;
    if !cached.is_obj() {
        return None;
    }
    let allow_sampling = matches!(env.get("allowSampling"), Some(Json::Bool(true)));
    let result = if has_field(&env, "cli") {
        openai_to_gemini_cli_request(model, body, signature, cached, allow_sampling)?
    } else {
        openai_to_gemini_base(model, body, signature, cached, allow_sampling)?
    };
    Some(stringify_json(&Json::obj(vec![("result", result)])))
}

/// Envelope pivot OpenAI -> Antigravity (antigravity=true) /
/// envelope Gemini CLI (antigravity=false). None = fallback JS.
pub fn translator_openai_to_antigravity_request_json(input: &str) -> Option<String> {
    let env = parse_json(input)?;
    let model = env.get("model")?.as_str()?;
    let body = env.get("body")?;
    let stream = if has_field(&env, "hasStream") {
        Some(field_or_null(&env, "stream"))
    } else {
        None
    };
    let ceiling = if has_field(&env, "hasCeiling") {
        Some(field_or_null(&env, "ceiling"))
    } else {
        None
    };
    let system_prompt = env.get("systemPrompt").and_then(|s| s.as_str()).unwrap_or("");
    let signature_ag = env.get("signatureAg")?.as_str()?;
    let signature_cli = env.get("signatureCli")?.as_str()?;
    let cached = env.get("cachedSignatures")?;
    if !cached.is_obj() {
        return None;
    }
    let allow_sampling = matches!(env.get("allowSampling"), Some(Json::Bool(true)));
    let entropy_env = env.get("entropy")?;
    let entropy = PivotEntropy {
        project: entropy_env.get("project")?.as_str()?.to_owned(),
        request_id: entropy_env.get("requestId")?.as_str()?.to_owned(),
        session_id: entropy_env.get("sessionId")?.as_str()?.to_owned(),
    };
    let result = openai_to_antigravity_request(
        model,
        body,
        stream,
        ceiling,
        system_prompt,
        signature_ag,
        signature_cli,
        cached,
        allow_sampling,
        has_field(&env, "antigravity"),
        &entropy,
    )?;
    Some(stringify_json(&Json::obj(vec![("result", result)])))
}

// ─── Tes ─────────────────────────────────────────────────────────────────
//
// Ekspektasi di bawah adalah perilaku fungsi asli open-sse
// (direkam dari membaca + menjalankan aslinya; korpus JS di
// tests/unit/native-translator.test.js membandingkan fallback,
// asli, dan addon pada kasus yang sama).

#[cfg(test)]
mod tests {
    use super::*;

    fn j(text: &str) -> Json {
        parse_json(text).unwrap_or_else(|| panic!("JSON tes rusak: {text}"))
    }

    /// Bandingkan nilai dengan JSON ekspektasi (urutan kunci ikut
    /// dibandingkan — serializer mempertahankan urutan sisipan).
    fn assert_json(actual: &Json, expected: &str) {
        assert_eq!(stringify_json(actual), stringify_json(&j(expected)));
    }

    #[test]
    fn json_parse_stringify_round_trip() {
        for text in [
            "null",
            "true",
            "123",
            "-0.5e+10",
            "\"a\\nb\\u00e9\\ud83d\\ude00\"",
            "[1,\"x\",{\"k\":[true,null]}]",
            "{\"a\":1,\"b\":{}}",
        ] {
            let parsed = j(text);
            assert_eq!(j(&stringify_json(&parsed)), parsed, "{text}");
        }
        // Kunci duplikat: posisi pertama, nilai terakhir (JSON.parse).
        assert_json(&j("{\"a\":1,\"b\":2,\"a\":3}"), "{\"a\":3,\"b\":2}");
        // Yang ditolak JSON.parse / tidak terwakili → None.
        for bad in ["", "{", "[1,]", "01", "\"\\ud800\"", "\"\\udc00\"", "NaN", "{'a':1}", "1 2"] {
            assert!(parse_json(bad).is_none(), "{bad}");
        }
        // Format angka String(number) JS.
        assert_eq!(number_to_string(64000.0), "64000");
        assert_eq!(number_to_string(0.000001), "0.000001");
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(-0.0), "0");
        assert_eq!(stringify_json(&Json::Num(f64::NAN)), "null");
    }

    #[test]
    fn adjust_max_tokens_cases() {
        let cases: &[(&str, Option<&str>, &str)] = &[
            ("{}", None, "64000"),
            ("{\"max_tokens\":1000}", None, "1000"),
            ("{\"max_tokens\":0}", None, "64000"),
            ("{\"max_tokens\":100000}", None, "64000"),
            ("{\"max_tokens\":100000}", Some("128000"), "100000"),
            // Tools menaikkan ke minimum 32000.
            ("{\"max_tokens\":1000,\"tools\":[{}]}", None, "32000"),
            ("{\"max_tokens\":1000,\"tools\":[]}", None, "1000"),
            // Budget thinking: wajib strictly greater.
            (
                "{\"max_tokens\":8000,\"thinking\":{\"budget_tokens\":8000}}",
                None,
                "9024",
            ),
            (
                "{\"max_tokens\":9000,\"thinking\":{\"budget_tokens\":8000}}",
                None,
                "9000",
            ),
            // Urutan asli: naik di atas budget, BARU clamp ceiling.
            (
                "{\"max_tokens\":1000,\"thinking\":{\"budget_tokens\":100000}}",
                None,
                "64000",
            ),
            (
                "{\"max_tokens\":1000,\"thinking\":{\"budget_tokens\":100000}}",
                Some("128000"),
                "101024",
            ),
        ];
        for (body, ceiling, expected) in cases {
            let ceiling_json = ceiling.map(j);
            let result = adjust_max_tokens(&j(body), ceiling_json.as_ref());
            assert_json(&result, expected);
        }
    }

    #[test]
    fn filter_to_open_ai_format_cases() {
        // Developer → system, thinking dibuang, teks diratakan.
        assert_json(
            &filter_to_open_ai_format(
                &j("{\"messages\":[{\"role\":\"developer\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":[{\"type\":\"thinking\",\"thinking\":\"x\"},{\"type\":\"text\",\"text\":\"yo\"}]}]}"),
                false,
            ),
            "{\"messages\":[{\"role\":\"system\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":\"yo\"}]}",
        );
        // Pesan teks kosong dibuang; pesan tool tidak pernah.
        assert_json(
            &filter_to_open_ai_format(
                &j("{\"messages\":[{\"role\":\"user\",\"content\":\"  \"},{\"role\":\"tool\",\"content\":\"\",\"tool_call_id\":\"c1\"},{\"role\":\"user\",\"content\":\"ok\"}]}"),
                false,
            ),
            "{\"messages\":[{\"role\":\"tool\",\"content\":\"\",\"tool_call_id\":\"c1\"},{\"role\":\"user\",\"content\":\"ok\"}]}",
        );
        // signature dibuang; cache_control hanya bila dipertahankan.
        let body = "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"image_url\",\"image_url\":{\"url\":\"u\"},\"signature\":\"s\",\"cache_control\":{\"type\":\"ephemeral\"}}]}]}";
        assert_json(
            &filter_to_open_ai_format(&j(body), false),
            "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"image_url\",\"image_url\":{\"url\":\"u\"}}]}]}",
        );
        assert_json(
            &filter_to_open_ai_format(&j(body), true),
            "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"image_url\",\"image_url\":{\"url\":\"u\"},\"cache_control\":{\"type\":\"ephemeral\"}}]}]}",
        );
        // Tools Claude + Gemini dinormalisasi; tool_choice any → required.
        assert_json(
            &filter_to_open_ai_format(
                &j("{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"tools\":[{\"name\":\"f\",\"description\":\"d\",\"input_schema\":{\"type\":\"object\"}},{\"functionDeclarations\":[{\"name\":\"g\",\"parameters\":{\"type\":\"object\"}}]}],\"tool_choice\":{\"type\":\"any\"}}"),
                false,
            ),
            "{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"tools\":[{\"type\":\"function\",\"function\":{\"name\":\"f\",\"description\":\"d\",\"parameters\":{\"type\":\"object\"}}},{\"type\":\"function\",\"function\":{\"name\":\"g\",\"description\":\"\",\"parameters\":{\"type\":\"object\"}}}],\"tool_choice\":\"required\"}",
        );
        // Tools kosong dibuang; tanpa messages body lewat apa adanya.
        assert_json(
            &filter_to_open_ai_format(
                &j("{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"tools\":[]}"),
                false,
            ),
            "{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}",
        );
        assert_json(
            &filter_to_open_ai_format(&j("{\"model\":\"x\"}"), false),
            "{\"model\":\"x\"}",
        );
    }

    #[test]
    fn responses_input_and_coerce_cases() {
        assert_json(
            &normalize_responses_input(&j("\"hello\"")).unwrap(),
            "[{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"hello\"}]}]",
        );
        assert_json(
            &normalize_responses_input(&j("\"  \"")).unwrap(),
            "[{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"...\"}]}]",
        );
        assert!(normalize_responses_input(&j("[]")).is_some());
        assert!(normalize_responses_input(&j("42")).is_none());
        assert!(normalize_responses_input(&Json::Null).is_none());

        assert_eq!(clamp_responses_call_id(Some(&j("\"call_1\"")), 1.0, 2.0), "call_1");
        let long = format!("\"{}\"", "x".repeat(70));
        assert_eq!(
            clamp_responses_call_id(Some(&j(&long)), 1.0, 2.0).len(),
            64
        );
        assert_eq!(clamp_responses_call_id(None, 1700000000000.0, 3.0), "call_1700000000000_3");
        assert_eq!(clamp_responses_call_id(Some(&j("\"\"")), 5.0, 1.0), "call_5_1");
        assert_eq!(clamp_responses_call_id(Some(&j("42")), 5.0, 1.0), "call_5_1");

        assert_eq!(coerce_responses_arguments(None), "{}");
        assert_eq!(coerce_responses_arguments(Some(&Json::Null)), "{}");
        assert_eq!(coerce_responses_arguments(Some(&j("\"\""))), "{}");
        assert_eq!(coerce_responses_arguments(Some(&j("\"{\\\"a\\\":1}\""))), "{\"a\":1}");
        assert_eq!(coerce_responses_arguments(Some(&j("\"{oops\""))), "{}");
        assert_eq!(coerce_responses_arguments(Some(&j("{\"a\":1}"))), "{\"a\":1}");
        assert_eq!(coerce_responses_arguments(Some(&j("[1,2]"))), "[1,2]");

        assert_eq!(coerce_responses_output(None), "");
        assert_eq!(coerce_responses_output(Some(&j("\"txt\""))), "txt");
        assert_eq!(
            coerce_responses_output(Some(&j("[{\"text\":\"a\"},{\"text\":\"b\"}]"))),
            "ab"
        );
        assert_eq!(coerce_responses_output(Some(&j("{\"x\":1}"))), "{\"x\":1}");
        assert_eq!(coerce_responses_output(Some(&j("42"))), "42");
    }

    #[test]
    fn convert_responses_api_format_cases() {
        assert_json(
            &convert_responses_api_format(&j(
                "{\"model\":\"m\",\"instructions\":\"sys\",\"input\":[{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"hi\"}]},{\"type\":\"function_call\",\"call_id\":\"c1\",\"name\":\"f\",\"arguments\":\"{}\"},{\"type\":\"function_call_output\",\"call_id\":\"c1\",\"output\":\"done\"},{\"type\":\"reasoning\",\"summary\":[]}],\"store\":true}",
            )),
            "{\"model\":\"m\",\"messages\":[{\"role\":\"system\",\"content\":\"sys\"},{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"hi\"}]},{\"role\":\"assistant\",\"content\":null,\"tool_calls\":[{\"id\":\"c1\",\"type\":\"function\",\"function\":{\"name\":\"f\",\"arguments\":\"{}\"}}]},{\"role\":\"tool\",\"tool_call_id\":\"c1\",\"content\":\"done\"}]}",
        );
        // Tanpa input: body apa adanya. Input string: placeholder user.
        assert_json(
            &convert_responses_api_format(&j("{\"model\":\"m\"}")),
            "{\"model\":\"m\"}",
        );
        assert_json(
            &convert_responses_api_format(&j("{\"input\":\"halo\"}")),
            "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"halo\"}]}]}",
        );
        // function_call tanpa nama dilewati tapi pesan assistant tetap lahir.
        assert_json(
            &convert_responses_api_format(&j(
                "{\"input\":[{\"type\":\"function_call\",\"call_id\":\"c1\",\"name\":\"  \",\"arguments\":\"{}\"}]}",
            )),
            "{\"messages\":[{\"role\":\"assistant\",\"content\":null,\"tool_calls\":[]}]}",
        );
    }

    #[test]
    fn claude_helpers_cases() {
        assert_eq!(last_cacheable_tool_index(&j("[]")), -1);
        assert_eq!(last_cacheable_tool_index(&j("[{},{\"defer_loading\":true}]")), 0);
        assert_eq!(last_cacheable_tool_index(&j("[{\"defer_loading\":true}]")), -1);
        assert_eq!(last_cacheable_tool_index(&j("\"x\"")), -1);

        assert!(has_valid_content(&j("{\"content\":\"hi\"}")));
        assert!(!has_valid_content(&j("{\"content\":\"  \"}")));
        assert!(has_valid_content(&j(
            "{\"content\":[{\"type\":\"tool_result\",\"content\":\"x\"}]}"
        )));
        assert!(has_valid_content(&j(
            "{\"content\":{\"type\":\"container_upload\",\"file_id\":\"f\"}}"
        )));
        assert!(!has_valid_content(&j(
            "{\"content\":[{\"type\":\"thinking\",\"thinking\":\"x\"}]}"
        )));
        assert!(!has_valid_content(&j("{}")));

        // Teks setelah tool_use dibuang; se-role digabung tool_result dulu.
        assert_json(
            &fix_tool_use_ordering(&j(
                "[{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"a\"},{\"type\":\"tool_use\",\"id\":\"t1\"},{\"type\":\"text\",\"text\":\"b\"}]},{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"note\"}]},{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\"}]}]",
            )),
            "[{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"a\"},{\"type\":\"tool_use\",\"id\":\"t1\"}]},{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\"},{\"type\":\"text\",\"text\":\"note\"}]}]",
        );

        assert_json(
            &ensure_trailing_user_turn(
                &j("[{\"role\":\"assistant\",\"content\":\"x\"}]"),
                Some(&j("\"user\"")),
            ),
            "[{\"role\":\"assistant\",\"content\":\"x\"},{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"Continue.\"}]}]",
        );
        // Klien memang mengakhiri di assistant (prefill): biarkan.
        assert_json(
            &ensure_trailing_user_turn(
                &j("[{\"role\":\"assistant\",\"content\":\"x\"}]"),
                Some(&j("\"assistant\"")),
            ),
            "[{\"role\":\"assistant\",\"content\":\"x\"}]",
        );
    }

    #[test]
    fn adaptive_thinking_haiku_versions() {
        for (model, expected) in [
            ("claude-haiku-4-5", true),
            ("claude-haiku-4.5", true),
            ("claude-3-5-haiku-20241022", true),
            ("claude-4.5-haiku", true),
            ("haiku", true),
            ("claude-haiku-5", false),
            ("claude-5-haiku", false),
            ("claude-sonnet-4-5", false),
            ("gpt-5", false),
            ("", false),
        ] {
            assert_eq!(is_adaptive_thinking_unsupported(model), expected, "{model}");
        }
    }

    #[test]
    fn claude_signature_validation() {
        // "Eg==" terdekode [0x12]; "RWc9PQ==" terdekode "Eg==".
        assert!(is_valid_claude_signature(Some(&j("\"Eg==\""))));
        assert!(is_valid_claude_signature(Some(&j("\"RWc9PQ==\""))));
        assert!(is_valid_claude_signature(Some(&j("\"prefix#Eg==\""))));
        assert!(!is_valid_claude_signature(Some(&j("\"Ew==\""))));
        assert!(!is_valid_claude_signature(Some(&j("\"xyz\""))));
        assert!(!is_valid_claude_signature(Some(&j("\"\""))));
        assert!(!is_valid_claude_signature(None));
    }

    #[test]
    fn normalize_claude_passthrough_cases() {
        // System tengah dilipat ke user sebelumnya; teks kosong dibuang.
        assert_json(
            &normalize_claude_passthrough(
                &j("{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"},{\"role\":\"system\",\"content\":\"reminder\"},{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"ok\"},{\"type\":\"text\",\"text\":\"  \"}]}]}"),
                "claude-sonnet-4-5",
                "SIG",
            ),
            "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"hi\"},{\"type\":\"text\",\"text\":\"reminder\"}]},{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"ok\"}]}]}",
        );
        // Haiku lama: adaptive diturunkan, effort dibuang.
        assert_json(
            &normalize_claude_passthrough(
                &j("{\"thinking\":{\"type\":\"adaptive\"},\"output_config\":{\"effort\":\"high\"},\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"),
                "claude-haiku-4-5",
                "SIG",
            ),
            "{\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":10000},\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}",
        );
        // Thinking asing dibuang; placeholder disisipkan bila thinking
        // enabled + ada tool_use tanpa thinking yang sah.
        assert_json(
            &normalize_claude_passthrough(
                &j("{\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":8000},\"messages\":[{\"role\":\"user\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":[{\"type\":\"thinking\",\"thinking\":\"x\",\"signature\":\"asing\"},{\"type\":\"tool_use\",\"id\":\"t1\",\"name\":\"f\",\"input\":{}}]},{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"ok\"}]}]}"),
                "claude-sonnet-4-5",
                "SIG",
            ),
            "{\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":8000},\"messages\":[{\"role\":\"user\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":[{\"type\":\"thinking\",\"thinking\":\".\",\"signature\":\"SIG\"},{\"type\":\"tool_use\",\"id\":\"t1\",\"name\":\"f\",\"input\":{}}]},{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"ok\"}]}]}",
        );
        // server_tool_use ber-id asing + result-nya dibuang berpasangan.
        assert_json(
            &normalize_claude_passthrough(
                &j("{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":[{\"type\":\"server_tool_use\",\"id\":\"call_123\",\"name\":\"analyze_image\"},{\"type\":\"text\",\"text\":\"lihat\"}]},{\"role\":\"user\",\"content\":[{\"type\":\"web_search_tool_result\",\"tool_use_id\":\"call_123\",\"content\":[]},{\"type\":\"text\",\"text\":\"lanjut\"}]}]}"),
                "claude-sonnet-4-5",
                "SIG",
            ),
            "{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"},{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"lihat\"}]},{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"lanjut\"}]}]}",
        );
    }

    #[test]
    fn anchor_claude_cache_cases() {
        assert_json(
            &anchor_claude_cache(&j(
                "{\"system\":[{\"type\":\"text\",\"text\":\"sys\"}],\"tools\":[{\"name\":\"f\"},{\"name\":\"g\",\"defer_loading\":true,\"cache_control\":{\"type\":\"ephemeral\"}}],\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"hi\"}]},{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"ok\"}]},{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"done\"}]}]}",
            )),
            "{\"system\":[{\"type\":\"text\",\"text\":\"sys\",\"cache_control\":{\"type\":\"ephemeral\",\"ttl\":\"1h\"}}],\"tools\":[{\"name\":\"f\",\"cache_control\":{\"type\":\"ephemeral\",\"ttl\":\"1h\"}},{\"name\":\"g\",\"defer_loading\":true}],\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"hi\"}]},{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"ok\",\"cache_control\":{\"type\":\"ephemeral\"}}]},{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"done\",\"cache_control\":{\"type\":\"ephemeral\"}}]}]}",
        );
        assert_eq!(
            count_cache_control_blocks(&j(
                "{\"system\":[{\"cache_control\":{}}],\"messages\":[{\"content\":[{\"cache_control\":{}},{\"type\":\"text\"}]}]}"
            )),
            2
        );
    }

    #[test]
    fn hoist_tool_result_images_cases() {
        assert_json(
            &hoist_tool_result_images(&j(
                "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":[{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"data\":\"AA\"}}]}]}]}",
            )),
            "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":[{\"type\":\"text\",\"text\":\"(image attached below)\"}]},{\"type\":\"text\",\"text\":\"[Image from tool result t1]\"},{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"data\":\"AA\"}}]}]}",
        );
        // Tanpa gambar: body apa adanya.
        let body = "{\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        assert_json(&hoist_tool_result_images(&j(body)), body);
    }

    #[test]
    fn gemini_content_parts_cases() {
        assert_json(
            &convert_open_ai_content_to_parts(&j("\"halo\"")),
            "[{\"text\":\"halo\"}]",
        );
        assert_json(
            &convert_open_ai_content_to_parts(&j(
                "[{\"type\":\"text\",\"text\":\"a\"},{\"type\":\"image_url\",\"image_url\":{\"url\":\"data:image/png;base64,AA==\"}},{\"type\":\"image_url\",\"image_url\":{\"url\":\"https://x.test/pic.JPG?v=1\"}},{\"type\":\"input_audio\",\"input_audio\":{\"data\":\"BB\",\"format\":\"mp3\"}},{\"type\":\"file\",\"file\":{\"file_data\":\"data:application/pdf;base64,CC\"}}]",
            )),
            "[{\"text\":\"a\"},{\"inlineData\":{\"mime_type\":\"image/png\",\"data\":\"AA==\"}},{\"fileData\":{\"fileUri\":\"https://x.test/pic.JPG?v=1\",\"mimeType\":\"image/jpeg\"}},{\"inlineData\":{\"mime_type\":\"audio/mpeg\",\"data\":\"BB\"}},{\"inlineData\":{\"mime_type\":\"application/pdf\",\"data\":\"CC\"}}]",
        );
        assert_eq!(remote_image_mime_type("https://x.test/a.webp"), "image/webp");
        assert_eq!(remote_image_mime_type("bukan url"), "image/png");
        assert_eq!(
            extract_text_content(
                &j("[{\"type\":\"text\",\"text\":\"a\"},{\"type\":\"image_url\"},{\"type\":\"text\",\"text\":\"b\"}]"),
                "-"
            ),
            "a-b"
        );
        assert_eq!(extract_text_content(&j("42"), ""), "");
    }

    #[test]
    fn clean_json_schema_cases() {
        // Kata kunci tak didukung + x- dibuang rekursif; required
        // yang tak ada di properties dibuang.
        assert_json(
            &clean_json_schema_for_antigravity(&j(
                "{\"type\":\"object\",\"title\":\"T\",\"x-foo\":1,\"properties\":{\"a\":{\"type\":\"string\",\"minLength\":2,\"format\":\"email\"}},\"required\":[\"a\",\"hilang\"],\"additionalProperties\":false}",
            )),
            "{\"type\":\"object\",\"properties\":{\"a\":{\"type\":\"string\"}},\"required\":[\"a\"]}",
        );
        // const → enum string; enum numerik → string + type.
        assert_json(
            &clean_json_schema_for_antigravity(&j(
                "{\"type\":\"object\",\"properties\":{\"mode\":{\"const\":\"fast\"},\"level\":{\"enum\":[1,2]}},\"required\":[\"mode\"]}",
            )),
            "{\"type\":\"object\",\"properties\":{\"mode\":{\"enum\":[\"fast\"],\"type\":\"string\"},\"level\":{\"enum\":[\"1\",\"2\"],\"type\":\"string\"}},\"required\":[\"mode\"]}",
        );
        // anyOf memilih cabang object; type array diratakan.
        assert_json(
            &clean_json_schema_for_antigravity(&j(
                "{\"type\":\"object\",\"properties\":{\"v\":{\"anyOf\":[{\"type\":\"null\"},{\"type\":\"object\",\"properties\":{\"x\":{\"type\":\"string\"}}}]},\"s\":{\"type\":[\"string\",\"null\"]}},\"required\":[\"v\"]}",
            )),
            "{\"type\":\"object\",\"properties\":{\"v\":{\"type\":\"object\",\"properties\":{\"x\":{\"type\":\"string\"}}},\"s\":{\"type\":\"string\"}},\"required\":[\"v\"]}",
        );
        // allOf digabung; prefixItems jadi items; array tanpa items
        // diberi placeholder; object kosong diberi reason.
        assert_json(
            &clean_json_schema_for_antigravity(&j(
                "{\"allOf\":[{\"properties\":{\"a\":{\"type\":\"string\"}},\"required\":[\"a\"]},{\"properties\":{\"b\":{\"type\":\"array\",\"prefixItems\":[{\"type\":\"integer\"}]}}}]}",
            )),
            "{\"properties\":{\"a\":{\"type\":\"string\"},\"b\":{\"type\":\"array\",\"items\":{\"type\":\"integer\"}}},\"required\":[\"a\"],\"type\":\"object\"}",
        );
        assert_json(
            &clean_json_schema_for_antigravity(&j("{}")),
            "{\"type\":\"object\",\"properties\":{\"reason\":{\"type\":\"string\",\"description\":\"Brief explanation of why you are calling this tool\"}},\"required\":[\"reason\"]}",
        );
        assert_json(
            &clean_json_schema_for_antigravity(&j(
                "{\"type\":\"object\",\"properties\":{\"tags\":{\"type\":\"array\"}},\"required\":[\"tags\"]}",
            )),
            "{\"type\":\"object\",\"properties\":{\"tags\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}}},\"required\":[\"tags\"]}",
        );
        // Bukan objek: lewat apa adanya.
        assert_json(&clean_json_schema_for_antigravity(&j("\"x\"")), "\"x\"");
        assert_json(&clean_json_schema_for_antigravity(&Json::Null), "null");
    }

    #[test]
    fn gemini_contents_cases() {
        assert_json(
            &sanitize_function_response_payload(&j(
                "{\"$ref\":\"#/defs/x\",\"nested\":[{\"$ref\":\"y\"}]}",
            )),
            "{\"_ref\":\"#/defs/x\",\"nested\":[{\"_ref\":\"y\"}]}",
        );
        // Gabung se-role, user pembuka + penutup disisipkan.
        assert_json(
            &normalize_gemini_contents(
                &j("[{\"role\":\"model\",\"parts\":[{\"text\":\"a\"}]},{\"role\":\"model\",\"parts\":[{\"text\":\"b\"}]}]"),
                None,
            ),
            "[{\"role\":\"user\",\"parts\":[{\"text\":\"...\"}]},{\"role\":\"model\",\"parts\":[{\"text\":\"a\"},{\"text\":\"b\"}]},{\"role\":\"user\",\"parts\":[{\"text\":\"Continue.\"}]}]",
        );
        // Model berakhir functionCall → functionResponse sintetis.
        assert_json(
            &normalize_gemini_contents(
                &j("[{\"role\":\"user\",\"parts\":[{\"text\":\"hi\"}]},{\"role\":\"model\",\"parts\":[{\"functionCall\":{\"name\":\"f\",\"id\":\"c1\"}}]}]"),
                None,
            ),
            "[{\"role\":\"user\",\"parts\":[{\"text\":\"hi\"}]},{\"role\":\"model\",\"parts\":[{\"functionCall\":{\"name\":\"f\",\"id\":\"c1\"}}]},{\"role\":\"user\",\"parts\":[{\"functionResponse\":{\"name\":\"f\",\"response\":{\"result\":\"Continue.\"},\"id\":\"c1\"}}]}]",
        );
        assert!(is_gemini4_model("gemini-4"));
        assert!(is_gemini4_model("google/gemini-4-flash"));
        assert!(!is_gemini4_model("gemini-40"));
        assert!(!is_gemini4_model("gemini-3-flash"));
    }

    #[test]
    fn finish_reason_mapping_cases() {
        let to = |reason: &str, format: &str| {
            to_open_ai_finish(Some(&j(reason)), Some(&j(format)))
        };
        assert_json(&to("\"end_turn\"", "\"claude\""), "\"stop\"");
        assert_json(&to("\"max_tokens\"", "\"claude\""), "\"length\"");
        assert_json(&to("\"tool_use\"", "\"claude\""), "\"tool_calls\"");
        assert_json(&to("\"refusal\"", "\"claude\""), "\"content_filter\"");
        assert_json(&to("\"STOP\"", "\"gemini\""), "\"stop\"");
        assert_json(&to("\"MAX_TOKENS\"", "\"gemini\""), "\"length\"");
        assert_json(&to("\"safety\"", "\"gemini\""), "\"content_filter\"");
        assert_json(&to("\"tool-calls\"", "\"commandcode\""), "\"tool_calls\"");
        assert_json(&to("\"length\"", "\"kiro\""), "\"length\"");
        assert_json(&to("\"stop\"", "\"openai\""), "\"stop\"");
        assert_json(
            &to_open_ai_finish(None, Some(&j("\"claude\""))),
            "\"stop\"",
        );

        let from = |reason: &str, format: &str| {
            from_open_ai_finish(Some(&j(reason)), Some(&j(format)))
        };
        assert_json(&from("\"stop\"", "\"claude\"").unwrap(), "\"end_turn\"");
        assert_json(&from("\"length\"", "\"claude\"").unwrap(), "\"max_tokens\"");
        assert_json(&from("\"tool_calls\"", "\"claude\"").unwrap(), "\"tool_use\"");
        assert_json(
            &from("\"content_filter\"", "\"claude\"").unwrap(),
            "\"refusal\"",
        );
        assert_json(&from("\"stop\"", "\"gemini\"").unwrap(), "\"stop\"");
        assert!(from_open_ai_finish(None, Some(&j("\"gemini\""))).is_none());
    }

    #[test]
    fn envelope_layer_cases() {
        assert_eq!(
            translator_adjust_max_tokens_json("{\"body\":{\"max_tokens\":10}}").unwrap(),
            "{\"result\":10}"
        );
        assert_eq!(
            translator_from_open_ai_finish_json(
                "{\"hasReason\":false,\"format\":\"gemini\"}"
            )
            .unwrap(),
            "{\"hasResult\":false,\"result\":null}"
        );
        assert!(translator_adjust_max_tokens_json("{rusak").is_none());
        assert_eq!(
            translator_clamp_responses_call_id_json(
                "{\"hasId\":false,\"now\":5,\"seq\":2}"
            )
            .unwrap(),
            "{\"result\":\"call_5_2\"}"
        );
    }

    /// Golden differential pivot vs JS hidup
    /// (fixtures/translator-pivot-golden.json, generate-pivot.mjs).
    /// Perbandingan string JSON persis, urutan kunci terkunci.
    #[test]
    fn pivot_golden_per_target() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/translator-pivot-golden.json"
        );
        let text = std::fs::read_to_string(path).expect("fixtures/translator-pivot-golden.json");
        let doc = parse_json(&text).expect("golden valid");
        let cases = match doc.get("cases") {
            Some(Json::Arr(cases)) => cases.clone(),
            _ => panic!("cases array"),
        };
        // Persis 77, bukan >=: fixture hilang/tertimpa tidak boleh
        // lolos diam-diam. Naikkan bersama kasus baru yang disengaja.
        assert_eq!(cases.len(), 83, "golden pivot harus persis 83 kasus");
        let mut counts = std::collections::BTreeMap::new();
        let mut failures = Vec::new();
        for case in &cases {
            let name = case.get("name").and_then(|n| n.as_str()).unwrap_or("?");
            let target = case.get("target").and_then(|t| t.as_str()).unwrap_or("?");
            *counts.entry(target.to_owned()).or_insert(0usize) += 1;
            let input = stringify_json(case.get("input").expect("input"));
            let actual = match target {
                "claude" => translator_openai_to_claude_request_json(&input),
                "gemini" | "gemini-cli-base" => {
                    translator_openai_to_gemini_request_json(&input)
                }
                "gemini-cli" | "antigravity" => {
                    translator_openai_to_antigravity_request_json(&input)
                }
                other => panic!("target tidak dikenal {other}"),
            };
            let fallback = matches!(case.get("fallback"), Some(Json::Bool(true)));
            match (actual, fallback) {
                (None, true) => {}
                (None, false) => {
                    failures.push(format!("{target}/{name}: Rust fallback, JS sukses"))
                }
                (Some(out), true) => failures.push(format!(
                    "{target}/{name}: fallback diharapkan, Rust sukses {out}"
                )),
                (Some(out), false) => {
                    let expected = stringify_json(case.get("expected").expect("expected"));
                    if out != expected {
                        failures.push(format!(
                            "{target}/{name}:\n  expected {expected}\n  actual   {out}"
                        ));
                    }
                }
            }
        }
        eprintln!("golden pivot per target: {counts:?} total {}", cases.len());
        let expected_counts: std::collections::BTreeMap<String, usize> = [
            ("antigravity".to_owned(), 18),
            ("claude".to_owned(), 33),
            ("gemini".to_owned(), 27),
            ("gemini-cli".to_owned(), 3),
            ("gemini-cli-base".to_owned(), 2),
        ]
        .into_iter()
        .collect();
        assert_eq!(counts, expected_counts, "golden per target harus persis");
        assert!(
            failures.is_empty(),
            "{} kasus gagal:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }
    /// Golden differential pivot response vs JS hidup
    /// (fixtures/translator-response-pivot-golden.json,
    /// generate-response-pivot.mjs). Result dibandingkan string
    /// JSON persis; patch/ops Rust diterapkan ke seed lalu state
    /// sesudah + isi toolCalls + effects dibandingkan persis.
    #[test]
    fn response_pivot_golden_per_target() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/fixtures/translator-response-pivot-golden.json"
        );
        let text =
            std::fs::read_to_string(path).expect("fixtures/translator-response-pivot-golden.json");
        let doc = parse_json(&text).expect("golden valid");
        let cases = match doc.get("cases") {
            Some(Json::Arr(cases)) => cases.clone(),
            _ => panic!("cases array"),
        };
        assert_eq!(cases.len(), 82, "golden response pivot harus persis 82 kasus");
        let mut counts = std::collections::BTreeMap::new();
        let mut failures = Vec::new();
        for case in &cases {
            let name = case.get("name").and_then(|n| n.as_str()).unwrap_or("?");
            let target = case.get("target").and_then(|t| t.as_str()).unwrap_or("?");
            *counts.entry(target.to_owned()).or_insert(0usize) += 1;
            let input = stringify_json(case.get("input").expect("input"));
            let actual = match target {
                "claude" => translator_claude_to_openai_response_json(&input),
                "gemini" => translator_gemini_to_openai_response_json(&input),
                other => panic!("target tidak dikenal {other}"),
            };
            let fallback = matches!(case.get("fallback"), Some(Json::Bool(true)));
            let out = match (actual, fallback) {
                (None, true) => continue,
                (None, false) => {
                    failures.push(format!("{target}/{name}: Rust fallback, JS sukses"));
                    continue;
                }
                (Some(out), true) => {
                    failures.push(format!(
                        "{target}/{name}: fallback diharapkan, Rust sukses {out}"
                    ));
                    continue;
                }
                (Some(out), false) => out,
            };
            let envelope = parse_json(&out).expect("envelope Rust valid");
            let expected = case.get("expected").expect("expected");
            let mut check = |label: &str, actual_json: &Json, expected_json: &Json| {
                let actual_text = stringify_json(actual_json);
                let expected_text = stringify_json(expected_json);
                if actual_text != expected_text {
                    failures.push(format!(
                        "{target}/{name} {label}:\n  expected {expected_text}\n  actual   {actual_text}"
                    ));
                }
            };
            check(
                "result",
                envelope.get("result").expect("result"),
                expected.get("result").expect("expected result"),
            );
            check(
                "effects",
                envelope.get("effects").expect("effects"),
                expected.get("effects").expect("expected effects"),
            );
            // Terapkan patch ke seed state persis wrapper JS.
            let seed = case.get("seed").expect("seed");
            let mut state_after = seed.get("state").expect("seed state").clone();
            if let Some(Json::Arr(patch)) = envelope.get("patch") {
                for entry in patch {
                    let Json::Arr(parts) = entry else {
                        panic!("patch entry array")
                    };
                    let key = parts[0].as_str().expect("patch key");
                    let value = if matches!(parts[1], Json::Bool(true)) {
                        parts[2].clone()
                    } else {
                        Json::obj(vec![("$undefined", Json::Bool(true))])
                    };
                    state_after.set(key, value);
                }
            }
            let write_fields: &[&str] = if target == "claude" {
                &[
                    "messageId",
                    "model",
                    "toolCallIndex",
                    "serverToolBlockIndex",
                    "finishReason",
                    "finishReasonSent",
                    "usage",
                    "textBlockStarted",
                    "thinkingBlockStarted",
                ]
            } else {
                &[
                    "messageId",
                    "model",
                    "functionIndex",
                    "geminiToolCallCount",
                    "pendingThoughtSignature",
                    "usage",
                    "finishReason",
                ]
            };
            let mut state_entries = Vec::new();
            if let Json::Obj(pairs) = &state_after {
                for (key, value) in pairs {
                    if !write_fields.contains(&key.as_str()) {
                        continue;
                    }
                    let is_undefined = matches!(
                        value.get("$undefined"),
                        Some(Json::Bool(true))
                    ) && matches!(value, Json::Obj(p) if p.len() == 1);
                    state_entries.push(Json::Arr(vec![
                        Json::Str(key.clone()),
                        Json::Bool(!is_undefined),
                        if is_undefined {
                            Json::Null
                        } else {
                            value.clone()
                        },
                    ]));
                }
            }
            check(
                "stateAfter",
                &Json::Arr(state_entries),
                expected.get("stateAfter").expect("expected stateAfter"),
            );
            // Terapkan ops ke seed toolCalls persis wrapper JS.
            let mut tool_calls: Vec<(Json, Json)> = match seed.get("toolCalls") {
                Some(Json::Arr(pairs)) => pairs
                    .iter()
                    .map(|pair| match pair {
                        Json::Arr(kv) => (kv[0].clone(), kv[1].clone()),
                        _ => panic!("seed toolCalls pair"),
                    })
                    .collect(),
                _ => panic!("seed toolCalls array"),
            };
            if let Some(Json::Arr(ops)) = envelope.get("toolCallOps") {
                for op in ops {
                    let Json::Arr(parts) = op else {
                        panic!("op array")
                    };
                    let op_name = parts[0].as_str().expect("op name");
                    let key = &parts[1];
                    match op_name {
                        "set" => {
                            if let Some(slot) =
                                tool_calls.iter_mut().find(|(k, _)| k == key)
                            {
                                slot.1 = parts[2].clone();
                            } else {
                                tool_calls.push((key.clone(), parts[2].clone()));
                            }
                        }
                        "appendArgs" => {
                            let slot = tool_calls
                                .iter_mut()
                                .find(|(k, _)| k == key)
                                .expect("appendArgs entri ada");
                            let function = slot
                                .1
                                .get_mut("function")
                                .expect("entri function");
                            let new_arguments =
                                match function.get("arguments").cloned() {
                                    Some(old) => js_add(&old, &parts[2]),
                                    None => Json::Str(format!(
                                        "undefined{}",
                                        js_string(&parts[2])
                                    )),
                                };
                            function.set("arguments", new_arguments);
                        }
                        other => panic!("op tidak dikenal {other}"),
                    }
                }
            }
            let tool_calls_json = Json::Arr(
                tool_calls
                    .into_iter()
                    .map(|(k, v)| Json::Arr(vec![k, v]))
                    .collect(),
            );
            check(
                "toolCallsAfter",
                &tool_calls_json,
                expected
                    .get("toolCallsAfter")
                    .expect("expected toolCallsAfter"),
            );
        }
        eprintln!(
            "golden response pivot per target: {counts:?} total {}",
            cases.len()
        );
        let expected_counts: std::collections::BTreeMap<String, usize> = [
            ("claude".to_owned(), 41),
            ("gemini".to_owned(), 41),
        ]
        .into_iter()
        .collect();
        assert_eq!(counts, expected_counts, "golden per target harus persis");
        assert!(
            failures.is_empty(),
            "{} kasus gagal:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }

}
