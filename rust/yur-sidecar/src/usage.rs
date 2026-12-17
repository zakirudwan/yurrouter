//! Batch API routes Rust #8 (docs/rust-usage-readonly-spec.md):
//! GET /api/usage/logs + /api/usage/request-logs
//! (getRecentLogs(200)) dan GET /api/usage/providers
//! (DISTINCT provider + nama node/katalog), read-only di
//! belakang YUR_API_RUST=1. Bentuk di luar subset -> None ->
//! fallback Node utuh (termasuk [] catch JS / 500 route).
//! Kolom apiKey/data secret tidak pernah sampai modul ini.

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::OnceLock;
use yur_db::{NameRow, SqlScalar, UsageLogRow};

use crate::api::{civil_from_days, days_from_civil};
use crate::catalog;

/// Properti warisan Object.prototype: lookup objek JS atas
/// kunci ini tanpa own property menghasilkan fungsi/objek
/// warisan, bukan undefined — tidak dicerminkan.
const INHERITED_KEYS: &[&str] = &[
    "__proto__",
    "constructor",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// String(number) ECMAScript: desimal terpendek, notasi tetap
/// 1e-6 <= |x| < 1e21, eksponensial di luar itu, -0 -> "0".
fn js_number(f: f64) -> String {
    if f == 0.0 {
        return "0".into();
    }
    let sign = if f < 0.0 { "-" } else { "" };
    let sci = format!("{:e}", f.abs());
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp + 1;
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

/// slice(0, 8) UTF-16 JS; potongan membelah surrogate pair
/// menghasilkan lone surrogate yang tidak bisa diwakili
/// String Rust -> None (fallback Node).
fn utf16_slice8(s: &str) -> Option<String> {
    let units: Vec<u16> = s.encode_utf16().take(8).collect();
    String::from_utf16(&units).ok()
}

// ===== Zona waktu lokal (formatLogDate JS) =====

/// Satu tipe waktu TZif: offset UTC detik + flag DST.
#[derive(Clone, Copy)]
pub(crate) struct TtInfo {
    gmtoff: i64,
    is_dst: bool,
}

#[derive(Clone)]
pub(crate) struct Tzif {
    transitions: Vec<(i64, usize)>, // (epoch detik, indeks ttinfo)
    types: Vec<TtInfo>,
    /// Footer POSIX: Some(offset) tetap, None = tidak ada /
    /// beraturan DST (sesudah transisi terakhir = fallback).
    footer_fixed: Option<i64>,
    footer_present: bool,
}

#[derive(Clone)]
pub(crate) enum LocalZone {
    Fixed(i64), // offset UTC detik
    Tzif(Tzif),
}

impl LocalZone {
    fn offset_at(&self, epoch_sec: i64) -> Option<i64> {
        match self {
            LocalZone::Fixed(off) => Some(*off),
            LocalZone::Tzif(tz) => {
                if tz.types.is_empty() {
                    return None;
                }
                if tz.transitions.is_empty() {
                    return Some(tz.types[0].gmtoff);
                }
                if epoch_sec < tz.transitions[0].0 {
                    // Aturan tzcode: tipe non-DST pertama, atau
                    // tipe pertama bila semua DST.
                    let t = tz.types.iter().find(|t| !t.is_dst).unwrap_or(&tz.types[0]);
                    return Some(t.gmtoff);
                }
                let idx = match tz.transitions.binary_search_by_key(&epoch_sec, |(t, _)| *t) {
                    Ok(i) => i,
                    Err(i) => i - 1,
                };
                if idx == tz.transitions.len() - 1 && epoch_sec > tz.transitions[idx].0 {
                    // Sesudah transisi terakhir footer POSIX yang
                    // berlaku; DST beraturan tidak dicerminkan.
                    if tz.footer_present {
                        return tz.footer_fixed;
                    }
                }
                Some(tz.types[tz.transitions[idx].1].gmtoff)
            }
        }
    }
}

fn be_u32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}
fn be_i32(b: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}
fn be_i64(b: &[u8], at: usize) -> Option<i64> {
    Some(i64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// Ukuran blok data TZif sesudah header 44 byte.
fn tzif_block_len(counts: [u32; 6], wide: bool) -> Option<usize> {
    let [isut, isstd, leap, time, types, chars] = counts.map(|c| c as usize);
    let tsz = if wide { 8 } else { 4 };
    let leap_sz = if wide { 12 } else { 8 };
    time.checked_mul(tsz)?
        .checked_add(time)? // indeks tipe
        .checked_add(types.checked_mul(6)?)?
        .checked_add(chars)?
        .checked_add(leap.checked_mul(leap_sz)?)?
        .checked_add(isstd)?
        .checked_add(isut)
}

fn parse_tzif(data: &[u8]) -> Option<Tzif> {
    if data.len() < 44 || &data[0..4] != b"TZif" {
        return None;
    }
    let version = data[4];
    let counts = |at: usize| -> Option<[u32; 6]> {
        let mut out = [0u32; 6];
        for (i, slot) in out.iter_mut().enumerate() {
            *slot = be_u32(data, at + 20 + i * 4)?;
        }
        Some(out)
    };
    // Blok v1 selalu ada; versi >= 2 diikuti blok 64-bit +
    // footer POSIX di antara newline.
    let v1_counts = counts(0)?;
    let v1_len = tzif_block_len(v1_counts, false)?;
    let (base, wide) = if version == 0 || version == b'1' {
        (44, false)
    } else if (b'2'..=b'4').contains(&version) {
        let second = 44usize.checked_add(v1_len)?;
        if data.get(second..second + 4)? != b"TZif" {
            return None;
        }
        (second + 44, true)
    } else {
        return None;
    };
    let header_at = base - 44;
    let [_, _, leap, time, types, chars] = counts(header_at)?.map(|c| c as usize);
    if types == 0 || types > 256 || time > 100_000 {
        return None;
    }
    let tsz = if wide { 8 } else { 4 };
    let mut at = base;
    let mut transitions = Vec::with_capacity(time);
    let mut prev = i64::MIN;
    for _ in 0..time {
        let t = if wide {
            be_i64(data, at)?
        } else {
            be_i32(data, at)? as i64
        };
        if t <= prev && !transitions.is_empty() {
            return None;
        }
        prev = t;
        transitions.push((t, 0usize));
        at += tsz;
    }
    for slot in transitions.iter_mut() {
        let idx = *data.get(at)? as usize;
        if idx >= types {
            return None;
        }
        slot.1 = idx;
        at += 1;
    }
    let mut ttinfos = Vec::with_capacity(types);
    for _ in 0..types {
        ttinfos.push(TtInfo {
            gmtoff: be_i32(data, at)? as i64,
            is_dst: *data.get(at + 4)? != 0,
        });
        at += 6;
    }
    at += chars;
    at += leap * if wide { 12 } else { 8 };
    // Footer POSIX hanya di versi >= 2, sesudah indikator
    // std/wall + UT (jumlahnya di counts header kedua).
    let [isut, isstd, ..] = counts(header_at)?.map(|c| c as usize);
    at += isstd + isut;
    let (footer_fixed, footer_present) = if wide {
        match data.get(at..) {
            Some(rest) if rest.len() >= 2 && rest[0] == b'\n' => {
                let end = rest[1..].iter().position(|c| *c == b'\n')? + 1;
                let text = std::str::from_utf8(&rest[1..end]).ok()?;
                if text.is_empty() {
                    (None, false)
                } else {
                    (parse_posix_fixed(text), true)
                }
            }
            _ => (None, false),
        }
    } else {
        (None, false)
    };
    Some(Tzif {
        transitions,
        types: ttinfos,
        footer_fixed,
        footer_present,
    })
}

/// Offset POSIX TZ: hh[:mm[:ss]] dengan tanda terbalik dari
/// offset UTC (WIB-7 = UTC+7, EST5 = UTC-5). Rentang POSIX
/// 0..24 jam.
fn parse_posix_offset(s: &str) -> Option<(i64, usize)> {
    let bytes = s.as_bytes();
    let mut i = 0;
    let sign = match bytes.first() {
        Some(b'-') => {
            i = 1;
            -1i64
        }
        Some(b'+') => {
            i = 1;
            1i64
        }
        _ => 1i64,
    };
    let num = |s: &str, i: &mut usize| -> Option<i64> {
        let start = *i;
        while *i < s.len() && s.as_bytes()[*i].is_ascii_digit() && *i - start < 3 {
            *i += 1;
        }
        if *i == start {
            return None;
        }
        s[start..*i].parse().ok()
    };
    let hh = num(s, &mut i)?;
    let (mut mm, mut ss) = (0i64, 0i64);
    if bytes.get(i) == Some(&b':') {
        i += 1;
        mm = num(s, &mut i)?;
        if bytes.get(i) == Some(&b':') {
            i += 1;
            ss = num(s, &mut i)?;
        }
    }
    if hh > 24 || mm > 59 || ss > 59 || (hh == 24 && (mm > 0 || ss > 0)) {
        return None;
    }
    // Nilai POSIX ditambahkan ke waktu lokal untuk UTC.
    Some((-sign * (hh * 3600 + mm * 60 + ss), i))
}

/// Nama zona POSIX: >= 3 huruf alfabet, atau <...> berisi
/// alfanumerik/+/-. Mengembalikan panjang byte nama.
fn posix_name_len(s: &str) -> Option<usize> {
    if let Some(rest) = s.strip_prefix('<') {
        let end = rest.find('>')?;
        let name = &rest[..end];
        if name.len() < 3
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-')
        {
            return None;
        }
        return Some(end + 2);
    }
    let len = s.bytes().take_while(|b| b.is_ascii_alphabetic()).count();
    (len >= 3).then_some(len)
}

/// POSIX TZ offset-tetap saja: `STDoffset` tanpa bagian DST.
/// Ada DST/aturan = None (fallback Node yang punya ICU).
fn parse_posix_fixed(s: &str) -> Option<i64> {
    let name_len = posix_name_len(s)?;
    let (offset, used) = parse_posix_offset(&s[name_len..])?;
    if name_len + used != s.len() {
        return None;
    }
    Some(offset)
}

const ZONEINFO_DIRS: &[&str] = &[
    "/usr/share/zoneinfo",
    "/usr/share/lib/zoneinfo",
    "/etc/zoneinfo",
];

fn read_zone_file(path: &std::path::Path) -> Option<LocalZone> {
    let data = std::fs::read(path).ok()?;
    if data.len() > 1_048_576 {
        return None;
    }
    Some(LocalZone::Tzif(parse_tzif(&data)?))
}

/// Zona lokal dari nilai env TZ Node (None = TZ tidak diset
/// -> /etc/localtime). None hasil = tidak dicerminkan ->
/// fallback Node.
pub(crate) fn resolve_local_zone(tz_env: Option<&str>) -> Option<LocalZone> {
    let Some(tz) = tz_env else {
        return read_zone_file(std::path::Path::new("/etc/localtime"));
    };
    if tz.is_empty() {
        return Some(LocalZone::Fixed(0)); // TZ="" = UTC di Node
    }
    let name = tz.strip_prefix(':').unwrap_or(tz);
    // "localtime" bukan nama zona IANA untuk Node/ICU (jatuh
    // UTC), walau file zoneinfo/localtime ada sebagai symlink
    // zona sistem — jangan dibaca, fallback Node.
    if name == "localtime" {
        return None;
    }
    if name.starts_with('/') {
        return read_zone_file(std::path::Path::new(name));
    }
    // Nama zona IANA: cari file zoneinfo (tanpa traversal).
    let safe = !name.is_empty()
        && !name.split('/').any(|seg| seg == ".." || seg == ".")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'+' | b'.'));
    if safe {
        for dir in ZONEINFO_DIRS {
            let path = std::path::Path::new(dir).join(name);
            if let Some(zone) = read_zone_file(&path) {
                return Some(zone);
            }
        }
    }
    // Bukan file zona: POSIX offset-tetap (UTC0, WIB-7).
    parse_posix_fixed(name).map(LocalZone::Fixed)
}

/// Zona lokal proses, di-resolve sekali dari env TZ (launcher
/// meneruskan TZ Node saat YUR_API_RUST=1).
pub(crate) fn local_zone() -> Option<&'static LocalZone> {
    static ZONE: OnceLock<Option<LocalZone>> = OnceLock::new();
    ZONE.get_or_init(|| resolve_local_zone(std::env::var("TZ").ok().as_deref()))
        .as_ref()
}

