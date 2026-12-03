//! R5 — inti matematika `fairshare.js` (ledger bergulir,
//! adaptasi 9RouterX MIT). State Map/LRU, hash, flag, now(),
//! koersi bukan-angka tetap JS.

/// Epoch bucket: `Math.floor(t / bucketMs)`.
pub fn epoch_of(t: f64, bucket_ms: f64) -> f64 {
    (t / bucket_ms).floor()
}

/// Jumlah jendela bergulir: epoch di `(cur-bucketCount, cur]`
pub fn window_sum(epochs: &[f64], tokens: &[f64], t: f64, bucket_ms: f64, bucket_count: f64) -> f64 {
    let cur = epoch_of(t, bucket_ms);
    // Fold mulai +0 seperti JS (Iterator::sum mulai -0).
    epochs.iter().zip(tokens)
        .filter(|(e, _)| **e > cur - bucket_count && **e <= cur)
        .fold(0.0, |total, (_, tok)| total + tok)
}

#[derive(Debug, Clone, PartialEq)]
pub struct AddSlot {
    pub slot_index: usize,
    pub slot_epoch: f64,
    pub slot_tokens: f64,
    pub window_sum: f64,
}

/// Inti `add()`: slot epoch berjalan diakumulasi, slot lama
pub fn add_slot(
    epochs: &[f64], tokens: &[f64], t: f64, bucket_ms: f64, bucket_count: f64, add_tokens: f64,
) -> AddSlot {
    let epoch = epoch_of(t, bucket_ms);
    let slot_index = epoch.rem_euclid(bucket_count) as usize;
    let base = if epochs.get(slot_index) == Some(&epoch) {
        tokens.get(slot_index).copied().unwrap_or(0.0)
    } else {
        0.0
    };
    let slot_tokens = base + add_tokens;
    let mut total = 0.0;
    for (i, (slot_epoch, slot_tok)) in epochs.iter().zip(tokens).enumerate() {
        let (e, tok) = if i == slot_index { (epoch, slot_tokens) } else { (*slot_epoch, *slot_tok) };
        if e > epoch - bucket_count && e <= epoch {
            total += tok;
        }
    }
    AddSlot { slot_index, slot_epoch: epoch, slot_tokens, window_sum: total }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FairShareCheck {
    pub allowed: bool,
    pub share: f64,
    pub limit: Option<f64>,
    pub remaining: Option<f64>,
}

/// `Math.max` JS menyebarkan NaN.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// Keputusan `check()`: tanpa batas/flag mati = fail-open.
pub fn check_core(enabled: bool, current: f64, estimated_tokens: f64, limit: Option<f64>) -> FairShareCheck {
    let Some(limit) = limit.filter(|l| enabled && l.is_finite() && *l > 0.0) else {
        return FairShareCheck { allowed: true, share: current, limit: None, remaining: None };
    };
    // Math.max(0, estimatedTokens || 0): NaN/0/negatif -> 0.
    let estimated = if estimated_tokens == 0.0 || estimated_tokens.is_nan() { 0.0 } else { estimated_tokens };
    FairShareCheck {
        allowed: current + js_max(0.0, estimated) <= limit,
        share: current,
        limit: Some(limit),
        remaining: Some(js_max(0.0, limit - current)),
    }
}

/// Indeks share terkecil dulu; seri/selisih NaN (Inf-Inf) ke
pub fn order_by_share(shares: &[f64]) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..shares.len()).collect();
    indices.sort_by(|&a, &b| {
        let diff = shares[a] - shares[b];
        if diff != 0.0 && !diff.is_nan() {
            diff.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        } else {
            a.cmp(&b)
        }
    });
    indices
}

