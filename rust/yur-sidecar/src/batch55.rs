//! Batch API #55: GET /api/yur/traffic +
//! GET /api/yur/traffic/[id] (Traffic Inspector) read-only
//! (docs/rust-batch55-traffic-inspector.md).
//!
//! Cermin persis:
//! - `src/app/api/yur/traffic/route.js` (list)
//! - `src/app/api/yur/traffic/[id]/route.js` (detail)
//! - `src/lib/yur/trafficInspector.js` (`parseTrafficParams`,
//!   `toTrafficRequest`, `toTrafficRouting`,
//!   `matchRoutingForRequest`, `parseTrafficId`)
//! - `src/lib/db/repos/usageRepo.js` (`maskApiKey`,
//!   `getUsageHistoryPage`, `getUsageHistoryById`)
//! - `src/lib/db/repos/yurRepo.js` (`listRoutingDecisions`,
//!   `getRoutingDecision`)
//! - `src/lib/db/repos/requestDetailsRepo.js`
//!   (`getRequestDetailById`)
//!
//! Hanya GET read-only, tanpa jaringan dan tanpa menulis file.
//! Nilai yang tidak bisa dicerminkan persis (BLOB, integer di luar
//! safe JS, REAL non-finite, JSON yang mungkin sah di JS tapi tidak
//! di serde, angka dengan format JSON.stringify berbeda, teks
//! non-UTF8, parameter di luar subset) -> fallback Node utuh.
//! `GET /api/yur/traffic/stream` (SSE) tetap Node, tidak pernah
//! ditangani modul ini.

use serde_json::{json, Map, Value};
use yur_db::{ByIdRow, YurDb};

use crate::api::{js_ordered_mut, js_truthy};
use crate::batch54::{normalize_number, parse_col};
use crate::request_details::{canonical_date_iso, redacted_detail};
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};
use crate::usage_stats::mask_api_key;

/// `TRAFFIC_DEFAULT_PAGE_SIZE` trafficInspector.js.
pub const TRAFFIC_DEFAULT_PAGE_SIZE: i64 = 20;
/// `TRAFFIC_MAX_PAGE_SIZE` trafficInspector.js.
pub const TRAFFIC_MAX_PAGE_SIZE: i64 = 100;
/// `TRAFFIC_ROUTING_MATCH_WINDOW_MS` trafficInspector.js.
pub const TRAFFIC_ROUTING_MATCH_WINDOW_MS: i64 = 120_000;
/// `ROUTING_FETCH_LIMIT` route list.
pub const ROUTING_FETCH_LIMIT: i64 = 100;

const MAX_PAGE: i64 = 1_000_000;
const MAX_FILTER_UTF16: usize = 4000;
const MAX_DATA_BYTES: usize = 1024 * 1024;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub const ID_FORMAT_ERROR: &str =
    "Format id tidak dikenal (usage-<n> | details-<id> | routing-<n>)";
pub const PAGE_ERROR: &str = "Page must be >= 1";
pub const PAGE_SIZE_ERROR: &str = "PageSize must be between 1 and 100";
pub const USAGE_ID_ERROR: &str = "id usage harus angka";
pub const USAGE_NOT_FOUND: &str = "request tidak ditemukan";
pub const DETAIL_NOT_FOUND: &str = "detail tidak ditemukan";
pub const ROUTING_NOT_FOUND: &str = "keputusan tidak ditemukan";
pub const LIST_ERROR: &str = "Failed to fetch traffic";
pub const DETAIL_ERROR: &str = "Failed to fetch traffic detail";

// ─── Query ─────────────────────────────────────────────────────────────────