/// Timestamp ISO subset pasti -> epoch ms: YYYY-MM-DD
/// (tengah malam UTC) atau datetime T berzona Z/±HH:MM,
/// fraksi opsional, kalender valid, detik <= 59, tahun
/// 2000..2037. Selain itu None (Date.parse bebas JS tidak
/// dicerminkan).
pub(crate) fn parse_iso_ms(s: &str) -> Option<i64> {
    if !s.is_ascii() || s.len() < 10 {
        return None;
    }
    let b = s.as_bytes();
    if b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |a: usize, z: usize| -> Option<i64> {
        let part = s.get(a..z)?;
        if !part.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        part.parse().ok()
    };
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if !(2000..=2037).contains(&y) || civil_from_days(days_from_civil(y, mo, d)) != (y, mo, d) {
        return None;
    }
    let days = days_from_civil(y, mo, d);
    if s.len() == 10 {
        return Some(days * 86_400_000);
    }
    if b[10] != b'T' || s.len() < 16 || b[13] != b':' {
        return None;
    }
    let (hh, mi) = (num(11, 13)?, num(14, 16)?);
    if hh > 23 || mi > 59 {
        return None;
    }
    let mut idx = 16;
    let mut ss = 0i64;
    if b.get(idx) == Some(&b':') {
        ss = num(idx + 1, idx + 3)?;
        if ss > 59 {
            return None;
        }
        idx += 3;
    }
    let mut ms = 0i64;
    if b.get(idx) == Some(&b'.') {
        let start = idx + 1;
        let mut end = start;
        while end < b.len() && b[end].is_ascii_digit() {
            end += 1;
        }
        let frac = s.get(start..end)?;
        if frac.is_empty() || frac.len() > 9 {
            return None;
        }
        let mut padded = frac.to_string();
        while padded.len() < 3 {
            padded.push('0');
        }
        ms = padded[..3].parse().ok()?;
        idx = end;
    }
    let offset_ms = match b.get(idx) {
        Some(b'Z') if idx + 1 == b.len() => 0,
        Some(sign @ (b'+' | b'-')) if idx + 6 == b.len() && b[idx + 3] == b':' => {
            let oh = num(idx + 1, idx + 3)?;
            let om = num(idx + 4, idx + 6)?;
            if oh > 23 || om > 59 {
                return None;
            }
            let v = (oh * 60 + om) * 60_000;
            if *sign == b'-' {
                -v
            } else {
                v
            }
        }
        _ => return None,
    };
    Some(((days * 24 + hh) * 60 + mi) * 60_000 + ss * 1000 + ms - offset_ms)
}

