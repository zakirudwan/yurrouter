//! Batch API routes Rust #1 (docs/rust-api-batch1-spec.md):
//! fungsi murni pembentuk respons, cermin route.js persis.
//! I/O (DB, cookie, secret, fallback) di main.rs.

use serde_json::{json, Value};

fn s<'a>(settings: &'a Value, key: &str) -> Option<&'a str> {
    settings.get(key).and_then(|v| v.as_str())
}

/// JS `x !== false` (requireLogin/tunnelDashboardAccess sesudah
/// merge default true): hanya boolean false yang mematikan.
fn not_false(settings: &Value, key: &str) -> bool {
    settings.get(key) != Some(&Value::Bool(false))
}

pub fn require_login(settings: &Value) -> Value {
    json!({
        "requireLogin": not_false(settings, "requireLogin"),
        "tunnelDashboardAccess": not_false(settings, "tunnelDashboardAccess"),
    })
}

pub fn version(current: &str) -> Value {
    json!({
        "currentVersion": current,
        "latestVersion": Value::Null,
        "hasUpdate": false,
    })
}

fn trim_trailing_slashes(v: Option<&str>) -> &str {
    // oidc.js: (value || "").trim().replace(/\/+$/, "")
    v.unwrap_or("").trim().trim_end_matches('/')
}

/// Field settings yang di JS di-.trim()/dipakai sebagai string:
/// tipe bukan string/null membuat JS melempar (catch shape) atau
/// mengembalikan nilai mentah — Rust memilih fallback Node.
pub fn settings_types_ok(settings: &Value) -> bool {
    [
        "authMode",
        "ssoType",
        "oidcIssuerUrl",
        "oidcClientId",
        "oidcClientSecret",
        "oidcLoginLabel",
        "samlLoginLabel",
    ]
    .iter()
    .all(|k| {
        matches!(
            settings.get(k),
            None | Some(Value::Null) | Some(Value::String(_))
        )
    })
}

fn non_empty_trimmed(v: Option<&str>) -> bool {
    v.is_some_and(|x| !x.trim().is_empty())
}

/// Cermin isOidcConfigured (oidc.js).
fn oidc_configured(settings: &Value) -> bool {
    !trim_trailing_slashes(s(settings, "oidcIssuerUrl")).is_empty()
        && non_empty_trimmed(s(settings, "oidcClientId"))
        && non_empty_trimmed(s(settings, "oidcClientSecret"))
}

/// Cermin isSamlConfigured (saml.js): Boolean(entryPoint && cert).
fn saml_configured(settings: &Value) -> bool {
    let truthy = |k: &str| match settings.get(k) {
        Some(Value::String(v)) => !v.is_empty(),
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::Null) | None => false,
        Some(_) => true,
    };
    truthy("samlEntryPoint") && truthy("samlCert")
}

fn claim_str(claims: Option<&Value>, key: &str) -> String {
    // JS String(session?.x || "").trim()
    match claims.and_then(|c| c.get(key)) {
        Some(Value::String(v)) => v.trim().to_string(),
        Some(Value::Number(n)) if n.as_f64() != Some(0.0) => n.to_string(),
        Some(Value::Bool(true)) => "true".to_string(),
        _ => String::new(),
    }
}

fn claim_truthy(claims: Option<&Value>, key: &str) -> bool {
    match claims.and_then(|c| c.get(key)) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(v)) => !v.is_empty(),
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::Null) | None => false,
        Some(_) => true,
    }
}

