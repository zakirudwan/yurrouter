//! Batch API #52: GET /api/cli-tools/antigravity-mitm/alias +
//! GET /api/auth/mfa/status + GET /api/free-pool/quota read-only
//! (docs/rust-mitm-mfa-freepool-quota-spec.md). Cermin persis:
//! - `src/app/api/cli-tools/antigravity-mitm/alias/route.js` (GET) +
//!   `getMitmAlias` di `src/lib/db/repos/aliasRepo.js` +
//!   `makeKv` di `src/lib/db/helpers/kvStore.js`;
//! - `src/app/api/auth/mfa/status/route.js` (GET) +
//!   `getMfaState` di `src/lib/auth/mfaState.js`;
//! - `src/app/api/free-pool/quota/route.js` (GET) +
//!   `getFreePoolQuotaView`/`activeConnectionsByProvider` di
//!   `open-sse/services/freePool/service.js` +
//!   `deserializeState`/`isExhausted`/`rollWindows`/`effectiveLimit`
//!   di `open-sse/services/freePool/quota.js` +
//!   `listFreeQuotaStates`/`listFreeCatalogEntries` di
//!   `src/lib/db/repos/freePoolRepo.js` +
//!   `getProviderConnections` di `src/lib/db/repos/connectionsRepo.js`.
//!
//! Hanya GET read-only. Nilai yang tidak bisa dicerminkan persis
//! (BLOB, integer di luar safe JS, REAL non-finite, JSON yang mungkin
//! sah di JS tapi tidak di serde, kunci warisan Object.prototype,
//! priority koneksi non-number, kapabilitas/providers non-string)
//! -> None = fallback Node utuh.

use std::collections::HashMap;

use serde_json::{json, Map, Value};
use yur_db::SqlScalar;

use crate::api::{js_ordered_mut, js_truthy};
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};
use crate::usage::INHERITED_KEYS;

const MINUTE_MS: f64 = 60_000.0;
const DAY_MS: f64 = 86_400_000.0;
const MAX_JS_INT: f64 = 9_007_199_254_740_991.0;

/// Nilai angka JS -> JSON number dengan format JSON.stringify JS
/// (1.0 -> 1, -0 -> 0). None bila format serde beda / tidak finite.
pub(crate) fn js_number_value(f: f64) -> Option<Value> {
    if !f.is_finite() {
        return None;
    }
    if f == 0.0 {
        return Some(json!(0));
    }
    if f.fract() == 0.0 && f.abs() <= MAX_JS_INT {
        return Some(json!(f as i64));
    }
    let n = serde_json::Number::from_f64(f)?;
    let v = Value::Number(n);
    if json_js_stringify_safe(&v) {
        Some(v)
    } else {
        None
    }
}

/// `parseJson(value, null)` untuk nilai kv mentah: NULL/JSON rusak ->
/// null; TEXT JSON valid -> parsed; number -> dirinya; BLOB / angka
/// tak terwakili -> None (fallback Node).
pub(crate) fn parse_kv_value(stored: &SqlScalar) -> Option<Value> {
    match stored {
        SqlScalar::Null => Some(Value::Null),
        SqlScalar::Text(raw) => match parse_stored_json(raw) {
            Err(()) => None,
            Ok(None) => Some(Value::Null),
            Ok(Some(v)) => Some(v),
        },
        SqlScalar::Integer(n) => {
            if n.unsigned_abs() > 9_007_199_254_740_991 {
                return None;
            }
            Some(json!(n))
        }
        SqlScalar::Real(f) => js_number_value(*f),
        SqlScalar::Blob => None,
    }
}

// ===== GET /api/cli-tools/antigravity-mitm/alias =====

