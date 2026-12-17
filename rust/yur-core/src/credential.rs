//! Credential availability. Mirror accountFallback filter/lock helpers.
//! Timestamps are epoch ms (JS Date parsing stays at the Node boundary).

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub id: String,
    pub rate_limited_until_ms: Option<i64>,
}

/// JS filterAvailableAccounts.
pub fn filter_available<'a>(
    accounts: &'a [Account],
    exclude_id: Option<&str>,
    now_ms: i64,
) -> Vec<&'a Account> {
    accounts
        .iter()
        .filter(|acc| {
            if matches!(exclude_id, Some(id) if !id.is_empty() && id == acc.id) {
                return false;
            }
            match acc.rate_limited_until_ms {
                Some(until) => until <= now_ms,
                None => true,
            }
        })
        .collect()
}

pub const MODEL_LOCK_PREFIX: &str = "modelLock_";
pub const MODEL_LOCK_ALL: &str = "modelLock___all";

/// JS getModelLockKey.
pub fn model_lock_key(model: Option<&str>) -> String {
    match model {
        Some(m) if !m.is_empty() => format!("{MODEL_LOCK_PREFIX}{m}"),
        _ => MODEL_LOCK_ALL.to_string(),
    }
}

/// JS isModelLockActive over flat fields (key -> expiry epoch ms).
pub fn is_model_lock_active(
    fields: &[(String, Option<i64>)],
    model: Option<&str>,
    now_ms: i64,
) -> bool {
    let key = model_lock_key(model);
    let expiry = fields
        .iter()
        .find(|(k, _)| *k == key)
        .and_then(|(_, v)| *v)
        .or_else(|| {
            fields
                .iter()
                .find(|(k, _)| k == MODEL_LOCK_ALL)
                .and_then(|(_, v)| *v)
        });
    matches!(expiry, Some(t) if t > now_ms)
}

/// JS getEarliestRateLimitedUntil (epoch ms form).
pub fn earliest_rate_limited_until(accounts: &[Account], now_ms: i64) -> Option<i64> {
    accounts
        .iter()
        .filter_map(|a| a.rate_limited_until_ms)
        .filter(|until| *until > now_ms)
        .min()
}
