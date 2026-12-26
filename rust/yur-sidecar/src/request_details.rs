//! Batch API Rust #21
//! (docs/rust-usage-request-details-spec.md): fungsi
//! murni GET /api/usage/request-details read-only,
//! cermin route + getRequestDetails JS. I/O (auth, DB,
//! fallback) di main.rs/yur-db. Tanpa invalidasi:
//! route/repo JS tanpa audit/cache, konsumen membaca
//! DB segar. Payload percakapan diredaksi persis route
//! JS; export ada di batch54.rs.

use serde_json::{json, Map, Value};

use crate::models_read::{has_overflow_exponent, json_depth, numbers_js_safe, MAX_JSON_DEPTH};

/// Kunci payload yang diredaksi route JS (urutan sama;
/// daftar yang sama di logExport.js REDACTED_PAYLOAD_KEYS).
const REDACTED_KEYS: &[&str] = &["request", "providerRequest", "providerResponse", "response"];
const MAX_FILTER_UTF16: usize = 4000;
const MAX_PAGE: i64 = 1_000_000;
const MAX_DATA_BYTES: usize = 1024 * 1024;
const MAX_TOTAL_DATA_BYTES: usize = 4 * 1024 * 1024;
const MAX_SPREAD_ITEMS: usize = 65_536;

/// Query mentah hasil URLSearchParams.get per kunci
/// (nilai pertama menang; diisi main.rs query_param).
#[derive(Default)]
pub struct RawQuery {
    pub page: Option<String>,
    pub page_size: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub connection_id: Option<String>,
    pub status: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

/// Filter tervalidasi siap query DB (tanggal sudah ISO
/// kanonis hasil toISOString JS).
pub struct Filter {
    pub page: i64,
    pub page_size: i64,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub connection_id: Option<String>,
    pub status: Option<String>,
    pub start_iso: Option<String>,
    pub end_iso: Option<String>,
}

pub enum QueryOutcome {
    Filter(Box<Filter>),
    /// 400 {error:"Page must be >= 1"} persis route JS.
    PageError,
    /// 400 {error:"PageSize must be between 1 and 100"}.
    PageSizeError,
    /// Di luar subset spec: Node yang menjawab.
    Fallback,
}

enum ParseInt {
    Nan,
    Value(i64),
    Fallback,
}

/// parseInt JS tanpa radix, subset digit signifikan
/// terbatas (spec): whitespace awal JS, tanda, 0x
/// heksa, digit prefix saja. Digit signifikan berlebih
/// = Fallback (pembulatan f64/Infinity tidak
/// dikodifikasi), bukan NaN.
fn parse_int_js(raw: Option<&str>) -> ParseInt {
    let Some(raw) = raw else { return ParseInt::Nan };
    let s = raw.trim_start_matches(|c: char| {
        matches!(c,
            '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}'
            | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}'
            | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
    });
    let (negative, s) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let (digits, radix, max_sig) =
        if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
            let end = hex
                .find(|c: char| !c.is_ascii_hexdigit())
                .unwrap_or(hex.len());
            (&hex[..end], 16u32, 13usize)
        } else {
            let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
            (&s[..end], 10u32, 15usize)
        };
    if digits.is_empty() {
        return ParseInt::Nan;
    }
    let sig = digits.trim_start_matches('0');
    if sig.len() > max_sig {
        return ParseInt::Fallback;
    }
    let mut value: i64 = 0;
    for c in sig.chars() {
        // Digit signifikan terbatas di atas: nilai < 2^53,
        // tidak overflow i64.
        value = value * i64::from(radix) + i64::from(c.to_digit(radix).unwrap_or(0));
    }
    ParseInt::Value(if negative { -value } else { value })
}

