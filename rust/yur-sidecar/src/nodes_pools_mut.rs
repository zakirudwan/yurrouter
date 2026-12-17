//! Batch mutasi API Rust #4 (docs/rust-nodes-pools-mutation-spec.md):
//! fungsi murni keputusan POST /api/provider-nodes +
//! POST /api/proxy-pools subset aman, cermin route +
//! nodesRepo/proxyPoolsRepo JS. I/O (body, auth, transaksi,
//! fallback, notify) di main.rs dan
//! yur_db::nodes_pools_writer.

use serde_json::{json, Map, Value};
use yur_db::nodes_pools_writer::NodesPoolsDecision;

#[derive(Debug, Clone, PartialEq)]
pub enum TextField {
    Absent,
    Null,
    Text(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum BoolField {
    Absent,
    Null,
    Bool(bool),
}

#[derive(Debug, Clone, PartialEq)]
pub struct NodeBody {
    pub name: TextField,
    pub prefix: TextField,
    pub api_type: TextField,
    pub base_url: TextField,
    pub node_type: TextField,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PoolBody {
    pub name: TextField,
    pub proxy_url: TextField,
    pub no_proxy: TextField,
    pub is_active: BoolField,
    pub strict_proxy: BoolField,
    pub pool_type: TextField,
}

pub enum NodeShape {
    Fallback,
    Malformed,
    Fields(NodeBody),
}

pub enum PoolShape {
    Fallback,
    Malformed,
    Fields(PoolBody),
}

enum ObjParse {
    Fallback,
    Malformed,
    Obj(Map<String, Value>),
}

/// Parse body bersama: surrogate/nesting dalam = fallback,
/// JSON rusak = Malformed (catch route -> 500 generik),
/// non-objek = fallback (destrukturisasi JS longgar).
fn parse_obj(bytes: &[u8]) -> ObjParse {
    if crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return ObjParse::Fallback;
    }
    match serde_json::from_slice::<Value>(bytes) {
        Err(_) => ObjParse::Malformed,
        Ok(Value::Object(map)) => ObjParse::Obj(map),
        Ok(_) => ObjParse::Fallback,
    }
}

fn text_field(obj: &Map<String, Value>, key: &str) -> Option<TextField> {
    match obj.get(key) {
        None => Some(TextField::Absent),
        Some(Value::Null) => Some(TextField::Null),
        Some(Value::String(s)) => Some(TextField::Text(s.clone())),
        Some(_) => None,
    }
}

fn bool_field(obj: &Map<String, Value>, key: &str) -> Option<BoolField> {
    match obj.get(key) {
        None => Some(BoolField::Absent),
        Some(Value::Null) => Some(BoolField::Null),
        Some(Value::Bool(b)) => Some(BoolField::Bool(*b)),
        Some(_) => None,
    }
}

/// Klasifikasi body POST provider-nodes: kunci subset
/// {name,prefix,apiType,baseUrl,type} string/null/absen.
pub fn node_body_shape(bytes: &[u8]) -> NodeShape {
    let obj = match parse_obj(bytes) {
        ObjParse::Fallback => return NodeShape::Fallback,
        ObjParse::Malformed => return NodeShape::Malformed,
        ObjParse::Obj(obj) => obj,
    };
    if obj.keys().any(|k| {
        !matches!(
            k.as_str(),
            "name" | "prefix" | "apiType" | "baseUrl" | "type"
        )
    }) {
        return NodeShape::Fallback;
    }
    let (Some(name), Some(prefix), Some(api_type), Some(base_url), Some(node_type)) = (
        text_field(&obj, "name"),
        text_field(&obj, "prefix"),
        text_field(&obj, "apiType"),
        text_field(&obj, "baseUrl"),
        text_field(&obj, "type"),
    ) else {
        return NodeShape::Fallback;
    };
    NodeShape::Fields(NodeBody {
        name,
        prefix,
        api_type,
        base_url,
        node_type,
    })
}

/// Klasifikasi body POST proxy-pools: kunci subset
/// {name,proxyUrl,noProxy,isActive,strictProxy,type}.
pub fn pool_body_shape(bytes: &[u8]) -> PoolShape {
    let obj = match parse_obj(bytes) {
        ObjParse::Fallback => return PoolShape::Fallback,
        ObjParse::Malformed => return PoolShape::Malformed,
        ObjParse::Obj(obj) => obj,
    };
    if obj.keys().any(|k| {
        !matches!(
            k.as_str(),
            "name" | "proxyUrl" | "noProxy" | "isActive" | "strictProxy" | "type"
        )
    }) {
        return PoolShape::Fallback;
    }
    let (Some(name), Some(proxy_url), Some(no_proxy), Some(pool_type)) = (
        text_field(&obj, "name"),
        text_field(&obj, "proxyUrl"),
        text_field(&obj, "noProxy"),
        text_field(&obj, "type"),
    ) else {
        return PoolShape::Fallback;
    };
    let (Some(is_active), Some(strict_proxy)) = (
        bool_field(&obj, "isActive"),
        bool_field(&obj, "strictProxy"),
    ) else {
        return PoolShape::Fallback;
    };
    PoolShape::Fields(PoolBody {
        name,
        proxy_url,
        no_proxy,
        is_active,
        strict_proxy,
        pool_type,
    })
}

/// Whitespace JS persis (String.trim + regex \s), yaitu
/// WhiteSpace dan LineTerminator ECMAScript. Beda dari
/// char::is_whitespace Rust: U+0085 masuk Rust tapi tidak
/// JS, U+FEFF masuk JS tapi tidak Rust.
fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n'
            | '\u{000B}'
            | '\u{000C}'
            | '\r'
            | ' '
            | '\u{00A0}'
            | '\u{FEFF}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}'
    )
}

