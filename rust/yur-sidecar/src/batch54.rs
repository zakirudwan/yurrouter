//! Batch API #54: GET /api/usage/export +
//! GET /api/auth/saml/metadata +
//! GET /api/providers/web-login + GET /api/yur/fx-rate
//! read-only (docs/rust-batch54-usage-export-auth-web-login-spec.md).
//! Cermin persis:
//! - `src/app/api/usage/export/route.js` +
//!   `src/lib/yur/logExport.js` + `src/lib/yur/trafficInspector.js`
//!   (gate `authorizeTrafficInspector`, sesi penuh MFA-aware);
//! - `src/app/api/auth/saml/metadata/route.js` +
//!   `src/lib/auth/saml.js` (hanya 404 `saml_not_configured`);
//! - `src/app/api/providers/web-login/route.js` (daftar provider +
//!   profil browser) + `open-sse/utils/writableDataDir.js` +
//!   `open-sse/services/webLogin.js` (`listWebLoginProfiles`) +
//!   `open-sse/services/webLoginConfig.js`;
//! - `src/app/api/yur/fx-rate/route.js` GET +
//!   `src/lib/yur/fxRate.js` (`getFxRate` jalur pasti-tanpa-jaringan
//!   saja; fetch live/tulis cache milik Node).
//!
//! Hanya GET read-only. Nilai yang tidak bisa dicerminkan persis
//! (BLOB, integer di luar safe JS, REAL non-finite, JSON yang mungkin
//! sah di JS tapi tidak di serde, angka dengan format JSON.stringify
//! berbeda, teks non-UTF8, direktori yang harus dibuat) -> None =
//! fallback Node utuh. Tidak ada secret yang pernah dikembalikan:
//! usage hanya `apiKeyMasked`, routing hanya `apiKeyHash`,
//! request-details payload selalu `{redacted:true}`, SAML 404 hanya
//! XML tetap, web-login hanya nama provider/profil, fx-rate hanya kurs.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};
use yur_db::YurDb;

use crate::api::{civil_from_days, js_ordered_mut, js_truthy, merge_settings, saml_configured};
use crate::pricing::parse_js_json;
use crate::request_details::{canonical_date_iso, redacted_detail};
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};
use crate::usage::js_number;
use crate::usage_stats::mask_api_key;

/// `LOG_EXPORT_MAX_ROWS` logExport.js.
pub const LOG_EXPORT_MAX_ROWS: i64 = 10_000;
/// `LOG_EXPORT_PAGE_SIZE` logExport.js.
pub const LOG_EXPORT_PAGE_SIZE: i64 = 500;

/// Kolom export sumber `usage` (urutan persis
/// `LOG_EXPORT_COLUMNS.usage`).
pub const USAGE_COLUMNS: [&str; 10] = [
    "timestamp",
    "provider",
    "model",
    "connectionId",
    "apiKeyMasked",
    "endpoint",
    "status",
    "promptTokens",
    "completionTokens",
    "cost",
];

/// Kolom export sumber `routing`.
pub const ROUTING_COLUMNS: [&str; 20] = [
    "id",
    "createdAt",
    "mode",
    "sessionId",
    "apiKeyHash",
    "promptChars",
    "score",
    "tier",
    "strategy",
    "chosenModel",
    "actualModel",
    "outcome",
    "latencyMs",
    "costMicroUsd",
    "shadowDiffers",
    "reasons",
    "steps",
    "candidates",
    "escalations",
    "judge",
];

/// Kolom export sumber `request-details`.
pub const REQUEST_DETAILS_COLUMNS: [&str; 13] = [
    "id",
    "timestamp",
    "provider",
    "model",
    "connectionId",
    "status",
    "promptTokens",
    "completionTokens",
    "latency",
    "request",
    "providerRequest",
    "providerResponse",
    "response",
];

/// `Object.keys(WEB_LOGIN_CONFIGS)` webLoginConfig.js (urutan persis).
pub const WEB_LOGIN_PROVIDERS: [&str; 6] = [
    "grok-web",
    "chatgpt-web",
    "gemini-web",
    "muse-web",
    "deepseek-web",
    "uc-web",
];

/// Body 404 SAML metadata saat SAML belum dikonfigurasi.
pub const SAML_NOT_CONFIGURED_BODY: &str =
    "<?xml version=\"1.0\"?><Error>saml_not_configured</Error>";

const MAX_FILTER_UTF16: usize = 4000;
const MAX_TOTAL_DATA_BYTES: usize = 4 * 1024 * 1024;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

// ─── Export: parsing query ────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportSource {
    Usage,
    Routing,
    RequestDetails,
}

impl ExportSource {
    pub fn name(self) -> &'static str {
        match self {
            ExportSource::Usage => "usage",
            ExportSource::Routing => "routing",
            ExportSource::RequestDetails => "request-details",
        }
    }

    fn columns(self) -> &'static [&'static str] {
        match self {
            ExportSource::Usage => &USAGE_COLUMNS,
            ExportSource::Routing => &ROUTING_COLUMNS,
            ExportSource::RequestDetails => &REQUEST_DETAILS_COLUMNS,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Csv,
    Json,
}

impl ExportFormat {
    pub fn name(self) -> &'static str {
        match self {
            ExportFormat::Csv => "csv",
            ExportFormat::Json => "json",
        }
    }
}

