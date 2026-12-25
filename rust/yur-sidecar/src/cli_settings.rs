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
//! Batch API #37: GET /api/cli-tools/droid-settings dan
//! GET /api/cli-tools/opencode-settings read-only
//! (docs/rust-parity-ledger.md). Cermin route GET masing-masing +
//! helper `checkInstalled` / `readSettings` / `readConfig` /
//! `hasYurRouterConfig`:
//! - Droid: `~/.factory/settings.json` (JSONC trailing comma),
//!   respons `{ installed, settings, hasYurRouter, settingsPath }`
//!   atau `{ installed:false, settings:null, message }`.
//!   `hasYurRouter` = `customModels.some(m => m.id?.startsWith(
//!   "custom:YurRouter"))`.
//! - OpenCode: `~/.config/opencode/opencode.json` (JSONC trailing
//!   comma), respons `{ installed, config, hasYurRouter, configPath,
//!   opencode: { models, activeModel, baseURL } }` atau
//!   `{ installed:false, config:null, message }`.
//!   `opencode.models` = `Object.keys(provider.yurrouter.models ||
//!   {})`, `activeModel` = `config.model` tanpa prefix `yurrouter/`
//!   bila berprefix, `baseURL` = `provider.yurrouter.options.baseURL
//!   || null`.
//!
//! Batch API #38: GET /api/cli-tools/copilot-settings read-only
//! (docs/rust-parity-ledger.md). Cermin route GET
//! `src/app/api/cli-tools/copilot-settings/route.js`:
//! - Path per OS: `~/.config/Code/User/chatLanguageModels.json`
//!   (POSIX non-darwin), `~/Library/Application Support/Code/User/
//!   chatLanguageModels.json` (darwin); Windows -> fallback lewat
//!   `home_from_env()`.
//! - Baca JSONC trailing comma (`read_jsonc`), gagal/hilang =
//!   `null`. Selalu `installed:true`.
//! - `hasYurRouter` = config array dan `entry.name === "YurRouter"`;
//!   elemen array `null` sebelum entri cocok membuat JS melempar
//!   TypeError -> fallback Node.
//! - `currentModel` / `currentUrl` = `entry?.models?.[0]?.id|url ||
//!   null` (truthy; falsy -> null).
//!
//! Batch API #39: GET /api/cli-tools/omp-settings dan
//! GET /api/cli-tools/smelt-settings read-only
//! (docs/rust-cli-tools-omp-smelt-spec.md). Cermin route GET
//! masing-masing:
//! - OMP: `~/.omp/agent/models.yml` teks mentah; terpasang bila
//!   `which omp` atau `agent.db`/`models.yml` ada. `hasYurRouter`
//!   = isi mengandung `yurrouter:` atau `localhost:20129`.
//!   Respons terpasang `{ installed, hasYurRouter, configPath }`
//!   atau `{ installed:false, config:null, message }`.
//! - Smelt: `~/.smelt/config.json` JSON polos (bukan JSONC);
//!   terpasang bila `which smelt` atau file ada. `hasYurRouter` =
//!   `_managedBy === "yurrouter"` atau `baseUrl` string non-kosong
//!   mengandung `20129`. Respons `{ installed, config,
//!   hasYurRouter, configPath }` atau `{ installed:false,
//!   config:null, message }`.
//!
//! Mutasi POST/DELETE tetap Node. Apa pun di luar subset pasti
//! (file >1 MiB, non-UTF8, direktori, angka yang representasi
//! serde-nya beda dari JSON.stringify JS, baseUrl/baseURL truthy
//! non-string pada kilo, config.model truthy non-string pada
//! opencode, elemen null pada array copilot, nilai yang membuat
//! helper hasYurRouter JS melempar TypeError) -> None = fallback
//! Node utuh.

use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

use crate::api::{js_ordered, js_truthy, json_index_key};
use crate::claude_settings::{cli_found, read_json_plain, read_jsonc};
use crate::cli_profiles::{home_from_env, read_text_capped_raw, ReadText};

const KILO_NOT_INSTALLED: &str = "Kilo Code CLI is not installed";
const CLINE_NOT_INSTALLED: &str = "Cline CLI is not installed";
const DROID_NOT_INSTALLED: &str = "Factory Droid CLI is not installed";
const OPENCODE_NOT_INSTALLED: &str = "OpenCode CLI is not installed";
const OMP_NOT_INSTALLED: &str = "Oh My Pi is not installed";
const SMELT_NOT_INSTALLED: &str = "Smelt CLI is not installed";