/// Cermin GET /api/auth/status. `claims` = payload sesi terverifikasi
/// (getDashboardAuthSession) atau None. Default label dari
/// settingsRepo; label tersimpan kosong sesudah trim -> default.
pub fn auth_status(settings: &Value, claims: Option<&Value>) -> Value {
    let oidc_name = claim_str(claims, "oidcName");
    let oidc_email = claim_str(claims, "oidcEmail");
    let saml_name = claim_str(claims, "samlName");
    let saml_email = claim_str(claims, "samlEmail");
    let saml = claim_truthy(claims, "saml");
    let oidc = claim_truthy(claims, "oidc");
    let display_name = [&saml_name, &saml_email, &oidc_name, &oidc_email]
        .into_iter()
        .find(|v| !v.is_empty())
        .cloned()
        .unwrap_or_else(|| {
            if saml {
                "SAML user".into()
            } else if oidc {
                "OIDC user".into()
            } else {
                "Password user".into()
            }
        });
    let label = |key: &str, default: &str| {
        let v = s(settings, key).unwrap_or(default).trim();
        if v.is_empty() {
            default.to_string()
        } else {
            v.to_string()
        }
    };
    let or_null = |v: &String| {
        if v.is_empty() {
            Value::Null
        } else {
            json!(v)
        }
    };
    json!({
        "requireLogin": not_false(settings, "requireLogin"),
        "authMode": s(settings, "authMode").filter(|v| !v.is_empty()).unwrap_or("password"),
        "ssoType": s(settings, "ssoType").filter(|v| !v.is_empty()).unwrap_or("oidc"),
        "oidcConfigured": oidc_configured(settings),
        "oidcLoginLabel": label("oidcLoginLabel", "Sign in with OIDC"),
        "samlConfigured": saml_configured(settings),
        "samlLoginLabel": label("samlLoginLabel", "Sign in with SAML SSO"),
        "hasPassword": settings.get("password").is_some_and(|p| match p {
            Value::String(v) => !v.is_empty(),
            Value::Null => false,
            _ => true,
        }),
        "displayName": display_name,
        "loginMethod": if saml { "SAML" } else if oidc { "OIDC" } else { "Password" },
        "authenticated": claims.is_some(),
        "oidcName": or_null(&oidc_name),
        "oidcEmail": or_null(&oidc_email),
        "oidcLogin": oidc,
        "samlName": or_null(&saml_name),
        "samlEmail": or_null(&saml_email),
        "samlLogin": saml,
    })
}

/// Cookie auth_token dari header Cookie (pasangan pertama yang cocok;
/// nilai boleh dikutip "..." seperti browser/Next).
pub fn auth_token_cookie(cookie_header: Option<&str>) -> Option<String> {
    for part in cookie_header?.split(';') {
        let part = part.trim();
        if let Some(v) = part.strip_prefix("auth_token=") {
            // Kemunculan pertama menang (cookies().get Next).
            let v = v.trim().trim_matches('"');
            return (!v.is_empty()).then(|| v.to_string());
        }
    }
    None
}

// ===== Batch API routes Rust #2 (docs/rust-api-batch2-spec.md) =====

/// JS truthiness untuk nilai JSON.
pub fn js_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

/// DEFAULT_SETTINGS settingsRepo persis (urutan kunci termasuk).
/// headroomUrl default dari env HEADROOM_URL (launcher meneruskan).
pub fn default_settings(headroom_url: &str) -> Value {
    // JSON literal (bukan json! besar: recursion limit makro).
    let mut v: Value = serde_json::from_str(DEFAULT_SETTINGS_JSON).unwrap_or_else(|_| json!({}));
    if let Some(obj) = v.as_object_mut() {
        obj.insert("headroomUrl".into(), json!(headroom_url));
    }
    v
}

