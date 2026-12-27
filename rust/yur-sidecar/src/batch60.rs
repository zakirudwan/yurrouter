//! Batch API #60: GET /api/combos/health read-only
//! (docs/rust-batch60-combos-health.md).
//!
//! Cermin persis:
//! - `src/app/api/combos/health/route.js` (GET): agregasi satu panggilan
//!   health matrix 24h + usage hari ini + key aktif + combo terdaftar;
//! - `src/lib/yur/healthCollector.js` (`getHealthMatrix({range:"24h"})`,
//!   `aggregateRollupRows`, `classifyModelHealth`, `sinceBucketHourOf`);
//! - `src/sse/services/model.js` (`getComboExpansion`);
//! - `src/sse/services/comboSteps.js` (`normalizeStep`, `expandComboSteps`,
//!   `expandComboByName`, `canonicalProviderId`, `COMBO_MAX_DEPTH` 3,
//!   `COMBO_MAX_MEMBERS` 50, `COMBO_EXPAND_TIMEOUT_MS` 5000);
//! - `src/lib/yur/quotaPool.js` (`resolveQuotaSharedMembers`);
//! - `src/lib/yur/scanGuard.js` (`isQuarantinedValue`, `isMaskingBlockedRow`,
//!   `maskingRowFor`, `filterMaskedModelStrings`) + `open-sse/services/model.js`
//!   (`parseModel`, `MEDIA_ONLY_ALIASES`);
//! - `src/lib/db/repos/combosRepo.js` (`rowToCombo`), `apiKeysRepo.js`
//!   (`rowToKey` hanya `isActive`), `freePoolRepo.js` (`rowToEntry`),
//!   `usageRepo.js` (`getUsageStats("today")` total empat field).
//!
//! Hanya GET read-only, tanpa jaringan dan tanpa menulis file. Nilai yang
//! tidak bisa dicerminkan persis -> None = fallback Node utuh (route Node
//! mengembalikan respons persis, termasuk 500 bila getHealthMatrix melempar).

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use yur_db::{HealthRollupRow, StatsHistoryRow};

use crate::api::js_truthy;
use crate::catalog;
use crate::health;
use crate::mitm_mfa_freepool::js_number_value;
use crate::models_mut::js_trim;
use crate::pricing::parse_js_json;
use crate::usage::{js_number, INHERITED_KEYS};
use crate::usage_stats::today_totals;

pub const COMBO_MAX_DEPTH: usize = 3;
pub const COMBO_MAX_MEMBERS: usize = 50;
pub const COMBO_EXPAND_TIMEOUT_MS: u64 = 5000;

/// `MEDIA_ONLY_ALIASES` open-sse/services/model.js (dipakai `parseModel`
/// core di maskingRowFor).
const MEDIA_ONLY_ALIASES: [(&str, &str); 5] = [
    ("el", "elevenlabs"),
    ("jina", "jina-ai"),
    ("jina-ai", "jina-ai"),
    ("polly", "aws-polly"),
    ("aws-polly", "aws-polly"),
];

/// Sumber baris DB untuk freeCatalog / masking: membedakan error query
/// (JS `.catch` -> kosong / tanpa masking) dari bentuk tak tercerminkan
/// (fallback Node).
pub enum ValueRows {
    Rows(Vec<Value>),
    Empty,
    Fallback,
}

pub struct ComboHealthInput<'a> {
    pub health_rows: &'a [HealthRollupRow],
    pub combo_rows: &'a [Value],
    pub key_rows: &'a [Value],
    /// None = query usage error (JS `.catch(() => null)` -> total nol).
    pub usage_rows: Option<&'a [StatsHistoryRow]>,
    pub free_catalog_rows: &'a ValueRows,
    pub masking_rows: &'a ValueRows,
}

/// `comboStatus(members)` route.js.
fn combo_status(members: &[Member]) -> &'static str {
    let with_data: Vec<&Member> = members.iter().filter(|m| m.status != "idle").collect();
    if with_data.is_empty() {
        return "idle";
    }
    let errors = with_data.iter().filter(|m| m.status == "error").count();
    let bad = with_data
        .iter()
        .filter(|m| m.status == "error" || m.status == "degraded")
        .count();
    if errors == with_data.len() {
        return "down";
    }
    if bad > 0 {
        return "degraded";
    }
    "healthy"
}

struct Member {
    model: String,
    status: &'static str,
    requests: f64,
    successes: f64,
    success_rate: Option<f64>,
}

#[derive(Clone)]
struct HealthItem {
    status: &'static str,
    requests: f64,
    successes: f64,
    success_rate: Option<f64>,
}

