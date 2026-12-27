//! Batch API #57: GET /api/yur/savings +
//! GET /api/combos/[id] read-only
//! (docs/rust-batch57-savings-combo-get.md).
//!
//! Cermin persis:
//! - `src/app/api/yur/savings/route.js` (GET) +
//!   `src/lib/yur/savings.js` (`periodRange`, `getSavingsSettings`,
//!   `getMostExpensivePricing`, `getModelPricing`,
//!   `priceTokensMicroUsd`, `computeSavings`) +
//!   `src/lib/yur/fxRate.js` (`getFxRate` jalur pasti-tanpa-jaringan
//!   lewat `api::fx_rate`) +
//!   `src/lib/db/repos/pricingRepo.js` (`getPricing`,
//!   `getPricingForModel`) + `open-sse/providers/pricing.js`;
//! - `src/app/api/combos/[id]/route.js` (GET) +
//!   `src/lib/db/repos/combosRepo.js` (`getComboById`, `rowToCombo`).
//!
//! Hanya GET read-only, tanpa jaringan dan tanpa menulis file.
//! `POST /api/yur/savings` serta PUT/DELETE `/api/combos/[id]` tetap
//! Node. Nilai yang tidak bisa dicerminkan persis (BLOB, integer di
//! luar safe JS, REAL non-finite, JSON yang mungkin sah di JS tapi
//! tidak di serde, angka dengan format JSON.stringify berbeda, kunci
//! warisan Object.prototype, field ledger non-number) -> None =
//! fallback Node utuh.

use serde_json::{json, Map, Value};
use yur_db::SqlScalar;

use crate::api::js_ordered_mut;
use crate::health::js_round;
use crate::mitm_mfa_freepool::{js_number_value, parse_kv_value};
use crate::pricing;
use crate::routing_config::json_js_stringify_safe;
use crate::usage::iso_z_ms;

pub const DEFAULT_MODEL_KEY: &str = "savingsDefaultModel";
pub const COMPARE_BUDGET_KEY: &str = "compareBudgetMicroUsd";
pub const DEFAULT_COMPARE_BUDGET_MICRO_USD: f64 = 500_000.0;

const PERIOD_7D_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const PERIOD_30D_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// Hasil `periodRange(period)` JS. Err = kunci warisan Object.prototype
/// (`new Date(NaN).toISOString()` -> RangeError "Invalid time value").
#[derive(Debug, Clone, PartialEq)]
pub struct PeriodRange {
    pub start_iso: String,
    pub end_iso: String,
    pub label: &'static str,
}

/// `periodRange(period)` + `end = new Date()`: `PERIODS[period] ??
/// PERIODS["30d"]`, `start = ms ? end - ms : null`, label persis.
/// Kunci warisan Object.prototype membuat `end - ms` NaN -> throw.
pub fn period_range(period: &str, now_ms: i64) -> Result<PeriodRange, ()> {
    if pricing::INHERITED.contains(&period) {
        return Err(());
    }
    let ms = match period {
        "7d" => PERIOD_7D_MS,
        // "all" -> PERIODS.all = null -> null ?? 30d = 30d;
        // "30d"/lainnya -> 30d.
        _ => PERIOD_30D_MS,
    };
    let label = match period {
        "all" => "Semua",
        "7d" => "7 hari terakhir",
        _ => "30 hari terakhir",
    };
    Ok(PeriodRange {
        start_iso: iso_z_ms(now_ms.saturating_sub(ms)),
        end_iso: iso_z_ms(now_ms),
        label,
    })
}

/// `getSavingsSettings()`: defaultModel string truthy selain null;
/// compareBudgetMicroUsd number > 0 selain 500000. Nilai kv yang tidak
/// bisa dicerminkan (BLOB, angka tak aman, JSON JS-valid/serde-invalid)
/// -> None = fallback Node.
#[derive(Debug, Clone, PartialEq)]
pub struct SavingsSettings {
    pub default_model: Option<String>,
    pub compare_budget_micro_usd: f64,
}

pub fn savings_settings(
    default_model: Option<&SqlScalar>,
    compare_budget: Option<&SqlScalar>,
) -> Option<SavingsSettings> {
    let default_model = match default_model {
        None => Value::Null,
        Some(stored) => parse_kv_value(stored)?,
    };
    let compare_budget = match compare_budget {
        None => Value::Null,
        Some(stored) => parse_kv_value(stored)?,
    };
    let default_model = match default_model {
        Value::String(s) if !s.is_empty() => Some(s),
        _ => None,
    };
    let compare_budget_micro_usd = match compare_budget {
        Value::Number(n) => match n.as_f64() {
            Some(v) if v > 0.0 => v,
            _ => DEFAULT_COMPARE_BUDGET_MICRO_USD,
        },
        _ => DEFAULT_COMPARE_BUDGET_MICRO_USD,
    };
    Some(SavingsSettings {
        default_model,
        compare_budget_micro_usd,
    })
}

