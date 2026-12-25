//! Batch API #45: GET /api/cli-tools/cowork-settings read-only
//! (docs/rust-cli-tools-cowork-spec.md). Cermin
//! src/app/api/cli-tools/cowork-settings/route.js GET: resolve root
//! `~/.config/Claude-3p` lalu `~/.config/Claude`, baca
//! `configLibrary/_meta.json` + `configLibrary/<appliedId>.json`
//! (JSONC trailing comma di-strip via regex global `,(\s*[}\]])`),
//! lalu susun ringkasan cowork (`plugins`, `localPlugins`,
//! `customPlugins`, `models`, `defaultPlugins`, `localStdioPlugins`).
//! Mutasi POST/DELETE tetap Node. Apa pun di luar subset pasti ->
//! None = fallback Node utuh.

use serde_json::{json, Map, Value};
use std::path::Path;

use crate::api::{js_ordered, js_truthy};
use crate::claude_settings::read_jsonc;
use crate::cli_profiles::home_from_env;
use crate::usage::js_number;

const NOT_INSTALLED_MESSAGE: &str = "Claude Desktop (Cowork mode) not detected";
const PROVIDER: &str = "gateway";

fn default_plugins() -> Value {
    json!([
        {
            "name": "exa",
            "title": "Exa",
            "description": "Real-time web search and code documentation",
            "url": "https://mcp.exa.ai/mcp",
            "transport": "http",
            "oauth": false,
            "toolNames": ["web_search_exa", "web_fetch_exa"],
        },
        {
            "name": "tavily",
            "title": "Tavily",
            "description": "Real-time web search optimized for LLM agents",
            "url": "https://mcp.tavily.com/mcp",
            "transport": "http",
            "oauth": true,
            "toolNames": [
                "tavily_search",
                "tavily_extract",
                "tavily_crawl",
                "tavily_map",
            ],
        },
    ])
}

fn local_stdio_plugins() -> Value {
    json!([
        {
            "name": "browsermcp",
            "title": "Browser MCP",
            "description": "Control your running Chrome (requires Chrome extension)",
            "extensionUrl": "https://chromewebstore.google.com/detail/browser-mcp-automate-your/bjfgambnhccakkhmkepdoekmckoijdlc",
            "command": "npx",
            "args": ["-y", "@browsermcp/mcp@latest"],
            "toolNames": [
                "browser_navigate",
                "browser_snapshot",
                "browser_click",
                "browser_type",
                "browser_screenshot",
                "browser_get_console_logs",
                "browser_wait",
                "browser_press_key",
                "browser_go_back",
                "browser_go_forward",
            ],
        },
    ])
}

/// Sama dengan `path.join` POSIX: base `/` tidak menghasilkan `//`.
fn display_join(base: &str, child: &str) -> String {
    if base == "/" {
        format!("/{child}")
    } else {
        format!("{base}/{child}")
    }
}

/// `getCandidateRoots()` di Linux: `~/.config/Claude-3p` lalu
/// `~/.config/Claude`. Platform lain (darwin/win32) punya daftar
/// path berbeda -> fallback Node.
fn candidate_roots(home: &Path) -> Option<Vec<(std::path::PathBuf, String)>> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let home_str = home.to_str()?;
    let dot_config = home.join(".config");
    let dot_config_display = display_join(home_str, ".config");
    let mut roots = Vec::with_capacity(2);
    for name in ["Claude-3p", "Claude"] {
        roots.push((
            dot_config.join(name),
            display_join(&dot_config_display, name),
        ));
    }
    Some(roots)
}

/// `getConfigDir()`: root pertama yang punya `configLibrary`, kalau
/// tidak ada kembali ke kandidat pertama (`resolveAppRootForRead`).
fn resolve_config_dir(home: &Path) -> Option<(std::path::PathBuf, String)> {
    let roots = candidate_roots(home)?;
    for (root, display) in &roots {
        let config_dir = root.join("configLibrary");
        if std::fs::metadata(&config_dir).is_ok() {
            return Some((config_dir, display_join(display, "configLibrary")));
        }
    }
    let (root, display) = &roots[0];
    Some((
        root.join("configLibrary"),
        display_join(display, "configLibrary"),
    ))
}

