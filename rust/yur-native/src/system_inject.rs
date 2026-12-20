//! Port Rust keputusan `injectSystemPrompt` (open-sse/rtk/systemInject.js).
//!
//! Bentuk port (spec batch system-inject): JS memproyeksikan hanya
//! field yang dibaca injector (tanpa body utuh) menjadi JSON bertanda
//! tipe, Rust mengembalikan rencana 0/1 operasi
//! (`{"result":{"op":...}}`), lalu JS menerapkan operasi itu ke
//! referensi asli supaya identitas objek/array dan semantik
//! frozen/proxy/setter tetap persis JS. `None` = proyeksi/envelope
//! tidak layak -> JS menjalankan injector asli sekali (fallback),
//! tidak pernah menebak. CLAUDE_SYSTEM_PROMPT dipasok JS di proyeksi,
//! tidak di-hardcode di sini.
//!
//! Urutan dispatch cerminan persis JS: Kiro (bentuk conversationState
//! atau label format), lalu Claude, lalu Gemini/Gemini-CLI/Vertex/
//! Antigravity, lalu instructions string, messages[], input[], dan
//! input string (+createInstructions). Proyeksi sadar-dispatch
//! (REVISE P2): field tak terpilih tag absent, input string tag
//! saja tanpa nilai, Kiro content hanya target pertama. Dedup
//! segmen SEP persis, cache/identity Claude, snake/camel +
//! request Gemini, user pertama Kiro.

use crate::translator::{parse_json, stringify_json, Json};

const SEP: &str = "\n\n";
pub const MAX_PROJECTION_BYTES: usize = 1024 * 1024;
pub const MAX_PROJECTION_ITEMS: usize = 10_000;

fn has_prompt(haystack: &str, prompt: &str) -> bool {
    haystack == prompt || haystack.split(SEP).any(|seg| seg == prompt)
}

fn dedup_append(curr: &str, prompt: &str) -> String {
    if curr.is_empty() {
        return prompt.to_owned();
    }
    if has_prompt(curr, prompt) {
        return curr.to_owned();
    }
    format!("{curr}{SEP}{prompt}")
}

/// String hasil gabungan posisi; None bila sudah ada (dedup).
fn joined(curr: &str, prompt: &str, prepend: bool) -> Option<String> {
    if has_prompt(curr, prompt) {
        return None;
    }
    Some(if curr.is_empty() {
        prompt.to_owned()
    } else if prepend {
        format!("{prompt}{SEP}{curr}")
    } else {
        format!("{curr}{SEP}{prompt}")
    })
}

fn none_op() -> Json {
    Json::obj(vec![("op", Json::str("none"))])
}

fn tag(v: Option<&Json>) -> Option<(&str, Option<&Json>)> {
    let v = v?;
    let t = v.get("t")?.as_str()?;
    Some((t, Some(v)))
}

/// Nilai string dari tag {t:"string",v} ; None untuk tag lain.
fn tag_string(v: Option<&Json>) -> Option<Option<&str>> {
    let (t, obj) = tag(v)?;
    match t {
        "string" => Some(Some(obj?.get("v")?.as_str()?)),
        "absent" | "other" => Some(None),
        _ => None,
    }
}

fn items(v: Option<&Json>) -> Option<Option<&Vec<Json>>> {
    let (t, obj) = tag(v)?;
    match t {
        "array" => Some(Some(obj?.get("items")?.as_arr()?)),
        "absent" | "other" | "string" => Some(None),
        _ => None,
    }
}

struct Ctx<'a> {
    format: Option<&'a str>,
    prompt: &'a str,
    prepend: bool,
    create_instructions: bool,
    claude_identity: &'a str,
    body: &'a Json,
}

