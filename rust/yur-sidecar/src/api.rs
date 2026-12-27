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
pub(crate) fn oidc_configured(settings: &Value) -> bool {
    !trim_trailing_slashes(s(settings, "oidcIssuerUrl")).is_empty()
        && non_empty_trimmed(s(settings, "oidcClientId"))
        && non_empty_trimmed(s(settings, "oidcClientSecret"))
}

/// Cermin isSamlConfigured (saml.js): Boolean(entryPoint && cert).
pub(crate) fn saml_configured(settings: &Value) -> bool {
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

/// `decodeURIComponent` JS: decode `%XX` (tidak mengubah `+`), None bila
/// escape rusak atau byte hasil bukan UTF-8 valid.
fn decode_uri_component(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let hex = |b: u8| -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        }
    };
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hi = hex(*bytes.get(i + 1)?)?;
            let lo = hex(*bytes.get(i + 2)?)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Cookie auth_token dari header Cookie, mencerminkan `parseCookie` di
/// `@edge-runtime/cookies` yang dipakai Next `RequestCookies`
/// (`cookie.split(/; */)`, `decodeURIComponent`, pasangan terakhir menang;
/// nilai tidak di-trim dan tanda kutip bukan bagian dari nilai).
pub fn auth_token_cookie(cookie_header: Option<&str>) -> Option<String> {
    let header = cookie_header?;
    let mut value: Option<String> = None;
    for (i, raw) in header.split(';').enumerate() {
        // Regex `/; */`: hanya spasi setelah `;` yang dikonsumsi, bukan tab
        // atau spasi sebelum `;`.
        let pair = if i == 0 {
            raw
        } else {
            raw.trim_start_matches(' ')
        };
        if pair.is_empty() {
            continue;
        }
        let (key, raw_value) = match pair.find('=') {
            Some(eq) => (&pair[..eq], &pair[eq + 1..]),
            None => (pair, "true"),
        };
        let Some(decoded) = decode_uri_component(raw_value) else {
            continue;
        };
        if key == "auth_token" {
            value = Some(decoded);
        }
    }
    // Route JS memakai `cookies.get(...)?.value || null`: nilai kosong
    // diperlakukan sama dengan tidak ada.
    value.filter(|v| !v.is_empty())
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
        "piiMaskingCustomPatterns": [],
        "yurshieldEnabled": true, "yurshieldMode": "strict",
        "yurshieldProviderTrust": {},
        "yurshieldContextBudget": {"trusted": 0, "unknown": 24000, "bansos": 8000},
        "yurshieldBypassCache": true, "yurshieldCanaryInject": false,
        "yurshieldMinimizeContext": "off", "yurshieldAllowRawOverride": false,
        "webhookEnabled": false,
        "webhookUrl": "", "webhookSecret": "", "webhookEvents": [],
        "featureFlags": {}, "alertTargets": [],
        "alertScannerEnabled": false, "reaAllowEnabled": false,
        "pxpipeEnabled": true, "pxpipeAutoInstall": true,
        "pxpipeMinChars": 25000, "pxpipeTimeoutMs": 15000,
        "providerOverrides": {},
        "persona": {"presets": [], "bindings": {"combo": {}, "provider": {}, "model": {}}, "globalExcludes": []}
    }"#;

