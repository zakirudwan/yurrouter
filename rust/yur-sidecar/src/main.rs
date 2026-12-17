//! YurRouter sidecar (rewrite tahap 3), di belakang flag YUR_SIDECAR=1.
//! Proxy streaming /v1, /v1/ dan /v1/* ke Node upstream; Node tetap
//! satu-satunya penulis DB/usage dan pemilik auth/routing selama transisi.
//! Env: YUR_SIDECAR_PORT (default 20130), YUR_NODE_UPSTREAM
//! (default http://127.0.0.1:20129; launcher menimpanya dengan port
//! Node aktual), YUR_SIDECAR_STALL_MS (default 0=mati, watchdog Node),
//! YUR_SIDECAR_HEADER_MS (default 210000, timeout sampai header
//! upstream diterima saja — badan stream sesudahnya tanpa deadline
//! total; 0=mati), YUR_SIDECAR_MAX_BODY_BYTES (default 128 MiB, cap
//! streaming), YUR_SIDECAR_STDIN_WATCH=1 (launcher: stdin EOF = Node
//! induk mati, sidecar ikut berhenti supaya tidak jadi orphan).

#![forbid(unsafe_code)]

mod api;
mod embed;

use axum::{
    body::Body,
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{any, get},
    serve::ListenerExt,
    Router,
};
use futures_util::StreamExt;
use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

const DEFAULT_STALL_MS: u64 = 0;
const DEFAULT_HEADER_MS: u64 = 210_000;
const DEFAULT_MAX_BODY_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Clone)]
struct AppState {
    client: reqwest::Client,
    upstream: Arc<String>,
    stall: Duration,
    header_timeout: Duration,
    max_body: u64,
    /// Batch API routes Rust #1: hanya YUR_API_RUST=1.
    api_rust: bool,
    version: Option<String>,
    data_dir: Option<std::path::PathBuf>,
    db_path: std::path::PathBuf,
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

fn parse_u64(value: Option<&str>, default: u64) -> u64 {
    value.and_then(|v| v.trim().parse().ok()).unwrap_or(default)
}

fn env_u64(key: &str, default: u64) -> u64 {
    parse_u64(std::env::var(key).ok().as_deref(), default)
}

#[tokio::main]
async fn main() {
    if std::env::var("YUR_SIDECAR").as_deref() != Ok("1") {
        eprintln!("yur-sidecar: YUR_SIDECAR!=1, tidak jalan (flag mati)");
        return;
    }
    let port: u16 = env_or("YUR_SIDECAR_PORT", "20130").parse().unwrap_or(20130);
    let max_body = match env_u64("YUR_SIDECAR_MAX_BODY_BYTES", DEFAULT_MAX_BODY_BYTES) {
        0 => DEFAULT_MAX_BODY_BYTES,
        n => n,
    };
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .tcp_nodelay(true)
        // Sengaja TANPA .timeout() total: deadline total memotong
        // stream SSE panjang. Batasnya hanya header (di proxy()).
        .build()
    {
        Ok(client) => client,
        Err(e) => {
            eprintln!("yur-sidecar: gagal buat reqwest client, Node tetap jalan: {e}");
            return;
        }
    };
    let data_dir = resolve_data_dir();
    let db_path = std::env::var("YUR_DB_PATH")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| {
            data_dir
                .clone()
                .unwrap_or_else(|| std::path::PathBuf::from(".yurrouter"))
                .join("db")
                .join("data.sqlite")
        });
    let state = AppState {
        api_rust: std::env::var("YUR_API_RUST").as_deref() == Ok("1"),
        version: std::env::var("YUR_VERSION")
            .ok()
            .filter(|v| !v.trim().is_empty()),
        data_dir,
        db_path,
        client,
        upstream: Arc::new(env_or("YUR_NODE_UPSTREAM", "http://127.0.0.1:20129")),
        stall: Duration::from_millis(env_u64("YUR_SIDECAR_STALL_MS", DEFAULT_STALL_MS)),
        header_timeout: Duration::from_millis(env_u64("YUR_SIDECAR_HEADER_MS", DEFAULT_HEADER_MS)),
        max_body,
    };
    let app = Router::new()
        .route(
            "/health",
            get(|| async { "{\"ok\":true,\"sidecar\":\"yur\"}" }),
        )
        .route("/v1", any(proxy))
        .route("/v1/", any(proxy))
        .route("/v1/{*path}", any(proxy))
        // Batch API #1 (flag YUR_API_RUST=1; selain itu proxy Node).
        .route("/api/health", any(api_route))
        .route("/api/version", any(api_route))
        .route("/api/settings/require-login", any(api_route))
        .route("/api/auth/status", any(api_route))
        // Tahap 6 langkah pertama: dashboard statis ter-embed.
        // /api/* tetap Node (belum di-port); sidecar tidak
        // menyajikan API apa pun dari sini.
        .route("/v2", get(dashboard))
        .route("/v2/", get(dashboard))
        .route("/v2/{*path}", get(dashboard))
        .route("/logo-y.svg", get(dashboard))
        .route("/logo-y-white.svg", get(dashboard))
        .route("/favicon.svg", get(dashboard))
        .route("/mascot.webp", get(dashboard))
        .with_state(state);
    let addr = format!("127.0.0.1:{port}");
    // Bind gagal (mis. orphan sidecar lama masih memegang port) bukan
    // panic: fail-open, Node tetap melayani jalur utama.
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("yur-sidecar: bind {addr} gagal ({e}), lanjut Node saja");
            return;
        }
    };
    eprintln!("yur-sidecar listening {addr}");
    let stdin_watch = std::env::var("YUR_SIDECAR_STDIN_WATCH").as_deref() == Ok("1");
    let shutdown = async move {
        if stdin_watch {
            use tokio::io::AsyncReadExt;
            let mut stdin = tokio::io::stdin();
            let mut buf = [0u8; 64];
            loop {
                match stdin.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(_) => continue,
                }
            }
            eprintln!("yur-sidecar: stdin EOF (induk mati), berhenti");
        } else {
            std::future::pending::<()>().await;
        }
    };
    let serve = axum::serve(
        listener.tap_io(|stream| {
            if let Err(e) = stream.set_nodelay(true) {
                eprintln!("yur-sidecar: set TCP_NODELAY gagal: {e}");
            }
        }),
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown);
    if let Err(e) = serve.await {
        eprintln!("yur-sidecar: serve berhenti dengan error, Node tetap jalan: {e}");
    }
}