fn path_exists(path: &Path) -> bool {
    std::fs::metadata(path).is_ok()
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
                match json_index_key(k) {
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
    kilo_settings_response(&home, cli_found("kilo"))
}

pub fn cline_route_response() -> Option<Value> {
    let home = home_from_env()?;
    cline_settings_response(&home, cli_found("cline"))
}

/// `hasYurRouterConfig(settings)` route droid-settings. Err(()) =
/// `customModels` truthy non-array atau elemen/id yang membuat
/// `.some(m => m.id?.startsWith(...))` JS melempar TypeError.
fn droid_has_yur(settings: Option<&Value>) -> Result<bool, ()> {
    let Some(settings) = settings else {
        return Ok(false);
    };
    let Value::Object(map) = settings else {
        return Ok(false);
    };
    let Some(custom_models) = map.get("customModels") else {
        return Ok(false);
    };
    if !js_truthy(Some(custom_models)) {
        return Ok(false);
    }
    let Value::Array(items) = custom_models else {
        return Err(());
    };
    for item in items {
        match item {
            // `m.id` pada null/undefined melempar TypeError.
            Value::Null => return Err(()),
            Value::Object(entry) => {
                match entry.get("id") {
                    None | Some(Value::Null) => {}
                    Some(Value::String(id)) => {
                        if id.starts_with("custom:YurRouter") {
                            return Ok(true);
                        }
                    }
                    // id non-null non-string: `.startsWith` bukan
                    // fungsi (atau id primitif non-string) -> TypeError.
                    Some(_) => return Err(()),
                }
            }
            // Primitif lain: `m.id` undefined -> optional chain false.
            _ => {}
        }
    }
    Ok(false)
}

/// `config?.provider?.["yurrouter"]` persis untuk nilai JSON.
fn opencode_provider(config: Option<&Value>) -> Option<&Value> {
    let Value::Object(map) = config? else {
        return None;
    };
    let Some(Value::Object(provider)) = map.get("provider") else {
        return None;
    };
    provider.get("yurrouter")
}

/// GET /api/cli-tools/droid-settings dengan `installed` hasil which/fs.
pub fn droid_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let settings_path = home.join(".factory").join("settings.json");
    let installed = which_ok || path_exists(&settings_path);
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(DROID_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let settings = read_jsonc(&settings_path)?;
    let has_yur = droid_has_yur(settings.as_ref()).ok()?;
    let settings_path = settings_path.to_str()?;
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert(
        "settings".into(),
        match &settings {
            Some(v) => js_ordered(v),
            None => Value::Null,
        },
    );
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("settingsPath".into(), json!(settings_path));
    Some(Value::Object(out))
}

/// GET /api/cli-tools/opencode-settings dengan `installed` hasil which/fs.
pub fn opencode_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let config_path = home.join(".config").join("opencode").join("opencode.json");
    let installed = which_ok || path_exists(&config_path);
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(OPENCODE_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let config = read_jsonc(&config_path)?;
    let has_yur = match &config {
        Some(Value::Object(map)) => match map.get("provider") {
            Some(provider) if js_truthy(Some(provider)) => {
                matches!(provider.get("yurrouter"), Some(v) if js_truthy(Some(v)))
            }
            _ => false,
        },
        _ => false,
    };
    let provider_config = opencode_provider(config.as_ref());
    let model_map = provider_config
        .and_then(|p| p.as_object())
        .and_then(|p| p.get("models"))
        .filter(|v| js_truthy(Some(v)));
    let models = match model_map {
        Some(v) => object_keys(v),
        None => Vec::new(),
    };
    // `config?.model?.startsWith("yurrouter/")`: non-null non-string
    // membuat JS melempar TypeError -> fallback.
    let active_model = match &config {
        Some(Value::Object(map)) => match map.get("model") {
            None | Some(Value::Null) => Value::Null,
            Some(Value::String(s)) => {
                if let Some(rest) = s.strip_prefix("yurrouter/") {
                    json!(rest)
                } else {
                    Value::Null
                }
            }
            Some(_) => return None,
        },
        _ => Value::Null,
    };
    let base_url = provider_config
        .and_then(|p| p.as_object())
        .and_then(|p| p.get("options"))
        .and_then(|o| o.as_object())
        .and_then(|o| o.get("baseURL"))
        .filter(|v| js_truthy(Some(v)));
    let base_url = match base_url {
        Some(v) => js_ordered(v),
        None => Value::Null,
    };
    let config_path = config_path.to_str()?;
    let mut opencode = Map::new();
    opencode.insert("models".into(), json!(models));
    opencode.insert("activeModel".into(), active_model);
    opencode.insert("baseURL".into(), base_url);
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert(
        "config".into(),
        match &config {
            Some(v) => js_ordered(v),
            None => Value::Null,
        },
    );
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path));
    out.insert("opencode".into(), Value::Object(opencode));
    Some(Value::Object(out))
}

