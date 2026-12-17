//! Sajian dashboard statis ter-embed (tahap 6 langkah pertama).
//! Branding tetap: logo Y biru #2F6BFF, maskot hime hairpin pink
//! #FFA8C5 (placeholder di bawah memakai keduanya; dashboard asli
//! membawa asetnya sendiri dari public/).

include!(concat!(env!("OUT_DIR"), "/embedded.rs"));

/// Placeholder bila binary dibangun tanpa dashboard
/// (`npm run build:v2` belum jalan): tetap berbranding, menjelaskan
/// keadaan, tidak pernah halaman kosong/404 membingungkan.
pub const PLACEHOLDER_HTML: &str = r##"<!doctype html>
<html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>YurRouter</title>
<style>body{font-family:system-ui,sans-serif;background:#0b1220;color:#e8eefc;
display:grid;place-items:center;min-height:100vh;margin:0}
.card{text-align:center;padding:2rem}.hairpin{color:#FFA8C5}</style></head>
<body><div class="card">
<svg width="72" height="72" viewBox="0 0 64 64" fill="none" aria-label="YurRouter">
<path d="M15 15 L32 33" stroke="#2F6BFF" stroke-width="7" stroke-linecap="round"/>
<path d="M49 15 L32 33" stroke="#2F6BFF" stroke-width="7" stroke-linecap="round"/>
<path d="M32 33 L32 49" stroke="#2F6BFF" stroke-width="7" stroke-linecap="round"/>
<circle cx="15" cy="15" r="6" fill="#2F6BFF"/><circle cx="49" cy="15" r="6" fill="#2F6BFF"/>
<circle cx="32" cy="49" r="6" fill="#2F6BFF"/>
<path d="M44 8 l6 6 M50 8 l-6 6" stroke="#FFA8C5" stroke-width="3" stroke-linecap="round"/>
</svg>
<h1>YurRouter</h1>
<p>Dashboard belum ter-embed di binary ini <span class="hairpin">(hairpin hime tetap di sini)</span>.</p>
<p>Bangun dulu: <code>npm run build:v2</code>, lalu build ulang yur-sidecar.
API tetap dilayani Node selama transisi.</p>
</div></body></html>"##;

pub fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "txt" => "text/plain; charset=utf-8",
        "map" => "application/json",
        _ => "application/octet-stream",
    }
}

pub fn cache_control(path: &str) -> &'static str {
    if path.contains("/_app/immutable/") {
        // Nama file ber-hash konten (SvelteKit): aman cache selamanya.
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

/// Resolusi path URL (sudah percent-decode) ke file embed.
/// Aturan: traversal/backslash ditolak; /v2 dan /v2/ = index;
/// direktori rute SvelteKit (build/<rute>/index.html) dicoba;
/// fallback SPA hanya untuk path tanpa ekstensi (rute klien),
/// aset hilang berekstensi = None (404 jujur, bukan HTML).
pub fn resolve_in<'a>(
    table: &'a [(&str, &'a [u8])],
    decoded_path: &str,
) -> Option<(&'a str, &'a [u8])> {
    if decoded_path.contains('\\') || decoded_path.split('/').any(|seg| seg == ".." || seg == ".") {
        return None;
    }
    let lookup = |p: &str| {
        table
            .iter()
            .find(|(url, _)| *url == p)
            .map(|(u, b)| (*u, *b))
    };
    if decoded_path == "/v2" || decoded_path == "/v2/" {
        return lookup("/v2/index.html");
    }
    if let Some(hit) = lookup(decoded_path) {
        return Some(hit);
    }
    if decoded_path.starts_with("/v2/") {
        let trimmed = decoded_path.trim_end_matches('/');
        if let Some(hit) = lookup(&format!("{trimmed}/index.html")) {
            return Some(hit);
        }
        let last = trimmed.rsplit('/').next().unwrap_or("");
        if !last.contains('.') {
            return lookup("/v2/index.html");
        }
    }
    None
}

pub fn resolve(decoded_path: &str) -> Option<(&'static str, &'static [u8])> {
    resolve_in(EMBEDDED, decoded_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLE: &[(&str, &[u8])] = &[
        ("/v2/index.html", b"index"),
        ("/v2/chat/index.html", b"chat"),
        ("/v2/_app/immutable/app.abc.js", b"js"),
        ("/logo-y.svg", b"svg"),
    ];

    #[test]
    fn resolve_dashboard_paths() {
        assert_eq!(resolve_in(TABLE, "/v2").unwrap().1, b"index");
        assert_eq!(resolve_in(TABLE, "/v2/").unwrap().1, b"index");
        assert_eq!(resolve_in(TABLE, "/v2/chat").unwrap().1, b"chat");
        assert_eq!(resolve_in(TABLE, "/v2/chat/").unwrap().1, b"chat");
        assert_eq!(
            resolve_in(TABLE, "/v2/_app/immutable/app.abc.js")
                .unwrap()
                .1,
            b"js"
        );
        assert_eq!(resolve_in(TABLE, "/logo-y.svg").unwrap().1, b"svg");
        // Rute klien tak dikenal tanpa ekstensi -> SPA index.
        assert_eq!(resolve_in(TABLE, "/v2/rute-baru").unwrap().1, b"index");
        // Aset hilang berekstensi -> 404, bukan HTML.
        assert!(resolve_in(TABLE, "/v2/_app/immutable/hilang.js").is_none());
        assert!(resolve_in(TABLE, "/api/keys").is_none());
    }

    #[test]
    fn resolve_rejects_traversal() {
        assert!(resolve_in(TABLE, "/v2/../api/keys").is_none());
        assert!(resolve_in(TABLE, "/v2/..\\api").is_none());
        assert!(resolve_in(TABLE, "/v2/./index.html").is_none());
    }

    #[test]
    fn placeholder_keeps_branding() {
        assert!(PLACEHOLDER_HTML.contains("#2F6BFF"));
        assert!(PLACEHOLDER_HTML.contains("#FFA8C5"));
        assert!(PLACEHOLDER_HTML.contains("YurRouter"));
    }

    #[test]
    fn content_types_and_cache() {
        assert_eq!(content_type("/v2/index.html"), "text/html; charset=utf-8");
        assert_eq!(content_type("/logo-y.svg"), "image/svg+xml");
        assert!(cache_control("/v2/_app/immutable/a.js").contains("immutable"));
        assert_eq!(cache_control("/v2/index.html"), "no-cache");
    }
}
