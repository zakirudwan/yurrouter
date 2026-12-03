//! R3 — `liteText` kompresi konteks (`contextCompression.js`):
//! rapikan whitespace di luar blok fenced ``` tanpa mengubah kata.
//!
//! Kerja teks murni per pesan lama pada mode lite/dedup/trim
//! (opt-in). Port persis: segmen fenced tidak disentuh sama
//! sekali, indentasi awal baris dipertahankan, spasi/tab ganda di
//! tengah baris jadi satu spasi, trailing space/tab dibuang, dan
//! 3+ newline berurutan di segmen non-fence jadi 2.
//!
//! Hanya ASCII (spasi, tab, newline, backtick) yang istimewa, jadi
//! pemindaian byte aman untuk UTF-8: byte lanjutan tidak pernah
//! sama dengan byte ASCII.

/// Pecah seperti `splitFenced`: segmen fenced mulai di ``` pertama
/// dan berakhir di ``` berikutnya (inklusif) atau akhir teks —
/// cermin regex /(```[\s\S]*?(?:```|$))/g yang lazy.
fn split_fenced(text: &str) -> Vec<(bool, &str)> {
    let bytes = text.as_bytes();
    let mut parts = Vec::new();
    let mut i = 0;
    let mut seg_start = 0;
    while i + 3 <= bytes.len() {
        if &bytes[i..i + 3] == b"```" {
            if seg_start < i {
                parts.push((false, &text[seg_start..i]));
            }
            // Cari penutup ``` mulai sesudah pembuka.
            let mut j = i + 3;
            let mut end = bytes.len();
            while j + 3 <= bytes.len() {
                if &bytes[j..j + 3] == b"```" {
                    end = j + 3;
                    break;
                }
                j += 1;
            }
            parts.push((true, &text[i..end]));
            i = end;
            seg_start = end;
        } else {
            i += 1;
        }
    }
    if seg_start < bytes.len() {
        parts.push((false, &text[seg_start..]));
    }
    parts
}

/// `liteSegment`: per baris, leading [ \t]* utuh, sisanya trailing
/// [ \t]+ dibuang dan [ \t]{2,} jadi satu spasi; lalu \n{3,} ->
/// \n\n untuk seluruh segmen.
fn lite_segment(text: &str, out: &mut String) {
    let seg_start = out.len();
    for (idx, line) in text.split('\n').enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let bytes = line.as_bytes();
        let mut lead = 0;
        while lead < bytes.len() && (bytes[lead] == b' ' || bytes[lead] == b'\t') {
            lead += 1;
        }
        out.push_str(&line[..lead]);
        // Sisa baris tanpa trailing [ \t]+.
        let mut rest_end = bytes.len();
        while rest_end > lead && (bytes[rest_end - 1] == b' ' || bytes[rest_end - 1] == b'\t') {
            rest_end -= 1;
        }
        let rest = &line[lead..rest_end];
        // [ \t]{2,} -> " " (run tunggal dipertahankan apa adanya,
        // termasuk tab tunggal).
        let rb = rest.as_bytes();
        let mut i = 0;
        let mut chunk_start = 0;
        while i < rb.len() {
            if rb[i] == b' ' || rb[i] == b'\t' {
                let mut j = i;
                while j < rb.len() && (rb[j] == b' ' || rb[j] == b'\t') {
                    j += 1;
                }
                if j - i >= 2 {
                    out.push_str(&rest[chunk_start..i]);
                    out.push(' ');
                    chunk_start = j;
                }
                i = j;
            } else {
                i += 1;
            }
        }
        out.push_str(&rest[chunk_start..]);
    }
    // \n{3,} -> \n\n, hanya di dalam segmen ini (regex JS bekerja
    // per segmen, bukan lintas fence).
    let seg = out[seg_start..].to_owned();
    if seg.contains("\n\n\n") {
        out.truncate(seg_start);
        let mut run = 0;
        for c in seg.chars() {
            if c == '\n' {
                run += 1;
                if run <= 2 {
                    out.push(c);
                }
            } else {
                run = 0;
                out.push(c);
            }
        }
    }
}

/// `liteText` utuh. Input sudah string dari wrapper JS
/// (`String(text)` di splitFenced asli dijaga di sana).
pub fn lite_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (fenced, seg) in split_fenced(text) {
        if fenced {
            out.push_str(seg);
        } else {
            lite_segment(seg, &mut out);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lite_rapikan_whitespace() {
        assert_eq!(lite_text("halo   dunia  \n\n\n\nbaru"), "halo dunia\n\nbaru");
        // Indentasi awal utuh, tab tunggal di tengah utuh.
        assert_eq!(lite_text("  indent  tetap"), "  indent tetap");
        assert_eq!(lite_text("a\tb"), "a\tb");
        assert_eq!(lite_text("a \t b"), "a b");
        assert_eq!(lite_text(""), "");
        assert_eq!(lite_text("tanpa perubahan"), "tanpa perubahan");
    }

    #[test]
    fn fence_tidak_disentuh() {
        let text = "sebelum   fence\n```js\nconst  x   =  1;\n\n\n```\nsesudah   fence";
        assert_eq!(
            lite_text(text),
            "sebelum fence\n```js\nconst  x   =  1;\n\n\n```\nsesudah fence"
        );
        // Fence tak tertutup: sampai akhir teks fenced.
        assert_eq!(lite_text("a  b\n```\nc   d"), "a b\n```\nc   d");
        // Enam backtick = satu fence kosong.
        assert_eq!(lite_text("x  y``````z  w"), "x y``````z w");
    }

    #[test]
    fn newline_lintas_fence_tidak_digabung() {
        // \n{3,} hanya per segmen: dua newline sebelum fence dan
        // sesudahnya bukan satu run.
        assert_eq!(lite_text("a\n\n```\nx\n```\n\nb"), "a\n\n```\nx\n```\n\nb");
    }
}