pub fn droid_route_response() -> Option<Value> {
    let home = home_from_env()?;
    droid_settings_response(&home, cli_found("droid"))
}

pub fn opencode_route_response() -> Option<Value> {
    let home = home_from_env()?;
    opencode_settings_response(&home, cli_found("opencode"))
}

/// `getConfigPath()` route copilot-settings per platform.
/// Windows tidak pernah sampai sini (home_from_env -> None).
pub fn copilot_config_path(home: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        home.join("Library")
            .join("Application Support")
            .join("Code")
            .join("User")
            .join("chatLanguageModels.json")
    } else {
        home.join(".config")
            .join("Code")
            .join("User")
            .join("chatLanguageModels.json")
    }
}

/// `getYurRouterEntry` + `hasYurRouterConfig` route copilot:
/// scan kiri-ke-kanan sampai entri pertama `name === "YurRouter"`.
/// Err(()) = elemen array `null` membuat `.name` JS melempar
/// TypeError (respons 500 route JS -> fallback Node).
fn copilot_yur_entry(config: Option<&Value>) -> Result<Option<&Value>, ()> {
    let Some(Value::Array(items)) = config else {
        return Ok(None);
    };
    for item in items {
        match item {
            // `entry.name` pada null/undefined melempar TypeError.
            Value::Null => return Err(()),
            Value::Object(map) => {
                if matches!(map.get("name"), Some(Value::String(s)) if s == "YurRouter") {
                    return Ok(Some(item));
                }
            }
            _ => {}
        }
    }
    Ok(None)
}

/// `entry?.models?.[0]?.id|url`: hanya elemen object yang punya
/// properti id/url; truthy dipakai, falsy -> null.
fn copilot_first_model(entry: Option<&Value>) -> Option<&Map<String, Value>> {
    let Value::Object(map) = entry? else {
        return None;
    };
    let first = match map.get("models")? {
        Value::Array(items) => items.first()?,
        Value::Object(models) => models.get("0")?,
        _ => return None,
    };
    first.as_object()
}

/// GET /api/cli-tools/copilot-settings dengan `readConfig` JSONC
/// (strip trailing comma lalu JSON.parse; gagal/hilang -> null).
pub fn copilot_settings_response(home: &Path) -> Option<Value> {
    let config_path = copilot_config_path(home);
    let config = read_jsonc(&config_path)?;
    let entry = copilot_yur_entry(config.as_ref()).ok()?;
    let has_yur = entry.is_some();
    let first = copilot_first_model(entry);
    let current_model = first
        .and_then(|m| m.get("id"))
        .filter(|v| js_truthy(Some(v)))
        .map(js_ordered)
        .unwrap_or(Value::Null);
    let current_url = first
        .and_then(|m| m.get("url"))
        .filter(|v| js_truthy(Some(v)))
        .map(js_ordered)
        .unwrap_or(Value::Null);
    let config_path = config_path.to_str()?;
    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert(
        "config".into(),
        match &config {
            Some(v) => js_ordered(v),
            None => Value::Null,
        },
    );
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path));
    out.insert("currentModel".into(), current_model);
    out.insert("currentUrl".into(), current_url);
    Some(Value::Object(out))
}

pub fn copilot_route_response() -> Option<Value> {
    let home = home_from_env()?;
    copilot_settings_response(&home)
}

/// `getOmpDir()` route omp-settings: `~/.omp/agent`.
pub fn omp_agent_dir(home: &Path) -> PathBuf {
    home.join(".omp").join("agent")
}

