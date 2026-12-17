//! Writer transaksional WAL untuk create provider-nodes +
//! proxy-pools (batch mutasi API Rust #4,
//! docs/rust-nodes-pools-mutation-spec.md) dan PUT/DELETE
//! per id subset aman (batch API Rust #13,
//! docs/rust-nodes-pools-put-delete-spec.md).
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
use crate::SqlScalar;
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
const CONNECTION_COLUMNS: &[&str] = &[
    "id",
    "provider",
    "authType",
    "name",
    "email",
    "priority",
    "isActive",
    "data",
    "createdAt",
    "updatedAt",
];
const KV_COLUMNS: &[&str] = &["scope", "key", "value"];

/// Baris target PUT/DELETE per id batch #13, dibaca di
/// dalam transaksi. DELETE node hanya id+name dan DELETE
/// pool hanya id yang di-SELECT (kolom `data` tidak
/// dibaca); PUT membaca seluruh kolom targetnya.
pub struct IdRow {
    cols: Vec<(&'static str, SqlScalar)>,
}

impl IdRow {
    /// Konstruktor untuk tes keputusan murni pemanggil;
    /// jalur produksi selalu membaca baris terkunci.
    pub fn from_pairs(cols: Vec<(&'static str, SqlScalar)>) -> Self {
        Self { cols }
    }

    pub fn get(&self, name: &str) -> &SqlScalar {
        self.cols
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v)
            .unwrap_or(&SqlScalar::Null)
    }
}

/// Hasil scan koneksi terikat pool (DELETE batch #13)
/// tanpa mendekripsi: hitungan json_extract SQL, atau
/// bentuk yang bisa menyembunyikan ikatan dari scan
/// (envelope/escape/duplikat kunci/data rusak) sehingga
/// pemanggil wajib fallback Node.
pub enum BoundScan {
    Count(i64),
    Unmirrorable,
}

/// Keputusan pemanggil PUT/DELETE per id batch #13.
pub enum NodesPoolsIdDecision {
    Fallback,
    Respond(u16, Value),
    UpdateNode {
        id: String,
        name: String,
        data_json: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
    DeleteNode {
        id: String,
        status: u16,
        body: Value,
    },
    UpdatePool {
        id: String,
        is_active: bool,
        data_json: String,
        updated_at: String,
        status: u16,
        body: Value,
    },
    DeletePool {
        id: String,
        status: u16,
        body: Value,
    },
}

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

impl NodesPoolsWriter {
    fn begin(&mut self) -> Option<rusqlite::Transaction<'_>> {
        self.conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .ok()
    }

    /// PUT node batch #13: skema providerNodes +
    /// providerConnections persis, tanpa trigger keduanya,
    /// baris target + COUNT koneksi provider=id (kolom
    /// data koneksi tidak di-SELECT) untuk keputusan.
    pub fn mutate_node_put(
        &mut self,
        id: &str,
        decide: impl FnOnce(Option<&IdRow>, i64) -> NodesPoolsIdDecision,
    ) -> NodesPoolsWriteOutcome {
        let Some(tx) = self.begin() else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if !schemas_clean(
            &tx,
            &[
                ("providerNodes", NODE_COLUMNS),
                ("providerConnections", CONNECTION_COLUMNS),
            ],
        ) {
            return NodesPoolsWriteOutcome::Fallback;
        }
        let Some(rows) = read_id_rows(&tx, "providerNodes", NODE_COLUMNS, id) else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if rows.len() > 1 {
            return NodesPoolsWriteOutcome::Fallback;
        }
        let conn_count: Result<i64, _> = tx.query_row(
            "SELECT COUNT(*) FROM providerConnections WHERE provider = ?1",
            [id],
            |r| r.get(0),
        );
        let Ok(conn_count) = conn_count else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        match decide(rows.first(), conn_count) {
            NodesPoolsIdDecision::UpdateNode {
                id: decision_id,
                name,
                data_json,
                updated_at,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() {
                    return NodesPoolsWriteOutcome::Fallback;
                }
                let updated = tx.execute(
                    "UPDATE providerNodes SET name = ?1, data = ?2, updatedAt = ?3 \
                     WHERE id = ?4",
                    rusqlite::params![name, data_json, updated_at, id],
                );
                match updated {
                    Ok(1) => commit(tx, status, body),
                    _ => NodesPoolsWriteOutcome::Fallback,
                }
            }
            other => finish_no_write(other),
        }
    }