fn is_kiro_body(cs: &Json) -> Option<bool> {
    let (t, obj) = tag(Some(cs))?;
    match t {
        "absent" | "other" => Some(false),
        "object" => {
            let obj = obj?;
            let history = items(obj.get("history"))?;
            let history_turn = history.is_some_and(|arr| {
                arr.iter().any(|it| {
                    let user = it.get("user");
                    let user_truthy = matches!(
                        user.and_then(|u| u.get("t")).and_then(|x| x.as_str()),
                        Some("object") | Some("truthy")
                    );
                    let assistant = matches!(it.get("assistant"), Some(Json::Bool(true)));
                    user_truthy || assistant
                })
            });
            let current_user = match tag(obj.get("current"))? {
                ("object", Some(cur)) => matches!(
                    cur.get("user")
                        .and_then(|u| u.get("t"))
                        .and_then(|x| x.as_str()),
                    Some("object") | Some("truthy")
                ),
                ("absent" | "other", _) => false,
                _ => return None,
            };
            Some(history_turn || current_user)
        }
        _ => None,
    }
}

fn plan_kiro(ctx: &Ctx) -> Option<Json> {
    let cs = ctx.body.get("conversationState")?;
    let (t, obj) = tag(Some(cs))?;
    if t != "object" {
        return Some(none_op());
    }
    let obj = obj?;
    // Target: userInputMessage pertama di history, else currentMessage.
    let mut target: Option<(Json, Option<&str>)> = None; // (locator op fields, content)
    if let Some(history) = items(obj.get("history"))? {
        for (i, it) in history.iter().enumerate() {
            let user = it.get("user")?;
            match user.get("t")?.as_str()? {
                "object" => {
                    let content = tag_string(user.get("content"))?.unwrap_or("");
                    target = Some((
                        Json::obj(vec![
                            ("op", Json::str("setKiro")),
                            ("source", Json::str("history")),
                            ("index", Json::Num(i as f64)),
                        ]),
                        Some(content),
                    ));
                    break;
                }
                "truthy" => {
                    target = Some((
                        Json::obj(vec![
                            ("op", Json::str("setKiro")),
                            ("source", Json::str("history")),
                            ("index", Json::Num(i as f64)),
                        ]),
                        Some(""),
                    ));
                    break;
                }
                "absent" | "other" => {}
                _ => return None,
            }
        }
    }
    if target.is_none() {
        if let ("object", Some(cur)) = tag(obj.get("current"))? {
            let user = cur.get("user")?;
            match user.get("t")?.as_str()? {
                "object" => {
                    let content = tag_string(user.get("content"))?.unwrap_or("");
                    target = Some((
                        Json::obj(vec![
                            ("op", Json::str("setKiro")),
                            ("source", Json::str("current")),
                        ]),
                        Some(content),
                    ));
                }
                "truthy" => {
                    target = Some((
                        Json::obj(vec![
                            ("op", Json::str("setKiro")),
                            ("source", Json::str("current")),
                        ]),
                        Some(""),
                    ));
                }
                "absent" | "other" => {}
                _ => return None,
            }
        }
    }
    let Some((mut op, content)) = target else {
        return Some(none_op());
    };
    let content = content?;
    match joined(content, ctx.prompt, ctx.prepend) {
        None => Some(none_op()),
        Some(next) => {
            op.set("value", Json::Str(next));
            Some(op)
        }
    }
}

fn plan_claude(ctx: &Ctx) -> Option<Json> {
    let sys = ctx.body.get("system")?;
    let (t, obj) = tag(Some(sys))?;
    match t {
        "string" => {
            let curr = obj?.get("v")?.as_str()?;
            match joined(curr, ctx.prompt, ctx.prepend) {
                None => Some(none_op()),
                Some(next) => Some(Json::obj(vec![
                    ("op", Json::str("setBody")),
                    ("field", Json::str("system")),
                    ("value", Json::Str(next)),
                ])),
            }
        }
        "array" => {
            let arr = obj?.get("items")?.as_arr()?;
            // Dedup blok: text === prompt persis.
            for b in arr {
                if tag_string(b.get("text"))? == Some(ctx.prompt) {
                    return Some(none_op());
                }
            }
            let mut last_cache: Option<usize> = None;
            for (i, b) in arr.iter().enumerate() {
                match b.get("cache") {
                    Some(Json::Bool(true)) => last_cache = Some(i),
                    Some(Json::Bool(false)) => {}
                    _ => return None,
                }
            }
            let mut insert_at = if ctx.prepend {
                0
            } else {
                last_cache.unwrap_or(arr.len())
            };
            if let Some(block) = arr.get(insert_at) {
                if let Some(text) = tag_string(block.get("text"))? {
                    if text.starts_with(ctx.claude_identity) {
                        insert_at += 1;
                    }
                }
            }
            Some(Json::obj(vec![
                ("op", Json::str("spliceSystem")),
                ("index", Json::Num(insert_at as f64)),
                (
                    "value",
                    Json::obj(vec![
                        ("type", Json::str("text")),
                        ("text", Json::str(ctx.prompt)),
                    ]),
                ),
            ]))
        }
        "absent" | "other" => Some(Json::obj(vec![
            ("op", Json::str("setBody")),
            ("field", Json::str("system")),
            ("value", Json::str(ctx.prompt)),
        ])),
        _ => None,
    }
}