/// Query mentah (nilai pertama menang; diisi main.rs
/// `query_param`).
#[derive(Default)]
pub struct RawExportQuery {
    pub source: Option<String>,
    pub format: Option<String>,
    pub limit: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub connection_id: Option<String>,
    pub status: Option<String>,
    pub mode: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

impl RawExportQuery {
    pub fn from_query(query: Option<&str>) -> Self {
        Self {
            source: crate::query_param(query, "source"),
            format: crate::query_param(query, "format"),
            limit: crate::query_param(query, "limit"),
            provider: crate::query_param(query, "provider"),
            model: crate::query_param(query, "model"),
            connection_id: crate::query_param(query, "connectionId"),
            status: crate::query_param(query, "status"),
            mode: crate::query_param(query, "mode"),
            start_date: crate::query_param(query, "startDate"),
            end_date: crate::query_param(query, "endDate"),
        }
    }
}

/// Parameter export tervalidasi. `start_raw`/`end_raw` teks mentah
/// (dipakai sumber routing sebagai `since`/`until`), `start_iso`/
/// `end_iso` hasil `toISOString()` (usage + request-details).
pub struct ExportParams {
    pub source: ExportSource,
    pub format: ExportFormat,
    pub limit: i64,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub connection_id: Option<String>,
    pub status: Option<String>,
    pub mode: Option<String>,
    pub start_raw: Option<String>,
    pub end_raw: Option<String>,
    pub start_iso: Option<String>,
    pub end_iso: Option<String>,
}

pub enum ExportRequest {
    Run(Box<ExportParams>),
    /// 400 {error: msg} persis route JS.
    BadRequest(String),
    /// Di luar subset: Node yang menjawab.
    Fallback,
}

fn contains_replacement(s: &str) -> bool {
    s.contains('\u{fffd}')
}

/// Validasi query persis `parseExportParams` logExport.js:
/// source -> format -> limit -> filter teks -> tanggal.
pub fn parse_export_params(raw: &RawExportQuery) -> ExportRequest {
    // U+FFFD bisa hasil percent-decode byte tak valid: pengelompokan
    // lossy Rust vs WHATWG URLSearchParams bisa beda -> fallback.
    for value in [
        &raw.source,
        &raw.format,
        &raw.limit,
        &raw.provider,
        &raw.model,
        &raw.connection_id,
        &raw.status,
        &raw.mode,
        &raw.start_date,
        &raw.end_date,
    ] {
        if value.as_deref().is_some_and(contains_replacement) {
            return ExportRequest::Fallback;
        }
    }
    let source = match raw.source.as_deref() {
        Some("usage") => ExportSource::Usage,
        Some("routing") => ExportSource::Routing,
        Some("request-details") => ExportSource::RequestDetails,
        Some("") | None => ExportSource::Usage,
        Some(_) => {
            return ExportRequest::BadRequest(
                "source tidak dikenal (usage|routing|request-details)".to_string(),
            )
        }
    };
    let format = match raw.format.as_deref() {
        Some("csv") => ExportFormat::Csv,
        Some("json") => ExportFormat::Json,
        Some("") | None => ExportFormat::Csv,
        Some(_) => return ExportRequest::BadRequest("format tidak dikenal (csv|json)".to_string()),
    };
    let limit = match raw.limit.as_deref() {
        Some(s) if !s.is_empty() => {
            let Some(n) = crate::pxpipe::js_number(s) else {
                return ExportRequest::Fallback;
            };
            if !n.is_finite() || n.fract() != 0.0 || n < 1.0 {
                return ExportRequest::BadRequest(format!(
                    "limit harus bilangan bulat >= 1 (maks {LOG_EXPORT_MAX_ROWS})"
                ));
            }
            if n > LOG_EXPORT_MAX_ROWS as f64 {
                LOG_EXPORT_MAX_ROWS
            } else {
                n as i64
            }
        }
        _ => LOG_EXPORT_MAX_ROWS,
    };
    let text_filter = |v: &Option<String>| -> Option<Option<String>> {
        match v {
            Some(s) if !s.is_empty() => {
                if s.encode_utf16().count() > MAX_FILTER_UTF16 {
                    None
                } else {
                    Some(Some(s.clone()))
                }
            }
            _ => Some(None),
        }
    };
    let (Some(provider), Some(model), Some(connection_id), Some(status), Some(mode)) = (
        text_filter(&raw.provider),
        text_filter(&raw.model),
        text_filter(&raw.connection_id),
        text_filter(&raw.status),
        text_filter(&raw.mode),
    ) else {
        return ExportRequest::Fallback;
    };
    let date = |v: &Option<String>| -> Option<(Option<String>, Option<String>)> {
        match v {
            Some(s) if !s.is_empty() => {
                let iso = canonical_date_iso(s)?;
                Some((Some(s.clone()), Some(iso)))
            }
            _ => Some((None, None)),
        }
    };
    let (Some((start_raw, start_iso)), Some((end_raw, end_iso))) =
        (date(&raw.start_date), date(&raw.end_date))
    else {
        return ExportRequest::Fallback;
    };
    ExportRequest::Run(Box::new(ExportParams {
        source,
        format,
        limit,
        provider,
        model,
        connection_id,
        status,
        mode,
        start_raw,
        end_raw,
        start_iso,
        end_iso,
    }))
}

// ─── Export: nilai sel, CSV, JSON ──────────────────────────────────────────

/// Angka SQLite/JSON -> bentuk JS Number yang aman.
/// Integer di luar safe JS -> None (fallback). REAL integral
/// dalam safe JS -> integer (JSON.stringify JS "1" bukan
/// "1.0"); REAL pecahan dipertahankan apa adanya dan
/// divalidasi lagi saat serialisasi.
pub(crate) fn normalize_number(n: &serde_json::Number) -> Option<Value> {
    if let Some(i) = n.as_i64() {
        return (i.unsigned_abs() <= MAX_SAFE_INTEGER).then(|| json!(i));
    }
    if let Some(u) = n.as_u64() {
        return (u <= MAX_SAFE_INTEGER).then(|| json!(u));
    }
    let f = n.as_f64()?;
    if !f.is_finite() {
        return None;
    }
    if f == 0.0 {
        return Some(json!(0));
    }
    if f.fract() == 0.0 && f.abs() <= MAX_SAFE_INTEGER as f64 {
        return Some(json!(f as i64));
    }
    Some(Value::Number(n.clone()))
}

/// `x ?? ""` untuk nilai scalar. Objek/array/boleh bukan
/// scalar -> None (fallback).
fn scalar_or_empty(v: Option<&Value>) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(Value::String(String::new())),
        Some(Value::String(s)) => Some(Value::String(s.clone())),
        Some(Value::Bool(b)) => Some(Value::Bool(*b)),
        Some(Value::Number(n)) => normalize_number(n),
        Some(_) => None,
    }
}

fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000d}'
            | ' '
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Nilai sel JS -> string CSV (`csvEscape` logExport.js):
/// formula injection prefix `'` lalu buang kutip RFC4180.
fn csv_escape(s: &str) -> String {
    let first_non_ws = s.chars().find(|c| !is_js_ws(*c));
    let formula = matches!(first_non_ws, Some('=' | '+' | '-' | '@' | '|' | '%'));
    let escaped = if formula {
        format!("'{s}")
    } else {
        s.to_string()
    };
    if escaped.contains(['"', ',', '\r', '\n']) {
        format!("\"{}\"", escaped.replace('"', "\"\""))
    } else {
        escaped
    }
}

/// Nilai sel (String/Number/Bool) -> teks `String(value)` JS
/// untuk CSV. Null/undefined -> "". Selain scalar -> None.
fn cell_to_csv_string(v: &Value) -> Option<String> {
    match v {
        Value::Null => Some(String::new()),
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else {
                n.as_f64().filter(|f| f.is_finite()).map(js_number)
            }
        }
        _ => None,
    }
}