fn is_leap(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Hari sejak epoch (algoritma civil Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn digits(s: &str, start: usize, len: usize) -> Option<i64> {
    let part = s.get(start..start + len)?;
    if part.bytes().all(|b| b.is_ascii_digit()) {
        part.parse().ok()
    } else {
        None
    }
}

/// `new Date(v).toISOString()` JS untuk bentuk kanonis
/// spec saja; selain itu None = fallback Node (format
/// longgar/rollover/tanpa-zona/invalid milik JS).
pub(crate) fn canonical_date_iso(v: &str) -> Option<String> {
    let b = v.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let year = digits(v, 0, 4)?;
    let month = digits(v, 5, 2)?;
    let day = digits(v, 8, 2)?;
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
        return None;
    }
    let (mut hour, mut minute, mut second, mut ms, mut offset_min) = (0i64, 0i64, 0i64, 0i64, 0i64);
    if b.len() > 10 {
        if b[10] != b'T' {
            return None;
        }
        hour = digits(v, 11, 2)?;
        if b.get(13) != Some(&b':') {
            return None;
        }
        minute = digits(v, 14, 2)?;
        let mut i = 16;
        if b.get(i) == Some(&b':') {
            second = digits(v, i + 1, 2)?;
            i += 3;
            if b.get(i) == Some(&b'.') {
                let start = i + 1;
                let mut end = start;
                while b.get(end).is_some_and(u8::is_ascii_digit) {
                    end += 1;
                }
                let frac = &v[start..end];
                if frac.is_empty() || frac.len() > 3 {
                    return None;
                }
                ms = frac.parse::<i64>().ok()? * 10i64.pow(3 - frac.len() as u32);
                i = end;
            }
        }
        match b.get(i) {
            Some(b'Z') if i + 1 == b.len() => {}
            Some(sign @ (b'+' | b'-')) => {
                let oh = digits(v, i + 1, 2)?;
                if b.get(i + 3) != Some(&b':') || i + 6 != b.len() {
                    return None;
                }
                let om = digits(v, i + 4, 2)?;
                if oh > 14 || om >= 60 || (oh == 14 && om != 0) {
                    return None;
                }
                offset_min = oh * 60 + om;
                if *sign == b'-' {
                    offset_min = -offset_min;
                }
            }
            _ => return None,
        }
        if hour >= 24 || minute >= 60 || second >= 60 {
            return None;
        }
    }
    let total_ms = ((days_from_civil(year, month, day) * 24 + hour) * 60 + minute - offset_min)
        * 60_000
        + second * 1000
        + ms;
    let days = total_ms.div_euclid(86_400_000);
    let tod = total_ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    if !(0..=9999).contains(&y) {
        return None;
    }
    Some(format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        tod / 3_600_000,
        (tod / 60_000) % 60,
        (tod / 1000) % 60,
        tod % 1000
    ))
}

/// Validasi query persis urutan route JS: page ->
/// pageSize (400 sebelum DB/filter/tanggal), lalu
/// subset filter + tanggal kanonis.
pub fn parse_query(raw: &RawQuery) -> QueryOutcome {
    let page = match parse_int_js(raw.page.as_deref()) {
        ParseInt::Nan => 1,
        ParseInt::Value(v) => v,
        ParseInt::Fallback => return QueryOutcome::Fallback,
    };
    if page < 1 {
        return QueryOutcome::PageError;
    }
    let page_size = match parse_int_js(raw.page_size.as_deref()) {
        ParseInt::Nan => 20,
        ParseInt::Value(v) => v,
        ParseInt::Fallback => return QueryOutcome::Fallback,
    };
    if !(1..=100).contains(&page_size) {
        return QueryOutcome::PageSizeError;
    }
    if page > MAX_PAGE {
        return QueryOutcome::Fallback;
    }
    let text_filter = |v: &Option<String>| -> Option<Option<String>> {
        match v {
            Some(s) if !s.is_empty() => {
                // U+FFFD bisa hasil percent-decode byte tak
                // valid (%FF): pengelompokan lossy Rust vs
                // WHATWG URLSearchParams bisa beda, jadi
                // fallback (filter sah ber-U+FFFD ikut).
                if s.encode_utf16().count() > MAX_FILTER_UTF16 || s.contains('\u{fffd}') {
                    None
                } else {
                    Some(Some(s.clone()))
                }
            }
            _ => Some(None),
        }
    };
    let date_filter = |v: &Option<String>| -> Option<Option<String>> {
        match v {
            Some(s) if !s.is_empty() => canonical_date_iso(s).map(Some),
            _ => Some(None),
        }
    };
    let (Some(provider), Some(model), Some(connection_id), Some(status)) = (
        text_filter(&raw.provider),
        text_filter(&raw.model),
        text_filter(&raw.connection_id),
        text_filter(&raw.status),
    ) else {
        return QueryOutcome::Fallback;
    };
    let (Some(start_iso), Some(end_iso)) =
        (date_filter(&raw.start_date), date_filter(&raw.end_date))
    else {
        return QueryOutcome::Fallback;
    };
    QueryOutcome::Filter(Box::new(Filter {
        page,
        page_size,
        provider,
        model,
        connection_id,
        status,
        start_iso,
        end_iso,
    }))
}

