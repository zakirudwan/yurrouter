// Bench retry decision: keputusan murni per percobaan.
// Jalankan: cargo run --release --example bench-retry
use serde_json::json;
use std::time::Instant;
use yur_executor::retry_decision;

fn main() {
    let custom: serde_json::Value = json!({ "503": { "attempts": 3, "delayMs": 2000 } });
    let n: u64 = 10_000_000;
    let start = Instant::now();
    let mut acc = 0u64;
    for i in 0..n {
        let d = retry_decision(
            Some(&custom),
            if i % 2 == 0 { "503" } else { "500" },
            false,
            true,
            (i % 4) as u32,
            None,
        );
        if d.retry {
            acc += d.wait_ms;
        }
    }
    let elapsed = start.elapsed();
    println!(
        "rust retry_decision: {} iter dalam {:.3}s = {:.0} ops/s (acc={})",
        n,
        elapsed.as_secs_f64(),
        n as f64 / elapsed.as_secs_f64(),
        acc
    );
}
