//! R2 unit 2 — persentil latensi: `percentile` (prometheus.js,
//! nearest-rank) dan `estimateP95FromBuckets` (healthCollector.js /
//! freeScore.js, dua salinan identik di JS).

/// `Math.max`/`Math.min` JS menyebarkan NaN; `f64::max` Rust tidak.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// Persentil p (0..100) nearest-rank, persis prometheus.js:
/// saring finite, urut naik stabil, indeks
/// `min(len-1, max(0, ceil(p/100*len)-1))`.
/// Kosong -> 0; p NaN -> None (JS: `arr[NaN]` = undefined).
pub fn percentile(values: &[f64], p: f64) -> Option<f64> {
    let mut arr: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if arr.is_empty() {
        return Some(0.0);
    }
    // Stabil: -0 dan 0 dianggap sama oleh komparator JS (a-b = 0),
    // urutan aslinya dipertahankan, sama seperti sort stabil di sini.
    arr.sort_by(|a, b| a.partial_cmp(b).expect("finite sudah disaring"));
    let idx = js_min(
        (arr.len() - 1) as f64,
        js_max(0.0, (p / 100.0 * arr.len() as f64).ceil() - 1.0),
    );
    if idx.is_nan() {
        return None;
    }
    Some(arr[idx as usize])
}

/// Batas atas bucket latensi (ms); bucket terakhir terbuka -> 15000.
pub const P95_BUCKET_MAX: [f64; 6] = [500.0, 1000.0, 2000.0, 5000.0, 15000.0, 15000.0];

/// Estimasi p95 dari histogram bucket. `counts` sudah dikoersi
/// wrapper JS (`Number(buckets?.[col] || 0)` per kolom, urutan
/// LATENCY_BUCKETS); `latency_count` sudah `Number(...)` dari nilai
/// yang lolos gerbang `!latencyCount || latencyCount <= 0` di JS —
/// gerbang yang sama diulang di sini untuk pemanggil langsung.
pub fn estimate_p95_from_buckets(counts: &[f64; 6], latency_count: f64) -> Option<f64> {
    if latency_count == 0.0 || latency_count.is_nan() || latency_count <= 0.0 {
        return None;
    }
    let target = (0.95 * latency_count).ceil();
    let mut cumulative = 0.0;
    for (i, count) in counts.iter().enumerate() {
        cumulative += count;
        if cumulative >= target {
            return Some(P95_BUCKET_MAX[i]);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentile_nearest_rank() {
        let v = [10.0, 20.0, 30.0, 40.0];
        assert_eq!(percentile(&v, 50.0), Some(20.0));
        assert_eq!(percentile(&v, 95.0), Some(40.0));
        assert_eq!(percentile(&v, 0.0), Some(10.0));
        assert_eq!(percentile(&v, 100.0), Some(40.0));
        assert_eq!(percentile(&v, 150.0), Some(40.0));
        assert_eq!(percentile(&v, -5.0), Some(10.0));
        assert_eq!(percentile(&[], 95.0), Some(0.0));
        assert_eq!(percentile(&[f64::NAN, f64::INFINITY], 95.0), Some(0.0));
        assert_eq!(percentile(&v, f64::NAN), None);
        assert_eq!(percentile(&[], f64::NAN), Some(0.0));
        assert_eq!(percentile(&v, f64::INFINITY), Some(40.0));
        assert_eq!(percentile(&v, f64::NEG_INFINITY), Some(10.0));
    }

    #[test]
    fn p95_buckets() {
        assert_eq!(estimate_p95_from_buckets(&[100.0, 0.0, 0.0, 0.0, 0.0, 0.0], 100.0), Some(500.0));
        assert_eq!(estimate_p95_from_buckets(&[90.0, 10.0, 0.0, 0.0, 0.0, 0.0], 100.0), Some(1000.0));
        assert_eq!(estimate_p95_from_buckets(&[0.0, 0.0, 0.0, 0.0, 0.0, 5.0], 5.0), Some(15000.0));
        assert_eq!(estimate_p95_from_buckets(&[1.0, 0.0, 0.0, 0.0, 0.0, 0.0], 100.0), None);
        assert_eq!(estimate_p95_from_buckets(&[0.0; 6], 0.0), None);
        assert_eq!(estimate_p95_from_buckets(&[f64::NAN, 100.0, 0.0, 0.0, 0.0, 0.0], 100.0), None);
    }
}