fn to_csv_line(cells: &[Value]) -> Option<String> {
    let mut out: Vec<String> = Vec::with_capacity(cells.len());
    for cell in cells {
        out.push(csv_escape(&cell_to_csv_string(cell)?));
    }
    Some(out.join(","))
}

fn row_to_json(columns: &[&str], cells: &[Value]) -> Option<String> {
    if columns.len() != cells.len() {
        return None;
    }
    let mut obj = Map::new();
    for (col, cell) in columns.iter().zip(cells.iter()) {
        if !json_js_stringify_safe(cell) {
            return None;
        }
        obj.insert((*col).to_string(), cell.clone());
    }
    serde_json::to_string(&Value::Object(obj)).ok()
}

/// `jsonCell(value)` logExport.js: null/undefined -> "",
/// string apa adanya, selain itu JSON.stringify.
fn json_cell(v: Option<&Value>) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(Value::String(String::new())),
        Some(Value::String(s)) => Some(Value::String(s.clone())),
        Some(other) => {
            let mut value = other.clone();
            js_ordered_mut(&mut value);
            if !json_js_stringify_safe(&value) {
                return None;
            }
            Some(Value::String(serde_json::to_string(&value).ok()?))
        }
    }
}

/// `tokenCount(tokens, ...keys)` logExport.js untuk objek token.
fn token_from_map(tokens: &Map<String, Value>, keys: &[&str]) -> Option<Value> {
    for key in keys {
        match tokens.get(*key) {
            None | Some(Value::Null) => continue,
            Some(v) => {
                return match v {
                    Value::String(s) => Some(Value::String(s.clone())),
                    Value::Bool(b) => Some(Value::Bool(*b)),
                    Value::Number(n) => normalize_number(n),
                    // Nilai objek/array: String(object) di CSV tidak
                    // dicerminkan -> fallback Node.
                    _ => None,
                };
            }
        }
    }
    Some(Value::String(String::new()))
}

/// Pasangan sel promptTokens/completionTokens.
fn token_cells(tokens: Option<&Value>) -> Option<(Value, Value)> {
    let empty = || (Value::String(String::new()), Value::String(String::new()));
    match tokens {
        Some(Value::Object(map)) => {
            let prompt = token_from_map(map, &["prompt_tokens", "input_tokens"])?;
            let completion = token_from_map(map, &["completion_tokens", "output_tokens"])?;
            Some((prompt, completion))
        }
        // null/undefined/string/angka/bool/array: JS `tokens || {}`
        // lalu `typeof tokens !== "object"` untuk non-objek; array
        // tidak punya properti prompt_tokens -> "".
        _ => Some(empty()),
    }
}

// ─── Export: pemetaan baris per sumber ────────────────────────────────────

/// parseJson kolom JSON (fallback `[]`/`null`), cermin
/// routing_decisions::parse_col.
pub(crate) fn parse_col(v: Option<&Value>, fallback: Value) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(fallback),
        Some(Value::String(s)) => match parse_stored_json(s) {
            Err(()) => None,
            Ok(None) => Some(fallback),
            Ok(Some(mut parsed)) => {
                if !json_js_stringify_safe(&parsed) {
                    return None;
                }
                js_ordered_mut(&mut parsed);
                Some(parsed)
            }
        },
        Some(other) => {
            let mut parsed = other.clone();
            if !json_js_stringify_safe(&parsed) {
                return None;
            }
            js_ordered_mut(&mut parsed);
            Some(parsed)
        }
    }
}

/// Baris usageHistory mentah -> bentuk hasil getUsageHistory JS
/// (tanpa `requestId`/`attemptSeq` yang tidak diekspor; `apiKey`
/// langsung dimask, raw tidak pernah disimpan).
fn map_usage_row(row: &Value) -> Option<Value> {
    let obj = row.as_object()?;
    let mut out = Map::new();
    for key in ["timestamp", "provider", "model", "connectionId"] {
        out.insert(key.to_string(), scalar_or_empty(obj.get(key))?);
    }
    let masked = match obj.get("apiKey") {
        Some(Value::String(s)) => match mask_api_key(Some(s))? {
            Some(m) => Value::String(m),
            None => Value::String(String::new()),
        },
        // null/undefined/bukan string: maskApiKey JS -> null.
        _ => Value::String(String::new()),
    };
    out.insert("apiKeyMasked".to_string(), masked);
    out.insert(
        "endpoint".to_string(),
        scalar_or_empty(obj.get("endpoint"))?,
    );
    out.insert("status".to_string(), scalar_or_empty(obj.get("status"))?);
    let tokens = match obj.get("tokens") {
        None | Some(Value::Null) => Value::Object(Map::new()),
        Some(Value::String(s)) => match parse_js_json(s)? {
            Some(Value::Object(map)) => Value::Object(map),
            // JSON.parse gagal -> parseJson fallback {}; hasil
            // non-objek -> tokenCount "". Keduanya sel kosong.
            _ => Value::Object(Map::new()),
        },
        // Non-string: parseJson mengembalikan nilai apa adanya;
        // tokenCount hanya menerima object, sisanya "".
        _ => Value::Object(Map::new()),
    };
    out.insert("tokens".to_string(), tokens);
    out.insert("cost".to_string(), scalar_or_empty(obj.get("cost"))?);
    Some(Value::Object(out))
}

/// Baris yurRoutingLog mentah -> bentuk hasil
/// listRoutingDecisions JS (parseJson kolom JSON).
fn map_routing_row(row: &Value) -> Option<Value> {
    let obj = row.as_object()?;
    let mut out = Map::new();
    for key in [
        "id",
        "createdAt",
        "mode",
        "sessionId",
        "apiKeyHash",
        "promptChars",
        "score",
        "tier",
        "strategy",
        "chosenModel",
        "actualModel",
        "outcome",
        "latencyMs",
        "costMicroUsd",
    ] {
        out.insert(key.to_string(), scalar_or_empty(obj.get(key))?);
    }
    out.insert(
        "shadowDiffers".to_string(),
        if js_truthy(obj.get("shadowDiffers")) {
            json!(1)
        } else {
            json!(0)
        },
    );
    for (key, fallback) in [
        ("reasons", json!([])),
        ("steps", json!([])),
        ("candidates", json!([])),
        ("escalations", json!([])),
        ("judge", Value::Null),
    ] {
        out.insert(key.to_string(), parse_col(obj.get(key), fallback)?);
    }
    Some(Value::Object(out))
}