/// Harga input/output per 1 juta token.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ModelPrice {
    pub input: f64,
    pub output: f64,
}

/// `getMostExpensivePricing()` dari merged pricing (getPricing):
/// max input & max output per 1jt token di seluruh objek; None bila
/// tidak ada satu pun harga input/output number > 0. Hanya objek yang
/// dihitung (`!p || typeof p !== "object"` di JS; array tidak punya
/// properti bernama dari JSON).
pub fn most_expensive_price(merged: &Value) -> Option<ModelPrice> {
    let providers = merged.as_object()?;
    let mut max_input = 0.0f64;
    let mut max_output = 0.0f64;
    let mut found = false;
    for models in providers.values() {
        let Some(models) = models.as_object() else {
            continue;
        };
        for p in models.values() {
            let Some(p) = p.as_object() else {
                continue;
            };
            if let Some(Value::Number(n)) = p.get("input") {
                if let Some(v) = n.as_f64() {
                    if v > 0.0 {
                        max_input = max_input.max(v);
                        found = true;
                    }
                }
            }
            if let Some(Value::Number(n)) = p.get("output") {
                if let Some(v) = n.as_f64() {
                    if v > 0.0 {
                        max_output = max_output.max(v);
                        found = true;
                    }
                }
            }
        }
    }
    if !found {
        return None;
    }
    Some(ModelPrice {
        input: max_input,
        output: max_output,
    })
}

/// `getModelPricing(modelStr)`: None = fallback Node, Some(None) =
/// null (model tak dikenal / harga tak lengkap), Some(Some) = harga.
pub fn model_price(
    pricing_rows: &[(String, String)],
    model_str: &str,
) -> Option<Option<ModelPrice>> {
    if model_str.is_empty() {
        return Some(None);
    }
    // Non-ASCII: lowercasing/matchPattern JS Unicode tidak dicerminkan
    // (konvensi pricing.rs summary_response).
    if !model_str.is_ascii() {
        return None;
    }
    let (provider, model) = match model_str.find('/') {
        Some(i) if i > 0 => (Some(&model_str[..i]), &model_str[i + 1..]),
        _ => (None, model_str),
    };
    if let Some(provider) = provider {
        if pricing::INHERITED.contains(&provider) {
            return None;
        }
    }
    if model.is_empty() {
        return Some(None);
    }
    let base = model.rsplit('/').next().unwrap_or(model);
    if pricing::INHERITED.contains(&model) || pricing::INHERITED.contains(&base) {
        return None;
    }
    let user_obj = match provider {
        Some(provider) => match pricing::user_object(pricing_rows, provider) {
            Ok(obj) => obj,
            Err(()) => return None,
        },
        None => None,
    };
    let resolved = match pricing::resolve(user_obj.as_ref(), provider.unwrap_or(""), model) {
        Ok(v) => v,
        Err(()) => return None,
    };
    let Some(value) = resolved else {
        return Some(None);
    };
    let Some(obj) = value.as_object() else {
        return Some(None);
    };
    let input = match obj.get("input") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.is_finite() => v,
            _ => return None,
        },
        _ => return Some(None),
    };
    let output = match obj.get("output") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.is_finite() => v,
            _ => return None,
        },
        _ => return Some(None),
    };
    Some(Some(ModelPrice { input, output }))
}

/// `priceTokensMicroUsd(pricing, p, c)`: Math.round(((p*input +
/// c*output)/1e6)*1e6). None = hasil non-finite (fallback).
fn price_tokens_micro_usd(price: &ModelPrice, prompt: f64, completion: f64) -> Option<f64> {
    let usd = (prompt * price.input + completion * price.output) / 1_000_000.0;
    let rounded = js_round(usd * 1_000_000.0);
    if rounded.is_finite() {
        Some(rounded)
    } else {
        None
    }
}

/// `toIdr(microUsd)`: fx.rate truthy -> Math.round((micro/1e6)*rate),
/// selain null. None = hasil non-finite (fallback).
fn to_idr(rate: f64, micro_usd: f64) -> Option<Option<f64>> {
    if rate == 0.0 {
        return Some(None);
    }
    let v = js_round((micro_usd / 1_000_000.0) * rate);
    if v.is_finite() {
        Some(Some(v))
    } else {
        None
    }
}

fn opt_number_value(v: Option<f64>) -> Option<Value> {
    match v {
        None => Some(Value::Null),
        Some(f) => js_number_value(f),
    }
}

fn pricing_value(p: &ModelPrice, label: &str) -> Option<Value> {
    Some(json!({
        "input": js_number_value(p.input)?,
        "output": js_number_value(p.output)?,
        "label": label,
    }))
}

