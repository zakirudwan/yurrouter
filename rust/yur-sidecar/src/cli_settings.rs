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
//! Batch API #40: GET /api/cli-tools/crush-settings dan
//! GET /api/cli-tools/pi-settings read-only
//! (docs/rust-cli-tools-crush-pi-spec.md). Cermin route GET
//! masing-masing:
//! - Crush: `($XDG_CONFIG_HOME || ~/.config)/crush/crush.json`
//!   JSON polos; terpasang bila `which crush` atau file ada.
//!   `hasYurRouter` = `providers.yurrouter.base_url` truthy atau salah
//!   satu `Object.values(providers)` punya `base_url` string mengandung
//!   `"20129"`. Respons `{ installed, config, hasYurRouter,
//!   configPath }` atau `{ installed:false, config:null, message }`.
//! - Pi: `~/.pi/agent/models.json` (fallback `~/.pi/models.json`)
//!   JSON polos; terpasang bila `which pi` atau salah satu file ada;
//!   `configPath` memilih agent bila ada, lalu root, lalu agent.
//!   `hasYurRouter` sama dengan Crush memakai `baseUrl`. Respons
//!   `{ installed, config, hasYurRouter, configPath }` atau
//!   `{ installed:false, config:null, message }`.
//!
//! Batch API #41: GET /api/cli-tools/devin-settings dan
//! GET /api/cli-tools/openclaw-settings read-only
//! (docs/rust-cli-tools-devin-openclaw-spec.md). Cermin route GET
//! masing-masing:
//! - Devin: deteksi `which devin` atau kandidat path
//!   installer POSIX, lalu `devin --version` (baris pertama trim
//!   atau null). Tanpa file config.
//! - OpenClaw: `~/.openclaw/openclaw.json` JSONC; terpasang bila
//!   `which openclaw` atau file ada. `hasYurRouter` =
//!   `settings.models.providers.yurrouter` truthy. `agents` dari
//!   `settings.agents.list` diperkaya `model` (normalisasi
//!   `{primary}`) dan `currentModel` dari `models.json` per-agent.
//!
//! Batch API #42: GET /api/cli-tools/codex-settings dan
//! GET /api/cli-tools/deepseek-tui-settings read-only
//! (docs/rust-cli-tools-codex-deepseek-spec.md). Cermin route GET
//! masing-masing:
//! - Codex: `~/.codex/config.toml`; terpasang bila `which codex`
//!   atau file ada. GET hanya membaca isi mentah sebagai string
//!   (tanpa parse TOML); `hasYurRouter` = substring
//!   `model_provider = "yurrouter"` atau
//!   `[model_providers.yurrouter]`. Respons `{ installed, config,
//!   hasYurRouter, configPath }` atau `{ installed:false,
//!   config:null, message }`.
//! - DeepSeek TUI: `~/.deepseek/config.toml`; terpasang bila
//!   `which deepseek` atau file ada. Parser TOML line-based JS
//!   (`[section]`, `key = "value"`, `key = value`);
//!   `hasYurRouter` = `provider === "openai"` dan
//!   `providers.openai.base_url` cocok `/localhost|127\.0\.0\.1|0\.0\.0\.0/`.
//!   Respons `{ installed, settings, hasYurRouter, configPath }`
//!   atau `{ installed:false, settings:null, message }`.
//!
//! Batch API #43: GET /api/cli-tools/grok-build-settings read-only
//! (docs/rust-cli-tools-grok-build-spec.md). Cermin route GET
//! `src/app/api/cli-tools/grok-build-settings/route.js` +
//! `src/lib/grokBuildConfig.js` (`parseGrokBuildConfig`):
//! - `~/.grok/config.toml`; terpasang bila `which grok` atau
//!   `~/.grok/bin/grok` atau `~/.grok/config.toml` ada. ENOENT ->
//!   teks `""`; error baca lain -> 500 JS (fallback Node).
//! - Parser regex JS: `sectionRegExp` `^\[section\][ \t]*\r?\n
//!   ((?:(?!\[)[^\r\n]*\r?\n?)*)` flag m, field
//!   `^[ \t]*key[ \t]*=[ \t]*"([^"]*)"` flag m, number
//!   `^[ \t]*context_window[ \t]*=[ \t]*([0-9]+(?:\.[0-9]+)?)`
//!   flag m. Section/field pertama yang cocok menang.
//! - Settings: `{ model, default, subagentModels, subagentMappings }`
//!   dengan model `{ model, base_url, name, api_key, api_backend,
//!   context_window, raw }` atau null. `hasYurRouter` =
//!   Boolean(settings?.model?.base_url).
//! - Lone CR / U+2028 / U+2029, >1 MiB, non-UTF8, direktori, error
//!   baca selain ENOENT, atau angka context_window yang format
//!   JSON.stringify-nya tidak tercermin serde -> None = fallback
//!   Node utuh.
//!
//! Mutasi POST/DELETE tetap Node. Apa pun di luar subset pasti
//! (file >1 MiB, non-UTF8, direktori, angka yang representasi
//! serde-nya beda dari JSON.stringify JS, baseUrl/baseURL truthy
//! non-string pada kilo, config.model truthy non-string pada
//! opencode, elemen null pada array copilot, nilai yang membuat
//! helper hasYurRouter JS melempar TypeError) -> None = fallback
//! Node utuh.

