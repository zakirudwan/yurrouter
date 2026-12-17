//! Writer transaksional WAL untuk create apiKeys
//! (batch mutasi API Rust #5,
//! docs/rust-keys-mutation-spec.md).
//!
//! Kontrak sama writer sebelumnya: DB READ_WRITE tanpa
//! CREATE, `journal_mode` wajib `wal` (hanya dibaca),
//! satu transaksi `BEGIN IMMEDIATE`, kolom `apiKeys`
//! persis skema 22 kolom, paling banyak satu INSERT,
//! COMMIT. `Fallback`/`Respond` = rollback tanpa tulis.
//! Error COMMIT ambigu = `Ambiguous`: pemanggil TIDAK
//! boleh fallback ke Node (bisa menggandakan create) dan
//! plaintext key tidak sampai ke pemanggil. INSERT polos:
//! tabrakan unik id/key/keyHash error sebelum commit =
//! fallback aman (Node membuat key baru), bukan menimpa
//! baris yang sudah ada. Hash hanya masuk DB lewat
//! parameter ini; tidak pernah masuk body respons.

use crate::combos_writer::open_wal_writer;
use crate::nodes_pools_writer::columns_exact;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Keputusan pemanggil (murni, tanpa baca DB: create
/// tidak butuh baris lama). `status`/`body` respons HTTP
/// persis; body 201 membawa plaintext key ke pemanggil
/// terauth saja (persis route JS).
pub enum KeysDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400 route).
    Respond(u16, Value),
    InsertKey {
        id: String,
        /// Kolom `key`: `hash:<sha256hex>`, bukan plaintext.
        key_column: String,
        name: String,
        machine_id: String,
        created_at: String,
        key_hash: String,
        key_prefix: String,
        status: u16,
        body: Value,
    },
}

pub enum KeysWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

/// Kolom apiKeys persis schema.js (nama + urutan).
const KEY_COLUMNS: &[&str] = &[
    "id",
    "key",
    "name",
    "machineId",
    "isActive",
    "createdAt",
    "accessRestricted",
    "accessAllow",
    "rpmLimit",
    "tpmLimit",
    "keyGroup",
    "keyTemplate",
    "routingRules",
    "quotaTokenDaily",
    "quotaTokenMonthly",
    "quotaUsdDailyMicro",
    "quotaUsdMonthlyMicro",
    "quotaIdrDaily",
    "quotaIdrMonthly",
    "keyHash",
    "keyPrefix",
    "mustRotate",
];

pub struct KeysWriter {
    conn: Connection,
}