const DEFAULT_SETTINGS_JSON: &str = r#"{
        "cloudEnabled": false, "tunnelEnabled": false, "tunnelUrl": "",
        "tunnelProvider": "cloudflare", "tailscaleEnabled": false,
        "tailscaleUrl": "", "stickyRoundRobinLimit": 5,
        "fallbackStrategy": "round-robin", "providerStrategies": {},
        "providerModelSync": {}, "quotaVisibility": {},
        "comboStrategy": "fallback", "comboStickyRoundRobinLimit": 1,
        "comboStrategies": {},
        "capacityAdapter": {
            "vision": {"enabled": true, "roundRobin": false, "models": []},
            "pdf": {"enabled": false, "roundRobin": false, "models": []},
            "audioInput": {"enabled": true, "roundRobin": false, "models": []},
            "videoInput": {"enabled": false, "roundRobin": false, "models": []}
        },
        "requireLogin": true, "requireApiKey": true,
        "tunnelDashboardAccess": true, "authMode": "password",
        "ssoType": "oidc", "oidcIssuerUrl": "", "oidcClientId": "",
        "oidcClientSecret": "", "oidcScopes": "openid profile email",
        "oidcLoginLabel": "Sign in with OIDC", "samlEntryPoint": "",
        "samlIssuer": "urn:yurrouter:sp", "samlCert": "",
        "samlLoginLabel": "Sign in with SAML SSO",
        "samlAttributeEmail": "email", "samlAttributeName": "name",
        "enableObservability": false, "observabilityMaxRecords": 1000,
        "observabilityBatchSize": 20, "observabilityFlushIntervalMs": 5000,
        "observabilityMaxJsonSize": 5, "outboundProxyEnabled": false,
        "outboundProxyUrl": "", "outboundNoProxy": "",
        "mitmRouterBaseUrl": "http://localhost:20129", "dnsToolEnabled": {},
        "rtkEnabled": true, "headroomEnabled": false,
        "headroomUrl": "", "headroomCompressUserMessages": false,
        "headroomTimeoutMs": 3000, "cavemanEnabled": false,
        "cavemanLevel": "full", "ponytailEnabled": false,
        "ponytailLevel": "full", "customPromptEnabled": false,
        "customPrompt": "", "piiMaskingEnabled": false,
        "piiMaskingCustomPatterns": [], "webhookEnabled": false,
        "webhookUrl": "", "webhookSecret": "", "webhookEvents": [],
        "featureFlags": {}, "alertTargets": [],
        "alertScannerEnabled": false, "reaAllowEnabled": false,
        "pxpipeEnabled": true, "pxpipeAutoInstall": true,
        "pxpipeMinChars": 25000, "pxpipeTimeoutMs": 15000,
        "providerOverrides": {},
        "persona": {"presets": [], "bindings": {"combo": {}, "provider": {}, "model": {}}, "globalExcludes": []}
    }"#;

/// mergeWithDefaults: {...defaults, ...raw} + rename model lama di
/// capacityAdapter.*.models. Raw wajib objek (pemanggil fallback
/// Node bila bukan). Kasus outboundProxyEnabled===undefined JS
/// mustahil dari JSON DB (defaults selalu mengisi).
pub fn merge_settings(raw: &Value, headroom_url: &str) -> Value {
    let mut merged = default_settings(headroom_url);
    let (Some(m), Some(r)) = (merged.as_object_mut(), raw.as_object()) else {
        return merged;
    };
    for (k, v) in r {
        m.insert(k.clone(), v.clone());
    }
    // JS: capacityAdapter typeof object (array ikut) -> tiap entry.
    let entries: Vec<&mut Value> = match m.get_mut("capacityAdapter") {
        Some(Value::Object(cap)) => cap.values_mut().collect(),
        Some(Value::Array(cap)) => cap.iter_mut().collect(),
        _ => Vec::new(),
    };
    for entry in entries {
        if let Some(models) = entry.get_mut("models").and_then(|x| x.as_array_mut()) {
            for model in models.iter_mut() {
                if model.as_str() == Some("oc/mimo-v2.5-free") {
                    *model = json!("oc/mimo-v2.6-flash-free");
                }
            }
        }
    }
    merged
}