use serde_json::{json, Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use crate::api::{js_ordered, js_truthy, json_index_key};
use crate::claude_settings::{cli_found, read_json_plain, read_jsonc};
use crate::cli_profiles::{home_from_env, js_ws, read_text_capped_raw, text_shape_ok, ReadText};
use crate::routing_config::json_js_stringify_safe;

const KILO_NOT_INSTALLED: &str = "Kilo Code CLI is not installed";
const CLINE_NOT_INSTALLED: &str = "Cline CLI is not installed";
const DROID_NOT_INSTALLED: &str = "Factory Droid CLI is not installed";
const OPENCODE_NOT_INSTALLED: &str = "OpenCode CLI is not installed";
const OMP_NOT_INSTALLED: &str = "Oh My Pi is not installed";
const SMELT_NOT_INSTALLED: &str = "Smelt CLI is not installed";
const CRUSH_NOT_INSTALLED: &str = "Crush CLI is not installed";
const PI_NOT_INSTALLED: &str = "Pi CLI is not installed";
const DEVIN_NOT_INSTALLED: &str =
    "Devin CLI is not installed. Install it from https://cli.devin.ai and run `devin auth login`.";
const DEVIN_INSTALLED: &str = "Devin CLI detected. Make sure `devin auth login` has been run.";
const OPENCLAW_NOT_INSTALLED: &str = "Open Claw CLI is not installed";
const CODEX_NOT_INSTALLED: &str = "Codex CLI is not installed";
const DEEPSEEK_NOT_INSTALLED: &str = "DeepSeek TUI is not installed";
const GROK_BUILD_NOT_INSTALLED: &str = "Grok Build is not installed";
const GROK_SUBAGENT_TYPES: [&str; 3] = ["general-purpose", "explore", "plan"];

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

/// `getCrushConfigPath()`: `(XDG_CONFIG_HOME || ~/.config)/crush/crush.json`.
/// Nilai XDG kosong/tidak ada memakai `~/.config` (operator `||` JS).
pub fn crush_config_path(home: &Path, xdg_config_home: Option<&str>) -> PathBuf {
    let config_dir = match xdg_config_home {
        Some(v) if !v.is_empty() => PathBuf::from(v),
        _ => home.join(".config"),
    };
    config_dir.join("crush").join("crush.json")
}

/// Path absolut ternormalisasi (bentuk yang `path.join` Node hasilkan
/// tanpa mengubah string). Relatif/./../slash ganda -> fallback Node
/// karena representasi string configPath bisa berbeda.
fn valid_config_dir(dir: &str) -> bool {
    dir.starts_with('/')
        && (dir.len() == 1 || !dir.ends_with('/'))
        && !dir.contains("//")
        && !dir.contains("/./")
        && !dir.contains("/../")
        && !dir.ends_with("/.")
        && !dir.ends_with("/..")
}

/// Baca `XDG_CONFIG_HOME` untuk route Crush. Outer `None` = env
/// non-UTF8/relatif/tidak ternormalisasi (tidak dicerminkan persis ->
/// fallback Node); inner `None` = kosong/tidak ada -> `$HOME/.config`.
fn xdg_config_home_from(value: Result<String, std::env::VarError>) -> Option<Option<String>> {
    match value {
        Ok(v) if v.is_empty() => Some(None),
        Ok(v) if valid_config_dir(&v) => Some(Some(v)),
        Ok(_) | Err(std::env::VarError::NotUnicode(_)) => None,
        Err(std::env::VarError::NotPresent) => Some(None),
    }
}

fn xdg_config_home_env() -> Option<Option<String>> {
    xdg_config_home_from(std::env::var("XDG_CONFIG_HOME"))
}

/// `hasYurRouterConfig` route Crush/Pi: shortcut
/// `providers.yurrouter[base_url|baseUrl]` truthy, lalu iterasi
/// `Object.values(providers)` dan cek `.includes("20129")`.
/// `None` = JS melempar TypeError / semantik `.includes` tidak
/// dicerminkan -> fallback Node utuh.
fn has_yur_provider(config: Option<&Value>, base_key: &str) -> Option<bool> {
    let Some(Value::Object(settings)) = config else {
        return Some(false);
    };
    let Some(providers) = settings.get("providers").filter(|v| js_truthy(Some(v))) else {
        return Some(false);
    };
    if let Value::Object(map) = providers {
        if let Some(Value::Object(pobj)) = map.get("yurrouter").filter(|v| js_truthy(Some(v))) {
            if pobj.get(base_key).is_some_and(|v| js_truthy(Some(v))) {
                return Some(true);
            }
        }
    }
    let values: Vec<&Value> = match providers {
        Value::Object(map) => {
            // Object.values JS: kunci array-index (uint32 selain
            // 2^32-1) menaik dulu, sisanya urutan sisip.
            let mut indexed: Vec<(u32, &Value)> = Vec::new();
            let mut rest: Vec<&Value> = Vec::new();
            for (k, v) in map {
                match json_index_key(k) {
                    Some(n) => indexed.push((n, v)),
                    None => rest.push(v),
                }
            }
            indexed.sort_by_key(|(n, _)| *n);
            indexed.into_iter().map(|(_, v)| v).chain(rest).collect()
        }
        Value::Array(items) => items.iter().collect(),
        // Object.values(string) = karakter; properti base_url/baseUrl
        // pada primitif string selalu undefined (aman, false).
        Value::String(_) => return Some(false),
        // Object.values(number/boolean) = [].
        _ => return Some(false),
    };
    for prov in values {
        match prov {
            // `prov.base_url` / `prov.baseUrl` pada null melempar TypeError.
            Value::Null => return None,
            Value::Object(map) => {
                if let Some(v) = map.get(base_key).filter(|v| js_truthy(Some(v))) {
                    match v {
                        Value::String(s) => {
                            if s.contains("20129") {
                                return Some(true);
                            }
                        }
                        // .includes pada truthy non-string: number/boolean/
                        // object melempar; array punya semantik equality
                        // sendiri. Keduanya fallback Node utuh.
                        _ => return None,
                    }
                }
            }
            // Primitif lain: properti base_url/baseUrl undefined.
            _ => {}
        }
    }
    Some(false)
}

/// GET /api/cli-tools/crush-settings dengan `checkCrushInstalled`
/// (which atau configPath ada) + `readConfig` JSON polos.
pub fn crush_settings_response(
    home: &Path,
    which_ok: bool,
    xdg_config_home: Option<&str>,
) -> Option<Value> {
    let config_path = crush_config_path(home, xdg_config_home);
    let installed = which_ok || path_exists(&config_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(CRUSH_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let config = read_json_plain(&config_path)?;
    let has_yur = has_yur_provider(config.as_ref(), "base_url")?;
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

pub fn crush_route_response() -> Option<Value> {
    let home = home_from_env()?;
    let xdg = xdg_config_home_env()?;
    crush_settings_response(&home, cli_found("crush"), xdg.as_deref())
}

/// `getPiModelsJsonPath()`: `~/.pi/agent/models.json`.
pub fn pi_agent_models_path(home: &Path) -> PathBuf {
    home.join(".pi").join("agent").join("models.json")
}

/// Fallback root `~/.pi/models.json`.
pub fn pi_root_models_path(home: &Path) -> PathBuf {
    home.join(".pi").join("models.json")
}

/// `resolveModelsJsonPath()`: agent bila ada, lalu root bila ada,
/// else agent (default).
pub fn pi_resolve_models_path(home: &Path) -> PathBuf {
    let agent = pi_agent_models_path(home);
    if path_exists(&agent) {
        return agent;
    }
    let root = pi_root_models_path(home);
    if path_exists(&root) {
        return root;
    }
    agent
}

/// GET /api/cli-tools/pi-settings dengan `checkPiInstalled`
/// (which atau agent/root models.json ada) + `readConfig` JSON polos.
/// Resolusi path dipanggil dua kali seperti route JS: untuk readConfig
/// dan untuk configPath.
pub fn pi_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let agent = pi_agent_models_path(home);
    let root = pi_root_models_path(home);
    let installed = which_ok || path_exists(&agent) || path_exists(&root);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(PI_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let read_path = pi_resolve_models_path(home);
    let config = read_json_plain(&read_path)?;
    let has_yur = has_yur_provider(config.as_ref(), "baseUrl")?;
    let config_path = pi_resolve_models_path(home);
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

pub fn pi_route_response() -> Option<Value> {
    let home = home_from_env()?;
    pi_settings_response(&home, cli_found("pi"))
}

/// `candidateDevinPaths()` route devin-settings di POSIX.
pub fn devin_candidate_paths(home: &Path) -> Vec<PathBuf> {
    vec![
        home.join(".local/share/devin/bin/devin"),
        home.join(".devin/bin/devin"),
        home.join(".local/bin/devin"),
        PathBuf::from("/opt/homebrew/bin/devin"),
        PathBuf::from("/usr/local/bin/devin"),
        PathBuf::from("/usr/bin/devin"),
    ]
}

/// `checkDevinInstalled()`: `which devin` lalu fs.access kandidat.
/// `source` = "path" atau path kandidat petama yang bisa diakses.
pub fn check_devin_installed(home: &Path, which_ok: bool) -> (bool, Option<String>) {
    if which_ok {
        return (true, Some("path".to_string()));
    }
    for candidate in devin_candidate_paths(home) {
        if path_exists(&candidate) {
            return (true, candidate.to_str().map(str::to_string));
        }
    }
    (false, None)
}

/// `stdout.trim().split("\n")[0] || null` route devin-settings.
pub fn parse_devin_version(stdout: &str) -> Option<String> {
    let trimmed = stdout.trim_matches(js_ws);
    let first = trimmed.split('\n').next().unwrap_or("");
    if first.is_empty() {
        None
    } else {
        Some(first.to_string())
    }
}

/// Batas `execAsync` Node (maxBuffer default 1 MiB) per stream.
const EXEC_MAX_BUFFER: usize = 1024 * 1024;

fn kill_pid(pid: u32) {
    // SIGKILL lewat shell builtin (crate ini melarang unsafe);
    // hanya dipanggil saat output melewati maxBuffer (meniru exec
    // Node yang reject + kill child).
    let _ = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg("kill -9 \"$1\"")
        .arg("sh")
        .arg(pid.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Baca stream sampai EOF dengan batas `EXEC_MAX_BUFFER`; bila
/// melewati batas, kill child dan berhenti membaca.
fn read_bounded<R: Read>(mut reader: R, pid: u32) -> Option<Vec<u8>> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => return Some(buf),
            Ok(n) => {
                if buf.len() + n > EXEC_MAX_BUFFER {
                    kill_pid(pid);
                    return None;
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}

fn read_devin_version() -> Option<String> {
    let mut child = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg("devin --version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let pid = child.id();
    let stdout = child.stdout.take()?;
    let stderr = child.stderr.take()?;
    let out_handle = std::thread::spawn(move || read_bounded(stdout, pid));
    let err_handle = std::thread::spawn(move || read_bounded(stderr, pid));
    let status = child.wait().ok();
    let stdout = out_handle.join().ok().flatten()?;
    let stderr = err_handle.join().ok().flatten();
    // execAsync Node menolak bila exit non-zero atau stdout/stderr
    // melebihi maxBuffer -> JS catch mengembalikan null.
    if !status.is_some_and(|s| s.success()) || stderr.is_none() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&stdout);
    parse_devin_version(&stdout)
}

fn devin_response_value(
    installed: bool,
    source: Option<String>,
    version: Option<String>,
) -> Option<Value> {
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("message".into(), json!(DEVIN_NOT_INSTALLED));
        out.insert("installUrl".into(), json!("https://cli.devin.ai"));
        return Some(Value::Object(out));
    }
    let source = source?;
    let version = match version {
        Some(v) => json!(v),
        None => Value::Null,
    };
    out.insert("installed".into(), json!(true));
    out.insert("source".into(), json!(source));
    out.insert("version".into(), version);
    out.insert("message".into(), json!(DEVIN_INSTALLED));
    Some(Value::Object(out))
}

/// GET /api/cli-tools/devin-settings. `read_version` dipisah untuk
/// unit test; route memakai `read_devin_version` (shell).
pub fn devin_settings_response_with_version<F: FnOnce() -> Option<String>>(
    home: &Path,
    which_ok: bool,
    read_version: F,
) -> Option<Value> {
    let (installed, source) = check_devin_installed(home, which_ok);
    let version = if installed { read_version() } else { None };
    devin_response_value(installed, source, version)
}

pub fn devin_route_response() -> Option<Value> {
    let home = home_from_env()?;
    devin_settings_response_with_version(&home, cli_found("devin"), read_devin_version)
}

/// `getOpenClawSettingsPath()`: `~/.openclaw/openclaw.json`.
pub fn openclaw_settings_path(home: &Path) -> PathBuf {
    home.join(".openclaw").join("openclaw.json")
}

/// `hasYurRouterConfig(settings)` route openclaw:
/// `!!settings?.models?.providers?.["yurrouter"]` dengan guard JS
/// persis. Primitif/array tidak punya properti bernama ini -> false.
fn openclaw_has_yur(settings: Option<&Value>) -> bool {
    let Some(Value::Object(s)) = settings else {
        return false;
    };
    let Some(models) = s.get("models").filter(|v| js_truthy(Some(v))) else {
        return false;
    };
    let Value::Object(models) = models else {
        return false;
    };
    let Some(providers) = models.get("providers").filter(|v| js_truthy(Some(v))) else {
        return false;
    };
    let Value::Object(providers) = providers else {
        return false;
    };
    providers
        .get("yurrouter")
        .is_some_and(|v| js_truthy(Some(v)))
}

/// `resolveAgentModel(m)`: string -> string; object truthy (termasuk
/// array) -> `m.primary ?? ""`; selain itu `""`.
fn resolve_agent_model(m: Option<&Value>) -> Value {
    match m {
        Some(Value::String(s)) => json!(s),
        Some(Value::Object(map)) => match map.get("primary") {
            None | Some(Value::Null) => json!(""),
            Some(v) => js_ordered(v),
        },
        _ => json!(""),
    }
}

/// `readAgentModel(agentDir)`:
/// `data?.providers?.["yurrouter"]?.models?.[0]?.id || null`.
/// Outer `None` = fallback Node (path relatif/ANE atau file butuh
/// fallback); outer `Some(None)` = JS mengembalikan null.
fn openclaw_agent_model(agent_dir: &Value) -> Option<Option<Value>> {
    // path.join pada non-string melempar di dalam try/catch JS ->
    // readAgentModel mengembalikan null, bukan 500.
    let Value::String(dir) = agent_dir else {
        return Some(None);
    };
    if !valid_config_dir(dir) {
        return None;
    }
    let models_path = Path::new(dir).join("models.json");
    let data = read_json_plain(&models_path)?;
    let Some(data) = data else {
        return Some(None);
    };
    let models = match &data {
        Value::Object(map) => match map.get("providers") {
            Some(Value::Object(providers)) => match providers.get("yurrouter") {
                Some(Value::Object(y)) => y.get("models"),
                _ => None,
            },
            _ => None,
        },
        _ => None,
    };
    let Some(models) = models else {
        return Some(None);
    };
    let first = match models {
        Value::Array(items) => items.first(),
        Value::Object(map) => map.get("0"),
        _ => None,
    };
    let id = match first {
        Some(Value::Object(map)) => map.get("id").filter(|v| js_truthy(Some(v))),
        _ => None,
    };
    Some(id.map(js_ordered))
}

/// GET /api/cli-tools/openclaw-settings dengan `checkOpenClawInstalled`
/// (which atau settings ada), `readSettings` JSONC, lalu enrich agents.
pub fn openclaw_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let settings_path = openclaw_settings_path(home);
    let installed = which_ok || path_exists(&settings_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(OPENCLAW_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    let settings = read_jsonc(&settings_path)?;

    // `settings?.agents?.list || []`: hanya array truthy yang bisa
    // di-map; list truthy non-array -> TypeError -> fallback Node.
    let agent_list: Option<&Vec<Value>> = match settings.as_ref() {
        Some(Value::Object(map)) => match map.get("agents") {
            Some(Value::Object(agents)) => match agents.get("list") {
                Some(v) if js_truthy(Some(v)) => match v {
                    Value::Array(items) => Some(items),
                    _ => return None,
                },
                _ => None,
            },
            _ => None,
        },
        _ => None,
    };

    let mut agents = Vec::new();
    if let Some(list) = agent_list {
        for agent in list {
            let Value::Object(agent_map) = agent else {
                // `agent.agentDir` pada null/undefined melempar
                // TypeError; primitif/array punya bentuk spread yang
                // berbeda -> fallback Node utuh.
                return None;
            };
            let current_model = match agent_map.get("agentDir") {
                Some(v) if js_truthy(Some(v)) => match openclaw_agent_model(v)? {
                    Some(v) => v,
                    None => Value::Null,
                },
                _ => Value::Null,
            };
            let model = resolve_agent_model(agent_map.get("model"));
            let mut enriched = match js_ordered(agent) {
                Value::Object(map) => map,
                _ => return None,
            };
            enriched.insert("model".into(), model);
            enriched.insert("currentModel".into(), current_model);
            agents.push(Value::Object(enriched));
        }
    }

    let has_yur = openclaw_has_yur(settings.as_ref());
    let settings_path = settings_path.to_str()?;
    out.insert("installed".into(), json!(true));
    out.insert(
        "settings".into(),
        match &settings {
            Some(v) => js_ordered(v),
            None => Value::Null,
        },
    );
    out.insert("agents".into(), Value::Array(agents));
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("settingsPath".into(), json!(settings_path));
    Some(Value::Object(out))
}

pub fn openclaw_route_response() -> Option<Value> {
    let home = home_from_env()?;
    openclaw_settings_response(&home, cli_found("openclaw"))
}

/// `getCodexConfigPath()` route codex-settings:
/// `~/.codex/config.toml`.
pub fn codex_config_path(home: &Path) -> PathBuf {
    home.join(".codex").join("config.toml")
}

/// `hasYurRouterConfig(config)` route codex-settings: config berupa
/// string mentah isi file; falsy (null / "") -> false.
pub fn codex_has_yur(config: Option<&str>) -> bool {
    match config {
        Some(s) if !s.is_empty() => {
            s.contains("model_provider = \"yurrouter\"")
                || s.contains("[model_providers.yurrouter]")
        }
        _ => false,
    }
}

/// GET /api/cli-tools/codex-settings.
pub fn codex_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let config_path = codex_config_path(home);
    let installed = which_ok || path_exists(&config_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(CODEX_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    // readConfig: ENOENT -> null; error baca lain -> fallback Node
    // (JS melempar lalu route menjawab 500).
    let config: Option<String> = match read_text_capped_raw(&config_path) {
        ReadText::Missing => None,
        ReadText::Text(text) => Some(text),
        ReadText::Fallback => return None,
    };
    let has_yur = codex_has_yur(config.as_deref());
    let config_path = config_path.to_str()?;
    out.insert("installed".into(), json!(true));
    out.insert(
        "config".into(),
        match config {
            Some(s) => Value::String(s),
            None => Value::Null,
        },
    );
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path));
    Some(Value::Object(out))
}

pub fn codex_route_response() -> Option<Value> {
    let home = home_from_env()?;
    codex_settings_response(&home, cli_found("codex"))
}

/// `getDeepSeekConfigPath()` route deepseek-tui-settings:
/// `~/.deepseek/config.toml`.
pub fn deepseek_config_path(home: &Path) -> PathBuf {
    home.join(".deepseek").join("config.toml")
}

/// Properti own `Object.prototype` di JS. Section header dengan nama
/// ini menyalin referensi warisan (function/object) lalu assignment
/// berikutnya memutasi prototipe/global, bukan own property ->
/// fallback Node.
const OBJECT_PROTO_NAMES: &[&str] = &[
    "constructor",
    "__defineGetter__",
    "__defineSetter__",
    "hasOwnProperty",
    "__lookupGetter__",
    "__lookupSetter__",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toString",
    "valueOf",
    "__proto__",
    "toLocaleString",
];

fn is_js_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Cocokkan `/^(\w+)\s*=\s*"([^"]*)"$/` pada baris yang sudah
/// di-trim. Mengembalikan (key, value).
fn match_quoted_assignment(line: &str) -> Option<(String, String)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && is_js_word_byte(bytes[i]) {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let key = &line[..i];
    let rest = line[i..].trim_start_matches(js_ws);
    let rest = rest.strip_prefix('=')?;
    let rest = rest.trim_start_matches(js_ws);
    let inner = rest.strip_prefix('"')?.strip_suffix('"')?;
    if inner.contains('"') {
        return None;
    }
    Some((key.to_string(), inner.to_string()))
}

/// Cocokkan `/^(\w+)\s*=\s*(.+)$/` pada baris yang sudah di-trim.
fn match_unquoted_assignment(line: &str) -> Option<(String, String)> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && is_js_word_byte(bytes[i]) {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let key = &line[..i];
    let rest = line[i..].trim_start_matches(js_ws);
    let rest = rest.strip_prefix('=')?;
    let rest = rest.trim_start_matches(js_ws);
    if rest.is_empty() {
        return None;
    }
    Some((key.to_string(), rest.trim_matches(js_ws).to_string()))
}

/// Cocokkan `/^\[([^\]]+)\]$/` pada baris yang sudah di-trim.
fn match_section_header(line: &str) -> Option<&str> {
    let inner = line.strip_prefix('[')?.strip_suffix(']')?;
    if inner.is_empty() || inner.contains(']') {
        return None;
    }
    Some(inner)
}

/// Lone CR / U+2028 / U+2029: terminator baris JS yang membuat
/// `^`/`$`/`.` regex parser berbeda dari split baris biasa ->
/// fallback Node.
fn has_unsupported_line_terminator(text: &str) -> bool {
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' && chars.peek() != Some(&'\n') {
            return true;
        }
        if c == '\u{2028}' || c == '\u{2029}' {
            return true;
        }
    }
    false
}

/// `parseToml(content)` route deepseek-tui-settings persis:
/// `[section]`, `key = "value"`, `key = value`. None = fallback Node.
pub fn parse_deepseek_toml(content: &str) -> Option<Value> {
    if has_unsupported_line_terminator(content) {
        return None;
    }
    let mut result = Map::new();
    // None = root; Some(key) = section object yang sedang aktif.
    let mut current: Option<String> = None;
    // Section header yang menimpa nilai string truthy: assignment
    // berikutnya pada primitive melempar TypeError (strict mode).
    let mut current_primitive = false;
    for raw_line in content.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let trimmed = line.trim_matches(js_ws);
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(name) = match_section_header(trimmed) {
            if OBJECT_PROTO_NAMES.contains(&name) {
                return None;
            }
            let is_object = matches!(result.get(name), Some(Value::Object(_)));
            let is_falsy = match result.get(name) {
                None | Some(Value::Null) => true,
                Some(Value::Bool(b)) => !*b,
                Some(Value::String(s)) => s.is_empty(),
                Some(Value::Number(n)) => n.as_f64() == Some(0.0),
                Some(_) => false,
            };
            if !is_object && is_falsy {
                result.insert(name.to_string(), Value::Object(Map::new()));
            }
            if matches!(result.get(name), Some(Value::Object(_))) {
                current = Some(name.to_string());
                current_primitive = false;
            } else {
                current = None;
                current_primitive = true;
            }
            continue;
        }
        let assignment = match match_quoted_assignment(trimmed) {
            Some(pair) => Some(pair),
            None => match_unquoted_assignment(trimmed),
        };
        if let Some((key, value)) = assignment {
            if key == "__proto__" || current_primitive {
                return None;
            }
            let target = match current.as_deref() {
                None => &mut result,
                Some(name) => match result.get_mut(name) {
                    Some(Value::Object(map)) => map,
                    _ => return None,
                },
            };
            target.insert(key, Value::String(value));
        }
    }
    Some(Value::Object(result))
}

/// `hasYurRouterConfig(config)` route deepseek-tui-settings.
pub fn deepseek_has_yur(settings: &Value) -> bool {
    let Value::Object(map) = settings else {
        return false;
    };
    if !matches!(map.get("provider"), Some(Value::String(s)) if s == "openai") {
        return false;
    }
    let Some(Value::Object(section)) = map.get("providers.openai") else {
        return false;
    };
    let Some(Value::String(base_url)) = section.get("base_url") else {
        return false;
    };
    if base_url.is_empty() {
        return false;
    }
    base_url.contains("localhost") || base_url.contains("127.0.0.1") || base_url.contains("0.0.0.0")
}

/// GET /api/cli-tools/deepseek-tui-settings.
pub fn deepseek_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let config_path = deepseek_config_path(home);
    let installed = which_ok || path_exists(&config_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(DEEPSEEK_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    // readConfigToml: ENOENT -> ""; error baca lain -> fallback Node
    // (JS melempar lalu route menjawab 500).
    let text = match read_text_capped_raw(&config_path) {
        ReadText::Missing => String::new(),
        ReadText::Text(text) => text,
        ReadText::Fallback => return None,
    };
    let settings = parse_deepseek_toml(&text)?;
    let has_yur = deepseek_has_yur(&settings);
    let config_path = config_path.to_str()?;
    out.insert("installed".into(), json!(true));
    out.insert("settings".into(), js_ordered(&settings));
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path));
    Some(Value::Object(out))
}

pub fn deepseek_route_response() -> Option<Value> {
    let home = home_from_env()?;
    deepseek_settings_response(&home, cli_found("deepseek"))
}

/// `getGrokConfigPath()` route grok-build-settings:
/// `~/.grok/config.toml`.
pub fn grok_build_config_path(home: &Path) -> PathBuf {
    home.join(".grok").join("config.toml")
}

/// Posisi awal baris menurut `^` flag `m` JS untuk teks ASCII-newline
/// (lone CR / LS / PS sudah ditolak sebelum parser).
fn grok_line_start(text: &str, i: usize) -> bool {
    i == 0 || matches!(text.as_bytes().get(i - 1), Some(b'\n' | b'\r'))
}

/// `toml.match(sectionRegExp(section))` untuk
/// `^\[<section>\][ \t]*\r?\n((?:(?!\[)[^\r\n]*\r?\n?)*)` flag m:
/// mengembalikan capture group 1 (body) match pertama.
fn find_grok_section<'a>(toml: &'a str, section: &str) -> Option<&'a str> {
    let bytes = toml.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    while i < len {
        if !grok_line_start(toml, i) || bytes[i] != b'[' {
            i += 1;
            continue;
        }
        let sec_start = i + 1;
        let sec_end = sec_start + section.len();
        if sec_end < len
            && &bytes[sec_start..sec_end] == section.as_bytes()
            && bytes[sec_end] == b']'
        {
            let mut j = sec_end + 1;
            while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
                j += 1;
            }
            let body_start = if j < len && bytes[j] == b'\r' {
                if j + 1 < len && bytes[j + 1] == b'\n' {
                    Some(j + 2)
                } else {
                    None
                }
            } else if j < len && bytes[j] == b'\n' {
                Some(j + 1)
            } else {
                None
            };
            if let Some(body_start) = body_start {
                let mut p = body_start;
                while p < len && bytes[p] != b'[' {
                    while p < len && bytes[p] != b'\r' && bytes[p] != b'\n' {
                        p += 1;
                    }
                    if p < len && bytes[p] == b'\r' {
                        p += 1;
                    }
                    if p < len && bytes[p] == b'\n' {
                        p += 1;
                    }
                }
                return Some(&toml[body_start..p]);
            }
        }
        i += 1;
    }
    None
}

