//! Batch API #24: GET /api/cli-tools/hermes-profiles +
//! GET /api/cli-tools/codex-profiles read-only aman
//! (docs/rust-cli-tools-profiles-spec.md). Murni baca
//! filesystem di bawah HOME: hermes hanya membaca
//! config.yaml + profile.yaml (file identitas lain
//! hanya di-stat, api_key tidak pernah diambil),
//! codex hanya membaca *.config.toml. Apa pun di
//! luar subset pasti -> None = fallback Node utuh
//! (termasuk 500 route JS).

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_ENTRIES: usize = 20_000;
const MAX_FILE_BYTES: u64 = 1024 * 1024;
const IDENTITY_FILES: &[&str] = &[
    "config.yaml",
    ".env",
    "SOUL.md",
    "profile.yaml",
    "auth.json",
    "state.db",
];

/// HOME subset pasti: POSIX absolut ternormalisasi.
/// Windows/absen/relatif/non-UTF8 = None (fallback
/// Node: lookup passwd + path.join Windows tidak
/// ditebak).
pub fn home_from_env() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        None
    }
    #[cfg(not(windows))]
    {
        let home = std::env::var("HOME").ok()?;
        valid_home(&home).then(|| PathBuf::from(home))
    }
}

fn valid_home(home: &str) -> bool {
    home.starts_with('/')
        && (home.len() == 1 || !home.ends_with('/'))
        && !home.contains("//")
        && !home.contains("/./")
        && !home.contains("/../")
        && !home.ends_with("/.")
        && !home.ends_with("/..")
}

/// Whitespace JS (`\s` + trim): White_Space + FEFF.
pub(crate) fn js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000b}' | '\u{000c}' | '\r' | ' ' | '\u{00a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(js_ws)
}

fn is_enoent(e: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        e.raw_os_error() == Some(2)
    }
    #[cfg(not(unix))]
    {
        e.kind() == std::io::ErrorKind::NotFound
    }
}

pub(crate) enum ReadText {
    Text(String),
    Missing,
    /// Error baca selain ENOENT / cap / UTF-8 rusak /
    /// lone CR / LS-PS / tipe file aneh.
    Fallback,
}

/// Baca file teks cap 1 MiB tanpa cek bentuk baris
/// (dipakai batch #29 JSONC: regex trailing comma JS
/// bekerja atas karakter apa pun, termasuk CR tunggal).
pub(crate) fn read_text_capped_raw(path: &Path) -> ReadText {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if is_enoent(&e) => return ReadText::Missing,
        Err(_) => return ReadText::Fallback,
    };
    if meta.is_file() && meta.len() > MAX_FILE_BYTES {
        return ReadText::Fallback;
    }
    if !meta.is_file() && !meta.is_dir() {
        // FIFO/socket/device: JS readFile bisa menggantung.
        return ReadText::Fallback;
    }
    let mut buf = Vec::new();
    let read =
        std::fs::File::open(path).and_then(|f| f.take(MAX_FILE_BYTES + 1).read_to_end(&mut buf));
    match read {
        Ok(_) if buf.len() as u64 > MAX_FILE_BYTES => ReadText::Fallback,
        Ok(_) => match String::from_utf8(buf) {
            Ok(text) => ReadText::Text(text),
            _ => ReadText::Fallback,
        },
        Err(e) if is_enoent(&e) => ReadText::Missing,
        Err(_) => ReadText::Fallback,
    }
}

/// Baca file teks cap 1 MiB. Direktori = error baca
/// (Fallback untuk hermes; codex memetakannya ke
/// model "" sendiri lewat read_codex_file).
fn read_text_capped(path: &Path) -> ReadText {
    match read_text_capped_raw(path) {
        ReadText::Text(text) if text_shape_ok(&text) => ReadText::Text(text),
        ReadText::Text(_) => ReadText::Fallback,
        other => other,
    }
}

/// Lone CR / LS / PS mengubah semantik regex JS
/// (`.` dan `^` berhenti di sana) -> fallback.
/// CRLF normal aman.
pub(crate) fn text_shape_ok(text: &str) -> bool {
    let bytes = text.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        if *b == b'\r' && bytes.get(i + 1) != Some(&b'\n') {
            return false;
        }
    }
    !text.contains('\u{2028}') && !text.contains('\u{2029}')
}

struct Line<'a> {
    /// Isi baris tanpa \n dan tanpa \r pasangan CRLF.
    content: &'a str,
    terminated: bool,
}

fn lines(text: &str) -> Vec<Line<'_>> {
    text.split_inclusive('\n')
        .map(|chunk| {
            let terminated = chunk.ends_with('\n');
            let content = chunk.strip_suffix('\n').unwrap_or(chunk);
            let content = content.strip_suffix('\r').unwrap_or(content);
            Line {
                content,
                terminated,
            }
        })
        .collect()
}

fn is_blank(content: &str) -> bool {
    content.bytes().all(|b| b == b' ' || b == b'\t')
}

fn indent_len(content: &str) -> usize {
    content
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count()
}

