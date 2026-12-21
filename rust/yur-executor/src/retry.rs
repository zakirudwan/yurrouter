//! Retry decision murni — unit berikutnya plan rust-rewrite tahap 4.
//! Cerminan `resolveRetryEntry` + merge `DEFAULT_RETRY_CONFIG` +
//! keputusan `tryRetry` dari `open-sse/executors/base.js` TANPA I/O:
//! `setTimeout` (sleep) dan hook async `computeRetryDelay` tetap milik
//! JS — hasil hook dipasok sebagai argumen. Keputusan murni per
//! percobaan: `{retry, wait_ms}`.

use serde_json::Value;

pub const DEFAULT_RETRY_DELAY_MS: u64 = 2000;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct RetryDecision {
    pub retry: bool,
    pub wait_ms: u64,
}

/// `resolveRetryEntry(entry)` JS:
/// null/undefined → {attempts:0, delayMs:2000}; number → {attempts:n,
/// delayMs:2000}; object → {attempts: attempts||0, delayMs: delayMs!=null
/// ? delayMs : 2000}.
fn resolve_entry(entry: Option<&Value>) -> (u32, u64) {
    match entry {
        None | Some(Value::Null) => (0, DEFAULT_RETRY_DELAY_MS),
        Some(Value::Number(n)) => (n.as_u64().unwrap_or(0) as u32, DEFAULT_RETRY_DELAY_MS),
        Some(obj) => {
            let attempts = obj.get("attempts").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let delay_ms = obj
                .get("delayMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(DEFAULT_RETRY_DELAY_MS);
            (attempts, delay_ms)
        }
    }
}

/// `DEFAULT_RETRY_CONFIG` JS per status code.
fn default_entry(status_key: &str) -> (u32, u64) {
    match status_key {
        "429" => (0, 0),
        "502" => (3, 3000),
        "503" => (3, 2000),
        "504" => (2, 3000),
        _ => (0, DEFAULT_RETRY_DELAY_MS),
    }
}

/// Keputusan retry satu percobaan.
///
/// - `custom_retry`: `config.retry` provider (objek opsional, di-merge
///   di atas default per status key; nilai per key bisa null/number/
///   object persis JS).
/// - `custom_node`: `isCustomNodeProvider(this.provider)`.
/// - `replay_allowed`: kelas replay-boleh; false → veto untuk custom
///   node ("ambigu nol replay").
/// - `used_attempts`: `retryAttemptsByUrl[urlIndex]` sebelum percobaan.
/// - `hook_delay`: hasil `computeRetryDelay` — `None` (tak ada hook),
///   `Some(None)` (null → delay bawaan), `Some(Some(false))` (veto),
///   `Some(Some(angka))` (delay dinamis).
#[allow(clippy::too_many_arguments)]
pub fn retry_decision(
    custom_retry: Option<&Value>,
    status_key: &str,
    custom_node: bool,
    replay_allowed: bool,
    used_attempts: u32,
    hook_delay: Option<Option<Value>>,
) -> RetryDecision {
    if custom_node && !replay_allowed {
        return RetryDecision { retry: false, wait_ms: 0 };
    }
    // Merge: {...DEFAULT_RETRY_CONFIG, ...custom_retry}[statusKey].
    let (attempts, delay_ms) = match custom_retry.and_then(|c| c.get(status_key)) {
        Some(v) => resolve_entry(Some(v)),
        None => default_entry(status_key),
    };
    if attempts == 0 || used_attempts >= attempts {
        return RetryDecision { retry: false, wait_ms: 0 };
    }
    let mut wait_ms = delay_ms;
    if let Some(hook) = hook_delay {
        match hook {
            Some(Value::Bool(false)) => return RetryDecision { retry: false, wait_ms: 0 },
            Some(Value::Number(n)) => {
                if let Some(w) = n.as_u64() {
                    wait_ms = w;
                }
            }
            _ => {} // null/undefined → delay bawaan
        }
    }
    RetryDecision { retry: true, wait_ms }
}