    /// DELETE node batch #13: skema tiga tabel persis,
    /// tanpa trigger, hanya id+name target di-SELECT.
    /// Tulis: koneksi provider, kv customModels LIKE
    /// '<id>|%' persis SQL JS, baris node tepat satu.
    pub fn mutate_node_delete(
        &mut self,
        id: &str,
        decide: impl FnOnce(Option<&IdRow>) -> NodesPoolsIdDecision,
    ) -> NodesPoolsWriteOutcome {
        let Some(tx) = self.begin() else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if !schemas_clean(
            &tx,
            &[
                ("providerNodes", NODE_COLUMNS),
                ("providerConnections", CONNECTION_COLUMNS),
                ("kv", KV_COLUMNS),
            ],
        ) {
            return NodesPoolsWriteOutcome::Fallback;
        }
        let Some(rows) = read_id_rows(&tx, "providerNodes", &["id", "name"], id) else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if rows.len() > 1 {
            return NodesPoolsWriteOutcome::Fallback;
        }
        match decide(rows.first()) {
            NodesPoolsIdDecision::DeleteNode {
                id: decision_id,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() {
                    return NodesPoolsWriteOutcome::Fallback;
                }
                if tx
                    .execute("DELETE FROM providerConnections WHERE provider = ?1", [id])
                    .is_err()
                {
                    return NodesPoolsWriteOutcome::Fallback;
                }
                let like = format!("{id}|%");
                if tx
                    .execute(
                        "DELETE FROM kv WHERE scope = 'customModels' AND key LIKE ?1",
                        [&like],
                    )
                    .is_err()
                {
                    return NodesPoolsWriteOutcome::Fallback;
                }
                match tx.execute("DELETE FROM providerNodes WHERE id = ?1", [id]) {
                    Ok(1) => commit(tx, status, body),
                    _ => NodesPoolsWriteOutcome::Fallback,
                }
            }
            other => finish_no_write(other),
        }
    }

    /// PUT pool batch #13: skema proxyPools persis, tanpa
    /// trigger, baris target penuh untuk keputusan.
    pub fn mutate_pool_put(
        &mut self,
        id: &str,
        decide: impl FnOnce(Option<&IdRow>) -> NodesPoolsIdDecision,
    ) -> NodesPoolsWriteOutcome {
        let Some(tx) = self.begin() else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if !schemas_clean(&tx, &[("proxyPools", POOL_COLUMNS)]) {
            return NodesPoolsWriteOutcome::Fallback;
        }
        let Some(rows) = read_id_rows(&tx, "proxyPools", POOL_COLUMNS, id) else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if rows.len() > 1 {
            return NodesPoolsWriteOutcome::Fallback;
        }
        match decide(rows.first()) {
            NodesPoolsIdDecision::UpdatePool {
                id: decision_id,
                is_active,
                data_json,
                updated_at,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() {
                    return NodesPoolsWriteOutcome::Fallback;
                }
                let updated = tx.execute(
                    "UPDATE proxyPools SET isActive = ?1, data = ?2, updatedAt = ?3 \
                     WHERE id = ?4",
                    rusqlite::params![is_active as i64, data_json, updated_at, id],
                );
                match updated {
                    Ok(1) => commit(tx, status, body),
                    _ => NodesPoolsWriteOutcome::Fallback,
                }
            }
            other => finish_no_write(other),
        }
    }

    /// DELETE pool batch #13: skema proxyPools +
    /// providerConnections persis, tanpa trigger, hanya
    /// id target di-SELECT; scan terikat SQL tanpa
    /// mendekripsi/membaca secret ke Rust.
    pub fn mutate_pool_delete(
        &mut self,
        id: &str,
        decide: impl FnOnce(Option<&IdRow>, &BoundScan) -> NodesPoolsIdDecision,
    ) -> NodesPoolsWriteOutcome {
        let Some(tx) = self.begin() else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if !schemas_clean(
            &tx,
            &[
                ("proxyPools", POOL_COLUMNS),
                ("providerConnections", CONNECTION_COLUMNS),
            ],
        ) {
            return NodesPoolsWriteOutcome::Fallback;
        }
        let Some(rows) = read_id_rows(&tx, "proxyPools", &["id"], id) else {
            return NodesPoolsWriteOutcome::Fallback;
        };
        if rows.len() > 1 {
            return NodesPoolsWriteOutcome::Fallback;
        }
        let scan = bound_scan(&tx, id);
        match decide(rows.first(), &scan) {
            NodesPoolsIdDecision::DeletePool {
                id: decision_id,
                status,
                body,
            } => {
                if decision_id != id || rows.is_empty() {
                    return NodesPoolsWriteOutcome::Fallback;
                }
                match tx.execute("DELETE FROM proxyPools WHERE id = ?1", [id]) {
                    Ok(1) => commit(tx, status, body),
                    _ => NodesPoolsWriteOutcome::Fallback,
                }
            }
            other => finish_no_write(other),
        }
    }
}

fn commit(tx: rusqlite::Transaction<'_>, status: u16, body: Value) -> NodesPoolsWriteOutcome {
    match tx.commit() {
        Ok(()) => NodesPoolsWriteOutcome::Done(status, body),
        Err(_) => NodesPoolsWriteOutcome::Ambiguous,
    }
}

/// Keputusan tanpa tulis / keputusan jalur lain:
/// Respond dijawab, sisanya fallback (rollback via drop
/// transaksi pemanggil).
fn finish_no_write(decision: NodesPoolsIdDecision) -> NodesPoolsWriteOutcome {
    match decision {
        NodesPoolsIdDecision::Respond(status, body) => NodesPoolsWriteOutcome::Done(status, body),
        _ => NodesPoolsWriteOutcome::Fallback,
    }
}

/// Kolom semua tabel persis + nol trigger di semuanya.
fn schemas_clean(tx: &rusqlite::Transaction<'_>, tables: &[(&str, &[&str])]) -> bool {
    for (table, columns) in tables {
        if !columns_exact(tx, table, columns) {
            return false;
        }
        let triggers: Result<i64, _> = tx.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' \
             AND lower(tbl_name) = lower(?1)",
            [table],
            |r| r.get(0),
        );
        if triggers != Ok(0) {
            return false;
        }
    }
    true
}