fn plan_gemini(ctx: &Ctx) -> Option<Json> {
    // Target: body.request bila objek, selain itu body.
    let request = ctx.body.get("request")?;
    let (rt, robj) = tag(Some(request))?;
    let (target_name, holder): (&str, &Json) = match rt {
        "object" => ("request", robj?),
        "absent" | "other" => ("body", ctx.body),
        _ => return None,
    };
    let has_snake = match holder.get("hasSnake") {
        Some(Json::Bool(b)) => *b,
        _ => return None,
    };
    let key = if has_snake {
        "system_instruction"
    } else {
        "systemInstruction"
    };
    let sys = holder.get(if has_snake { "snake" } else { "camel" })?;
    let (t, obj) = tag(Some(sys))?;
    if t == "object" {
        if let Some(parts) = items(obj?.get("parts"))? {
            for p in parts {
                if tag_string(p.get("text"))? == Some(ctx.prompt) {
                    return Some(none_op());
                }
            }
            return Some(Json::obj(vec![
                ("op", Json::str("insertGeminiPart")),
                ("target", Json::str(target_name)),
                ("key", Json::str(key)),
                (
                    "at",
                    Json::str(if ctx.prepend { "unshift" } else { "push" }),
                ),
                ("value", Json::obj(vec![("text", Json::str(ctx.prompt))])),
            ]));
        }
    } else if t != "absent" && t != "other" {
        return None;
    }
    Some(Json::obj(vec![
        ("op", Json::str("setGemini")),
        ("target", Json::str(target_name)),
        ("key", Json::str(key)),
        (
            "value",
            Json::obj(vec![(
                "parts",
                Json::Arr(vec![Json::obj(vec![("text", Json::str(ctx.prompt))])]),
            )]),
        ),
    ]))
}

/// containsPromptInMessages / ResponsesInput: hanya system/developer.
fn contains_prompt(arr: &[Json], prompt: &str, responses: bool) -> Option<bool> {
    for m in arr {
        let (t, obj) = tag(Some(m))?;
        if t == "other" {
            continue;
        }
        if t != "object" {
            return None;
        }
        let obj = obj?;
        if responses && tag_string(obj.get("type"))? != Some("message") {
            continue;
        }
        let role = tag_string(obj.get("role"))?;
        if role != Some("system") && role != Some("developer") {
            continue;
        }
        let content = obj.get("content")?;
        let (ct, cobj) = tag(Some(content))?;
        match ct {
            "string" => {
                if has_prompt(cobj?.get("v")?.as_str()?, prompt) {
                    return Some(true);
                }
            }
            "array" => {
                for part in cobj?.get("items")?.as_arr()? {
                    if let Some(text) = tag_string(part.get("text"))? {
                        if has_prompt(text, prompt) {
                            return Some(true);
                        }
                    }
                }
            }
            "other" => {}
            _ => return None,
        }
    }
    Some(false)
}