/// `body.match(/^[ \t]*<key>[ \t]*=[ \t]*"([^"]*)"/m)` -> capture
/// pertama (string di antara kutip, boleh lintas baris).
fn find_grok_field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let bytes = body.as_bytes();
    let len = bytes.len();
    let key_bytes = key.as_bytes();
    let mut i = 0;
    while i < len {
        if !grok_line_start(body, i) {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
            j += 1;
        }
        let key_end = j + key_bytes.len();
        if key_end <= len && &bytes[j..key_end] == key_bytes {
            j = key_end;
            while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
                j += 1;
            }
            if j < len && bytes[j] == b'=' {
                j += 1;
                while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
                    j += 1;
                }
                if j < len && bytes[j] == b'"' {
                    let content_start = j + 1;
                    if let Some(rel) = body[content_start..].find('"') {
                        return Some(&body[content_start..content_start + rel]);
                    }
                }
            }
        }
        i += 1;
    }
    None
}

/// `body.match(/^[ \t]*<key>[ \t]*=[ \t]*([0-9]+(?:\.[0-9]+)?)/m)`
/// -> capture angka desimal pertama (tanpa konversi Number).
fn find_grok_number<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let bytes = body.as_bytes();
    let len = bytes.len();
    let key_bytes = key.as_bytes();
    let mut i = 0;
    while i < len {
        if !grok_line_start(body, i) {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
            j += 1;
        }
        let key_end = j + key_bytes.len();
        if key_end <= len && &bytes[j..key_end] == key_bytes {
            j = key_end;
            while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
                j += 1;
            }
            if j < len && bytes[j] == b'=' {
                j += 1;
                while j < len && (bytes[j] == b' ' || bytes[j] == b'\t') {
                    j += 1;
                }
                let start = j;
                while j < len && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                if j > start {
                    if j + 1 < len && bytes[j] == b'.' && bytes[j + 1].is_ascii_digit() {
                        j += 1;
                        while j < len && bytes[j].is_ascii_digit() {
                            j += 1;
                        }
                    }
                    return Some(&body[start..j]);
                }
            }
        }
        i += 1;
    }
    None
}