fn read_id_rows(
    tx: &rusqlite::Transaction<'_>,
    table: &str,
    cols: &[&'static str],
    id: &str,
) -> Option<Vec<IdRow>> {
    // Nama tabel/kolom dari konstanta internal saja.
    let select = format!("SELECT {} FROM {table} WHERE id = ?1", cols.join(", "));
    let mut stmt = tx.prepare(&select).ok()?;
    let rows = stmt
        .query_map([id], |row| {
            let mut pairs = Vec::with_capacity(cols.len());
            for (i, name) in cols.iter().enumerate() {
                let v: rusqlite::types::Value = row.get(i)?;
                pairs.push((*name, SqlScalar::from_sql(v)));
            }
            Ok(IdRow { cols: pairs })
        })
        .ok()?;
    rows.collect::<Result<Vec<_>, _>>().ok()
}

/// Scan terikat pool: bentuk mencurigakan di data koneksi
/// mana pun (bukan teks, envelope `_yurEnc`, escape `\u`,
/// kunci PSD/proxyPoolId ganda) atau json_extract
/// melempar (data rusak) = Unmirrorable. Substring di
/// dalam string nilai ikut fallback: konservatif, tidak
/// pernah salah hitung diam-diam.
fn bound_scan(tx: &rusqlite::Transaction<'_>, id: &str) -> BoundScan {
    let suspicious: Result<i64, _> = tx.query_row(
        "SELECT COUNT(*) FROM providerConnections WHERE \
         typeof(data) <> 'text' \
         OR instr(data, '_yurEnc') > 0 \
         OR instr(data, '\\u') > 0 \
         OR (instr(data, '\"providerSpecificData\"') > 0 AND \
             instr(substr(data, instr(data, '\"providerSpecificData\"') + 22), \
                   '\"providerSpecificData\"') > 0) \
         OR (instr(data, '\"proxyPoolId\"') > 0 AND \
             instr(substr(data, instr(data, '\"proxyPoolId\"') + 13), \
                   '\"proxyPoolId\"') > 0)",
        [],
        |r| r.get(0),
    );
    if suspicious != Ok(0) {
        return BoundScan::Unmirrorable;
    }
    let bound: Result<i64, _> = tx.query_row(
        "SELECT COUNT(*) FROM providerConnections \
         WHERE json_extract(data, '$.providerSpecificData.proxyPoolId') = ?1",
        [id],
        |r| r.get(0),
    );
    match bound {
        Ok(n) => BoundScan::Count(n),
        Err(_) => BoundScan::Unmirrorable,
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
             updatedAt TEXT NOT NULL);
             CREATE TABLE providerConnections (id TEXT PRIMARY KEY, provider TEXT,
             authType TEXT, name TEXT, email TEXT, priority INTEGER,
             isActive INTEGER DEFAULT 1, data TEXT NOT NULL,
             createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
             CREATE TABLE kv (scope TEXT NOT NULL, key TEXT NOT NULL,
             value TEXT NOT NULL, PRIMARY KEY (scope, key));",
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

    #[test]
    fn put_delete_node_pool_batch13() {
        let (path, node) = temp_db(true);
        node.execute_batch(
            "INSERT INTO providerNodes VALUES
             ('n1','openai-compatible','Node','{\"prefix\":\"p\"}','t0','t0');
             INSERT INTO providerConnections(id,provider,data,createdAt,updatedAt) VALUES
             ('c1','n1','{\"providerSpecificData\":{\"proxyPoolId\":\"pool1\"}}','t','t'),
             ('c2','lain','{\"providerSpecificData\":{\"proxyPoolId\":\"pool1\"}}','t','t');
             INSERT INTO kv VALUES
             ('customModels','n1|m1|chat','{}'),
             ('customModels','lain|m1|chat','{}'),
             ('modelAliases','n1|m1','{}');
             INSERT INTO proxyPools VALUES ('pool1',1,'ok','{\"name\":\"P\"}','t0','t0');",
        )
        .unwrap();
        let mut writer = NodesPoolsWriter::open(&path).unwrap();
        // PUT node melihat COUNT koneksi provider saja.
        assert!(matches!(
            writer.mutate_node_put("n1", |row, count| {
                assert!(row.is_some());
                assert_eq!(count, 1);
                NodesPoolsIdDecision::UpdateNode {
                    id: "n1".into(),
                    name: "Node Baru".into(),
                    data_json: "{\"prefix\":\"q\"}".into(),
                    updated_at: "t1".into(),
                    status: 200,
                    body: serde_json::json!({}),
                }
            }),
            NodesPoolsWriteOutcome::Done(200, _)
        ));
        // PUT pool satu UPDATE isActive+data+updatedAt.
        assert!(matches!(
            writer.mutate_pool_put("pool1", |row| {
                assert!(matches!(row.unwrap().get("testStatus"), SqlScalar::Text(t) if t == "ok"));
                NodesPoolsIdDecision::UpdatePool {
                    id: "pool1".into(),
                    is_active: false,
                    data_json: "{\"name\":\"Q\"}".into(),
                    updated_at: "t1".into(),
                    status: 200,
                    body: serde_json::json!({}),
                }
            }),
            NodesPoolsWriteOutcome::Done(200, _)
        ));
        // Scan terikat: dua koneksi plaintext menunjuk pool1.
        assert!(matches!(
            writer.mutate_pool_delete("pool1", |row, scan| {
                assert!(row.is_some());
                assert!(matches!(scan, BoundScan::Count(2)));
                NodesPoolsIdDecision::Respond(409, serde_json::json!({}))
            }),
            NodesPoolsWriteOutcome::Done(409, _)
        ));
        // DELETE node: koneksi n1 + kv customModels n1|%
        // hilang, milik lain + scope lain utuh.
        assert!(matches!(
            writer.mutate_node_delete("n1", |row| {
                assert!(matches!(row.unwrap().get("name"), SqlScalar::Text(t) if t == "Node Baru"));
                NodesPoolsIdDecision::DeleteNode {
                    id: "n1".into(),
                    status: 200,
                    body: serde_json::json!({"success": true}),
                }
            }),
            NodesPoolsWriteOutcome::Done(200, _)
        ));
        let counts: (i64, i64, i64, i64) = node
            .query_row(
                "SELECT (SELECT COUNT(*) FROM providerNodes),
                        (SELECT COUNT(*) FROM providerConnections),
                        (SELECT COUNT(*) FROM kv),
                        (SELECT isActive FROM proxyPools WHERE id = 'pool1')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(counts, (0, 1, 2, 0));
        // Sesudah c1 hilang scan tinggal 1; envelope
        // karangan membuat scan Unmirrorable.
        node.execute_batch(
            "UPDATE providerConnections SET data = '{\"_yurEnc\":{}}' WHERE id = 'c2'",
        )
        .unwrap();
        assert!(matches!(
            writer.mutate_pool_delete("pool1", |_, scan| {
                assert!(matches!(scan, BoundScan::Unmirrorable));
                NodesPoolsIdDecision::Fallback
            }),
            NodesPoolsWriteOutcome::Fallback
        ));
        // Trigger + keputusan id beda = fallback utuh.
        node.execute_batch(
            "CREATE TRIGGER trg_pool AFTER UPDATE ON proxyPools BEGIN SELECT 1; END",
        )
        .unwrap();
        assert!(matches!(
            writer.mutate_pool_put("pool1", |_| NodesPoolsIdDecision::Fallback),
            NodesPoolsWriteOutcome::Fallback
        ));
        node.execute_batch("DROP TRIGGER trg_pool").unwrap();
        // Trigger dengan kapitalisasi tabel beda tetap
        // terdeteksi (SQLite case-insensitive).
        node.execute_batch(
            "CREATE TRIGGER trg_pool2 AFTER UPDATE ON ProxyPools BEGIN SELECT 1; END",
        )
        .unwrap();
        assert!(matches!(
            writer.mutate_pool_put("pool1", |_| NodesPoolsIdDecision::Fallback),
            NodesPoolsWriteOutcome::Fallback
        ));
        node.execute_batch("DROP TRIGGER trg_pool2").unwrap();
        assert!(matches!(
            writer.mutate_pool_delete("pool1", |_, _| NodesPoolsIdDecision::DeletePool {
                id: "beda".into(),
                status: 200,
                body: serde_json::json!({}),
            }),
            NodesPoolsWriteOutcome::Fallback
        ));
        let n: i64 = node
            .query_row("SELECT COUNT(*) FROM proxyPools", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }
}