fn plan_messages(ctx: &Ctx, arr: &[Json], responses: bool) -> Option<Json> {
    if contains_prompt(arr, ctx.prompt, responses)? {
        return Some(none_op());
    }
    let collection = if responses { "input" } else { "messages" };
    let mut found: Option<usize> = None;
    for (i, m) in arr.iter().enumerate() {
        let (t, obj) = tag(Some(m))?;
        if t == "other" {
            continue;
        }
        if t != "object" {
            return None;
        }
        let obj = obj?;
        if responses && tag_string(obj.get("type"))? != Some("message") {
            continue;
        }
        let role = tag_string(obj.get("role"))?;
        if role == Some("system") || role == Some("developer") {
            found = Some(i);
            break;
        }
    }
    let Some(idx) = found else {
        let value = if responses {
            Json::obj(vec![
                ("type", Json::str("message")),
                ("role", Json::str("system")),
                (
                    "content",
                    Json::Arr(vec![Json::obj(vec![
                        ("type", Json::str("input_text")),
                        ("text", Json::str(ctx.prompt)),
                    ])]),
                ),
            ])
        } else {
            Json::obj(vec![
                ("role", Json::str("system")),
                ("content", Json::str(ctx.prompt)),
            ])
        };
        return Some(Json::obj(vec![
            ("op", Json::str("insertMessage")),
            ("collection", Json::str(collection)),
            ("value", value),
        ]));
    };
    let msg = &arr[idx];
    let content = msg.get("content")?;
    let (ct, cobj) = tag(Some(content))?;
    match ct {
        "string" => {
            let curr = cobj?.get("v")?.as_str()?;
            // appendTo*: prepend dengan curr kosong = prompt; append
            // lewat dedupStringAppend (kosong = prompt juga).
            let next = if ctx.prepend {
                joined(curr, ctx.prompt, true)
            } else if has_prompt(curr, ctx.prompt) {
                None
            } else {
                Some(dedup_append(curr, ctx.prompt))
            };
            match next {
                None => Some(none_op()),
                Some(next) => Some(Json::obj(vec![
                    ("op", Json::str("setMessageContent")),
                    ("collection", Json::str(collection)),
                    ("index", Json::Num(idx as f64)),
                    ("value", Json::Str(next)),
                ])),
            }
        }
        "array" => {
            let parts = cobj?.get("items")?.as_arr()?;
            for part in parts {
                if tag_string(part.get("text"))? == Some(ctx.prompt) {
                    return Some(none_op());
                }
            }
            let block_type = if responses { "input_text" } else { "text" };
            Some(Json::obj(vec![
                ("op", Json::str("insertPart")),
                ("collection", Json::str(collection)),
                ("index", Json::Num(idx as f64)),
                (
                    "at",
                    Json::str(if ctx.prepend { "unshift" } else { "push" }),
                ),
                (
                    "value",
                    Json::obj(vec![
                        ("type", Json::str(block_type)),
                        ("text", Json::str(ctx.prompt)),
                    ]),
                ),
            ]))
        }
        "other" => {
            let value = if responses {
                Json::Arr(vec![Json::obj(vec![
                    ("type", Json::str("input_text")),
                    ("text", Json::str(ctx.prompt)),
                ])])
            } else {
                Json::str(ctx.prompt)
            };
            Some(Json::obj(vec![
                ("op", Json::str("setMessageContent")),
                ("collection", Json::str(collection)),
                ("index", Json::Num(idx as f64)),
                ("value", value),
            ]))
        }
        _ => None,
    }
}

fn count_items(v: &Json, total: &mut usize) -> bool {
    match v {
        Json::Arr(arr) => {
            *total += arr.len();
            if *total > MAX_PROJECTION_ITEMS {
                return false;
            }
            arr.iter().all(|x| count_items(x, total))
        }
        Json::Obj(pairs) => pairs.iter().all(|(_, x)| count_items(x, total)),
        _ => true,
    }
}