pub const FEATURE_FLAGS: &[&str] = &[
    "telegramAlerts",
    "responseCache",
    "circuitBreaker",
    "prometheus",
    "mcp14",
    "a2a",
    "mitm",
    "tlsStealth",
    "webCookie",
    "persona",
    "webExecutors",
    "gcf",
    "tray",
    "promptCache",
    "fairshare",
    "guardrails",
    "rtk",
    "securityLog",
    "sidebarPresets",
    "rustSidecar",
    "svelteDashboard",
];

fn flag_env_suffix(name: &str) -> String {
    // featureFlags.flagEnvSuffix: ([a-z0-9])([A-Z]) -> $1_$2, upper.
    let mut out = String::new();
    let mut prev: Option<char> = None;
    for c in name.chars() {
        if c.is_ascii_uppercase()
            && prev.is_some_and(|p| p.is_ascii_lowercase() || p.is_ascii_digit())
        {
            out.push('_');
        }
        out.push(c.to_ascii_uppercase());
        prev = Some(c);
    }
    out
}

fn parse_flag_value(raw: Option<&str>) -> Option<bool> {
    match raw?.trim().to_lowercase().as_str() {
        "1" | "true" | "on" | "yes" => Some(true),
        "0" | "false" | "off" | "no" => Some(false),
        _ => None,
    }
}

/// normalizeFeatureFlags: hanya flag dikenal, hanya boolean.
pub fn normalize_feature_flags(raw: Option<&Value>) -> Value {
    let mut out = serde_json::Map::new();
    if let Some(obj) = raw.and_then(|v| v.as_object()) {
        for name in FEATURE_FLAGS {
            if let Some(b) = obj.get(*name).and_then(|v| v.as_bool()) {
                out.insert(name.to_string(), json!(b));
            }
        }
    }
    Value::Object(out)
}

/// GET /api/settings persis route.js. None = bentuk yang tidak
/// dicerminkan (entri alertTargets bukan objek) -> fallback Node.
/// `env` membaca env proses sidecar (launcher meneruskan flag env).
pub fn settings_response(merged: &Value, env: &dyn Fn(&str) -> Option<String>) -> Option<Value> {
    let obj = merged.as_object()?;
    let mut safe = serde_json::Map::new();
    for (k, v) in obj {
        if [
            "password",
            "oidcClientSecret",
            "webhookSecret",
            "alertTargets",
        ]
        .contains(&k.as_str())
        {
            continue;
        }
        safe.insert(k.clone(), v.clone());
    }
    // alertTargets: token/secret tidak pernah keluar API.
    let mut targets = Vec::new();
    if let Some(list) = obj.get("alertTargets").and_then(|v| v.as_array()) {
        for t in list {
            if t.is_null() {
                targets.push(json!({"botTokenConfigured": false, "secretConfigured": false}));
                continue;
            }
            let entry = t.as_object()?;
            let mut rest = serde_json::Map::new();
            for (k, v) in entry {
                if k != "botToken" && k != "secret" {
                    rest.insert(k.clone(), v.clone());
                }
            }
            rest.insert(
                "botTokenConfigured".into(),
                json!(js_truthy(entry.get("botToken"))),
            );
            rest.insert(
                "secretConfigured".into(),
                json!(js_truthy(entry.get("secret"))),
            );
            targets.push(Value::Object(rest));
        }
    }
    safe.insert("alertTargets".into(), Value::Array(targets));
    safe.insert(
        "oidcConfigured".into(),
        json!(
            js_truthy(safe.get("oidcIssuerUrl"))
                && js_truthy(safe.get("oidcClientId"))
                && js_truthy(obj.get("oidcClientSecret"))
        ),
    );
    safe.insert(
        "webhookSecretConfigured".into(),
        json!(js_truthy(obj.get("webhookSecret"))),
    );
    // decorateFeatureFlags.
    let normalized = normalize_feature_flags(safe.get("featureFlags"));
    safe.insert("featureFlags".into(), normalized.clone());
    let mut env_map = serde_json::Map::new();
    let mut effective = serde_json::Map::new();
    for name in FEATURE_FLAGS {
        let suffix = flag_env_suffix(name);
        let from_env =
            parse_flag_value(env(&format!("NEXT_PUBLIC_YUR_FEATURE_{suffix}")).as_deref())
                .or_else(|| parse_flag_value(env(&format!("YUR_FEATURE_{suffix}")).as_deref()));
        if let Some(v) = from_env {
            env_map.insert(name.to_string(), json!(v));
        }
        let eff = from_env
            .or_else(|| normalized.get(name).and_then(|v| v.as_bool()))
            .unwrap_or(false);
        effective.insert(name.to_string(), json!(eff));
    }
    safe.insert("featureFlagEnv".into(), Value::Object(env_map));
    safe.insert("featureFlagsEffective".into(), Value::Object(effective));
    safe.insert(
        "enableRequestLogs".into(),
        json!(env("ENABLE_REQUEST_LOGS").as_deref() == Some("true")),
    );
    safe.insert(
        "enableTranslator".into(),
        json!(env("ENABLE_TRANSLATOR").as_deref() == Some("true")),
    );
    safe.insert("hasPassword".into(), json!(js_truthy(obj.get("password"))));
    Some(Value::Object(safe))
}

