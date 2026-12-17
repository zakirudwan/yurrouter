//! Backoff + fallback classification. Mirror errorConfig.js constants.

pub const BACKOFF_BASE_MS: u64 = 2000;
pub const BACKOFF_MAX_MS: u64 = 5 * 60 * 1000;
pub const BACKOFF_MAX_LEVEL: u32 = 15;
pub const TRANSIENT_COOLDOWN_MS: u64 = 30 * 1000;
pub const MAX_RATE_LIMIT_COOLDOWN_MS: u64 = 30 * 60 * 1000;
const COOLDOWN_LONG: u64 = 2 * 60 * 1000;
const COOLDOWN_SHORT: u64 = 5 * 1000;

/// JS getQuotaCooldown: level=max(0,level-1); min(base*2^level, max).
/// baseMs non-finite/<=0 -> default (JS Number.isFinite check).
pub fn get_quota_cooldown(backoff_level: u32, base_ms: Option<f64>) -> u64 {
    let level = backoff_level.saturating_sub(1);
    let base = match base_ms {
        Some(b) if b.is_finite() && b > 0.0 => b,
        _ => BACKOFF_BASE_MS as f64,
    };
    let cooldown = base * 2f64.powi(level as i32);
    cooldown.min(BACKOFF_MAX_MS as f64) as u64
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FallbackDecision {
    pub should_fallback: bool,
    pub cooldown_ms: u64,
    pub new_backoff_level: Option<u32>,
    pub model_scoped: bool,
    pub request_scoped: bool,
}

struct Rule {
    provider: Option<&'static str>,
    text: Option<&'static str>,
    status: Option<u16>,
    cooldown_ms: Option<u64>,
    backoff: bool,
    model_scoped: bool,
}
const fn text_rule(provider: Option<&'static str>, text: &'static str, cooldown_ms: u64) -> Rule {
    Rule {
        provider,
        text: Some(text),
        status: None,
        cooldown_ms: Some(cooldown_ms),
        backoff: false,
        model_scoped: false,
    }
}
const fn backoff_rule(provider: Option<&'static str>, text: &'static str) -> Rule {
    Rule {
        provider,
        text: Some(text),
        status: None,
        cooldown_ms: None,
        backoff: true,
        model_scoped: false,
    }
}
const fn status_rule(status: u16, cooldown_ms: u64) -> Rule {
    Rule {
        provider: None,
        text: None,
        status: Some(status),
        cooldown_ms: Some(cooldown_ms),
        backoff: false,
        model_scoped: false,
    }
}

/// ERROR_RULES order = priority (text first, then status).
const ERROR_RULES: &[Rule] = &[
    text_rule(
        Some("codex"),
        "model is not supported when using codex with a chatgpt account",
        MAX_RATE_LIMIT_COOLDOWN_MS,
    ),
    backoff_rule(Some("codebuddy-intl"), "request illegal"),
    backoff_rule(Some("codebuddy-intl"), "conversation id missing"),
    Rule {
        provider: Some("nvidia"),
        text: Some("degraded"),
        status: None,
        cooldown_ms: Some(15 * 60 * 1000),
        backoff: false,
        model_scoped: true,
    },
    text_rule(None, "no credentials", COOLDOWN_LONG),
    text_rule(None, "request not allowed", COOLDOWN_SHORT),
    text_rule(None, "improperly formed request", COOLDOWN_LONG),
    backoff_rule(None, "rate limit"),
    backoff_rule(None, "too many requests"),
    backoff_rule(None, "rate_limit_exceeded"),
    backoff_rule(None, "tokens per minute"),
    backoff_rule(None, "requests per minute"),
    backoff_rule(None, "exceeded your current quota"),
    backoff_rule(None, "quota exceeded"),
    backoff_rule(None, "insufficient credit"),
    backoff_rule(None, "credit balance is too low"),
    backoff_rule(None, "capacity"),
    backoff_rule(None, "overloaded"),
    status_rule(401, COOLDOWN_LONG),
    status_rule(402, COOLDOWN_LONG),
    status_rule(403, COOLDOWN_LONG),
    status_rule(404, COOLDOWN_LONG),
    Rule {
        provider: None,
        text: None,
        status: Some(429),
        cooldown_ms: None,
        backoff: true,
        model_scoped: false,
    },
];

/// JS checkFallbackError. error_text already stringified by caller.
pub fn check_fallback_error(
    status: u16,
    error_text: Option<&str>,
    backoff_level: u32,
    provider: Option<&str>,
    base_ms: Option<f64>,
) -> FallbackDecision {
    let lower = error_text.unwrap_or("").to_lowercase();
    for rule in ERROR_RULES {
        if let Some(p) = rule.provider {
            if Some(p) != provider {
                continue;
            }
        }
        let text_hit = rule
            .text
            .map(|t| !lower.is_empty() && lower.contains(t))
            .unwrap_or(false);
        let status_hit = rule.status.map(|s| s == status).unwrap_or(false);
        if text_hit || status_hit {
            if rule.backoff {
                let new_level = (backoff_level + 1).min(BACKOFF_MAX_LEVEL);
                return FallbackDecision {
                    should_fallback: true,
                    cooldown_ms: get_quota_cooldown(new_level, base_ms),
                    new_backoff_level: Some(new_level),
                    model_scoped: false,
                    request_scoped: false,
                };
            }
            return FallbackDecision {
                should_fallback: true,
                cooldown_ms: rule.cooldown_ms.unwrap_or(0),
                new_backoff_level: None,
                // JS: modelScoped only set on text-rule branch.
                model_scoped: text_hit && rule.model_scoped,
                request_scoped: false,
            };
        }
    }
    if (400..500).contains(&status) && ![401, 402, 403, 429].contains(&status) {
        return FallbackDecision {
            should_fallback: false,
            cooldown_ms: 0,
            new_backoff_level: None,
            model_scoped: false,
            request_scoped: true,
        };
    }
    FallbackDecision {
        should_fallback: true,
        cooldown_ms: TRANSIENT_COOLDOWN_MS,
        new_backoff_level: None,
        model_scoped: false,
        request_scoped: false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorScope {
    Model,
    Account,
}

const ACCOUNT_CODES: &[&str] = &[
    "invalid_api_key",
    "account_quota_exceeded",
    "key_rate_limit_exceeded",
    "insufficient_quota",
    "token_expired",
    "billing_hard_limit_reached",
];
const MODEL_CODES: &[&str] = &[
    "model_rate_limit_exceeded",
    "model_quota_exceeded",
    "model_capacity_exhausted",
    "model_not_in_plan",
    "model_not_supported",
    "model_not_found",
    "model_access_denied",
];

/// JS classifyErrorScope persis (accountFallback.js):
/// 1) sinyal terstruktur hanya bila SELURUH teks JSON valid dan hanya
///    dari `parsed.error` (bila objek) atau `parsed` sendiri — scope/
///    code/type/model bersarang lebih dalam diabaikan, sama seperti JS;
/// 2) regex teks MODEL_LIMIT_RE lalu ACCOUNT_LIMIT_RE dengan word
///    boundary ASCII (\b JS): "monkey quota", "account quotas",
///    "key limits" BUKAN sinyal account;
/// 3) substring includes persis daftar JS; 4) 429/503 menyebut model.
pub fn classify_error_scope(
    status: u16,
    error_text: Option<&str>,
    model: Option<&str>,
) -> ErrorScope {
    let text = error_text.unwrap_or("");
    if let Some(scope) = structured_scope(status, text, model) {
        return scope;
    }
    let lower = text.to_lowercase();
    if model_limit_re(&lower)
        || lower.contains("model_not_in_plan")
        || lower.contains("model is not supported")
        || lower.contains("invalid model")
        || lower.contains("model not found")
        || lower.contains("unknown model")
    {
        return ErrorScope::Model;
    }
    if account_limit_re(&lower)
        || lower.contains("invalid api key")
        || lower.contains("invalid_api_key")
        || lower.contains("incorrect api key")
        || lower.contains("api key not valid")
        || lower.contains("insufficient_quota")
        || lower.contains("insufficient balance")
        || lower.contains("billing hard limit")
        || lower.contains("token_expired")
        || lower.contains("token expired")
    {
        return ErrorScope::Account;
    }
    if (status == 429 || status == 503) && names_requested_model(&lower, model) {
        return ErrorScope::Model;
    }
    ErrorScope::Model
}

// ── Regex word-boundary (tanpa crate regex; pola tetap dari JS) ──────

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}
fn boundary_before(b: &[u8], pos: usize) -> bool {
    pos == 0 || !is_word(b[pos - 1])
}
fn boundary_after(b: &[u8], end: usize) -> bool {
    end >= b.len() || !is_word(b[end])
}
fn lit(b: &[u8], pos: usize, s: &str) -> Option<usize> {
    if b[pos..].starts_with(s.as_bytes()) {
        Some(pos + s.len())
    } else {
        None
    }
}
fn sep(b: &[u8], pos: usize) -> Option<usize> {
    match b.get(pos) {
        Some(b' ' | b'_' | b'-') => Some(pos + 1),
        _ => None,
    }
}
/// rate[ _-]?limit
fn rate_limit(b: &[u8], pos: usize) -> Vec<usize> {
    let mut out = Vec::new();
    if let Some(e) = lit(b, pos, "rate") {
        if let Some(e2) = lit(b, e, "limit") {
            out.push(e2);
        }
        if let Some(s) = sep(b, e) {
            if let Some(e2) = lit(b, s, "limit") {
                out.push(e2);
            }
        }
    }
    out
}
/// (?:account|(?:api[ _-]?)?key|organization|project|workspace)
fn account_subject(b: &[u8], pos: usize) -> Vec<usize> {
    let mut out = Vec::new();
    for s in ["account", "organization", "project", "workspace", "key"] {
        if let Some(e) = lit(b, pos, s) {
            out.push(e);
        }
    }
    if let Some(e) = lit(b, pos, "api") {
        if let Some(e2) = lit(b, e, "key") {
            out.push(e2);
        }
        if let Some(s) = sep(b, e) {
            if let Some(e2) = lit(b, s, "key") {
                out.push(e2);
            }
        }
    }
    out
}

/// /\ball models\b|\bSUBJECT[ _-](?:wide|level|rate[ _-]?limit|quota|
/// limit|credits|budget)\b|\b(?:limit|quota) (?:exceeded |reached )?for
/// (?:this |the |your )?SUBJECT\b/
fn account_limit_re(lower: &str) -> bool {
    let b = lower.as_bytes();
    for pos in 0..b.len() {
        if !boundary_before(b, pos) || !is_word(b[pos]) {
            continue;
        }
        if let Some(e) = lit(b, pos, "all models") {
            if boundary_after(b, e) {
                return true;
            }
        }
        for subj_end in account_subject(b, pos) {
            if let Some(s) = sep(b, subj_end) {
                let mut ends: Vec<usize> = ["wide", "level", "quota", "limit", "credits", "budget"]
                    .iter()
                    .filter_map(|w| lit(b, s, w))
                    .collect();
                ends.extend(rate_limit(b, s));
                if ends.iter().any(|&e| boundary_after(b, e)) {
                    return true;
                }
            }
        }
        for head in ["limit", "quota"] {
            let Some(mut p) = lit(b, pos, head) else {
                continue;
            };
            let Some(p2) = lit(b, p, " ") else { continue };
            p = p2;
            // (?:exceeded |reached )? — cabang opsional dicoba semua.
            let mut starts = vec![p];
            for mid in ["exceeded ", "reached "] {
                if let Some(e) = lit(b, p, mid) {
                    starts.push(e);
                }
            }
            for start in starts {
                let Some(after_for) = lit(b, start, "for ") else {
                    continue;
                };
                let mut subj_starts = vec![after_for];
                for det in ["this ", "the ", "your "] {
                    if let Some(e) = lit(b, after_for, det) {
                        subj_starts.push(e);
                    }
                }
                for ss in subj_starts {
                    if account_subject(b, ss).iter().any(|&e| boundary_after(b, e)) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// /\b(?:per[ -]model|model[ _-](?:specific|quota|rate[ _-]?limit|
/// limit|capacity)|for (?:this |the |requested )model)\b/
fn model_limit_re(lower: &str) -> bool {
    let b = lower.as_bytes();
    for pos in 0..b.len() {
        if !boundary_before(b, pos) || !is_word(b[pos]) {
            continue;
        }
        if let Some(e) = lit(b, pos, "per") {
            if matches!(b.get(e), Some(b' ' | b'-')) {
                if let Some(e2) = lit(b, e + 1, "model") {
                    if boundary_after(b, e2) {
                        return true;
                    }
                }
            }
        }
        if let Some(e) = lit(b, pos, "model") {
            if let Some(s) = sep(b, e) {
                let mut ends: Vec<usize> = ["specific", "quota", "limit", "capacity"]
                    .iter()
                    .filter_map(|w| lit(b, s, w))
                    .collect();
                ends.extend(rate_limit(b, s));
                if ends.iter().any(|&e2| boundary_after(b, e2)) {
                    return true;
                }
            }
        }
        if let Some(e) = lit(b, pos, "for ") {
            for det in ["this ", "the ", "requested "] {
                if let Some(d) = lit(b, e, det) {
                    if let Some(e2) = lit(b, d, "model") {
                        if boundary_after(b, e2) {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

// ── JSON terstruktur persis JS (parser minimal tanpa dependensi) ────

#[derive(Debug, Clone, PartialEq)]
enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    fn get<'a>(&'a self, key: &str) -> Option<&'a Json> {
        match self {
            // Kunci duplikat: JS JSON.parse yang terakhir menang.
            Json::Obj(entries) => entries.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    fn is_truthy(&self) -> bool {
        match self {
            Json::Null | Json::Bool(false) => false,
            Json::Bool(true) => true,
            Json::Num(n) => *n != 0.0 && !n.is_nan(),
            Json::Str(s) => !s.is_empty(),
            Json::Arr(_) | Json::Obj(_) => true,
        }
    }
    /// String(value || "") ala JS untuk field scope.
    fn js_scope_string(value: Option<&Json>) -> String {
        match value {
            Some(v) if v.is_truthy() => v.js_string(),
            _ => String::new(),
        }
    }
    fn js_string(&self) -> String {
        match self {
            Json::Null => "null".into(),
            Json::Bool(v) => v.to_string(),
            Json::Num(n) => {
                if n.fract() == 0.0 && n.abs() < 1e15 {
                    format!("{}", *n as i64)
                } else {
                    format!("{n}")
                }
            }
            Json::Str(s) => s.clone(),
            // Array JS: elemen null -> "", bersarang rekursif, objek
            // -> "[object Object]" (scope:["account"] == "account").
            Json::Arr(items) => items
                .iter()
                .map(|i| match i {
                    Json::Null => String::new(),
                    other => other.js_string(),
                })
                .collect::<Vec<_>>()
                .join(","),
            Json::Obj(_) => "[object Object]".into(),
        }
    }
}

fn structured_scope(status: u16, text: &str, model: Option<&str>) -> Option<ErrorScope> {
    let parsed = JsonParser::new(text).parse()?;
    // const err = parsed?.error && typeof parsed.error === "object"
    //   ? parsed.error : parsed;  (array error juga typeof object di JS,
    //   tapi field scope/code di array JSON selalu undefined)
    let err = match parsed.get("error") {
        Some(e @ (Json::Obj(_) | Json::Arr(_))) => e,
        _ => &parsed,
    };
    let scope = Json::js_scope_string(err.get("scope")).to_lowercase();
    match scope.as_str() {
        "key" | "api_key" | "account" => return Some(ErrorScope::Account),
        "model" => return Some(ErrorScope::Model),
        _ => {}
    }
    for field in ["code", "type"] {
        if let Some(Json::Str(code)) = err.get(field) {
            let c = code.to_lowercase();
            if ACCOUNT_CODES.contains(&c.as_str()) {
                return Some(ErrorScope::Account);
            }
            if MODEL_CODES.contains(&c.as_str()) {
                return Some(ErrorScope::Model);
            }
        }
    }
    if status == 429 {
        if let (Some(Json::Str(err_model)), Some(m)) = (err.get("model"), model) {
            if !m.is_empty() && err_model.to_lowercase() == m.to_lowercase() {
                return Some(ErrorScope::Model);
            }
        }
    }
    None
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> JsonParser<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            bytes: text.as_bytes(),
            pos: 0,
            depth: 0,
        }
    }
    fn parse(mut self) -> Option<Json> {
        let value = self.value()?;
        self.ws();
        if self.pos == self.bytes.len() {
            Some(value)
        } else {
            None
        }
    }
    fn ws(&mut self) {
        while matches!(self.bytes.get(self.pos), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }
    fn value(&mut self) -> Option<Json> {
        self.ws();
        match *self.bytes.get(self.pos)? {
            b'{' => {
                self.depth += 1;
                if self.depth > 512 {
                    return None;
                }
                self.pos += 1;
                let mut entries = Vec::new();
                self.ws();
                if self.bytes.get(self.pos) == Some(&b'}') {
                    self.pos += 1;
                    self.depth -= 1;
                    return Some(Json::Obj(entries));
                }
                loop {
                    self.ws();
                    let key = self.string()?;
                    self.ws();
                    if self.bytes.get(self.pos) != Some(&b':') {
                        return None;
                    }
                    self.pos += 1;
                    let val = self.value()?;
                    entries.push((key, val));
                    self.ws();
                    match self.bytes.get(self.pos) {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => {
                            self.pos += 1;
                            self.depth -= 1;
                            return Some(Json::Obj(entries));
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                self.depth += 1;
                if self.depth > 512 {
                    return None;
                }
                self.pos += 1;
                let mut items = Vec::new();
                self.ws();
                if self.bytes.get(self.pos) == Some(&b']') {
                    self.pos += 1;
                    self.depth -= 1;
                    return Some(Json::Arr(items));
                }
                loop {
                    items.push(self.value()?);
                    self.ws();
                    match self.bytes.get(self.pos) {
                        Some(b',') => self.pos += 1,
                        Some(b']') => {
                            self.pos += 1;
                            self.depth -= 1;
                            return Some(Json::Arr(items));
                        }
                        _ => return None,
                    }
                }
            }
            b'"' => self.string().map(Json::Str),
            b't' => self.keyword("true", Json::Bool(true)),
            b'f' => self.keyword("false", Json::Bool(false)),
            b'n' => self.keyword("null", Json::Null),
            b'-' | b'0'..=b'9' => self.number(),
            _ => None,
        }
    }
    fn keyword(&mut self, word: &str, value: Json) -> Option<Json> {
        if self.bytes[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            Some(value)
        } else {
            None
        }
    }
    fn number(&mut self) -> Option<Json> {
        let start = self.pos;
        if self.bytes.get(self.pos) == Some(&b'-') {
            self.pos += 1;
        }
        match self.bytes.get(self.pos) {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return None,
        }
        if self.bytes.get(self.pos) == Some(&b'.') {
            self.pos += 1;
            if !matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                return None;
            }
            while matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.bytes.get(self.pos), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.bytes.get(self.pos), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                return None;
            }
            while matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        std::str::from_utf8(&self.bytes[start..self.pos])
            .ok()?
            .parse::<f64>()
            .ok()
            .map(Json::Num)
    }
    fn string(&mut self) -> Option<String> {
        if self.bytes.get(self.pos) != Some(&b'"') {
            return None;
        }
        self.pos += 1;
        let mut out = String::new();
        loop {
            let byte = *self.bytes.get(self.pos)?;
            match byte {
                b'"' => {
                    self.pos += 1;
                    return Some(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = *self.bytes.get(self.pos)?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let unit = self.hex4()?;
                            if (0xd800..0xdc00).contains(&unit) {
                                // Pasangan surrogate bila diikuti \uDC00-DFFF.
                                if self.bytes[self.pos..].starts_with(b"\\u") {
                                    let save = self.pos;
                                    self.pos += 2;
                                    match self.hex4() {
                                        Some(low) if (0xdc00..0xe000).contains(&low) => {
                                            let c =
                                                0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
                                            out.push(char::from_u32(c).unwrap_or('\u{fffd}'));
                                        }
                                        _ => {
                                            self.pos = save;
                                            out.push('\u{fffd}');
                                        }
                                    }
                                } else {
                                    out.push('\u{fffd}');
                                }
                            } else if (0xdc00..0xe000).contains(&unit) {
                                out.push('\u{fffd}');
                            } else {
                                out.push(char::from_u32(unit).unwrap_or('\u{fffd}'));
                            }
                        }
                        _ => return None,
                    }
                }
                0x00..=0x1f => return None,
                _ => {
                    // Salin satu char UTF-8 utuh (input &str valid).
                    let rest = std::str::from_utf8(&self.bytes[self.pos..]).ok()?;
                    let ch = rest.chars().next()?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
    }
    fn hex4(&mut self) -> Option<u32> {
        let slice = self.bytes.get(self.pos..self.pos + 4)?;
        let text = std::str::from_utf8(slice).ok()?;
        let value = u32::from_str_radix(text, 16).ok()?;
        self.pos += 4;
        Some(value)
    }
}

fn names_requested_model(lower: &str, model: Option<&str>) -> bool {
    let Some(model) = model.filter(|m| !m.is_empty()) else {
        return false;
    };
    let full = model.to_lowercase();
    let short = full.rsplit('/').next().unwrap_or(&full);
    lower
        .split(|c: char| c.is_whitespace() || "\"'`,;=()[]{}".contains(c))
        .any(|raw| {
            let word = raw.trim_end_matches(['.', ':']);
            word == full || (!short.is_empty() && word == short)
        })
}
