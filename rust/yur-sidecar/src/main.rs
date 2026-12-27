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

mod all_statuses;
mod api;
mod auto_promote;
mod auto_tune;
mod batch54;
mod batch55;
mod batch56;
mod batch57;
mod batch58;
mod batch59;
mod batch60;
mod catalog;
mod chat;
mod claude_settings;
mod cli_profiles;
mod cli_settings;
mod combos_mut;
mod combos_search;
mod cowork_settings;
mod embed;
mod evals;
mod free_pool;
mod health;
mod keys_mut;
mod mitm_mfa_freepool;
mod models_list;
mod models_mut;
mod models_read;
mod nodes_pools_mut;
mod notifications;
mod onboarding;
mod pricing;
mod pricing_mut;
mod providers_mut;
mod pxpipe;
mod request_details;
mod route_explain;
mod routing_config;
mod routing_decisions;
mod routing_labels_jobs;
mod rtk_filters;
mod security_ops;
mod settings_mut;
mod templates_mut;
mod toml_settings;
mod translator_load;
mod tunnel_status;
mod usage;
mod usage_stats;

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
    /// Batch API routes Rust #1+#2: hanya YUR_API_RUST=1.
    api_rust: bool,
    /// Batch mutasi API Rust #1 (combos POST/PUT/DELETE): hanya
    /// YUR_API_RUST_WRITE=1 di atas api_rust; mati = mutasi Node.
    api_rust_write: bool,
    /// Token kanal invalidasi Rust->Node (mutasi combos): hanya
    /// YUR_INTERNAL_INVALIDATE_TOKEN >=32 dari launcher. Absen =
    /// mutasi fallback Node sebelum tulis.
    invalidate_token: Option<String>,
    /// Token kanal state Rust<-Node read-only (usage
    /// stats/history batch #23 + tunnel status batch
    /// #26): hanya
    /// YUR_INTERNAL_STATE_TOKEN >=32 dari launcher,
    /// terpisah dari token invalidasi. Absen = stats/
    /// history/tunnel-status fallback Node sebelum
    /// fetch apa pun.
    state_token: Option<String>,
    /// YUR_PUBLIC_MODE=1 (guard batch #2: jalur publik -> 404).
    public_mode: bool,
    /// Default headroomUrl settings (env HEADROOM_URL launcher).
    headroom_url: String,
    /// YUR_MASTER_SECRET (batch #3, hanya diteruskan launcher saat
    /// YUR_API_RUST=1; tidak pernah dilog).
    master_secret_env: Option<String>,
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
        api_rust_write: std::env::var("YUR_API_RUST_WRITE").as_deref() == Ok("1"),
        invalidate_token: std::env::var("YUR_INTERNAL_INVALIDATE_TOKEN")
            .ok()
            .filter(|t| t.len() >= 32),
        state_token: std::env::var("YUR_INTERNAL_STATE_TOKEN")
            .ok()
            .filter(|t| t.len() >= 32),
        public_mode: std::env::var("YUR_PUBLIC_MODE").as_deref() == Ok("1"),
        headroom_url: env_or("HEADROOM_URL", "http://localhost:8787"),
        master_secret_env: std::env::var("YUR_MASTER_SECRET").ok(),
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
        // Batch API #49: GET /api/init (teks statis "Initialized")
        // + GET /api/yur/onboarding (auth penuh, flag sidebarPresets).
        // Method lain/varian path tetap Node lewat proxy.
        .route("/api/init", any(api_route))
        .route("/api/yur/onboarding", any(api_route))
        // Batch API #50: GET /api/free-pool/catalog + GET /api/free-pool/sync
        // kiss read-only (freeCatalog + kv scope freePool). Method lain/varian
        // path tetap Node lewat proxy.
        .route("/api/free-pool/catalog", any(api_route))
        .route("/api/free-pool/sync", any(api_route))
        // Batch API #51: GET /api/yur/routing/labels +
        // GET /api/yur/routing/jobs read-only. Method lain/varian
        // path tetap Node lewat proxy.
        .route("/api/yur/routing/labels", any(api_route))
        .route("/api/yur/routing/jobs", any(api_route))
        // Batch API #52: GET /api/cli-tools/antigravity-mitm/alias
        // (LOCAL_ONLY; PUT tetap Node) + GET /api/auth/mfa/status +
        // GET /api/free-pool/quota read-only. Method lain/varian
        // path tetap Node lewat proxy.
        .route("/api/cli-tools/antigravity-mitm/alias", any(api_route))
        .route("/api/auth/mfa/status", any(api_route))
        .route("/api/free-pool/quota", any(api_route))
        // Batch API #53: GET /api/yur/webhooks/test + GET
        // /api/yur/security/rate-limit + GET /api/yur/security
        // read-only. Method lain/varian path tetap Node lewat proxy.
        .route("/api/yur/webhooks/test", any(api_route))
        .route("/api/yur/security/rate-limit", any(api_route))
        .route("/api/yur/security", any(api_route))
        .route("/api/settings/require-login", any(api_route))
        .route("/api/auth/status", any(api_route))
        // Batch API #2 berauth read-only (flag sama; selain GET
        // atau flag mati -> proxy Node, guard JS yang memutuskan).
        .route("/api/settings", any(api_route))
        .route("/api/combos", any(api_route))
        // Batch API #60: GET /api/combos/health read-only.
        .route("/api/combos/health", any(api_route))
        // Batch mutasi #1: PUT/DELETE combos/:id (flag tulis);
        // GET by id + subroute statis tetap Node.
        .route("/api/combos/{id}", any(combo_id_route))
        .route("/api/provider-nodes", any(api_route))
        .route("/api/proxy-pools", any(api_route))
        // Batch API #13: PUT/DELETE provider-nodes/:id +
        // proxy-pools/:id subset aman (flag tulis); batch
        // #14 GET pool by id read-only (flag API saja);
        // subroute statis + method lain Node.
        .route("/api/provider-nodes/{id}", any(node_id_route))
        .route("/api/proxy-pools/{id}", any(pool_id_route))
        // Batch API #3+#4: providers (dekripsi connCrypto read-only
        // + katalog registry ?catalog=1).
        .route("/api/providers", any(api_route))
        // Batch API #58: GET /api/providers/client read-only
        // (sanitasi + pagination; backfill codex -> fallback Node).
        // Method/varian lain tetap Node lewat proxy.
        .route("/api/providers/client", any(api_route))
        // Batch API #53: GET /api/providers/model-sync read-only.
        // Method lain/varian path tetap Node lewat proxy.
        .route("/api/providers/model-sync", any(api_route))
        // Batch API #54: GET /api/usage/export + GET
        // /api/auth/saml/metadata + GET /api/providers/web-login
        // + GET /api/yur/fx-rate read-only. Method lain/varian
        // path tetap Node lewat proxy.
        .route("/api/usage/export", any(api_route))
        .route("/api/auth/saml/metadata", any(api_route))
        .route("/api/yur/fx-rate", any(api_route))
        .route("/api/providers/web-login", any(api_route))
        // Batch API #57: GET /api/yur/savings read-only (hanya
        // jalur fx manual/cache segar). POST dan method/varian
        // lain tetap Node lewat proxy.
        .route("/api/yur/savings", any(api_route))
        // Batch API #55: GET /api/yur/traffic + GET
        // /api/yur/traffic/[id] (Traffic Inspector) read-only.
        // GET /api/yur/traffic/stream (SSE) tetap Node; method
        // lain/varian path tetap Node lewat proxy.
        .route("/api/yur/traffic", any(api_route))
        .route("/api/yur/traffic/{id}", any(traffic_id_route))
        // Batch API #56: GET /api/providers/[id]/overrides read-only
        // + GET /api/metrics (flag "prometheus" mati -> 503) read-only.
        // PUT overrides, metrics flag menyala, method/varian lain tetap
        // Node lewat proxy.
        .route(
            "/api/providers/{id}/overrides",
            any(provider_overrides_route),
        )
        .route("/api/metrics", any(api_route))
        // Batch API #12: PUT {isActive} + DELETE
        // providers/:id (flag tulis); batch #14 GET by id
        // read-only (flag API); statis/method lain Node.
        .route("/api/providers/{id}", any(provider_id_route))
        // Batch API #5: keys GET read-only (quotaUsage baca saja,
        // fxRate pasti-tanpa-jaringan atau fallback Node).
        .route("/api/keys", any(api_route))
        // Batch API #11: PUT {isActive} + DELETE keys/:id
        // (flag tulis); batch #14 GET by id read-only
        // (flag API saja); method lain tetap Node.
        .route("/api/keys/{id}", any(key_id_route))
        // Batch API #22: GET/PUT /api/models (katalog
        // statis ter-embed + kv; PUT flag tulis + notify
        // models-invalidate). Subroute models lain yang
        // belum di-port tetap tidak didaftarkan.
        .route("/api/models", any(api_route))
        // Batch API #7: models alias/disabled kv murni
        // (GET flag API, mutasi flag tulis, tanpa invalidasi).
        .route("/api/models/alias", any(api_route))
        .route("/api/models/disabled", any(api_route))
        // Batch API #8: usage read-only aman (logs +
        // request-logs identik, providers distinct).
        .route("/api/usage/logs", any(api_route))
        .route("/api/usage/request-logs", any(api_route))
        .route("/api/usage/providers", any(api_route))
        // Batch API #19: usage chart read-only aman
        // (getChartData murni DB, period divalidasi).
        .route("/api/usage/chart", any(api_route))
        // Batch API #21: usage request-details read-only
        // aman (baca DB + redaksi payload persis route
        // JS).
        .route("/api/usage/request-details", any(api_route))
        // Batch API #23: usage stats/history read-only
        // aman via kanal state Node (pending/
        // errorProvider); stream/[connectionId] tetap
        // Node tidak didaftarkan. Export = batch #54.
        .route("/api/usage/stats", any(api_route))
        .route("/api/usage/history", any(api_route))
        // Batch usage-by-key: laporan per key read-only.
        // Guard auth/publik di Rust, agregasi tetap Node
        // (fallback utuh) supaya format dan hash key tunggal.
        .route("/api/usage/keys", any(api_route))
        // Batch API #9: models custom/availability
        // read-only aman (GET saja; mutasi tetap Node).
        .route("/api/models/custom", any(api_route))
        .route("/api/models/availability", any(api_route))
        // Batch API #20: models test GET read-only aman
        // (kv modelTestResults); POST ping + catalog-sync
        // state/jaringan/tulis tetap Node.
        .route("/api/models/test", any(api_route))
        // Batch API #10: models pricing-summary POST
        // read-only aman (flag API saja, bukan flag tulis).
        .route("/api/models/pricing-summary", any(api_route))
        // Batch API #16: pricing GET/PATCH/DELETE (GET
        // flag API segar DB, mutasi flag tulis + notify
        // invalidasi cache Node).
        .route("/api/pricing", any(api_route))
        // Batch API #15: key-templates (GET flag API,
        // mutasi flag tulis, tanpa invalidasi).
        .route("/api/key-templates", any(api_route))
        .route("/api/key-templates/{name}", any(template_name_route))
        // Batch API #24: cli-tools profiles read-only
        // aman (filesystem HOME, nol secret keluar);
        // mutasi codex-profiles + cli-tools lain tetap
        // Node tidak didaftarkan.
        .route("/api/cli-tools/hermes-profiles", any(api_route))
        .route("/api/cli-tools/codex-profiles", any(api_route))
        // Batch API #47: GET /api/cli-tools/all-statuses read-only
        // (gabungan 19 status CLI tool, urutan STATUS_GETTERS);
        // method lain/mutasi tetap Node lewat proxy.
        .route("/api/cli-tools/all-statuses", any(api_route))
        // Batch API #29: GET /api/cli-tools/claude-settings
        // read-only (HOME settings.json + .claude.json);
        // mutasi POST/DELETE tetap Node tidak didaftarkan.
        .route("/api/cli-tools/claude-settings", any(api_route))
        // Batch API #36: GET /api/cli-tools/kilo-settings +
        // GET /api/cli-tools/cline-settings read-only; mutasi
        // POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/kilo-settings", any(api_route))
        .route("/api/cli-tools/cline-settings", any(api_route))
        // Batch API #37: GET /api/cli-tools/droid-settings +
        // GET /api/cli-tools/opencode-settings read-only; mutasi
        // POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/droid-settings", any(api_route))
        .route("/api/cli-tools/opencode-settings", any(api_route))
        // Batch API #38: GET /api/cli-tools/copilot-settings
        // read-only; mutasi POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/copilot-settings", any(api_route))
        // Batch API #39: GET /api/cli-tools/omp-settings +
        // GET /api/cli-tools/smelt-settings read-only; mutasi
        // POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/omp-settings", any(api_route))
        .route("/api/cli-tools/smelt-settings", any(api_route))
        // Batch API #40: GET /api/cli-tools/crush-settings +
        // GET /api/cli-tools/pi-settings read-only; mutasi
        // POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/crush-settings", any(api_route))
        .route("/api/cli-tools/pi-settings", any(api_route))
        // Batch API #41: GET /api/cli-tools/devin-settings +
        // GET /api/cli-tools/openclaw-settings read-only; mutasi
        // tetap Node lewat proxy.
        .route("/api/cli-tools/devin-settings", any(api_route))
        .route("/api/cli-tools/openclaw-settings", any(api_route))
        // Batch API #42: GET /api/cli-tools/codex-settings +
        // GET /api/cli-tools/deepseek-tui-settings read-only;
        // mutasi tetap Node lewat proxy.
        .route("/api/cli-tools/codex-settings", any(api_route))
        .route("/api/cli-tools/deepseek-tui-settings", any(api_route))
        // Batch API #45: GET /api/cli-tools/cowork-settings
        // read-only; mutasi POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/cowork-settings", any(api_route))
        // Batch API #46: GET /api/cli-tools/codewhale-settings,
        // forge-settings, jcode-settings read-only; mutasi
        // POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/codewhale-settings", any(api_route))
        .route("/api/cli-tools/forge-settings", any(api_route))
        .route("/api/cli-tools/jcode-settings", any(api_route))
        // Batch API #44: GET /api/cli-tools/hermes-settings
        // read-only; mutasi POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/hermes-settings", any(api_route))
        // Batch API #43: GET /api/cli-tools/grok-build-settings
        // read-only; mutasi POST/DELETE tetap Node lewat proxy.
        .route("/api/cli-tools/grok-build-settings", any(api_route))
        // Batch API #29: GET /api/yur/health read-only
        // (yurHealthRollup -> matrix / stats model).
        .route("/api/yur/health", any(api_route))
        // Batch API #59: GET /api/yur/free-rankings read-only
        // (katalog aktif + rollup + masking + kuota + reservasi +
        // free no-auth -> peringkat). Method/varian lain tetap Node.
        .route("/api/yur/free-rankings", any(api_route))
        // Batch API #30: GET /api/yur/notifications +
        // GET /api/yur/rtk/filters read-only; mutasi
        // POST/dst tetap Node tidak didaftarkan.
        .route("/api/yur/notifications", any(api_route))
        .route("/api/yur/rtk/filters", any(api_route))
        // Batch API #31: GET /api/yur/routing/config +
        // GET /api/yur/evals read-only; PUT routing/config
        // dan method lain tetap Node lewat proxy.
        .route("/api/yur/routing/config", any(api_route))
        .route("/api/yur/evals", any(api_route))
        // Batch API #32: GET /api/yur/routing/decisions +
        // GET /api/yur/chat read-only; POST/DELETE chat dan
        // method lain tetap Node lewat proxy.
        .route("/api/yur/routing/decisions", any(api_route))
        .route("/api/yur/chat", any(api_route))
        // Batch API #33: GET /api/yur/route-explain read-only
        // (yurRoutingLog + health 24h -> penjelasan routing).
        .route("/api/yur/route-explain", any(api_route))
        // Batch API #34: GET /api/yur/routing/autotune read-only
        // (yurRoutingLog live 30 hari + riwayat auto-tune); POST
        // apply tetap Node lewat proxy.
        .route("/api/yur/routing/autotune", any(api_route))
        // Batch API #35: GET /api/yur/routing/autopromote read-only
        // (routing:config -> status + promosi aktif belum kedaluwarsa);
        // POST evaluasi tetap Node lewat proxy.
        .route("/api/yur/routing/autopromote", any(api_route))
        // Batch #25 read-only: pxpipe stats/logs +
        // headroom extras subset ?log=1 (file DATA_DIR).
        .route("/api/pxpipe/stats", any(api_route))
        .route("/api/pxpipe/logs", any(api_route))
        .route("/api/headroom/extras", any(api_route))
        // Batch API #26: GET /api/tunnel/status via
        // kanal state Node (probe proses); enable/
        // disable/tailscale-* + path internal tetap
        // tidak didaftarkan (404 sidecar).
        .route("/api/tunnel/status", any(api_route))
        // Batch API #48: GET /api/translator/load read-only
        // (allowlist 8 file di <cwd>/logs/translator); method
        // lain/varian path tetap Node lewat proxy.
        .route("/api/translator/load", any(api_route))
        // Batch API #27: tags + search-by-model + combos
        // presets GET read-only; preview/health/presets
        // POST tetap Node.
        .route("/api/tags", any(api_route))
        .route("/api/providers/search-by-model", any(api_route))
        .route("/api/combos/presets", any(api_route))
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
        // Varian kapital/trailing-slash path batch: Next tidak
        // peka huruf, jadi fallback Node, bukan 404 sidecar.
        .fallback(any(fallback_route))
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
    // Token kanal internal kiriman klien tidak pernah
    // diteruskan ke Node (batch #26): klien tidak bisa
    // mencapai endpoint internal lewat proxy, dan
    // fallback tidak boleh membawa kredensial internal.
    "x-yur-internal-token",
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
    "/api/init",
    "/api/settings/require-login",
    "/api/auth/status",
    "/api/settings",
    "/api/combos",
    "/api/provider-nodes",
    "/api/proxy-pools",
    "/api/providers",
    "/api/providers/client",
    "/api/providers/model-sync",
    "/api/providers/web-login",
    "/api/metrics",
    "/api/keys",
    "/api/models",
    "/api/models/alias",
    "/api/models/disabled",
    "/api/usage/logs",
    "/api/usage/request-logs",
    "/api/usage/providers",
    "/api/usage/chart",
    "/api/usage/request-details",
    "/api/usage/export",
    "/api/auth/saml/metadata",
    "/api/yur/fx-rate",
    "/api/yur/savings",
    "/api/yur/traffic",
    "/api/usage/stats",
    "/api/usage/history",
    "/api/usage/keys",
    "/api/models/custom",
    "/api/models/availability",
    "/api/models/test",
    "/api/models/pricing-summary",
    "/api/key-templates",
    "/api/pricing",
    "/api/cli-tools/hermes-profiles",
    "/api/cli-tools/codex-profiles",
    "/api/cli-tools/all-statuses",
    "/api/cli-tools/claude-settings",
    "/api/cli-tools/kilo-settings",
    "/api/cli-tools/cline-settings",
    "/api/cli-tools/droid-settings",
    "/api/cli-tools/opencode-settings",
    "/api/cli-tools/copilot-settings",
    "/api/cli-tools/omp-settings",
    "/api/cli-tools/smelt-settings",
    "/api/cli-tools/crush-settings",
    "/api/cli-tools/pi-settings",
    "/api/cli-tools/devin-settings",
    "/api/cli-tools/openclaw-settings",
    "/api/cli-tools/codex-settings",
    "/api/cli-tools/deepseek-tui-settings",
    "/api/cli-tools/grok-build-settings",
    "/api/cli-tools/hermes-settings",
    "/api/cli-tools/cowork-settings",
    "/api/cli-tools/codewhale-settings",
    "/api/cli-tools/forge-settings",
    "/api/cli-tools/jcode-settings",
    "/api/yur/health",
    "/api/yur/free-rankings",
    "/api/yur/notifications",
    "/api/yur/onboarding",
    "/api/yur/webhooks/test",
    "/api/yur/security/rate-limit",
    "/api/yur/security",
    "/api/free-pool/catalog",
    "/api/free-pool/sync",
    "/api/free-pool/quota",
    "/api/yur/rtk/filters",
    "/api/yur/routing/config",
    "/api/yur/evals",
    "/api/yur/routing/decisions",
    "/api/yur/chat",
    "/api/yur/route-explain",
    "/api/yur/routing/autotune",
    "/api/yur/routing/autopromote",
    "/api/yur/routing/labels",
    "/api/yur/routing/jobs",
    "/api/cli-tools/antigravity-mitm/alias",
    "/api/auth/mfa/status",
    "/api/pxpipe/stats",
    "/api/pxpipe/logs",
    "/api/headroom/extras",
    "/api/tunnel/status",
    "/api/translator/load",
    "/api/tags",
    "/api/providers/search-by-model",
    "/api/combos/presets",
];

/// Path batch persis, atau varian kapital/trailing-slash yang di
/// Next mencapai handler yang sama (guard JS lowercase dulu).
fn is_api_batch_path(decoded: &str) -> bool {
    let lower = decoded.to_lowercase();
    let trimmed = lower.trim_end_matches('/');
    API_BATCH_PATHS.contains(&lower.as_str())
        || API_BATCH_PATHS.contains(&trimmed)
        || is_combo_id_path(&lower)
        || is_key_id_path(&lower)
        || is_provider_id_path(&lower)
        || is_node_id_path(&lower)
        || is_pool_id_path(&lower)
        || is_template_name_path(&lower)
        || is_combo_id_path(trimmed)
        || is_key_id_path(trimmed)
        || is_provider_id_path(trimmed)
        || is_node_id_path(trimmed)
        || is_pool_id_path(trimmed)
        || is_template_name_path(trimmed)
        // Subpath di bawah route :id (segmen tambahan):
        // Next yang memutuskan 404/handler, bukan sidecar.
        || lower.starts_with("/api/combos/")
        || lower.starts_with("/api/keys/")
        || lower.starts_with("/api/providers/")
        || lower.starts_with("/api/provider-nodes/")
        || lower.starts_with("/api/proxy-pools/")
        || lower.starts_with("/api/key-templates/")
        // Subpath pricing (defaults dsb): Next yang
        // memutuskan, bukan sidecar.
        || lower.starts_with("/api/pricing/")
        // Subpath models/test: Next yang memutuskan
        // 404/handler, bukan sidecar.
        || lower.starts_with("/api/models/test/")
        // Subpath usage/request-details: sama.
        || lower.starts_with("/api/usage/request-details/")
        // Batch #54: export + saml metadata + web-login + fx-rate.
        || lower.starts_with("/api/usage/export/")
        || lower.starts_with("/api/auth/saml/metadata/")
        || lower.starts_with("/api/providers/web-login/")
        || lower.starts_with("/api/yur/fx-rate/")
        // Batch #57: savings + subpath (varian/traversal ditolak
        // Aturan 404 existing).
        || lower.starts_with("/api/yur/savings/")
        // Batch #55: traffic + subpath (stream, varian, traversal
        // ditolak Aturan 404 existing).
        || lower.starts_with("/api/yur/traffic/")
        // Batch #56: metrics + subpath (varian/traversal ditolak
        // Aturan 404 existing).
        || lower.starts_with("/api/metrics/")
        // Subpath usage/stats + usage/history + usage/keys: sama.
        || lower.starts_with("/api/usage/stats/")
        || lower.starts_with("/api/usage/history/")
        || lower.starts_with("/api/usage/keys/")
        // Subpath cli-tools profiles + claude/kilo/cline/droid/opencode/copilot/omp/smelt/crush/pi/devin/openclaw/codex/deepseek-tui/grok-build/hermes/cowork-settings: sama.
        || lower.starts_with("/api/cli-tools/hermes-profiles/")
        || lower.starts_with("/api/cli-tools/codex-profiles/")
        || lower.starts_with("/api/cli-tools/all-statuses/")
        || lower.starts_with("/api/cli-tools/claude-settings/")
        || lower.starts_with("/api/cli-tools/kilo-settings/")
        || lower.starts_with("/api/cli-tools/cline-settings/")
        || lower.starts_with("/api/cli-tools/droid-settings/")
        || lower.starts_with("/api/cli-tools/opencode-settings/")
        || lower.starts_with("/api/cli-tools/copilot-settings/")
        || lower.starts_with("/api/cli-tools/omp-settings/")
        || lower.starts_with("/api/cli-tools/smelt-settings/")
        || lower.starts_with("/api/cli-tools/crush-settings/")
        || lower.starts_with("/api/cli-tools/pi-settings/")
        || lower.starts_with("/api/cli-tools/devin-settings/")
        || lower.starts_with("/api/cli-tools/openclaw-settings/")
        || lower.starts_with("/api/cli-tools/codex-settings/")
        || lower.starts_with("/api/cli-tools/deepseek-tui-settings/")
        || lower.starts_with("/api/cli-tools/grok-build-settings/")
        || lower.starts_with("/api/cli-tools/hermes-settings/")
        || lower.starts_with("/api/cli-tools/cowork-settings/")
        || lower.starts_with("/api/cli-tools/codewhale-settings/")
        || lower.starts_with("/api/cli-tools/forge-settings/")
        || lower.starts_with("/api/cli-tools/jcode-settings/")
        // Subpath yur/health + yur/free-rankings + notifications +
        // onboarding + rtk/filters + routing/config + evals: sama.
        || lower.starts_with("/api/yur/health/")
        || lower.starts_with("/api/yur/free-rankings/")
        || lower.starts_with("/api/yur/notifications/")
        || lower.starts_with("/api/yur/onboarding/")
        || lower.starts_with("/api/yur/webhooks/test/")
        || lower.starts_with("/api/yur/security/")
        || lower.starts_with("/api/free-pool/catalog/")
        || lower.starts_with("/api/free-pool/sync/")
        || lower.starts_with("/api/free-pool/quota/")
        || lower.starts_with("/api/cli-tools/antigravity-mitm/alias/")
        || lower.starts_with("/api/auth/mfa/status/")
        || lower.starts_with("/api/yur/rtk/filters/")
        || lower.starts_with("/api/yur/routing/config/")
        || lower.starts_with("/api/yur/evals/")
        || lower.starts_with("/api/yur/routing/decisions/")
        || lower.starts_with("/api/yur/chat/")
        || lower.starts_with("/api/yur/route-explain/")
        || lower.starts_with("/api/yur/routing/autotune/")
        || lower.starts_with("/api/yur/routing/autopromote/")
        || lower.starts_with("/api/yur/routing/labels/")
        || lower.starts_with("/api/yur/routing/jobs/")
        // Subpath pxpipe stats/logs + headroom extras.
        || lower.starts_with("/api/pxpipe/stats/")
        || lower.starts_with("/api/pxpipe/logs/")
        || lower.starts_with("/api/headroom/extras/")
        // Subpath tunnel/status: sama. Tunnel lain
        // (enable/disable/tailscale-*) BUKAN path batch.
        || lower.starts_with("/api/tunnel/status/")
        // Subpath init + translator/load: sama.
        || lower.starts_with("/api/init/")
        || lower.starts_with("/api/translator/load/")
        || lower.starts_with("/api/tags/")
        || lower.starts_with("/api/providers/search-by-model/")
        || lower.starts_with("/api/combos/presets/")
}