/// Blok header kolom-0 `key:[ \t]*\n` + badan baris
/// ter-indentasi/kosong rakus (MODEL_BLOCK_RE dkk).
/// None = tidak ada blok (termasuk sentinel skalar).
fn block_body<'a>(all: &'a [Line<'a>], key: &str) -> Option<Vec<&'a Line<'a>>> {
    for (i, line) in all.iter().enumerate() {
        if !line.terminated {
            continue;
        }
        let Some(rest) = line.content.strip_prefix(key) else {
            continue;
        };
        let Some(rest) = rest.strip_prefix(':') else {
            continue;
        };
        if !rest.bytes().all(|b| b == b' ' || b == b'\t') {
            continue;
        }
        let mut body = Vec::new();
        for next in &all[i + 1..] {
            if indent_len(next.content) > 0 || (is_blank(next.content) && next.terminated) {
                body.push(next);
            } else {
                break;
            }
        }
        return Some(body);
    }
    None
}

/// parseKeyValues JS: baris pertama
/// `^[ \t]+key:[ \t]*["']?([^"'\r\n]+)["']?`,
/// nilai trim JS. Backtracking [ \t]* / kutip
/// dicerminkan (`key: ""` -> capture spasi -> "").
fn parse_kv(body: &[&Line], key: &str) -> Option<String> {
    for line in body.iter().map(|l| l.content) {
        let indent = indent_len(line);
        if indent == 0 {
            continue;
        }
        let Some(rest) = line[indent..].strip_prefix(key) else {
            continue;
        };
        let Some(after_colon) = rest.strip_prefix(':') else {
            continue;
        };
        if let Some(value) = capture_value(after_colon) {
            return Some(js_trim(value).to_string());
        }
    }
    None
}

/// Sesudah `key:`: `[ \t]*["']?([^"']+)` dengan
/// urutan backtracking regex JS (spasi rakus dulu,
/// kutip rakus dulu).
fn capture_value(after_colon: &str) -> Option<&str> {
    let spaces = indent_len(after_colon);
    for consumed in (0..=spaces).rev() {
        let rest = &after_colon[consumed..];
        for quote in [true, false] {
            let start = if quote {
                if rest.starts_with(['"', '\'']) {
                    1
                } else {
                    continue;
                }
            } else {
                0
            };
            let capture = &rest[start..];
            let end = capture.find(['"', '\'']).unwrap_or(capture.len());
            if end > 0 {
                return Some(&capture[..end]);
            }
        }
    }
    None
}

struct ProviderBase {
    provider: Option<String>,
    base_url: Option<String>,
}

fn has_yur_router(cfg: &ProviderBase) -> bool {
    match (&cfg.provider, &cfg.base_url) {
        (Some(provider), Some(base)) if provider == "custom" && !base.is_empty() => {
            base.contains("localhost") || base.contains("127.0.0.1") || base.contains("0.0.0.0")
        }
        _ => false,
    }
}

/// Satu entri `parseAuxRoles` JS: `{ model, provider, base_url }`.
struct AuxRole {
    role: String,
    model: Option<String>,
    provider: Option<String>,
    base_url: Option<String>,
}

/// parseAuxRoles: peran tepat 2 spasi + badan
/// indentasi >=4/kosong; duplikat ditimpa; `__proto__`
/// tidak masuk Object.values/Object.entries JS.
fn parse_aux_entries(all: &[Line]) -> Vec<AuxRole> {
    let Some(body) = block_body(all, "auxiliary") else {
        return Vec::new();
    };
    let mut roles: Vec<AuxRole> = Vec::new();
    let mut i = 0;
    while i < body.len() {
        let line = body[i];
        // Header peran JS mewajibkan \n sesudahnya.
        let role = if line.terminated {
            parse_aux_role_header(line.content)
        } else {
            None
        };
        let Some(role) = role else {
            i += 1;
            continue;
        };
        // Badan peran: baris indentasi >=4 atau kosong.
        let mut j = i + 1;
        let mut sub: Vec<&Line> = Vec::new();
        while j < body.len() && (indent_len(body[j].content) >= 4 || is_blank(body[j].content)) {
            sub.push(body[j]);
            j += 1;
        }
        if role != "__proto__" {
            let model = parse_kv(&sub, "model");
            let provider = parse_kv(&sub, "provider");
            let base_url = parse_kv(&sub, "base_url");
            if let Some(slot) = roles.iter_mut().find(|r| r.role == role) {
                slot.model = model;
                slot.provider = provider;
                slot.base_url = base_url;
            } else {
                roles.push(AuxRole {
                    role,
                    model,
                    provider,
                    base_url,
                });
            }
        }
        i = j.max(i + 1);
    }
    roles
}

fn parse_aux_roles(all: &[Line]) -> Vec<ProviderBase> {
    parse_aux_entries(all)
        .into_iter()
        .map(|entry| ProviderBase {
            provider: entry.provider,
            base_url: entry.base_url,
        })
        .collect()
}

fn parse_aux_role_header(line: &str) -> Option<String> {
    let rest = line.strip_prefix("  ")?;
    if rest.starts_with(' ') || rest.starts_with('\t') {
        return None;
    }
    let name_len = rest
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
        .count();
    if name_len == 0 {
        return None;
    }
    let after = rest[name_len..].strip_prefix(':')?;
    if !after.bytes().all(|b| b == b' ' || b == b'\t') {
        return None;
    }
    Some(rest[..name_len].to_string())
}

fn parse_display_name(text: &str) -> Option<String> {
    for line in lines(text) {
        if let Some(rest) = line.content.strip_prefix("display_name:") {
            if let Some(value) = capture_value(rest) {
                return Some(js_trim(value).to_string());
            }
        }
    }
    None
}