/// Indeks share terbesar dulu; sort stabil, NaN dianggap 0.
pub fn snapshot_order(shares: &[f64]) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..shares.len()).collect();
    indices.sort_by(|&a, &b| {
        let diff = shares[b] - shares[a];
        if diff.is_nan() { std::cmp::Ordering::Equal }
        else { diff.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal) }
    });
    indices
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUCKETS: f64 = 12.0;
    const BUCKET_MS: f64 = 5.0 * 60.0 * 1000.0;

    #[test]
    fn epoch_and_window_boundaries() {
        assert_eq!(epoch_of(BUCKET_MS - 1.0, BUCKET_MS), 0.0);
        assert_eq!(epoch_of(BUCKET_MS, BUCKET_MS), 1.0);
        assert_eq!(epoch_of(-1.0, BUCKET_MS), -1.0);
        // t epoch 20: jendela (8,20]; 8 kedaluwarsa, 21 masa depan.
        let epochs = [8.0, 9.0, 20.0, 21.0, -1.0];
        let tokens = [100.0, 10.0, 5.0, 1000.0, 7.0];
        assert_eq!(window_sum(&epochs, &tokens, 20.0 * BUCKET_MS, BUCKET_MS, BUCKETS), 15.0);
        assert_eq!(window_sum(&epochs, &tokens, f64::NAN, BUCKET_MS, BUCKETS), 0.0);
        assert_eq!(window_sum(&[], &[], 0.0, BUCKET_MS, BUCKETS), 0.0);
    }

    #[test]
    fn add_slot_accumulates_and_resets() {
        let mut epochs = vec![-1.0; 12];
        let mut tokens = vec![0.0; 12];
        let r = add_slot(&epochs, &tokens, 0.0, BUCKET_MS, BUCKETS, 50.0);
        assert_eq!((r.slot_index, r.slot_epoch, r.slot_tokens, r.window_sum), (0, 0.0, 50.0, 50.0));
        epochs[0] = 0.0;
        tokens[0] = 50.0;
        let r = add_slot(&epochs, &tokens, 1000.0, BUCKET_MS, BUCKETS, 25.0);
        assert_eq!((r.slot_tokens, r.window_sum), (75.0, 75.0));
        // 12 bucket kemudian slot 0 direset; epoch 0 keluar jendela.
        let r = add_slot(&epochs, &tokens, 12.0 * BUCKET_MS, BUCKET_MS, BUCKETS, 10.0);
        assert_eq!((r.slot_index, r.slot_epoch, r.slot_tokens, r.window_sum), (0, 12.0, 10.0, 10.0));
        let r = add_slot(&epochs, &tokens, -1.0, BUCKET_MS, BUCKETS, 3.0);
        assert_eq!((r.slot_index, r.slot_epoch), (11, -1.0));
    }

    #[test]
    fn check_core_limits() {
        for (enabled, limit) in [(true, None), (false, Some(100.0)), (true, Some(0.0)),
            (true, Some(-5.0)), (true, Some(f64::NAN)), (true, Some(f64::INFINITY))] {
            let r = check_core(enabled, 40.0, 10.0, limit);
            assert!(r.allowed && r.limit.is_none() && r.remaining.is_none());
        }
        let r = check_core(true, 40.0, 10.0, Some(100.0));
        assert!(r.allowed);
        assert_eq!(r.remaining, Some(60.0));
        assert!(check_core(true, 90.0, 10.0, Some(100.0)).allowed);
        assert!(!check_core(true, 91.0, 10.0, Some(100.0)).allowed);
        assert!(check_core(true, 100.0, -50.0, Some(100.0)).allowed);
        assert!(check_core(true, 100.0, f64::NAN, Some(100.0)).allowed);
        assert_eq!(check_core(true, 150.0, 0.0, Some(100.0)).remaining, Some(0.0));
    }

    #[test]
    fn ordering_ties_and_infinity() {
        assert_eq!(order_by_share(&[30.0, 10.0, 20.0]), vec![1, 2, 0]);
        assert_eq!(order_by_share(&[10.0, 10.0, 5.0]), vec![2, 0, 1]);
        assert_eq!(order_by_share(&[]), Vec::<usize>::new());
        assert_eq!(order_by_share(&[f64::INFINITY, 1.0, f64::INFINITY]), vec![1, 0, 2]);
        assert_eq!(snapshot_order(&[30.0, 10.0, 20.0]), vec![0, 2, 1]);
        assert_eq!(snapshot_order(&[10.0, 10.0, 5.0]), vec![0, 1, 2]);
        assert_eq!(snapshot_order(&[f64::INFINITY, 1.0, f64::INFINITY]), vec![0, 2, 1]);
    }
}
