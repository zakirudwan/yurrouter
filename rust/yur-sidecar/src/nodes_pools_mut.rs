//! Batch mutasi API Rust #4 (docs/rust-nodes-pools-mutation-spec.md)
//! dan batch API Rust #13 (docs/rust-nodes-pools-put-delete-spec.md):
//! fungsi murni keputusan POST/PUT/DELETE provider-nodes dan
//! proxy-pools subset aman, cermin route dan
//! nodesRepo/proxyPoolsRepo JS. I/O (body, auth, transaksi,
//! fallback, notify) di main.rs dan
//! yur_db::nodes_pools_writer.

use serde_json::{json, Map, Value};
use yur_db::nodes_pools_writer::{BoundScan, IdRow, NodesPoolsDecision, NodesPoolsIdDecision};
use yur_db::SqlScalar;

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

/// Audit Node sesudah COMMIT mutasi node (nodesRepo
/// recordAuditEvent provider_node.created/updated/deleted).
#[derive(Debug, Clone, PartialEq)]
pub enum Invalidation {
    Created {
        id: String,
        name: String,
        node_type: String,
    },
    Updated {
        id: String,
        fields: Vec<&'static str>,
    },
    Deleted {
        id: String,
        name: Option<String>,
    },
}

impl Invalidation {
    /// Payload v1 endpoint internal Node, kunci persis
    /// per type (validator nodeInvalidate.js).
    pub fn payload(&self, event_id: &str) -> Value {
        match self {
            Invalidation::Created {
                id,
                name,
                node_type,
            } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "provider_node.created",
                "id": id,
                "name": name,
                "nodeType": node_type,
            }),
            Invalidation::Updated { id, fields } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "provider_node.updated",
                "id": id,
                "fields": fields,
            }),
            Invalidation::Deleted { id, name } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "provider_node.deleted",
                "id": id,
                "name": name,
            }),
        }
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
        Some(Invalidation::Created {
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

/// Klasifikasi body PUT provider-nodes: kunci subset
/// {name,prefix,apiType,baseUrl} string/null/absen
/// (tanpa `type`: type node dari baris DB persis JS).
pub fn node_put_body_shape(bytes: &[u8]) -> NodeShape {
    let obj = match parse_obj(bytes) {
        ObjParse::Fallback => return NodeShape::Fallback,
        ObjParse::Malformed => return NodeShape::Malformed,
        ObjParse::Obj(obj) => obj,
    };
    if obj
        .keys()
        .any(|k| !matches!(k.as_str(), "name" | "prefix" | "apiType" | "baseUrl"))
    {
        return NodeShape::Fallback;
    }
    let (Some(name), Some(prefix), Some(api_type), Some(base_url)) = (
        text_field(&obj, "name"),
        text_field(&obj, "prefix"),
        text_field(&obj, "apiType"),
        text_field(&obj, "baseUrl"),
    ) else {
        return NodeShape::Fallback;
    };
    NodeShape::Fields(NodeBody {
        name,
        prefix,
        api_type,
        base_url,
        node_type: TextField::Absent,
    })
}

fn text_scalar(v: &SqlScalar) -> Option<&str> {
    match v {
        SqlScalar::Text(s) => Some(s),
        _ => None,
    }
}

/// Angka/string kanonis pola providers_mut: integer aman
/// saja, tanpa karakter kontrol (escape JSON.stringify
/// vs serde bisa beda).
fn canonical_scalars(v: &Value) -> bool {
    match v {
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|i| i.unsigned_abs() <= 9_007_199_254_740_991),
        Value::String(s) => !s.chars().any(|c| (c as u32) < 0x20),
        Value::Array(items) => items.iter().all(canonical_scalars),
        Value::Object(map) => map
            .iter()
            .all(|(k, val)| !k.chars().any(|c| (c as u32) < 0x20) && canonical_scalars(val)),
        _ => true,
    }
}

/// Kunci berbahaya/non-ASCII di mana pun: prototype
/// pollution + folding JS tidak ditiru.
fn dangerous_keys(v: &Value) -> bool {
    match v {
        Value::Object(map) => map.iter().any(|(k, val)| {
            !k.is_ascii()
                || ["__proto__", "constructor", "prototype"].contains(&k.as_str())
                || dangerous_keys(val)
        }),
        Value::Array(items) => items.iter().any(dangerous_keys),
        _ => false,
    }
}

/// Kolom data kanonis: objek JSON yang JSON.stringify
/// JS-nya (urutan kunci integer-like termasuk) identik
/// byte-per-byte dengan isi kolom. Selain itu penulisan
/// ulang JS mengubah data = fallback Node. Hasil dalam
/// urutan kunci JS.
fn canonical_data(text: &str) -> Option<Map<String, Value>> {
    if crate::combos_mut::json_depth_bytes(text.as_bytes()) > 100 {
        return None;
    }
    let parsed: Value = serde_json::from_str(text).ok()?;
    if !parsed.is_object() || !canonical_scalars(&parsed) || dangerous_keys(&parsed) {
        return None;
    }
    let ordered = crate::api::js_ordered(&parsed);
    if serde_json::to_string(&ordered).ok()? != text {
        return None;
    }
    match ordered {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// isSecretField connCrypto JS (nama persis + regex /i)
/// untuk kunci extra pool: secret extra tidak pernah
/// ikut respons Rust, fallback Node.
fn is_secret_key_name(k: &str) -> bool {
    const NAMES: &[&str] = &[
        "apiKey",
        "accessToken",
        "refreshToken",
        "clientSecret",
        "idToken",
        "token",
        "api_key",
        "client_secret",
        "sessionToken",
        "copilotToken",
        "opendesignControlKey",
        "cloudideToken",
        "cookie",
        "password",
        "authorization",
        "connectionProxyUrl",
        "proxyUrl",
        "outboundProxyUrl",
        "webhookSecret",
        "botToken",
        "oidcClientSecret",
    ];
    if NAMES.contains(&k) {
        return true;
    }
    let lower = k.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "cookie",
        "apikey",
        "api-key",
        "api_key",
        "authorization",
        "credential",
        "privatekey",
        "controlkey",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn has_secret_key(v: &Value) -> bool {
    match v {
        Value::Object(map) => map
            .iter()
            .any(|(k, val)| is_secret_key_name(k) || has_secret_key(val)),
        Value::Array(items) => items.iter().any(has_secret_key),
        _ => false,
    }
}

const NODE_TYPES: &[&str] = &[
    "openai-compatible",
    "anthropic-compatible",
    "custom-embedding",
];

/// PUT /api/provider-nodes/:id subset aman batch #13.
/// Error deterministik urutan JS; ada koneksi (jalur PSD
/// re-enkripsi), baris non-kanonis, non-lokal/URL tak
/// ketat (SSRF/WHATWG JS) = fallback sebelum tulis.
pub fn decide_node_put(
    body: &NodeBody,
    local: bool,
    row: Option<&IdRow>,
    conn_count: i64,
    id: &str,
    now: &str,
) -> (NodesPoolsIdDecision, Option<Invalidation>) {
    let Some(row) = row else {
        return (
            NodesPoolsIdDecision::Respond(404, error_body("Provider node not found")),
            None,
        );
    };
    let Some(name) = trimmed_required(&body.name) else {
        return (
            NodesPoolsIdDecision::Respond(400, error_body("Name is required")),
            None,
        );
    };
    let Some(prefix) = trimmed_required(&body.prefix) else {
        return (
            NodesPoolsIdDecision::Respond(400, error_body("Prefix is required")),
            None,
        );
    };
    let node_type = text_scalar(row.get("type")).unwrap_or("");
    let api_type: Option<String> = if node_type == "openai-compatible" {
        match &body.api_type {
            TextField::Text(s) if s == "chat" || s == "responses" => Some(s.clone()),
            _ => {
                return (
                    NodesPoolsIdDecision::Respond(
                        400,
                        error_body("Invalid OpenAI compatible API type"),
                    ),
                    None,
                )
            }
        }
    } else {
        None
    };
    let Some(base_raw) = trimmed_required(&body.base_url) else {
        return (
            NodesPoolsIdDecision::Respond(400, error_body("Base URL is required")),
            None,
        );
    };
    // Sesudah error deterministik: bentuk di luar subset
    // aman fallback Node yang memutuskan persis JS.
    if !NODE_TYPES.contains(&node_type)
        || conn_count > 0
        || id.encode_utf16().count() > 400
        || !local
        || !strict_http_url(&base_raw)
    {
        return (NodesPoolsIdDecision::Fallback, None);
    }
    let (Some(created_at), Some(_updated_at), Some(data_text)) = (
        text_scalar(row.get("createdAt")),
        text_scalar(row.get("updatedAt")),
        text_scalar(row.get("data")),
    ) else {
        return (NodesPoolsIdDecision::Fallback, None);
    };
    if text_scalar(row.get("name")).is_none() {
        return (NodesPoolsIdDecision::Fallback, None);
    }
    let Some(extra) = canonical_data(data_text) else {
        return (NodesPoolsIdDecision::Fallback, None);
    };
    // Data kanonis persis keluaran create: kunci + urutan
    // {prefix,apiType?,baseUrl}, semua nilai string.
    let want_keys: &[&str] = if node_type == "openai-compatible" {
        &["prefix", "apiType", "baseUrl"]
    } else {
        &["prefix", "baseUrl"]
    };
    let keys: Vec<&str> = extra.keys().map(String::as_str).collect();
    if keys != want_keys || extra.values().any(|v| !v.is_string()) {
        return (NodesPoolsIdDecision::Fallback, None);
    }
    let base_url = match node_type {
        "anthropic-compatible" => sanitize_base_url(&base_raw, "/messages"),
        "custom-embedding" => sanitize_base_url(&base_raw, "/embeddings"),
        _ => base_raw,
    };
    let mut data = Map::new();
    data.insert("prefix".into(), json!(prefix));
    if let Some(api_type) = &api_type {
        data.insert("apiType".into(), json!(api_type));
    }
    data.insert("baseUrl".into(), json!(base_url));
    // Respons {node: updated} urutan rowToNode JS: extra
    // data duluan, lalu kolom.
    let mut node = Map::new();
    node.insert("prefix".into(), json!(prefix));
    if let Some(api_type) = &api_type {
        node.insert("apiType".into(), json!(api_type));
    }
    node.insert("baseUrl".into(), json!(base_url));
    node.insert("id".into(), json!(id));
    node.insert("type".into(), json!(node_type));
    node.insert("name".into(), json!(name));
    node.insert("createdAt".into(), json!(created_at));
    node.insert("updatedAt".into(), json!(now));
    let fields: Vec<&'static str> = if api_type.is_some() {
        vec!["name", "prefix", "baseUrl", "apiType"]
    } else {
        vec!["name", "prefix", "baseUrl"]
    };
    (
        NodesPoolsIdDecision::UpdateNode {
            id: id.to_string(),
            name,
            data_json: Value::Object(data).to_string(),
            updated_at: now.to_string(),
            status: 200,
            body: json!({ "node": Value::Object(node) }),
        },
        Some(Invalidation::Updated {
            id: id.to_string(),
            fields,
        }),
    )
}

/// DELETE /api/provider-nodes/:id subset aman batch #13.
/// Id wildcard LIKE (%/_) fallback: bug JS menghapus
/// customModels provider lain tidak ditiru Rust.
pub fn decide_node_delete(
    row: Option<&IdRow>,
    id: &str,
) -> (NodesPoolsIdDecision, Option<Invalidation>) {
    let Some(row) = row else {
        return (
            NodesPoolsIdDecision::Respond(404, error_body("Provider node not found")),
            None,
        );
    };
    if id.contains(['%', '_']) || id.encode_utf16().count() > 400 {
        return (NodesPoolsIdDecision::Fallback, None);
    }
    let name: Option<String> = match row.get("name") {
        SqlScalar::Null => None,
        SqlScalar::Text(s) if s.encode_utf16().count() <= MAX_AUDIT_NAME_UTF16 => Some(s.clone()),
        _ => return (NodesPoolsIdDecision::Fallback, None),
    };
    (
        NodesPoolsIdDecision::DeleteNode {
            id: id.to_string(),
            status: 200,
            body: json!({ "success": true }),
        },
        Some(Invalidation::Deleted {
            id: id.to_string(),
            name,
        }),
    )
}

/// PUT /api/proxy-pools/:id subset aman batch #13.
/// `body` None + `malformed` false = bentuk fallback;
/// 404 mendahului parse body persis JS, jadi bentuk
/// dibawa ke keputusan sesudah baris dibaca.
pub fn decide_pool_put(
    body: Option<&PoolBody>,
    malformed: bool,
    local: bool,
    row: Option<&IdRow>,
    id: &str,
    now: &str,
) -> NodesPoolsIdDecision {
    let Some(row) = row else {
        return NodesPoolsIdDecision::Respond(404, error_body("Proxy pool not found"));
    };
    if malformed {
        return NodesPoolsIdDecision::Respond(500, error_body("Failed to update proxy pool"));
    }
    let Some(body) = body else {
        return NodesPoolsIdDecision::Fallback;
    };
    // normalizeProxyPoolUpdate JS: name lalu proxyUrl.
    let name_update: Option<String> = match &body.name {
        TextField::Absent => None,
        field => match trimmed_required(field) {
            Some(name) => Some(name),
            None => {
                return NodesPoolsIdDecision::Respond(400, error_body("Name is required"));
            }
        },
    };
    let proxy_update: Option<String> = match &body.proxy_url {
        TextField::Absent => None,
        field => match trimmed_required(field) {
            Some(url) => Some(url),
            None => {
                return NodesPoolsIdDecision::Respond(400, error_body("Proxy URL is required"));
            }
        },
    };
    // Restore relay_secret=*** + SSRF non-lokal milik JS.
    if let Some(url) = &proxy_update {
        if url.contains("relay_secret=***") || !local {
            return NodesPoolsIdDecision::Fallback;
        }
    }
    let (Some(created_at), Some(_updated_at), Some(data_text)) = (
        text_scalar(row.get("createdAt")),
        text_scalar(row.get("updatedAt")),
        text_scalar(row.get("data")),
    ) else {
        return NodesPoolsIdDecision::Fallback;
    };
    let test_status: Value = match row.get("testStatus") {
        SqlScalar::Null => Value::Null,
        SqlScalar::Text(s) => json!(s),
        _ => return NodesPoolsIdDecision::Fallback,
    };
    let existing_active = match row.get("isActive") {
        SqlScalar::Integer(n) => *n == 1,
        SqlScalar::Null => false,
        _ => return NodesPoolsIdDecision::Fallback,
    };
    let Some(extra) = canonical_data(data_text) else {
        return NodesPoolsIdDecision::Fallback;
    };
    // Baris kanonis: tanpa kunci reserved kolom, field
    // dikenal bertipe benar, extra tanpa secret.
    for (key, value) in &extra {
        let known_ok = match key.as_str() {
            "name" | "proxyUrl" | "noProxy" | "type" => value.is_string(),
            "strictProxy" => value.is_boolean(),
            "lastTestedAt" | "lastError" => value.is_string() || value.is_null(),
            "id" | "isActive" | "testStatus" | "createdAt" | "updatedAt" => false,
            _ => !is_secret_key_name(key) && !has_secret_key(value),
        };
        if !known_ok {
            return NodesPoolsIdDecision::Fallback;
        }
    }
    let no_proxy_update: Option<String> = match &body.no_proxy {
        TextField::Absent => None,
        TextField::Null => Some(String::new()),
        TextField::Text(s) => Some(js_trim(s).to_string()),
    };
    let active_update: Option<bool> = match body.is_active {
        BoolField::Absent => None,
        BoolField::Null => Some(false),
        BoolField::Bool(b) => Some(b),
    };
    let strict_update: Option<bool> = match body.strict_proxy {
        BoolField::Absent => None,
        BoolField::Null => Some(false),
        BoolField::Bool(b) => Some(b),
    };
    let type_update: Option<String> = match &body.pool_type {
        TextField::Absent => None,
        TextField::Text(s) if VALID_POOL_TYPES.contains(&s.as_str()) => Some(s.clone()),
        _ => Some("http".to_string()),
    };
    let is_active = active_update.unwrap_or(existing_active);
    // Data tersimpan: extra lama, update data menimpa di
    // posisi lama / menempel di ekor urutan normalize.
    let mut data = extra.clone();
    if let Some(v) = &name_update {
        data.insert("name".into(), json!(v));
    }
    if let Some(v) = &proxy_update {
        data.insert("proxyUrl".into(), json!(v));
    }
    if let Some(v) = &no_proxy_update {
        data.insert("noProxy".into(), json!(v));
    }
    if let Some(v) = strict_update {
        data.insert("strictProxy".into(), json!(v));
    }
    if let Some(v) = &type_update {
        data.insert("type".into(), json!(v));
    }
    // Respons merged JS: {...rowToPool, ...updates,
    // updatedAt} lalu maskPool. Kunci update baru
    // menempel sesudah updatedAt; proxyUrl absen menjadi
    // "" di ekor maskPool.
    let mut pool = extra;
    pool.insert("id".into(), json!(id));
    pool.insert("isActive".into(), json!(existing_active));
    pool.insert("testStatus".into(), test_status);
    pool.insert("createdAt".into(), json!(created_at));
    pool.insert("updatedAt".into(), json!(now));
    if let Some(v) = &name_update {
        pool.insert("name".into(), json!(v));
    }
    if let Some(v) = &proxy_update {
        pool.insert("proxyUrl".into(), json!(v));
    }
    if let Some(v) = &no_proxy_update {
        pool.insert("noProxy".into(), json!(v));
    }
    if let Some(v) = active_update {
        pool.insert("isActive".into(), json!(v));
    }
    if let Some(v) = strict_update {
        pool.insert("strictProxy".into(), json!(v));
    }
    if let Some(v) = &type_update {
        pool.insert("type".into(), json!(v));
    }
    match pool.get("proxyUrl").and_then(Value::as_str) {
        Some(url) => {
            let masked = mask_relay_secret(url);
            pool.insert("proxyUrl".into(), json!(masked));
        }
        None => {
            pool.insert("proxyUrl".into(), json!(""));
        }
    }
    NodesPoolsIdDecision::UpdatePool {
        id: id.to_string(),
        is_active,
        data_json: Value::Object(data).to_string(),
        updated_at: now.to_string(),
        status: 200,
        body: json!({ "proxyPool": Value::Object(pool) }),
    }
}

/// DELETE /api/proxy-pools/:id subset aman batch #13:
/// 409 hitungan scan persis JS, scan tak cermin fallback.
pub fn decide_pool_delete(row: Option<&IdRow>, scan: &BoundScan, id: &str) -> NodesPoolsIdDecision {
    if row.is_none() {
        return NodesPoolsIdDecision::Respond(404, error_body("Proxy pool not found"));
    }
    match scan {
        BoundScan::Unmirrorable => NodesPoolsIdDecision::Fallback,
        BoundScan::Count(n) if *n > 0 => NodesPoolsIdDecision::Respond(
            409,
            json!({
                "error": "Proxy pool is currently in use",
                "boundConnectionCount": n,
            }),
        ),
        BoundScan::Count(_) => NodesPoolsIdDecision::DeletePool {
            id: id.to_string(),
            status: 200,
            body: json!({ "success": true }),
        },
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

    fn node_row(node_type: &str, data: &str) -> IdRow {
        IdRow::from_pairs(vec![
            ("id", SqlScalar::Text("n1".into())),
            ("type", SqlScalar::Text(node_type.into())),
            ("name", SqlScalar::Text("Lama".into())),
            ("data", SqlScalar::Text(data.into())),
            ("createdAt", SqlScalar::Text("t0".into())),
            ("updatedAt", SqlScalar::Text("t0".into())),
        ])
    }

    fn pool_row(data: &str) -> IdRow {
        IdRow::from_pairs(vec![
            ("id", SqlScalar::Text("pool1".into())),
            ("isActive", SqlScalar::Integer(1)),
            ("testStatus", SqlScalar::Text("ok".into())),
            ("data", SqlScalar::Text(data.into())),
            ("createdAt", SqlScalar::Text("t0".into())),
            ("updatedAt", SqlScalar::Text("t0".into())),
        ])
    }

    #[test]
    fn node_put_kanonis_urutan_audit_dan_fallback() {
        let row = node_row(
            "openai-compatible",
            "{\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://a.example/v1\"}",
        );
        let fields = match node_put_body_shape(
            b"{\"name\":\" Baru \",\"prefix\":\"q\",\"apiType\":\"responses\",\"baseUrl\":\"https://b.example/v1/\"}",
        ) {
            NodeShape::Fields(f) => f,
            _ => panic!("harus Fields"),
        };
        let (decision, inv) = decide_node_put(&fields, true, Some(&row), 0, "n1", NOW);
        let NodesPoolsIdDecision::UpdateNode {
            data_json, body, ..
        } = decision
        else {
            panic!("harus UpdateNode");
        };
        assert_eq!(
            data_json,
            "{\"prefix\":\"q\",\"apiType\":\"responses\",\"baseUrl\":\"https://b.example/v1/\"}"
        );
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"node\":{{\"prefix\":\"q\",\"apiType\":\"responses\",\"baseUrl\":\"https://b.example/v1/\",\"id\":\"n1\",\"type\":\"openai-compatible\",\"name\":\"Baru\",\"createdAt\":\"t0\",\"updatedAt\":\"{NOW}\"}}}}"
            )
        );
        assert_eq!(
            inv.expect("audit").payload("evt-2"),
            json!({"v": 1, "eventId": "evt-2", "type": "provider_node.updated",
                   "id": "n1", "fields": ["name", "prefix", "baseUrl", "apiType"]})
        );
        // Anthropic sanitasi + fields tanpa apiType.
        let row_a = node_row(
            "anthropic-compatible",
            "{\"prefix\":\"p\",\"baseUrl\":\"https://a.example/v1\"}",
        );
        let body_a = match node_put_body_shape(
            b"{\"name\":\"A\",\"prefix\":\"pa\",\"baseUrl\":\"http://127.0.0.1:9/v1/messages/\"}",
        ) {
            NodeShape::Fields(f) => f,
            _ => panic!("harus Fields"),
        };
        let (decision, inv) = decide_node_put(&body_a, true, Some(&row_a), 0, "n1", NOW);
        assert!(matches!(decision, NodesPoolsIdDecision::UpdateNode { .. }));
        assert_eq!(
            inv.expect("audit").payload("evt-3")["fields"],
            json!(["name", "prefix", "baseUrl"])
        );
        // Error urutan: 404 -> name -> prefix -> apiType
        // -> baseUrl.
        for (body_json, row_ref, want) in [
            ("{}", None, "Provider node not found"),
            ("{}", Some(&row), "Name is required"),
            ("{\"name\":\"a\"}", Some(&row), "Prefix is required"),
            (
                "{\"name\":\"a\",\"prefix\":\"p\"}",
                Some(&row),
                "Invalid OpenAI compatible API type",
            ),
            (
                "{\"name\":\"a\",\"prefix\":\"p\",\"apiType\":\"chat\"}",
                Some(&row),
                "Base URL is required",
            ),
        ] {
            let f = match node_put_body_shape(body_json.as_bytes()) {
                NodeShape::Fields(f) => f,
                _ => panic!("harus Fields {body_json}"),
            };
            let (d, _) = decide_node_put(&f, true, row_ref, 0, "n1", NOW);
            assert!(
                matches!(&d, NodesPoolsIdDecision::Respond(_, b)
                    if b == &json!({"error": want})),
                "{body_json} harus {want}"
            );
        }
        // Fallback: ada koneksi, non-lokal, data extra,
        // type asing.
        assert!(matches!(
            decide_node_put(&fields, true, Some(&row), 1, "n1", NOW).0,
            NodesPoolsIdDecision::Fallback
        ));
        assert!(matches!(
            decide_node_put(&fields, false, Some(&row), 0, "n1", NOW).0,
            NodesPoolsIdDecision::Fallback
        ));
        let row_extra = node_row(
            "openai-compatible",
            "{\"prefix\":\"p\",\"apiType\":\"chat\",\"baseUrl\":\"https://a.example/v1\",\"extra\":1}",
        );
        assert!(matches!(
            decide_node_put(&fields, true, Some(&row_extra), 0, "n1", NOW).0,
            NodesPoolsIdDecision::Fallback
        ));
        let row_asing = node_row(
            "aneh",
            "{\"prefix\":\"p\",\"baseUrl\":\"https://a.example\"}",
        );
        assert!(matches!(
            decide_node_put(&body_a, true, Some(&row_asing), 0, "n1", NOW).0,
            NodesPoolsIdDecision::Fallback
        ));
        // Kunci type di body PUT = fallback bentuk.
        assert!(matches!(
            node_put_body_shape(b"{\"name\":\"a\",\"type\":\"openai-compatible\"}"),
            NodeShape::Fallback
        ));
    }

    #[test]
    fn node_delete_wildcard_nama_dan_404() {
        let row = IdRow::from_pairs(vec![
            ("id", SqlScalar::Text("n1".into())),
            ("name", SqlScalar::Text("Node".into())),
        ]);
        let (d, inv) = decide_node_delete(Some(&row), "n1");
        assert!(matches!(d, NodesPoolsIdDecision::DeleteNode { .. }));
        assert_eq!(
            inv.expect("audit").payload("evt-4"),
            json!({"v": 1, "eventId": "evt-4", "type": "provider_node.deleted",
                   "id": "n1", "name": "Node"})
        );
        for id in ["n%", "n_1"] {
            assert!(matches!(
                decide_node_delete(Some(&row), id).0,
                NodesPoolsIdDecision::Fallback
            ));
        }
        let row_null = IdRow::from_pairs(vec![("name", SqlScalar::Null)]);
        let (_, inv) = decide_node_delete(Some(&row_null), "n1");
        assert_eq!(inv.expect("audit").payload("evt-5")["name"], Value::Null);
        assert!(matches!(
            decide_node_delete(None, "n1").0,
            NodesPoolsIdDecision::Respond(404, _)
        ));
    }

    #[test]
    fn pool_put_parsial_merge_mask_dan_404_dulu() {
        let row = pool_row(
            "{\"name\":\"P\",\"proxyUrl\":\"https://r.example/?relay_secret=s3cr3t\",\"noProxy\":\"\",\"type\":\"http\",\"strictProxy\":false,\"lastTestedAt\":null,\"lastError\":null}",
        );
        // Toggle saja: data utuh, mask respons, urutan merge.
        let toggle = pool_fields("{\"isActive\":false}");
        let d = decide_pool_put(Some(&toggle), false, false, Some(&row), "pool1", NOW);
        let NodesPoolsIdDecision::UpdatePool {
            is_active,
            data_json,
            body,
            ..
        } = d
        else {
            panic!("harus UpdatePool toggle");
        };
        assert!(!is_active);
        assert!(data_json.contains("relay_secret=s3cr3t"));
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"proxyPool\":{{\"name\":\"P\",\"proxyUrl\":\"https://r.example/?relay_secret=***\",\"noProxy\":\"\",\"type\":\"http\",\"strictProxy\":false,\"lastTestedAt\":null,\"lastError\":null,\"id\":\"pool1\",\"isActive\":false,\"testStatus\":\"ok\",\"createdAt\":\"t0\",\"updatedAt\":\"{NOW}\"}}}}"
            )
        );
        // Kunci update baru menempel sesudah updatedAt di
        // respons, di ekor data tersimpan.
        let row_min = pool_row("{\"name\":\"P\"}");
        let edit = pool_fields("{\"noProxy\":\" localhost \",\"type\":\"aneh\"}");
        let d = decide_pool_put(Some(&edit), false, true, Some(&row_min), "pool1", NOW);
        let NodesPoolsIdDecision::UpdatePool {
            data_json, body, ..
        } = d
        else {
            panic!("harus UpdatePool edit");
        };
        assert_eq!(
            data_json,
            "{\"name\":\"P\",\"noProxy\":\"localhost\",\"type\":\"http\"}"
        );
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"proxyPool\":{{\"name\":\"P\",\"id\":\"pool1\",\"isActive\":true,\"testStatus\":\"ok\",\"createdAt\":\"t0\",\"updatedAt\":\"{NOW}\",\"noProxy\":\"localhost\",\"type\":\"http\",\"proxyUrl\":\"\"}}}}"
            )
        );
        // 404 mendahului JSON rusak + bentuk fallback.
        assert!(matches!(
            decide_pool_put(None, true, true, None, "pool1", NOW),
            NodesPoolsIdDecision::Respond(404, _)
        ));
        assert!(matches!(
            decide_pool_put(None, true, true, Some(&row), "pool1", NOW),
            NodesPoolsIdDecision::Respond(500, _)
        ));
        // Error normalize urutan + fallback restore/SSRF/
        // secret extra/non-kanonis.
        let bad_name = pool_fields("{\"name\":null,\"proxyUrl\":null}");
        assert!(matches!(
            decide_pool_put(Some(&bad_name), false, true, Some(&row), "pool1", NOW),
            NodesPoolsIdDecision::Respond(400, b) if b == json!({"error": "Name is required"})
        ));
        let masked = pool_fields("{\"proxyUrl\":\"https://r.example/?relay_secret=***\"}");
        assert!(matches!(
            decide_pool_put(Some(&masked), false, true, Some(&row), "pool1", NOW),
            NodesPoolsIdDecision::Fallback
        ));
        let remote = pool_fields("{\"proxyUrl\":\"https://r.example\"}");
        assert!(matches!(
            decide_pool_put(Some(&remote), false, false, Some(&row), "pool1", NOW),
            NodesPoolsIdDecision::Fallback
        ));
        let row_secret = pool_row("{\"name\":\"P\",\"apiKey\":\"sk-x\"}");
        assert!(matches!(
            decide_pool_put(Some(&toggle), false, true, Some(&row_secret), "pool1", NOW),
            NodesPoolsIdDecision::Fallback
        ));
        let row_rusak = pool_row("{\"name\":\"P\",}");
        assert!(matches!(
            decide_pool_put(Some(&toggle), false, true, Some(&row_rusak), "pool1", NOW),
            NodesPoolsIdDecision::Fallback
        ));
    }

    #[test]
    fn pool_delete_409_scan_dan_404() {
        let row = IdRow::from_pairs(vec![("id", SqlScalar::Text("pool1".into()))]);
        assert!(matches!(
            decide_pool_delete(Some(&row), &BoundScan::Count(0), "pool1"),
            NodesPoolsIdDecision::DeletePool { .. }
        ));
        assert!(matches!(
            decide_pool_delete(Some(&row), &BoundScan::Count(2), "pool1"),
            NodesPoolsIdDecision::Respond(409, b)
                if b == json!({"error": "Proxy pool is currently in use",
                               "boundConnectionCount": 2})
        ));
        assert!(matches!(
            decide_pool_delete(Some(&row), &BoundScan::Unmirrorable, "pool1"),
            NodesPoolsIdDecision::Fallback
        ));
        assert!(matches!(
            decide_pool_delete(None, &BoundScan::Count(0), "pool1"),
            NodesPoolsIdDecision::Respond(404, _)
        ));
    }
}