/// formatLogDate JS: DD-MM-YYYY HH:mm:ss waktu lokal.
fn format_log_date(epoch_ms: i64, zone: &LocalZone) -> Option<String> {
    let offset = zone.offset_at(epoch_ms.div_euclid(1000))?;
    let local_ms = epoch_ms.checked_add(offset.checked_mul(1000)?)?;
    let days = local_ms.div_euclid(86_400_000);
    let tod = local_ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    Some(format!(
        "{d:02}-{m:02}-{y} {:02}:{:02}:{:02}",
        tod / 3_600_000,
        tod / 60_000 % 60,
        tod / 1000 % 60
    ))
}

// ===== GET /api/usage/logs + request-logs =====

fn text_or_dash(v: &SqlScalar) -> Option<String> {
    match v {
        SqlScalar::Null => Some("-".into()),
        SqlScalar::Text(s) if s.is_empty() => Some("-".into()),
        SqlScalar::Text(s) => Some(s.clone()),
        _ => None,
    }
}

fn provider_upper(v: &SqlScalar) -> Option<String> {
    match v {
        SqlScalar::Null => Some("-".into()),
        SqlScalar::Text(s) if s.is_empty() => Some("-".into()),
        // toUpperCase Unicode JS tidak ditebak untuk non-ASCII.
        SqlScalar::Text(s) if s.is_ascii() => Some(s.to_ascii_uppercase()),
        _ => None,
    }
}