fn grok_get_field(toml: &str, section: &str, key: &str) -> Option<String> {
    find_grok_section(toml, section)
        .and_then(|body| find_grok_field(body, key))
        .map(str::to_string)
}

fn grok_get_number(toml: &str, section: &str, key: &str) -> Option<String> {
    find_grok_section(toml, section)
        .and_then(|body| find_grok_number(body, key))
        .map(str::to_string)
}

fn grok_opt_string(v: Option<String>) -> Value {
    match v {
        Some(s) => Value::String(s),
        None => Value::Null,
    }
}

/// `context_window` JS: `Number.isFinite(n) && n > 0 ? n : null`;
/// angka yang format JSON.stringify-nya beda dengan serde -> Err
/// (fallback Node).
fn grok_context_window(raw: Option<&str>) -> Result<Value, ()> {
    let Some(text) = raw else {
        return Ok(Value::Null);
    };
    let n: f64 = text.parse().map_err(|_| ())?;
    if !n.is_finite() || n <= 0.0 {
        return Ok(Value::Null);
    }
    if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 {
        return Ok(Value::from(n as i64));
    }
    let v = serde_json::Number::from_f64(n)
        .map(Value::Number)
        .ok_or(())?;
    if !json_js_stringify_safe(&v) {
        return Err(());
    }
    Ok(v)
}

