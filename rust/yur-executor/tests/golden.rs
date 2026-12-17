//! Golden massal executor_plan vs JS hidup (fixtures/golden.json,
//! di-generate fixtures/generate.mjs dari open-sse). Perbandingan string
//! JSON persis: urutan kunci header/body ikut terkunci.

use serde_json::Value;
use yur_executor::executor_plan;

fn fixture() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/golden.json");
    let text = std::fs::read_to_string(path).expect("fixtures/golden.json");
    serde_json::from_str(&text).expect("golden.json valid")
}

#[test]
fn golden_massal_per_format() {
    let doc = fixture();
    let cases = doc["cases"].as_array().expect("cases array");
    // Persis 106, bukan >=: fixture yang hilang/tertimpa generate
    // ulang tidak boleh lolos diam-diam. Naikkan angka ini (dan
    // per-format di bawah) hanya bersama kasus baru yang disengaja.
    assert_eq!(
        cases.len(),
        106,
        "golden harus persis 106 kasus, dapat {}",
        cases.len()
    );
    let mut counts = std::collections::BTreeMap::new();
    let mut failures = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap_or("?");
        let format = case["format"].as_str().unwrap_or("?");
        *counts.entry(format.to_string()).or_insert(0usize) += 1;
        let expected = &case["expected"];
        match executor_plan(&case["input"]) {
            Ok(actual) => {
                if let Some(err) = expected.get("error") {
                    failures.push(format!("{name}: JS error {err}, Rust sukses {actual}"));
                } else if serde_json::to_string(&actual).unwrap()
                    != serde_json::to_string(expected).unwrap()
                {
                    failures.push(format!(
                        "{name}:\n  expected {}\n  actual   {}",
                        serde_json::to_string(expected).unwrap(),
                        serde_json::to_string(&actual).unwrap()
                    ));
                }
            }
            Err(e) => {
                let expected_err = expected.get("error").and_then(|v| v.as_str());
                if expected_err != Some(e.as_str()) {
                    failures.push(format!("{name}: Rust error {e:?}, expected {expected}"));
                }
            }
        }
    }
    eprintln!("golden per format: {counts:?} total {}", cases.len());
    let expected_counts: std::collections::BTreeMap<String, usize> = [
        ("antigravity".to_string(), 25),
        ("claude".to_string(), 22),
        ("gemini".to_string(), 7),
        ("openai".to_string(), 52),
    ]
    .into_iter()
    .collect();
    assert_eq!(
        counts, expected_counts,
        "golden per format harus persis, dapat {counts:?}"
    );
    assert!(
        failures.is_empty(),
        "{} kasus gagal:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
