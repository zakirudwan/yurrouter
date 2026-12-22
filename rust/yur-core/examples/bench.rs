use std::time::Instant;
use yur_core::backoff::check_fallback_error;
use yur_core::combo::{ComboRotation, Strategy};
use yur_core::credential::{filter_available, is_model_lock_active, Account};

fn main() {
    let n = 2_000_000u64;
    let t = Instant::now();
    let mut acc = 0u64;
    for i in 0..n {
        let d = check_fallback_error(
            429,
            Some("rate limit exceeded"),
            (i % 16) as u32,
            None,
            None,
        );
        acc += d.cooldown_ms;
    }
    let dt = t.elapsed().as_secs_f64();
    println!(
        "check_fallback_error: {:.0} ops/s (acc={acc})",
        n as f64 / dt
    );

    let models: Vec<String> = (0..8).map(|i| format!("p{i}/m{i}")).collect();
    let mut rot = ComboRotation::new();
    let t = Instant::now();
    let mut len = 0usize;
    for _ in 0..200_000 {
        len += rot
            .rotated_models(&models, Some("bench"), Strategy::RoundRobin, Some("3"))
            .len();
    }
    let dt = t.elapsed().as_secs_f64();
    println!(
        "rotated_models(8): {:.0} ops/s (len={len})",
        200_000f64 / dt
    );

    // filterAvailableAccounts payload: healthy, error/cooldown, expired cooldown, null.
    let now = 1_000_000i64;
    let accounts = vec![
        Account {
            id: "healthy".into(),
            rate_limited_until_ms: None,
        },
        Account {
            id: "error".into(),
            rate_limited_until_ms: Some(now + 60_000),
        },
        Account {
            id: "expired".into(),
            rate_limited_until_ms: Some(now - 1),
        },
        Account {
            id: "idle".into(),
            rate_limited_until_ms: None,
        },
    ];
    let n_filter = 2_000_000u64;
    let t = Instant::now();
    let mut available = 0usize;
    for i in 0..n_filter {
        let now_i = now + (i % 1_000) as i64;
        let list = filter_available(&accounts, Some("idle"), now_i);
        available += list.len();
    }
    let dt = t.elapsed().as_secs_f64();
    println!(
        "filter_available(4): {:.0} ops/s (available={available})",
        n_filter as f64 / dt
    );

    // Model lock payload: active model lock, expired model lock, active __all fallback.
    let fields = vec![
        ("modelLock_gpt-x".to_string(), Some(now + 60_000)),
        ("modelLock_expired".to_string(), Some(now - 1)),
        ("modelLock___all".to_string(), Some(now + 60_000)),
    ];
    let n_lock = 2_000_000u64;
    let t = Instant::now();
    let mut hits = 0u64;
    for i in 0..n_lock {
        let now_i = now + (i % 1_000) as i64;
        if is_model_lock_active(&fields, Some("gpt-x"), now_i) {
            hits += 1;
        }
    }
    let dt = t.elapsed().as_secs_f64();
    println!(
        "is_model_lock_active(3): {:.0} ops/s (hits={hits})",
        n_lock as f64 / dt
    );
}