/// parseJson JS: string -> JSON.parse atau fallback; bukan string
/// dikembalikan apa adanya (kolom TEXT yang berisi angka SQLite
/// terbaca number oleh driver JS).
fn parse_json_col(v: Option<&Value>, fallback: Value) -> Value {
    match v {
        Some(Value::String(s)) => serde_json::from_str(s).unwrap_or(fallback),
        Some(other) => other.clone(),
        None => fallback,
    }
}

/// {...extra} JS: objek menyebar kuncinya, array/string menyebar
/// indeksnya, sisanya tidak menyumbang apa-apa.
fn spread_into(map: &mut serde_json::Map<String, Value>, extra: &Value) {
    match extra {
        Value::Object(o) => {
            for (k, v) in o {
                map.insert(k.clone(), v.clone());
            }
        }
        Value::Array(a) => {
            for (i, v) in a.iter().enumerate() {
                map.insert(i.to_string(), v.clone());
            }
        }
        Value::String(s) => {
            for (i, c) in s.chars().enumerate() {
                map.insert(i.to_string(), json!(c.to_string()));
            }
        }
        _ => {}
    }
}

fn col<'a>(row: &'a Value, key: &str) -> &'a Value {
    row.get(key).unwrap_or(&Value::Null)
}

/// rowToCombo.
pub fn combo_row(row: &Value) -> Value {
    json!({
        "id": col(row, "id"), "name": col(row, "name"),
        "kind": col(row, "kind"),
        "models": parse_json_col(row.get("models"), json!([])),
        "createdAt": col(row, "createdAt"),
        "updatedAt": col(row, "updatedAt"),
    })
}

/// rowToNode: {...extra, id, type, name, createdAt, updatedAt}.
pub fn node_row(row: &Value) -> Value {
    let mut map = serde_json::Map::new();
    spread_into(&mut map, &parse_json_col(row.get("data"), json!({})));
    for k in ["id", "type", "name", "createdAt", "updatedAt"] {
        map.insert(k.into(), col(row, k).clone());
    }
    Value::Object(map)
}