const HOP_HEADERS: &[&str] = &[
    "host",
    "connection",
    "content-length",
    "transfer-encoding",
    "keep-alive",
    "te",
    "trailer",
    "upgrade",
    "proxy-authorization",
    "proxy-connection",
    "x-yur-sidecar",
];

/// Hanya /v1, /v1/ dan /v1/* (sesudah percent-decode), tanpa segmen
/// "." / ".." dan tanpa backslash (traversal ke /api/* dll ditolak
/// 404). Backslash literal maupun hasil decode %5c/%5C wajib ditolak:
/// parser URL upstream (reqwest/WHATWG) memperlakukan '\' sebagai '/',
/// jadi /v1/..\api/keys akan dinormalisasi jadi /api/keys di Node
/// kalau lolos dari sini.
const API_BATCH_PATHS: &[&str] = &[
    "/api/health",
    "/api/version",
    "/api/settings/require-login",
    "/api/auth/status",
];

fn is_proxy_path(decoded: &str) -> bool {
    (decoded == "/v1" || decoded.starts_with("/v1/") || API_BATCH_PATHS.contains(&decoded))
        && !decoded.contains('\\')
        && !decoded.split('/').any(|seg| seg == ".." || seg == ".")
}

/// Penghitung cap body streaming: memori O(chunk), bukan O(body).
struct BodyCap {
    total: u64,
    cap: u64,
    exceeded: Arc<AtomicBool>,
}

impl BodyCap {
    fn check(&mut self, len: usize) -> Result<(), std::io::Error> {
        self.total = self.total.saturating_add(len as u64);
        if self.total > self.cap {
            self.exceeded.store(true, Ordering::SeqCst);
            Err(std::io::Error::other("request body too large"))
        } else {
            Ok(())
        }
    }
}

