//! executor_plan: perencanaan request murni per format, meniru urutan
//! BaseExecutor.execute (buildUrl -> transformRequest -> buildHeaders)
//! tanpa I/O. Input JSON:
//! { provider, model, stream, urlIndex, config, credentials, body,
//!   capabilities: {maxOutput, longDecode}, bodyModelCapabilities,
//!   entropy: {uuids, nowMs, timezoneOffsetMinutes, host, projectId,
//!             fallbackSessionId}, thoughtSignatures }
//! `config` = transport provider dari registry (PROVIDERS[provider]),
//! `entropy` = nilai nondeterministik JS (randomUUID/Date.now/hostname)
//! yang disuplai caller supaya plan tetap fungsi murni.
//! Output { url, headers, body } atau Err(pesan error JS).

use serde_json::Value;

use crate::antigravity::{self, AgCtx};
use crate::js::*;
use crate::session::extract_claude_session_id_from_user_id;
use crate::transform::{transform_request, TransformCtx};

const ANTHROPIC_API_VERSION: &str = "2023-06-01";
const OPENAI_COMPAT_BASE: &str = "https://api.openai.com/v1";
const ANTHROPIC_COMPAT_BASE: &str = "https://api.anthropic.com/v1";
const ANTHROPIC_BETA_BASE: &[&str] = &[
    "claude-code-20250219",
    "oauth-2025-04-20",
    "interleaved-thinking-2025-05-14",
    "context-management-2025-06-27",
    "prompt-caching-scope-2026-01-05",
    "structured-outputs-2025-12-15",
    "fast-mode-2026-02-01",
    "redact-thinking-2026-02-12",
    "token-efficient-tools-2026-03-28",
];
const ANTHROPIC_BETA_HEAVY: &[&str] = &["advanced-tool-use-2025-11-20", "effort-2025-11-24"];

/// Header map JS: nilai bisa undefined (kunci ada, JSON.stringify membuangnya).
#[derive(Default)]
struct HeaderMap {
    entries: Vec<(String, Option<String>)>,
}

impl HeaderMap {
    fn set(&mut self, name: &str, value: Option<String>) {
        if let Some(e) = self.entries.iter_mut().find(|(n, _)| n == name) {
            e.1 = value;
        } else {
            self.entries.push((name.to_string(), value));
        }
    }
    fn get(&self, name: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|(n, _)| n == name)
            .and_then(|(_, v)| v.as_deref())
    }
    fn delete(&mut self, name: &str) {
        self.entries.retain(|(n, _)| n != name);
    }
    fn to_value(&self) -> Value {
        let mut obj = Obj::new();
        for (n, v) in &self.entries {
            if let Some(v) = v {
                obj.insert(n.clone(), Value::String(v.clone()));
            }
        }
        Value::Object(obj)
    }
}

struct Ctx<'a> {
    provider: &'a str,
    model: &'a str,
    stream: bool,
    config: &'a Value,
    credentials: &'a Value,
    entropy: &'a Value,
    uuid_cursor: usize,
}

impl Ctx<'_> {
    fn next_uuid(&mut self) -> Result<String, String> {
        let uuids = get(Some(self.entropy), "uuids").and_then(|u| u.as_array());
        let uuid = uuids
            .and_then(|a| a.get(self.uuid_cursor))
            .and_then(|v| v.as_str())
            .ok_or("nondeterministic uuid: supply entropy.uuids")?
            .to_string();
        self.uuid_cursor += 1;
        Ok(uuid)
    }
    fn host(&self, key: &str, default: &str) -> String {
        get(get(Some(self.entropy), "host"), key)
            .and_then(|v| v.as_str())
            .unwrap_or(default)
            .to_string()
    }
}