/// /api/keys/<satu segmen> (PUT/DELETE batch #11 +
/// fallback GET by id/method lain ke Node).
fn is_key_id_path(lower: &str) -> bool {
    lower
        .strip_prefix("/api/keys/")
        .is_some_and(|seg| !seg.is_empty() && !seg.contains('/') && seg != "." && seg != "..")
}

/// /api/providers/<satu segmen> (PUT/DELETE batch #12 +
/// fallback GET by id/subroute statis ke Node).
fn is_provider_id_path(lower: &str) -> bool {
    lower
        .strip_prefix("/api/providers/")
        .is_some_and(|seg| !seg.is_empty() && !seg.contains('/') && seg != "." && seg != "..")
}

/// /api/provider-nodes/<satu segmen> (PUT/DELETE batch
/// #13 + fallback subroute statis ke Node).
fn is_node_id_path(lower: &str) -> bool {
    lower
        .strip_prefix("/api/provider-nodes/")
        .is_some_and(|seg| !seg.is_empty() && !seg.contains('/') && seg != "." && seg != "..")
}

/// /api/proxy-pools/<satu segmen> (PUT/DELETE batch #13
/// + fallback GET by id/subroute statis ke Node).
fn is_pool_id_path(lower: &str) -> bool {
    lower
        .strip_prefix("/api/proxy-pools/")
        .is_some_and(|seg| !seg.is_empty() && !seg.contains('/') && seg != "." && seg != "..")
}

/// /api/key-templates/<satu segmen> (batch #15).
fn is_template_name_path(lower: &str) -> bool {
    lower
        .strip_prefix("/api/key-templates/")
        .is_some_and(|seg| !seg.is_empty() && !seg.contains('/') && seg != "." && seg != "..")
}

/// /api/combos/<satu segmen> (mutasi batch #1 + fallback GET by
/// id/subroute statis ke Node). Segmen "." / ".." bukan id.
fn is_combo_id_path(lower: &str) -> bool {
    lower
        .strip_prefix("/api/combos/")
        .is_some_and(|seg| !seg.is_empty() && !seg.contains('/') && seg != "." && seg != "..")
}

