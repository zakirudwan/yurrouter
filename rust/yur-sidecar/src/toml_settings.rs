//! Batch API #46: GET /api/cli-tools/codewhale-settings,
//! GET /api/cli-tools/forge-settings, GET /api/cli-tools/jcode-settings
//! read-only (docs/rust-cli-tools-codewhale-forge-jcode-spec.md).
//! Cermin route JS masing-masing:
//!
//! - codewhale: ~/.codewhale/config.toml (config TOML confbox/parseTOML)
//! - forge: ~/.forge/config.toml
//! - jcode: ~/.jcode/config.toml + hasYurRouterConfig atas providers
//!
//! Mutasi POST/DELETE tetap Node. Parser TOML subset mencocokkan
//! confbox 0.2.4 (smol-toml) untuk bentuk umum; apa pun yang tidak
//! bisa dicerminkan persis (tanggal/waktu, float yang formatnya beda
//! dengan JSON.stringify JS, non-finite, > 1 MiB, non-UTF8, direktori,
//! HOME relatif, platform non-POSIX) -> None = fallback Node utuh.

use serde_json::{json, Map, Number, Value};
use std::path::Path;

use crate::api::{js_ordered, js_truthy};
use crate::claude_settings::cli_found;
use crate::cli_profiles::{home_from_env, read_text_capped_raw, ReadText};
use crate::routing_config::json_js_stringify_safe;
use crate::usage::js_number;

const MAX_SAFE_INTEGER: i128 = 9_007_199_254_740_991;
const MAX_DEPTH: usize = 64;

const CODEWHALE_NOT_INSTALLED: &str = "CodeWhale CLI is not installed";
const FORGE_NOT_INSTALLED: &str = "ForgeCode CLI is not installed";
const JCODE_NOT_INSTALLED: &str = "jcode not installed. Install via: curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash";

/// Hasil parser TOML subset:
/// - Parsed: berhasil, Value sudah urut JSON.stringify JS.
/// - ParseError: TOML rusak (JS parseTOML melempar; route menangkapnya).
/// - Unsupported: di luar subset pasti -> fallback Node utuh.
pub enum TomlOutcome {
    Parsed(Value),
    ParseError,
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PErr {
    Parse,
    Unsupported,
}

type PResult<T> = Result<T, PErr>;

#[derive(Clone, Copy, PartialEq, Eq)]
enum TableKind {
    Explicit,
    Implicit,
    Dotted,
    Inline,
}

enum Node {
    Table {
        kind: TableKind,
        entries: Vec<(String, Node)>,
    },
    /// Array of tables (`[[x]]`): elemen selalu Node::Table.
    ArrTables(Vec<Node>),
    /// Array nilai biasa (elemen bisa scalar/inline table/array).
    Array(Vec<Node>),
    Scalar(Value),
}

struct Parser<'a> {
    src: &'a str,
    pos: usize,
}

fn is_bare_key_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// C0 selain tab dan DEL dilarang di string/komentar TOML.
fn is_forbidden_string_char(c: char) -> bool {
    ((c as u32) < 0x20 && c != '\t') || c == '\u{7f}'
}

fn push_scalar(out: &mut String, code: u32) -> PResult<()> {
    match char::from_u32(code) {
        Some(c) => {
            out.push(c);
            Ok(())
        }
        // Surrogate tunggal (`\uD800`) adalah string valid di JS
        // (JSON.stringify -> "\ud800") tetapi tidak bisa disimpan
        // di Rust String; fallback Node agar hasilnya persis.
        None => Err(PErr::Unsupported),
    }
}

