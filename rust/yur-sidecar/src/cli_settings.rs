//! Batch API #36: GET /api/cli-tools/kilo-settings dan
//! GET /api/cli-tools/cline-settings read-only
//! (docs/rust-parity-ledger.md). Cermin route GET masing-masing +
//! helper `checkInstalled` / `readJson` / `hasYurRouterConfig`:
//! - Kilo: `~/.local/share/kilo/auth.json` (JSONC trailing comma),
//!   respons `{ installed, settings: { auth: Object.keys(auth) },
//!   hasYurRouter, authPath }` atau `{ installed:false,
//!   settings:null, message }`.
//! - Cline: `~/.cline/data/globalState.json` (JSONC trailing comma),
//!   respons `{ installed, settings: { actModeApiProvider?,
//!   planModeApiProvider?, openAiBaseUrl?, openAiModelId? },
//!   hasYurRouter, globalStatePath }` atau `{ installed:false,
//!   settings:null, message }`. Field yang undefined di JS (properti
//!   tidak ada / globalState primitif) tidak ikut keluar.
//!
//! Mutasi POST/DELETE tetap Node. Apa pun di luar subset pasti
//! (file >1 MiB, non-UTF8, direktori, angka yang representasi
//! serde-nya beda dari JSON.stringify JS, baseUrl truthy non-string)
//! -> None = fallback Node utuh.

use serde_json::{json, Map, Value};
use std::path::Path;
use std::process::{Command, Stdio};

use crate::api::{js_ordered, js_truthy};
use crate::claude_settings::read_jsonc;
use crate::cli_profiles::home_from_env;

const KILO_NOT_INSTALLED: &str = "Kilo Code CLI is not installed";
const CLINE_NOT_INSTALLED: &str = "Cline CLI is not installed";