/// String(v) untuk scalar SQLite/JSON. None = non-scalar.
fn js_scalar_string(v: &Value) -> Option<String> {
    match v {
        Value::Null => Some("null".to_string()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()).map(js_number),
        Value::String(s) => Some(s.clone()),
        _ => None,
    }
}

/// `parseJson(v, [])` untuk kolom models: null -> [], string JSON ->
/// parsed (rusak -> []), non-string -> nilai apa adanya. None = JSON valid
/// di JS tapi tidak dicerminkan serde -> fallback Node.
fn parse_models_col(v: Option<&Value>) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(json!([])),
        Some(Value::String(s)) => match parse_js_json(s)? {
            None => Some(json!([])),
            Some(parsed) => Some(parsed),
        },
        Some(other) => Some(other.clone()),
    }
}

struct Combo<'a> {
    row: &'a Value,
    name_key: String,
    models: Value,
}

/// JS `entry && typeof entry === "object"` (array juga object).
fn as_js_object(v: &Value) -> Option<&Map<String, Value>> {
    match v {
        Value::Object(m) => Some(m),
        _ => None,
    }
}

enum Step {
    Skip,
    Model(String),
    ComboRef(String),
    Wildcard,
}

/// `normalizeStep(entry)` comboSteps.js; warning tidak memengaruhi output
/// route (keduanya skip).
fn normalize_step(raw: &Value) -> Step {
    if let Value::String(s) = raw {
        let model = js_trim(s);
        if model.is_empty() {
            return Step::Skip;
        }
        return Step::Model(model.to_string());
    }
    let Some(obj) = as_js_object(raw) else {
        return Step::Skip;
    };
    let ty = obj.get("type").and_then(Value::as_str);
    match ty {
        Some("model") => {
            if let Some(Value::String(s)) = obj.get("model") {
                let trimmed = js_trim(s);
                if !trimmed.is_empty() {
                    return Step::Model(trimmed.to_string());
                }
            }
            Step::Skip
        }
        Some("combo-ref") => {
            if let Some(Value::String(s)) = obj.get("combo") {
                let trimmed = js_trim(s);
                if !trimmed.is_empty() {
                    return Step::ComboRef(trimmed.to_string());
                }
            }
            Step::Skip
        }
        Some("wildcard") => {
            if let Some(Value::String(s)) = obj.get("pattern") {
                if !js_trim(s).is_empty() {
                    return Step::Wildcard;
                }
            }
            Step::Skip
        }
        _ => Step::Skip,
    }
}

fn is_truthy(v: Option<&Value>) -> bool {
    js_truthy(v)
}

struct WalkState<'a> {
    combos: &'a [Combo<'a>],
    by_name: HashMap<String, usize>,
    members: Vec<String>,
    seen: std::collections::HashSet<String>,
    deadline: Instant,
}

/// `expandComboSteps` walk; None = fallback Node (wildcard / bentuk tak
/// tercerminkan).
fn walk_steps(
    steps_value: &Value,
    path: &[String],
    depth: usize,
    state: &mut WalkState<'_>,
) -> Option<()> {
    let steps: &[Value] = match steps_value {
        Value::Null => &[],
        Value::Bool(false) => &[],
        Value::Number(n) if n.as_f64() == Some(0.0) => &[],
        Value::String(s) if s.is_empty() => &[],
        Value::Array(a) => a,
        // truthy non-array: JS melempar (number/object) atau iterasi
        // karakter (string) -> bentuk tidak dicerminkan, fallback.
        _ => return None,
    };
    for raw in steps {
        if state.members.len() >= COMBO_MAX_MEMBERS {
            return Some(());
        }
        if Instant::now() > state.deadline {
            return Some(());
        }
        match normalize_step(raw) {
            Step::Skip => continue,
            Step::Model(m) => {
                let key = m.to_lowercase();
                if state.seen.insert(key) {
                    state.members.push(m);
                }
            }
            Step::Wildcard => {
                // Wildcard butuh resolusi universe live (koneksi, katalog,
                // health map, registry) -> tidak di-port di batch ini.
                return None;
            }
            Step::ComboRef(target) => {
                let tkey = target.to_lowercase();
                if path.contains(&tkey) {
                    continue;
                }
                if depth + 1 > COMBO_MAX_DEPTH {
                    continue;
                }
                let Some(&idx) = state.by_name.get(&tkey) else {
                    continue;
                };
                let target_combo = &state.combos[idx];
                let kind = target_combo.row.get("kind");
                if is_truthy(kind) && kind.and_then(Value::as_str) != Some("llm") {
                    continue;
                }
                let mut next_path = path.to_vec();
                next_path.push(tkey);
                walk_steps(&target_combo.models, &next_path, depth + 1, state)?;
            }
        }
    }
    Some(())
}