/// Satu detail teredaksi: parseJson(data, {}) + spread
/// {...d} + redaksi empat kunci payload persis route
/// JS. None = di luar subset (fallback Node).
pub(crate) fn redacted_detail(raw: &str) -> Option<Value> {
    if raw.len() > MAX_DATA_BYTES
        || json_depth(raw) > MAX_JSON_DEPTH
        || has_overflow_exponent(raw)
        || crate::combos_mut::has_surrogate_escape(raw.as_bytes())
    {
        return None;
    }
    // parseJson JS: teks invalid -> {} (bukan fallback),
    // kecuali bentuk yang JSON.parse terima tapi serde
    // tolak (overflow/deep/surrogate, disaring di atas).
    let value = match serde_json::from_str::<Value>(raw) {
        Ok(v) if numbers_js_safe(&v, 0) => crate::api::js_ordered(&v),
        Ok(_) => return None,
        Err(_) => Value::Object(Map::new()),
    };
    let mut out = Map::new();
    match value {
        Value::Object(map) => out = map,
        Value::Array(items) => {
            if items.len() > MAX_SPREAD_ITEMS {
                return None;
            }
            for (i, item) in items.into_iter().enumerate() {
                out.insert(i.to_string(), item);
            }
        }
        Value::String(s) => {
            // Spread string JS per satuan UTF-16: karakter
            // astral jadi surrogate lepas (tidak bisa
            // dipegang String) = fallback; BMP persis.
            if s.chars().count() > MAX_SPREAD_ITEMS || s.chars().any(|c| (c as u32) > 0xFFFF) {
                return None;
            }
            for (i, c) in s.chars().enumerate() {
                out.insert(i.to_string(), Value::String(c.to_string()));
            }
        }
        // Angka/bool/null: {...d} JS = {}.
        _ => {}
    }
    for key in REDACTED_KEYS {
        if out.contains_key(*key) {
            // Insert kunci yang sudah ada mempertahankan
            // posisi (IndexMap), persis assignment JS.
            out.insert((*key).to_string(), json!({ "redacted": true }));
        }
    }
    Some(Value::Object(out))
}

