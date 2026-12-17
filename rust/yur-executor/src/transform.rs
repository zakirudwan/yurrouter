//! DefaultExecutor.transformRequest (open-sse/executors/default.js):
//! Nous attribution -> json_schema fallback -> stream_options/client_metadata
//! -> stripUnsupportedParams (translator/concerns/paramSupport.js)
//! -> injectReasoningContent (utils/reasoningContentInjector.js).

use serde_json::Value;

use crate::js::*;

const NOUS_HOSTNAME: &str = "inference-api.nousresearch.com";
const NOUS_PATH: &str = "/v1/chat/completions";
const NOUS_TAGS: [&str; 3] = ["product=yurrouter", "client=yurrouter", "user=yurrouter"];

pub struct TransformCtx<'a> {
    pub provider: &'a str,
    pub model: &'a str,
    pub stream: bool,
    pub credentials: &'a Value,
    pub config: &'a Value,
    pub max_output: Option<f64>,
    /// buildUrl(model, stream, 0, credentials) — dipakai cek Nous.
    pub url_index0: &'a str,
}

pub fn transform_request(ctx: &TransformCtx, body: Value) -> Result<Value, String> {
    let transformed = apply_json_schema_fallback(ctx.provider, apply_nous_attribution(ctx, body));
    let mut transformed = transformed;
    if transformed.is_object() || transformed.is_array() {
        if let Some(obj) = as_obj_mut(&mut transformed) {
            // stream !== true && stream_options !== undefined && body.stream !== true
            let body_stream_true =
                get(Some(&Value::Object(obj.clone())), "stream") == Some(&Value::Bool(true));
            if !ctx.stream && obj.contains_key("stream_options") && !body_stream_true {
                delete(obj, "stream_options");
            }
            if is_truthy(get(get(Some(ctx.config), "quirks"), "dropClientMetadata")) {
                delete(obj, "client_metadata");
            }
        }
        strip_unsupported_params(ctx.provider, ctx.model, ctx.max_output, &mut transformed);
    }
    inject_reasoning_content(
        ctx.provider,
        ctx.model,
        get(Some(ctx.config), "reasoningInject"),
        transformed,
    )
}

