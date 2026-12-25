//! Batch API #30: GET /api/yur/notifications read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/notifications/route.js GET: listNotifications({
//! limit: 100 }) + countActiveNotifications(), respons
//! `{ notifications, unreadCount }` urutan kunci persis.
//! Error DB/bentuk tak tercerminkan -> fallback Node di main.rs.

use serde_json::{Map, Value};

/// Bentuk respons GET /api/yur/notifications dengan urutan kunci
/// persis `{ notifications, unreadCount }`.
pub fn notifications_response(notifications: Vec<Value>, unread_count: i64) -> Value {
    let mut out = Map::new();
    out.insert("notifications".into(), Value::Array(notifications));
    out.insert("unreadCount".into(), Value::from(unread_count));
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn urutan_kunci_dan_isi_respons() {
        let v = notifications_response(
            vec![json!({"id": 2, "status": "active"}), json!({"id": 1})],
            1,
        );
        let text = serde_json::to_string(&v).unwrap();
        assert_eq!(
            text,
            r#"{"notifications":[{"id":2,"status":"active"},{"id":1}],"unreadCount":1}"#
        );
    }

    #[test]
    fn daftar_kosong_dan_unread_nol() {
        let v = notifications_response(Vec::new(), 0);
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"notifications":[],"unreadCount":0}"#
        );
    }
}