/// Akses properti JS `v?.key` untuk JSON (array/primitif tidak punya
/// properti bernama; null/undefined -> None).
fn prop<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.as_object().and_then(|m| m.get(key))
}

/// `String(v)` JS untuk nilai JSON; dipakai menyusun prefix
/// `${m.name}-` di `plugins`.
fn js_to_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.as_f64().map(js_number).unwrap_or_else(|| n.to_string()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                _ => js_to_string(Some(item)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn default_tool_names(name: Option<&str>) -> Option<Vec<Value>> {
    match name {
        Some("exa") => Some(vec![
            Value::String("web_search_exa".into()),
            Value::String("web_fetch_exa".into()),
        ]),
        Some("tavily") => Some(vec![
            Value::String("tavily_search".into()),
            Value::String("tavily_extract".into()),
            Value::String("tavily_crawl".into()),
            Value::String("tavily_map".into()),
        ]),
        _ => None,
    }
}

fn name_is_local(name: Option<&Value>) -> bool {
    matches!(name, Some(Value::String(s)) if s == "browsermcp")
}

fn url_is_bridge(url: Option<&Value>) -> bool {
    matches!(url, Some(Value::String(s)) if s.contains("/api/mcp/"))
}

fn is_custom(m: &Value) -> bool {
    js_truthy(prop(m, "custom"))
}

/// Entry `cowork.plugins`: kunci `name`/`url`/`transport` yang
/// undefined tidak ikut JSON.stringify, `oauth`/`toolNames` selalu ada.
fn managed_plugin_entry(m: &Value) -> Option<Value> {
    let name = prop(m, "name");
    let prefix = format!("{}-", js_to_string(name));
    let keys: Vec<String> = match prop(m, "toolPolicy") {
        Some(v) if js_truthy(Some(v)) => match v {
            Value::Object(_) => js_ordered(v)
                .as_object()
                .map(|o| o.keys().cloned().collect())
                .unwrap_or_default(),
            // Object.keys pada string/array bisa dicerminkan, tapi
            // toolPolicy normalnya objek; bentuk lain -> fallback Node.
            _ => return None,
        },
        _ => Vec::new(),
    };
    let mut bare: Vec<String> = Vec::new();
    for key in keys {
        let mut t = key;
        while let Some(stripped) = t.strip_prefix(prefix.as_str()) {
            t = stripped.to_string();
        }
        if !bare.contains(&t) {
            bare.push(t);
        }
    }
    let tool_names: Vec<Value> = match default_tool_names(name.and_then(Value::as_str)) {
        Some(names) => names,
        None => bare.into_iter().map(Value::String).collect(),
    };
    let mut entry = Map::new();
    if let Some(v) = prop(m, "name") {
        entry.insert("name".into(), js_ordered(v));
    }
    if let Some(v) = prop(m, "url") {
        entry.insert("url".into(), js_ordered(v));
    }
    if let Some(v) = prop(m, "transport") {
        entry.insert("transport".into(), js_ordered(v));
    }
    entry.insert("oauth".into(), json!(js_truthy(prop(m, "oauth"))));
    entry.insert("toolNames".into(), Value::Array(tool_names));
    Some(Value::Object(entry))
}

/// Entry `cowork.customPlugins`: `{ name, url, transport, custom: true }`
/// dengan properti undefined dihilangkan.
fn custom_plugin_entry(m: &Value) -> Value {
    let mut entry = Map::new();
    if let Some(v) = prop(m, "name") {
        entry.insert("name".into(), js_ordered(v));
    }
    if let Some(v) = prop(m, "url") {
        entry.insert("url".into(), js_ordered(v));
    }
    if let Some(v) = prop(m, "transport") {
        entry.insert("transport".into(), js_ordered(v));
    }
    entry.insert("custom".into(), json!(true));
    Value::Object(entry)
}

/// GET /api/cli-tools/cowork-settings. None = fallback Node utuh.
pub fn cowork_settings_response(home: &Path) -> Option<Value> {
    let roots = candidate_roots(home)?;
    let installed = roots
        .iter()
        .any(|(root, _)| std::fs::metadata(root).is_ok());
    if !installed {
        let mut out = Map::new();
        out.insert("installed".into(), json!(false));
        out.insert("config".into(), Value::Null);
        out.insert("message".into(), json!(NOT_INSTALLED_MESSAGE));
        return Some(Value::Object(out));
    }

    let (config_dir, config_dir_display) = resolve_config_dir(home)?;
    let meta = read_jsonc(&config_dir.join("_meta.json"))?;
    let meta_value = meta.unwrap_or(Value::Null);
    let applied_raw = prop(&meta_value, "appliedId");
    let applied_id: Option<String> = if js_truthy(applied_raw) {
        match applied_raw {
            Some(Value::String(s)) if !s.contains('/') && !s.contains('\0') => Some(s.clone()),
            // appliedId non-string / mengandung slash: ToString dan
            // normalisasi path.join JS tidak dicerminkan -> fallback.
            _ => return None,
        }
    } else {
        None
    };

    let (config, config_path) = match &applied_id {
        Some(id) => {
            let parsed = read_jsonc(&config_dir.join(format!("{id}.json")))?;
            let cfg = match parsed {
                Some(v) => js_ordered(&v),
                None => Value::Null,
            };
            let path = display_join(&config_dir_display, &format!("{id}.json"));
            (cfg, Value::String(path))
        }
        None => (Value::Null, Value::Null),
    };

    let base_url_raw = prop(&config, "inferenceGatewayBaseUrl");
    let base_url = if js_truthy(base_url_raw) {
        base_url_raw.cloned().unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let provider = match prop(&config, "inferenceProvider") {
        Some(v) if js_truthy(Some(v)) => v.clone(),
        _ => Value::Null,
    };
    let has_yur = matches!(
        prop(&config, "inferenceProvider"),
        Some(Value::String(s)) if s == PROVIDER
    ) && js_truthy(Some(&base_url));

    let models: Vec<Value> = match prop(&config, "inferenceModels") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|m| {
                let mapped = match m {
                    Value::String(s) => Some(Value::String(s.clone())),
                    _ => prop(m, "name").cloned(),
                };
                mapped.filter(|v| js_truthy(Some(v)))
            })
            .collect(),
        _ => Vec::new(),
    };

    let managed_mcp: Vec<Value> = match prop(&config, "managedMcpServers") {
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    };
    if managed_mcp.iter().any(Value::is_null) {
        // `m.name` pada elemen null melempar TypeError -> route JS 500.
        return None;
    }

    let mut active_local = Vec::new();
    let mut active_custom = Vec::new();
    let mut plugins = Vec::new();
    for m in &managed_mcp {
        let name_local = name_is_local(prop(m, "name"));
        let bridge = url_is_bridge(prop(m, "url"));
        let custom = is_custom(m);
        if name_local && bridge {
            if let Some(name) = prop(m, "name") {
                active_local.push(name.clone());
            }
        }
        if custom || (!name_local && bridge) {
            active_custom.push(custom_plugin_entry(m));
        }
        if !custom && !(name_local && bridge) {
            plugins.push(managed_plugin_entry(m)?);
        }
    }

    let mut cowork = Map::new();
    cowork.insert(
        "appliedId".into(),
        match &applied_id {
            Some(id) => Value::String(id.clone()),
            None => Value::Null,
        },
    );
    cowork.insert("baseUrl".into(), base_url);
    cowork.insert("models".into(), Value::Array(models));
    cowork.insert("provider".into(), provider);
    cowork.insert("plugins".into(), Value::Array(plugins));
    cowork.insert("localPlugins".into(), Value::Array(active_local));
    cowork.insert("customPlugins".into(), Value::Array(active_custom));

    let mut out = Map::new();
    out.insert("installed".into(), json!(true));
    out.insert("config".into(), config);
    out.insert("hasYurRouter".into(), json!(has_yur));
    out.insert("configPath".into(), config_path);
    out.insert("cowork".into(), Value::Object(cowork));
    out.insert("defaultPlugins".into(), default_plugins());
    out.insert("localStdioPlugins".into(), local_stdio_plugins());
    Some(Value::Object(out))
}

/// Entry titik main: HOME dari env (POSIX absolut ternormalisasi).
pub fn cowork_route_response() -> Option<Value> {
    let home = home_from_env()?;
    cowork_settings_response(&home)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn tmp_home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yur-cowork-{}-{}-{}",
            std::process::id(),
            name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cowork_settings_parser_dan_output() {
        // Tidak terpasang.
        let home = tmp_home("none");
        let out = cowork_settings_response(&home).unwrap();
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            r#"{"installed":false,"config":null,"message":"Claude Desktop (Cowork mode) not detected"}"#
        );

        // Terpasang dengan meta + config JSONC.
        let config_dir = home.join(".config").join("Claude-3p").join("configLibrary");
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(config_dir.join("_meta.json"), r#"{"appliedId":"id-1",}"#).unwrap();
        fs::write(
            config_dir.join("id-1.json"),
            r#"{
              "inferenceProvider": "gateway",
              "inferenceGatewayBaseUrl": "http://localhost:20129/v1",
              "inferenceModels": ["a", {"name": "b"}, {"name": ""}, 3],
              "managedMcpServers": [
                {"name":"browsermcp","url":"http://localhost:20129/api/mcp/browsermcp/sse","transport":"sse","oauth":true,
                 "toolPolicy":{"browsermcp-browser_click":"allow","browser_click":"allow"}},
                {"name":"exa","url":"https://mcp.exa.ai/mcp","transport":"http",
                 "toolPolicy":{"exa-web_search_exa":"allow","web_fetch_exa":"allow"}},
                {"name":"custom-one","url":"http://localhost:20129/api/mcp/custom/sse","custom":true},
                {"name":"dup","url":"https://x/mcp","oauth":1,"toolPolicy":{"dup-a":"allow","dup-a-foo":"allow","b":"allow"}}
              ],
              "2": "integer-key",
              "1": "first"
            }"#,
        )
        .unwrap();
        let out = cowork_settings_response(&home).unwrap();
        let text = serde_json::to_string(&out).unwrap();
        assert!(text.starts_with(
            r#"{"installed":true,"config":{"1":"first","2":"integer-key","inferenceProvider":"gateway","inferenceGatewayBaseUrl":"http://localhost:20129/v1","inferenceModels":["a",{"name":"b"},{"name":""},3],"managedMcpServers":["#
        ));
        assert!(text.contains(r#""hasYurRouter":true"#));
        assert!(text.contains(&format!(
            r#""configPath":"{}/.config/Claude-3p/configLibrary/id-1.json""#,
            home.display()
        )));
        assert!(text.contains(r#""cowork":{"appliedId":"id-1","baseUrl":"http://localhost:20129/v1","models":["a","b"],"provider":"gateway""#));
        assert!(text.contains(r#""localPlugins":["browsermcp"]"#));
        assert!(text.contains(r#""customPlugins":[{"name":"custom-one","url":"http://localhost:20129/api/mcp/custom/sse","custom":true}]"#));
        assert!(text.contains(r#""toolNames":["web_search_exa","web_fetch_exa"]"#));
        assert!(text.contains(r#""toolNames":["a","a-foo","b"]"#));
        assert!(text.contains(r#""defaultPlugins":[{"name":"exa""#));
        assert!(text.contains(r#""localStdioPlugins":[{"name":"browsermcp""#));

        // Config hilang -> config null, configPath tetap.
        fs::remove_file(config_dir.join("id-1.json")).unwrap();
        let out = cowork_settings_response(&home).unwrap();
        let text = serde_json::to_string(&out).unwrap();
        assert!(text.contains(r#""config":null"#));
        assert!(text.contains(r#""hasYurRouter":false"#));
        assert!(text.contains(r#""configPath":"#));
        fs::remove_dir_all(&home).unwrap();
    }
}
