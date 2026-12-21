//! Golden massal retry decision vs JS hidup (fixtures/retry-golden.json,
//! di-generate fixtures/generate-retry.mjs dari open-sse). Persis N kasus:
//! fixture hilang/tertimpa tidak boleh lolos diam-diam.

use serde_json::Value;
use yur_executor::retry_decision;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/retry-golden.json");
    let text = std::fs::read_to_string(path).expect("fixtures/retry-golden.json");
    serde_json::from_str(&text).expect("retry-golden.json valid")
}

#[test]
fn retry_golden_massal() {
    let doc = fixture();
    let cases = doc["cases"].as_array().expect("cases array");
    assert_eq!(cases.len(), 18, "retry golden harus persis 18 kasus, dapat {}", cases.len());

    let mut failures = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap_or("?");
        let input = &case["input"];
        let expected = &case["expected"];
        let custom_retry = input.get("customRetry").and_then(|v| {
            if v.is_null() {
                None
            } else {
                Some(v)
            }
        });
        let hook_delay: Option<Option<Value>> = match input.get("hookDelay") {
            Some(Value::String(s)) if s == "none" => None,
            Some(Value::String(s)) if s == "null" => Some(None),
            Some(Value::Bool(false)) => Some(Some(Value::Bool(false))),
            Some(Value::Number(_)) => Some(Some(input["hookDelay"].clone())),
            Some(Value::Null) | None => None,
            _ => unreachable!("hookDelay bentuk tidak dikenal"),
        };
        let actual = retry_decision(
            custom_retry,
            input["statusKey"].as_str().unwrap_or(""),
            input["customNode"].as_bool().unwrap_or(false),
            input["replayAllowed"].as_bool().unwrap_or(true),
            input["usedAttempts"].as_u64().unwrap_or(0) as u32,
            hook_delay,
        );
        let actual_json = serde_json::json!({ "retry": actual.retry, "wait_ms": actual.wait_ms });
        if serde_json::to_string(&actual_json).unwrap() != serde_json::to_string(expected).unwrap() {
            failures.push(format!("{name}: expected {expected}, got {actual_json}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn retry_unit_edge() {
    use yur_executor::RetryDecision;
    // attempts 0 → tanpa retry walau belum dipakai.
    assert_eq!(retry_decision(None, "429", false, true, 0, None), RetryDecision { retry: false, wait_ms: 0 });
    // Terakhir sah: used = attempts-1 → retry, wait = delay.
    assert_eq!(retry_decision(None, "504", false, true, 1, None), RetryDecision { retry: true, wait_ms: 3000 });
    // Custom node tanpa replay selalu veto.
    assert_eq!(retry_decision(None, "503", true, false, 0, None), RetryDecision { retry: false, wait_ms: 0 });
}