/// Inti murni: proyeksi JSON -> rencana op. None = fallback JS.
pub fn system_inject_plan(projection: &Json) -> Option<Json> {
    let mut total = 0usize;
    if !count_items(projection, &mut total) {
        return None;
    }
    if projection.get("v") != Some(&Json::Num(1.0)) {
        return None;
    }
    let format = match projection.get("format")? {
        Json::Null => None,
        Json::Str(s) => Some(s.as_str()),
        _ => return None,
    };
    let prompt = projection.get("prompt")?.as_str()?;
    if prompt.is_empty() {
        return Some(none_op());
    }
    let position = match projection.get("position")? {
        Json::Null => None,
        Json::Str(s) => Some(s.as_str()),
        _ => return None,
    };
    let create_instructions = match projection.get("createInstructions")? {
        Json::Bool(b) => *b,
        _ => return None,
    };
    let claude_identity = projection.get("claudeSystemPrompt")?.as_str()?;
    let body = projection.get("body")?;
    if !body.is_obj() {
        return None;
    }
    let ctx = Ctx {
        format,
        prompt,
        prepend: position == Some("prepend"),
        create_instructions,
        claude_identity,
        body,
    };

    let cs = body.get("conversationState")?;
    if is_kiro_body(cs)? || ctx.format == Some("kiro") {
        return plan_kiro(&ctx);
    }
    if ctx.format == Some("claude") {
        return plan_claude(&ctx);
    }
    if matches!(
        ctx.format,
        Some("gemini" | "gemini-cli" | "vertex" | "antigravity")
    ) {
        return plan_gemini(&ctx);
    }
    if let Some(curr) = tag_string(body.get("instructions"))? {
        return match joined(curr, prompt, ctx.prepend) {
            None => Some(none_op()),
            Some(next) => Some(Json::obj(vec![
                ("op", Json::str("setBody")),
                ("field", Json::str("instructions")),
                ("value", Json::Str(next)),
            ])),
        };
    }
    if let Some(arr) = items(body.get("messages"))? {
        return plan_messages(&ctx, arr, false);
    }
    if let Some(arr) = items(body.get("input"))? {
        return plan_messages(&ctx, arr, true);
    }
    // Input string: tag saja, nilai tidak menyeberang (REVISE P2).
    if matches!(tag(body.get("input")), Some(("string", _))) {
        if ctx.create_instructions {
            return Some(Json::obj(vec![
                ("op", Json::str("setBody")),
                ("field", Json::str("instructions")),
                ("value", Json::str(prompt)),
            ]));
        }
        return Some(none_op());
    }
    Some(none_op())
}

