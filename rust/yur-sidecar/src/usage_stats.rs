//! Batch API routes Rust #23
//! (docs/rust-usage-stats-history-spec.md):
//! GET /api/usage/stats + GET /api/usage/history
//! (getUsageStats) read-only di belakang YUR_API_RUST=1.
//! State in-memory Node (pending/errorProvider) datang
//! dari kanal state internal; agregasi DB di sini murni.
//! Bentuk di luar subset -> None -> fallback Node utuh.

use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use yur_db::{ChartDailyRow, NameRow, SqlScalar, StatsConnectionRow, StatsHistoryRow};

use crate::api::civil_from_days;
use crate::usage::{
    canonical_date_key_days, chart_num, daily_field_num, date_key_of_days,
    has_lone_surrogate_escape, has_overflow_number, iso_z_ms, js_number, json_depth,
    local_midnight_ms, parse_iso_ms, today_civil, LocalZone, INHERITED_KEYS,
};

fn inherited(key: &str) -> bool {
    INHERITED_KEYS.contains(&key)
}

/// Angka f64 JS ke JSON: integer aman sebagai integer,
/// Infinity/NaN -> null (JSON.stringify), -0 -> 0.
fn js_num(f: f64) -> Value {
    if !f.is_finite() {
        return Value::Null;
    }
    if f == 0.0 {
        return json!(0);
    }
    if f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_991.0 {
        return json!(f as i64);
    }
    serde_json::Number::from_f64(f)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Teks/null saja; angka/BLOB = fallback (koersi JS
/// tidak ditebak). Luar None = fallback, dalam None =
/// SQL NULL.
fn text_or_null(v: &SqlScalar) -> Option<Option<String>> {
    match v {
        SqlScalar::Null => Some(None),
        SqlScalar::Text(s) => Some(Some(s.clone())),
        _ => None,
    }
}

/// Kunci array-index JS (0..=2^32-2, kanonis).
fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    key.parse::<u32>().ok().filter(|n| *n < u32::MAX)
}

/// Urutan Object.entries/keys JS: integer-like menaik
/// dulu, lalu urutan sisip/teks.
fn js_ordered<T>(entries: &[(String, T)]) -> Vec<&(String, T)> {
    let mut indexed: Vec<&(String, T)> = entries
        .iter()
        .filter(|(k, _)| array_index(k).is_some())
        .collect();
    indexed.sort_by_key(|(k, _)| array_index(k).unwrap_or(0));
    indexed.extend(entries.iter().filter(|(k, _)| array_index(k).is_none()));
    indexed
}

fn js_entries(map: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let pairs: Vec<(String, &Value)> = map.iter().map(|(k, v)| (k.clone(), v)).collect();
    // Urutan dihitung dari pasangan; referensi dikembalikan
    // dari map asli lewat kunci (kunci unik di Map).
    let mut keys: Vec<&String> = pairs.iter().map(|(k, _)| k).collect();
    keys.sort_by_key(|k| array_index(k).map(|n| (0u8, n)).unwrap_or((1u8, 0)));
    // sort_by_key stabil: non-index mempertahankan urutan teks.
    keys.into_iter()
        .map(|k| {
            let (key, value) = map.get_key_value(k).expect("kunci dari map yang sama");
            (key, value)
        })
        .collect()
}

/// Perbandingan string JS (unit UTF-16), bukan byte.
fn js_str_gt(a: &str, b: &str) -> bool {
    a.encode_utf16().cmp(b.encode_utf16()) == std::cmp::Ordering::Greater
}

/// slice(start, end) UTF-16 JS; membelah surrogate pair
/// = None (fallback).
fn utf16_slice(s: &str, start: usize, end: Option<usize>) -> Option<String> {
    let units: Vec<u16> = s.encode_utf16().collect();
    let end = end.unwrap_or(units.len()).min(units.len());
    if start >= end {
        return Some(String::new());
    }
    String::from_utf16(&units[start..end]).ok()
}

/// trim JS: White_Space + Line_Terminator + FEFF.
pub(crate) fn js_trim(s: &str) -> String {
    s.trim_matches(|c: char| {
        matches!(
            c,
            '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
                ..='\u{200a}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202f}'
                    | '\u{205f}'
                    | '\u{3000}'
                    | '\u{feff}'
        )
    })
    .to_string()
}

/// maskApiKey JS. Luar None = fallback (potongan
/// membelah surrogate), dalam None = null JS.
/// `""`/None -> null; string non-kosong yang setelah trim kosong
/// (mis. `"   "`) -> `"***"` (JS: `"".charAt(0) + "***"`).
pub(crate) fn mask_api_key(key: Option<&str>) -> Option<Option<String>> {
    let Some(key) = key else {
        return Some(None);
    };
    if key.is_empty() {
        return Some(None);
    }
    let trimmed = js_trim(key);
    if trimmed.is_empty() {
        return Some(Some("***".to_string()));
    }
    let len16 = trimmed.encode_utf16().count();
    if len16 <= 12 {
        let first = utf16_slice(&trimmed, 0, Some(1))?;
        return Some(Some(format!("{first}***")));
    }
    let head = utf16_slice(&trimmed, 0, Some(8))?;
    let tail = utf16_slice(&trimmed, len16 - 4, None)?;
    Some(Some(format!("{head}***{tail}")))
}

fn bucket_key(api_key: &str, model_template: &str, provider: &str) -> String {
    let digest = yur_db::hash_api_key(api_key);
    format!(
        "{}|{}|{}",
        &digest[..16],
        model_template,
        if provider.is_empty() {
            "unknown"
        } else {
            provider
        }
    )
}

#[derive(Clone, Copy, Default)]
struct Counter {
    requests: f64,
    prompt: f64,
    completion: f64,
    cached: f64,
    cost: f64,
}

impl Counter {
    fn add(&mut self, other: &Counter) {
        self.requests += other.requests;
        self.prompt += other.prompt;
        self.completion += other.completion;
        self.cached += other.cached;
        self.cost += other.cost;
    }
}

struct Entry {
    counter: Counter,
    meta: Vec<(String, Value)>,
    last_used: Option<String>,
}

#[derive(Default)]
struct BucketMap {
    entries: Vec<(String, Entry)>,
    index: HashMap<String, usize>,
}

impl BucketMap {
    /// Entri untuk kunci; kunci warisan Object.prototype
    /// = None (fallback). Meta/lastUsed hanya dari
    /// pembuatan pertama, persis JS.
    fn entry(
        &mut self,
        key: &str,
        meta: Vec<(String, Value)>,
        last_used: Option<String>,
    ) -> Option<&mut Entry> {
        if inherited(key) {
            return None;
        }
        if let Some(&i) = self.index.get(key) {
            return Some(&mut self.entries[i].1);
        }
        self.index.insert(key.to_string(), self.entries.len());
        self.entries.push((
            key.to_string(),
            Entry {
                counter: Counter::default(),
                meta,
                last_used,
            },
        ));
        let last = self.entries.len() - 1;
        Some(&mut self.entries[last].1)
    }

    fn get_mut(&mut self, key: &str) -> Option<&mut Entry> {
        let i = *self.index.get(key)?;
        Some(&mut self.entries[i].1)
    }

    fn render(&self, with_last_used: bool) -> Value {
        let mut obj = Map::new();
        for (key, entry) in js_ordered(&self.entries) {
            let mut e = Map::new();
            e.insert("requests".into(), js_num(entry.counter.requests));
            e.insert("promptTokens".into(), js_num(entry.counter.prompt));
            e.insert("completionTokens".into(), js_num(entry.counter.completion));
            e.insert("cachedTokens".into(), js_num(entry.counter.cached));
            e.insert("cost".into(), js_num(entry.counter.cost));
            for (k, v) in &entry.meta {
                e.insert(k.clone(), v.clone());
            }
            if with_last_used {
                e.insert(
                    "lastUsed".into(),
                    entry
                        .last_used
                        .clone()
                        .map(Value::String)
                        .unwrap_or(Value::Null),
                );
            }
            obj.insert(key.clone(), Value::Object(e));
        }
        Value::Object(obj)
    }
}

/// Rencana query per period: batas string ISO persis JS.
pub struct StatsPlan {
    pub daily_cutoff: Option<Option<String>>,
    pub overlay_since: Option<String>,
    pub live_since: Option<String>,
    pub last10_since: String,
    pub last10_until: String,
}

pub fn stats_plan(period: &str, zone: Option<&LocalZone>, now_ms: i64) -> Option<StatsPlan> {
    let (y, _, _) = civil_from_days(now_ms.div_euclid(86_400_000));
    if !(2000..=2037).contains(&y) {
        return None;
    }
    let current_minute = now_ms.div_euclid(60_000) * 60_000;
    let last10_since = iso_z_ms(current_minute - 9 * 60_000);
    let last10_until = iso_z_ms(now_ms);
    let daily = |cutoff: Option<String>, max_days: Option<i64>| {
        let overlay_cutoff =
            (max_days.map(|d| now_ms - d * 86_400_000).unwrap_or(0)).max(now_ms - 2 * 86_400_000);
        StatsPlan {
            daily_cutoff: Some(cutoff),
            overlay_since: Some(iso_z_ms(overlay_cutoff)),
            live_since: None,
            last10_since: last10_since.clone(),
            last10_until: last10_until.clone(),
        }
    };
    match period {
        "today" => {
            let zone = zone?;
            let (yy, mm, dd) = today_civil(now_ms, zone)?;
            Some(StatsPlan {
                daily_cutoff: None,
                overlay_since: None,
                live_since: Some(iso_z_ms(local_midnight_ms(yy, mm, dd, zone)?)),
                last10_since,
                last10_until,
            })
        }
        "24h" => Some(StatsPlan {
            daily_cutoff: None,
            overlay_since: None,
            live_since: Some(iso_z_ms(now_ms.checked_sub(86_400_000)?)),
            last10_since,
            last10_until,
        }),
        "7d" | "30d" | "60d" => {
            let zone = zone?;
            let (yy, mm, dd) = today_civil(now_ms, zone)?;
            let days: i64 = match period {
                "7d" => 7,
                "30d" => 30,
                _ => 60,
            };
            let cutoff = date_key_of_days(crate::api::days_from_civil(yy, mm, dd) - days + 1);
            Some(daily(Some(cutoff), Some(days)))
        }
        "all" => Some(daily(None, None)),
        _ => None,
    }
}

struct State {
    pending: Value,
    by_account: Vec<(String, Vec<(String, f64)>)>,
    error_provider: String,
}

fn parse_counts(map: &Map<String, Value>, total: &mut usize) -> Option<Vec<(String, f64)>> {
    let mut out = Vec::with_capacity(map.len());
    for (k, v) in map {
        if inherited(k) {
            return None;
        }
        let n = v.as_f64()?;
        if !n.is_finite() || n.fract() != 0.0 || !(0.0..=1_000_000.0).contains(&n) {
            return None;
        }
        *total += 1;
        if *total > 20_000 {
            return None;
        }
        out.push((k.clone(), n));
    }
    Some(out)
}

/// Validasi payload kanal state v1 ketat; bentuk aneh =
/// None (fallback Node utuh).
fn parse_state(v: &Value) -> Option<State> {
    let obj = v.as_object()?;
    if obj.len() != 3 || obj.get("v")?.as_u64() != Some(1) {
        return None;
    }
    let pending = obj.get("pending")?.as_object()?;
    if pending.len() != 2 {
        return None;
    }
    let by_model = pending.get("byModel")?.as_object()?;
    let by_account_obj = pending.get("byAccount")?.as_object()?;
    let error_provider = obj.get("errorProvider")?.as_str()?.to_string();
    let mut total = 0usize;
    let model_counts = parse_counts(by_model, &mut total)?;
    let mut by_account = Vec::with_capacity(by_account_obj.len());
    for (conn, models) in by_account_obj {
        if inherited(conn) {
            return None;
        }
        total += 1;
        if total > 20_000 {
            return None;
        }
        by_account.push((conn.clone(), parse_counts(models.as_object()?, &mut total)?));
    }
    let counts_obj = |pairs: &[(String, f64)]| {
        let mut m = Map::new();
        for (k, n) in pairs {
            m.insert(k.clone(), js_num(*n));
        }
        Value::Object(m)
    };
    let mut pending_out = Map::new();
    pending_out.insert("byModel".into(), counts_obj(&model_counts));
    let mut account_out = Map::new();
    for (conn, pairs) in &by_account {
        account_out.insert(conn.clone(), counts_obj(pairs));
    }
    pending_out.insert("byAccount".into(), Value::Object(account_out));
    Some(State {
        pending: Value::Object(pending_out),
        by_account,
        error_provider,
    })
}

/// connectionMap JS: sort (priority||999) stabil,
/// map[id] = name || email || id, duplikat terakhir menang.
fn connection_map(rows: &[StatsConnectionRow]) -> Option<HashMap<String, Option<String>>> {
    let mut prepared: Vec<(f64, String, Option<String>)> = Vec::with_capacity(rows.len());
    for row in rows {
        let id = text_or_null(&row.id)?;
        let name = text_or_null(&row.name)?.filter(|s| !s.is_empty());
        let email = text_or_null(&row.email)?.filter(|s| !s.is_empty());
        let p = chart_num(&row.priority)?;
        let priority = if p == 0.0 { 999.0 } else { p };
        let key = id.clone().unwrap_or_else(|| "null".to_string());
        let value = name.or(email).or(id);
        prepared.push((priority, key, value));
    }
    prepared.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut map = HashMap::new();
    for (_, key, value) in prepared {
        map.insert(key, value);
    }
    Some(map)
}

/// providerNodeNameMap JS: hanya id+name truthy;
/// duplikat id terisi = fallback (urutan SELECT beda).
fn node_map(rows: &[NameRow]) -> Option<HashMap<String, String>> {
    let mut map = HashMap::new();
    for row in rows {
        let id = text_or_null(&row.id)?.filter(|s| !s.is_empty());
        let name = text_or_null(&row.name)?.filter(|s| !s.is_empty());
        if let (Some(id), Some(name)) = (id, name) {
            if map.insert(id, name).is_some() {
                return None;
            }
        }
    }
    Some(map)
}

fn account_name(map: &HashMap<String, Option<String>>, conn_id: &str) -> Option<String> {
    if let Some(Some(name)) = map.get(conn_id) {
        if !name.is_empty() {
            return Some(name.clone());
        }
    }
    Some(format!("Account {}...", utf16_slice(conn_id, 0, Some(8))?))
}

/// Nama provider tampil: nodeMap[provider] || provider.
fn provider_display(nodes: &HashMap<String, String>, provider: Option<&str>) -> Option<Value> {
    match provider {
        None => Some(Value::Null),
        Some(p) => {
            // "__proto__": assignment nama node di JS
            // diabaikan setter prototipe, lookup mewarisi
            // Object.prototype — tidak dicerminkan walau
            // node id itu ada.
            if p == "__proto__" || (inherited(p) && !nodes.contains_key(p)) {
                return None;
            }
            Some(Value::String(
                nodes.get(p).cloned().unwrap_or_else(|| p.to_string()),
            ))
        }
    }
}

/// parseJson(tokens, {}) || {} subset: luar None =
/// fallback, dalam None = bukan objek (semua field
/// undefined persis JS).
fn parse_tokens(v: &SqlScalar) -> Option<Option<Map<String, Value>>> {
    match v {
        SqlScalar::Null => Some(None),
        SqlScalar::Text(s) => {
            if json_depth(s) > 100 || has_lone_surrogate_escape(s) || has_overflow_number(s) {
                return None;
            }
            match serde_json::from_str::<Value>(s) {
                Err(_) => Some(None),
                Ok(Value::Object(map)) => Some(Some(map)),
                Ok(_) => Some(None),
            }
        }
        _ => None,
    }
}

/// Rantai `a || b || ...` field token: falsy lanjut,
/// number finite menang, truthy bukan number = fallback.
/// Hasil None = semua falsy.
fn token_field(tokens: &Option<Map<String, Value>>, fields: &[&str]) -> Option<Option<f64>> {
    let Some(map) = tokens else {
        return Some(None);
    };
    for field in fields {
        match map.get(*field) {
            None | Some(Value::Null) | Some(Value::Bool(false)) => continue,
            Some(Value::String(s)) if s.is_empty() => continue,
            Some(Value::Number(n)) => {
                let f = n.as_f64()?;
                if !f.is_finite() {
                    return None;
                }
                if f == 0.0 {
                    continue;
                }
                return Some(Some(f));
            }
            Some(_) => return None,
        }
    }
    Some(None)
}

/// Total yang dibaca GET /api/combos/health dari
/// `getUsageStats("today")`: totalRequests, totalPromptTokens,
/// totalCompletionTokens, totalCost.
pub struct TodayTotals {
    pub requests: f64,
    pub prompt_tokens: f64,
    pub completion_tokens: f64,
    pub cost: f64,
}

/// Loop baris live `getUsageStats("today")` untuk empat total di atas.
/// Validasi baris sama ketatnya dengan `stats_response`; None = fallback
/// Node utuh.
pub fn today_totals(rows: &[StatsHistoryRow]) -> Option<TodayTotals> {
    let mut requests = 0.0f64;
    let mut prompt_total = 0.0f64;
    let mut completion_total = 0.0f64;
    let mut cost_total = 0.0f64;
    for row in rows {
        let SqlScalar::Text(ts) = &row.timestamp else {
            return None;
        };
        parse_iso_ms(ts)?;
        let provider = text_or_null(&row.provider)?;
        let model = text_or_null(&row.model)?;
        let conn_id = text_or_null(&row.connection_id)?;
        let _api_key = text_or_null(&row.api_key)?;
        let _endpoint = text_or_null(&row.endpoint)?;
        let tokens = parse_tokens(&row.tokens)?;
        let prompt = match token_field(&tokens, &["prompt_tokens", "input_tokens"])? {
            Some(v) => v,
            None => chart_num(&row.prompt_tokens)?,
        };
        let completion = match token_field(&tokens, &["completion_tokens", "output_tokens"])? {
            Some(v) => v,
            None => chart_num(&row.completion_tokens)?,
        };
        let cost = chart_num(&row.cost)?;
        let provider_key = provider.clone().unwrap_or_else(|| "null".to_string());
        if inherited(&provider_key) {
            return None;
        }
        let model_template = model.unwrap_or_else(|| "null".to_string());
        let model_key = match &provider {
            Some(p) if !p.is_empty() => format!("{model_template} ({p})"),
            _ => model_template,
        };
        if inherited(&model_key) {
            return None;
        }
        if let Some(conn) = conn_id.filter(|s| !s.is_empty()) {
            if inherited(&conn) {
                return None;
            }
        }
        requests += 1.0;
        prompt_total += prompt;
        completion_total += completion;
        cost_total += cost;
        if !requests.is_finite()
            || !prompt_total.is_finite()
            || !completion_total.is_finite()
            || !cost_total.is_finite()
        {
            return None;
        }
    }
    Some(TodayTotals {
        requests,
        prompt_tokens: prompt_total,
        completion_tokens: completion_total,
        cost: cost_total,
    })
}

fn recent_requests(rows: &[StatsHistoryRow]) -> Option<Value> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<Value> = Vec::new();
    for row in rows {
        let timestamp = text_or_null(&row.timestamp)?;
        let model = text_or_null(&row.model)?;
        let provider = text_or_null(&row.provider)?
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        let status = text_or_null(&row.status)?
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "ok".to_string());
        let tokens = parse_tokens(&row.tokens)?;
        let prompt = token_field(&tokens, &["prompt_tokens", "input_tokens"])?.unwrap_or(0.0);
        let completion =
            token_field(&tokens, &["completion_tokens", "output_tokens"])?.unwrap_or(0.0);
        let cached =
            token_field(&tokens, &["cached_tokens", "cache_read_input_tokens"])?.unwrap_or(0.0);
        if prompt == 0.0 && completion == 0.0 {
            continue;
        }
        let minute = match &timestamp {
            Some(ts) if !ts.is_empty() => utf16_slice(ts, 0, Some(16))?,
            _ => String::new(),
        };
        let key = format!(
            "{}|{}|{}|{}|{}",
            model.as_deref().unwrap_or("null"),
            provider,
            js_number(prompt),
            js_number(completion),
            minute
        );
        if !seen.insert(key) {
            continue;
        }
        let mut e = Map::new();
        e.insert(
            "timestamp".into(),
            timestamp.map(Value::String).unwrap_or(Value::Null),
        );
        e.insert(
            "model".into(),
            model.map(Value::String).unwrap_or(Value::Null),
        );
        e.insert("provider".into(), json!(provider));
        e.insert("promptTokens".into(), js_num(prompt));
        e.insert("completionTokens".into(), js_num(completion));
        e.insert("cachedTokens".into(), js_num(cached));
        e.insert("status".into(), json!(status));
        out.push(Value::Object(e));
    }
    out.truncate(20);
    Some(Value::Array(out))
}