fn parse_url(url: &str) -> Option<(String, String, String)> {
    // Subset WHATWG URL yang relevan untuk cek Nous: tab/newline dibuang,
    // C0/spasi tepi dipangkas, backslash = slash untuk skema spesial,
    // host lowercase, segmen dot (termasuk %2e) dinormalisasi.
    let cleaned: String = url
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .collect();
    let cleaned = cleaned.trim_matches(|c: char| (c as u32) <= 0x20);
    let (scheme, rest) = cleaned.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let rest_owned;
    let rest = if matches!(scheme.as_str(), "https" | "http" | "ws" | "wss" | "ftp") {
        rest_owned = rest.replace('\\', "/");
        &rest_owned
    } else {
        rest
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let hostport = authority.rsplit('@').next().unwrap_or(authority);
    let host = hostport
        .split(':')
        .next()
        .unwrap_or(hostport)
        .to_ascii_lowercase();
    let raw_path = path.split(['?', '#']).next().unwrap_or("/");
    let mut segments: Vec<&str> = Vec::new();
    let parts: Vec<&str> = raw_path.split('/').collect();
    for (idx, seg) in parts.iter().enumerate() {
        if idx == 0 {
            continue; // kosong sebelum slash pertama
        }
        let lower = seg.to_ascii_lowercase();
        let last = idx + 1 == parts.len();
        match lower.as_str() {
            "." | "%2e" => {
                if last {
                    segments.push("");
                }
            }
            ".." | ".%2e" | "%2e." | "%2e%2e" => {
                segments.pop();
                if last {
                    segments.push("");
                }
            }
            _ => segments.push(seg),
        }
    }
    let pathname = format!("/{}", segments.join("/"));
    Some((format!("{scheme}:"), host, pathname))
}

fn apply_nous_attribution(ctx: &TransformCtx, body: Value) -> Value {
    let api_key = get(Some(ctx.credentials), "apiKey");
    let tags_ok = matches!(
        get(Some(&body), "tags"),
        None | Some(Value::Null) | Some(Value::Array(_))
    );
    if !ctx.provider.starts_with("openai-compatible-")
        || !is_truthy(api_key)
        || !body.is_object()
        || !tags_ok
    {
        return body;
    }
    match parse_url(ctx.url_index0) {
        Some((proto, host, path))
            if proto == "https:" && host == NOUS_HOSTNAME && path == NOUS_PATH => {}
        _ => return body,
    }
    let mut tags: Vec<Value> = match get(Some(&body), "tags") {
        Some(Value::Array(a)) => a.clone(),
        _ => Vec::new(),
    };
    for fallback in NOUS_TAGS {
        let prefix = &fallback[..fallback.find('=').unwrap() + 1];
        tags.retain(|tag| match tag.as_str() {
            None => true,
            Some(t) => !t.starts_with(prefix) || !js_trim(&t[prefix.len()..]).is_empty(),
        });
        if !tags
            .iter()
            .any(|t| t.as_str().map(|s| s.starts_with(prefix)).unwrap_or(false))
        {
            tags.push(Value::String(fallback.to_string()));
        }
    }
    // [...new Set(tags)]: objek/array dedup per referensi (clone JSON
    // selalu referensi beda), primitif per nilai (1 dan 1.0 sama).
    let mut seen: Vec<Value> = Vec::new();
    for t in tags {
        let dup = !matches!(t, Value::Object(_) | Value::Array(_)) && seen.contains(&t);
        if !dup {
            seen.push(t);
        }
    }
    let mut out = body.as_object().cloned().unwrap_or_default();
    set(&mut out, "tags", Value::Array(seen));
    Value::Object(out)
}

fn apply_json_schema_fallback(provider: &str, body: Value) -> Value {
    if !provider.starts_with("openai-compatible-") {
        return body;
    }
    let rf = get(Some(&body), "response_format").cloned();
    let schema = rf
        .as_ref()
        .and_then(|r| get(Some(r), "json_schema"))
        .and_then(|j| get(Some(j), "schema"))
        .cloned();
    if get(rf.as_ref(), "type").and_then(|t| t.as_str()) != Some("json_schema")
        || !is_truthy(schema.as_ref())
    {
        return body;
    }
    let schema = schema.unwrap();
    let schema_json = js_stringify_pretty(&schema);
    let prompt = format!(
        "You must respond with valid JSON that strictly follows this JSON schema:\n```json\n{schema_json}\n```\nRespond ONLY with the JSON object, no other text."
    );
    // JS: body.messages.map(m => ({ ...m })) — entri non-objek di-spread.
    let mut messages: Vec<Value> = match get(Some(&body), "messages") {
        Some(Value::Array(a)) => a
            .iter()
            .map(|m| Value::Object(spread_value(Some(m))))
            .collect(),
        _ => Vec::new(),
    };
    let sys_idx = messages
        .iter()
        .position(|m| get_str(Some(m), "role") == Some("system"));
    match sys_idx {
        Some(i) => {
            if let Some(sys) = messages[i].as_object_mut() {
                match sys.get("content").cloned() {
                    Some(Value::String(s)) => {
                        set(sys, "content", Value::String(format!("{s}\n\n{prompt}")))
                    }
                    Some(Value::Array(mut a)) => {
                        a.push(obj_of(vec![
                            ("type", Value::String("text".into())),
                            ("text", Value::String(format!("\n\n{prompt}"))),
                        ]));
                        set(sys, "content", Value::Array(a));
                    }
                    _ => {}
                }
            }
        }
        None => messages.insert(
            0,
            obj_of(vec![
                ("role", Value::String("system".into())),
                ("content", Value::String(prompt)),
            ]),
        ),
    }
    let mut out = spread_value(Some(&body));
    set(&mut out, "messages", Value::Array(messages));
    set(
        &mut out,
        "response_format",
        obj_of(vec![("type", Value::String("json_object".into()))]),
    );
    Value::Object(out)
}

// --- stripUnsupportedParams ---
struct Rule {
    provider: Option<&'static str>,
    drop: &'static [&'static str],
    drop_message_fields: &'static [&'static str],
    rename_message_fields: &'static [(&'static str, &'static str)],
    rename_params: &'static [(&'static str, &'static str)],
    flatten_content: bool,
    clamp_to_model_max: bool,
    max_output_cap: Option<f64>,
}

const fn rule(provider: Option<&'static str>) -> Rule {
    Rule {
        provider,
        drop: &[],
        drop_message_fields: &[],
        rename_message_fields: &[],
        rename_params: &[],
        flatten_content: false,
        clamp_to_model_max: false,
        max_output_cap: None,
    }
}

type StripRule = (Rule, fn(&str) -> bool);