/// GET /api/cli-tools/omp-settings dengan `checkOmpInstalled`
/// (which, agent.db, models.yml) + `hasYurRouterInYml` dari isi
/// mentah models.yml.
pub fn omp_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let dir = omp_agent_dir(home);
    let db_path = dir.join("agent.db");
    let yml_path = dir.join("models.yml");
    let installed = which_ok || path_exists(&db_path) || path_exists(&yml_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(OMP_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    // readModelsYml: fs.readFile; error apa pun -> "". Hanya
    // ENOENT yang dipetakan langsung; kasus lain (cap/UTF-8/
    // direktori/error baca) -> fallback Node utuh.
    let content = match read_text_capped_raw(&yml_path) {
        ReadText::Text(text) => text,
        ReadText::Missing => String::new(),
        ReadText::Fallback => return None,
    };
    let has_yur = content.contains("yurrouter:") || content.contains("localhost:20129");
    let yml_path = yml_path.to_str()?;
    out.insert("installed".into(), json!(true));
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(yml_path));
    Some(Value::Object(out))
}

/// `getSmeltConfigPath()` route smelt-settings:
/// `~/.smelt/config.json`.
pub fn smelt_config_path(home: &Path) -> PathBuf {
    home.join(".smelt").join("config.json")
}

/// `hasYurRouterConfig(settings)` route smelt: hanya object yang
/// bisa true; `_managedBy === "yurrouter"` atau `baseUrl` string
/// non-kosong mengandung `"20129"`.
pub fn smelt_has_yur(config: Option<&Value>) -> bool {
    let Some(Value::Object(map)) = config else {
        return false;
    };
    if matches!(map.get("_managedBy"), Some(Value::String(s)) if s == "yurrouter") {
        return true;
    }
    matches!(
        map.get("baseUrl"),
        Some(Value::String(s)) if !s.is_empty() && s.contains("20129")
    )
}

/// GET /api/cli-tools/smelt-settings dengan `checkSmeltInstalled`
/// (which atau configPath ada) + `readConfig` JSON polos
/// (JSON.parse; gagal/hilang -> null).
pub fn smelt_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let config_path = smelt_config_path(home);
    let installed = which_ok || path_exists(&config_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(SMELT_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let config = read_json_plain(&config_path)?;
    let has_yur = smelt_has_yur(config.as_ref());
    let config_path = config_path.to_str()?;
    out.insert("installed".into(), json!(true));
    out.insert(
        "config".into(),
        match &config {
            Some(v) => js_ordered(v),
            None => Value::Null,
        },
    );
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path));
    Some(Value::Object(out))
}

pub fn omp_route_response() -> Option<Value> {
    let home = home_from_env()?;
    omp_settings_response(&home, cli_found("omp"))
}