/// buildEntry JS. None = fallback (error baca
/// selain ENOENT dkk; 500 JS milik Node).
fn hermes_entry(
    name: &str,
    dir: &Path,
    dir_display: &str,
    is_default: bool,
) -> Option<serde_json::Value> {
    let config = match read_text_capped(&dir.join("config.yaml")) {
        ReadText::Text(t) => t,
        ReadText::Missing => String::new(),
        ReadText::Fallback => return None,
    };
    let profile = match read_text_capped(&dir.join("profile.yaml")) {
        ReadText::Text(t) => t,
        ReadText::Missing => String::new(),
        ReadText::Fallback => return None,
    };
    let all = lines(&config);
    let model_body = block_body(&all, "model");
    let (model, model_cfg) = match &model_body {
        Some(body) => (
            parse_kv(body, "default").filter(|v| !v.is_empty()),
            ProviderBase {
                provider: parse_kv(body, "provider"),
                base_url: parse_kv(body, "base_url"),
            },
        ),
        None => (
            None,
            ProviderBase {
                provider: None,
                base_url: None,
            },
        ),
    };
    let base_url = model_cfg.base_url.clone().filter(|v| !v.is_empty());
    let delegation_cfg = match block_body(&all, "delegation") {
        Some(body) => ProviderBase {
            provider: parse_kv(&body, "provider"),
            base_url: parse_kv(&body, "base_url"),
        },
        None => ProviderBase {
            provider: None,
            base_url: None,
        },
    };
    let has_yur = has_yur_router(&model_cfg)
        || has_yur_router(&delegation_cfg)
        || parse_aux_roles(&all).iter().any(has_yur_router);
    Some(serde_json::json!({
        "name": name,
        "dir": dir_display,
        "isDefault": is_default,
        "displayName": parse_display_name(&profile),
        "command": if is_default { "hermes".to_string() } else { format!("hermes -p {name}") },
        "alias": if is_default { None } else { Some(name) },
        "model": model,
        "baseUrl": base_url,
        "hasYurRouter": has_yur,
    }))
}

fn valid_hermes_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
        && !name.eq_ignore_ascii_case("default")
}

/// Urutan localeCompare yang pasti di semua locale
/// (spec): kunci huruf-kecil ASCII, pasangan
/// bersebelahan wajib beda-pertama yang pasti.
/// None = ambigu -> fallback Node.
fn sort_names(names: &mut [String]) -> Option<()> {
    names.sort_by(|a, b| {
        a.bytes()
            .map(|b| b.to_ascii_lowercase())
            .cmp(b.bytes().map(|b| b.to_ascii_lowercase()))
    });
    for pair in names.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        if a == b {
            continue;
        }
        let mut a_chars = a.chars();
        let mut b_chars = b.chars();
        loop {
            match (a_chars.next(), b_chars.next()) {
                (None, _) => break, // a awalan b: pendek dulu
                (Some(_), None) => return None,
                (Some(ca), Some(cb)) if ca == cb => continue,
                (Some(ca), Some(cb)) => {
                    let certain = if ca.is_ascii_alphabetic() && cb.is_ascii_alphabetic() {
                        ca.to_ascii_lowercase() < cb.to_ascii_lowercase()
                    } else if ca.is_ascii_digit() && cb.is_ascii_digit() {
                        ca < cb
                    } else {
                        ca.is_ascii_digit() && cb.is_ascii_alphabetic()
                    };
                    if !certain {
                        return None;
                    }
                    break;
                }
            }
        }
    }
    Some(())
}

pub fn hermes_profiles(home: &Path) -> Option<serde_json::Value> {
    let home_str = home.to_str()?;
    let base = home.join(".hermes");
    let base_display = if home_str == "/" {
        "/.hermes".to_string()
    } else {
        format!("{home_str}/.hermes")
    };
    let mut entries = vec![hermes_entry("default", &base, &base_display, true)?];
    let read = match std::fs::read_dir(base.join("profiles")) {
        Ok(read) => read,
        Err(e) if is_enoent(&e) => {
            return Some(serde_json::json!({ "profiles": entries }));
        }
        Err(_) => return None,
    };
    let mut names: Vec<String> = Vec::new();
    let mut count = 0usize;
    for entry in read {
        count += 1;
        if count > MAX_ENTRIES {
            return None;
        }
        let entry = entry.ok()?;
        let file_type = entry.file_type().ok()?;
        if !file_type.is_dir() {
            continue;
        }
        // Nama non-UTF8 pasti gugur regex nama JS.
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if valid_hermes_name(&name) {
            names.push(name);
        }
    }
    sort_names(&mut names)?;
    for name in names {
        let dir = base.join("profiles").join(&name);
        let is_profile = IDENTITY_FILES
            .iter()
            .any(|file| std::fs::metadata(dir.join(file)).is_ok());
        if !is_profile {
            continue;
        }
        let display = format!("{base_display}/profiles/{name}");
        entries.push(hermes_entry(&name, &dir, &display, false)?);
    }
    Some(serde_json::json!({ "profiles": entries }))
}

// ── Batch #44: GET /api/cli-tools/hermes-settings read-only ──────────────
//
// Mirror route GET `src/app/api/cli-tools/hermes-settings/route.js`,
// `hermesYaml.js` (parseModelBlock, parseDelegationBlock, parseAuxRoles,
// parseSttBlock, hasYurRouterConfig, isYurRouterStt) dan `hermesProfiles.js`
// (resolveHermesHome). Hanya baca config.yaml di bawah HOME; POST/DELETE
// tetap Node. Error baca selain ENOENT / >1 MiB / non-UTF8 / lone CR /
// U+2028 / U+2029 -> Fallback Node utuh.

