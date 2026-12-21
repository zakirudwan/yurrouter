//! Port Rust keputusan `injectChatScript` (open-sse/rtk/systemInject.js).
//!
//! Bentuk port (spec batch chat-script): JS memproyeksikan hanya
//! keputusan yang dibaca injector, sadar-dispatch per label format.
//! PRIVASI: isi turns TIDAK menyeberang (hanya role enum + panjang
//! content), isi body tidak menyeberang (role/type enum, boolean
//! tool-result/previous/conversation/modelId-presence, boolean
//! alreadyInjected/idempotent dari perbandingan eksak JS sesudah
//! descriptor-walk membuktikan data polos). Rust mengembalikan
//! rencana 0/1 operasi (`none`/`insert` + result boolean), JS
//! membangun seq dari turns asli dan menerapkan SATU operasi ke
//! referensi asli (identitas utuh). `None` = proyeksi/envelope
//! tidak layak -> JS menjalankan injector asli sekali (fallback).
//!
//! Semantik asal persis: dispatch label format saja, cap
//! 20/8000/64000 tolak, alternasi user..assistant, gerbang
//! tool-result turn asli pertama/berikutnya, idempotensi exact
//! (boolean JS) / Kiro SEP (boolean JS), history Kiro non-array
//! dipertahankan (none), absent dibuat JS saat apply.

use crate::translator::{parse_json, stringify_json, Json};

pub const MAX_PROJECTION_BYTES: usize = 1024 * 1024;
pub const MAX_PROJECTION_ITEMS: usize = 10_000;
const MAX_TURNS: usize = 20;
const MAX_TURN_CHARS: f64 = 8000.0;
const MAX_TOTAL_CHARS: f64 = 64000.0;

const FORMATS: [&str; 13] = [
    "openai",
    "ollama",
    "cursor",
    "claude",
    "gemini",
    "gemini-cli",
    "vertex",
    "antigravity",
    "commandcode",
    "openai-responses",
    "openai-response",
    "codex",
    "kiro",
];

fn none_op() -> Json {
    Json::obj(vec![
        ("op", Json::str("none")),
        ("result", Json::Bool(false)),
        ("createHistory", Json::Bool(false)),
    ])
}

fn insert_op(collection: &str, index: usize, create_history: bool) -> Json {
    Json::obj(vec![
        ("op", Json::str("insert")),
        ("result", Json::Bool(true)),
        ("collection", Json::str(collection)),
        ("index", Json::Num(index as f64)),
        ("createHistory", Json::Bool(create_history)),
    ])
}

