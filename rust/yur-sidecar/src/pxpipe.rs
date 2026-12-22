//! Batch API #25: GET /api/pxpipe/stats +
//! GET /api/pxpipe/logs + GET /api/headroom/extras
//! subset `?log=1` read-only aman
//! (docs/rust-pxpipe-headroom-log-spec.md). Murni
//! baca file di DATA_DIR (events.jsonl[.1],
//! install.log); tunnel/headroom-status/pxpipe-
//! status state-proses Node tidak di-port. Apa pun
//! di luar subset pasti -> None = fallback Node
//! utuh (termasuk 500 route JS).

use serde_json::{json, Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_EVENTS_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_LOG_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_EVENTS: usize = 50_000;
const DAY_MS: i64 = 86_400_000;
/// ts subset: 2000-01-01 .. 2038-01-01 UTC epoch ms.
const TS_MIN: i64 = 946_684_800_000;
const TS_MAX: i64 = 2_145_916_800_000;

/// DATA_DIR subset pasti (spec): env DATA_DIR absolut
/// ternormalisasi POSIX yang sudah direktori, atau
/// tanpa DATA_DIR: HOME subset -> ~/.yurrouter.
/// Windows/relatif/hilang = None (fallback Node:
/// getDataDir mkdir/EACCES-home/passwd tidak ditebak).
pub fn data_dir_subset() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        None
    }
    #[cfg(not(windows))]
    {
        match std::env::var("DATA_DIR") {
            Ok(d) if !d.is_empty() => {
                if !valid_abs_normalized(&d) {
                    return None;
                }
                let dir = PathBuf::from(d);
                // Node mkdir DATA_DIR; hilang/bukan dir
                // bisa berarti Node jatuh ke home (EACCES).
                dir.is_dir().then_some(dir)
            }
            Ok(_) => home_default(),
            Err(std::env::VarError::NotPresent) => home_default(),
            Err(_) => None,
        }
    }
}

#[cfg(not(windows))]
fn home_default() -> Option<PathBuf> {
    let home = std::env::var("HOME").ok()?;
    valid_abs_normalized(&home).then(|| PathBuf::from(home).join(".yurrouter"))
}

fn valid_abs_normalized(p: &str) -> bool {
    p.starts_with('/')
        && (p.len() == 1 || !p.ends_with('/'))
        && !p.contains("//")
        && !p.contains("/./")
        && !p.contains("/../")
        && !p.ends_with("/.")
        && !p.ends_with("/..")
}

fn is_enoent(e: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        e.raw_os_error() == Some(2)
    }
    #[cfg(not(unix))]
    {
        e.kind() == std::io::ErrorKind::NotFound
    }
}

enum ReadText {
    Text(String),
    Missing,
    Fallback,
}

/// Baca file teks cap; ENOENT = Missing, error lain/
/// cap/UTF-8 rusak/tipe aneh = Fallback (JS diam/
/// U+FFFD tidak ditiru).
fn read_text_capped(path: &Path, cap: u64) -> ReadText {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if is_enoent(&e) => return ReadText::Missing,
        Err(_) => return ReadText::Fallback,
    };
    if meta.is_file() && meta.len() > cap {
        return ReadText::Fallback;
    }
    if !meta.is_file() {
        // Direktori/FIFO/socket: JS error/menggantung.
        return ReadText::Fallback;
    }
    let mut buf = Vec::new();
    let read = std::fs::File::open(path).and_then(|f| f.take(cap + 1).read_to_end(&mut buf));
    match read {
        Ok(_) if buf.len() as u64 > cap => ReadText::Fallback,
        Ok(_) => match String::from_utf8(buf) {
            Ok(text) => ReadText::Text(text),
            Err(_) => ReadText::Fallback,
        },
        Err(e) if is_enoent(&e) => ReadText::Missing,
        Err(_) => ReadText::Fallback,
    }
}