pub fn executor_plan(input: &Value) -> Result<Value, String> {
    let provider = get_str(Some(input), "provider").unwrap_or("");
    let model = get_str(Some(input), "model").unwrap_or("");
    let stream = get(Some(input), "stream") == Some(&Value::Bool(true));
    let url_index = get(Some(input), "urlIndex")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as usize;
    let empty = Value::Object(Obj::new());
    let config = get(Some(input), "config").unwrap_or(&empty);
    let credentials = get(Some(input), "credentials").unwrap_or(&empty);
    let entropy = get(Some(input), "entropy").unwrap_or(&empty);
    let body = get(Some(input), "body").cloned().unwrap_or(Value::Null);
    let format = get_str(Some(config), "format").unwrap_or("");

    if provider == "antigravity" || provider == "agy" || format == "antigravity" {
        let long_decode = get(get(Some(input), "bodyModelCapabilities"), "longDecode")
            == Some(&Value::Bool(true));
        let thought_signatures = get(Some(input), "thoughtSignatures").unwrap_or(&empty);
        let ctx = AgCtx {
            model,
            stream,
            url_index,
            config,
            credentials,
            entropy,
            long_decode,
            thought_signatures,
        };
        let url = antigravity::build_url(&ctx);
        let transformed = antigravity::transform_request(&ctx, body)?;
        let headers = antigravity::build_headers(&ctx);
        return Ok(obj_of(vec![
            ("url", Value::String(url)),
            ("headers", headers),
            ("body", transformed),
        ]));
    }

    let mut ctx = Ctx {
        provider,
        model,
        stream,
        config,
        credentials,
        entropy,
        uuid_cursor: 0,
    };
    let url = build_url(&ctx, url_index)?;
    let url_index0 = build_url(&ctx, 0)?;
    let max_output = get(get(Some(input), "capabilities"), "maxOutput").and_then(|v| v.as_f64());
    let transformed = transform_request(
        &TransformCtx {
            provider,
            model,
            stream,
            credentials,
            config,
            max_output,
            url_index0: &url_index0,
        },
        body,
    );
    let headers = build_headers(&mut ctx, &transformed)?;
    Ok(obj_of(vec![
        ("url", Value::String(url)),
        ("headers", headers),
        ("body", transformed),
    ]))
}

fn psd<'a>(ctx: &Ctx<'a>) -> Option<&'a Value> {
    get(Some(ctx.credentials), "providerSpecificData")
}

fn resolve_openai_compatible_api_type(ctx: &Ctx) -> &'static str {
    match get_str(psd(ctx), "apiType") {
        Some("chat") => "chat",
        Some("responses") => "responses",
        _ => {
            if ctx.provider.contains("responses") {
                "responses"
            } else {
                "chat"
            }
        }
    }
}

fn build_url(ctx: &Ctx, _url_index: usize) -> Result<String, String> {
    let rt = get(Some(ctx.credentials), "runtimeTransport");
    if let Some(base) = get(rt, "baseUrl").filter(|v| is_truthy(Some(v))) {
        let base = js_string(Some(base));
        if ctx.provider == "kimi"
            && is_truthy(get(Some(ctx.credentials), "apiKey"))
            && !is_truthy(get(Some(ctx.credentials), "accessToken"))
        {
            return Ok(base
                .replacen(
                    "https://api.kimi.com/coding/v1/chat/completions",
                    "https://api.moonshot.ai/v1/chat/completions",
                    1,
                )
                .replacen(
                    "https://api.kimi.com/coding/v1/messages",
                    "https://api.moonshot.ai/anthropic/v1/messages",
                    1,
                )
                .replacen(
                    "https://api.kimi.com/coding/v1/responses",
                    "https://api.moonshot.ai/v1/responses",
                    1,
                ));
        }
        return Ok(match get(rt, "urlSuffix").filter(|v| is_truthy(Some(v))) {
            Some(suffix) => format!("{base}{}", js_string(Some(suffix))),
            None => base,
        });
    }
    if ctx.provider.starts_with("openai-compatible-") {
        let base = get_str(psd(ctx), "baseUrl")
            .filter(|s| !s.is_empty())
            .unwrap_or(OPENAI_COMPAT_BASE);
        let normalized = base.strip_suffix('/').unwrap_or(base);
        let path = if resolve_openai_compatible_api_type(ctx) == "responses" {
            "/responses"
        } else {
            "/chat/completions"
        };
        return Ok(format!("{normalized}{path}"));
    }
    if ctx.provider.starts_with("anthropic-compatible-") {
        let base = get_str(psd(ctx), "baseUrl")
            .filter(|s| !s.is_empty())
            .unwrap_or(ANTHROPIC_COMPAT_BASE);
        let normalized = base.strip_suffix('/').unwrap_or(base);
        return Ok(format!("{normalized}/messages"));
    }
    let base_url = get_str(Some(ctx.config), "baseUrl");
    if get_str(Some(ctx.config), "format") == Some("gemini") {
        let action = if ctx.stream {
            "streamGenerateContent?alt=sse"
        } else {
            "generateContent"
        };
        return Ok(format!(
            "{}/{}:{}",
            base_url.unwrap_or("undefined"),
            ctx.model,
            action
        ));
    }
    if let Some(suffix) = get(Some(ctx.config), "urlSuffix").filter(|v| is_truthy(Some(v))) {
        return Ok(format!(
            "{}{}",
            base_url.unwrap_or("undefined"),
            js_string(Some(suffix))
        ));
    }
    let url = base_url.ok_or_else(|| format!("{} has no baseUrl in config", ctx.provider))?;
    if url.contains("{accountId}") {
        let account_id = get(psd(ctx), "accountId").filter(|v| is_truthy(Some(v)));
        match account_id {
            Some(id) => return Ok(url.replacen("{accountId}", &js_string(Some(id)), 1)),
            None => {
                return Err(format!(
                    "{} requires accountId in providerSpecificData",
                    ctx.provider
                ))
            }
        }
    }
    Ok(url.to_string())
}

