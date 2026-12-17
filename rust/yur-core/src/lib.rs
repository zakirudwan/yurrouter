//! YurRouter pure routing core (rewrite tahap 2).
//! Port murni dari open-sse/services/accountFallback.js + combo rotation
//! (combo.js getRotatedModels) + config/errorConfig.js.
//! Tanpa I/O, tanpa DB, tanpa napi: Node tetap satu-satunya penulis DB.
//! Golden differential lawan JS: tests/golden.rs + scripts/golden-diff.mjs.

#![forbid(unsafe_code)]

pub mod backoff;
pub mod combo;
pub mod credential;

pub use backoff::{
    check_fallback_error, classify_error_scope, get_quota_cooldown, ErrorScope, FallbackDecision,
};
pub use combo::{ComboRotation, Strategy};
pub use credential::{filter_available, model_lock_key, Account};