/// Epoch ms dari tanggal ISO JS (new Date). Format yang ditulis
/// JS toISOString + varian offset; selain itu None -> fallback.
pub fn js_date_ms(v: &Value) -> Option<i64> {
    let s = v.as_str()?;
    // YYYY-MM-DD[T ]HH:MM[:SS[.fff]][Z|±HH:MM|±HHMM]
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    let (mut hh, mut mi, mut ss, mut ms) = (0i64, 0i64, 0i64, 0i64);
    let mut idx = 10;
    if idx < b.len() {
        if b[idx] != b'T' && b[idx] != b' ' {
            return None;
        }
        idx += 1;
        hh = num(idx, idx + 2)?;
        if b.get(idx + 2) != Some(&b':') {
            return None;
        }
        mi = num(idx + 3, idx + 5)?;
        idx += 5;
        if b.get(idx) == Some(&b':') {
            ss = num(idx + 1, idx + 3)?;
            idx += 3;
        }
        if b.get(idx) == Some(&b'.') {
            let start = idx + 1;
            let mut end = start;
            while end < b.len() && b[end].is_ascii_digit() {
                end += 1;
            }
            let frac = s.get(start..end)?;
            if frac.is_empty() {
                return None;
            }
            let mut padded = frac.to_string();
            while padded.len() < 3 {
                padded.push('0');
            }
            ms = padded[..3].parse().ok()?;
            idx = end;
        }
    }
    let mut offset_ms = 0i64;
    if idx < b.len() {
        match b[idx] {
            b'Z' | b'z' => idx += 1,
            b'+' | b'-' => {
                let sign = if b[idx] == b'-' { -1 } else { 1 };
                let rest = &s[idx + 1..];
                let (oh, om) = if let Some((h, m)) = rest.split_once(':') {
                    (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?)
                } else if rest.len() == 4 {
                    (rest[..2].parse().ok()?, rest[2..].parse().ok()?)
                } else if rest.len() == 2 {
                    (rest.parse().ok()?, 0)
                } else {
                    return None;
                };
                offset_ms = sign * (oh * 60 + om) * 60_000;
                idx = b.len();
            }
            _ => return None,
        }
    }
    if idx != b.len() || hh > 24 || mi > 59 || ss > 60 {
        return None;
    }
    // Days from civil (Howard Hinnant), tanpa crate tanggal.
    let yy = if mo <= 2 { y - 1 } else { y };
    let era = if yy >= 0 { yy } else { yy - 399 } / 400;
    let yoe = yy - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + hh) * 60 + mi) * 60_000 + ss * 1000 + ms - offset_ms)
}

/// maskPool: proxyUrl String(pool.proxyUrl || "") dengan
/// relay_secret=... pertama diganti <redacted>. None = proxyUrl
/// objek/array (String() JS tidak dicerminkan) -> fallback Node.
fn mask_pool(pool: &Value) -> Option<Value> {
    let mut map = pool.as_object()?.clone();
    let raw = match map.get("proxyUrl") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) if s.is_empty() => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(true)) => "true".into(),
        Some(Value::Bool(false)) => String::new(),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => String::new(),
        Some(Value::Number(n)) => n.to_string(),
        Some(_) => return None,
    };
    let masked = match raw.find("relay_secret=") {
        Some(at) => {
            let rest = &raw[at + "relay_secret=".len()..];
            let take = rest
                .char_indices()
                .find(|(_, c)| *c == '&' || c.is_whitespace())
                .map(|(i, _)| i)
                .unwrap_or(rest.len());
            if take == 0 {
                raw.clone()
            } else {
                format!("{}relay_secret=<redacted>{}", &raw[..at], &rest[take..])
            }
        }
        None => raw,
    };
    map.insert("proxyUrl".into(), json!(masked));
    Some(Value::Object(map))
}