fn value_or_empty(row: &Map<String, Value>, key: &str) -> Option<Value> {
    scalar_or_empty(row.get(key))
}

/// `exportRowToValues(source, row)` logExport.js.
fn export_row_values(source: ExportSource, row: &Value) -> Option<Vec<Value>> {
    let obj = row.as_object()?;
    match source {
        ExportSource::Usage => {
            let (prompt, completion) = token_cells(obj.get("tokens"))?;
            Some(vec![
                value_or_empty(obj, "timestamp")?,
                value_or_empty(obj, "provider")?,
                value_or_empty(obj, "model")?,
                value_or_empty(obj, "connectionId")?,
                value_or_empty(obj, "apiKeyMasked")?,
                value_or_empty(obj, "endpoint")?,
                value_or_empty(obj, "status")?,
                prompt,
                completion,
                value_or_empty(obj, "cost")?,
            ])
        }
        ExportSource::Routing => {
            let mut cells = Vec::with_capacity(ROUTING_COLUMNS.len());
            for key in [
                "id",
                "createdAt",
                "mode",
                "sessionId",
                "apiKeyHash",
                "promptChars",
                "score",
                "tier",
                "strategy",
                "chosenModel",
                "actualModel",
                "outcome",
                "latencyMs",
                "costMicroUsd",
            ] {
                cells.push(value_or_empty(obj, key)?);
            }
            // shadowDiffers ? 1 : 0 (baris hasil map_routing_row
            // sudah berupa angka 1/0; tetap diterapkan ulang seperti
            // exportRowToValues JS).
            cells.push(if js_truthy(obj.get("shadowDiffers")) {
                json!(1)
            } else {
                json!(0)
            });
            for key in ["reasons", "steps", "candidates", "escalations", "judge"] {
                let parsed = obj.get(key).unwrap_or(&Value::Null);
                match parsed {
                    Value::Null => cells.push(Value::String(String::new())),
                    Value::String(s) => cells.push(Value::String(s.clone())),
                    other => {
                        let mut v = other.clone();
                        js_ordered_mut(&mut v);
                        if !json_js_stringify_safe(&v) {
                            return None;
                        }
                        cells.push(Value::String(serde_json::to_string(&v).ok()?));
                    }
                }
            }
            Some(cells)
        }
        ExportSource::RequestDetails => {
            // `redacted_detail` sudah mengganti payload request/
            // providerRequest/providerResponse/response menjadi
            // {redacted:true}; semua baris dari fetch_page sudah
            // teredaksi. jsonCell tetap mengembalikan string.
            let (prompt, completion) = token_cells(obj.get("tokens"))?;
            let latency = json_cell(obj.get("latency"))?;
            let payload_cell = |key: &str| -> Option<Value> {
                if obj.contains_key(key) {
                    json_cell(obj.get(key))
                } else {
                    Some(Value::String(String::new()))
                }
            };
            Some(vec![
                value_or_empty(obj, "id")?,
                value_or_empty(obj, "timestamp")?,
                value_or_empty(obj, "provider")?,
                value_or_empty(obj, "model")?,
                value_or_empty(obj, "connectionId")?,
                value_or_empty(obj, "status")?,
                prompt,
                completion,
                latency,
                payload_cell("request")?,
                payload_cell("providerRequest")?,
                payload_cell("providerResponse")?,
                payload_cell("response")?,
            ])
        }
    }
}

// ─── Export: fetch halaman + body streaming ───────────────────────────────

fn fetch_page(
    db: &YurDb,
    params: &ExportParams,
    page_size: i64,
    offset: i64,
) -> Option<Vec<Value>> {
    let provider = params.provider.as_deref().map(crate::strip_nul);
    let model = params.model.as_deref().map(crate::strip_nul);
    let connection_id = params.connection_id.as_deref().map(crate::strip_nul);
    let status = params.status.as_deref().map(crate::strip_nul);
    let mode = params.mode.as_deref().map(crate::strip_nul);
    match params.source {
        ExportSource::Usage => {
            let rows = db
                .usage_history_export_page(
                    provider.as_deref(),
                    model.as_deref(),
                    connection_id.as_deref(),
                    status.as_deref(),
                    params.start_iso.as_deref(),
                    params.end_iso.as_deref(),
                    page_size,
                    offset,
                )
                .ok()??;
            rows.iter().map(map_usage_row).collect()
        }
        ExportSource::Routing => {
            let since = params.start_raw.as_deref().map(crate::strip_nul);
            let until = params.end_raw.as_deref().map(crate::strip_nul);
            let rows = db
                .routing_log_export_page(
                    mode.as_deref(),
                    since.as_deref(),
                    until.as_deref(),
                    provider.as_deref(),
                    model.as_deref(),
                    status.as_deref(),
                    page_size,
                    offset,
                )
                .ok()??;
            rows.iter().map(map_routing_row).collect()
        }
        ExportSource::RequestDetails => {
            let page = offset / page_size + 1;
            let db_offset = (page - 1) * page_size;
            let (_, raws) = db
                .request_details_page(
                    provider.as_deref(),
                    model.as_deref(),
                    connection_id.as_deref(),
                    status.as_deref(),
                    params.start_iso.as_deref(),
                    params.end_iso.as_deref(),
                    page_size,
                    db_offset,
                )
                .ok()??;
            let mut total_bytes = 0usize;
            let mut out = Vec::with_capacity(raws.len());
            for raw in raws {
                total_bytes = total_bytes.saturating_add(raw.len());
                if total_bytes > MAX_TOTAL_DATA_BYTES {
                    return None;
                }
                out.push(redacted_detail(&raw)?);
            }
            Some(out)
        }
    }
}

pub struct ExportResponse {
    pub body: String,
    pub content_type: &'static str,
    pub content_disposition: String,
    pub export_limit: i64,
}

/// `exportFilename(source, format)` logExport.js.
pub fn export_filename(source: ExportSource, format: ExportFormat, now_ms: i64) -> String {
    let days = now_ms.div_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    format!(
        "yurrouter-logs-{}-{y:04}{m:02}{d:02}.{}",
        source.name(),
        format.name()
    )
}