async fn proxy(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let (parts, body) = req.into_parts();
    let decoded = percent_decode(parts.uri.path());
    if !is_proxy_path(&decoded) {
        return error_response(StatusCode::NOT_FOUND, "sidecar only proxies /v1/*");
    }
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|p| p.as_str())
        .unwrap_or("/");
    let url = format!("{}{}", state.upstream.trim_end_matches('/'), path_and_query);

    // Cap di muka bila content-length dinyatakan; selebihnya cap
    // ditegakkan sambil streaming (backpressure hyper/reqwest:
    // chunk klien hanya ditarik saat socket upstream siap).
    let declared_len = parts
        .headers
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > state.max_body) {
        return error_response(StatusCode::PAYLOAD_TOO_LARGE, "request body too large");
    }

    let exceeded = Arc::new(AtomicBool::new(false));
    let mut cap = BodyCap {
        total: 0,
        cap: state.max_body,
        exceeded: exceeded.clone(),
    };
    let body_stream = body.into_data_stream().map(move |chunk| {
        let bytes = chunk.map_err(std::io::Error::other)?;
        cap.check(bytes.len())?;
        Ok::<_, std::io::Error>(bytes)
    });

    let mut builder = state
        .client
        .request(parts.method.clone(), &url)
        .body(reqwest::Body::wrap_stream(body_stream));
    if let Some(len) = declared_len {
        builder = builder.header("content-length", len);
    }
    for (name, value) in parts.headers.iter() {
        let n = name.as_str();
        // Buang header kepercayaan kiriman klien: sidecar peer loopback
        // tidak boleh membuat klien remote terlihat lokal oleh Node
        // (bypass auth). IP asli distempel ulang di bawah.
        if HOP_HEADERS.contains(&n)
            || n.starts_with("x-9r-")
            || n.starts_with("x-forwarded-")
            || ["x-real-ip", "cf-connecting-ip", "forwarded", "x-yur-public"].contains(&n)
        {
            continue;
        }
        builder = builder.header(name, value);
    }
    builder = builder.header("x-forwarded-for", peer.ip().to_string());
    // Tandai asal sidecar; Node bisa log/bedakan, auth tetap di Node.
    builder = builder.header("x-yur-sidecar", "1");

    // Timeout HANYA sampai header upstream diterima (send() selesai);
    // sesudah itu badan stream mengalir tanpa deadline total, hanya
    // stall watchdog opsional per chunk di bawah.
    let send_result = if state.header_timeout.is_zero() {
        Ok(builder.send().await)
    } else {
        tokio::time::timeout(state.header_timeout, builder.send()).await
    };
    let upstream = match send_result {
        Ok(Ok(response)) => response,
        Ok(Err(e)) => {
            if exceeded.load(Ordering::SeqCst) {
                return error_response(StatusCode::PAYLOAD_TOO_LARGE, "request body too large");
            }
            eprintln!("yur-sidecar upstream error: {e}");
            return error_response(StatusCode::BAD_GATEWAY, "node upstream unavailable");
        }
        Err(_elapsed) => {
            eprintln!(
                "yur-sidecar header timeout: upstream tidak menjawab > {:?}",
                state.header_timeout
            );
            return error_response(StatusCode::GATEWAY_TIMEOUT, "node upstream header timeout");
        }
    };

    let status =
        StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut headers = HeaderMap::new();
    for (name, value) in upstream.headers().iter() {
        if HOP_HEADERS.contains(&name.as_str()) {
            continue;
        }
        headers.append(name.clone(), value.clone());
    }

    // Streaming passthrough dengan stall watchdog per chunk; disconnect
    // client membatalkan stream (drop) -> reqwest membatalkan upstream.
    let stall = state.stall;
    let stream = upstream
        .bytes_stream()
        .map(|chunk| chunk.map_err(std::io::Error::other));
    let stream =
        futures_util::stream::unfold((Box::pin(stream), stall), |(mut s, stall)| async move {
            if stall.is_zero() {
                // Default mati: watchdog stall milik Node (reasoning bisa diam lama).
                return s.next().await.map(|item| (item, (s, stall)));
            }
            match tokio::time::timeout(stall, s.next()).await {
                Ok(Some(item)) => Some((item, (s, stall))),
                Ok(None) => None,
                Err(_) => {
                    eprintln!(
                        "yur-sidecar stall watchdog: upstream diam > {stall:?}, stream diputus"
                    );
                    None
                }
            }
        });

    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    response
}

