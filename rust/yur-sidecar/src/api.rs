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
}