fn last10_minutes(rows: &[StatsHistoryRow], now_ms: i64) -> Option<Value> {
    let current_minute = now_ms.div_euclid(60_000) * 60_000;
    let ten_ago = current_minute - 9 * 60_000;
    let mut buckets = [Counter::default(); 10];
    for row in rows {
        let SqlScalar::Text(ts) = &row.timestamp else {
            return None;
        };
        let t = parse_iso_ms(ts)?;
        let prompt = chart_num(&row.prompt_tokens)?;
        let completion = chart_num(&row.completion_tokens)?;
        let cost = chart_num(&row.cost)?;
        let minute_start = t.div_euclid(60_000) * 60_000;
        let idx = (minute_start - ten_ago) / 60_000;
        if (0..10).contains(&idx) {
            let b = &mut buckets[idx as usize];
            b.requests += 1.0;
            b.prompt += prompt;
            b.completion += completion;
            b.cost += cost;
        }
    }
    Some(Value::Array(
        buckets
            .iter()
            .map(|b| {
                let mut e = Map::new();
                e.insert("requests".into(), js_num(b.requests));
                e.insert("promptTokens".into(), js_num(b.prompt));
                e.insert("completionTokens".into(), js_num(b.completion));
                e.insert("cost".into(), js_num(b.cost));
                Value::Object(e)
            })
            .collect(),
    ))
}

