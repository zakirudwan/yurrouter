//! Batch API #49: GET /api/yur/onboarding read-only
//! (docs/rust-init-onboarding-spec.md). Cermin persis
//! `src/app/api/yur/onboarding/route.js`:
//! - gate route `authorizeTrafficInspector`: cookie `auth_token`
//!   valid + sesi penuh (TOTP/MFA) -> 401/403;
//! - flag `sidebarPresets` mati -> 503;
//! - hitungan koneksi/key/combo aktif + status login/password
//!   awal, urutan kunci persis route.js.
//!
//! GET saja; method lain/varian path tidak pasti -> fallback Node.
//!
//! GET /api/init (`src/app/api/init/route.js`) adalah respons teks
//! statis `Initialized` 200, ditangani langsung di main.rs.

use serde_json::{json, Map, Value};

pub const AUTH_REQUIRED: &str = "Unauthorized";
pub const MFA_REQUIRED: &str = "MFA diperlukan: selesaikan verifikasi TOTP dulu";
pub const FLAG_OFF: &str = "Onboarding nonaktif (flag sidebarPresets)";
pub const SIDEBAR_PRESETS_FLAG: &str = "sidebarPresets";

/// isDefaultInitialPassword (src/lib/auth/insecureDefaultPassword.js):
/// bukan string / kosong sesudah trim / placeholder publik.
pub fn is_default_initial_password(value: Option<&str>) -> bool {
    match value {
        None => true,
        Some(raw) => {
            let trimmed = raw.trim();
            trimmed.is_empty()
                || matches!(
                    trimmed.to_lowercase().as_str(),
                    "123456" | "changeme" | "change-me"
                )
        }
    }
}

/// Field settings yang di JS dipakai sebagai string (`trim`,
/// perbandingan `===`) untuk predikat SSO. Tipe lain tidak
/// dicerminkan diam-diam -> false = fallback Node.
pub fn settings_supported(settings: &Value) -> bool {
    [
        "authMode",
        "ssoType",
        "oidcIssuerUrl",
        "oidcClientId",
        "oidcClientSecret",
        "samlEntryPoint",
        "samlCert",
    ]
    .iter()
    .all(|k| {
        matches!(
            settings.get(*k),
            None | Some(Value::Null) | Some(Value::String(_))
        )
    })
}

/// ssoPasswordLoginDisabledBy (src/lib/auth/ssoPasswordLogin.js).
/// Dipanggil hanya setelah `settings_supported` true.
pub fn sso_password_login_disabled_by(settings: &Value) -> Option<&'static str> {
    let auth_mode = settings.get("authMode").and_then(Value::as_str);
    if !matches!(auth_mode, Some("sso") | Some("saml") | Some("oidc")) {
        return None;
    }
    let sso_type = settings
        .get("ssoType")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(if auth_mode == Some("saml") {
            "saml"
        } else {
            "oidc"
        });
    if sso_type == "saml" && crate::api::saml_configured(settings) {
        return Some("saml");
    }
    // isOidcSsoOnlyMode: ssoType efektif "oidc" && isOidcConfigured.
    if sso_type == "oidc" && crate::api::oidc_configured(settings) {
        return Some("oidc");
    }
    None
}

/// `row.isActive === 1 || row.isActive === true` (rowToConn/rowToKey JS).
fn is_active(row: &Value) -> bool {
    match row.get("isActive") {
        Some(Value::Bool(true)) => true,
        Some(Value::Number(n)) => n.as_f64() == Some(1.0),
        _ => false,
    }
}