/// Field token ledger: `r.x || 0` JS. null/undefined -> 0; number ->
/// dirinya; tipe lain (string/bool/objek) -> Err fallback.
fn ledger_token(obj: &Map<String, Value>, key: &str) -> Result<f64, ()> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(0.0),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.is_finite() => Ok(v),
            _ => Err(()),
        },
        Some(_) => Err(()),
    }
}

/// `costMicroUsd`: null/undefined -> None (baris unknown); number ->
/// Some; tipe lain -> Err fallback.
fn ledger_cost(obj: &Map<String, Value>) -> Result<Option<f64>, ()> {
    match obj.get("costMicroUsd") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.is_finite() => Ok(Some(v)),
            _ => Err(()),
        },
        Some(_) => Err(()),
    }
}

/// Input yang sudah dibaca dari DB oleh handler.
pub struct SavingsInput<'a> {
    pub period: &'a str,
    pub now_ms: i64,
    pub rows: &'a [Value],
    pub merged_pricing: &'a Value,
    pub pricing_rows: &'a [(String, String)],
    pub settings: &'a SavingsSettings,
    /// Output `api::fx_rate` (pasti jalur manual/cache segar).
    pub fx: &'a Value,
}

pub enum SavingsOutcome {
    Body(Value),
    /// `periodRange` melempar RangeError "Invalid time value";
    /// route catch -> 500 `{"error":"Invalid time value"}`.
    InvalidTimeValue,
    Fallback,
}