fn active_requests(state: &State, connections: &HashMap<String, Option<String>>) -> Option<Value> {
    let mut out = Vec::new();
    for (conn_id, models) in &state.by_account {
        for (model_key, count) in models {
            if *count <= 0.0 {
                continue;
            }
            let account = account_name(connections, conn_id)?;
            // Regex /^(.*) \((.*)\)$/ JS: .* tidak menyeberang
            // newline; greedy = " (" terakhir sebelum ")".
            let matched = if model_key.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
                None
            } else {
                model_key
                    .strip_suffix(')')
                    .and_then(|s| s.rfind(" (").map(|i| (&s[..i], &s[i + 2..])))
            };
            let (model, provider) = match matched {
                Some((m, p)) => (m.to_string(), p.to_string()),
                None => (model_key.clone(), "unknown".to_string()),
            };
            let mut e = Map::new();
            e.insert("model".into(), json!(model));
            e.insert("provider".into(), json!(provider));
            e.insert("account".into(), json!(account));
            e.insert("count".into(), js_num(*count));
            out.push(Value::Object(e));
        }
    }
    Some(Value::Array(out))
}

/// Meta teks harian: falsy -> None (rantai cadangan JS),
/// teks -> Some, truthy bukan teks = fallback.
fn meta_text(map: &Map<String, Value>, field: &str) -> Option<Option<String>> {
    match map.get(field) {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Some(None),
        Some(Value::String(s)) if s.is_empty() => Some(None),
        Some(Value::String(s)) => Some(Some(s.clone())),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(None),
        Some(_) => None,
    }
}