/// Loop streaming `GET /api/usage/export` route.js.
/// None = fallback Node utuh.
pub fn run_export(db: &YurDb, params: &ExportParams, now_ms: i64) -> Option<ExportResponse> {
    let source = params.source;
    let format = params.format;
    let limit = params.limit;
    let columns = source.columns();
    let mut exported: i64 = 0;
    let mut offset: i64 = 0;
    let mut started = false;
    let mut body = String::new();
    loop {
        if exported >= limit {
            if format == ExportFormat::Json {
                body.push(']');
            }
            break;
        }
        let page_size = (limit - exported).min(LOG_EXPORT_PAGE_SIZE);
        let rows = fetch_page(db, params, page_size, offset)?;
        offset += rows.len() as i64;
        if !started {
            started = true;
            if format == ExportFormat::Csv {
                let header: Vec<Value> = columns
                    .iter()
                    .map(|c| Value::String((*c).to_string()))
                    .collect();
                body.push_str(&to_csv_line(&header)?);
                body.push_str("\r\n");
            } else {
                body.push('[');
            }
        } else if format == ExportFormat::Json && !rows.is_empty() {
            body.push(',');
        }
        let mut chunks: Vec<String> = Vec::with_capacity(rows.len());
        for row in &rows {
            let cells = export_row_values(source, row)?;
            let chunk = match format {
                ExportFormat::Csv => format!("{}\r\n", to_csv_line(&cells)?),
                ExportFormat::Json => row_to_json(columns, &cells)?,
            };
            chunks.push(chunk);
            exported += 1;
            if exported >= limit {
                break;
            }
        }
        if !chunks.is_empty() {
            body.push_str(&chunks.join(if format == ExportFormat::Json {
                ","
            } else {
                ""
            }));
        }
        if (rows.len() as i64) < page_size || exported >= limit {
            if format == ExportFormat::Json {
                body.push(']');
            }
            break;
        }
    }
    Some(ExportResponse {
        body,
        content_type: match format {
            ExportFormat::Csv => "text/csv; charset=utf-8",
            ExportFormat::Json => "application/json; charset=utf-8",
        },
        content_disposition: format!(
            "attachment; filename=\"{}\"",
            export_filename(source, format, now_ms)
        ),
        export_limit: limit,
    })
}

// ─── SAML metadata ────────────────────────────────────────────────────────

/// Status metadata SAML: `Some(true)` = SAML belum dikonfigurasi
/// -> 404 XML tetap; `Some(false)` = dikonfigurasi (generate
/// metadata tetap Node); `None` = fallback Node.
pub fn saml_not_configured(raw_settings: &Value, headroom_url: &str) -> Option<bool> {
    if !raw_settings.is_object() {
        return None;
    }
    let merged = merge_settings(raw_settings, headroom_url);
    Some(!saml_configured(&merged))
}

// ─── Web login: daftar provider + profil ──────────────────────────────────

/// `path.posix.join` Node.
pub fn posix_join(parts: &[&str]) -> String {
    let filtered: Vec<&str> = parts.iter().copied().filter(|p| !p.is_empty()).collect();
    if filtered.is_empty() {
        return ".".to_string();
    }
    let joined = filtered.join("/");
    let is_abs = joined.starts_with('/');
    let trailing_slash = joined.ends_with('/');
    let mut out: Vec<&str> = Vec::new();
    for seg in joined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if let Some(last) = out.last() {
                    if *last != ".." {
                        out.pop();
                    } else if !is_abs {
                        out.push("..");
                    }
                } else if !is_abs {
                    out.push("..");
                }
            }
            s => out.push(s),
        }
    }
    let mut res = String::new();
    if is_abs {
        res.push('/');
    }
    res.push_str(&out.join("/"));
    if res.is_empty() {
        res.push('.');
    }
    if trailing_slash && !res.ends_with('/') {
        res.push('/');
    }
    res
}

fn os_homedir() -> Option<String> {
    if let Some(v) = std::env::var_os("HOME") {
        return v.into_string().ok();
    }
    // HOME unset: baca /etc/passwd berdasarkan uid.
    let uid = process_ids()?.0;
    let content = fs::read_to_string("/etc/passwd").ok()?;
    for line in content.lines() {
        let mut fields = line.split(':');
        let _name = fields.next()?;
        let _passwd = fields.next()?;
        let id = fields.next()?;
        let _gid = fields.next()?;
        let _gecos = fields.next()?;
        let home = fields.next()?;
        if id == uid.to_string() {
            return Some(home.to_string());
        }
    }
    None
}

/// `os.tmpdir()` Node di POSIX: env TMPDIR/TMP/TEMP pertama
/// yang tidak kosong (atau "/tmp"), satu slash akhir dibuang
/// bila panjang > 1.
pub fn os_tmpdir_from(tmpdir: Option<&str>, tmp: Option<&str>, temp: Option<&str>) -> String {
    let chosen = [tmpdir, tmp, temp]
        .into_iter()
        .flatten()
        .find(|v| !v.is_empty())
        .unwrap_or("/tmp");
    let mut s = chosen.to_string();
    if s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s
}

fn os_tmpdir() -> Option<String> {
    let read = |k: &str| -> Option<Option<String>> {
        match std::env::var_os(k) {
            None => Some(None),
            Some(v) => v.into_string().ok().map(Some),
        }
    };
    let tmpdir = read("TMPDIR")?;
    let tmp = read("TMP")?;
    let temp = read("TEMP")?;
    Some(os_tmpdir_from(
        tmpdir.as_deref(),
        tmp.as_deref(),
        temp.as_deref(),
    ))
}

/// (real uid, real gid, groups) dari /proc/self/status.
/// None bila tidak bisa dibaca/di-parse.
fn process_ids() -> Option<(u32, u32, Vec<u32>)> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    let mut uid = None;
    let mut gid = None;
    let mut groups: Vec<u32> = Vec::new();
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("Uid:") {
            uid = rest.split_whitespace().next()?.parse::<u32>().ok();
        } else if let Some(rest) = line.strip_prefix("Gid:") {
            gid = rest.split_whitespace().next()?.parse::<u32>().ok();
        } else if let Some(rest) = line.strip_prefix("Groups:") {
            groups = rest
                .split_whitespace()
                .filter_map(|s| s.parse::<u32>().ok())
                .collect();
        }
    }
    Some((uid?, gid?, groups))
}

/// Cek `fs.accessSync(dir, W_OK)` tanpa syscall access(2):
/// direktori harus ada (metadata, mengikuti symlink), lalu
/// izin akses dicek dari mode + uid/gid/groups proses. Root
/// selalu boleh. None = identitas proses tidak bisa ditentukan
/// (fallback Node).
#[cfg(unix)]
fn dir_writable(dir: &Path) -> Option<bool> {
    use std::os::unix::fs::MetadataExt;
    let Ok(meta) = fs::metadata(dir) else {
        return Some(false);
    };
    if !meta.is_dir() {
        return Some(false);
    }
    let (uid, gid, groups) = process_ids()?;
    if uid == 0 {
        return Some(true);
    }
    let mode = meta.mode();
    if meta.uid() == uid {
        return Some(mode & 0o200 != 0);
    }
    if meta.gid() == gid || groups.contains(&meta.gid()) {
        return Some(mode & 0o020 != 0);
    }
    Some(mode & 0o002 != 0)
}