/// GET /api/proxy-pools: rowToPool + sort updatedAt desc +
/// boundConnectionCount opsional + mask. None -> fallback Node.
pub fn proxy_pools_response(
    rows: &[Value],
    usage: Option<&std::collections::HashMap<String, u64>>,
) -> Option<Value> {
    let mut pools: Vec<(i64, Value)> = Vec::new();
    for row in rows {
        let mut map = serde_json::Map::new();
        spread_into(&mut map, &parse_json_col(row.get("data"), json!({})));
        map.insert("id".into(), col(row, "id").clone());
        map.insert(
            "isActive".into(),
            json!(matches!(col(row, "isActive"), Value::Number(n) if n.as_f64() == Some(1.0))),
        );
        map.insert("testStatus".into(), col(row, "testStatus").clone());
        map.insert("createdAt".into(), col(row, "createdAt").clone());
        map.insert("updatedAt".into(), col(row, "updatedAt").clone());
        // new Date(updatedAt || 0): falsy -> epoch 0.
        let stamp = if js_truthy(map.get("updatedAt")) {
            js_date_ms(map.get("updatedAt")?)?
        } else {
            0
        };
        pools.push((stamp, Value::Object(map)));
    }
    pools.sort_by_key(|a| std::cmp::Reverse(a.0)); // stabil, seperti Array.sort JS
    let mut out = Vec::new();
    for (_, pool) in pools {
        let pool = match usage {
            Some(counts) => {
                let mut map = pool.as_object()?.clone();
                let id = map.get("id").and_then(|v| v.as_str()).unwrap_or("");
                map.insert(
                    "boundConnectionCount".into(),
                    json!(counts.get(id).copied().unwrap_or(0)),
                );
                Value::Object(map)
            }
            None => pool,
        };
        out.push(mask_pool(&pool)?);
    }
    Some(json!({ "proxyPools": out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn require_login_defaults() {
        assert_eq!(
            require_login(&json!({})),
            json!({"requireLogin": true, "tunnelDashboardAccess": true})
        );
        assert_eq!(
            require_login(&json!({"requireLogin": false, "tunnelDashboardAccess": 0})),
            json!({"requireLogin": false, "tunnelDashboardAccess": true})
        );
    }

    #[test]
    fn auth_status_anon_and_oidc() {
        let anon = auth_status(&json!({}), None);
        assert_eq!(anon["authenticated"], false);
        assert_eq!(anon["displayName"], "Password user");
        assert_eq!(anon["oidcLoginLabel"], "Sign in with OIDC");
        let claims = json!({"oidc": true, "oidcName": "  Ana ", "oidcEmail": "a@b.c"});
        let st = auth_status(
            &json!({"password": "hash", "oidcIssuerUrl": "https://idp/",
                    "oidcClientId": " cid ", "oidcClientSecret": " sec ",
                    "oidcLoginLabel": "  "}),
            Some(&claims),
        );
        assert_eq!(st["authenticated"], true);
        assert_eq!(st["displayName"], "Ana");
        assert_eq!(st["loginMethod"], "OIDC");
        assert_eq!(st["oidcConfigured"], true);
        assert_eq!(st["hasPassword"], true);
        assert_eq!(st["oidcLoginLabel"], "Sign in with OIDC");
        // issuer hanya slash -> tidak terkonfigurasi (trimTrailingSlashes)
        assert_eq!(
            auth_status(
                &json!({"oidcIssuerUrl": "///", "oidcClientId": "x", "oidcClientSecret": "y"}),
                None
            )["oidcConfigured"],
            false
        );
    }

    #[test]
    fn cookie_parse() {
        assert_eq!(
            auth_token_cookie(Some("a=1; auth_token=tok123; b=2")).as_deref(),
            Some("tok123")
        );
        assert_eq!(auth_token_cookie(Some("auth_token=")), None);
        assert_eq!(auth_token_cookie(None), None);
        assert_eq!(auth_token_cookie(Some("xauth_token=zzz")), None);
    }

    #[test]
    fn settings_merge_and_strip() {
        let raw = json!({"password": "hash", "oidcClientSecret": "sec",
            "oidcIssuerUrl": "https://idp", "oidcClientId": "cid",
            "webhookSecret": "wh", "custom": 1,
            "alertTargets": [{"type": "telegram", "botToken": "t", "chatId": "9"}, null],
            "featureFlags": {"persona": true, "bogus": true, "mitm": "yes"},
            "capacityAdapter": {"vision": {"enabled": true, "models": ["oc/mimo-v2.5-free"]}}});
        let merged = merge_settings(&raw, "http://localhost:8787");
        assert_eq!(merged["requireLogin"], true);
        assert_eq!(
            merged["capacityAdapter"]["vision"]["models"][0],
            "oc/mimo-v2.6-flash-free"
        );
        let env = |k: &str| match k {
            "YUR_FEATURE_PERSONA" => Some("0".to_string()),
            "ENABLE_TRANSLATOR" => Some("true".to_string()),
            _ => None,
        };
        let r = settings_response(&merged, &env).unwrap();
        assert!(r.get("password").is_none());
        assert!(r.get("oidcClientSecret").is_none());
        assert!(r.get("webhookSecret").is_none());
        assert_eq!(r["hasPassword"], true);
        assert_eq!(r["oidcConfigured"], true);
        assert_eq!(r["webhookSecretConfigured"], true);
        assert_eq!(r["alertTargets"][0]["botTokenConfigured"], true);
        assert!(r["alertTargets"][0].get("botToken").is_none());
        assert_eq!(r["alertTargets"][1]["secretConfigured"], false);
        assert_eq!(r["featureFlags"], json!({"persona": true}));
        assert_eq!(r["featureFlagEnv"], json!({"persona": false}));
        assert_eq!(r["featureFlagsEffective"]["persona"], false);
        assert_eq!(r["featureFlagsEffective"]["mitm"], false);
        assert_eq!(r["enableTranslator"], true);
        assert_eq!(r["enableRequestLogs"], false);
        assert_eq!(r["custom"], 1);
        // Entri alertTargets bukan objek -> fallback (None).
        let bad = merge_settings(&json!({"alertTargets": ["x"]}), "h");
        assert!(settings_response(&bad, &env).is_none());
    }

    #[test]
    fn combos_nodes_pools_rows() {
        assert_eq!(
            combo_row(&json!({"id": "1", "name": "a", "kind": null,
                "models": "[\"m1\"]", "createdAt": "t1", "updatedAt": "t2"}))["models"],
            json!(["m1"])
        );
        assert_eq!(
            combo_row(&json!({"id": "1", "models": "rusak"}))["models"],
            json!([])
        );
        let node = node_row(&json!({"id": "n1", "type": "openai-compatible",
            "name": "N", "data": "{\"id\":\"evil\",\"prefix\":\"p\"}",
            "createdAt": "t", "updatedAt": "t"}));
        assert_eq!(node["id"], "n1");
        assert_eq!(node["prefix"], "p");
        let rows = vec![
            json!({"id": "p1", "isActive": 1, "testStatus": null,
                "data": "{\"name\":\"A\",\"proxyUrl\":\"http://x/?relay_secret=abc&y=1\"}",
                "createdAt": "t", "updatedAt": "2026-12-17T00:00:00.000Z"}),
            json!({"id": "p2", "isActive": 0, "testStatus": "ok",
                "data": "{\"name\":\"B\"}",
                "createdAt": "t", "updatedAt": "2026-12-18T00:00:00.000Z"}),
        ];
        let counts = std::collections::HashMap::from([("p1".to_string(), 2u64)]);
        let r = proxy_pools_response(&rows, Some(&counts)).unwrap();
        assert_eq!(r["proxyPools"][0]["id"], "p2");
        assert_eq!(r["proxyPools"][0]["proxyUrl"], "");
        assert_eq!(r["proxyPools"][0]["boundConnectionCount"], 0);
        assert_eq!(
            r["proxyPools"][1]["proxyUrl"],
            "http://x/?relay_secret=<redacted>&y=1"
        );
        assert_eq!(r["proxyPools"][1]["isActive"], true);
        assert_eq!(js_date_ms(&json!("1970-01-01T00:00:00.000Z")), Some(0));
        assert_eq!(
            js_date_ms(&json!("2026-12-18T08:00:00+07:00")),
            js_date_ms(&json!("2026-12-18T01:00:00.000Z"))
        );
        assert_eq!(js_date_ms(&json!("bukan tanggal")), None);
    }
}