fn is_proxy_path(decoded: &str) -> bool {
    if decoded.split('/').any(|seg| seg == ".." || seg == ".") {
        return false;
    }
    // Backslash di segmen id: parser WHATWG upstream
    // menormalisasi '\' jadi '/', jadi /api/keys/..\settings
    // bisa berubah path di Node — tolak, jangan proxy.
    if (is_combo_id_path(&decoded.to_lowercase())
        || is_key_id_path(&decoded.to_lowercase())
        || is_provider_id_path(&decoded.to_lowercase()))
        && !decoded.contains('\\')
    {
        return true;
    }
    (decoded == "/v1" || decoded.starts_with("/v1/") || is_api_batch_path(decoded))
        && !decoded.contains('\\')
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

/// Upstream Node loopback http polos? Token invalidasi hanya
/// boleh dikirim ke loopback; upstream lain = mutasi fallback
/// Node sebelum tulis (spec kanal invalidasi).
fn upstream_is_loopback_http(upstream: &str) -> bool {
    // Backslash/whitespace: parser WHATWG reqwest memperlakukan
    // '\\' sebagai '/', jadi authority versi kita bisa beda dari
    // host tujuan sebenarnya (token bocor). Tolak mentah-mentah.
    if upstream.contains(['?', '#', '\\']) || upstream.bytes().any(|b| b <= b' ') {
        return false;
    }
    let Some(rest) = upstream.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    let hostport = authority.rsplit('@').next().unwrap_or("");
    let (host, port) = if let Some(rest) = hostport.strip_prefix('[') {
        match rest.split_once(']') {
            Some((h, "")) => (h, None),
            Some((h, tail)) => match tail.strip_prefix(':') {
                Some(port) => (h, Some(port)),
                None => return false,
            },
            _ => return false,
        }
    } else {
        match hostport.split_once(':') {
            Some((h, port)) => (h, Some(port)),
            None => (hostport, None),
        }
    };
    if port.is_some_and(|port| port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit())) {
        return false;
    }
    matches!(
        host.to_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

async fn proxy(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let (parts, body) = req.into_parts();
    let decoded = percent_decode(parts.uri.path());
    // Id ter-encode (%2F) satu segmen mentah: teruskan apa
    // adanya, Node yang men-decode param. Traversal hasil
    // decode (segmen .. / backslash) tetap ditolak: parser
    // WHATWG upstream bisa mengubah path tujuan.
    let raw_lower = parts.uri.path().to_lowercase();
    let encoded_id_path = (is_combo_id_path(&raw_lower)
        || is_key_id_path(&raw_lower)
        || is_provider_id_path(&raw_lower))
        && !decoded.contains('\\')
        && !decoded.split('/').any(|seg| seg == ".." || seg == ".");
    if !is_proxy_path(&decoded) && !encoded_id_path {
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
        // x-9r-cli-token adalah kredensial klien yang diverifikasi
        // Node (bukan stempel kepercayaan), dan x-yur-public hanya
        // bisa memperketat guard Node: keduanya diteruskan supaya
        // fallback tidak kehilangan auth/mode publik. Stempel
        // kepercayaan lain (x-9r-real-ip, peer-token, via-proxy)
        // tetap dibuang dan distempel ulang di bawah.
        if HOP_HEADERS.contains(&n)
            || (n.starts_with("x-9r-") && n != "x-9r-cli-token")
            || n.starts_with("x-forwarded-")
            || ["x-real-ip", "cf-connecting-ip", "forwarded"].contains(&n)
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

/// Seperti `percent_decode`, tetapi `None` bila ada escape `%` rusak atau
/// hasil byte bukan UTF-8 valid. Dipakai bila semantik Next
/// (`decodeURIComponent` melempar `DecodeError` -> /400) tidak
/// dicerminkan dan harus fallback ke Node.
fn percent_decode_strict(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 >= b.len() {
                return None;
            }
            let hex = |c: u8| (c as char).to_digit(16);
            let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) else {
                return None;
            };
            out.push((h * 16 + l) as u8);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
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

/// File catalog-sync models.dev mungkin ada? Caps GET
/// /api/models Node dinamis bila file ini ada (spec
/// batch #22), jadi Rust fallback. DATA_DIR tak
/// writable membuat Node jatuh ke direktori home
/// bawaan (dataDir.js), jadi kedua lokasi dicek;
/// data_dir tidak diketahui = anggap ada (fallback).
fn catalog_sync_file_maybe_exists(data_dir: Option<&std::path::Path>) -> bool {
    let Some(dir) = data_dir else {
        return true;
    };
    if dir.join("model-catalog.json").exists() {
        return true;
    }
    #[cfg(windows)]
    let home_default = std::env::var("APPDATA")
        .ok()
        .map(|d| std::path::PathBuf::from(d).join("yurrouter"));
    #[cfg(not(windows))]
    let home_default = std::env::var("HOME")
        .ok()
        .map(|d| std::path::PathBuf::from(d).join(".yurrouter"));
    home_default.is_some_and(|d| d != dir && d.join("model-catalog.json").exists())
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

/// Path berauth batch #2 + #3 (guard sama).
const API_BATCH2_PATHS: &[&str] = &[
    "/api/settings",
    "/api/combos",
    "/api/provider-nodes",
    "/api/proxy-pools",
    "/api/providers",
    "/api/providers/client",
    "/api/providers/model-sync",
    "/api/providers/web-login",
    "/api/metrics",
    "/api/keys",
    "/api/models",
    "/api/models/alias",
    "/api/models/disabled",
    "/api/usage/logs",
    "/api/usage/request-logs",
    "/api/usage/providers",
    "/api/usage/chart",
    "/api/usage/request-details",
    "/api/usage/export",
    "/api/yur/fx-rate",
    "/api/yur/savings",
    "/api/yur/traffic",
    "/api/usage/stats",
    "/api/usage/history",
    "/api/usage/keys",
    "/api/models/custom",
    "/api/models/availability",
    "/api/models/test",
    "/api/key-templates",
    "/api/pricing",
    "/api/cli-tools/cowork-settings",
    "/api/cli-tools/codewhale-settings",
    "/api/cli-tools/forge-settings",
    "/api/cli-tools/jcode-settings",
    "/api/cli-tools/hermes-profiles",
    "/api/cli-tools/codex-profiles",
    "/api/cli-tools/all-statuses",
    "/api/cli-tools/claude-settings",
    "/api/cli-tools/kilo-settings",
    "/api/cli-tools/cline-settings",
    "/api/cli-tools/droid-settings",
    "/api/cli-tools/opencode-settings",
    "/api/cli-tools/copilot-settings",
    "/api/cli-tools/omp-settings",
    "/api/cli-tools/smelt-settings",
    "/api/cli-tools/crush-settings",
    "/api/cli-tools/pi-settings",
    "/api/cli-tools/devin-settings",
    "/api/cli-tools/openclaw-settings",
    "/api/cli-tools/codex-settings",
    "/api/cli-tools/deepseek-tui-settings",
    "/api/cli-tools/grok-build-settings",
    "/api/cli-tools/hermes-settings",
    "/api/yur/health",
    "/api/yur/free-rankings",
    "/api/yur/notifications",
    "/api/yur/onboarding",
    "/api/yur/webhooks/test",
    "/api/yur/security/rate-limit",
    "/api/yur/security",
    "/api/free-pool/catalog",
    "/api/free-pool/sync",
    "/api/free-pool/quota",
    "/api/yur/rtk/filters",
    "/api/yur/routing/config",
    "/api/yur/evals",
    "/api/yur/routing/decisions",
    "/api/yur/chat",
    "/api/yur/route-explain",
    "/api/yur/routing/autotune",
    "/api/yur/routing/autopromote",
    "/api/yur/routing/labels",
    "/api/yur/routing/jobs",
    "/api/cli-tools/antigravity-mitm/alias",
    "/api/auth/mfa/status",
    "/api/pxpipe/stats",
    "/api/pxpipe/logs",
    "/api/headroom/extras",
    "/api/translator/load",
    "/api/tags",
    "/api/providers/search-by-model",
    "/api/combos/presets",
    "/api/combos/health",
];

/// isLoopbackHostname dashboardGuard (Host/Origin/socket).
fn is_loopback_hostname(h: &str) -> bool {
    let mut name = h.trim().to_lowercase();
    if name.starts_with('[') {
        match name.find(']') {
            Some(end) => name = name[1..end].to_string(),
            None => return false,
        }
    } else if name.matches(':').count() == 1 {
        name = name.split(':').next().unwrap_or("").to_string();
    }
    if let Some(rest) = name.strip_prefix("::ffff:") {
        name = rest.to_string();
    }
    matches!(name.as_str(), "localhost" | "127.0.0.1" | "::1")
}

/// Hostname dari Origin (new URL(origin).hostname JS); None =
/// Origin tidak valid (JS isLocalRequest menolak).
fn origin_hostname(origin: &str) -> Option<String> {
    let (_, rest) = origin.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?;
    if host.is_empty() {
        return None;
    }
    Some(host.to_string())
}

const FORWARDING_HEADERS: &[&str] = &[
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
    "cf-connecting-ip",
    "forwarded",
    "x-yur-public",
    "x-9r-via-proxy",
    "x-9r-real-ip",
    "x-9r-peer-token",
];

/// isLocalRequest versi sidecar: peer socket loopback saja tidak
/// cukup (tunnel/proxy juga loopback) — header forwarding, Host
/// publik, atau Origin asing membatalkannya.
fn is_local_request(peer: SocketAddr, headers: &HeaderMap) -> bool {
    if !peer.ip().is_loopback() {
        return false;
    }
    if FORWARDING_HEADERS.iter().any(|h| headers.contains_key(*h)) {
        return false;
    }
    if let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) {
        if !host.is_empty() && !is_loopback_hostname(host) {
            return false;
        }
    }
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        match origin_hostname(origin) {
            Some(h) if is_loopback_hostname(&h) => {}
            _ => return false,
        }
    }
    true
}

/// Token CLI yang diharapkan (machineId.js): file hanya dibaca;
/// hilang/kosong -> None = fallback Node (JS yang membuat file).
fn expected_cli_token(data_dir: Option<&std::path::Path>) -> Option<String> {
    let dir = data_dir?;
    let raw = std::fs::read_to_string(dir.join("machine-id")).ok()?;
    let raw = raw.trim();
    let secret = std::fs::read_to_string(dir.join("auth").join("cli-secret")).ok()?;
    let secret = secret.trim();
    if raw.is_empty() || secret.is_empty() {
        return None;
    }
    let hash = yur_db::hash_api_key(&format!("{raw}9r-cli-auth{secret}"));
    Some(hash[..16].to_string())
}

/// Strip byte NUL dari parameter string sebelum diikat ke
/// SQLite, meniru `withNullByteSafeParams`/`stripNullBytes`
/// di src/lib/db/driver.js (nilai non-string bukan urusan
/// helper ini). Dipakai batch #32 untuk `mode` dan
/// `sessionId`.
pub(crate) fn strip_nul(s: &str) -> String {
    if s.contains('\0') {
        s.replace('\0', "")
    } else {
        s.to_string()
    }
}

pub(crate) fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    for pair in query?.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let decode = |s: &str| percent_decode(&s.replace('+', " "));
        if decode(k) == key {
            return Some(decode(v));
        }
    }
    None
}

/// apakah query memuat parameter `key` (kunci di-percent-decode
/// seperti query_param; nilai apa pun termasuk kosong/diulang).
/// Dipakai usage stats/history: kehadiran keyId memaksa fallback
/// utuh ke Node supaya Rust tidak pernah membalas stats global.
pub(crate) fn query_has_param(query: Option<&str>, key: &str) -> bool {
    let Some(query) = query else {
        return false;
    };
    for pair in query.split('&') {
        let (k, _) = pair.split_once('=').unwrap_or((pair, ""));
        let decode = |s: &str| percent_decode(&s.replace('+', " "));
        if decode(k) == key {
            return true;
        }
    }
    false
}

enum Guard {
    Allow,
    Deny,
    Fallback,
}

/// Detail guard untuk gate LOCAL_ONLY dashboardGuard
/// (batch #25 headroom extras, batch #45 cowork-settings):
/// CLI sah lolos di mana pun; auth sesi/requireLogin hanya
/// lolos lokal murni.
enum GuardDetail {
    AllowCli,
    AllowAuth,
    Deny,
    Fallback,
}

/// Guard auth dashboardGuard (batch #2, dipakai juga mutasi
/// combos): CLI token / sesi penuh TOTP / requireLogin=false
/// lokal murni. Tidak pasti -> Fallback (Node memutuskan).
fn guard_allows(
    db: &yur_db::YurDb,
    merged: &serde_json::Value,
    cli_token: Option<&str>,
    cookie: Option<&str>,
    local: bool,
    data_dir: Option<&std::path::Path>,
) -> Guard {
    match guard_detail(db, merged, cli_token, cookie, local, data_dir) {
        GuardDetail::AllowCli | GuardDetail::AllowAuth => Guard::Allow,
        GuardDetail::Deny => Guard::Deny,
        GuardDetail::Fallback => Guard::Fallback,
    }
}

fn guard_detail(
    db: &yur_db::YurDb,
    merged: &serde_json::Value,
    cli_token: Option<&str>,
    cookie: Option<&str>,
    local: bool,
    data_dir: Option<&std::path::Path>,
) -> GuardDetail {
    let mut allowed = false;
    let mut cli_valid = false;
    if let Some(token) = cli_token {
        match expected_cli_token(data_dir) {
            None => return GuardDetail::Fallback,
            Some(expected) => {
                cli_valid = yur_db::constant_time_eq(token.as_bytes(), expected.as_bytes());
                allowed = cli_valid;
            }
        }
    }
    if !allowed {
        if let Some(token) = api::auth_token_cookie(cookie) {
            let Some(secret) = jwt_secret(data_dir) else {
                return GuardDetail::Fallback;
            };
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            match db.session_claims(&token, &secret, now) {
                Ok(Some(claims)) => {
                    if claims.get("totpVerified").and_then(|v| v.as_bool()) == Some(true) {
                        allowed = true;
                    } else {
                        match db.mfa_enabled() {
                            Ok(mfa) => allowed = !mfa,
                            Err(_) => return GuardDetail::Fallback,
                        }
                    }
                }
                Ok(None) => {}
                Err(_) => return GuardDetail::Fallback,
            }
        }
    }
    if !allowed && merged.get("requireLogin") == Some(&serde_json::Value::Bool(false)) && local {
        allowed = true;
    }
    if !allowed {
        return GuardDetail::Deny;
    }
    if cli_valid {
        GuardDetail::AllowCli
    } else {
        GuardDetail::AllowAuth
    }
}

/// Gate route `authorizeTrafficInspector` (batch #49 onboarding):
/// cookie auth_token valid + sesi penuh (TOTP/MFA). Berbeda dari
/// guard middleware: CLI token dan requireLogin=false lokal TIDAK
/// melewati gate ini.
enum RouteSession {
    Full,
    Unauthorized,
    MfaRequired,
    Fallback,
}

fn route_session_full(
    db: &yur_db::YurDb,
    cookie: Option<&str>,
    data_dir: Option<&std::path::Path>,
) -> RouteSession {
    let Some(token) = api::auth_token_cookie(cookie) else {
        return RouteSession::Unauthorized;
    };
    let Some(secret) = jwt_secret(data_dir) else {
        return RouteSession::Fallback;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    match db.session_claims(&token, &secret, now) {
        Ok(Some(claims)) => {
            if claims.get("totpVerified").and_then(|v| v.as_bool()) == Some(true) {
                RouteSession::Full
            } else {
                match db.mfa_enabled() {
                    Ok(false) => RouteSession::Full,
                    Ok(true) => RouteSession::MfaRequired,
                    Err(_) => RouteSession::Fallback,
                }
            }
        }
        Ok(None) => RouteSession::Unauthorized,
        Err(_) => RouteSession::Fallback,
    }
}

/// Koneksi read-only (Batch #32 perf) dipakai ulang per thread
/// supaya tiap request tidak membuka SQLite + menjalankan PRAGMA +
/// memuat ulang skema. Aman untuk WAL: tiap query tetap transaksi
/// baca baru sehingga melihat commit terbaru dari Node. Kunci cache
/// menyertakan (path, dev, ino) supaya file DB yang diganti/di-restore
/// tidak memakai koneksi lama. Hanya Unix: identitas file stabil di
/// Windows (`volume_serial_number`/`file_index`) masih nightly-only,
/// jadi non-Unix tetap membuka koneksi per request seperti perilaku lama.
#[cfg(unix)]
struct CachedReadDb {
    key: (std::path::PathBuf, u64, u64),
    db: std::rc::Rc<yur_db::YurDb>,
}

#[cfg(unix)]
thread_local! {
    static READONLY_DB_CACHE: std::cell::RefCell<Vec<CachedReadDb>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(unix)]
fn db_identity(path: &std::path::Path) -> Option<(std::path::PathBuf, u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(path).ok()?;
    Some((path.to_path_buf(), meta.dev(), meta.ino()))
}

#[cfg(unix)]
fn cached_readonly_db(path: &std::path::Path) -> Option<std::rc::Rc<yur_db::YurDb>> {
    let key = db_identity(path)?;
    let cached = READONLY_DB_CACHE.with(|cell| {
        cell.borrow()
            .iter()
            .find(|c| c.key == key)
            .map(|c| std::rc::Rc::clone(&c.db))
    });
    if let Some(db) = cached {
        return Some(db);
    }
    let db = std::rc::Rc::new(yur_db::YurDb::open_readonly(path).ok()?);
    READONLY_DB_CACHE.with(|cell| {
        let mut cache = cell.borrow_mut();
        if cache.len() >= 4 {
            cache.remove(0);
        }
        cache.push(CachedReadDb {
            key,
            db: std::rc::Rc::clone(&db),
        });
    });
    Some(db)
}

#[cfg(not(unix))]
fn cached_readonly_db(path: &std::path::Path) -> Option<std::rc::Rc<yur_db::YurDb>> {
    yur_db::YurDb::open_readonly(path)
        .ok()
        .map(std::rc::Rc::new)
}

/// Baca settings mentah untuk handler Rust. None = JSON mungkin
/// sah di JS tetapi tidak bisa dicerminkan serde (surrogate
/// tunggal, nesting dalam, overflow exponent) -> fallback Node.
fn settings_raw_for_route(db: &yur_db::YurDb) -> Option<serde_json::Value> {
    let text = db.settings_raw_text().ok()?;
    pricing::settings_json_for_route(text.as_deref())
}

/// Cermin `settings_json` (objek saja) dengan fallback yang sama.
fn settings_obj_for_route(db: &yur_db::YurDb) -> Option<serde_json::Value> {
    let raw = settings_raw_for_route(db)?;
    Some(if raw.is_object() {
        raw
    } else {
        serde_json::json!({})
    })
}

enum Batch2 {
    Allow(serde_json::Value, bool), // (body, cache-control no-store)
    Reply(StatusCode, serde_json::Value),
    /// Respons mentah (body + header tambahan; dipakai export
    /// CSV/JSON batch #54). Vary: Origin selalu ditambahkan.
    Raw(StatusCode, String, Vec<(&'static str, String)>),
    Deny(StatusCode, &'static str),
    DenyString(StatusCode, String),
    Fallback,
}

/// Batch API #2: guard dashboardGuard + handler GET read-only.
/// Apa pun yang tidak pasti -> Fallback (proxy Node).
async fn api_batch2(state: AppState, peer: SocketAddr, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let query = req.uri().query().map(str::to_string);
    let headers = req.headers().clone();
    // Mode publik: jalur publik tidak pernah melihat dashboard API.
    if state.public_mode && headers.get("x-yur-public").and_then(|v| v.to_str().ok()) == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let local = is_local_request(peer, &headers);
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cli_token = headers
        .get("x-9r-cli-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let master_source = yur_db::conn_crypto::MasterSecretSource {
        env_secret: state.master_secret_env.clone(),
        data_dir: state.data_dir.clone(),
    };
    let outcome_path = path.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Batch2 {
        let Some(db) = cached_readonly_db(&db_path) else {
            return Batch2::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return Batch2::Fallback;
        };
        if !raw.is_object() {
            return Batch2::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        if path == "/api/headroom/extras"
            || path == "/api/cli-tools/cowork-settings"
            || path == "/api/cli-tools/antigravity-mitm/alias"
        {
            // Gate LOCAL_ONLY dashboardGuard (batch #25
            // headroom extras, batch #45 cowork-settings)
            // mendahului auth umum: CLI sah, atau lokal
            // murni + terautentikasi; selain itu 403.
            match guard_detail(&db, &merged, cli_token.as_deref(), cookie.as_deref(), local, data_dir.as_deref()) {
                GuardDetail::AllowCli => {}
                GuardDetail::AllowAuth if local => {}
                GuardDetail::AllowAuth | GuardDetail::Deny => {
                    return Batch2::Deny(
                        StatusCode::FORBIDDEN,
                        "Local only: CLI token required",
                    )
                }
                GuardDetail::Fallback => return Batch2::Fallback,
            }
        } else {
            match guard_allows(&db, &merged, cli_token.as_deref(), cookie.as_deref(), local, data_dir.as_deref()) {
                Guard::Allow => {}
                Guard::Deny => return Batch2::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
                Guard::Fallback => return Batch2::Fallback,
            }
        }
        // --- handler GET
        let env = |k: &str| std::env::var(k).ok();
        match path.as_str() {
            "/api/yur/onboarding" => {
                // Batch #49 read-only: guard route authorizeTrafficInspector
                // -> flag sidebarPresets 503 -> hitungan DB read-only.
                match route_session_full(&db, cookie.as_deref(), data_dir.as_deref()) {
                    RouteSession::Full => {}
                    RouteSession::Unauthorized => {
                        return Batch2::Deny(StatusCode::UNAUTHORIZED, onboarding::AUTH_REQUIRED)
                    }
                    RouteSession::MfaRequired => {
                        return Batch2::Deny(StatusCode::FORBIDDEN, onboarding::MFA_REQUIRED)
                    }
                    RouteSession::Fallback => return Batch2::Fallback,
                }
                if !onboarding::settings_supported(&merged) {
                    return Batch2::Fallback;
                }
                if !api::flag_enabled(onboarding::SIDEBAR_PRESETS_FLAG, &merged, &env) {
                    return Batch2::Deny(StatusCode::SERVICE_UNAVAILABLE, onboarding::FLAG_OFF);
                }
                let initial_password = match std::env::var_os("INITIAL_PASSWORD") {
                    None => None,
                    Some(v) => match v.into_string() {
                        Ok(s) => Some(s),
                        // Non-UTF8: Node membaca env sebagai string;
                        // biar Node yang memutuskan.
                        Err(_) => return Batch2::Fallback,
                    },
                };
                // getApiKeys/getCombos/getProviderConnections JS
                // masing-masing .catch(() => []): error -> array
                // kosong; bentuk ambigu (BLOB/integer raksasa) ->
                // fallback Node.
                let keys = match db.list_api_key_rows() {
                    Ok(Some(rows)) => rows,
                    Ok(None) => return Batch2::Fallback,
                    Err(_) => Vec::new(),
                };
                let combos: Vec<serde_json::Value> = db.list_combos().unwrap_or_default();
                let conns = match db.list_provider_connections() {
                    Ok(Some(rows)) => rows,
                    Ok(None) => return Batch2::Fallback,
                    Err(_) => Vec::new(),
                };
                Batch2::Allow(
                    onboarding::response(
                        &merged,
                        &conns,
                        &keys,
                        &combos,
                        initial_password.as_deref(),
                    ),
                    false,
                )
            }
            "/api/usage/export" => {
                // Batch #54 read-only: gate sesi penuh MFA-aware
                // authorizeTrafficInspector, lalu export CSV/JSON
                // streaming per 500 baris (maks 10.000 baris).
                match route_session_full(&db, cookie.as_deref(), data_dir.as_deref()) {
                    RouteSession::Full => {}
                    RouteSession::Unauthorized => {
                        return Batch2::Deny(StatusCode::UNAUTHORIZED, onboarding::AUTH_REQUIRED)
                    }
                    RouteSession::MfaRequired => {
                        return Batch2::Deny(StatusCode::FORBIDDEN, onboarding::MFA_REQUIRED)
                    }
                    RouteSession::Fallback => return Batch2::Fallback,
                }
                let raw = batch54::RawExportQuery::from_query(query.as_deref());
                let params = match batch54::parse_export_params(&raw) {
                    batch54::ExportRequest::Run(params) => *params,
                    batch54::ExportRequest::BadRequest(msg) => {
                        return Batch2::Reply(
                            StatusCode::BAD_REQUEST,
                            serde_json::json!({ "error": msg }),
                        )
                    }
                    batch54::ExportRequest::Fallback => return Batch2::Fallback,
                };
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match batch54::run_export(&db, &params, now_ms) {
                    Some(resp) => Batch2::Raw(
                        StatusCode::OK,
                        resp.body,
                        vec![
                            ("content-type", resp.content_type.to_string()),
                            ("content-disposition", resp.content_disposition),
                            ("cache-control", "no-store".to_string()),
                            ("x-export-limit", resp.export_limit.to_string()),
                        ],
                    ),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/traffic" => {
                // Batch #55 read-only: gate sesi penuh MFA-aware
                // authorizeTrafficInspector, lalu list usageHistory +
                // yurRoutingLog (100 keputusan, filter JS).
                match route_session_full(&db, cookie.as_deref(), data_dir.as_deref()) {
                    RouteSession::Full => {}
                    RouteSession::Unauthorized => {
                        return Batch2::Deny(StatusCode::UNAUTHORIZED, onboarding::AUTH_REQUIRED)
                    }
                    RouteSession::MfaRequired => {
                        return Batch2::Deny(StatusCode::FORBIDDEN, onboarding::MFA_REQUIRED)
                    }
                    RouteSession::Fallback => return Batch2::Fallback,
                }
                let raw = batch55::RawTrafficQuery::from_query(query.as_deref());
                match batch55::list_traffic(&db, &raw) {
                    batch55::ListOutcome::Ok(v) => Batch2::Allow(v, false),
                    batch55::ListOutcome::BadRequest(msg) => {
                        Batch2::Reply(StatusCode::BAD_REQUEST, serde_json::json!({ "error": msg }))
                    }
                    batch55::ListOutcome::ServerError => Batch2::Reply(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        serde_json::json!({ "error": batch55::LIST_ERROR }),
                    ),
                    batch55::ListOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/metrics" => {
                // Batch #56 read-only: flag "prometheus" mati ->
                // 503 "metrics disabled\n" persis route.js. Flag
                // menyala = renderMetrics() live -> fallback Node.
                if batch56::metrics_disabled(&merged, &env) {
                    Batch2::Raw(
                        StatusCode::SERVICE_UNAVAILABLE,
                        batch56::METRICS_DISABLED_BODY.to_string(),
                        vec![
                            (
                                "content-type",
                                batch56::METRICS_DISABLED_CONTENT_TYPE.to_string(),
                            ),
                            ("cache-control", "no-store".to_string()),
                        ],
                    )
                } else {
                    Batch2::Fallback
                }
            }
            "/api/providers/web-login" => {
                // Batch #54 read-only: tanpa ?provider (atau kosong) ->
                // daftar provider + profil browser. ?provider=... (status
                // sesi, bisa menyimpan koneksi) tetap Node.
                let provider = query_param(query.as_deref(), "provider");
                if provider.as_deref().is_some_and(|p| !p.is_empty()) {
                    return Batch2::Fallback;
                }
                match batch54::web_login_list_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/fx-rate" => {
                // Batch #54 read-only: jalur pasti-tanpa-jaringan saja
                // (override manual atau cache segar). Fetch live/tulis
                // cache tetap Node.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let (Ok(ov), Ok(cache)) = (
                    db.kv_get_json("yur", "fxRateOverride"),
                    db.kv_get_json("yur", "fxRateUsdIdr"),
                ) else {
                    return Batch2::Fallback;
                };
                let Some(rate) = api::fx_rate(ov.as_ref(), cache.as_ref(), now_ms) else {
                    return Batch2::Fallback;
                };
                match batch54::finalize_fx(rate) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/savings" => {
                // Batch #57 read-only: GET /api/yur/savings. Hanya
                // jalur fx manual atau cache segar <6 jam; fetch
                // live/stale/unknown tetap Node lewat fallback.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let period = query_param(query.as_deref(), "period")
                    .filter(|p| !p.is_empty())
                    .unwrap_or_else(|| "30d".to_string());
                let period_range = match batch57::period_range(&period, now_ms) {
                    Ok(r) => r,
                    // periodRange melempar RangeError "Invalid time value";
                    // route catch -> 500 {"error":"Invalid time value"}.
                    Err(()) => {
                        return Batch2::Reply(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            serde_json::json!({ "error": "Invalid time value" }),
                        )
                    }
                };
                let parse_kv = |key: &str| -> Option<Option<serde_json::Value>> {
                    match db.kv_get_scalar("yur", key) {
                        Ok(None) => Some(None),
                        Ok(Some(s)) => mitm_mfa_freepool::parse_kv_value(&s).map(Some),
                        Err(_) => None,
                    }
                };
                let Some(override_v) = parse_kv("fxRateOverride") else {
                    return Batch2::Fallback;
                };
                let Some(cache_v) = parse_kv("fxRateUsdIdr") else {
                    return Batch2::Fallback;
                };
                let Some(fx) = api::fx_rate(override_v.as_ref(), cache_v.as_ref(), now_ms) else {
                    return Batch2::Fallback;
                };
                let default_model_scalar = match db.kv_get_scalar("yur", batch57::DEFAULT_MODEL_KEY) {
                    Ok(v) => v,
                    Err(_) => return Batch2::Fallback,
                };
                let compare_budget_scalar =
                    match db.kv_get_scalar("yur", batch57::COMPARE_BUDGET_KEY) {
                        Ok(v) => v,
                        Err(_) => return Batch2::Fallback,
                    };
                let Some(settings) = batch57::savings_settings(
                    default_model_scalar.as_ref(),
                    compare_budget_scalar.as_ref(),
                ) else {
                    return Batch2::Fallback;
                };
                let pricing_rows = match db.kv_scope_rows_js_order(pricing::PRICING_SCOPE) {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let Some(merged_pricing) = pricing_mut::merged_response(&pricing_rows) else {
                    return Batch2::Fallback;
                };
                let ledger_rows =
                    match db.list_cost_ledger_savings(&period_range.start_iso, &period_range.end_iso) {
                        Ok(Some(rows)) => rows,
                        _ => return Batch2::Fallback,
                    };
                match batch57::savings_response(&batch57::SavingsInput {
                    period: &period,
                    now_ms,
                    rows: &ledger_rows,
                    merged_pricing: &merged_pricing,
                    pricing_rows: &pricing_rows,
                    settings: &settings,
                    fx: &fx,
                }) {
                    batch57::SavingsOutcome::Body(v) => Batch2::Allow(v, false),
                    batch57::SavingsOutcome::InvalidTimeValue => Batch2::Reply(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        serde_json::json!({ "error": "Invalid time value" }),
                    ),
                    batch57::SavingsOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/providers/model-sync" => {
                // Batch #53 read-only: providerId wajib; settings dari
                // providerModelSync[providerId] || {}.
                let provider_id = query_param(query.as_deref(), "providerId").unwrap_or_default();
                if provider_id.is_empty() {
                    return Batch2::Reply(
                        StatusCode::BAD_REQUEST,
                        serde_json::json!({"error": "providerId is required"}),
                    );
                }
                match security_ops::model_sync_response(&provider_id, &merged) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/webhooks/test" => {
                // Batch #53 read-only: gate authorizeTrafficInspector
                // (sesi penuh MFA-aware) lalu config webhook tanpa secret.
                match route_session_full(&db, cookie.as_deref(), data_dir.as_deref()) {
                    RouteSession::Full => {}
                    RouteSession::Unauthorized => {
                        return Batch2::Deny(StatusCode::UNAUTHORIZED, onboarding::AUTH_REQUIRED)
                    }
                    RouteSession::MfaRequired => {
                        return Batch2::Deny(StatusCode::FORBIDDEN, onboarding::MFA_REQUIRED)
                    }
                    RouteSession::Fallback => return Batch2::Fallback,
                }
                match security_ops::webhook_test_response(&merged) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/security/rate-limit" => {
                // Batch #53 read-only: kv rateLimit:defaults + keys
                // (tanpa key/keyHash) + 20 hit terbaru.
                let defaults = match db.kv_get_scalar("yur", "rateLimit:defaults") {
                    Ok(stored) => match security_ops::rate_limit_defaults(stored.as_ref()) {
                        Some(v) => v,
                        None => return Batch2::Fallback,
                    },
                    Err(_) => return Batch2::Fallback,
                };
                let keys = match db.list_api_key_rows() {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let hits = match db.list_rate_limit_hits(20) {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                match security_ops::rate_limit_response(defaults, &keys, &hits) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/security" => {
                // Batch #53 read-only: status enkripsi koneksi, password
                // default, master secret (status saja), rate limit + 10
                // hit terbaru, status Tailscale.
                // Env master secret non-UTF8: Node tetap mendapat string
                // (pengganti) yang truthy, Rust tidak bisa mencerminkan
                // persis -> biar Node yang menjawab.
                if std::env::var_os("YUR_MASTER_SECRET")
                    .is_some_and(|v| v.to_str().is_none())
                {
                    return Batch2::Fallback;
                }
                let defaults = match db.kv_get_scalar("yur", "rateLimit:defaults") {
                    Ok(stored) => match security_ops::rate_limit_defaults(stored.as_ref()) {
                        Some(v) => v,
                        None => return Batch2::Fallback,
                    },
                    Err(_) => return Batch2::Fallback,
                };
                let hits = match db.list_rate_limit_hits(10) {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let rows = match db.list_connection_encryption_rows() {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let encryption = match security_ops::encryption_status(&rows, &master_source) {
                    Some(v) => v,
                    None => return Batch2::Fallback,
                };
                let master_secret = match security_ops::master_secret_status(
                    master_source.env_secret.as_deref(),
                    data_dir.as_deref(),
                ) {
                    Some(v) => v,
                    None => return Batch2::Fallback,
                };
                match security_ops::security_response(
                    encryption,
                    security_ops::default_password_in_use(&merged),
                    master_secret,
                    defaults,
                    &hits,
                ) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/antigravity-mitm/alias" => {
                // Batch #52 read-only (LOCAL_ONLY): ?tool= truthy ->
                // mitmKv.get(tool) || {}, tanpa tool -> getAll urut
                // kvStore JS. PUT tetap Node.
                match query_param(query.as_deref(), "tool").filter(|s| !s.is_empty()) {
                    Some(tool) => {
                        let key = strip_nul(&tool);
                        match db.kv_get_scalar("mitmAlias", &key) {
                            Ok(stored) => match
                                mitm_mfa_freepool::mitm_alias_tool_response(stored.as_ref())
                            {
                                Some(v) => Batch2::Allow(v, false),
                                None => Batch2::Fallback,
                            },
                            Err(_) => Batch2::Fallback,
                        }
                    }
                    None => match db.kv_scope_rows_js_order("mitmAlias") {
                        Ok(Some(rows)) => match
                            mitm_mfa_freepool::mitm_alias_all_response(&rows)
                        {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        _ => Batch2::Fallback,
                    },
                }
            }
            "/api/auth/mfa/status" => {
                // Batch #52 read-only: kv dashboardMfa/state -> tiga
                // field status (enabled/backupCodesRemaining/enabledAt),
                // Cache-Control: no-store, tanpa secret.
                match db.kv_get_scalar("dashboardMfa", "state") {
                    Ok(stored) => match
                        mitm_mfa_freepool::mfa_status_response(stored.as_ref())
                    {
                        Some(v) => Batch2::Allow(v, true),
                        None => Batch2::Fallback,
                    },
                    Err(_) => Batch2::Fallback,
                }
            }
            "/api/free-pool/quota" => {
                // Batch #52 read-only: freeCatalog + freeQuota +
                // koneksi aktif per provider, roll window kuota,
                // exhausted per (provider, model).
                let catalog = match db.list_free_catalog_entries(None, None) {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let quota = match db.list_free_quota_rows() {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let connections = match db.list_active_provider_connections() {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match mitm_mfa_freepool::quota_response(
                    &catalog,
                    &quota,
                    &connections,
                    now_ms,
                ) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/free-pool/catalog" => {
                // Batch #50 read-only: mode summary menghitung rollup per
                // provider; mode biasa memfilter provider/status (nilai
                // kosong tidak memfilter, sama seperti route.js).
                let summary = query_param(query.as_deref(), "summary").as_deref() == Some("1");
                if summary {
                    match db.list_free_catalog_summary_rows() {
                        Ok(Some(rows)) => match free_pool::summary_response(&rows) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        _ => Batch2::Fallback,
                    }
                } else {
                    let provider = query_param(query.as_deref(), "provider")
                        .filter(|s| !s.is_empty())
                        .map(|s| strip_nul(&s));
                    let status = query_param(query.as_deref(), "status")
                        .filter(|s| !s.is_empty())
                        .map(|s| strip_nul(&s));
                    match db.list_free_catalog_entries(
                        provider.as_deref(),
                        status.as_deref(),
                    ) {
                        Ok(Some(rows)) => match free_pool::catalog_response(&rows) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        _ => Batch2::Fallback,
                    }
                }
            }
            "/api/free-pool/sync" => {
                // Batch #50 read-only: count + byStatus + feed state kv
                // scope freePool (snapshot/live/seed).
                let statuses = match db.list_free_catalog_statuses() {
                    Ok(Some(s)) => s,
                    _ => return Batch2::Fallback,
                };
                let count = match db.count_free_catalog() {
                    Ok(Some(c)) => c,
                    _ => return Batch2::Fallback,
                };
                let snapshot = match db.kv_get_scalar("freePool", "snapshot") {
                    Ok(v) => v,
                    Err(_) => return Batch2::Fallback,
                };
                let live = match db.kv_get_scalar("freePool", "live") {
                    Ok(v) => v,
                    Err(_) => return Batch2::Fallback,
                };
                let seed = match db.kv_get_scalar("freePool", "seed") {
                    Ok(v) => v,
                    Err(_) => return Batch2::Fallback,
                };
                match free_pool::sync_response(&statuses, count, snapshot, live, seed) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/translator/load" => {
                // Batch #48 read-only: baca <cwd>/logs/translator/
                // <file dari allowlist>; status 400/404/200 persis
                // route.js, selain kasus pasti -> fallback Node.
                match translator_load::route_response(
                    query_param(query.as_deref(), "file").as_deref(),
                ) {
                    Some((status, v)) => Batch2::Reply(
                        StatusCode::from_u16(status)
                            .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
                        v,
                    ),
                    None => Batch2::Fallback,
                }
            }
            "/api/tags" => match combos_search::tags_response() {
                Some(v) => Batch2::Allow(v, false),
                None => Batch2::Fallback,
            },
            "/api/providers/search-by-model" => {
                match combos_search::search_response(query_param(query.as_deref(), "q").as_deref())
                {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/combos/presets" => {
                let source = query_param(query.as_deref(), "source");
                match source.as_deref() {
                    Some(src @ ("cursor" | "claude")) => {
                        // Query sempit: nama combo saja; koneksi
                        // cursor provider+isActive saja (token/data
                        // tidak ditarik).
                        let Ok(Some(names)) = db.combo_names() else {
                            return Batch2::Fallback;
                        };
                        let existing: std::collections::HashSet<String> =
                            names.into_iter().collect();
                        let cursor_active = if src == "cursor" {
                            match db.cursor_connection_active() {
                                Ok(Some(active)) => active,
                                _ => return Batch2::Fallback,
                            }
                        } else {
                            false
                        };
                        match combos_search::presets_response(src, &existing, cursor_active) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Deny(
                        StatusCode::BAD_REQUEST,
                        "source must be 'cursor' or 'claude'",
                    ),
                }
            }
            "/api/settings" => match api::settings_response(&merged, &env) {
                Some(v) => Batch2::Allow(v, true),
                None => Batch2::Fallback,
            },
            "/api/combos" => match db.list_combos() {
                Ok(rows) => Batch2::Allow(
                    serde_json::json!({"combos": rows.iter().map(api::combo_row).collect::<Vec<_>>()}),
                    false,
                ),
                Err(_) => Batch2::Fallback,
            },
            "/api/combos/health" => {
                // Batch #60 read-only: GET /api/combos/health.
                // getHealthMatrix 24h + getUsageStats("today") +
                // getCombos + getApiKeys; wildcard/bentuk tak
                // tercerminkan -> fallback Node utuh.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let since = health::since_bucket_hour(86_400_000, now_ms);
                let health_rows = match db.health_rollup_rows(None, None, since) {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let combo_rows = match db.list_combos_checked() {
                    Ok(Some(rows)) => rows,
                    Ok(None) => return Batch2::Fallback,
                    Err(_) => Vec::new(),
                };
                let key_rows = match db.list_api_key_rows() {
                    Ok(Some(rows)) => rows,
                    Ok(None) => return Batch2::Fallback,
                    Err(_) => Vec::new(),
                };
                let Some(plan) = usage_stats::stats_plan("today", usage::local_zone(), now_ms)
                else {
                    return Batch2::Fallback;
                };
                let Some(live_since) = plan.live_since else {
                    return Batch2::Fallback;
                };
                let usage_rows = match db.usage_stats_live_rows(&live_since) {
                    Ok(Some(rows)) => Some(rows),
                    Ok(None) => return Batch2::Fallback,
                    Err(_) => None,
                };
                let needs_quota_shared = combo_rows.iter().any(|row| {
                    let kind_ok = match row.get("kind") {
                        None | Some(serde_json::Value::Null) => true,
                        Some(serde_json::Value::String(s)) if s.is_empty() => true,
                        Some(serde_json::Value::Bool(false)) => true,
                        Some(serde_json::Value::Number(n)) => n.as_f64() == Some(0.0),
                        Some(serde_json::Value::String(s)) => s == "llm",
                        _ => false,
                    };
                    kind_ok
                        && matches!(row.get("name"), Some(serde_json::Value::String(n))
                            if n.starts_with("quotaShared-") && !n.contains('/'))
                });
                let free_catalog_rows = if needs_quota_shared {
                    match db.list_free_catalog_entries(None, None) {
                        Ok(Some(rows)) => batch60::ValueRows::Rows(rows),
                        Ok(None) => batch60::ValueRows::Fallback,
                        Err(_) => batch60::ValueRows::Empty,
                    }
                } else {
                    batch60::ValueRows::Empty
                };
                let masking_rows = if needs_quota_shared {
                    match db.list_masking_status_rows() {
                        Ok(Some(rows)) => batch60::ValueRows::Rows(rows),
                        Ok(None) => batch60::ValueRows::Fallback,
                        Err(_) => batch60::ValueRows::Empty,
                    }
                } else {
                    batch60::ValueRows::Empty
                };
                let usage_slice = usage_rows.as_deref();
                let input = batch60::ComboHealthInput {
                    health_rows: &health_rows,
                    combo_rows: &combo_rows,
                    key_rows: &key_rows,
                    usage_rows: usage_slice,
                    free_catalog_rows: &free_catalog_rows,
                    masking_rows: &masking_rows,
                };
                match batch60::combos_health_response(&input) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/provider-nodes" => match db.list_provider_nodes() {
                Ok(rows) => Batch2::Allow(
                    serde_json::json!({"nodes": rows.iter().map(api::node_row).collect::<Vec<_>>()}),
                    false,
                ),
                Err(_) => Batch2::Fallback,
            },
            "/api/proxy-pools" => {
                let is_active = match query_param(query.as_deref(), "isActive").as_deref() {
                    Some("true") => Some(true),
                    Some("false") => Some(false),
                    _ => None,
                };
                let include_usage =
                    query_param(query.as_deref(), "includeUsage").as_deref() == Some("true");
                let Ok(rows) = db.list_proxy_pools(is_active) else {
                    return Batch2::Fallback;
                };
                let usage = if include_usage {
                    match db.proxy_pool_usage_counts(&master_source) {
                        Ok(Some(counts)) => Some(counts),
                        _ => return Batch2::Fallback,
                    }
                } else {
                    None
                };
                match api::proxy_pools_response(&rows, usage.as_ref()) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/providers" => {
                let (Ok(Some(rows)), Ok(nodes)) = (
                    db.list_provider_connections(),
                    db.list_provider_nodes(),
                ) else {
                    return Batch2::Fallback;
                };
                // route.js: searchParams.get("catalog") === "1"
                // (nilai pertama menang, percent-decode).
                let with_catalog =
                    query_param(query.as_deref(), "catalog").as_deref() == Some("1");
                match api::providers_response(&rows, &nodes, &master_source, with_catalog) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/providers/client" => {
                // Batch #58 read-only: GET /api/providers/client.
                // Sanitasi SAFE_FIELDS/SAFE_PSD_FIELDS + filter
                // usage-eligible + sort + pagination persis route.js.
                // BLOB/JSON ambigu, decrypt fallback, atau koneksi
                // codex oauth yang memicu backfillCodexEmails ->
                // Batch2::Fallback.
                let Ok(Some(rows)) = db.list_provider_connections() else {
                    return Batch2::Fallback;
                };
                match batch58::client_response(&rows, &master_source, query.as_deref()) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/keys" => {
                // Batch #5 read-only: quotaUsage counter tersimpan
                // saja (tanpa enforcement budget-per-key), fxRate
                // hanya jalur pasti-tanpa-jaringan; selain itu
                // fallback Node yang fetch/tulis cache.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let periods = api::quota_periods(now_ms);
                let (Ok(Some(rows)), Ok(Some(usage)), Ok(ov), Ok(cache)) = (
                    db.list_api_key_rows(),
                    db.quota_usage_rows(&periods.day, &periods.month),
                    db.kv_get_json("yur", "fxRateOverride"),
                    db.kv_get_json("yur", "fxRateUsdIdr"),
                ) else {
                    return Batch2::Fallback;
                };
                let Some(fx) = api::fx_rate(ov.as_ref(), cache.as_ref(), now_ms) else {
                    return Batch2::Fallback;
                };
                match api::keys_response(&rows, &usage, &fx, now_ms) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/models/alias" => match db.kv_scope_rows(models_mut::ALIAS_SCOPE) {
                Ok(rows) => match models_mut::aliases_response(&rows) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                },
                Err(_) => Batch2::Fallback,
            },
            "/api/models/disabled" => {
                // providerAlias absen/kosong sesudah trim =
                // semua; selain itu merge varian case
                // (route JS C3/P3-1), nilai pertama menang.
                let provider = query_param(query.as_deref(), "providerAlias");
                match db.kv_scope_rows(models_mut::DISABLED_SCOPE) {
                    Ok(rows) => {
                        match models_mut::disabled_response(&rows, provider.as_deref()) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    Err(_) => Batch2::Fallback,
                }
            }
            "/api/usage/logs" | "/api/usage/request-logs" => {
                // Batch #8: getRecentLogs(200) read-only; nama
                // akun dari kolom id/name/email saja (secret
                // tidak di-SELECT/didekripsi), tanggal lokal
                // dari TZ Node yang diteruskan launcher.
                let Some(zone) = usage::local_zone() else {
                    return Batch2::Fallback;
                };
                match db.usage_log_rows() {
                    Ok(Some(rows)) if rows.is_empty() => {
                        Batch2::Allow(serde_json::json!([]), false)
                    }
                    Ok(Some(rows)) => match db.connection_names() {
                        Ok(conns) => match usage::logs_response(&rows, &conns, zone) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        Err(_) => Batch2::Fallback,
                    },
                    _ => Batch2::Fallback,
                }
            }
            "/api/usage/providers" => {
                match (db.distinct_usage_providers(), db.provider_node_names()) {
                    (Ok(providers), Ok(nodes)) => {
                        match usage::providers_response(&providers, &nodes) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Fallback,
                }
            }
            "/api/usage/chart" => {
                // Batch #19: guard -> validasi period 400
                // (sebelum zona/DB usage, persis route JS)
                // -> zona lokal -> query persis getChartData.
                let period = query_param(query.as_deref(), "period")
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| "7d".to_string());
                if !matches!(
                    period.as_str(),
                    "today" | "24h" | "7d" | "30d" | "60d" | "all"
                ) {
                    return Batch2::Deny(StatusCode::BAD_REQUEST, "Invalid period");
                }
                let Some(zone) = usage::local_zone() else {
                    return Batch2::Fallback;
                };
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let outcome = if matches!(period.as_str(), "today" | "24h") {
                    usage::chart_history_since(&period, zone, now_ms).and_then(|since| {
                        match db.usage_chart_history_rows(&since) {
                            Ok(Some(rows)) => {
                                usage::chart_history_response(&period, &rows, zone, now_ms)
                            }
                            _ => None,
                        }
                    })
                } else {
                    usage::chart_daily_cutoff(&period, zone, now_ms).and_then(|cutoff| {
                        match db.usage_daily_rows(cutoff.as_deref()) {
                            Ok(Some(rows)) => {
                                usage::chart_daily_response(&period, &rows, zone, now_ms)
                            }
                            _ => None,
                        }
                    })
                };
                match outcome {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/usage/request-details" => {
                // Batch #21 read-only: guard -> validasi
                // page/pageSize 400 (sebelum DB, persis
                // route JS) -> filter/tanggal kanonis ->
                // COUNT + SELECT data SQL identik repo ->
                // redaksi payload. Nol notify.
                let raw = request_details::RawQuery {
                    page: query_param(query.as_deref(), "page"),
                    page_size: query_param(query.as_deref(), "pageSize"),
                    provider: query_param(query.as_deref(), "provider"),
                    model: query_param(query.as_deref(), "model"),
                    connection_id: query_param(query.as_deref(), "connectionId"),
                    status: query_param(query.as_deref(), "status"),
                    start_date: query_param(query.as_deref(), "startDate"),
                    end_date: query_param(query.as_deref(), "endDate"),
                };
                let filter = match request_details::parse_query(&raw) {
                    request_details::QueryOutcome::Filter(f) => f,
                    request_details::QueryOutcome::PageError => {
                        return Batch2::Deny(StatusCode::BAD_REQUEST, "Page must be >= 1");
                    }
                    request_details::QueryOutcome::PageSizeError => {
                        return Batch2::Deny(
                            StatusCode::BAD_REQUEST,
                            "PageSize must be between 1 and 100",
                        );
                    }
                    request_details::QueryOutcome::Fallback => return Batch2::Fallback,
                };
                let offset = (filter.page - 1) * filter.page_size;
                match db.request_details_page(
                    filter.provider.as_deref(),
                    filter.model.as_deref(),
                    filter.connection_id.as_deref(),
                    filter.status.as_deref(),
                    filter.start_iso.as_deref(),
                    filter.end_iso.as_deref(),
                    filter.page_size,
                    offset,
                ) {
                    Ok(Some((total, rows))) => {
                        match request_details::details_response(
                            &rows,
                            total,
                            filter.page,
                            filter.page_size,
                        ) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Fallback,
                }
            }
            "/api/models/custom" => {
                // Batch #9 read-only: Object.values kv
                // customModels; mutasi POST/DELETE tetap
                // Node (api_route hanya GET ke sini).
                match db.kv_scope_rows(models_read::CUSTOM_SCOPE) {
                    Ok(rows) => match models_read::custom_response(&rows) {
                        Some(v) => Batch2::Allow(v, false),
                        None => Batch2::Fallback,
                    },
                    Err(_) => Batch2::Fallback,
                }
            }
            "/api/models/availability" => {
                // Batch #9 read-only: lock cooldown +
                // unavailable dari koneksi terdekripsi
                // (secret tidak keluar); POST clearCooldown
                // tetap Node.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match db.availability_connection_rows() {
                    Ok(Some(rows)) => {
                        match models_read::availability_response(&rows, &master_source, now_ms) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Fallback,
                }
            }
            "/api/models/test" => {
                // Batch #20 read-only: kv modelTestResults
                // SQL identik getAll JS (tanpa ORDER BY),
                // cap 20rb baris; POST ping tetap Node
                // (api_route hanya GET ke sini), nol notify.
                let provider = query_param(query.as_deref(), "providerAlias")
                    .filter(|v| !v.is_empty());
                match db.kv_scope_rows_js_order_capped(models_read::TEST_RESULTS_SCOPE, 20_000) {
                    Ok(Some(rows)) => {
                        match models_read::test_results_response(&rows, provider.as_deref()) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Fallback,
                }
            }
            "/api/models" => {
                // Batch #22 GET: katalog statis ter-embed
                // + alias/disabled/custom segar DB (cache
                // Node 30 detik tidak ditiru, spec). File
                // catalog-sync ada = caps dinamis Node.
                if catalog_sync_file_maybe_exists(data_dir.as_deref()) {
                    return Batch2::Fallback;
                }
                let (Ok(Some(alias_rows)), Ok(Some(disabled_rows)), Ok(Some(custom_rows))) = (
                    db.kv_scope_rows_js_order_capped(models_mut::ALIAS_SCOPE, 20_000),
                    db.kv_scope_rows_js_order_capped(models_mut::DISABLED_SCOPE, 20_000),
                    db.kv_scope_rows_js_order_capped(models_read::CUSTOM_SCOPE, 20_000),
                ) else {
                    return Batch2::Fallback;
                };
                match models_list::list_response(&alias_rows, &disabled_rows, &custom_rows) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/hermes-profiles" => {
                // Batch #24 read-only: daftar profil
                // Hermes dari HOME (config/profile saja,
                // identitas lain hanya stat, api_key
                // tidak diambil), nol notify.
                match cli_profiles::home_from_env()
                    .and_then(|home| cli_profiles::hermes_profiles(&home))
                {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/codex-profiles" => {
                // Batch #24 read-only: daftar profil
                // Codex ~/.codex/*.config.toml; mutasi
                // POST/DELETE tetap Node.
                match cli_profiles::home_from_env()
                    .and_then(|home| cli_profiles::codex_profiles(&home))
                {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/all-statuses" => {
                // Batch #47 read-only: gabungan 19 status CLI tool
                // (urutan STATUS_GETTERS); bila satu sub-handler
                // fallback, seluruh route fallback Node utuh.
                match all_statuses::route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/claude-settings" => {
                // Batch #29 read-only: GET status/isi
                // ~/.claude/settings.json + ~/.claude.json
                // dari HOME; mutasi POST/DELETE tetap Node.
                match claude_settings::route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/kilo-settings" => {
                // Batch #36 read-only: GET status/isi
                // ~/.local/share/kilo/auth.json dari HOME;
                // mutasi POST/DELETE tetap Node.
                match cli_settings::kilo_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/cline-settings" => {
                // Batch #36 read-only: GET status/isi
                // ~/.cline/data/globalState.json dari HOME;
                // mutasi POST/DELETE tetap Node.
                match cli_settings::cline_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/droid-settings" => {
                // Batch #37 read-only: GET status/isi
                // ~/.factory/settings.json dari HOME; mutasi
                // POST/DELETE tetap Node.
                match cli_settings::droid_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/opencode-settings" => {
                // Batch #37 read-only: GET status/isi
                // ~/.config/opencode/opencode.json dari HOME;
                // mutasi POST/DELETE tetap Node.
                match cli_settings::opencode_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/copilot-settings" => {
                // Batch #38 read-only: GET isi
                // ~/.config/Code/User/chatLanguageModels.json (atau
                // path darwin) dari HOME; mutasi POST/DELETE tetap Node.
                match cli_settings::copilot_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/omp-settings" => {
                // Batch #39 read-only: GET status/isi
                // ~/.omp/agent/models.yml dari HOME; mutasi
                // POST/DELETE tetap Node.
                match cli_settings::omp_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/smelt-settings" => {
                // Batch #39 read-only: GET status/isi
                // ~/.smelt/config.json dari HOME; mutasi
                // POST/DELETE tetap Node.
                match cli_settings::smelt_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/crush-settings" => {
                // Batch #40 read-only: GET status/isi
                // ($XDG_CONFIG_HOME || ~/.config)/crush/crush.json;
                // mutasi POST/DELETE tetap Node.
                match cli_settings::crush_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/pi-settings" => {
                // Batch #40 read-only: GET status/isi
                // ~/.pi/agent/models.json (fallback ~/.pi/models.json);
                // mutasi POST/DELETE tetap Node.
                match cli_settings::pi_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/devin-settings" => {
                // Batch #41 read-only: deteksi binary/version
                // Devin CLI; mutasi tidak ada, method lain tetap Node.
                match cli_settings::devin_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/openclaw-settings" => {
                // Batch #41 read-only: GET status/isi
                // ~/.openclaw/openclaw.json + models.json
                // per-agent; mutasi POST/DELETE tetap Node.
                match cli_settings::openclaw_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/codex-settings" => {
                // Batch #42 read-only: GET status/isi mentah
                // ~/.codex/config.toml dari HOME; mutasi
                // POST/DELETE tetap Node.
                match cli_settings::codex_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/deepseek-tui-settings" => {
                // Batch #42 read-only: GET status/isi
                // ~/.deepseek/config.toml (parser TOML line-based
                // JS); mutasi POST/DELETE tetap Node.
                match cli_settings::deepseek_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/grok-build-settings" => {
                // Batch #43 read-only: GET status/isi
                // ~/.grok/config.toml (parser regex JS
                // parseGrokBuildConfig); mutasi POST/DELETE
                // tetap Node.
                match cli_settings::grok_build_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/cowork-settings" => {
                // Batch #45 read-only: GET status/isi Claude Desktop
                // (Cowork) config JSONC via cowork_settings.rs;
                // mutasi POST/DELETE tetap Node.
                match cowork_settings::cowork_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/codewhale-settings" => {
                // Batch #46 read-only: GET ~/.codewhale/config.toml
                // (TOML subset via toml_settings.rs); mutasi
                // POST/DELETE tetap Node.
                match toml_settings::codewhale_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/forge-settings" => {
                // Batch #46 read-only: GET ~/.forge/config.toml
                // (TOML subset via toml_settings.rs); mutasi
                // POST/DELETE tetap Node.
                match toml_settings::forge_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/jcode-settings" => {
                // Batch #46 read-only: GET ~/.jcode/config.toml
                // + hasYurRouter providers via toml_settings.rs;
                // mutasi POST/DELETE tetap Node.
                match toml_settings::jcode_route_response() {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/cli-tools/hermes-settings" => {
                // Batch #44 read-only: GET ~/.hermes/config.yaml
                // (model/delegation/auxiliary/stt) + ?profile=
                // via hermesYaml/hermesProfiles JS; mutasi
                // POST/DELETE tetap Node.
                match cli_profiles::hermes_settings_route_response(
                    query.as_deref(),
                    claude_settings::cli_found("hermes"),
                ) {
                    cli_profiles::HermesSettingsOutcome::Ok(v) => Batch2::Allow(v, false),
                    cli_profiles::HermesSettingsOutcome::BadRequest(msg) => {
                        Batch2::DenyString(StatusCode::BAD_REQUEST, msg)
                    }
                    cli_profiles::HermesSettingsOutcome::NotFound(msg) => {
                        Batch2::DenyString(StatusCode::NOT_FOUND, msg)
                    }
                    cli_profiles::HermesSettingsOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/yur/health" => {
                // Batch #29 read-only: yurHealthRollup ->
                // matrix per provider atau statistik satu
                // provider+model. Range/urutan/angka tidak
                // pasti -> fallback Node utuh.
                let range_raw = query_param(query.as_deref(), "range");
                let Some((range, range_ms)) = health::select_range(range_raw.as_deref()) else {
                    return Batch2::Fallback;
                };
                let provider =
                    query_param(query.as_deref(), "provider").filter(|v| !v.is_empty());
                let model = query_param(query.as_deref(), "model").filter(|v| !v.is_empty());
                let since_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let since = health::since_bucket_hour(range_ms, since_ms);
                let (q_provider, q_model) = match (&provider, &model) {
                    (Some(p), Some(m)) => (Some(p.as_str()), Some(m.as_str())),
                    _ => (None, None),
                };
                let Ok(Some(rows)) = db.health_rollup_rows(q_provider, q_model, since) else {
                    return Batch2::Fallback;
                };
                let Some(parsed) = health::parse_rows(&rows) else {
                    return Batch2::Fallback;
                };
                let result = match (q_provider, q_model) {
                    (Some(p), Some(m)) => health::stats_response(p, m, range, &parsed),
                    _ => {
                        // checkedAt diambil sesudah query seperti JS
                        // (new Date().toISOString() di akhir
                        // getHealthMatrix).
                        let checked_ms = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as i64)
                            .unwrap_or(0);
                        health::matrix_response(&parsed, range, checked_ms)
                    }
                };
                match result {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/free-rankings" => {
                // Batch #59 read-only: GET /api/yur/free-rankings.
                // Range persis route.js (1h/24h/7d/30d, default
                // 24h; kunci warisan Object.prototype -> fallback).
                // localeCompare JS bergantung locale runtime; tabel
                // Rust hanya untuk en-US/C/POSIX/unset -> locale lain
                // (mis. tr_TR) fallback Node utuh.
                // Enam query DB read-only -> skor/peringkat persis
                // freeRankings.js; baris/bentuk yang tidak bisa
                // dicerminkan -> fallback Node utuh.
                if !batch59::locale_is_en_us_compatible() {
                    return Batch2::Fallback;
                }
                let range_raw = query_param(query.as_deref(), "range");
                let Some((range, range_ms)) = health::select_range(range_raw.as_deref()) else {
                    return Batch2::Fallback;
                };
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                let since = health::since_bucket_hour(range_ms, now_ms);
                let now_iso = usage::iso_z_ms(now_ms);
                let (
                    Ok(Some(rows)),
                    Ok(Some(catalog_rows)),
                    Ok(Some(masking_rows)),
                    Ok(Some(quota_states)),
                    Ok(Some(reserved_rows)),
                    Ok(Some(connections)),
                ) = (
                    db.list_health_rollup_rows(since),
                    db.list_free_catalog_entries(None, None),
                    db.list_masking_status_rows(),
                    db.list_free_quota_rows(),
                    db.pool_reserved_rows(&now_iso),
                    db.list_provider_connections(),
                )
                else {
                    return Batch2::Fallback;
                };
                let input = batch59::RankingsInput {
                    rows: &rows,
                    catalog_rows: &catalog_rows,
                    masking_rows: &masking_rows,
                    quota_states: &quota_states,
                    reserved_rows: &reserved_rows,
                    connections: &connections,
                    range,
                    now_ms,
                };
                match batch59::free_rankings_response(&input) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/notifications" => {
                // Batch #30 read-only: listNotifications({limit:100}) +
                // countActiveNotifications(); error/bentuk tak tercerminkan
                // -> fallback Node utuh.
                match (
                    db.list_notifications(100),
                    db.count_active_notifications(),
                ) {
                    (Ok(Some(rows)), Ok(Some(count))) => Batch2::Allow(
                        notifications::notifications_response(rows, count),
                        false,
                    ),
                    _ => Batch2::Fallback,
                }
            }
            "/api/yur/rtk/filters" => {
                // Batch #30 read-only: katalog 55 filter RTK + validasi
                // allowlist filters/categories (400 dinamis).
                match rtk_filters::route_response(query.as_deref()) {
                    rtk_filters::RouteOutcome::Ok(v) => Batch2::Allow(v, false),
                    rtk_filters::RouteOutcome::BadRequest(msg) => {
                        Batch2::DenyString(StatusCode::BAD_REQUEST, msg)
                    }
                    rtk_filters::RouteOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/yur/routing/labels" => {
                // Batch #51 read-only: listCapabilityLabels (filter
                // provider/model) atau cabang provider+model yang hanya
                // membaca baris yang sudah ada. Nol baris di cabang
                // provider+model = JS menulis label turunan -> fallback Node.
                let provider =
                    query_param(query.as_deref(), "provider").filter(|s| !s.is_empty());
                let model = query_param(query.as_deref(), "model").filter(|s| !s.is_empty());
                if let (Some(p), Some(m)) = (provider.as_deref(), model.as_deref()) {
                    let p_db = strip_nul(p);
                    let m_db = strip_nul(m);
                    match db.list_capability_labels(Some(&p_db), Some(&m_db)) {
                        Ok(Some(rows)) if !rows.is_empty() => {
                            match routing_labels_jobs::labels_for_model_response(&rows, p, m) {
                                Some(v) => Batch2::Allow(v, false),
                                None => Batch2::Fallback,
                            }
                        }
                        _ => Batch2::Fallback,
                    }
                } else {
                    let p_db = provider.as_deref().map(strip_nul);
                    let m_db = model.as_deref().map(strip_nul);
                    match db.list_capability_labels(p_db.as_deref(), m_db.as_deref()) {
                        Ok(Some(rows)) => match routing_labels_jobs::labels_list_response(&rows) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        _ => Batch2::Fallback,
                    }
                }
            }
            "/api/yur/routing/jobs" => {
                // Batch #51 read-only: daftar manifest (sort createdAt desc
                // localeCompare, limit 50) atau satu manifest + code.tsx.
                let id = query_param(query.as_deref(), "id");
                match id.as_deref() {
                    Some(id) if !id.is_empty() => {
                        match routing_labels_jobs::get_job(data_dir.as_deref(), id) {
                            routing_labels_jobs::JobOutcome::Ok(v) => Batch2::Allow(v, false),
                            routing_labels_jobs::JobOutcome::NotFound => Batch2::DenyString(
                                StatusCode::NOT_FOUND,
                                "job tidak ditemukan".to_string(),
                            ),
                            routing_labels_jobs::JobOutcome::Fallback => Batch2::Fallback,
                        }
                    }
                    _ => match routing_labels_jobs::list_jobs(data_dir.as_deref(), 50) {
                        Some(v) => Batch2::Allow(v, false),
                        None => Batch2::Fallback,
                    },
                }
            }
            "/api/yur/routing/config" => {
                // Batch #31 read-only: kv yur/routing:config ->
                // mergeRoutingConfig(default) -> { config }.
                match routing_config::stored_kv(&db) {
                    Ok(stored) => match routing_config::config_response(stored) {
                        Some(v) => Batch2::Allow(v, false),
                        None => Batch2::Fallback,
                    },
                    Err(_) => Batch2::Fallback,
                }
            }
            "/api/yur/evals" => {
                // Batch #31 read-only: listEvalResults (filter
                // provider/model, limit Math clamp) + getEvalConfig
                // dari routing config -> { results, config }.
                let provider =
                    query_param(query.as_deref(), "provider").filter(|v| !v.is_empty());
                let model = query_param(query.as_deref(), "model").filter(|v| !v.is_empty());
                let limit = match evals::parse_limit(
                    query_param(query.as_deref(), "limit").as_deref(),
                ) {
                    Some(l) => l,
                    None => return Batch2::Fallback,
                };
                let rows = match db.list_eval_result_rows(
                    provider.as_deref(),
                    model.as_deref(),
                    limit,
                ) {
                    Ok(Some(rows)) => rows,
                    _ => return Batch2::Fallback,
                };
                let stored = match routing_config::stored_kv(&db) {
                    Ok(stored) => stored,
                    Err(_) => return Batch2::Fallback,
                };
                match evals::evals_response(rows, stored) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                }
            }
            "/api/yur/routing/decisions" => {
                // Batch #32 read-only: yurRoutingLog list/count atau
                // satu baris by id; parseJson kolom JSON persis JS.
                let id_raw = query_param(query.as_deref(), "id").filter(|v| !v.is_empty());
                if let Some(id) = id_raw {
                    let Some(num) = routing_decisions::parse_id(&id) else {
                        return Batch2::Fallback;
                    };
                    match routing_decisions::lookup_outcome(db.routing_decision_row(num)) {
                        Ok(Some(row)) => match routing_decisions::decision_response(row) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        Ok(None) => {
                            Batch2::Deny(StatusCode::NOT_FOUND, "keputusan tidak ditemukan")
                        }
                        Err(()) => Batch2::Fallback,
                    }
                } else {
                    let mode = query_param(query.as_deref(), "mode")
                        .filter(|v| !v.is_empty())
                        .map(|v| strip_nul(&v));
                    let Some(limit) = routing_decisions::parse_limit(
                        query_param(query.as_deref(), "limit").as_deref(),
                    ) else {
                        return Batch2::Fallback;
                    };
                    match (
                        db.list_routing_decisions(mode.as_deref(), limit),
                        db.routing_decision_counts(),
                    ) {
                        (Ok(Some(rows)), Ok(Some((total, live, shadow)))) => {
                            match routing_decisions::decisions_response(
                                rows, total, live, shadow,
                            ) {
                                Some(v) => Batch2::Allow(v, false),
                                None => Batch2::Fallback,
                            }
                        }
                        _ => Batch2::Fallback,
                    }
                }
            }
            "/api/yur/chat" => {
                // Batch #32 read-only: daftar sesi chat atau satu
                // sesi + messages; POST/DELETE tetap Node.
                match query_param(query.as_deref(), "sessionId")
                    .filter(|v| !v.is_empty())
                    .map(|v| strip_nul(&v))
                {
                    Some(id) => match db.chat_session_row(&id) {
                        Ok(yur_db::ByIdRow::Found(session)) => match db.chat_messages(&id) {
                            Ok(Some(messages)) => match chat::session_response(session, messages) {
                                Some(v) => Batch2::Allow(v, false),
                                None => Batch2::Fallback,
                            },
                            _ => Batch2::Fallback,
                        },
                        Ok(yur_db::ByIdRow::NotFound) => {
                            Batch2::Deny(StatusCode::NOT_FOUND, "Sesi tidak ditemukan")
                        }
                        _ => Batch2::Fallback,
                    },
                    None => match db.list_chat_sessions(50) {
                        Ok(Some(rows)) => match chat::sessions_response(rows) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        },
                        _ => Batch2::Fallback,
                    },
                }
            }
            "/api/yur/route-explain" => {
                // Batch #33 read-only: yurRoutingLog by id + health
                // 24h model terpilih -> penjelasan routing.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match route_explain::route_response(&db, query.as_deref(), now_ms) {
                    route_explain::RouteOutcome::Ok(v) => Batch2::Allow(v, false),
                    route_explain::RouteOutcome::BadRequest(msg) => {
                        Batch2::DenyString(StatusCode::BAD_REQUEST, msg.to_string())
                    }
                    route_explain::RouteOutcome::NotFound(msg) => {
                        Batch2::DenyString(StatusCode::NOT_FOUND, msg.to_string())
                    }
                    route_explain::RouteOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/yur/routing/autotune" => {
                // Batch #34 read-only: analisis yurRoutingLog live 30 hari +
                // riwayat auto-tune; POST {apply:true} tetap Node.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match auto_tune::route_response(&db, now_ms) {
                    auto_tune::RouteOutcome::Ok(v) => Batch2::Allow(v, false),
                    auto_tune::RouteOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/yur/routing/autopromote" => {
                // Batch #35 read-only: status auto-promote + promosi aktif
                // yang belum kedaluwarsa (TTL); POST evaluasi tetap Node.
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match auto_promote::route_response(&db, now_ms) {
                    auto_promote::RouteOutcome::Ok(v) => Batch2::Allow(v, false),
                    auto_promote::RouteOutcome::Fallback => Batch2::Fallback,
                }
            }
            "/api/pxpipe/stats" => {
                // Batch #25 read-only: agregasi events
                // file DATA_DIR, nol notify.
                let limit = pxpipe::parse_limit(
                    query_param(query.as_deref(), "limit").as_deref(),
                );
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                match (
                    limit,
                    pxpipe::data_dir_subset(),
                    usage::local_zone(),
                ) {
                    (Some(limit), Some(dir), Some(zone)) => {
                        match pxpipe::stats_response(&dir, limit, now_ms, zone) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Fallback,
                }
            }
            "/api/pxpipe/logs" => {
                let limit = pxpipe::parse_limit(
                    query_param(query.as_deref(), "limit").as_deref(),
                );
                match (limit, pxpipe::data_dir_subset()) {
                    (Some(limit), Some(dir)) => {
                        match pxpipe::logs_response(&dir, limit) {
                            Some(v) => Batch2::Allow(v, false),
                            None => Batch2::Fallback,
                        }
                    }
                    _ => Batch2::Fallback,
                }
            }
            "/api/headroom/extras" => {
                // Hanya subset ?log=1 yang sampai sini
                // (api_route); tanpa log=1 tetap Node.
                match pxpipe::data_dir_subset() {
                    Some(dir) => match pxpipe::headroom_log_response(&dir) {
                        Some(v) => Batch2::Allow(v, false),
                        None => Batch2::Fallback,
                    },
                    None => Batch2::Fallback,
                }
            }
            "/api/pricing" => {
                // Batch #16 GET merged segar DB (cache Node
                // 5 detik tidak ditiru, spec); SQL identik
                // getAll JS untuk urutan provider.
                match db.kv_scope_rows_js_order(pricing::PRICING_SCOPE) {
                    Ok(Some(rows)) => match pricing_mut::merged_response(&rows) {
                        Some(v) => Batch2::Allow(v, false),
                        None => Batch2::Fallback,
                    },
                    _ => Batch2::Fallback,
                }
            }
            "/api/key-templates" => match db.list_key_template_rows() {
                Ok(Some(rows)) => match templates_mut::templates_response(&rows) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                },
                _ => Batch2::Fallback,
            },
            _ => Batch2::Fallback,
        }
    })
    .await
    .unwrap_or(Batch2::Fallback);
    match outcome {
        Batch2::Allow(v, no_store) => {
            let mut r = json_response(&v);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            if no_store {
                r.headers_mut()
                    .insert("cache-control", "no-store".parse().unwrap());
            }
            if outcome_path == "/api/tags" {
                // CORS persis route JS tags.
                let h = r.headers_mut();
                h.insert("access-control-allow-origin", "*".parse().unwrap());
                h.insert(
                    "access-control-allow-methods",
                    "GET, OPTIONS".parse().unwrap(),
                );
                h.insert("access-control-allow-headers", "*".parse().unwrap());
            }
            r
        }
        Batch2::Reply(status, v) => {
            let mut r = json_response(&v);
            *r.status_mut() = status;
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Raw(status, body, headers) => {
            let mut r = Response::new(Body::from(body));
            *r.status_mut() = status;
            let h = r.headers_mut();
            for (name, value) in headers {
                if let Ok(v) = value.parse::<axum::http::HeaderValue>() {
                    h.insert(name, v);
                }
            }
            h.insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Deny(status, msg) => batch2_deny(status, msg),
        Batch2::DenyString(status, msg) => batch2_deny(status, &msg),
        Batch2::Fallback => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

fn batch2_deny(status: StatusCode, msg: &str) -> Response {
    let mut r = json_response(&serde_json::json!({ "error": msg }));
    *r.status_mut() = status;
    r.headers_mut().insert("vary", "Origin".parse().unwrap());
    r
}

/// Batch mutasi API Rust #1: combos POST/PUT/DELETE di belakang
/// YUR_API_RUST_WRITE=1 (docs/rust-api-mutation-batch1-spec.md).
/// Urutan guard cermin dashboardGuard: CSRF -> mode publik ->
/// auth -> handler. Fallback hanya sebelum tulis; body dibaca
/// dulu (cap 1 MiB) supaya bisa di-replay ke Node.
const MUTATION_BODY_CAP: usize = 1024 * 1024;

#[derive(Clone)]
enum MutKind {
    Create,
    Update(String),
    Delete(String),
}

impl MutKind {
    fn fail_message(&self) -> &'static str {
        match self {
            MutKind::Create => "Failed to create combo",
            MutKind::Update(_) => "Failed to update combo",
            MutKind::Delete(_) => "Failed to delete combo",
        }
    }
}

/// Invalidasi Rust->Node sesudah COMMIT mutasi (combos batch
/// #1 / settings batch #2): endpoint + payload v1 masing-masing.
enum Notify {
    Combo(combos_mut::Invalidation),
    Settings(settings_mut::Invalidation),
    Node(nodes_pools_mut::Invalidation),
    Key(keys_mut::Invalidation),
    Connection(providers_mut::Invalidation),
    Pricing(pricing_mut::Invalidation),
    Models(models_list::Invalidation),
}

impl Notify {
    fn path(&self) -> &'static str {
        match self {
            Notify::Combo(_) => "/api/yur/internal/combo-invalidate",
            Notify::Settings(_) => "/api/yur/internal/settings-invalidate",
            Notify::Node(_) => "/api/yur/internal/provider-node-invalidate",
            Notify::Key(_) => "/api/yur/internal/api-key-invalidate",
            Notify::Connection(_) => "/api/yur/internal/connection-invalidate",
            Notify::Pricing(_) => "/api/yur/internal/pricing-invalidate",
            Notify::Models(_) => "/api/yur/internal/models-invalidate",
        }
    }
    fn label(&self) -> &'static str {
        match self {
            Notify::Combo(_) => "combos",
            Notify::Settings(_) => "settings",
            Notify::Node(_) => "provider-node",
            Notify::Key(_) => "api-key",
            Notify::Connection(_) => "connection",
            Notify::Pricing(_) => "pricing",
            Notify::Models(_) => "models",
        }
    }
    fn payload(&self, event_id: &str) -> serde_json::Value {
        match self {
            Notify::Combo(inv) => inv.payload(event_id),
            Notify::Settings(inv) => inv.payload(event_id),
            Notify::Node(inv) => inv.payload(event_id),
            Notify::Key(inv) => inv.payload(event_id),
            Notify::Connection(inv) => inv.payload(event_id),
            Notify::Pricing(inv) => inv.payload(event_id),
            Notify::Models(inv) => inv.payload(event_id),
        }
    }
}

enum MutOutcome {
    // (status, body, invalidasi, cache-control no-store)
    Done(u16, serde_json::Value, Option<Notify>, bool),
    Deny(StatusCode, &'static str),
    Fallback,
}

async fn combos_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: MutKind,
) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        // Tanpa kanal invalidasi terkonfigurasi Node yang
        // menulis (efek samping native), bukan Rust diam-diam.
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    // 1) CSRF (sebelum auth/mode publik, persis dashboardGuard).
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    // 2) Mode publik: jalur publik tidak pernah melihat dashboard.
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    // Body raksasa ber-Content-Length: proxy streaming utuh,
    // Node yang memutuskan (belum ada yang dibaca Rust).
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        // Chunked > cap: sudah terlanjur dibaca, tidak bisa
        // replay. Satu-satunya deviasi wire batch ini (spec).
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let kind_for_task = kind.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        // 3) Auth (guard batch #2 yang sama).
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // 4) Bentuk body (DELETE mengabaikan body persis JS).
        let fields = match &kind_for_task {
            MutKind::Delete(_) => None,
            _ => match combos_mut::body_shape(&bytes_for_task) {
                combos_mut::BodyShape::Fields(f) => Some(f),
                combos_mut::BodyShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind_for_task.fail_message() }),
                        None,
                        false,
                    )
                }
                combos_mut::BodyShape::Fallback => return MutOutcome::Fallback,
            },
        };
        // 5) Transaksi WAL: validasi ulang + satu tulis + commit.
        let Some(mut writer) = yur_db::combos_writer::ComboWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        let new_id = combos_mut::uuid_v4();
        let mut pending_invalidation = None;
        let outcome = writer.mutate(|rows| {
            let (decision, invalidation) = match (&kind_for_task, &fields) {
                (MutKind::Create, Some(f)) => combos_mut::decide_post(rows, f, &new_id, &now),
                (MutKind::Update(id), Some(f)) => combos_mut::decide_put(rows, id, f, &now),
                (MutKind::Delete(id), _) => combos_mut::decide_delete(rows, id),
                _ => (yur_db::combos_writer::ComboDecision::Fallback, None),
            };
            pending_invalidation = invalidation;
            decision
        });
        match outcome {
            yur_db::combos_writer::ComboWriteOutcome::Done(status, body) => {
                // Invalidasi hanya bila commit/write selesai;
                // Respond tanpa tulis membawa None dari decide.
                MutOutcome::Done(status, body, pending_invalidation.map(Notify::Combo), false)
            }
            yur_db::combos_writer::ComboWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: mungkin sudah tertulis, jangan
            // fallback (bisa menggandakan mutasi).
            // Commit ambigu: tanpa notify (belum pasti tertulis).
            yur_db::combos_writer::ComboWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind_for_task.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Ekor bersama mutasi: notify sesudah COMMIT sebelum respons,
/// atau replay body ke Node untuk fallback sebelum tulis.
async fn finish_mutation(
    state: AppState,
    peer: SocketAddr,
    parts: axum::http::request::Parts,
    bytes: axum::body::Bytes,
    outcome: MutOutcome,
) -> Response {
    match outcome {
        MutOutcome::Done(status, body, invalidation, no_store) => {
            if let Some(invalidation) = invalidation {
                notify_invalidation(&state, &invalidation).await;
            }
            let mut r = json_response(&body);
            *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            if no_store {
                r.headers_mut()
                    .insert("cache-control", "no-store".parse().unwrap());
            }
            r
        }
        MutOutcome::Deny(status, msg) => batch2_deny(status, msg),
        MutOutcome::Fallback => {
            // Replay body yang sudah dibaca ke Node apa adanya.
            let replay = Request::from_parts(parts, Body::from(bytes));
            proxy(State(state), ConnectInfo(peer), replay).await
        }
    }
}

/// Notify invalidasi ke Node sesudah COMMIT, sebelum respons
/// klien. Satu percobaan, timeout 2 dtk, tanpa retry: gagal =
/// log + respons sukses tetap (mutasi sudah ter-commit; 500
/// akan berbohong). Token/payload tidak dilog.
async fn notify_invalidation(state: &AppState, invalidation: &Notify) {
    let Some(token) = &state.invalidate_token else {
        return;
    };
    let url = format!(
        "{}{}",
        state.upstream.trim_end_matches('/'),
        invalidation.path()
    );
    let payload = invalidation.payload(&combos_mut::uuid_v4());
    let result = state
        .client
        .post(&url)
        .header("x-yur-internal-token", token)
        .header("content-type", "application/json")
        .timeout(Duration::from_secs(2))
        .body(payload.to_string())
        .send()
        .await;
    match result {
        Ok(resp) if resp.status().is_success() => {}
        Ok(resp) => eprintln!(
            "yur-sidecar invalidasi {} ditolak Node ({}), mutasi sudah commit",
            invalidation.label(),
            resp.status()
        ),
        Err(e) => eprintln!(
            "yur-sidecar invalidasi {} gagal ({e}), mutasi sudah commit",
            invalidation.label()
        ),
    }
}

/// Batch mutasi API Rust #2: PATCH /api/settings allowlist aman
/// di belakang YUR_API_RUST_WRITE=1
/// (docs/rust-settings-patch-spec.md). Urutan guard sama persis
/// combos: CSRF -> mode publik -> auth -> bentuk body ->
/// transaksi. Di luar allowlist fallback Node sebelum tulis.
async fn settings_mutation(state: AppState, peer: SocketAddr, req: Request) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        let fields = match settings_mut::body_shape(&bytes_for_task) {
            settings_mut::BodyShape::Fields(f) => f,
            settings_mut::BodyShape::Fallback => return MutOutcome::Fallback,
        };
        let Some(mut writer) = yur_db::settings_writer::SettingsWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let env = |k: &str| std::env::var(k).ok();
        let mut pending_invalidation = None;
        let outcome = writer.mutate(|raw| {
            let (decision, invalidation) =
                settings_mut::decide_patch(raw, &fields, &headroom_url, &env);
            pending_invalidation = invalidation;
            decision
        });
        match outcome {
            yur_db::settings_writer::SettingsWriteOutcome::Done(status, body) => MutOutcome::Done(
                status,
                body,
                pending_invalidation.map(Notify::Settings),
                true,
            ),
            yur_db::settings_writer::SettingsWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (bisa menggandakan tulis).
            yur_db::settings_writer::SettingsWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": "Failed to update settings" }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch mutasi API Rust #4: POST /api/provider-nodes +
/// POST /api/proxy-pools subset aman di belakang
/// YUR_API_RUST_WRITE=1 (docs/rust-nodes-pools-mutation-spec.md).
/// Urutan guard sama persis combos/settings. Create pool
/// tanpa notify (JS tanpa efek samping in-memory); create
/// node notify audit provider_node.created.
#[derive(Clone, Copy)]
enum CreateKind {
    Node,
    Pool,
}

impl CreateKind {
    fn fail_message(&self) -> &'static str {
        match self {
            CreateKind::Node => "Failed to create provider node",
            CreateKind::Pool => "Failed to create proxy pool",
        }
    }
}

async fn nodes_pools_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: CreateKind,
) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // Bentuk body + keputusan murni (lokal menentukan
        // subset SSRF yang boleh ditangani Rust).
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        let new_uuid = combos_mut::uuid_v4();
        let mut pending_invalidation = None;
        let decision = match kind {
            CreateKind::Node => match nodes_pools_mut::node_body_shape(&bytes_for_task) {
                nodes_pools_mut::NodeShape::Fields(f) => {
                    let (decision, invalidation) =
                        nodes_pools_mut::decide_node_post(&f, local, &new_uuid, &now);
                    pending_invalidation = invalidation;
                    decision
                }
                nodes_pools_mut::NodeShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind.fail_message() }),
                        None,
                        false,
                    )
                }
                nodes_pools_mut::NodeShape::Fallback => return MutOutcome::Fallback,
            },
            CreateKind::Pool => match nodes_pools_mut::pool_body_shape(&bytes_for_task) {
                nodes_pools_mut::PoolShape::Fields(f) => {
                    nodes_pools_mut::decide_pool_post(&f, local, &new_uuid, &now)
                }
                nodes_pools_mut::PoolShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind.fail_message() }),
                        None,
                        false,
                    )
                }
                nodes_pools_mut::PoolShape::Fallback => return MutOutcome::Fallback,
            },
        };
        let Some(mut writer) = yur_db::nodes_pools_writer::NodesPoolsWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        match writer.mutate(|| decision) {
            yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Done(status, body) => {
                MutOutcome::Done(status, body, pending_invalidation.map(Notify::Node), false)
            }
            yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (bisa menggandakan create).
            yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch mutasi API Rust #5: POST /api/keys create
/// name-only subset aman di belakang YUR_API_RUST_WRITE=1
/// (docs/rust-keys-mutation-spec.md). Urutan guard sama
/// persis batch sebelumnya. Kunci asing (kuota/grup/
/// templat/aturan/access/reset) fallback Node sebelum
/// tulis — budget-per-key tidak dihidupkan. Plaintext
/// key hanya di respons 201 (no-store), hash hanya di DB.
async fn keys_mutation(state: AppState, peer: SocketAddr, req: Request) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        let name = match keys_mut::body_shape(&bytes_for_task) {
            keys_mut::BodyShape::Fields(f) => f,
            keys_mut::BodyShape::Malformed => {
                return MutOutcome::Done(
                    500,
                    serde_json::json!({ "error": "Failed to create key" }),
                    None,
                    false,
                )
            }
            keys_mut::BodyShape::Fallback => return MutOutcome::Fallback,
        };
        // machineId + entropi hanya bila name sah (urutan
        // JS: cek name dulu). File machine-id hilang/kosong
        // atau salt env bukan UTF-8 = fallback Node (JS
        // yang membuat raw id); entropi gagal = fallback.
        let (machine_id, plaintext_key) = match &name {
            keys_mut::NameField::Text(_) => {
                let salt = match std::env::var_os("MACHINE_ID_SALT") {
                    None => Some(String::new()),
                    Some(v) => v.into_string().ok(),
                };
                let machine_id = salt.and_then(|salt| {
                    let raw =
                        std::fs::read_to_string(data_dir.as_ref()?.join("machine-id")).ok()?;
                    keys_mut::machine_id_from_raw(&raw, &salt)
                });
                (machine_id, keys_mut::generate_key())
            }
            keys_mut::NameField::Missing => (None, None),
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        let new_id = combos_mut::uuid_v4();
        let (decision, pending_invalidation) = keys_mut::decide_post(
            &name,
            machine_id.as_deref(),
            plaintext_key.as_deref(),
            &new_id,
            &now,
        );
        let Some(mut writer) = yur_db::keys_writer::KeysWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        match writer.mutate(|| decision) {
            // no-store: respons 201 membawa plaintext key
            // (deviasi hardening dari route JS, spec).
            yur_db::keys_writer::KeysWriteOutcome::Done(status, body) => {
                MutOutcome::Done(status, body, pending_invalidation.map(Notify::Key), true)
            }
            yur_db::keys_writer::KeysWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (bisa menggandakan create; plaintext tidak
            // sampai ke pemanggil — spec).
            yur_db::keys_writer::KeysWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": "Failed to create key" }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API Rust #11: PUT {isActive} + DELETE
/// /api/keys/:id subset aman di belakang
/// YUR_API_RUST_WRITE=1 (docs/rust-keys-put-delete-spec.md).
/// Urutan guard sama persis batch sebelumnya. Kunci asing
/// (kuota/access/grup/templat/aturan/reset) dan baris
/// non-kanonis fallback Node sebelum tulis — budget-per-
/// key tidak disentuh, secret tidak di-SELECT.
#[derive(Clone)]
enum KeyIdKind {
    Put(String),
    Delete(String),
}

impl KeyIdKind {
    fn id(&self) -> &str {
        match self {
            KeyIdKind::Put(id) | KeyIdKind::Delete(id) => id,
        }
    }
    fn fail_message(&self) -> &'static str {
        match self {
            KeyIdKind::Put(_) => "Failed to update key",
            KeyIdKind::Delete(_) => "Failed to delete key",
        }
    }
}

async fn keys_id_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: KeyIdKind,
) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header guard/auth non-UTF8: JS membaca string latin1
    // dan bisa menolak; jangan tebak (pola batch #10).
    if [
        "sec-fetch-site",
        "origin",
        "host",
        "cookie",
        "x-9r-cli-token",
    ]
    .iter()
    .any(|name| headers.get(*name).is_some_and(|v| v.to_str().is_err()))
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let kind_for_task = kind.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // Bentuk body PUT subset batch #18 (DELETE
        // mengabaikan body persis JS). JSON rusak 500
        // mendahului cek id persis JS; validasi field di
        // decide_put sesudah cek baris (404 mendahului 400).
        let patch = match &kind_for_task {
            KeyIdKind::Delete(_) => None,
            KeyIdKind::Put(_) => match keys_mut::put_body_shape(&bytes_for_task) {
                keys_mut::PutShape::Patch(patch) => Some(patch),
                keys_mut::PutShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind_for_task.fail_message() }),
                        None,
                        false,
                    )
                }
                keys_mut::PutShape::Fallback => return MutOutcome::Fallback,
            },
        };
        let Some(mut writer) = yur_db::keys_writer::KeysWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let id = kind_for_task.id().to_string();
        let template_name = patch
            .as_ref()
            .and_then(|patch| patch.template_name().map(str::to_string));
        let mut pending_invalidation = None;
        let outcome = writer.mutate_id(&id, template_name.as_deref(), |row, template_exists| {
            let (decision, invalidation) = match (&kind_for_task, &patch) {
                (KeyIdKind::Put(_), Some(patch)) => {
                    keys_mut::decide_put(row, template_exists, &id, patch)
                }
                (KeyIdKind::Delete(_), _) => keys_mut::decide_delete(row, &id),
                _ => (yur_db::keys_writer::KeysDecision::Fallback, None),
            };
            pending_invalidation = invalidation;
            decision
        });
        match outcome {
            yur_db::keys_writer::KeysWriteOutcome::Done(status, body) => {
                MutOutcome::Done(status, body, pending_invalidation.map(Notify::Key), false)
            }
            yur_db::keys_writer::KeysWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (PUT retry idempoten; DELETE retry 404 — spec).
            yur_db::keys_writer::KeysWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind_for_task.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch mutasi API Rust #6: POST /api/providers create
/// apikey subset aman di belakang YUR_API_RUST_WRITE=1
/// (docs/rust-providers-mutation-spec.md). Urutan guard
/// sama persis batch sebelumnya. Di luar subset
/// (kompatibel/webCookie/oauth/ollama-local/bedrock/PSD/
/// proxy/overwrite) fallback Node sebelum tulis. apiKey
/// hanya masuk envelope connCrypto di DB; respons/notify/
/// log tanpa secret.
async fn providers_mutation(state: AppState, peer: SocketAddr, req: Request) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let master_secret_env = state.master_secret_env.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        let fields = match providers_mut::body_shape(&bytes_for_task) {
            providers_mut::BodyShape::Fields(f) => f,
            providers_mut::BodyShape::Malformed => {
                return MutOutcome::Done(
                    500,
                    serde_json::json!({ "error": "Failed to create provider" }),
                    None,
                    false,
                )
            }
            providers_mut::BodyShape::Fallback => return MutOutcome::Fallback,
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        let new_id = combos_mut::uuid_v4();
        // Nama efektif untuk cek konflik writer (display
        // name bila name absen, cermin route JS).
        let effective_name = fields
            .name
            .clone()
            .or_else(|| fields.display_name.clone())
            .unwrap_or_default();
        let provider_key = fields.provider.clone().unwrap_or_default();
        let Some(mut writer) = yur_db::providers_writer::ProvidersWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let mut pending_invalidation = None;
        let outcome = writer.mutate(&provider_key, &effective_name, |existing| {
            // Enkripsi hanya sesudah provider+apiKey sah
            // dan lolos konflik (urutan JS: 400/409 sebelum
            // master secret disentuh). Master hilang/pendek
            // atau entropi gagal = envelope None = fallback
            // Node sebelum tulis (Rust tidak membuat file
            // master secret).
            let envelope = if fields.provider.is_some()
                && fields.api_key.is_some()
                && matches!(existing, yur_db::providers_writer::Existing::None)
            {
                let source = yur_db::conn_crypto::MasterSecretSource {
                    env_secret: master_secret_env.clone(),
                    data_dir: data_dir.clone(),
                };
                fields.api_key.as_deref().and_then(|api_key| {
                    yur_db::conn_crypto::encrypt_api_key_envelope(api_key, &new_id, &source)
                })
            } else {
                None
            };
            let (decision, invalidation) =
                providers_mut::decide_post(&fields, existing, envelope, &new_id, &now);
            pending_invalidation = invalidation;
            decision
        });
        match outcome {
            yur_db::providers_writer::ProvidersWriteOutcome::Done(status, body) => {
                MutOutcome::Done(
                    status,
                    body,
                    pending_invalidation.map(Notify::Connection),
                    false,
                )
            }
            yur_db::providers_writer::ProvidersWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (retry nama sama dijawab 409 — spec).
            yur_db::providers_writer::ProvidersWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": "Failed to create provider" }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API Rust #12+#17: PUT {isActive?, priority?,
/// name?} + DELETE /api/providers/:id subset aman di
/// belakang YUR_API_RUST_WRITE=1
/// (docs/rust-providers-put-delete-spec.md +
/// docs/rust-providers-priority-name-spec.md). Urutan
/// guard sama persis batch sebelumnya (CSRF -> publik
/// -> auth; token invalidasi + upstream loopback gerbang
/// masuk jalur tulis). PUT tidak menyentuh kolom
/// data/envelope dan tanpa audit JS (nol notify untuk
/// ketiga field; priority mencerminkan reorderInTx
/// pool); DELETE reorderInTx + audit connection.deleted
/// via invalidasi. Bentuk/baris/sibling non-kanonis
/// fallback Node sebelum tulis.
#[derive(Clone)]
enum ProviderIdKind {
    Put(String),
    Delete(String),
}

impl ProviderIdKind {
    fn id(&self) -> &str {
        match self {
            ProviderIdKind::Put(id) | ProviderIdKind::Delete(id) => id,
        }
    }
    fn fail_message(&self) -> &'static str {
        match self {
            ProviderIdKind::Put(_) => "Failed to update connection",
            ProviderIdKind::Delete(_) => "Failed to delete connection",
        }
    }
}

async fn providers_id_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: ProviderIdKind,
) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header guard/auth non-UTF8: JS membaca string
    // latin1 dan bisa menolak; jangan tebak (batch #11).
    if [
        "sec-fetch-site",
        "origin",
        "host",
        "cookie",
        "x-9r-cli-token",
    ]
    .iter()
    .any(|name| headers.get(*name).is_some_and(|v| v.to_str().is_err()))
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let master_secret_env = state.master_secret_env.clone();
    let kind_for_task = kind.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // Bentuk body PUT (DELETE mengabaikan body persis
        // JS). JSON rusak 500 mendahului cek id persis JS.
        let patch = match &kind_for_task {
            ProviderIdKind::Delete(_) => None,
            ProviderIdKind::Put(_) => match providers_mut::put_body_shape(&bytes_for_task) {
                providers_mut::PutShape::Patch(patch) => Some(patch),
                providers_mut::PutShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind_for_task.fail_message() }),
                        None,
                        false,
                    )
                }
                providers_mut::PutShape::Fallback => return MutOutcome::Fallback,
            },
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        let source = yur_db::conn_crypto::MasterSecretSource {
            env_secret: master_secret_env.clone(),
            data_dir: data_dir.clone(),
        };
        let Some(mut writer) = yur_db::providers_writer::ProvidersWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let id = kind_for_task.id().to_string();
        let want_data = matches!(kind_for_task, ProviderIdKind::Put(_));
        let mut pending_invalidation = None;
        let outcome = writer.mutate_id(&id, want_data, |row, siblings| {
            let (decision, invalidation) = match (&kind_for_task, &patch) {
                (ProviderIdKind::Put(_), Some(patch)) => {
                    providers_mut::decide_put(row, siblings, &id, patch, &now, &source)
                }
                (ProviderIdKind::Delete(_), _) => providers_mut::decide_delete(row, siblings, &id),
                _ => (yur_db::providers_writer::ProvidersDecision::Fallback, None),
            };
            pending_invalidation = invalidation;
            decision
        });
        match outcome {
            yur_db::providers_writer::ProvidersWriteOutcome::Done(status, body) => {
                MutOutcome::Done(
                    status,
                    body,
                    pending_invalidation.map(Notify::Connection),
                    false,
                )
            }
            yur_db::providers_writer::ProvidersWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (PUT retry idempoten; DELETE retry 404).
            yur_db::providers_writer::ProvidersWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind_for_task.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API Rust #13: PUT/DELETE /api/provider-nodes/:id
/// dan /api/proxy-pools/:id subset aman di belakang
/// YUR_API_RUST_WRITE=1
/// (docs/rust-nodes-pools-put-delete-spec.md). Urutan
/// guard sama persis batch sebelumnya. Node PUT hanya
/// nol koneksi (PSD re-enkripsi tetap Node) + audit
/// updated/deleted via invalidasi; pool tanpa audit JS
/// berarti nol notify, DELETE terikat 409 dari scan SQL tanpa
/// dekripsi. Bentuk/baris non-kanonis fallback Node.
#[derive(Clone)]
enum NodePoolIdKind {
    NodePut(String),
    NodeDelete(String),
    PoolPut(String),
    PoolDelete(String),
}

impl NodePoolIdKind {
    fn id(&self) -> &str {
        match self {
            NodePoolIdKind::NodePut(id)
            | NodePoolIdKind::NodeDelete(id)
            | NodePoolIdKind::PoolPut(id)
            | NodePoolIdKind::PoolDelete(id) => id,
        }
    }
    fn fail_message(&self) -> &'static str {
        match self {
            NodePoolIdKind::NodePut(_) => "Failed to update provider node",
            NodePoolIdKind::NodeDelete(_) => "Failed to delete provider node",
            NodePoolIdKind::PoolPut(_) => "Failed to update proxy pool",
            NodePoolIdKind::PoolDelete(_) => "Failed to delete proxy pool",
        }
    }
}

async fn nodes_pools_id_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: NodePoolIdKind,
) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    if [
        "sec-fetch-site",
        "origin",
        "host",
        "cookie",
        "x-9r-cli-token",
    ]
    .iter()
    .any(|name| headers.get(*name).is_some_and(|v| v.to_str().is_err()))
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let kind_for_task = kind.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // Bentuk body: node PUT parse mendahului 404 persis
        // JS (rusak 500, bentuk asing fallback); pool PUT
        // 404 mendahului parse, jadi bentuknya dibawa ke
        // keputusan sesudah baris dibaca. DELETE abaikan
        // body persis JS.
        enum Body {
            Node(nodes_pools_mut::NodeBody),
            Pool(Option<nodes_pools_mut::PoolBody>, bool),
            None,
        }
        let body = match &kind_for_task {
            NodePoolIdKind::NodePut(_) => {
                match nodes_pools_mut::node_put_body_shape(&bytes_for_task) {
                    nodes_pools_mut::NodeShape::Fields(f) => Body::Node(f),
                    nodes_pools_mut::NodeShape::Malformed => {
                        return MutOutcome::Done(
                            500,
                            serde_json::json!({ "error": kind_for_task.fail_message() }),
                            None,
                            false,
                        )
                    }
                    nodes_pools_mut::NodeShape::Fallback => return MutOutcome::Fallback,
                }
            }
            NodePoolIdKind::PoolPut(_) => match nodes_pools_mut::pool_body_shape(&bytes_for_task) {
                nodes_pools_mut::PoolShape::Fields(f) => Body::Pool(Some(f), false),
                nodes_pools_mut::PoolShape::Malformed => Body::Pool(None, true),
                nodes_pools_mut::PoolShape::Fallback => Body::Pool(None, false),
            },
            _ => Body::None,
        };
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        let Some(mut writer) = yur_db::nodes_pools_writer::NodesPoolsWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let id = kind_for_task.id().to_string();
        let mut pending_invalidation = None;
        let outcome = match (&kind_for_task, &body) {
            (NodePoolIdKind::NodePut(_), Body::Node(fields)) => {
                writer.mutate_node_put(&id, |row, conn_count| {
                    let (decision, invalidation) =
                        nodes_pools_mut::decide_node_put(fields, local, row, conn_count, &id, &now);
                    pending_invalidation = invalidation;
                    decision
                })
            }
            (NodePoolIdKind::NodeDelete(_), _) => writer.mutate_node_delete(&id, |row| {
                let (decision, invalidation) = nodes_pools_mut::decide_node_delete(row, &id);
                pending_invalidation = invalidation;
                decision
            }),
            (NodePoolIdKind::PoolPut(_), Body::Pool(fields, malformed)) => {
                writer.mutate_pool_put(&id, |row| {
                    nodes_pools_mut::decide_pool_put(
                        fields.as_ref(),
                        *malformed,
                        local,
                        row,
                        &id,
                        &now,
                    )
                })
            }
            (NodePoolIdKind::PoolDelete(_), _) => writer.mutate_pool_delete(&id, |row, scan| {
                nodes_pools_mut::decide_pool_delete(row, scan, &id)
            }),
            _ => yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Fallback,
        };
        match outcome {
            yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Done(status, body) => {
                MutOutcome::Done(status, body, pending_invalidation.map(Notify::Node), false)
            }
            yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa notify, tanpa fallback
            // (PUT retry idempoten; DELETE retry 404).
            yur_db::nodes_pools_writer::NodesPoolsWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind_for_task.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API Rust #7: mutasi models alias/disabled kv
/// murni di belakang YUR_API_RUST_WRITE=1
/// (docs/rust-models-alias-disabled-spec.md). Urutan
/// guard sama persis batch sebelumnya (CSRF -> mode
/// publik -> auth), tetapi TANPA syarat token invalidasi
/// / upstream loopback: route+repo JS tanpa audit/cache,
/// konsumen membaca DB segar, jadi tidak ada notify.
#[derive(Clone, Copy)]
enum ModelsKind {
    AliasPut,
    AliasDelete,
    DisabledPost,
    DisabledDelete,
}

impl ModelsKind {
    fn fail_message(&self) -> &'static str {
        match self {
            ModelsKind::AliasPut => "Failed to update alias",
            ModelsKind::AliasDelete => "Failed to delete alias",
            ModelsKind::DisabledPost => "Failed to disable models",
            ModelsKind::DisabledDelete => "Failed to enable models",
        }
    }
}

async fn models_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: ModelsKind,
) -> Response {
    if !state.api_rust || !state.api_rust_write {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let query = req.uri().query().map(str::to_string);
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // DELETE disabled C3/P3-1 membaca seluruh scope
        // (kunci varian case) dalam transaksi yang sama;
        // >1 kunci berubah = fallback Node multi-op.
        if matches!(kind, ModelsKind::DisabledDelete) {
            let provider = query_param(query.as_deref(), "providerAlias");
            let id = query_param(query.as_deref(), "id");
            let target = models_mut::disabled_delete_target(provider.as_deref(), id.as_deref());
            if matches!(target, models_mut::DisabledDelete::Fallback) {
                return MutOutcome::Fallback;
            }
            let Some(mut writer) = yur_db::models_kv_writer::ModelsKvWriter::open(&db_path) else {
                return MutOutcome::Fallback;
            };
            let outcome =
                writer.mutate_scope(
                    models_mut::DISABLED_SCOPE,
                    20_000,
                    move |rows| match target {
                        models_mut::DisabledDelete::BadRequest(msg) => {
                            yur_db::models_kv_writer::ModelsKvDecision::Respond(
                                400,
                                serde_json::json!({ "error": msg }),
                            )
                        }
                        models_mut::DisabledDelete::Target { provider, id } => {
                            models_mut::decide_disabled_delete_scope(rows, &provider, id.as_deref())
                        }
                        models_mut::DisabledDelete::Fallback => {
                            yur_db::models_kv_writer::ModelsKvDecision::Fallback
                        }
                    },
                );
            return match outcome {
                yur_db::models_kv_writer::ModelsKvWriteOutcome::Done(status, body) => {
                    MutOutcome::Done(status, body, None, false)
                }
                yur_db::models_kv_writer::ModelsKvWriteOutcome::Fallback => MutOutcome::Fallback,
                yur_db::models_kv_writer::ModelsKvWriteOutcome::Ambiguous => MutOutcome::Done(
                    500,
                    serde_json::json!({ "error": kind.fail_message() }),
                    None,
                    false,
                ),
            };
        }
        // Klasifikasi bentuk + target scope/key writer.
        // 400 deterministik tetap lewat writer Respond
        // (rollback, tanpa tulis) supaya satu jalur.
        let (scope, key, decide): (
            &'static str,
            String,
            Box<
                dyn FnOnce(
                        yur_db::models_kv_writer::Existing,
                    ) -> yur_db::models_kv_writer::ModelsKvDecision
                    + Send,
            >,
        ) = match kind {
            ModelsKind::AliasPut => match models_mut::alias_put_shape(&bytes_for_task) {
                models_mut::BodyShape::Fields(fields) => {
                    let key = match &fields {
                        models_mut::AliasPut::Text { alias, .. } => alias.clone(),
                        models_mut::AliasPut::Missing => String::new(),
                    };
                    (
                        models_mut::ALIAS_SCOPE,
                        key,
                        Box::new(move |_| models_mut::decide_alias_put(&fields)),
                    )
                }
                models_mut::BodyShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind.fail_message() }),
                        None,
                        false,
                    )
                }
                models_mut::BodyShape::Fallback => return MutOutcome::Fallback,
            },
            ModelsKind::AliasDelete => {
                let alias = query_param(query.as_deref(), "alias");
                match models_mut::alias_delete_target(alias.as_deref()) {
                    None => (
                        models_mut::ALIAS_SCOPE,
                        String::new(),
                        Box::new(|_| {
                            yur_db::models_kv_writer::ModelsKvDecision::Respond(
                                400,
                                serde_json::json!({ "error": "Alias required" }),
                            )
                        }),
                    ),
                    Some(None) => return MutOutcome::Fallback,
                    Some(Some(alias)) => (
                        models_mut::ALIAS_SCOPE,
                        alias.clone(),
                        Box::new(move |_| models_mut::decide_alias_delete(&alias)),
                    ),
                }
            }
            ModelsKind::DisabledPost => match models_mut::disabled_post_shape(&bytes_for_task) {
                models_mut::BodyShape::Fields(fields) => {
                    let key = match &fields {
                        models_mut::DisabledPost::Text { provider, .. } => provider.clone(),
                        models_mut::DisabledPost::Invalid(_) => String::new(),
                    };
                    (
                        models_mut::DISABLED_SCOPE,
                        key,
                        Box::new(move |existing| {
                            models_mut::decide_disabled_post(&fields, existing)
                        }),
                    )
                }
                models_mut::BodyShape::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind.fail_message() }),
                        None,
                        false,
                    )
                }
                models_mut::BodyShape::Fallback => return MutOutcome::Fallback,
            },
            ModelsKind::DisabledDelete => return MutOutcome::Fallback,
        };
        let Some(mut writer) = yur_db::models_kv_writer::ModelsKvWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        match writer.mutate(scope, &key, decide) {
            // Tanpa notify: tidak ada audit/cache Node
            // untuk route ini (spec).
            yur_db::models_kv_writer::ModelsKvWriteOutcome::Done(status, body) => {
                MutOutcome::Done(status, body, None, false)
            }
            yur_db::models_kv_writer::ModelsKvWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa fallback (upsert/delete
            // idempoten, retry aman — spec).
            yur_db::models_kv_writer::ModelsKvWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API Rust #22: PUT /api/models di belakang
/// YUR_API_RUST_WRITE=1 + token invalidasi + upstream
/// loopback (docs/rust-models-list-spec.md). Urutan
/// guard CSRF -> mode publik -> auth -> bentuk body ->
/// transaksi cek duplikat + upsert. Notify
/// models-invalidate sesudah COMMIT hanya pada tulis
/// sukses, persis `cachedModels = null` JS; 400
/// missing/duplikat tanpa tulis tanpa notify. Tanpa
/// kanal itu Node yang menulis.
async fn models_list_mutation(state: AppState, peer: SocketAddr, req: Request) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header ganda guard/auth atau nilai non-UTF8:
    // semantik gabung/latin1 Node tidak dicerminkan.
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && [
            "sec-fetch-site",
            "origin",
            "host",
            "cookie",
            "x-9r-cli-token",
            "x-yur-public",
        ]
        .iter()
        .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // Bentuk body: missing 400 + rusak 500
        // deterministik sebelum DB, persis urutan JS.
        let fields = match models_list::list_put_shape(&bytes_for_task) {
            models_mut::BodyShape::Fields(f) => f,
            models_mut::BodyShape::Malformed => {
                return MutOutcome::Done(
                    500,
                    serde_json::json!({ "error": "Failed to update alias" }),
                    None,
                    false,
                )
            }
            models_mut::BodyShape::Fallback => return MutOutcome::Fallback,
        };
        if matches!(fields, models_list::ListPut::Missing) {
            return MutOutcome::Done(
                400,
                serde_json::json!({ "error": "Model and alias required" }),
                None,
                false,
            );
        }
        let Some(mut writer) = yur_db::models_kv_writer::ModelsKvWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        let mut wrote = false;
        let outcome = writer.mutate_scope(models_mut::ALIAS_SCOPE, 20_000, |rows| {
            let decision = models_list::decide_list_put(&fields, rows);
            wrote = matches!(
                decision,
                yur_db::models_kv_writer::ModelsKvDecision::Upsert { .. }
            );
            decision
        });
        match outcome {
            yur_db::models_kv_writer::ModelsKvWriteOutcome::Done(status, body) => MutOutcome::Done(
                status,
                body,
                wrote.then_some(Notify::Models(models_list::Invalidation)),
                false,
            ),
            yur_db::models_kv_writer::ModelsKvWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa fallback/notify
            // (upsert idempoten, retry aman — spec).
            yur_db::models_kv_writer::ModelsKvWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": "Failed to update alias" }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API #10: POST /api/models/pricing-summary
/// read-only di belakang YUR_API_RUST=1 saja (bukan flag
/// tulis, tanpa token invalidasi/notify/tulis DB).
/// Urutan guard cermin dashboardGuard: CSRF -> mode publik
/// -> auth -> hitung. Fallback sebelum jawab me-replay
/// body ke Node apa adanya.
async fn pricing_summary(state: AppState, peer: SocketAddr, req: Request) -> Response {
    if !state.api_rust {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header guard/auth non-UTF8: JS membaca string latin1
    // dan bisa menolak (Origin invalid dsb); jangan tebak.
    if [
        "sec-fetch-site",
        "origin",
        "host",
        "cookie",
        "x-9r-cli-token",
    ]
    .iter()
    .any(|name| headers.get(*name).is_some_and(|v| v.to_str().is_err()))
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        match db.kv_scope_rows(pricing::PRICING_SCOPE) {
            Ok(rows) => match pricing::summary_response(&bytes_for_task, &rows) {
                Some((status, body)) => MutOutcome::Done(status, body, None, false),
                None => MutOutcome::Fallback,
            },
            Err(_) => MutOutcome::Fallback,
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// /api/combos/:id — PUT/DELETE mutasi batch #1; Batch #57 GET by
/// id read-only (flag API); subroute statis (presets/preview/health)
/// tetap Node.
async fn combo_id_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/combos/").unwrap_or("");
    if *req.method() == axum::http::Method::GET {
        if !state.api_rust {
            return proxy(State(state), ConnectInfo(peer), req).await;
        }
        // Escape `%` rusak / hasil non-UTF8: Next melempar DecodeError
        // sebelum route handler -> fallback Node.
        let Some(id) = percent_decode_strict(seg) else {
            return proxy(State(state), ConnectInfo(peer), req).await;
        };
        let static_subroute =
            matches!(id.to_lowercase().as_str(), "presets" | "preview" | "health");
        if static_subroute || !id_mirrorable(&id) {
            return proxy(State(state), ConnectInfo(peer), req).await;
        }
        return by_id_read(state, peer, req, ByIdKind::Combo(id)).await;
    }
    let id = percent_decode(seg);
    let kind = match *req.method() {
        axum::http::Method::PUT => Some(MutKind::Update(id.clone())),
        axum::http::Method::DELETE => Some(MutKind::Delete(id.clone())),
        _ => None,
    };
    let static_subroute = matches!(id.to_lowercase().as_str(), "presets" | "preview" | "health");
    let id_mirrorable = !id.is_empty() && !id.contains(['/', '\\', '\u{fffd}']);
    match kind {
        Some(kind) if !static_subroute && id_mirrorable => {
            combos_mutation(state, peer, req, kind).await
        }
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// Batch API #14: GET by id keys/providers/proxy-pools
/// read-only aman (docs/rust-get-by-id-keys-providers-
/// pool-spec.md). Flag YUR_API_RUST saja — flag tulis,
/// token invalidasi, upstream loopback tidak relevan;
/// tanpa notify/audit/tulis. Guard persis dashboardGuard
/// GET: mode publik -> auth -> route (tanpa CSRF).
/// Bentuk tak pasti = fallback proxy request utuh.
enum ByIdKind {
    Key(String),
    Provider(String),
    Pool(String),
    /// Batch #15: GET /api/key-templates/:name.
    Template(String),
    /// Batch #57: GET /api/combos/:id.
    Combo(String),
}

/// Id satu segmen yang dicerminkan Rust: kosong, slash/
/// backslash/U+FFFD hasil decode, segmen titik, atau
/// karakter kontrol = bukan id Rust (proxy/penolakan
/// traversal existing yang memutuskan).
fn id_mirrorable(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && !id.contains(['/', '\\', '\u{fffd}'])
        && !id.chars().any(|c| c.is_control())
}

async fn by_id_read(state: AppState, peer: SocketAddr, req: Request, kind: ByIdKind) -> Response {
    if !state.api_rust {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header ganda guard/auth atau nilai non-UTF8:
    // semantik gabung/latin1 Node tidak dicerminkan.
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && ["cookie", "x-9r-cli-token", "x-yur-public", "host", "origin"]
            .iter()
            .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if state.public_mode && headers.get("x-yur-public").and_then(|v| v.to_str().ok()) == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let local = is_local_request(peer, &headers);
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cli_token = headers
        .get("x-9r-cli-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let master_source = yur_db::conn_crypto::MasterSecretSource {
        env_secret: state.master_secret_env.clone(),
        data_dir: state.data_dir.clone(),
    };
    let outcome = tokio::task::spawn_blocking(move || -> Batch2 {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return Batch2::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return Batch2::Fallback;
        };
        if !raw.is_object() {
            return Batch2::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return Batch2::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return Batch2::Fallback,
        }
        use yur_db::ByIdRow;
        match &kind {
            ByIdKind::Key(id) => match db.api_key_row_by_id(id) {
                Ok(ByIdRow::Found(row)) => match api::key_by_id_response(&row) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                },
                Ok(ByIdRow::NotFound) => Batch2::Deny(StatusCode::NOT_FOUND, "Key not found"),
                _ => Batch2::Fallback,
            },
            ByIdKind::Provider(id) => match db.provider_connection_row_by_id(id) {
                Ok(ByIdRow::Found(row)) => {
                    match api::provider_by_id_response(&row, &master_source) {
                        Some(v) => Batch2::Allow(v, false),
                        None => Batch2::Fallback,
                    }
                }
                Ok(ByIdRow::NotFound) => {
                    Batch2::Deny(StatusCode::NOT_FOUND, "Connection not found")
                }
                _ => Batch2::Fallback,
            },
            ByIdKind::Pool(id) => match db.proxy_pool_row_by_id(id) {
                Ok(ByIdRow::Found(row)) => match api::pool_by_id_response(&row) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                },
                Ok(ByIdRow::NotFound) => {
                    Batch2::Deny(StatusCode::NOT_FOUND, "Proxy pool not found")
                }
                _ => Batch2::Fallback,
            },
            ByIdKind::Template(name) => match db.key_template_row_by_name(name) {
                Ok(ByIdRow::Found(row)) => match templates_mut::template_response(&row) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                },
                Ok(ByIdRow::NotFound) => {
                    Batch2::Deny(StatusCode::NOT_FOUND, "Templat tidak ditemukan")
                }
                _ => Batch2::Fallback,
            },
            ByIdKind::Combo(id) => match db.combo_row_by_id(id) {
                Ok(ByIdRow::Found(row)) => match batch57::combo_response(&row) {
                    Some(v) => Batch2::Allow(v, false),
                    None => Batch2::Fallback,
                },
                Ok(ByIdRow::NotFound) => Batch2::Deny(StatusCode::NOT_FOUND, "Combo not found"),
                _ => Batch2::Fallback,
            },
        }
    })
    .await
    .unwrap_or(Batch2::Fallback);
    match outcome {
        Batch2::Allow(v, _) => {
            let mut r = json_response(&v);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Reply(status, v) => {
            let mut r = json_response(&v);
            *r.status_mut() = status;
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Raw(status, body, headers) => {
            let mut r = Response::new(Body::from(body));
            *r.status_mut() = status;
            let h = r.headers_mut();
            for (name, value) in headers {
                if let Ok(v) = value.parse::<axum::http::HeaderValue>() {
                    h.insert(name, v);
                }
            }
            h.insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Deny(status, msg) => batch2_deny(status, msg),
        Batch2::DenyString(status, msg) => batch2_deny(status, &msg),
        Batch2::Fallback => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// /api/providers/:id/overrides — Batch #56 GET read-only
/// (settings.providerOverrides + builtinHeaders registry).
/// PUT mutasi dan method/varian lain tetap Node.
async fn provider_overrides_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    if !state.api_rust || *req.method() != axum::http::Method::GET {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let path = req.uri().path().to_string();
    let Some(rest) = path.strip_prefix("/api/providers/") else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    let Some(seg) = rest.strip_suffix("/overrides") else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    // Escape `%` rusak / hasil non-UTF8: Next melempar DecodeError
    // sebelum route handler -> fallback Node.
    let Some(id) = percent_decode_strict(seg) else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    if !id_mirrorable(&id) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && ["cookie", "x-9r-cli-token", "x-yur-public", "host", "origin"]
            .iter()
            .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if state.public_mode && headers.get("x-yur-public").and_then(|v| v.to_str().ok()) == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let local = is_local_request(peer, &headers);
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cli_token = headers
        .get("x-9r-cli-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Batch2 {
        let Some(db) = cached_readonly_db(&db_path) else {
            return Batch2::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return Batch2::Fallback;
        };
        if !raw.is_object() {
            return Batch2::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return Batch2::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return Batch2::Fallback,
        }
        match batch56::provider_overrides(&merged, &id) {
            Some(v) => Batch2::Allow(v, false),
            None => Batch2::Fallback,
        }
    })
    .await
    .unwrap_or(Batch2::Fallback);
    match outcome {
        Batch2::Allow(v, _) => {
            let mut r = json_response(&v);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Deny(status, msg) => batch2_deny(status, msg),
        Batch2::Fallback => proxy(State(state), ConnectInfo(peer), req).await,
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// /api/yur/traffic/:id — Batch #55 GET read-only Traffic
/// Inspector detail (`usage-<n>`, `details-<id>`, `routing-<n>`).
/// `stream` (SSE) dan varian lain tetap Node.
async fn traffic_id_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    if !state.api_rust {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/yur/traffic/").unwrap_or("");
    // Escape `%` rusak / hasil non-UTF8: Next melempar DecodeError sebelum
    // route handler -> fallback Node.
    let Some(id) = percent_decode_strict(seg) else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    if *req.method() != axum::http::Method::GET || id == "stream" || !id_mirrorable(&id) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header auth penting ganda / nilai non-UTF8: semantik
    // gabung/latin1 Node tidak dicerminkan -> fallback.
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && ["cookie", "x-9r-cli-token", "x-yur-public", "host", "origin"]
            .iter()
            .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if state.public_mode && headers.get("x-yur-public").and_then(|v| v.to_str().ok()) == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let local = is_local_request(peer, &headers);
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cli_token = headers
        .get("x-9r-cli-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Batch2 {
        let Some(db) = cached_readonly_db(&db_path) else {
            return Batch2::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return Batch2::Fallback;
        };
        if !raw.is_object() {
            return Batch2::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return Batch2::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return Batch2::Fallback,
        }
        match route_session_full(&db, cookie.as_deref(), data_dir.as_deref()) {
            RouteSession::Full => {}
            RouteSession::Unauthorized => {
                return Batch2::Deny(StatusCode::UNAUTHORIZED, onboarding::AUTH_REQUIRED)
            }
            RouteSession::MfaRequired => {
                return Batch2::Deny(StatusCode::FORBIDDEN, onboarding::MFA_REQUIRED)
            }
            RouteSession::Fallback => return Batch2::Fallback,
        }
        match batch55::detail_traffic(&db, &id) {
            batch55::DetailOutcome::Ok(v) => Batch2::Allow(v, false),
            batch55::DetailOutcome::BadRequest(msg) => {
                Batch2::DenyString(StatusCode::BAD_REQUEST, msg)
            }
            batch55::DetailOutcome::NotFound(msg) => Batch2::DenyString(StatusCode::NOT_FOUND, msg),
            batch55::DetailOutcome::ServerError => Batch2::Reply(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": batch55::DETAIL_ERROR }),
            ),
            batch55::DetailOutcome::Fallback => Batch2::Fallback,
        }
    })
    .await
    .unwrap_or(Batch2::Fallback);
    match outcome {
        Batch2::Allow(v, _) => {
            let mut r = json_response(&v);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Reply(status, v) => {
            let mut r = json_response(&v);
            *r.status_mut() = status;
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Raw(status, body, headers) => {
            let mut r = Response::new(Body::from(body));
            *r.status_mut() = status;
            let h = r.headers_mut();
            for (name, value) in headers {
                if let Ok(v) = value.parse::<axum::http::HeaderValue>() {
                    h.insert(name, v);
                }
            }
            h.insert("vary", "Origin".parse().unwrap());
            r
        }
        Batch2::Deny(status, msg) => batch2_deny(status, msg),
        Batch2::DenyString(status, msg) => batch2_deny(status, &msg),
        Batch2::Fallback => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// /api/keys/:id — PUT/DELETE batch #11, GET by id
/// batch #14; method lain tetap Node.
async fn key_id_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/keys/").unwrap_or("");
    let id = percent_decode(seg);
    if *req.method() == axum::http::Method::GET && id_mirrorable(&id) {
        return by_id_read(state, peer, req, ByIdKind::Key(id)).await;
    }
    let kind = match *req.method() {
        axum::http::Method::PUT => Some(KeyIdKind::Put(id.clone())),
        axum::http::Method::DELETE => Some(KeyIdKind::Delete(id.clone())),
        _ => None,
    };
    match kind {
        Some(kind) if id_mirrorable(&id) => keys_id_mutation(state, peer, req, kind).await,
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// /api/providers/:id — PUT/DELETE batch #12, GET by id
/// batch #14; subroute statis + method lain tetap Node.
async fn provider_id_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/providers/").unwrap_or("");
    let id = percent_decode(seg);
    let kind = match *req.method() {
        axum::http::Method::PUT => Some(ProviderIdKind::Put(id.clone())),
        axum::http::Method::DELETE => Some(ProviderIdKind::Delete(id.clone())),
        _ => None,
    };
    // Subroute statis Next menang atas [id]: PUT/DELETE
    // ke nama itu bukan toggle/hapus koneksi.
    let static_subroute = matches!(
        id.to_lowercase().as_str(),
        "client"
            | "import"
            | "kilo"
            | "model-sync"
            | "proxy-assignments"
            | "search-by-model"
            | "suggested-models"
            | "test-batch"
            | "validate"
            | "web-login"
    );
    if *req.method() == axum::http::Method::GET && !static_subroute && id_mirrorable(&id) {
        return by_id_read(state, peer, req, ByIdKind::Provider(id)).await;
    }
    match kind {
        Some(kind) if !static_subroute && id_mirrorable(&id) => {
            providers_id_mutation(state, peer, req, kind).await
        }
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// /api/provider-nodes/:id — PUT/DELETE batch #13;
/// subroute statis validate + method lain tetap Node.
async fn node_id_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/provider-nodes/").unwrap_or("");
    let id = percent_decode(seg);
    let kind = match *req.method() {
        axum::http::Method::PUT => Some(NodePoolIdKind::NodePut(id.clone())),
        axum::http::Method::DELETE => Some(NodePoolIdKind::NodeDelete(id.clone())),
        _ => None,
    };
    let static_subroute = id.eq_ignore_ascii_case("validate");
    let id_mirrorable = !id.is_empty() && !id.contains(['/', '\\', '\u{fffd}']);
    match kind {
        Some(kind) if !static_subroute && id_mirrorable => {
            nodes_pools_id_mutation(state, peer, req, kind).await
        }
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// /api/proxy-pools/:id — PUT/DELETE batch #13, GET by
/// id batch #14; subroute statis + method lain Node.
async fn pool_id_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/proxy-pools/").unwrap_or("");
    let id = percent_decode(seg);
    let kind = match *req.method() {
        axum::http::Method::PUT => Some(NodePoolIdKind::PoolPut(id.clone())),
        axum::http::Method::DELETE => Some(NodePoolIdKind::PoolDelete(id.clone())),
        _ => None,
    };
    let static_subroute = matches!(
        id.to_lowercase().as_str(),
        "cloudflare-deploy" | "deno-deploy" | "netlify-deploy" | "vercel-deploy"
    );
    if *req.method() == axum::http::Method::GET && !static_subroute && id_mirrorable(&id) {
        return by_id_read(state, peer, req, ByIdKind::Pool(id)).await;
    }
    match kind {
        Some(kind) if !static_subroute && id_mirrorable(&id) => {
            nodes_pools_id_mutation(state, peer, req, kind).await
        }
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// Batch API Rust #15: mutasi key-templates di belakang
/// YUR_API_RUST_WRITE=1 (docs/rust-key-templates-spec.md).
/// Urutan guard sama persis batch sebelumnya (CSRF ->
/// mode publik -> auth), TANPA syarat token invalidasi /
/// upstream loopback: route+repo JS tanpa audit/cache,
/// konsumen membaca DB segar, jadi tidak ada notify.
/// Budget-per-key tidak disentuh.
#[derive(Clone)]
enum TemplateKind {
    Create,
    Put(String),
    Delete(String),
}

type TemplateDecideFn = Box<
    dyn FnOnce(
            &yur_db::templates_writer::TemplateState,
        ) -> yur_db::templates_writer::TemplateDecision
        + Send,
>;

impl TemplateKind {
    fn fail_message(&self) -> &'static str {
        match self {
            TemplateKind::Create => "Failed to create key template",
            TemplateKind::Put(_) => "Failed to update key template",
            TemplateKind::Delete(_) => "Failed to delete key template",
        }
    }
}

async fn templates_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: TemplateKind,
) -> Response {
    if !state.api_rust || !state.api_rust_write {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header ganda guard/auth atau nilai non-UTF8:
    // semantik gabung/latin1 Node tidak dicerminkan.
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && [
            "sec-fetch-site",
            "origin",
            "host",
            "cookie",
            "x-9r-cli-token",
            "x-yur-public",
        ]
        .iter()
        .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let now = combos_mut::iso_from_ms(now_ms);
        // Klasifikasi + lookup writer per kind. POST:
        // validasi mendahului duplikat persis JS. PUT:
        // bentuk diserahkan ke decide (404 mendahului
        // parse). DELETE: body diabaikan persis JS.
        let (lookup, need_in_use, decide): (Vec<String>, bool, TemplateDecideFn) = match &kind {
            TemplateKind::Create => match templates_mut::post_shape(&bytes_for_task) {
                templates_mut::BodyOutcome::Fields(fields) => {
                    let lookup = vec![fields.name.clone()];
                    let new_id = combos_mut::uuid_v4();
                    (
                        lookup,
                        false,
                        Box::new(move |state| {
                            templates_mut::decide_post(state, &fields, &new_id, &now)
                        }),
                    )
                }
                templates_mut::BodyOutcome::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind.fail_message() }),
                        None,
                        false,
                    )
                }
                templates_mut::BodyOutcome::BadRequest(msg) => {
                    return MutOutcome::Done(400, serde_json::json!({ "error": msg }), None, false)
                }
                templates_mut::BodyOutcome::Fallback => return MutOutcome::Fallback,
            },
            TemplateKind::Put(name) => {
                let shape = templates_mut::put_shape(&bytes_for_task);
                if matches!(shape, templates_mut::BodyOutcome::Fallback) {
                    return MutOutcome::Fallback;
                }
                let mut lookup = vec![name.clone()];
                if let templates_mut::BodyOutcome::Fields(fields) = &shape {
                    if let Some(new_name) = &fields.name {
                        if new_name != name {
                            lookup.push(new_name.clone());
                        }
                    }
                }
                let segment = name.clone();
                (
                    lookup,
                    false,
                    Box::new(move |state| templates_mut::decide_put(state, &segment, &shape, &now)),
                )
            }
            TemplateKind::Delete(name) => {
                let segment = name.clone();
                (
                    vec![name.clone()],
                    true,
                    Box::new(move |state| templates_mut::decide_delete(state, &segment)),
                )
            }
        };
        let Some(mut writer) = yur_db::templates_writer::TemplateWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        match writer.mutate(&lookup, need_in_use, decide) {
            // Tanpa notify: tidak ada audit/cache Node
            // untuk route ini (spec).
            yur_db::templates_writer::TemplateWriteOutcome::Done(status, body) => {
                MutOutcome::Done(status, body, None, false)
            }
            yur_db::templates_writer::TemplateWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa fallback (POST bisa
            // menggandakan; PUT/DELETE idempoten — spec).
            yur_db::templates_writer::TemplateWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// Batch API Rust #16: PATCH/DELETE /api/pricing di
/// belakang YUR_API_RUST_WRITE=1 + token invalidasi +
/// upstream loopback (docs/rust-pricing-spec.md). Urutan
/// guard sama persis batch sebelumnya (CSRF -> mode
/// publik -> auth). Notify pricing-invalidate sesudah
/// COMMIT membersihkan cache getPricing Node 5 detik
/// persis invalidate() JS; tanpa kanal itu Node yang
/// menulis, bukan Rust diam-diam. Budget-per-key tidak
/// disentuh.
type PricingDecideFn = Box<
    dyn FnOnce(&[yur_db::pricing_writer::PricingRow]) -> yur_db::pricing_writer::PricingDecision
        + Send,
>;

#[derive(Clone, Copy)]
enum PricingKind {
    Patch,
    Delete,
}

impl PricingKind {
    fn fail_message(&self) -> &'static str {
        match self {
            PricingKind::Patch => "Failed to update pricing",
            PricingKind::Delete => "Failed to reset pricing",
        }
    }
}

async fn pricing_mutation(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    kind: PricingKind,
) -> Response {
    if !state.api_rust
        || !state.api_rust_write
        || state.invalidate_token.is_none()
        || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    // Header ganda guard/auth atau nilai non-UTF8:
    // semantik gabung/latin1 Node tidak dicerminkan.
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && [
            "sec-fetch-site",
            "origin",
            "host",
            "cookie",
            "x-9r-cli-token",
            "x-yur-public",
        ]
        .iter()
        .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(msg) =
        combos_mut::csrf_error(header("sec-fetch-site"), header("origin"), header("host"))
    {
        return batch2_deny(StatusCode::FORBIDDEN, msg);
    }
    if state.public_mode && header("x-yur-public") == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let declared_len = header("content-length").and_then(|v| v.trim().parse::<u64>().ok());
    if declared_len.is_some_and(|len| len > MUTATION_BODY_CAP as u64) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let local = is_local_request(peer, &headers);
    let cookie = header("cookie").map(str::to_string);
    let cli_token = header("x-9r-cli-token")
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let query = req.uri().query().map(str::to_string);
    let (parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, MUTATION_BODY_CAP + 1).await {
        Ok(bytes) if bytes.len() <= MUTATION_BODY_CAP => bytes,
        _ => return batch2_deny(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large"),
    };
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    let bytes_for_task = bytes.clone();
    let outcome = tokio::task::spawn_blocking(move || -> MutOutcome {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return MutOutcome::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return MutOutcome::Fallback;
        };
        if !raw.is_object() {
            return MutOutcome::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return MutOutcome::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return MutOutcome::Fallback,
        }
        drop(db);
        // PATCH: validasi route mendahului tulis persis JS.
        // DELETE: body diabaikan, query provider/model
        // nilai pertama menang persis URLSearchParams.
        let decide: PricingDecideFn = match kind {
            PricingKind::Patch => match pricing_mut::patch_shape(&bytes_for_task) {
                pricing_mut::PatchOutcome::Fields(fields) => {
                    Box::new(move |rows| pricing_mut::decide_patch(rows, &fields))
                }
                pricing_mut::PatchOutcome::Malformed => {
                    return MutOutcome::Done(
                        500,
                        serde_json::json!({ "error": kind.fail_message() }),
                        None,
                        false,
                    )
                }
                pricing_mut::PatchOutcome::BadRequest(msg) => {
                    return MutOutcome::Done(400, serde_json::json!({ "error": msg }), None, false)
                }
                pricing_mut::PatchOutcome::Fallback => return MutOutcome::Fallback,
            },
            PricingKind::Delete => {
                let provider = query_param(query.as_deref(), "provider");
                let model = query_param(query.as_deref(), "model");
                Box::new(move |rows| {
                    pricing_mut::decide_delete(rows, provider.as_deref(), model.as_deref())
                })
            }
        };
        let Some(mut writer) = yur_db::pricing_writer::PricingWriter::open(&db_path) else {
            return MutOutcome::Fallback;
        };
        match writer.mutate(decide) {
            yur_db::pricing_writer::PricingWriteOutcome::Done(status, body, notify) => {
                MutOutcome::Done(
                    status,
                    body,
                    notify.then_some(Notify::Pricing(pricing_mut::Invalidation)),
                    false,
                )
            }
            yur_db::pricing_writer::PricingWriteOutcome::Fallback => MutOutcome::Fallback,
            // Commit ambigu: tanpa fallback/notify (PATCH/
            // DELETE idempoten, retry aman — spec).
            yur_db::pricing_writer::PricingWriteOutcome::Ambiguous => MutOutcome::Done(
                500,
                serde_json::json!({ "error": kind.fail_message() }),
                None,
                false,
            ),
        }
    })
    .await
    .unwrap_or(MutOutcome::Fallback);
    finish_mutation(state, peer, parts, bytes, outcome).await
}

/// /api/key-templates/:name — GET batch #15 read-only
/// (flag API), PUT/DELETE mutasi (flag tulis); method
/// lain tetap Node. Nama ber-`%` = double-decode JS
/// (decodeURIComponent atas param Next) -> Node.
async fn template_name_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let path = req.uri().path().to_string();
    let seg = path.strip_prefix("/api/key-templates/").unwrap_or("");
    let name = percent_decode(seg);
    let name_mirrorable = id_mirrorable(&name) && !name.contains('%');
    if *req.method() == axum::http::Method::GET && name_mirrorable {
        return by_id_read(state, peer, req, ByIdKind::Template(name)).await;
    }
    let kind = match *req.method() {
        axum::http::Method::PUT => Some(TemplateKind::Put(name.clone())),
        axum::http::Method::DELETE => Some(TemplateKind::Delete(name.clone())),
        _ => None,
    };
    match kind {
        Some(kind) if name_mirrorable && name.encode_utf16().count() <= 4000 => {
            templates_mutation(state, peer, req, kind).await
        }
        _ => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// Batch API #23: GET /api/usage/stats + /api/usage/history
/// read-only aman via kanal state Node
/// (docs/rust-usage-stats-history-spec.md). Flag
/// YUR_API_RUST saja (bukan flag tulis), tanpa
/// notify/audit/tulis. Urutan: header ganda fallback ->
/// mode publik -> auth -> validasi period 400 (stats;
/// history query diabaikan) -> fetch state internal
/// (token state + upstream loopback saja) -> agregasi DB
/// read-only. Gagal/bentuk aneh di titik mana pun sebelum
/// jawab = fallback proxy request utuh ke Node.
async fn usage_stats_route(
    state: AppState,
    peer: SocketAddr,
    req: Request,
    is_history: bool,
) -> Response {
    if !state.api_rust || state.state_token.is_none() || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && ["cookie", "x-9r-cli-token", "x-yur-public", "host", "origin"]
            .iter()
            .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if state.public_mode && headers.get("x-yur-public").and_then(|v| v.to_str().ok()) == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let local = is_local_request(peer, &headers);
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cli_token = headers
        .get("x-9r-cli-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let query = req.uri().query().map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    enum Guarded {
        Period(String),
        Deny(StatusCode, &'static str),
        Fallback,
    }
    let guarded = tokio::task::spawn_blocking(move || -> Guarded {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return Guarded::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return Guarded::Fallback;
        };
        if !raw.is_object() {
            return Guarded::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => {}
            Guard::Deny => return Guarded::Deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
            Guard::Fallback => return Guarded::Fallback,
        }
        // Filter per key belum di-port ke Rust: keyId hadir
        // (kosong/berulang/ter-encode sekalipun) = fallback
        // utuh ke Node, jangan pernah balas stats global.
        if query_has_param(query.as_deref(), "keyId") {
            return Guarded::Fallback;
        }
        if is_history {
            return Guarded::Period("all".to_string());
        }
        let period = query_param(query.as_deref(), "period")
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "7d".to_string());
        if !matches!(
            period.as_str(),
            "today" | "24h" | "7d" | "30d" | "60d" | "all"
        ) {
            return Guarded::Deny(StatusCode::BAD_REQUEST, "Invalid period");
        }
        Guarded::Period(period)
    })
    .await
    .unwrap_or(Guarded::Fallback);
    let period = match guarded {
        Guarded::Period(p) => p,
        Guarded::Deny(status, msg) => return batch2_deny(status, msg),
        Guarded::Fallback => return proxy(State(state), ConnectInfo(peer), req).await,
    };
    // Fetch state in-memory Node: token state hanya ke
    // upstream loopback (dicek di atas), timeout 5 detik,
    // cap body 1 MiB, tanpa redirect (policy client).
    let Some(state_token) = state.state_token.clone() else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    let state_url = format!(
        "{}/api/yur/internal/usage-state",
        state.upstream.trim_end_matches('/')
    );
    let fetched = async {
        let resp = state
            .client
            .get(&state_url)
            .header("x-yur-internal-token", &state_token)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let mut body: Vec<u8> = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.ok()?;
            if body.len() + chunk.len() > 1024 * 1024 {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice::<serde_json::Value>(&body).ok()
    }
    .await;
    let Some(node_state) = fetched else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let Some(plan) = usage_stats::stats_plan(&period, usage::local_zone(), now_ms) else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    let db_path = state.db_path.clone();
    let period_for_task = period.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Option<serde_json::Value> {
        let db = yur_db::YurDb::open_readonly(&db_path).ok()?;
        let connections = db.stats_connection_rows().ok()??;
        let nodes = db.stats_node_rows().ok()??;
        let recent = db.usage_stats_recent_rows().ok()??;
        let last10 = db
            .usage_stats_last10_rows(&plan.last10_since, &plan.last10_until)
            .ok()??;
        let daily = match &plan.daily_cutoff {
            Some(cutoff) => Some(db.usage_daily_rows(cutoff.as_deref()).ok()??),
            None => None,
        };
        let overlay = match &plan.overlay_since {
            Some(since) => Some(db.usage_stats_overlay_rows(since).ok()??),
            None => None,
        };
        let live = match &plan.live_since {
            Some(since) => Some(db.usage_stats_live_rows(since).ok()??),
            None => None,
        };
        usage_stats::stats_response(&usage_stats::StatsInput {
            period: &period_for_task,
            now_ms,
            state: &node_state,
            connections: &connections,
            nodes: &nodes,
            recent: &recent,
            last10: &last10,
            daily: daily.as_deref(),
            overlay: overlay.as_deref(),
            live: live.as_deref(),
        })
    })
    .await
    .ok()
    .flatten();
    match outcome {
        Some(v) => {
            let mut r = json_response(&v);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        None => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// Batch API #26: GET /api/tunnel/status read-only aman
/// via kanal state Node (docs/rust-tunnel-status-spec.md).
/// Flag YUR_API_RUST saja (bukan flag tulis), tanpa
/// notify/audit/tulis. Urutan: header ganda (termasuk
/// x-yur-internal-token kiriman klien) fallback sebelum
/// publik -> mode publik 404 -> auth 401 (BUKAN
/// local-only: status tidak ada di LOCAL_ONLY_PATHS
/// dashboardGuard, hanya PROTECTED /api/tunnel) ->
/// fetch state internal (token state + upstream
/// loopback saja, timeout 5 dtk, cap 64 KiB, tanpa
/// redirect) -> assembly settings DB +
/// DATA_DIR/tunnel/state.json. Gagal/bentuk aneh/skew
/// di titik mana pun sebelum jawab = fallback proxy
/// request utuh ke Node (token internal klien dibuang
/// di proxy()).
async fn tunnel_status_route(state: AppState, peer: SocketAddr, req: Request) -> Response {
    if !state.api_rust || state.state_token.is_none() || !upstream_is_loopback_http(&state.upstream)
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    let headers = req.headers().clone();
    let headers_ok = headers.values().all(|v| v.to_str().is_ok())
        && [
            "cookie",
            "x-9r-cli-token",
            "x-yur-public",
            "host",
            "origin",
            "x-yur-internal-token",
        ]
        .iter()
        .all(|name| headers.get_all(*name).iter().count() <= 1);
    if !headers_ok {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if state.public_mode && headers.get("x-yur-public").and_then(|v| v.to_str().ok()) == Some("1") {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
    }
    let local = is_local_request(peer, &headers);
    let cookie = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let cli_token = headers
        .get("x-9r-cli-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_string);
    let db_path = state.db_path.clone();
    let data_dir = state.data_dir.clone();
    let headroom_url = state.headroom_url.clone();
    enum Guarded {
        Allow(serde_json::Value),
        Deny,
        Fallback,
    }
    let guarded = tokio::task::spawn_blocking(move || -> Guarded {
        let Ok(db) = yur_db::YurDb::open_readonly(&db_path) else {
            return Guarded::Fallback;
        };
        let Some(raw) = settings_raw_for_route(&db) else {
            return Guarded::Fallback;
        };
        if !raw.is_object() {
            return Guarded::Fallback;
        }
        let merged = api::merge_settings(&raw, &headroom_url);
        match guard_allows(
            &db,
            &merged,
            cli_token.as_deref(),
            cookie.as_deref(),
            local,
            data_dir.as_deref(),
        ) {
            Guard::Allow => Guarded::Allow(merged),
            Guard::Deny => Guarded::Deny,
            Guard::Fallback => Guarded::Fallback,
        }
    })
    .await
    .unwrap_or(Guarded::Fallback);
    let merged = match guarded {
        Guarded::Allow(merged) => merged,
        Guarded::Deny => return batch2_deny(StatusCode::UNAUTHORIZED, "Unauthorized"),
        Guarded::Fallback => return proxy(State(state), ConnectInfo(peer), req).await,
    };
    // Fetch snapshot probe Node: token state hanya ke
    // upstream loopback (dicek di atas), timeout 5
    // detik, cap 64 KiB, tanpa redirect (policy client).
    let Some(state_token) = state.state_token.clone() else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    let state_url = format!(
        "{}/api/yur/internal/tunnel-state",
        state.upstream.trim_end_matches('/')
    );
    let fetched = async {
        let resp = state
            .client
            .get(&state_url)
            .header("x-yur-internal-token", &state_token)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let mut body: Vec<u8> = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.ok()?;
            if body.len() + chunk.len() > tunnel_status::STATE_CAP_BYTES {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        tunnel_status::parse_node_state(&body)
    }
    .await;
    let Some(node_state) = fetched else {
        return proxy(State(state), ConnectInfo(peer), req).await;
    };
    let outcome = tokio::task::spawn_blocking(move || {
        tunnel_status::status_response(&merged, &node_state, pxpipe::data_dir_subset().as_deref())
    })
    .await
    .ok()
    .flatten();
    match outcome {
        Some(v) => {
            let mut r = json_response(&v);
            r.headers_mut().insert("vary", "Origin".parse().unwrap());
            r
        }
        None => proxy(State(state), ConnectInfo(peer), req).await,
    }
}

/// Path tak dikenal: varian batch -> proxy Node; selain itu 404.
async fn fallback_route(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let decoded = percent_decode(req.uri().path());
    if is_api_batch_path(&decoded) {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    error_response(StatusCode::NOT_FOUND, "not found")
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
    if path == "/api/tunnel/status" {
        // Batch #26: GET saja yang di-port; method lain
        // tetap Node.
        if method == axum::http::Method::GET {
            return tunnel_status_route(state, peer, req).await;
        }
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if path == "/api/usage/stats" || path == "/api/usage/history" {
        // Batch #23: GET saja yang di-port; method lain
        // tetap Node.
        if method == axum::http::Method::GET {
            return usage_stats_route(state, peer, req, path == "/api/usage/history").await;
        }
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if path == "/api/combos" && method == axum::http::Method::POST {
        return combos_mutation(state, peer, req, MutKind::Create).await;
    }
    if path == "/api/settings" && method == axum::http::Method::PATCH {
        return settings_mutation(state, peer, req).await;
    }
    if path == "/api/provider-nodes" && method == axum::http::Method::POST {
        return nodes_pools_mutation(state, peer, req, CreateKind::Node).await;
    }
    if path == "/api/proxy-pools" && method == axum::http::Method::POST {
        return nodes_pools_mutation(state, peer, req, CreateKind::Pool).await;
    }
    if path == "/api/keys" && method == axum::http::Method::POST {
        return keys_mutation(state, peer, req).await;
    }
    if path == "/api/providers" && method == axum::http::Method::POST {
        return providers_mutation(state, peer, req).await;
    }
    if path == "/api/models" && method == axum::http::Method::PUT {
        return models_list_mutation(state, peer, req).await;
    }
    if path == "/api/models/alias" && method == axum::http::Method::PUT {
        return models_mutation(state, peer, req, ModelsKind::AliasPut).await;
    }
    if path == "/api/models/alias" && method == axum::http::Method::DELETE {
        return models_mutation(state, peer, req, ModelsKind::AliasDelete).await;
    }
    if path == "/api/models/disabled" && method == axum::http::Method::POST {
        return models_mutation(state, peer, req, ModelsKind::DisabledPost).await;
    }
    if path == "/api/models/disabled" && method == axum::http::Method::DELETE {
        return models_mutation(state, peer, req, ModelsKind::DisabledDelete).await;
    }
    if path == "/api/key-templates" && method == axum::http::Method::POST {
        return templates_mutation(state, peer, req, TemplateKind::Create).await;
    }
    if path == "/api/pricing" && method == axum::http::Method::PATCH {
        return pricing_mutation(state, peer, req, PricingKind::Patch).await;
    }
    if path == "/api/pricing" && method == axum::http::Method::DELETE {
        return pricing_mutation(state, peer, req, PricingKind::Delete).await;
    }
    if path == "/api/models/pricing-summary" {
        // POST saja yang di-port; method lain (GET/HEAD/dst)
        // tetap Node, jangan jatuh ke handler batch #1.
        if method == axum::http::Method::POST {
            return pricing_summary(state, peer, req).await;
        }
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if !state.api_rust
        || !(method == axum::http::Method::GET
            || (path == "/api/health" && method == axum::http::Method::OPTIONS))
    {
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    // Batch #15/#16/#19/#20/#21 GET: header ganda/non-UTF8
    // fallback SEBELUM mode publik (Node menggabung
    // header ganda, x-yur-public ganda bukan "1" di
    // guard JS).
    if path == "/api/init"
        || path == "/api/yur/onboarding"
        || path == "/api/free-pool/catalog"
        || path == "/api/free-pool/sync"
        || path == "/api/free-pool/quota"
        || path == "/api/cli-tools/antigravity-mitm/alias"
        || path == "/api/auth/mfa/status"
        || path == "/api/key-templates"
        || path == "/api/models"
        || path == "/api/pricing"
        || path == "/api/usage/chart"
        || path == "/api/usage/request-details"
        || path == "/api/usage/export"
        || path == "/api/yur/traffic"
        || path == "/api/metrics"
        || path == "/api/auth/saml/metadata"
        || path == "/api/providers/web-login"
        || path == "/api/yur/fx-rate"
        || path == "/api/yur/savings"
        || path == "/api/usage/keys"
        || path == "/api/models/test"
        || path == "/api/cli-tools/hermes-profiles"
        || path == "/api/cli-tools/codex-profiles"
        || path == "/api/cli-tools/all-statuses"
        || path == "/api/cli-tools/claude-settings"
        || path == "/api/cli-tools/kilo-settings"
        || path == "/api/cli-tools/cline-settings"
        || path == "/api/cli-tools/droid-settings"
        || path == "/api/cli-tools/opencode-settings"
        || path == "/api/cli-tools/copilot-settings"
        || path == "/api/cli-tools/omp-settings"
        || path == "/api/cli-tools/smelt-settings"
        || path == "/api/cli-tools/crush-settings"
        || path == "/api/cli-tools/pi-settings"
        || path == "/api/cli-tools/devin-settings"
        || path == "/api/cli-tools/openclaw-settings"
        || path == "/api/cli-tools/codex-settings"
        || path == "/api/cli-tools/deepseek-tui-settings"
        || path == "/api/cli-tools/grok-build-settings"
        || path == "/api/cli-tools/hermes-settings"
        || path == "/api/cli-tools/cowork-settings"
        || path == "/api/cli-tools/codewhale-settings"
        || path == "/api/cli-tools/forge-settings"
        || path == "/api/cli-tools/jcode-settings"
        || path == "/api/yur/health"
        || path == "/api/yur/free-rankings"
        || path == "/api/yur/notifications"
        || path == "/api/yur/webhooks/test"
        || path == "/api/yur/security/rate-limit"
        || path == "/api/yur/security"
        || path == "/api/providers/client"
        || path == "/api/providers/model-sync"
        || path == "/api/yur/rtk/filters"
        || path == "/api/yur/routing/config"
        || path == "/api/yur/evals"
        || path == "/api/yur/routing/decisions"
        || path == "/api/yur/chat"
        || path == "/api/yur/route-explain"
        || path == "/api/yur/routing/autotune"
        || path == "/api/yur/routing/autopromote"
        || path == "/api/yur/routing/labels"
        || path == "/api/yur/routing/jobs"
        || path == "/api/pxpipe/stats"
        || path == "/api/pxpipe/logs"
        || path == "/api/headroom/extras"
        || path == "/api/translator/load"
        || path == "/api/tags"
        || path == "/api/providers/search-by-model"
        || path == "/api/combos/presets"
        || path == "/api/combos/health"
    {
        let headers = req.headers();
        let headers_ok = headers.values().all(|v| v.to_str().is_ok())
            && ["cookie", "x-9r-cli-token", "x-yur-public", "host", "origin"]
                .iter()
                .all(|name| headers.get_all(*name).iter().count() <= 1);
        if !headers_ok {
            return proxy(State(state), ConnectInfo(peer), req).await;
        }
    }
    // Mode publik (dashboardGuard PUBLIC_MODE_PATHS): jalur publik
    // hanya health+version; batch lain 404, termasuk batch #1
    // auth/status + require-login.
    if state.public_mode
        && req
            .headers()
            .get("x-yur-public")
            .and_then(|v| v.to_str().ok())
            == Some("1")
        && path != "/api/health"
        && path != "/api/version"
    {
        return batch2_deny(StatusCode::NOT_FOUND, "Not found");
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
    if path == "/api/init" {
        // Batch #49: route.js mengembalikan teks statis
        // "Initialized" 200 (tanpa auth; PUBLIC_API_PATHS).
        let mut r = Response::new(Body::from("Initialized"));
        *r.status_mut() = StatusCode::OK;
        let h = r.headers_mut();
        h.insert("content-type", "text/plain;charset=UTF-8".parse().unwrap());
        h.insert("vary", "Origin".parse().unwrap());
        return r;
    }
    if path == "/api/auth/saml/metadata" && method == axum::http::Method::GET {
        // Batch #54: metadata SAML publik (PUBLIC_API_PATHS
        // prefix /api/auth/saml). Hanya 404 saml_not_configured
        // yang di-port; configured tetap Node
        // (generateSamlMetadata). Method selain GET tetap
        // Node (405/OPTIONS ditentukan upstream).
        let db_path = state.db_path.clone();
        let headroom_url = state.headroom_url.clone();
        let not_configured = tokio::task::spawn_blocking(move || -> Option<bool> {
            let db = cached_readonly_db(&db_path)?;
            let raw = settings_raw_for_route(&db)?;
            batch54::saml_not_configured(&raw, &headroom_url)
        })
        .await
        .ok()
        .flatten();
        if not_configured == Some(true) {
            let mut r = Response::new(Body::from(batch54::SAML_NOT_CONFIGURED_BODY));
            *r.status_mut() = StatusCode::NOT_FOUND;
            let h = r.headers_mut();
            h.insert("content-type", "application/xml".parse().unwrap());
            h.insert("cache-control", "no-cache".parse().unwrap());
            h.insert("vary", "Origin".parse().unwrap());
            return r;
        }
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if path == "/api/headroom/extras"
        && query_param(req.uri().query(), "log").as_deref() != Some("1")
    {
        // Batch #25: extras tanpa log=1 persis tetap
        // Node (exec python/pip), bukan Rust.
        return proxy(State(state), ConnectInfo(peer), req).await;
    }
    if API_BATCH2_PATHS.contains(&path.as_str()) {
        return api_batch2(state, peer, req).await;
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
        let settings = settings_obj_for_route(&db)?;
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
    fn percent_decode_strict_escape_rusak() {
        assert_eq!(percent_decode_strict("%C3%A9").as_deref(), Some("é"));
        assert_eq!(percent_decode_strict("usage-1").as_deref(), Some("usage-1"));
        assert_eq!(
            percent_decode_strict("%75sage-1").as_deref(),
            Some("usage-1")
        );
        assert_eq!(percent_decode_strict("%ZZ"), None);
        assert_eq!(percent_decode_strict("usage-%ZZ"), None);
        assert_eq!(percent_decode_strict("%a"), None);
        assert_eq!(percent_decode_strict("%"), None);
        assert_eq!(percent_decode_strict("%FF"), None);
        assert_eq!(percent_decode_strict("%E0%80%80"), None);
        assert_eq!(percent_decode_strict("a+b"), Some("a+b".to_string()));
    }

    #[test]
    fn percent_decode_byte_aman_non_ascii() {
        assert_eq!(percent_decode("%C3%A9"), "é");
        assert_eq!(percent_decode("%aé"), "%aé");
        assert_eq!(percent_decode("%zz"), "%zz");
        assert_eq!(percent_decode("%"), "%");
        assert_eq!(percent_decode("%a"), "%a");
        assert_eq!(percent_decode("/api/yur/%63hat"), "/api/yur/chat");
        assert_eq!(percent_decode("a+b"), "a+b");
    }

    #[test]
    fn query_has_param_detects_key_id_variants() {
        assert!(!query_has_param(None, "keyId"));
        assert!(!query_has_param(Some("period=7d"), "keyId"));
        assert!(query_has_param(Some("keyId=a"), "keyId"));
        assert!(query_has_param(Some("keyId="), "keyId"));
        assert!(query_has_param(Some("keyId"), "keyId"));
        assert!(query_has_param(Some("keyId=a&keyId=b"), "keyId"));
        assert!(query_has_param(Some("period=7d&%6BeyId=a"), "keyId"));
        assert!(query_has_param(Some("period=7d&keyId%5B%5D=a"), "keyId[]"));
        assert!(!query_has_param(Some("period=7d&keyPrefix=a"), "keyId"));
    }

    #[test]
    fn proxy_path_exact_v1() {
        assert_eq!(strip_nul("a\0b\0"), "ab");
        assert_eq!(strip_nul("polos"), "polos");
        assert_eq!(strip_nul("\0"), "");
        assert!(is_proxy_path("/v1"));
        assert!(is_proxy_path("/v1/"));
        assert!(is_proxy_path("/v1/chat/completions"));
        assert!(!is_proxy_path("/v1foo"));
        // Batch #5+#11: /api/keys dan /api/keys/:id path
        // batch (fallback Node boleh), segmen tambahan dan
        // backslash traversal bukan.
        assert!(is_proxy_path("/api/keys"));
        assert!(is_proxy_path("/api/keys/abc"));
        assert!(is_proxy_path("/API/KEYS/abc"));
        assert!(is_proxy_path("/api/keys/abc/"));
        assert!(is_proxy_path("/api/keys/abc/def"));
        assert!(!is_proxy_path(r"/api/keys/..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/keys/%2e%2e%5csettings"
        )));
        assert!(!is_proxy_path(r"/api/combos/..\settings"));
        // Batch #12: /api/providers/:id sama.
        assert!(is_proxy_path("/api/providers/abc"));
        assert!(is_proxy_path("/API/PROVIDERS/abc"));
        assert!(is_proxy_path("/api/providers/abc/"));
        assert!(is_proxy_path("/api/providers/abc/models"));
        // Batch #58: /api/providers/client statis + traversal.
        assert!(is_proxy_path("/api/providers/client"));
        assert!(is_proxy_path("/API/PROVIDERS/client"));
        assert!(!is_proxy_path(r"/api/providers/..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/providers/%2e%2e%5csettings"
        )));
        // Batch #15: /api/key-templates + /:name sama.
        assert!(is_proxy_path("/api/key-templates"));
        assert!(is_proxy_path("/api/key-templates/alpha"));
        assert!(is_proxy_path("/API/KEY-TEMPLATES/alpha"));
        assert!(is_proxy_path("/api/key-templates/alpha/"));
        assert!(is_proxy_path("/api/key-templates/alpha/extra"));
        assert!(!is_proxy_path(r"/api/key-templates/..\settings"));
        // Batch #16: /api/pricing + subpath fallback Node.
        assert!(is_proxy_path("/api/pricing"));
        assert!(is_proxy_path("/API/PRICING"));
        assert!(is_proxy_path("/api/pricing/"));
        assert!(is_proxy_path("/api/pricing/defaults"));
        assert!(!is_proxy_path(r"/api/pricing/..\settings"));
        // Batch #20: /api/models/test + subpath fallback
        // Node; catalog-sync BUKAN path batch (state
        // in-memory Node, tidak didaftarkan).
        assert!(is_proxy_path("/api/models/test"));
        assert!(is_proxy_path("/API/MODELS/TEST"));
        assert!(is_proxy_path("/api/models/test/"));
        assert!(is_proxy_path("/api/models/test/extra"));
        assert!(!is_proxy_path(r"/api/models/test/..\settings"));
        assert!(!is_proxy_path("/api/models/catalog-sync"));
        // Batch #22: /api/models persis + varian fallback
        // Node; subpath tak dikenal tetap bukan batch.
        assert!(is_proxy_path("/api/models"));
        assert!(is_proxy_path("/API/MODELS"));
        assert!(is_proxy_path("/api/models/"));
        assert!(!is_proxy_path("/api/models/extra"));
        assert!(!is_proxy_path(r"/api/models/..\settings"));
        // Batch #21: /api/usage/request-details + subpath
        // fallback Node; export = batch #54.
        assert!(is_proxy_path("/api/usage/request-details"));
        assert!(is_proxy_path("/API/USAGE/REQUEST-DETAILS"));
        assert!(is_proxy_path("/api/usage/request-details/"));
        assert!(is_proxy_path("/api/usage/request-details/extra"));
        assert!(!is_proxy_path(r"/api/usage/request-details/..\settings"));
        // Batch #54: export + saml metadata + web-login + fx-rate.
        assert!(is_proxy_path("/api/usage/export"));
        assert!(is_proxy_path("/API/USAGE/EXPORT"));
        assert!(is_proxy_path("/api/usage/export/"));
        assert!(is_proxy_path("/api/auth/saml/metadata"));
        assert!(is_proxy_path("/api/auth/saml/metadata/"));
        assert!(is_proxy_path("/api/providers/web-login"));
        assert!(is_proxy_path("/api/providers/web-login/"));
        assert!(is_proxy_path("/api/yur/fx-rate"));
        assert!(is_proxy_path("/API/YUR/FX-RATE/"));
        assert!(!is_proxy_path(r"/api/usage/export/..\settings"));
        // Batch #55: traffic + subpath/stream fallback Node.
        assert!(is_proxy_path("/api/yur/traffic"));
        assert!(is_proxy_path("/API/YUR/TRAFFIC"));
        assert!(is_proxy_path("/api/yur/traffic/"));
        assert!(is_proxy_path("/api/yur/traffic/stream"));
        assert!(is_proxy_path("/api/yur/traffic/usage-1"));
        assert!(is_proxy_path("/api/yur/traffic/stream/extra"));
        assert!(!is_proxy_path(r"/api/yur/traffic/..\settings"));
        // Batch #56: metrics + overrides subpath fallback Node.
        assert!(is_proxy_path("/api/metrics"));
        assert!(is_proxy_path("/API/METRICS"));
        assert!(is_proxy_path("/api/metrics/"));
        assert!(is_proxy_path("/api/metrics/extra"));
        assert!(!is_proxy_path(r"/api/metrics/..\settings"));
        // Batch #57: savings + subpath fallback Node.
        assert!(is_proxy_path("/api/yur/savings"));
        assert!(is_proxy_path("/API/YUR/SAVINGS"));
        assert!(is_proxy_path("/api/yur/savings/"));
        assert!(is_proxy_path("/api/yur/savings/extra"));
        assert!(!is_proxy_path(r"/api/yur/savings/..\settings"));
        assert!(is_proxy_path("/api/providers/cc/overrides"));
        assert!(is_proxy_path("/API/PROVIDERS/cc/OVERrides"));
        assert!(is_proxy_path("/api/providers/cc/overrides/"));
        assert!(!is_proxy_path(r"/api/providers/cc/..\settings"));
        // Batch #23: usage/stats + usage/history persis +
        // subpath fallback Node; stream + internal state
        // BUKAN path batch (klien tidak bisa mencapainya).
        assert!(is_proxy_path("/api/usage/stats"));
        assert!(is_proxy_path("/API/USAGE/STATS"));
        assert!(is_proxy_path("/api/usage/stats/"));
        assert!(is_proxy_path("/api/usage/history"));
        assert!(is_proxy_path("/api/usage/history/extra"));
        assert!(!is_proxy_path(r"/api/usage/stats\..\settings"));
        // Batch usage-by-key: /api/usage/keys persis + varian/
        // subpath fallback Node; traversal bukan.
        assert!(is_proxy_path("/api/usage/keys"));
        assert!(is_proxy_path("/API/USAGE/KEYS"));
        assert!(is_proxy_path("/api/usage/keys/"));
        assert!(is_proxy_path("/api/usage/keys/extra"));
        assert!(!is_proxy_path(r"/api/usage/keys\..\settings"));
        // Batch #24: cli-tools profiles persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/hermes-profiles"));
        assert!(is_proxy_path("/API/CLI-TOOLS/HERMES-PROFILES/"));
        assert!(is_proxy_path("/api/cli-tools/codex-profiles/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/codex-profiles\..\settings"));
        // Batch #36: kilo-settings + cline-settings persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/kilo-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/KILO-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/kilo-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/kilo-settings\..\settings"));
        assert!(is_proxy_path("/api/cli-tools/cline-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/CLINE-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/cline-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/cline-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/kilo-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/cline-settings/%2e%2e/settings"
        )));
        // Batch #37: droid-settings + opencode-settings persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/droid-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/DROID-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/droid-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/droid-settings\..\settings"));
        assert!(is_proxy_path("/api/cli-tools/opencode-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/OPENCODE-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/opencode-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/opencode-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/opencode-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/droid-settings/%2e%2e/settings"
        )));
        // Batch #38: copilot-settings persis + varian/subpath
        // fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/copilot-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/COPILOT-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/copilot-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/copilot-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/copilot-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/copilot-settings/%2e%2e/settings"
        )));
        // Batch #39: omp-settings + smelt-settings persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/omp-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/OMP-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/omp-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/omp-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/omp-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/omp-settings/%2e%2e/settings"
        )));
        assert!(is_proxy_path("/api/cli-tools/smelt-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/SMELT-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/smelt-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/smelt-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/smelt-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/smelt-settings/%2e%2e/settings"
        )));
        // Batch #40: crush-settings + pi-settings persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/crush-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/CRUSH-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/crush-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/crush-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/crush-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/crush-settings/%2e%2e/settings"
        )));
        assert!(is_proxy_path("/api/cli-tools/pi-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/PI-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/pi-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/pi-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/pi-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/pi-settings/%2e%2e/settings"
        )));
        // Batch #41: devin-settings + openclaw-settings persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/devin-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/DEVIN-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/devin-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/devin-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/devin-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/devin-settings/%2e%2e/settings"
        )));
        assert!(is_proxy_path("/api/cli-tools/openclaw-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/OPENCLAW-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/openclaw-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/openclaw-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/openclaw-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/openclaw-settings/%2e%2e/settings"
        )));
        // Batch #42: codex-settings + deepseek-tui-settings persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/codex-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/CODEX-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/codex-settings/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/codex-settings\..\settings"));
        assert!(!is_proxy_path("/api/cli-tools/codex-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/codex-settings/%2e%2e/settings"
        )));
        assert!(is_proxy_path("/api/cli-tools/deepseek-tui-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/DEEPSEEK-TUI-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/deepseek-tui-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/deepseek-tui-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/deepseek-tui-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/deepseek-tui-settings/%2e%2e/settings"
        )));
        // Batch #43: grok-build-settings persis + varian/subpath
        // fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/grok-build-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/GROK-BUILD-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/grok-build-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/grok-build-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/grok-build-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/grok-build-settings/%2e%2e/settings"
        )));
        // Batch #45: cowork-settings persis + varian/subpath
        // fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/cowork-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/COWORK-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/cowork-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/cowork-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/cowork-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/cowork-settings/%2e%2e/settings"
        )));
        // Batch #46: codewhale/forge/jcode-settings persis +
        // varian/subpath fallback, traversal bukan.
        for name in ["codewhale", "forge", "jcode"] {
            let path = format!("/api/cli-tools/{name}-settings");
            assert!(is_proxy_path(&path));
            assert!(is_proxy_path(&format!(
                "/API/CLI-TOOLS/{}-SETTINGS/",
                name.to_uppercase()
            )));
            assert!(is_proxy_path(&format!("{path}/extra")));
            assert!(!is_proxy_path(&format!(
                r"/api/cli-tools/{name}-settings\..\settings"
            )));
            assert!(!is_proxy_path(&format!(
                "/api/cli-tools/{name}-settings-other"
            )));
            assert!(!is_proxy_path(&percent_decode(&format!(
                "{path}/%2e%2e/settings"
            ))));
        }
        // Batch #44: hermes-settings persis + varian/subpath
        // fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/hermes-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/HERMES-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/hermes-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/hermes-settings\..\settings"
        ));
        assert!(!is_proxy_path("/api/cli-tools/hermes-settings-other"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/hermes-settings/%2e%2e/settings"
        )));
        // Batch #48: translator/load persis + varian/subpath
        // fallback, traversal/tetangga bukan.
        assert!(is_proxy_path("/api/translator/load"));
        assert!(is_proxy_path("/API/TRANSLATOR/LOAD/"));
        assert!(is_proxy_path("/api/translator/load/extra"));
        assert!(!is_proxy_path(r"/api/translator/load\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/translator/load/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/translator/load-other"));
        assert!(!is_proxy_path("/api/translator/save"));
        // Batch #49: init + yur/onboarding persis + varian/subpath
        // fallback, traversal/tetangga bukan.
        assert!(is_proxy_path("/api/init"));
        assert!(is_proxy_path("/API/INIT/"));
        assert!(is_proxy_path("/api/init/extra"));
        assert!(!is_proxy_path(r"/api/init\..\settings"));
        assert!(!is_proxy_path(&percent_decode("/api/init/%2e%2e/settings")));
        assert!(!is_proxy_path("/api/init-other"));
        assert!(is_proxy_path("/api/yur/onboarding"));
        assert!(is_proxy_path("/API/YUR/ONBOARDING/"));
        assert!(is_proxy_path("/api/yur/onboarding/extra"));
        assert!(!is_proxy_path(r"/api/yur/onboarding\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/onboarding/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/onboarding-other"));
        // Batch #47: all-statuses persis + varian/subpath
        // fallback, traversal/tetangga bukan.
        assert!(is_proxy_path("/api/cli-tools/all-statuses"));
        assert!(is_proxy_path("/API/CLI-TOOLS/ALL-STATUSES/"));
        assert!(is_proxy_path("/api/cli-tools/all-statuses/extra"));
        assert!(!is_proxy_path(r"/api/cli-tools/all-statuses\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/cli-tools/all-statuses/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/cli-tools/all-statuses-other"));
        // Batch #29: claude-settings + yur/health persis +
        // varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/claude-settings"));
        assert!(is_proxy_path("/API/CLI-TOOLS/CLAUDE-SETTINGS/"));
        assert!(is_proxy_path("/api/cli-tools/claude-settings/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/claude-settings\..\settings"
        ));
        assert!(is_proxy_path("/api/yur/health"));
        assert!(is_proxy_path("/API/YUR/HEALTH/"));
        assert!(is_proxy_path("/api/yur/health/extra"));
        assert!(!is_proxy_path(r"/api/yur/health\..\settings"));
        // Batch #59: free-rankings persis + varian/subpath
        // fallback, traversal bukan; tetangga tidak.
        assert!(is_proxy_path("/api/yur/free-rankings"));
        assert!(is_proxy_path("/API/YUR/FREE-RANKINGS/"));
        assert!(is_proxy_path("/api/yur/free-rankings/extra"));
        assert!(!is_proxy_path(r"/api/yur/free-rankings\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/free-rankings/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/free-rankings-other"));
        // Batch #60: combos/health persis + varian/subpath fallback,
        // traversal bukan; tetangga tidak.
        assert!(is_proxy_path("/api/combos/health"));
        assert!(is_proxy_path("/API/COMBOS/HEALTH/"));
        assert!(is_proxy_path("/api/combos/health/extra"));
        assert!(!is_proxy_path(r"/api/combos/health\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/combos/health/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/combos-health"));
        // Batch #30: notifications + rtk/filters persis +
        // varian/subpath fallback, traversal bukan; tetangga tetap bukan.
        assert!(is_proxy_path("/api/yur/notifications"));
        assert!(is_proxy_path("/API/YUR/NOTIFICATIONS/"));
        assert!(is_proxy_path("/api/yur/notifications/extra"));
        assert!(!is_proxy_path(r"/api/yur/notifications\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/notifications/%2e%2e/settings"
        )));
        assert!(is_proxy_path("/api/yur/rtk/filters"));
        assert!(is_proxy_path("/API/YUR/RTK/FILTERS/"));
        assert!(is_proxy_path("/api/yur/rtk/filters/extra"));
        assert!(!is_proxy_path(r"/api/yur/rtk/filters\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/rtk/filters/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/rtk/other"));
        assert!(!is_proxy_path("/api/yur/notifications-other"));
        // Batch #31: routing/config + evals persis +
        // varian/subpath fallback, traversal bukan; tetangga
        // (mis. routing/ladder) tetap bukan path batch.
        assert!(is_proxy_path("/api/yur/routing/config"));
        assert!(is_proxy_path("/API/YUR/ROUTING/CONFIG/"));
        assert!(is_proxy_path("/api/yur/routing/config/extra"));
        assert!(!is_proxy_path(r"/api/yur/routing/config\..\settings"));
        assert!(is_proxy_path("/api/yur/evals"));
        assert!(is_proxy_path("/API/YUR/EVALS/"));
        assert!(is_proxy_path("/api/yur/evals/extra"));
        assert!(!is_proxy_path(r"/api/yur/evals\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/evals/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/routing/ladder"));
        assert!(!is_proxy_path("/api/yur/evals-other"));
        // Batch #51: routing/labels + routing/jobs persis +
        // varian/subpath fallback, traversal bukan; tetangga
        // tetap bukan path batch.
        assert!(is_proxy_path("/api/yur/routing/labels"));
        assert!(is_proxy_path("/API/YUR/ROUTING/LABELS/"));
        assert!(is_proxy_path("/api/yur/routing/labels/extra"));
        assert!(!is_proxy_path(r"/api/yur/routing/labels\..\settings"));
        assert!(is_proxy_path("/api/yur/routing/jobs"));
        assert!(is_proxy_path("/API/YUR/ROUTING/JOBS/"));
        assert!(is_proxy_path("/api/yur/routing/jobs/extra"));
        assert!(!is_proxy_path(r"/api/yur/routing/jobs\..\settings"));
        assert!(!is_proxy_path("/api/yur/routing/labels-other"));
        assert!(!is_proxy_path("/api/yur/routing/jobs-other"));
        // Batch #52: mitm alias + mfa status + free-pool quota
        // persis + varian/subpath fallback, traversal bukan.
        assert!(is_proxy_path("/api/cli-tools/antigravity-mitm/alias"));
        assert!(is_proxy_path("/API/CLI-TOOLS/ANTIGRAVITY-MITM/ALIAS/"));
        assert!(is_proxy_path("/api/cli-tools/antigravity-mitm/alias/extra"));
        assert!(!is_proxy_path(
            r"/api/cli-tools/antigravity-mitm/alias\..\settings"
        ));
        assert!(is_proxy_path("/api/auth/mfa/status"));
        assert!(is_proxy_path("/API/AUTH/MFA/STATUS/"));
        assert!(is_proxy_path("/api/auth/mfa/status/extra"));
        assert!(!is_proxy_path(r"/api/auth/mfa/status\..\settings"));
        assert!(is_proxy_path("/api/free-pool/quota"));
        assert!(is_proxy_path("/API/FREE-POOL/QUOTA/"));
        assert!(is_proxy_path("/api/free-pool/quota/extra"));
        assert!(!is_proxy_path(r"/api/free-pool/quota\..\settings"));
        assert!(!is_proxy_path(
            "/api/cli-tools/antigravity-mitm/alias-other"
        ));
        assert!(!is_proxy_path("/api/auth/mfa/status-other"));
        assert!(!is_proxy_path("/api/free-pool/quota-other"));
        // Batch #32: routing/decisions + chat persis +
        // varian/subpath fallback, traversal bukan; tiang
        // tetangga tetap bukan path batch.
        assert!(is_proxy_path("/api/yur/routing/decisions"));
        assert!(is_proxy_path("/API/YUR/ROUTING/DECISIONS/"));
        assert!(is_proxy_path("/api/yur/routing/decisions/extra"));
        assert!(!is_proxy_path(r"/api/yur/routing/decisions\..\settings"));
        assert!(is_proxy_path("/api/yur/chat"));
        assert!(is_proxy_path("/API/YUR/CHAT/"));
        assert!(is_proxy_path("/api/yur/chat/extra"));
        assert!(!is_proxy_path(r"/api/yur/chat\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/chat/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/chat-other"));
        // Batch #34: routing/autotune persis + varian/subpath fallback,
        // traversal bukan.
        assert!(is_proxy_path("/api/yur/routing/autotune"));
        assert!(is_proxy_path("/API/YUR/ROUTING/AUTOTUNE/"));
        assert!(is_proxy_path("/api/yur/routing/autotune/extra"));
        assert!(!is_proxy_path(r"/api/yur/routing/autotune\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/routing/autotune/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/routing/autotune-other"));
        // Batch #35: routing/autopromote persis + varian/subpath fallback,
        // traversal bukan; tetangga tetap bukan.
        assert!(is_proxy_path("/api/yur/routing/autopromote"));
        assert!(is_proxy_path("/API/YUR/ROUTING/AUTOPROMOTE/"));
        assert!(is_proxy_path("/api/yur/routing/autopromote/extra"));
        assert!(!is_proxy_path(r"/api/yur/routing/autopromote\..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/yur/routing/autopromote/%2e%2e/settings"
        )));
        assert!(!is_proxy_path("/api/yur/routing/autopromote-other"));
        // Batch #25: pxpipe stats/logs + headroom
        // extras persis + varian/subpath fallback;
        // headroom-status/pxpipe-status bukan.
        assert!(is_proxy_path("/api/pxpipe/stats"));
        assert!(is_proxy_path("/API/PXPIPE/LOGS/"));
        assert!(is_proxy_path("/api/headroom/extras/extra"));
        assert!(!is_proxy_path(r"/api/pxpipe/stats\..\settings"));
        // Batch #26: tunnel/status persis + varian/
        // subpath fallback Node; enable/disable/
        // tailscale-* + internal tunnel-state BUKAN
        // path batch (404 sidecar, klien tidak bisa
        // mencapai kanal internal).
        assert!(is_proxy_path("/api/tunnel/status"));
        assert!(is_proxy_path("/API/TUNNEL/STATUS/"));
        assert!(is_proxy_path("/api/tunnel/status/extra"));
        assert!(!is_proxy_path(r"/api/tunnel/status\..\settings"));
        assert!(!is_proxy_path("/api/tunnel/enable"));
        assert!(!is_proxy_path("/api/tunnel/disable"));
        assert!(!is_proxy_path("/api/tunnel/tailscale-enable"));
        assert!(!is_proxy_path("/api/tunnel/tailscale-disable"));
        assert!(!is_proxy_path("/api/tunnel/tailscale-check"));
        assert!(!is_proxy_path("/api/tunnel/tailscale-install"));
        assert!(!is_proxy_path("/api/yur/internal/tunnel-state"));
        assert!(!is_proxy_path("/api/headroom/status"));
        assert!(!is_proxy_path("/api/pxpipe/status"));
        assert!(!is_proxy_path("/api/usage/stream"));
        assert!(!is_proxy_path("/api/yur/internal/usage-state"));
        // Batch #13: /api/provider-nodes/:id + proxy-pools/:id sama.
        assert!(is_proxy_path("/api/provider-nodes/abc"));
        assert!(is_proxy_path("/API/PROVIDER-NODES/abc"));
        assert!(is_proxy_path("/api/proxy-pools/abc/"));
        assert!(is_proxy_path("/api/proxy-pools/abc/test"));
        assert!(!is_proxy_path(r"/api/provider-nodes/..\settings"));
        assert!(!is_proxy_path(r"/api/proxy-pools/..\settings"));
        assert!(!is_proxy_path(&percent_decode(
            "/api/providers/%2e%2e%5csettings"
        )));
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
    fn upstream_loopback_untuk_token_invalidasi() {
        assert!(upstream_is_loopback_http("http://127.0.0.1:20129"));
        assert!(upstream_is_loopback_http("http://localhost:20129/"));
        assert!(upstream_is_loopback_http("http://[::1]:20129"));
        assert!(!upstream_is_loopback_http("https://127.0.0.1:20129"));
        assert!(!upstream_is_loopback_http("http://192.168.1.5:20129"));
        assert!(!upstream_is_loopback_http("http://evil.example"));
        assert!(!upstream_is_loopback_http("http://127.0.0.1@evil.example"));
        assert!(!upstream_is_loopback_http("http://127.0.0.1:20129?x=1"));
        assert!(!upstream_is_loopback_http("127.0.0.1:20129"));
        // Backslash mengecoh authority versi kita vs WHATWG.
        assert!(!upstream_is_loopback_http(
            "http://evil.example\\@127.0.0.1"
        ));
        assert!(!upstream_is_loopback_http("http://127.0.0.1:abc"));
        assert!(!upstream_is_loopback_http("http://127.0.0.1:"));
        // Endpoint internal tidak bisa dicapai klien lewat proxy.
        assert!(!is_proxy_path("/api/yur/internal/combo-invalidate"));
        assert!(!is_proxy_path("/api/yur/internal/settings-invalidate"));
        assert!(!is_proxy_path("/api/yur/internal/provider-node-invalidate"));
        assert!(!is_proxy_path("/api/yur/internal/api-key-invalidate"));
        assert!(!is_proxy_path("/api/yur/internal/connection-invalidate"));
        assert!(!is_proxy_path("/api/yur/internal/pricing-invalidate"));
        assert!(!is_proxy_path("/api/yur/internal/models-invalidate"));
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
