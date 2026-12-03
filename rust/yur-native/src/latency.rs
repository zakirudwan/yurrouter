//! R4 (modul kedua) — inti murni `latency.js`: keputusan drift
//! terhadap baseline sendiri (`detectLatencyDrift`) dan rata-rata
//! jalan baseline (`measureAndRecordLatency`).
//!
//! Yang TETAP di JS: pengukuran streaming, DB, string reason
//! (termasuk `toFixed(2)`-nya — rasio mentah ikut dikembalikan
//! supaya reason dibangun dari angka yang sama persis), dan koersi
//! bentuk objek baseline/current. Yang menyeberang hanya angka
//! primitif yang sudah dikoersi `Number(...)` oleh wrapper.
//!
//! Drift = sinyal curiga, bukan bukti palsu (lihat latency.js):
//! TTFT atau kecepatan berubah >1,5x (atau <1/1,5x) dari baseline,
//! butuh >=3 sampel baseline dan pengukuran yang berhasil.

/// Drift bila rasio melewati faktor ini (DRIFT_RATIO latency.js).
pub const DRIFT_RATIO: f64 = 1.5;
/// Sampel baseline minimum untuk menilai drift (DRIFT_MIN_SAMPLES).
pub const DRIFT_MIN_SAMPLES: f64 = 3.0;