/// Objek byX harian: absen/falsy -> kosong, objek ->
/// entri urutan JS, truthy bukan objek = fallback.
fn day_entries<'a>(
    day: &'a Map<String, Value>,
    field: &str,
) -> Option<Vec<(&'a String, &'a Map<String, Value>)>> {
    match day.get(field) {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Some(Vec::new()),
        Some(Value::String(s)) if s.is_empty() => Some(Vec::new()),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(Vec::new()),
        Some(Value::Object(map)) => {
            let mut out = Vec::with_capacity(map.len());
            for (k, v) in js_entries(map) {
                out.push((k, v.as_object()?));
            }
            Some(out)
        }
        Some(_) => None,
    }
}

fn entry_counter(map: &Map<String, Value>) -> Option<Counter> {
    Some(Counter {
        requests: daily_field_num(map, "requests")?,
        prompt: daily_field_num(map, "promptTokens")?,
        completion: daily_field_num(map, "completionTokens")?,
        cached: daily_field_num(map, "cachedTokens")?,
        cost: daily_field_num(map, "cost")?,
    })
}

/// parseJson(data, {}) harian: luar None = fallback,
/// dalam None = bukan objek (nol semua persis JS).
fn parse_day(v: &SqlScalar) -> Option<Option<Map<String, Value>>> {
    match v {
        SqlScalar::Null => Some(None),
        SqlScalar::Text(s) => {
            if json_depth(s) > 100 || has_lone_surrogate_escape(s) || has_overflow_number(s) {
                return None;
            }
            match serde_json::from_str::<Value>(s) {
                Err(_) => Some(None),
                Ok(Value::Object(map)) => Some(Some(map)),
                Ok(_) => Some(None),
            }
        }
        _ => None,
    }
}