/// Respons {details, pagination} persis route JS.
/// None = fallback Node.
pub fn details_response(
    rows: &[String],
    total_items: i64,
    page: i64,
    page_size: i64,
) -> Option<Value> {
    if rows.iter().map(String::len).sum::<usize>() > MAX_TOTAL_DATA_BYTES {
        return None;
    }
    let mut details = Vec::with_capacity(rows.len());
    for raw in rows {
        details.push(redacted_detail(raw)?);
    }
    let total_pages = if total_items == 0 {
        0
    } else {
        (total_items + page_size - 1) / page_size
    };
    let mut pagination = Map::new();
    pagination.insert("page".into(), json!(page));
    pagination.insert("pageSize".into(), json!(page_size));
    pagination.insert("totalItems".into(), json!(total_items));
    pagination.insert("totalPages".into(), json!(total_pages));
    pagination.insert("hasNext".into(), json!(page < total_pages));
    pagination.insert("hasPrev".into(), json!(page > 1));
    let mut out = Map::new();
    out.insert("details".into(), Value::Array(details));
    out.insert("pagination".into(), Value::Object(pagination));
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(page: Option<&str>, page_size: Option<&str>) -> RawQuery {
        RawQuery {
            page: page.map(str::to_string),
            page_size: page_size.map(str::to_string),
            ..Default::default()
        }
    }

    fn filter_of(outcome: QueryOutcome) -> Filter {
        match outcome {
            QueryOutcome::Filter(f) => *f,
            _ => panic!("bukan Filter"),
        }
    }

    #[test]
    fn parse_int_longgar_persis_js() {
        assert_eq!(filter_of(parse_query(&raw(None, None))).page, 1);
        assert_eq!(filter_of(parse_query(&raw(None, None))).page_size, 20);
        assert_eq!(
            filter_of(parse_query(&raw(Some("2.9"), Some("0x64")))).page,
            2
        );
        assert_eq!(
            filter_of(parse_query(&raw(Some("  +42px"), Some("1e3")))).page,
            42
        );
        assert_eq!(
            filter_of(parse_query(&raw(Some("abc"), Some("")))).page_size,
            20
        );
        // parseInt("0b11") = 0 (prefix digit), bukan NaN.
        assert!(matches!(
            parse_query(&raw(Some("0b11"), None)),
            QueryOutcome::PageError
        ));
        assert!(matches!(
            parse_query(&raw(Some("0"), None)),
            QueryOutcome::PageError
        ));
        assert!(matches!(
            parse_query(&raw(Some("-0"), None)),
            QueryOutcome::PageError
        ));
        assert!(matches!(
            parse_query(&raw(Some("1"), Some("101"))),
            QueryOutcome::PageSizeError
        ));
        // Urutan JS: page error menang atas pageSize error.
        assert!(matches!(
            parse_query(&raw(Some("0"), Some("101"))),
            QueryOutcome::PageError
        ));
        // Digit signifikan raksasa / page di atas cap = fallback.
        assert!(matches!(
            parse_query(&raw(Some("9999999999999999"), None)),
            QueryOutcome::Fallback
        ));
        assert!(matches!(
            parse_query(&raw(Some("1000001"), None)),
            QueryOutcome::Fallback
        ));
        assert_eq!(
            filter_of(parse_query(&raw(Some("0000000000000002"), None))).page,
            2
        );
    }

    #[test]
    fn tanggal_kanonis_saja() {
        assert_eq!(
            canonical_date_iso("2026-12-18").as_deref(),
            Some("2026-12-18T00:00:00.000Z")
        );
        assert_eq!(
            canonical_date_iso("2026-12-18T10:00+07:00").as_deref(),
            Some("2026-12-18T03:00:00.000Z")
        );
        assert_eq!(
            canonical_date_iso("2026-12-18T10:00:00.5Z").as_deref(),
            Some("2026-12-18T10:00:00.500Z")
        );
        assert_eq!(
            canonical_date_iso("2024-02-29T23:30:00-01:30").as_deref(),
            Some("2024-03-01T01:00:00.000Z")
        );
        for bad in [
            "2026-02-30",           // rollover JS
            "2026-13-01",           // invalid JS (500)
            "2026-12-18T10:00",     // tanpa zona = lokal Node
            "2026-12-18T24:00:00Z", // rollover JS
            "12/18/2026",
            "2026-12-18T10:00+0700",
            "2026-12-18T10:00:00.1234Z",
            "9999-12-31T23:00:00-02:00", // tahun hasil > 9999
            "bukan-tanggal",
        ] {
            assert_eq!(canonical_date_iso(bad), None, "{bad}");
        }
    }

    #[test]
    fn redaksi_dan_spread_persis_js() {
        let rows = vec![
            r#"{"id":"a","request":{"messages":["rahasia"]},"tokens":{"prompt_tokens":3},"response":null,"b":1,"2":2}"#
                .to_string(),
            "bukan-json".to_string(),
            r#"["x","y"]"#.to_string(),
            r#""ab""#.to_string(),
            "42".to_string(),
            "null".to_string(),
            r#"{"__proto__":{"x":1},"providerRequest":"isi"}"#.to_string(),
        ];
        let v = details_response(&rows, 7, 1, 20).unwrap();
        assert_eq!(
            v.to_string(),
            r#"{"details":[{"2":2,"id":"a","request":{"redacted":true},"tokens":{"prompt_tokens":3},"response":{"redacted":true},"b":1},{},{"0":"x","1":"y"},{"0":"a","1":"b"},{},{},{"__proto__":{"x":1},"providerRequest":{"redacted":true}}],"pagination":{"page":1,"pageSize":20,"totalItems":7,"totalPages":1,"hasNext":false,"hasPrev":false}}"#
        );
        // Kunci payload absen tidak ditambah.
        let v = details_response(&[r#"{"id":"a"}"#.to_string()], 1, 2, 1).unwrap();
        assert_eq!(
            v.to_string(),
            r#"{"details":[{"id":"a"}],"pagination":{"page":2,"pageSize":1,"totalItems":1,"totalPages":1,"hasNext":false,"hasPrev":true}}"#
        );
        // Bentuk aneh = fallback, termasuk di subtree payload.
        for bad in [
            r#"{"request":{"n":1e999}}"#,
            r#"{"n":9007199254740993}"#,
            r#"{"n":-0.0}"#,
            r#"{"error":"\ud800"}"#,
            "\"😀\"",
        ] {
            assert_eq!(
                details_response(&[bad.to_string()], 1, 1, 20),
                None,
                "{bad}"
            );
        }
    }
}
