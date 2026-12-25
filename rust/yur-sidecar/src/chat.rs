//! Batch API #32: GET /api/yur/chat read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/chat/route.js GET +
//! src/lib/db/repos/yurRepo.js listChatSessions / getChatSession:
//! - tanpa `sessionId`: `listChatSessions(50)` ->
//!   `SELECT s.*, (SELECT COUNT(*) FROM yurChatMessages m WHERE
//!   m.sessionId = s.id) AS messageCount FROM yurChatSessions s
//!   ORDER BY s.updatedAt DESC LIMIT 50`, respons `{ sessions }`
//! - `sessionId` truthy: `getChatSession(id)` ->
//!   `SELECT * FROM yurChatSessions WHERE id = ?` lalu
//!   `SELECT * FROM yurChatMessages WHERE sessionId = ? ORDER BY
//!   id ASC`; `session.messages = ...`, respons `{ session }`;
//!   tidak ada -> 404 `{ error: "Sesi tidak ditemukan" }`.
//!
//! Nilai baris yang tak bisa dicerminkan persis (BLOB, integer di
//! luar safe JS, REAL non-finite atau format JSON.stringify beda)
//! -> None = fallback Node utuh.

use serde_json::{Map, Value};

use crate::api::js_ordered_mut;
use crate::routing_config::json_js_stringify_safe;

/// Daftar sesi `{ sessions }` dengan urutan kunci baris `SELECT *`
/// + `messageCount` di ekor.
pub fn sessions_response(rows: Vec<Value>) -> Option<Value> {
    let sessions = rows
        .into_iter()
        .map(|mut row| {
            if !json_js_stringify_safe(&row) {
                return None;
            }
            js_ordered_mut(&mut row);
            Some(row)
        })
        .collect::<Option<Vec<_>>>()?;
    let mut out = Map::new();
    out.insert("sessions".into(), Value::Array(sessions));
    Some(Value::Object(out))
}

/// Detail satu sesi `{ session }`: kunci `session.messages`
/// ditimpa di posisi lama atau ditambahkan di ekor persis
/// `session.messages = db.all(...)` JS.
pub fn session_response(mut session: Value, messages: Vec<Value>) -> Option<Value> {
    if !session.is_object() {
        return None;
    }
    let messages = messages
        .into_iter()
        .map(|mut row| {
            if !json_js_stringify_safe(&row) {
                return None;
            }
            js_ordered_mut(&mut row);
            Some(row)
        })
        .collect::<Option<Vec<_>>>()?;
    session
        .as_object_mut()?
        .insert("messages".into(), Value::Array(messages));
    if !json_js_stringify_safe(&session) {
        return None;
    }
    let mut out = Map::new();
    js_ordered_mut(&mut session);
    out.insert("session".into(), session);
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn daftar_sesi_urutan_kolom() {
        let rows = vec![
            json!({"id": "s1", "title": "Satu", "provider": "p",
                "model": "m", "createdAt": "t1", "updatedAt": "t3",
                "messageCount": 2}),
            json!({"id": "s2", "title": null, "provider": null,
                "model": null, "createdAt": "t1", "updatedAt": "t2",
                "messageCount": 0}),
        ];
        let v = sessions_response(rows).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"sessions":[{"id":"s1","title":"Satu","provider":"p","model":"m","createdAt":"t1","updatedAt":"t3","messageCount":2},{"id":"s2","title":null,"provider":null,"model":null,"createdAt":"t1","updatedAt":"t2","messageCount":0}]}"#
        );
        assert!(sessions_response(vec![json!({"id": "s1", "messageCount": 1.0})]).is_none());
    }

    #[test]
    fn detail_sesi_menambah_messages_di_ekor() {
        let s = json!({"id": "s1", "title": "Satu", "provider": null,
            "model": null, "createdAt": "t1", "updatedAt": "t3"});
        let msgs = vec![
            json!({"id": 1, "sessionId": "s1", "role": "user", "content": "hi"}),
            json!({"id": 2, "sessionId": "s1", "role": "assistant", "content": "hello"}),
        ];
        let v = session_response(s, msgs).unwrap();
        let keys: Vec<&str> = v["session"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "id",
                "title",
                "provider",
                "model",
                "createdAt",
                "updatedAt",
                "messages"
            ]
        );
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"session":{"id":"s1","title":"Satu","provider":null,"model":null,"createdAt":"t1","updatedAt":"t3","messages":[{"id":1,"sessionId":"s1","role":"user","content":"hi"},{"id":2,"sessionId":"s1","role":"assistant","content":"hello"}]}}"#
        );
        // Kunci messages yang sudah ada ditimpa di tempat.
        let with_msgs = json!({"id": "s1", "messages": "lama", "updatedAt": "t3"});
        let v = session_response(with_msgs, vec![]).unwrap();
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"session":{"id":"s1","messages":[],"updatedAt":"t3"}}"#
        );
        // Nilai tak tercerminkan -> None.
        assert!(session_response(json!({"id": "s1"}), vec![json!({"id": 1.0})]).is_none());
        assert!(session_response(json!(["bukan objek"]), vec![]).is_none());
    }
}
