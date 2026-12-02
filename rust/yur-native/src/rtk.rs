//! R2 unit 3b — inti murni RTK (rtk.js): `deduplicateLines` dan
//! `normalizeCommand`. Filter regex 55 pola tetap di JS (pola RE2
//! sumbernya tidak selalu sah sebagai regex Rust, dan menyeberangkan
//! teks per filter tidak menguntungkan); yang di-port adalah dua
//! fungsi teks murni tanpa regex.

use crate::js::{is_js_whitespace, js_trim};

/// Cermin `deduplicateLines` rtk.js untuk input string (wrapper JS
/// menjaga kasus non-string: hasil aslinya mengembalikan input apa
/// adanya). Baris berurutan sama (persis, atau trim-sama bila tidak
/// kosong) diringkas: 2x tetap dua baris, >=3x jadi baris +
/// `... (repeated N times)`.
pub fn deduplicate_lines(s: &str) -> (String, bool) {
    let lines: Vec<&str> = s.split('\n').collect();
    if lines.len() < 2 {
        return (s.to_owned(), false);
    }
    let mut out: Vec<String> = Vec::new();
    let mut changed = false;
    let mut i = 0;
    while i < lines.len() {
        let cur = lines[i];
        let trimmed = js_trim(cur);
        let mut j = i + 1;
        while j < lines.len()
            && (lines[j] == cur || (!trimmed.is_empty() && js_trim(lines[j]) == trimmed))
        {
            j += 1;
        }
        let count = j - i;
        out.push(cur.to_owned());
        if count >= 3 {
            out.push(format!("... (repeated {} times)", count - 1));
            changed = true;
        } else if count == 2 {
            out.push(lines[i + 1].to_owned());
        }
        i = j;
    }
    (out.join("\n"), changed)
}

/// Cermin `normalizeCommand` rtk.js: "git -C /repo diff" -> "git diff"
/// (flag global git dibuang). Input sudah `String(cmd || "")` dari
/// wrapper; trim dan split memakai himpunan whitespace JS (`\s`).
pub fn normalize_command(cmd: &str) -> String {
    let c = js_trim(cmd);
    if !c.starts_with("git ") {
        return c.to_owned();
    }
    let fields: Vec<&str> = c
        .split(is_js_whitespace)
        .filter(|f| !f.is_empty())
        .collect();
    let mut i = 1;
    while i < fields.len() && fields[i].starts_with('-') {
        if matches!(
            fields[i],
            "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--exec-path"
                | "--super-prefix"
        ) {
            i += 2;
        } else {
            i += 1;
        }
    }
    if i >= fields.len() {
        return c.to_owned();
    }
    format!("git {}", fields[i..].join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedup_runs() {
        assert_eq!(deduplicate_lines("satu"), ("satu".to_owned(), false));
        assert_eq!(
            deduplicate_lines("a\na\nb"),
            ("a\na\nb".to_owned(), false)
        );
        assert_eq!(
            deduplicate_lines("a\na\na\na\nb"),
            ("a\n... (repeated 3 times)\nb".to_owned(), true)
        );
        // Trim-sama dihitung sama, baris pertama dipertahankan apa adanya.
        assert_eq!(
            deduplicate_lines("  x\nx\n x "),
            ("  x\n... (repeated 2 times)".to_owned(), true)
        );
        // Baris kosong hanya sama persis.
        assert_eq!(
            deduplicate_lines("\n\n\n"),
            ("\n... (repeated 3 times)".to_owned(), true)
        );
    }

    #[test]
    fn normalize_git_command() {
        assert_eq!(normalize_command("git -C /repo diff"), "git diff");
        assert_eq!(normalize_command("git --git-dir=/x log"), "git log");
        assert_eq!(normalize_command("  ls -la  "), "ls -la");
        assert_eq!(normalize_command("git -C /repo"), "git -C /repo");
        assert_eq!(normalize_command("git status"), "git status");
        assert_eq!(normalize_command(""), "");
    }
}