/// (rule, model predicate) — urutan persis STRIP_RULES JS.
fn strip_rules() -> Vec<StripRule> {
    vec![
        (
            Rule {
                drop: &["temperature"],
                ..rule(None)
            },
            |m| contains_ci(m, "claude"),
        ),
        (
            Rule {
                drop: &["temperature"],
                ..rule(Some("github"))
            },
            |m| contains_ci(m, "gpt-5.4"),
        ),
        (
            Rule {
                drop: &["thinking", "reasoning_effort"],
                ..rule(Some("github"))
            },
            |m| contains_ci(m, "claude") && !claude_opus_sonnet_46(m),
        ),
        (
            Rule {
                flatten_content: true,
                ..rule(Some("cloudflare-ai"))
            },
            |_| true,
        ),
        (
            Rule {
                clamp_to_model_max: true,
                ..rule(Some("volcengine-ark"))
            },
            |m| contains_ci(m, "glm-5"),
        ),
        (
            Rule {
                clamp_to_model_max: true,
                max_output_cap: Some(32768.0),
                ..rule(Some("volcengine-ark"))
            },
            |m| contains_ci(m, "kimi"),
        ),
        (
            Rule {
                drop_message_fields: &["reasoning_content", "reasoning", "reasoning_details"],
                ..rule(Some("groq"))
            },
            |_| true,
        ),
        (
            Rule {
                drop_message_fields: &["reasoning_content", "reasoning", "reasoning_details"],
                ..rule(Some("mistral"))
            },
            |_| true,
        ),
        (
            Rule {
                drop_message_fields: &["reasoning_content", "reasoning", "reasoning_details"],
                ..rule(Some("cerebras"))
            },
            |_| true,
        ),
        (
            Rule {
                drop: &[
                    "client_metadata",
                    "prompt_cache_key",
                    "service_tier",
                    "anthropic_beta",
                    "thinking_budget",
                    "user_id",
                    "custom_field",
                ],
                rename_message_fields: &[("reasoning", "reasoning_content")],
                ..rule(Some("nvidia"))
            },
            |_| true,
        ),
        (
            Rule {
                drop: &["response_format"],
                ..rule(Some("opencode-go"))
            },
            |m| starts_with_ci(m, "deepseek"),
        ),
        (
            Rule {
                drop: &["stop"],
                ..rule(Some("opencode-go"))
            },
            |m| ember_free(m),
        ),
        (
            Rule {
                rename_params: &[("max_tokens", "max_completion_tokens")],
                ..rule(Some("openai"))
            },
            |_| true,
        ),
    ]
}

/// /claude.*(opus|sonnet).*4\.6/i
fn claude_opus_sonnet_46(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    let Some(i) = m.find("claude") else {
        return false;
    };
    let rest = &m[i + 6..];
    let j = [rest.find("opus"), rest.find("sonnet")]
        .into_iter()
        .flatten()
        .min();
    match j {
        Some(j) => rest[j..].contains("4.6"),
        None => false,
    }
}

/// /^muse-ember-1\.1-free(?:\([^()]+\))?$/i
fn ember_free(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    if m == "muse-ember-1.1-free" {
        return true;
    }
    if let Some(rest) = m.strip_prefix("muse-ember-1.1-free(") {
        if let Some(inner) = rest.strip_suffix(')') {
            return !inner.is_empty() && !inner.contains(['(', ')']);
        }
    }
    false
}

fn clamp_number(obj: &mut Obj, key: &str, ceiling: f64) {
    if let Some(Value::Number(n)) = obj.get(key) {
        if let Some(f) = n.as_f64() {
            if f.is_finite() && f > ceiling {
                set(obj, key, serde_json::json!(ceiling as i64));
            }
        }
    }
}

pub fn strip_unsupported_params(
    provider: &str,
    model: &str,
    max_output: Option<f64>,
    body: &mut Value,
) {
    if model.is_empty() || !(body.is_object() || body.is_array()) {
        return;
    }
    for (rule, matches) in strip_rules() {
        if let Some(p) = rule.provider {
            if p != provider {
                continue;
            }
        }
        if !matches(model) {
            continue;
        }
        let Some(obj) = as_obj_mut(body) else {
            continue;
        };
        for (from, to) in rule.rename_params {
            if let Some(v) = obj.get(*from).cloned() {
                if !obj.contains_key(*to) {
                    set(obj, to, v);
                }
                delete(obj, from);
            }
        }
        for key in rule.drop {
            if obj.contains_key(*key) {
                delete(obj, key);
            }
        }
        if (!rule.rename_message_fields.is_empty() || !rule.drop_message_fields.is_empty())
            || rule.flatten_content
        {
            if let Some(Value::Array(messages)) = obj.get_mut("messages") {
                for msg in messages.iter_mut() {
                    let Some(m) = msg.as_object_mut() else {
                        continue;
                    };
                    if rule.flatten_content {
                        if let Some(Value::Array(content)) = m.get("content").cloned() {
                            let flat: String = content
                                .iter()
                                .map(|b| {
                                    if get_str(Some(b), "type") == Some("text") {
                                        get_str(Some(b), "text").unwrap_or("").to_string()
                                    } else {
                                        String::new()
                                    }
                                })
                                .collect();
                            set(m, "content", Value::String(flat));
                        }
                        continue;
                    }
                    if get_str(Some(&Value::Object(m.clone())), "role") != Some("assistant") {
                        continue;
                    }
                    for (from, to) in rule.rename_message_fields {
                        if let Some(v) = m.get(*from).cloned() {
                            let existing = m.get(*to).cloned();
                            let replace = match &existing {
                                None | Some(Value::Null) => true,
                                Some(Value::String(s)) => js_trim(s).is_empty(),
                                _ => false,
                            };
                            if replace {
                                set(m, to, v);
                            }
                            delete(m, from);
                        }
                    }
                    for key in rule.drop_message_fields {
                        if m.contains_key(*key) {
                            delete(m, key);
                        }
                    }
                }
            }
        }
        if rule.clamp_to_model_max || rule.max_output_cap.is_some() {
            let mut candidates: Vec<f64> = Vec::new();
            if rule.clamp_to_model_max {
                if let Some(c) = max_output {
                    if c.is_finite() && c > 0.0 {
                        candidates.push(c);
                    }
                }
            }
            if let Some(c) = rule.max_output_cap {
                if c.is_finite() && c > 0.0 {
                    candidates.push(c);
                }
            }
            if !candidates.is_empty() {
                let ceiling = candidates.into_iter().fold(f64::INFINITY, f64::min);
                if let Some(obj) = as_obj_mut(body) {
                    clamp_number(obj, "max_tokens", ceiling);
                    clamp_number(obj, "max_completion_tokens", ceiling);
                    clamp_number(obj, "max_output_tokens", ceiling);
                }
            }
        }
    }
}

