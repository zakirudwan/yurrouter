//! Batch API #29: GET /api/cli-tools/claude-settings read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/cli-tools/claude-settings/route.js GET:
//! deteksi `claude` terpasang (`which claude`, lalu fs.access
//! ~/.claude/settings.json), baca ~/.claude/settings.json dan
//! ~/.claude.json (JSONC trailing comma di-strip dengan regex
//! global `,(\s*[}\]])`), laporkan hasYurRouter +
//! exaMcpEnabled + settingsPath. Mutasi POST/DELETE tetap Node.
//! Apa pun di luar subset pasti -> None = fallback Node utuh.

use serde_json::{json, Map, Value};
use std::path::Path;
use std::process::{Command, Stdio};

use crate::api::{js_ordered, js_truthy};
use crate::cli_profiles::{home_from_env, js_ws, read_text_capped_raw, ReadText};
use crate::pricing::parse_js_json;
use crate::routing_config::json_js_stringify_safe;

const NOT_INSTALLED_MESSAGE: &str = "Claude CLI is not installed";

/// `content.replace(/,(\s*[}\]])/g, "$1")` persis: koma yang diikuti
/// nol-atau-lebih whitespace JS lalu `}` atau `]` dihapus. Non-overlap
/// global scan kiri-ke-kanan sama dengan memeriksa setiap koma sekali.
pub fn strip_trailing_commas(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    for (i, &c) in chars.iter().enumerate() {
        if c == ',' {
            let mut j = i + 1;
            while j < chars.len() && js_ws(chars[j]) {
                j += 1;
            }
            if matches!(chars.get(j), Some('}') | Some(']')) {
                continue;
            }
        }
        out.push(c);
    }
    out
}

/// Baca JSONC: hasil `Some(None)` = JS catch mengembalikan null
/// (file hilang / JSON rusak); `Some(Some(v))` = nilai; `None` =
/// fallback Node (cap/UTF-8/angka/eksponen/kedalaman/surrogate).
/// Angka wajib lolos `json_js_stringify_safe` (representasi serde
/// sama persis dengan JSON.stringify JS, mis. `1.0`, `1e20`,
/// `0.000001` ditolak -> fallback).
pub(crate) fn read_jsonc(path: &Path) -> Option<Option<Value>> {
    match read_text_capped_raw(path) {
        ReadText::Missing => Some(None),
        ReadText::Fallback => None,
        ReadText::Text(text) => {
            let stripped = strip_trailing_commas(&text);
            match parse_js_json(&stripped) {
                None => None,
                Some(None) => Some(None),
                Some(Some(v)) => {
                    if json_js_stringify_safe(&v) {
                        Some(Some(v))
                    } else {
                        None
                    }
                }
            }
        }
    }
}

/// Baca JSON polos (tanpa strip trailing comma): `JSON.parse`
/// persis. `Some(None)` = file hilang / JSON rusak -> JS catch
/// mengembalikan null; `Some(Some(v))` = nilai; `None` =
/// fallback Node (cap/UTF-8/direktori/angka/eksponen/kedalaman/
/// surrogate). Angka wajib lolos `json_js_stringify_safe`.
pub(crate) fn read_json_plain(path: &Path) -> Option<Option<Value>> {
    match read_text_capped_raw(path) {
        ReadText::Missing => Some(None),
        ReadText::Fallback => None,
        ReadText::Text(text) => match parse_js_json(&text) {
            None => None,
            Some(None) => Some(None),
            Some(Some(v)) => {
                if json_js_stringify_safe(&v) {
                    Some(Some(v))
                } else {
                    None
                }
            }
        },
    }
}

/// Akses properti berantai `obj?.a?.b` lalu `!!` (truthiness JS).
fn nested_truthy(v: &Value, keys: &[&str]) -> bool {
    let mut cur = v;
    for key in keys {
        match cur {
            Value::Object(map) => match map.get(*key) {
                Some(next) => cur = next,
                None => return false,
            },
            _ => return false,
        }
    }
    js_truthy(Some(cur))
}