/// Dashboard ter-embed (GET saja). Path di-percent-decode dulu lalu
/// embed::resolve menolak traversal; aset hilang = 404 JSON.
async fn dashboard(req: Request) -> Response {
    let decoded = percent_decode(req.uri().path());
    match embed::resolve(&decoded) {
        Some((url, bytes)) => {
            let mut r = Response::new(Body::from(bytes));
            let h = r.headers_mut();
            h.insert("content-type", embed::content_type(url).parse().unwrap());
            h.insert("cache-control", embed::cache_control(url).parse().unwrap());
            r
        }
        None if !embed::EMBEDDED_DASHBOARD && (decoded == "/v2" || decoded.starts_with("/v2/")) => {
            // Binary tanpa dashboard ter-embed: placeholder berbranding.
            let mut r = Response::new(Body::from(embed::PLACEHOLDER_HTML));
            r.headers_mut()
                .insert("content-type", "text/html; charset=utf-8".parse().unwrap());
            r.headers_mut()
                .insert("cache-control", "no-cache".parse().unwrap());
            r
        }
        None => error_response(StatusCode::NOT_FOUND, "not found"),
    }
}

fn error_response(status: StatusCode, msg: &str) -> Response {
    let mut r = Response::new(Body::from(format!(
        "{{\"error\":{{\"message\":\"{msg}\",\"type\":\"sidecar_error\"}}}}"
    )));
    *r.status_mut() = status;
    r.headers_mut()
        .insert("content-type", "application/json".parse().unwrap());
    r
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// DATA_DIR cermin dataDir.js (tanpa membuat direktori: Rust tidak
/// menulis apa pun). None bila HOME/APPDATA tidak diketahui.
fn resolve_data_dir() -> Option<std::path::PathBuf> {
    if let Ok(d) = std::env::var("DATA_DIR") {
        if !d.is_empty() {
            return Some(std::path::PathBuf::from(d));
        }
    }
    #[cfg(windows)]
    {
        std::env::var("APPDATA")
            .ok()
            .map(|d| std::path::PathBuf::from(d).join("yurrouter"))
    }
    #[cfg(not(windows))]
    {
        std::env::var("HOME")
            .ok()
            .map(|d| std::path::PathBuf::from(d).join(".yurrouter"))
    }
}

/// Secret JWT cermin dashboardSession.loadJwtSecret TANPA membuat
/// file: env JWT_SECRET (placeholder/<32 -> None = fallback Node,
/// JS melempar di sana) > DATA_DIR/jwt-secret (trim, >=32).
fn jwt_secret(data_dir: Option<&std::path::Path>) -> Option<Vec<u8>> {
    if let Ok(env_secret) = std::env::var("JWT_SECRET") {
        let lower = env_secret.to_lowercase();
        let placeholder = [
            "change",
            "replace",
            "example",
            "placeholder",
            "your-",
            "your_",
            "secret-key",
            "secret_key",
            "jwt-secret",
            "jwt_secret",
        ]
        .iter()
        .any(|p| lower.contains(p));
        if placeholder || env_secret.len() < 32 {
            return None;
        }
        return Some(env_secret.into_bytes());
    }
    let raw = std::fs::read_to_string(data_dir?.join("jwt-secret")).ok()?;
    let trimmed = raw.trim();
    (trimmed.len() >= 32).then(|| trimmed.as_bytes().to_vec())
}

fn json_response(value: &serde_json::Value) -> Response {
    let mut r = Response::new(Body::from(value.to_string()));
    r.headers_mut()
        .insert("content-type", "application/json".parse().unwrap());
    r
}

/// Batch API #1. Apa pun yang tidak bisa dijawab Rust dengan pasti
/// (flag mati, method lain, DB/secret/versi tidak tersedia) jatuh
/// ke proxy Node — perilaku lama persis.
async fn api_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    if !state.api_rust
        || !(method == axum::http::Method::GET
            || (path == "/api/health" && method == axum::http::Method::OPTIONS))
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if path == "/api/health" {
        let mut r = if method == axum::http::Method::OPTIONS {
            let mut r = Response::new(Body::empty());
            *r.status_mut() = StatusCode::NO_CONTENT;
            r
        } else {
            json_response(&serde_json::json!({"ok": true}))
        };
        let h = r.headers_mut();
        h.insert("access-control-allow-origin", "*".parse().unwrap());
        h.insert(
            "access-control-allow-methods",
            "GET, OPTIONS".parse().unwrap(),
        );
        h.insert(
            "access-control-allow-headers",
            "Content-Type".parse().unwrap(),
        );
        return r;
    }
    if path == "/api/version" {
        return match &state.version {
            Some(v) => json_response(&api::version(v)),
            None => proxy(State(state), ConnectInfo(peer), req).await,
        };
    }
    // require-login + auth/status butuh DB read-only.
    let cookie = req
        .headers()
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let want_status = path == "/api/auth/status";
    let computed = tokio::task::spawn_blocking(move || -> Option<serde_json::Value> {
        let db = yur_db::YurDb::open_readonly(&db_path).ok()?;
        let settings = db.settings_json().ok()?;
        if want_status && !api::settings_types_ok(&settings) {
            return None;
        }
        if !want_status {
            return Some(api::require_login(&settings));
        }
        let token = api::auth_token_cookie(cookie.as_deref());
        let claims = match token {
            None => None,
            Some(t) => {
                // Cookie ada tapi secret tidak tersedia: jangan
                // jawab "tidak login" menebak — fallback Node.
                let secret = jwt_secret(data_dir.as_deref())?;
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .ok()?
                    .as_secs() as i64;
                db.session_claims(&t, &secret, now).ok()?
            }
        };
        Some(api::auth_status(&settings, claims.as_ref()))
    })
    .await
    .ok()
    .flatten();
    match computed {
        Some(v) => json_response(&v),
        None => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_path_exact_v1() {
        assert!(is_proxy_path("/v1"));
        assert!(is_proxy_path("/v1/"));
        assert!(is_proxy_path("/v1/chat/completions"));
        assert!(!is_proxy_path("/v1foo"));
        assert!(!is_proxy_path("/api/keys"));
        assert!(!is_proxy_path("/v1/../api/keys"));
        assert!(!is_proxy_path("/v1/./models"));
        assert!(!is_proxy_path(&percent_decode("/v1/%2e%2e/api/keys")));
        // Backslash literal: upstream menormalisasi '\' jadi '/',
        // jadi /v1/..\api/keys = /api/keys kalau lolos.
        assert!(!is_proxy_path(r"/v1/..\api/keys"));
        assert!(!is_proxy_path(r"/v1\..\api\keys"));
        assert!(!is_proxy_path(r"/v1/chat\completions"));
        // Backslash hasil percent-decode %5c/%5C sama berbahayanya.
        assert!(!is_proxy_path(&percent_decode("/v1/..%5capi/keys")));
        assert!(!is_proxy_path(&percent_decode("/v1/%2e%2e%5Capi/keys")));
        assert!(!is_proxy_path(&percent_decode("/v1/%5c..%5capi/keys")));
    }

    #[test]
    fn defaults_match_readme() {
        assert_eq!(DEFAULT_STALL_MS, 0);
        assert_eq!(DEFAULT_HEADER_MS, 210_000);
        assert_eq!(DEFAULT_MAX_BODY_BYTES, 128 * 1024 * 1024);
        assert_eq!(parse_u64(None, 7), 7);
        assert_eq!(parse_u64(Some("abc"), 7), 7);
        assert_eq!(parse_u64(Some(" 42 "), 7), 42);
    }

    #[test]
    fn body_cap_streaming() {
        let exceeded = Arc::new(AtomicBool::new(false));
        let mut cap = BodyCap {
            total: 0,
            cap: 10,
            exceeded: exceeded.clone(),
        };
        assert!(cap.check(6).is_ok());
        assert!(cap.check(4).is_ok());
        assert!(cap.check(1).is_err());
        assert!(exceeded.load(Ordering::SeqCst));
    }
}