impl<'a> Parser<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    fn peek(&self) -> Option<char> {
        self.src[self.pos..].chars().next()
    }

    fn peek_str(&self, s: &str) -> bool {
        self.src[self.pos..].starts_with(s)
    }

    fn bump(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.pos += c.len_utf8();
        Some(c)
    }

    fn skip_ws(&mut self) {
        while let Some(c) = self.peek() {
            if c == ' ' || c == '\t' {
                self.pos += c.len_utf8();
            } else {
                break;
            }
        }
    }

    fn skip_comment(&mut self) -> PResult<()> {
        if self.peek() == Some('#') {
            self.bump();
            while let Some(c) = self.peek() {
                if c == '\n' || c == '\r' {
                    break;
                }
                if is_forbidden_string_char(c) {
                    return Err(PErr::Parse);
                }
                self.pos += c.len_utf8();
            }
        }
        Ok(())
    }

    fn consume_newline(&mut self) -> PResult<()> {
        match self.peek() {
            Some('\n') => {
                self.pos += 1;
                Ok(())
            }
            Some('\r') => {
                if self.peek_str("\r\n") {
                    self.pos += 2;
                    Ok(())
                } else {
                    Err(PErr::Parse)
                }
            }
            _ => Err(PErr::Parse),
        }
    }

    fn finish_line(&mut self) -> PResult<()> {
        self.skip_ws();
        self.skip_comment()?;
        match self.peek() {
            None => Ok(()),
            Some('\n' | '\r') => self.consume_newline(),
            Some(_) => Err(PErr::Parse),
        }
    }

    fn skip_array_ws(&mut self) -> PResult<()> {
        loop {
            match self.peek() {
                Some(' ' | '\t') => self.pos += 1,
                Some('#') => self.skip_comment()?,
                Some('\n') => self.pos += 1,
                Some('\r') => {
                    if self.peek_str("\r\n") {
                        self.pos += 2;
                    } else {
                        return Err(PErr::Parse);
                    }
                }
                _ => break,
            }
        }
        Ok(())
    }

    fn parse_document(&mut self) -> PResult<Node> {
        let mut root = Node::Table {
            kind: TableKind::Explicit,
            entries: Vec::new(),
        };
        let mut current: Vec<String> = Vec::new();
        loop {
            self.skip_ws();
            match self.peek() {
                None => break,
                Some('\n' | '\r') => self.consume_newline()?,
                Some('#') => {
                    self.skip_comment()?;
                    if self.peek().is_some() {
                        self.consume_newline()?;
                    }
                }
                Some('[') => {
                    let (segs, is_array) = self.parse_header()?;
                    define_table(&mut root, &segs, is_array)?;
                    self.finish_line()?;
                    current = segs;
                }
                Some(_) => {
                    let (key_path, value) = self.parse_key_value()?;
                    insert_at_current(&mut root, &current, &key_path, value)?;
                    self.finish_line()?;
                }
            }
        }
        Ok(root)
    }

    fn parse_header(&mut self) -> PResult<(Vec<String>, bool)> {
        self.bump(); // '['
        let is_array = if self.peek() == Some('[') {
            self.bump();
            true
        } else {
            false
        };
        let segs = self.parse_key_path()?;
        self.skip_ws();
        if self.peek() != Some(']') {
            return Err(PErr::Parse);
        }
        self.bump();
        if is_array {
            if self.peek() != Some(']') {
                return Err(PErr::Parse);
            }
            self.bump();
        }
        Ok((segs, is_array))
    }

    fn parse_key_path(&mut self) -> PResult<Vec<String>> {
        let mut segs = Vec::new();
        loop {
            self.skip_ws();
            segs.push(self.parse_key_segment()?);
            if segs.len() > MAX_DEPTH {
                return Err(PErr::Unsupported);
            }
            self.skip_ws();
            if self.peek() == Some('.') {
                self.bump();
                continue;
            }
            break;
        }
        Ok(segs)
    }

    fn parse_key_segment(&mut self) -> PResult<String> {
        match self.peek() {
            Some('"') => self.parse_basic_string(),
            Some('\'') => self.parse_literal_string(),
            Some(c) if is_bare_key_char(c) => {
                let start = self.pos;
                while let Some(c) = self.peek() {
                    if is_bare_key_char(c) {
                        self.pos += c.len_utf8();
                    } else {
                        break;
                    }
                }
                Ok(self.src[start..self.pos].to_string())
            }
            _ => Err(PErr::Parse),
        }
    }

    fn parse_key_value(&mut self) -> PResult<(Vec<String>, Node)> {
        let key_path = self.parse_key_path()?;
        self.skip_ws();
        if self.peek() != Some('=') {
            return Err(PErr::Parse);
        }
        self.bump();
        self.skip_ws();
        let value = self.parse_value(0)?;
        Ok((key_path, value))
    }

    fn parse_value(&mut self, depth: usize) -> PResult<Node> {
        if depth > MAX_DEPTH {
            return Err(PErr::Unsupported);
        }
        self.skip_ws();
        match self.peek() {
            Some('"') => {
                if self.peek_str("\"\"\"") {
                    Ok(Node::Scalar(Value::String(self.parse_ml_basic_string()?)))
                } else {
                    Ok(Node::Scalar(Value::String(self.parse_basic_string()?)))
                }
            }
            Some('\'') => {
                if self.peek_str("'''") {
                    Ok(Node::Scalar(Value::String(self.parse_ml_literal_string()?)))
                } else {
                    Ok(Node::Scalar(Value::String(self.parse_literal_string()?)))
                }
            }
            Some('[') => self.parse_array(depth + 1),
            Some('{') => self.parse_inline_table(depth + 1),
            Some(_) => self.parse_bare_value(),
            None => Err(PErr::Parse),
        }
    }

    fn parse_basic_string(&mut self) -> PResult<String> {
        self.bump(); // '"'
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(PErr::Parse);
            };
            match c {
                '"' => {
                    self.bump();
                    return Ok(out);
                }
                '\\' => {
                    self.bump();
                    self.parse_escape(&mut out)?;
                }
                '\n' | '\r' => return Err(PErr::Parse),
                c if is_forbidden_string_char(c) => return Err(PErr::Parse),
                c => {
                    out.push(c);
                    self.pos += c.len_utf8();
                }
            }
        }
    }

    fn parse_literal_string(&mut self) -> PResult<String> {
        self.bump(); // '\''
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(PErr::Parse);
            };
            match c {
                '\'' => {
                    self.bump();
                    return Ok(out);
                }
                '\n' | '\r' => return Err(PErr::Parse),
                c if is_forbidden_string_char(c) => return Err(PErr::Parse),
                c => {
                    out.push(c);
                    self.pos += c.len_utf8();
                }
            }
        }
    }

    fn parse_ml_basic_string(&mut self) -> PResult<String> {
        self.pos += 3; // """
        if self.peek_str("\r\n") {
            self.pos += 2;
        } else if self.peek() == Some('\n') {
            self.pos += 1;
        }
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(PErr::Parse);
            };
            if c == '"' {
                let mut run = 0;
                while self.src[self.pos + run..].starts_with('"') {
                    run += 1;
                }
                if run >= 3 {
                    if run > 5 {
                        return Err(PErr::Parse);
                    }
                    for _ in 0..(run - 3) {
                        out.push('"');
                    }
                    self.pos += run;
                    return Ok(out);
                }
                for _ in 0..run {
                    out.push('"');
                }
                self.pos += run;
                continue;
            }
            if c == '\\' {
                self.pos += 1;
                let save = self.pos;
                while matches!(self.peek(), Some(' ' | '\t')) {
                    self.pos += 1;
                }
                if matches!(self.peek(), Some('\n' | '\r')) {
                    loop {
                        self.skip_ws();
                        match self.peek() {
                            Some('\n') => self.pos += 1,
                            Some('\r') => {
                                if self.peek_str("\r\n") {
                                    self.pos += 2;
                                } else {
                                    return Err(PErr::Parse);
                                }
                            }
                            _ => break,
                        }
                    }
                    continue;
                }
                self.pos = save;
                self.parse_escape(&mut out)?;
                continue;
            }
            if c == '\r' {
                if self.peek_str("\r\n") {
                    out.push_str("\r\n");
                    self.pos += 2;
                    continue;
                }
                return Err(PErr::Parse);
            }
            if c == '\n' {
                out.push('\n');
                self.pos += 1;
                continue;
            }
            if is_forbidden_string_char(c) {
                return Err(PErr::Parse);
            }
            out.push(c);
            self.pos += c.len_utf8();
        }
    }

    fn parse_ml_literal_string(&mut self) -> PResult<String> {
        self.pos += 3; // '''
        if self.peek_str("\r\n") {
            self.pos += 2;
        } else if self.peek() == Some('\n') {
            self.pos += 1;
        }
        let mut out = String::new();
        loop {
            let Some(c) = self.peek() else {
                return Err(PErr::Parse);
            };
            if c == '\'' {
                let mut run = 0;
                while self.src[self.pos + run..].starts_with('\'') {
                    run += 1;
                }
                if run >= 3 {
                    if run > 5 {
                        return Err(PErr::Parse);
                    }
                    for _ in 0..(run - 3) {
                        out.push('\'');
                    }
                    self.pos += run;
                    return Ok(out);
                }
                for _ in 0..run {
                    out.push('\'');
                }
                self.pos += run;
                continue;
            }
            if c == '\r' {
                if self.peek_str("\r\n") {
                    out.push_str("\r\n");
                    self.pos += 2;
                    continue;
                }
                return Err(PErr::Parse);
            }
            if c == '\n' {
                out.push('\n');
                self.pos += 1;
                continue;
            }
            if is_forbidden_string_char(c) {
                return Err(PErr::Parse);
            }
            out.push(c);
            self.pos += c.len_utf8();
        }
    }

    fn parse_escape(&mut self, out: &mut String) -> PResult<()> {
        let Some(c) = self.bump() else {
            return Err(PErr::Parse);
        };
        match c {
            'b' => out.push('\u{8}'),
            't' => out.push('\t'),
            'n' => out.push('\n'),
            'f' => out.push('\u{c}'),
            'r' => out.push('\r'),
            '"' => out.push('"'),
            '\\' => out.push('\\'),
            'e' => out.push('\u{1b}'),
            'x' => {
                let v = self.hex_digits(2)?;
                push_scalar(out, v)?;
            }
            'u' => {
                let v = self.hex_digits(4)?;
                push_scalar(out, v)?;
            }
            'U' => {
                let v = self.hex_digits(8)?;
                push_scalar(out, v)?;
            }
            _ => return Err(PErr::Parse),
        }
        Ok(())
    }

    fn hex_digits(&mut self, count: usize) -> PResult<u32> {
        let mut v: u32 = 0;
        for _ in 0..count {
            let Some(c) = self.bump() else {
                return Err(PErr::Parse);
            };
            let Some(d) = c.to_digit(16) else {
                return Err(PErr::Parse);
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    fn parse_array(&mut self, depth: usize) -> PResult<Node> {
        self.bump(); // '['
        let mut items = Vec::new();
        loop {
            self.skip_array_ws()?;
            match self.peek() {
                None => return Err(PErr::Parse),
                Some(']') => {
                    self.bump();
                    break;
                }
                _ => {
                    let v = self.parse_value(depth)?;
                    items.push(v);
                    self.skip_array_ws()?;
                    match self.peek() {
                        Some(',') => {
                            self.bump();
                        }
                        Some(']') => {
                            self.bump();
                            break;
                        }
                        _ => return Err(PErr::Parse),
                    }
                }
            }
        }
        Ok(Node::Array(items))
    }

    fn parse_inline_table(&mut self, depth: usize) -> PResult<Node> {
        self.bump(); // '{'
        let mut entries: Vec<(String, Node)> = Vec::new();
        loop {
            self.skip_array_ws()?;
            match self.peek() {
                None => return Err(PErr::Parse),
                Some('}') => {
                    self.bump();
                    break;
                }
                _ => {
                    let key_path = self.parse_key_path()?;
                    self.skip_ws();
                    if self.peek() != Some('=') {
                        return Err(PErr::Parse);
                    }
                    self.bump();
                    self.skip_ws();
                    let value = self.parse_value(depth)?;
                    insert_inline(&mut entries, &key_path, value)?;
                    self.skip_array_ws()?;
                    match self.peek() {
                        Some(',') => {
                            self.bump();
                        }
                        Some('}') => {
                            self.bump();
                            break;
                        }
                        _ => return Err(PErr::Parse),
                    }
                }
            }
        }
        Ok(Node::Table {
            kind: TableKind::Inline,
            entries,
        })
    }

    fn parse_bare_value(&mut self) -> PResult<Node> {
        let start = self.pos;
        while let Some(c) = self.peek() {
            if matches!(c, ' ' | '\t' | '\n' | '\r' | ',' | ']' | '}' | '#') {
                if c == ' ' && looks_like_date(&self.src[start..self.pos]) {
                    let after = &self.src[self.pos + 1..];
                    if after.chars().next().is_some_and(|d| d.is_ascii_digit()) {
                        self.pos += 1;
                        continue;
                    }
                }
                break;
            }
            self.pos += c.len_utf8();
        }
        if self.pos == start {
            return Err(PErr::Parse);
        }
        let token = &self.src[start..self.pos];
        if token == "true" {
            return Ok(Node::Scalar(Value::Bool(true)));
        }
        if token == "false" {
            return Ok(Node::Scalar(Value::Bool(false)));
        }
        if looks_like_date(token) || looks_like_time(token) {
            // Tanggal/waktu menjadi objek Date di smol-toml; format
            // JSON tetap tidak dicerminkan -> fallback Node.
            return Err(PErr::Unsupported);
        }
        parse_number(token).map(Node::Scalar)
    }
}

fn looks_like_date(token: &str) -> bool {
    let b = token.as_bytes();
    b.len() >= 10
        && b[..4].iter().all(|c| c.is_ascii_digit())
        && b[4] == b'-'
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[7] == b'-'
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

fn looks_like_time(token: &str) -> bool {
    let b = token.as_bytes();
    // TOML 1.1 / confbox menerima `HH:MM` tanpa detik (`07:32`),
    // jadi panjang minimum 5, bukan 8.
    b.len() >= 5 && b[..2].iter().all(|c| c.is_ascii_digit()) && b[2] == b':'
}

fn parse_number(token: &str) -> PResult<Value> {
    let bytes = token.as_bytes();
    let (has_sign, neg, body) = match bytes.first() {
        Some(b'+') => (true, false, &token[1..]),
        Some(b'-') => (true, true, &token[1..]),
        _ => (false, false, token),
    };
    if body.is_empty() {
        return Err(PErr::Parse);
    }
    if body == "inf" || body == "nan" {
        // Non-finite menjadi Infinity/NaN di JS; JSON.stringify -> null,
        // tetapi nilai truthy (Infinity) bisa mengubah route jcode -> fallback.
        return Err(PErr::Unsupported);
    }
    if !has_sign {
        if let Some(rest) = body.strip_prefix("0x") {
            let v = parse_radix(rest, 16)?;
            return make_int_value(false, v);
        }
        if let Some(rest) = body.strip_prefix("0o") {
            let v = parse_radix(rest, 8)?;
            return make_int_value(false, v);
        }
        if let Some(rest) = body.strip_prefix("0b") {
            let v = parse_radix(rest, 2)?;
            return make_int_value(false, v);
        }
    }
    if body.contains('.') || body.contains('e') || body.contains('E') {
        parse_float(neg, body)
    } else {
        parse_dec_int(neg, body)
    }
}

/// Validasi deret digit dengan underscore hanya di antara digit.
fn digit_sequence(seq: &str, radix: u32, allow_leading_zero: bool) -> PResult<String> {
    if seq.is_empty() {
        return Err(PErr::Parse);
    }
    let mut clean = String::new();
    let mut prev_digit = false;
    let mut chars = seq.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '_' {
            let next_is_digit = chars.peek().is_some_and(|n| n.is_digit(radix));
            if !prev_digit || !next_is_digit {
                return Err(PErr::Parse);
            }
            prev_digit = false;
            continue;
        }
        if !c.is_digit(radix) {
            return Err(PErr::Parse);
        }
        clean.push(c);
        prev_digit = true;
    }
    if clean.is_empty() {
        return Err(PErr::Parse);
    }
    if !allow_leading_zero && clean.len() > 1 && clean.starts_with('0') {
        return Err(PErr::Parse);
    }
    Ok(clean)
}

fn make_int_value(neg: bool, abs: i128) -> PResult<Value> {
    if abs > MAX_SAFE_INTEGER {
        return Err(PErr::Parse);
    }
    let signed = if neg { -abs } else { abs };
    Ok(Value::Number(Number::from(signed as i64)))
}

fn parse_dec_int(neg: bool, body: &str) -> PResult<Value> {
    let clean = digit_sequence(body, 10, false)?;
    let abs: i128 = clean.parse().map_err(|_| PErr::Parse)?;
    make_int_value(neg, abs)
}

fn parse_radix(seq: &str, radix: u32) -> PResult<i128> {
    let clean = digit_sequence(seq, radix, true)?;
    let v = u128::from_str_radix(&clean, radix).map_err(|_| PErr::Parse)?;
    if v > MAX_SAFE_INTEGER as u128 {
        return Err(PErr::Parse);
    }
    Ok(v as i128)
}

fn parse_float(neg: bool, body: &str) -> PResult<Value> {
    // Pecah mantissa / eksponen.
    let (mantissa, exp) = match body.find(['e', 'E']) {
        Some(i) => (&body[..i], Some(&body[i + 1..])),
        None => (body, None),
    };
    let (int_part, frac_part) = match mantissa.find('.') {
        Some(i) => (&mantissa[..i], Some(&mantissa[i + 1..])),
        None => (mantissa, None),
    };
    let int_clean = digit_sequence(int_part, 10, false)?;
    let mut clean = int_clean;
    if let Some(frac) = frac_part {
        let frac_clean = digit_sequence(frac, 10, true)?;
        clean.push('.');
        clean.push_str(&frac_clean);
    }
    if let Some(exp) = exp {
        let (exp_neg, exp_body) = match exp.as_bytes().first() {
            Some(b'+') => (false, &exp[1..]),
            Some(b'-') => (true, &exp[1..]),
            _ => (false, exp),
        };
        let exp_clean = digit_sequence(exp_body, 10, true)?;
        clean.push('e');
        if exp_neg {
            clean.push('-');
        }
        clean.push_str(&exp_clean);
    }
    if neg {
        clean.insert(0, '-');
    }
    let f: f64 = clean.parse().map_err(|_| PErr::Parse)?;
    if !f.is_finite() {
        return Err(PErr::Unsupported);
    }
    if f == 0.0 {
        return Ok(Value::Number(Number::from(0)));
    }
    if f.fract() == 0.0 && f.abs() <= MAX_SAFE_INTEGER as f64 {
        return Ok(Value::Number(Number::from(f as i64)));
    }
    let num = Number::from_f64(f).ok_or(PErr::Unsupported)?;
    if num.to_string() != js_number(f) {
        return Err(PErr::Unsupported);
    }
    Ok(Value::Number(num))
}

fn define_table(root: &mut Node, segs: &[String], array: bool) -> PResult<()> {
    let mut node = root;
    for seg in &segs[..segs.len() - 1] {
        let Node::Table { entries, .. } = node else {
            return Err(PErr::Parse);
        };
        let idx = match entries.iter().position(|(k, _)| k == seg) {
            Some(i) => i,
            None => {
                entries.push((
                    seg.clone(),
                    Node::Table {
                        kind: TableKind::Implicit,
                        entries: Vec::new(),
                    },
                ));
                entries.len() - 1
            }
        };
        let child = &mut entries[idx].1;
        node = match child {
            Node::Table { kind, .. } => {
                if *kind == TableKind::Inline {
                    return Err(PErr::Parse);
                }
                child
            }
            Node::ArrTables(items) => match items.last_mut() {
                Some(last @ Node::Table { .. }) => last,
                _ => return Err(PErr::Parse),
            },
            _ => return Err(PErr::Parse),
        };
    }
    let Node::Table { entries, .. } = node else {
        return Err(PErr::Parse);
    };
    let last = &segs[segs.len() - 1];
    match entries.iter().position(|(k, _)| k == last) {
        None => {
            let node = if array {
                Node::ArrTables(vec![Node::Table {
                    kind: TableKind::Explicit,
                    entries: Vec::new(),
                }])
            } else {
                Node::Table {
                    kind: TableKind::Explicit,
                    entries: Vec::new(),
                }
            };
            entries.push((last.clone(), node));
        }
        Some(i) => match &mut entries[i].1 {
            Node::Table { kind, .. } if !array && *kind == TableKind::Implicit => {
                *kind = TableKind::Explicit;
            }
            Node::ArrTables(items) if array => {
                items.push(Node::Table {
                    kind: TableKind::Explicit,
                    entries: Vec::new(),
                });
            }
            _ => return Err(PErr::Parse),
        },
    }
    Ok(())
}

fn insert_at_current(
    root: &mut Node,
    current: &[String],
    key_path: &[String],
    value: Node,
) -> PResult<()> {
    let mut node = root;
    for seg in current {
        let Node::Table { entries, .. } = node else {
            return Err(PErr::Parse);
        };
        let Some(idx) = entries.iter().position(|(k, _)| k == seg) else {
            return Err(PErr::Parse);
        };
        node = match &mut entries[idx].1 {
            Node::ArrTables(items) => match items.last_mut() {
                Some(last @ Node::Table { .. }) => last,
                _ => return Err(PErr::Parse),
            },
            other => other,
        };
    }
    insert_dotted(node, key_path, value)
}

fn insert_dotted(node: &mut Node, key_path: &[String], value: Node) -> PResult<()> {
    let Node::Table { entries, .. } = node else {
        return Err(PErr::Parse);
    };
    let mut entries = entries;
    for seg in &key_path[..key_path.len() - 1] {
        let idx = match entries.iter().position(|(k, _)| k == seg) {
            Some(i) => i,
            None => {
                entries.push((
                    seg.clone(),
                    Node::Table {
                        kind: TableKind::Dotted,
                        entries: Vec::new(),
                    },
                ));
                entries.len() - 1
            }
        };
        let child = &mut entries[idx].1;
        match child {
            Node::Table {
                kind,
                entries: child_entries,
            } => {
                if *kind == TableKind::Inline {
                    return Err(PErr::Parse);
                }
                entries = child_entries;
            }
            _ => return Err(PErr::Parse),
        }
    }
    let last = &key_path[key_path.len() - 1];
    if entries.iter().any(|(k, _)| k == last) {
        return Err(PErr::Parse);
    }
    entries.push((last.clone(), value));
    Ok(())
}

fn insert_inline(
    entries: &mut Vec<(String, Node)>,
    key_path: &[String],
    value: Node,
) -> PResult<()> {
    let mut current = entries;
    for seg in &key_path[..key_path.len() - 1] {
        let idx = match current.iter().position(|(k, _)| k == seg) {
            Some(i) => i,
            None => {
                current.push((
                    seg.clone(),
                    Node::Table {
                        kind: TableKind::Dotted,
                        entries: Vec::new(),
                    },
                ));
                current.len() - 1
            }
        };
        let child = &mut current[idx].1;
        match child {
            Node::Table {
                kind,
                entries: child_entries,
            } => {
                // Inline table eksplisit (nilai `b = { c = 1 }`) tidak
                // boleh diperluas lewat dotted key `b.d = 2`; confbox
                // melempar "trying to redefine an already defined value".
                if *kind == TableKind::Inline {
                    return Err(PErr::Parse);
                }
                current = child_entries;
            }
            _ => return Err(PErr::Parse),
        }
    }
    let last = &key_path[key_path.len() - 1];
    if current.iter().any(|(k, _)| k == last) {
        return Err(PErr::Parse);
    }
    current.push((last.clone(), value));
    Ok(())
}

fn node_to_value(node: Node) -> Value {
    match node {
        Node::Table { entries, .. } => {
            let mut map = Map::new();
            for (k, v) in entries {
                map.insert(k, node_to_value(v));
            }
            Value::Object(map)
        }
        Node::ArrTables(items) | Node::Array(items) => {
            Value::Array(items.into_iter().map(node_to_value).collect())
        }
        Node::Scalar(v) => v,
    }
}

/// Parser TOML subset yang mencocokkan confbox 0.2.4 (`parseTOML`).
pub fn parse_toml(src: &str) -> TomlOutcome {
    let mut p = Parser::new(src);
    match p.parse_document() {
        Ok(doc) => {
            let value = js_ordered(&node_to_value(doc));
            if !json_js_stringify_safe(&value) {
                return TomlOutcome::Unsupported;
            }
            TomlOutcome::Parsed(value)
        }
        Err(PErr::Parse) => TomlOutcome::ParseError,
        Err(PErr::Unsupported) => TomlOutcome::Unsupported,
    }
}

fn read_config_text(path: &Path) -> Option<Option<String>> {
    match read_text_capped_raw(path) {
        ReadText::Text(text) => Some(Some(text)),
        ReadText::Missing => Some(None),
        ReadText::Fallback => None,
    }
}

fn join_display(base: &str, child: &str) -> String {
    if base == "/" {
        format!("/{child}")
    } else {
        format!("{base}/{child}")
    }
}

fn tool_settings_path(home: &Path, dir: &str) -> Option<(std::path::PathBuf, String)> {
    let home_str = home.to_str()?;
    let path = home.join(dir).join("config.toml");
    let display = join_display(&join_display(home_str, dir), "config.toml");
    Some((path, display))
}

fn codewhale_like_response(
    home: &Path,
    which_ok: bool,
    dir: &str,
    not_installed: &str,
) -> Option<Value> {
    let (config_path, config_path_display) = tool_settings_path(home, dir)?;
    let installed = which_ok || std::fs::metadata(&config_path).is_ok();
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(not_installed));
        return Some(Value::Object(out));
    }
    let content = read_config_text(&config_path)?;
    let config = match &content {
        Some(text) if !text.is_empty() => match parse_toml(text) {
            TomlOutcome::Parsed(v) => Some(v),
            TomlOutcome::ParseError => None,
            TomlOutcome::Unsupported => return None,
        },
        _ => None,
    };
    let has_yur = match &content {
        Some(text) => {
            !text.is_empty()
                && (text.contains("managed by YurRouter") || text.contains("localhost:20129"))
        }
        None => false,
    };
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert("config".into(), config.unwrap_or(Value::Null));
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path_display));
    Some(Value::Object(out))
}