/// Kedalaman nesting JSON di luar string (batas serde).
fn json_depth(s: &str) -> usize {
    let mut depth = 0usize;
    let mut max = 0usize;
    let mut in_str = false;
    let mut escaped = false;
    for c in s.chars() {
        if in_str {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '{' | '[' => {
                depth += 1;
                max = max.max(depth);
            }
            '}' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    max
}

/// tk = tokens ? parseJson(tokens, {}) : {}.
/// Luar: None = fallback; dalam None = {} (properti
/// undefined); Some(obj) = objek tokens.
fn parse_tokens(v: &SqlScalar) -> Option<Option<Map<String, Value>>> {
    match v {
        SqlScalar::Null => Some(None),
        SqlScalar::Text(s) if s.is_empty() => Some(None),
        SqlScalar::Text(s) => {
            if json_depth(s) > 100 || has_lone_surrogate_escape(s) {
                return None;
            }
            match serde_json::from_str::<Value>(s) {
                Err(_) => Some(None), // parseJson fallback {}
                Ok(Value::Object(map)) => Some(Some(map)),
                // JSON null: tk.prompt_tokens melempar di JS
                // (catch -> []) — fallback, bukan ditebak.
                Ok(Value::Null) => None,
                // String/angka/bool/array: properti undefined.
                Ok(_) => Some(None),
            }
        }
        _ => None,
    }
}

/// Escape \\uD800-\\uDFFF tak berpasangan di teks JSON:
/// JSON.parse JS menerimanya sebagai lone surrogate, serde
/// menolak (akan terbaca "rusak" -> {} menyimpang) -> fallback.
fn has_lone_surrogate_escape(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    while i + 6 <= b.len() {
        if b[i] == b'\\' && b[i + 1] == b'u' {
            if let Ok(n) = u32::from_str_radix(&s[i + 2..i + 6], 16) {
                if (0xD800..0xDC00).contains(&n) {
                    // High surrogate wajib diikuti low surrogate.
                    let paired = i + 12 <= b.len()
                        && b[i + 6] == b'\\'
                        && b[i + 7] == b'u'
                        && u32::from_str_radix(&s[i + 8..i + 12], 16)
                            .is_ok_and(|m| (0xDC00..0xE000).contains(&m));
                    if !paired {
                        return true;
                    }
                    i += 12;
                    continue;
                }
                if (0xDC00..0xE000).contains(&n) {
                    return true;
                }
            }
            i += 6;
        } else {
            i += 1;
        }
    }
    false
}

/// sent/received: kolom ?? tk.<field> ?? "-", String() JS.
fn token_value(col: &SqlScalar, tk: Option<&Map<String, Value>>, field: &str) -> Option<String> {
    match col {
        SqlScalar::Null => match tk.and_then(|m| m.get(field)) {
            None | Some(Value::Null) => Some("-".into()),
            Some(Value::Number(n)) => {
                let f = n.as_f64()?;
                f.is_finite().then(|| js_number(f))
            }
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Bool(b)) => Some(b.to_string()),
            Some(_) => None,
        },
        SqlScalar::Integer(n) if n.unsigned_abs() <= 9_007_199_254_740_991 => {
            Some(js_number(*n as f64))
        }
        SqlScalar::Real(f) if f.is_finite() => Some(js_number(*f)),
        SqlScalar::Text(s) => Some(s.clone()),
        _ => None,
    }
}

/// Peta nama own-property persis connMap/nodeMap JS.
/// None = BLOB/duplikat id (fallback).
fn name_map(rows: &[NameRow], with_email: bool) -> Option<HashMap<String, String>> {
    let mut map = HashMap::new();
    for row in rows {
        let key = match &row.id {
            SqlScalar::Null => "null".to_string(),
            SqlScalar::Text(s) => s.clone(),
            _ => return None,
        };
        let text = |v: &SqlScalar| -> Option<Option<String>> {
            match v {
                SqlScalar::Null => Some(None),
                SqlScalar::Text(s) if s.is_empty() => Some(None),
                SqlScalar::Text(s) => Some(Some(s.clone())),
                _ => None,
            }
        };
        let name = text(&row.name)?;
        let email = if with_email {
            match row.email.as_ref() {
                Some(v) => text(v)?,
                None => None,
            }
        } else {
            None
        };
        let value = name.or(email).unwrap_or_default();
        if map.insert(key, value).is_some() {
            return None;
        }
    }
    Some(map)
}

/// Respons logs persis getRecentLogs. `conns` None bila
/// baris kosong (JS tidak membaca koneksi) — pemanggil
/// tetap boleh memasoknya; diabaikan saat rows kosong.
pub fn logs_response(rows: &[UsageLogRow], conns: &[NameRow], zone: &LocalZone) -> Option<Value> {
    if rows.is_empty() {
        return Some(json!([]));
    }
    let conn_map = name_map(conns, true)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let epoch_ms = match &row.timestamp {
            SqlScalar::Null => 0, // new Date(null) = epoch
            SqlScalar::Text(s) => parse_iso_ms(s)?,
            _ => return None,
        };
        let ts = format_log_date(epoch_ms, zone)?;
        let model = text_or_dash(&row.model)?;
        let provider = provider_upper(&row.provider)?;
        let status = text_or_dash(&row.status)?;
        // account = connMap[connectionId] || slice/dash,
        // kunci terkoersi JS (null -> "null").
        let (key, slice_src) = match &row.connection_id {
            SqlScalar::Null => ("null".to_string(), None),
            SqlScalar::Text(s) => (s.clone(), (!s.is_empty()).then_some(s.as_str())),
            _ => return None,
        };
        if key == "__proto__" {
            return None;
        }
        let account = match conn_map.get(&key) {
            Some(name) if !name.is_empty() => name.clone(),
            Some(_) => match slice_src {
                Some(s) => utf16_slice8(s)?,
                None => "-".into(),
            },
            None => {
                if INHERITED_KEYS.contains(&key.as_str()) {
                    return None;
                }
                match slice_src {
                    Some(s) => utf16_slice8(s)?,
                    None => "-".into(),
                }
            }
        };
        let tk = parse_tokens(&row.tokens)?;
        let sent = token_value(&row.prompt_tokens, tk.as_ref(), "prompt_tokens")?;
        let received = token_value(&row.completion_tokens, tk.as_ref(), "completion_tokens")?;
        out.push(json!(format!(
            "{ts} | {model} | {provider} | {account} | {sent} | {received} | {status}"
        )));
    }
    Some(Value::Array(out))
}

