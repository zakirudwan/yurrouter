//! R3 — deteksi span PII (`detectPiiSpans` di
//! `src/lib/yur/piiMasking.js`): email, telepon Indonesia, NIK 16
//! digit, nomor kartu (Luhn), NPWP, dan pola kustom literal.
//!
//! Ini kerja CPU-bound paling murni di pipeline: lima pemindaian
//! regex atas teks pesan penuh per request (opt-in masking). Port
//! ini scanner tangan tanpa crate regex — pola-pola JS-nya cukup
//! sederhana untuk ditiru persis, termasuk semantik `matchAll`
//! (kiri-ke-kanan, greedy, tidak tumpang tindih, pencarian lanjut
//! dari akhir match walaupun match-nya ditolak validasi lanjutan
//! seperti `validPhoneSpan`).
//!
//! Koordinat span yang keluar adalah offset UTF-16 (indeks string
//! JS), bukan byte/char Rust — pemanggil JS memakai `slice(start,
//! end)`. Nilai span dipotong dari teks asli di sini supaya bentuk
//! `{start, end, type, value}` identik dengan fallback.
//!
//! Batasan yang dijaga wrapper JS (`native.js`): teks/pola yang
//! mengandung U+0130 (İ, lowercase JS jadi dua code unit) atau
//! U+03A3 (Σ, lowercase JS tergantung posisi kata: σ/ς) TIDAK
//! menyeberang ke sini — fallback JS yang menangani, supaya hasil
//! pencarian pola kustom case-insensitive tidak pernah bergeser.
//! Surrogate tunggal juga jatuh ke fallback (napi menolaknya).

use crate::js::is_js_whitespace;

/// Satu span PII terdeteksi, koordinat UTF-16 seperti indeks JS.
#[derive(Debug, Clone, PartialEq)]
pub struct PiiSpan {
    pub start: u32,
    pub end: u32,
    pub kind: &'static str,
    pub value: String,
}

/// Kandidat sebelum resolusi tumpang tindih (indeks char internal).
#[derive(Debug, Clone)]
struct Candidate {
    start: usize,
    end: usize,
    kind: &'static str,
}

fn priority(kind: &str) -> u8 {
    // TYPE_PRIORITY piiMasking.js (kecil = menang).
    match kind {
        "EMAIL" => 1,
        "PHONE" => 2,
        "NPWP" => 3,
        "CARD" | "NIK" => 4,
        _ => 5, // CUSTOM
    }
}

/// Validasi Luhn persis `luhnValid` piiMasking.js: digit non-ASCII
/// atau karakter lain langsung false, panjang minimal 13.
pub fn luhn_valid(digits: &str) -> bool {
    let bytes = digits.as_bytes();
    let mut sum: u32 = 0;
    let mut double_it = false;
    for i in (0..bytes.len()).rev() {
        let mut d = bytes[i] as i32 - 48;
        if !(0..=9).contains(&d) {
            return false;
        }
        if double_it {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d as u32;
        double_it = !double_it;
    }
    // JS menghitung panjang UTF-16; input non-ASCII sudah false di
    // atas lewat cek digit per byte... kecuali byte UTF-8 yang
    // kebetulan 48..=57 tidak ada (byte lanjutan >= 0x80), jadi
    // panjang byte == panjang digit untuk semua yang lolos.
    bytes.len() >= 13 && sum % 10 == 0
}

fn is_digit(c: char) -> bool {
    c.is_ascii_digit()
}

fn digits_only(chars: &[char]) -> String {
    chars.iter().filter(|c| is_digit(**c)).collect()
}

/// `isGrouped4444`: ^\d{4}[ \-]\d{4}[ \-]\d{4}[ \-]\d{4}$ atas
/// span yang di-trim JS.
fn is_grouped_4444(span: &[char]) -> bool {
    let mut lo = 0;
    let mut hi = span.len();
    while lo < hi && is_js_whitespace(span[lo]) {
        lo += 1;
    }
    while hi > lo && is_js_whitespace(span[hi - 1]) {
        hi -= 1;
    }
    let s = &span[lo..hi];
    if s.len() != 19 {
        return false;
    }
    for (i, c) in s.iter().enumerate() {
        if matches!(i, 4 | 9 | 14) {
            if *c != ' ' && *c != '-' {
                return false;
            }
        } else if !is_digit(*c) {
            return false;
        }
    }
    true
}

/// `classifyDigitRun` piiMasking.js apa adanya.
fn classify_digit_run(span: &[char]) -> Option<&'static str> {
    let digits = digits_only(span);
    let len = digits.len();
    if !(13..=19).contains(&len) {
        return None;
    }
    if is_grouped_4444(span) {
        return if luhn_valid(&digits) { Some("CARD") } else { None };
    }
    if len == 16 {
        return Some("NIK");
    }
    if len == 15 {
        if (digits.starts_with("34") || digits.starts_with("37")) && luhn_valid(&digits) {
            return Some("CARD");
        }
        return Some("NPWP");
    }
    if luhn_valid(&digits) {
        Some("CARD")
    } else {
        None
    }
}

