//! Batch API #47: `GET /api/cli-tools/all-statuses` read-only.
//!
//! Route JS (`src/app/api/cli-tools/all-statuses/route.js`) memanggil 19
//! getter `GET` tanpa argumen secara paralel, `res.json()` tiap hasil,
//! membungkus exception per tool menjadi `null`, lalu
//! `NextResponse.json(Object.fromEntries(entries))` dengan urutan kunci
//! `STATUS_GETTERS`. Modul ini memakai ulang 19 handler Rust yang sudah
//! ada; bila salah satu mengembalikan `None` (kontrak tidak bisa
//! dicerminkan persis), seluruh route fallback Node (`None`) — tidak
//! pernah jawaban parsial.

use serde_json::{Map, Value};

type Getter = fn() -> Option<Value>;

/// `hermesGet()` tanpa request/query: `?profile=` tidak ada.
fn hermes_getter() -> Option<Value> {
    match crate::cli_profiles::hermes_settings_route_response(
        None,
        crate::claude_settings::cli_found("hermes"),
    ) {
        crate::cli_profiles::HermesSettingsOutcome::Ok(v) => Some(v),
        _ => None,
    }
}

/// Tabel getter dengan urutan persis `STATUS_GETTERS`.
pub const GETTERS: [(&str, Getter); 19] = [
    ("claude", crate::claude_settings::route_response),
    ("codex", crate::cli_settings::codex_route_response),
    ("opencode", crate::cli_settings::opencode_route_response),
    ("droid", crate::cli_settings::droid_route_response),
    ("openclaw", crate::cli_settings::openclaw_route_response),
    ("hermes", hermes_getter),
    ("cowork", crate::cowork_settings::cowork_route_response),
    ("cline", crate::cli_settings::cline_route_response),
    ("kilo", crate::cli_settings::kilo_route_response),
    ("deepseek-tui", crate::cli_settings::deepseek_route_response),
    ("jcode", crate::toml_settings::jcode_route_response),
    ("grok-build", crate::cli_settings::grok_build_route_response),
    ("devin", crate::cli_settings::devin_route_response),
    ("pi", crate::cli_settings::pi_route_response),
    ("omp", crate::cli_settings::omp_route_response),
    ("crush", crate::cli_settings::crush_route_response),
    ("forge", crate::toml_settings::forge_route_response),
    ("smelt", crate::cli_settings::smelt_route_response),
    ("codewhale", crate::toml_settings::codewhale_route_response),
];

/// Komposisi murni: urutan kunci dipertahankan (`serde_json`
/// `preserve_order`). `None` dari getter mana pun = fallback Node utuh;
/// getter sisanya tidak dipanggil karena hasilnya akan dibuang.
pub fn compose(getters: &[(&str, Getter)]) -> Option<Value> {
    let mut out = Map::new();
    for (key, getter) in getters {
        let value = getter()?;
        out.insert((*key).to_string(), value);
    }
    Some(Value::Object(out))
}

/// Entry titik main: semua sub-getter dipanggil tanpa argumen (query
/// route diabaikan).
pub fn route_response() -> Option<Value> {
    compose(&GETTERS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::Cell;

    thread_local! {
        static CALLS: Cell<usize> = const { Cell::new(0) };
    }

    fn bump() {
        CALLS.with(|c| c.set(c.get() + 1));
    }

    fn get_a() -> Option<Value> {
        bump();
        Some(json!({"tool": "a"}))
    }

    fn get_b() -> Option<Value> {
        bump();
        Some(json!({"tool": "b"}))
    }

    fn get_none() -> Option<Value> {
        bump();
        None
    }

    #[test]
    fn getter_keys_match_status_getters_order() {
        // Urutan persis `STATUS_GETTERS` di
        // `src/app/api/cli-tools/all-statuses/route.js`.
        let expected = vec![
            "claude",
            "codex",
            "opencode",
            "droid",
            "openclaw",
            "hermes",
            "cowork",
            "cline",
            "kilo",
            "deepseek-tui",
            "jcode",
            "grok-build",
            "devin",
            "pi",
            "omp",
            "crush",
            "forge",
            "smelt",
            "codewhale",
        ];
        let keys: Vec<&str> = GETTERS.iter().map(|(k, _)| *k).collect();
        assert_eq!(keys, expected);
        assert_eq!(GETTERS.len(), 19);
    }

    #[test]
    fn compose_preserves_order_and_values() {
        let out = compose(&[("a", get_a), ("b", get_b)]).unwrap();
        let s = serde_json::to_string(&out).unwrap();
        assert_eq!(s, r#"{"a":{"tool":"a"},"b":{"tool":"b"}}"#);
    }

    #[test]
    fn compose_propagates_none_and_stops() {
        CALLS.with(|c| c.set(0));
        assert_eq!(
            compose(&[("a", get_a), ("b", get_none), ("c", get_b)]),
            None
        );
        // get_a + get_none dipanggil; get_b sesudah None tidak.
        assert_eq!(CALLS.with(|c| c.get()), 2);
    }

    #[test]
    fn compose_none_at_first_and_last_positions() {
        assert_eq!(compose(&[("a", get_none), ("b", get_a)]), None);
        assert_eq!(compose(&[("a", get_a), ("b", get_none)]), None);
    }
}