/// `parseModelSection(toml, slot)`: null bila section tidak ada.
fn parse_grok_model_section(toml: &str, slot: &str) -> Result<Option<Value>, ()> {
    let section = format!("model.{slot}");
    let Some(body) = find_grok_section(toml, &section) else {
        return Ok(None);
    };
    let context_window =
        grok_context_window(grok_get_number(toml, &section, "context_window").as_deref())?;
    let mut out = Map::new();
    out.insert(
        "model".into(),
        grok_opt_string(grok_get_field(toml, &section, "model")),
    );
    out.insert(
        "base_url".into(),
        grok_opt_string(grok_get_field(toml, &section, "base_url")),
    );
    out.insert(
        "name".into(),
        grok_opt_string(grok_get_field(toml, &section, "name")),
    );
    out.insert(
        "api_key".into(),
        grok_opt_string(grok_get_field(toml, &section, "api_key")),
    );
    out.insert(
        "api_backend".into(),
        grok_opt_string(grok_get_field(toml, &section, "api_backend")),
    );
    out.insert("context_window".into(), context_window);
    out.insert("raw".into(), Value::String(body.to_string()));
    Ok(Some(Value::Object(out)))
}

/// `parseGrokBuildConfig(toml)`.
pub fn parse_grok_build_config(toml: &str) -> Option<Value> {
    let mut subagent_models = Map::new();
    let mut subagent_mappings = Map::new();
    for ty in GROK_SUBAGENT_TYPES {
        let mapping = grok_get_field(toml, "subagents.models", ty);
        let slot = format!("yurrouter-{ty}");
        let model = match mapping.as_deref() {
            Some(m) if m == slot => match parse_grok_model_section(toml, m) {
                Ok(Some(v)) => v,
                Ok(None) => Value::Null,
                Err(()) => return None,
            },
            _ => Value::Null,
        };
        subagent_mappings.insert(ty.to_string(), grok_opt_string(mapping));
        subagent_models.insert(ty.to_string(), model);
    }
    let model = match parse_grok_model_section(toml, "yurrouter") {
        Ok(Some(v)) => v,
        Ok(None) => Value::Null,
        Err(()) => return None,
    };
    let default = grok_opt_string(grok_get_field(toml, "models", "default"));
    let mut out = Map::new();
    out.insert("model".into(), model);
    out.insert("default".into(), default);
    out.insert("subagentModels".into(), Value::Object(subagent_models));
    out.insert("subagentMappings".into(), Value::Object(subagent_mappings));
    Some(Value::Object(out))
}

/// `hasYurRouterConfig(settings)` grok-build-settings:
/// `Boolean(settings?.model?.base_url)`.
pub fn grok_build_has_yur(settings: &Value) -> bool {
    settings
        .get("model")
        .and_then(|m| m.get("base_url"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
}

/// GET /api/cli-tools/grok-build-settings.
pub fn grok_build_settings_response(home: &Path, which_ok: bool) -> Option<Value> {
    let config_path = grok_build_config_path(home);
    let bin_path = home.join(".grok").join("bin").join("grok");
    let installed = which_ok || path_exists(&bin_path) || path_exists(&config_path);
    let mut out = Map::new();
    if !installed {
        out.insert("installed".into(), json!(false));
        out.insert("settings".into(), Value::Null);
        out.insert("message".into(), json!(GROK_BUILD_NOT_INSTALLED));
        return Some(Value::Object(out));
    }
    // readConfigToml: ENOENT -> ""; error baca lain -> fallback Node
    // (JS melempar lalu route menjawab 500).
    let toml = match read_text_capped_raw(&config_path) {
        ReadText::Missing => String::new(),
        ReadText::Text(text) if text_shape_ok(&text) => text,
        ReadText::Text(_) | ReadText::Fallback => return None,
    };
    let settings = parse_grok_build_config(&toml)?;
    let has_yur = grok_build_has_yur(&settings);
    let config_path = config_path.to_str()?;
    out.insert("installed".into(), json!(true));
    out.insert("settings".into(), settings);
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), json!(config_path));
    Some(Value::Object(out))
}

