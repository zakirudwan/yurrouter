//! AntigravityExecutor (open-sse/executors/antigravity.js): buildUrl,
//! buildHeaders, transformRequest (image + standard). Entropi JS
//! (Date.now, generateProjectId, session acak) disuplai lewat input.entropy.

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::gemini_schema::{clean_json_schema_for_antigravity, normalize_gemini_contents};
use crate::js::*;
use crate::session::{resolve_session_id, to_numeric_session_id};

pub const ANTIGRAVITY_DEFAULT_SYSTEM: &str = "You are Antigravity Agent, a powerful agentic AI coding assistant designed by the Google engineering team.\nYou are pair programming with a USER to solve their coding task. The task may require creating a new codebase, modifying or debugging an existing codebase, or simply answering a question.\nThe USER will send you requests, which you must always prioritize addressing. User requests are enclosed within <USER_REQUEST> tags.";
/// ANTIGRAVITY_HEADERS["User-Agent"] saat config tanpa headers.
pub const ANTIGRAVITY_FALLBACK_UA: &str = "antigravity/hub/2.33.0 darwin/arm64";
/// config/defaultThinkingSignature.js DEFAULT_THINKING_AG_SIGNATURE
const DEFAULT_THINKING_AG_SIGNATURE: &str = "EuwGCukGAXLI2nxwZIq54WWSoL/YN0P3TsDZ7zRnLi8g0S4aVr2HUGxvaHKySuY6HAVzcE0GPGjXrytLIldxthSvfxgUlJh6Qa9Z+Oj5QZBlYdg6HaJ6yuY5R7waE6rdwBsRf7Ft2j3DJ9rMi9qhWFqApewYtPhls3VHtuvND3l8Rm09+lbAXQs6KKWEWrxNLKTBkfpMgXhRERc/TQRMZu1twAablm6/Zk1tsYRvfWKLsNbeKF+CCojJdXJKvnR/8Ouuoa+Y2Ti20hcW7aZIIjZDFYPU//k6Ybmhg69J/imbFai2ckhfLaisqdDkdoIiBJScTOUvYqP6AE9d4MsydSC+UlhIMk4hoP76R8vUSCZRMkjOaDXstf/QoVZKbt94wyRZgAJ1G0BqI8L5ow86kLpA4wJEtxsRGymOE4bKUvApveBakYDNM9APkf+LbtbzWSseGjoZcSlycF9iN8Q2XNYKRrHbv3Lr5Y8JjdH/5y/6SHkNehTEZugaeGnSPSyCTWto1kQgHpxdWmhkLfJGNUGLmue7Mesj4TSms4J33mRpYVhNB/J333FCqIP0hr/E7BkkjEn7yZ4X7SQlh+xKPurapsnHRwiKmtsilmEFrnTE9iQr+pMr6M29qqFNv1tr5yumbaJw8JW9sB15tNsRv+dW6BjNanbsKz7HCgKUBc8tGy+7YuhXzAfViyRefcjK7eZW0Fbyt7AbybJTKz78W8NH7ye6LAwzOebXpeZ4D43fNIt8bKh26qgduSQv/7o+pAflkuqHZ99YWgHQ8h8OkZFi3eOiSYjsjhdZ/czWOdoPI/OnqIldzMPF5YlrKBLFX8VhRKVmqgsmWf5PHGulHhMkVlS+XG2UIseGy69ARa93D78Gsa+1n1kJr7EEB7Rh+27vUMxVYLdz1yMSvE5nalTAlg/ZeG8+XQ0cHuAI3KbQpHW2Q++RdXfm5JzD5WdJZUU+Zn8t8UUn85BH4RxZLeE0qJikgSsKoYVBc6YhiMjhPgkR95ReimY4Z0xCJdRo1gjexOFeODZMpQF6Yxnoic7IrdgsFA3iePTbFnPp3IAM1fAThWhXJUn3QInUOTd5o1qmTmn6REbL15g/JQNl+dqUoPkhleeb2V3kjqp1okmO3wMZbPknR3S1LZNmlS72/iBQUm+n2b/RCn4PjmM2";
const MAX_ANTIGRAVITY_OUTPUT_TOKENS: f64 = 64000.0;
const GEMINI_LONG_DECODE_MAX_OUTPUT: f64 = 1048576.0;
const BLACKLIST: &[&str] = &[
    "output_config",
    "thinking",
    "reasoning_effort",
    "reasoning",
    "enable_thinking",
    "thinking_budget",
    "thinkingConfig",
];