/// `getMitmAlias(toolName)` untuk `?tool=` truthy:
/// `const v = await mitmKv.get(toolName); return v || {};` lalu
/// route `{ aliases }`.
pub fn mitm_alias_tool_response(stored: Option<&SqlScalar>) -> Option<Value> {
    let parsed = match stored {
        None => Value::Null,
        Some(s) => parse_kv_value(s)?,
    };
    let aliases = if js_truthy(Some(&parsed)) {
        parsed
    } else {
        json!({})
    };
    let mut out = Map::new();
    out.insert("aliases".into(), aliases);
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

/// `getMitmAlias()` tanpa tool: `mitmKv.getAll()` =
/// `SELECT key, value FROM kv WHERE scope = 'mitmAlias'` tanpa ORDER
/// BY, `out[r.key] = parseJson(r.value)` (default null: JSON rusak
/// tetap jadi kunci bernilai null). Kunci warisan Object.prototype ->
/// fallback Node (assignment `out["__proto__"]` mengubah prototype).
pub fn mitm_alias_all_response(rows: &[(String, String)]) -> Option<Value> {
    let mut aliases = Map::new();
    for (key, raw) in rows {
        if INHERITED_KEYS.contains(&key.as_str()) {
            return None;
        }
        match parse_stored_json(raw) {
            Err(()) => return None,
            // parseJson(raw) default null: JSON rusak tetap jadi kunci
            // bernilai null di out[r.key] = parseJson(r.value).
            Ok(None) => {
                aliases.insert(key.clone(), Value::Null);
            }
            Ok(Some(v)) => {
                aliases.insert(key.clone(), v);
            }
        }
    }
    let mut out = Map::new();
    out.insert("aliases".into(), Value::Object(aliases));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

// ===== GET /api/auth/mfa/status =====

/// `getMfaState()` -> `kv dashboardMfa/state` parseJson fallback null,
/// lalu `{ enabled: !!state?.enabled, backupCodesRemaining:
/// Array.isArray(state?.backupCodeHashes) ? length : 0,
/// enabledAt: state?.enabledAt || null }`. Tidak pernah memuat
/// secretEnc: hanya tiga field ini yang keluar.
pub fn mfa_status_response(stored: Option<&SqlScalar>) -> Option<Value> {
    let state = match stored {
        None => Value::Null,
        Some(s) => parse_kv_value(s)?,
    };
    let (enabled, backup, enabled_at) = match &state {
        Value::Object(map) => {
            let enabled = js_truthy(map.get("enabled"));
            let backup = match map.get("backupCodeHashes") {
                Some(Value::Array(items)) => json!(items.len()),
                _ => json!(0),
            };
            let enabled_at = match map.get("enabledAt") {
                Some(v) if js_truthy(Some(v)) => v.clone(),
                _ => Value::Null,
            };
            (enabled, backup, enabled_at)
        }
        // String/number/bool/array: property access JS undefined.
        _ => (false, json!(0), Value::Null),
    };
    let mut out = Map::new();
    out.insert("enabled".into(), json!(enabled));
    out.insert("backupCodesRemaining".into(), backup);
    out.insert("enabledAt".into(), enabled_at);
    let mut value = Value::Object(out);
    // enabledAt bisa nilai JSON apa pun (termasuk objek): urutan kunci
    // integer-like harus ikut JSON.stringify seperti route lain.
    js_ordered_mut(&mut value);
    if !json_js_stringify_safe(&value) {
        return None;
    }
    Some(value)
}

// ===== GET /api/free-pool/quota =====

/// 14 field createQuotaState/deserializeState (quota.js).
#[derive(Clone)]
struct QuotaState {
    rpm_used: f64,
    rpm_window_start: f64,
    rpd_used: f64,
    rpd_window_start: f64,
    tpm_used: f64,
    tpm_window_start: f64,
    tpd_used: f64,
    tpd_window_start: f64,
    learned_rpm: Option<f64>,
    learned_rpd: Option<f64>,
    learned_tpm: Option<f64>,
    learned_tpd: Option<f64>,
    exhausted_until: Option<f64>,
}

impl Default for QuotaState {
    fn default() -> Self {
        Self {
            rpm_used: 0.0,
            rpm_window_start: 0.0,
            rpd_used: 0.0,
            rpd_window_start: 0.0,
            tpm_used: 0.0,
            tpm_window_start: 0.0,
            tpd_used: 0.0,
            tpd_window_start: 0.0,
            learned_rpm: None,
            learned_rpd: None,
            learned_tpm: None,
            learned_tpd: None,
            exhausted_until: None,
        }
    }
}

fn state_number(row: &Value, key: &str) -> f64 {
    match row.get(key) {
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()).unwrap_or(0.0),
        _ => 0.0,
    }
}

fn state_opt_number(row: &Value, key: &str) -> Option<f64> {
    match row.get(key) {
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        _ => None,
    }
}

impl QuotaState {
    /// `deserializeState(row)`: mulai dari createQuotaState, salin
    /// field hanya bila `typeof v === "number" && Number.isFinite(v)`.
    fn from_row(row: &Value) -> Self {
        Self {
            rpm_used: state_number(row, "rpmUsed"),
            rpm_window_start: state_number(row, "rpmWindowStart"),
            rpd_used: state_number(row, "rpdUsed"),
            rpd_window_start: state_number(row, "rpdWindowStart"),
            tpm_used: state_number(row, "tpmUsed"),
            tpm_window_start: state_number(row, "tpmWindowStart"),
            tpd_used: state_number(row, "tpdUsed"),
            tpd_window_start: state_number(row, "tpdWindowStart"),
            learned_rpm: state_opt_number(row, "learnedRpm"),
            learned_rpd: state_opt_number(row, "learnedRpd"),
            learned_tpm: state_opt_number(row, "learnedTpm"),
            learned_tpd: state_opt_number(row, "learnedTpd"),
            exhausted_until: state_opt_number(row, "exhaustedUntil"),
        }
    }

    /// `rollWindows(state, nowMs)`: window menit rolling 60 s dan
    /// window hari kalender UTC; reset pasangan used+windowStart.
    fn roll_windows(&mut self, now_ms: i64) {
        let now = now_ms as f64;
        if self.rpm_window_start == 0.0 || now - self.rpm_window_start >= MINUTE_MS {
            self.rpm_window_start = now;
            self.rpm_used = 0.0;
            self.tpm_window_start = now;
            self.tpm_used = 0.0;
        }
        let day_start = (now_ms.div_euclid(86_400_000) * 86_400_000) as f64;
        if self.rpd_window_start == 0.0 || self.rpd_window_start < day_start {
            self.rpd_window_start = day_start;
            self.rpd_used = 0.0;
            self.tpd_window_start = day_start;
            self.tpd_used = 0.0;
        }
    }
}

/// `effectiveLimit(learned, catalog)`: learned number > 0 menang;
/// lalu catalog number > 0; selain itu None (= null).
fn effective_limit(learned: Option<f64>, catalog: Option<&Value>) -> Option<f64> {
    if let Some(l) = learned {
        if l > 0.0 {
            return Some(l);
        }
    }
    if let Some(Value::Number(n)) = catalog {
        if let Some(f) = n.as_f64() {
            if f.is_finite() && f > 0.0 {
                return Some(f);
            }
        }
    }
    None
}

/// `isExhausted(state, limits, nowMs)` setelah roll: cooldown
/// lebih dulu, lalu rpm/rpd/tpm/tpd berurutan.
fn check_exhausted(
    state: &mut QuotaState,
    limits: [Option<&Value>; 4],
    now_ms: i64,
) -> (bool, Option<&'static str>, Option<f64>) {
    state.roll_windows(now_ms);
    let now = now_ms as f64;
    if let Some(until) = state.exhausted_until {
        if until != 0.0 && now < until {
            return (true, Some("cooldown"), Some(until));
        }
    }
    let day_start = (now_ms.div_euclid(86_400_000) * 86_400_000) as f64;
    let checks: [(&'static str, f64, Option<f64>, f64); 4] = [
        (
            "rpm",
            state.rpm_used,
            effective_limit(state.learned_rpm, limits[0]),
            state.rpm_window_start + MINUTE_MS,
        ),
        (
            "rpd",
            state.rpd_used,
            effective_limit(state.learned_rpd, limits[1]),
            day_start + DAY_MS,
        ),
        (
            "tpm",
            state.tpm_used,
            effective_limit(state.learned_tpm, limits[2]),
            state.tpm_window_start + MINUTE_MS,
        ),
        (
            "tpd",
            state.tpd_used,
            effective_limit(state.learned_tpd, limits[3]),
            day_start + DAY_MS,
        ),
    ];
    for (metric, used, limit, reset_at_ms) in checks {
        if let Some(limit) = limit {
            if used >= limit {
                return (true, Some(metric), Some(reset_at_ms));
            }
        }
    }
    (false, None, None)
}

fn col_or_null(row: &Value, key: &str) -> Value {
    row.get(key).cloned().unwrap_or(Value::Null)
}

/// `rowToEntry(row).routable === 1`:
/// `row.routable === 1 || row.routable === true ? 1 : 0`.
fn routable_flag(row: &Value) -> bool {
    match row.get("routable") {
        Some(Value::Bool(true)) => true,
        Some(Value::Number(n)) => n.as_f64() == Some(1.0),
        _ => false,
    }
}

/// `capabilities: e.capabilities || ["chat"]` dengan
/// `parseJson(row.capabilities, ["chat"])` seperti rowToEntry.
fn capabilities_value(row: &Value) -> Option<Value> {
    let fallback = json!(["chat"]);
    let parsed = match row.get("capabilities") {
        None | Some(Value::Null) => fallback.clone(),
        Some(Value::String(s)) => match parse_stored_json(s) {
            Err(()) => return None,
            Ok(None) => fallback.clone(),
            Ok(Some(v)) => v,
        },
        Some(other) => other.clone(),
    };
    if js_truthy(Some(&parsed)) {
        Some(parsed)
    } else {
        Some(fallback)
    }
}

fn consecutive_failures_value(row: &Value) -> Value {
    match row.get("consecutiveFailures") {
        Some(v) if js_truthy(Some(v)) => v.clone(),
        _ => json!(0),
    }
}

/// GET /api/free-pool/quota: join `freeCatalog` + `freeQuota` +
/// koneksi aktif per provider, roll window kuota, hitung exhausted,
/// output urutan kunci persis `getFreePoolQuotaView` + `{rows,total}`.
/// `now_ms` = Date.now() sekali per request di pemanggil.
pub fn quota_response(
    catalog_rows: &[Value],
    quota_rows: &[Value],
    connection_rows: &[Value],
    now_ms: i64,
) -> Option<Value> {
    // quotaByKey: Map `${r.provider}|${r.modelId}` — duplikat: terakhir menang.
    let mut quota_by_key: HashMap<String, &Value> = HashMap::new();
    for row in quota_rows {
        let provider = row.get("provider")?.as_str()?;
        let model_id = row.get("modelId")?.as_str()?;
        quota_by_key.insert(format!("{provider}|{model_id}"), row);
    }

    // activeConnectionsByProvider: getProviderConnections({isActive:true})
    // urut stabil `(a.priority || 999) - (b.priority || 999)`, ambil
    // koneksi pertama per provider. Nilai yang hanya memengaruhi
    // hasil: id dan provider.
    let mut active: Vec<(f64, &Value)> = Vec::with_capacity(connection_rows.len());
    for row in connection_rows {
        // SQL sudah `WHERE isActive = 1`; jaga-jaga filter ulang
        // seperti rowToConn (`isActive === 1 || isActive === true`).
        let is_active = match row.get("isActive") {
            Some(Value::Bool(b)) => *b,
            Some(Value::Number(n)) => n.as_f64() == Some(1.0),
            _ => false,
        };
        if !is_active {
            continue;
        }
        let key = match row.get("priority") {
            None | Some(Value::Null) => 999.0,
            Some(Value::Number(n)) => match n.as_f64() {
                Some(f) if f.is_finite() => {
                    if f == 0.0 {
                        999.0
                    } else {
                        f
                    }
                }
                _ => return None,
            },
            _ => return None,
        };
        active.push((key, row));
    }
    active.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut by_provider: HashMap<String, Value> = HashMap::new();
    for (_, row) in active {
        let provider = row.get("provider")?.as_str()?;
        if by_provider.contains_key(provider) {
            continue;
        }
        let id = match row.get("id") {
            Some(v) if js_truthy(Some(v)) => v.clone(),
            _ => Value::Null,
        };
        by_provider.insert(provider.to_string(), id);
    }

    let mut rows_out: Vec<Value> = Vec::with_capacity(catalog_rows.len());
    for row in catalog_rows {
        let provider = row.get("provider")?.as_str()?;
        let model_id = row.get("modelId")?.as_str()?;
        let connection_id = by_provider.get(provider).cloned().unwrap_or(Value::Null);
        let connected = js_truthy(Some(&connection_id));

        let mut state = match quota_by_key.get(&format!("{provider}|{model_id}")) {
            Some(qrow) => QuotaState::from_row(qrow),
            None => QuotaState::default(),
        };

        let limits_row = [
            row.get("rpmLimit"),
            row.get("rpdLimit"),
            row.get("tpmLimit"),
            row.get("tpdLimit"),
        ];
        let (exhausted, reason, reset_at_ms) = check_exhausted(&mut state, limits_row, now_ms);

        let mut limits = Map::new();
        limits.insert("rpm".into(), col_or_null(row, "rpmLimit"));
        limits.insert("rpd".into(), col_or_null(row, "rpdLimit"));
        limits.insert("tpm".into(), col_or_null(row, "tpmLimit"));
        limits.insert("tpd".into(), col_or_null(row, "tpdLimit"));

        let opt_json = |v: Option<f64>| -> Option<Value> {
            match v {
                Some(f) => js_number_value(f),
                None => Some(Value::Null),
            }
        };

        let mut learned = Map::new();
        learned.insert("rpm".into(), opt_json(state.learned_rpm)?);
        learned.insert("rpd".into(), opt_json(state.learned_rpd)?);
        learned.insert("tpm".into(), opt_json(state.learned_tpm)?);
        learned.insert("tpd".into(), opt_json(state.learned_tpd)?);

        let mut used = Map::new();
        used.insert("rpm".into(), js_number_value(state.rpm_used)?);
        used.insert("rpd".into(), js_number_value(state.rpd_used)?);
        used.insert("tpm".into(), js_number_value(state.tpm_used)?);
        used.insert("tpd".into(), js_number_value(state.tpd_used)?);

        let capabilities = capabilities_value(row)?;
        let mut item = Map::new();
        item.insert("provider".into(), json!(provider));
        item.insert("modelId".into(), json!(model_id));
        item.insert("displayName".into(), col_or_null(row, "displayName"));
        item.insert("status".into(), col_or_null(row, "status"));
        item.insert("source".into(), col_or_null(row, "source"));
        item.insert("routable".into(), json!(routable_flag(row)));
        item.insert("connected".into(), json!(connected));
        item.insert("connectionId".into(), connection_id);
        item.insert("limits".into(), Value::Object(limits));
        item.insert("learned".into(), Value::Object(learned));
        item.insert("used".into(), Value::Object(used));
        item.insert("exhausted".into(), json!(exhausted));
        item.insert(
            "exhaustedReason".into(),
            match reason {
                Some(r) => json!(r),
                None => Value::Null,
            },
        );
        item.insert(
            "resetAtMs".into(),
            match reset_at_ms {
                Some(f) => js_number_value(f)?,
                None => Value::Null,
            },
        );
        item.insert("contextWindow".into(), col_or_null(row, "contextWindow"));
        item.insert("capabilities".into(), capabilities);
        item.insert("power".into(), col_or_null(row, "power"));
        item.insert("fetchedAt".into(), col_or_null(row, "fetchedAt"));
        item.insert("verifiedAt".into(), col_or_null(row, "verifiedAt"));
        item.insert(
            "observedModelId".into(),
            col_or_null(row, "observedModelId"),
        );
        item.insert("observedAt".into(), col_or_null(row, "observedAt"));
        item.insert(
            "consecutiveFailures".into(),
            consecutive_failures_value(row),
        );
        item.insert("lastError".into(), col_or_null(row, "lastError"));
        item.insert("lastSeenAt".into(), col_or_null(row, "lastSeenAt"));
        rows_out.push(Value::Object(item));
    }

    let total = rows_out.len();
    let mut out = Map::new();
    out.insert("rows".into(), Value::Array(rows_out));
    out.insert("total".into(), json!(total));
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

    #[test]
    fn mitm_alias_tool_variants() {
        // Tanpa baris -> {}.
        assert_eq!(
            mitm_alias_tool_response(None).unwrap(),
            json!({"aliases": {}})
        );
        // JSON null/false/0/string kosong -> {}.
        for raw in ["null", "false", "0", "\"\"", "rusak"] {
            assert_eq!(
                mitm_alias_tool_response(Some(&SqlScalar::Text(raw.into()))).unwrap(),
                json!({"aliases": {}})
            );
        }
        // Objek: kunci integer-like diurutkan ala JSON.stringify.
        let v = mitm_alias_tool_response(Some(&SqlScalar::Text(
            r#"{"b":1,"10":2,"a":3,"2":4}"#.into(),
        )))
        .unwrap();
        assert_eq!(v.to_string(), r#"{"aliases":{"2":4,"10":2,"b":1,"a":3}}"#);
        // Non-objek truthy dikembalikan apa adanya.
        assert_eq!(
            mitm_alias_tool_response(Some(&SqlScalar::Text("5".into()))).unwrap(),
            json!({"aliases": 5})
        );
        assert_eq!(
            mitm_alias_tool_response(Some(&SqlScalar::Text("[1,2]".into()))).unwrap(),
            json!({"aliases": [1, 2]})
        );
        // REAL integer-valued -> angka JS, REAL pecahan/eksponen ->
        // format serde cocok / fallback.
        assert!(mitm_alias_tool_response(Some(&SqlScalar::Blob)).is_none());
        assert_eq!(
            mitm_alias_tool_response(Some(&SqlScalar::Real(1.0))).unwrap(),
            json!({"aliases": 1})
        );
        assert_eq!(
            mitm_alias_tool_response(Some(&SqlScalar::Real(1.5))).unwrap(),
            json!({"aliases": 1.5})
        );
        assert!(mitm_alias_tool_response(Some(&SqlScalar::Real(1e-6))).is_none());
        assert!(mitm_alias_tool_response(Some(&SqlScalar::Real(f64::INFINITY))).is_none());
        // Integer 0 -> {}, integer nonzero -> angka.
        assert_eq!(
            mitm_alias_tool_response(Some(&SqlScalar::Integer(0))).unwrap(),
            json!({"aliases": {}})
        );
        assert_eq!(
            mitm_alias_tool_response(Some(&SqlScalar::Integer(7))).unwrap(),
            json!({"aliases": 7})
        );
        // Integer di luar safe JS -> fallback.
        assert!(
            mitm_alias_tool_response(Some(&SqlScalar::Integer(9_007_199_254_740_992))).is_none()
        );
    }

    #[test]
    fn mitm_alias_all_order_and_fallback() {
        let rows = vec![
            (
                "antigravity".to_string(),
                r#"{"claude":"x","2":"y"}"#.to_string(),
            ),
            ("cursor".to_string(), "null".to_string()),
            ("rusak".to_string(), "bukan-json".to_string()),
            ("arr".to_string(), "[1]".to_string()),
        ];
        let v = mitm_alias_all_response(&rows).unwrap();
        assert_eq!(
            v,
            json!({"aliases": {"antigravity": {"claude": "x", "2": "y"},
                "cursor": null, "rusak": null, "arr": [1]}})
        );
        assert_eq!(
            v.to_string(),
            r#"{"aliases":{"antigravity":{"2":"y","claude":"x"},"cursor":null,"rusak":null,"arr":[1]}}"#
        );
        // Kunci warisan Object.prototype -> fallback.
        assert!(mitm_alias_all_response(&[("__proto__".into(), "{}".into())]).is_none());
        assert!(mitm_alias_all_response(&[("constructor".into(), "{}".into())]).is_none());
        // Angka float 1.0 di JSON -> serde beda format -> fallback.
        assert!(mitm_alias_all_response(&[("a".into(), "1.0".into())]).is_none());
        // Kosong -> {aliases:{}}.
        assert_eq!(
            mitm_alias_all_response(&[]).unwrap(),
            json!({"aliases": {}})
        );
    }

    #[test]
    fn mfa_status_variants() {
        assert_eq!(
            mfa_status_response(None).unwrap(),
            json!({"enabled": false, "backupCodesRemaining": 0, "enabledAt": null})
        );
        let full = mfa_status_response(Some(&SqlScalar::Text(
            r#"{"enabled":true,"secretEnc":{"s":1},"backupCodeHashes":["a","b","c"],"enabledAt":"2026-01-01T00:00:00.000Z"}"#.into(),
        )))
        .unwrap();
        assert_eq!(
            full,
            json!({"enabled": true, "backupCodesRemaining": 3,
                "enabledAt": "2026-01-01T00:00:00.000Z"})
        );
        assert!(!full.to_string().contains("secretEnc"));
        // enabled truthy non-bool, backup bukan array, enabledAt falsy.
        assert_eq!(
            mfa_status_response(Some(&SqlScalar::Text(
                r#"{"enabled":[],"backupCodeHashes":"x","enabledAt":""}"#.into()
            )))
            .unwrap(),
            json!({"enabled": true, "backupCodesRemaining": 0, "enabledAt": null})
        );
        // State non-objek -> default.
        for raw in ["null", "true", "\"x\"", "5", "[1,2]", "rusak"] {
            assert_eq!(
                mfa_status_response(Some(&SqlScalar::Text(raw.into()))).unwrap(),
                json!({"enabled": false, "backupCodesRemaining": 0, "enabledAt": null}),
                "raw={raw}"
            );
        }
        // enabledAt truthy apa pun dikembalikan.
        assert_eq!(
            mfa_status_response(Some(&SqlScalar::Text(
                r#"{"enabled":false,"backupCodeHashes":["a"],"enabledAt":123}"#.into()
            )))
            .unwrap(),
            json!({"enabled": false, "backupCodesRemaining": 1, "enabledAt": 123})
        );
        // enabledAt objek: kunci integer-like ikut urutan JSON.stringify.
        assert_eq!(
            mfa_status_response(Some(&SqlScalar::Text(
                r#"{"enabledAt":{"10":1,"2":2,"b":3}}"#.into()
            )))
            .unwrap()
            .to_string(),
            r#"{"enabled":false,"backupCodesRemaining":0,"enabledAt":{"2":2,"10":1,"b":3}}"#
        );
        // Float 1.0 -> fallback; BLOB -> fallback.
        assert!(
            mfa_status_response(Some(&SqlScalar::Text("{\"enabledAt\":1.0}".into()))).is_none()
        );
        assert!(mfa_status_response(Some(&SqlScalar::Blob)).is_none());
    }

    fn catalog_row(provider: &str, model: &str, extra: Value) -> Value {
        let mut row = json!({
            "provider": provider, "modelId": model, "displayName": null,
            "source": "seed", "status": "active",
            "rpmLimit": null, "rpdLimit": null, "tpmLimit": null, "tpdLimit": null,
            "contextWindow": null, "capabilities": "[\"chat\"]",
            "power": null, "routable": 0,
            "fetchedAt": null, "verifiedAt": null,
            "observedModelId": null, "observedAt": null,
            "consecutiveFailures": 0, "lastError": null, "lastSeenAt": null,
        });
        if let (Value::Object(base), Value::Object(extra)) = (&mut row, extra) {
            for (k, v) in extra {
                base.insert(k, v);
            }
        }
        row
    }

    fn quota_row(provider: &str, model: &str, extra: Value) -> Value {
        let mut row = json!({
            "provider": provider, "modelId": model,
            "rpmUsed": 0, "rpmWindowStart": 0,
            "rpdUsed": 0, "rpdWindowStart": 0,
            "tpmUsed": 0, "tpmWindowStart": 0,
            "tpdUsed": 0, "tpdWindowStart": 0,
            "learnedRpm": null, "learnedRpd": null,
            "learnedTpm": null, "learnedTpd": null,
            "exhaustedUntil": null, "last429At": null,
        });
        if let (Value::Object(base), Value::Object(extra)) = (&mut row, extra) {
            for (k, v) in extra {
                base.insert(k, v);
            }
        }
        row
    }

    #[test]
    fn quota_join_roll_exhaust_and_order() {
        let now: i64 = 1_700_000_000_000; // 2023-11-14T22:13:20Z
        let future: i64 = 4_102_444_800_000;
        let catalog = vec![
            catalog_row(
                "openai",
                "a",
                json!({"rpmLimit": 10, "rpdLimit": 100, "tpmLimit": 1000,
                    "tpdLimit": 10000, "routable": 1,
                    "capabilities": r#"{"z":1,"10":2,"2":3}"#,
                    "displayName": "A"}),
            ),
            catalog_row("anthropic", "b", json!({"capabilities": "rusak"})),
            catalog_row("zeta", "c", json!({"consecutiveFailures": null})),
        ];
        let quota = vec![
            quota_row(
                "openai",
                "a",
                json!({"rpmUsed": 3, "rpmWindowStart": future,
                    "rpdUsed": 4, "rpdWindowStart": future,
                    "tpmUsed": 5, "tpmWindowStart": future,
                    "tpdUsed": 6, "tpdWindowStart": future,
                    "learnedRpm": 3, "learnedRpd": 50,
                    "learnedTpm": null, "learnedTpd": 0,
                    "exhaustedUntil": 0}),
            ),
            quota_row(
                "anthropic",
                "b",
                json!({"rpmUsed": 9, "rpmWindowStart": 0,
                    "rpdUsed": 8, "rpdWindowStart": 0,
                    "tpmUsed": 2, "tpmWindowStart": future,
                    "learnedTpd": null}),
            ),
            // Duplikat provider|model: terakhir menang.
            quota_row("zeta", "c", json!({"rpmUsed": 1, "rpmWindowStart": future})),
            quota_row(
                "zeta",
                "c",
                json!({"rpmUsed": 7, "rpmWindowStart": future,
                    "exhaustedUntil": future}),
            ),
        ];
        let conns = vec![
            json!({"id": "c-late", "provider": "openai", "priority": 0, "isActive": 1}),
            json!({"id": "c-first", "provider": "openai", "priority": 2, "isActive": 1}),
            json!({"id": "c-inactive", "provider": "anthropic", "priority": 1, "isActive": 0}),
            json!({"id": "c-null", "provider": "zeta", "priority": null, "isActive": 1}),
        ];
        let v = quota_response(&catalog, &quota, &conns, now).unwrap();
        let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, vec!["rows", "total"]);
        assert_eq!(v["total"], json!(3));
        let rows = v["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 3);

        let r0 = &rows[0];
        let r0_keys: Vec<_> = r0.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            r0_keys,
            vec![
                "provider",
                "modelId",
                "displayName",
                "status",
                "source",
                "routable",
                "connected",
                "connectionId",
                "limits",
                "learned",
                "used",
                "exhausted",
                "exhaustedReason",
                "resetAtMs",
                "contextWindow",
                "capabilities",
                "power",
                "fetchedAt",
                "verifiedAt",
                "observedModelId",
                "observedAt",
                "consecutiveFailures",
                "lastError",
                "lastSeenAt"
            ]
        );
        assert_eq!(r0["connected"], json!(true));
        assert_eq!(r0["connectionId"], json!("c-first"));
        assert_eq!(r0["routable"], json!(true));
        assert_eq!(
            r0["limits"],
            json!({"rpm": 10, "rpd": 100, "tpm": 1000, "tpd": 10000})
        );
        assert_eq!(
            r0["learned"],
            json!({"rpm": 3, "rpd": 50, "tpm": null, "tpd": 0})
        );
        assert_eq!(r0["used"], json!({"rpm": 3, "rpd": 4, "tpm": 5, "tpd": 6}));
        assert_eq!(r0["exhausted"], json!(true));
        assert_eq!(r0["exhaustedReason"], json!("rpm"));
        assert_eq!(r0["resetAtMs"], json!(future + 60_000));
        assert_eq!(r0["capabilities"].to_string(), r#"{"2":3,"10":2,"z":1}"#);

        // Baris 1: window menit/hari lama -> roll ke 0; limit unknown
        // -> tidak exhausted. capabilities rusak -> ["chat"].
        let r1 = &rows[1];
        assert_eq!(r1["connected"], json!(false));
        assert_eq!(r1["connectionId"], Value::Null);
        assert_eq!(r1["used"], json!({"rpm": 0, "rpd": 0, "tpm": 0, "tpd": 0}));
        assert_eq!(r1["capabilities"], json!(["chat"]));
        assert_eq!(
            r1["limits"],
            json!({"rpm": null, "rpd": null, "tpm": null, "tpd": null})
        );
        assert_eq!(r1["exhausted"], json!(false));
        assert_eq!(r1["exhaustedReason"], Value::Null);
        assert_eq!(r1["resetAtMs"], Value::Null);

        // Baris 2: duplikat terakhir menang, cooldown menang dari rpm;
        // priority null -> 999 tetap memilih koneksi zeta.
        let r2 = &rows[2];
        assert_eq!(r2["connectionId"], json!("c-null"));
        assert_eq!(r2["used"], json!({"rpm": 7, "rpd": 0, "tpm": 0, "tpd": 0}));
        assert_eq!(r2["exhausted"], json!(true));
        assert_eq!(r2["exhaustedReason"], json!("cooldown"));
        assert_eq!(r2["resetAtMs"], json!(future));
        assert_eq!(r2["consecutiveFailures"], json!(0));
    }

    #[test]
    fn quota_day_and_tpd_and_learned_limits() {
        let now: i64 = 1_700_000_000_000;
        let day_start = (now / 86_400_000) * 86_400_000;
        let future: i64 = 4_102_444_800_000;
        // rpd exhausted (reset = dayStart + DAY_MS).
        let catalog = vec![catalog_row(
            "p",
            "m",
            json!({"rpdLimit": 5, "learnedRpd": 2, "tpdLimit": 100}),
        )];
        let quota = vec![quota_row(
            "p",
            "m",
            json!({"rpdUsed": 5, "rpdWindowStart": future,
                "learnedRpd": 2, "tpdUsed": 100,
                "tpdWindowStart": future}),
        )];
        let v = quota_response(&catalog, &quota, &[], now).unwrap();
        assert_eq!(v["rows"][0]["exhausted"], json!(true));
        assert_eq!(v["rows"][0]["exhaustedReason"], json!("rpd"));
        assert_eq!(v["rows"][0]["resetAtMs"], json!(day_start + 86_400_000));

        // tpd exhausted + learned limit 0 falls back ke catalog.
        let catalog2 = vec![catalog_row(
            "p",
            "m",
            json!({"tpdLimit": 100, "rpmLimit": 10}),
        )];
        let quota2 = vec![quota_row(
            "p",
            "m",
            json!({"learnedRpm": 0, "rpmUsed": 10,
                "rpmWindowStart": future,
                "rpdWindowStart": future,
                "tpdUsed": 100, "tpdWindowStart": future}),
        )];
        let v2 = quota_response(&catalog2, &quota2, &[], now).unwrap();
        // rpm wins over tpd when rpm also exhausted (catalog rpmLimit 10).
        assert_eq!(v2["rows"][0]["exhaustedReason"], json!("rpm"));
        assert_eq!(v2["rows"][0]["learned"]["rpm"], json!(0));
        assert_eq!(v2["rows"][0]["resetAtMs"], json!(future + 60_000));

        // tpd exhausted saja.
        let catalog3 = vec![catalog_row("p", "m", json!({"tpdLimit": 100}))];
        let v3 = quota_response(&catalog3, &quota2, &[], now).unwrap();
        assert_eq!(v3["rows"][0]["exhaustedReason"], json!("tpd"));
        assert_eq!(v3["rows"][0]["resetAtMs"], json!(day_start + 86_400_000));

        // Tanpa baris kuota & katalog kosong.
        let empty = quota_response(&[], &[], &[], now).unwrap();
        assert_eq!(empty, json!({"rows": [], "total": 0}));
    }

    #[test]
    fn quota_fallback_cases() {
        let catalog = vec![catalog_row("p", "m", json!({}))];
        // BLOB/float tak terformat di capabilities -> fallback.
        let bad_caps = vec![catalog_row("p", "m", json!({"capabilities": "1.0"}))];
        assert!(quota_response(&bad_caps, &[], &[], 0).is_none());
        // Priority non-number -> fallback.
        let bad_conn = vec![json!({"id": "c", "provider": "p", "priority": "x", "isActive": 1})];
        assert!(quota_response(&catalog, &[], &bad_conn, 0).is_none());
        // Provider katalog non-string -> fallback.
        let bad_provider = vec![catalog_row("p", "m", json!({"provider": 5}))];
        assert!(quota_response(&bad_provider, &[], &[], 0).is_none());
        // Provider/modelId kuota non-string -> fallback.
        let bad_quota = vec![quota_row("p", "m", json!({"provider": 5}))];
        assert!(quota_response(&catalog, &bad_quota, &[], 0).is_none());
    }
}