/// GET /api/cli-tools/codewhale-settings.
pub fn codewhale_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    codewhale_like_response(home, which_ok, ".codewhale", CODEWHALE_NOT_INSTALLED)
}

/// GET /api/cli-tools/forge-settings.
pub fn forge_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    codewhale_like_response(home, which_ok, ".forge", FORGE_NOT_INSTALLED)
}

pub fn codewhale_route_response() -> Option<Value> {
    let home = home_from_env()?;
    codewhale_settings_response(&home, cli_found("codewhale"))
}

pub fn forge_route_response() -> Option<Value> {
    let home = home_from_env()?;
    forge_settings_response(&home, cli_found("forge"))
}

/// Properti `provider.base_url` satu entri providers jcode:
/// - `base_url` falsy -> false
/// - string -> includes("localhost:20129")
/// - truthy non-string -> TypeError `.includes` -> None (fallback Node)
fn provider_matches(provider: &Value) -> Option<bool> {
    match provider {
        Value::Object(map) => {
            let base_url = map.get("base_url");
            if !js_truthy(base_url) {
                return Some(false);
            }
            match base_url {
                Some(Value::String(s)) => Some(s.contains("localhost:20129")),
                _ => None,
            }
        }
        Value::Null => None,
        _ => Some(false),
    }
}

