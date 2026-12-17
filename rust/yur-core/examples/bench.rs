use std::time::Instant;
use yur_core::backoff::check_fallback_error;
use yur_core::combo::{ComboRotation, Strategy};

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
}