// ===== GET /api/usage/providers =====

pub fn providers_response(providers: &[SqlScalar], nodes: &[NameRow]) -> Option<Value> {
    let node_map = name_map(nodes, false)?;
    let mut out = Vec::with_capacity(providers.len());
    for provider in providers {
        let SqlScalar::Text(id) = provider else {
            return None;
        };
        if id == "__proto__" {
            return None;
        }
        let name = match node_map.get(id) {
            Some(name) if !name.is_empty() => name.clone(),
            _ => match catalog::ai_provider_lookup(id)? {
                Some(Some(name)) => name,
                Some(None) => id.clone(),
                None => {
                    if INHERITED_KEYS.contains(&id.as_str()) {
                        return None;
                    }
                    id.clone()
                }
            },
        };
        let mut obj = Map::new();
        obj.insert("id".into(), json!(id));
        obj.insert("name".into(), json!(name));
        out.push(Value::Object(obj));
    }
    Some(json!({ "providers": out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(ts: &str) -> UsageLogRow {
        UsageLogRow {
            id: SqlScalar::Integer(1),
            timestamp: SqlScalar::Text(ts.into()),
            provider: SqlScalar::Text("openai".into()),
            model: SqlScalar::Text("gpt-x".into()),
            connection_id: SqlScalar::Text("conn-123456".into()),
            prompt_tokens: SqlScalar::Integer(10),
            completion_tokens: SqlScalar::Null,
            status: SqlScalar::Text("ok".into()),
            tokens: SqlScalar::Text("{\"completion_tokens\": 5}".into()),
        }
    }

    #[test]
    fn js_number_ecma() {
        for (f, want) in [
            (0.0, "0"),
            (-0.0, "0"),
            (1.5, "1.5"),
            (1e21, "1e+21"),
            (1e-7, "1e-7"),
            (0.000001, "0.000001"),
            (123456789.0, "123456789"),
            (-2.5e-8, "-2.5e-8"),
        ] {
            assert_eq!(js_number(f), want, "{f}");
        }
    }

    #[test]
    fn posix_fixed_offsets() {
        assert_eq!(parse_posix_fixed("UTC0"), Some(0));
        assert_eq!(parse_posix_fixed("WIB-7"), Some(7 * 3600));
        assert_eq!(parse_posix_fixed("EST5"), Some(-5 * 3600));
        assert_eq!(parse_posix_fixed("<+07>-7"), Some(7 * 3600));
        assert_eq!(parse_posix_fixed("IST-5:30"), Some(5 * 3600 + 1800));
        // DST beraturan / nama pendek = fallback.
        assert_eq!(parse_posix_fixed("EST5EDT,M3.2.0/2,M11.1.0"), None);
        assert_eq!(parse_posix_fixed("EST5EDT"), None);
        assert_eq!(parse_posix_fixed("UT0"), None);
        assert_eq!(parse_posix_fixed("WIB-25"), None);
    }

    #[test]
    fn iso_subset() {
        assert_eq!(
            parse_iso_ms("2026-12-17T01:02:03.000Z"),
            Some(days_from_civil(2026, 12, 17) * 86_400_000 + 3_723_000)
        );
        assert_eq!(
            parse_iso_ms("2026-12-17"),
            Some(days_from_civil(2026, 12, 17) * 86_400_000)
        );
        assert!(parse_iso_ms("2026-12-17T08:02:03+07:00").is_some());
        for bad in [
            "2026-02-31T00:00:00Z",
            "2026-12-17T01:02:60Z",
            "2026-12-17 01:02:03Z",
            "2026-12-17T01:02:03", // tanpa zona = lokal JS
            "123",
            "1999-12-31T00:00:00Z",
            "2038-01-01T00:00:00Z",
        ] {
            assert_eq!(parse_iso_ms(bad), None, "{bad}");
        }
    }

    #[test]
    fn logs_format_and_fallbacks() {
        let zone = LocalZone::Fixed(7 * 3600);
        let conns = vec![NameRow {
            id: SqlScalar::Text("conn-123456".into()),
            name: SqlScalar::Text("Akun A".into()),
            email: None,
        }];
        let out = logs_response(&[row("2026-12-17T01:02:03.000Z")], &conns, &zone).unwrap();
        assert_eq!(
            out,
            json!(["17-12-2026 08:02:03 | gpt-x | OPENAI | Akun A | 10 | 5 | ok"])
        );
        assert_eq!(logs_response(&[], &[], &zone), Some(json!([])));
        // Warisan tanpa own = fallback; own menimpa.
        let mut r = row("2026-12-17T01:02:03.000Z");
        r.connection_id = SqlScalar::Text("toString".into());
        assert!(logs_response(&[r.clone()], &[], &zone).is_none());
        let own = vec![NameRow {
            id: SqlScalar::Text("toString".into()),
            name: SqlScalar::Text("Punya Sendiri".into()),
            email: None,
        }];
        assert!(logs_response(&[r], &own, &zone).is_some());
        // Provider non-ASCII + tokens null = fallback.
        let mut r2 = row("2026-12-17T01:02:03.000Z");
        r2.provider = SqlScalar::Text("straße".into());
        assert!(logs_response(&[r2], &conns, &zone).is_none());
        let mut r3 = row("2026-12-17T01:02:03.000Z");
        r3.tokens = SqlScalar::Text("null".into());
        assert!(logs_response(&[r3], &conns, &zone).is_none());
    }

    #[test]
    fn providers_node_catalog_alias_inherited() {
        let nodes = vec![NameRow {
            id: SqlScalar::Text("openai-compatible-n1".into()),
            name: SqlScalar::Text("Node Satu".into()),
            email: None,
        }];
        let ids: Vec<SqlScalar> = ["cx", "openai", "openai-compatible-n1", "tidak-ada", ""]
            .iter()
            .map(|s| SqlScalar::Text(s.to_string()))
            .collect();
        let out = providers_response(&ids, &nodes).unwrap();
        assert_eq!(
            out,
            json!({"providers": [
                {"id": "cx", "name": "OpenAI Codex"},
                {"id": "openai", "name": "OpenAI"},
                {"id": "openai-compatible-n1", "name": "Node Satu"},
                {"id": "tidak-ada", "name": "tidak-ada"},
                {"id": "", "name": ""},
            ]})
        );
        assert!(providers_response(&[SqlScalar::Text("toString".into())], &[]).is_none());
        assert!(providers_response(&[SqlScalar::Blob], &[]).is_none());
    }

    #[test]
    fn tzif_zoneinfo_jakarta_and_new_york() {
        // File zoneinfo sistem; lewati bila tidak ada (Windows).
        if let Some(jakarta) = resolve_local_zone(Some("Asia/Jakarta")) {
            assert_eq!(
                format_log_date(parse_iso_ms("2026-12-17T01:02:03Z").unwrap(), &jakarta),
                Some("17-12-2026 08:02:03".into())
            );
            assert_eq!(
                format_log_date(0, &jakarta),
                Some("01-01-1970 07:00:00".into())
            );
        }
        if let Some(ny) = resolve_local_zone(Some("America/New_York")) {
            assert_eq!(
                format_log_date(parse_iso_ms("2026-07-01T01:02:03Z").unwrap(), &ny),
                Some("30-06-2026 21:02:03".into())
            );
            assert_eq!(
                format_log_date(parse_iso_ms("2026-01-01T01:02:03Z").unwrap(), &ny),
                Some("31-12-2025 20:02:03".into())
            );
        }
        assert!(resolve_local_zone(Some("Zona/TidakAda")).is_none());
        assert!(resolve_local_zone(Some("../etc/passwd")).is_none());
    }
}