/// Whitespace JS (trim + Number): White_Space + FEFF.
fn js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000b}' | '\u{000c}' | '\r' | ' ' | '\u{00a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// Number(string) JS subset pasti; None = fallback.
/// Kosong (sesudah trim) = 0, Infinity bertanda,
/// hex/oct/bin tanpa tanda, desimal/eksponen.
/// Bentuk rusak yang JS jadikan NaN di luar subset
/// (mis. "1_000", "0x") = None, bukan ditebak NaN,
/// kecuali huruf murni yang pasti NaN ditangani
/// pemanggil? Tidak: semua tak dikenal = fallback.
pub(crate) fn js_number(s: &str) -> Option<f64> {
    let t = s.trim_matches(js_ws);
    if t.is_empty() {
        return Some(0.0);
    }
    match t {
        "Infinity" | "+Infinity" => return Some(f64::INFINITY),
        "-Infinity" => return Some(f64::NEG_INFINITY),
        _ => {}
    }
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        // Nilai hex raksasa: f64 JS membulatkan;
        // akumulasi f64 persis seperti parse JS
        // untuk digit hex (nilai eksak per langkah
        // dibulatkan f64 sama).
        let mut v = 0f64;
        for b in hex.bytes() {
            v = v * 16.0 + (b as char).to_digit(16)? as f64;
        }
        return Some(v);
    }
    if let Some(oct) = t.strip_prefix("0o").or_else(|| t.strip_prefix("0O")) {
        if oct.is_empty() || !oct.bytes().all(|b| (b'0'..=b'7').contains(&b)) {
            return None;
        }
        let mut v = 0f64;
        for b in oct.bytes() {
            v = v * 8.0 + (b - b'0') as f64;
        }
        return Some(v);
    }
    if let Some(bin) = t.strip_prefix("0b").or_else(|| t.strip_prefix("0B")) {
        if bin.is_empty() || !bin.bytes().all(|b| b == b'0' || b == b'1') {
            return None;
        }
        let mut v = 0f64;
        for b in bin.bytes() {
            v = v * 2.0 + (b - b'0') as f64;
        }
        return Some(v);
    }
    // Desimal JS: [+-]? (digit+ [. digit*]? | . digit+)
    // ([eE] [+-]? digit+)?  — Rust parse menerima
    // bentuk yang sama sesudah validasi ini, dan
    // keduanya correctly-rounded.
    let b = t.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let fs = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - fs;
    }
    if int_digits == 0 && frac_digits == 0 {
        return None;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let es = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == es {
            return None;
        }
    }
    if i != b.len() {
        return None;
    }
    t.parse::<f64>().ok()
}

/// limit route: Math.min(Number(v) || 100, 500).
/// v None (param absen) = Number(null) = 0 -> 100.
pub fn parse_limit(v: Option<&str>) -> Option<f64> {
    let n = match v {
        None => 0.0,
        Some(s) => js_number(s)?,
    };
    // NaN tidak pernah keluar js_number subset.
    let n = if n == 0.0 { 100.0 } else { n };
    Some(n.min(500.0))
}

/// slice(-limit) JS atas Vec: limit fraksi truncate
/// ke nol, negatif = slice positif, -inf = kosong,
/// +inf sudah di-cap 500 oleh parse_limit.
fn slice_neg_limit<T: Clone>(items: &[T], limit: f64) -> Vec<T> {
    let start_arg = -limit;
    let len = items.len() as f64;
    let start = if start_arg == f64::INFINITY {
        items.len()
    } else if start_arg == f64::NEG_INFINITY {
        0
    } else {
        let trunc = start_arg.trunc();
        if trunc < 0.0 {
            (len + trunc).max(0.0) as usize
        } else {
            trunc.min(len) as usize
        }
    };
    items[start..].to_vec()
}

/// Kunci duplikat / __proto__ / surrogate lone di
/// teks JSON mentah: serde diam-diam menimpa
/// duplikat dan menolak surrogate; JS parse
/// menimpa juga tapi echo bisa beda posisi kunci.
/// Konservatif: pindai string literal mentah.
fn raw_json_shape_ok(s: &str) -> bool {
    // Surrogate escape \ud800-\udfff: pasangan sah
    // pun fallback (echo serde = karakter astral,
    // JS stringify mengeluarkannya mentah juga,
    // tapi subset tidak menebak).
    let lower = s.to_ascii_lowercase();
    if lower.contains("\\ud") {
        // \ud hanya sah sebagai escape di string;
        // kemunculan di luar string = parse gagal
        // di kedua sisi (baris korup dilewati JS,
        // di sini fallback utuh — aman).
        return false;
    }
    true
}