/// Hasil GET hermes-settings: 400/404 dinamis dari resolveHermesHome /
/// profil tidak ada, selain itu fallback Node utuh.
pub enum HermesSettingsOutcome {
    Ok(serde_json::Value),
    BadRequest(String),
    NotFound(String),
    Fallback,
}

struct SttCfg {
    enabled: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
}

struct HermesHome {
    name: String,
    dir: PathBuf,
    dir_display: String,
    is_default: bool,
    config_path: PathBuf,
    config_path_display: String,
}

/// `stripYamlQuotes` JS:
/// `value.replace(/^[ \t]*["']|["'][ \t]*$/g, "").trim()`.
fn js_strip_yaml_quotes(value: &str) -> String {
    let bytes = value.as_bytes();
    let leading = bytes
        .iter()
        .take_while(|b| **b == b' ' || **b == b'\t')
        .count();
    let start = if leading < bytes.len() && (bytes[leading] == b'"' || bytes[leading] == b'\'') {
        leading + 1
    } else {
        0
    };
    let rest = &value[start..];
    let rest_bytes = rest.as_bytes();
    let trailing = rest_bytes
        .iter()
        .rev()
        .take_while(|b| **b == b' ' || **b == b'\t')
        .count();
    let content_end = rest_bytes.len() - trailing;
    let cut_end = if content_end > 0
        && (rest_bytes[content_end - 1] == b'"' || rest_bytes[content_end - 1] == b'\'')
    {
        content_end - 1
    } else {
        rest_bytes.len()
    };
    js_trim(&rest[..cut_end]).to_string()
}

/// `^  ([A-Za-z0-9_]+):[ \t]*(.*)$` mulai dari `key_start`.
fn parse_stt_kv(line: &str, key_start: usize) -> Option<(String, String)> {
    let rest = line.get(key_start..)?;
    let key_len = rest
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
        .count();
    if key_len == 0 {
        return None;
    }
    let after = rest[key_len..].strip_prefix(':')?;
    let spaces = after
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    Some((rest[..key_len].to_string(), after[spaces..].to_string()))
}

/// `/^  \S/` JS.
fn stt_direct_line(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("  ") else {
        return false;
    };
    rest.chars().next().is_some_and(|c| !js_ws(c))
}

/// `/^ {4,}\S/` JS.
fn stt_sub_line(line: &str) -> bool {
    let spaces = line.bytes().take_while(|b| *b == b' ').count();
    spaces >= 4
        && line
            .get(spaces..)
            .and_then(|rest| rest.chars().next())
            .is_some_and(|c| !js_ws(c))
}

/// `parseSttBlock(yaml)` JS: `{ enabled, provider, model, base_url, api_key }`
/// atau None bila tidak ada blok `stt:` top-level.
fn parse_stt_block(all: &[Line]) -> Option<SttCfg> {
    let body = block_body(all, "stt")?;
    let mut direct: HashMap<String, String> = HashMap::new();
    let mut openai: HashMap<String, String> = HashMap::new();
    let mut current: Option<String> = None;
    for line in body {
        let content = line.content;
        if stt_direct_line(content) {
            current = None;
            if let Some((key, value)) = parse_stt_kv(content, 2) {
                if !value.is_empty() {
                    direct.insert(key, js_strip_yaml_quotes(&value));
                } else {
                    current = Some(key);
                }
            }
        } else if current.as_deref() == Some("openai") && stt_sub_line(content) {
            let spaces = content.bytes().take_while(|b| *b == b' ').count();
            if let Some((key, value)) = parse_stt_kv(content, spaces) {
                if !value.is_empty() {
                    openai.insert(key, js_strip_yaml_quotes(&value));
                }
            }
        }
    }
    Some(SttCfg {
        enabled: direct.get("enabled").cloned(),
        provider: direct.get("provider").cloned(),
        model: openai.get("model").cloned(),
        base_url: openai.get("base_url").cloned(),
        api_key: openai.get("api_key").cloned(),
    })
}

/// `isYurRouterStt(cfg)` JS.
fn is_yur_router_stt(cfg: &SttCfg) -> bool {
    cfg.provider.as_deref() == Some("openai")
        && cfg.base_url.as_deref().is_some_and(|s| !s.is_empty())
        && cfg.api_key.as_deref() == Some("${OPENAI_API_KEY}")
}

fn dir_exists(dir: &Path) -> bool {
    std::fs::metadata(dir).map(|m| m.is_dir()).unwrap_or(false)
}

fn resolve_hermes_settings_home(home: &Path, profile: Option<&str>) -> Result<HermesHome, String> {
    let home_str = home.to_str().ok_or_else(String::new)?;
    let base_dir = home.join(".hermes");
    let base_display = if home_str == "/" {
        "/.hermes".to_string()
    } else {
        format!("{home_str}/.hermes")
    };
    let name = profile.map(js_trim).unwrap_or("");
    if name.is_empty() || name == "default" {
        return Ok(HermesHome {
            name: "default".to_string(),
            dir: base_dir.clone(),
            dir_display: base_display.clone(),
            is_default: true,
            config_path: base_dir.join("config.yaml"),
            config_path_display: format!("{base_display}/config.yaml"),
        });
    }
    if !valid_hermes_name(name) {
        return Err(
            "Invalid Hermes profile name (letters, digits, - and _ only, max 64 chars)".to_string(),
        );
    }
    let dir = base_dir.join("profiles").join(name);
    let dir_display = format!("{base_display}/profiles/{name}");
    let config_path_display = format!("{dir_display}/config.yaml");
    Ok(HermesHome {
        name: name.to_string(),
        dir: dir.clone(),
        dir_display,
        is_default: false,
        config_path: dir.join("config.yaml"),
        config_path_display,
    })
}