/// `String.prototype.trim` JS.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

fn trimmed_required(field: &TextField) -> Option<String> {
    match field {
        TextField::Text(s) => {
            let t = js_trim(s);
            (!t.is_empty()).then(|| t.to_string())
        }
        _ => None,
    }
}

fn error_body(msg: &str) -> Value {
    json!({ "error": msg })
}

/// URL http/https bentuk ketat yang pasti lolos
/// `new URL()` WHATWG + assertHttpUrl JS. Di luar bentuk
/// ini pemanggil fallback Node (yang memutuskan 400 vs
/// terima persis JS), Rust tidak meniru parser WHATWG.
fn strict_http_url(url: &str) -> bool {
    if !url.is_ascii()
        || url.bytes().any(|b| {
            b <= b' '
                || matches!(
                    b,
                    b'\\' | b'"' | b'<' | b'>' | b'`' | b'^' | b'{' | b'|' | b'}'
                )
        })
    {
        return false;
    }
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let tail = &rest[authority_end..];
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    // Path/query/fragment: charset ASCII aman saja.
    if !tail.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'.'
                    | b'_'
                    | b'~'
                    | b':'
                    | b'/'
                    | b'?'
                    | b'#'
                    | b'@'
                    | b'!'
                    | b'$'
                    | b'&'
                    | b'\''
                    | b'('
                    | b')'
                    | b'*'
                    | b'+'
                    | b','
                    | b';'
                    | b'='
                    | b'%'
            )
    }) {
        return false;
    }
    let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
        let Some((host, after)) = inner.split_once(']') else {
            return false;
        };
        // IPv6 literal harus terparse std (zone id = fallback).
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        match after {
            "" => (host, None),
            _ => match after.strip_prefix(':') {
                Some(port) => (host, Some(port)),
                None => return false,
            },
        }
    } else {
        match authority.split_once(':') {
            Some((host, port)) => {
                if port.contains(':') {
                    return false;
                }
                (host, Some(port))
            }
            None => (authority, None),
        }
    };
    if let Some(port) = port {
        // WHATWG: port digit, nilai <= 65535 (lebih = throw).
        if port.is_empty()
            || !port.bytes().all(|b| b.is_ascii_digit())
            || port.parse::<u32>().map_or(true, |p| p > 65535)
        {
            return false;
        }
    }
    if authority.starts_with('[') {
        return true; // IPv6 sudah terparse di atas.
    }
    strict_hostname(host)
}

