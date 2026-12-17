//! Writer transaksional WAL untuk create provider-nodes +
//! proxy-pools (batch mutasi API Rust #4,
//! docs/rust-nodes-pools-mutation-spec.md).
//!
//! Kontrak sama dengan combos_writer/settings_writer: DB
//! READ_WRITE tanpa CREATE, `journal_mode` wajib `wal`
//! (hanya dibaca), satu transaksi `BEGIN IMMEDIATE` per
//! mutasi, kolom tabel target persis skema, paling banyak
//! satu INSERT, COMMIT. `Fallback`/`Respond` = rollback
//! tanpa tulis. Error COMMIT ambigu = `Ambiguous`:
//! pemanggil TIDAK boleh fallback ke Node (bisa
//! menggandakan create). INSERT polos, bukan upsert JS:
//! tabrakan uuid error sebelum commit = fallback aman,
//! bukan menimpa baris yang sudah ada.

use crate::combos_writer::open_wal_writer;
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::path::Path;

/// Keputusan pemanggil (murni, tanpa baca DB: create tidak
/// butuh baris lama). `status`/`body` respons HTTP persis.
pub enum NodesPoolsDecision {
    /// Bentuk/keadaan tidak pasti: rollback, Node menjawab.
    Fallback,
    /// Jawaban deterministik tanpa tulis (400 route).
    Respond(u16, Value),
    InsertNode {
        id: String,
        node_type: String,
        name: String,
        data_json: String,
        created_at: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
    InsertPool {
        id: String,
        is_active: bool,
        test_status: String,
        data_json: String,
        created_at: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
}

pub enum NodesPoolsWriteOutcome {
    Done(u16, Value),
    Fallback,
    Ambiguous,
}

const NODE_COLUMNS: &[&str] = &["id", "type", "name", "data", "createdAt", "updatedAt"];
const POOL_COLUMNS: &[&str] = &[
    "id",
    "isActive",
    "testStatus",
    "data",
    "createdAt",
    "updatedAt",
];

pub struct NodesPoolsWriter {
    conn: Connection,
}

impl NodesPoolsWriter {
    /// Buka writer; None = fallback Node (lihat open_wal_writer).
    pub fn open(path: &Path) -> Option<Self> {
        Some(Self {
            conn: open_wal_writer(path)?,
        })
    }

    /// Satu create dalam transaksi IMMEDIATE. Skema kolom
    /// tabel target tidak persis = Fallback sebelum INSERT.
    pub fn mutate(
        &mut self,
        decide: impl FnOnce() -> NodesPoolsDecision,
    ) -> NodesPoolsWriteOutcome {
        let tx = match self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
        {
            Ok(tx) => tx,
            // Lock tidak didapat: belum ada tulis, fallback aman.
            Err(_) => return NodesPoolsWriteOutcome::Fallback,
        };
        let (table, columns, sql, params, status, body): (
            &str,
            &[&str],
            &str,
            Vec<rusqlite::types::Value>,
            u16,
            Value,
        ) = match decide() {
            NodesPoolsDecision::Fallback => return NodesPoolsWriteOutcome::Fallback,
            NodesPoolsDecision::Respond(status, body) => {
                return NodesPoolsWriteOutcome::Done(status, body)
            }
            NodesPoolsDecision::InsertNode {
                id,
                node_type,
                name,
                data_json,
                created_at,
                updated_at,
                status,
                body,
            } => (
                "providerNodes",
                NODE_COLUMNS,
                "INSERT INTO providerNodes(id, type, name, data, createdAt, updatedAt) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
                vec![
                    id.into(),
                    node_type.into(),
                    name.into(),
                    data_json.into(),
                    created_at.into(),
                    updated_at.into(),
                ],
                status,
                body,
            ),
            NodesPoolsDecision::InsertPool {
                id,
                is_active,
                test_status,
                data_json,
                created_at,
                updated_at,
                status,
                body,
            } => (
                "proxyPools",
                POOL_COLUMNS,
                "INSERT INTO proxyPools(id, isActive, testStatus, data, createdAt, updatedAt) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
                vec![
                    id.into(),
                    (is_active as i64).into(),
                    test_status.into(),
                    data_json.into(),
                    created_at.into(),
                    updated_at.into(),
                ],
                status,
                body,
            ),
        };
        if !columns_exact(&tx, table, columns) {
            return NodesPoolsWriteOutcome::Fallback; // drop tx = rollback
        }
        match tx.execute(sql, rusqlite::params_from_iter(params.iter())) {
            Ok(1) => match tx.commit() {
                Ok(()) => NodesPoolsWriteOutcome::Done(status, body),
                Err(_) => NodesPoolsWriteOutcome::Ambiguous,
            },
            // Error tulis (mis. tabrakan PK uuid): rollback
            // lewat drop, belum ter-commit, fallback aman.
            _ => NodesPoolsWriteOutcome::Fallback,
        }
    }
}

/// Kolom tabel persis skema (nama + urutan), atau false.
pub(crate) fn columns_exact(tx: &rusqlite::Transaction<'_>, table: &str, want: &[&str]) -> bool {
    // Nama tabel dari konstanta internal saja, bukan input.
    let Ok(mut stmt) = tx.prepare(&format!("PRAGMA table_info({table})")) else {
        return false;
    };
    let cols: Option<Vec<String>> = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .ok()
        .and_then(|rows| rows.collect::<std::result::Result<_, _>>().ok());
    cols.is_some_and(|cols| cols == want)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(wal: bool) -> (PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!(
            "yur-nodes-pools-writer-{}-{}",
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
            "CREATE TABLE providerNodes (id TEXT PRIMARY KEY, type TEXT, name TEXT,
             data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
             CREATE TABLE proxyPools (id TEXT PRIMARY KEY, isActive INTEGER DEFAULT 1,
             testStatus TEXT, data TEXT NOT NULL, createdAt TEXT NOT NULL,
             updatedAt TEXT NOT NULL);",
        )
        .unwrap();
        (path, conn)
    }

    fn node_decision(id: &str) -> NodesPoolsDecision {
        NodesPoolsDecision::InsertNode {
            id: id.into(),
            node_type: "openai-compatible".into(),
            name: "Node".into(),
            data_json: "{\"prefix\":\"p\"}".into(),
            created_at: "2026-12-18T00:00:00.000Z".into(),
            updated_at: "2026-12-18T00:00:00.000Z".into(),
            status: 201,
            body: serde_json::json!({"node": {"id": id}}),
        }
    }

    #[test]
    fn insert_node_pool_commit_terlihat_penulis_lain() {
        let (path, node) = temp_db(true);
        let mut writer = NodesPoolsWriter::open(&path).expect("wal db");
        assert!(matches!(
            writer.mutate(|| node_decision("n1")),
            NodesPoolsWriteOutcome::Done(201, _)
        ));
        assert!(matches!(
            writer.mutate(|| NodesPoolsDecision::InsertPool {
                id: "p1".into(),
                is_active: false,
                test_status: "unknown".into(),
                data_json: "{}".into(),
                created_at: "2026-12-18T00:00:00.000Z".into(),
                updated_at: "2026-12-18T00:00:00.000Z".into(),
                status: 201,
                body: serde_json::json!({}),
            }),
            NodesPoolsWriteOutcome::Done(201, _)
        ));
        let (nodes, pools, active): (i64, i64, i64) = node
            .query_row(
                "SELECT (SELECT COUNT(*) FROM providerNodes),
                        (SELECT COUNT(*) FROM proxyPools),
                        (SELECT isActive FROM proxyPools WHERE id = 'p1')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((nodes, pools, active), (1, 1, 0));
    }

    #[test]
    fn fallback_respond_tabrakan_pk_tidak_menulis() {
        let (path, node) = temp_db(true);
        let mut writer = NodesPoolsWriter::open(&path).unwrap();
        assert!(matches!(
            writer.mutate(|| NodesPoolsDecision::Fallback),
            NodesPoolsWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|| NodesPoolsDecision::Respond(400, serde_json::json!({"error": "x"}))),
            NodesPoolsWriteOutcome::Done(400, _)
        ));
        assert!(matches!(
            writer.mutate(|| node_decision("n1")),
            NodesPoolsWriteOutcome::Done(201, _)
        ));
        // Tabrakan PK: bukan upsert, fallback + baris lama utuh.
        assert!(matches!(
            writer.mutate(|| node_decision("n1")),
            NodesPoolsWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM providerNodes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn bukan_wal_db_hilang_kolom_ekstra_ditolak() {
        let (path, _node) = temp_db(false);
        assert!(NodesPoolsWriter::open(&path).is_none());
        assert!(NodesPoolsWriter::open(Path::new("/tidak/ada/data.sqlite")).is_none());
        let (path, node) = temp_db(true);
        node.execute_batch("ALTER TABLE proxyPools ADD COLUMN extra TEXT")
            .unwrap();
        let mut writer = NodesPoolsWriter::open(&path).unwrap();
        // Kolom ekstra di tabel target pool = fallback, tapi
        // node (skema persis) tetap bisa insert.
        assert!(matches!(
            writer.mutate(|| NodesPoolsDecision::InsertPool {
                id: "p1".into(),
                is_active: true,
                test_status: "unknown".into(),
                data_json: "{}".into(),
                created_at: "t".into(),
                updated_at: "t".into(),
                status: 201,
                body: serde_json::json!({}),
            }),
            NodesPoolsWriteOutcome::Fallback
        ));
        assert!(matches!(
            writer.mutate(|| node_decision("n1")),
            NodesPoolsWriteOutcome::Done(201, _)
        ));
    }
}
