use yur_core::backoff::{
    check_fallback_error, classify_error_scope, get_quota_cooldown, ErrorScope,
};
use yur_core::combo::{ComboRotation, Strategy};

#[test]
fn cooldown_levels() {
    assert_eq!(get_quota_cooldown(0, None), 2000);
    assert_eq!(get_quota_cooldown(1, None), 2000);
    assert_eq!(get_quota_cooldown(2, None), 4000);
    assert_eq!(get_quota_cooldown(9, None), 300_000);
    assert_eq!(get_quota_cooldown(20, None), 300_000);
}

#[test]
fn fallback_request_scoped_400() {
    let d = check_fallback_error(400, Some("context length exceeded"), 0, None, None);
    assert!(!d.should_fallback && d.request_scoped && d.cooldown_ms == 0);
}

#[test]
fn fallback_nvidia_model_scoped() {
    let d = check_fallback_error(400, Some("model degraded"), 0, Some("nvidia"), None);
    assert!(d.should_fallback && d.model_scoped && d.cooldown_ms == 900_000);
}

#[test]
fn scope_account_vs_model() {
    assert_eq!(
        classify_error_scope(401, Some("invalid api key"), None),
        ErrorScope::Account
    );
    assert_eq!(
        classify_error_scope(429, Some("per-model rate limit"), None),
        ErrorScope::Model
    );
}

#[test]
fn scope_word_boundary_and_structured_json() {
    // Word boundary: substring di dalam kata lain / bentuk jamak
    // bukan sinyal account (regex \b JS).
    for text in [
        "monkey quota exceeded",
        "account quotas exceeded",
        "key limits reached",
        "quota for monkey",
        "account_quota_exceeded",
    ] {
        assert_eq!(
            classify_error_scope(429, Some(text), None),
            ErrorScope::Model,
            "{text}"
        );
    }
    for text in [
        "account quota exceeded",
        "api-key rate-limit hit",
        "apikey quota",
        "limit exceeded for your organization",
        "all models rate limited",
    ] {
        assert_eq!(
            classify_error_scope(429, Some(text), None),
            ErrorScope::Account,
            "{text}"
        );
    }
    // JSON terstruktur: hanya parsed.error / parsed, bukan bersarang.
    assert_eq!(
        classify_error_scope(
            429,
            Some(r#"{"error":{"detail":{"scope":"account"}}}"#),
            None
        ),
        ErrorScope::Model
    );
    assert_eq!(
        classify_error_scope(
            429,
            Some(r#"{"error":{"detail":{"code":"account_quota_exceeded"}}}"#),
            None
        ),
        ErrorScope::Model
    );
    assert_eq!(
        classify_error_scope(429, Some(r#"{"scope":"account"}"#), None),
        ErrorScope::Account
    );
    assert_eq!(
        classify_error_scope(429, Some(r#"prefix {"scope":"account"}"#), None),
        ErrorScope::Model
    );
    assert_eq!(
        classify_error_scope(
            429,
            Some(r#"{"error":{"scope":"model","code":"insufficient_quota"}}"#),
            None
        ),
        ErrorScope::Model
    );
}

#[test]
fn rotation_sticky() {
    let models: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
    let mut r = ComboRotation::new();
    assert_eq!(
        r.rotated_models(&models, Some("x"), Strategy::RoundRobin, Some("2"))[0],
        "a"
    );
    assert_eq!(
        r.rotated_models(&models, Some("x"), Strategy::RoundRobin, Some("2"))[0],
        "a"
    );
    assert_eq!(
        r.rotated_models(&models, Some("x"), Strategy::RoundRobin, Some("2"))[0],
        "b"
    );
}
