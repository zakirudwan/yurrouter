//! Batch API #58: GET /api/providers/client read-only
//! (docs/rust-batch58-providers-client.md).
//!
//! Cermin persis:
//! - `src/app/api/providers/client/route.js` (GET) + helper lokal
//!   `maskName`, `sanitize`, `isUsageEligible`, `parsePositiveInt`,
//!   `sortConnections`;
//! - `src/lib/db/repos/connectionsRepo.js` (`rowToConn`,
//!   `getProviderConnections` urut stabil `(priority || 999)` naik);
//! - `src/lib/yur/connCrypto.js` (`decryptConnectionData` lewat
//!   `api::row_to_conn` / `yur-db::conn_crypto`);
//! - `src/shared/constants/providers.js` (`USAGE_SUPPORTED_PROVIDERS`,
//!   `USAGE_APIKEY_PROVIDERS` dari feature flag registry ter-embed);
//! - `open-sse/services/minimaxCodeLease.js` (`isLeaseConnection`:
//!   `authType === "mcode-lease"`);
//! - `src/lib/oauth/providers/index.js` (`backfillCodexEmails`):
//!   bila ada koneksi `codex`/`oauth` ber-`idToken` yang email atau
//!   `providerSpecificData.chatgptAccountId`-nya kosong, route JS
//!   memutasi DB -> Rust fallback Node utuh.
//!
//! Hanya GET read-only, tanpa jaringan dan tanpa menulis file.
//! Semua nilai yang tidak bisa dicerminkan persis (BLOB, integer di
//! luar safe JS, angka dengan format JSON.stringify berbeda, JSON
//! mungkin sah di JS tapi tidak di serde, maskName yang memotong
//! pasangan surrogate, katalog registry rusak) -> None = fallback
//! Node utuh.

use serde_json::{json, Map, Value};

use crate::api::{js_ordered_mut, js_truthy, row_to_conn};
use crate::routing_config::json_js_stringify_safe;

/// `SAFE_FIELDS` route.js, urutan persis.
pub const SAFE_FIELDS: &[&str] = &[
    "id",
    "provider",
    "authType",
    "name",
    "email",
    "displayName",
    "priority",
    "globalPriority",
    "isActive",
    "defaultModel",
    "testStatus",
    "lastError",
    "lastErrorAt",
    "errorCode",
    "expiresAt",
    "lastUsedAt",
    "consecutiveUseCount",
    "createdAt",
    "updatedAt",
];

/// `SAFE_PSD_FIELDS` route.js, urutan persis.
pub const SAFE_PSD_FIELDS: &[&str] = &[
    "baseUrl",
    "azureEndpoint",
    "deployment",
    "apiVersion",
    "accountId",
    "region",
    "projectId",
    "resourceUrl",
    "proxyPoolId",
    "connectionProxyEnabled",
    "connectionProxyUrl",
    "connectionNoProxy",
    "githubLogin",
    "githubName",
    "githubEmail",
    "githubUserId",
    "username",
    "firstName",
    "lastName",
    "authMethod",
    "authKind",
    "profileArn",
];

