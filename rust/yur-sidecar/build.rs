//! Embed dashboard statis (keputusan tahap 6, docs/rust-rewrite-plan.md):
//! svelte-dashboard adalah adapter-static ssr=false base /v2, jadi
//! hasil build-nya bisa ditanam ke binary apa adanya. API routes
//! (235 route.js Next) TIDAK bisa embed — port per-route menyusul,
//! Node tetap melayani /api/* selama transisi.
//!
//! build/ tidak ter-commit: bila belum dibangun (`npm run build:v2`),
//! tabel embed kosong dan sidecar menyajikan placeholder berbranding
//! YurRouter, bukan gagal compile. CI/publish membangun dashboard
//! DULU baru cargo build supaya binary rilis berisi dashboard asli.

use std::path::{Path, PathBuf};

fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if path.is_dir() {
            walk(&path, base, out);
        } else if let Ok(rel) = path.strip_prefix(base) {
            out.push((rel.to_string_lossy().replace('\\', "/"), path));
        }
    }
}

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let root = manifest.join("../..");
    let dashboard = root.join("svelte-dashboard/build");
    println!("cargo:rerun-if-changed={}", dashboard.display());
    println!("cargo:rerun-if-changed={}", root.join("public").display());

    let mut files: Vec<(String, PathBuf)> = Vec::new();
    // Kunci = path URL persis (base /v2 dari vite.config).
    let mut dash: Vec<(String, PathBuf)> = Vec::new();
    walk(&dashboard, &dashboard, &mut dash);
    let has_dashboard = dash.iter().any(|(rel, _)| rel == "index.html");
    if has_dashboard {
        for (rel, path) in dash {
            files.push((format!("/v2/{rel}"), path));
        }
    }
    // Aset branding di luar base /v2 (dirujuk index.html dashboard).
    for name in [
        "logo-y.svg",
        "logo-y-white.svg",
        "favicon.svg",
        "mascot.webp",
    ] {
        let path = root.join("public").join(name);
        if path.is_file() {
            files.push((format!("/{name}"), path));
        }
    }

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let mut code = String::new();
    code.push_str(&format!(
        "pub const EMBEDDED_DASHBOARD: bool = {has_dashboard};\n"
    ));
    code.push_str("pub static EMBEDDED: &[(&str, &[u8])] = &[\n");
    for (url, path) in &files {
        code.push_str(&format!(
            "    ({url:?}, include_bytes!({:?})),\n",
            path.to_string_lossy()
        ));
    }
    code.push_str("];\n");
    std::fs::write(out_dir.join("embedded.rs"), code).unwrap();
    eprintln!(
        "yur-sidecar: embed {} file (dashboard={})",
        files.len(),
        has_dashboard
    );
}