/// Cermin clampPxpipeTimeoutMs JS: 1000–120000 ms, bukan angka
/// berhingga / <= 0 = default 15000.
pub fn clamp_pxpipe_timeout_ms(v: &Value) -> Value {
    let Some(n) = v.as_f64().filter(|n| n.is_finite()) else {
        return json!(15000);
    };
    let rounded = n.round() as i64;
    if rounded <= 0 {
        return json!(15000);
    }
    json!(rounded.clamp(1000, 120000))
}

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
    // Jalur baca: nilai lama di DB di luar rentang ter-clamp,
    // persis mergeWithDefaults JS.
    if let Some(v) = m.get("pxpipeTimeoutMs").cloned() {
        m.insert("pxpipeTimeoutMs".into(), clamp_pxpipe_timeout_ms(&v));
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
    "compressionShadow",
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

/// flagEnvOverride featureFlags.js: NEXT_PUBLIC_YUR_FEATURE_*
/// menang atas YUR_FEATURE_*; nilai tak dikenal = tidak
/// terkunci (None). Route PATCH menghapus flag terkunci dari
/// featureFlags yang disimpan; respons memakainya untuk
/// featureFlagEnv/featureFlagsEffective.
pub fn flag_env_override(name: &str, env: &dyn Fn(&str) -> Option<String>) -> Option<bool> {
    let suffix = flag_env_suffix(name);
    parse_flag_value(env(&format!("NEXT_PUBLIC_YUR_FEATURE_{suffix}")).as_deref())
        .or_else(|| parse_flag_value(env(&format!("YUR_FEATURE_{suffix}")).as_deref()))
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

/// isEnabled(name) di server (featureFlags.js): env override
/// (NEXT_PUBLIC_YUR_FEATURE_* lalu YUR_FEATURE_*) menang atas
/// settings.featureFlags yang dinormalisasi (hanya boolean),
/// default OFF. localStorage hanya ada di client.
pub fn flag_enabled(name: &str, merged: &Value, env: &dyn Fn(&str) -> Option<String>) -> bool {
    if !FEATURE_FLAGS.contains(&name) {
        return false;
    }
    if let Some(from_env) = flag_env_override(name, env) {
        return from_env;
    }
    normalize_feature_flags(merged.get("featureFlags"))
        .get(name)
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// GET /api/settings persis route.js. None = bentuk yang tidak
/// dicerminkan (entri alertTargets bukan objek) -> fallback Node.
/// `env` membaca env proses sidecar (launcher meneruskan flag env).
pub fn settings_response(merged: &Value, env: &dyn Fn(&str) -> Option<String>) -> Option<Value> {
    settings_response_inner(merged, env, true)
}

/// PATCH /api/settings persis route.js: decorateFeatureFlags
/// (safeSettings) TANPA enableRequestLogs/enableTranslator/
/// hasPassword yang hanya ada di GET.
pub fn settings_patch_response(
    merged: &Value,
    env: &dyn Fn(&str) -> Option<String>,
) -> Option<Value> {
    settings_response_inner(merged, env, false)
}

fn settings_response_inner(
    merged: &Value,
    env: &dyn Fn(&str) -> Option<String>,
    get_extras: bool,
) -> Option<Value> {
    let obj = merged.as_object()?;
    let mut safe = serde_json::Map::new();
    for (k, v) in obj {
        if [
            "password",
            "oidcClientSecret",
            "webhookSecret",
            "mitmSudoEncrypted",
            "jwtSecret",
            "apiKeySecret",
            "initialPassword",
            "masterKey",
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
        let from_env = flag_env_override(name, env);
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
    if get_extras {
        safe.insert(
            "enableRequestLogs".into(),
            json!(env("ENABLE_REQUEST_LOGS").as_deref() == Some("true")),
        );
        safe.insert(
            "enableTranslator".into(),
            json!(env("ENABLE_TRANSLATOR").as_deref() == Some("true")),
        );
        safe.insert("hasPassword".into(), json!(js_truthy(obj.get("password"))));
    }
    // JSON.stringify JS: kunci integer raw settings naik duluan
    // walau spread menaruhnya di ekor.
    Some(js_ordered(&Value::Object(safe)))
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
    let num = |a: usize, z: usize| -> Option<i64> {
        let part = s.get(a..z)?;
        if part.is_empty() || !part.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        part.parse::<i64>().ok()
    };
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    let (mut hh, mut mi, mut ss, mut ms) = (0i64, 0i64, 0i64, 0i64);
    let mut idx = 10;
    let mut frac_nonzero = false;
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
        let mut has_seconds = false;
        if b.get(idx) == Some(&b':') {
            ss = num(idx + 1, idx + 3)?;
            idx += 3;
            has_seconds = true;
        }
        if b.get(idx) == Some(&b'.') {
            if !has_seconds {
                return None;
            }
            let start = idx + 1;
            let mut end = start;
            while end < b.len() && b[end].is_ascii_digit() {
                end += 1;
            }
            let frac = s.get(start..end)?;
            if frac.is_empty() {
                return None;
            }
            frac_nonzero = frac.bytes().any(|c| c != b'0');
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
                let digits = |part: &str| -> Option<i64> {
                    if part.is_empty() || !part.bytes().all(|c| c.is_ascii_digit()) {
                        return None;
                    }
                    part.parse::<i64>().ok()
                };
                let (oh, om) = if let Some((h, m)) = rest.split_once(':') {
                    if h.len() != 2 || m.len() != 2 {
                        return None;
                    }
                    (digits(h)?, digits(m)?)
                } else if rest.len() == 4 {
                    (digits(&rest[..2])?, digits(&rest[2..])?)
                } else if rest.len() == 2 {
                    (digits(rest)?, 0)
                } else {
                    return None;
                };
                if !(0..=23).contains(&oh) || !(0..=59).contains(&om) {
                    return None;
                }
                offset_ms = sign * (oh * 60 + om) * 60_000;
                idx = b.len();
            }
            _ => return None,
        }
    }
    if idx != b.len() || hh > 24 || mi > 59 || ss > 59 {
        return None;
    }
    if hh == 24 && (mi != 0 || ss != 0 || ms != 0 || frac_nonzero) {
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
/// maskRelaySecret SSRF2 (userinfo + semua relay_secret);
/// objek/array (String() JS tidak dicerminkan) atau bentuk
/// masking tak tercermin -> fallback Node.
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
    let masked = crate::nodes_pools_mut::mask_relay_secret(&raw)?;
    map.insert("proxyUrl".into(), json!(masked));
    Some(Value::Object(map))
}

/// rowToPool tanpa mask (maskPool route; urutan sisip
/// boundConnectionCount list bergantung padanya).
fn pool_row(row: &Value) -> serde_json::Map<String, Value> {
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
    map
}

/// GET /api/proxy-pools: rowToPool + sort updatedAt desc +
/// boundConnectionCount opsional + mask. None -> fallback Node.
pub fn proxy_pools_response(
    rows: &[Value],
    usage: Option<&std::collections::HashMap<String, u64>>,
) -> Option<Value> {
    let mut pools: Vec<(i64, Value)> = Vec::new();
    for row in rows {
        let map = pool_row(row);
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

// ===== Batch API routes Rust #3 (docs/rust-api-batch3-spec.md) =====

pub(crate) fn json_index_key(k: &str) -> Option<u32> {
    if k.is_empty() || (k.len() > 1 && k.starts_with('0')) {
        return None;
    }
    if !k.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    k.parse::<u32>().ok().filter(|n| *n < u32::MAX)
}

/// Versi in-place dari `js_ordered` untuk Value yang sudah dimiliki
/// pemanggil: tidak mengkloning kunci/nilai saat objek tidak punya
/// kunci array-index (kasus umum baris DB), hanya mengurutkan ulang
/// objek yang memerlukan (Batch #32 perf: hapus clone ganda per baris).
pub fn js_ordered_mut(v: &mut Value) {
    match v {
        Value::Object(map) => {
            if map.keys().any(|k| json_index_key(k).is_some()) {
                let old = std::mem::take(map);
                let mut indexed: Vec<(u32, String, Value)> = Vec::new();
                let mut rest: Vec<(String, Value)> = Vec::new();
                for (k, mut val) in old {
                    js_ordered_mut(&mut val);
                    match json_index_key(&k) {
                        Some(n) => indexed.push((n, k, val)),
                        None => rest.push((k, val)),
                    }
                }
                indexed.sort_by_key(|(n, _, _)| *n);
                for (_, k, val) in indexed {
                    map.insert(k, val);
                }
                for (k, val) in rest {
                    map.insert(k, val);
                }
            } else {
                for val in map.values_mut() {
                    js_ordered_mut(val);
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                js_ordered_mut(item);
            }
        }
        _ => {}
    }
}

/// Urutan kunci JSON.stringify JS: kunci array-index kanonis
/// ("0", "1", ..., <2^32-1) naik duluan, sisanya urutan sisip.
/// Rekursif, seperti stringify.
pub fn js_ordered(v: &Value) -> Value {
    let mut out = v.clone();
    js_ordered_mut(&mut out);
    out
}

/// parseJson(row.data, {}) connectionsRepo.
pub(crate) fn parse_conn_data(row: &Value) -> Option<Value> {
    match row.get("data") {
        None | Some(Value::Null) => Some(json!({})),
        Some(Value::String(s)) => {
            // JSON mungkin sah di JS tapi tidak di serde (surrogate
            // tunggal, nesting dalam, overflow eksponen) -> fallback
            // Node, bukan diam-diam jadi {}.
            match crate::pricing::parse_js_json(s)? {
                Some(v) => Some(v),
                None => Some(json!({})),
            }
        }
        Some(other) => Some(other.clone()),
    }
}

/// Kedalaman nesting kurung di luar string (perkiraan aman:
/// string yang tidak tertutup membuat parse gagal di kedua sisi).
fn json_depth(s: &str) -> usize {
    let (mut depth, mut max, mut in_str, mut escaped) = (0usize, 0usize, false, false);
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

/// stripSecretsDeep JS (providerConnectionResponse.js): rekursif,
/// field secret dibuang, URL proxy diredaksi maskRelaySecret
/// SSRF2 (userinfo + relay_secret), field non-secret berlabel
/// token dipertahankan. None -> fallback Node.
pub(crate) fn strip_secrets_deep(v: &Value) -> Option<Value> {
    const NON_SECRET: &[&str] = &[
        "quotaTokenDaily",
        "quotaTokenMonthly",
        "monthlyTokenBudget",
        "requireApiKey",
        "maxTokens",
        "max_tokens",
        "tokenBudget",
        "tokensUsed",
        "copilotTokenExpiresAt",
        "expiresAt",
        "apiKeys",
        "providerConnections",
        "tokenSaver",
    ];
    const URL_FIELDS: &[&str] = &[
        "connectionProxyUrl",
        "proxyUrl",
        "outboundProxyUrl",
        "vercelRelayUrl",
        "baseUrl",
        "url",
        "azureEndpoint",
        "kimchiEndpoint",
        "resourceUrl",
    ];
    const SECRET_NAMES: &[&str] = &[
        "apiKey",
        "accessToken",
        "refreshToken",
        "clientSecret",
        "idToken",
        "token",
        "api_key",
        "client_secret",
        "sessionToken",
        "copilotToken",
        "opendesignControlKey",
        "cloudideToken",
        "cookie",
        "password",
        "authorization",
        "connectionProxyUrl",
        "proxyUrl",
        "outboundProxyUrl",
        "webhookSecret",
        "botToken",
        "oidcClientSecret",
    ];
    fn is_secret(k: &str) -> bool {
        if SECRET_NAMES.contains(&k) {
            return true;
        }
        let lower = k.to_ascii_lowercase();
        [
            "token",
            "secret",
            "password",
            "cookie",
            "apikey",
            "api-key",
            "api_key",
            "authorization",
            "credential",
            "privatekey",
            "controlkey",
        ]
        .iter()
        .any(|n| lower.contains(n))
    }
    fn redact_url(v: &str) -> Option<String> {
        crate::nodes_pools_mut::mask_relay_secret(v)
    }
    Some(match v {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(strip_secrets_deep)
                .collect::<Option<Vec<_>>>()?,
        ),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, val) in map {
                if k == "_yurEnc" {
                    continue;
                }
                if URL_FIELDS.contains(&k.as_str()) {
                    if let Value::String(u) = val {
                        out.insert(k.clone(), Value::String(redact_url(u)?));
                        continue;
                    }
                }
                if is_secret(k) && !NON_SECRET.contains(&k.as_str()) {
                    continue;
                }
                out.insert(k.clone(), strip_secrets_deep(val)?);
            }
            Value::Object(out)
        }
        other => other.clone(),
    })
}

/// rowToConn JS (connectionsRepo.js): spread data terdekripsi lalu
/// overlay kolom tabel. `isActive` = `row.isActive === 1 ||
/// row.isActive === true`; `encryptionState` + `encryptionError`
/// sesuai hasil decryptConnectionData. None = bentuk yang tidak bisa
/// dicerminkan (JSON JS-valid/serde-invalid,
/// decrypt fallback) -> fallback Node.
pub(crate) fn row_to_conn(
    row: &Value,
    source: &yur_db::conn_crypto::MasterSecretSource,
) -> Option<Value> {
    use yur_db::conn_crypto::{decrypt_connection_data, ConnState, DecryptOutcome};
    let id = yur_db::js_id_string(row.get("id"));
    let (extra, state, error) = match decrypt_connection_data(&parse_conn_data(row)?, &id, source) {
        DecryptOutcome::Done { data, state, error } => (data, state, error),
        DecryptOutcome::Fallback => return None,
    };
    let mut conn = serde_json::Map::new();
    spread_into(&mut conn, &extra);
    for k in ["id", "provider", "authType", "name", "email", "priority"] {
        conn.insert(k.into(), col(row, k).clone());
    }
    let is_active = matches!(col(row, "isActive"), Value::Number(n) if n.as_f64() == Some(1.0))
        || matches!(col(row, "isActive"), Value::Bool(true));
    conn.insert("isActive".into(), Value::Bool(is_active));
    for k in ["createdAt", "updatedAt"] {
        conn.insert(k.into(), col(row, k).clone());
    }
    conn.insert("encryptionState".into(), json!(state.as_str()));
    if state == ConnState::Error {
        conn.insert(
            "encryptionError".into(),
            json!(error.unwrap_or_else(|| "Gagal dekripsi".into())),
        );
    }
    Some(Value::Object(conn))
}

/// rowToConn + toProviderConnectionResponse; enrich nama
/// kompatibel hanya bila `node_names` Some (route list
/// GET /api/providers — GET by id batch #14 tanpa enrich,
/// name kolom apa adanya). None -> fallback Node.
fn provider_connection_response(
    row: &Value,
    node_names: Option<&std::collections::HashMap<String, Value>>,
    source: &yur_db::conn_crypto::MasterSecretSource,
) -> Option<Value> {
    let conn = match row_to_conn(row, source)? {
        Value::Object(map) => map,
        _ => return None,
    };
    // Nama kompatibel (route.js) dari koneksi utuh sebelum strip.
    let provider = conn.get("provider").cloned().unwrap_or(Value::Null);
    let compatible = provider.as_str().is_some_and(|p| {
        p.starts_with("openai-compatible-") || p.starts_with("anthropic-compatible-")
    });
    let name = if compatible && node_names.is_some() {
        let psd_node_name = conn
            .get("providerSpecificData")
            .and_then(|p| p.get("nodeName"))
            .cloned();
        [
            conn.get("name").cloned(),
            provider
                .as_str()
                .and_then(|p| node_names.and_then(|names| names.get(p).cloned())),
            psd_node_name,
            Some(provider.clone()),
        ]
        .into_iter()
        .flatten()
        .find(|v| js_truthy(Some(v)))
        .unwrap_or(Value::Null)
    } else {
        conn.get("name").cloned().unwrap_or(Value::Null)
    };
    // toProviderConnectionResponse: strip rekursif (JS baru).
    let mut safe = match strip_secrets_deep(&Value::Object(conn.clone()))? {
        Value::Object(map) => map,
        _ => serde_json::Map::new(),
    };
    safe.insert("name".into(), name);
    Some(js_ordered(&Value::Object(safe)))
}

/// GET /api/providers (+ katalog registry batch #4 bila
/// `with_catalog`, ?catalog=1 persis). `rows` providerConnections
/// mentah, `node_rows` providerNodes mentah. None -> fallback Node.
pub fn providers_response(
    rows: &[Value],
    node_rows: &[Value],
    source: &yur_db::conn_crypto::MasterSecretSource,
    with_catalog: bool,
) -> Option<Value> {
    // nodeNameMap route.js: node.id && node.name (rowToNode).
    let mut node_names = std::collections::HashMap::new();
    for raw_node in node_rows {
        let node = node_row(raw_node);
        let (Some(id), Some(name)) = (node.get("id"), node.get("name")) else {
            continue;
        };
        if js_truthy(Some(id)) && js_truthy(Some(name)) {
            // Kunci objek JS meng-coerce id; hanya string dicerminkan.
            node_names.insert(id.as_str()?.to_string(), name.clone());
        }
    }
    // getProviderConnections: sort stabil (priority || 999) naik.
    let mut keyed: Vec<(f64, &Value)> = Vec::with_capacity(rows.len());
    for row in rows {
        let key = match row.get("priority") {
            None | Some(Value::Null) => 999.0,
            Some(Value::Number(n)) => match n.as_f64() {
                Some(0.0) => 999.0,
                Some(v) => v,
                None => return None,
            },
            Some(_) => return None,
        };
        keyed.push((key, row));
    }
    keyed.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut connections = Vec::with_capacity(keyed.len());
    for (_, row) in keyed {
        connections.push(provider_connection_response(
            row,
            Some(&node_names),
            source,
        )?);
    }
    // route.js: {connections, ...(withCatalog ? {catalog} : {})}
    let mut out = serde_json::Map::new();
    out.insert("connections".into(), Value::Array(connections));
    if with_catalog {
        out.insert("catalog".into(), crate::catalog::provider_catalog()?);
    }
    Some(Value::Object(out))
}

// ===== Batch API routes Rust #5 (docs/rust-api-batch5-spec.md) =====

/// Hari dari civil (Hinnant), kebalikan di civil_from_days.
pub(crate) fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let yy = if m <= 2 { y - 1 } else { y };
    let era = if yy >= 0 { yy } else { yy - 399 } / 400;
    let yoe = yy - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub(crate) fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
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

fn iso_z(epoch_ms: i64) -> String {
    let days = epoch_ms.div_euclid(86_400_000);
    let tod = epoch_ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        tod / 3_600_000,
        tod / 60_000 % 60,
        tod / 1000 % 60,
        tod % 1000
    )
}

pub struct QuotaPeriods {
    pub day: String,
    pub month: String,
    pub reset_day: String,
    pub reset_month: String,
}

/// periodKeys + resetAt keyQuota.js: WIB = UTC+7 tanpa DST.
/// reset = tengah malam WIB berikutnya (harian/bulanan).
pub fn quota_periods(now_ms: i64) -> QuotaPeriods {
    const WIB_MS: i64 = 7 * 3_600_000;
    let wib_days = (now_ms + WIB_MS).div_euclid(86_400_000);
    let (y, m, d) = civil_from_days(wib_days);
    let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    QuotaPeriods {
        day: format!("{y:04}-{m:02}-{d:02}"),
        month: format!("{y:04}-{m:02}"),
        reset_day: iso_z((wib_days + 1) * 86_400_000 - WIB_MS),
        reset_month: iso_z(days_from_civil(ny, nm, 1) * 86_400_000 - WIB_MS),
    }
}

/// Date.parse JS untuk setAt override fx: hanya bentuk ISO yang
/// pasti (tanggal saja = tengah malam UTC, atau datetime berzona).
/// Selain itu None -> fallback Node (JS menerima banyak format dan
/// datetime tanpa zona dibaca waktu lokal server).
fn fx_set_at_ms(s: &str) -> Option<i64> {
    if !s.is_ascii() {
        return None;
    }
    let b = s.as_bytes();
    if b.len() == 10 {
        // YYYY-MM-DD valid kalender (JS me-rollover 2026-02-31,
        // Rust memilih fallback untuk tanggal mustahil).
        let (y, m, d) = (
            s.get(0..4)?.parse::<i64>().ok()?,
            s.get(5..7)?.parse::<i64>().ok()?,
            s.get(8..10)?.parse::<i64>().ok()?,
        );
        if civil_from_days(days_from_civil(y, m, d)) != (y, m, d) {
            return None;
        }
        return js_date_ms(&json!(s));
    }
    // Datetime wajib zona Z atau ±HH:MM, detik <= 59 (JS menolak
    // detik kabisat 60), tanggal valid kalender.
    let zoned = s.ends_with('Z')
        || (b.len() >= 6
            && (b[b.len() - 6] == b'+' || b[b.len() - 6] == b'-')
            && b[b.len() - 3] == b':');
    if !zoned || b.get(10) != Some(&b'T') {
        return None;
    }
    let (y, m, d) = (
        s.get(0..4)?.parse::<i64>().ok()?,
        s.get(5..7)?.parse::<i64>().ok()?,
        s.get(8..10)?.parse::<i64>().ok()?,
    );
    if civil_from_days(days_from_civil(y, m, d)) != (y, m, d) {
        return None;
    }
    if s.get(17..19)
        .and_then(|v| v.parse::<i64>().ok())
        .is_some_and(|ss| ss > 59)
    {
        return None;
    }
    js_date_ms(&json!(s))
}

/// fxRate getFxRate.js jalur pasti-tanpa-jaringan saja. None =
/// fallback Node (fetch live/tulis cache/stale/unknown milik Node;
/// Rust tidak menebak kurs). `override_v`/`cache_v` = kv yur
/// fxRateOverride/fxRateUsdIdr terparse (None = hilang/rusak).
pub fn fx_rate(override_v: Option<&Value>, cache_v: Option<&Value>, now_ms: i64) -> Option<Value> {
    if let Some(ov) = override_v.and_then(|v| v.as_object()) {
        match ov.get("rate") {
            Some(Value::Number(n)) if n.as_f64().is_some_and(|r| r > 0.0) => {
                let mut out = serde_json::Map::new();
                out.insert("rate".into(), Value::Number(n.clone()));
                let fetched_at = match ov.get("setAt") {
                    None | Some(Value::Null) => 0,
                    Some(Value::String(set_at)) => {
                        // date = setAt.slice(0,10) UTF-16; non-ASCII
                        // tidak dicerminkan -> fallback.
                        if !set_at.is_ascii() {
                            return None;
                        }
                        out.insert("date".into(), json!(&set_at[..set_at.len().min(10)]));
                        fx_set_at_ms(set_at)?
                    }
                    Some(_) => return None,
                };
                out.insert("source".into(), json!("manual"));
                out.insert("fetchedAt".into(), json!(fetched_at));
                return Some(Value::Object(out));
            }
            // rate <= 0 / null / hilang: o?.rate > 0 false di JS,
            // lanjut ke cache. Bentuk lain (string/bool/array)
            // koersi JS tidak dicerminkan -> fallback.
            None | Some(Value::Null) => {}
            Some(Value::Number(_)) => {}
            Some(Value::Bool(false)) => {}
            Some(Value::String(s)) if s.is_empty() => {}
            Some(_) => return None,
        }
    }
    // Override bukan objek: o?.rate = undefined di JS -> lanjut cache.
    let cached = cache_v.and_then(|v| v.as_object())?;
    let rate = match cached.get("rate") {
        Some(Value::Number(n)) if n.as_f64().is_some_and(|r| r != 0.0) => n.clone(),
        // rate falsy/bukan number: JS masuk jalur fetch -> Node.
        _ => return None,
    };
    let fetched_at = cached.get("fetchedAt").and_then(|v| v.as_f64())?;
    const FX_TTL_MS: f64 = 6.0 * 60.0 * 60.0 * 1000.0;
    if (now_ms as f64) - fetched_at >= FX_TTL_MS {
        return None; // basi: JS fetch dulu, hasil jaringan tak pasti
    }
    let mut out = serde_json::Map::new();
    out.insert("rate".into(), Value::Number(rate));
    match cached.get("date") {
        None => {}
        Some(Value::Null) => {
            out.insert("date".into(), Value::Null);
        }
        Some(Value::String(d)) => {
            out.insert("date".into(), json!(d));
        }
        Some(_) => return None,
    }
    out.insert("source".into(), json!("cache"));
    out.insert(
        "fetchedAt".into(),
        cached.get("fetchedAt").cloned().unwrap_or(Value::Null),
    );
    Some(Value::Object(out))
}

/// keyAccessFromColumns + normalizeAllowList. None = entri
/// non-ASCII (trim/toLowerCase Unicode JS) -> fallback Node.
fn key_access(restricted_col: &Value, allow_col: Option<&Value>) -> Option<Value> {
    let restricted = matches!(restricted_col, Value::Number(n) if n.as_f64() == Some(1.0));
    if !restricted {
        return Some(json!({"restricted": false, "allow": []}));
    }
    let mut parsed = json!([]);
    if let Some(Value::String(s)) = allow_col {
        if !s.is_empty() {
            if json_depth(s) > 100 {
                return None;
            }
            parsed = serde_json::from_str(s).unwrap_or_else(|_| json!([]));
        }
    }
    let mut allow: Vec<String> = Vec::new();
    if let Some(list) = parsed.as_array() {
        for item in list {
            let Some(entry) = item.as_str() else { continue };
            if !entry.is_ascii() {
                return None;
            }
            let entry = entry
                .trim_matches(|c: char| matches!(c, ' ' | '\t' | '\n' | '\x0b' | '\x0c' | '\r'));
            if entry.is_empty() {
                continue;
            }
            if allow.iter().any(|a| a.eq_ignore_ascii_case(entry)) {
                continue;
            }
            allow.push(entry.to_string());
        }
    }
    Some(json!({"restricted": true, "allow": allow}))
}

const QUOTA_FIELDS: &[&str] = &[
    "quotaTokenDaily",
    "quotaTokenMonthly",
    "quotaUsdDailyMicro",
    "quotaUsdMonthlyMicro",
    "quotaIdrDaily",
    "quotaIdrMonthly",
];

/// rowToKey persis (tanpa quotaUsage list). None =
/// bentuk tak tercerminkan -> fallback Node. keyHash
/// tidak pernah ada di baris ini (tidak di-SELECT).
fn key_row(row: &Value) -> Option<serde_json::Map<String, Value>> {
    let mut key = serde_json::Map::new();
    key.insert("id".into(), col(row, "id").clone());
    key.insert("key".into(), Value::Null);
    key.insert("name".into(), col(row, "name").clone());
    key.insert("machineId".into(), col(row, "machineId").clone());
    key.insert(
        "isActive".into(),
        json!(matches!(col(row, "isActive"), Value::Number(n) if n.as_f64() == Some(1.0))),
    );
    key.insert("createdAt".into(), col(row, "createdAt").clone());
    key.insert(
        "access".into(),
        key_access(col(row, "accessRestricted"), row.get("accessAllow"))?,
    );
    for f in ["rpmLimit", "tpmLimit"] {
        key.insert(f.into(), col(row, f).clone());
    }
    for f in ["keyGroup", "keyTemplate"] {
        let v = col(row, f);
        key.insert(
            f.into(),
            if js_truthy(Some(v)) {
                v.clone()
            } else {
                Value::Null
            },
        );
    }
    let routing = match row.get("routingRules") {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(s)) => {
            if json_depth(s) > 100 {
                return None;
            }
            js_ordered(&serde_json::from_str(s).unwrap_or(Value::Null))
        }
        Some(other) => other.clone(),
    };
    key.insert("routingRules".into(), routing);
    for f in QUOTA_FIELDS {
        key.insert((*f).into(), col(row, f).clone());
    }
    // keyPrefix: tersimpan truthy menang; selain itu derivasi
    // slice(0,12) dari key legacy plaintext (hash: -> null).
    // keyHash tidak pernah di-SELECT, tidak bisa keluar.
    let stored = col(row, "keyPrefix");
    let prefix = if js_truthy(Some(stored)) {
        stored.clone()
    } else {
        match row.get("key") {
            None | Some(Value::Null) => Value::Null,
            Some(Value::String(k)) if k.is_empty() || k.starts_with("hash:") => Value::Null,
            Some(Value::String(k)) => {
                if !k.is_ascii() {
                    return None;
                }
                json!(&k[..k.len().min(12)])
            }
            Some(Value::Number(n)) if n.as_f64() == Some(0.0) => Value::Null,
            Some(Value::Bool(false)) => Value::Null,
            Some(_) => return None,
        }
    };
    key.insert("keyPrefix".into(), prefix);
    key.insert(
        "mustRotate".into(),
        json!(matches!(col(row, "mustRotate"), Value::Number(n) if n.as_f64() == Some(1.0))),
    );
    Some(key)
}

/// GET /api/keys persis route.js + rowToKey + getQuotaUsage.
/// `usage_rows` = baris apiKeyQuotaUsage periode berjalan;
/// `fx` = hasil fx_rate (pasti). None -> fallback Node.
/// Budget-per-key tidak dihidupkan: tidak ada enforcement,
/// penghitungan, atau tulis apa pun di jalur ini.
pub fn keys_response(
    rows: &[Value],
    usage_rows: &[Value],
    fx: &Value,
    now_ms: i64,
) -> Option<Value> {
    let periods = quota_periods(now_ms);
    let usage_for = |id: &str, period: &str| -> Value {
        usage_rows
            .iter()
            .find(|r| {
                r.get("apiKeyId").and_then(|v| v.as_str()) == Some(id)
                    && r.get("periodType").and_then(|v| v.as_str()) == Some(period)
            })
            .cloned()
            .unwrap_or_else(|| {
                json!({
                    "apiKeyId": id, "periodType": period,
                    "periodKey": if period == "day" { &periods.day } else { &periods.month },
                    "tokensUsed": 0, "costMicroUsdUsed": 0,
                    "costIdrMicroUsed": 0, "requests": 0,
                    "unknownCostRequests": 0,
                })
            })
    };
    let mut keys = Vec::with_capacity(rows.len());
    for row in rows {
        let id = row.get("id").and_then(|v| v.as_str())?;
        let mut key = key_row(row)?;
        key.insert(
            "quotaUsage".into(),
            json!({
                "day": usage_for(id, "day"),
                "month": usage_for(id, "month"),
                "resetDay": periods.reset_day,
                "resetMonth": periods.reset_month,
            }),
        );
        keys.push(Value::Object(key));
    }
    Some(json!({"keys": keys, "fxRate": fx}))
}

// ===== Batch API routes Rust #14 (docs/rust-get-by-id-keys-providers-pool-spec.md) =====

/// Teks JSON kolom yang serde cerminkan persis
/// JSON.parse JS: nesting <=100, tanpa escape surrogate
/// (serde menolak yang JS terima), tanpa eksponen
/// overflow 1e999 (JS Infinity, serde menolak). Selain
/// itu fallback Node sebelum jawab.
fn json_text_mirrorable(s: &str) -> bool {
    json_depth(s) <= 100
        && !crate::combos_mut::has_surrogate_escape(s.as_bytes())
        && !crate::models_read::has_overflow_exponent(s)
}

fn json_col_mirrorable(row: &Value, col_name: &str) -> bool {
    match row.get(col_name) {
        Some(Value::String(s)) => json_text_mirrorable(s),
        _ => true,
    }
}

/// GET /api/keys/:id persis route.js: `{key: rowToKey}`
/// saja, TANPA quotaUsage/fxRate list. None -> fallback.
pub fn key_by_id_response(row: &Value) -> Option<Value> {
    if !json_col_mirrorable(row, "routingRules") {
        return None;
    }
    // accessAllow hanya diparse JS saat restricted.
    let restricted = matches!(
        col(row, "accessRestricted"),
        Value::Number(n) if n.as_f64() == Some(1.0)
    );
    if restricted && !json_col_mirrorable(row, "accessAllow") {
        return None;
    }
    let key = Value::Object(key_row(row)?);
    if !crate::models_read::numbers_js_safe(&key, 0) {
        return None;
    }
    Some(json!({ "key": key }))
}

/// GET /api/providers/:id persis route.js:
/// `{connection: toProviderConnectionResponse(rowToConn)}`
/// TANPA enrich nama kompatibel/katalog list, tanpa
/// baca providerNodes. None -> fallback Node.
pub fn provider_by_id_response(
    row: &Value,
    source: &yur_db::conn_crypto::MasterSecretSource,
) -> Option<Value> {
    if !json_col_mirrorable(row, "data") {
        return None;
    }
    let connection = provider_connection_response(row, None, source)?;
    if !crate::models_read::numbers_js_safe(&connection, 0) {
        return None;
    }
    Some(json!({ "connection": connection }))
}

/// GET /api/proxy-pools/:id persis route.js:
/// `{proxyPool: maskPool(rowToPool)}` TANPA
/// boundConnectionCount/sort list (updatedAt sampah
/// tetap keluar). Urutan kunci JSON.stringify persis.
/// None -> fallback Node.
pub fn pool_by_id_response(row: &Value) -> Option<Value> {
    if !json_col_mirrorable(row, "data") {
        return None;
    }
    let pool = js_ordered(&mask_pool(&Value::Object(pool_row(row)))?);
    if !crate::models_read::numbers_js_safe(&pool, 0) {
        return None;
    }
    Some(json!({ "proxyPool": pool }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flag_enabled_env_precedence() {
        use std::collections::HashMap;
        let flag = "sidebarPresets";
        let settings = json!({"featureFlags": {"sidebarPresets": true}});
        let env_map = |pairs: &[(&str, &str)]| {
            let mut m = HashMap::new();
            for (k, v) in pairs {
                m.insert((*k).to_string(), (*v).to_string());
            }
            move |k: &str| m.get(k).cloned()
        };
        let no_env = env_map(&[]);
        assert!(flag_enabled(flag, &settings, &no_env));
        assert!(!flag_enabled(
            flag,
            &json!({"featureFlags": {"sidebarPresets": false}}),
            &no_env
        ));
        assert!(!flag_enabled(
            flag,
            &json!({"featureFlags": {"sidebarPresets": "true"}}),
            &no_env
        ));
        assert!(!flag_enabled(
            "unknownFlag",
            &json!({"featureFlags": {"unknownFlag": true}}),
            &no_env
        ));
        // YUR_FEATURE_* menang atas settings, NEXT_PUBLIC_* menang atas YUR_FEATURE_*
        assert!(!flag_enabled(
            flag,
            &settings,
            &env_map(&[("YUR_FEATURE_SIDEBAR_PRESETS", "0")])
        ));
        assert!(flag_enabled(
            flag,
            &json!({"featureFlags": {"sidebarPresets": false}}),
            &env_map(&[("YUR_FEATURE_SIDEBAR_PRESETS", " YES ")])
        ));
        assert!(!flag_enabled(
            flag,
            &settings,
            &env_map(&[
                ("YUR_FEATURE_SIDEBAR_PRESETS", "1"),
                ("NEXT_PUBLIC_YUR_FEATURE_SIDEBAR_PRESETS", "off"),
            ])
        ));
        // nilai env tak dikenal diabaikan -> jatuh ke settings
        assert!(flag_enabled(
            flag,
            &settings,
            &env_map(&[("YUR_FEATURE_SIDEBAR_PRESETS", "mungkin")])
        ));
    }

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
        // RequestCookies Next: pasangan terakhir menang, nilai di-decode,
        // kutip/spasi dipertahankan, decode gagal melewati pasangan itu.
        assert_eq!(
            auth_token_cookie(Some("auth_token=A; auth_token=B")).as_deref(),
            Some("B")
        );
        assert_eq!(
            auth_token_cookie(Some("auth_token=A;  auth_token=C")).as_deref(),
            Some("C")
        );
        assert_eq!(
            auth_token_cookie(Some("auth_token=A%2EB")).as_deref(),
            Some("A.B")
        );
        assert_eq!(
            auth_token_cookie(Some("auth_token=\"A\"")).as_deref(),
            Some("\"A\"")
        );
        assert_eq!(
            auth_token_cookie(Some("auth_token=A ")).as_deref(),
            Some("A ")
        );
        assert_eq!(
            auth_token_cookie(Some("auth_token=A; auth_token=%ZZ")).as_deref(),
            Some("A")
        );
        assert_eq!(
            auth_token_cookie(Some("auth_token=A; auth_token=")).as_deref(),
            None
        );
        assert_eq!(auth_token_cookie(Some("auth_token=%E9")), None);
    }

    #[test]
    fn settings_merge_and_strip() {
        let raw = json!({"password": "hash", "oidcClientSecret": "sec",
            "oidcIssuerUrl": "https://idp", "oidcClientId": "cid",
            "webhookSecret": "wh", "custom": 1,
            "mitmSudoEncrypted": "mitm", "jwtSecret": "jwt",
            "apiKeySecret": 42, "initialPassword": {"x": 1},
            "masterKey": "master", "kunciAsing": "tetap",
            "tokenSaver": {"enabled": true}, "requireApiKey": true,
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
        for k in [
            "mitmSudoEncrypted",
            "jwtSecret",
            "apiKeySecret",
            "initialPassword",
            "masterKey",
        ] {
            assert!(r.get(k).is_none(), "{k} bocor");
        }
        assert_eq!(r["kunciAsing"], "tetap");
        assert_eq!(r["tokenSaver"], json!({"enabled": true}));
        assert_eq!(r["requireApiKey"], true);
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
            "http://x/?relay_secret=***&y=1"
        );
        assert_eq!(r["proxyPools"][1]["isActive"], true);
        // SSRF2: semua kemunculan termasking, termasuk kosong.
        let rows2 = vec![json!({"id": "p9", "isActive": 1, "testStatus": null,
            "data": "{\"name\":\"C\",\"proxyUrl\":\"http://x/?relay_secret=&relay_secret=abc&y=1\"}",
            "createdAt": "t", "updatedAt": "2026-12-18T00:00:00.000Z"})];
        let r2 = proxy_pools_response(&rows2, None).unwrap();
        assert_eq!(
            r2["proxyPools"][0]["proxyUrl"],
            "http://x/?relay_secret=***&relay_secret=***&y=1"
        );
        assert_eq!(js_date_ms(&json!("1970-01-01T00:00:00.000Z")), Some(0));
        assert_eq!(
            js_date_ms(&json!("2026-12-18T08:00:00+07:00")),
            js_date_ms(&json!("2026-12-18T01:00:00.000Z"))
        );
        assert_eq!(js_date_ms(&json!("bukan tanggal")), None);
        // Batas Date.parse JS: jam 24 hanya 24:00:00.000, offset
        // ±HH:MM dalam 00..23 : 00..59, detik 60 ditolak.
        assert_eq!(
            js_date_ms(&json!("2026-12-20T24:00:00.000Z")),
            js_date_ms(&json!("2026-12-21T00:00:00.000Z"))
        );
        for bad in [
            "2026-12-20T24:00:00.001Z",
            "2026-12-20T24:30:00Z",
            "2026-12-20T10:20:30+24:00",
            "2026-12-20T10:20:30+00:60",
            "2026-12-20T10:20:60Z",
            "2026-12-20T10:20:30+1:20",
            "2026-12-20T10:20:30-1:20",
            "2026-12-20T+1:20:00Z",
            "2026-12-20T10:20.5Z",
            "2026-12-20T10:20.000Z",
            "2026-12-20T24:00.000Z",
            "2026-12-20T24:00:00.0001Z",
        ] {
            assert_eq!(js_date_ms(&json!(bad)), None, "{bad}");
        }
        assert_eq!(
            js_date_ms(&json!("2026-12-20T24:00:00.0000Z")),
            js_date_ms(&json!("2026-12-21T00:00:00.000Z"))
        );
        assert!(js_date_ms(&json!("2026-12-20T10:20:30+23:59")).is_some());
    }
    #[test]
    fn providers_strip_sort_and_compatible_name() {
        let src = yur_db::conn_crypto::MasterSecretSource {
            env_secret: None,
            data_dir: None,
        };
        let rows = vec![
            json!({"id": "a", "provider": "openai", "authType": "apikey",
                "name": "A", "email": null, "priority": 0, "isActive": 1,
                "data": "{\"apiKey\":\"sk-rahasia\",\"providerSpecificData\":{\"sessionToken\":\"tok\",\"proxyPoolId\":\"p1\"}}",
                "createdAt": "t", "updatedAt": "t"}),
            json!({"id": "b", "provider": "openai-compatible-n1", "authType": "apikey",
                "name": null, "email": null, "priority": 1, "isActive": 0,
                "data": "{}", "createdAt": "t", "updatedAt": "t"}),
        ];
        let nodes = vec![json!({"id": "openai-compatible-n1",
            "type": "openai-compatible", "name": "Node Satu", "data": "{}",
            "createdAt": "t", "updatedAt": "t"})];
        let r = providers_response(&rows, &nodes, &src, false).unwrap();
        assert!(r.get("catalog").is_none());
        let with = providers_response(&rows, &nodes, &src, true).unwrap();
        assert_eq!(with["catalog"].as_array().unwrap().len(), 430);
        assert_eq!(
            with.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["connections", "catalog"]
        );
        // priority 1 sebelum 0->999.
        assert_eq!(r["connections"][0]["id"], "b");
        assert_eq!(r["connections"][0]["name"], "Node Satu");
        assert_eq!(r["connections"][0]["isActive"], false);
        assert_eq!(r["connections"][0]["encryptionState"], "none");
        let a = &r["connections"][1];
        assert!(a.get("apiKey").is_none());
        assert_eq!(a["encryptionState"], "plaintext");
        // sessionToken di-strip rekursif (JS baru), proxyPoolId tetap.
        assert!(a["providerSpecificData"].get("sessionToken").is_none());
        assert_eq!(a["providerSpecificData"]["proxyPoolId"], "p1");
        // js_ordered: kunci integer duluan.
        let ordered = js_ordered(&json!({"b": 1, "2": 2, "10": 3, "a": 4}));
        assert_eq!(ordered.to_string(), "{\"2\":2,\"10\":3,\"b\":1,\"a\":4}");
    }

    #[test]
    fn js_ordered_mut_sama_dengan_js_ordered() {
        for raw in [
            r#"{"b":1,"2":2,"10":3,"a":4}"#,
            r#"{"nested":{"z":0,"1":{"y":1,"0":2}},"arr":[{"b":1,"0":2},"x"],"n":1.5}"#,
            r#"{"id":7,"mode":"live","data":null}"#,
        ] {
            let v: Value = serde_json::from_str(raw).unwrap();
            let mut mutated = v.clone();
            js_ordered_mut(&mut mutated);
            assert_eq!(mutated, js_ordered(&v), "{raw}");
            assert_eq!(mutated.to_string(), js_ordered(&v).to_string(), "{raw}");
        }
    }

    #[test]
    fn quota_periods_wib_boundaries() {
        // 2026-12-17T17:30:00Z = 2026-12-18 00:30 WIB.
        let now = js_date_ms(&json!("2026-12-17T17:30:00.000Z")).unwrap();
        let p = quota_periods(now);
        assert_eq!(p.day, "2026-12-18");
        assert_eq!(p.month, "2026-12-18"[..7].to_string());
        assert_eq!(p.reset_day, "2026-12-18T17:00:00.000Z");
        assert_eq!(p.reset_month, "2026-12-31T17:00:00.000Z");
        // Akhir tahun WIB: 2026-12-31T16:59:59Z = 23:59:59 WIB.
        let now = js_date_ms(&json!("2026-12-31T16:59:59.000Z")).unwrap();
        let p = quota_periods(now);
        assert_eq!(
            (p.day.as_str(), p.reset_day.as_str(), p.reset_month.as_str()),
            (
                "2026-12-31",
                "2026-12-31T17:00:00.000Z",
                "2026-12-31T17:00:00.000Z"
            )
        );
        // Kabisat: Feb 2028 reset bulan = 1 Mar 00:00 WIB.
        let now = js_date_ms(&json!("2028-02-29T10:00:00.000Z")).unwrap();
        let p = quota_periods(now);
        assert_eq!(p.day, "2028-02-29");
        assert_eq!(p.reset_month, "2028-02-29T17:00:00.000Z");
    }

    #[test]
    fn fx_override_cache_and_fallback() {
        let now = 1_800_000_000_000i64;
        let cache = json!({"rate": 16000.5, "date": "2026-12-18",
            "fetchedAt": now - 60_000});
        // Override manual menang atas cache segar.
        let ov = json!({"rate": 15500, "setAt": "2026-12-18T01:02:03.000Z"});
        assert_eq!(
            fx_rate(Some(&ov), Some(&cache), now).unwrap(),
            json!({"rate": 15500, "date": "2026-12-18", "source": "manual",
                "fetchedAt": js_date_ms(&json!("2026-12-18T01:02:03.000Z")).unwrap()})
        );
        // Override tanpa setAt: date hilang persis JS undefined.
        let ov = json!({"rate": 15500});
        let r = fx_rate(Some(&ov), None, now).unwrap();
        assert!(r.get("date").is_none());
        assert_eq!(r["fetchedAt"], 0);
        // Override rate invalid -> cache segar.
        let ov = json!({"rate": 0, "setAt": "2026-12-18T01:02:03.000Z"});
        assert_eq!(
            fx_rate(Some(&ov), Some(&cache), now).unwrap()["source"],
            "cache"
        );
        // Cache segar persis di bawah TTL; tepat TTL = basi -> fallback.
        let ttl = 6 * 60 * 60 * 1000i64;
        let fresh = json!({"rate": 1, "date": null, "fetchedAt": now - ttl + 1});
        assert!(fx_rate(None, Some(&fresh), now).is_some());
        let stale = json!({"rate": 1, "date": null, "fetchedAt": now - ttl});
        assert!(fx_rate(None, Some(&stale), now).is_none());
        // Tanpa cache/override, rate falsy, bentuk aneh -> fallback.
        assert!(fx_rate(None, None, now).is_none());
        assert!(fx_rate(None, Some(&json!({"rate": 0, "fetchedAt": now})), now).is_none());
        assert!(fx_rate(Some(&json!({"rate": "15500"})), Some(&cache), now).is_none());
        assert!(fx_rate(
            Some(&json!({"rate": 1, "setAt": "2026-12-18T01:02:03"})),
            Some(&cache),
            now
        )
        .is_none());
        // setAt yang ditolak Date.parse JS (jam 24 non-nol, offset
        // tidak valid) -> fallback Node, bukan fetchedAt karangan.
        for bad in [
            "2026-12-20T24:30:00Z",
            "2026-12-20T24:00:01Z",
            "2026-12-20T24:00:00.500Z",
            "2026-12-20T10:20:30+24:00",
            "2026-12-20T10:20:30+00:60",
            "2026-12-20T10:20:60Z",
            "2026-12-20T10:20.5Z",
            "2026-12-20T24:00.000Z",
            "2026-12-20T24:00:00.0001Z",
        ] {
            assert!(
                fx_rate(Some(&json!({"rate": 1, "setAt": bad})), Some(&cache), now).is_none(),
                "{bad}"
            );
        }
    }

    #[test]
    fn keys_row_access_prefix_usage() {
        let now = js_date_ms(&json!("2026-12-17T17:30:00.000Z")).unwrap();
        let fx = json!({"rate": 16000, "date": "2026-12-18",
            "source": "cache", "fetchedAt": now});
        let rows = vec![
            json!({"id": "k1", "key": "hash:deadbeefcafe", "name": "Hashed",
                "machineId": "m", "isActive": 1, "createdAt": "t1",
                "accessRestricted": 1,
                "accessAllow": "[\" GPT-5 \", \"gpt-5\", \"\", 7, \"claude\"]",
                "rpmLimit": 60, "tpmLimit": null, "keyGroup": "",
                "keyTemplate": null, "routingRules": "{\"b\":1,\"2\":2}",
                "quotaTokenDaily": 1000, "quotaTokenMonthly": null,
                "quotaUsdDailyMicro": null, "quotaUsdMonthlyMicro": null,
                "quotaIdrDaily": 50000, "quotaIdrMonthly": null,
                "keyPrefix": "sk-yur-abcde", "mustRotate": 1}),
            json!({"id": "k2", "key": "sk-yur-legacyplaintext", "name": null,
                "machineId": null, "isActive": 0, "createdAt": "t2",
                "accessRestricted": 0, "accessAllow": "[\"x\"]",
                "rpmLimit": null, "tpmLimit": null, "keyGroup": "grup",
                "keyTemplate": "tpl", "routingRules": "rusak",
                "quotaTokenDaily": null, "quotaTokenMonthly": null,
                "quotaUsdDailyMicro": null, "quotaUsdMonthlyMicro": null,
                "quotaIdrDaily": null, "quotaIdrMonthly": null,
                "keyPrefix": null, "mustRotate": 0}),
        ];
        let usage = vec![json!({"apiKeyId": "k1", "periodType": "day",
            "periodKey": "2026-12-18", "tokensUsed": 42,
            "costMicroUsdUsed": 7, "costIdrMicroUsed": 9, "requests": 3,
            "unknownCostRequests": 1, "updatedAt": "t"})];
        let r = keys_response(&rows, &usage, &fx, now).unwrap();
        assert_eq!(
            r.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["keys", "fxRate"]
        );
        let k1 = &r["keys"][0];
        assert_eq!(k1["key"], Value::Null);
        assert_eq!(k1["keyPrefix"], "sk-yur-abcde");
        assert_eq!(
            k1["access"],
            json!({"restricted": true, "allow": ["GPT-5", "claude"]})
        );
        assert_eq!(k1["keyGroup"], Value::Null);
        assert_eq!(k1["routingRules"].to_string(), "{\"2\":2,\"b\":1}");
        assert_eq!(k1["mustRotate"], true);
        assert_eq!(k1["quotaUsage"]["day"]["tokensUsed"], 42);
        assert_eq!(k1["quotaUsage"]["month"]["periodKey"], "2026-12");
        assert_eq!(k1["quotaUsage"]["month"]["tokensUsed"], 0);
        assert!(k1["quotaUsage"]["month"].get("updatedAt").is_none());
        assert_eq!(k1["quotaUsage"]["resetDay"], "2026-12-18T17:00:00.000Z");
        let k2 = &r["keys"][1];
        assert_eq!(k2["keyPrefix"], "sk-yur-legac");
        assert_eq!(k2["access"], json!({"restricted": false, "allow": []}));
        assert_eq!(k2["routingRules"], Value::Null);
        assert_eq!(k2["isActive"], false);
        // Hash + key utuh tidak keluar.
        let body = r.to_string();
        assert!(!body.contains("deadbeefcafe"));
        assert!(!body.contains("legacyplaintext"));
        assert!(!body.contains("keyHash"));
        // id bukan string / akses non-ASCII -> fallback.
        let mut bad = rows.clone();
        bad[0]["id"] = json!(7);
        assert!(keys_response(&bad, &usage, &fx, now).is_none());
        let mut bad = rows;
        bad[0]["accessAllow"] = json!("[\"modél\"]");
        assert!(keys_response(&bad, &usage, &fx, now).is_none());
    }
    #[test]
    fn by_id_key_provider_pool_tanpa_enrich_list() {
        // Key by id: tanpa quotaUsage/fxRate, urutan persis.
        let krow = json!({"id": "k1", "key": "hash:deadbeefcafe",
            "name": "Satu", "machineId": "m1", "isActive": 2,
            "createdAt": "t", "accessRestricted": 0,
            "accessAllow": "[\"\\ud800\"]",
            "rpmLimit": 0, "tpmLimit": null, "keyGroup": "",
            "keyTemplate": null, "routingRules": "{\"b\":1,\"2\":2}",
            "quotaTokenDaily": 0, "quotaTokenMonthly": null,
            "quotaUsdDailyMicro": null, "quotaUsdMonthlyMicro": null,
            "quotaIdrDaily": null, "quotaIdrMonthly": null,
            "keyPrefix": null, "mustRotate": 0});
        let r = key_by_id_response(&krow).unwrap();
        assert_eq!(r.as_object().unwrap().keys().collect::<Vec<_>>(), ["key"]);
        assert_eq!(r["key"]["isActive"], false);
        assert_eq!(r["key"]["rpmLimit"], 0);
        assert_eq!(r["key"]["quotaTokenDaily"], 0);
        assert_eq!(r["key"]["keyPrefix"], Value::Null);
        assert!(r["key"].get("quotaUsage").is_none());
        assert!(!r.to_string().contains("deadbeefcafe"));
        // accessAllow surrogate hanya fallback saat restricted.
        let mut restricted = krow.clone();
        restricted["accessRestricted"] = json!(1);
        assert!(key_by_id_response(&restricted).is_none());
        // routingRules overflow/surrogate/angka raksasa fallback.
        for bad in [
            "{\"n\":1e999}",
            "{\"n\":9007199254740993}",
            "{\"id\":\"\\ud800\"}",
        ] {
            let mut row = krow.clone();
            row["routingRules"] = json!(bad);
            assert!(key_by_id_response(&row).is_none(), "{bad}");
        }
        // Provider by id: kompatibel name null TIDAK di-enrich,
        // strip rekursif semua provider.
        let src = yur_db::conn_crypto::MasterSecretSource {
            env_secret: None,
            data_dir: None,
        };
        let prow = json!({"id": "c1", "provider": "openai-compatible-n1",
            "authType": "apikey", "name": null, "email": null,
            "priority": "5", "isActive": 1,
            "data": "{\"apiKey\":\"sk-rahasia\",\"providerSpecificData\":{\"nodeName\":\"Node PSD\",\"sessionToken\":\"tok-psd\"}}",
            "createdAt": "t", "updatedAt": "t"});
        let r = provider_by_id_response(&prow, &src).unwrap();
        assert_eq!(r["connection"]["name"], Value::Null);
        assert_eq!(r["connection"]["priority"], "5");
        assert!(r["connection"].get("apiKey").is_none());
        assert!(r["connection"]["providerSpecificData"]
            .get("sessionToken")
            .is_none());
        assert_eq!(
            r["connection"]["providerSpecificData"]["nodeName"],
            "Node PSD"
        );
        assert!(!r.to_string().contains("sk-rahasia"));
        let mut aws = prow.clone();
        aws["provider"] = json!("bedrock");
        let r = provider_by_id_response(&aws, &src).unwrap();
        assert!(r["connection"]["providerSpecificData"]
            .get("sessionToken")
            .is_none());
        for bad in [
            "{\"n\":1e999}",
            "{\"id\":\"\\ud800\"}",
            "{\"n\":9007199254740993}",
        ] {
            let mut row = prow.clone();
            row["data"] = json!(bad);
            assert!(provider_by_id_response(&row, &src).is_none(), "{bad}");
        }
        // Pool by id: tanpa bound count, updatedAt sampah lolos,
        // mask + urutan integer-key persis stringify JS.
        let pool = json!({"id": "p1", "isActive": 1, "testStatus": null,
            "data": "{\"2\":2,\"name\":\"A\",\"1\":1,\"proxyUrl\":\"http://x/?relay_secret=abc&y=1\"}",
            "createdAt": "t", "updatedAt": "bukan-tanggal"});
        let r = pool_by_id_response(&pool).unwrap();
        assert_eq!(
            r["proxyPool"]
                .as_object()
                .unwrap()
                .keys()
                .collect::<Vec<_>>(),
            [
                "1",
                "2",
                "name",
                "proxyUrl",
                "id",
                "isActive",
                "testStatus",
                "createdAt",
                "updatedAt"
            ]
        );
        assert_eq!(r["proxyPool"]["proxyUrl"], "http://x/?relay_secret=***&y=1");
        assert!(r["proxyPool"].get("boundConnectionCount").is_none());
        // proxyUrl objek / data overflow = fallback.
        let mut bad = pool.clone();
        bad["data"] = json!("{\"proxyUrl\":{\"x\":1}}");
        assert!(pool_by_id_response(&bad).is_none());
        let mut bad = pool.clone();
        bad["data"] = json!("{\"n\":1e999}");
        assert!(pool_by_id_response(&bad).is_none());
        // __proto__ extra: own property spread JS, keluar apa adanya.
        let mut proto = pool;
        proto["data"] = json!("{\"__proto__\":{\"x\":1},\"name\":\"P\"}");
        let r = pool_by_id_response(&proto).unwrap();
        assert_eq!(r["proxyPool"]["__proto__"], json!({"x": 1}));
    }
}