fn set_auth(headers: &mut HeaderMap, spec: &Value, token: Option<&Value>) {
    let header = get_str(Some(spec), "header").unwrap_or("Authorization");
    let scheme = get_str(Some(spec), "scheme").unwrap_or("raw");
    let value = if scheme == "bearer" {
        Some(format!("Bearer {}", js_string(token)))
    } else {
        token.map(|t| js_string(Some(t)))
    };
    headers.set(header, value);
}

fn apply_auth(headers: &mut HeaderMap, desc: &Value, credentials: &Value) {
    let api_key = get(Some(credentials), "apiKey").filter(|v| is_truthy(Some(v)));
    let access_token = get(Some(credentials), "accessToken").filter(|v| is_truthy(Some(v)));
    if get(Some(desc), "combined") == Some(&Value::Bool(true)) {
        set_auth(headers, desc, api_key.or(access_token));
    } else if let Some(key) = api_key {
        if let Some(spec) = get(Some(desc), "apiKey") {
            set_auth(headers, spec, Some(key));
        }
    } else if let Some(token) = access_token {
        if let Some(spec) = get(Some(desc), "oauth") {
            set_auth(headers, spec, Some(token));
        }
    }
    if get(Some(desc), "anthropicVersion") == Some(&Value::Bool(true))
        && headers.get("anthropic-version").is_none()
    {
        headers.set("anthropic-version", Some(ANTHROPIC_API_VERSION.to_string()));
    }
}

fn resolve_auth_descriptor(ctx: &Ctx) -> Value {
    if ctx.provider.starts_with("anthropic-compatible-") {
        return serde_json::json!({
            "apiKey": { "header": "x-api-key", "scheme": "raw" },
            "oauth": { "header": "Authorization", "scheme": "bearer" },
            "anthropicVersion": true
        });
    }
    if get_str(Some(ctx.config), "format") == Some("claude") {
        return serde_json::json!({
            "combined": true, "header": "x-api-key", "scheme": "raw", "anthropicVersion": true
        });
    }
    serde_json::json!({ "combined": true, "header": "Authorization", "scheme": "bearer" })
}

fn cline_authorization(token: Option<&Value>) -> String {
    let Some(token) = token.and_then(|t| t.as_str()) else {
        return String::new();
    };
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let access = if starts_with_ci(trimmed, "workos:") {
        trimmed.to_string()
    } else if is_workos_jwt(trimmed) {
        format!("workos:{trimmed}")
    } else {
        trimmed.to_string()
    };
    format!("Bearer {access}")
}

/// /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/
fn is_workos_jwt(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("eyJ") else {
        return false;
    };
    let Some((a, b)) = rest.split_once('.') else {
        return false;
    };
    let ok = |part: &str| {
        !part.is_empty()
            && part
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .count()
                > 0
    };
    ok(a)
        && a.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        && ok(b)
}