/// Duplikat kunci / __proto__ rekursif tidak bisa
/// dilihat sesudah parse serde; pindai token string
/// yang diikuti ':' per level objek secara kasar:
/// kumpulkan semua kunci mentah; duplikat nama yang
/// sama di level mana pun = fallback (konservatif,
/// event sah appendPxpipeEvent tidak berduplikat).
fn keys_shape_ok(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    while i < bytes.len() {
        if bytes[i] != b'"' {
            i += 1;
            continue;
        }
        // String literal mentah.
        let start = i;
        i += 1;
        let mut closed = false;
        while i < bytes.len() {
            match bytes[i] {
                b'\\' => i += 2,
                b'"' => {
                    closed = true;
                    i += 1;
                    break;
                }
                _ => i += 1,
            }
        }
        if !closed {
            return true; // parse gagal = baris korup
        }
        let raw = &s[start..i];
        // Kunci bila sesudah whitespace ada ':'.
        let mut j = i;
        while j < bytes.len() && matches!(bytes[j], b' ' | b'\t' | b'\n' | b'\r') {
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b':' {
            // Dekode kunci via serde; gagal = korup.
            if let Ok(key) = serde_json::from_str::<String>(raw) {
                if key == "__proto__" || seen.contains(&key) {
                    return false;
                }
                seen.insert(key);
            }
        }
    }
    true
}

struct Event {
    ts: i64,
    value: Value,
}

/// Field numerik agregasi `x || 0` subset:
/// absen/null/0 -> 0, angka finite aman verbatim,
/// tipe lain = None (fallback).
fn agg_number(ev: &Map<String, Value>, key: &str) -> Option<f64> {
    match ev.get(key) {
        None | Some(Value::Null) => Some(0.0),
        Some(Value::Number(n)) => {
            let f = n.as_f64()?;
            (f.is_finite() && crate::models_read::numbers_js_safe(&Value::Number(n.clone()), 0))
                .then_some(f)
        }
        Some(_) => None,
    }
}

/// Validasi satu event subset; None = fallback utuh.
fn event_subset(line: &str) -> Option<Option<Event>> {
    // Luar: None = fallback; dalam None = baris
    // korup dilewati persis JS.
    if crate::models_read::json_depth(line) > crate::models_read::MAX_JSON_DEPTH {
        return None;
    }
    if crate::models_read::has_overflow_exponent(line) {
        return None;
    }
    if !raw_json_shape_ok(line) {
        return None;
    }
    let value: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => return Some(None),
    };
    if !keys_shape_ok(line) {
        return None;
    }
    let obj = value.as_object()?;
    if !crate::models_read::numbers_js_safe(&value, 0) {
        return None;
    }
    // String U+FFFD: bisa hasil UTF-8 rusak di JS
    // atau memang isi; tidak dibedakan, fallback.
    if line.contains('\u{fffd}') {
        return None;
    }
    let ts_num = obj.get("ts")?.as_f64()?;
    if ts_num.fract() != 0.0 || ts_num < TS_MIN as f64 || ts_num >= TS_MAX as f64 {
        return None;
    }
    match obj.get("applied") {
        None | Some(Value::Null) | Some(Value::Bool(_)) => {}
        Some(_) => return None,
    }
    match obj.get("reason") {
        None | Some(Value::Null) | Some(Value::String(_)) => {}
        Some(_) => return None,
    }
    for key in [
        "tokensBeforeEst",
        "tokensAfterEst",
        "tokensSavedEst",
        "imageCount",
        "durationMs",
    ] {
        agg_number(obj, key)?;
    }
    Some(Some(Event {
        ts: ts_num as i64,
        value: crate::api::js_ordered(&value),
    }))
}