pub const DEFAULT_PAGE_SIZE: f64 = 20.0;
pub const MAX_PAGE_SIZE: f64 = 500.0;
/// `Number.MAX_SAFE_INTEGER` (priority ?? MAX_SAFE_INTEGER).
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// `/[a-zA-Z0-9_-]{32,}/.test(s)`.
fn has_long_token(s: &str) -> bool {
    let mut run = 0usize;
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' {
            run += 1;
            if run >= 32 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

/// `maskName(name)` route.js: non-string atau panjang UTF-16 <= 16
/// dikembalikan apa adanya; string >16 yang memuat run
/// `[a-zA-Z0-9_-]` >= 32 menjadi `name.slice(0, 8) + "***"`.
/// `name.slice(0, 8)` memotong per code unit UTF-16; bila batas
/// 8 memotong pasangan surrogate -> None = fallback Node (JS
/// menghasilkan lone surrogate yang tak bisa diwakili serde).
pub fn mask_name(value: &Value) -> Option<Value> {
    let Some(s) = value.as_str() else {
        return Some(value.clone());
    };
    if s.encode_utf16().count() <= 16 || !has_long_token(s) {
        return Some(value.clone());
    }
    let mut units = 0usize;
    let mut out = String::new();
    for ch in s.chars() {
        let len = ch.len_utf16();
        if units + len > 8 {
            if units == 8 {
                break;
            }
            return None;
        }
        out.push(ch);
        units += len;
        if units == 8 {
            break;
        }
    }
    Some(Value::String(format!("{}***", out)))
}

/// `sanitize(c)` route.js: field SAFE_FIELDS yang !== undefined
/// (urutan itu), `name` di-maskName bila truthy, lalu
/// `providerSpecificData` (hanya bila truthy) berisi field
/// SAFE_PSD_FIELDS yang !== undefined (urutan itu).
pub fn sanitize(conn: &Map<String, Value>) -> Option<Value> {
    let mut safe = Map::new();
    for field in SAFE_FIELDS {
        if let Some(v) = conn.get(*field) {
            safe.insert((*field).to_string(), v.clone());
        }
    }
    if let Some(name) = safe.get("name") {
        if js_truthy(Some(name)) {
            let masked = mask_name(name)?;
            safe.insert("name".into(), masked);
        }
    }
    if let Some(psd) = conn.get("providerSpecificData") {
        if js_truthy(Some(psd)) {
            let mut out = Map::new();
            for field in SAFE_PSD_FIELDS {
                if let Some(v) = psd.get(*field) {
                    out.insert((*field).to_string(), v.clone());
                }
            }
            safe.insert("providerSpecificData".into(), Value::Object(out));
        }
    }
    Some(Value::Object(safe))
}

/// `isUsageEligible(connection)` route.js: provider ada di
/// USAGE_SUPPORTED_PROVIDERS dan (authType oauth / lease mcode /
/// provider ada di USAGE_APIKEY_PROVIDERS).
pub fn is_usage_eligible(
    conn: &Map<String, Value>,
    supported: &[String],
    apikey: &[String],
) -> bool {
    let Some(provider) = conn.get("provider").and_then(Value::as_str) else {
        return false;
    };
    if !supported.iter().any(|p| p == provider) {
        return false;
    }
    let auth = conn.get("authType").and_then(Value::as_str);
    auth == Some("oauth") || auth == Some("mcode-lease") || apikey.iter().any(|p| p == provider)
}

/// Filter `backfillCodexEmails` yang memicu mutasi DB:
/// `provider === "codex" && authType === "oauth" && c.idToken &&
/// (!c.email || !c.providerSpecificData?.chatgptAccountId)`.
fn needs_codex_backfill(conn: &Map<String, Value>) -> bool {
    if conn.get("provider").and_then(Value::as_str) != Some("codex")
        || conn.get("authType").and_then(Value::as_str) != Some("oauth")
        || !js_truthy(conn.get("idToken"))
    {
        return false;
    }
    let has_email = js_truthy(conn.get("email"));
    let has_account = conn
        .get("providerSpecificData")
        .and_then(Value::as_object)
        .and_then(|m| m.get("chatgptAccountId"))
        .is_some_and(|v| js_truthy(Some(v)));
    !has_email || !has_account
}

/// Trim whitespace JS (String.prototype.trimStart) subset yang sama
/// dengan batch #55.
fn js_trim_start(s: &str) -> &str {
    s.trim_start_matches(|c: char| {
        matches!(c,
            '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}'
            | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}'
            | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
    })
}

/// `parsePositiveInt(value, fallback)` route.js:
/// `Number.parseInt(value, 10)` -> finite && > 0 ? nilai : fallback.
/// Mengembalikan f64 (nilai JS) persis untuk digit valid; overflow
/// seperti JS menjadi Infinity -> bukan finite -> fallback.
pub fn parse_positive_int(raw: Option<&str>, fallback: f64) -> f64 {
    let Some(raw) = raw else {
        return fallback;
    };
    let s = js_trim_start(raw);
    let (negative, rest) = match s.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let digits = &rest[..end];
    if digits.is_empty() {
        return fallback;
    }
    let text = format!("{}{}", if negative { "-" } else { "" }, digits);
    let Ok(parsed) = text.parse::<f64>() else {
        return fallback;
    };
    if parsed.is_finite() && parsed > 0.0 {
        parsed
    } else {
        fallback
    }
}

/// Urutan `localeCompare` untuk charset ASCII `[a-z0-9-]` identik
/// dengan urutan code point (sama dengan konvensi free_pool).
fn locale_safe(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

struct Candidate {
    conn: Map<String, Value>,
    provider: String,
    priority: Option<f64>,
    is_active: bool,
}

fn priority_value(v: Option<&Value>) -> Option<Option<f64>> {
    match v {
        None | Some(Value::Null) => Some(None),
        Some(Value::Number(n)) => Some(Some(n.as_f64()?)),
        Some(_) => None,
    }
}

/// GET /api/providers/client. `rows` = kolom mentah providerConnections
/// (list_provider_connections). None = fallback Node utuh.
pub fn client_response(
    rows: &[Value],
    source: &yur_db::conn_crypto::MasterSecretSource,
    query: Option<&str>,
) -> Option<Value> {
    let supported = crate::catalog::usage_provider_ids()?;
    let apikey = crate::catalog::usage_apikey_provider_ids()?;

    // rowToConn semua baris + guard backfillCodexEmails (mutasi DB).
    let mut built: Vec<Map<String, Value>> = Vec::with_capacity(rows.len());
    for row in rows {
        // priority/kolom di luar safe integer akan dibulatkan berbeda
        // di JS: tolak sebelum sorting/filter agar urutan tidak
        // pernah berbeda diam-diam.
        if !crate::models_read::numbers_js_safe(row, 0) {
            return None;
        }
        let conn = match row_to_conn(row, source)? {
            Value::Object(map) => map,
            _ => return None,
        };
        if needs_codex_backfill(&conn) {
            return None;
        }
        built.push(conn);
    }

    // getProviderConnections: sort stabil `(a.priority || 999) - (b.priority || 999)`.
    let mut keyed: Vec<(f64, Map<String, Value>)> = Vec::with_capacity(built.len());
    for conn in built {
        let key = match priority_value(conn.get("priority"))? {
            None | Some(0.0) => 999.0,
            Some(v) => v,
        };
        keyed.push((key, conn));
    }
    keyed.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    // Params route.js (default via `||`).
    let provider = crate::query_param(query, "provider")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "all".to_string());
    let account_status = crate::query_param(query, "accountStatus")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "all".to_string());
    let sort = crate::query_param(query, "sort")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "priority".to_string());
    let page = parse_positive_int(crate::query_param(query, "page").as_deref(), 1.0);
    let page_size = parse_positive_int(
        crate::query_param(query, "pageSize").as_deref(),
        DEFAULT_PAGE_SIZE,
    )
    .min(MAX_PAGE_SIZE);

    // Filter eligible.
    let mut eligible: Vec<Candidate> = Vec::new();
    for (_, conn) in keyed {
        if !is_usage_eligible(&conn, supported, apikey) {
            continue;
        }
        let provider = conn.get("provider")?.as_str()?.to_string();
        if !locale_safe(&provider) {
            return None;
        }
        let priority = priority_value(conn.get("priority"))?;
        let is_active = conn.get("isActive")?.as_bool()?;
        eligible.push(Candidate {
            conn,
            provider,
            priority,
            is_active,
        });
    }

    let eligible_count = eligible.len();

    // providerOptions: unik lalu `.sort()` (UTF-16 code unit; semua id
    // registry ASCII lower/digit/hyphen sehingga sama dengan byte order).
    let mut provider_options: Vec<String> = Vec::new();
    for c in &eligible {
        if !provider_options.contains(&c.provider) {
            provider_options.push(c.provider.clone());
        }
    }
    provider_options.sort();
    let provider_options_json: Vec<Value> = provider_options
        .iter()
        .cloned()
        .map(Value::String)
        .collect();

    let provider_filtered: Vec<Candidate> = eligible
        .into_iter()
        .filter(|c| provider == "all" || c.provider == provider)
        .collect();
    let provider_filtered_count = provider_filtered.len();

    let account_filtered: Vec<Candidate> = provider_filtered
        .into_iter()
        .filter(|c| match account_status.as_str() {
            "active" => c.is_active,
            "inactive" => !c.is_active,
            _ => true,
        })
        .collect();

    let mut sorted = account_filtered;
    if sort == "provider" {
        for c in &sorted {
            if !supported.contains(&c.provider) {
                return None;
            }
        }
        sorted.sort_by(|a, b| {
            let oa = supported.iter().position(|p| *p == a.provider);
            let ob = supported.iter().position(|p| *p == b.provider);
            match (oa, ob) {
                (Some(x), Some(y)) => x.cmp(&y),
                _ => std::cmp::Ordering::Equal,
            }
        });
    } else {
        sorted.sort_by(|a, b| {
            let pa = a.priority.unwrap_or(MAX_SAFE_INTEGER);
            let pb = b.priority.unwrap_or(MAX_SAFE_INTEGER);
            let primary = pa.partial_cmp(&pb).unwrap_or(std::cmp::Ordering::Equal);
            if primary != std::cmp::Ordering::Equal {
                return primary;
            }
            a.provider.cmp(&b.provider)
        });
    }

    let total = sorted.len();
    // page_size berasal dari parse_positive_int (fallback 20) lalu
    // di-clamp ke MAX_PAGE_SIZE, jadi selalu integer >= 1.
    let page_size_i = page_size as i64;
    let total_pages = (((total as i64) + page_size_i - 1) / page_size_i).max(1);
    let current_page = if page >= total_pages as f64 {
        total_pages
    } else {
        page as i64
    };
    let offset = (current_page - 1).saturating_mul(page_size_i) as usize;
    let end = offset.saturating_add(page_size_i as usize).min(total);
    let page_slice = if offset <= total {
        &sorted[offset..end]
    } else {
        &sorted[total..total]
    };

    let mut connections = Vec::with_capacity(page_slice.len());
    for c in page_slice {
        connections.push(sanitize(&c.conn)?);
    }

    let mut pagination = Map::new();
    pagination.insert("page".into(), json!(current_page));
    pagination.insert("pageSize".into(), json!(page_size_i));
    pagination.insert("total".into(), json!(total));
    pagination.insert("totalPages".into(), json!(total_pages));

    let mut totals = Map::new();
    totals.insert("eligibleConnections".into(), json!(eligible_count));
    totals.insert(
        "providerFilteredConnections".into(),
        json!(provider_filtered_count),
    );

    let mut out = Map::new();
    out.insert("connections".into(), Value::Array(connections));
    out.insert(
        "providerOptions".into(),
        Value::Array(provider_options_json),
    );
    out.insert("pagination".into(), Value::Object(pagination));
    out.insert("totals".into(), Value::Object(totals));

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
    use yur_db::conn_crypto::MasterSecretSource;

    fn source() -> MasterSecretSource {
        MasterSecretSource {
            env_secret: None,
            data_dir: None,
        }
    }

    fn row(
        id: &str,
        provider: &str,
        auth_type: &str,
        name: Option<&str>,
        priority: Option<i64>,
        active: i64,
        data: &str,
    ) -> Value {
        json!({
            "id": id,
            "provider": provider,
            "authType": auth_type,
            "name": name,
            "email": null,
            "priority": priority,
            "isActive": active,
            "data": data,
            "createdAt": "2026-12-27T00:00:00.000Z",
            "updatedAt": "2026-12-27T00:00:00.000Z",
        })
    }

    #[test]
    fn mask_name_cases() {
        // <= 16 dibiarkan walau ada token panjang? (tidak mungkin 32)
        let short = json!("abcdefghijklmnop");
        assert_eq!(mask_name(&short).unwrap(), short);
        // 17+ tanpa run 32 char tidak di-mask
        let token31 = json!("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        assert_eq!(mask_name(&token31).unwrap(), token31);
        // run 32 -> 8 awal + ***
        let token32 = json!("abcdefgh12345678abcdefgh12345678");
        assert_eq!(mask_name(&token32).unwrap(), json!("abcdefgh***"));
        // prefix non-token lalu token 32
        let prefixed = json!("user:abcdefghijklmnopqrstuvwxyz012345");
        assert_eq!(mask_name(&prefixed).unwrap(), json!("user:abc***"));
        // non-string truthy apa adanya
        assert_eq!(mask_name(&json!(123)).unwrap(), json!(123));
        // surrogate split: 7 unit + emoji (2 unit) di batas 8 -> None
        let split = json!("abcdefg😀01234567890123456789012345678901");
        assert!(mask_name(&split).is_none());
        // emoji lengkap dalam 8 unit -> slice aman
        let whole = json!("😀abcde01234567890123456789012345678901");
        assert_eq!(mask_name(&whole).unwrap(), json!("😀abcde0***"));
    }

    #[test]
    fn parse_positive_int_js() {
        assert_eq!(parse_positive_int(None, 1.0), 1.0);
        assert_eq!(parse_positive_int(Some(""), 1.0), 1.0);
        assert_eq!(parse_positive_int(Some("abc"), 1.0), 1.0);
        assert_eq!(parse_positive_int(Some("0"), 1.0), 1.0);
        assert_eq!(parse_positive_int(Some("-3"), 1.0), 1.0);
        assert_eq!(parse_positive_int(Some(" 7"), 1.0), 7.0);
        assert_eq!(parse_positive_int(Some("12abc"), 1.0), 12.0);
        assert_eq!(parse_positive_int(Some("0x10"), 1.0), 1.0);
        assert_eq!(parse_positive_int(Some("1e3"), 1.0), 1.0);
        assert_eq!(parse_positive_int(Some("0005"), 1.0), 5.0);
        assert_eq!(parse_positive_int(Some("+9"), 1.0), 9.0);
        // overflow -> Infinity -> bukan finite -> fallback
        let huge = "9".repeat(400);
        assert_eq!(parse_positive_int(Some(&huge), 1.0), 1.0);
    }

    #[test]
    fn eligibility_and_sanitize() {
        let supported = vec!["codex".to_string(), "ollama".to_string()];
        let apikey = vec!["ollama".to_string()];
        let oauth_ok = json!({"provider": "codex", "authType": "oauth"});
        assert!(is_usage_eligible(
            oauth_ok.as_object().unwrap(),
            &supported,
            &apikey
        ));
        let lease = json!({"provider": "codex", "authType": "mcode-lease"});
        assert!(is_usage_eligible(
            lease.as_object().unwrap(),
            &supported,
            &apikey
        ));
        let key_ok = json!({"provider": "ollama", "authType": "apikey"});
        assert!(is_usage_eligible(
            key_ok.as_object().unwrap(),
            &supported,
            &apikey
        ));
        let key_bad = json!({"provider": "codex", "authType": "apikey"});
        assert!(!is_usage_eligible(
            key_bad.as_object().unwrap(),
            &supported,
            &apikey
        ));
        let unknown = json!({"provider": "openai", "authType": "oauth"});
        assert!(!is_usage_eligible(
            unknown.as_object().unwrap(),
            &supported,
            &apikey
        ));

        let conn = json!({
            "id": "c1", "provider": "codex", "authType": "oauth",
            "name": "abcdefgh12345678abcdefgh12345678",
            "email": null,
            "priority": 1,
            "isActive": true,
            "apiKey": "rahasia",
            "displayName": "A",
            "providerSpecificData": {
                "baseUrl": "https://x", "apiKey": "rahasia",
                "chatgptAccountId": "acc", "region": null,
                "notAllowed": 1,
            },
        });
        let safe = sanitize(conn.as_object().unwrap()).unwrap();
        let keys: Vec<&str> = safe
            .as_object()
            .unwrap()
            .keys()
            .map(|s| s.as_str())
            .collect();
        assert_eq!(
            keys,
            vec![
                "id",
                "provider",
                "authType",
                "name",
                "email",
                "displayName",
                "priority",
                "isActive",
                "providerSpecificData"
            ]
        );
        assert_eq!(safe["name"], "abcdefgh***");
        assert!(safe.get("apiKey").is_none());
        assert_eq!(
            safe["providerSpecificData"],
            json!({"baseUrl": "https://x", "region": null})
        );
        let psd_keys: Vec<&str> = safe["providerSpecificData"]
            .as_object()
            .unwrap()
            .keys()
            .map(|s| s.as_str())
            .collect();
        assert_eq!(psd_keys, vec!["baseUrl", "region"]);
    }

    #[test]
    fn codex_backfill_guard() {
        let target = json!({
            "provider": "codex", "authType": "oauth", "idToken": "tok",
            "email": null, "providerSpecificData": {},
        });
        assert!(needs_codex_backfill(target.as_object().unwrap()));
        let with_email = json!({
            "provider": "codex", "authType": "oauth", "idToken": "tok",
            "email": "a@b.c", "providerSpecificData": {"chatgptAccountId": "acc"},
        });
        assert!(!needs_codex_backfill(with_email.as_object().unwrap()));
        let no_token = json!({
            "provider": "codex", "authType": "oauth", "idToken": "",
            "email": null, "providerSpecificData": {},
        });
        assert!(!needs_codex_backfill(no_token.as_object().unwrap()));
        let other = json!({
            "provider": "openai", "authType": "oauth", "idToken": "tok",
            "email": null, "providerSpecificData": {},
        });
        assert!(!needs_codex_backfill(other.as_object().unwrap()));
    }

    #[test]
    fn client_response_sort_filter_paginate() {
        let rows = vec![
            row("a", "codex", "oauth", Some("A"), Some(2), 1, "{}"),
            row("b", "ollama", "apikey", Some("B"), Some(1), 0, "{}"),
            row("c", "codex", "oauth", Some("C"), None, 1, "{}"),
            row("d", "claude", "apikey", Some("D"), Some(1), 1, "{}"),
            row("e", "openai", "oauth", Some("E"), Some(1), 1, "{}"),
        ];
        let v = client_response(&rows, &source(), None).unwrap();
        assert_eq!(v["providerOptions"], json!(["codex", "ollama"]));
        assert_eq!(v["totals"]["eligibleConnections"], 3);
        assert_eq!(v["totals"]["providerFilteredConnections"], 3);
        assert_eq!(
            v["pagination"],
            json!({"page": 1, "pageSize": 20, "total": 3, "totalPages": 1})
        );
        // default sort priority: b(1), a(2), c(MAX)
        let ids: Vec<&str> = v["connections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["b", "a", "c"]);

        // sort=provider: urutan USAGE_SUPPORTED_PROVIDERS (codex sebelum ollama)
        let v2 = client_response(&rows, &source(), Some("sort=provider")).unwrap();
        let ids2: Vec<&str> = v2["connections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids2, vec!["a", "c", "b"]);

        // filter provider + accountStatus + pagination
        let v3 = client_response(
            &rows,
            &source(),
            Some("provider=codex&accountStatus=inactive&page=5&pageSize=1"),
        )
        .unwrap();
        assert_eq!(v3["totals"]["providerFilteredConnections"], 2);
        assert_eq!(
            v3["pagination"],
            json!({"page": 1, "pageSize": 1, "total": 0, "totalPages": 1})
        );
        assert_eq!(v3["connections"], json!([]));

        let v4 = client_response(&rows, &source(), Some("pageSize=2&page=2")).unwrap();
        assert_eq!(
            v4["pagination"],
            json!({"page": 2, "pageSize": 2, "total": 3, "totalPages": 2})
        );
        assert_eq!(v4["connections"].as_array().unwrap().len(), 1);
        assert_eq!(v4["connections"][0]["id"], "c");

        // pageSize melebihi 500 diklem ke 500
        let v5 = client_response(&rows, &source(), Some("pageSize=9999")).unwrap();
        assert_eq!(v5["pagination"]["pageSize"], 500);

        // codex butuh backfill -> fallback (None)
        let backfill_rows = vec![row(
            "f",
            "codex",
            "oauth",
            Some("F"),
            Some(1),
            1,
            r#"{"idToken":"tok","providerSpecificData":{}}"#,
        )];
        assert!(client_response(&backfill_rows, &source(), None).is_none());
    }

    #[test]
    fn catalog_usage_lists_match_registry_counts() {
        let supported = crate::catalog::usage_provider_ids().unwrap();
        let apikey = crate::catalog::usage_apikey_provider_ids().unwrap();
        assert_eq!(supported.len(), 34);
        assert_eq!(apikey.len(), 22);
        assert_eq!(supported[0], "antigravity");
        assert_eq!(supported[33], "agy");
        assert_eq!(apikey[0], "clinepass");
        assert_eq!(apikey[21], "deeprelay");
    }
}