/// Badan respons GET /api/yur/onboarding, urutan kunci persis route.js.
pub fn response(
    settings: &Value,
    conns: &[Value],
    keys: &[Value],
    combos: &[Value],
    initial_password: Option<&str>,
) -> Value {
    let active_conns = conns.iter().filter(|row| is_active(row)).count();
    let active_keys = keys.iter().filter(|row| is_active(row)).count();
    let combos_count = combos.len();
    let has_connection = active_conns > 0;
    let has_key = active_keys > 0;
    let has_combo = combos_count > 0;
    let login_required = settings.get("requireLogin") != Some(&Value::Bool(false));
    // !settings.password && isDefaultInitialPassword(INITIAL_PASSWORD)
    // && !ssoPasswordLoginDisabledBy(settings)
    let password_is_default = !crate::api::js_truthy(settings.get("password"))
        && is_default_initial_password(initial_password)
        && sso_password_login_disabled_by(settings).is_none();
    let complete = has_connection && has_key && login_required && !password_is_default;
    let mut map = Map::new();
    map.insert("hasConnection".into(), json!(has_connection));
    map.insert("activeConns".into(), json!(active_conns));
    map.insert("hasKey".into(), json!(has_key));
    map.insert("activeKeys".into(), json!(active_keys));
    map.insert("hasCombo".into(), json!(has_combo));
    map.insert("combos".into(), json!(combos_count));
    map.insert("loginRequired".into(), json!(login_required));
    map.insert("passwordIsDefault".into(), json!(password_is_default));
    map.insert("complete".into(), json!(complete));
    Value::Object(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn(active: Value) -> Value {
        json!({"id": "c", "isActive": active})
    }

    fn base_settings() -> Value {
        json!({"requireLogin": true, "featureFlags": {"sidebarPresets": true}})
    }

    #[test]
    fn response_key_order_and_counts() {
        let r = response(
            &base_settings(),
            &[
                conn(json!(1)),
                conn(json!(0)),
                conn(json!(true)),
                conn(Value::Null),
            ],
            &[
                conn(json!(1)),
                conn(json!(1.0)),
                conn(json!(true)),
                conn(json!("1")),
            ],
            &[json!({}), json!({}), json!({})],
            Some("rahasia-kuat"),
        );
        assert_eq!(
            r.to_string(),
            r#"{"hasConnection":true,"activeConns":2,"hasKey":true,"activeKeys":3,"hasCombo":true,"combos":3,"loginRequired":true,"passwordIsDefault":false,"complete":true}"#
        );
    }

    #[test]
    fn response_empty_and_login_not_required() {
        let settings = json!({"requireLogin": false});
        let r = response(&settings, &[], &[], &[], Some("rahasia-kuat"));
        assert_eq!(
            r,
            json!({
                "hasConnection": false, "activeConns": 0,
                "hasKey": false, "activeKeys": 0,
                "hasCombo": false, "combos": 0,
                "loginRequired": false, "passwordIsDefault": false,
                "complete": false,
            })
        );
        let keys: Vec<String> = r.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys,
            [
                "hasConnection",
                "activeConns",
                "hasKey",
                "activeKeys",
                "hasCombo",
                "combos",
                "loginRequired",
                "passwordIsDefault",
                "complete"
            ]
        );
    }

    #[test]
    fn default_initial_password_rules() {
        for v in [
            None,
            Some(""),
            Some("   "),
            Some("123456"),
            Some(" ChangeMe "),
            Some("change-me"),
        ] {
            assert!(is_default_initial_password(v), "{v:?}");
        }
        for v in [Some("rahasia"), Some("1234567"), Some("pass")] {
            assert!(!is_default_initial_password(v), "{v:?}");
        }
    }

    #[test]
    fn stored_password_and_sso_clear_default_flag() {
        // password tersimpan -> bukan default
        let mut s = base_settings();
        s["password"] = json!("$2a$hash");
        let r = response(&s, &[conn(json!(1))], &[conn(json!(1))], &[], None);
        assert_eq!(r["passwordIsDefault"], false);
        assert_eq!(r["complete"], true);

        // default password -> penghalang complete
        let r = response(
            &base_settings(),
            &[conn(json!(1))],
            &[conn(json!(1))],
            &[],
            Some("123456"),
        );
        assert_eq!(r["passwordIsDefault"], true);
        assert_eq!(r["complete"], false);
    }

    #[test]
    fn sso_password_disable_predicates() {
        let oidc = json!({
            "authMode": "sso",
            "ssoType": "oidc",
            "oidcIssuerUrl": " https://idp.example/// ",
            "oidcClientId": " cid ",
            "oidcClientSecret": "sec",
        });
        assert_eq!(sso_password_login_disabled_by(&oidc), Some("oidc"));
        let r = response(&oidc, &[conn(json!(1))], &[conn(json!(1))], &[], None);
        assert_eq!(r["passwordIsDefault"], false);
        assert_eq!(r["complete"], true);

        // authMode oidc juga mematikan password bila OIDC terkonfigurasi
        let mut s = oidc.clone();
        s["authMode"] = json!("oidc");
        assert_eq!(sso_password_login_disabled_by(&s), Some("oidc"));

        // clientSecret kosong -> tidak terkonfigurasi -> tetap default
        let mut s = oidc.clone();
        s["oidcClientSecret"] = json!("  ");
        assert_eq!(sso_password_login_disabled_by(&s), None);

        // authMode both -> tidak mematikan password
        let mut s = oidc.clone();
        s["authMode"] = json!("both");
        assert_eq!(sso_password_login_disabled_by(&s), None);

        // SAML terkonfigurasi (ssoType kosong + authMode saml -> efektif saml)
        let saml = json!({
            "authMode": "saml",
            "ssoType": "",
            "samlEntryPoint": "https://idp.example/saml",
            "samlCert": "CERT",
        });
        assert_eq!(sso_password_login_disabled_by(&saml), Some("saml"));
        // authMode sso + ssoType kosong -> efektif oidc (bukan saml)
        let mut saml_sso_empty = saml.clone();
        saml_sso_empty["authMode"] = json!("sso");
        assert_eq!(sso_password_login_disabled_by(&saml_sso_empty), None);
        // authMode sso + ssoType saml -> mematikan password
        let mut saml_sso = saml.clone();
        saml_sso["authMode"] = json!("sso");
        saml_sso["ssoType"] = json!("saml");
        assert_eq!(sso_password_login_disabled_by(&saml_sso), Some("saml"));
        // ssoType default "oidc" + OIDC tidak terkonfigurasi -> tidak mematikan
        let saml_oidc_default = json!({
            "authMode": "saml",
            "ssoType": "oidc",
            "samlEntryPoint": "https://idp.example/saml",
            "samlCert": "CERT",
        });
        assert_eq!(sso_password_login_disabled_by(&saml_oidc_default), None);
        // authMode password -> tidak pernah mematikan
        assert_eq!(
            sso_password_login_disabled_by(&json!({
                "authMode": "password",
                "samlEntryPoint": "x", "samlCert": "y",
                "oidcIssuerUrl": "x", "oidcClientId": "y", "oidcClientSecret": "z"
            })),
            None
        );
    }

    #[test]
    fn settings_supported_rejects_non_string_types() {
        assert!(settings_supported(&base_settings()));
        assert!(settings_supported(&json!({"authMode": null})));
        assert!(!settings_supported(&json!({"authMode": 1})));
        assert!(!settings_supported(&json!({"oidcClientSecret": true})));
        assert!(!settings_supported(&json!({"samlCert": []})));
    }
}