#[cfg(not(unix))]
fn dir_writable(dir: &Path) -> Option<bool> {
    let meta = fs::metadata(dir).ok()?;
    Some(meta.is_dir() && !meta.permissions().readonly())
}

/// Apakah path ada (termasuk dangling symlink) — pembedanya
/// "hilang, JS akan mkdir" (fallback) vs "ada, JS lanjut
/// kandidat berikutnya".
fn path_exists_lstat(path: &Path) -> Result<bool, ()> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(()),
    }
}

/// `getWritableDataDir()` tanpa menulis/membuat direktori:
/// kandidat DATA_DIR, ~/.yurrouter, <tmpdir>/yurrouter.
/// Kandidat pertama yang belum ada -> Node (JS mkdirSync
/// menulis) = None. Kandidat ada tapi bukan direktori/tidak
/// writable -> lanjut kandidat berikutnya, setelah habis
/// pakai process.cwd() persis JS.
pub fn resolve_writable_data_dir() -> Option<String> {
    let data_dir = match std::env::var_os("DATA_DIR") {
        None => None,
        Some(v) => Some(v.into_string().ok()?),
    };
    let home = os_homedir()?;
    let tmpdir = os_tmpdir()?;
    let candidates: Vec<String> = [
        data_dir.clone().unwrap_or_default(),
        posix_join(&[&home, ".yurrouter"]),
        posix_join(&[&tmpdir, "yurrouter"]),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    for base in &candidates {
        match path_exists_lstat(Path::new(base)) {
            Err(()) => return None,
            Ok(false) => return None, // JS akan mkdir -> tulis, Node
            Ok(true) => match dir_writable(Path::new(base)) {
                Some(true) => return Some(base.clone()),
                Some(false) => continue,
                None => return None,
            },
        }
    }
    let cwd = std::env::current_dir().ok()?;
    cwd.to_str().map(str::to_string)
}

/// Urutan `.sort()` JS = perbandingan unit kode UTF-16.
fn js_sort(items: &mut [String]) {
    items.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}

/// `listWebLoginProfiles()` webLogin.js: subdirektori di
/// `<writableDataDir>/browser-profiles` selain "web-login",
/// diurutkan `.sort()` JS. Direktori root tidak ada / tidak bisa
/// dibaca -> [] (catch JS). Nama non-UTF8 atau error baca
/// entri -> None (fallback Node).
pub fn list_web_login_profiles(root: &Path) -> Option<Vec<String>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => return Some(Vec::new()),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.ok()?;
        let file_type = entry.file_type().ok()?;
        let name = entry.file_name().into_string().ok()?;
        if file_type.is_dir() && name != "web-login" {
            out.push(name);
        }
    }
    js_sort(&mut out);
    Some(out)
}

fn finalize(mut value: Value) -> Option<Value> {
    js_ordered_mut(&mut value);
    if json_js_stringify_safe(&value) {
        Some(value)
    } else {
        None
    }
}

/// Respons `GET /api/providers/web-login` tanpa `?provider`:
/// `{providers, profiles}` urutan kunci persis route JS.
pub fn web_login_list_response() -> Option<Value> {
    let data_dir = resolve_writable_data_dir()?;
    let root = posix_join(&[&data_dir, "browser-profiles"]);
    let profiles = list_web_login_profiles(Path::new(&root))?;
    let mut out = Map::new();
    out.insert(
        "providers".to_string(),
        Value::Array(
            WEB_LOGIN_PROVIDERS
                .iter()
                .map(|p| Value::String((*p).to_string()))
                .collect(),
        ),
    );
    out.insert(
        "profiles".to_string(),
        Value::Array(profiles.into_iter().map(Value::String).collect()),
    );
    finalize(Value::Object(out))
}

// ─── fx-rate ──────────────────────────────────────────────────────────────

