//! Prints golden cases as JSON lines; scripts/golden-diff.mjs compares
//! against the live JS implementation.
use yur_core::backoff::{
    check_fallback_error, classify_error_scope, get_quota_cooldown, ErrorScope,
};
use yur_core::combo::{ComboRotation, Strategy};
use yur_core::credential::{
    earliest_rate_limited_until, filter_available, is_model_lock_active, model_lock_key, Account,
};

fn account_ids<'a>(list: Vec<&'a Account>) -> Vec<&'a str> {
    list.iter().map(|a| a.id.as_str()).collect()
}

fn print_ids(case: &str, ids: &[&str]) {
    let out = ids
        .iter()
        .map(|m| format!("\"{m}\""))
        .collect::<Vec<_>>()
        .join(",");
    println!("{{\"case\":\"{case}\",\"out\":[{out}]}}");
}

fn main() {
    for level in [0u32, 1, 2, 3, 5, 9, 15, 20] {
        println!(
            "{{\"case\":\"cooldown\",\"level\":{level},\"out\":{}}}",
            get_quota_cooldown(level, None)
        );
    }
    println!(
        "{{\"case\":\"cooldown-base\",\"out\":{}}}",
        get_quota_cooldown(3, Some(500.0))
    );
    println!(
        "{{\"case\":\"cooldown-badbase\",\"out\":{}}}",
        get_quota_cooldown(3, Some(0.0))
    );

    let cases: &[(u16, Option<&str>, u32, Option<&str>)] = &[
        (429, Some("Rate limit exceeded"), 0, None),
        (429, None, 2, None),
        (401, Some("unauthorized"), 0, None),
        (400, Some("context length exceeded"), 0, None),
        (400, Some("quota exceeded"), 1, None),
        (413, Some("rate_limit_exceeded"), 0, None),
        (503, Some("overloaded"), 3, None),
        (500, Some("boom"), 0, None),
        (404, None, 0, None),
        (403, Some("request not allowed"), 0, None),
        (400, Some("model degraded"), 0, Some("nvidia")),
        (400, Some("model degraded"), 0, None),
        (
            400,
            Some("model is not supported when using codex with a chatgpt account"),
            0,
            Some("codex"),
        ),
        (422, Some("validation"), 0, None),
        (429, Some("too many requests"), 15, None),
    ];
    for (i, (status, text, level, provider)) in cases.iter().enumerate() {
        let d = check_fallback_error(*status, *text, *level, *provider, None);
        println!(
            "{{\"case\":\"fallback-{i}\",\"shouldFallback\":{},\"cooldownMs\":{},\"newBackoffLevel\":{},\"modelScoped\":{},\"requestScoped\":{}}}",
            d.should_fallback, d.cooldown_ms,
            d.new_backoff_level.map(|n| n.to_string()).unwrap_or_else(|| "null".into()),
            d.model_scoped, d.request_scoped
        );
    }

    let scopes: &[(u16, Option<&str>, Option<&str>)] = &[
        (429, Some("per-model rate limit"), None),
        (401, Some("invalid api key"), None),
        (429, Some("quota exceeded for this account"), None),
        (429, Some("model not found"), None),
        (503, Some("gpt-x is busy"), Some("openai/gpt-x")),
        (
            429,
            Some("{\"error\":{\"code\":\"insufficient_quota\"}}"),
            None,
        ),
        (
            429,
            Some("{\"error\":{\"code\":\"model_rate_limit_exceeded\"}}"),
            None,
        ),
        (500, Some("boom"), None),
        (429, Some("monkey quota exceeded"), None),
        (429, Some("account quotas exceeded"), None),
        (429, Some("key limits reached"), None),
        (429, Some("account quota exceeded"), None),
        (429, Some("api-key rate-limit hit"), None),
        (429, Some("workspace budget exhausted"), None),
        (429, Some("limit exceeded for your organization"), None),
        (429, Some("quota for monkey"), None),
        (
            429,
            Some("{\"error\":{\"detail\":{\"scope\":\"account\"}}}"),
            None,
        ),
        (
            429,
            Some("{\"error\":{\"detail\":{\"code\":\"account_quota_exceeded\"}}}"),
            None,
        ),
        (429, Some("{\"scope\":\"account\"}"), None),
        (
            429,
            Some("{\"error\":{\"scope\":\"model\",\"code\":\"insufficient_quota\"}}"),
            None,
        ),
        (
            429,
            Some("{\"error\":{\"code\":123,\"type\":\"insufficient_quota\"}}"),
            None,
        ),
        (429, Some("prefix {\"scope\":\"account\"}"), None),
        (429, Some("model quotas, account quota"), None),
        (429, Some("for this model, account quota"), None),
        (
            429,
            Some("{\"error\":{\"model\":\"gpt-x\",\"message\":\"account quota\"}}"),
            Some("gpt-x"),
        ),
        (
            503,
            Some("{\"error\":{\"model\":\"gpt-x\",\"message\":\"account quota\"}}"),
            Some("gpt-x"),
        ),
        (429, Some("apikey quota"), None),
        (429, Some("api_key quota"), None),
        (429, Some("per_model limit, account quota"), None),
        (429, Some("xmodel quota, account quota"), None),
        (429, Some("{\"error\":{\"scope\":[\"account\"]}}"), None),
        (429, Some("{\"error\":{\"scope\":\"ACCOUNT\"}}"), None),
        (429, Some("key limit."), None),
        (429, Some("all models rate limited"), None),
        (
            429,
            Some("{\"error\":{\"code\":\"account_quota_exceeded\"}}"),
            None,
        ),
        (429, Some("account_quota_exceeded"), None),
    ];
    for (i, (status, text, model)) in scopes.iter().enumerate() {
        let s = classify_error_scope(*status, *text, *model);
        println!(
            "{{\"case\":\"scope-{i}\",\"out\":\"{}\"}}",
            if s == ErrorScope::Account {
                "account"
            } else {
                "model"
            }
        );
    }

    let models: Vec<String> = ["a/m1", "b/m2", "c/m3"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut rot = ComboRotation::new();
    for i in 0..7 {
        let out = rot.rotated_models(&models, Some("combo1"), Strategy::RoundRobin, Some("2"));
        println!(
            "{{\"case\":\"rotate-{i}\",\"out\":[{}]}}",
            out.iter()
                .map(|m| format!("\"{m}\""))
                .collect::<Vec<_>>()
                .join(",")
        );
    }
    let out = rot.rotated_models(&models, Some("combo1"), Strategy::Fallback, None);
    println!(
        "{{\"case\":\"rotate-fallback\",\"out\":[{}]}}",
        out.iter()
            .map(|m| format!("\"{m}\""))
            .collect::<Vec<_>>()
            .join(",")
    );

    let now = 1_000_000i64;
    let accounts = vec![
        Account {
            id: "a1".into(),
            rate_limited_until_ms: Some(now + 60_000),
        },
        Account {
            id: "a2".into(),
            rate_limited_until_ms: Some(now - 1),
        },
        Account {
            id: "a3".into(),
            rate_limited_until_ms: None,
        },
    ];
    let avail: Vec<&str> = filter_available(&accounts, Some("a3"), now)
        .iter()
        .map(|a| a.id.as_str())
        .collect();
    println!(
        "{{\"case\":\"filter\",\"out\":[{}]}}",
        avail
            .iter()
            .map(|m| format!("\"{m}\""))
            .collect::<Vec<_>>()
            .join(",")
    );
    println!(
        "{{\"case\":\"lockkey\",\"out\":\"{}\"}}",
        model_lock_key(Some("gpt-x"))
    );
    println!(
        "{{\"case\":\"lockkey-all\",\"out\":\"{}\"}}",
        model_lock_key(None)
    );

    // --- Perluasan golden: credential filter + model lock ---
    let ids = account_ids;
    print_ids(
        "filter-no-exclude",
        &ids(filter_available(&accounts, None, now)),
    );
    print_ids(
        "filter-empty-exclude",
        &ids(filter_available(&accounts, Some(""), now)),
    );
    print_ids(
        "filter-exclude-missing",
        &ids(filter_available(&accounts, Some("zzz"), now)),
    );

    // Batas tepat now: until <= now dianggap tersedia (JS: until > now).
    let boundary = vec![
        Account {
            id: "b1".into(),
            rate_limited_until_ms: Some(now),
        },
        Account {
            id: "b2".into(),
            rate_limited_until_ms: Some(now + 1),
        },
        Account {
            id: "b3".into(),
            rate_limited_until_ms: None,
        },
        Account {
            id: "b4".into(),
            rate_limited_until_ms: Some(now - 1_000),
        },
    ];
    print_ids(
        "filter-boundary",
        &ids(filter_available(&boundary, None, now)),
    );

    // Akun error/inactive tetap lolos: JS filterAvailableAccounts hanya
    // memeriksa excludeId + rateLimitedUntil, bukan status/isActive.
    let inactive = vec![
        Account {
            id: "i1".into(),
            rate_limited_until_ms: None,
        },
        Account {
            id: "i2".into(),
            rate_limited_until_ms: Some(now + 60_000),
        },
        Account {
            id: "i3".into(),
            rate_limited_until_ms: Some(now - 1),
        },
        Account {
            id: "i4".into(),
            rate_limited_until_ms: None,
        },
    ];
    print_ids(
        "filter-inactive-mixed",
        &ids(filter_available(&inactive, None, now)),
    );

    // Bentuk model key: kosong, slash/model id, spasi, prefix modelLock_.
    println!(
        "{{\"case\":\"lockkey-empty\",\"out\":\"{}\"}}",
        model_lock_key(Some(""))
    );
    println!(
        "{{\"case\":\"lockkey-slash\",\"out\":\"{}\"}}",
        model_lock_key(Some("openai/gpt-4o"))
    );
    println!(
        "{{\"case\":\"lockkey-space\",\"out\":\"{}\"}}",
        model_lock_key(Some(" "))
    );
    println!(
        "{{\"case\":\"lockkey-prefix\",\"out\":\"{}\"}}",
        model_lock_key(Some("modelLock_x"))
    );

    let fields = |pairs: &[(&str, Option<i64>)]| -> Vec<(String, Option<i64>)> {
        pairs.iter().map(|(k, v)| ((*k).to_string(), *v)).collect()
    };

    let active = fields(&[("modelLock_gpt-x", Some(now + 60_000))]);
    let expired = fields(&[("modelLock_gpt-x", Some(now - 1))]);
    let null_lock = fields(&[("modelLock_gpt-x", None)]);
    let boundary_lock = fields(&[("modelLock_gpt-x", Some(now))]);
    let all_active = fields(&[("modelLock___all", Some(now + 60_000))]);
    let all_expired = fields(&[("modelLock___all", Some(now - 1))]);
    let sibling = fields(&[("modelLock_other", Some(now + 60_000))]);
    let expired_model_active_all = fields(&[
        ("modelLock_gpt-x", Some(now - 1)),
        ("modelLock___all", Some(now + 60_000)),
    ]);
    let null_model_active_all = fields(&[
        ("modelLock_gpt-x", None),
        ("modelLock___all", Some(now + 60_000)),
    ]);

    println!(
        "{{\"case\":\"lock-active\",\"out\":{}}}",
        is_model_lock_active(&active, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-expired\",\"out\":{}}}",
        is_model_lock_active(&expired, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-null\",\"out\":{}}}",
        is_model_lock_active(&null_lock, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-boundary\",\"out\":{}}}",
        is_model_lock_active(&boundary_lock, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-all-fallback\",\"out\":{}}}",
        is_model_lock_active(&all_active, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-all-expired\",\"out\":{}}}",
        is_model_lock_active(&all_expired, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-sibling\",\"out\":{}}}",
        is_model_lock_active(&sibling, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-expired-model-vs-active-all\",\"out\":{}}}",
        is_model_lock_active(&expired_model_active_all, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-null-model-vs-active-all\",\"out\":{}}}",
        is_model_lock_active(&null_model_active_all, Some("gpt-x"), now)
    );
    println!(
        "{{\"case\":\"lock-all-model-null\",\"out\":{}}}",
        is_model_lock_active(&all_active, None, now)
    );

    let eaccounts = vec![
        Account {
            id: "e1".into(),
            rate_limited_until_ms: Some(now + 60_000),
        },
        Account {
            id: "e2".into(),
            rate_limited_until_ms: Some(now - 1),
        },
        Account {
            id: "e3".into(),
            rate_limited_until_ms: Some(now + 5_000),
        },
        Account {
            id: "e4".into(),
            rate_limited_until_ms: None,
        },
    ];
    println!(
        "{{\"case\":\"earliest\",\"out\":{}}}",
        earliest_rate_limited_until(&eaccounts, now)
            .map(|t| (t - now).to_string())
            .unwrap_or_else(|| "null".into())
    );
    let earliest_none = vec![
        Account {
            id: "n1".into(),
            rate_limited_until_ms: Some(now - 1),
        },
        Account {
            id: "n2".into(),
            rate_limited_until_ms: None,
        },
    ];
    println!(
        "{{\"case\":\"earliest-none\",\"out\":{}}}",
        earliest_rate_limited_until(&earliest_none, now)
            .map(|t| (t - now).to_string())
            .unwrap_or_else(|| "null".into())
    );
}