fn bool_field(v: &Json, key: &str) -> Option<bool> {
    match v.get(key) {
        Some(Json::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn tag_of(v: Option<&Json>) -> Option<&str> {
    v?.get("t")?.as_str()
}

/// Validasi turns dari role enum + panjang saja. None = proyeksi
/// rusak (fallback); Some(false) = turns tidak sah (none/false,
/// cerminan cap/alternasi JS); Some(true) = sah.
fn turns_valid(projection: &Json) -> Option<bool> {
    let turns = projection.get("turns")?;
    match tag_of(Some(turns))? {
        // Bukan array / panjang di luar 2..=20: JS tolak sebelum
        // membaca elemen.
        "other" | "length" => Some(false),
        "array" => {
            let items = turns.get("items")?.as_arr()?;
            if items.len() < 2 || items.len() > MAX_TURNS {
                return Some(false);
            }
            let mut total = 0.0f64;
            let mut prev: Option<&str> = None;
            for (i, item) in items.iter().enumerate() {
                let role = match item.get("role")? {
                    Json::Null => return Some(false),
                    Json::Str(s) if s == "user" || s == "assistant" => s.as_str(),
                    _ => return None,
                };
                let len = match item.get("len")? {
                    Json::Null => return Some(false),
                    Json::Num(n) if *n >= 0.0 && n.fract() == 0.0 => *n,
                    _ => return None,
                };
                if len < 1.0 || len > MAX_TURN_CHARS {
                    return Some(false);
                }
                total += len;
                if total > MAX_TOTAL_CHARS {
                    return Some(false);
                }
                if i == 0 && role != "user" {
                    return Some(false);
                }
                if prev == Some(role) {
                    return Some(false);
                }
                prev = Some(role);
            }
            Some(prev == Some("assistant"))
        }
        _ => None,
    }
}

/// Gerbang first/next bersama: present + role user + tanpa
/// tool-result. Return Some(gate_lolos).
fn first_gate(body: &Json) -> Option<bool> {
    let first = body.get("first")?;
    let present = bool_field(first, "present")?;
    let tool = bool_field(first, "tool")?;
    let role = match first.get("role")? {
        Json::Null => None,
        Json::Str(s) => Some(s.as_str()),
        _ => return None,
    };
    if !present {
        return Some(true);
    }
    Some(role == Some("user") && !tool)
}

/// Cabang koleksi first-gate (Claude/Gemini/Antigravity/CommandCode):
/// coll absent/other = none; gate gagal = none; already = none;
/// selain itu insert index 0.
fn plan_first_gate(body: &Json, collection: &str) -> Option<Json> {
    match tag_of(body.get("coll"))? {
        "absent" | "other" => Some(none_op()),
        "array" => {
            if !first_gate(body)? {
                return Some(none_op());
            }
            if bool_field(body, "already")? {
                return Some(none_op());
            }
            Some(insert_op(collection, 0, false))
        }
        _ => None,
    }
}

fn plan_openai(body: &Json) -> Option<Json> {
    match tag_of(body.get("coll"))? {
        "absent" | "other" => Some(none_op()),
        "array" => {
            let prefix = body.get("prefix")?.as_arr()?;
            for role in prefix {
                match role.as_str() {
                    Some("system" | "developer") => {}
                    _ => return None,
                }
            }
            let next = body.get("next")?;
            let present = bool_field(next, "present")?;
            let tool = bool_field(next, "tool")?;
            let role = match next.get("role")? {
                Json::Null => None,
                Json::Str(s) => Some(s.as_str()),
                _ => return None,
            };
            // Next truthy bukan user / tool-result = tolak. Next
            // absent/falsy (role null) lolos.
            if present && role.is_some() && (role != Some("user") || tool) {
                return Some(none_op());
            }
            if bool_field(body, "already")? {
                return Some(none_op());
            }
            Some(insert_op("messages", prefix.len(), false))
        }
        _ => None,
    }
}

fn plan_responses(body: &Json) -> Option<Json> {
    match tag_of(body.get("coll"))? {
        "absent" | "other" => Some(none_op()),
        "array" => {
            if bool_field(body, "prev")? || bool_field(body, "conv")? {
                return Some(none_op());
            }
            let scanned = body.get("scanned")?.as_arr()?;
            let mut idx = 0usize;
            let mut next_gate: Option<bool> = None;
            for item in scanned {
                let ty = item.get("type")?.as_str()?;
                if !matches!(ty, "message" | "absent" | "other") {
                    return None;
                }
                let role = match item.get("role")? {
                    Json::Null => None,
                    Json::Str(s) => Some(s.as_str()),
                    _ => return None,
                };
                let role_string = bool_field(item, "roleString")?;
                // isMsg cerminan JS: type message, atau shorthand
                // role string tanpa type.
                let is_msg = ty == "message" || (ty == "absent" && role_string);
                if is_msg && matches!(role, Some("system" | "developer")) {
                    idx += 1;
                    continue;
                }
                // Item pertama bukan prefix = next (satu-satunya
                // yang diproyeksikan sesudah prefix).
                next_gate = Some(is_msg && role == Some("user"));
                break;
            }
            if let Some(gate) = next_gate {
                // Next falsy diproyeksikan type other/role null
                // dengan present=false: lolos seperti JS.
                let present = bool_field(body, "nextPresent")?;
                if present && (!gate || bool_field(body, "nextTool")?) {
                    return Some(none_op());
                }
            }
            if bool_field(body, "already")? {
                return Some(none_op());
            }
            Some(insert_op("input", idx, false))
        }
        _ => None,
    }
}

fn plan_kiro(body: &Json) -> Option<Json> {
    match body.get("cs")?.as_str()? {
        "absent" | "other" => return Some(none_op()),
        "object" => {}
        _ => return None,
    }
    let history = body.get("history")?.as_str()?;
    // modelId hanya presence yang menyeberang; nilai tetap di JS
    // untuk apply. Presence tidak mengubah keputusan insert.
    let _model_id_present = bool_field(body, "modelId")?;
    match history {
        // Non-array dipertahankan persis, tidak ditimpa.
        "other" => Some(none_op()),
        "absent" | "array" => {
            if bool_field(body, "idempotent")? {
                return Some(none_op());
            }
            let first = body.get("first")?;
            let present = bool_field(first, "present")?;
            let has_user = bool_field(first, "hasUser")?;
            let tool = bool_field(first, "tool")?;
            if present && (!has_user || tool) {
                return Some(none_op());
            }
            Some(insert_op("kiroHistory", 0, history == "absent"))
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
pub fn chat_script_plan(projection: &Json) -> Option<Json> {
    let mut total = 0usize;
    if !count_items(projection, &mut total) {
        return None;
    }
    if projection.get("v") != Some(&Json::Num(1.0)) {
        return None;
    }
    let format = match projection.get("format")? {
        Json::Null => None,
        Json::Str(s) if FORMATS.contains(&s.as_str()) => Some(s.as_str()),
        _ => return None,
    };
    let valid = turns_valid(projection)?;
    let body = projection.get("body")?;
    if !body.is_obj() {
        return None;
    }
    let branch = tag_of(Some(body))?;
    // Turns tidak sah / format asing: JS berhenti sebelum membaca
    // cabang body; proyeksi wajib tag absent/other di sini.
    if !valid || format.is_none() {
        return match branch {
            "absent" | "other" => Some(none_op()),
            _ => None,
        };
    }
    match (format, branch) {
        (Some("openai" | "ollama" | "cursor"), "messages") => plan_openai(body),
        (Some("claude"), "claude") => plan_first_gate(body, "messages"),
        (Some("gemini" | "gemini-cli" | "vertex"), "contents") => plan_first_gate(body, "contents"),
        (Some("antigravity"), "requestContents") => match body.get("holder")?.as_str()? {
            "absent" | "other" => Some(none_op()),
            "object" => plan_first_gate(body, "requestContents"),
            _ => None,
        },
        (Some("commandcode"), "paramsMessages") => match body.get("holder")?.as_str()? {
            "absent" | "other" => Some(none_op()),
            "object" => plan_first_gate(body, "paramsMessages"),
            _ => None,
        },
        (Some("openai-responses" | "openai-response" | "codex"), "input") => plan_responses(body),
        (Some("kiro"), "kiro") => plan_kiro(body),
        _ => None,
    }
}

/// Envelope JSON-string untuk napi: `{"result":<op>}` atau None.
pub fn chat_script_plan_json(input: &str) -> Option<String> {
    if input.len() > MAX_PROJECTION_BYTES {
        return None;
    }
    let projection = parse_json(input)?;
    let op = chat_script_plan(&projection)?;
    Some(stringify_json(&Json::obj(vec![("result", op)])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(input: &str) -> Json {
        let out = chat_script_plan_json(input).expect("plan");
        parse_json(&out)
            .and_then(|v| v.get("result").cloned())
            .expect("result")
    }

    const TURNS: &str =
        r#"{"t":"array","items":[{"role":"user","len":5},{"role":"assistant","len":6}]}"#;

    fn proj(format: &str, body: &str) -> String {
        format!(r#"{{"v":1,"format":"{format}","turns":{TURNS},"body":{body}}}"#)
    }

    #[test]
    fn openai_insert_after_prefix_and_gates() {
        let body = r#"{"t":"messages","coll":{"t":"array"},"prefix":["system"],"next":{"present":true,"role":"user","tool":false},"already":false}"#;
        let op = plan(&proj("openai", body));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("insert"));
        assert_eq!(op.get("index"), Some(&Json::Num(1.0)));
        assert_eq!(op.get("result"), Some(&Json::Bool(true)));
        // Next tool-result: tolak.
        let body = r#"{"t":"messages","coll":{"t":"array"},"prefix":[],"next":{"present":true,"role":"user","tool":true},"already":false}"#;
        let op = plan(&proj("openai", body));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
        assert_eq!(op.get("result"), Some(&Json::Bool(false)));
        // Already injected: none.
        let body = r#"{"t":"messages","coll":{"t":"array"},"prefix":[],"next":{"present":false,"role":null,"tool":false},"already":true}"#;
        let op = plan(&proj("openai", body));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
    }

    #[test]
    fn turns_caps_and_alternation_reject() {
        let body = r#"{"t":"absent"}"#;
        for turns in [
            r#"{"t":"other"}"#,
            r#"{"t":"length"}"#,
            // tidak alternasi
            r#"{"t":"array","items":[{"role":"user","len":1},{"role":"user","len":1}]}"#,
            // berakhir user
            r#"{"t":"array","items":[{"role":"user","len":1},{"role":"assistant","len":1},{"role":"user","len":1}]}"#,
            // turn >8000
            r#"{"t":"array","items":[{"role":"user","len":8001},{"role":"assistant","len":1}]}"#,
            // total >64000 (9 x 8000 = 72000, alternasi sah)
            r#"{"t":"array","items":[{"role":"user","len":8000},{"role":"assistant","len":8000},{"role":"user","len":8000},{"role":"assistant","len":8000},{"role":"user","len":8000},{"role":"assistant","len":8000},{"role":"user","len":8000},{"role":"assistant","len":8000},{"role":"user","len":8000}]}"#,
            // role asing / content kosong
            r#"{"t":"array","items":[{"role":null,"len":1},{"role":"assistant","len":1}]}"#,
            r#"{"t":"array","items":[{"role":"user","len":0},{"role":"assistant","len":1}]}"#,
        ] {
            let input = format!(r#"{{"v":1,"format":"openai","turns":{turns},"body":{body}}}"#);
            let op = plan(&input);
            assert_eq!(
                op.get("op").and_then(|v| v.as_str()),
                Some("none"),
                "{turns}"
            );
        }
    }

    #[test]
    fn responses_shorthand_prefix_and_prev_gate() {
        // Shorthand system tanpa type = prefix; next user shorthand.
        let body = r#"{"t":"input","coll":{"t":"array"},"prev":false,"conv":false,"scanned":[{"type":"absent","role":"system","roleString":true},{"type":"absent","role":"user","roleString":true}],"nextPresent":true,"nextTool":false,"already":false}"#;
        let op = plan(&proj("codex", body));
        assert_eq!(op.get("index"), Some(&Json::Num(1.0)));
        // previous_response_id: tolak walau scanned kosong.
        let body = r#"{"t":"input","coll":{"t":"array"},"prev":true,"conv":false,"scanned":[],"nextPresent":false,"nextTool":false,"already":false}"#;
        let op = plan(&proj("openai-responses", body));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
        // Item type asing sebagai next: tolak.
        let body = r#"{"t":"input","coll":{"t":"array"},"prev":false,"conv":false,"scanned":[{"type":"other","role":null,"roleString":false}],"nextPresent":true,"nextTool":false,"already":false}"#;
        let op = plan(&proj("openai-response", body));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
    }

    #[test]
    fn kiro_history_states() {
        let mk = |history: &str, idem: bool, present: bool, has_user: bool, tool: bool| {
            format!(
                r#"{{"t":"kiro","cs":"object","history":"{history}","modelId":true,"idempotent":{idem},"first":{{"present":{present},"hasUser":{has_user},"tool":{tool}}}}}"#
            )
        };
        let op = plan(&proj("kiro", &mk("absent", false, false, false, false)));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("insert"));
        assert_eq!(op.get("createHistory"), Some(&Json::Bool(true)));
        // Non-array dipertahankan: none.
        let op = plan(&proj("kiro", &mk("other", false, false, false, false)));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
        // Idempoten SEP: none.
        let op = plan(&proj("kiro", &mk("array", true, true, true, false)));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
        // First assistant / toolResults: none.
        let op = plan(&proj("kiro", &mk("array", false, true, false, false)));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
        let op = plan(&proj("kiro", &mk("array", false, true, true, true)));
        assert_eq!(op.get("op").and_then(|v| v.as_str()), Some("none"));
    }

    #[test]
    fn invalid_projection_is_none() {
        assert!(chat_script_plan_json("{}").is_none());
        assert!(chat_script_plan_json("bukan json").is_none());
        assert!(chat_script_plan_json(&"x".repeat(MAX_PROJECTION_BYTES + 1)).is_none());
        // Cabang tidak cocok label format: fallback, bukan tebakan.
        let body = r#"{"t":"claude","coll":{"t":"array"},"first":{"present":false,"role":null,"tool":false},"already":false}"#;
        assert!(chat_script_plan_json(&proj("openai", body)).is_none());
    }

    /// Apply rencana ke body Json (harness tes saja; produksi JS
    /// yang menerapkan ke referensi asli). Seq dibangun dari turns
    /// fixture, cerminan applyChatPlan JS.
    fn seq_for(format: &str, turns: &Json, model_id: Option<&Json>) -> Vec<Json> {
        let items = turns.as_arr().expect("turns array");
        items
            .iter()
            .map(|t| {
                let role = t.get("role").and_then(|v| v.as_str()).unwrap();
                let content = t.get("content").cloned().unwrap();
                match format {
                    "openai" | "ollama" | "cursor" => {
                        Json::obj(vec![("role", Json::str(role)), ("content", content)])
                    }
                    "claude" | "commandcode" => Json::obj(vec![
                        ("role", Json::str(role)),
                        (
                            "content",
                            Json::Arr(vec![Json::obj(vec![
                                ("type", Json::str("text")),
                                ("text", content),
                            ])]),
                        ),
                    ]),
                    "gemini" | "gemini-cli" | "vertex" | "antigravity" => Json::obj(vec![
                        (
                            "role",
                            Json::str(if role == "assistant" { "model" } else { "user" }),
                        ),
                        ("parts", Json::Arr(vec![Json::obj(vec![("text", content)])])),
                    ]),
                    "openai-responses" | "openai-response" | "codex" => Json::obj(vec![
                        ("type", Json::str("message")),
                        ("role", Json::str(role)),
                        (
                            "content",
                            Json::Arr(vec![Json::obj(vec![
                                (
                                    "type",
                                    Json::str(if role == "assistant" {
                                        "output_text"
                                    } else {
                                        "input_text"
                                    }),
                                ),
                                ("text", content),
                            ])]),
                        ),
                    ]),
                    "kiro" => {
                        if role == "user" {
                            let mut user = vec![("content", content)];
                            if let Some(mid) = model_id {
                                user.push(("modelId", mid.clone()));
                            }
                            Json::obj(vec![("userInputMessage", Json::obj(user))])
                        } else {
                            Json::obj(vec![(
                                "assistantResponseMessage",
                                Json::obj(vec![("content", content)]),
                            )])
                        }
                    }
                    other => panic!("format {other}"),
                }
            })
            .collect()
    }

    fn apply_op(body: &mut Json, format: &str, turns: &Json, op: &Json) -> bool {
        if op.get("op").and_then(|v| v.as_str()) == Some("none") {
            return false;
        }
        let collection = op.get("collection").and_then(|v| v.as_str()).unwrap();
        let index = match op.get("index") {
            Some(Json::Num(n)) => *n as usize,
            _ => panic!("index"),
        };
        // modelId apply: cerminan JS (current dulu, lalu history).
        let model_id = if format == "kiro" {
            let cs = body.get("conversationState");
            let current = cs
                .and_then(|c| c.get("currentMessage"))
                .and_then(|c| c.get("userInputMessage"))
                .and_then(|u| u.get("modelId"))
                .filter(|v| !matches!(v, Json::Null | Json::Bool(false)))
                .filter(|v| v.as_str() != Some(""));
            current.cloned().or_else(|| {
                cs.and_then(|c| c.get("history"))
                    .and_then(|h| h.as_arr())
                    .and_then(|arr| {
                        arr.iter().find_map(|it| {
                            it.get("userInputMessage")
                                .and_then(|u| u.get("modelId"))
                                .filter(|v| {
                                    !matches!(v, Json::Null | Json::Bool(false))
                                        && v.as_str() != Some("")
                                })
                                .cloned()
                        })
                    })
            })
        } else {
            None
        };
        let seq = seq_for(format, turns, model_id.as_ref());
        let arr: &mut Vec<Json> = match collection {
            "messages" => body
                .get_mut("messages")
                .and_then(|v| v.as_arr_mut())
                .expect("messages"),
            "input" => body
                .get_mut("input")
                .and_then(|v| v.as_arr_mut())
                .expect("input"),
            "contents" => body
                .get_mut("contents")
                .and_then(|v| v.as_arr_mut())
                .expect("contents"),
            "requestContents" => body
                .get_mut("request")
                .and_then(|r| r.get_mut("contents"))
                .and_then(|v| v.as_arr_mut())
                .expect("request.contents"),
            "paramsMessages" => body
                .get_mut("params")
                .and_then(|p| p.get_mut("messages"))
                .and_then(|v| v.as_arr_mut())
                .expect("params.messages"),
            "kiroHistory" => {
                let create = op.get("createHistory") == Some(&Json::Bool(true));
                let cs = body.get_mut("conversationState").expect("cs");
                if create {
                    cs.set("history", Json::Arr(vec![]));
                }
                cs.get_mut("history")
                    .and_then(|v| v.as_arr_mut())
                    .expect("history")
            }
            other => panic!("collection {other}"),
        };
        for (i, item) in seq.into_iter().enumerate() {
            arr.insert(index + i, item);
        }
        true
    }

    #[test]
    fn golden_replay_100_persen() {
        let fixture = include_str!("../fixtures/chat-script-golden.json");
        let root = parse_json(fixture).expect("fixture json");
        let cases = root.get("cases").and_then(|v| v.as_arr()).expect("cases");
        assert!(cases.len() >= 200, "golden menyusut: {}", cases.len());
        let mut ok = 0usize;
        for case in cases {
            let name = case.get("name").and_then(|v| v.as_str()).unwrap_or("?");
            let format = case.get("format").and_then(|v| v.as_str()).unwrap_or("");
            let projection = case.get("projection").expect("projection");
            let op =
                chat_script_plan(projection).unwrap_or_else(|| panic!("plan None untuk {name}"));
            let mut body = case.get("body").cloned().expect("body");
            let turns = case.get("turns").expect("turns");
            let result = apply_op(&mut body, format, turns, &op);
            let expected = case.get("expected").expect("expected");
            assert_eq!(&body, expected, "mismatch golden {name}");
            assert_eq!(
                Some(&Json::Bool(result)),
                case.get("result"),
                "return mismatch golden {name}"
            );
            ok += 1;
        }
        assert_eq!(ok, cases.len());
    }
}