/// Hostname label DNS / IPv4 dotted-quad yang pasti lolos
/// host parser WHATWG. Bentuk angka longgar WHATWG
/// (010 oktal, 0x hex, 1.2.3) = fallback, bukan ditebak.
fn strict_hostname(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    let labels: Vec<&str> = host.split('.').collect();
    for label in &labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return false;
        }
    }
    // Host berakhir label angka murni: WHATWG memperlakukannya
    // sebagai IPv4 dan melempar bila bukan dotted-quad sah.
    let last = labels[labels.len() - 1];
    if last.bytes().all(|b| b.is_ascii_digit()) {
        if labels.len() != 4 {
            return false;
        }
        for label in &labels {
            if !label.bytes().all(|b| b.is_ascii_digit())
                || (label.len() > 1 && label.starts_with('0'))
                || label.parse::<u32>().map_or(true, |n| n > 255)
            {
                return false;
            }
        }
    }
    true
}

/// Sanitasi baseUrl anthropic/embedding JS: strip SATU `/`
/// ekor, lalu strip suffix endpoint bila ada.
fn sanitize_base_url(base: &str, suffix: &str) -> String {
    let stripped = base.strip_suffix('/').unwrap_or(base);
    stripped
        .strip_suffix(suffix)
        .unwrap_or(stripped)
        .to_string()
}

/// Audit Node sesudah COMMIT create node (nodesRepo
/// recordAuditEvent provider_node.created).
#[derive(Debug, Clone, PartialEq)]
pub struct Invalidation {
    pub id: String,
    pub name: String,
    pub node_type: String,
}

impl Invalidation {
    /// Payload v1 endpoint internal Node.
    pub fn payload(&self, event_id: &str) -> Value {
        json!({
            "v": 1,
            "eventId": event_id,
            "type": "provider_node.created",
            "id": self.id,
            "name": self.name,
            "nodeType": self.node_type,
        })
    }
}

/// Batas nama payload invalidasi (validator Node); lebih =
/// fallback supaya audit tidak hilang diam-diam.
const MAX_AUDIT_NAME_UTF16: usize = 4000;