/// readPxpipeEvents subset: rotasi lalu utama,
/// sort stabil ts. None = fallback.
fn read_events(data_dir: &Path) -> Option<Vec<Event>> {
    let dir = data_dir.join("pxpipe");
    let mut events: Vec<Event> = Vec::new();
    for name in ["events.jsonl.1", "events.jsonl"] {
        let text = match read_text_capped(&dir.join(name), MAX_EVENTS_FILE_BYTES) {
            ReadText::Text(t) => t,
            ReadText::Missing => continue,
            ReadText::Fallback => return None,
        };
        for line in text.split('\n') {
            if line.is_empty() {
                continue;
            }
            match event_subset(line)? {
                Some(ev) => {
                    events.push(ev);
                    if events.len() > MAX_EVENTS {
                        return None;
                    }
                }
                None => continue,
            }
        }
    }
    // sort_by stabil di Rust, komparator ts persis.
    events.sort_by_key(|e| e.ts);
    Some(events)
}

/// getInstallLogTail subset: split /\r?\n/ filter
/// Boolean slice(-N) join. Missing = "" persis JS.
fn log_tail(path: &Path, max_lines: usize) -> Option<String> {
    let text = match read_text_capped(path, MAX_LOG_FILE_BYTES) {
        ReadText::Text(t) => t,
        ReadText::Missing => return Some(String::new()),
        ReadText::Fallback => return None,
    };
    if text.contains('\u{fffd}') {
        return None;
    }
    let mut lines: Vec<&str> = Vec::new();
    for part in text.split('\n') {
        let line = part.strip_suffix('\r').unwrap_or(part);
        if !line.is_empty() {
            lines.push(line);
        }
    }
    let start = lines.len().saturating_sub(max_lines);
    Some(lines[start..].join("\n"))
}

/// GET /api/pxpipe/logs.
pub fn logs_response(data_dir: &Path, limit: f64) -> Option<Value> {
    let install_log = log_tail(&data_dir.join("pxpipe").join("install.log"), 200)?;
    let events = read_events(data_dir)?;
    let values: Vec<Value> = events.into_iter().map(|e| e.value).collect();
    let mut recent = slice_neg_limit(&values, limit);
    recent.reverse();
    Some(json!({ "installLog": install_log, "events": recent }))
}

/// GET /api/headroom/extras?log=1.
pub fn headroom_log_response(data_dir: &Path) -> Option<Value> {
    let log = log_tail(&data_dir.join("headroom").join("install.log"), 15)?;
    Some(json!({ "log": log }))
}

#[derive(Clone, Default)]
struct Totals {
    requests: f64,
    compressed: f64,
    bypassed: f64,
    errors: f64,
    tokens_before: f64,
    tokens_after: f64,
    tokens_saved: f64,
    images: f64,
    duration: f64,
}

impl Totals {
    fn accumulate(&mut self, ev: &Map<String, Value>) -> Option<()> {
        self.requests += 1.0;
        if ev.get("applied") == Some(&Value::Bool(true)) {
            self.compressed += 1.0;
            self.tokens_before += agg_number(ev, "tokensBeforeEst")?;
            self.tokens_after += agg_number(ev, "tokensAfterEst")?;
            self.tokens_saved += agg_number(ev, "tokensSavedEst")?;
            self.images += agg_number(ev, "imageCount")?;
            self.duration += agg_number(ev, "durationMs")?;
        } else if matches!(
            ev.get("reason").and_then(Value::as_str),
            Some("transform_error") | Some("timeout")
        ) {
            self.errors += 1.0;
        } else {
            self.bypassed += 1.0;
        }
        Some(())
    }

