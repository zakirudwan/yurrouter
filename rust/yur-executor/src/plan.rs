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

/// Header map JS: nilai bisa undefined (kunci ada, JSON.stringify
/// membuangnya) atau non-string dari config/runtimeTransport.
#[derive(Default)]
struct HeaderMap {
    entries: Vec<(String, Option<Value>)>,
}

impl HeaderMap {
    fn set(&mut self, name: &str, value: Option<Value>) {
        if let Some(e) = self.entries.iter_mut().find(|(n, _)| n == name) {
            e.1 = value;
        } else {
            self.entries.push((name.to_string(), value));
        }
    }
    fn set_str(&mut self, name: &str, value: Option<String>) {
        self.set(name, value.map(Value::String));
    }
    fn get(&self, name: &str) -> Option<&Value> {
        self.entries
            .iter()
            .find(|(n, _)| n == name)
            .and_then(|(_, v)| v.as_ref())
    }
    fn get_str(&self, name: &str) -> Option<&str> {
        self.get(name).and_then(|v| v.as_str())
    }
    fn truthy(&self, name: &str) -> bool {
        is_truthy(self.get(name))
    }
    fn delete(&mut self, name: &str) {
        self.entries.retain(|(n, _)| n != name);
    }
    fn to_value(&self) -> Value {
        // Urutan kunci objek JS: integer-like naik dulu, sisanya urutan sisip.
        let mut entries: Vec<&(String, Option<Value>)> =
            self.entries.iter().filter(|(_, v)| v.is_some()).collect();
        entries.sort_by_key(|(n, _)| {
            n.parse::<u32>()
                .ok()
                .filter(|i| {
                    *i < u32::MAX
                        && n.bytes().all(|b| b.is_ascii_digit())
                        && !(n.len() > 1 && n.starts_with('0'))
                })
                .map(|i| (0u8, i))
                .unwrap_or((1, 0))
        });
        let mut obj = Obj::new();
        for (n, v) in entries {
            obj.insert(n.clone(), v.clone().unwrap());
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
    )?;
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

fn compat_base_url<'a>(ctx: &Ctx<'a>, fallback: &'a str) -> Result<&'a str, String> {
    match get(psd(ctx), "baseUrl").filter(|v| is_truthy(Some(v))) {
        None => Ok(fallback),
        Some(Value::String(s)) => Ok(s),
        Some(_) => Err("baseUrl.replace is not a function".to_string()),
    }
}

/// String.replace(needle, replacement) pola $ JS: $$, $&, $`, $'.
fn js_replace_dollar(haystack: &str, needle: &str, replacement: &str) -> String {
    let Some(idx) = haystack.find(needle) else {
        return haystack.to_string();
    };
    let mut out = String::from(&haystack[..idx]);
    let mut chars = replacement.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '$' {
            match chars.peek() {
                Some('$') => {
                    chars.next();
                    out.push('$');
                }
                Some('&') => {
                    chars.next();
                    out.push_str(needle);
                }
                Some('`') => {
                    chars.next();
                    out.push_str(&haystack[..idx]);
                }
                Some('\'') => {
                    chars.next();
                    out.push_str(&haystack[idx + needle.len()..]);
                }
                _ => out.push('$'),
            }
        } else {
            out.push(c);
        }
    }
    out.push_str(&haystack[idx + needle.len()..]);
    out
}

fn build_url(ctx: &Ctx, _url_index: usize) -> Result<String, String> {
    let rt = get(Some(ctx.credentials), "runtimeTransport");
    if let Some(base) = get(rt, "baseUrl").filter(|v| is_truthy(Some(v))) {
        if ctx.provider == "kimi"
            && is_truthy(get(Some(ctx.credentials), "apiKey"))
            && !is_truthy(get(Some(ctx.credentials), "accessToken"))
            && !base.is_string()
        {
            return Err("rt.baseUrl.replace is not a function".to_string());
        }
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
        let base = compat_base_url(ctx, OPENAI_COMPAT_BASE)?;
        let normalized = base.strip_suffix('/').unwrap_or(base);
        let path = if resolve_openai_compatible_api_type(ctx) == "responses" {
            "/responses"
        } else {
            "/chat/completions"
        };
        return Ok(format!("{normalized}{path}"));
    }
    if ctx.provider.starts_with("anthropic-compatible-") {
        let base = compat_base_url(ctx, ANTHROPIC_COMPAT_BASE)?;
        let normalized = base.strip_suffix('/').unwrap_or(base);
        return Ok(format!("{normalized}/messages"));
    }
    let base_url_value = get(Some(ctx.config), "baseUrl");
    let base_url = base_url_value.and_then(|v| v.as_str());
    if get_str(Some(ctx.config), "format") == Some("gemini") {
        let action = if ctx.stream {
            "streamGenerateContent?alt=sse"
        } else {
            "generateContent"
        };
        return Ok(format!(
            "{}/{}:{}",
            base_url
                .map(|s| s.to_string())
                .unwrap_or_else(|| js_string(base_url_value)),
            ctx.model,
            action
        ));
    }
    if let Some(suffix) = get(Some(ctx.config), "urlSuffix").filter(|v| is_truthy(Some(v))) {
        return Ok(format!(
            "{}{}",
            base_url
                .map(|s| s.to_string())
                .unwrap_or_else(|| js_string(base_url_value)),
            js_string(Some(suffix))
        ));
    }
    // JS: url?.includes(...) lalu return url apa adanya. URL non-string
    // (hilang/null/array) tidak terwakili plan string -> sinyal fallback
    // wrapper; number/objek/bool melempar di .includes persis JS.
    let url = match base_url_value {
        Some(Value::String(s)) => s.as_str(),
        Some(Value::Array(a)) => {
            if a.iter().any(|v| v.as_str() == Some("{accountId}")) {
                // JS cek accountId dulu, baru url.replace.
                if get(psd(ctx), "accountId")
                    .filter(|v| is_truthy(Some(v)))
                    .is_none()
                {
                    return Err(format!(
                        "{} requires accountId in providerSpecificData",
                        ctx.provider
                    ));
                }
                return Err("url.replace is not a function".to_string());
            }
            return Err("yur-fallback:non-string-url".to_string());
        }
        Some(v) if is_truthy(Some(v)) => {
            return Err("url?.includes is not a function".to_string());
        }
        _ => return Err("yur-fallback:non-string-url".to_string()),
    };
    if url.contains("{accountId}") {
        let account_id = get(psd(ctx), "accountId").filter(|v| is_truthy(Some(v)));
        match account_id {
            Some(id) => return Ok(js_replace_dollar(url, "{accountId}", &js_string(Some(id)))),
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

fn set_auth(
    headers: &mut HeaderMap,
    spec: Option<&Value>,
    token: Option<&Value>,
) -> Result<(), String> {
    // spec undefined: headers[spec.header] melempar persis JS.
    let spec = spec.ok_or("Cannot read properties of undefined (reading 'header')")?;
    let header = match get(Some(spec), "header") {
        Some(v) => js_string(Some(v)),
        None => "undefined".to_string(),
    };
    let scheme = get_str(Some(spec), "scheme").unwrap_or("raw");
    let value = if scheme == "bearer" {
        Some(Value::String(format!("Bearer {}", js_string(token))))
    } else {
        // raw: token apa adanya (undefined hilang di JSON, non-string tetap)
        token.cloned()
    };
    headers.set(&header, value);
    Ok(())
}

fn apply_auth(headers: &mut HeaderMap, desc: &Value, credentials: &Value) -> Result<(), String> {
    let api_key = get(Some(credentials), "apiKey").filter(|v| is_truthy(Some(v)));
    let access_token = get(Some(credentials), "accessToken").filter(|v| is_truthy(Some(v)));
    // Paritas dengan open-sse/executors/default.js applyAuth: keyless opsional
    // (mis. Kilo Gateway anonim) tidak boleh mengirim "Bearer public" /
    // "Bearer anonymous" / "Bearer undefined" — upstream menolaknya. Kredensial
    // asli tetap dikirim untuk tier berbayar.
    if is_truthy(get(Some(desc), "optional")) {
        let token = api_key.as_ref().or(access_token.as_ref());
        let is_placeholder = match token {
            None => true,
            Some(Value::String(s)) => s == "public" || s == "anonymous",
            _ => false,
        };
        if is_placeholder {
            if is_truthy(get(Some(desc), "anthropicVersion"))
                && !headers.truthy("anthropic-version")
            {
                headers.set_str("anthropic-version", Some(ANTHROPIC_API_VERSION.to_string()));
            }
            return Ok(());
        }
    }
    if is_truthy(get(Some(desc), "combined")) {
        set_auth(headers, Some(desc), api_key.or(access_token))?;
    } else if let Some(key) = api_key {
        set_auth(headers, get(Some(desc), "apiKey"), Some(key))?;
    } else if let Some(token) = access_token {
        set_auth(headers, get(Some(desc), "oauth"), Some(token))?;
    }
    if is_truthy(get(Some(desc), "anthropicVersion")) && !headers.truthy("anthropic-version") {
        headers.set_str("anthropic-version", Some(ANTHROPIC_API_VERSION.to_string()));
    }
    Ok(())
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
    let trimmed = js_trim(token);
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
            headers.set_str("X-Request-ID", Some(request_id.clone()));
            headers.set_str("X-Conversation-ID", Some(conversation_id));
            headers.set_str("X-Conversation-Request-ID", Some(request_id.clone()));
            headers.set_str("X-Conversation-Message-ID", Some(request_id));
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
                .map(js_trim)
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
            headers.set_str("X-Msh-Platform", Some("yurrouter".into()));
            headers.set_str("X-Msh-Version", Some(ctx.host("appVersion", "0.0.0")));
            headers.set_str("X-Msh-Device-Name", Some(ctx.host("hostname", "unknown")));
            headers.set_str("X-Msh-Device-Model", Some(device_model));
            headers.set_str("X-Msh-Device-Id", Some(resolved));
        }
        "minimaxHeaders" => {
            headers.set_str("x-api-key", Some("sk-xxx".into()));
            let offset = get(Some(ctx.entropy), "timezoneOffsetMinutes")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            headers.set_str("X-Mavis-Timezone-Offset", Some(js_number(offset * -60.0)));
            if !headers.truthy("X-Mavis-Session-Id") {
                let uuid = ctx.next_uuid()?;
                headers.set_str("X-Mavis-Session-Id", Some(uuid));
            }
        }
        "museHeaders" => {
            if is_truthy(get(Some(ctx.credentials), "accessToken"))
                && !is_truthy(get(Some(ctx.credentials), "apiKey"))
            {
                headers.set_str("x-api-version", Some("1.0.0".into()));
            }
        }
        "clineHeaders" => {
            let token = get(Some(ctx.credentials), "apiKey")
                .filter(|v| is_truthy(Some(v)))
                .or_else(|| get(Some(ctx.credentials), "accessToken"));
            let app_version = ctx.host("appVersion", "0.0.0");
            headers.set_str("HTTP-Referer", Some("https://cline.bot".into()));
            headers.set_str("X-Title", Some("Cline".into()));
            headers.set_str("User-Agent", Some(format!("YurRouter/{app_version}")));
            headers.set_str("X-PLATFORM", Some(ctx.host("platform", "unknown")));
            headers.set_str(
                "X-PLATFORM-VERSION",
                Some(ctx.host("nodeVersion", "unknown")),
            );
            headers.set_str("X-CLIENT-TYPE", Some("yurrouter".into()));
            headers.set_str("X-CLIENT-VERSION", Some(app_version.clone()));
            headers.set_str("X-CORE-VERSION", Some(app_version));
            headers.set_str("X-IS-MULTIROOT", Some("false".into()));
            let authorization = cline_authorization(token);
            if !authorization.is_empty() {
                headers.set_str("Authorization", Some(authorization));
            }
        }
        "kilocodeOrg" => {
            if let Some(org) = get(psd(ctx), "orgId").filter(|v| is_truthy(Some(v))) {
                headers.set("X-Kilocode-OrganizationID", Some(org.clone()));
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
            let flag = js_trim(flag);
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
    headers.set_str("Content-Type", Some("application/json".into()));
    let source_headers = if is_truthy(rt) {
        get(rt, "headers")
    } else {
        get(Some(ctx.config), "headers")
    };
    // {...headers}: string/array jadi kunci indeks, nilai apa adanya.
    for (name, value) in spread_value(source_headers) {
        headers.set(&name, Some(value));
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
    match get(Some(&desc), "hooks").filter(|v| is_truthy(Some(v))) {
        Some(Value::Array(hooks)) => {
            for hook in hooks.clone() {
                if let Some(name) = hook.as_str() {
                    run_hook(ctx, &mut headers, name)?;
                }
            }
        }
        Some(Value::String(hooks)) => {
            // for..of string: tiap char, HEADER_HOOKS[char] tidak ada.
            for ch in hooks.chars() {
                run_hook(ctx, &mut headers, &ch.to_string())?;
            }
        }
        Some(Value::Object(_)) => {
            return Err(
                "object is not iterable (cannot read property Symbol(Symbol.iterator))".to_string(),
            );
        }
        Some(other) => {
            return Err(format!("{} is not iterable", js_string(Some(other))));
        }
        None => {}
    }
    apply_auth(&mut headers, &desc, ctx.credentials)?;

    let is_claude_model = ctx.model.starts_with("claude-");
    let client_beta_value = get(get(Some(ctx.credentials), "rawHeaders"), "anthropic-beta");
    let client_beta = client_beta_value.and_then(|v| v.as_str());
    if !ctx.model.is_empty()
        && (ctx.provider == "claude"
            || (ctx.provider.starts_with("anthropic-compatible-") && is_claude_model))
    {
        let selected = select_anthropic_beta(ctx.model, body);
        headers.set_str(
            "Anthropic-Beta",
            Some(merge_anthropic_beta(&[Some(&selected), client_beta])),
        );
    } else if ctx.provider == "anthropic" && is_truthy(client_beta_value) {
        let existing = headers.get_str("Anthropic-Beta").map(|s| s.to_string());
        headers.set_str(
            "Anthropic-Beta",
            Some(merge_anthropic_beta(&[existing.as_deref(), client_beta])),
        );
    }

    if ctx.provider == "claude" && !headers.truthy("x-claude-code-session-id") {
        let token_value = get(Some(ctx.credentials), "accessToken")
            .filter(|v| is_truthy(Some(v)))
            .or_else(|| get(Some(ctx.credentials), "apiKey").filter(|v| is_truthy(Some(v))));
        let token = match token_value {
            None => "",
            Some(Value::String(t)) => t.as_str(),
            Some(_) => return Err("token.includes is not a function".to_string()),
        };
        if token.contains("sk-ant-oat") {
            if let Some(sid) =
                extract_claude_session_id_from_user_id(get(get(Some(body), "metadata"), "user_id"))
            {
                headers.set_str("x-claude-code-session-id", Some(sid));
            }
        }
    }

    if ctx.provider.starts_with("anthropic-compatible-") {
        let base_url_value = get(psd(ctx), "baseUrl").filter(|v| is_truthy(Some(v)));
        let is_official = match base_url_value {
            None => true,
            Some(Value::String(b)) => b.contains("api.anthropic.com"),
            Some(Value::Array(a)) => a.iter().any(|v| v.as_str() == Some("api.anthropic.com")),
            Some(_) => return Err("baseUrl.includes is not a function".to_string()),
        };
        if !is_official {
            if let Some(api_key) =
                get(Some(ctx.credentials), "apiKey").filter(|v| is_truthy(Some(v)))
            {
                if !headers.truthy("Authorization") {
                    headers.set_str(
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
                if headers.truthy(beta_key) && headers.get_str(beta_key).is_none() {
                    return Err("headers[betaKey].split is not a function".to_string());
                }
                if let Some(value) = headers.get_str(beta_key).map(|s| s.to_string()) {
                    let filtered: Vec<&str> = value
                        .split(',')
                        .map(js_trim)
                        .filter(|f| !f.is_empty() && *f != "claude-code-20250219")
                        .collect();
                    if filtered.is_empty() {
                        headers.delete(beta_key);
                    } else {
                        headers.set_str(beta_key, Some(filtered.join(",")));
                    }
                }
            }
        }
    }

    if ctx.stream {
        headers.set_str("Accept", Some("text/event-stream".into()));
    }
    Ok(headers.to_value())
}