/// POST /api/provider-nodes subset aman. `local` = definisi
/// sidecar is_local_request; `new_uuid`/`now` dari pemanggil.
pub fn decide_node_post(
    body: &NodeBody,
    local: bool,
    new_uuid: &str,
    now: &str,
) -> (NodesPoolsDecision, Option<Invalidation>) {
    let Some(name) = trimmed_required(&body.name) else {
        return (
            NodesPoolsDecision::Respond(400, error_body("Name is required")),
            None,
        );
    };
    let Some(prefix) = trimmed_required(&body.prefix) else {
        return (
            NodesPoolsDecision::Respond(400, error_body("Prefix is required")),
            None,
        );
    };
    // baseUrl: absen/null/"" = default (tanpa SSRF JS);
    // string spasi saja = assertHttpUrl("") 400; terisi +
    // non-lokal = fallback (DNS SSRF milik JS); terisi +
    // lokal bentuk tak ketat = fallback (WHATWG milik JS).
    let base_url: Option<String> = match &body.base_url {
        TextField::Absent | TextField::Null => None,
        TextField::Text(s) if s.is_empty() => None,
        TextField::Text(s) => {
            let trimmed = js_trim(s);
            if trimmed.is_empty() {
                return (
                    NodesPoolsDecision::Respond(400, error_body("Only http/https URLs allowed")),
                    None,
                );
            }
            if !local || !strict_http_url(trimmed) {
                return (NodesPoolsDecision::Fallback, None);
            }
            Some(trimmed.to_string())
        }
    };
    let node_type = match &body.node_type {
        TextField::Absent | TextField::Null => "openai-compatible",
        TextField::Text(s) if s.is_empty() => "openai-compatible",
        TextField::Text(s) => s.as_str(),
    };
    let (id, data, node) = match node_type {
        "openai-compatible" => {
            let api_type = match &body.api_type {
                TextField::Text(s) if s == "chat" || s == "responses" => s.clone(),
                _ => {
                    return (
                        NodesPoolsDecision::Respond(
                            400,
                            error_body("Invalid OpenAI compatible API type"),
                        ),
                        None,
                    )
                }
            };
            let base = base_url.unwrap_or_else(|| "https://api.openai.com/v1".to_string());
            let id = format!("openai-compatible-{api_type}-{new_uuid}");
            let mut data = Map::new();
            data.insert("prefix".into(), json!(prefix));
            data.insert("apiType".into(), json!(api_type));
            data.insert("baseUrl".into(), json!(base));
            let mut node = Map::new();
            node.insert("id".into(), json!(id));
            node.insert("type".into(), json!("openai-compatible"));
            node.insert("name".into(), json!(name));
            node.insert("prefix".into(), json!(prefix));
            node.insert("apiType".into(), json!(api_type));
            node.insert("baseUrl".into(), json!(base));
            node.insert("createdAt".into(), json!(now));
            node.insert("updatedAt".into(), json!(now));
            (id, data, node)
        }
        "anthropic-compatible" | "custom-embedding" => {
            let (id_prefix, default_base, suffix) = if node_type == "anthropic-compatible" {
                (
                    "anthropic-compatible-",
                    "https://api.anthropic.com/v1",
                    "/messages",
                )
            } else {
                (
                    "custom-embedding-",
                    "https://api.openai.com/v1",
                    "/embeddings",
                )
            };
            let base = sanitize_base_url(base_url.as_deref().unwrap_or(default_base), suffix);
            let id = format!("{id_prefix}{new_uuid}");
            let mut data = Map::new();
            data.insert("prefix".into(), json!(prefix));
            data.insert("baseUrl".into(), json!(base));
            let mut node = Map::new();
            node.insert("id".into(), json!(id));
            node.insert("type".into(), json!(node_type));
            node.insert("name".into(), json!(name));
            node.insert("prefix".into(), json!(prefix));
            node.insert("baseUrl".into(), json!(base));
            node.insert("createdAt".into(), json!(now));
            node.insert("updatedAt".into(), json!(now));
            (id, data, node)
        }
        _ => {
            return (
                NodesPoolsDecision::Respond(400, error_body("Invalid provider node type")),
                None,
            )
        }
    };
    if name.encode_utf16().count() > MAX_AUDIT_NAME_UTF16 {
        return (NodesPoolsDecision::Fallback, None);
    }
    (
        NodesPoolsDecision::InsertNode {
            id: id.clone(),
            node_type: node_type.to_string(),
            name: name.clone(),
            data_json: Value::Object(data).to_string(),
            created_at: now.to_string(),
            updated_at: now.to_string(),
            status: 201,
            body: json!({ "node": Value::Object(node) }),
        },
        Some(Invalidation {
            id,
            name,
            node_type: node_type.to_string(),
        }),
    )
}

/// maskPool route JS: `relay_secret=[^&\s]+` kemunculan
/// pertama yang cocok regex -> `relay_secret=***`.
pub fn mask_relay_secret(proxy_url: &str) -> String {
    const MARK: &str = "relay_secret=";
    let mut search_from = 0;
    while let Some(rel) = proxy_url[search_from..].find(MARK) {
        let at = search_from + rel;
        let value_start = at + MARK.len();
        let rest = &proxy_url[value_start..];
        let take = rest
            .char_indices()
            .find(|(_, c)| *c == '&' || is_js_whitespace(*c))
            .map(|(i, _)| i)
            .unwrap_or(rest.len());
        if take > 0 {
            return format!(
                "{}relay_secret=***{}",
                &proxy_url[..at],
                &proxy_url[value_start + take..]
            );
        }
        search_from = value_start;
    }
    proxy_url.to_string()
}

