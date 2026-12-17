//! utils/sessionManager.js (jalur deterministik): extractClientSessionId +
//! toNumericSessionId. Jalur acak JS (deriveSessionId/assistant-text store)
//! tidak ditiru: caller menyuplai entropy.fallbackSessionId bila perlu.

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::js::*;

pub fn normalize_session_id(value: Option<&Value>) -> Option<String> {
    let v = js_trim(value?.as_str()?);
    // JS: value.length = unit UTF-16, bukan jumlah char.
    if v.is_empty() || v.encode_utf16().count() > 256 {
        return None;
    }
    Some(v.to_string())
}

fn extract_claude_code_session(user_id: Option<&Value>) -> Option<String> {
    let user_id = user_id?.as_str()?;
    if user_id.is_empty() {
        return None;
    }
    // /_session_([a-f0-9-]+)$/
    if let Some(idx) = user_id.rfind("_session_") {
        let tail = &user_id[idx + 9..];
        if !tail.is_empty()
            && tail
                .chars()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase() || c == '-')
        {
            return Some(tail.to_string());
        }
    }
    if user_id.starts_with('{') {
        if let Ok(parsed) = serde_json::from_str::<Value>(user_id) {
            return normalize_session_id(get(Some(&parsed), "session_id"));
        }
    }
    None
}

fn header_value(headers: Option<&Value>, key: &str) -> Option<String> {
    let headers = headers?;
    if !headers.is_object() {
        return None;
    }
    let v = get(Some(headers), key)
        .filter(|v| !v.is_null())
        .or_else(|| get(Some(headers), &key.to_ascii_lowercase()));
    normalize_session_id(v)
}

/// /^[a-z]+\/([0-9a-f-]{36})\//i pada requestId
fn antigravity_conv_uuid(request_id: &str) -> Option<String> {
    let (prefix, rest) = request_id.split_once('/')?;
    if prefix.is_empty() || !prefix.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let (uuid, _) = rest.split_once('/')?;
    if uuid.len() == 36 && uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        Some(uuid.to_string())
    } else {
        None
    }
}

fn extract_antigravity_session(body: &Value) -> Option<String> {
    let sid = get(get(Some(body), "request"), "sessionId");
    if let Some(sid) = sid {
        if !sid.is_null() && sid.as_str() != Some("") {
            return normalize_session_id(Some(&Value::String(js_string(Some(sid)))));
        }
    }
    let request_id = get_str(Some(body), "requestId")?;
    antigravity_conv_uuid(request_id).and_then(|u| normalize_session_id(Some(&Value::String(u))))
}

pub fn extract_client_session_id(headers: Option<&Value>, body: &Value) -> Option<String> {
    let claude = extract_claude_code_session(get(get(Some(body), "metadata"), "user_id"))
        .or_else(|| header_value(headers, "x-claude-code-session-id"));
    if let Some(c) = claude {
        return Some(format!("claude:{c}"));
    }
    if let Some(ag) = extract_antigravity_session(body) {
        return Some(format!("antigravity:{ag}"));
    }
    for key in [
        "x-session-id",
        "session-id",
        "session_id",
        "x-amp-thread-id",
    ] {
        if let Some(v) = header_value(headers, key) {
            return Some(v);
        }
    }
    if let Some(v) = header_value(headers, "x-client-request-id") {
        return Some(v);
    }
    normalize_session_id(get(Some(body), "prompt_cache_key"))
        .or_else(|| normalize_session_id(get(Some(body), "session_id")))
        .or_else(|| normalize_session_id(get(Some(body), "conversation_id")))
        .or_else(|| normalize_session_id(get(get(Some(body), "metadata"), "user_id")))
}

/// resolveSessionId jalur deterministik; Err bila JS akan mengacak.
pub fn resolve_session_id(
    headers: Option<&Value>,
    body: &Value,
    fallback: Option<&str>,
) -> Result<String, String> {
    if let Some(s) = extract_client_session_id(headers, body) {
        return Ok(s);
    }
    fallback
        .map(|s| s.to_string())
        .ok_or_else(|| "nondeterministic session id: supply entropy.fallbackSessionId".to_string())
}

pub fn to_numeric_session_id(session_id: &Value) -> Option<String> {
    let v = normalize_session_id(Some(session_id))?;
    let digits = v.strip_prefix('-').unwrap_or(&v);
    if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
        return Some(v);
    }
    let digest = Sha256::digest(v.as_bytes());
    let n = u64::from_be_bytes(digest[..8].try_into().unwrap()) & 0x7fff_ffff_ffff_ffff;
    Some(format!("-{n}"))
}

/// utils/claudeCloaking.js extractClaudeSessionIdFromUserId
pub fn extract_claude_session_id_from_user_id(user_id: Option<&Value>) -> Option<String> {
    let user_id = user_id?.as_str()?;
    if user_id.is_empty() {
        return None;
    }
    if user_id.starts_with('{') {
        let parsed: Value = serde_json::from_str(user_id).ok()?;
        let sid = get_str(Some(&parsed), "session_id")?;
        if sid.is_empty() {
            return None;
        }
        let clean = js_trim(strip_claude_prefix(sid)).to_string();
        return if clean.is_empty() { None } else { Some(clean) };
    }
    let clean = js_trim(strip_claude_prefix(user_id)).to_string();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn strip_claude_prefix(s: &str) -> &str {
    if starts_with_ci(s, "claude:") {
        &s[7..]
    } else {
        s
    }
}