fn run_hook(ctx: &mut Ctx, headers: &mut HeaderMap, hook: &str) -> Result<(), String> {
    match hook {
        "codebuddyHeaders" => {
            let request_id = ctx.next_uuid()?;
            let conversation_id = ctx.next_uuid()?;
            headers.set("X-Request-ID", Some(request_id.clone()));
            headers.set("X-Conversation-ID", Some(conversation_id));
            headers.set("X-Conversation-Request-ID", Some(request_id.clone()));
            headers.set("X-Conversation-Message-ID", Some(request_id));
        }
        "kimiHeaders" => {
            let platform = ctx.host("platform", "linux");
            let arch = ctx.host("arch", "x64");
            let device_model = match platform.as_str() {
                "darwin" => format!("macOS {arch}"),
                "win32" => format!("Windows {arch}"),
                "linux" => format!("Linux {arch}"),
                other => format!("{other} {arch}"),
            };
            let device_id = get_str(psd(ctx), "deviceId")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
            let resolved = match device_id {
                Some(id) => id,
                None => {
                    let now = get(Some(ctx.entropy), "nowMs")
                        .and_then(|v| v.as_i64())
                        .ok_or("nondeterministic kimi device id: supply entropy.nowMs")?;
                    format!("kimi-{now}")
                }
            };
            headers.set("X-Msh-Platform", Some("yurrouter".into()));
            headers.set("X-Msh-Version", Some(ctx.host("appVersion", "0.0.0")));
            headers.set("X-Msh-Device-Name", Some(ctx.host("hostname", "unknown")));
            headers.set("X-Msh-Device-Model", Some(device_model));
            headers.set("X-Msh-Device-Id", Some(resolved));
        }
        "minimaxHeaders" => {
            headers.set("x-api-key", Some("sk-xxx".into()));
            let offset = get(Some(ctx.entropy), "timezoneOffsetMinutes")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            headers.set("X-Mavis-Timezone-Offset", Some(js_number(offset * -60.0)));
            if headers.get("X-Mavis-Session-Id").is_none() {
                let uuid = ctx.next_uuid()?;
                headers.set("X-Mavis-Session-Id", Some(uuid));
            }
        }
        "museHeaders" => {
            if is_truthy(get(Some(ctx.credentials), "accessToken"))
                && !is_truthy(get(Some(ctx.credentials), "apiKey"))
            {
                headers.set("x-api-version", Some("1.0.0".into()));
            }
        }
        "clineHeaders" => {
            let token = get(Some(ctx.credentials), "apiKey")
                .filter(|v| is_truthy(Some(v)))
                .or_else(|| get(Some(ctx.credentials), "accessToken"));
            let app_version = ctx.host("appVersion", "0.0.0");
            headers.set("HTTP-Referer", Some("https://cline.bot".into()));
            headers.set("X-Title", Some("Cline".into()));
            headers.set("User-Agent", Some(format!("YurRouter/{app_version}")));
            headers.set("X-PLATFORM", Some(ctx.host("platform", "unknown")));
            headers.set(
                "X-PLATFORM-VERSION",
                Some(ctx.host("nodeVersion", "unknown")),
            );
            headers.set("X-CLIENT-TYPE", Some("yurrouter".into()));
            headers.set("X-CLIENT-VERSION", Some(app_version.clone()));
            headers.set("X-CORE-VERSION", Some(app_version));
            headers.set("X-IS-MULTIROOT", Some("false".into()));
            let authorization = cline_authorization(token);
            if !authorization.is_empty() {
                headers.set("Authorization", Some(authorization));
            }
        }
        "kilocodeOrg" => {
            if let Some(org) = get(psd(ctx), "orgId").filter(|v| is_truthy(Some(v))) {
                headers.set("X-Kilocode-OrganizationID", Some(js_string(Some(org))));
            }
        }
        _ => {} // HEADER_HOOKS[hook]?.() — hook tak dikenal diabaikan JS
    }
    Ok(())
}

fn select_anthropic_beta(model: &str, body: &Value) -> String {
    let summarized = get_str(get(Some(body), "thinking"), "display") == Some("summarized");
    let mut flags: Vec<&str> = ANTHROPIC_BETA_BASE
        .iter()
        .filter(|f| **f != "redact-thinking-2026-02-12" || !summarized)
        .copied()
        .collect();
    if model.starts_with("claude-opus") || model.starts_with("claude-sonnet") {
        flags.extend(ANTHROPIC_BETA_HEAVY);
    }
    flags.join(",")
}

fn merge_anthropic_beta(values: &[Option<&str>]) -> String {
    let mut out: Vec<String> = Vec::new();
    for value in values.iter().flatten() {
        for flag in value.split(',') {
            let flag = flag.trim();
            if !flag.is_empty() && !out.iter().any(|f| f == flag) {
                out.push(flag.to_string());
            }
        }
    }
    out.join(",")
}