/// Envelope JSON-string untuk napi: `{"result":<op>}` atau None.
pub fn system_inject_plan_json(input: &str) -> Option<String> {
    if input.len() > MAX_PROJECTION_BYTES {
        return None;
    }
    let projection = parse_json(input)?;
    let op = system_inject_plan(&projection)?;
    Some(stringify_json(&Json::obj(vec![("result", op)])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(input: &str) -> Json {
        let out = system_inject_plan_json(input).expect("plan");
        parse_json(&out)
            .and_then(|v| v.get("result").cloned())
            .expect("result")
    }

    fn proj(body: &str, format: &str) -> String {
        format!(
            r#"{{"v":1,"format":{format},"prompt":"P","position":null,"createInstructions":false,"claudeSystemPrompt":"ID","body":{body}}}"#
        )
    }

    const ABSENT: &str = r#"{"t":"absent"}"#;

    fn body_with(messages: &str) -> String {
        format!(
            r#"{{"instructions":{ABSENT},"messages":{messages},"input":{ABSENT},"system":{ABSENT},"request":{ABSENT},"hasSnake":false,"snake":{ABSENT},"camel":{ABSENT},"conversationState":{ABSENT}}}"#
        )
    }

    #[test]
    fn chat_append_and_dedup_segment() {
        let body = body_with(
            r#"{"t":"array","items":[{"t":"object","role":{"t":"string","v":"system"},"content":{"t":"string","v":"hello"}}]}"#,
        );
        let op = plan(&proj(&body, r#""openai""#));
        assert_eq!(
            op.get("op").and_then(|v| v.as_str()),
            Some("setMessageContent")
        );
        assert_eq!(op.get("value").and_then(|v| v.as_str()), Some("hello\n\nP"));
        // Substring bukan segmen: tetap inject.
        let body = body_with(
            r#"{"t":"array","items":[{"t":"object","role":{"t":"string","v":"system"},"content":{"t":"string","v":"xP"}}]}"#,
        );
        let op = plan(&proj(&body, r#""openai""#));
        assert_eq!(op.get("value").and_then(|v| v.as_str()), Some("xP\n\nP"));
        // Segmen persis: dedup.
        let body = body_with(
            r#"{"t":"array","items":[{"t":"object","role":{"t":"string","v":"developer"},"content":{"t":"string","v":"a\n\nP\n\nb"}}]}"#,
        );
        let op = plan(&proj(&body, r#""openai""#));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
    }

    #[test]
    fn dispatch_kiro_beats_claude_label() {
        let body = format!(
            r#"{{"instructions":{ABSENT},"messages":{ABSENT},"input":{ABSENT},"system":{{"t":"string","v":"sys"}},"request":{ABSENT},"hasSnake":false,"snake":{ABSENT},"camel":{ABSENT},"conversationState":{{"t":"object","history":{{"t":"array","items":[{{"user":{{"t":"object","content":{{"t":"string","v":"hi"}}}},"assistant":false}}]}},"current":{ABSENT}}}}}"#
        );
        let op = plan(&proj(&body, r#""claude""#));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("setKiro"));
        assert_eq!(op.get("value").and_then(|v| v.as_str()), Some("hi\n\nP"));
    }

    #[test]
    fn claude_cache_identity_insert_index() {
        // system[0] identity + cache di [0]: insertAt=0 lalu identity -> 1.
        let body = format!(
            r#"{{"instructions":{ABSENT},"messages":{ABSENT},"input":{ABSENT},"system":{{"t":"array","items":[{{"text":{{"t":"string","v":"ID line"}},"cache":true}}]}},"request":{ABSENT},"hasSnake":false,"snake":{ABSENT},"camel":{ABSENT},"conversationState":{ABSENT}}}"#
        );
        let op = plan(&proj(&body, r#""claude""#));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("spliceSystem"));
        assert_eq!(op.get("index"), Some(&Json::Num(1.0)));
    }

    /// Apply rencana ke body Json (harness tes saja; produksi JS yang
    /// menerapkan ke referensi asli). Cerminan applyPlan JS.
    fn apply_op(body: &mut Json, op: &Json) {
        let kind = op.get("op").and_then(|v| v.as_str()).expect("op");
        match kind {
            "none" => {}
            "setBody" => {
                let field = op.get("field").and_then(|v| v.as_str()).unwrap();
                body.set(field, op.get("value").cloned().unwrap());
            }
            "setMessageContent" | "insertMessage" | "insertPart" => {
                let collection = op.get("collection").and_then(|v| v.as_str()).unwrap();
                let arr = body
                    .get_mut(collection)
                    .and_then(|v| v.as_arr_mut())
                    .expect("collection array");
                match kind {
                    "insertMessage" => arr.insert(0, op.get("value").cloned().unwrap()),
                    "setMessageContent" => {
                        let idx = match op.get("index") {
                            Some(Json::Num(n)) => *n as usize,
                            _ => panic!("index"),
                        };
                        arr[idx].set("content", op.get("value").cloned().unwrap());
                    }
                    _ => {
                        let idx = match op.get("index") {
                            Some(Json::Num(n)) => *n as usize,
                            _ => panic!("index"),
                        };
                        let content = arr[idx]
                            .get_mut("content")
                            .and_then(|v| v.as_arr_mut())
                            .expect("content array");
                        if op.get("at").and_then(|v| v.as_str()) == Some("unshift") {
                            content.insert(0, op.get("value").cloned().unwrap());
                        } else {
                            content.push(op.get("value").cloned().unwrap());
                        }
                    }
                }
            }
            "spliceSystem" => {
                let idx = match op.get("index") {
                    Some(Json::Num(n)) => *n as usize,
                    _ => panic!("index"),
                };
                body.get_mut("system")
                    .and_then(|v| v.as_arr_mut())
                    .expect("system array")
                    .insert(idx, op.get("value").cloned().unwrap());
            }
            "setGemini" | "insertGeminiPart" => {
                let key = op.get("key").and_then(|v| v.as_str()).unwrap().to_owned();
                let target = if op.get("target").and_then(|v| v.as_str()) == Some("request") {
                    body.get_mut("request").expect("request")
                } else {
                    body
                };
                if kind == "setGemini" {
                    target.set(&key, op.get("value").cloned().unwrap());
                } else {
                    let parts = target
                        .get_mut(&key)
                        .and_then(|sys| sys.get_mut("parts"))
                        .and_then(|v| v.as_arr_mut())
                        .expect("parts array");
                    if op.get("at").and_then(|v| v.as_str()) == Some("unshift") {
                        parts.insert(0, op.get("value").cloned().unwrap());
                    } else {
                        parts.push(op.get("value").cloned().unwrap());
                    }
                }
            }
            "setKiro" => {
                let value = op.get("value").cloned().unwrap();
                let cs = body.get_mut("conversationState").expect("cs");
                let user = if op.get("source").and_then(|v| v.as_str()) == Some("current") {
                    cs.get_mut("currentMessage")
                        .and_then(|c| c.get_mut("userInputMessage"))
                } else {
                    let idx = match op.get("index") {
                        Some(Json::Num(n)) => *n as usize,
                        _ => panic!("index"),
                    };
                    cs.get_mut("history")
                        .and_then(|h| h.as_arr_mut())
                        .and_then(|arr| arr.get_mut(idx))
                        .and_then(|item| item.get_mut("userInputMessage"))
                };
                // userInputMessage primitif: assignment JS throw,
                // fail-open tanpa mutasi.
                if let Some(user) = user {
                    if user.is_obj() {
                        user.set("content", value);
                    }
                }
            }
            other => panic!("op tidak dikenal {other}"),
        }
    }

    #[test]
    fn golden_replay_100_persen() {
        let fixture = include_str!("../fixtures/system-inject-golden.json");
        let root = parse_json(fixture).expect("fixture json");
        let cases = root.get("cases").and_then(|v| v.as_arr()).expect("cases");
        assert!(cases.len() >= 200, "golden menyusut: {}", cases.len());
        let mut ok = 0usize;
        for case in cases {
            let name = case.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let projection = case.get("projection").expect("projection");
            let op =
                system_inject_plan(projection).unwrap_or_else(|| panic!("plan None untuk {name}"));
            let mut body = case.get("body").cloned().expect("body");
            apply_op(&mut body, &op);
            let expected = case.get("expected").expect("expected");
            assert_eq!(&body, expected, "mismatch golden {name}");
            ok += 1;
        }
        assert_eq!(ok, cases.len());
    }

    #[test]
    fn input_string_tag_saja_tanpa_nilai() {
        // REVISE P2: {t:"string"} tanpa v tetap dispatch input-string.
        let body = format!(
            r#"{{"instructions":{ABSENT},"messages":{ABSENT},"input":{{"t":"string"}},"system":{ABSENT},"request":{ABSENT},"hasSnake":false,"snake":{ABSENT},"camel":{ABSENT},"conversationState":{ABSENT}}}"#
        );
        let op = plan(&proj(&body, r#""openai""#));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
        let create = proj(&body, r#""openai""#).replace(
            r#""createInstructions":false"#,
            r#""createInstructions":true"#,
        );
        let op = plan(&create);
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("setBody"));
        assert_eq!(
            op.get("field").and_then(|v| v.as_str()),
            Some("instructions")
        );
        assert_eq!(op.get("value").and_then(|v| v.as_str()), Some("P"));
    }

    #[test]
    fn invalid_projection_is_none() {
        assert!(system_inject_plan_json("{}").is_none());
        assert!(system_inject_plan_json("bukan json").is_none());
        assert!(system_inject_plan_json(&"x".repeat(MAX_PROJECTION_BYTES + 1)).is_none());
    }
}