/// `validPhoneSpan`: tetangga digit membatalkan; digit dinormalisasi
/// 0… -> 62… lalu wajib ^628\d{8,11}$.
fn valid_phone_span(span: &[char], start: usize, chars: &[char]) -> bool {
    if start > 0 && is_digit(chars[start - 1]) {
        return false;
    }
    let end = start + span.len();
    if end < chars.len() && is_digit(chars[end]) {
        return false;
    }
    let mut d = digits_only(span);
    if let Some(rest) = d.strip_prefix('0') {
        d = format!("62{rest}");
    }
    let b = d.as_bytes();
    (11..=14).contains(&b.len())
        && d.starts_with("628")
        && b.iter().all(|c| c.is_ascii_digit())
}

// ─── Scanner per pola (semantik matchAll) ────────────────────────────────

fn is_email_local(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-')
}

fn is_email_domain(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '.' || c == '-'
}

/// EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g
///
/// Di posisi awal: local part greedy (kelasnya tidak memuat '@',
/// jadi backtrack local tidak pernah menolong), lalu domain greedy
/// dengan backtrack mencari '.' paling kanan yang diikuti >= 2
/// huruf — persis urutan coba regex. Match boleh berakhir sebelum
/// akhir run domain (mis. a@b.co1 -> "a@b.co").
fn scan_emails(chars: &[char], out: &mut Vec<Candidate>) {
    let n = chars.len();
    let mut i = 0;
    while i < n {
        if !is_email_local(chars[i]) {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < n && is_email_local(chars[j]) {
            j += 1;
        }
        // j = akhir run local. Awal di dalam run berakhir di tempat
        // yang sama, jadi kegagalan di sini berarti lompat ke j.
        let matched = if j < n && chars[j] == '@' {
            let d_start = j + 1;
            let mut d_end = d_start;
            while d_end < n && is_email_domain(chars[d_end]) {
                d_end += 1;
            }
            // '.' paling kanan di (d_start, d_end) dengan >=2 huruf
            // sesudahnya; domain sebelum '.' minimal 1 karakter.
            let mut found = None;
            let mut p = d_end;
            while p > d_start + 1 {
                p -= 1;
                if chars[p] != '.' {
                    continue;
                }
                let mut letters = 0;
                while p + 1 + letters < n && chars[p + 1 + letters].is_ascii_alphabetic() {
                    letters += 1;
                }
                if letters >= 2 {
                    found = Some(p + 1 + letters);
                    break;
                }
            }
            found
        } else {
            None
        };
        match matched {
            Some(end) => {
                out.push(Candidate { start: i, end, kind: "EMAIL" });
                i = end;
            }
            None => i = j,
        }
    }
}

/// Satu percobaan PHONE_RE di posisi `i`:
/// (?:\+62|62|0)[\s\-]?8\d[\d\s\-]{6,12}\d — alternatif dicoba
/// urut, pemisah opsional greedy, ekor {6,12} greedy dengan
/// backtrack sampai karakter berikutnya digit.
fn phone_match_at(chars: &[char], i: usize) -> Option<usize> {
    let n = chars.len();
    let alternatives: &[&[char]] = &[&['+', '6', '2'], &['6', '2'], &['0']];
    for alt in alternatives {
        if i + alt.len() > n || &chars[i..i + alt.len()] != *alt {
            continue;
        }
        let after_alt = i + alt.len();
        // [\s\-]? greedy: coba dengan pemisah dulu, lalu tanpa.
        let sep_options: &[bool] = if after_alt < n
            && (is_js_whitespace(chars[after_alt]) || chars[after_alt] == '-')
        {
            &[true, false]
        } else {
            &[false]
        };
        for with_sep in sep_options {
            let mut p = after_alt + usize::from(*with_sep);
            if p >= n || chars[p] != '8' {
                continue;
            }
            p += 1;
            if p >= n || !is_digit(chars[p]) {
                continue;
            }
            p += 1;
            // [\d\s\-]{6,12} lalu \d.
            let mut run = 0;
            while run < 12 && p + run < n {
                let c = chars[p + run];
                if is_digit(c) || is_js_whitespace(c) || c == '-' {
                    run += 1;
                } else {
                    break;
                }
            }
            let mut take = run;
            while take >= 6 {
                let end = p + take;
                if end < n && is_digit(chars[end]) {
                    return Some(end + 1);
                }
                if take == 0 {
                    break;
                }
                take -= 1;
            }
        }
    }
    None
}

fn scan_phones(chars: &[char], out: &mut Vec<Candidate>) {
    let n = chars.len();
    let mut i = 0;
    while i < n {
        // Alternatif pola hanya mulai dari '+', '6', atau '0'.
        if !matches!(chars[i], '+' | '6' | '0') {
            i += 1;
            continue;
        }
        match phone_match_at(chars, i) {
            Some(end) => {
                // Span JS membuang [\s\-]+ di ekor sebelum validasi;
                // pencarian matchAll tetap lanjut dari akhir match.
                let mut span_end = end;
                while span_end > i
                    && (is_js_whitespace(chars[span_end - 1]) || chars[span_end - 1] == '-')
                {
                    span_end -= 1;
                }
                if valid_phone_span(&chars[i..span_end], i, chars) {
                    out.push(Candidate { start: i, end: span_end, kind: "PHONE" });
                }
                i = end;
            }
            None => i += 1,
        }
    }
}

/// NPWP_DOTTED_RE = /\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}/g (20 char).
fn scan_npwp_dotted(chars: &[char], out: &mut Vec<Candidate>) {
    const SHAPE: &[char] = &[
        'd', 'd', '.', 'd', 'd', 'd', '.', 'd', 'd', 'd', '.', 'd', '-', 'd', 'd', 'd', '.', 'd',
        'd', 'd',
    ];
    let n = chars.len();
    let mut i = 0;
    while i + SHAPE.len() <= n {
        // Precheck murah: digit awal + titik di posisi 2/6/10/16.
        if !is_digit(chars[i])
            || chars[i + 2] != '.'
            || chars[i + 6] != '.'
            || chars[i + 10] != '.'
            || chars[i + 12] != '-'
            || chars[i + 16] != '.'
        {
            i += 1;
            continue;
        }
        let ok = SHAPE.iter().enumerate().all(|(k, s)| {
            if *s == 'd' {
                is_digit(chars[i + k])
            } else {
                chars[i + k] == *s
            }
        });
        if ok {
            out.push(Candidate { start: i, end: i + SHAPE.len(), kind: "NPWP" });
            i += SHAPE.len();
        } else {
            i += 1;
        }
    }
}

fn is_hex(c: char) -> bool {
    c.is_ascii_hexdigit()
}

/// UUID_GLOBAL_RE — span-nya hanya untuk mengecualikan digit run
/// di dalamnya, bukan kandidat sendiri.
fn scan_uuid_spans(chars: &[char]) -> Vec<(usize, usize)> {
    const GROUPS: &[usize] = &[8, 4, 4, 4, 12];
    let total: usize = GROUPS.iter().sum::<usize>() + 4;
    let n = chars.len();
    let mut spans = Vec::new();
    let mut i = 0;
    while i + total <= n {
        // Precheck: hex awal + '-' di posisi grup pertama/terakhir.
        if !is_hex(chars[i]) || chars[i + 8] != '-' || chars[i + 23] != '-' {
            i += 1;
            continue;
        }
        let mut p = i;
        let mut ok = true;
        for (gi, group) in GROUPS.iter().enumerate() {
            for _ in 0..*group {
                if !is_hex(chars[p]) {
                    ok = false;
                    break;
                }
                p += 1;
            }
            if !ok {
                break;
            }
            if gi + 1 < GROUPS.len() {
                if chars[p] != '-' {
                    ok = false;
                    break;
                }
                p += 1;
            }
        }
        if ok {
            spans.push((i, i + total));
            i += total;
        } else {
            i += 1;
        }
    }
    spans
}

/// DIGIT_RUN_RE = /\d(?:[.\s\-]?\d){7,19}/g — greedy: tiap putaran
/// mengambil pemisah+digit bila bisa, kalau tidak digit saja.
/// Jumlah putaran maksimum yang tercapai adalah yang regex pakai;
/// backtrack tidak menambah putaran.
fn digit_run_match_at(chars: &[char], i: usize) -> Option<usize> {
    let n = chars.len();
    if i >= n || !is_digit(chars[i]) {
        return None;
    }
    let mut p = i + 1;
    let mut count = 0;
    while count < 19 {
        if p + 1 < n
            && (chars[p] == '.' || is_js_whitespace(chars[p]) || chars[p] == '-')
            && is_digit(chars[p + 1])
        {
            p += 2;
            count += 1;
        } else if p < n && is_digit(chars[p]) {
            p += 1;
            count += 1;
        } else {
            break;
        }
    }
    if count >= 7 {
        Some(p)
    } else {
        None
    }
}

fn scan_digit_runs(chars: &[char], uuid_spans: &[(usize, usize)], out: &mut Vec<Candidate>) {
    let n = chars.len();
    let mut i = 0;
    while i < n {
        if !is_digit(chars[i]) {
            i += 1;
            continue;
        }
        match digit_run_match_at(chars, i) {
            Some(end) => {
                let inside_uuid = uuid_spans.iter().any(|(s, e)| i >= *s && end <= *e);
                if !inside_uuid {
                    if let Some(kind) = classify_digit_run(&chars[i..end]) {
                        out.push(Candidate { start: i, end, kind });
                    }
                }
                i = end;
            }
            None => i += 1,
        }
    }
}

/// Pola kustom: literal case-insensitive, maks 100 kemunculan per
/// pola, tidak tumpang tindih per pola. Lowercase sekali untuk
/// teks (JS asli menghitung ulang `text.toLowerCase()` tiap
/// putaran — hasil sama, kerja jauh lebih sedikit; fallback JS
/// juga sudah dirapikan ke bentuk ini).
fn scan_custom(chars: &[char], patterns: &[String], out: &mut Vec<Candidate>) {
    if patterns.is_empty() {
        return;
    }
    // Lowercase per char; wrapper menjamin tidak ada İ/Σ sehingga
    // pemetaan char-ke-char (dan offset UTF-16) tidak bergeser.
    let lower: Vec<char> = chars
        .iter()
        .flat_map(|c| c.to_lowercase())
        .collect();
    // Bila ada char yang lowercase-nya multi-char di luar gerbang
    // wrapper, indeks bergeser — jangan tebak: kosongkan hasil
    // kustom dan biarkan... tidak, itu mengubah hasil diam-diam.
    // Gerbang wrapper + assert debug; jalur produksi tidak sampai
    // sini dengan İ/Σ.
    debug_assert_eq!(lower.len(), chars.len());
    if lower.len() != chars.len() {
        return;
    }
    for pattern in patterns {
        let needle: Vec<char> = pattern
            .chars()
            .flat_map(|c| c.to_lowercase())
            .collect();
        if needle.is_empty() || needle.len() > lower.len() {
            continue;
        }
        let mut from = 0;
        let mut found = 0;
        while found < 100 {
            let mut hit = None;
            let mut i = from;
            while i + needle.len() <= lower.len() {
                if lower[i] == needle[0] && lower[i..i + needle.len()] == needle[..] {
                    hit = Some(i);
                    break;
                }
                i += 1;
            }
            let Some(idx) = hit else { break };
            out.push(Candidate {
                start: idx,
                end: idx + needle.len(),
                kind: "CUSTOM",
            });
            from = idx + needle.len();
            found += 1;
        }
    }
}

/// Inti `detectPiiSpans` tanpa memo/normalisasi pola (keduanya
/// tetap di JS): `patterns` sudah ternormalisasi
/// (trim/dedup/batas) oleh pemanggil.
pub fn detect_pii_spans(text: &str, patterns: &[String]) -> Vec<PiiSpan> {
    let chars: Vec<char> = text.chars().collect();
    // Offset UTF-16 + byte per indeks char (termasuk sentinel
    // akhir). Teks ASCII murni (kasus umum pesan): indeks char =
    // offset UTF-16 = offset byte, tabel tidak perlu dibangun.
    let ascii = text.is_ascii();
    let (mut utf16_at, mut byte_at) = (Vec::new(), Vec::new());
    if !ascii {
        utf16_at.reserve(chars.len() + 1);
        byte_at.reserve(chars.len() + 1);
        let (mut u, mut b) = (0u32, 0usize);
        for c in &chars {
            utf16_at.push(u);
            byte_at.push(b);
            u += c.len_utf16() as u32;
            b += c.len_utf8();
        }
        utf16_at.push(u);
        byte_at.push(b);
    }
    let utf16_of = |idx: usize| -> u32 {
        if ascii { idx as u32 } else { utf16_at[idx] }
    };
    let byte_of = |idx: usize| -> usize {
        if ascii { idx } else { byte_at[idx] }
    };

    let mut candidates: Vec<Candidate> = Vec::new();
    // Urutan push sama dengan JS (sort stabil menentukan seri).
    scan_emails(&chars, &mut candidates);
    scan_phones(&chars, &mut candidates);
    scan_npwp_dotted(&chars, &mut candidates);
    let uuid_spans = scan_uuid_spans(&chars);
    scan_digit_runs(&chars, &uuid_spans, &mut candidates);
    scan_custom(&chars, patterns, &mut candidates);

    // Resolusi tumpang tindih JS: urut (start, prioritas, panjang
    // menurun), ambil yang tidak menyentuh span diterima terakhir.
    // Start/panjang dalam char setara urutan UTF-16 untuk span yang
    // mulai di batas char yang sama... kecuali dua kandidat mulai
    // di char sama: prioritas yang menentukan, sama seperti JS.
    candidates.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then(priority(a.kind).cmp(&priority(b.kind)))
            .then((b.end - b.start).cmp(&(a.end - a.start)))
    });
    let mut accepted: Vec<PiiSpan> = Vec::new();
    let mut last_end: i64 = -1;
    for c in candidates {
        if (c.start as i64) < last_end {
            continue;
        }
        last_end = c.end as i64;
        accepted.push(PiiSpan {
            start: utf16_of(c.start),
            end: utf16_of(c.end),
            kind: c.kind,
            value: text[byte_of(c.start)..byte_of(c.end)].to_owned(),
        });
    }
    accepted
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(text: &str) -> Vec<(u32, u32, &'static str)> {
        detect_pii_spans(text, &[])
            .iter()
            .map(|s| (s.start, s.end, s.kind))
            .collect()
    }

    #[test]
    fn luhn_matches_js() {
        assert!(luhn_valid("4111111111111111"));
        assert!(!luhn_valid("4111111111111112"));
        assert!(luhn_valid("378282246310005"));
        assert!(!luhn_valid("123456789012345"));
        assert!(!luhn_valid("4111"));
        assert!(!luhn_valid("411111111111111a"));
        assert!(!luhn_valid(""));
    }

    #[test]
    fn email_phone_nik_card_npwp() {
        assert_eq!(spans("hubungi a@b.com ya"), vec![(8, 15, "EMAIL")]);
        // Match email berhenti sebelum digit ekor domain.
        assert_eq!(spans("a@b.co1"), vec![(0, 6, "EMAIL")]);
        assert_eq!(spans("telp 081234567890"), vec![(5, 17, "PHONE")]);
        assert_eq!(spans("+62 812-3456-7890"), vec![(0, 17, "PHONE")]);
        assert_eq!(spans("NIK 3201234567890123"), vec![(4, 20, "NIK")]);
        assert_eq!(spans("kartu 4111 1111 1111 1111"), vec![(6, 25, "CARD")]);
        assert_eq!(spans("npwp 12.345.678.9-012.345"), vec![(5, 25, "NPWP")]);
        assert_eq!(spans("biasa saja 12345"), vec![]);
    }

    #[test]
    fn uuid_digit_segments_not_masked() {
        let text = "id 550e8400-e29b-41d4-a716-446655440000 selesai";
        assert_eq!(spans(text), vec![]);
    }

    #[test]
    fn utf16_offsets_with_astral() {
        // 😀 = 2 code unit UTF-16.
        let got = detect_pii_spans("😀 a@b.com", &[]);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].start, got[0].end), (3, 10));
        assert_eq!(got[0].value, "a@b.com");
    }

    #[test]
    fn custom_literal_case_insensitive() {
        let pats = vec!["Budi Santoso".to_owned()];
        let got = detect_pii_spans("halo budi santoso dan BUDI SANTOSO", &pats);
        assert_eq!(got.len(), 2);
        assert!(got.iter().all(|s| s.kind == "CUSTOM"));
    }

    #[test]
    fn overlap_priority_email_wins() {
        // Digit run di dalam email tidak boleh menang.
        let got = spans("x3201234567890123@b.com");
        assert_eq!(got, vec![(0, 23, "EMAIL")]);
    }
}