fn expand_combo_steps(
    models: &Value,
    combos: &[Combo<'_>],
    by_name: HashMap<String, usize>,
    owner_name: &str,
) -> Option<Vec<String>> {
    let deadline = Instant::now() + Duration::from_millis(COMBO_EXPAND_TIMEOUT_MS);
    let mut state = WalkState {
        combos,
        by_name,
        members: Vec::new(),
        seen: std::collections::HashSet::new(),
        deadline,
    };
    let path = vec![owner_name.to_lowercase()];
    walk_steps(models, &path, 0, &mut state)?;
    Some(state.members)
}

fn media_only_alias(provider: &str) -> Option<&'static str> {
    MEDIA_ONLY_ALIASES
        .iter()
        .find(|(k, _)| *k == provider)
        .map(|(_, v)| *v)
}

/// `parseModel` open-sse/services/model.js (core, tanpa LOCAL_PROVIDER_ALIASES)
/// lalu `maskingMap.get(`${provider}/${model}`)` di maskingRowFor.
fn masking_lookup<'a>(
    model_str: &str,
    map: &'a HashMap<String, &'a Value>,
) -> Option<Option<&'a Value>> {
    if let Some(row) = map.get(model_str) {
        return Some(Some(*row));
    }
    let Some(slash) = model_str.find('/') else {
        return Some(None);
    };
    let provider_alias = &model_str[..slash];
    let model = &model_str[slash + 1..];
    // Object ALIAS_TO_PROVIDER_ID di open-sse/services/model.js memakai
    // plain object: kunci warisan Object.prototype menghasilkan function
    // bawaan prototipe -> tidak dicerminkan, fallback.
    if INHERITED_KEYS.contains(&provider_alias) {
        return None;
    }
    let provider = media_only_alias(provider_alias)
        .map(str::to_string)
        .unwrap_or_else(|| catalog::canonical_provider_id(provider_alias));
    if provider.is_empty() || model.is_empty() {
        return Some(None);
    }
    let key = format!("{provider}/{model}");
    Some(map.get(&key).copied())
}

fn is_quarantined(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Number(n)) => n.as_f64() == Some(1.0),
        Some(Value::String(s)) => s == "1",
        Some(Value::Bool(true)) => true,
        _ => false,
    }
}

fn is_masking_blocked(row: &Value) -> bool {
    let verdict = row.get("verdict");
    verdict == Some(&Value::String("palsu".to_string())) || is_quarantined(row.get("quarantined"))
}

/// `resolveQuotaSharedMembers(slug)`: None = fallback Node.
fn resolve_quota_shared_members(
    slug: &str,
    free_catalog_rows: &ValueRows,
    masking_rows: &ValueRows,
) -> Option<Vec<String>> {
    if slug.is_empty() {
        return Some(Vec::new());
    }
    let (raw_provider, rest) = match slug.split_once('/') {
        Some((p, r)) => (p, Some(r)),
        None => (slug, None),
    };
    let provider = catalog::canonical_provider_id(raw_provider);
    let model_filter = rest.filter(|r| !r.is_empty());
    let catalog: &[Value] = match free_catalog_rows {
        ValueRows::Rows(rows) => rows,
        ValueRows::Empty => &[],
        ValueRows::Fallback => return None,
    };
    let mut members: Vec<String> = Vec::new();
    for row in catalog {
        // SQL: WHERE provider = ? AND status = 'active'. Kolom TEXT
        // SQLite; nilai non-teks tidak cocok dengan binding teks.
        let prov_val = row.get("provider");
        if prov_val != Some(&Value::String(provider.clone())) {
            continue;
        }
        if row.get("status") != Some(&Value::String("active".to_string())) {
            continue;
        }
        let routable = match row.get("routable") {
            Some(Value::Number(n)) if n.as_f64() == Some(1.0) => true,
            Some(Value::Bool(true)) => true,
            _ => false,
        };
        if !routable {
            continue;
        }
        if let Some(filter) = model_filter {
            if row.get("modelId") != Some(&Value::String(filter.to_string())) {
                continue;
            }
        }
        let provider_s = js_scalar_string(prov_val?)?;
        let model_s = js_scalar_string(row.get("modelId")?)?;
        members.push(format!("{provider_s}/{model_s}"));
    }
    if members.is_empty() {
        return Some(members);
    }
    // Masking: getMaskingStatusMapSync error -> catch -> anggota apa adanya.
    let mask_slice: &[Value] = match masking_rows {
        ValueRows::Rows(rows) => rows,
        ValueRows::Empty => return Some(members),
        ValueRows::Fallback => return None,
    };
    let mut map: HashMap<String, &Value> = HashMap::new();
    for row in mask_slice {
        let provider_s = js_scalar_string(row.get("provider")?)?;
        let model_s = js_scalar_string(row.get("model")?)?;
        let key = format!("{provider_s}/{model_s}");
        // SELECT * tanpa ORDER BY di JS: duplikat kunci = urutan tak
        // tentu -> fallback Node.
        if map.insert(key, row).is_some() {
            return None;
        }
    }
    let mut kept = Vec::with_capacity(members.len());
    for member in members {
        let row = masking_lookup(&member, &map)?;
        let blocked = row.is_some_and(is_masking_blocked);
        if !blocked {
            kept.push(member);
        }
    }
    Some(kept)
}

