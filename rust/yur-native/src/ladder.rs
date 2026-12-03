//! R5 — inti murni `ladder.js` yang paritas persis:
//! `powerFromModelId`. DB/registry/localeCompare tetap JS;
//! wrapper hanya mendelegasikan id ASCII.

/// Power 1-10 kata kunci id model (urutan regex asli: 8/7/4/6/5).
pub fn power_from_model_id(model_id: &str) -> f64 {
    let s = model_id.to_lowercase();
    let has = |keys: &[&str]| keys.iter().any(|k| s.contains(k));
    if has(&["opus", "max", "xhigh", "ultra", "thinking", "120b"]) {
        8.0
    } else if s.contains("pro") {
        7.0
    } else if has(&["flash", "lite", "mini", "low", "haiku", "nano"]) {
        4.0
    } else if has(&["medium", "turbo", "sonnet"]) {
        6.0
    } else {
        5.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_keywords_and_precedence() {
        for (id, power) in [
            ("claude-opus-4", 8.0), ("gpt-5-max", 8.0), ("model-xhigh", 8.0),
            ("llama-120b", 8.0), ("gemini-2.5-pro", 7.0), ("gemini-2.5-flash", 4.0),
            ("claude-haiku-4", 4.0), ("gpt-5-mini", 4.0), ("claude-sonnet-4", 6.0),
            ("model-turbo", 6.0), ("model-xyz", 5.0), ("", 5.0),
            // Urutan pemeriksaan menang atas posisi; case-insensitive;
            // substring apa adanya ("promax" kena max, "proton" kena pro).
            ("opus-flash", 8.0), ("flash-pro", 7.0), ("sonnet-flash", 4.0),
            ("CLAUDE-OPUS", 8.0), ("promax-1", 8.0), ("proton", 7.0),
        ] {
            assert_eq!(power_from_model_id(id), power, "{id}");
        }
    }
}