pub fn grok_build_route_response() -> Option<Value> {
    let home = home_from_env()?;
    grok_build_settings_response(&home, cli_found("grok"))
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
    fn crush_path_dan_has_yur_provider() {
        let home = Path::new("/home/u");
        assert_eq!(
            crush_config_path(home, None),
            PathBuf::from("/home/u/.config/crush/crush.json")
        );
        assert_eq!(
            crush_config_path(home, Some("")),
            PathBuf::from("/home/u/.config/crush/crush.json")
        );
        assert_eq!(
            crush_config_path(home, Some("/xdg")),
            PathBuf::from("/xdg/crush/crush.json")
        );
        assert_eq!(
            xdg_config_home_from(Ok("/xdg".into())),
            Some(Some("/xdg".into()))
        );
        assert_eq!(xdg_config_home_from(Ok(String::new())), Some(None));
        assert_eq!(xdg_config_home_from(Ok("/".into())), Some(Some("/".into())));
        for bad in [
            "relative",
            "/tmp/../x",
            "/tmp//x",
            "/tmp/x/",
            "/tmp/.",
            "/tmp/..",
        ] {
            assert_eq!(xdg_config_home_from(Ok(bad.into())), None, "{bad}");
        }
        assert_eq!(
            xdg_config_home_from(Err(std::env::VarError::NotPresent)),
            Some(None)
        );
        assert_eq!(
            xdg_config_home_from(Err(std::env::VarError::NotUnicode(
                std::ffi::OsString::from("x")
            ))),
            None
        );

        assert_eq!(has_yur_provider(None, "base_url"), Some(false));
        assert_eq!(
            has_yur_provider(Some(&json!({"providers": {}})), "base_url"),
            Some(false)
        );
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"yurrouter": {"base_url": 123}}})),
                "base_url"
            ),
            Some(true)
        );
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"a": {"base_url": "http://localhost:20129/v1"}}})),
                "base_url"
            ),
            Some(true)
        );
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"yurrouter": {"baseUrl": "http://x"}}})),
                "baseUrl"
            ),
            Some(true)
        );
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"a": {"base_url": "http://localhost:20128"}}})),
                "base_url"
            ),
            Some(false)
        );
        // providers string/angka/boolean truthy -> Object.values aman, false.
        for providers in [json!("abc"), json!(5), json!(true)] {
            assert_eq!(
                has_yur_provider(Some(&json!({"providers": providers})), "base_url"),
                Some(false)
            );
        }
        // Elemen null -> JS TypeError -> fallback.
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"a": null, "b": {"base_url": "20129"}}})),
                "base_url"
            ),
            None
        );
        assert_eq!(
            has_yur_provider(Some(&json!({"providers": [null]})), "base_url"),
            None
        );
        // Object.values JS mendahulukan kunci integer-like: null di "1"
        // dilihat sebelum true di "a" -> fallback.
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {
                    "a": {"base_url": "http://localhost:20129/v1"},
                    "1": null
                }})),
                "base_url"
            ),
            None
        );
        // Sebaliknya true di "1" short-circuit sebelum null di "a".
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {
                    "a": null,
                    "1": {"base_url": "http://localhost:20129/v1"}
                }})),
                "base_url"
            ),
            Some(true)
        );
        // Shortcut yurrouter dievaluasi sebelum loop sehingga null di
        // provider lain tidak sempat memicu TypeError.
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"yurrouter": {"base_url": "http://x"}, "a": null}})),
                "base_url"
            ),
            Some(true)
        );
        // Truthy non-string pada elemen iterasi -> fallback.
        for bad in [json!(1), json!(true), json!({"x": 1}), json!(["20129"])] {
            assert_eq!(
                has_yur_provider(
                    Some(&json!({"providers": {"a": {"base_url": bad}}})),
                    "base_url"
                ),
                None
            );
        }
        // Shortcut yurrouter true tanpa memanggil .includes.
        assert_eq!(
            has_yur_provider(
                Some(&json!({"providers": {"yurrouter": {"base_url": {"x": 1}}}})),
                "base_url"
            ),
            Some(true)
        );
    }

    #[test]
    fn crush_settings_output_dan_fallback() {
        let home = std::env::temp_dir().join(format!("yur-crush-test-{}", std::process::id()));
        let xdg = home.join("xdg");
        let file = xdg.join("crush").join("crush.json");
        let v = crush_settings_response(&home, false, Some(xdg.to_str().unwrap())).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"config":null,"message":"Crush CLI is not installed"}"#
        );

        // which true tanpa file -> config null, path XDG.
        let v = crush_settings_response(&home, true, Some(xdg.to_str().unwrap())).unwrap();
        assert_eq!(v["config"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(false));
        assert_eq!(v["configPath"], json!(file.to_str().unwrap()));

        // XDG kosong -> $HOME/.config.
        let v = crush_settings_response(&home, true, Some("")).unwrap();
        assert_eq!(
            v["configPath"],
            json!(home.join(".config/crush/crush.json").to_str().unwrap())
        );

        // File ada tanpa which -> terpasang; urutan kunci + urutan kunci JS.
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            r#"{"10":"ten","2":"two","providers":{"yurrouter":{"base_url":"http://x"}}}"#,
        )
        .unwrap();
        let v = crush_settings_response(&home, false, Some(xdg.to_str().unwrap())).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"config":{{"2":"two","10":"ten","providers":{{"yurrouter":{{"base_url":"http://x"}}}}}},"hasYurRouter":true,"configPath":"{}"}}"#,
                file.to_str().unwrap()
            )
        );

        // JSON rusak -> config null.
        std::fs::write(&file, "{rusak").unwrap();
        let v = crush_settings_response(&home, false, Some(xdg.to_str().unwrap())).unwrap();
        assert_eq!(v["config"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(false));

        // Fallback: angka beda format, null di providers, non-UTF8.
        std::fs::write(&file, r#"{"x":1.0}"#).unwrap();
        assert_eq!(
            crush_settings_response(&home, false, Some(xdg.to_str().unwrap())),
            None
        );
        std::fs::write(&file, r#"{"providers":{"a":null}}"#).unwrap();
        assert_eq!(
            crush_settings_response(&home, false, Some(xdg.to_str().unwrap())),
            None
        );
        std::fs::write(&file, [0xff, 0xfe]).unwrap();
        assert_eq!(
            crush_settings_response(&home, false, Some(xdg.to_str().unwrap())),
            None
        );
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn pi_settings_output_dan_resolusi_path() {
        let home = std::env::temp_dir().join(format!("yur-pi-test-{}", std::process::id()));
        let agent = pi_agent_models_path(&home);
        let root = pi_root_models_path(&home);
        assert_eq!(pi_resolve_models_path(&home), agent);

        let v = pi_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"config":null,"message":"Pi CLI is not installed"}"#
        );
        // which true tanpa file -> config null, path default agent.
        let v = pi_settings_response(&home, true).unwrap();
        assert_eq!(v["config"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(false));
        assert_eq!(v["configPath"], json!(agent.to_str().unwrap()));

        // root ada saja -> installed, configPath root.
        std::fs::create_dir_all(root.parent().unwrap()).unwrap();
        std::fs::write(
            &root,
            r#"{"providers":{"a":{"baseUrl":"http://localhost:20129/v1"}}}"#,
        )
        .unwrap();
        assert_eq!(pi_resolve_models_path(&home), root);
        let v = pi_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(v["configPath"], json!(root.to_str().unwrap()));

        // agent ada -> agent menang atas root.
        std::fs::create_dir_all(agent.parent().unwrap()).unwrap();
        std::fs::write(
            &agent,
            r#"{"providers":{"yurrouter":{"baseUrl":"http://x"}}}"#,
        )
        .unwrap();
        assert_eq!(pi_resolve_models_path(&home), agent);
        let v = pi_settings_response(&home, false).unwrap();
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(v["configPath"], json!(agent.to_str().unwrap()));
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"config":{{"providers":{{"yurrouter":{{"baseUrl":"http://x"}}}}}},"hasYurRouter":true,"configPath":"{}"}}"#,
                agent.to_str().unwrap()
            )
        );

        // JSON rusak -> config null; fallback non-string/angka/non-UTF8.
        std::fs::write(&agent, "{rusak").unwrap();
        let v = pi_settings_response(&home, false).unwrap();
        assert_eq!(v["config"], Value::Null);
        assert_eq!(v["hasYurRouter"], json!(false));
        std::fs::write(&agent, r#"{"providers":{"a":{"baseUrl":1}}}"#).unwrap();
        assert_eq!(pi_settings_response(&home, false), None);
        std::fs::write(&agent, r#"{"x":1.0}"#).unwrap();
        assert_eq!(pi_settings_response(&home, false), None);
        std::fs::write(&agent, [0xff, 0xfe]).unwrap();
        assert_eq!(pi_settings_response(&home, false), None);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn read_bounded_batas_1_mib() {
        // PID 0: kill(0, SIGKILL) tidak boleh dipanggil pada kasus ini
        // karena data tepat di batas / di bawah batas.
        let data = vec![b'x'; EXEC_MAX_BUFFER];
        let ok = read_bounded(&data[..], 0);
        assert_eq!(ok.map(|v| v.len()), Some(EXEC_MAX_BUFFER));

        let data = vec![b'x'; EXEC_MAX_BUFFER + 1];
        // PID positif yang jauh di atas pid_max: kill gagal ESRCH.
        assert_eq!(read_bounded(&data[..], 2_000_000_000), None);
    }

    #[test]
    fn devin_settings_output_dan_kandidat() {
        let home = std::env::temp_dir().join(format!("yur-devin-test-{}", std::process::id()));
        let candidates = devin_candidate_paths(&home);
        assert_eq!(candidates[0], home.join(".local/share/devin/bin/devin"));
        assert_eq!(candidates[1], home.join(".devin/bin/devin"));
        assert_eq!(candidates[3], PathBuf::from("/opt/homebrew/bin/devin"));

        let v = devin_settings_response_with_version(&home, false, || Some("x".into())).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"message":"Devin CLI is not installed. Install it from https://cli.devin.ai and run `devin auth login`.","installUrl":"https://cli.devin.ai"}"#
        );

        let v = devin_settings_response_with_version(&home, true, || Some("1.2.3".into())).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":true,"source":"path","version":"1.2.3","message":"Devin CLI detected. Make sure `devin auth login` has been run."}"#
        );

        let v = devin_settings_response_with_version(&home, true, || None).unwrap();
        assert_eq!(v["version"], Value::Null);

        // Kandidat file pertama yang ada menjadi source.
        let candidate = home.join(".local/share/devin/bin/devin");
        std::fs::create_dir_all(candidate.parent().unwrap()).unwrap();
        std::fs::write(&candidate, b"#!/bin/sh\nexit 0\n").unwrap();
        let v = devin_settings_response_with_version(&home, false, || Some("v9".into())).unwrap();
        assert_eq!(v["source"], json!(candidate.to_str().unwrap()));
        assert_eq!(v["version"], json!("v9"));

        assert_eq!(
            parse_devin_version("  v1\r\nv2 \n"),
            Some("v1\r".to_string())
        );
        assert_eq!(parse_devin_version(" v1 \n second"), Some("v1 ".into()));
        assert_eq!(parse_devin_version(" \n\t "), None);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn openclaw_settings_output_dan_agent() {
        let home = std::env::temp_dir().join(format!("yur-openclaw-test-{}", std::process::id()));
        let settings_path = openclaw_settings_path(&home);
        let agent_dir = home.join("agent-one");
        let agent_models = agent_dir.join("models.json");

        let v = openclaw_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"settings":null,"message":"Open Claw CLI is not installed"}"#
        );

        // which true tanpa file -> settings null, agents [].
        let v = openclaw_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"settings":null,"agents":[],"hasYurRouter":false,"settingsPath":"{}"}}"#,
                settings_path.to_str().unwrap()
            )
        );

        std::fs::create_dir_all(&agent_dir).unwrap();
        std::fs::write(
            &agent_models,
            r#"{"providers":{"yurrouter":{"models":[{"id":"local/id","nested":{"b":1,"2":2,"a":3}}]}}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(settings_path.parent().unwrap()).unwrap();
        std::fs::write(
            &settings_path,
            format!(
                r#"{{
                  "10":"ten",
                  "2":"two",
                  "models":{{"providers":{{"yurrouter":{{"baseUrl":"http://localhost:20129/v1"}},}},}},
                  "agents":{{"list":[
                    {{"id":"a","model":{{"primary":"yurrouter/m","fallbacks":[]}},"agentDir":"{}"}},
                    {{"id":"b","model":"yurrouter/plain"}},
                    {{"id":"c","model":42,"agentDir":7}},
                  ]}},
                }}"#,
                agent_dir.to_str().unwrap()
            ),
        )
        .unwrap();
        let v = openclaw_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"settings":{{"2":"two","10":"ten","models":{{"providers":{{"yurrouter":{{"baseUrl":"http://localhost:20129/v1"}}}}}},"agents":{{"list":[{{"id":"a","model":{{"primary":"yurrouter/m","fallbacks":[]}},"agentDir":"{}"}},{{"id":"b","model":"yurrouter/plain"}},{{"id":"c","model":42,"agentDir":7}}]}}}},"agents":[{{"id":"a","model":"yurrouter/m","agentDir":"{}","currentModel":"local/id"}},{{"id":"b","model":"yurrouter/plain","currentModel":null}},{{"id":"c","model":"","agentDir":7,"currentModel":null}}],"hasYurRouter":true,"settingsPath":"{}"}}"#,
                agent_dir.to_str().unwrap(),
                agent_dir.to_str().unwrap(),
                settings_path.to_str().unwrap()
            )
        );

        // models.json rusak -> currentModel null, bukan error.
        std::fs::write(&agent_models, "{rusak").unwrap();
        std::fs::write(
            &settings_path,
            format!(
                r#"{{"agents":{{"list":[{{"id":"a","agentDir":"{}"}}]}}}}"#,
                agent_dir.to_str().unwrap()
            ),
        )
        .unwrap();
        let v = openclaw_settings_response(&home, false).unwrap();
        assert_eq!(v["agents"][0]["model"], json!(""));
        assert_eq!(v["agents"][0]["currentModel"], Value::Null);

        // model primary null/dari array -> ""; primary 0 dipertahankan.
        std::fs::write(
            &settings_path,
            r#"{"agents":{"list":[{"id":"a","model":{"primary":null}},{"id":"b","model":{"primary":0}},{"id":"c","model":["x"]}]}}"#,
        )
        .unwrap();
        let v = openclaw_settings_response(&home, false).unwrap();
        assert_eq!(v["agents"][0]["model"], json!(""));
        assert_eq!(v["agents"][1]["model"], json!(0));
        assert_eq!(v["agents"][2]["model"], json!(""));

        // JSON rusak -> settings null, agents [].
        std::fs::write(&settings_path, "{rusak").unwrap();
        let v = openclaw_settings_response(&home, false).unwrap();
        assert_eq!(v["settings"], Value::Null);
        assert_eq!(v["agents"], json!([]));

        // Fallback: list truthy bukan array, elemen null, agentDir relatif.
        for raw in [
            r#"{"agents":{"list":{"0":{"id":"a"}}}}"#,
            r#"{"agents":{"list":[null]}}"#,
            r#"{"agents":{"list":["x"]}}"#,
            r#"{"agents":{"list":[{"id":"a","agentDir":"relative/dir"}]}}"#,
        ] {
            std::fs::write(&settings_path, raw).unwrap();
            assert_eq!(openclaw_settings_response(&home, false), None, "raw={raw}");
        }
        std::fs::write(&settings_path, r#"{"x":1.0}"#).unwrap();
        assert_eq!(openclaw_settings_response(&home, false), None);
        std::fs::write(&settings_path, [0xff, 0xfe]).unwrap();
        assert_eq!(openclaw_settings_response(&home, false), None);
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

    #[test]
    fn codex_settings_output_dan_raw_config() {
        let home = std::env::temp_dir().join(format!("yur-codex-test-{}", std::process::id()));
        let config_path = codex_config_path(&home);
        let _ = std::fs::remove_dir_all(&home);

        let v = codex_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"config":null,"message":"Codex CLI is not installed"}"#
        );

        // which true tanpa file -> config null, hasYurRouter false.
        let v = codex_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"config":null,"hasYurRouter":false,"configPath":"{}"}}"#,
                config_path.to_str().unwrap()
            )
        );

        std::fs::create_dir_all(config_path.parent().unwrap()).unwrap();
        // String kosong -> config "", hasYurRouter false (falsy di JS).
        std::fs::write(&config_path, "").unwrap();
        let v = codex_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["config"], json!(""));
        assert_eq!(v["hasYurRouter"], json!(false));

        // Substring check pada isi mentah, bukan parse TOML.
        std::fs::write(
            &config_path,
            "model = \"m\"\nmodel_provider = \"yurrouter\"\n",
        )
        .unwrap();
        let v = codex_settings_response(&home, false).unwrap();
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(
            v["config"],
            json!("model = \"m\"\nmodel_provider = \"yurrouter\"\n")
        );

        std::fs::write(&config_path, "[model_providers.yurrouter]\nname = \"x\"\n").unwrap();
        let v = codex_settings_response(&home, false).unwrap();
        assert_eq!(v["hasYurRouter"], json!(true));

        // File dihapus -> tidak terpasang lagi bila which false.
        std::fs::remove_file(&config_path).unwrap();
        let v = codex_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(false));

        // Error baca (direktori) / non-UTF8 -> fallback Node.
        std::fs::create_dir_all(&config_path).unwrap();
        assert_eq!(codex_settings_response(&home, false), None);
        std::fs::remove_dir_all(&config_path).unwrap();
        std::fs::write(&config_path, [0xff, 0xfe]).unwrap();
        assert_eq!(codex_settings_response(&home, false), None);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn deepseek_tui_parser_dan_output() {
        let home = std::env::temp_dir().join(format!("yur-deepseek-test-{}", std::process::id()));
        let config_path = deepseek_config_path(&home);
        let _ = std::fs::remove_dir_all(&home);

        let v = deepseek_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"settings":null,"message":"DeepSeek TUI is not installed"}"#
        );

        // which true tanpa file -> settings {}.
        let v = deepseek_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"settings":{{}},"hasYurRouter":false,"configPath":"{}"}}"#,
                config_path.to_str().unwrap()
            )
        );

        std::fs::create_dir_all(config_path.parent().unwrap()).unwrap();
        std::fs::write(
            &config_path,
            "# comment\r\nprovider = \"openai\"\r\n\r\n[providers.openai]\r\nbase_url = \"http://localhost:20129/v1\"\r\napi_key = \"k\"\r\nignored line\r\n[providers.openai]\r\nmodel = \"m\"\r\n",
        )
        .unwrap();
        let v = deepseek_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["hasYurRouter"], json!(true));
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"settings":{{"provider":"openai","providers.openai":{{"base_url":"http://localhost:20129/v1","api_key":"k","model":"m"}}}},"hasYurRouter":true,"configPath":"{}"}}"#,
                config_path.to_str().unwrap()
            )
        );

        // Urutan kunci integer-like JS + nilai unquoted + spasi NBSP/BOM.
        let parsed =
            parse_deepseek_toml("\u{feff} 10 = \"ten\"\n2 = two\nkey = \"a b\"\nsection = \"x\"\n")
                .unwrap();
        assert_eq!(
            serde_json::to_string(&js_ordered(&parsed)).unwrap(),
            r#"{"2":"two","10":"ten","key":"a b","section":"x"}"#
        );

        // Varian hasYurRouter.
        for (raw, expect) in [
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = \"http://127.0.0.1:1\"\n",
                true,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = \"http://0.0.0.0:1\"\n",
                true,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = \"http://example.com\"\n",
                false,
            ),
            (
                "provider = \"deepseek\"\n[providers.openai]\nbase_url = \"http://localhost:1\"\n",
                false,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = \"\"\n",
                false,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = local\n",
                false,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = false\n",
                false,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nbase_url = 1\n",
                false,
            ),
            (
                "provider = \"openai\"\n[providers.openai]\nother = \"x\"\n",
                false,
            ),
            (
                "[providers.openai]\nbase_url = \"http://localhost\"\n",
                false,
            ),
        ] {
            std::fs::write(&config_path, raw).unwrap();
            let v = deepseek_settings_response(&home, false).unwrap();
            assert_eq!(v["hasYurRouter"], json!(expect), "raw={raw}");
        }

        // Key/section prototipe, lone CR, U+2028, non-UTF8, direktori -> fallback.
        for raw in [
            "__proto__ = \"x\"",
            "[constructor]\nx = \"1\"",
            "[toString]\na = \"x\"",
            "provider = \"openai\"\r[providers.openai]",
            "provider = \"openai\"\u{2028}provider = \"x\"",
            // Section menimpa string truthy lalu assignment -> TypeError JS.
            "section = \"x\"\n[section]\na = \"y\"",
        ] {
            std::fs::write(&config_path, raw).unwrap();
            assert_eq!(
                deepseek_settings_response(&home, false),
                None,
                "raw={raw:?}"
            );
        }
        // Section menimpa string truthy TANPA assignment sesudahnya: tidak melempar.
        let parsed = parse_deepseek_toml("section = \"x\"\n[section]\n").unwrap();
        assert_eq!(parsed["section"], json!("x"));
        std::fs::write(&config_path, [0xff, 0xfe]).unwrap();
        assert_eq!(deepseek_settings_response(&home, false), None);
        std::fs::remove_file(&config_path).unwrap();
        std::fs::create_dir_all(&config_path).unwrap();
        assert_eq!(deepseek_settings_response(&home, false), None);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn grok_build_parser_dan_output() {
        let home = std::env::temp_dir().join(format!("yur-grok-test-{}", std::process::id()));
        let config_path = grok_build_config_path(&home);
        let _ = std::fs::remove_dir_all(&home);

        let v = grok_build_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"settings":null,"message":"Grok Build is not installed"}"#
        );

        // which true tanpa file -> teks "" -> semua null.
        let v = grok_build_settings_response(&home, true).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"settings":{{"model":null,"default":null,"subagentModels":{{"general-purpose":null,"explore":null,"plan":null}},"subagentMappings":{{"general-purpose":null,"explore":null,"plan":null}}}},"hasYurRouter":false,"configPath":"{}"}}"#,
                config_path.to_str().unwrap()
            )
        );

        std::fs::create_dir_all(config_path.parent().unwrap()).unwrap();
        let toml = "[models]\r\ndefault = \"yurrouter\"\r\n[model.yurrouter]\r\nmodel = \"openai/gpt\"\r\nbase_url = \"http://localhost:20129/v1\"\r\ncontext_window = 128000.0\r\napi_backend = \"chat_completions\"\r\n[subagents.models]\r\ngeneral-purpose = \"yurrouter-general-purpose\"\r\nexplore = \"lain\"\r\n[model.yurrouter-general-purpose]\r\nmodel = \"openai/mini\"\r\nbase_url = \"http://127.0.0.1:20129/v1\"\r\n";
        std::fs::write(&config_path, toml).unwrap();
        let v = grok_build_settings_response(&home, false).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"settings":{{"model":{{"model":"openai/gpt","base_url":"http://localhost:20129/v1","name":null,"api_key":null,"api_backend":"chat_completions","context_window":128000,"raw":"model = \"openai/gpt\"\r\nbase_url = \"http://localhost:20129/v1\"\r\ncontext_window = 128000.0\r\napi_backend = \"chat_completions\"\r\n"}},"default":"yurrouter","subagentModels":{{"general-purpose":{{"model":"openai/mini","base_url":"http://127.0.0.1:20129/v1","name":null,"api_key":null,"api_backend":null,"context_window":null,"raw":"model = \"openai/mini\"\r\nbase_url = \"http://127.0.0.1:20129/v1\"\r\n"}},"explore":null,"plan":null}},"subagentMappings":{{"general-purpose":"yurrouter-general-purpose","explore":"lain","plan":null}}}},"hasYurRouter":true,"configPath":"{}"}}"#,
                config_path.to_str().unwrap()
            )
        );

        // Nilai context_window dibulatkan Number JS & null bila <= 0/Infinity.
        assert_eq!(grok_context_window(Some("1.50")).unwrap(), json!(1.5));
        assert_eq!(grok_context_window(Some("0")).unwrap(), Value::Null);
        assert_eq!(grok_context_window(None).unwrap(), Value::Null);
        assert_eq!(
            grok_context_window(Some(&"9".repeat(400))).unwrap(),
            Value::Null
        );
        // 1e21 -> format serde sama dengan JSON.stringify JS ("1e+21").
        assert_eq!(
            grok_context_window(Some("1000000000000000000000")).unwrap(),
            json!(1e21)
        );

        // Section pertama menang; `[` di tengah baris bukan batas section;
        // field boleh lintas baris sampai kutip penutup.
        let parsed = parse_grok_build_config(
            "[model.yurrouter]\nmodel = \"first\"\n[model.yurrouter]\nmodel = \"second\"\n",
        )
        .unwrap();
        assert_eq!(parsed["model"]["model"], json!("first"));
        // `[^"]*` JS boleh lintas baris: kutip penutup pertama menang.
        let parsed = parse_grok_build_config(
            "[model.yurrouter]\nbase_url = \"a\"\nname = \"unterminated\nname = \"ok\"\n",
        )
        .unwrap();
        assert_eq!(parsed["model"]["name"], json!("unterminated\nname = "));
        let parsed = parse_grok_build_config(
            "x = \"[model.yurrouter]\"\n[model.yurrouter]\nbase_url = \"b\"\n",
        )
        .unwrap();
        assert_eq!(parsed["model"]["base_url"], json!("b"));
        let parsed = parse_grok_build_config(
            "[model.yurrouter]\nmodel = \"a[b\"\nbase_url = \"http://x\"\n[other]\n",
        )
        .unwrap();
        assert_eq!(parsed["model"]["model"], json!("a[b"));
        assert_eq!(
            parsed["model"]["raw"],
            json!("model = \"a[b\"\nbase_url = \"http://x\"\n")
        );

        // Lone CR / U+2028 / non-UTF8 / direktori -> fallback Node.
        for raw in [
            "[model.yurrouter]\rbase_url = \"x\"",
            "[model.yurrouter]\nbase_url = \"x\"\u{2028}",
            "[model.yurrouter]\nbase_url = \"x\"\u{2029}",
        ] {
            std::fs::write(&config_path, raw).unwrap();
            assert_eq!(
                grok_build_settings_response(&home, false),
                None,
                "raw={raw:?}"
            );
        }
        std::fs::write(&config_path, [0xff, 0xfe]).unwrap();
        assert_eq!(grok_build_settings_response(&home, false), None);
        std::fs::remove_file(&config_path).unwrap();
        std::fs::create_dir_all(&config_path).unwrap();
        assert_eq!(grok_build_settings_response(&home, false), None);

        // Deteksi via ~/.grok/bin/grok (bukan only config).
        std::fs::remove_dir_all(&config_path).unwrap();
        let bin_path = home.join(".grok").join("bin").join("grok");
        std::fs::create_dir_all(bin_path.parent().unwrap()).unwrap();
        std::fs::write(&bin_path, "#!/bin/sh\nexit 0\n").unwrap();
        let v = grok_build_settings_response(&home, false).unwrap();
        assert_eq!(v["installed"], json!(true));
        assert_eq!(v["hasYurRouter"], json!(false));
        std::fs::remove_dir_all(&home).ok();
    }
}