fn build_headers(ctx: &mut Ctx, body: &Value) -> Result<Value, String> {
    let rt = get(Some(ctx.credentials), "runtimeTransport");
    let mut headers = HeaderMap::default();
    headers.set("Content-Type", Some("application/json".into()));
    let source_headers = if rt.is_some() {
        get(rt, "headers")
    } else {
        get(Some(ctx.config), "headers")
    };
    if let Some(obj) = source_headers.and_then(|h| h.as_object()) {
        for (name, value) in obj {
            headers.set(name, Some(js_string(Some(value))));
        }
    }
    let desc = get(rt, "auth")
        .filter(|v| is_truthy(Some(v)))
        .cloned()
        .or_else(|| {
            get(Some(ctx.config), "auth")
                .filter(|v| is_truthy(Some(v)))
                .cloned()
        })
        .unwrap_or_else(|| resolve_auth_descriptor(ctx));
    if let Some(hooks) = get(Some(&desc), "hooks")
        .and_then(|h| h.as_array())
        .cloned()
    {
        for hook in &hooks {
            if let Some(name) = hook.as_str() {
                run_hook(ctx, &mut headers, name)?;
            }
        }
    }
    apply_auth(&mut headers, &desc, ctx.credentials);

    let is_claude_model = ctx.model.starts_with("claude-");
    let client_beta = get_str(get(Some(ctx.credentials), "rawHeaders"), "anthropic-beta");
    if !ctx.model.is_empty()
        && (ctx.provider == "claude"
            || (ctx.provider.starts_with("anthropic-compatible-") && is_claude_model))
    {
        let selected = select_anthropic_beta(ctx.model, body);
        headers.set(
            "Anthropic-Beta",
            Some(merge_anthropic_beta(&[Some(&selected), client_beta])),
        );
    } else if ctx.provider == "anthropic" && client_beta.map(|b| !b.is_empty()).unwrap_or(false) {
        let existing = headers.get("Anthropic-Beta").map(|s| s.to_string());
        headers.set(
            "Anthropic-Beta",
            Some(merge_anthropic_beta(&[existing.as_deref(), client_beta])),
        );
    }

    if ctx.provider == "claude" && headers.get("x-claude-code-session-id").is_none() {
        let token = get_str(Some(ctx.credentials), "accessToken")
            .filter(|s| !s.is_empty())
            .or_else(|| get_str(Some(ctx.credentials), "apiKey"))
            .unwrap_or("");
        if token.contains("sk-ant-oat") {
            if let Some(sid) =
                extract_claude_session_id_from_user_id(get(get(Some(body), "metadata"), "user_id"))
            {
                headers.set("x-claude-code-session-id", Some(sid));
            }
        }
    }

    if ctx.provider.starts_with("anthropic-compatible-") {
        let base_url = get_str(psd(ctx), "baseUrl").unwrap_or("");
        let is_official = base_url.is_empty() || base_url.contains("api.anthropic.com");
        if !is_official {
            if let Some(api_key) =
                get(Some(ctx.credentials), "apiKey").filter(|v| is_truthy(Some(v)))
            {
                if headers.get("Authorization").is_none() {
                    headers.set(
                        "Authorization",
                        Some(format!("Bearer {}", js_string(Some(api_key)))),
                    );
                }
            }
            for name in [
                "anthropic-dangerous-direct-browser-access",
                "Anthropic-Dangerous-Direct-Browser-Access",
                "x-app",
                "X-App",
            ] {
                headers.delete(name);
            }
            for beta_key in ["anthropic-beta", "Anthropic-Beta"] {
                if let Some(value) = headers.get(beta_key).map(|s| s.to_string()) {
                    let filtered: Vec<&str> = value
                        .split(',')
                        .map(|s| s.trim())
                        .filter(|f| !f.is_empty() && *f != "claude-code-20250219")
                        .collect();
                    if filtered.is_empty() {
                        headers.delete(beta_key);
                    } else {
                        headers.set(beta_key, Some(filtered.join(",")));
                    }
                }
            }
        }
    }

    if ctx.stream {
        headers.set("Accept", Some("text/event-stream".into()));
    }
    Ok(headers.to_value())
}