pub fn smelt_route_response() -> Option<Value> {
    let home = home_from_env()?;
    smelt_settings_response(&home, cli_found("smelt"))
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
    fn droid_has_yur_varian_dan_type_error() {
        assert_eq!(droid_has_yur(None), Ok(false));
        assert_eq!(droid_has_yur(Some(&json!(null))), Ok(false));
        assert_eq!(droid_has_yur(Some(&json!("abc"))), Ok(false));
        assert_eq!(droid_has_yur(Some(&json!({}))), Ok(false));
        assert_eq!(
            droid_has_yur(Some(&json!({"customModels": null}))),
            Ok(false)
        );
        assert_eq!(droid_has_yur(Some(&json!({"customModels": []}))), Ok(false));
        assert_eq!(
            droid_has_yur(Some(
                &json!({"customModels": [{"id": "custom:YurRouter-0"}]})
            )),
            Ok(true)
        );
        assert_eq!(
            droid_has_yur(Some(&json!({"customModels": [{"id": "lain"}]}))),
            Ok(false)
        );
        // id string kosong punya .startsWith -> false, bukan error.
        assert_eq!(
            droid_has_yur(Some(&json!({"customModels": [{"id": ""}]}))),
            Ok(false)
        );
        // Elemen null / id non-string / customModels non-array: JS melempar.
        assert_eq!(
            droid_has_yur(Some(&json!({"customModels": [null]}))),
            Err(())
        );
        assert_eq!(
            droid_has_yur(Some(&json!({"customModels": [{"id": 5}]}))),
            Err(())
        );
        assert_eq!(
            droid_has_yur(Some(&json!({"customModels": [{"id": false}]}))),
            Err(())
        );
        assert_eq!(droid_has_yur(Some(&json!({"customModels": "x"}))), Err(()));
    }

    #[test]
    fn opencode_derived_fields_dan_fallback() {
        let home = std::env::temp_dir().join(format!("yur-oc-test-{}", std::process::id()));
        let dir = home.join(".config").join("opencode");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("opencode.json");
        std::fs::write(
            &file,
            r#"{"provider":{"yurrouter":{"models":{"10":1,"2":2,"b":3},"options":{"baseURL":"http://localhost:20129/v1"}}},"model":"yurrouter/m1","nested":{"b":1,"2":2,"a":3},}"#,
        )
        .unwrap();
        let v = opencode_settings_response(&home, true).unwrap();
        assert_eq!(v["opencode"]["models"], json!(["2", "10", "b"]));
        assert_eq!(v["opencode"]["activeModel"], json!("m1"));
        assert_eq!(v["opencode"]["baseURL"], json!("http://localhost:20129/v1"));
        assert_eq!(
            serde_json::to_string(&v["config"]["nested"]).unwrap(),
            r#"{"2":2,"b":1,"a":3}"#
        );
        assert_eq!(v["hasYurRouter"], json!(true));

        // models string -> Object.keys per code unit UTF-16.
        std::fs::write(
            &file,
            r#"{"provider":{"yurrouter":{"models":"a😀","options":{"baseURL":0}}}}"#,
        )
        .unwrap();
        let v = opencode_settings_response(&home, true).unwrap();
        assert_eq!(v["opencode"]["models"], json!(["0", "1", "2"]));
        assert_eq!(v["opencode"]["activeModel"], Value::Null);
        assert_eq!(v["opencode"]["baseURL"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(true));

        // provider non-objek -> default, bukan error.
        std::fs::write(&file, r#"{"provider":"x"}"#).unwrap();
        let v = opencode_settings_response(&home, true).unwrap();
        assert_eq!(v["opencode"]["models"], json!([]));
        assert_eq!(v["hasYurRouter"], json!(false));

        // model non-string truthy -> JS TypeError -> fallback.
        std::fs::write(&file, r#"{"model":42}"#).unwrap();
        assert_eq!(opencode_settings_response(&home, true), None);
        // angka serde beda JS -> fallback.
        std::fs::write(&file, r#"{"x":1e20}"#).unwrap();
        assert_eq!(opencode_settings_response(&home, true), None);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn droid_settings_output_dan_fallback() {
        let home = std::env::temp_dir().join(format!("yur-droid-test-{}", std::process::id()));
        let dir = home.join(".factory");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        std::fs::write(
            &file,
            r#"{"customModels":[{"id":"custom:YurRouter-0","nested":{"b":1,"2":2,"a":3}}],"theme":"dark",}"#,
        )
        .unwrap();
        let v = droid_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(
            serde_json::to_string(&v["settings"]["customModels"][0]["nested"]).unwrap(),
            r#"{"2":2,"b":1,"a":3}"#
        );
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn copilot_yur_entry_varian_dan_type_error() {
        assert_eq!(copilot_yur_entry(None), Ok(None));
        assert_eq!(copilot_yur_entry(Some(&json!(null))), Ok(None));
        assert_eq!(copilot_yur_entry(Some(&json!({}))), Ok(None));
        assert_eq!(copilot_yur_entry(Some(&json!([]))), Ok(None));
        assert_eq!(
            copilot_yur_entry(Some(&json!([{"name": "Other"}]))),
            Ok(None)
        );
        assert_eq!(
            copilot_yur_entry(Some(&json!([
                null,
                {"name": "YurRouter"}
            ]))),
            Err(())
        );
        // find/some short-circuit pada entri cocok sebelum elemen null.
        assert_eq!(
            copilot_yur_entry(Some(&json!([
                {"name": "YurRouter"},
                null
            ]))),
            Ok(Some(&json!({"name": "YurRouter"})))
        );
        assert_eq!(
            copilot_yur_entry(Some(&json!([
                "x",
                1,
                false,
                {"name": "YurRouter"}
            ]))),
            Ok(Some(&json!({"name": "YurRouter"})))
        );
    }

    #[test]
    fn copilot_settings_output_dan_fallback() {
        let home = std::env::temp_dir().join(format!("yur-copilot-test-{}", std::process::id()));
        let file = copilot_config_path(&home);
        let dir = file.parent().unwrap();

        // File hilang: config null, installed selalu true.
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"config":null,"hasYurRouter":false,"configPath":"{}","currentModel":null,"currentUrl":null}}"#,
                file.to_str().unwrap()
            )
        );

        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            &file,
            r#"[{"name":"Other","models":[{"id":"x","url":"u"}]},{"name":"YurRouter","models":[{"id":"m1","url":"http://localhost:20129/chat/completions","nested":{"b":1,"2":2,"a":3}}],"10":"x","2":"y"},]"#,
        )
        .unwrap();
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(v["currentModel"], json!("m1"));
        assert_eq!(
            v["currentUrl"],
            json!("http://localhost:20129/chat/completions")
        );
        assert_eq!(
            serde_json::to_string(&v["config"][1]).unwrap(),
            r#"{"2":"y","10":"x","name":"YurRouter","models":[{"id":"m1","url":"http://localhost:20129/chat/completions","nested":{"2":2,"b":1,"a":3}}]}"#
        );

        // models array elemen non-object / id falsy -> null.
        std::fs::write(
            &file,
            r#"[{"name":"YurRouter","models":[{"id":"","url":false}]}]"#,
        )
        .unwrap();
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(v["currentModel"], Value::Null);
        assert_eq!(v["currentUrl"], Value::Null);
        std::fs::write(&file, r#"[{"name":"YurRouter","models":["x",1]}]"#).unwrap();
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(v["currentModel"], Value::Null);
        assert_eq!(v["currentUrl"], Value::Null);

        // models object dengan kunci "0".
        std::fs::write(
            &file,
            r#"[{"name":"YurRouter","models":{"0":{"id":"m0","url":"u0"}}}]"#,
        )
        .unwrap();
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(v["currentModel"], json!("m0"));
        assert_eq!(v["currentUrl"], json!("u0"));

        // config bukan array -> hasYurRouter false, current null.
        std::fs::write(&file, r#"{"name":"YurRouter"}"#).unwrap();
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(v["hasYurRouter"], json!(false));
        assert_eq!(v["currentModel"], Value::Null);

        // elemen null sebelum entri cocok -> JS TypeError -> fallback.
        std::fs::write(&file, r#"[null,{"name":"YurRouter"}]"#).unwrap();
        assert_eq!(copilot_settings_response(&home), None);

        // JSON rusak -> config null (bukan fallback).
        std::fs::write(&file, "{rusak").unwrap();
        let v = copilot_settings_response(&home).unwrap();
        assert_eq!(v["config"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(false));

        // angka format serde beda JS -> fallback.
        std::fs::write(&file, r#"[{"name":"YurRouter","x":1.0}]"#).unwrap();
        assert_eq!(copilot_settings_response(&home), None);

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn omp_settings_output_dan_fallback() {
        let home = std::env::temp_dir().join(format!("yur-omp-test-{}", std::process::id()));
        let dir = omp_agent_dir(&home);
        let yml = dir.join("models.yml");

        // Tidak terpasang: which false, agent.db/models.yml tidak ada.
        let v = omp_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"config":null,"message":"Oh My Pi is not installed"}"#
        );

        // which true tanpa file: terpasang, hasYurRouter false.
        let v = omp_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"hasYurRouter":false,"configPath":"{}"}}"#,
                yml.to_str().unwrap()
            )
        );

        // agent.db ada -> terpasang.
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("agent.db"), b"").unwrap();
        let v = omp_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        std::fs::remove_file(dir.join("agent.db")).unwrap();

        // models.yml ada -> terpasang; substring match persis.
        std::fs::write(&yml, b"providers:\n  yurrouter:\n    baseUrl: http://x\n").unwrap();
        let v = omp_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(v["configPath"], json!(yml.to_str().unwrap()));

        std::fs::write(
            &yml,
            b"providers:\n  local:\n    url: http://localhost:20129/v1\n",
        )
        .unwrap();
        assert_eq!(
            omp_settings_response(&home, false).unwrap()["hasYurRouter"],
            json!(true)
        );
        // Case-sensitive dan tidak cocok substring lain.
        std::fs::write(
            &yml,
            b"providers:\n  YurRouter:\n    url: http://localhost:2012\n",
        )
        .unwrap();
        assert_eq!(
            omp_settings_response(&home, false).unwrap()["hasYurRouter"],
            json!(false)
        );
        std::fs::write(&yml, b"").unwrap();
        assert_eq!(
            omp_settings_response(&home, false).unwrap()["hasYurRouter"],
            json!(false)
        );

        // Non-UTF8 -> fallback.
        std::fs::write(&yml, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(omp_settings_response(&home, false), None);

        // Direktori di path models.yml -> fallback.
        std::fs::remove_file(&yml).unwrap();
        std::fs::create_dir_all(&yml).unwrap();
        assert_eq!(omp_settings_response(&home, false), None);

        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn smelt_has_yur_varian() {
        assert!(!smelt_has_yur(None));
        assert!(!smelt_has_yur(Some(&json!(null))));
        assert!(!smelt_has_yur(Some(&json!([]))));
        assert!(!smelt_has_yur(Some(&json!("abc"))));
        assert!(!smelt_has_yur(Some(&json!(true))));
        assert!(!smelt_has_yur(Some(&json!({}))));
        assert!(smelt_has_yur(Some(&json!({ "_managedBy": "yurrouter" }))));
        assert!(!smelt_has_yur(Some(&json!({ "_managedBy": "YurRouter" }))));
        assert!(smelt_has_yur(Some(
            &json!({ "_managedBy": "yurrouter", "baseUrl": 1 })
        )));
        assert!(!smelt_has_yur(Some(&json!({ "baseUrl": 20129 }))));
        assert!(!smelt_has_yur(Some(&json!({ "baseUrl": "" }))));
        assert!(!smelt_has_yur(Some(
            &json!({ "baseUrl": "http://localhost:20128/v1" })
        )));
        assert!(smelt_has_yur(Some(
            &json!({ "baseUrl": "http://localhost:20129/v1" })
        )));
        assert!(smelt_has_yur(Some(&json!({ "baseUrl": "x20129y" }))));
    }

    #[test]
    fn smelt_settings_output_dan_fallback() {
        let home = std::env::temp_dir().join(format!("yur-smelt-test-{}", std::process::id()));
        let file = smelt_config_path(&home);
        let dir = file.parent().unwrap();

        // Tidak terpasang.
        let v = smelt_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"config":null,"message":"Smelt CLI is not installed"}"#
        );

        // which true, file hilang -> config null, installed true.
        let v = smelt_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"config":null,"hasYurRouter":false,"configPath":"{}"}}"#,
                file.to_str().unwrap()
            )
        );

        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(
            &file,
            r#"{"10":"x","2":"y","_managedBy":"yurrouter","nested":{"b":1,"2":2,"a":3}}"#,
        )
        .unwrap();
        let v = smelt_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"config":{{"2":"y","10":"x","_managedBy":"yurrouter","nested":{{"2":2,"b":1,"a":3}}}},"hasYurRouter":true,"configPath":"{}"}}"#,
                file.to_str().unwrap()
            )
        );

        // baseUrl string mengandung 20129.
        std::fs::write(&file, r#"{"baseUrl":"http://localhost:20129/v1"}"#).unwrap();
        assert_eq!(
            smelt_settings_response(&home, false).unwrap()["hasYurRouter"],
            json!(true)
        );

        // Trailing comma: JSON.parse gagal -> config null (TIDAK
        // di-strip seperti route JSONC).
        std::fs::write(&file, r#"{"_managedBy":"yurrouter",}"#).unwrap();
        let v = smelt_settings_response(&home, false).unwrap();
        assert_eq!(v["config"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(false));

        // Non-objek valid: config dipertahankan, hasYurRouter false.
        for (body, expected_has) in [
            ("[1,2]", false),
            (r#""abc""#, false),
            ("5", false),
            ("true", false),
            ("null", false),
        ] {
            std::fs::write(&file, body).unwrap();
            let v = smelt_settings_response(&home, false).unwrap();
            assert_eq!(v["hasYurRouter"], json!(expected_has));
        }

        // Angka format serde beda JS -> fallback.
        std::fs::write(&file, r#"{"x":1.0}"#).unwrap();
        assert_eq!(smelt_settings_response(&home, false), None);
        // Integer tak aman -> fallback.
        std::fs::write(&file, r#"{"x":9007199254740992}"#).unwrap();
        assert_eq!(smelt_settings_response(&home, false), None);
        // Non-UTF8 -> fallback.
        std::fs::write(&file, [0xff, 0xfe]).unwrap();
        assert_eq!(smelt_settings_response(&home, false), None);
        // Direktori di path config -> fallback.
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir_all(&file).unwrap();
        assert_eq!(smelt_settings_response(&home, false), None);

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