/// Finalisasi respons fx-rate (urutan kunci JS +
/// JSON.stringify aman).
pub fn finalize_fx(rate: Value) -> Option<Value> {
    finalize(rate)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(pairs: &[(&str, Option<&str>)]) -> RawExportQuery {
        let mut r = RawExportQuery::default();
        for (k, v) in pairs {
            let v = v.map(str::to_string);
            match *k {
                "source" => r.source = v,
                "format" => r.format = v,
                "limit" => r.limit = v,
                "provider" => r.provider = v,
                "model" => r.model = v,
                "connectionId" => r.connection_id = v,
                "status" => r.status = v,
                "mode" => r.mode = v,
                "startDate" => r.start_date = v,
                "endDate" => r.end_date = v,
                _ => unreachable!(),
            }
        }
        r
    }

    fn params(r: &RawExportQuery) -> ExportParams {
        match parse_export_params(r) {
            ExportRequest::Run(p) => *p,
            _ => panic!("bukan Run"),
        }
    }

    #[test]
    fn parse_default_dan_validasi_urutan_js() {
        let p = params(&raw(&[]));
        assert_eq!(p.source, ExportSource::Usage);
        assert_eq!(p.format, ExportFormat::Csv);
        assert_eq!(p.limit, LOG_EXPORT_MAX_ROWS);

        assert!(matches!(
            parse_export_params(&raw(&[("source", Some("x"))])),
            ExportRequest::BadRequest(_)
        ));
        assert!(matches!(
            parse_export_params(&raw(&[("source", Some("usage")), ("format", Some("xml"))])),
            ExportRequest::BadRequest(_)
        ));
        // source kosong -> default usage; format kosong -> csv
        let p = params(&raw(&[("source", Some("")), ("format", Some(""))]));
        assert_eq!(p.source, ExportSource::Usage);
        assert_eq!(p.format, ExportFormat::Csv);
        // limit ""
        assert_eq!(params(&raw(&[("limit", Some(""))])).limit, 10_000);
        assert_eq!(params(&raw(&[("limit", Some("1e3"))])).limit, 1_000);
        assert_eq!(params(&raw(&[("limit", Some("99999"))])).limit, 10_000);
        assert_eq!(params(&raw(&[("limit", Some("0x10"))])).limit, 16);
        for bad in ["0", "-1", "1.5", "Infinity"] {
            assert!(matches!(
                parse_export_params(&raw(&[("limit", Some(bad))])),
                ExportRequest::BadRequest(_)
            ));
        }
        // "abc" -> Number NaN -> 400 di JS, subset fallback.
        assert!(matches!(
            parse_export_params(&raw(&[("limit", Some("abc"))])),
            ExportRequest::Fallback
        ));
    }

    #[test]
    fn parse_filter_dan_tanggal() {
        let p = params(&raw(&[
            ("provider", Some("openai")),
            ("model", Some("gpt-4o")),
            ("connectionId", Some("c1")),
            ("status", Some("success")),
            ("mode", Some("live")),
            ("startDate", Some("2026-12-18")),
            ("endDate", Some("2026-12-19T10:00+07:00")),
        ]));
        assert_eq!(p.provider.as_deref(), Some("openai"));
        assert_eq!(p.mode.as_deref(), Some("live"));
        assert_eq!(p.start_raw.as_deref(), Some("2026-12-18"));
        assert_eq!(p.start_iso.as_deref(), Some("2026-12-18T00:00:00.000Z"));
        assert_eq!(p.end_raw.as_deref(), Some("2026-12-19T10:00+07:00"));
        assert_eq!(p.end_iso.as_deref(), Some("2026-12-19T03:00:00.000Z"));
        // filter kosong = tidak ada filter
        let p = params(&raw(&[("provider", Some("")), ("mode", Some(""))]));
        assert!(p.provider.is_none());
        assert!(p.mode.is_none());
        // tanggal invalid/format longgar -> fallback Node
        for bad in ["bukan-tanggal", "2026-02-30", "12/18/2026"] {
            assert!(matches!(
                parse_export_params(&raw(&[("startDate", Some(bad))])),
                ExportRequest::Fallback
            ));
        }
        // U+FFFD di filter -> fallback
        assert!(matches!(
            parse_export_params(&raw(&[("provider", Some("a\u{fffd}b"))])),
            ExportRequest::Fallback
        ));
        // filter > 4000 unit UTF-16 -> fallback
        let long = "a".repeat(4001);
        assert!(matches!(
            parse_export_params(&raw(&[("provider", Some(&long))])),
            ExportRequest::Fallback
        ));
    }

    #[test]
    fn csv_escape_dan_formula_injection() {
        assert_eq!(csv_escape(""), "");
        assert_eq!(csv_escape("biasa"), "biasa");
        assert_eq!(csv_escape("=1+2"), "'=1+2");
        assert_eq!(csv_escape("  =1+2"), "'  =1+2");
        assert_eq!(csv_escape("+cmd"), "'+cmd");
        assert_eq!(csv_escape("-1"), "'-1");
        assert_eq!(csv_escape("@x"), "'@x");
        assert_eq!(csv_escape("|x"), "'|x");
        assert_eq!(csv_escape("%x"), "'%x");
        assert_eq!(csv_escape("a,b"), "\"a,b\"");
        assert_eq!(csv_escape("a\"b"), "\"a\"\"b\"");
        assert_eq!(csv_escape("a\nb"), "\"a\nb\"");
        assert_eq!(csv_escape("a\rb"), "\"a\rb\"");
        assert_eq!(csv_escape("=a,b"), "\"'=a,b\"");
    }

    #[test]
    fn sel_dan_json_cell() {
        assert_eq!(
            cell_to_csv_string(&json!(1e-6)).as_deref(),
            Some("0.000001")
        );
        assert_eq!(cell_to_csv_string(&json!(true)).as_deref(), Some("true"));
        assert_eq!(cell_to_csv_string(&json!(null)).as_deref(), Some(""));
        assert_eq!(cell_to_csv_string(&json!({"a": 1})), None);

        let tokens = json!({"prompt_tokens": 3, "input_tokens": 9, "completion_tokens": 5});
        let (p, c) = token_cells(Some(&tokens)).unwrap();
        assert_eq!(p, json!(3));
        assert_eq!(c, json!(5));
        let tokens = json!({"prompt_tokens": null, "input_tokens": 9, "output_tokens": 4});
        let (p, c) = token_cells(Some(&tokens)).unwrap();
        assert_eq!(p, json!(9));
        assert_eq!(c, json!(4));
        let (p, c) = token_cells(Some(&json!({}))).unwrap();
        assert_eq!(p, json!(""));
        assert_eq!(c, json!(""));
        let (p, c) = token_cells(Some(&json!("x"))).unwrap();
        assert_eq!(p, json!(""));
        assert_eq!(c, json!(""));
        // object di dalam token = fallback
        assert!(token_cells(Some(&json!({"prompt_tokens": {"a": 1}}))).is_none());

        assert_eq!(
            json_cell(Some(&json!({"a": 1}))).unwrap(),
            json!("{\"a\":1}")
        );
        assert_eq!(json_cell(Some(&json!(null))).unwrap(), json!(""));
        assert_eq!(json_cell(Some(&json!("abc"))).unwrap(), json!("abc"));
        assert_eq!(json_cell(Some(&json!(12))).unwrap(), json!("12"));
        assert!(json_cell(Some(&json!(1e-6))).is_none());
    }

    #[test]
    fn pemetaan_baris_usage_dan_routing() {
        let row = json!({
            "timestamp": "2026-12-26T00:00:00.000Z",
            "provider": "openai",
            "model": "gpt-4o",
            "connectionId": "c1",
            "apiKey": "sk-1234567890abcdef",
            "endpoint": "/v1/chat/completions",
            "cost": 0.5,
            "status": "success",
            "tokens": "{\"prompt_tokens\":10,\"completion_tokens\":20}",
            "requestId": "req1",
            "attemptSeq": 2,
        });
        let mapped = map_usage_row(&row).unwrap();
        let cells = export_row_values(ExportSource::Usage, &mapped).unwrap();
        assert_eq!(cells[4], json!("sk-12345***cdef"));
        assert_eq!(cells[7], json!(10));
        assert_eq!(cells[8], json!(20));
        assert_eq!(cells[9], json!(0.5));
        // API key mentah tidak pernah ada di baris terpetakan.
        assert!(!mapped.to_string().contains("sk-1234567890abcdef"));
        // Key non-kosong yang setelah trim kosong -> "***" (JS
        // maskApiKey), key kosong/null -> "".
        for raw_key in ["   ", "\u{00a0}"] {
            let mut row_spasi = row.clone();
            row_spasi["apiKey"] = json!(raw_key);
            let mapped = map_usage_row(&row_spasi).unwrap();
            assert_eq!(mapped["apiKeyMasked"], json!("***"));
        }
        let mut row_kosong = row.clone();
        row_kosong["apiKey"] = json!("");
        assert_eq!(
            map_usage_row(&row_kosong).unwrap()["apiKeyMasked"],
            json!("")
        );

        let routing = json!({
            "id": 7, "createdAt": "2026-12-26T00:00:00.000Z", "mode": "live",
            "sessionId": null, "apiKeyHash": "h1", "promptChars": 12,
            "score": 80, "tier": "t1", "strategy": "auto",
            "chosenModel": "openai/gpt-4o", "actualModel": "openai/gpt-4o",
            "outcome": "ok", "latencyMs": 123, "costMicroUsd": 1000,
            "shadowDiffers": 0,
            "reasons": "[\"r\"]", "steps": "[]", "candidates": "[]",
            "escalations": "[]", "judge": "{\"ok\":true}",
        });
        let mapped = map_routing_row(&routing).unwrap();
        let cells = export_row_values(ExportSource::Routing, &mapped).unwrap();
        assert_eq!(cells[3], json!(""));
        assert_eq!(cells[14], json!(0));
        assert_eq!(cells[15], json!("[\"r\"]"));
        assert_eq!(cells[19], json!("{\"ok\":true}"));
        // JSON parse rusak -> fallback JS [] / null
        let mut broken = routing.clone();
        broken["reasons"] = json!("rusak");
        broken["judge"] = json!("null");
        let mapped = map_routing_row(&broken).unwrap();
        let cells = export_row_values(ExportSource::Routing, &mapped).unwrap();
        assert_eq!(cells[15], json!("[]"));
        assert_eq!(cells[19], json!(""));
    }

    #[test]
    fn payload_request_details_diredaksi() {
        let row = redacted_detail(
            r#"{"id":"1","timestamp":"t","provider":"p","model":"m","connectionId":"c","status":"ok","tokens":{"prompt_tokens":2},"latency":15,"request":{"secret":"x"},"response":"abc"}"#,
        )
        .unwrap();
        let cells = export_row_values(ExportSource::RequestDetails, &row).unwrap();
        assert_eq!(cells[6], json!(2));
        assert_eq!(cells[8], json!("15"));
        assert_eq!(cells[9], json!("{\"redacted\":true}"));
        assert_eq!(cells[10], json!(""));
        assert_eq!(cells[11], json!(""));
        assert_eq!(cells[12], json!("{\"redacted\":true}"));
        let joined = cells
            .iter()
            .map(|v| v.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(!joined.contains("secret"));
    }

    #[test]
    fn filename_dan_pengurutan_js() {
        // 2026-12-26T00:00:00Z = 2026-12-26
        assert_eq!(
            export_filename(ExportSource::Usage, ExportFormat::Csv, 1_798_243_200_000),
            "yurrouter-logs-usage-20261226.csv"
        );
        let mut items = vec![
            "z".to_string(),
            "B".to_string(),
            "a".to_string(),
            "\u{10000}".to_string(),
            "\u{e000}".to_string(),
        ];
        js_sort(&mut items);
        assert_eq!(items, vec!["B", "a", "z", "\u{10000}", "\u{e000}"]);
    }

    #[test]
    fn posix_join_dan_tmpdir_persis_node() {
        assert_eq!(posix_join(&["", "x"]), "x");
        assert_eq!(posix_join(&["", ""]), ".");
        assert_eq!(posix_join(&["..", "x"]), "../x");
        assert_eq!(posix_join(&["/a//b/", "c"]), "/a/b/c");
        assert_eq!(posix_join(&["/", "..", "x"]), "/x");
        assert_eq!(posix_join(&["a//b/", "c/"]), "a/b/c/");
        assert_eq!(posix_join(&["/a/", ""]), "/a/");
        assert_eq!(posix_join(&["a/..", "/"]), "./");
        assert_eq!(posix_join(&["", "/"]), "/");
        assert_eq!(posix_join(&["a/", "./"]), "a/");
        assert_eq!(posix_join(&["/tmp", "yurrouter"]), "/tmp/yurrouter");

        assert_eq!(os_tmpdir_from(Some("/a//"), None, None), "/a/");
        assert_eq!(os_tmpdir_from(Some("/a///"), None, None), "/a//");
        assert_eq!(os_tmpdir_from(Some("///"), None, None), "//");
        assert_eq!(os_tmpdir_from(Some("a//"), None, None), "a/");
        assert_eq!(os_tmpdir_from(Some("//"), None, None), "/");
        assert_eq!(os_tmpdir_from(Some(""), None, None), "/tmp");
        assert_eq!(os_tmpdir_from(Some("/tmp/"), None, None), "/tmp");
        assert_eq!(os_tmpdir_from(Some(""), Some("/tmp/"), None), "/tmp");
        assert_eq!(os_tmpdir_from(Some(""), Some(""), Some("/var/")), "/var");
        assert_eq!(os_tmpdir_from(None, None, None), "/tmp");
    }

    #[test]
    fn daftar_profil_web_login() {
        let dir = std::env::temp_dir().join(format!("yur-b54-tests-{}", std::process::id()));
        let root = dir.join("browser-profiles");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(root.join("default")).unwrap();
        fs::create_dir_all(root.join("z")).unwrap();
        fs::create_dir_all(root.join("a")).unwrap();
        fs::create_dir_all(root.join("web-login")).unwrap();
        fs::write(root.join("file.txt"), "x").unwrap();
        // symlink ke direktori tidak diikuti (isDirectory() false)
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("z"), root.join("link")).unwrap();
        let list = list_web_login_profiles(&root).unwrap();
        assert_eq!(list, vec!["a", "default", "z"]);
        assert_eq!(
            list_web_login_profiles(&dir.join("missing")).unwrap(),
            Vec::<String>::new()
        );
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(
            WEB_LOGIN_PROVIDERS,
            [
                "grok-web",
                "chatgpt-web",
                "gemini-web",
                "muse-web",
                "deepseek-web",
                "uc-web"
            ]
        );
    }

    #[test]
    fn saml_not_configured_butuh_entry_point_dan_cert() {
        assert_eq!(
            saml_not_configured(&json!({}), "http://localhost:20129"),
            Some(true)
        );
        assert_eq!(
            saml_not_configured(
                &json!({"samlEntryPoint": "https://idp/sso", "samlCert": "CERT"}),
                "http://localhost:20129"
            ),
            Some(false)
        );
        assert_eq!(
            saml_not_configured(
                &json!({"samlEntryPoint": "https://idp/sso", "samlCert": ""}),
                "http://localhost:20129"
            ),
            Some(true)
        );
        assert_eq!(
            saml_not_configured(&json!([]), "http://localhost:20129"),
            None
        );
    }
}