pub struct AgCtx<'a> {
    pub model: &'a str,
    pub stream: bool,
    pub url_index: usize,
    pub config: &'a Value,
    pub credentials: &'a Value,
    pub entropy: &'a Value,
    pub long_decode: bool,
    pub thought_signatures: &'a Value,
}

fn is_image_model(model: &str) -> bool {
    contains_ci(model, "image") || contains_ci(model, "imagen")
}

pub fn build_url(ctx: &AgCtx) -> String {
    // getBaseUrls: config.baseUrls || [config.baseUrl]; string diindeks
    // per char, array kosong tetap kosong (baseUrl undefined).
    let base_urls: Vec<String> =
        match get(Some(ctx.config), "baseUrls").filter(|v| is_truthy(Some(v))) {
            Some(Value::Array(a)) => a.iter().map(|v| js_string(Some(v))).collect(),
            Some(Value::String(s)) => s.chars().map(|c| c.to_string()).collect(),
            Some(_) => Vec::new(),
            None => vec![js_string(get(Some(ctx.config), "baseUrl"))],
        };
    let base_url = base_urls
        .get(ctx.url_index)
        .or_else(|| base_urls.first())
        .cloned()
        .unwrap_or_else(|| "undefined".to_string());
    let action = if ctx.stream && !is_image_model(ctx.model) {
        "streamGenerateContent?alt=sse"
    } else {
        "generateContent"
    };
    format!("{base_url}/v1internal:{action}")
}

pub fn build_headers(ctx: &AgCtx) -> Value {
    let mut headers = Obj::new();
    set(
        &mut headers,
        "Content-Type",
        Value::String("application/json".into()),
    );
    let token = get(Some(ctx.credentials), "accessToken");
    set(
        &mut headers,
        "Authorization",
        Value::String(format!("Bearer {}", js_string(token))),
    );
    let ua = get(get(Some(ctx.config), "headers"), "User-Agent")
        .filter(|v| is_truthy(Some(v)))
        .cloned()
        .unwrap_or_else(|| Value::String(ANTIGRAVITY_FALLBACK_UA.to_string()));
    set(&mut headers, "User-Agent", ua);
    if ctx.stream {
        set(
            &mut headers,
            "Accept",
            Value::String("text/event-stream".into()),
        );
    }
    Value::Object(headers)
}

fn sanitize_function_name(name: Option<&Value>) -> Result<String, String> {
    let name = match name {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        Some(v) if is_truthy(Some(v)) => {
            return Err("name.replace is not a function".to_string());
        }
        _ => return Ok("_unknown".to_string()),
    };
    let mut s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if !s
        .chars()
        .next()
        .map(|c| c.is_ascii_alphabetic() || c == '_')
        .unwrap_or(false)
    {
        s = format!("_{s}");
    }
    // substring(0, 64) unit UTF-16; hasil sanitize ASCII semua.
    Ok(s.chars().take(64).collect())
}

fn parse_image_config(model: &str) -> Value {
    let mut aspect = "1:1".to_string();
    if let Some((w, h)) = trailing_resolution(model) {
        if w <= 16 && h <= 16 {
            aspect = format!("{w}:{h}");
        } else {
            let d = gcd(w, h);
            aspect = format!("{}:{}", w / d, h / d);
        }
    }
    obj_of(vec![("aspectRatio", Value::String(aspect))])
}