/// `Math.round` JS: setengah selalu ke atas, dan hasil nol dari
/// masukan negatif adalah -0 (`Math.round(-0.4)` === -0, terlihat
/// lewat Object.is). `(x + 0.5).floor()` saja memberi +0 di sana,
/// jadi tanda nolnya dipulihkan eksplisit.
pub fn js_math_round(x: f64) -> f64 {
    let r = (x + 0.5).floor();
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

/// Hasil inti detectLatencyDrift. Rasio `*_raw` belum dibulatkan
/// (untuk string reason JS); `ttft_ratio`/`tps_ratio` adalah yang
/// dilaporkan API (dibulatkan 2 desimal). Semua None bila drift
/// belum bisa dinilai.
#[derive(Debug, Clone, PartialEq)]
pub struct LatencyDrift {
    pub drift: bool,
    pub ttft_ratio: Option<f64>,
    pub tps_ratio: Option<f64>,
    pub ttft_ratio_raw: Option<f64>,
    pub tps_ratio_raw: Option<f64>,
}

/// Keputusan drift. `samples` = baseline?.samples ?? 0 yang sudah
/// dikoersi angka wrapper (gerbang `samples < 3` di sini meniru
/// perbandingan JS untuk nilai angka; bentuk bukan-angka seperti
/// string "5" dikoersi wrapper lebih dulu, hasil perbandingannya
/// sama). `has_baseline`/`current_ok` memisahkan "tidak ada
/// baseline" dari "baseline 0 sampel" hanya untuk reason di JS —
/// keputusannya sama: belum bisa menilai.
pub fn detect_latency_drift(
    has_baseline: bool,
    samples: f64,
    current_ok: bool,
    baseline_ttft_ms: f64,
    baseline_tokens_per_sec: f64,
    current_ttft_ms: f64,
    current_tokens_per_sec: f64,
) -> LatencyDrift {
    if !has_baseline || samples < DRIFT_MIN_SAMPLES || !current_ok {
        return LatencyDrift {
            drift: false,
            ttft_ratio: None,
            tps_ratio: None,
            ttft_ratio_raw: None,
            tps_ratio_raw: None,
        };
    }
    let ttft_ratio = current_ttft_ms / baseline_ttft_ms;
    // >1 = melambat (baseline lebih cepat dari pengukuran kini).
    let tps_ratio = baseline_tokens_per_sec / current_tokens_per_sec;
    let drift = ttft_ratio > DRIFT_RATIO
        || ttft_ratio < 1.0 / DRIFT_RATIO
        || tps_ratio > DRIFT_RATIO
        || tps_ratio < 1.0 / DRIFT_RATIO;
    LatencyDrift {
        drift,
        ttft_ratio: Some(js_math_round(ttft_ratio * 100.0) / 100.0),
        tps_ratio: Some(js_math_round(tps_ratio * 100.0) / 100.0),
        ttft_ratio_raw: Some(ttft_ratio),
        tps_ratio_raw: Some(tps_ratio),
    }
}

/// Baseline sesudah satu pengukuran berhasil (rata-rata jalan).
#[derive(Debug, Clone, PartialEq)]
pub struct LatencyBaseline {
    pub samples: f64,
    pub ttft_ms: f64,
    pub tokens_per_sec: f64,
}

/// Rata-rata jalan baseline: sampel naik satu, TTFT dirata-rata
/// lalu dibulatkan ke ms utuh, tokens/detik dirata-rata lalu
/// dibulatkan 1 desimal — persis ekspresi `measureAndRecordLatency`.
/// Tanpa baseline lama, pengukuran pertama menjadi baseline apa
/// adanya (tanpa pembulatan tambahan). `prev_samples` sudah
/// `baseline?.samples ?? 0` terkoersi angka dari wrapper.
pub fn update_latency_baseline(
    has_baseline: bool,
    prev_samples: f64,
    prev_ttft_ms: f64,
    prev_tokens_per_sec: f64,
    measured_ttft_ms: f64,
    measured_tokens_per_sec: f64,
) -> LatencyBaseline {
    let samples = prev_samples + 1.0;
    if !has_baseline {
        return LatencyBaseline {
            samples,
            ttft_ms: measured_ttft_ms,
            tokens_per_sec: measured_tokens_per_sec,
        };
    }
    LatencyBaseline {
        samples,
        ttft_ms: js_math_round(
            (prev_ttft_ms * (samples - 1.0) + measured_ttft_ms) / samples,
        ),
        tokens_per_sec: js_math_round(
            ((prev_tokens_per_sec * (samples - 1.0) + measured_tokens_per_sec) / samples)
                * 10.0,
        ) / 10.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drift_requires_baseline_samples_and_ok_measurement() {
        // Baseline <3 sampel: belum bisa menilai, rasio null.
        let r = detect_latency_drift(true, 2.0, true, 500.0, 20.0, 2000.0, 5.0);
        assert!(!r.drift);
        assert_eq!(r.ttft_ratio, None);
        assert_eq!(r.tps_ratio_raw, None);
        // Tanpa baseline sama sekali.
        let r = detect_latency_drift(false, 0.0, true, 0.0, 0.0, 2000.0, 5.0);
        assert!(!r.drift);
        assert_eq!(r.ttft_ratio, None);
        // Pengukuran gagal bukan bukti drift.
        let r = detect_latency_drift(true, 5.0, false, 500.0, 20.0, 2000.0, 5.0);
        assert!(!r.drift);
        assert_eq!(r.tps_ratio, None);
        // Sampel NaN: NaN < 3 itu false di JS, jadi tetap dinilai
        // (dan rasio NaN tidak pernah melewati ambang).
        let r = detect_latency_drift(true, f64::NAN, true, 500.0, 20.0, 2000.0, 5.0);
        assert!(r.drift); // ttft 4x tetap drift walau sampel NaN
    }

    #[test]
    fn drift_thresholds_both_directions() {
        // TTFT 2,2x -> drift, rasio dilaporkan 2,2.
        let r = detect_latency_drift(true, 5.0, true, 500.0, 20.0, 1100.0, 20.0);
        assert!(r.drift);
        assert_eq!(r.ttft_ratio, Some(2.2));
        assert_eq!(r.tps_ratio, Some(1.0));
        // Kecepatan melambat >2x (tps_ratio = 20/9) -> drift.
        let r = detect_latency_drift(true, 5.0, true, 500.0, 20.0, 500.0, 9.0);
        assert!(r.drift);
        assert_eq!(r.tps_ratio, Some(2.22));
        // Perubahan kecil -> stabil.
        let r = detect_latency_drift(true, 5.0, true, 500.0, 20.0, 550.0, 19.0);
        assert!(!r.drift);
        assert_eq!(r.ttft_ratio, Some(1.1));
        assert_eq!(r.tps_ratio, Some(1.05));
        // Tepat 1,5x BUKAN drift (perbandingan ketat >), sedikit di
        // atasnya drift; arah sebaliknya tepat 1/1,5 juga bukan.
        let r = detect_latency_drift(true, 3.0, true, 500.0, 20.0, 750.0, 20.0);
        assert!(!r.drift);
        let r = detect_latency_drift(true, 3.0, true, 500.0, 20.0, 751.0, 20.0);
        assert!(r.drift);
        let r = detect_latency_drift(true, 3.0, true, 750.0, 20.0, 500.0, 20.0);
        assert!(!r.drift);
        // Jauh lebih cepat juga drift (sinyal berubah, dua arah).
        let r = detect_latency_drift(true, 3.0, true, 2000.0, 5.0, 500.0, 20.0);
        assert!(r.drift);
    }

    #[test]
    fn drift_degenerate_numbers_match_js() {
        // Baseline TTFT 0 -> rasio tak hingga -> drift (JS sama).
        let r = detect_latency_drift(true, 5.0, true, 0.0, 20.0, 500.0, 20.0);
        assert!(r.drift);
        assert_eq!(r.ttft_ratio, Some(f64::INFINITY));
        // 0/0 -> NaN, tidak melewati ambang mana pun -> tidak drift.
        let r = detect_latency_drift(true, 5.0, true, 0.0, 0.0, 0.0, 0.0);
        assert!(!r.drift);
        assert!(r.ttft_ratio.unwrap().is_nan());
        assert!(r.tps_ratio_raw.unwrap().is_nan());
    }

    #[test]
    fn js_math_round_matches_js() {
        assert_eq!(js_math_round(2.5), 3.0);
        assert_eq!(js_math_round(-2.5), -2.0);
        assert_eq!(js_math_round(2.4), 2.0);
        assert_eq!(js_math_round(f64::INFINITY), f64::INFINITY);
        assert!(js_math_round(f64::NAN).is_nan());
        // Nol negatif dipertahankan seperti Math.round(-0.4).
        assert!(js_math_round(-0.4).is_sign_negative());
        assert!(!js_math_round(0.4).is_sign_negative());
    }

    #[test]
    fn baseline_running_average() {
        // Pengukuran pertama menjadi baseline apa adanya.
        let b = update_latency_baseline(false, 0.0, 0.0, 0.0, 512.0, 19.95);
        assert_eq!(b.samples, 1.0);
        assert_eq!(b.ttft_ms, 512.0);
        assert_eq!(b.tokens_per_sec, 19.95);
        // Rata-rata jalan: (500*4 + 600)/5 = 520; tps (20*4+22)/5
        // = 20,4.
        let b = update_latency_baseline(true, 4.0, 500.0, 20.0, 600.0, 22.0);
        assert_eq!(b.samples, 5.0);
        assert_eq!(b.ttft_ms, 520.0);
        assert_eq!(b.tokens_per_sec, 20.4);
        // Pembulatan setengah ke atas: ttft (501+502)/2 = 501,5 ->
        // 502; tps (20,05*10 dibulatkan) jalur 1 desimal.
        let b = update_latency_baseline(true, 1.0, 501.0, 20.0, 502.0, 20.1);
        assert_eq!(b.ttft_ms, 502.0);
        assert_eq!(b.tokens_per_sec, 20.1);
    }
}
