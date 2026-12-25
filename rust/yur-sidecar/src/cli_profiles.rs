//! Batch API #24: GET /api/cli-tools/hermes-profiles +
//! GET /api/cli-tools/codex-profiles read-only aman
//! (docs/rust-cli-tools-profiles-spec.md). Murni baca
//! filesystem di bawah HOME: hermes hanya membaca
//! config.yaml + profile.yaml (file identitas lain
//! hanya di-stat, api_key tidak pernah diambil),
//! codex hanya membaca *.config.toml. Apa pun di
//! luar subset pasti -> None = fallback Node utuh
//! (termasuk 500 route JS).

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

/// parseAuxRoles: peran tepat 2 spasi + badan
/// indentasi >=4/kosong; duplikat ditimpa;
/// `__proto__` tidak masuk Object.values JS.
fn parse_aux_roles(all: &[Line]) -> Vec<ProviderBase> {
    let Some(body) = block_body(all, "auxiliary") else {
        return Vec::new();
    };
    let mut roles: Vec<(String, ProviderBase)> = Vec::new();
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
            let cfg = ProviderBase {
                provider: parse_kv(&sub, "provider"),
                base_url: parse_kv(&sub, "base_url"),
            };
            if let Some(slot) = roles.iter_mut().find(|(name, _)| *name == role) {
                slot.1 = cfg;
            } else {
                roles.push((role, cfg));
            }
        }
        i = j.max(i + 1);
    }
    roles.into_iter().map(|(_, cfg)| cfg).collect()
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
}