fn gcd(a: u64, b: u64) -> u64 {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

/// /(\d+)x(\d+)$/
fn trailing_resolution(model: &str) -> Option<(u64, u64)> {
    let bytes = model.as_bytes();
    let mut i = bytes.len();
    while i > 0 && bytes[i - 1].is_ascii_digit() {
        i -= 1;
    }
    if i == bytes.len() || i == 0 || bytes[i - 1] != b'x' {
        return None;
    }
    let h: u64 = model[i..].parse().ok()?;
    let mut j = i - 1;
    while j > 0 && bytes[j - 1].is_ascii_digit() {
        j -= 1;
    }
    if j == i - 1 {
        return None;
    }
    // JS regex tidak mewajibkan batas kata: "-1024x768" dan "a1024x768" sama.
    let w: u64 = model[j..i - 1].parse().ok()?;
    Some((w, h))
}

fn uuid_from_seed(seed: &str) -> String {
    let mut bytes: Vec<u8> = Sha256::digest(seed.as_bytes())[..16].to_vec();
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// /^agent\/[^/]+\/\d+\/[^/]+\/\d+$/
fn is_ide_request_id(s: &str) -> bool {
    let parts: Vec<&str> = s.split('/').collect();
    parts.len() == 5
        && parts[0] == "agent"
        && !parts[1].is_empty()
        && !parts[2].is_empty()
        && parts[2].chars().all(|c| c.is_ascii_digit())
        && !parts[3].is_empty()
        && !parts[4].is_empty()
        && parts[4].chars().all(|c| c.is_ascii_digit())
}

fn build_ide_request_id(
    ctx: &AgCtx,
    body: &Value,
    request: &Value,
    model: &str,
    request_type: &str,
) -> Result<String, String> {
    if let Some(rid) = get_str(Some(body), "requestId") {
        if is_ide_request_id(rid) {
            return Ok(rid.to_string());
        }
    }
    let session_id = get(Some(request), "sessionId")
        .filter(|v| is_truthy(Some(v)))
        .or_else(|| get(get(Some(body), "request"), "sessionId").filter(|v| is_truthy(Some(v))))
        .or_else(|| get(Some(ctx.credentials), "_clientSessionId").filter(|v| is_truthy(Some(v))))
        .or_else(|| get(Some(ctx.credentials), "connectionId").filter(|v| is_truthy(Some(v))))
        .or_else(|| get(Some(ctx.credentials), "email").filter(|v| is_truthy(Some(v))))
        .map(|v| js_string(Some(v)))
        .unwrap_or_else(|| "anonymous".to_string());
    let conversation_id = uuid_from_seed(&format!("antigravity:conversation:{session_id}"));
    let trajectory_id = uuid_from_seed(&format!(
        "antigravity:trajectory:{session_id}:{model}:{request_type}"
    ));
    let content_count = get(Some(request), "contents")
        .and_then(|c| c.as_array())
        .map(|a| a.len() as i64)
        .unwrap_or(1);
    let step = (content_count * 2 - 1).max(1);
    let now_ms = get(Some(ctx.entropy), "nowMs")
        .and_then(|v| v.as_i64())
        .ok_or("nondeterministic requestId: supply entropy.nowMs")?;
    Ok(format!(
        "agent/{conversation_id}/{now_ms}/{trajectory_id}/{step}"
    ))
}

fn project_id(ctx: &AgCtx) -> Result<Value, String> {
    if let Some(p) = get(Some(ctx.credentials), "projectId").filter(|v| is_truthy(Some(v))) {
        return Ok(p.clone());
    }
    get_str(Some(ctx.entropy), "projectId")
        .map(|s| Value::String(s.to_string()))
        .ok_or_else(|| {
            "nondeterministic projectId: supply credentials.projectId or entropy.projectId"
                .to_string()
        })
}

fn strip_blacklisted(obj: &mut Obj) {
    for key in BLACKLIST {
        delete(obj, key);
    }
}

pub fn transform_request(ctx: &AgCtx, body: Value) -> Result<Value, String> {
    let project = project_id(ctx)?;
    let mut body = body;
    if !ctx.stream {
        if body.is_null() {
            // delete body.stream_options pada null
            return Err("Cannot convert undefined or null to object".to_string());
        }
        if let Some(obj) = as_obj_mut(&mut body) {
            delete(obj, "stream_options");
        }
    }

    if is_image_model(ctx.model) {
        return transform_image(ctx, &body, &project);
    }
    if body.is_null() {
        // destrukturisasi body.request (non-optional) di bawah
        return Err("Cannot read properties of null (reading 'request')".to_string());
    }

    // sessionId
    let raw_session: Value =
        match get(get(Some(&body), "request"), "sessionId").filter(|v| is_truthy(Some(v))) {
            Some(v) => v.clone(),
            None => {
                let headers = get(Some(ctx.credentials), "rawHeaders");
                let fallback = get_str(Some(ctx.entropy), "fallbackSessionId");
                Value::String(resolve_session_id(headers, &body, fallback)?)
            }
        };
    let session_id: Value = match to_numeric_session_id(&raw_session) {
        Some(n) => Value::String(n),
        None => raw_session.clone(),
    };

    // contents: role functionResponse -> user, strip thought, backfill signature
    let contents_value = get(get(Some(&body), "request"), "contents")
        .filter(|v| is_truthy(Some(v)))
        .cloned();
    let raw_contents: Vec<Value> = match &contents_value {
        None => Vec::new(),
        Some(Value::Array(a)) => a.clone(),
        Some(_) => {
            return Err("((intermediate value) || []).map is not a function".to_string());
        }
    };
    // body.model || model: nilai truthy non-string melempar di
    // getCapabilitiesForModel (model.includes), kecuali array.
    let body_model_value = get(Some(&body), "model")
        .filter(|v| is_truthy(Some(v)))
        .cloned();
    let body_model: Value = match &body_model_value {
        Some(Value::String(s)) => Value::String(s.clone()),
        Some(Value::Array(_)) => return Err("yur-fallback:model-type".to_string()),
        Some(_) => return Err("model.includes is not a function".to_string()),
        None => Value::String(ctx.model.to_string()),
    };
    let mut mapped: Vec<Value> = Vec::new();
    for c in &raw_contents {
        if c.is_null() {
            return Err("Cannot read properties of null (reading 'role')".to_string());
        }
        let mut role = get(Some(c), "role").cloned();
        let parts_value = get(Some(c), "parts").filter(|v| is_truthy(Some(v)));
        let parts_arr: Option<Vec<Value>> = match parts_value {
            None => None,
            Some(Value::Array(a)) => Some(a.clone()),
            Some(_) => return Err("c.parts?.some is not a function".to_string()),
        };
        if let Some(parts) = &parts_arr {
            // c.parts?.some(p => p.functionResponse): berhenti di temuan
            // pertama; part null sebelum itu melempar.
            for p in parts {
                if p.is_null() {
                    return Err(
                        "Cannot read properties of null (reading 'functionResponse')".to_string(),
                    );
                }
                if is_truthy(get(Some(p), "functionResponse")) {
                    role = Some(Value::String("user".into()));
                    break;
                }
            }
        }
        let filtered: Option<Vec<Value>> = match &parts_arr {
            None => None,
            Some(parts) => {
                let mut out = Vec::new();
                for p in parts {
                    if p.is_null() {
                        return Err(
                            "Cannot read properties of null (reading 'thought')".to_string()
                        );
                    }
                    if is_truthy(get(Some(p), "thought"))
                        && !is_truthy(get(Some(p), "functionCall"))
                    {
                        continue;
                    }
                    if is_truthy(get(Some(p), "thoughtSignature"))
                        && !is_truthy(get(Some(p), "functionCall"))
                        && !is_truthy(get(Some(p), "text"))
                    {
                        continue;
                    }
                    out.push(p.clone());
                }
                Some(out)
            }
        };
        let modified: Option<Vec<Value>> = filtered.as_ref().map(|parts| {
            let mut first_seen = false;
            parts
                .iter()
                .map(|p| {
                    if !is_truthy(get(Some(p), "functionCall")) {
                        return p.clone();
                    }
                    let call_id = get(get(Some(p), "functionCall"), "id").and_then(|v| v.as_str());
                    let cached = call_id.and_then(|id| {
                        get(Some(ctx.thought_signatures), id)
                            .filter(|v| is_truthy(Some(v)))
                            .cloned()
                    });
                    let existing = get(Some(p), "thoughtSignature")
                        .filter(|v| is_truthy(Some(v)))
                        .cloned();
                    let call_sig = existing.clone().or_else(|| cached.clone()).or_else(|| {
                        if !first_seen {
                            Some(Value::String(DEFAULT_THINKING_AG_SIGNATURE.into()))
                        } else {
                            None
                        }
                    });
                    first_seen = true;
                    if let Some(sig) = call_sig {
                        let mut o = spread_value(Some(p));
                        set(&mut o, "thoughtSignature", sig);
                        return Value::Object(o);
                    }
                    if existing.is_some() && cached.is_none() {
                        let mut o = spread_value(Some(p));
                        delete(&mut o, "thoughtSignature");
                        return Value::Object(o);
                    }
                    p.clone()
                })
                .collect()
        });
        let mut o = spread_value(Some(c));
        match role {
            Some(r) => set(&mut o, "role", r),
            None => delete(&mut o, "role"),
        }
        let parts_final = modified.or(filtered).unwrap_or_default();
        set(&mut o, "parts", Value::Array(parts_final));
        mapped.push(Value::Object(o));
    }
    let contents = normalize_gemini_contents(&mapped, ctx.model);

    // tools: merge groups, sanitize names, clean schemas
    let mut tools: Option<Value> = get(get(Some(&body), "request"), "tools").cloned();
    let merge_groups: Option<Vec<Value>> = match &tools {
        Some(Value::Array(groups)) if !groups.is_empty() => Some(groups.clone()),
        Some(Value::String(s)) if !s.is_empty() => {
            Some(s.chars().map(|c| Value::String(c.to_string())).collect())
        }
        _ => None,
    };
    if let Some(groups) = merge_groups {
        let mut seen: Vec<String> = Vec::new();
        let mut declarations: Vec<Value> = Vec::new();
        for group in &groups {
            if group.is_null() {
                return Err(
                    "Cannot read properties of null (reading 'functionDeclarations')".to_string(),
                );
            }
            let fns_value = get(Some(group), "functionDeclarations").filter(|v| is_truthy(Some(v)));
            let fns: Vec<Value> = match fns_value {
                None => Vec::new(),
                Some(Value::Array(a)) => a.clone(),
                Some(Value::String(s)) => s.chars().map(|c| Value::String(c.to_string())).collect(),
                Some(Value::Object(_)) => {
                    return Err(
                        "object is not iterable (cannot read property Symbol(Symbol.iterator))"
                            .to_string(),
                    );
                }
                Some(other) => {
                    return Err(format!("{} is not iterable", js_string(Some(other))));
                }
            };
            for func in &fns {
                if func.is_null() {
                    return Err("Cannot read properties of null (reading 'name')".to_string());
                }
                let name = sanitize_function_name(get(Some(func), "name"))?;
                if seen.contains(&name) {
                    continue;
                }
                seen.push(name.clone());
                let mut decl = spread_value(Some(func));
                set(&mut decl, "name", Value::String(name));
                let params = match get(Some(func), "parameters").filter(|v| is_truthy(Some(v))) {
                    Some(p) => clean_json_schema_for_antigravity(p.clone()),
                    None => obj_of(vec![
                        ("type", Value::String("object".into())),
                        (
                            "properties",
                            obj_of(vec![(
                                "reason",
                                obj_of(vec![
                                    ("type", Value::String("string".into())),
                                    ("description", Value::String("Brief explanation".into())),
                                ]),
                            )]),
                        ),
                        (
                            "required",
                            Value::Array(vec![Value::String("reason".into())]),
                        ),
                    ]),
                };
                set(&mut decl, "parameters", params);
                declarations.push(Value::Object(decl));
            }
        }
        tools = Some(if declarations.is_empty() {
            Value::Array(vec![])
        } else {
            Value::Array(vec![obj_of(vec![(
                "functionDeclarations",
                Value::Array(declarations),
            )])])
        });
    }

    // requestWithoutTools: destrukturisasi rest dari body.request
    let mut request_wo: Obj = spread_value(get(Some(&body), "request"));
    delete(&mut request_wo, "tools");
    delete(&mut request_wo, "toolConfig");
    strip_blacklisted(&mut request_wo);

    // prompt rewrites in systemInstruction parts
    let si_value = request_wo.get("systemInstruction").cloned();
    let parts_value = get(si_value.as_ref(), "parts")
        .filter(|v| is_truthy(Some(v)))
        .cloned();
    if let Some(parts) = &parts_value {
        let part_list: Vec<Value> = match parts {
            Value::Array(a) => a.clone(),
            Value::String(s) => s.chars().map(|c| Value::String(c.to_string())).collect(),
            _ => {
                return Err(
                    "requestWithoutTools.systemInstruction.parts is not iterable".to_string(),
                );
            }
        };
        let mut new_parts: Vec<Value> = Vec::new();
        for part in &part_list {
            if part.is_null() {
                return Err("Cannot read properties of null (reading 'text')".to_string());
            }
            match get_str(Some(part), "text") {
                Some(text) => {
                    let mut o = spread_value(Some(part));
                    set(&mut o, "text", Value::String(apply_prompt_rewrites(text)));
                    new_parts.push(Value::Object(o));
                }
                None => new_parts.push(part.clone()),
            }
        }
        if matches!(parts, Value::Array(_)) {
            let mut si = spread_value(si_value.as_ref());
            set(&mut si, "parts", Value::Array(new_parts));
            set(&mut request_wo, "systemInstruction", Value::Object(si));
        }
    }

    // identity prepend
    let si_value = request_wo.get("systemInstruction").cloned();
    let system_parts_value = get(si_value.as_ref(), "parts")
        .filter(|v| is_truthy(Some(v)))
        .cloned();
    let system_parts: Option<Vec<Value>> = match &system_parts_value {
        None => None,
        Some(Value::Array(a)) => Some(a.clone()),
        Some(_) => {
            return Err("(systemParts || []).some is not a function".to_string());
        }
    };
    let has_identity = system_parts
        .as_ref()
        .map(|parts| {
            parts.iter().any(|p| {
                get_str(Some(p), "text")
                    .map(|t| t.contains("You are Antigravity"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    if !has_identity {
        let mut si = match si_value.as_ref().filter(|v| is_truthy(Some(v))) {
            Some(v) => spread_value(Some(v)),
            None => {
                let mut o = Obj::new();
                set(&mut o, "role", Value::String("user".into()));
                o
            }
        };
        let mut parts = vec![obj_of(vec![(
            "text",
            Value::String(ANTIGRAVITY_DEFAULT_SYSTEM.into()),
        )])];
        if let Some(old) = &system_parts {
            parts.extend(old.iter().cloned());
        }
        set(&mut si, "parts", Value::Array(parts));
        set(&mut request_wo, "systemInstruction", Value::Object(si));
    }

    // generationConfig cap: spread apa adanya, banding koersi Number
    let mut generation_config: Obj = spread_value(
        request_wo
            .get("generationConfig")
            .filter(|v| is_truthy(Some(v))),
    );
    let cap = if ctx.long_decode {
        GEMINI_LONG_DECODE_MAX_OUTPUT
    } else {
        MAX_ANTIGRAVITY_OUTPUT_TOKENS
    };
    if js_to_number(generation_config.get("maxOutputTokens")) > cap {
        set(
            &mut generation_config,
            "maxOutputTokens",
            serde_json::json!(cap as i64),
        );
    }

    let mut transformed = request_wo.clone();
    set(
        &mut transformed,
        "generationConfig",
        Value::Object(generation_config),
    );
    // JS: ...(contents && { contents }) — array selalu truthy, termasuk kosong.
    set(&mut transformed, "contents", Value::Array(contents));
    if let Some(t) = &tools {
        if is_truthy(Some(t)) {
            set(&mut transformed, "tools", t.clone());
        }
    }
    set(&mut transformed, "sessionId", session_id);
    delete(&mut transformed, "safetySettings");
    let tools_nonempty = matches!(&tools, Some(Value::Array(a)) if !a.is_empty());
    if tools_nonempty {
        set(
            &mut transformed,
            "toolConfig",
            obj_of(vec![(
                "functionCallingConfig",
                obj_of(vec![("mode", Value::String("VALIDATED".into()))]),
            )]),
        );
    }

    if let Some(obj) = as_obj_mut(&mut body) {
        strip_blacklisted(obj);
        delete(obj, "requestType");
    }
    let request_value = Value::Object(transformed);
    let request_id = build_ide_request_id(ctx, &body, &request_value, ctx.model, "agent")?;
    let mut out = spread_value(Some(&body));
    set(&mut out, "project", project);
    set(&mut out, "model", body_model);
    set(&mut out, "userAgent", Value::String("antigravity".into()));
    set(&mut out, "requestId", Value::String(request_id));
    set(&mut out, "request", request_value);
    Ok(Value::Object(out))
}

fn transform_image(ctx: &AgCtx, body: &Value, project: &Value) -> Result<Value, String> {
    let image_config = parse_image_config(ctx.model);
    let clean_model = match trailing_resolution(ctx.model) {
        Some(_) => {
            // model.replace(/-(\d+)x(\d+)$/, "")
            let bytes = ctx.model.as_bytes();
            let mut i = bytes.len();
            while i > 0 && bytes[i - 1].is_ascii_digit() {
                i -= 1;
            }
            let mut j = i - 1; // 'x'
            while j > 0 && bytes[j - 1].is_ascii_digit() {
                j -= 1;
            }
            if j > 0 && bytes[j - 1] == b'-' {
                ctx.model[..j - 1].to_string()
            } else {
                ctx.model.to_string()
            }
        }
        None => ctx.model.to_string(),
    };
    // body.request?.contents || body.contents || []
    let src_value = match get(get(Some(body), "request"), "contents").filter(|v| is_truthy(Some(v)))
    {
        Some(v) => Some(v.clone()),
        None => {
            if body.is_null() {
                return Err("Cannot read properties of null (reading 'request')".to_string());
            }
            get(Some(body), "contents")
                .filter(|v| is_truthy(Some(v)))
                .cloned()
        }
    };
    let src_contents: Vec<Value> = match &src_value {
        None => Vec::new(),
        Some(Value::Array(a)) => a.clone(),
        Some(Value::String(s)) => s.chars().map(|c| Value::String(c.to_string())).collect(),
        Some(_) => return Err("srcContents is not iterable".to_string()),
    };
    let mut contents: Vec<Value> = Vec::new();
    for c in &src_contents {
        if c.is_null() {
            return Err("Cannot read properties of null (reading 'parts')".to_string());
        }
        let parts: Vec<Value> = match get(Some(c), "parts").filter(|v| is_truthy(Some(v))) {
            None => Vec::new(),
            Some(Value::Array(a)) => a.clone(),
            Some(_) => {
                return Err("(c.parts || []).flatMap is not a function".to_string());
            }
        };
        let mut image_parts: Vec<Value> = Vec::new();
        for p in &parts {
            if p.is_null() {
                return Err("Cannot read properties of null (reading 'text')".to_string());
            }
            if let Some(text) = get(Some(p), "text") {
                image_parts.push(obj_of(vec![("text", text.clone())]));
            } else if let Some(inline) =
                get(Some(p), "inlineData").filter(|i| is_truthy(get(Some(i), "data")))
            {
                image_parts.push(obj_of(vec![("inlineData", inline.clone())]));
            }
        }
        if !image_parts.is_empty() {
            let role = get(Some(c), "role")
                .filter(|r| is_truthy(Some(r)))
                .cloned()
                .unwrap_or_else(|| Value::String("user".into()));
            contents.push(obj_of(vec![
                ("role", role),
                ("parts", Value::Array(image_parts)),
            ]));
        }
    }
    let headers = get(Some(ctx.credentials), "rawHeaders");
    let fallback = get_str(Some(ctx.entropy), "fallbackSessionId");
    let session_id = resolve_session_id(headers, body, fallback)?;
    let request = obj_of(vec![
        ("contents", Value::Array(contents)),
        (
            "generationConfig",
            obj_of(vec![
                ("temperature", serde_json::json!(1)),
                ("topP", serde_json::json!(0.95)),
                ("topK", serde_json::json!(40)),
                ("maxOutputTokens", serde_json::json!(8192)),
                ("imageConfig", image_config),
            ]),
        ),
        ("sessionId", Value::String(session_id)),
    ]);
    let request_id = build_ide_request_id(ctx, body, &request, &clean_model, "image_gen")?;
    Ok(obj_of(vec![
        ("project", project.clone()),
        ("model", Value::String(clean_model)),
        ("userAgent", Value::String("antigravity".into())),
        ("requestType", Value::String("image_gen".into())),
        ("requestId", Value::String(request_id)),
        ("request", request),
    ]))
}

/// ANTIGRAVITY_PROMPT_REWRITES (config/appConstants.js), urutan persis.
pub fn apply_prompt_rewrites(text: &str) -> String {
    let mut s = text.replace(
        "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
        "",
    );
    s = rewrite_lines(&s, |line| {
        let t = line.trim_start_matches([' ', '\t']);
        if t.starts_with("You are Hermes Agent, built by Nous Research. Be direct:") {
            Some("You are an AI assistant.".to_string())
        } else {
            None
        }
    });
    for marker in [
        "<!-- End Hermes runtime environment -->",
        "# Google model operational directives",
        "If a tool, install, or network call fails and blocks the real path",
        "When the user asks you to build, run, or verify something, the deliverable is a working artifact",
        "For help with Hermes Agent itself",
        "Mid-turn, the user can steer you: Hermes delivers their message",
    ] {
        s = rewrite_lines_drop(&s, marker);
    }
    s = rewrite_hermes_generic(&s);
    s = rewrite_billing_header(&s);
    s = rewrite_opencode(&s);
    s = replace_ci(
        &s,
        "You are a personal assistant running inside OpenClaw.",
        "You are a personal assistant running inside Antigravity.",
    );
    s
}

/// Terapkan penggantian per baris (regex ^...[^\n]* gm, newline dipertahankan).
fn rewrite_lines(s: &str, f: impl Fn(&str) -> Option<String>) -> String {
    s.split_inclusive('\n')
        .map(|chunk| {
            let (line, nl) = match chunk.strip_suffix('\n') {
                Some(l) => (l, "\n"),
                None => (chunk, ""),
            };
            match f(line) {
                Some(repl) => format!("{repl}{nl}"),
                None => chunk.to_string(),
            }
        })
        .collect()
}

/// /^[ \t]*MARKER[^\n]*(?:\r?\n)?/gm -> ""
fn rewrite_lines_drop(s: &str, marker: &str) -> String {
    let mut out = String::new();
    for chunk in s.split_inclusive('\n') {
        let line = chunk.strip_suffix('\n').unwrap_or(chunk);
        let line = line.strip_suffix('\r').unwrap_or(line);
        let t = line.trim_start_matches([' ', '\t']);
        if t.starts_with(marker) {
            continue;
        }
        out.push_str(chunk);
    }
    out
}

/// /x-anthropic-billing-header:[^\n]*(?:\r?\n)*/gim -> ""
fn rewrite_billing_header(s: &str) -> String {
    let mut out = String::new();
    let mut chunks = s.split_inclusive('\n').peekable();
    while let Some(chunk) = chunks.next() {
        let line = chunk.strip_suffix('\n').unwrap_or(chunk);
        if starts_with_ci(line, "x-anthropic-billing-header:") {
            // telan newline kosong berikutnya ((?:\r?\n)*)
            while let Some(next) = chunks.peek() {
                if *next == "\n" || *next == "\r\n" {
                    chunks.next();
                } else {
                    break;
                }
            }
            continue;
        }
        out.push_str(chunk);
    }
    out
}

/// /You are Hermes(?: Agent)?(?:,\s*(?:an intelligent AI assistant|an AI assistant|an AI agent))?(?:,?\s*(?:built|created)\s+by\s+Nous Research)?\./gi
fn rewrite_hermes_generic(s: &str) -> String {
    let lower = s.to_ascii_lowercase();
    let mut out = String::new();
    let mut i = 0;
    while i < s.len() {
        if lower[i..].starts_with("you are hermes") {
            if let Some(end) = match_hermes_tail(&lower, i + "you are hermes".len()) {
                out.push_str("You are an AI assistant.");
                i = end;
                continue;
            }
        }
        let ch_len = s[i..].chars().next().unwrap().len_utf8();
        out.push_str(&s[i..i + ch_len]);
        i += ch_len;
    }
    out
}

fn match_hermes_tail(lower: &str, mut i: usize) -> Option<usize> {
    let rest = &lower[i..];
    if rest.starts_with(" agent") {
        i += 6;
    }
    // (?:,\s*(?:an intelligent AI assistant|an AI assistant|an AI agent))?
    let after = &lower[i..];
    if after.starts_with(',') {
        let mut j = i + 1;
        while lower[j..].starts_with(|c: char| c.is_whitespace()) {
            j += lower[j..].chars().next().unwrap().len_utf8();
        }
        for phrase in [
            "an intelligent ai assistant",
            "an ai assistant",
            "an ai agent",
        ] {
            if lower[j..].starts_with(phrase) {
                i = j + phrase.len();
                break;
            }
        }
    }
    // (?:,?\s*(?:built|created)\s+by\s+Nous Research)?
    {
        let mut j = i;
        if lower[j..].starts_with(',') {
            j += 1;
        }
        let ws_start = j;
        while lower[j..].starts_with(|c: char| c.is_whitespace()) {
            j += lower[j..].chars().next().unwrap().len_utf8();
        }
        let _ = ws_start;
        for verb in ["built", "created"] {
            if lower[j..].starts_with(verb) {
                let mut k = j + verb.len();
                let mut saw_ws = false;
                while lower[k..].starts_with(|c: char| c.is_whitespace()) {
                    saw_ws = true;
                    k += lower[k..].chars().next().unwrap().len_utf8();
                }
                if saw_ws && lower[k..].starts_with("by") {
                    k += 2;
                    let mut saw_ws2 = false;
                    while lower[k..].starts_with(|c: char| c.is_whitespace()) {
                        saw_ws2 = true;
                        k += lower[k..].chars().next().unwrap().len_utf8();
                    }
                    if saw_ws2 && lower[k..].starts_with("nous research") {
                        i = k + "nous research".len();
                    }
                }
                break;
            }
        }
    }
    if lower[i..].starts_with('.') {
        Some(i + 1)
    } else {
        None
    }
}

/// /opencode/gi dengan pemetaan kapitalisasi
fn rewrite_opencode(s: &str) -> String {
    let lower = s.to_ascii_lowercase();
    let mut out = String::new();
    let mut i = 0;
    while i < s.len() {
        if lower[i..].starts_with("opencode") {
            let m = &s[i..i + 8];
            out.push_str(match m {
                "OpenCode" => "Antigravity",
                "OPENCODE" => "ANTIGRAVITY",
                _ => "antigravity",
            });
            i += 8;
        } else {
            let ch_len = s[i..].chars().next().unwrap().len_utf8();
            out.push_str(&s[i..i + ch_len]);
            i += ch_len;
        }
    }
    out
}

fn replace_ci(s: &str, needle: &str, replacement: &str) -> String {
    let lower = s.to_ascii_lowercase();
    let needle_lower = needle.to_ascii_lowercase();
    let mut out = String::new();
    let mut i = 0;
    while i < s.len() {
        if lower[i..].starts_with(&needle_lower) {
            out.push_str(replacement);
            i += needle.len();
        } else {
            let ch_len = s[i..].chars().next().unwrap().len_utf8();
            out.push_str(&s[i..i + ch_len]);
            i += ch_len;
        }
    }
    out
}