/// `hasYurRouterConfig(config)` route jcode.
fn jcode_has_yur_router(config: &Value) -> Option<bool> {
    let Some(providers) = config.get("providers") else {
        return Some(false);
    };
    if !js_truthy(Some(providers)) {
        return Some(false);
    }
    match providers {
        Value::Object(map) => {
            if map.get("yurrouter").is_some_and(|v| js_truthy(Some(v))) {
                return Some(true);
            }
            for (_, provider) in map {
                if provider_matches(provider)? {
                    return Some(true);
                }
            }
            Some(false)
        }
        Value::Array(items) => {
            for provider in items {
                if provider_matches(provider)? {
                    return Some(true);
                }
            }
            Some(false)
        }
        // Object.entries string/angka/boolean tidak pernah menghasilkan
        // provider dengan properti base_url.
        _ => Some(false),
    }
}

/// GET /api/cli-tools/jcode-settings.
pub fn jcode_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let (config_path, config_path_display) = tool_settings_path(home, ".jcode")?;
    let config_dir = home.join(".jcode");
    let installed = which_ok || std::fs::metadata(&config_dir).is_ok();
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("message".into(), json!(JCODE_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let config = match read_config_text(&config_path)? {
        None => json!({ "providers": {} }),
        Some(text) => match parse_toml(&text) {
            TomlOutcome::Parsed(v) => v,
            TomlOutcome::ParseError => json!({ "providers": {} }),
            TomlOutcome::Unsupported => return None,
        },
    };
    let has_yur = jcode_has_yur_router(&config)?;
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert("config".into(), config);
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path_display));
    Some(Value::Object(out))
}