fn opt_string(value: Option<String>) -> serde_json::Value {
    match value {
        Some(s) => serde_json::Value::String(s),
        None => serde_json::Value::Null,
    }
}

fn model_block_value(body: &[&Line]) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    map.insert("default".to_string(), opt_string(parse_kv(body, "default")));
    map.insert(
        "provider".to_string(),
        opt_string(parse_kv(body, "provider")),
    );
    map.insert(
        "base_url".to_string(),
        opt_string(parse_kv(body, "base_url")),
    );
    map.insert("api_key".to_string(), opt_string(parse_kv(body, "api_key")));
    serde_json::Value::Object(map)
}

fn delegation_block_value(body: &[&Line]) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    map.insert("model".to_string(), opt_string(parse_kv(body, "model")));
    map.insert(
        "provider".to_string(),
        opt_string(parse_kv(body, "provider")),
    );
    map.insert(
        "base_url".to_string(),
        opt_string(parse_kv(body, "base_url")),
    );
    serde_json::Value::Object(map)
}

fn aux_role_value(entry: &AuxRole) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    map.insert("model".to_string(), opt_string(entry.model.clone()));
    map.insert("provider".to_string(), opt_string(entry.provider.clone()));
    map.insert("base_url".to_string(), opt_string(entry.base_url.clone()));
    serde_json::Value::Object(map)
}

fn stt_value(cfg: &SttCfg) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    map.insert("enabled".to_string(), opt_string(cfg.enabled.clone()));
    map.insert("provider".to_string(), opt_string(cfg.provider.clone()));
    map.insert("model".to_string(), opt_string(cfg.model.clone()));
    map.insert("base_url".to_string(), opt_string(cfg.base_url.clone()));
    map.insert("api_key".to_string(), opt_string(cfg.api_key.clone()));
    serde_json::Value::Object(map)
}

/// GET /api/cli-tools/hermes-settings (handler murni; `profile` = nilai
/// query `?profile=` mentah atau None).
pub fn hermes_settings_response(
    home: &Path,
    profile: Option<&str>,
    which_ok: bool,
) -> HermesSettingsOutcome {
    let default_config = home.join(".hermes").join("config.yaml");
    if !(which_ok || std::fs::metadata(&default_config).is_ok()) {
        let mut out = serde_json::Map::new();
        out.insert("installed".to_string(), serde_json::json!(false));
        out.insert("settings".to_string(), serde_json::Value::Null);
        out.insert(
            "message".to_string(),
            serde_json::json!("Hermes Agent is not installed"),
        );
        return HermesSettingsOutcome::Ok(serde_json::Value::Object(out));
    }

    let resolved = match resolve_hermes_settings_home(home, profile) {
        Ok(home) => home,
        Err(msg) if msg.is_empty() => return HermesSettingsOutcome::Fallback,
        Err(msg) => return HermesSettingsOutcome::BadRequest(msg),
    };
    if !resolved.is_default && !dir_exists(&resolved.dir) {
        return HermesSettingsOutcome::NotFound(format!(
            "Hermes profile \"{}\" not found",
            resolved.name
        ));
    }

    let yaml = match read_text_capped(&resolved.config_path) {
        ReadText::Text(text) => text,
        ReadText::Missing => String::new(),
        ReadText::Fallback => return HermesSettingsOutcome::Fallback,
    };
    let all = lines(&yaml);

    let (model_value, model_cfg) = match block_body(&all, "model") {
        Some(body) => {
            let cfg = ProviderBase {
                provider: parse_kv(&body, "provider"),
                base_url: parse_kv(&body, "base_url"),
            };
            (model_block_value(&body), cfg)
        }
        None => (
            serde_json::Value::Null,
            ProviderBase {
                provider: None,
                base_url: None,
            },
        ),
    };
    let (delegation_value, delegation_cfg) = match block_body(&all, "delegation") {
        Some(body) => {
            let cfg = ProviderBase {
                provider: parse_kv(&body, "provider"),
                base_url: parse_kv(&body, "base_url"),
            };
            (delegation_block_value(&body), cfg)
        }
        None => (
            serde_json::Value::Null,
            ProviderBase {
                provider: None,
                base_url: None,
            },
        ),
    };
    let aux_entries = parse_aux_entries(&all);
    let mut aux_map = serde_json::Map::new();
    for entry in &aux_entries {
        aux_map.insert(entry.role.clone(), aux_role_value(entry));
    }
    let auxiliary = crate::api::js_ordered(&serde_json::Value::Object(aux_map));
    let has_yur = has_yur_router(&model_cfg)
        || has_yur_router(&delegation_cfg)
        || aux_entries.iter().any(|entry| {
            has_yur_router(&ProviderBase {
                provider: entry.provider.clone(),
                base_url: entry.base_url.clone(),
            })
        });
    let stt_cfg = parse_stt_block(&all);
    let has_yur_stt = stt_cfg.as_ref().is_some_and(is_yur_router_stt);
    let stt_json = match &stt_cfg {
        Some(cfg) => stt_value(cfg),
        None => serde_json::Value::Null,
    };

    let mut settings = serde_json::Map::new();
    settings.insert("model".to_string(), model_value);
    settings.insert("delegation".to_string(), delegation_value);
    settings.insert("auxiliary".to_string(), auxiliary);
    settings.insert("stt".to_string(), stt_json);

    let mut profile_map = serde_json::Map::new();
    profile_map.insert("name".to_string(), serde_json::Value::String(resolved.name));
    profile_map.insert(
        "dir".to_string(),
        serde_json::Value::String(resolved.dir_display),
    );
    profile_map.insert(
        "isDefault".to_string(),
        serde_json::Value::Bool(resolved.is_default),
    );

    let mut out = serde_json::Map::new();
    out.insert("installed".to_string(), serde_json::json!(true));
    out.insert(
        "profile".to_string(),
        serde_json::Value::Object(profile_map),
    );
    out.insert("settings".to_string(), serde_json::Value::Object(settings));
    out.insert("hasYurRouter".to_string(), serde_json::json!(has_yur));
    out.insert(
        "hasYurRouterStt".to_string(),
        serde_json::json!(has_yur_stt),
    );
    out.insert(
        "configPath".to_string(),
        serde_json::Value::String(resolved.config_path_display),
    );
    HermesSettingsOutcome::Ok(serde_json::Value::Object(out))
}