    fn to_value(&self) -> Option<Value> {
        let saved_pct = if self.tokens_before > 0.0 {
            // +((saved/before)*100).toFixed(2) JS.
            let raw = (self.tokens_saved / self.tokens_before) * 100.0;
            if !raw.is_finite() {
                return None;
            }
            // Tie toFixed JS menjauhi nol, format Rust
            // half-even: fraksi scaled tepat .5 = fallback.
            let scaled = raw * 100.0;
            if (scaled.fract().abs() - 0.5).abs() < 1e-9 {
                return None;
            }
            format!("{raw:.2}").parse::<f64>().ok()?
        } else {
            0.0
        };
        let avg = if self.compressed > 0.0 {
            // Math.round JS = floor(x + 0.5).
            (self.duration / self.compressed + 0.5).floor()
        } else {
            0.0
        };
        let nums = [
            self.requests,
            self.compressed,
            self.bypassed,
            self.errors,
            self.tokens_before,
            self.tokens_after,
            self.tokens_saved,
            saved_pct,
            self.images,
            self.duration,
            avg,
        ];
        if nums.iter().any(|n| !n.is_finite()) {
            return None;
        }
        let num = |f: f64| -> Option<Value> { serde_json::Number::from_f64(f).map(Value::Number) };
        let mut map = Map::new();
        for (key, f) in [
            ("requests", self.requests),
            ("compressed", self.compressed),
            ("bypassed", self.bypassed),
            ("errors", self.errors),
            ("tokensBeforeEst", self.tokens_before),
            ("tokensAfterEst", self.tokens_after),
            ("tokensSavedEst", self.tokens_saved),
            ("savedPct", saved_pct),
            ("imagesGenerated", self.images),
            ("compressionTimeMs", self.duration),
            ("avgCompressionMs", avg),
        ] {
            map.insert(key.into(), num(f)?);
        }
        Some(Value::Object(map))
    }
}

/// Kunci tanggal UTC YYYY-MM-DD dari epoch ms
/// (toISOString().slice(0,10) subset tahun 4 digit).
fn utc_date_key(epoch_ms: i64) -> String {
    crate::usage::date_key_of_days(epoch_ms.div_euclid(DAY_MS))
}