impl KeysWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu create dalam transaksi IMMEDIATE. Kolom yang
    /// ditulis persis createApiKey JS; kolom lain (grup/
    /// templat/aturan/kuota) NULL, mustRotate default 0 —
    /// budget-per-key tidak dihidupkan batch ini.
    pub fn mutate(&mut self, decide: impl FnOnce() -> KeysDecision) -> KeysWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return KeysWriteOutcome::Fallback,
        };
        let (params, status, body): (Vec<rusqlite::types::Value>, u16, Value) = match decide() {
            KeysDecision::Fallback => return KeysWriteOutcome::Fallback,
            KeysDecision::Respond(status, body) => return KeysWriteOutcome::Done(status, body),
            KeysDecision::InsertKey {
                id,
                key_column,
                name,
                machine_id,
                created_at,
                key_hash,
                key_prefix,
                status,
                body,
            } => (
                vec![
                    id.into(),
                    key_column.into(),
                    name.into(),
                    machine_id.into(),
                    created_at.into(),
                    key_hash.into(),
                    key_prefix.into(),
                ],
                status,
                body,
            ),
        };
        if !columns_exact(&tx, "apiKeys", KEY_COLUMNS) {
            return KeysWriteOutcome::Fallback; // drop tx = rollback
        }
        // isActive/access persis keyAccessToColumns
        // (KEY_ACCESS_UNRESTRICTED): 1 / 0 / "[]";
        // rpmLimit/tpmLimit NULL (default global).
        let inserted = tx.execute(
            "INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, \
             accessRestricted, accessAllow, rpmLimit, tpmLimit, keyHash, keyPrefix) \
             VALUES(?1, ?2, ?3, ?4, 1, ?5, 0, '[]', NULL, NULL, ?6, ?7)",
            rusqlite::params_from_iter(params.iter()),
        );
        match inserted {
            Ok(1) => match tx.commit() {
                Ok(()) => KeysWriteOutcome::Done(status, body),
                Err(_) => KeysWriteOutcome::Ambiguous,
            },
            // Error tulis (mis. tabrakan unik): rollback
            // lewat drop, belum ter-commit, fallback aman.
            _ => KeysWriteOutcome::Fallback,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-keys-writer-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("data.sqlite");
        let conn = Connection::open(&path).unwrap();
        if wal {
            conn.execute_batch("PRAGMA journal_mode = WAL;").unwrap();
        }
        conn.execute_batch(
            "CREATE TABLE apiKeys (id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL,
             name TEXT, machineId TEXT, isActive INTEGER DEFAULT 1,
             createdAt TEXT NOT NULL, accessRestricted INTEGER DEFAULT 0,
             accessAllow TEXT, rpmLimit INTEGER, tpmLimit INTEGER,
             keyGroup TEXT, keyTemplate TEXT, routingRules TEXT,
             quotaTokenDaily INTEGER, quotaTokenMonthly INTEGER,
             quotaUsdDailyMicro INTEGER, quotaUsdMonthlyMicro INTEGER,
             quotaIdrDaily INTEGER, quotaIdrMonthly INTEGER,
             keyHash TEXT, keyPrefix TEXT, mustRotate INTEGER DEFAULT 0);
             CREATE UNIQUE INDEX idx_ak_keyhash ON apiKeys(keyHash);",
        )
        .unwrap();
        (path, conn)
    }

    fn key_decision(id: &str, hash: &str) -> KeysDecision {
        KeysDecision::InsertKey {
            id: id.into(),
            key_column: format!("hash:{hash}"),
            name: "  Spasi  ".into(),
            machine_id: "m123".into(),
            created_at: "2026-12-18T00:00:00.000Z".into(),
            key_hash: hash.into(),
            key_prefix: "sk-yur-abcde".into(),
            status: 201,
            body: serde_json::json!({"id": id}),
        }
    }

    #[test]
    fn insert_commit_kolom_persis_create_js() {
        let (path, node) = temp_db(true);
        let mut writer = KeysWriter::open(&path).expect("wal db");
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "aa11")),
            KeysWriteOutcome::Done(201, _)
        ));
        let row: Vec<rusqlite::types::Value> = node
            .query_row("SELECT * FROM apiKeys WHERE id = 'k1'", [], |r| {
                (0..22).map(|i| r.get(i)).collect()
            })
            .unwrap();
        use rusqlite::types::Value as V;
        assert_eq!(
            row,
            vec![
                V::Text("k1".into()),
                V::Text("hash:aa11".into()),
                V::Text("  Spasi  ".into()),
                V::Text("m123".into()),
                V::Integer(1),
                V::Text("2026-12-18T00:00:00.000Z".into()),
                V::Integer(0),
                V::Text("[]".into()),
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Null,
                V::Text("aa11".into()),
                V::Text("sk-yur-abcde".into()),
                V::Integer(0),
            ]
        );
    }

    #[test]
    fn fallback_respond_tabrakan_unik_tidak_menulis() {
        let (path, node) = temp_db(true);
        let mut writer = KeysWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|| KeysDecision::Fallback),
            KeysWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|| KeysDecision::Respond(400, serde_json::json!({"error": "x"}))),
            KeysWriteOutcome::Done(400, _)
        ));
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "aa11")),
            KeysWriteOutcome::Done(201, _)
        ));
        // Tabrakan id maupun keyHash: fallback, baris lama utuh.
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "bb22")),
            KeysWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|| key_decision("k2", "aa11")),
            KeysWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM apiKeys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn bukan_wal_db_hilang_kolom_ekstra_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(KeysWriter::open(&path).is_none());
        assert!(KeysWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
        let (path, node) = temp_db(true);
        node.execute_batch("ALTER TABLE apiKeys ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = KeysWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|| key_decision("k1", "aa11")),
            KeysWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM apiKeys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0);
    }
}