const VALID_POOL_TYPES: &[&str] = &["http", "vercel", "cloudflare", "deno", "netlify"];

/// POST /api/proxy-pools subset aman. Tanpa invalidasi:
/// create pool JS tidak punya efek samping in-memory.
pub fn decide_pool_post(
    body: &PoolBody,
    local: bool,
    new_uuid: &str,
    now: &str,
) -> NodesPoolsDecision {
    let Some(name) = trimmed_required(&body.name) else {
        return NodesPoolsDecision::Respond(400, error_body("Name is required"));
    };
    let Some(proxy_url) = trimmed_required(&body.proxy_url) else {
        return NodesPoolsDecision::Respond(400, error_body("Proxy URL is required"));
    };
    // Non-lokal: assertPublicUrlResolved + pesan e.message
    // milik JS. Lokal: JS tidak memvalidasi proxyUrl.
    if !local {
        return NodesPoolsDecision::Fallback;
    }
    let no_proxy = match &body.no_proxy {
        TextField::Text(s) => js_trim(s).to_string(),
        _ => String::new(),
    };
    let is_active = match body.is_active {
        BoolField::Absent => true,
        BoolField::Null => false,
        BoolField::Bool(b) => b,
    };
    let strict_proxy = matches!(body.strict_proxy, BoolField::Bool(true));
    let pool_type = match &body.pool_type {
        TextField::Text(s) if VALID_POOL_TYPES.contains(&s.as_str()) => s.clone(),
        _ => "http".to_string(),
    };
    let mut data = Map::new();
    data.insert("name".into(), json!(name));
    data.insert("proxyUrl".into(), json!(proxy_url));
    data.insert("noProxy".into(), json!(no_proxy));
    data.insert("type".into(), json!(pool_type));
    data.insert("strictProxy".into(), json!(strict_proxy));
    data.insert("lastTestedAt".into(), Value::Null);
    data.insert("lastError".into(), Value::Null);
    let mut pool = Map::new();
    pool.insert("id".into(), json!(new_uuid));
    pool.insert("name".into(), json!(name));
    pool.insert("proxyUrl".into(), json!(mask_relay_secret(&proxy_url)));
    pool.insert("noProxy".into(), json!(no_proxy));
    pool.insert("type".into(), json!(pool_type));
    pool.insert("isActive".into(), json!(is_active));
    pool.insert("strictProxy".into(), json!(strict_proxy));
    pool.insert("testStatus".into(), json!("unknown"));
    pool.insert("lastTestedAt".into(), Value::Null);
    pool.insert("lastError".into(), Value::Null);
    pool.insert("createdAt".into(), json!(now));
    pool.insert("updatedAt".into(), json!(now));
    NodesPoolsDecision::InsertPool {
        id: new_uuid.to_string(),
        is_active,
        test_status: "unknown".to_string(),
        data_json: Value::Object(data).to_string(),
        created_at: now.to_string(),
        updated_at: now.to_string(),
        status: 201,
        body: json!({ "proxyPool": Value::Object(pool) }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node_fields(json_text: &str) -> NodeBody {
        match node_body_shape(json_text.as_bytes()) {
            NodeShape::Fields(f) => f,
            _ => panic!("harus Fields: {json_text}"),
        }
    }

    fn pool_fields(json_text: &str) -> PoolBody {
        match pool_body_shape(json_text.as_bytes()) {
            PoolShape::Fields(f) => f,
            _ => panic!("harus Fields: {json_text}"),
        }
    }

    const NOW: &str = "2026-12-18T00:00:00.000Z";
    const UUID: &str = "123e4567-e89b-42d3-a456-426614174000";

    #[test]
    fn body_shape_klasifikasi() {
        assert!(matches!(
            node_body_shape(b"{\"name\":\"a\",\"prefix\":\"p\"}"),
            NodeShape::Fields(_)
        ));
        assert!(matches!(node_body_shape(b"{rusak"), NodeShape::Malformed));
        assert!(matches!(pool_body_shape(b""), PoolShape::Malformed));
        for bad in [
            "{\"name\":\"a\",\"extra\":1}",
            "{\"name\":123}",
            "{\"name\":\"a\",\"type\":true}",
            "[1]",
            "null",
            "{\"name\":\"\\ud800\"}",
        ] {
            assert!(
                matches!(node_body_shape(bad.as_bytes()), NodeShape::Fallback),
                "node harus fallback: {bad}"
            );
        }
        for bad in [
            "{\"name\":\"a\",\"proxyUrl\":\"x\",\"extra\":1}",
            "{\"name\":\"a\",\"isActive\":\"true\"}",
            "{\"name\":\"a\",\"strictProxy\":1}",
            "{\"name\":\"a\",\"type\":5}",
            "[1]",
        ] {
            assert!(
                matches!(pool_body_shape(bad.as_bytes()), PoolShape::Fallback),
                "pool harus fallback: {bad}"
            );
        }
    }

    #[test]
    fn js_trim_persis_ecmascript() {
        assert_eq!(js_trim("\u{FEFF}\u{3000}halo\u{2028}"), "halo");
        // U+0085 bukan whitespace JS: tidak ter-trim.
        assert_eq!(js_trim("\u{0085}halo\u{0085}"), "\u{0085}halo\u{0085}");
        assert_eq!(js_trim(" \t\r\n"), "");
    }

    #[test]
    fn node_post_tiga_type_dan_sanitasi() {
        // OpenAI default + apiType responses.
        let (decision, inv) = decide_node_post(
            &node_fields("{\"name\":\"  Node A \",\"prefix\":\" pa \",\"apiType\":\"responses\"}"),
            false,
            UUID,
            NOW,
        );
        let NodesPoolsDecision::InsertNode {
            id,
            data_json,
            body,
            status,
            ..
        } = decision
        else {
            panic!("harus InsertNode");
        };
        assert_eq!(status, 201);
        assert_eq!(id, format!("openai-compatible-responses-{UUID}"));
        assert_eq!(
            data_json,
            "{\"prefix\":\"pa\",\"apiType\":\"responses\",\"baseUrl\":\"https://api.openai.com/v1\"}"
        );
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"node\":{{\"id\":\"{id}\",\"type\":\"openai-compatible\",\"name\":\"Node A\",\"prefix\":\"pa\",\"apiType\":\"responses\",\"baseUrl\":\"https://api.openai.com/v1\",\"createdAt\":\"{NOW}\",\"updatedAt\":\"{NOW}\"}}}}"
            )
        );
        assert_eq!(
            inv.expect("audit").payload("evt-1"),
            json!({"v": 1, "eventId": "evt-1", "type": "provider_node.created",
                   "id": id, "name": "Node A", "nodeType": "openai-compatible"})
        );
        // Anthropic lokal: /messages/ ter-strip dua tahap.
        let (decision, _) = decide_node_post(
            &node_fields(
                "{\"name\":\"B\",\"prefix\":\"pb\",\"type\":\"anthropic-compatible\",\"baseUrl\":\"http://127.0.0.1:8080/v1/messages/\"}",
            ),
            true,
            UUID,
            NOW,
        );
        let NodesPoolsDecision::InsertNode { id, data_json, .. } = decision else {
            panic!("harus InsertNode anthropic");
        };
        assert_eq!(id, format!("anthropic-compatible-{UUID}"));
        assert_eq!(
            data_json,
            "{\"prefix\":\"pb\",\"baseUrl\":\"http://127.0.0.1:8080/v1\"}"
        );
        // Embedding: /embeddings ter-strip, apiType diabaikan.
        let (decision, _) = decide_node_post(
            &node_fields(
                "{\"name\":\"C\",\"prefix\":\"pc\",\"type\":\"custom-embedding\",\"apiType\":\"chat\",\"baseUrl\":\"https://emb.example/v1/embeddings\"}",
            ),
            true,
            UUID,
            NOW,
        );
        let NodesPoolsDecision::InsertNode {
            data_json, body, ..
        } = decision
        else {
            panic!("harus InsertNode embedding");
        };
        assert_eq!(
            data_json,
            "{\"prefix\":\"pc\",\"baseUrl\":\"https://emb.example/v1\"}"
        );
        assert!(body["node"].get("apiType").is_none());
        // OpenAI slash ekor dipertahankan apa adanya.
        let (decision, _) = decide_node_post(
            &node_fields(
                "{\"name\":\"D\",\"prefix\":\"pd\",\"apiType\":\"chat\",\"baseUrl\":\"https://api.example/v1/\"}",
            ),
            true,
            UUID,
            NOW,
        );
        let NodesPoolsDecision::InsertNode { data_json, .. } = decision else {
            panic!("harus InsertNode openai slash");
        };
        assert!(data_json.contains("https://api.example/v1/"));
    }

    #[test]
    fn node_post_error_urutan_dan_fallback() {
        // Urutan JS: name -> prefix -> baseUrl -> type/apiType.
        for (body, local, want) in [
            ("{}", false, "Name is required"),
            ("{\"name\":\" \"}", false, "Name is required"),
            ("{\"name\":\"a\"}", false, "Prefix is required"),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"baseUrl\":\"   \",\"type\":\"aneh\"}",
                false,
                "Only http/https URLs allowed",
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"type\":\"aneh\"}",
                false,
                "Invalid provider node type",
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\"}",
                false,
                "Invalid OpenAI compatible API type",
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"embeddings\"}",
                true,
                "Invalid OpenAI compatible API type",
            ),
        ] {
            let (decision, inv) = decide_node_post(&node_fields(body), local, UUID, NOW);
            assert!(
                matches!(&decision, NodesPoolsDecision::Respond(400, b)
                    if b == &json!({"error": want})),
                "{body} harus 400 {want}"
            );
            assert!(inv.is_none());
        }
        // Fallback: non-lokal ber-baseUrl (DNS JS), lokal
        // bentuk URL tak ketat, nama audit terlalu panjang.
        for (body, local) in [
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://api.example/v1\"}",
                false,
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"ftp://api.example/v1\"}",
                true,
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://user:pass@api.example/v1\"}",
                true,
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://api_example/v1\"}",
                true,
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://api.example:99999/v1\"}",
                true,
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://999.1.1.1/v1\"}",
                true,
            ),
        ] {
            let (decision, _) = decide_node_post(&node_fields(body), local, UUID, NOW);
            assert!(
                matches!(decision, NodesPoolsDecision::Fallback),
                "{body} local={local} harus fallback"
            );
        }
        let long_name = format!(
            "{{\"name\":\"{}\",\"prefix\":\"p\",\"apiType\":\"chat\"}}",
            "n".repeat(4001)
        );
        assert!(matches!(
            decide_node_post(&node_fields(&long_name), true, UUID, NOW).0,
            NodesPoolsDecision::Fallback
        ));
        // URL ketat sah: IPv6, port, query, scheme kapital.
        for url in [
            "http://[::1]:8080/v1",
            "HTTPS://API.Example.COM/v1?x=1&y=2",
            "http://localhost:11434/v1",
            "https://api.example./v1",
        ] {
            assert!(strict_http_url(url), "{url} harus ketat-sah");
        }
    }

    #[test]
    fn pool_post_default_mask_dan_error() {
        let decision = decide_pool_post(
            &pool_fields(
                "{\"name\":\" Pool A \",\"proxyUrl\":\" https://relay.example/?relay_secret=s3cr3t&x=1 \"}",
            ),
            true,
            UUID,
            NOW,
        );
        let NodesPoolsDecision::InsertPool {
            is_active,
            data_json,
            body,
            status,
            ..
        } = decision
        else {
            panic!("harus InsertPool");
        };
        assert_eq!(status, 201);
        assert!(is_active);
        // DB tidak ter-mask, respons ter-mask.
        assert!(data_json.contains("relay_secret=s3cr3t"));
        assert_eq!(
            body["proxyPool"]["proxyUrl"],
            json!("https://relay.example/?relay_secret=***&x=1")
        );
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"proxyPool\":{{\"id\":\"{UUID}\",\"name\":\"Pool A\",\"proxyUrl\":\"https://relay.example/?relay_secret=***&x=1\",\"noProxy\":\"\",\"type\":\"http\",\"isActive\":true,\"strictProxy\":false,\"testStatus\":\"unknown\",\"lastTestedAt\":null,\"lastError\":null,\"createdAt\":\"{NOW}\",\"updatedAt\":\"{NOW}\"}}}}"
            )
        );
        // Type valid + boolean/null dicerminkan.
        for t in VALID_POOL_TYPES {
            let d = decide_pool_post(
                &pool_fields(&format!(
                    "{{\"name\":\"a\",\"proxyUrl\":\"socks5://127.0.0.1:1080\",\"type\":\"{t}\",\"isActive\":false,\"strictProxy\":true,\"noProxy\":\" localhost \"}}"
                )),
                true,
                UUID,
                NOW,
            );
            let NodesPoolsDecision::InsertPool {
                body, is_active, ..
            } = d
            else {
                panic!("pool type {t} harus insert");
            };
            assert_eq!(body["proxyPool"]["type"], json!(t));
            assert!(!is_active);
            assert_eq!(body["proxyPool"]["noProxy"], json!("localhost"));
        }
        let d = decide_pool_post(
            &pool_fields(
                "{\"name\":\"a\",\"proxyUrl\":\"x\",\"type\":\"aneh\",\"isActive\":null,\"strictProxy\":null}",
            ),
            true,
            UUID,
            NOW,
        );
        let NodesPoolsDecision::InsertPool {
            body, is_active, ..
        } = d
        else {
            panic!("pool null harus insert");
        };
        assert_eq!(body["proxyPool"]["type"], json!("http"));
        assert!(!is_active);
        // Error urutan + non-lokal fallback sesudah error.
        for (body, local, want) in [
            ("{}", false, Some("Name is required")),
            ("{\"name\":\"a\"}", false, Some("Proxy URL is required")),
            (
                "{\"name\":\"a\",\"proxyUrl\":\" \"}",
                true,
                Some("Proxy URL is required"),
            ),
            (
                "{\"name\":\"a\",\"proxyUrl\":\"https://proxy.example\"}",
                false,
                None,
            ),
        ] {
            let d = decide_pool_post(&pool_fields(body), local, UUID, NOW);
            match want {
                Some(msg) => assert!(
                    matches!(&d, NodesPoolsDecision::Respond(400, b)
                        if b == &json!({"error": msg})),
                    "{body} harus 400 {msg}"
                ),
                None => assert!(matches!(d, NodesPoolsDecision::Fallback)),
            }
        }
        // Mask regex: kemunculan pertama kosong dilewati.
        assert_eq!(
            mask_relay_secret("https://r/?relay_secret=&relay_secret=abc&x=1"),
            "https://r/?relay_secret=&relay_secret=***&x=1"
        );
        assert_eq!(mask_relay_secret("https://r/?a=1"), "https://r/?a=1");
        assert_eq!(
            mask_relay_secret("relay_secret=abc def"),
            "relay_secret=*** def"
        );
    }
}