#[cfg(not(windows))]
fn which_found(bin: &str) -> bool {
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
fn which_found(_bin: &str) -> bool {
    false
}

fn path_exists(path: &Path) -> bool {
    std::fs::metadata(path).is_ok()
}

/// Kunci array-index kanonis JS (`0`..`2^32-2`, tanpa nol di depan).
fn index_key(k: &str) -> Option<u32> {
    if k.is_empty() || (k.len() > 1 && k.starts_with('0')) {
        return None;
    }
    if !k.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    k.parse::<u32>().ok().filter(|n| *n < u32::MAX)
}

/// `Object.keys(value)` persis JS untuk nilai JSON:
/// - object: indeks array kanonis menaik dulu, sisanya urutan sisip;
/// - array: `"0"`, `"1"`, ...
/// - string: indeks per code unit UTF-16, bukan scalar Unicode;
/// - null/boolean/number: kosong.
pub fn object_keys(v: &Value) -> Vec<String> {
    match v {
        Value::Object(map) => {
            let mut indexed: Vec<(u32, &str)> = Vec::new();
            let mut rest: Vec<&str> = Vec::new();
            for k in map.keys() {
                match index_key(k) {
                    Some(n) => indexed.push((n, k)),
                    None => rest.push(k),
                }
            }
            indexed.sort_by_key(|(n, _)| *n);
            indexed
                .into_iter()
                .map(|(_, k)| k.to_string())
                .chain(rest.into_iter().map(str::to_string))
                .collect()
        }
        Value::Array(items) => (0..items.len()).map(|i| i.to_string()).collect(),
        Value::String(s) => (0..s.encode_utf16().count())
            .map(|i| i.to_string())
            .collect(),
        _ => Vec::new(),
    }
}

/// `hasYurRouterConfig(auth)` route kilo-settings. Err(()) = baseUrl
/// truthy non-string (JS melempar TypeError untuk number/object/bool;
/// array sebenarnya punya `.includes` tapi tetap fallback konservatif).
fn kilo_has_yur(auth: Option<&Value>) -> Result<bool, ()> {
    let Some(auth) = auth else {
        return Ok(false);
    };
    let Value::Object(map) = auth else {
        return Ok(false);
    };
    let entry = map
        .get("openai-compatible")
        .filter(|v| js_truthy(Some(v)))
        .or_else(|| map.get("yurrouter").filter(|v| js_truthy(Some(v))));
    let Some(entry) = entry else {
        return Ok(false);
    };
    let Value::Object(entry) = entry else {
        return Ok(false);
    };
    let base_url = entry
        .get("baseUrl")
        .filter(|v| js_truthy(Some(v)))
        .or_else(|| entry.get("baseURL").filter(|v| js_truthy(Some(v))));
    let Some(base_url) = base_url else {
        return Ok(false);
    };
    let Value::String(base_url) = base_url else {
        return Err(());
    };
    Ok(base_url.contains("localhost")
        || base_url.contains("127.0.0.1")
        || base_url.contains("yurrouter"))
}

/// `hasYurRouterConfig(globalState)` route cline-settings.
fn cline_has_yur(global: Option<&Value>) -> Result<bool, ()> {
    let Some(global) = global else {
        return Ok(false);
    };
    if !js_truthy(Some(global)) {
        return Ok(false);
    }
    let Value::Object(map) = global else {
        return Ok(false);
    };
    let is_openai = matches!(
        map.get("actModeApiProvider"),
        Some(Value::String(s)) if s == "openai"
    ) || matches!(
        map.get("planModeApiProvider"),
        Some(Value::String(s)) if s == "openai"
    );
    if !is_openai {
        return Ok(false);
    }
    // `globalState.openAiBaseUrl || ""`: falsy -> "", truthy non-string
    // -> fallback konservatif (JS melempar untuk number/object/bool;
    // array punya `.includes` dan tidak dievaluasi di sini).
    let base_url = match map.get("openAiBaseUrl") {
        Some(v) if js_truthy(Some(v)) => match v {
            Value::String(s) => s.as_str(),
            _ => return Err(()),
        },
        _ => "",
    };
    Ok(base_url.contains("localhost")
        || base_url.contains("127.0.0.1")
        || base_url.contains("yurrouter"))
}

/// GET /api/cli-tools/kilo-settings dengan `installed` hasil which/fs.
pub fn kilo_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let auth_path = home
        .join(".local")
        .join("share")
        .join("kilo")
        .join("auth.json");
    let installed = which_ok || path_exists(&auth_path);
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(KILO_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let auth = read_jsonc(&auth_path)?;
    let keys: Vec<String> = match &auth {
        Some(v) => object_keys(v),
        None => Vec::new(),
    };
    let has_yur = kilo_has_yur(auth.as_ref()).ok()?;
    let auth_path = auth_path.to_str()?;
    let mut settings = Map::new();
    settings.insert("auth".into(), json!(keys));
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert("settings".into(), Value::Object(settings));
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("authPath".into(), json!(auth_path));
    Some(Value::Object(out))
}

/// GET /api/cli-tools/cline-settings dengan `installed` hasil which/fs.
pub fn cline_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let global_path = home.join(".cline").join("data").join("globalState.json");
    let installed = which_ok || path_exists(&global_path);
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(CLINE_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let global = read_jsonc(&global_path)?;
    let has_yur = cline_has_yur(global.as_ref()).ok()?;
    let mut settings = Map::new();
    if let Some(Value::Object(map)) = &global {
        for key in [
            "actModeApiProvider",
            "planModeApiProvider",
            "openAiBaseUrl",
            "openAiModelId",
        ] {
            if let Some(v) = map.get(key) {
                settings.insert(key.into(), js_ordered(v));
            }
        }
    }
    let global_path = global_path.to_str()?;
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert("settings".into(), Value::Object(settings));
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("globalStatePath".into(), json!(global_path));
    Some(Value::Object(out))
}

pub fn kilo_route_response() -> Option<Value> {
    let home = home_from_env()?;
    kilo_settings_response(&home, which_found("kilo"))
}

pub fn cline_route_response() -> Option<Value> {
    let home = home_from_env()?;
    cline_settings_response(&home, which_found("cline"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn object_keys_persis_js() {
        assert_eq!(
            object_keys(&json!({"10": 1, "2": 2, "b": 3, "a": 4})),
            ["2", "10", "b", "a"]
        );
        assert_eq!(object_keys(&json!(["x", "y"])), ["0", "1"]);
        // "😀" adalah 2 code unit UTF-16.
        assert_eq!(object_keys(&json!("a😀")), ["0", "1", "2"]);
        assert_eq!(object_keys(&json!(42)), Vec::<String>::new());
        assert_eq!(object_keys(&Value::Null), Vec::<String>::new());
    }

    #[test]
    fn kilo_has_yur_varian() {
        assert_eq!(kilo_has_yur(None), Ok(false));
        assert_eq!(kilo_has_yur(Some(&json!(null))), Ok(false));
        assert_eq!(kilo_has_yur(Some(&json!("abcdef"))), Ok(false));
        assert_eq!(
            kilo_has_yur(Some(&json!({
                "openai-compatible": {"baseUrl": "http://localhost:20129/v1"}
            }))),
            Ok(true)
        );
        assert_eq!(
            kilo_has_yur(Some(&json!({
                "openai-compatible": false,
                "yurrouter": {"baseURL": "http://127.0.0.1:20128"}
            }))),
            Ok(true)
        );
        assert_eq!(
            kilo_has_yur(Some(&json!({
                "openai-compatible": {"baseUrl": "", "baseURL": "https://x/yurrouter"}
            }))),
            Ok(true)
        );
        assert_eq!(
            kilo_has_yur(Some(&json!({
                "openai-compatible": {"baseUrl": "https://api.example/v1"}
            }))),
            Ok(false)
        );
        // Truthy non-string membuat `.includes` JS melempar.
        assert_eq!(
            kilo_has_yur(Some(&json!({
                "openai-compatible": {"baseUrl": 42}
            }))),
            Err(())
        );
    }

    #[test]
    fn cline_has_yur_short_circuit_dan_tipe() {
        assert_eq!(cline_has_yur(None), Ok(false));
        assert_eq!(cline_has_yur(Some(&json!(null))), Ok(false));
        assert_eq!(cline_has_yur(Some(&json!([]))), Ok(false));
        assert_eq!(
            cline_has_yur(Some(&json!({
                "actModeApiProvider": "openai",
                "openAiBaseUrl": "http://localhost:20129"
            }))),
            Ok(true)
        );
        assert_eq!(
            cline_has_yur(Some(&json!({
                "planModeApiProvider": "openai",
                "openAiBaseUrl": "http://127.0.0.1:20129/v1"
            }))),
            Ok(true)
        );
        // Bukan openai: short-circuit, baseUrl non-string tidak melempar.
        assert_eq!(
            cline_has_yur(Some(&json!({
                "actModeApiProvider": "anthropic",
                "openAiBaseUrl": {"x": 1}
            }))),
            Ok(false)
        );
        assert_eq!(
            cline_has_yur(Some(&json!({
                "actModeApiProvider": "openai",
                "openAiBaseUrl": 123
            }))),
            Err(())
        );
        assert_eq!(
            cline_has_yur(Some(&json!({
                "actModeApiProvider": "openai",
                "openAiBaseUrl": null
            }))),
            Ok(false)
        );
    }

    #[test]
    fn angka_format_serde_beda_js_fallback() {
        let home = std::env::temp_dir().join(format!("yur-num-test-{}", std::process::id()));
        let dir = home.join(".cline").join("data");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("globalState.json");
        for raw in ["1.0", "1e20", "0.000001"] {
            std::fs::write(
                &file,
                format!(r#"{{"actModeApiProvider":"anthropic","openAiModelId":{raw}}}"#),
            )
            .unwrap();
            assert_eq!(cline_settings_response(&home, false), None, "raw={raw}");
        }
        std::fs::write(
            &file,
            r#"{"actModeApiProvider":"openai","openAiBaseUrl":"http://localhost:1","openAiModelId":1e21}"#,
        )
        .unwrap();
        let v = cline_settings_response(&home, false).unwrap();
        assert_eq!(v["settings"]["openAiModelId"], json!(1e21));
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn nested_object_order_dan_angka_aman() {
        let home = std::env::temp_dir().join(format!("yur-order-test-{}", std::process::id()));
        let dir = home.join(".cline").join("data");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("globalState.json");
        std::fs::write(
            &file,
            r#"{"actModeApiProvider":"openai","openAiBaseUrl":"http://localhost:1","openAiModelId":{"b":1,"2":2,"a":3},"planModeApiProvider":7}"#,
        )
        .unwrap();
        let v = cline_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v["settings"]["openAiModelId"]).unwrap(),
            r#"{"2":2,"b":1,"a":3}"#
        );
        assert_eq!(v["settings"]["planModeApiProvider"], json!(7));
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn cline_settings_omit_undefined_tapi_null_ikut() {
        let home = std::env::temp_dir().join(format!("yur-cline-test-{}", std::process::id()));
        let dir = home.join(".cline").join("data");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("globalState.json");
        std::fs::write(
            &file,
            r#"{"actModeApiProvider":"openai","planModeApiProvider":null,"openAiBaseUrl":"http://localhost:1","other":1}"#,
        )
        .unwrap();
        let v = cline_settings_response(&home, false).unwrap();
        let settings = v["settings"].as_object().unwrap();
        assert_eq!(
            settings.keys().map(String::as_str).collect::<Vec<_>>(),
            ["actModeApiProvider", "planModeApiProvider", "openAiBaseUrl"]
        );
        assert_eq!(settings["planModeApiProvider"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(true));
        std::fs::remove_dir_all(&home).ok();
    }
}