/// Route GET hermes-settings: ambil HOME + query `profile`, cek `which hermes`.
pub fn hermes_settings_route_response(
    query: Option<&str>,
    which_ok: bool,
) -> HermesSettingsOutcome {
    let Some(home) = home_from_env() else {
        return HermesSettingsOutcome::Fallback;
    };
    let profile = crate::query_param(query, "profile");
    hermes_settings_response(&home, profile.as_deref(), which_ok)
}

/// Regex codex `/^\s*model\s*=\s*(["'])([^"\n]+)\1/m`.
fn codex_model(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut anchors = vec![0usize];
    for (i, c) in chars.iter().enumerate() {
        if *c == '\n' {
            anchors.push(i + 1);
        }
    }
    for anchor in anchors {
        let mut i = anchor;
        while i < chars.len() && js_ws(chars[i]) {
            i += 1;
        }
        if chars[i..].starts_with(&['m', 'o', 'd', 'e', 'l']) {
            let mut j = i + 5;
            while j < chars.len() && js_ws(chars[j]) {
                j += 1;
            }
            if chars.get(j) != Some(&'=') {
                continue;
            }
            j += 1;
            while j < chars.len() && js_ws(chars[j]) {
                j += 1;
            }
            let Some(&quote) = chars.get(j) else {
                continue;
            };
            if quote != '"' && quote != '\'' {
                continue;
            }
            let start = j + 1;
            let mut end = start;
            while end < chars.len() && chars[end] != '"' && chars[end] != '\n' {
                end += 1;
            }
            if quote == '"' {
                if chars.get(end) == Some(&'"') && end > start {
                    return chars[start..end].iter().collect();
                }
            } else if let Some(last) = (start..end).rev().find(|&k| chars[k] == '\'') {
                if last > start {
                    return chars[start..last].iter().collect();
                }
            }
        }
    }
    String::new()
}

/// Model satu file codex: error baca = "" persis
/// JS; cap/UTF-8/bentuk teks/tipe aneh = None
/// (fallback utuh).
fn codex_file_model(path: &Path) -> Option<String> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return Some(String::new()),
    };
    if meta.is_dir() {
        return Some(String::new());
    }
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let mut buf = Vec::new();
    let read =
        std::fs::File::open(path).and_then(|f| f.take(MAX_FILE_BYTES + 1).read_to_end(&mut buf));
    match read {
        Ok(_) if buf.len() as u64 > MAX_FILE_BYTES => None,
        Ok(_) => match String::from_utf8(buf) {
            Ok(text) if text_shape_ok(&text) => Some(codex_model(&text)),
            _ => None,
        },
        Err(_) => Some(String::new()),
    }
}