#[cfg(not(windows))]
pub(crate) fn cli_found(bin: &str) -> bool {
    // execAsync("which <bin>") di POSIX memakai /bin/sh -c.
    Command::new("/bin/sh")
        .arg("-c")
        .arg(format!("which {bin}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(windows)]
pub(crate) fn cli_found(_bin: &str) -> bool {
    false
}

/// `checkClaudeInstalled`: which/where sukses, atau file settings
/// bisa diakses (F_OK).
pub fn check_claude_installed(settings_path: &Path) -> bool {
    if cli_found("claude") {
        return true;
    }
    std::fs::metadata(settings_path).is_ok()
}

/// GET /api/cli-tools/claude-settings.
pub fn settings_response(home: &Path) -> Option<Value> {
    let settings_path = home.join(".claude").join("settings.json");
    let claude_json_path = home.join(".claude.json");
    if !check_claude_installed(&settings_path) {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(NOT_INSTALLED_MESSAGE));
        return Some(Value::Object(out));
    }
    let settings = read_jsonc(&settings_path)?;
    let has_yur_router = settings
        .as_ref()
        .is_some_and(|s| nested_truthy(s, &["env", "ANTHROPIC_BASE_URL"]));
    let claude_json = read_jsonc(&claude_json_path)?;
    let exa_mcp_enabled = claude_json
        .as_ref()
        .is_some_and(|v| nested_truthy(v, &["mcpServers", "exa"]));
    let settings_path_str = settings_path.to_str()?;
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert(
        "settings".into(),
        match &settings {
            Some(v) => js_ordered(v),
            None => Value::Null,
        },
    );
    out.insert("hasYurRouter".into(), json!(has_yur_router));
    out.insert("exaMcpEnabled".into(), json!(exa_mcp_enabled));
    out.insert("settingsPath".into(), json!(settings_path_str));
    Some(Value::Object(out))
}

/// Entry titik main: HOME dari env (POSIX absolut ternormalisasi).
pub fn route_response() -> Option<Value> {
    let home = home_from_env()?;
    settings_response(&home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_commas_matches_js_regex() {
        assert_eq!(strip_trailing_commas(r#"{"a":1,}"#), r#"{"a":1}"#);
        assert_eq!(strip_trailing_commas(r#"{"a":1, }"#), r#"{"a":1 }"#);
        assert_eq!(
            strip_trailing_commas("{\"a\": [1, 2,\n\t],\u{feff}}"),
            "{\"a\": [1, 2\n\t]\u{feff}}"
        );
        // Koma ganda: hanya koma terakhir sebelum bracket yang dihapus.
        assert_eq!(strip_trailing_commas("[,},]"), "[}]");
        assert_eq!(strip_trailing_commas("[[1,,]]"), "[[1,]]");
        // String tidak dikecualikan oleh regex JS.
        assert_eq!(
            strip_trailing_commas(r#"{"a":"x,}","b":1,}"#),
            r#"{"a":"x}","b":1}"#
        );
        // Tanpa koma di depan bracket: tidak berubah.
        assert_eq!(strip_trailing_commas(r#"{"a":1}"#), r#"{"a":1}"#);
    }

    #[test]
    fn read_json_plain_kontrak_dan_number_out_of_range() {
        let dir = std::env::temp_dir().join(format!("yur-rjp-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.json");
        assert_eq!(read_json_plain(&file), Some(None));
        for body in [
            r#"{"x":9e308}"#.to_string(),
            format!(r#"{{"x":{}}}"#, "9".repeat(310)),
            r#"{"x":1.0}"#.to_string(),
            r#"{"x":-0}"#.to_string(),
        ] {
            std::fs::write(&file, &body).unwrap();
            assert_eq!(read_json_plain(&file), None, "{body}");
        }
        std::fs::write(&file, r#"{"2":"b","1":"a"}"#).unwrap();
        assert_eq!(
            serde_json::to_string(&read_json_plain(&file).unwrap().unwrap()).unwrap(),
            r#"{"2":"b","1":"a"}"#
        );
        std::fs::write(&file, "{rusak").unwrap();
        assert_eq!(read_json_plain(&file), Some(None));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn nested_truthy_matches_optional_chaining() {
        let v = json!({"env": {"ANTHROPIC_BASE_URL": "http://x"}, "mcpServers": {"exa": {}}});
        assert!(nested_truthy(&v, &["env", "ANTHROPIC_BASE_URL"]));
        assert!(nested_truthy(&v, &["mcpServers", "exa"]));
        let zero = json!({"env": {"ANTHROPIC_BASE_URL": ""}, "mcpServers": {"exa": 0}});
        assert!(!nested_truthy(&zero, &["env", "ANTHROPIC_BASE_URL"]));
        assert!(!nested_truthy(&zero, &["mcpServers", "exa"]));
        assert!(!nested_truthy(&json!(null), &["env", "ANTHROPIC_BASE_URL"]));
        assert!(!nested_truthy(&json!([1]), &["env", "ANTHROPIC_BASE_URL"]));
    }
}