/// GET /api/pxpipe/stats. now_ms + zona lokal proses
/// (TZ launcher); tengah malam lokal hilang/berulang
/// = None fallback.
pub fn stats_response(
    data_dir: &Path,
    limit: f64,
    now_ms: i64,
    zone: &crate::usage::LocalZone,
) -> Option<Value> {
    let events = read_events(data_dir)?;
    let (y, m, d) = crate::usage::today_civil(now_ms, zone)?;
    let start_of_today = crate::usage::local_midnight_ms(y, m, d, zone)?;

    // Timeline Map JS: kunci duplikat menimpa bucket
    // di posisi sisip pertama.
    let mut timeline: Vec<(String, f64, f64, f64)> = Vec::new(); // key, saved, compressed, requests
    for i in (0..30i64).rev() {
        let key = utc_date_key(start_of_today - i * DAY_MS);
        if let Some(slot) = timeline.iter_mut().find(|(k, ..)| *k == key) {
            *slot = (key, 0.0, 0.0, 0.0);
        } else {
            timeline.push((key, 0.0, 0.0, 0.0));
        }
    }

    let mut all = Totals::default();
    let mut today = Totals::default();
    let mut yesterday = Totals::default();
    let mut last7d = Totals::default();
    let mut last30d = Totals::default();

    for ev in &events {
        let obj = ev.value.as_object()?;
        all.accumulate(obj)?;
        if ev.ts >= start_of_today {
            today.accumulate(obj)?;
        } else if ev.ts >= start_of_today - DAY_MS {
            yesterday.accumulate(obj)?;
        }
        if ev.ts >= now_ms - 7 * DAY_MS {
            last7d.accumulate(obj)?;
        }
        if ev.ts >= now_ms - 30 * DAY_MS {
            last30d.accumulate(obj)?;
        }
        let key = utc_date_key(ev.ts);
        if let Some(slot) = timeline.iter_mut().find(|(k, ..)| *k == key) {
            slot.3 += 1.0;
            if obj.get("applied") == Some(&Value::Bool(true)) {
                slot.2 += 1.0;
                slot.1 += agg_number(obj, "tokensSavedEst")?;
            }
        }
    }

    let mut windows = Map::new();
    for (key, totals) in [
        ("all", &all),
        ("today", &today),
        ("yesterday", &yesterday),
        ("last7d", &last7d),
        ("last30d", &last30d),
    ] {
        windows.insert(key.into(), totals.to_value()?);
    }
    let timeline_values: Vec<Value> = timeline
        .into_iter()
        .map(|(date, saved, compressed, requests)| {
            if !saved.is_finite() {
                return None;
            }
            Some(json!({
                "date": date,
                "tokensSavedEst": serde_json::Number::from_f64(saved)?,
                "compressed": serde_json::Number::from_f64(compressed)?,
                "requests": serde_json::Number::from_f64(requests)?,
            }))
        })
        .collect::<Option<Vec<_>>>()?;
    let values: Vec<Value> = events.into_iter().map(|e| e.value).collect();
    let mut recent = slice_neg_limit(&values, limit);
    recent.reverse();
    Some(json!({
        "windows": Value::Object(windows),
        "timeline": timeline_values,
        "recent": recent,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limit_js() {
        assert_eq!(parse_limit(None), Some(100.0));
        assert_eq!(parse_limit(Some("")), Some(100.0));
        assert_eq!(parse_limit(Some("0")), Some(100.0));
        assert_eq!(parse_limit(Some(" 2 ")), Some(2.0));
        assert_eq!(parse_limit(Some("999")), Some(500.0));
        assert_eq!(parse_limit(Some("-1")), Some(-1.0));
        assert_eq!(parse_limit(Some("2.7")), Some(2.7));
        assert_eq!(parse_limit(Some("0x10")), Some(16.0));
        assert_eq!(parse_limit(Some("1e3")), Some(500.0));
        assert_eq!(parse_limit(Some("Infinity")), Some(500.0));
        assert_eq!(parse_limit(Some("-Infinity")), Some(f64::NEG_INFINITY));
        assert_eq!(parse_limit(Some("abc")), None);
        assert_eq!(parse_limit(Some("1_000")), None);
        assert_eq!(parse_limit(Some(".5")), Some(0.5));
        assert_eq!(parse_limit(Some("5.")), Some(5.0));
    }

    #[test]
    fn slice_js() {
        let v = vec![1, 2, 3, 4];
        assert_eq!(slice_neg_limit(&v, 2.0), vec![3, 4]);
        assert_eq!(slice_neg_limit(&v, 2.7), vec![3, 4]);
        assert_eq!(slice_neg_limit(&v, -1.0), vec![2, 3, 4]);
        assert_eq!(slice_neg_limit(&v, -9.0), Vec::<i32>::new());
        assert_eq!(slice_neg_limit(&v, f64::NEG_INFINITY), Vec::<i32>::new());
        assert_eq!(slice_neg_limit(&v, 0.5), v);
    }

    #[test]
    fn event_subset_bentuk() {
        assert!(matches!(
            event_subset(r#"{"ts":1700000000000,"applied":true}"#),
            Some(Some(_))
        ));
        assert!(matches!(event_subset("bukan json"), Some(None)));
        assert!(event_subset("null").is_none());
        assert!(event_subset(r#"{"ts":"1700000000000"}"#).is_none());
        assert!(event_subset(r#"{"ts":1700000000000,"tokensSavedEst":"5"}"#).is_none());
        assert!(event_subset(r#"{"ts":1700000000000,"ts":1700000000001}"#).is_none());
        assert!(event_subset(r#"{"ts":1700000000000,"__proto__":{}}"#).is_none());
        assert!(event_subset(r#"{"ts":1700000000000,"x":1e999}"#).is_none());
        // Lone surrogate sah di JS: fallback, bukan dibuang.
        assert!(event_subset(r#"{"ts":1700000000000,"reason":"\ud800"}"#).is_none());
    }

    #[test]
    fn saved_pct_tie_fallback() {
        let mut t = Totals {
            tokens_before: 800.0,
            tokens_saved: 1.0,
            ..Totals::default()
        };
        assert!(t.to_value().is_none());
        t.tokens_saved = 2.0;
        assert!(t.to_value().is_some());
    }
}