pub fn codex_profiles(home: &Path) -> Option<serde_json::Value> {
    let dir = home.join(".codex");
    let read = match std::fs::read_dir(&dir) {
        Ok(read) => read,
        Err(e) if is_enoent(&e) => {
            return Some(serde_json::json!({ "profiles": [] }));
        }
        Err(_) => return None,
    };
    let mut files: Vec<String> = Vec::new();
    let mut count = 0usize;
    for entry in read {
        count += 1;
        if count > MAX_ENTRIES {
            return None;
        }
        let entry = entry.ok()?;
        let file_name = entry.file_name();
        let name = match file_name.into_string() {
            Ok(name) => name,
            Err(os) => {
                // Nama non-UTF8 berakhiran .config.toml:
                // JS nama U+FFFD + baca gagal -> fallback.
                #[cfg(unix)]
                {
                    use std::os::unix::ffi::OsStrExt;
                    if os.as_bytes().ends_with(b".config.toml") {
                        return None;
                    }
                    continue;
                }
                #[cfg(not(unix))]
                {
                    let _ = os;
                    return None;
                }
            }
        };
        if name.ends_with(".config.toml") && name != "config.toml" {
            files.push(name);
        }
    }
    let mut profiles: Vec<(String, String)> = Vec::new();
    for file in &files {
        let name = file.strip_suffix(".config.toml").unwrap_or(file);
        let model = codex_file_model(&dir.join(file))?;
        profiles.push((name.to_string(), model));
    }
    let mut names: Vec<String> = profiles.iter().map(|(name, _)| name.clone()).collect();
    sort_names(&mut names)?;
    let mut out = Vec::new();
    for name in names {
        let (_, model) = profiles.iter().find(|(n, _)| *n == name)?;
        out.push(serde_json::json!({
            "name": name,
            "model": model,
            "command": format!("codex -p {name}"),
        }));
    }
    Some(serde_json::json!({ "profiles": out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_subset() {
        assert!(valid_home("/home/user"));
        assert!(valid_home("/"));
        assert!(!valid_home(""));
        assert!(!valid_home("relative"));
        assert!(!valid_home("/home/user/"));
        assert!(!valid_home("/home//user"));
        assert!(!valid_home("/home/./user"));
        assert!(!valid_home("/home/../user"));
    }

    fn kv(body: &[&str], key: &str) -> Option<String> {
        let owned: Vec<Line> = body
            .iter()
            .map(|content| Line {
                content,
                terminated: true,
            })
            .collect();
        let refs: Vec<&Line> = owned.iter().collect();
        parse_kv(&refs, key)
    }

    #[test]
    fn kv_backtracking() {
        assert_eq!(
            kv(&["  default: \"x/y\""], "default").as_deref(),
            Some("x/y")
        );
        assert_eq!(kv(&["  default: ''"], "default").as_deref(), Some(""));
        assert_eq!(kv(&["  default:"], "default"), None);
        assert_eq!(kv(&["  default: "], "default").as_deref(), Some(""));
        assert_eq!(kv(&["  default: 'a\"b'"], "default").as_deref(), Some("a"));
        assert_eq!(kv(&["default: x"], "default"), None);
        assert_eq!(
            kv(&["  default_x: a", "  default: b"], "default").as_deref(),
            Some("b")
        );
    }

    #[test]
    fn block_and_aux() {
        let text = "model: \"\"\ndelegation:\n  provider: \"custom\"\n  base_url: \"http://localhost:20129/v1\"\nauxiliary:\n  vision:\n    provider: custom\n    base_url: http://127.0.0.1:20129/v1\n  __proto__:\n    provider: custom\n    base_url: http://localhost:1\n";
        let all = lines(text);
        assert!(block_body(&all, "model").is_none());
        let delegation = block_body(&all, "delegation").unwrap();
        assert_eq!(parse_kv(&delegation, "provider").as_deref(), Some("custom"));
        let aux = parse_aux_roles(&all);
        assert_eq!(aux.len(), 1);
        assert!(has_yur_router(&aux[0]));
    }

    #[test]
    fn codex_regex() {
        assert_eq!(codex_model("model = \"a/b\"\n"), "a/b");
        assert_eq!(
            codex_model("# model = \"x\"\nmodel = 'y' z 'w'\n"),
            "y' z 'w"
        );
        assert_eq!(codex_model("  model\n=\n\"multi\"\n"), "multi");
        assert_eq!(codex_model("modelx = \"no\"\n"), "");
        assert_eq!(codex_model("model = \"\"\n"), "");
        assert_eq!(
            codex_model("\u{00a0}model\u{feff}=\u{00a0}\"nbsp\"\n"),
            "nbsp"
        );
    }

    #[test]
    fn sort_certainty() {
        let mut ok = vec!["research-bot".into(), "coder".into(), "research".into()];
        assert!(sort_names(&mut ok).is_some());
        assert_eq!(ok, ["coder", "research", "research-bot"]);
        let mut ambiguous = vec!["ab".into(), "a-b".into()];
        assert!(sort_names(&mut ambiguous).is_none());
        let mut case = vec!["a".into(), "A".into()];
        assert!(sort_names(&mut case).is_none());
        let mut mixed = vec!["zebra".into(), "Coder".into()];
        assert!(sort_names(&mut mixed).is_some());
        assert_eq!(mixed, ["Coder", "zebra"]);
    }

    #[test]
    fn display_name_capture() {
        assert_eq!(
            parse_display_name("display_name: \"Coder Bot\"\n").as_deref(),
            Some("Coder Bot")
        );
        assert_eq!(
            parse_display_name("display_name: \"\"\n").as_deref(),
            Some("")
        );
        assert_eq!(parse_display_name("display_name:\n"), None);
    }

    #[test]
    fn hermes_settings_parser_dan_output() {
        // stripYamlQuotes persis regex JS.
        assert_eq!(js_strip_yaml_quotes("  \"abc\"  "), "abc");
        assert_eq!(js_strip_yaml_quotes("abc\"  "), "abc");
        assert_eq!(js_strip_yaml_quotes("  \"abc"), "abc");
        assert_eq!(js_strip_yaml_quotes("\"abc"), "abc");
        assert_eq!(js_strip_yaml_quotes("\"\"abc"), "\"abc");
        assert_eq!(js_strip_yaml_quotes("\"  "), "");
        assert_eq!(js_strip_yaml_quotes("'a\"b'"), "a\"b");

        let home =
            std::env::temp_dir().join(format!("yur-hermes-settings-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let config_path = home.join(".hermes").join("config.yaml");
        std::fs::create_dir_all(config_path.parent().unwrap()).unwrap();
        let yaml = [
            "model:",
            "  default: \"openai/gpt\"",
            "  provider: \"custom\"",
            "  base_url: \"http://localhost:20129/v1\"",
            "  api_key: ${OPENAI_API_KEY}",
            "",
            "delegation:",
            "  model: \"openai/mini\"",
            "  provider: \"custom\"",
            "  base_url: \"http://127.0.0.1:20129/v1\"",
            "",
            "auxiliary:",
            "  10:",
            "    provider: custom",
            "    model: \"openai/a\"",
            "    base_url: \"http://0.0.0.0:20129/v1\"",
            "  2:",
            "    model: 'm2'",
            "    provider: other",
            "    base_url: \"http://example.com\"",
            "  __proto__:",
            "    provider: custom",
            "    base_url: \"http://localhost:1/v1\"",
            "",
            "stt:",
            "  enabled: \"true\"",
            "  provider: openai",
            "  openai:",
            "    model: \"groq/whisper-large-v3\"",
            "    base_url: \"http://127.0.0.1:20129/v1\"",
            "    api_key: ${OPENAI_API_KEY}",
            "",
        ]
        .join("\n");
        std::fs::write(&config_path, &yaml).unwrap();

        let HermesSettingsOutcome::Ok(v) = hermes_settings_response(&home, None, false) else {
            panic!("harus Ok");
        };
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            format!(
                r#"{{"installed":true,"profile":{{"name":"default","dir":"{0}/.hermes","isDefault":true}},"settings":{{"model":{{"default":"openai/gpt","provider":"custom","base_url":"http://localhost:20129/v1","api_key":"${{OPENAI_API_KEY}}"}},"delegation":{{"model":"openai/mini","provider":"custom","base_url":"http://127.0.0.1:20129/v1"}},"auxiliary":{{"2":{{"model":"m2","provider":"other","base_url":"http://example.com"}},"10":{{"model":"openai/a","provider":"custom","base_url":"http://0.0.0.0:20129/v1"}}}},"stt":{{"enabled":"true","provider":"openai","model":"groq/whisper-large-v3","base_url":"http://127.0.0.1:20129/v1","api_key":"${{OPENAI_API_KEY}}"}}}},"hasYurRouter":true,"hasYurRouterStt":true,"configPath":"{0}/.hermes/config.yaml"}}"#,
                home.to_str().unwrap()
            )
        );

        // Profil bernama: dir ada -> ok; tidak ada -> 404; nama invalid -> 400.
        let profile_dir = home.join(".hermes").join("profiles").join("coder");
        std::fs::create_dir_all(&profile_dir).unwrap();
        let HermesSettingsOutcome::Ok(v) = hermes_settings_response(&home, Some(" coder "), false)
        else {
            panic!("harus Ok");
        };
        assert_eq!(v["profile"]["name"], serde_json::json!("coder"));
        assert_eq!(v["profile"]["isDefault"], serde_json::json!(false));
        assert_eq!(v["settings"]["model"], serde_json::Value::Null);
        match hermes_settings_response(&home, Some("hilang"), false) {
            HermesSettingsOutcome::NotFound(msg) => {
                assert_eq!(msg, "Hermes profile \"hilang\" not found")
            }
            _ => panic!("harus NotFound"),
        }
        match hermes_settings_response(&home, Some("bad name"), false) {
            HermesSettingsOutcome::BadRequest(msg) => assert_eq!(
                msg,
                "Invalid Hermes profile name (letters, digits, - and _ only, max 64 chars)"
            ),
            _ => panic!("harus BadRequest"),
        }
        let HermesSettingsOutcome::Ok(v) = hermes_settings_response(&home, Some("  "), false)
        else {
            panic!("harus Ok");
        };
        assert_eq!(v["profile"]["name"], serde_json::json!("default"));

        // STT varian: provider non-openai / api_key lain -> false; blok absen -> null.
        let stt = parse_stt_block(&lines(
            "stt:\n  provider: \"openai\"\n  openai:\n    base_url: x\n    api_key: k\n",
        ))
        .unwrap();
        assert!(!is_yur_router_stt(&stt));
        assert!(parse_stt_block(&lines("model: \"\"\n")).is_none());
        assert!(is_yur_router_stt(
            &parse_stt_block(&lines(
                "stt:\n  provider: openai\n  openai:\n    base_url: http://127.0.0.1:20129/v1\n    api_key: \"${OPENAI_API_KEY}\"\n"
            ))
            .unwrap()
        ));

        // Tidak terpasang -> { installed:false, settings:null, message }.
        std::fs::remove_file(&config_path).unwrap();
        let HermesSettingsOutcome::Ok(v) = hermes_settings_response(&home, None, false) else {
            panic!("harus Ok");
        };
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"installed":false,"settings":null,"message":"Hermes Agent is not installed"}"#
        );
        // Lone CR / U+2028 / non-UTF8 / direktori -> fallback Node.
        for raw in [
            "model:\r  provider: custom",
            "model:\n  provider: custom\u{2028}",
            "model:\n  provider: custom\u{2029}",
        ] {
            std::fs::write(&config_path, raw).unwrap();
            assert!(matches!(
                hermes_settings_response(&home, None, true),
                HermesSettingsOutcome::Fallback
            ));
        }
        std::fs::write(&config_path, [0xff, 0xfe]).unwrap();
        assert!(matches!(
            hermes_settings_response(&home, None, true),
            HermesSettingsOutcome::Fallback
        ));
        std::fs::remove_file(&config_path).unwrap();
        std::fs::create_dir_all(&config_path).unwrap();
        assert!(matches!(
            hermes_settings_response(&home, None, true),
            HermesSettingsOutcome::Fallback
        ));
        std::fs::remove_dir_all(&home).ok();
    }
}