/// `getComboExpansion(combo.name, {})` -> daftar anggota string.
/// None = fallback Node.
fn combo_expansion(
    name: &str,
    combos: &[Combo<'_>],
    by_name: &HashMap<String, usize>,
    free_catalog_rows: &ValueRows,
    masking_rows: &ValueRows,
) -> Option<Vec<String>> {
    if name.is_empty() {
        return Some(Vec::new());
    }
    if name.starts_with("quotaShared-") && !name.contains('/') {
        let slug = &name["quotaShared-".len()..];
        return resolve_quota_shared_members(slug, free_catalog_rows, masking_rows);
    }
    if name.contains('/') {
        return Some(Vec::new());
    }
    // expandComboByName: `combos.find(c => c?.name === name)` (case-sensitive,
    // urutan getCombos createdAt ASC). Bila tak ada -> getComboByName -> null.
    let Some(combo) = combos
        .iter()
        .find(|c| c.row.get("name").and_then(Value::as_str) == Some(name))
    else {
        return Some(Vec::new());
    };
    expand_combo_steps(&combo.models, combos, by_name.clone(), name)
}

struct TodayOut {
    requests: Value,
    tokens: Value,
    cost: Value,
}

/// Respons GET /api/combos/health. None = fallback Node utuh.
pub fn combos_health_response(input: &ComboHealthInput<'_>) -> Option<Value> {
    // 1. Health map 24h dari yurHealthRollup.
    let parsed = health::parse_rows(input.health_rows)?;
    let summaries = health::model_health_summaries(&parsed)?;
    let mut health_by_key: HashMap<String, HealthItem> = HashMap::new();
    for s in summaries {
        let key = format!("{}/{}", s.provider, s.model);
        if health_by_key
            .insert(
                key,
                HealthItem {
                    status: s.status,
                    requests: s.requests,
                    successes: s.successes,
                    success_rate: s.success_rate,
                },
            )
            .is_some()
        {
            // Tabrakan kunci `${provider}/${model}`: urutan pemenang di
            // health matrix JS bergantung sort skor; tidak dicerminkan.
            return None;
        }
    }

    // 2. Combos: rowToCombo (models parseJson(models, [])) + nama key lower.
    let mut combos: Vec<Combo<'_>> = Vec::with_capacity(input.combo_rows.len());
    for row in input.combo_rows {
        let models = parse_models_col(row.get("models"))?;
        let name = match row.get("name") {
            None => "undefined".to_string(),
            Some(v) => js_scalar_string(v)?,
        };
        combos.push(Combo {
            row,
            name_key: name.to_lowercase(),
            models,
        });
    }
    // byName: iterasi urutan combos, kunci terakhir menang.
    let mut by_name: HashMap<String, usize> = HashMap::new();
    for (i, c) in combos.iter().enumerate() {
        by_name.insert(c.name_key.clone(), i);
    }
    let llm_combos: Vec<&Combo<'_>> = combos
        .iter()
        .filter(|c| {
            let kind = c.row.get("kind");
            !is_truthy(kind) || kind == Some(&Value::String("llm".to_string()))
        })
        .collect();

    // 3. Per combo: ekspansi + petakan health.
    let mut out_combos: Vec<Value> = Vec::with_capacity(llm_combos.len());
    let mut troubled_count = 0usize;
    for combo in &llm_combos {
        let name_value = combo.row.get("name").cloned().unwrap_or(Value::Null);
        // getComboExpansion hanya jalan untuk name string non-empty;
        // combo dengan nama non-string -> null -> members [].
        let members: Vec<Member> = match name_value.as_str() {
            None => Vec::new(),
            Some(name) => {
                let expansion = combo_expansion(
                    name,
                    &combos,
                    &by_name,
                    input.free_catalog_rows,
                    input.masking_rows,
                )?;
                expansion
                    .iter()
                    .map(|model_str| {
                        let (provider, rest) = match model_str.split_once('/') {
                            Some((p, r)) => (p, r),
                            None => (model_str.as_str(), ""),
                        };
                        let canonical =
                            format!("{}/{}", catalog::canonical_provider_id(provider), rest);
                        let h = health_by_key
                            .get(&canonical)
                            .or_else(|| health_by_key.get(model_str));
                        match h {
                            Some(h) => Member {
                                model: model_str.clone(),
                                status: h.status,
                                requests: h.requests,
                                successes: h.successes,
                                success_rate: h.success_rate,
                            },
                            None => Member {
                                model: model_str.clone(),
                                status: "idle",
                                requests: 0.0,
                                successes: 0.0,
                                success_rate: None,
                            },
                        }
                    })
                    .collect()
            }
        };
        let requests24h: f64 = members.iter().map(|m| m.requests).sum();
        let successes24h: f64 = members.iter().map(|m| m.successes).sum();
        let success_rate = if requests24h > 0.0 {
            Some(successes24h / requests24h)
        } else {
            None
        };
        let status = combo_status(&members);
        if status == "degraded" || status == "down" {
            troubled_count += 1;
        }
        let worst_member = members
            .iter()
            .find(|m| m.status == "error")
            .or_else(|| members.iter().find(|m| m.status == "degraded"))
            .map(|m| m.model.clone())
            .filter(|m| !m.is_empty())
            .map(Value::String)
            .unwrap_or(Value::Null);
        let member_values: Vec<Value> = members
            .iter()
            .map(|m| {
                let mut o = Map::new();
                o.insert("model".into(), Value::String(m.model.clone()));
                o.insert("status".into(), Value::String(m.status.to_string()));
                o.insert("requests".into(), js_number_value(m.requests)?);
                o.insert("successes".into(), js_number_value(m.successes)?);
                o.insert(
                    "successRate".into(),
                    match m.success_rate {
                        Some(v) => js_number_value(v)?,
                        None => Value::Null,
                    },
                );
                Some(Value::Object(o))
            })
            .collect::<Option<Vec<Value>>>()?;
        let mut o = Map::new();
        o.insert("name".into(), name_value);
        o.insert("status".into(), Value::String(status.to_string()));
        o.insert("members".into(), Value::Array(member_values));
        o.insert("requests24h".into(), js_number_value(requests24h)?);
        o.insert("successes24h".into(), js_number_value(successes24h)?);
        o.insert(
            "successRate".into(),
            match success_rate {
                Some(v) => js_number_value(v)?,
                None => Value::Null,
            },
        );
        o.insert("worstMember".into(), worst_member);
        out_combos.push(Value::Object(o));
    }

    // 4. activeKeys: rowToKey isActive = row.isActive === 1 || === true;
    // route menghitung isActive !== false = baris aktif.
    let mut active_keys = 0usize;
    for row in input.key_rows {
        let active = matches!(row.get("isActive"), Some(Value::Number(n)) if n.as_f64() == Some(1.0))
            || matches!(row.get("isActive"), Some(Value::Bool(true)));
        if active {
            active_keys += 1;
        }
    }

    // 5. today: getUsageStats("today").catch(() => null).
    let today = match input.usage_rows {
        None => TodayOut {
            requests: json!(0),
            tokens: json!(0),
            cost: json!(0),
        },
        Some(rows) => {
            let totals = today_totals(rows)?;
            let tokens = totals.prompt_tokens + totals.completion_tokens;
            if !tokens.is_finite() {
                return None;
            }
            TodayOut {
                requests: js_number_value(totals.requests)?,
                tokens: js_number_value(tokens)?,
                cost: js_number_value(totals.cost)?,
            }
        }
    };

    // 6. Urutan kunci respons persis route.js.
    let mut today_map = Map::new();
    today_map.insert("requests".into(), today.requests);
    today_map.insert("tokens".into(), today.tokens);
    today_map.insert("cost".into(), today.cost);

    let mut out = Map::new();
    out.insert("today".into(), Value::Object(today_map));
    out.insert("activeKeys".into(), json!(active_keys));
    out.insert("totalCombos".into(), json!(llm_combos.len()));
    out.insert("troubledCount".into(), json!(troubled_count));
    out.insert("combos".into(), Value::Array(out_combos));
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use yur_db::SqlScalar;

    fn health_row(
        provider: &str,
        model: &str,
        bucket: i64,
        requests: i64,
        successes: i64,
        last_status: Option<&str>,
    ) -> HealthRollupRow {
        HealthRollupRow {
            provider: SqlScalar::Text(provider.into()),
            model: SqlScalar::Text(model.into()),
            source: SqlScalar::Text("traffic".into()),
            bucket_hour: SqlScalar::Integer(bucket),
            requests: SqlScalar::Integer(requests),
            successes: SqlScalar::Integer(successes),
            failures: SqlScalar::Integer(requests - successes),
            latency_sum_ms: SqlScalar::Integer(0),
            latency_count: SqlScalar::Integer(0),
            lat_lt_500: SqlScalar::Integer(0),
            lat_lt_1000: SqlScalar::Integer(0),
            lat_lt_2000: SqlScalar::Integer(0),
            lat_lt_5000: SqlScalar::Integer(0),
            lat_lt_15000: SqlScalar::Integer(0),
            lat_gte_15000: SqlScalar::Integer(0),
            last_error: SqlScalar::Null,
            last_status: match last_status {
                Some(s) => SqlScalar::Text(s.into()),
                None => SqlScalar::Null,
            },
        }
    }

    fn usage_row(
        ts: &str,
        provider: &str,
        model: &str,
        prompt: i64,
        completion: i64,
        cost: f64,
        tokens: Option<&str>,
    ) -> StatsHistoryRow {
        StatsHistoryRow {
            timestamp: SqlScalar::Text(ts.into()),
            provider: SqlScalar::Text(provider.into()),
            model: SqlScalar::Text(model.into()),
            connection_id: SqlScalar::Null,
            api_key: SqlScalar::Null,
            endpoint: SqlScalar::Null,
            prompt_tokens: SqlScalar::Integer(prompt),
            completion_tokens: SqlScalar::Integer(completion),
            cost: SqlScalar::Real(cost),
            status: SqlScalar::Null,
            tokens: match tokens {
                Some(t) => SqlScalar::Text(t.into()),
                None => SqlScalar::Null,
            },
        }
    }

    fn base_input<'a>(
        health_rows: &'a [HealthRollupRow],
        combo_rows: &'a [Value],
        key_rows: &'a [Value],
        usage_rows: Option<&'a [StatsHistoryRow]>,
        free_rows: &'a ValueRows,
        mask_rows: &'a ValueRows,
    ) -> ComboHealthInput<'a> {
        ComboHealthInput {
            health_rows,
            combo_rows,
            key_rows,
            usage_rows,
            free_catalog_rows: free_rows,
            masking_rows: mask_rows,
        }
    }

    #[test]
    fn combo_status_all_branches() {
        let m = |status| Member {
            model: "p/m".into(),
            status,
            requests: 0.0,
            successes: 0.0,
            success_rate: None,
        };
        assert_eq!(combo_status(&[m("idle"), m("idle")]), "idle");
        assert_eq!(combo_status(&[]), "idle");
        assert_eq!(combo_status(&[m("error"), m("error")]), "down");
        assert_eq!(combo_status(&[m("error"), m("healthy")]), "degraded");
        assert_eq!(combo_status(&[m("degraded"), m("healthy")]), "degraded");
        assert_eq!(combo_status(&[m("healthy"), m("healthy")]), "healthy");
        assert_eq!(combo_status(&[m("error"), m("idle")]), "down");
        assert_eq!(combo_status(&[m("degraded")]), "degraded");
    }

    #[test]
    fn basic_health_and_alias_canonical() {
        let health_rows = vec![
            health_row("antigravity", "gemini-pro", 10, 20, 20, Some("ok")),
            health_row("groq", "llama", 10, 10, 5, Some("error")),
        ];
        let combo_rows = vec![
            json!({"id": "c1", "name": "Main", "kind": "llm",
                   "models": "[\"ag/gemini-pro\",\"groq/llama\",\"missing/x\"]"}),
            json!({"id": "c2", "name": "Virtual", "kind": "image",
                   "models": "[\"groq/llama\"]"}),
        ];
        let key_rows = vec![
            json!({"isActive": 1}),
            json!({"isActive": true}),
            json!({"isActive": 0}),
            json!({"isActive": "1"}),
        ];
        let usage_rows = vec![
            usage_row(
                "2026-12-26T10:00:00.000Z",
                "groq",
                "llama",
                100,
                50,
                0.25,
                None,
            ),
            usage_row(
                "2026-12-26T10:01:00.000Z",
                "groq",
                "llama",
                1,
                2,
                0.5,
                Some(r#"{"prompt_tokens":7,"completion_tokens":3}"#),
            ),
        ];
        let free = ValueRows::Empty;
        let mask = ValueRows::Empty;
        let input = base_input(
            &health_rows,
            &combo_rows,
            &key_rows,
            Some(&usage_rows),
            &free,
            &mask,
        );
        let v = combos_health_response(&input).unwrap();
        let keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "today",
                "activeKeys",
                "totalCombos",
                "troubledCount",
                "combos"
            ]
        );
        assert_eq!(
            v["today"],
            json!({"requests": 2, "tokens": 160, "cost": 0.75})
        );
        assert_eq!(v["activeKeys"], 2);
        assert_eq!(v["totalCombos"], 1);
        assert_eq!(v["troubledCount"], 1);
        let combo = &v["combos"][0];
        assert_eq!(combo["name"], "Main");
        assert_eq!(combo["status"], "degraded");
        assert_eq!(combo["requests24h"], 30);
        assert_eq!(combo["successes24h"], 25);
        assert_eq!(combo["successRate"], 25.0 / 30.0);
        assert_eq!(combo["worstMember"], "groq/llama");
        assert_eq!(
            combo["members"][0],
            json!({"model": "ag/gemini-pro", "status": "healthy",
                   "requests": 20, "successes": 20, "successRate": 1})
        );
        assert_eq!(
            combo["members"][1],
            json!({"model": "groq/llama", "status": "error",
                   "requests": 10, "successes": 5, "successRate": 0.5})
        );
        assert_eq!(
            combo["members"][2],
            json!({"model": "missing/x", "status": "idle",
                   "requests": 0, "successes": 0, "successRate": null})
        );
    }

    #[test]
    fn combo_ref_depth_cycle_and_case_insensitive_lookup() {
        let health_rows = vec![health_row("p", "m", 1, 1, 1, Some("ok"))];
        let combo_rows = vec![
            json!({"id": "1", "name": "Target", "kind": "llm",
                   "models": "[\"p/m\"]"}),
            json!({"id": "2", "name": "Ref", "kind": "llm",
                   "models": "[{\"type\":\"combo-ref\",\"combo\":\"target\"},\"p/m\"]"}),
            json!({"id": "3", "name": "Virtual", "kind": "audio",
                   "models": "[\"p/m\"]"}),
            json!({"id": "4", "name": "RefVirtual", "kind": "llm",
                   "models": "[{\"type\":\"combo-ref\",\"combo\":\"Virtual\"}]"}),
            json!({"id": "5", "name": "Self", "kind": "llm",
                   "models": "[{\"type\":\"combo-ref\",\"combo\":\"self\"}]"}),
        ];
        let keys: Vec<Value> = vec![];
        let usage: Vec<StatsHistoryRow> = vec![];
        let free = ValueRows::Empty;
        let mask = ValueRows::Empty;
        let input = base_input(&health_rows, &combo_rows, &keys, Some(&usage), &free, &mask);
        let v = combos_health_response(&input).unwrap();
        let combos = v["combos"].as_array().unwrap();
        // totalCombos = 4 (Virtual kind audio disaring)
        assert_eq!(v["totalCombos"], 4);
        assert_eq!(combos[1]["name"], "Ref");
        assert_eq!(combos[1]["members"].as_array().unwrap().len(), 1);
        assert_eq!(combos[1]["members"][0]["model"], "p/m");
        assert_eq!(combos[2]["name"], "RefVirtual");
        assert_eq!(combos[2]["members"], json!([]));
        assert_eq!(combos[3]["name"], "Self");
        assert_eq!(combos[3]["members"], json!([]));
        assert_eq!(combos[3]["status"], "idle");
    }

    #[test]
    fn quota_shared_and_masking() {
        let health_rows = vec![
            health_row("groq", "keep", 1, 5, 5, Some("ok")),
            health_row("groq", "fake", 1, 5, 0, Some("error")),
        ];
        let combo_rows = vec![json!({
            "id": "c1", "name": "quotaShared-groq", "kind": "llm",
            "models": "[]"
        })];
        let keys = vec![json!({"isActive": 1})];
        let usage: Vec<StatsHistoryRow> = vec![];
        let free = ValueRows::Rows(vec![
            json!({"provider": "groq", "modelId": "keep", "status": "active", "routable": 1}),
            json!({"provider": "groq", "modelId": "fake", "status": "active", "routable": 1}),
            json!({"provider": "groq", "modelId": "off", "status": "active", "routable": 0}),
        ]);
        let mask = ValueRows::Rows(vec![
            json!({"provider": "groq", "model": "fake", "verdict": "palsu", "quarantined": 0}),
        ]);
        let input = base_input(&health_rows, &combo_rows, &keys, Some(&usage), &free, &mask);
        let v = combos_health_response(&input).unwrap();
        let members = v["combos"][0]["members"].as_array().unwrap();
        assert_eq!(members.len(), 1);
        assert_eq!(members[0]["model"], "groq/keep");
        assert_eq!(v["combos"][0]["status"], "healthy");
        assert_eq!(v["combos"][0]["requests24h"], 5);
    }

    #[test]
    fn quota_shared_empty_or_slash_name_is_idle_and_wildcard_falls_back() {
        let health_rows: Vec<HealthRollupRow> = vec![];
        let combo_rows = vec![
            json!({"id": "1", "name": "quotaShared-groq/x", "kind": "llm", "models": "[]"}),
            json!({"id": "2", "name": "quotaShared-", "kind": "llm", "models": "[]"}),
        ];
        let keys: Vec<Value> = vec![];
        let usage: Vec<StatsHistoryRow> = vec![];
        let free = ValueRows::Empty;
        let mask = ValueRows::Empty;
        let input = base_input(&health_rows, &combo_rows, &keys, Some(&usage), &free, &mask);
        let v = combos_health_response(&input).unwrap();
        assert_eq!(v["combos"][0]["status"], "idle");
        assert_eq!(v["combos"][0]["members"], json!([]));
        assert_eq!(v["combos"][1]["status"], "idle");

        let wildcard_combos = vec![json!({
            "id": "3", "name": "W", "kind": "llm",
            "models": "[{\"type\":\"wildcard\",\"pattern\":\"groq/*\"}]"
        })];
        let input = base_input(
            &health_rows,
            &wildcard_combos,
            &keys,
            Some(&usage),
            &free,
            &mask,
        );
        assert!(combos_health_response(&input).is_none());
    }

    #[test]
    fn usage_error_zero_but_unrepresentable_fallback() {
        let health_rows: Vec<HealthRollupRow> = vec![];
        let combo_rows: Vec<Value> = vec![];
        let keys: Vec<Value> = vec![];
        let free = ValueRows::Empty;
        let mask = ValueRows::Empty;
        let input = base_input(&health_rows, &combo_rows, &keys, None, &free, &mask);
        let v = combos_health_response(&input).unwrap();
        assert_eq!(v["today"], json!({"requests": 0, "tokens": 0, "cost": 0}));
        assert_eq!(v["combos"], json!([]));

        let bad_usage = vec![usage_row("not-a-date", "groq", "m", 1, 1, 0.1, None)];
        let input = base_input(
            &health_rows,
            &combo_rows,
            &keys,
            Some(&bad_usage),
            &free,
            &mask,
        );
        assert!(combos_health_response(&input).is_none());

        let bad_tokens = vec![usage_row(
            "2026-12-26T10:00:00.000Z",
            "groq",
            "m",
            1,
            1,
            0.1,
            Some(r#"{"prompt_tokens":"abc"}"#),
        )];
        let input = base_input(
            &health_rows,
            &combo_rows,
            &keys,
            Some(&bad_tokens),
            &free,
            &mask,
        );
        assert!(combos_health_response(&input).is_none());
    }

    #[test]
    fn combo_models_formats_and_name_types() {
        let health_rows = vec![health_row("p", "m", 1, 1, 1, Some("ok"))];
        let combo_rows = vec![
            json!({"id": "1", "name": "Obj", "kind": null,
                   "models": "[{\"type\":\"model\",\"model\":\"  p/m  \"},\"  \",42,null]"}),
            json!({"id": "2", "name": 123, "kind": "llm", "models": "[\"p/m\"]"}),
            json!({"id": "3", "name": null, "kind": "", "models": "not-json"}),
        ];
        let keys: Vec<Value> = vec![];
        let usage: Vec<StatsHistoryRow> = vec![];
        let free = ValueRows::Empty;
        let mask = ValueRows::Empty;
        let input = base_input(&health_rows, &combo_rows, &keys, Some(&usage), &free, &mask);
        let v = combos_health_response(&input).unwrap();
        assert_eq!(v["totalCombos"], 3);
        assert_eq!(v["combos"][0]["members"][0]["model"], "p/m");
        assert_eq!(v["combos"][0]["members"].as_array().unwrap().len(), 1);
        // nama non-string -> getComboExpansion null -> members []
        assert_eq!(v["combos"][1]["name"], 123);
        assert_eq!(v["combos"][1]["members"], json!([]));
        assert_eq!(v["combos"][2]["name"], Value::Null);
        assert_eq!(v["combos"][2]["members"], json!([]));
    }
}