/// Query mentah (nilai pertama menang; diisi main.rs
/// `query_param`).
#[derive(Default)]
pub struct RawTrafficQuery {
    pub page: Option<String>,
    pub page_size: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub connection_id: Option<String>,
    pub status: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

impl RawTrafficQuery {
    pub fn from_query(query: Option<&str>) -> Self {
        Self {
            page: crate::query_param(query, "page"),
            page_size: crate::query_param(query, "pageSize"),
            provider: crate::query_param(query, "provider"),
            model: crate::query_param(query, "model"),
            connection_id: crate::query_param(query, "connectionId"),
            status: crate::query_param(query, "status"),
            start_date: crate::query_param(query, "startDate"),
            end_date: crate::query_param(query, "endDate"),
        }
    }
}

/// Parameter list tervalidasi. Filter teks disimpan apa adanya
/// (untuk filter JS atas routing); pemanggil SQL melakukan
/// `strip_nul` saat mengikat ke SQLite. Tanggal sudah ISO kanonis
/// hasil `toISOString()` JS.
pub struct TrafficParams {
    pub page: i64,
    pub page_size: i64,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub connection_id: Option<String>,
    pub status: Option<String>,
    pub start_iso: Option<String>,
    pub end_iso: Option<String>,
}

pub enum ParamsOutcome {
    Params(Box<TrafficParams>),
    /// 400 {error: msg} persis route JS.
    BadRequest(String),
    /// Di luar subset: Node yang menjawab.
    Fallback,
}

enum ParseInt10 {
    Nan,
    Value(i64),
    Fallback,
}

/// `parseInt(raw, 10)` JS subset: whitespace awal JS, tanda, digit
/// prefix saja (basis 10, `0x10` -> 0 karena berhenti di `x`).
/// Digit signifikan > 15 -> Fallback (pembulatan f64 tidak
/// dikodifikasi).
fn parse_int10_js(raw: Option<&str>) -> ParseInt10 {
    let Some(raw) = raw else {
        return ParseInt10::Nan;
    };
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
    let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    let digits = &s[..end];
    if digits.is_empty() {
        return ParseInt10::Nan;
    }
    let sig = digits.trim_start_matches('0');
    if sig.len() > 15 {
        return ParseInt10::Fallback;
    }
    let mut value: i64 = 0;
    for c in sig.chars() {
        value = value * 10 + i64::from(c.to_digit(10).unwrap_or(0));
    }
    ParseInt10::Value(if negative { -value } else { value })
}

fn contains_replacement(s: &str) -> bool {
    s.contains('\u{fffd}')
}

/// Validasi query persis `parseTrafficParams` trafficInspector.js:
/// page -> pageSize -> filter teks -> tanggal.
pub fn parse_traffic_params(raw: &RawTrafficQuery) -> ParamsOutcome {
    for value in [
        &raw.page,
        &raw.page_size,
        &raw.provider,
        &raw.model,
        &raw.connection_id,
        &raw.status,
        &raw.start_date,
        &raw.end_date,
    ] {
        if value.as_deref().is_some_and(contains_replacement) {
            return ParamsOutcome::Fallback;
        }
    }
    let page = match parse_int10_js(raw.page.as_deref()) {
        ParseInt10::Nan => 1,
        ParseInt10::Value(v) => v,
        ParseInt10::Fallback => return ParamsOutcome::Fallback,
    };
    let page_size = match parse_int10_js(raw.page_size.as_deref()) {
        ParseInt10::Nan => TRAFFIC_DEFAULT_PAGE_SIZE,
        ParseInt10::Value(v) => v,
        ParseInt10::Fallback => return ParamsOutcome::Fallback,
    };
    if page < 1 {
        return ParamsOutcome::BadRequest(PAGE_ERROR.to_string());
    }
    if !(1..=TRAFFIC_MAX_PAGE_SIZE).contains(&page_size) {
        return ParamsOutcome::BadRequest(PAGE_SIZE_ERROR.to_string());
    }
    if page > MAX_PAGE {
        return ParamsOutcome::Fallback;
    }
    let text_filter = |v: &Option<String>| -> Option<Option<String>> {
        match v {
            Some(s) if !s.is_empty() => {
                if s.encode_utf16().count() > MAX_FILTER_UTF16 {
                    return None;
                }
                Some(Some(s.clone()))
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
        return ParamsOutcome::Fallback;
    };
    let (Some(start_iso), Some(end_iso)) =
        (date_filter(&raw.start_date), date_filter(&raw.end_date))
    else {
        return ParamsOutcome::Fallback;
    };
    ParamsOutcome::Params(Box::new(TrafficParams {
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

// ─── Bentuk baris ──────────────────────────────────────────────────────────

/// Nilai scalar -> teks `String(v)` JS untuk template id.
fn js_string_coerce(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else {
                let f = n.as_f64()?;
                f.is_finite().then(|| crate::usage::js_number(f))
            }
        }
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        _ => None,
    }
}

fn nullable_field(obj: &Map<String, Value>, key: &str) -> Value {
    match obj.get(key) {
        None | Some(Value::Null) => Value::Null,
        Some(v) => v.clone(),
    }
}

fn nullish_or(obj: &Map<String, Value>, key: &str, fallback: Value) -> Value {
    match obj.get(key) {
        None | Some(Value::Null) => fallback,
        Some(v) => v.clone(),
    }
}

/// `tokenCount`-style lookup untuk `toTrafficRequest`:
/// `tokens.prompt_tokens ?? tokens.input_tokens ?? 0`.
fn token_lookup(tokens: &Value, keys: &[&str]) -> Value {
    if let Value::Object(map) = tokens {
        for key in keys {
            if let Some(v) = map.get(*key) {
                if !v.is_null() {
                    return v.clone();
                }
            }
        }
    }
    json!(0)
}

/// Normalisasi angka SQLite/JSON ke representasi JSON.stringify JS:
/// REAL bernilai bulat (0.0, 1.0, -0.0) -> integer, supaya
/// serde tidak menulis `0.0`/`1.0` dan lolos
/// `json_js_stringify_safe` persis seperti `normalize_number`
/// batch #54. None = angka di luar safe JS.
fn normalize_js_numbers(v: &mut Value) -> bool {
    match v {
        Value::Number(n) => match normalize_number(n) {
            Some(Value::Number(nn)) => {
                *n = nn;
                true
            }
            Some(other) => {
                *v = other;
                true
            }
            None => false,
        },
        Value::Array(items) => items.iter_mut().all(normalize_js_numbers),
        Value::Object(map) => map.values_mut().all(normalize_js_numbers),
        _ => true,
    }
}

/// `toTrafficRequest(row)` (urutan kunci persis).
pub fn to_traffic_request(row: &Value) -> Option<Value> {
    let obj = row.as_object()?;
    let id = js_string_coerce(obj.get("id")?)?;
    let masked = match obj.get("apiKey") {
        Some(Value::String(s)) => match mask_api_key(Some(s))? {
            Some(m) => Value::String(m),
            None => Value::Null,
        },
        // falsy / bukan string: maskApiKey JS -> null.
        _ => Value::Null,
    };
    // parseJson(row.tokens, {}) || {}: string JSON di-parse, rusak /
    // null -> {}; non-string dipakai apa adanya (properti tak dikenal
    // -> 0).
    let tokens = parse_col(obj.get("tokens"), json!({}))?;
    let prompt_tokens = token_lookup(&tokens, &["prompt_tokens", "input_tokens"]);
    let completion_tokens = token_lookup(&tokens, &["completion_tokens", "output_tokens"]);
    let mut out = Map::new();
    out.insert("id".into(), Value::String(format!("usage-{id}")));
    out.insert("source".into(), Value::String("usage".into()));
    out.insert("timestamp".into(), nullable_field(obj, "timestamp"));
    out.insert("provider".into(), nullable_field(obj, "provider"));
    out.insert("model".into(), nullable_field(obj, "model"));
    out.insert("connectionId".into(), nullable_field(obj, "connectionId"));
    out.insert("apiKeyMasked".into(), masked);
    out.insert("endpoint".into(), nullable_field(obj, "endpoint"));
    out.insert(
        "status".into(),
        nullish_or(obj, "status", Value::String("ok".into())),
    );
    out.insert("latencyMs".into(), Value::Null);
    out.insert("promptTokens".into(), prompt_tokens);
    out.insert("completionTokens".into(), completion_tokens);
    out.insert("cost".into(), nullish_or(obj, "cost", json!(0)));
    out.insert("request".into(), json!({ "redacted": true }));
    out.insert("response".into(), json!({ "redacted": true }));
    let mut value = Value::Object(out);
    if !normalize_js_numbers(&mut value) {
        return None;
    }
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

fn json_array_col(v: Option<&Value>) -> Option<Value> {
    match v {
        Some(Value::Array(items)) => Some(Value::Array(items.clone())),
        other => {
            let parsed = parse_col(other, json!([]))?;
            match parsed {
                Value::Array(items) => Some(Value::Array(items)),
                _ => Some(Value::Array(Vec::new())),
            }
        }
    }
}

/// `toTrafficRouting(decision)` (urutan kunci persis).
pub fn to_traffic_routing(row: &Value) -> Option<Value> {
    let obj = row.as_object()?;
    let id = js_string_coerce(obj.get("id")?)?;
    let reasons = json_array_col(obj.get("reasons"))?;
    let steps = json_array_col(obj.get("steps"))?;
    let mut out = Map::new();
    out.insert("id".into(), Value::String(format!("routing-{id}")));
    out.insert("source".into(), Value::String("routing".into()));
    out.insert("timestamp".into(), nullable_field(obj, "createdAt"));
    out.insert("mode".into(), nullable_field(obj, "mode"));
    out.insert("sessionId".into(), nullable_field(obj, "sessionId"));
    out.insert("strategy".into(), nullable_field(obj, "strategy"));
    out.insert("tier".into(), nullable_field(obj, "tier"));
    out.insert("score".into(), nullable_field(obj, "score"));
    out.insert("reasons".into(), reasons);
    out.insert("steps".into(), steps);
    out.insert("chosenModel".into(), nullable_field(obj, "chosenModel"));
    out.insert("actualModel".into(), nullable_field(obj, "actualModel"));
    out.insert("outcome".into(), nullable_field(obj, "outcome"));
    out.insert("latencyMs".into(), nullable_field(obj, "latencyMs"));
    out.insert("costMicroUsd".into(), nullable_field(obj, "costMicroUsd"));
    out.insert(
        "shadowDiffers".into(),
        Value::Bool(js_truthy(obj.get("shadowDiffers"))),
    );
    let mut value = Value::Object(out);
    if !normalize_js_numbers(&mut value) {
        return None;
    }
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

// ─── List ──────────────────────────────────────────────────────────────────

pub enum ListOutcome {
    Ok(Value),
    BadRequest(String),
    /// 500 {error:"Failed to fetch traffic"} persis catch route JS.
    ServerError,
    Fallback,
}

/// `d.chosenModel?.startsWith(prefix)`: null/undefined -> false,
/// string -> startsWith, tipe lain -> TypeError JS (fallback Node).
fn optional_starts_with(v: Option<&Value>, prefix: &str) -> Option<bool> {
    match v {
        None | Some(Value::Null) => Some(false),
        Some(Value::String(s)) => Some(s.starts_with(prefix)),
        Some(_) => None,
    }
}

fn strict_string_eq(v: Option<&Value>, expected: &str) -> bool {
    matches!(v, Some(Value::String(s)) if s == expected)
}

/// Handler `GET /api/yur/traffic` (auth di main.rs).
pub fn list_traffic(db: &YurDb, raw: &RawTrafficQuery) -> ListOutcome {
    let params = match parse_traffic_params(raw) {
        ParamsOutcome::Params(p) => *p,
        ParamsOutcome::BadRequest(msg) => return ListOutcome::BadRequest(msg),
        ParamsOutcome::Fallback => return ListOutcome::Fallback,
    };
    let provider_db = params.provider.as_deref().map(crate::strip_nul);
    let model_db = params.model.as_deref().map(crate::strip_nul);
    let connection_db = params.connection_id.as_deref().map(crate::strip_nul);
    let status_db = params.status.as_deref().map(crate::strip_nul);
    let offset = (params.page - 1) * params.page_size;
    let (total, rows) = match db.usage_history_page(
        provider_db.as_deref(),
        model_db.as_deref(),
        connection_db.as_deref(),
        status_db.as_deref(),
        params.start_iso.as_deref(),
        params.end_iso.as_deref(),
        params.page_size,
        offset,
    ) {
        Ok(Some(v)) => v,
        Ok(None) => return ListOutcome::Fallback,
        Err(_) => return ListOutcome::ServerError,
    };
    let routing_rows = match db.routing_log_export_page(
        None,
        params.start_iso.as_deref(),
        params.end_iso.as_deref(),
        None,
        None,
        None,
        ROUTING_FETCH_LIMIT,
        0,
    ) {
        Ok(Some(rows)) => rows,
        Ok(None) => return ListOutcome::Fallback,
        Err(_) => return ListOutcome::ServerError,
    };
    let mut requests = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(v) = to_traffic_request(row) else {
            return ListOutcome::Fallback;
        };
        requests.push(v);
    }
    // Filter JS urutan provider -> model -> status, setelah fetch 100.
    let prefix = params.provider.as_deref().map(|p| format!("{p}/"));
    let mut filtered: Vec<&Value> = Vec::new();
    for row in &routing_rows {
        let Some(obj) = row.as_object() else {
            return ListOutcome::Fallback;
        };
        if let Some(prefix) = prefix.as_deref() {
            match optional_starts_with(obj.get("chosenModel"), prefix) {
                Some(true) => {}
                Some(false) => match optional_starts_with(obj.get("actualModel"), prefix) {
                    Some(true) => {}
                    Some(false) => continue,
                    None => return ListOutcome::Fallback,
                },
                None => return ListOutcome::Fallback,
            }
        }
        if let Some(model) = params.model.as_deref() {
            if !strict_string_eq(obj.get("chosenModel"), model)
                && !strict_string_eq(obj.get("actualModel"), model)
            {
                continue;
            }
        }
        if let Some(status) = params.status.as_deref() {
            if !strict_string_eq(obj.get("outcome"), status) {
                continue;
            }
        }
        filtered.push(row);
    }
    let mut routing = Vec::with_capacity(filtered.len());
    for row in filtered {
        let Some(v) = to_traffic_routing(row) else {
            return ListOutcome::Fallback;
        };
        routing.push(v);
    }
    let total_pages = std::cmp::max(1, (total + params.page_size - 1) / params.page_size);
    let mut pagination = Map::new();
    pagination.insert("page".into(), json!(params.page));
    pagination.insert("pageSize".into(), json!(params.page_size));
    pagination.insert("totalItems".into(), json!(total));
    pagination.insert("totalPages".into(), json!(total_pages));
    let mut out = Map::new();
    out.insert("requests".into(), Value::Array(requests));
    out.insert("routing".into(), Value::Array(routing));
    out.insert("pagination".into(), Value::Object(pagination));
    ListOutcome::Ok(Value::Object(out))
}

// ─── Detail ────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TrafficIdKind {
    Usage,
    Details,
    Routing,
}

#[derive(Debug, PartialEq, Eq)]
pub struct TrafficId {
    pub kind: TrafficIdKind,
    pub raw: String,
}

/// `parseTrafficId(id)` trafficInspector.js:
/// `/^(usage|details|routing)-(.+)$/` (`.` tidak menyeberang
/// line terminator JS; `$` di akhir string).
pub fn parse_traffic_id(id: &str) -> Option<TrafficId> {
    let kinds = [
        ("usage-", TrafficIdKind::Usage),
        ("details-", TrafficIdKind::Details),
        ("routing-", TrafficIdKind::Routing),
    ];
    for (prefix, kind) in kinds {
        if let Some(rest) = id.strip_prefix(prefix) {
            if !rest.is_empty() && !rest.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
                return Some(TrafficId {
                    kind,
                    raw: rest.to_string(),
                });
            }
        }
    }
    None
}

pub enum DetailOutcome {
    Ok(Value),
    BadRequest(String),
    NotFound(String),
    /// 500 {error:"Failed to fetch traffic detail"} persis catch route JS.
    ServerError,
    Fallback,
}

/// `matchRoutingForRequest(requestRow, decisions)` trafficInspector.js.
/// None = fallback Node (timestamp/createdAt di luar subset
/// `Date.parse` yang pasti atau tipe tak tercerminkan).
fn match_routing_for_request(row: &Map<String, Value>, decisions: &[Value]) -> Option<Vec<Value>> {
    let ts = match row.get("timestamp") {
        None | Some(Value::Null) => return Some(Vec::new()),
        Some(v) if !js_truthy(Some(v)) => return Some(Vec::new()),
        Some(Value::String(s)) => crate::usage::parse_iso_ms(s)?,
        Some(_) => return None,
    };
    let model_str: Option<&str> = match row.get("model") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) => Some(s.as_str()),
        Some(v) if !js_truthy(Some(v)) => None,
        Some(_) => return None,
    };
    let mut matched: Vec<(i64, &Value)> = Vec::new();
    for decision in decisions {
        let obj = decision.as_object()?;
        // `if (!d?.createdAt) return false;`
        if !js_truthy(obj.get("createdAt")) {
            continue;
        }
        // `if (model && d.chosenModel !== model && d.actualModel !== model) return false;`
        if let Some(model) = model_str {
            let chosen_ok = matches!(obj.get("chosenModel"), Some(Value::String(s)) if s == model);
            let actual_ok = matches!(obj.get("actualModel"), Some(Value::String(s)) if s == model);
            if !chosen_ok && !actual_ok {
                continue;
            }
        }
        let created = obj.get("createdAt").and_then(Value::as_str)?;
        let created_ms = crate::usage::parse_iso_ms(created)?;
        let dt = created_ms.checked_sub(ts)?.abs();
        if dt <= TRAFFIC_ROUTING_MATCH_WINDOW_MS {
            matched.push((dt, decision));
        }
    }
    matched.sort_by_key(|(dt, _)| *dt);
    let mut out = Vec::with_capacity(matched.len());
    for (_, decision) in matched {
        out.push(to_traffic_routing(decision)?);
    }
    Some(out)
}

fn detail_routing(db: &YurDb, raw: &str) -> DetailOutcome {
    // Number(raw) subset pasti; selain itu fallback Node.
    let Some(id) = crate::routing_decisions::parse_id(raw) else {
        return DetailOutcome::Fallback;
    };
    let row = match db.routing_decision_row(id) {
        Ok(ByIdRow::Found(row)) => row,
        Ok(ByIdRow::NotFound) => return DetailOutcome::NotFound(ROUTING_NOT_FOUND.to_string()),
        Ok(ByIdRow::Fallback) => return DetailOutcome::Fallback,
        Err(_) => return DetailOutcome::ServerError,
    };
    let Some(routing) = to_traffic_routing(&row) else {
        return DetailOutcome::Fallback;
    };
    let mut out = Map::new();
    out.insert("routing".into(), routing);
    DetailOutcome::Ok(Value::Object(out))
}

fn detail_details(db: &YurDb, raw: &str) -> DetailOutcome {
    let row = match db.request_detail_data_by_id(raw) {
        Ok(ByIdRow::Found(row)) => row,
        Ok(ByIdRow::NotFound) => return DetailOutcome::NotFound(DETAIL_NOT_FOUND.to_string()),
        Ok(ByIdRow::Fallback) => return DetailOutcome::Fallback,
        Err(_) => return DetailOutcome::ServerError,
    };
    let data = row.get("data");
    let detail = match data {
        None | Some(Value::Null) => return DetailOutcome::NotFound(DETAIL_NOT_FOUND.to_string()),
        Some(Value::String(s)) => {
            // Batas ukuran payload: > 1 MiB -> fallback Node.
            if s.len() > MAX_DATA_BYTES {
                return DetailOutcome::Fallback;
            }
            // parseJson(data, null): JSON rusak -> null -> 404;
            // bentuk tak tercerminkan serde -> fallback.
            let parsed = match parse_stored_json(s) {
                Err(()) => return DetailOutcome::Fallback,
                Ok(None) => return DetailOutcome::NotFound(DETAIL_NOT_FOUND.to_string()),
                Ok(Some(v)) => v,
            };
            if !js_truthy(Some(&parsed)) {
                return DetailOutcome::NotFound(DETAIL_NOT_FOUND.to_string());
            }
            match redacted_detail(s) {
                Some(v) => v,
                None => return DetailOutcome::Fallback,
            }
        }
        Some(Value::Number(n)) => {
            if !js_truthy(Some(&Value::Number(n.clone()))) {
                return DetailOutcome::NotFound(DETAIL_NOT_FOUND.to_string());
            }
            // redactRequestDetail(number) -> spread angka = {}.
            Value::Object(Map::new())
        }
        Some(Value::Bool(b)) => {
            if !*b {
                return DetailOutcome::NotFound(DETAIL_NOT_FOUND.to_string());
            }
            Value::Object(Map::new())
        }
        Some(_) => return DetailOutcome::Fallback,
    };
    let mut out = Map::new();
    out.insert("detail".into(), detail);
    DetailOutcome::Ok(Value::Object(out))
}

fn detail_usage(db: &YurDb, raw: &str) -> DetailOutcome {
    // `const numericId = Number(parsed.raw); if (!Number.isInteger(numericId)) 400`
    // js_number None = sintaks yang di JS pasti NaN (Number("abc"),
    // "1_000", "0x") -> Number.isInteger(NaN) false -> 400.
    let Some(n) = crate::pxpipe::js_number(raw) else {
        return DetailOutcome::BadRequest(USAGE_ID_ERROR.to_string());
    };
    if !n.is_finite() || n.fract() != 0.0 {
        return DetailOutcome::BadRequest(USAGE_ID_ERROR.to_string());
    }
    if n.abs() > MAX_SAFE_INTEGER {
        return DetailOutcome::Fallback;
    }
    let id = if n == 0.0 { 0.0 } else { n };
    let row = match db.usage_history_by_id(id) {
        Ok(ByIdRow::Found(row)) => row,
        Ok(ByIdRow::NotFound) => return DetailOutcome::NotFound(USAGE_NOT_FOUND.to_string()),
        Ok(ByIdRow::Fallback) => return DetailOutcome::Fallback,
        Err(_) => return DetailOutcome::ServerError,
    };
    let Some(request) = to_traffic_request(&row) else {
        return DetailOutcome::Fallback;
    };
    let decisions = match db.routing_log_export_page(
        None,
        None,
        None,
        None,
        None,
        None,
        ROUTING_FETCH_LIMIT,
        0,
    ) {
        Ok(Some(rows)) => rows,
        Ok(None) => return DetailOutcome::Fallback,
        Err(_) => return DetailOutcome::ServerError,
    };
    let row_obj = match row.as_object() {
        Some(obj) => obj,
        None => return DetailOutcome::Fallback,
    };
    let Some(candidates) = match_routing_for_request(row_obj, &decisions) else {
        return DetailOutcome::Fallback;
    };
    let mut out = Map::new();
    out.insert("request".into(), request);
    out.insert("routingCandidates".into(), Value::Array(candidates));
    DetailOutcome::Ok(Value::Object(out))
}

/// Handler `GET /api/yur/traffic/[id]` (auth + id check di main.rs).
pub fn detail_traffic(db: &YurDb, id: &str) -> DetailOutcome {
    let Some(parsed) = parse_traffic_id(id) else {
        return DetailOutcome::BadRequest(ID_FORMAT_ERROR.to_string());
    };
    match parsed.kind {
        TrafficIdKind::Routing => detail_routing(db, &parsed.raw),
        TrafficIdKind::Details => detail_details(db, &parsed.raw),
        TrafficIdKind::Usage => detail_usage(db, &parsed.raw),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw_query(query: &str) -> RawTrafficQuery {
        RawTrafficQuery::from_query(Some(query))
    }

    fn params_of(query: &str) -> TrafficParams {
        match parse_traffic_params(&raw_query(query)) {
            ParamsOutcome::Params(p) => *p,
            _ => panic!("bukan Params untuk {query}"),
        }
    }

    #[test]
    fn parse_id_format() {
        assert_eq!(
            parse_traffic_id("usage-12"),
            Some(TrafficId {
                kind: TrafficIdKind::Usage,
                raw: "12".into()
            })
        );
        assert_eq!(
            parse_traffic_id("details-d-1"),
            Some(TrafficId {
                kind: TrafficIdKind::Details,
                raw: "d-1".into()
            })
        );
        assert_eq!(
            parse_traffic_id("routing-7"),
            Some(TrafficId {
                kind: TrafficIdKind::Routing,
                raw: "7".into()
            })
        );
        assert_eq!(parse_traffic_id("usage-"), None);
        assert_eq!(parse_traffic_id("usage-1\n"), None);
        assert_eq!(parse_traffic_id("usage-1\r"), None);
        assert_eq!(parse_traffic_id("usage-1\u{2028}"), None);
        assert_eq!(parse_traffic_id("stream"), None);
        assert_eq!(parse_traffic_id("USAGE-1"), None);
        assert_eq!(
            parse_traffic_id("usage-1"),
            Some(TrafficId {
                kind: TrafficIdKind::Usage,
                raw: "1".into()
            })
        );
        assert_eq!(parse_traffic_id("usage-a\nb"), None);
    }

    #[test]
    fn parse_query_defaults_and_errors() {
        let p = params_of("");
        assert_eq!(p.page, 1);
        assert_eq!(p.page_size, 20);
        assert!(p.provider.is_none());

        let p =
            params_of("page=3&pageSize=100&provider=openai&model=gpt&connectionId=c1&status=ok");
        assert_eq!(p.page, 3);
        assert_eq!(p.page_size, 100);
        assert_eq!(p.provider.as_deref(), Some("openai"));
        assert_eq!(p.model.as_deref(), Some("gpt"));
        assert_eq!(p.connection_id.as_deref(), Some("c1"));
        assert_eq!(p.status.as_deref(), Some("ok"));

        // parseInt basis 10: "0x10" -> 0 -> page < 1 error.
        assert!(matches!(
            parse_traffic_params(&raw_query("page=0x10")),
            ParamsOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_traffic_params(&raw_query("page=0")),
            ParamsOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_traffic_params(&raw_query("pageSize=0")),
            ParamsOutcome::BadRequest(_)
        ));
        assert!(matches!(
            parse_traffic_params(&raw_query("pageSize=101")),
            ParamsOutcome::BadRequest(_)
        ));
        // "1e3" -> 1 (parseInt berhenti di 'e').
        assert_eq!(params_of("page=1e3&pageSize=2x").page, 1);
        assert_eq!(params_of("page=1e3&pageSize=2x").page_size, 2);
        // > 1_000_000 fallback
        assert!(matches!(
            parse_traffic_params(&raw_query("page=1000001")),
            ParamsOutcome::Fallback
        ));
        // filter kosong dilewati
        let p = params_of("provider=&model=&connectionId=&status=");
        assert!(
            p.provider.is_none()
                && p.model.is_none()
                && p.connection_id.is_none()
                && p.status.is_none()
        );
        // filter > 4000 UTF-16 fallback
        let big = "x".repeat(4001);
        assert!(matches!(
            parse_traffic_params(&raw_query(&format!("provider={big}"))),
            ParamsOutcome::Fallback
        ));
        // U+FFFD fallback
        assert!(matches!(
            parse_traffic_params(&raw_query("provider=%FF")),
            ParamsOutcome::Fallback
        ));
        // tanggal kanonis
        let p = params_of("startDate=2026-12-20T00:00:00.000Z&endDate=2026-12-21");
        assert_eq!(p.start_iso.as_deref(), Some("2026-12-20T00:00:00.000Z"));
        assert_eq!(p.end_iso.as_deref(), Some("2026-12-21T00:00:00.000Z"));
        // tanggal invalid / ambigu / non-kanonik -> fallback
        for q in [
            "startDate=bukan-tanggal",
            "startDate=12/20/2026",
            "startDate=2026-02-30",
            "startDate=2026-12-20T10:00:00",
            "endDate=2026-13-01",
        ] {
            assert!(
                matches!(parse_traffic_params(&raw_query(q)), ParamsOutcome::Fallback),
                "{q}"
            );
        }
        // page error mendahului pageSize error
        assert!(matches!(
            parse_traffic_params(&raw_query("page=0&pageSize=0")),
            ParamsOutcome::BadRequest(m) if m == PAGE_ERROR
        ));
        assert!(matches!(
            parse_traffic_params(&raw_query("page=1&pageSize=0&startDate=x")),
            ParamsOutcome::BadRequest(m) if m == PAGE_SIZE_ERROR
        ));
        // digit berlebih -> fallback
        assert!(matches!(
            parse_traffic_params(&raw_query("page=12345678901234567890")),
            ParamsOutcome::Fallback
        ));
    }

    #[test]
    fn traffic_request_mapping() {
        let row = json!({
            "id": 7,
            "timestamp": "2026-12-26T10:00:00.000Z",
            "provider": "openai",
            "model": "gpt-4o",
            "connectionId": "c1",
            "apiKey": "sk-abcdefghijklmnop",
            "endpoint": "/v1/chat",
            "cost": 0,
            "status": null,
            "tokens": "{\"prompt_tokens\":0,\"input_tokens\":5,\"completion_tokens\":null,\"output_tokens\":7}",
            "requestId": "r",
            "attemptSeq": 1
        });
        let mapped = to_traffic_request(&row).unwrap();
        assert_eq!(mapped["apiKeyMasked"], "sk-abcde***mnop");
        assert_eq!(mapped["status"], "ok");
        assert_eq!(mapped["promptTokens"], 0);
        assert_eq!(mapped["completionTokens"], 7);
        assert_eq!(mapped["cost"], 0);
        assert_eq!(mapped["latencyMs"], Value::Null);
        assert_eq!(mapped["request"], json!({"redacted": true}));
        assert_eq!(mapped["response"], json!({"redacted": true}));
        assert_eq!(
            serde_json::to_string(&mapped).unwrap(),
            r#"{"id":"usage-7","source":"usage","timestamp":"2026-12-26T10:00:00.000Z","provider":"openai","model":"gpt-4o","connectionId":"c1","apiKeyMasked":"sk-abcde***mnop","endpoint":"/v1/chat","status":"ok","latencyMs":null,"promptTokens":0,"completionTokens":7,"cost":0,"request":{"redacted":true},"response":{"redacted":true}}"#
        );

        // maskApiKey: pendek -> char pertama + ***; non-string -> null
        let short = json!({"id": "9", "apiKey": "  short  ", "tokens": "rusak"});
        let m = to_traffic_request(&short).unwrap();
        assert_eq!(m["apiKeyMasked"], "s***");
        assert_eq!(m["promptTokens"], 0);
        assert_eq!(m["completionTokens"], 0);
        let non_str = json!({"id": 1, "apiKey": 123, "tokens": "{\"prompt_tokens\":4}"});
        assert_eq!(
            to_traffic_request(&non_str).unwrap()["apiKeyMasked"],
            Value::Null
        );
        assert_eq!(to_traffic_request(&non_str).unwrap()["promptTokens"], 4);
        // tokens array/number/string -> 0
        let arr = json!({"id": 1, "tokens": "[10,20]"});
        assert_eq!(to_traffic_request(&arr).unwrap()["promptTokens"], 0);
        let strtok = json!({"id": 1, "tokens": "\"abc\""});
        assert_eq!(to_traffic_request(&strtok).unwrap()["promptTokens"], 0);
        // json tokens unsafe -> None
        assert!(to_traffic_request(&json!({"id": 1, "tokens": "{\"x\":1e400}"})).is_none());
    }

    #[test]
    fn traffic_routing_mapping() {
        let row = json!({
            "id": 3,
            "createdAt": "2026-12-26T10:00:00.000Z",
            "mode": "live",
            "sessionId": null,
            "strategy": "balanced",
            "tier": "tier1",
            "score": 12,
            "reasons": "{\"a\":1}",
            "steps": "[\"s1\"]",
            "chosenModel": "openai/gpt-4o",
            "actualModel": null,
            "outcome": "ok",
            "latencyMs": 12,
            "costMicroUsd": 0,
            "shadowDiffers": 1
        });
        let mapped = to_traffic_routing(&row).unwrap();
        assert_eq!(
            serde_json::to_string(&mapped).unwrap(),
            r#"{"id":"routing-3","source":"routing","timestamp":"2026-12-26T10:00:00.000Z","mode":"live","sessionId":null,"strategy":"balanced","tier":"tier1","score":12,"reasons":[],"steps":["s1"],"chosenModel":"openai/gpt-4o","actualModel":null,"outcome":"ok","latencyMs":12,"costMicroUsd":0,"shadowDiffers":true}"#
        );
        // shadowDiffers string "0" tetap truthy JS
        let s = json!({"id": 1, "shadowDiffers": "0", "reasons": null, "steps": "rusak"});
        let m = to_traffic_routing(&s).unwrap();
        assert_eq!(m["shadowDiffers"], true);
        assert_eq!(m["reasons"], json!([]));
        assert_eq!(m["steps"], json!([]));
        // reasons JSON array berisi objek + urutan kunci integer-like
        let r = json!({"id": 1, "reasons": "[{\"b\":2,\"1\":\"x\"}]"});
        let m = to_traffic_routing(&r).unwrap();
        assert_eq!(
            serde_json::to_string(&m["reasons"]).unwrap(),
            r#"[{"1":"x","b":2}]"#
        );
        // unsafe reasons -> None
        assert!(to_traffic_routing(&json!({"id": 1, "reasons": "{\"x\":1e400}"})).is_none());
    }

    #[test]
    fn match_routing_window_and_model() {
        let row = json!({
            "id": 1,
            "timestamp": "2026-12-26T10:00:00.000Z",
            "model": "openai/gpt-4o"
        });
        let decisions = vec![
            json!({"id": 1, "createdAt": "2026-12-26T09:58:00.000Z",
                "chosenModel": "openai/gpt-4o", "actualModel": null,
                "reasons": "[]", "steps": "[]"}),
            json!({"id": 2, "createdAt": "2026-12-26T10:01:00.000Z",
                "chosenModel": null, "actualModel": "openai/gpt-4o",
                "reasons": "[]", "steps": "[]"}),
            json!({"id": 3, "createdAt": "2026-12-26T10:00:30.000Z",
                "chosenModel": "openai/gpt-4o", "actualModel": null,
                "reasons": "[]", "steps": "[]"}),
            json!({"id": 4, "createdAt": "2026-12-26T10:00:10.000Z",
                "chosenModel": "anthropic/claude", "actualModel": null,
                "reasons": "[]", "steps": "[]"}),
            json!({"id": 5, "createdAt": null,
                "chosenModel": "openai/gpt-4o", "reasons": "[]", "steps": "[]"}),
        ];
        let out = match_routing_for_request(row.as_object().unwrap(), &decisions).unwrap();
        let ids: Vec<&str> = out.iter().map(|v| v["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["routing-3", "routing-2", "routing-1"]);

        // timestamp kosong -> []
        let empty = json!({"id": 1, "timestamp": "", "model": "m"});
        assert_eq!(
            match_routing_for_request(empty.as_object().unwrap(), &decisions).unwrap(),
            Vec::<Value>::new()
        );
        // createdAt di luar subset Date.parse -> None (fallback)
        let bad = vec![json!({"id": 1, "createdAt": "2026-12-26 10:00:00",
            "chosenModel": "openai/gpt-4o"})];
        assert!(match_routing_for_request(row.as_object().unwrap(), &bad).is_none());
        // createdAt non-parse model beda -> tidak di-parse, tetap aman
        let other = vec![json!({"id": 1, "createdAt": "2026-12-26 10:00:00",
            "chosenModel": "other/x"})];
        assert_eq!(
            match_routing_for_request(row.as_object().unwrap(), &other).unwrap(),
            Vec::<Value>::new()
        );
    }

    #[test]
    fn optional_starts_with_matches_js() {
        assert_eq!(optional_starts_with(None, "a/"), Some(false));
        assert_eq!(optional_starts_with(Some(&Value::Null), "a/"), Some(false));
        assert_eq!(
            optional_starts_with(Some(&Value::String("a/b".into())), "a/"),
            Some(true)
        );
        assert_eq!(optional_starts_with(Some(&json!(5)), "a/"), None);
    }
}
