// Bench executor_plan penuh (buildUrl + transformRequest + buildHeaders)
// vs sekuens JS DefaultExecutor — workload representatif kasus golden
// "openai-stream-apikey" (fixtures/golden.json kasus pertama).
// Jalankan: cargo run --release --example bench-plan
use serde_json::json;
use std::time::Instant;
use yur_executor::executor_plan;

fn main() {
    let input = json!({
        "provider": "openai",
        "model": "gpt-5",
        "stream": true,
        "urlIndex": 0,
        "config": { "format": "openai", "baseUrl": "https://api.openai.com/v1/chat/completions" },
        "credentials": { "apiKey": "sk-1" },
        "body": { "model": "m", "messages": [{ "role": "user", "content": "hi" }] },
        "capabilities": { "maxOutput": 128000, "longDecode": false },
        "bodyModelCapabilities": { "maxOutput": 64000, "longDecode": false },
        "entropy": {
            "uuids": ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"],
            "nowMs": 1766000000000i64,
            "timezoneOffsetMinutes": 0,
            "host": { "platform": "linux", "arch": "x64", "hostname": "golden-host", "appVersion": "0.0.0", "nodeVersion": "v0.0.0" }
        }
    });
    let n = 200_000u64;
    let start = Instant::now();
    let mut ok = 0u64;
    for _ in 0..n {
        if let Ok(plan) = executor_plan(&input) {
            if plan.get("url").is_some() {
                ok += 1;
            }
        }
    }
    let dt = start.elapsed().as_secs_f64();
    println!("executor_plan: {:.0} ops/s (ok={ok})", n as f64 / dt);
}