pub struct StatsInput<'a> {
    pub period: &'a str,
    pub now_ms: i64,
    pub state: &'a Value,
    pub connections: &'a [StatsConnectionRow],
    pub nodes: &'a [NameRow],
    pub recent: &'a [StatsHistoryRow],
    pub last10: &'a [StatsHistoryRow],
    pub daily: Option<&'a [ChartDailyRow]>,
    pub overlay: Option<&'a [StatsHistoryRow]>,
    pub live: Option<&'a [StatsHistoryRow]>,
}

pub fn stats_response(input: &StatsInput) -> Option<Value> {
    let state = parse_state(input.state)?;
    let connections = connection_map(input.connections)?;
    let nodes = node_map(input.nodes)?;
    let recent = recent_requests(input.recent)?;
    let last10 = last10_minutes(input.last10, input.now_ms)?;
    let active = active_requests(&state, &connections)?;

    let mut totals = Counter::default();
    let mut by_provider = BucketMap::default();
    let mut by_model = BucketMap::default();
    let mut by_account = BucketMap::default();
    let mut by_api_key = BucketMap::default();
    let mut by_endpoint = BucketMap::default();

    if matches!(input.period, "today" | "24h") {
        let rows = input.live?;
        for row in rows {
            let SqlScalar::Text(ts) = &row.timestamp else {
                return None;
            };
            let ts_ms = parse_iso_ms(ts)?;
            let provider = text_or_null(&row.provider)?;
            let model = text_or_null(&row.model)?;
            let conn_id = text_or_null(&row.connection_id)?;
            let api_key = text_or_null(&row.api_key)?;
            let endpoint_raw = text_or_null(&row.endpoint)?;
            let tokens = parse_tokens(&row.tokens)?;
            let prompt = match token_field(&tokens, &["prompt_tokens", "input_tokens"])? {
                Some(v) => v,
                None => chart_num(&row.prompt_tokens)?,
            };
            let completion = match token_field(&tokens, &["completion_tokens", "output_tokens"])? {
                Some(v) => v,
                None => chart_num(&row.completion_tokens)?,
            };
            let cached =
                token_field(&tokens, &["cached_tokens", "cache_read_input_tokens"])?.unwrap_or(0.0);
            let cost = chart_num(&row.cost)?;
            let vals = Counter {
                requests: 1.0,
                prompt,
                completion,
                cached,
                cost,
            };
            totals.prompt += prompt;
            totals.completion += completion;
            totals.cached += cached;
            totals.cost += cost;

            let model_template = model.clone().unwrap_or_else(|| "null".to_string());
            let provider_str = provider.clone().unwrap_or_default();
            let display = provider_display(&nodes, provider.as_deref())?;
            let model_value = model.clone().map(Value::String).unwrap_or(Value::Null);

            let prov_key = provider.clone().unwrap_or_else(|| "null".to_string());
            by_provider
                .entry(&prov_key, Vec::new(), None)?
                .counter
                .add(&vals);

            let model_key = if provider_str.is_empty() {
                model_template.clone()
            } else {
                format!("{model_template} ({provider_str})")
            };
            let e = by_model.entry(
                &model_key,
                vec![
                    ("rawModel".into(), model_value.clone()),
                    ("provider".into(), display.clone()),
                ],
                Some(ts.clone()),
            )?;
            e.counter.add(&vals);
            if let Some(last) = &e.last_used {
                if ts_ms > parse_iso_ms(last)? {
                    e.last_used = Some(ts.clone());
                }
            }

            if let Some(conn) = conn_id.filter(|s| !s.is_empty()) {
                if inherited(&conn) {
                    return None;
                }
                let account = account_name(&connections, &conn)?;
                let account_key = format!(
                    "{} ({} - {})",
                    model_template,
                    provider.as_deref().unwrap_or("null"),
                    account
                );
                let e = by_account.entry(
                    &account_key,
                    vec![
                        ("rawModel".into(), model_value.clone()),
                        ("provider".into(), display.clone()),
                        ("connectionId".into(), json!(conn)),
                        ("accountName".into(), json!(account)),
                    ],
                    Some(ts.clone()),
                )?;
                e.counter.add(&vals);
                if let Some(last) = &e.last_used {
                    if ts_ms > parse_iso_ms(last)? {
                        e.last_used = Some(ts.clone());
                    }
                }
            }

            match api_key.filter(|s| !s.is_empty()) {
                Some(raw_key) => {
                    let trimmed = js_trim(&raw_key);
                    let masked = mask_api_key(Some(&trimmed))?;
                    let key_name = match &masked {
                        Some(m) => m.clone(),
                        None => format!("{}...", utf16_slice(&raw_key, 0, Some(8))?),
                    };
                    let bucket = bucket_key(&raw_key, &model_template, &provider_str);
                    let e = by_api_key.entry(
                        &bucket,
                        vec![
                            ("rawModel".into(), model_value.clone()),
                            ("provider".into(), display.clone()),
                            (
                                "apiKeyMasked".into(),
                                masked.clone().map(Value::String).unwrap_or(Value::Null),
                            ),
                            ("keyName".into(), json!(key_name)),
                            (
                                "apiKeyKey".into(),
                                masked.map(Value::String).unwrap_or(Value::Null),
                            ),
                        ],
                        Some(ts.clone()),
                    )?;
                    e.counter.add(&vals);
                    if let Some(last) = &e.last_used {
                        if ts_ms > parse_iso_ms(last)? {
                            e.last_used = Some(ts.clone());
                        }
                    }
                }
                None => {
                    let e = by_api_key.entry(
                        "local-no-key",
                        vec![
                            ("rawModel".into(), model_value.clone()),
                            ("provider".into(), display.clone()),
                            ("apiKeyMasked".into(), Value::Null),
                            ("keyName".into(), json!("Local (No API Key)")),
                            ("apiKeyKey".into(), json!("local-no-key")),
                        ],
                        Some(ts.clone()),
                    )?;
                    e.counter.add(&vals);
                    if let Some(last) = &e.last_used {
                        if ts_ms > parse_iso_ms(last)? {
                            e.last_used = Some(ts.clone());
                        }
                    }
                }
            }

            let endpoint = endpoint_raw
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Unknown".to_string());
            let ep_key = format!(
                "{}|{}|{}",
                endpoint,
                model_template,
                if provider_str.is_empty() {
                    "unknown"
                } else {
                    &provider_str
                }
            );
            let e = by_endpoint.entry(
                &ep_key,
                vec![
                    ("endpoint".into(), json!(endpoint)),
                    ("rawModel".into(), model_value),
                    ("provider".into(), display),
                ],
                Some(ts.clone()),
            )?;
            e.counter.add(&vals);
            if let Some(last) = &e.last_used {
                if ts_ms > parse_iso_ms(last)? {
                    e.last_used = Some(ts.clone());
                }
            }
        }
    } else {
        let day_rows = input.daily?;
        let mut seen_days: HashSet<String> = HashSet::new();
        for row in day_rows {
            let SqlScalar::Text(date_key) = &row.date_key else {
                return None;
            };
            canonical_date_key_days(date_key)?;
            if !seen_days.insert(date_key.clone()) {
                return None;
            }
            let Some(day) = parse_day(&row.data)? else {
                continue;
            };
            totals.prompt += daily_field_num(&day, "promptTokens")?;
            totals.completion += daily_field_num(&day, "completionTokens")?;
            totals.cached += daily_field_num(&day, "cachedTokens")?;
            totals.cost += daily_field_num(&day, "cost")?;

            for (prov, p) in day_entries(&day, "byProvider")? {
                let vals = entry_counter(p)?;
                by_provider
                    .entry(prov, Vec::new(), None)?
                    .counter
                    .add(&vals);
            }
            for (mk, m) in day_entries(&day, "byModel")? {
                let vals = entry_counter(m)?;
                let raw_model = meta_text(m, "rawModel")?
                    .unwrap_or_else(|| mk.split('|').next().unwrap_or("").to_string());
                let provider = meta_text(m, "provider")?
                    .or_else(|| mk.split('|').nth(1).map(str::to_string))
                    .unwrap_or_default();
                let display = provider_display(&nodes, Some(&provider))?;
                let stats_key = if provider.is_empty() {
                    raw_model.clone()
                } else {
                    format!("{raw_model} ({provider})")
                };
                let e = by_model.entry(
                    &stats_key,
                    vec![
                        ("rawModel".into(), json!(raw_model)),
                        ("provider".into(), display),
                    ],
                    Some(date_key.clone()),
                )?;
                e.counter.add(&vals);
                if let Some(last) = &e.last_used {
                    if js_str_gt(date_key, last) {
                        e.last_used = Some(date_key.clone());
                    }
                }
            }
            for (conn_id, a) in day_entries(&day, "byAccount")? {
                let vals = entry_counter(a)?;
                if inherited(conn_id) {
                    return None;
                }
                let raw_model = meta_text(a, "rawModel")?.unwrap_or_default();
                let provider = meta_text(a, "provider")?.unwrap_or_default();
                let display = provider_display(&nodes, Some(&provider))?;
                let account = account_name(&connections, conn_id)?;
                let account_key = format!("{raw_model} ({provider} - {account})");
                let e = by_account.entry(
                    &account_key,
                    vec![
                        ("rawModel".into(), json!(raw_model)),
                        ("provider".into(), display),
                        ("connectionId".into(), json!(conn_id)),
                        ("accountName".into(), json!(account)),
                    ],
                    Some(date_key.clone()),
                )?;
                e.counter.add(&vals);
                if let Some(last) = &e.last_used {
                    if js_str_gt(date_key, last) {
                        e.last_used = Some(date_key.clone());
                    }
                }
            }
            for (_, ak) in day_entries(&day, "byApiKey")? {
                let vals = entry_counter(ak)?;
                let raw_model = meta_text(ak, "rawModel")?.unwrap_or_default();
                let provider = meta_text(ak, "provider")?.unwrap_or_default();
                let display = provider_display(&nodes, Some(&provider))?;
                // ak.apiKey ? ak.apiKey.trim() : null; truthy
                // bukan teks melempar di JS -> fallback.
                let api_key_val = match ak.get("apiKey") {
                    None | Some(Value::Null) | Some(Value::Bool(false)) => None,
                    Some(Value::String(s)) if s.is_empty() => None,
                    Some(Value::Number(n)) if n.as_f64() == Some(0.0) => None,
                    Some(Value::String(s)) => {
                        let trimmed = js_trim(s);
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed)
                        }
                    }
                    Some(_) => return None,
                };
                let masked = mask_api_key(api_key_val.as_deref())?;
                let key_name = match (&api_key_val, &masked) {
                    (Some(_), Some(m)) => m.clone(),
                    (Some(v), None) => format!("{}...", utf16_slice(v, 0, Some(8))?),
                    _ => "Local (No API Key)".to_string(),
                };
                let api_key_key = masked.clone().unwrap_or_else(|| "local-no-key".to_string());
                let bucket = match &api_key_val {
                    Some(v) => bucket_key(v, &raw_model, &provider),
                    None => "local-no-key".to_string(),
                };
                let e = by_api_key.entry(
                    &bucket,
                    vec![
                        ("rawModel".into(), json!(raw_model)),
                        ("provider".into(), display),
                        (
                            "apiKeyMasked".into(),
                            masked.map(Value::String).unwrap_or(Value::Null),
                        ),
                        ("keyName".into(), json!(key_name)),
                        ("apiKeyKey".into(), json!(api_key_key)),
                    ],
                    Some(date_key.clone()),
                )?;
                e.counter.add(&vals);
                if let Some(last) = &e.last_used {
                    if js_str_gt(date_key, last) {
                        e.last_used = Some(date_key.clone());
                    }
                }
            }
            for (ep_key, ep) in day_entries(&day, "byEndpoint")? {
                let vals = entry_counter(ep)?;
                let endpoint = meta_text(ep, "endpoint")?
                    .or_else(|| ep_key.split('|').next().map(str::to_string))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Unknown".to_string());
                let raw_model = meta_text(ep, "rawModel")?.unwrap_or_default();
                let provider = meta_text(ep, "provider")?.unwrap_or_default();
                let display = provider_display(&nodes, Some(&provider))?;
                let e = by_endpoint.entry(
                    ep_key,
                    vec![
                        ("endpoint".into(), json!(endpoint)),
                        ("rawModel".into(), json!(raw_model)),
                        ("provider".into(), display),
                    ],
                    Some(date_key.clone()),
                )?;
                e.counter.add(&vals);
                if let Some(last) = &e.last_used {
                    if js_str_gt(date_key, last) {
                        e.last_used = Some(date_key.clone());
                    }
                }
            }
        }

        // Overlay lastUsed presisi dari history.
        let overlay_rows = input.overlay?;
        for row in overlay_rows {
            let SqlScalar::Text(ts) = &row.timestamp else {
                return None;
            };
            let ts_ms = parse_iso_ms(ts)?;
            let provider = text_or_null(&row.provider)?;
            let model = text_or_null(&row.model)?;
            let conn_id = text_or_null(&row.connection_id)?;
            let api_key = text_or_null(&row.api_key)?;
            let endpoint_raw = text_or_null(&row.endpoint)?;
            let model_template = model.clone().unwrap_or_else(|| "null".to_string());
            let provider_str = provider.clone().unwrap_or_default();

            let model_key = if provider_str.is_empty() {
                model_template.clone()
            } else {
                format!("{model_template} ({provider_str})")
            };
            if let Some(e) = by_model.get_mut(&model_key) {
                if let Some(last) = &e.last_used {
                    if ts_ms > parse_iso_ms(last)? {
                        e.last_used = Some(ts.clone());
                    }
                }
            }
            if let Some(conn) = conn_id.filter(|s| !s.is_empty()) {
                let account = account_name(&connections, &conn)?;
                let account_key = format!(
                    "{} ({} - {})",
                    model_template,
                    provider.as_deref().unwrap_or("null"),
                    account
                );
                if let Some(e) = by_account.get_mut(&account_key) {
                    if let Some(last) = &e.last_used {
                        if ts_ms > parse_iso_ms(last)? {
                            e.last_used = Some(ts.clone());
                        }
                    }
                }
            }
            let api_bucket = match api_key.filter(|s| !s.is_empty()) {
                Some(raw_key) => bucket_key(&raw_key, &model_template, &provider_str),
                None => "local-no-key".to_string(),
            };
            if let Some(e) = by_api_key.get_mut(&api_bucket) {
                if let Some(last) = &e.last_used {
                    if ts_ms > parse_iso_ms(last)? {
                        e.last_used = Some(ts.clone());
                    }
                }
            }
            let endpoint = endpoint_raw
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Unknown".to_string());
            let ep_key = format!(
                "{}|{}|{}",
                endpoint,
                model_template,
                if provider_str.is_empty() {
                    "unknown"
                } else {
                    &provider_str
                }
            );
            if let Some(e) = by_endpoint.get_mut(&ep_key) {
                if let Some(last) = &e.last_used {
                    if ts_ms > parse_iso_ms(last)? {
                        e.last_used = Some(ts.clone());
                    }
                }
            }
        }
    }

    // totalRequests = Object.values(byProvider).reduce:
    // urutan nilai JS (integer-like dulu) untuk f64.
    let mut total_requests = 0.0f64;
    for (_, entry) in js_ordered(&by_provider.entries) {
        total_requests += entry.counter.requests;
    }

    let mut out = Map::new();
    out.insert("totalRequests".into(), js_num(total_requests));
    out.insert("totalPromptTokens".into(), js_num(totals.prompt));
    out.insert("totalCompletionTokens".into(), js_num(totals.completion));
    out.insert("totalCachedTokens".into(), js_num(totals.cached));
    out.insert("totalCost".into(), js_num(totals.cost));
    out.insert("byProvider".into(), by_provider.render(false));
    out.insert("byModel".into(), by_model.render(true));
    out.insert("byAccount".into(), by_account.render(true));
    out.insert("byApiKey".into(), by_api_key.render(true));
    out.insert("byEndpoint".into(), by_endpoint.render(true));
    out.insert("last10Minutes".into(), last10);
    out.insert("pending".into(), state.pending);
    out.insert("activeRequests".into(), active);
    out.insert("recentRequests".into(), recent);
    out.insert("errorProvider".into(), json!(state.error_provider));
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> Value {
        json!({"v": 1,
               "pending": {"byModel": {"m (p)": 1},
                           "byAccount": {"conn-123456": {"m (p)": 1, "lain": 0}}},
               "errorProvider": "p"})
    }

    #[test]
    fn state_ketat_dan_regex_pending() {
        let s = parse_state(&state()).expect("state sah");
        assert_eq!(s.error_provider, "p");
        // Kunci warisan / count aneh / versi lain = fallback.
        for bad in [
            json!({"v": 2, "pending": {"byModel": {}, "byAccount": {}}, "errorProvider": ""}),
            json!({"v": 1, "pending": {"byModel": {"__proto__": 1}, "byAccount": {}}, "errorProvider": ""}),
            json!({"v": 1, "pending": {"byModel": {"m": -1}, "byAccount": {}}, "errorProvider": ""}),
            json!({"v": 1, "pending": {"byModel": {"m": 1.5}, "byAccount": {}}, "errorProvider": ""}),
            json!({"v": 1, "pending": {"byModel": {}}, "errorProvider": ""}),
            json!({"v": 1, "pending": {"byModel": {}, "byAccount": {}}, "errorProvider": 3}),
        ] {
            assert!(parse_state(&bad).is_none(), "{bad}");
        }
        let conns = HashMap::new();
        let active = active_requests(&s, &conns).expect("active");
        assert_eq!(
            active,
            json!([{"model": "m", "provider": "p",
                    "account": "Account conn-123...", "count": 1}])
        );
    }

    #[test]
    fn mask_dan_trim_js() {
        assert_eq!(mask_api_key(None), Some(None));
        assert_eq!(mask_api_key(Some("")), Some(None));
        assert_eq!(mask_api_key(Some("   ")), Some(Some("***".into())));
        assert_eq!(mask_api_key(Some("\u{00a0}")), Some(Some("***".into())));
        assert_eq!(mask_api_key(Some("  abc  ")), Some(Some("a***".into())));
        assert_eq!(
            mask_api_key(Some("1234567890123")),
            Some(Some("12345678***0123".into()))
        );
        assert_eq!(js_trim("\u{feff} x \u{3000}"), "x");
        // Potongan membelah surrogate pair = fallback.
        let astral = format!("a{}", "😀".repeat(10));
        assert_eq!(mask_api_key(Some(&astral)), None);
    }

    #[test]
    fn urutan_integer_like_js() {
        let map: Map<String, Value> =
            serde_json::from_str(r#"{"b":1,"10":2,"2":3,"a":4,"01":5}"#).unwrap();
        let keys: Vec<&str> = js_entries(&map).iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, ["2", "10", "b", "a", "01"]);
    }
}