pub fn jcode_route_response() -> Option<Value> {
    let home = home_from_env()?;
    jcode_settings_response(&home, cli_found("jcode"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn tmp_home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yur-toml-{}-{}-{}",
            std::process::id(),
            name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn parsed(src: &str) -> Value {
        match parse_toml(src) {
            TomlOutcome::Parsed(v) => v,
            TomlOutcome::ParseError => panic!("parse error: {src:?}"),
            TomlOutcome::Unsupported => panic!("unsupported: {src:?}"),
        }
    }

    #[test]
    fn toml_parser_bentuk_umum() {
        assert_eq!(
            serde_json::to_string(&parsed("# c\na = 1\nb = \"x\\ny\"\n[t]\nc = true\n")).unwrap(),
            r#"{"a":1,"b":"x\ny","t":{"c":true}}"#
        );
        assert_eq!(
            serde_json::to_string(&parsed(
                "b = 1.0\nc = 1e3\nd = -0.0\ne = 0x10\nf = 0o7\ng = 0b101\nh = 1_000\n"
            ))
            .unwrap(),
            r#"{"b":1,"c":1000,"d":0,"e":16,"f":7,"g":5,"h":1000}"#
        );
        assert_eq!(
            serde_json::to_string(&parsed(
                "a = [1, \"x\", true, {b = 1}]\ni = { x = 1, y.z = 2 }\n"
            ))
            .unwrap(),
            r#"{"a":[1,"x",true,{"b":1}],"i":{"x":1,"y":{"z":2}}}"#
        );
        assert_eq!(
            serde_json::to_string(&parsed("z = 1\n\"2\" = 2\n\"10\" = 3\ny = 4\n")).unwrap(),
            r#"{"2":2,"10":3,"z":1,"y":4}"#
        );
        assert_eq!(
            serde_json::to_string(&parsed("a = \"\"\"\nline1\nline2\"\"\"\nb = '''raw'''\n"))
                .unwrap(),
            r#"{"a":"line1\nline2","b":"raw"}"#
        );
        assert_eq!(
            serde_json::to_string(&parsed("a.b.c = 1\na.d = 2\n")).unwrap(),
            r#"{"a":{"b":{"c":1},"d":2}}"#
        );
        assert_eq!(
            serde_json::to_string(&parsed("[[x]]\na = 1\n[[x]]\na = 2\n")).unwrap(),
            r#"{"x":[{"a":1},{"a":2}]}"#
        );
    }

    #[test]
    fn toml_parser_error_dan_unsupported() {
        for bad in [
            "a = 1\na = 2\n",
            "a = \n",
            "[a\nb = 1\n",
            "a = 9007199254740993\n",
            "a = 01\n",
            "a = \"\\q\"\n",
            "a.b = 1\n[a]\nx = 1\n",
            // Inline table eksplisit tidak boleh diperluas dotted key.
            "a = { b = { c = 1 }, b.d = 2 }\n",
        ] {
            assert!(
                matches!(parse_toml(bad), TomlOutcome::ParseError),
                "{bad:?}"
            );
        }
        // Dotted key di dalam inline table untuk nilai yang belum ada tetap sah.
        assert_eq!(
            serde_json::to_string(&parsed("a = { b.c = 1, b.d = 2 }\n")).unwrap(),
            r#"{"a":{"b":{"c":1,"d":2}}}"#
        );
        for unsupported in [
            "a = 1979-05-27\n",
            "a = 07:32:00\n",
            "a = 07:32\n",
            "a = 00:00\n",
            "a = 07:32Z\n",
            "a = 1979-05-27T07:32:00Z\n",
            "a = inf\n",
            "a = nan\n",
            "a = 1.0e20\n",
            "a = 0.000001\n",
            // Surrogate tunggal tidak bisa disimpan di Rust String.
            "a = \"\\uD800\"\n",
            "a = \"\\U0000D800\"\n",
        ] {
            assert!(
                matches!(parse_toml(unsupported), TomlOutcome::Unsupported),
                "{unsupported:?}"
            );
        }
    }

    #[test]
    fn codewhale_settings_output_dan_fallback() {
        let home = tmp_home("codewhale");
        let out = codewhale_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            r#"{"installed":false,"config":null,"message":"CodeWhale CLI is not installed"}"#
        );
        let dir = home.join(".codewhale");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.toml");
        fs::write(
            &file,
            "# managed by YurRouter\n[openai]\nbase_url = \"http://localhost:20129/v1\"\napi_key = \"k\"\nmodel = \"m\"\n",
        )
        .unwrap();
        let out = codewhale_settings_response(&home, false).unwrap();
        let text = serde_json::to_string(&out).unwrap();
        assert!(text.starts_with(
            r#"{"installed":true,"config":{"openai":{"base_url":"http://localhost:20129/v1","api_key":"k","model":"m"}},"hasYurRouter":true,"configPath":"#
        ));
        assert!(text.contains("/.codewhale/config.toml\"}"));
        assert!(codewhale_settings_response(&home, true).is_some());
        // TOML rusak -> config null, hasYurRouter dari content mentah.
        fs::write(&file, "# managed by YurRouter\na = 1\na = 2\n").unwrap();
        let out = codewhale_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            format!(
                r#"{{"installed":true,"config":null,"hasYurRouter":true,"configPath":"{}/.codewhale/config.toml"}}"#,
                home.display()
            )
        );
        // Tanggal -> fallback None.
        fs::write(&file, "a = 1979-05-27\n").unwrap();
        assert!(codewhale_settings_response(&home, false).is_none());
        // File hilang tapi which_ok -> config null, hasYurRouter false.
        fs::remove_file(&file).unwrap();
        let out = codewhale_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            format!(
                r#"{{"installed":true,"config":null,"hasYurRouter":false,"configPath":"{}/.codewhale/config.toml"}}"#,
                home.display()
            )
        );
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn forge_settings_output() {
        let home = tmp_home("forge");
        let out = forge_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            r#"{"installed":false,"config":null,"message":"ForgeCode CLI is not installed"}"#
        );
        fs::create_dir_all(home.join(".forge")).unwrap();
        fs::write(home.join(".forge").join("config.toml"), "a = 1\n").unwrap();
        let out = forge_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            format!(
                r#"{{"installed":true,"config":{{"a":1}},"hasYurRouter":false,"configPath":"{}/.forge/config.toml"}}"#,
                home.display()
            )
        );
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn jcode_settings_output_dan_has_yur() {
        let home = tmp_home("jcode");
        let out = jcode_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            r#"{"installed":false,"message":"jcode not installed. Install via: curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash"}"#
        );
        let dir = home.join(".jcode");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.toml");
        // Dir ada, file belum -> readConfig catch -> {providers:{}}.
        let out = jcode_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            format!(
                r#"{{"installed":true,"config":{{"providers":{{}}}},"hasYurRouter":false,"configPath":"{}/.jcode/config.toml"}}"#,
                home.display()
            )
        );
        // File kosong -> parseTOML("") = {}.
        fs::write(&file, "").unwrap();
        let out = jcode_settings_response(&home, false).unwrap();
        let text = serde_json::to_string(&out).unwrap();
        assert!(text.starts_with(r#"{"installed":true,"config":{},"hasYurRouter":false"#));
        // Provider yurrouter truthy.
        fs::write(
            &file,
            "[providers.yurrouter]\ntype = \"openai-compatible\"\nbase_url = \"http://localhost:20129/v1\"\n",
        )
        .unwrap();
        let out = jcode_settings_response(&home, false).unwrap();
        assert_eq!(out["hasYurRouter"], json!(true));
        // Provider lain dengan localhost:20129.
        fs::write(
            &file,
            "providers.yurrouter = false\n[providers.other]\nbase_url = \"http://localhost:20129/v1\"\n",
        )
        .unwrap();
        let out = jcode_settings_response(&home, false).unwrap();
        assert_eq!(out["hasYurRouter"], json!(true));
        // base_url truthy non-string -> TypeError JS -> fallback.
        fs::write(&file, "[providers.a]\nbase_url = 5\n").unwrap();
        assert!(jcode_settings_response(&home, false).is_none());
        // TOML rusak -> {providers:{}}.
        fs::write(&file, "a = \n").unwrap();
        let out = jcode_settings_response(&home, false).unwrap();
        let text = serde_json::to_string(&out).unwrap();
        assert!(
            text.starts_with(r#"{"installed":true,"config":{"providers":{}},"hasYurRouter":false"#)
        );
        fs::remove_dir_all(&home).unwrap();
    }
}