// --- injectReasoningContent ---
pub fn inject_reasoning_content(
    provider: &str,
    model: &str,
    provider_rule: Option<&Value>,
    body: Value,
) -> Result<Value, String> {
    let model_scope: Option<&str> = if starts_with_ci(model, "kimi-") {
        Some("toolCalls")
    } else if contains_ci(model, "deepseek") {
        Some("all")
    } else {
        None
    };
    // rule ada tapi scope hilang/aneh: JS shouldInject scope !==
    // "toolCalls" berarti inject semua.
    let scope: Option<String> = if is_truthy(provider_rule) {
        Some(get_str(provider_rule, "scope").unwrap_or("all").to_string())
    } else {
        model_scope.map(|s| s.to_string())
    };
    let body = apply_deepseek_v4_pro_alias(provider, model, body);
    let Some(scope) = scope else { return Ok(body) };
    let messages_value = get(Some(&body), "messages").cloned();
    if !is_truthy(messages_value.as_ref()) {
        return Ok(body);
    }
    let Some(messages) = messages_value.as_ref().and_then(|m| m.as_array()).cloned() else {
        return Err("body.messages.map is not a function".to_string());
    };
    let messages: Vec<Value> = messages
        .into_iter()
        .map(|m| {
            if should_inject(&m, &scope) {
                let mut o = m.as_object().cloned().unwrap_or_default();
                set(&mut o, "reasoning_content", Value::String(" ".into()));
                Value::Object(o)
            } else {
                m
            }
        })
        .collect();
    let mut out = spread_value(Some(&body));
    set(&mut out, "messages", Value::Array(messages));
    Ok(Value::Object(out))
}

fn should_inject(message: &Value, scope: &str) -> bool {
    if get_str(Some(message), "role") != Some("assistant") {
        return false;
    }
    if let Some(Value::String(rc)) = get(Some(message), "reasoning_content") {
        if !rc.is_empty() {
            return false;
        }
    }
    if scope == "toolCalls" {
        return matches!(get(Some(message), "tool_calls"), Some(Value::Array(a)) if !a.is_empty());
    }
    true
}

fn apply_deepseek_v4_pro_alias(provider: &str, model: &str, body: Value) -> Value {
    let (thinking_type, effort): (&str, Option<&str>) = match model {
        "deepseek-v4-pro-max" => ("enabled", Some("max")),
        "deepseek-v4-pro-none" => ("disabled", None),
        _ => return body,
    };
    if provider != "deepseek" || !is_truthy(Some(&body)) {
        return body;
    }
    let mut out = spread_value(Some(&body));
    set(&mut out, "model", Value::String("deepseek-v4-pro".into()));
    let extra_value = get(Some(&body), "extra_body").filter(|v| is_truthy(Some(v)));
    let mut extra = spread_value(extra_value);
    let thinking_value = get(extra_value, "thinking").filter(|v| is_truthy(Some(v)));
    let mut thinking = spread_value(thinking_value);
    set(&mut thinking, "type", Value::String(thinking_type.into()));
    set(&mut extra, "thinking", Value::Object(thinking));
    set(&mut out, "extra_body", Value::Object(extra));
    match effort {
        Some(e) => set(&mut out, "reasoning_effort", Value::String(e.into())),
        None => delete(&mut out, "reasoning_effort"),
    }
    Value::Object(out)
}