/// `computeSavings(period)` + `{ ...summary, settings }`, urutan kunci
/// persis JSON.stringify JS.
pub fn savings_response(input: &SavingsInput) -> SavingsOutcome {
    let period_range = match period_range(input.period, input.now_ms) {
        Ok(r) => r,
        Err(()) => return SavingsOutcome::InvalidTimeValue,
    };
    let expensive = most_expensive_price(input.merged_pricing);
    let default_pricing = match &input.settings.default_model {
        Some(model) => match model_price(input.pricing_rows, model) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
        None => None,
    };
    let rate = match input.fx.get("rate") {
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.is_finite() => v,
            _ => return SavingsOutcome::Fallback,
        },
        _ => return SavingsOutcome::Fallback,
    };
    let source = match input.fx.get("source") {
        Some(Value::String(s)) => s.clone(),
        _ => return SavingsOutcome::Fallback,
    };
    let date = input.fx.get("date");

    let mut actual_micro_usd = 0.0f64;
    let mut baseline_expensive_micro_usd = 0.0f64;
    let mut baseline_default_micro_usd = 0.0f64;
    let mut requests: u64 = 0;
    let mut prompt_tokens = 0.0f64;
    let mut completion_tokens = 0.0f64;
    let mut unknown_rows: u64 = 0;
    let mut unknown_prompt_tokens = 0.0f64;
    let mut unknown_completion_tokens = 0.0f64;

    for row in input.rows {
        let Some(obj) = row.as_object() else {
            return SavingsOutcome::Fallback;
        };
        requests += 1;
        let p = match ledger_token(obj, "promptTokens") {
            Ok(v) => v,
            Err(()) => return SavingsOutcome::Fallback,
        };
        let c = match ledger_token(obj, "completionTokens") {
            Ok(v) => v,
            Err(()) => return SavingsOutcome::Fallback,
        };
        prompt_tokens += p;
        completion_tokens += c;
        if !prompt_tokens.is_finite() || !completion_tokens.is_finite() {
            return SavingsOutcome::Fallback;
        }
        let cost = match ledger_cost(obj) {
            Ok(v) => v,
            Err(()) => return SavingsOutcome::Fallback,
        };
        let Some(cost) = cost else {
            unknown_rows += 1;
            unknown_prompt_tokens += p;
            unknown_completion_tokens += c;
            if !unknown_prompt_tokens.is_finite() || !unknown_completion_tokens.is_finite() {
                return SavingsOutcome::Fallback;
            }
            continue;
        };
        actual_micro_usd += cost;
        if !actual_micro_usd.is_finite() {
            return SavingsOutcome::Fallback;
        }
        if let Some(expensive) = &expensive {
            let b_exp = match price_tokens_micro_usd(expensive, p, c) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            baseline_expensive_micro_usd += b_exp;
            if !baseline_expensive_micro_usd.is_finite() {
                return SavingsOutcome::Fallback;
            }
        }
        if let Some(default_pricing) = &default_pricing {
            let b_def = match price_tokens_micro_usd(default_pricing, p, c) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            baseline_default_micro_usd += b_def;
            if !baseline_default_micro_usd.is_finite() {
                return SavingsOutcome::Fallback;
            }
        }
    }

    let actual_idr = match to_idr(rate, actual_micro_usd) {
        Some(v) => v,
        None => return SavingsOutcome::Fallback,
    };

    let baseline_expensive = match &expensive {
        None => Value::Null,
        Some(p) => {
            let idr = match to_idr(rate, baseline_expensive_micro_usd) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let savings = baseline_expensive_micro_usd - actual_micro_usd;
            if !savings.is_finite() {
                return SavingsOutcome::Fallback;
            }
            let savings_idr = match to_idr(rate, savings) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let pricing = match pricing_value(p, "model termahal") {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let micro = match js_number_value(baseline_expensive_micro_usd) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let idr_v = match opt_number_value(idr) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let savings_v = match js_number_value(savings) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let savings_idr_v = match opt_number_value(savings_idr) {
                Some(v) => v,
                None => return SavingsOutcome::Fallback,
            };
            let mut map = Map::new();
            map.insert("pricing".into(), pricing);
            map.insert("microUsd".into(), micro);
            map.insert("idr".into(), idr_v);
            map.insert("savingsMicroUsd".into(), savings_v);
            map.insert("savingsIdr".into(), savings_idr_v);
            Value::Object(map)
        }
    };

    let baseline_default = match &input.settings.default_model {
        None => Value::Null,
        Some(model) => {
            let pricing = match &default_pricing {
                Some(p) => match pricing_value(p, model) {
                    Some(v) => v,
                    None => return SavingsOutcome::Fallback,
                },
                None => Value::Null,
            };
            let (micro, idr, savings_micro, savings_idr) = match &default_pricing {
                Some(_) => {
                    let idr = match to_idr(rate, baseline_default_micro_usd) {
                        Some(v) => v,
                        None => return SavingsOutcome::Fallback,
                    };
                    let savings = baseline_default_micro_usd - actual_micro_usd;
                    if !savings.is_finite() {
                        return SavingsOutcome::Fallback;
                    }
                    let savings_idr = match to_idr(rate, savings) {
                        Some(v) => v,
                        None => return SavingsOutcome::Fallback,
                    };
                    (
                        Some(baseline_default_micro_usd),
                        idr,
                        Some(savings),
                        savings_idr,
                    )
                }
                None => (None, None, None, None),
            };
            let mut map = Map::new();
            map.insert("model".into(), Value::String(model.clone()));
            map.insert("pricing".into(), pricing);
            map.insert(
                "microUsd".into(),
                match opt_number_value(micro) {
                    Some(v) => v,
                    None => return SavingsOutcome::Fallback,
                },
            );
            map.insert(
                "idr".into(),
                match opt_number_value(idr) {
                    Some(v) => v,
                    None => return SavingsOutcome::Fallback,
                },
            );
            map.insert(
                "savingsMicroUsd".into(),
                match opt_number_value(savings_micro) {
                    Some(v) => v,
                    None => return SavingsOutcome::Fallback,
                },
            );
            map.insert(
                "savingsIdr".into(),
                match opt_number_value(savings_idr) {
                    Some(v) => v,
                    None => return SavingsOutcome::Fallback,
                },
            );
            Value::Object(map)
        }
    };

    let mut out = Map::new();
    out.insert("period".into(), Value::String(input.period.to_string()));
    out.insert("periodLabel".into(), json!(period_range.label));
    out.insert("startIso".into(), json!(period_range.start_iso));
    out.insert("endIso".into(), json!(period_range.end_iso));
    out.insert("requests".into(), json!(requests));
    out.insert(
        "promptTokens".into(),
        match js_number_value(prompt_tokens) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert(
        "completionTokens".into(),
        match js_number_value(completion_tokens) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert("unknownRows".into(), json!(unknown_rows));
    out.insert(
        "unknownPromptTokens".into(),
        match js_number_value(unknown_prompt_tokens) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert(
        "unknownCompletionTokens".into(),
        match js_number_value(unknown_completion_tokens) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert(
        "actualMicroUsd".into(),
        match js_number_value(actual_micro_usd) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert(
        "actualIdr".into(),
        match opt_number_value(actual_idr) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert("baselineExpensive".into(), baseline_expensive);
    out.insert("baselineDefault".into(), baseline_default);
    out.insert(
        "fxRate".into(),
        match js_number_value(rate) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    // fx.rate di JS punya `fxDate: fx.date`: undefined -> key hilang
    // dari JSON.stringify, null -> null, string -> string.
    if let Some(date) = date {
        out.insert("fxDate".into(), date.clone());
    }
    out.insert("fxSource".into(), Value::String(source));
    out.insert("estimated".into(), Value::Bool(true));

    // route: return NextResponse.json({ ...summary, settings })
    let mut settings = Map::new();
    settings.insert(
        "defaultModel".into(),
        match &input.settings.default_model {
            Some(m) => Value::String(m.clone()),
            None => Value::Null,
        },
    );
    settings.insert(
        "compareBudgetMicroUsd".into(),
        match js_number_value(input.settings.compare_budget_micro_usd) {
            Some(v) => v,
            None => return SavingsOutcome::Fallback,
        },
    );
    out.insert("settings".into(), Value::Object(settings));

    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return SavingsOutcome::Fallback;
    }
    SavingsOutcome::Body(value)
}

/// `GET /api/combos/[id]`: rowToCombo + parseJson(row.models, []).
/// None = bentuk tak tercerminkan (JSON models JS-valid tapi serde
/// tidak, angka dengan format JSON.stringify beda) -> fallback Node.
pub fn combo_response(row: &Value) -> Option<Value> {
    let obj = row.as_object()?;
    let models = match obj.get("models") {
        None | Some(Value::Null) => json!([]),
        Some(Value::String(s)) => match pricing::parse_js_json(s) {
            None => return None,
            Some(None) => json!([]),
            Some(Some(v)) => v,
        },
        Some(other) => other.clone(),
    };
    let mut out = Map::new();
    for key in ["id", "name", "kind"] {
        out.insert(key.into(), obj.get(key).cloned().unwrap_or(Value::Null));
    }
    out.insert("models".into(), models);
    for key in ["createdAt", "updatedAt"] {
        out.insert(key.into(), obj.get(key).cloned().unwrap_or(Value::Null));
    }
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(cost: Value, prompt: Value, completion: Value) -> Value {
        json!({
            "id": 1,
            "timestamp": "2026-12-27T00:00:00.000Z",
            "provider": "openai",
            "model": "gpt",
            "source": "api",
            "promptTokens": prompt,
            "completionTokens": completion,
            "costMicroUsd": cost,
            "fxRateMicro": null,
            "fxDate": null,
            "includeInSavings": 1,
        })
    }

    #[test]
    fn period_range_persis_js() {
        let now = 1_767_000_000_000i64;
        let d7 = period_range("7d", now).unwrap();
        assert_eq!(d7.label, "7 hari terakhir");
        assert_eq!(d7.end_iso, "2025-12-29T09:20:00.000Z");
        assert_eq!(d7.start_iso, "2025-12-22T09:20:00.000Z");
        let d30 = period_range("30d", now).unwrap();
        assert_eq!(d30.label, "30 hari terakhir");
        assert_eq!(d30.start_iso, "2025-11-29T09:20:00.000Z");
        // PERIODS.all = null -> null ?? 30d, label "Semua".
        let all = period_range("all", now).unwrap();
        assert_eq!(all.label, "Semua");
        assert_eq!(all.start_iso, d30.start_iso);
        assert_eq!(all.end_iso, d30.end_iso);
        // Periode tak dikenal -> 30d + label 30 hari.
        let unknown = period_range("2d", now).unwrap();
        assert_eq!(unknown.label, "30 hari terakhir");
        assert_eq!(unknown.start_iso, d30.start_iso);
        // Kunci warisan Object.prototype -> RangeError.
        for key in pricing::INHERITED {
            assert_eq!(period_range(key, now), Err(()), "{key}");
        }
    }

    #[test]
    fn savings_settings_kv() {
        let missing = savings_settings(None, None).unwrap();
        assert_eq!(missing.default_model, None);
        assert_eq!(missing.compare_budget_micro_usd, 500_000.0);
        let valid = savings_settings(
            Some(&SqlScalar::Text("\"openai/gpt-4o\"".into())),
            Some(&SqlScalar::Text("1234567".into())),
        )
        .unwrap();
        assert_eq!(valid.default_model.as_deref(), Some("openai/gpt-4o"));
        assert_eq!(valid.compare_budget_micro_usd, 1_234_567.0);
        // String kosong/bukan string -> defaultModel null; budget <=0/bukan
        // number -> 500000.
        for dm in ["\"\"", "\"x\"", "123"] {
            let s = savings_settings(Some(&SqlScalar::Text(dm.into())), None).unwrap();
            if dm == "\"x\"" {
                assert_eq!(s.default_model.as_deref(), Some("x"));
            } else {
                assert_eq!(s.default_model, None);
            }
        }
        for budget in ["0", "-5", "\"1000\"", "null", "true"] {
            let s = savings_settings(None, Some(&SqlScalar::Text(budget.into()))).unwrap();
            assert_eq!(s.compare_budget_micro_usd, 500_000.0, "{budget}");
        }
        // Nilai non-TEXT (SQLite integer langsung) juga dibaca JS.
        let s = savings_settings(
            Some(&SqlScalar::Text("\"m\"".into())),
            Some(&SqlScalar::Integer(75)),
        )
        .unwrap();
        assert_eq!(s.compare_budget_micro_usd, 75.0);
        // BLOB / integer tak aman / JSON JS-valid serde-invalid -> fallback.
        assert_eq!(savings_settings(Some(&SqlScalar::Blob), None), None);
        assert_eq!(
            savings_settings(None, Some(&SqlScalar::Integer(9_007_199_254_740_992))),
            None
        );
        assert_eq!(
            savings_settings(Some(&SqlScalar::Text("\"\\uD800\"".into())), None),
            None
        );
    }

    #[test]
    fn most_expensive_dan_model_price() {
        let merged = json!({
            "openai": {
                "a": { "input": 1, "output": 5 },
                "b": { "input": 15, "output": 2 },
                "c": null,
                "d": "x",
            },
            "anthropic": {
                "e": { "input": 3, "output": 75 },
                "f": { "input": "99", "output": 0 },
            },
        });
        assert_eq!(
            most_expensive_price(&merged),
            Some(ModelPrice {
                input: 15.0,
                output: 75.0
            })
        );
        assert_eq!(
            most_expensive_price(&json!({"p": {"m": {"input": 0, "output": -1}}})),
            None
        );
        // Output saja > 0 -> found, input 0.
        assert_eq!(
            most_expensive_price(&json!({"p": {"m": {"output": 2}}})),
            Some(ModelPrice {
                input: 0.0,
                output: 2.0
            })
        );

        let rows: Vec<(String, String)> = vec![
            (
                "openai".into(),
                r#"{"gpt-x":{"input":9,"output":11}}"#.into(),
            ),
            ("broken".into(), "bukan-json".into()),
        ];
        // Override user menang.
        assert_eq!(
            model_price(&rows, "openai/gpt-x"),
            Some(Some(ModelPrice {
                input: 9.0,
                output: 11.0
            }))
        );
        // Konstanta (provider ada, model tak ada di user).
        assert_eq!(
            model_price(&rows, "anthropic/claude-sonnet-4-6"),
            Some(Some(ModelPrice {
                input: 3.0,
                output: 15.0
            }))
        );
        // Tanpa slash -> provider null, model apa adanya.
        assert_eq!(model_price(&rows, "tidak-ada-xyz"), Some(None));
        // "/model" -> indexOf 0, provider null, model "/model";
        // resolve tetap memakai basename "claude-sonnet-4-6" (3/15).
        assert_eq!(
            model_price(&rows, "/claude-sonnet-4-6"),
            Some(Some(ModelPrice {
                input: 3.0,
                output: 15.0
            }))
        );
        // Provider/model warisan atau non-ASCII -> fallback.
        assert_eq!(model_price(&rows, "constructor/x"), None);
        assert_eq!(model_price(&rows, "openai/toString"), None);
        assert_eq!(model_price(&rows, "openai/é"), None);
        // Input bukan number -> null (bukan fallback), asal bukan tipe
        // truthy non-number di field harga (yang membuat pricing::resolve
        // fallback).
        let rows2: Vec<(String, String)> =
            vec![("p".into(), r#"{"m":{"input":"5","output":2}}"#.into())];
        assert_eq!(model_price(&rows2, "p/m"), None);
        let rows3: Vec<(String, String)> = vec![("p".into(), r#"{"m":{"input":5}}"#.into())];
        assert_eq!(model_price(&rows3, "p/m"), Some(None));
    }

    #[test]
    fn price_tokens_dan_to_idr() {
        let price = ModelPrice {
            input: 3.0,
            output: 15.0,
        };
        assert_eq!(
            price_tokens_micro_usd(&price, 1000.0, 500.0),
            Some(10_500.0)
        );
        // (1*3 + 1*15)/1e6*1e6 = 18.
        assert_eq!(price_tokens_micro_usd(&price, 1.0, 1.0), Some(18.0));
        assert_eq!(price_tokens_micro_usd(&price, 0.0, 0.0), Some(0.0));
        assert_eq!(to_idr(16000.0, 1_000_000.0), Some(Some(16000.0)));
        assert_eq!(to_idr(16000.0, 1.0), Some(Some(0.0)));
        assert_eq!(to_idr(0.0, 1_000_000.0), Some(None));
    }

    fn fx(rate: f64, date: Option<&str>) -> Value {
        let mut m = Map::new();
        m.insert("rate".into(), json!(rate));
        if let Some(d) = date {
            m.insert("date".into(), json!(d));
        }
        m.insert("source".into(), json!("manual"));
        m.insert("fetchedAt".into(), json!(0));
        Value::Object(m)
    }

    #[test]
    fn savings_response_lengkap_dan_urutan_kunci() {
        let merged = json!({
            "openai": { "gpt": { "input": 10, "output": 20 } },
        });
        let pricing_rows: Vec<(String, String)> = vec![(
            "anthropic".into(),
            r#"{"claude":{"input":5,"output":25}}"#.into(),
        )];
        let settings = SavingsSettings {
            default_model: Some("anthropic/claude".into()),
            compare_budget_micro_usd: 500_000.0,
        };
        let rows = vec![
            row(json!(1000), json!(100), json!(50)),
            row(Value::Null, json!(10), json!(5)),
            row(json!(0), json!(0), Value::Null),
        ];
        let fx_v = fx(16000.0, Some("2026-12-27"));
        let outcome = savings_response(&SavingsInput {
            period: "30d",
            now_ms: 1_767_000_000_000,
            rows: &rows,
            merged_pricing: &merged,
            pricing_rows: &pricing_rows,
            settings: &settings,
            fx: &fx_v,
        });
        let SavingsOutcome::Body(body) = outcome else {
            panic!("bukan Body");
        };
        let keys: Vec<&str> = body
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "period",
                "periodLabel",
                "startIso",
                "endIso",
                "requests",
                "promptTokens",
                "completionTokens",
                "unknownRows",
                "unknownPromptTokens",
                "unknownCompletionTokens",
                "actualMicroUsd",
                "actualIdr",
                "baselineExpensive",
                "baselineDefault",
                "fxRate",
                "fxDate",
                "fxSource",
                "estimated",
                "settings",
            ]
        );
        assert_eq!(body["period"], json!("30d"));
        assert_eq!(body["periodLabel"], json!("30 hari terakhir"));
        assert_eq!(body["requests"], json!(3));
        // promptTokens = 100 + 10 + 0 = 110; completion = 50 + 5 + 0 = 55.
        assert_eq!(body["promptTokens"], json!(110));
        assert_eq!(body["completionTokens"], json!(55));
        assert_eq!(body["unknownRows"], json!(1));
        assert_eq!(body["unknownPromptTokens"], json!(10));
        assert_eq!(body["unknownCompletionTokens"], json!(5));
        assert_eq!(body["actualMicroUsd"], json!(1000));
        assert_eq!(body["actualIdr"], json!(16));
        // expensive: (100*10 + 50*20) + (0) = 2000 micro; idr 32;
        // savings 2000-1000 = 1000 -> idr 16.
        assert_eq!(body["baselineExpensive"]["pricing"]["input"], json!(10));
        assert_eq!(body["baselineExpensive"]["pricing"]["output"], json!(20));
        assert_eq!(
            body["baselineExpensive"]["pricing"]["label"],
            json!("model termahal")
        );
        assert_eq!(body["baselineExpensive"]["microUsd"], json!(2000));
        assert_eq!(body["baselineExpensive"]["idr"], json!(32));
        assert_eq!(body["baselineExpensive"]["savingsMicroUsd"], json!(1000));
        assert_eq!(body["baselineExpensive"]["savingsIdr"], json!(16));
        // default: (100*5 + 50*25) = 1750 micro; idr 28; savings 750 -> 12.
        assert_eq!(body["baselineDefault"]["model"], json!("anthropic/claude"));
        assert_eq!(body["baselineDefault"]["microUsd"], json!(1750));
        assert_eq!(body["baselineDefault"]["idr"], json!(28));
        assert_eq!(body["baselineDefault"]["savingsMicroUsd"], json!(750));
        assert_eq!(body["baselineDefault"]["savingsIdr"], json!(12));
        assert_eq!(body["fxRate"], json!(16000));
        assert_eq!(body["fxDate"], json!("2026-12-27"));
        assert_eq!(body["fxSource"], json!("manual"));
        assert_eq!(body["estimated"], json!(true));
        assert_eq!(
            body["settings"],
            json!({"defaultModel": "anthropic/claude", "compareBudgetMicroUsd": 500000})
        );
    }

    #[test]
    fn savings_response_cabang_null_dan_fallback() {
        // defaultModel null -> baselineDefault null; fx tanpa date -> key
        // fxDate hilang; model default tak dikenal -> pricing null dan
        // microUsd/idr/savings null semua.
        let rows = vec![row(json!(500), json!(100), json!(0))];
        let merged = json!({"p": {"m": {"input": 1, "output": 2}}});
        let no_fx_date = fx(16000.0, None);
        let settings_null = SavingsSettings {
            default_model: None,
            compare_budget_micro_usd: 500_000.0,
        };
        let SavingsOutcome::Body(body) = savings_response(&SavingsInput {
            period: "7d",
            now_ms: 1_767_000_000_000,
            rows: &rows,
            merged_pricing: &merged,
            pricing_rows: &[],
            settings: &settings_null,
            fx: &no_fx_date,
        }) else {
            panic!("bukan Body");
        };
        assert_eq!(body["baselineDefault"], Value::Null);
        assert!(body.get("fxDate").is_none());
        assert_eq!(body["periodLabel"], json!("7 hari terakhir"));

        let settings_unknown = SavingsSettings {
            default_model: Some("tidak-ada".into()),
            compare_budget_micro_usd: 500_000.0,
        };
        let SavingsOutcome::Body(body) = savings_response(&SavingsInput {
            period: "all",
            now_ms: 1_767_000_000_000,
            rows: &rows,
            merged_pricing: &json!({}),
            pricing_rows: &[],
            settings: &settings_unknown,
            fx: &no_fx_date,
        }) else {
            panic!("bukan Body");
        };
        assert_eq!(body["periodLabel"], json!("Semua"));
        assert_eq!(body["baselineExpensive"], Value::Null);
        assert_eq!(body["baselineDefault"]["model"], json!("tidak-ada"));
        assert_eq!(body["baselineDefault"]["pricing"], Value::Null);
        assert_eq!(body["baselineDefault"]["microUsd"], Value::Null);
        assert_eq!(body["baselineDefault"]["idr"], Value::Null);
        assert_eq!(body["baselineDefault"]["savingsMicroUsd"], Value::Null);
        assert_eq!(body["baselineDefault"]["savingsIdr"], Value::Null);

        // Periode warisan -> InvalidTimeValue (500 route).
        assert!(matches!(
            savings_response(&SavingsInput {
                period: "constructor",
                now_ms: 1_767_000_000_000,
                rows: &[],
                merged_pricing: &json!({}),
                pricing_rows: &[],
                settings: &settings_null,
                fx: &no_fx_date,
            }),
            SavingsOutcome::InvalidTimeValue
        ));

        // Field non-number -> fallback Node.
        let bad_rows = vec![row(json!("500"), json!(1), json!(1))];
        assert!(matches!(
            savings_response(&SavingsInput {
                period: "30d",
                now_ms: 1_767_000_000_000,
                rows: &bad_rows,
                merged_pricing: &merged,
                pricing_rows: &[],
                settings: &settings_null,
                fx: &no_fx_date,
            }),
            SavingsOutcome::Fallback
        ));
        let bad_tokens = vec![row(json!(500), json!("1"), json!(1))];
        assert!(matches!(
            savings_response(&SavingsInput {
                period: "30d",
                now_ms: 1_767_000_000_000,
                rows: &bad_tokens,
                merged_pricing: &merged,
                pricing_rows: &[],
                settings: &settings_null,
                fx: &no_fx_date,
            }),
            SavingsOutcome::Fallback
        ));
        // Baris unknown cost tidak butuh harga; baseline null tetap
        // menghasilkan microUsd null.
        let only_unknown = vec![row(Value::Null, json!(3), json!(4))];
        let SavingsOutcome::Body(body) = savings_response(&SavingsInput {
            period: "30d",
            now_ms: 1_767_000_000_000,
            rows: &only_unknown,
            merged_pricing: &json!({}),
            pricing_rows: &[],
            settings: &settings_null,
            fx: &no_fx_date,
        }) else {
            panic!("bukan Body");
        };
        assert_eq!(body["actualMicroUsd"], json!(0));
        assert_eq!(body["unknownRows"], json!(1));
    }

    #[test]
    fn combo_response_persis_row_to_combo() {
        let row = json!({
            "id": "c1", "name": "pertama", "kind": "fallback",
            "models": "[\"m1\",\"m2\"]",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-02T00:00:00.000Z",
        });
        let v = combo_response(&row).unwrap();
        let keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            ["id", "name", "kind", "models", "createdAt", "updatedAt"]
        );
        assert_eq!(v["models"], json!(["m1", "m2"]));
        // models bukan JSON valid -> [] persis parseJson fallback.
        let broken = json!({
            "id": "c3", "name": "rusak", "kind": null,
            "models": "bukan-json",
            "createdAt": "t", "updatedAt": "t",
        });
        assert_eq!(combo_response(&broken).unwrap()["models"], json!([]));
        // models NULL -> [] (parseJson default []), bukan null.
        let null_models = json!({
            "id": "c4", "name": "x", "kind": null, "models": null,
            "createdAt": "t", "updatedAt": "t",
        });
        assert_eq!(combo_response(&null_models).unwrap()["models"], json!([]));
        // models string JSON valid berisi escape surrogate tunggal: JS
        // JSON.parse menerima, serde tidak -> fallback Node.
        let surrogate = json!({
            "id": "c5", "name": "x", "kind": null,
            "models": "[\"\\uD800\"]",
            "createdAt": "t", "updatedAt": "t",
        });
        assert_eq!(combo_response(&surrogate), None);
        // Kolom hilang -> null persis rowToCombo.
        let minimal = json!({ "id": "c6", "models": "[]" });
        let v = combo_response(&minimal).unwrap();
        assert_eq!(v["name"], Value::Null);
        assert_eq!(v["kind"], Value::Null);
        assert_eq!(v["createdAt"], Value::Null);
        assert_eq!(v["updatedAt"], Value::Null);
    }
}
